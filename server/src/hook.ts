/**
 * Dış çağrı ucu: Power Automate (ya da herhangi bir HTTP istemcisi) "tara" der, Güneş taramayı bitirene kadar bekler,
 * sonucu yanıt olarak döner.
 *
 *   POST /hook/scan            → taramayı başlatır (zaten sürüyorsa ona bağlanır)
 *   GET  /hook/scan/:id        → durum / sonuç
 *
 * Beklemek: istek en çok `wait` sn (varsayılan 85, en çok 100: tünel/Cloudflare ~100 sn'de keser) bekler.
 *   - Bittiyse 200 + sonuç.
 *   - Bitmediyse 202 + `Location` (+ `Retry-After`). Power Automate'in HTTP eylemi bunu kendiliğinden izler
 *     (Ayarlar → "Asynchronous pattern" açık): akış sonuç gelene kadar bekler, sen ekstra bir şey yapmazsın.
 *
 * Güvenlik:
 *  - AYRI dinleyici (config.hook.port) ve YALNIZCA bu iki uç. /api (sohbet, hafıza, pano) dışarı açılmaz.
 *  - GUNES_HOOK_KEY (>= 24 karakter) yoksa hiç açılmaz. Anahtar `x-api-key` ya da `Authorization: Bearer` ile gelir,
 *    zamanlama-güvenli karşılaştırılır, yanlış denemeler yavaşlatılır.
 *  - Bu uç yalnızca OKUR/TARAR; mail ya da mesaj göndermez (tarama hattı zaten M365 yazma araçlarından yoksundur).
 *  - Yanıtta mail/mesaj gövdesi yok: yalnızca özet, gönderen, konu ve bağlantı.
 */
import express, { type Request, type Response } from 'express';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { config } from './config.js';
import { runJob, runState, type JobKind } from './agents/pipeline.js';
import { getStore, type Card, type EventItem, type Store } from './store/index.js';

export const MIN_KEY_LENGTH = 24;
const DEFAULT_WAIT_SEC = 85;
const MAX_WAIT_SEC = 100;
const KEEP_JOBS = 20;
const KEEP_MS = 60 * 60_000;
const LIST_CAP = 50;

export type ScanKind = 'tracker' | 'morning';
export interface ScanResult {
  status: 'ok' | 'skipped' | 'error';
  message: string;
  kind: ScanKind;
  startedAt: string;
  finishedAt: string;
  durationSec: number;
  /** Bu taramada bulunan yeni mail/Teams/takvim kayıtları (gövde yok) */
  newEvents: { source: string; from: string | null; subject: string | null; summary: string; needsReply: boolean; importance: number; link: string | null; at: string }[];
  cardsCreated: CardBrief[];
  cardsUpdated: CardBrief[];
  /** Şu an açık olan kritik ya da süresi geçmiş işler */
  urgent: CardBrief[];
  /** Cevap bekleyen (son 3 gün) kayıtlar */
  awaitingReply: { source: string; from: string | null; subject: string | null; summary: string; link: string | null; at: string }[];
  suggestions: { kind: string; title: string; body: string | null }[];
  /** Güneş'in size sorduğu (cevabınızı bekleyen) sorular */
  questions: string[];
  headline: string | null;
}
interface CardBrief {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  requestedBy: string | null;
  waitingOn: string | null;
}

const brief = (c: Card): CardBrief => ({
  id: c.id.slice(0, 8),
  title: c.title,
  status: c.status,
  priority: c.priority,
  dueDate: c.due_date,
  requestedBy: c.requested_by,
  waitingOn: c.waiting_on,
});

