/**
 * Hazır transkript içe aktarma: telefondan/başka araçtan alınmış toplantı metni (Teams .txt/.vtt, SRT, "Ad: metin",
 * düz metin) → ses kaydı olmadan normal toplantı hattına (review) girer: katılımcılar, kişiler/wiki, özet, öneriler aynıdır.
 * Ses vektörü yoktur: ses profili OLUŞMAZ/değişmez; tanınmayan etiketler ("Konuşmacı 1") panelde elle adlandırılır.
 */
import { config } from '../config.js';
import { getStore } from '../store/index.js';
import type { Meeting, MeetingCue } from '../store/types.js';
import { fetchAttendees, hooks, isTranscriptImport, markTranscriptImport, MeetingError, saveOriginalTranscript } from './pipeline.js';
import { cleanPersonName, foldName, sameName, summarizeSpeakers } from './voices.js';

export interface ParsedCue {
  b: number;
  e: number;
  text: string;
  speaker: string | null;
}
export interface ParsedTranscript {
  cues: ParsedCue[];
  /** Metinde geçen ayrı konuşmacı adları (görünüş sırasıyla) */
  speakers: string[];
  /** "Katılımcılar: A, B" gibi bir başlık satırından alınan adlar */
  headerAttendees: string[];
  hasTimes: boolean;
  format: 'vtt' | 'zamanli' | 'ad-satiri' | 'duz';
}

export const MAX_TRANSCRIPT_CHARS = 300_000;
const MAX_CUES = 6000;
const CHUNK = 600;

const TS = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const NAME = String.raw`\p{L}[\p{L}\p{N}.'’\- ]{0,48}`;
const RE_C = new RegExp(String.raw`^\[?(${TS})\]?\s*[-–—]?\s*(${NAME}?)\s*:\s+(.+)$`, 'u'); // 00:05 Ad: metin
const RE_A = new RegExp(String.raw`^\[?(${TS})\]?\s*[-–—]?\s*(${NAME}?)\s*:?\s*$`, 'u'); // 00:05 Ad   (metin sonraki satırda)
const RE_B = new RegExp(String.raw`^(${NAME}?)\s+[\[(]?(${TS})[\])]?\s*$`, 'u'); // Ad  0:05    (Teams)
const RE_E = new RegExp(String.raw`^\[?(${TS})\]?\s*[-–—]?\s+(.+)$`, 'u'); // 00:05 metin
const RE_D = new RegExp(String.raw`^(${NAME}?)\s*:\s+(.+)$`, 'u'); // Ad: metin
const RE_HEADER = /^(katılımcılar|katilimcilar|attendees|participants|katılanlar)\s*:\s*(.+)$/iu;

/** Ad olamayacak yaygın sözcükler/başlıklar ("Not: ...", "Evet") */
const NOT_NAMES = new Set(
  ['not', 'konu', 'tarih', 'gundem', 'katilimcilar', 'toplanti', 'onemli', 'karar', 'aksiyon', 'ozet', 'sonuc', 'note', 'subject', 'date', 'agenda', 'attendees', 'action', 'summary', 'evet', 'hayir', 'tamam', 'peki', 'merhaba', 'tesekkurler', 'yani', 'sey', 'hi', 'hm', 'okay', 'yes', 'no', 'ok', 'sure', 'transkript', 'transcript'],
);
const GENERIC = /^(konusmaci|speaker|guest|misafir|unknown|bilinmeyen|katilimci|participant|kisi|person|user|kullanici)(\s*\d+)?$/;

const upperTr = (s: string) => s.toLocaleUpperCase('tr');
const isUpperStart = (tok: string) => {
  const c = [...tok][0] ?? '';
  return c !== '' && upperTr(c) === c && c.toLocaleLowerCase('tr') !== c;
};

/** "Cemil Yılmaz", "Speaker 1" gibi bir ad mı? (cümle/ifade değil) */
export function looksLikeName(s: string) {
  const t = s.trim();
  if (!t || t.length > 50 || /[.!?;,]$/.test(t) || /https?:|@/.test(t)) return false;
  const toks = t.split(/\s+/);
  if (toks.length > 5) return false;
  const f = foldName(t);
  if (NOT_NAMES.has(f)) return false;
  if (GENERIC.test(f)) return true;
  return toks.every((tok, i) => (/^\d+$/.test(tok) ? i > 0 : isUpperStart(tok)) && tok.length <= 25);
}

