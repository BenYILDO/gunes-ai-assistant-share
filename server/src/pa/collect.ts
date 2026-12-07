/**
 * Power Automate toplama hattı: akışı tetikle → JSON'u normalleştir → takvimi doğrudan kaydet,
 * mail/Teams'i Haiku ile süz (record_events) → olaylar Güneş'in kendi deposunda; planlayıcı aynen devam eder.
 */
import { config } from '../config.js';
import { runClaude, type RunnerEvent } from '../claude/runner.js';
import { triagePrompt } from '../agents/prompts.js';
import { getStore, type NewEvent, type Store } from '../store/index.js';
import { callPowerAutomate, checkPaUrl, PaError } from './client.js';
import { normalizeMessages, type NormalizeResult, type PaMessage } from './normalize.js';

export type ScanSource = 'connector' | 'powerautomate';
const STATE_KEY = 'scan_source';
const BATCH = 25;

export async function getScanSource(store: Store = getStore()): Promise<ScanSource> {
  const v = await store.getState(STATE_KEY).catch(() => null);
  return v === 'connector' || v === 'powerautomate' ? v : config.scan.source;
}
export async function setScanSource(source: ScanSource, store: Store = getStore()) {
  await store.setState(STATE_KEY, source);
}
/** PA modunda eksik ayar varsa açıklama, yoksa null */
export const paProblem = () => (config.scan.paUrl ? checkPaUrl(config.scan.paUrl) : 'GUNES_PA_URL boş (.env)');

export interface PaCollectOptions {
  from: Date;
  to: Date;
  includeCalendar: boolean;
  onEvent?: (e: RunnerEvent) => void;
  log?: (t: string) => void;
  store?: Store;
  /** Testler: sahte akış çağrısı ve sahte Claude */
  fetchJson?: (req: { from: Date; to: Date; includeCalendar: boolean }) => Promise<unknown>;
  triage?: typeof runTriage;
}
export interface PaCollectResult {
  received: number;
  newMessages: number;
  calendar: number;
  triaged: number;
  inserted: number;
  ignored: number;
  unrecognized: number;
}

const toEvent = (m: PaMessage): NewEvent => ({
  source: m.source,
  external_id: m.id,
  occurred_at: m.at,
  ...(m.endsAt ? { ends_at: m.endsAt } : {}),
  from_name: m.fromName,
  from_address: m.fromAddress,
  subject: m.subject,
  summary: '',
  excerpt: null,
  link: m.link,
  needs_reply: false,
  waiting_on: null,
  due_date: null,
  importance: 3,
  project_hint: null,
  from_me: m.fromMe,
  thread_id: m.threadId,
});