/** Taramadan SONRA depoya bakıp "bu taramada ne değişti" sonucunu kurar (modelsiz, saf okuma). */
export async function buildScanResult(
  store: Store,
  o: { kind: ScanKind; startedAt: string; status: ScanResult['status']; message: string },
): Promise<ScanResult> {
  const finishedAt = new Date().toISOString();
  const since = o.startedAt;
  const [events, cards, suggestions, pending, briefing] = await Promise.all([
    store.listEvents({ sinceDays: 4, limit: 1000 }),
    store.listCards({ includeDone: false }),
    store.listSuggestions('open'),
    store.listPendingActions('pending'),
    store.latestBriefing(o.kind === 'morning' ? 'morning' : 'tracker'),
  ]);
  const fresh = events.filter((e) => e.created_at >= since);
  const today = finishedAt.slice(0, 10);
  const ev = (e: EventItem) => ({ source: e.source, from: e.from_name, subject: e.subject, summary: e.summary, link: e.link, at: e.occurred_at });
  const replyCut = Date.now() - 3 * 864e5;
  return {
    status: o.status,
    message: o.message,
    kind: o.kind,
    startedAt: o.startedAt,
    finishedAt,
    durationSec: Math.round((Date.parse(finishedAt) - Date.parse(o.startedAt)) / 1000),
    newEvents: fresh.slice(0, LIST_CAP).map((e) => ({ ...ev(e), needsReply: e.needs_reply, importance: e.importance })),
    cardsCreated: cards.filter((c) => c.created_at >= since).slice(0, LIST_CAP).map(brief),
    cardsUpdated: cards.filter((c) => c.created_at < since && c.updated_at >= since).slice(0, LIST_CAP).map(brief),
    urgent: cards.filter((c) => c.priority === 'critical' || (c.due_date && c.due_date < today)).slice(0, LIST_CAP).map(brief),
    awaitingReply: events
      .filter((e) => e.needs_reply && !e.from_me && Date.parse(e.occurred_at) >= replyCut)
      .slice(0, LIST_CAP)
      .map(ev),
    suggestions: suggestions.filter((s) => s.created_at >= since).slice(0, LIST_CAP).map((s) => ({ kind: s.kind, title: s.title, body: s.body })),
    questions: pending.filter((a) => a.action === 'confirm_link').map((a) => String(a.payload.question ?? a.title)),
    headline: briefing && briefing.created_at >= since ? briefing.headline : null,
  };
}

interface HookJob {
  id: string;
  kind: ScanKind;
  startedAt: string;
  state: 'running' | 'done';
  result?: ScanResult;
  promise: Promise<ScanResult>;
  doneAt?: number;
}

/** Taramayı çalıştıran işlev; testler gerçek Claude yerine sahte bir işlev verir. */
export type ScanRunner = (kind: ScanKind) => Promise<{ status: ScanResult['status']; message: string }>;

const defaultRunner: ScanRunner = async (kind) => {
  await runJob(kind as JobKind, { manual: true });
  const r = runState.lastResult;
  if (!r || r.kind !== kind) return { status: 'error', message: 'Tarama sonucu okunamadı' };
  return { status: r.status === 'ok' ? 'ok' : r.status === 'skipped' ? 'skipped' : 'error', message: r.message };
};

const sha = (s: string) => createHash('sha256').update(s).digest();

export function keyOk(given: string | undefined, key: string) {
  if (!given || key.length < MIN_KEY_LENGTH) return false;
  return timingSafeEqual(sha(given), sha(key));
}

const bearer = (req: Request) => {
  const h = String(req.headers.authorization ?? '');
  return /^bearer /i.test(h) ? h.slice(7).trim() : undefined;
};

