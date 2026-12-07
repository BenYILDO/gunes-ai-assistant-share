/**
 * Yerel ses yakalama (ekran paylaşımı/izin penceresi YOK): scripts/windows/ses-yakala.ps1 mikrofonunuzu ve hoparlör/kulaklık
 * çıkışını (WASAPI loopback) doğrudan Windows'tan alır. "Katıl" denince başlar; arama bitince ya da "Bitir" denince durur,
 * ham dosyalar ffmpeg ile tek bir stereo wav'a (sol = mikrofon, sağ = karşı taraf) birleşir ve transkript hattına girer.
 * Hiçbir şey indirilmez ya da dışarı gönderilmez; ses yalnızca data/meetings/<id>/ içinde kalır (30 gün sonra silinir).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from '../config.js';
import { getStore } from '../store/index.js';
import type { Meeting } from '../store/types.js';
import { meetingDir, processMeeting } from './pipeline.js';
import { meetingTools, run } from './tools.js';

export interface NativeInfo {
  meetingId: string;
  startedAt: number;
  micOk: boolean;
  sysOk: number;
  devices: { kind: 'mikrofon' | 'cikis'; name: string }[];
  /** Kullanıcıya gösterilecek uyarı (ör. mikrofon açılamadı) */
  error: string | null;
  fromCall: boolean;
  /** Yüz yüze toplantı: yalnızca mikrofon, hoparlör yakalanmaz */
  inPerson: boolean;
  stopping: boolean;
  /** Canlı seviye/cihaz bilgisi (yardımcı programın LVL/DEVLIST/SEG satırlarından) */
  live?: LiveInfo;
}

export interface LiveLevel {
  kind: 'mikrofon' | 'cikis';
  name: string;
  /** son saniyenin ortalama seviyesi (dBFS); -120 = hiç ses/paket yok */
  db: number;
  at: number;
}
export interface LiveInfo {
  levels: Record<string, LiveLevel>;
  /** Windows'ta şu an etkin cihazlar (seçim listesi) */
  available: { in: string[]; out: string[] } | null;
  /** kaçıncı kayıt parçası (cihaz değiştikçe artar) */
  segment: number;
  /** Seçili cihaz adı parçası; '' = otomatik (hepsi dinlenir, sizin mikrofonunuz sonra seçilir) */
  sel: { mic: string; spk: string };
  remoteSilentSince: number | null;
  micSilentSince: number | null;
  alerted: { remote: boolean; mic: boolean };
}
export const newLive = (): LiveInfo => ({ levels: {}, available: null, segment: 0, sel: { mic: '', spk: '' }, remoteSilentSince: null, micSilentSince: null, alerted: { remote: false, mic: false } });

/** Bu seviyenin altı "ses yok" sayılır (konuşma ≈ -35…-20 dB, boş cihaz -120…-90 dB). */
export const SILENT_DB = -70;

/** Saf: seviyelerden sessizlik sürelerini günceller (karşı taraf = tüm çıkışların en yükseği, mikrofon = tüm mikrofonların en yükseği). */
export function updateSilence(live: LiveInfo, now: number) {
  const vals = Object.values(live.levels);
  const top = (k: LiveLevel['kind']) => vals.filter((v) => v.kind === k && now - v.at < 6000).reduce((m, v) => Math.max(m, v.db), -120);
  const hasKind = (k: LiveLevel['kind']) => vals.some((v) => v.kind === k);
  if (hasKind('cikis')) live.remoteSilentSince = top('cikis') > SILENT_DB ? null : (live.remoteSilentSince ?? now);
  else live.remoteSilentSince = null;
  if (hasKind('mikrofon')) live.micSilentSince = top('mikrofon') > SILENT_DB ? null : (live.micSilentSince ?? now);
  else live.micSilentSince = null;
}

