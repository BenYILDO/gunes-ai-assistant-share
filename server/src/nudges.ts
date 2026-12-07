/**
 * Güneş'in kendiliğinden seslenmesi ("dürtme"):
 * Planlayıcı kayda değer bir gelişme görünce bir sohbet başlatır (ilk mesaj Güneş'ten).
 * Arayüz açıksa köşede pop-up, kapalıysa Windows bildirimi gösterilir.
 */
import { spawn } from 'node:child_process';
import { config } from './config.js';
import { getStore, type Store } from './store/index.js';

const KEY = 'nudges_unseen';
export const NUDGE_PREFIX = '☀️ ';

export async function unseenIds(store: Store = getStore()): Promise<string[]> {
  try {
    return JSON.parse((await store.getState(KEY)) ?? '[]');
  } catch {
    return [];
  }
}

export async function createNudge(store: Store, title: string, message: string) {
  if (title === SCRUM_TITLE) await retireScrums(store);
  const session = await store.createChatSession(crypto.randomUUID(), `${NUDGE_PREFIX}${title}`.slice(0, 80));
  await store.addChatMessage({ session_id: session.id, role: 'assistant', content: message, tools: [] });
  const ids = await unseenIds(store);
  await store.setState(KEY, JSON.stringify([...ids, session.id].slice(-20)));
  return session;
}

const SCRUM_TITLE = 'Günlük scrum';
const dayKey = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: config.timezone });

/** Bir günlük scrum bırakılırken eskilerini (okunmamış olsalar bile) kaldırır; yalnızca en yenisi kalır. */
export async function retireScrums(store: Store = getStore(), exceptId?: string) {
  const ids = await unseenIds(store);
  const keep: string[] = [];
  for (const id of ids) {
    const s = id === exceptId ? null : await store.getChatSession(id);
    if (s && s.title.replace(NUDGE_PREFIX, '') === SCRUM_TITLE) continue;
    keep.push(id);
  }
  if (keep.length !== ids.length) await store.setState(KEY, JSON.stringify(keep));
}

export async function listUnseen(store: Store = getStore()) {
  const ids = await unseenIds(store);
  const out = [];
  const today = dayKey(new Date().toISOString());
  for (const id of ids) {
    const s = await store.getChatSession(id);
    if (!s) continue;
    // Dünkü ve öncesi günlük scrum'lar bayat: gelen kutusunda/açılır pencerede tekrar gösterme
    if (s.title.replace(NUDGE_PREFIX, '') === SCRUM_TITLE && dayKey(s.created_at) !== today) continue;
    const first = (await store.listChatMessages(id))[0];
    out.push({ id: s.id, title: s.title.replace(NUDGE_PREFIX, ''), message: first?.content ?? '', created_at: s.created_at });
  }
  return out;
}

export async function markSeen(id: string, store: Store = getStore()) {
  const ids = await unseenIds(store);
  await store.setState(KEY, JSON.stringify(ids.filter((x) => x !== id)));
}

// ---------------------------------------------------------------- Arayüz görünür mü?
let lastVisibleAt = 0;
export const markPresence = (visible: boolean) => {
  if (visible) lastVisibleAt = Date.now();
};
export const uiVisible = () => Date.now() - lastVisibleAt < 90_000;

// ---------------------------------------------------------------- Windows bildirimi
const xmlEsc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

/**
 * Bildirimi gösteren PowerShell. Kendi uygulama kimliğimizi (HKCU, yönetici gerekmez) kaydeder ki
 * bildirimde "Windows PowerShell" yerine "Güneş" yazsın. Betik tamamen ASCII (Ü/ş ü/ş ile).
 */
export function toastScript(xmlBase64: string) {
  return `
$ErrorActionPreference = 'Stop'
$id = 'Gunes.Assistant'
$name = 'G' + [char]0xFC + 'ne' + [char]0x15F
try {
  $k = 'HKCU:\\Software\\Classes\\AppUserModelId\\' + $id
  if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
  New-ItemProperty -Path $k -Name DisplayName -Value $name -PropertyType String -Force | Out-Null
} catch { $id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe' }
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$x = New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${xmlBase64}')))
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))
`;
}

/** Windows'un kendi bildirim sistemiyle (ek modül gerektirmez) masaüstü bildirimi gösterir. */
export function desktopToast(title: string, body: string, sessionId?: string) {
  if (process.platform !== 'win32') return;
  const url = `http://localhost:${config.port}/?intro=0${sessionId ? `&chat=${sessionId}` : ''}`;
  const xml = `<toast activationType="protocol" launch="${xmlEsc(url)}"><visual><binding template="ToastGeneric"><text>${xmlEsc(`☀️ ${title}`)}</text><text>${xmlEsc(body.slice(0, 220))}</text></binding></visual><actions><action content="Konuşalım" activationType="protocol" arguments="${xmlEsc(url)}"/></actions></toast>`;
  // XML stdin ile değil base64 (ASCII) olarak verilir: konsol kod sayfası Türkçe karakterleri bozuyordu.
  const b64 = Buffer.from(xml, 'utf8').toString('base64');
  const ps = toastScript(b64);
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => undefined);
  } catch {
    /* bildirim gösterilemezse sessizce geç */
  }
}

/** Bir çalışmadan sonra yeni dürtmeler varsa ve arayüz görünmüyorsa masaüstü bildirimi gönder. */
export async function announceNew(before: string[]) {
  const store = getStore();
  const now = await unseenIds(store);
  const fresh = now.filter((id) => !before.includes(id));
  if (!fresh.length || uiVisible()) return;
  const list = await listUnseen(store);
  const first = list.find((n) => n.id === fresh[0]);
  if (!first) return;
  desktopToast(fresh.length > 1 ? `${first.title} (+${fresh.length - 1})` : first.title, first.message, first.id);
}