/** Ad değil etiket mi ("Konuşmacı 1", telefon numarası)? Bu etiketler wiki'de kişi sayfası açmaz, panelde adlandırılır. */
export function isGenericLabel(name: string) {
  const f = foldName(name);
  return GENERIC.test(f) || /^[+\d][\d\s()-]{6,}$/.test(name.trim());
}

const toSec = (ts: string) =>
  ts
    .replace(',', '.')
    .split(':')
    .map(Number)
    .reduce((a, x) => a * 60 + x, 0);
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const estDur = (s: string) => Math.max(1.5, words(s) / 2.5);

interface Raw {
  speaker: string | null;
  b: number | null;
  e: number | null;
  parts: string[];
}

function splitLong(text: string): string[] {
  if (text.length <= CHUNK + 100) return [text];
  const sentences = text.split(/(?<=[.!?…])\s+/);
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && (cur + ' ' + s).length > CHUNK) {
      out.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  // Noktalamasız çok uzun parçalar
  return out.flatMap((c) => (c.length > CHUNK * 2 ? c.match(new RegExp(`.{1,${CHUNK}}(\\s|$)`, 'gs'))?.map((x) => x.trim()) ?? [c] : [c]));
}

/** Ham parçalardan zamanlı satırlar üretir (zaman yoksa konuşma hızından tahmin edilir). */
function finish(raws: Raw[], headerAttendees: string[], format: ParsedTranscript['format']): ParsedTranscript {
  // Zaman damgası olmayan ardışık aynı konuşmacı parçalarını birleştir
  const merged: Raw[] = [];
  for (const r of raws) {
    const p = merged[merged.length - 1];
    if (p && r.b == null && p.speaker === r.speaker) p.parts.push(...r.parts);
    else merged.push({ ...r, parts: [...r.parts] });
  }
  const hasTimes = merged.some((r) => r.b != null);
  const cues: ParsedCue[] = [];
  let prevEnd = 0;
  merged.forEach((r, i) => {
    const text = r.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    let b = r.b ?? prevEnd;
    if (b < prevEnd - 0.01 && r.b != null && cues.length) b = prevEnd; // saat başa sardıysa sıra bozulmasın
    const nextB = merged.slice(i + 1).find((x) => x.b != null)?.b ?? null;
    const est = estDur(text);
    let e = r.e ?? (nextB != null && nextB > b ? Math.min(nextB, b + est * 2.5) : b + est);
    if (e <= b) e = b + est;
    const pieces = splitLong(text);
    const total = pieces.reduce((s, p) => s + p.length, 0) || 1;
    let t = b;
    for (const p of pieces) {
      const d = ((e - b) * p.length) / total;
      cues.push({ b: Math.round(t * 10) / 10, e: Math.round((t + d) * 10) / 10, text: p, speaker: r.speaker });
      t += d;
    }
    prevEnd = e;
  });
  const speakers: string[] = [];
  for (const c of cues) if (c.speaker && !speakers.includes(c.speaker)) speakers.push(c.speaker);
  return { cues: cues.slice(0, MAX_CUES), speakers, headerAttendees, hasTimes, format };
}

function parseVttLike(text: string): ParsedTranscript {
  const raws: Raw[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim());
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const m = lines[i]!.match(/([\d:.,]+)\s*-->\s*([\d:.,]+)/);
    if (!m) continue;
    let body = lines.slice(i + 1).join(' ').trim();
    let speaker: string | null = null;
    const v = body.match(/^<v(?:\.[^\s>]+)?\s+([^>]+)>/);
    if (v) speaker = v[1]!.trim();
    body = body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!speaker) {
      const d = body.match(RE_D);
      if (d && looksLikeName(d[1]!)) {
        speaker = d[1]!.trim();
        body = d[2]!.trim();
      }
    }
    if (body) raws.push({ speaker, b: toSec(m[1]!), e: toSec(m[2]!), parts: [body] });
  }
  return finish(raws, [], 'vtt');
}