/** Cihaz adı parçası: yardımcı programa satır olarak gider; ayırıcı ve satır sonu temizlenir. */
export const cleanMatch = (s: unknown) => (typeof s === 'string' ? s.replace(/[|\r\n]/g, ' ').trim().slice(0, 120) : '');

/** Yardımcı programın satırını ayrıştırır (saf): durum bilgisini günceller, READY/DONE olaylarını döner. */
export function parseHelperLine(line: string, info: NativeInfo): 'ready' | 'done' | null {
  const raw = line.trim();
  if (raw.startsWith('DEVLIST|')) {
    try {
      const j = JSON.parse(raw.slice(8)) as { in?: unknown; out?: unknown };
      const arr = (x: unknown) => (Array.isArray(x) ? x.filter((n): n is string => typeof n === 'string').slice(0, 20) : []);
      (info.live ??= newLive()).available = { in: arr(j.in), out: arr(j.out) };
    } catch {
      /* bozuk satır: yoksay */
    }
    return null;
  }
  const [kind, a, ...rest] = raw.split('|');
  const msg = rest.join('|');
  if (kind === 'READY') return 'ready';
  if (kind === 'DONE') return 'done';
  if (kind === 'LVL' && a) {
    const [db, ...nm] = rest;
    const v = Number(db);
    if (Number.isFinite(v)) (info.live ??= newLive()).levels[a] = { kind: a.startsWith('mic') ? 'mikrofon' : 'cikis', name: nm.join('|'), db: v, at: Date.now() };
    return null;
  }
  if (kind === 'SEG') {
    const live = (info.live ??= newLive());
    live.segment = Number(a) || live.segment + 1;
    live.levels = {};
    live.remoteSilentSince = null;
    live.micSilentSince = null;
    live.alerted = { remote: false, mic: false };
    return null;
  }
  if (kind === 'DEV' && (a === 'mikrofon' || a === 'cikis')) info.devices.push({ kind: a, name: msg });
  else if (kind === 'OK') {
    if (a === 'mic' || a?.startsWith('mic-')) info.micOk = true;
    else if (a?.startsWith('sys-')) info.sysOk++;
  } else if (kind === 'ERR') {
    if (a === 'mic' || a?.startsWith('mic-')) {
      // mic-N: birden çok mikrofon kaydedilir; biri açılamasa da diğeri açıksa sorun yok
      if (a === 'mic') info.micOk = false;
      if (a === 'mic' || !info.micOk) info.error = `Mikrofon açılamadı (${msg.slice(0, 80)}). Windows → Gizlilik → Mikrofon: masaüstü uygulamalarına izin verin.`;
    } else if (!info.error) info.error = `Ses çıkışı yakalanamadı (${a}: ${msg.slice(0, 80)}).`;
  }
  return null;
}

/** Saf: ham dosyaları (mikrofon + karşı taraf) tek stereo wav'a birleştiren ffmpeg argümanları. */
export function mergeArgs(files: { mic: string | null; sys: string[] }, out: string): string[] | null {
  const inputs = [...(files.mic ? [files.mic] : []), ...files.sys];
  if (!inputs.length) return null;
  const args = ['-y', '-loglevel', 'error'];
  for (const f of inputs) args.push('-f', 's16le', '-ar', '16000', '-ac', '1', '-i', f);
  const off = files.mic ? 1 : 0;
  const n = files.sys.length;
  const filters: string[] = [];
  let sysLabel: string | null = null;
  if (n > 1) {
    filters.push(`${files.sys.map((_, i) => `[${off + i}:a]`).join('')}amix=inputs=${n}:normalize=0[s]`);
    sysLabel = '[s]';
  } else if (n === 1) sysLabel = `[${off}:a]`;
  let map: string;
  if (files.mic && sysLabel) {
    filters.push(`[0:a]${sysLabel}amerge=inputs=2[a]`);
    map = '[a]';
  } else if (files.mic) map = '0:a';
  else map = sysLabel!.startsWith('[s') ? '[s]' : `${sysLabel}`.replace(/\[|\]/g, '');
  if (filters.length) args.push('-filter_complex', filters.join(';'));
  args.push('-map', map, '-c:a', 'pcm_s16le', '-ar', '16000', out);
  return args;
}