export function hookApp(opts: { key: string; store?: Store; run?: ScanRunner; publicUrl?: string } = { key: config.hook.key }) {
  const store = opts.store ?? getStore();
  const run = opts.run ?? defaultRunner;
  const jobs = new Map<string, HookJob>();
  let failures = 0;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.use(async (req, res, next) => {
    const given = (req.headers['x-api-key'] as string | undefined) ?? bearer(req);
    if (keyOk(given, opts.key)) {
      failures = 0;
      return next();
    }
    // Deneme-yanılmayı yavaşlat (tek kullanıcılı yerel uç: art arda hatada 1 sn'ye kadar gecikme)
    failures = Math.min(failures + 1, 10);
    await new Promise((r) => setTimeout(r, failures * 100));
    res.status(401).json({ error: 'Yetkisiz' });
  });

  const base = (req: Request) => opts.publicUrl || config.hook.publicUrl || `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;

  function prune() {
    const now = Date.now();
    for (const [id, j] of jobs) if (j.state === 'done' && now - (j.doneAt ?? now) > KEEP_MS) jobs.delete(id);
    while (jobs.size > KEEP_JOBS) {
      const old = [...jobs.values()].filter((j) => j.state === 'done').sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0))[0];
      if (!old) break;
      jobs.delete(old.id);
    }
  }

  function start(kind: ScanKind): HookJob {
    // Aynı türde sürmekte olan tarama varsa ona bağlan (art arda tıklama iki tarama başlatmasın)
    for (const j of jobs.values()) if (j.state === 'running' && j.kind === kind) return j;
    const startedAt = new Date().toISOString();
    const job: HookJob = { id: randomUUID(), kind, startedAt, state: 'running', promise: undefined as unknown as Promise<ScanResult> };
    job.promise = run(kind)
      .catch((e: Error) => ({ status: 'error' as const, message: e.message }))
      .then((r) => buildScanResult(store, { kind, startedAt, ...r }))
      .catch((e: Error) => ({ status: 'error', message: `Sonuç hazırlanamadı: ${e.message}`, kind, startedAt, finishedAt: new Date().toISOString(), durationSec: 0 }) as ScanResult)
      .then((result) => {
        job.result = result;
        job.state = 'done';
        job.doneAt = Date.now();
        return result;
      });
    jobs.set(job.id, job);
    prune();
    return job;
  }

  async function respond(req: Request, res: Response, job: HookJob, waitSec: number) {
    if (job.state === 'running') {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([job.promise, new Promise((r) => (timer = setTimeout(r, waitSec * 1000)))]);
      clearTimeout(timer);
    }
    if (job.state === 'running') {
      const loc = `${base(req)}/hook/scan/${job.id}`;
      res.status(202).set({ Location: loc, 'Retry-After': '15' }).json({ status: 'running', id: job.id, startedAt: job.startedAt, location: loc, step: runState.step || null });
    } else {
      res.status(200).json({ id: job.id, ...job.result });
    }
  }

  const waitOf = (req: Request) => {
    const w = Number(req.query.wait ?? req.body?.wait ?? DEFAULT_WAIT_SEC);
    return Number.isFinite(w) ? Math.min(MAX_WAIT_SEC, Math.max(0, w)) : DEFAULT_WAIT_SEC;
  };

  app.post('/hook/scan', async (req, res) => {
    const kind = req.body?.kind === 'morning' ? 'morning' : 'tracker';
    if (req.body?.kind !== undefined && !['tracker', 'morning'].includes(String(req.body.kind))) return void res.status(400).json({ error: 'kind: tracker | morning' });
    await respond(req, res, start(kind), waitOf(req));
  });

  app.get('/hook/scan/:id', async (req, res) => {
    const job = jobs.get(String(req.params.id));
    if (!job) return void res.status(404).json({ error: 'Tarama bulunamadı (süresi dolmuş olabilir)' });
    await respond(req, res, job, waitOf(req));
  });

  app.use((_req, res) => res.status(404).json({ error: 'Yok' }));
  app.use((err: Error, _req: Request, res: Response, _next: unknown) => {
    console.error('[güneş] hook hatası:', err.message);
    if (!res.headersSent) res.status(500).json({ error: 'Sunucu hatası' });
  });
  return app;
}

/** index.ts çağırır: anahtar yoksa hiçbir şey açmaz. */
export function startHookServer() {
  const { key, port } = config.hook;
  if (!key) return null;
  if (key.length < MIN_KEY_LENGTH) {
    console.error(`[güneş] GUNES_HOOK_KEY en az ${MIN_KEY_LENGTH} karakter olmalı; dış çağrı ucu KAPALI.`);
    return null;
  }
  if (port === config.port) {
    console.error('[güneş] GUNES_HOOK_PORT ana portla aynı olamaz; dış çağrı ucu KAPALI.');
    return null;
  }
  const server = hookApp({ key }).listen(port, '127.0.0.1', () => console.log(`   Dış çağrı ucu: http://127.0.0.1:${port}/hook/scan (anahtar korumalı)`));
  server.on('error', (e: NodeJS.ErrnoException) => console.error('[güneş] Dış çağrı ucu açılamadı:', e.message));
  return server;
}