export function parseTranscript(input: string): ParsedTranscript {
  const text = input.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return { cues: [], speakers: [], headerAttendees: [], hasTimes: false, format: 'duz' };
  if (/-->/.test(text)) {
    const v = parseVttLike(text);
    if (v.cues.length) return v;
  }

  const raws: Raw[] = [];
  const headerAttendees: string[] = [];
  const st: { cur: Raw | null } = { cur: null };
  let afterBlank = false;
  let sawSpeaker = false;
  let sawTime = false;
  const flush = () => {
    if (st.cur && st.cur.parts.join('').trim()) raws.push(st.cur);
    st.cur = null;
  };
  const start = (speaker: string | null, ts: string | null, first?: string) => {
    flush();
    st.cur = { speaker, b: ts ? toSec(ts) : null, e: null, parts: first ? [first] : [] };
    if (speaker) sawSpeaker = true;
    if (ts) sawTime = true;
  };

  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) {
      afterBlank = true;
      continue;
    }
    const hd = t.match(RE_HEADER);
    if (hd && !st.cur) {
      headerAttendees.push(...hd[2]!.split(/[,;]/).map((x) => x.replace(/<[^>]*>|\([^)]*\)/g, '').trim()).filter((x) => x.length > 1 && looksLikeName(x)));
      afterBlank = false;
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = t.match(RE_C)) && looksLikeName(m[2]!)) start(m[2]!.trim(), m[1]!, m[3]!.trim());
    else if ((m = t.match(RE_A)) && looksLikeName(m[2]!)) start(m[2]!.trim(), m[1]!);
    else if ((m = t.match(RE_B)) && looksLikeName(m[1]!)) start(m[1]!.trim(), m[2]!);
    else if ((m = t.match(RE_E))) start(st.cur?.speaker ?? null, m[1]!, m[2]!.trim());
    else if ((m = t.match(RE_D)) && looksLikeName(m[1]!)) start(m[1]!.trim(), null, m[2]!.trim());
    else if (!st.cur || (afterBlank && st.cur.speaker === null && !sawSpeaker)) start(null, null, t);
    else st.cur.parts.push(t);
    afterBlank = false;
  }
  flush();
  return finish(raws, headerAttendees, sawSpeaker ? (sawTime ? 'zamanli' : 'ad-satiri') : sawTime ? 'zamanli' : 'duz');
}

// ---------------------------------------------------------------- içe aktarma
export interface ImportOptions {
  text: string;
  title?: string;
  filename?: string;
  attendees?: string[];
  event?: string | null;
  project?: string | null;
  startedAt?: string | null;
  /** Özgün metni sakla (varsayılan: evet) */
  keepOriginal?: boolean;
}
export interface ImportResult {
  meeting: Meeting;
  detected: { speakers: string[]; unnamed: number; attendees: string[]; cues: number; hasTimes: boolean; format: ParsedTranscript['format'] };
}

const clean = (s: unknown, n: number) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const dedupe = (names: string[]) => {
  const out: string[] = [];
  for (const n of names) if (n && !out.some((o) => sameName(o, n))) out.push(n);
  return out;
};

/**
 * Konuşmacı adını bilinen kişiyle eşleştirir (aynı kişi farklı yazımla: "Yildiray SURMEN" → "Yıldıray Sürmen").
 * Öncelik: elle yazılan katılımcılar, siz, wiki'deki kişiler, ses profilleri. Belirsizse (birden çok aday) yazıldığı gibi kalır.
 */
export function canonicalName(raw: string, candidates: string[], userName: string) {
  const c = cleanPersonName(raw, userName);
  const hits = dedupe(candidates.filter((x) => sameName(x, c)));
  if (hits.length === 1) return hits[0]!;
  const exact = hits.find((x) => foldName(x) === foldName(c));
  return exact ?? c;
}