/**
 * Saf: kayıt parçalarını (cihaz değişince başlayan her parça) arka arkaya tek stereo wav'a ekleyen ffmpeg argümanları.
 * Tek kanallı parçalar stereoya taşınır (yalnızca mikrofon → sol, yalnızca karşı taraf → sağ); zaman akışı kesintisizdir.
 */
export function concatArgs(parts: { file: string; layout: 'stereo' | 'mic' | 'sys' }[], out: string): string[] | null {
  if (parts.length < 1) return null;
  const args = ['-y', '-loglevel', 'error'];
  for (const p of parts) args.push('-i', p.file);
  const filters = parts.map((p, i) => {
    if (p.layout === 'mic') return `[${i}:a]pan=stereo|c0=c0|c1=0*c0[x${i}]`;
    if (p.layout === 'sys') return `[${i}:a]pan=stereo|c0=0*c0|c1=c0[x${i}]`;
    return `[${i}:a]anull[x${i}]`;
  });
  filters.push(`${parts.map((_, i) => `[x${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[a]`);
  args.push('-filter_complex', filters.join(';'), '-map', '[a]', '-c:a', 'pcm_s16le', '-ar', '16000', out);
  return args;
}

/** Saf: dosya adından kayıt parçası numarası ve türü ("mic-0.raw" → 0, "s2-sys-1.raw" → 2). */
export function rawName(n: string): { seg: number; kind: 'mic' | 'sys' } | null {
  const m = /^(?:s(\d+)-)?(mic(?:-\d+)?|sys-\d+)\.raw$/.exec(n);
  return m ? { seg: m[1] ? Number(m[1]) : 0, kind: m[2]!.startsWith('mic') ? 'mic' : 'sys' } : null;
}

/** Uyarı kancaları (callwatch/livealert tarafından kurulur; döngüsel içe aktarmayı önler). */
export const captureHooks: {
  /** Arama uygulaması mikrofonu şu an kullanıyor mu (gerçek bir arama sürüyor mu)? */
  callJoined: () => boolean;
  onSilence: (kind: 'remote' | 'mic', info: NativeInfo, seconds: number) => void;
} = { callJoined: () => false, onSilence: () => undefined };

interface Cap {
  child: ChildProcess;
  info: NativeInfo;
  exited: Promise<void>;
  done: Promise<Meeting | null> | null;
  monitor?: NodeJS.Timeout;
}
const caps = new Map<string, Cap>();

/** Her 3 sn: sessizlik süreleri güncellenir; uzun süre ses gelmezse uyarı kancası (bir parça için bir kez) çağrılır. */
function tickLive(cap: Cap) {
  const info = cap.info;
  const live = (info.live ??= newLive());
  const now = Date.now();
  updateSilence(live, now);
  if (info.stopping || now - info.startedAt < 20_000) return;
  if (!info.inPerson && live.remoteSilentSince && now - live.remoteSilentSince >= 45_000 && !live.alerted.remote && captureHooks.callJoined()) {
    live.alerted.remote = true;
    captureHooks.onSilence('remote', info, Math.round((now - live.remoteSilentSince) / 1000));
  }
  if (info.inPerson && live.micSilentSince && now - live.micSilentSince >= 30_000 && !live.alerted.mic) {
    live.alerted.mic = true;
    captureHooks.onSilence('mic', info, Math.round((now - live.micSilentSince) / 1000));
  }
}

export const nativeAvailable = () => process.platform === 'win32' && config.meetings.nativeCapture && existsSync(join(ROOT, 'scripts', 'windows', 'ses-yakala.ps1'));
export const nativeActive = (id: string) => caps.has(id);
export function nativeStatus(): NativeInfo | null {
  for (const c of caps.values()) return c.info;
  return null;
}

/** Yakalamayı başlatır; program hazır olana kadar bekler (en çok 25 sn). Başarısızsa hata fırlatır. */
export async function startNative(meetingId: string, opts: { fromCall?: boolean; inPerson?: boolean } = {}): Promise<NativeInfo> {
  if (!nativeAvailable()) throw new Error('Yerel ses yakalama bu bilgisayarda kullanılamıyor.');
  if (caps.size) throw new Error('Zaten bir canlı dinleme sürüyor.');
  const t = meetingTools();
  if (!t.ffmpeg) throw new Error('ffmpeg bulunamadı (GUNES_WHISPER_DIR).');
  const dir = meetingDir(meetingId);
  const script = join(ROOT, 'scripts', 'windows', 'ses-yakala.ps1');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', dir];
  if (config.meetings.micDevice) args.push('-Mic', config.meetings.micDevice);
  if (opts.inPerson) args.push('-NoSys');
  const child = spawn('powershell.exe', args, { windowsHide: true });
  const info: NativeInfo = { meetingId, startedAt: Date.now(), micOk: false, sysOk: 0, devices: [], error: null, fromCall: Boolean(opts.fromCall), inPerson: Boolean(opts.inPerson), stopping: false };
  let ready!: (v: 'ready' | 'closed') => void;
  const readyP = new Promise<'ready' | 'closed'>((r) => (ready = r));
  let buf = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const ev = parseHelperLine(buf.slice(0, i), info);
      buf = buf.slice(i + 1);
      if (ev === 'ready') ready('ready');
    }
  });
  let stderr = '';
  child.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-500)));
  const exited = new Promise<void>((r) =>
    child.on('close', () => {
      ready('closed');
      r();
    }),
  );
  child.on('error', () => ready('closed'));
  info.live = newLive();
  if (config.meetings.micDevice) info.live.sel.mic = config.meetings.micDevice;
  const cap: Cap = { child, info, exited, done: null };
  cap.monitor = setInterval(() => tickLive(cap), 3000);
  cap.monitor.unref?.();
  caps.set(meetingId, cap);
  const first = await Promise.race([readyP, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 25_000))]);
  if (first !== 'ready') {
    child.kill();
    clearInterval(cap.monitor);
    caps.delete(meetingId);
    throw new Error(`Ses yakalama başlamadı${stderr ? ` (${stderr.trim().slice(-160)})` : ''}. Şirket güvenlik yazılımı engelliyor olabilir.`);
  }
  // READY, cihazlar açılmadan önce yazılır: mikrofon/çıkış "OK" satırlarının gelmesini kısa süre bekle (en çok 5 sn)
  for (let i = 0; i < 50 && !info.micOk && !info.sysOk; i++) await new Promise((r) => setTimeout(r, 100));
  if (!info.micOk && !info.sysOk) {
    child.kill();
    clearInterval(cap.monitor);
    caps.delete(meetingId);
    throw new Error(info.error ?? 'Ne mikrofon ne de hoparlör çıkışı yakalanabildi.');
  }
  // Beklenmedik kapanma (ör. 4 saat sınırı, program çöktü): eldeki sesle devam et
  void exited.then(() => {
    const c = caps.get(meetingId);
    if (c && !c.info.stopping) void finishNative(meetingId).catch(() => {});
  });
  // Güneş sunucusu kapanırsa yardımcı da kapanır (stdin kapanınca kendiliğinden durur)
  return info;
}

/** Konuşma seviyesi: 0,5 sn pencerelerin RMS'inin en yüksek %30'unun ortalaması (sessizlik/gürültü tabanı sayılmaz). */
export function speechLevel(file: string): number {
  const win = 8000 * 2; // 0,5 sn, 16 bit
  const buf = Buffer.alloc(win * 40);
  const levels: number[] = [];
  const fd = openSync(file, 'r');
  try {
    let n: number;
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) {
      for (let off = 0; off + win <= n; off += win) {
        let s = 0;
        for (let i = off; i < off + win; i += 2) {
          const v = buf.readInt16LE(i);
          s += v * v;
        }
        levels.push(Math.sqrt(s / (win / 2)) / 32768);
      }
    }
  } finally {
    closeSync(fd);
  }
  if (!levels.length) return 0;
  levels.sort((a, b) => b - a);
  const top = levels.slice(0, Math.max(1, Math.ceil(levels.length * 0.3)));
  return top.reduce((s, x) => s + x, 0) / top.length;
}

/** Saf: aday mikrofonlardan sizinkini seçer (en yüksek konuşma seviyesi); hepsi sessizse null. */
export function pickMic(cands: { file: string; level: number }[]): string | null {
  const best = [...cands].sort((a, b) => b.level - a.level)[0];
  return best && best.level > 0.003 ? best.file : null;
}

/** Kayıt parçaları (cihaz değiştikçe yeni parça başlar); her parça kendi mikrofon/çıkış dosyalarını taşır. */
const rawSegments = (dir: string) => {
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const ok = (n: string) => statSync(join(dir, n)).size > 32000; // en az 1 sn
  const segs = new Map<number, { mics: string[]; sys: string[]; all: string[] }>();
  for (const n of names) {
    const r = rawName(n);
    if (!r) continue;
    const s = segs.get(r.seg) ?? { mics: [], sys: [], all: [] };
    s.all.push(join(dir, n));
    if (ok(n)) (r.kind === 'mic' ? s.mics : s.sys).push(join(dir, n));
    segs.set(r.seg, s);
  }
  return [...segs.entries()].sort((a, b) => a[0] - b[0]).map(([idx, s]) => ({ idx, ...s, mic: s.mics[0] ?? null }));
};
const hasRaw = (dir: string) => rawSegments(dir).some((s) => s.mic || s.sys.length);

/** Ham dosyaları birleştirip transkript hattına verir (yakalama durmuş olmalı). Birden çok parça varsa arka arkaya eklenir. */
export async function mergeAndQueue(meetingId: string): Promise<Meeting | null> {
  const store = getStore();
  const dir = meetingDir(meetingId);
  const segs = rawSegments(dir).filter((s) => s.mic || s.sys.length);
  const all = rawSegments(dir).flatMap((s) => s.all);
  const out = join(dir, 'capture.wav');
  const t = meetingTools();
  const fail = async (error: string) => {
    await store.updateMeeting(meetingId, { status: 'error', error, step: '' });
    return store.getMeeting(meetingId);
  };
  if (!segs.length || !t.ffmpeg) return fail('Kayıtta ses yok: ne mikrofon ne hoparlör sesi yakalandı.');
  const parts: { file: string; layout: 'stereo' | 'mic' | 'sys' }[] = [];
  const tmp: string[] = [];
  for (const sg of segs) {
    // Birden çok mikrofon kaydedildiyse (kulaklık / sistem mikrofonu) en yüksek konuşma seviyeli olan sizinkidir
    const mic = sg.mics.length > 1 ? (pickMic(sg.mics.map((file) => ({ file, level: speechLevel(file) }))) ?? sg.mics[0]!) : sg.mic;
    const segOut = segs.length === 1 ? out : join(dir, `parca-${sg.idx}.wav`);
    const args = mergeArgs({ mic, sys: sg.sys }, segOut);
    if (!args) continue;
    const r = await run(t.ffmpeg, args);
    if (r.code !== 0 || !existsSync(segOut)) return fail(`Sesler birleştirilemedi: ${r.stderr.slice(-200)}`);
    if (segs.length > 1) {
      tmp.push(segOut);
      parts.push({ file: segOut, layout: mic && sg.sys.length ? 'stereo' : mic ? 'mic' : 'sys' });
    }
  }
  if (segs.length > 1) {
    const cargs = concatArgs(parts, out);
    const r = cargs ? await run(t.ffmpeg, cargs) : null;
    if (!r || r.code !== 0 || !existsSync(out)) return fail(`Kayıt parçaları birleştirilemedi: ${r?.stderr.slice(-200) ?? ''}`);
    for (const p of tmp) rmSync(p, { force: true });
  }
  for (const p of all) rmSync(p, { force: true }); // ham kopyalar gereksiz (birleşik dosya kalır)
  await store.updateMeeting(meetingId, { audio_file: out, status: 'queued', step: 'Sırada', error: null });
  void processMeeting(meetingId);
  return store.getMeeting(meetingId);
}

/** Dinlemeyi bitirir: yakalamayı durdurur, birleştirir, işlemeye alır. Aynı çağrı tekrarlanırsa aynı sonucu döner. */
export function finishNative(meetingId: string): Promise<Meeting | null> {
  const cap = caps.get(meetingId);
  if (!cap) return mergeAndQueue(meetingId);
  if (cap.done) return cap.done;
  cap.info.stopping = true;
  cap.done = (async () => {
    try {
      cap.child.stdin?.write('q\n');
      cap.child.stdin?.end();
    } catch {
      /* süreç zaten kapanmış */
    }
    const t = await Promise.race([cap.exited.then(() => 'ok'), new Promise<string>((r) => setTimeout(() => r('timeout'), 15_000))]);
    if (t === 'timeout') cap.child.kill();
    await cap.exited;
    clearInterval(cap.monitor);
    caps.delete(meetingId);
    return mergeAndQueue(meetingId);
  })();
  return cap.done;
}

/** Kaydı atar (silme/iptal): yakalamayı durdurur, işleme almaz. */
export async function abortNative(meetingId: string) {
  const cap = caps.get(meetingId);
  if (!cap) return;
  cap.info.stopping = true;
  cap.child.kill();
  await cap.exited;
  clearInterval(cap.monitor);
  caps.delete(meetingId);
}

/**
 * Dinleme sürerken mikrofon/hoparlörü değiştirir: o ana dek kayıt bir parça olarak kapanır, seçilen cihazlarla yeni parça
 * hemen başlar (boşluk ≈ 1 sn). Bitişte parçalar sırayla tek transkripte eklenir. Boş ad = otomatik (hepsi).
 */
export async function switchDevices(meetingId: string, sel: { mic?: unknown; spk?: unknown }): Promise<LiveInfo> {
  const cap = caps.get(meetingId);
  if (!cap || cap.info.stopping) throw new Error('Şu an dinleme sürmüyor.');
  const live = (cap.info.live ??= newLive());
  const mic = cleanMatch(sel.mic);
  const spk = cap.info.inPerson ? '' : cleanMatch(sel.spk);
  const before = live.segment;
  cap.child.stdin?.write(`seg|${mic}|${spk}\n`);
  for (let i = 0; i < 80 && live.segment === before; i++) await new Promise((r) => setTimeout(r, 100));
  if (live.segment === before) throw new Error('Cihaz değişikliği uygulanamadı (yardımcı program yanıt vermedi).');
  live.sel = { mic, spk };
  return live;
}

/** Sunucu açılırken: 'recording' kalmış toplantılar (sunucu kapanmıştı). Ham ses varsa birleştirip işler, yoksa hataya çevirir. */
export async function recoverRecordings() {
  const store = getStore();
  try {
    for (const m of await store.listMeetings(200)) {
      if (m.status !== 'recording' || m.source !== 'live' || caps.has(m.id)) continue;
      if (hasRaw(meetingDir(m.id))) await mergeAndQueue(m.id);
      else if (!m.audio_file || !existsSync(m.audio_file)) await store.updateMeeting(m.id, { status: 'error', error: 'Güneş yeniden başladığı için dinleme yarıda kaldı, ses bulunamadı.', step: '' });
    }
  } catch {
    /* tablo yoksa sessiz geç */
  }
}

process.once('exit', () => {
  for (const c of caps.values()) c.child.kill();
});