/** Takvim: model gerekmez (konu, saat, katılımcılar zaten yapılandırılmış) */
export function calendarEvent(m: PaMessage): NewEvent {
  const fmt = (iso: string) => new Date(iso).toLocaleString('tr-TR', { timeZone: config.timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const att = m.to.length ? ` Katılımcılar: ${m.to.slice(0, 8).join(', ')}${m.to.length > 8 ? '…' : ''}.` : '';
  return {
    ...toEvent(m),
    summary: `Toplantı: ${m.subject ?? '(konusuz)'} — ${fmt(m.at)}${m.endsAt ? `–${new Date(m.endsAt).toLocaleTimeString('tr-TR', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' })}` : ''}.${att}`,
    excerpt: m.body ? m.body.slice(0, 300) : null,
  };
}

/** Claude'a giden iletiler: gereksiz alan yok, gövde kısaltılmış */
export const forModel = (msgs: PaMessage[], from: number) =>
  JSON.stringify(
    msgs.map((m, k) => ({
      i: from + k + 1,
      source: m.source,
      id: m.id,
      threadId: m.threadId,
      at: m.at,
      fromName: m.fromName,
      fromAddress: m.fromAddress,
      fromMe: m.fromMe,
      to: m.to.slice(0, 6),
      subject: m.subject,
      body: m.body,
      link: m.link,
      importanceHint: m.importanceHint,
      isRead: m.isRead,
    })),
    null,
    1,
  );

export async function runTriage(msgs: PaMessage[], o: { from: Date; to: Date; me: string | null; onEvent?: (e: RunnerEvent) => void }) {
  const res = await runClaude({
    prompt: triagePrompt({ messagesJson: forModel(msgs, 0), count: msgs.length, from: o.from, to: o.to, me: o.me }),
    model: config.modelScan,
    preset: 'triage',
    effort: 'low',
    onEvent: o.onEvent,
    timeoutMs: 10 * 60_000,
  });
  if (res.isError) throw new Error(`Triyaj hatası: ${res.text.slice(0, 400)}`);
  return res.text.split('\n')[0]?.slice(0, 200) ?? '';
}

export async function collectViaPowerAutomate(o: PaCollectOptions): Promise<PaCollectResult> {
  const store = o.store ?? getStore();
  const log = o.log ?? (() => undefined);
  const problem = o.fetchJson ? null : paProblem();
  if (problem) throw new PaError(problem);

  const json = await (o.fetchJson ?? ((r) => callPowerAutomate(r, { url: config.scan.paUrl, key: config.scan.paKey || undefined, timeoutMs: config.scan.paTimeoutMin * 60_000 })))({
    from: o.from,
    to: o.to,
    includeCalendar: o.includeCalendar,
  });
  const norm: NormalizeResult = normalizeMessages(json, { me: { name: config.userName }, ignoreSenders: config.ignoreSenders, maxBody: config.scan.paMaxBody });
  log(`Akıştan ${norm.messages.length} ileti geldi${norm.ignored ? `, ${norm.ignored} bülten/bildirim atlandı` : ''}${norm.unrecognized ? `, ${norm.unrecognized} öğe tanınmadı` : ''}`);
  if (!norm.messages.length && norm.unrecognized)
    throw new PaError(`Akış ${norm.unrecognized} öğe döndürdü ama hiçbiri tanınmadı (tarih/konu/gövde alanları yok). Ayarlar → "Bağlantıyı dene" ile biçimi görün.`);

  // Zaten kayıtlı olanları Claude'a gönderme (kota + hız)
  const days = Math.ceil((Date.now() - o.from.getTime()) / 864e5) + 3;
  const known = new Set((await store.listEvents({ sinceDays: days, limit: 20000 })).map((e) => `${e.source}|${e.external_id}`));
  const fresh = norm.messages.filter((m) => !known.has(`${m.source}|${m.id}`));
  const cal = fresh.filter((m) => m.source === 'calendar');
  const mail = fresh.filter((m) => m.source !== 'calendar' && (m.subject || m.body));
  const result: PaCollectResult = { received: norm.messages.length, newMessages: fresh.length, calendar: 0, triaged: 0, inserted: 0, ignored: norm.ignored, unrecognized: norm.unrecognized };

  if (o.includeCalendar && cal.length) {
    const r = await store.insertEvents(cal.map(calendarEvent));
    result.calendar = r.inserted;
    result.inserted += r.inserted;
  }

  // En yeniler önce; üst sınırın ötesi bir sonraki taramaya kalır (kayıtlı olmadıkları için tekrar gelir)
  const batch = mail.slice(0, config.scan.paMaxMessages);
  if (mail.length > batch.length) log(`${mail.length - batch.length} eski ileti bir sonraki taramaya bırakıldı (üst sınır ${config.scan.paMaxMessages})`);
  const triage = o.triage ?? runTriage;
  for (let i = 0; i < batch.length; i += BATCH) {
    const part = batch.slice(i, i + BATCH);
    const t = await triage(part, { from: o.from, to: o.to, me: config.userName, onEvent: o.onEvent });
    // Eklenenleri kimlik farkıyla say (occurred_at eski olabilir; "bugünden sonra" filtresi kaçırır)
    const after = (await store.listEvents({ sinceDays: days, limit: 20000 })).map((e) => `${e.source}|${e.external_id}`);
    const added = after.filter((k) => !known.has(k)).length;
    after.forEach((k) => known.add(k));
    result.triaged += part.length;
    result.inserted += added;
    log(`Triyaj ${Math.min(i + BATCH, batch.length)}/${batch.length}: ${added} olay (${t})`);
  }
  return result;
}
