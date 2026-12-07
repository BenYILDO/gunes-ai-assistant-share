/**
 * Power Automate akışını tetikler ve yanıtını bekler.
 *
 * Akış "When an HTTP request is received" ile başlar, Outlook/Teams'i okur, "Response" eylemiyle JSON döner.
 *  - 200 → gövde sonuçtur.
 *  - 202 + Location → akış uzun sürüyor; Location düzenli aralıkla sorulur (Power Automate'in standart asenkron deseni).
 * Akış adresi imza (sig=...) içerir: SIR gibi davranılır, hiçbir log/hata mesajına yazılmaz.
 */
import { randomUUID } from 'node:crypto';

export interface PaCallOptions {
  url: string;
  key?: string;
  timeoutMs: number;
  /** Testler için: 202 sorgu aralığı (ms) ve sahte fetch */
  pollMs?: number;
  fetchImpl?: typeof fetch;
}
export interface PaRequest {
  from: Date;
  to: Date;
  includeCalendar: boolean;
}

export class PaError extends Error {}

/** https zorunlu (yalnızca yerel geliştirme adresleri http olabilir) */
export function checkPaUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'GUNES_PA_URL geçerli bir adres değil';
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return 'GUNES_PA_URL https:// ile başlamalı';
  return null;
}

/** Hata/log metninden akış adresini (imza dahil) çıkarır */
export const redact = (text: string, url: string) => {
  let out = text;
  for (const part of [url, (() => { try { return new URL(url).search; } catch { return ''; } })()]) if (part.length > 6) out = out.split(part).join('[akış adresi]');
  return out.replace(/sig=[^&\s"']+/gi, 'sig=…');
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function callPowerAutomate(req: PaRequest, o: PaCallOptions): Promise<unknown> {
  const bad = checkPaUrl(o.url);
  if (bad) throw new PaError(bad);
  const doFetch = o.fetchImpl ?? fetch;
  const deadline = Date.now() + o.timeoutMs;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (o.key) headers['x-api-key'] = o.key;

  const send = async (url: string, init: RequestInit) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new PaError('Power Automate akışı zamanında yanıt vermedi');
    try {
      return await doFetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(Math.min(left, 130_000)) });
    } catch (e) {
      throw new PaError(redact(`Power Automate'e ulaşılamadı: ${(e as Error).message}`, o.url));
    }
  };
  const fail = async (r: Response): Promise<never> => {
    const t = redact((await r.text().catch(() => '')).slice(0, 300), o.url);
    throw new PaError(`Power Automate HTTP ${r.status}${t ? `: ${t}` : ''}`);
  };
  const readJson = async (r: Response) => {
    const t = await r.text();
    try {
      return JSON.parse(t);
    } catch {
      throw new PaError(redact(`Akış JSON döndürmedi: ${t.slice(0, 160)}`, o.url));
    }
  };

  let r = await send(o.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ requestId: randomUUID(), from: req.from.toISOString(), to: req.to.toISOString(), includeCalendar: req.includeCalendar }),
  });
  // 202 + Location: sonuç hazır olana dek sor (yönlendirme izlenmez; Location'a yalnızca https/aynı kök kabul edilir)
  while (r.status === 202) {
    const loc = r.headers.get('location');
    if (!loc || checkPaUrl(loc)) throw new PaError('Akış 202 döndü ama geçerli Location vermedi');
    const wait = o.pollMs ?? Math.min(30_000, Math.max(2_000, (Number(r.headers.get('retry-after')) || 10) * 1000));
    await sleep(wait);
    r = await send(loc, { method: 'GET', headers });
  }
  if (r.status < 200 || r.status >= 300) return fail(r);
  return readJson(r);
}
