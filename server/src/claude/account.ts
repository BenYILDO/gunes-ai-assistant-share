/**
 * Güneş'e bağlı Claude hesabı: hangi üyelik, oturum ne zamana kadar geçerli, giriş / çıkış / yenileme.
 * Hepsi resmi `claude auth ...` komutlarıyla yapılır; belirteçlere Güneş hiç dokunmaz, yalnızca durum özetini okur.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { config } from '../config.js';
import { refreshUsage } from '../usage.js';

export interface Account {
  loggedIn: boolean;
  authMethod: string | null;
  plan: string | null;
  email: string | null;
  org: string | null;
  expiresAt: string | null;
  error?: string;
}

export interface LoginState {
  state: 'idle' | 'pending' | 'done' | 'error';
  url: string | null;
  message: string | null;
  startedAt: string | null;
}

const quoteWin = (a: string) => (a === '' || /[\s"&|<>^(),]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

function spawnAuth(args: string[]): ChildProcess {
  const useShell = process.platform === 'win32' && !/\.exe$/i.test(config.claudeBin);
  return spawn(config.claudeBin, useShell ? args.map(quoteWin) : args, { shell: useShell, windowsHide: true });
}

function runAuth(args: string[], timeoutMs = 20_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child: ChildProcess;
    try {
      child = spawnAuth(args);
    } catch (e) {
      return resolve({ code: -1, out, err: (e as Error).message });
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

/** `claude auth status --json` çıktısını güvenli özete çevirir (saf; test edilebilir). */
export function parseStatus(raw: string): Account {
  try {
    const j = JSON.parse(raw);
    const plan = j.subscriptionType ?? j.planTier ?? null;
    return {
      loggedIn: Boolean(j.loggedIn),
      authMethod: typeof j.authMethod === 'string' ? j.authMethod : null,
      plan: typeof plan === 'string' ? plan : null,
      email: typeof j.email === 'string' ? j.email : null,
      org: typeof j.orgName === 'string' ? j.orgName : null,
      expiresAt: typeof j.loginExpiresAt === 'string' ? j.loginExpiresAt : null,
    };
  } catch {
    return { loggedIn: false, authMethod: null, plan: null, email: null, org: null, expiresAt: null, error: 'Durum okunamadı' };
  }
}

export async function getAccount(): Promise<Account> {
  const r = await runAuth(['auth', 'status', '--json']);
  // Oturum yoksa CLI sıfır olmayan kodla çıkabilir; yine de JSON gelmişse onu kullan
  if (r.out.trim().startsWith('{')) return parseStatus(r.out);
  return { loggedIn: false, authMethod: null, plan: null, email: null, org: null, expiresAt: null, error: (r.err || r.out).trim().slice(0, 200) || 'Claude CLI yanıt vermedi' };
}

/** Oturumu tazeler: CLI küçük bir istek atınca belirteci kendisi yeniler; sonra durum ve kullanım güncellenir. */
export async function refreshSession(): Promise<Account> {
  const before = await getAccount();
  if (!before.loggedIn) return before;
  await refreshUsage().catch(() => undefined);
  return getAccount();
}

export async function logout(): Promise<Account> {
  await cancelLogin();
  await runAuth(['auth', 'logout']);
  return getAccount();
}

// ---------- Giriş (tarayıcıda onay)
let loginChild: ChildProcess | null = null;
let login: LoginState = { state: 'idle', url: null, message: null, startedAt: null };
let loginTimer: NodeJS.Timeout | null = null;

/** Yalnızca Anthropic/Claude adreslerini arayüze iletir (başka bir adrese yönlendirme olmasın). */
export function safeLoginUrl(text: string): string | null {
  for (const m of text.match(/https:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      const h = new URL(m).hostname;
      if (/(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(h)) return m;
    } catch {
      /* sonraki */
    }
  }
  return null;
}

export function loginStatus(): LoginState {
  return login;
}

export function startLogin(opts: { console?: boolean; email?: string } = {}): LoginState {
  if (loginChild) return login;
  const args = ['auth', 'login', opts.console ? '--console' : '--claudeai'];
  if (opts.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(opts.email)) args.push('--email', opts.email);
  login = { state: 'pending', url: null, message: 'Tarayıcıda giriş ekranı açılıyor…', startedAt: new Date().toISOString() };
  let buf = '';
  const child = spawnAuth(args);
  loginChild = child;
  const feed = (d: Buffer) => {
    buf = (buf + d).slice(-4000);
    const url = safeLoginUrl(buf);
    if (url) login = { ...login, url, message: 'Tarayıcı açılmadıysa bağlantıyı kullanın.' };
  };
  child.stdout?.on('data', feed);
  child.stderr?.on('data', feed);
  const finish = (state: 'done' | 'error', message: string) => {
    if (loginTimer) clearTimeout(loginTimer);
    loginTimer = null;
    if (loginChild === child) loginChild = null;
    login = { ...login, state, message, url: null };
  };
  child.on('error', (e) => finish('error', `Claude CLI başlatılamadı: ${e.message}`));
  child.on('close', (code) => {
    if (login.state !== 'pending') return; // iptal edildi
    code === 0 ? finish('done', 'Giriş yapıldı.') : finish('error', 'Giriş tamamlanamadı.');
  });
  loginTimer = setTimeout(() => {
    child.kill();
    finish('error', 'Giriş zaman aşımına uğradı (5 dk).');
  }, 5 * 60_000);
  return login;
}

export async function cancelLogin(): Promise<LoginState> {
  if (loginChild) {
    const c = loginChild;
    loginChild = null;
    if (loginTimer) clearTimeout(loginTimer);
    loginTimer = null;
    login = { state: 'idle', url: null, message: 'Giriş iptal edildi.', startedAt: null };
    c.kill();
  }
  return login;
}