export async function importTranscript(o: ImportOptions): Promise<ImportResult> {
  const text = typeof o.text === 'string' ? o.text : '';
  if (text.trim().length < 20) throw new MeetingError('Transkript metni boş ya da çok kısa.');
  if (text.length > MAX_TRANSCRIPT_CHARS) throw new MeetingError(`Metin çok uzun (en çok ${MAX_TRANSCRIPT_CHARS.toLocaleString('tr-TR')} karakter). Bölerek ekleyin.`, 413);
  const parsed = parseTranscript(text);
  if (!parsed.cues.length) throw new MeetingError('Metinde konuşma bulunamadı.');

  const store = getStore();
  const [metas, profiles] = await Promise.all([store.listWikiMeta(), store.listVoiceProfiles().catch(() => [])]);
  const manual = dedupe((o.attendees ?? []).map((a) => cleanPersonName(clean(a, 80), config.userName)).filter((a) => a.length > 1));
  const candidates = [...manual, config.userName, ...metas.filter((p) => p.kind === 'person').map((p) => p.title), ...profiles.map((p) => p.name)].filter(Boolean);

  // Etiket → ad (bilinen kişiye eşlenmiş) ya da ses grubu (Konuşmacı 1 gibi genel etiketler)
  const nameOf = new Map<string, string | null>();
  const clusterOf = new Map<string, string>();
  for (const s of parsed.speakers) {
    if (isGenericLabel(s)) {
      nameOf.set(s, null);
      clusterOf.set(s, `ses-${clusterOf.size + 1}`);
    } else nameOf.set(s, canonicalName(s, candidates, config.userName));
  }
  const cues: MeetingCue[] = parsed.cues.map((c) => {
    const sp = c.speaker ? nameOf.get(c.speaker) ?? null : null;
    const cl = c.speaker && nameOf.get(c.speaker) === null ? clusterOf.get(c.speaker) ?? null : null;
    return { b: c.b, e: c.e, text: c.text, speaker: sp, score: null, cluster: cl };
  });
  const clusters = [...clusterOf.values()].map((id) => ({ id, members: [] as number[], centroid: [] as number[] }));
  const speakers = summarizeSpeakers(cues, clusters);

  const known = speakers.filter((s) => s.kind === 'known').map((s) => s.name!);
  const header = parsed.headerAttendees.map((h) => canonicalName(h, candidates, config.userName));
  const attendees = dedupe([...manual, ...header, ...known]).slice(0, 80);

  const date = o.startedAt && Number.isFinite(Date.parse(o.startedAt)) ? new Date(o.startedAt).toISOString() : new Date().toISOString();
  const base = clean(o.filename, 200).replace(/\.[^.]+$/, '');
  const title = clean(o.title, 150) || base || `Toplantı transkripti (${date.slice(0, 10)})`;
  const lastEnd = parsed.cues[parsed.cues.length - 1]!.e;

  const meeting = await store.createMeeting({
    title,
    source: 'upload',
    status: 'review',
    step: '',
    started_at: date,
    duration_sec: Math.ceil(lastEnd),
    event_external_id: clean(o.event, 300) || null,
    project_slug: clean(o.project, 120) || null,
    attendees,
    transcript: cues,
    speakers,
  });
  markTranscriptImport(meeting.id);
  // Özgün metin (varsayılan: saklanır). Özet/iyileştirme sonrası da asıl söz bulunabilsin diye.
  if (o.keepOriginal !== false) saveOriginalTranscript(meeting.id, text);

  // Takvim kaydı seçildiyse ve katılımcı elle verilmediyse davetliler arka planda eklenir (Claude, yalnızca okuma)
  if (meeting.event_external_id && !manual.length) {
    void fetchAttendees(meeting.event_external_id)
      .then(async (invited) => {
        if (!invited.length) return;
        const cur = await store.getMeeting(meeting.id);
        if (cur) await store.updateMeeting(meeting.id, { attendees: dedupe([...cur.attendees, ...invited.map((n) => canonicalName(n, candidates, config.userName))]).slice(0, 80) });
      })
      .catch(() => undefined);
  }
  // Normal hat: bağlam iyileştirme (Haiku) → özet + öneriler (Sonnet); onaysız hiçbir şey uygulanmaz
  if (config.meetings.refine || config.meetings.autoAnalyze) hooks.onReview?.(meeting.id);

  return {
    meeting,
    detected: { speakers: parsed.speakers, unnamed: clusters.length, attendees, cues: cues.length, hasTimes: parsed.hasTimes, format: parsed.format },
  };
}

export { isTranscriptImport };
