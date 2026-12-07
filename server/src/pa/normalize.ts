/**
 * Power Automate akışının döndürdüğü JSON'u Güneş'in iç biçimine çevirir (saf, ağ yok, model yok).
 *
 * Akışı yazarken biçimi zorlamamak için GÖVDE ESNEKTİR; şunların hepsi kabul edilir:
 *   [ {...}, {...} ]                                  düz liste
 *   { "messages": [ ... ] }  (ya da value / items)    sarmalanmış liste
 *   { "me": {...}, "inbox": [], "sent": [], "teams": [], "calendar": [] }   gruplu
 * ve alan adları Outlook/Teams bağlayıcılarının çıktısıyla (Graph tarzı) ya da Güneş'in kendi adlarıyla yazılabilir.
 * Tanınmayan öğeler atılır ve sayılır (bağlantı testinde görünür).
 */
import { createHash } from 'node:crypto';

export type PaSource = 'outlook' | 'teams' | 'calendar';
export interface PaMessage {
  source: PaSource;
  /** Kaynağın kimliği; yoksa içerikten türetilir (aynı ileti iki kez kaydedilmesin) */
  id: string;
  threadId: string | null;
  at: string;
  endsAt: string | null;
  fromName: string | null;
  fromAddress: string | null;
  fromMe: boolean;
  to: string[];
  subject: string | null;
  body: string;
  link: string | null;
  /** 1-5 (Outlook "High" → 4); model nihai önemi kendisi belirler */
  importanceHint: number | null;
  isRead: boolean | null;
}
export interface NormalizeOptions {
  /** Kullanıcının kendisi: gönderen bu ad/adresse ileti "giden" sayılır (akış `me` göndermediyse) */
  me?: { name?: string; address?: string };
  ignoreSenders?: string[];
  maxBody?: number;
}
export interface NormalizeResult {
  messages: PaMessage[];
  /** Tanınamayan (tarih/kimlik/içerik çıkarılamayan) öğe sayısı */
  unrecognized: number;
  /** Gönderen adı/adresi yok sayma listesine takılan (bülten, bildirim) öğe sayısı */
  ignored: number;
  me: { name: string | null; address: string | null };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
const pick = (o: Obj, ...keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};

const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };
/** HTML → düz metin (Teams/Outlook gövdeleri); betik/stil içeriği atılır */
export function stripHtml(s: string): string {
  return s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Alıntı zincirini ("From: ... Sent: ...", "-----Original Message-----", "On ... wrote:") kes: yalnızca yeni kısım kalsın */
export function cutQuoted(s: string): string {
  const m = s.search(/\n\s*(-{2,}\s*(Original Message|Orijinal Mesaj)|From:|Kimden:|Gönderen:|On .{5,80} wrote:|.{3,80} tarihinde .{3,80} yazdı:)/i);
  return m > 40 ? s.slice(0, m).trim() : s;
}

function personOf(v: unknown): { name: string | null; address: string | null } {
  if (typeof v === 'string') {
    const m = v.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (m) return { name: m[1].trim() || null, address: m[2].trim() };
    return v.includes('@') ? { name: null, address: v.trim() } : { name: v.trim() || null, address: null };
  }
  if (!isObj(v)) return { name: null, address: null };
  const inner = isObj(v.emailAddress) ? v.emailAddress : isObj(v.user) ? v.user : isObj(v.from) ? v.from : v;
  return {
    name: str(pick(inner, 'name', 'displayName', 'Name')),
    address: str(pick(inner, 'address', 'email', 'mail', 'Address', 'userPrincipalName')),
  };
}

function listOf(v: unknown): string[] {
  if (typeof v === 'string') return v.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => {
      const p = personOf(x);
      return p.name ?? p.address ?? '';
    })
    .filter(Boolean);
}

/** ISO'ya çevirir. Saat dilimi yoksa UTC varsayılır (akış `convertToUtc` ile Z'li göndermeli). */
function isoOf(v: unknown): string | null {
  const raw = isObj(v) ? str(pick(v, 'dateTime', 'DateTime')) : str(v);
  if (!raw) return null;
  const s = /[zZ]|[+-]\d\d:?\d\d$/.test(raw) || !/T\d\d:\d\d/.test(raw) ? raw : `${raw.replace(/\.\d+$/, '')}Z`;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const IMPORTANCE: Record<string, number> = { low: 2, normal: 3, high: 4 };
function importanceOf(v: unknown): number | null {
  if (typeof v === 'number' && v >= 1 && v <= 5) return Math.round(v);
  const s = str(v)?.toLowerCase();
  return s ? (IMPORTANCE[s] ?? null) : null;
}

export function extractGroups(json: unknown): { me?: Obj; groups: { hint: PaSource | 'sent' | null; items: unknown[] }[] } {
  if (Array.isArray(json)) return { groups: [{ hint: null, items: json }] };
  if (!isObj(json)) return { groups: [] };
  // Power Automate bazen yanıtı { body: {...} } ya da { value: ... } ile sarar
  const root = isObj(json.body) && !Array.isArray(json.body) && !('messages' in json) ? json.body : json;
  const me = isObj(root.me) ? root.me : isObj(root.user) ? root.user : undefined;
  const groups: { hint: PaSource | 'sent' | null; items: unknown[] }[] = [];
  const add = (hint: PaSource | 'sent' | null, v: unknown) => Array.isArray(v) && groups.push({ hint, items: v });
  add(null, root.messages);
  add(null, root.items);
  add(null, root.value);
  add(null, root.events);
  add('outlook', root.inbox ?? root.emails ?? root.mails ?? root.received);
  add('sent', root.sent ?? root.sentItems ?? root.outbox);
  add('teams', root.teams ?? root.chats ?? root.teamsMessages);
  add('calendar', root.calendar ?? root.meetings);
  if (!groups.length && Array.isArray(root.body)) add(null, root.body);
  return { me, groups };
}

const CAL_AT = ['start', 'startTime', 'Start', 'occurred_at', 'at'];
const MSG_AT = ['receivedDateTime', 'sentDateTime', 'createdDateTime', 'lastModifiedDateTime', 'dateTimeReceived', 'DateTimeReceived', 'occurred_at', 'at', 'date', 'timestamp'];
const hashId = (...p: (string | null)[]) => 'pa-' + createHash('sha1').update(p.map((x) => x ?? '').join('\u0001')).digest('hex').slice(0, 20);

export function normalizeMessages(json: unknown, opts: NormalizeOptions = {}): NormalizeResult {
  const { me: meRaw, groups } = extractGroups(json);
  const mep = meRaw ? personOf(meRaw) : { name: null, address: null };
  const me = { name: opts.me?.name ?? mep.name, address: (opts.me?.address ?? mep.address)?.toLowerCase() ?? null };
  const ignore = (opts.ignoreSenders ?? []).map((s) => s.toLowerCase());
  const maxBody = opts.maxBody ?? 1500;
  const out: PaMessage[] = [];
  const seen = new Set<string>();
  let unrecognized = 0;
  let ignored = 0;

  for (const g of groups) {
    for (const it of g.items) {
      if (!isObj(it)) {
        unrecognized++;
        continue;
      }
      const explicit = str(pick(it, 'source', 'type', 'kind', 'Source'))?.toLowerCase();
      const dir = str(pick(it, 'direction', 'folder', 'folderName', 'Direction'))?.toLowerCase() ?? '';
      const hasChat = pick(it, 'chatId', 'chat_id', 'channelId') !== undefined;
      const hasStart = pick(it, 'start', 'startTime', 'Start') !== undefined && pick(it, 'end', 'endTime', 'End', 'ends_at') !== undefined;
      let source: PaSource | null = null;
      if (explicit && /teams|chat/.test(explicit)) source = 'teams';
      else if (explicit && /calendar|event|takvim|meeting/.test(explicit)) source = 'calendar';
      else if (explicit && /outlook|mail|email/.test(explicit)) source = 'outlook';
      else if (g.hint === 'sent') source = 'outlook';
      else if (g.hint) source = g.hint;
      else if (hasChat) source = 'teams';
      else if (hasStart && pick(it, 'subject', 'title') !== undefined && pick(it, 'receivedDateTime', 'sentDateTime') === undefined) source = 'calendar';
      else source = 'outlook';

      const at = isoOf(pick(it, ...(source === 'calendar' ? CAL_AT : MSG_AT)));
      if (!at) {
        unrecognized++;
        continue;
      }
      const from = personOf(pick(it, 'from', 'sender', 'From', 'Sender'));
      const fromName = from.name ?? str(pick(it, 'fromName', 'from_name', 'senderName'));
      const fromAddress = (from.address ?? str(pick(it, 'fromAddress', 'from_address', 'senderAddress')))?.toLowerCase() ?? null;
      const explicitMe = pick(it, 'fromMe', 'from_me', 'isFromMe', 'isMe');
      const fromMe =
        typeof explicitMe === 'boolean'
          ? explicitMe
          : g.hint === 'sent' ||
            /sent|giden|outbox|gönderilen/.test(dir) ||
            Boolean(me.address && fromAddress === me.address) ||
            Boolean(me.name && fromName && fromName.toLowerCase() === me.name.toLowerCase());
      if (!fromMe && source !== 'calendar' && ignore.some((t) => fromAddress?.includes(t) || fromName?.toLowerCase().includes(t))) {
        ignored++;
        continue;
      }

      const rawBody = pick(it, 'bodyPreview', 'body', 'Body', 'content', 'text', 'message', 'preview', 'bodyText');
      const bodyStr = isObj(rawBody) ? (str(pick(rawBody, 'content', 'text')) ?? '') : (str(rawBody) ?? '');
      const body = cutQuoted(stripHtml(bodyStr)).slice(0, maxBody);
      const subject = str(pick(it, 'subject', 'Subject', 'title', 'topic', 'name'));
      if (!subject && !body) {
        unrecognized++;
        continue;
      }
      const threadId = str(pick(it, 'conversationId', 'threadId', 'chatId', 'chat_id', 'thread_id', 'conversationID'));
      const id = str(pick(it, 'id', 'messageId', 'internetMessageId', 'external_id', 'Id', 'iCalUId')) ?? hashId(source, threadId, at, fromAddress ?? fromName, subject ?? body.slice(0, 80));
      const key = `${source}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        source,
        id,
        threadId,
        at,
        endsAt: source === 'calendar' ? isoOf(pick(it, 'end', 'endTime', 'End', 'ends_at')) : null,
        fromName: fromMe ? (me.name ?? fromName) : fromName,
        fromAddress,
        fromMe,
        to: listOf(pick(it, 'to', 'toRecipients', 'To', 'attendees', 'requiredAttendees', 'recipients')).slice(0, 12),
        subject,
        body,
        link: str(pick(it, 'webLink', 'link', 'url', 'Link', 'weblink')),
        importanceHint: importanceOf(pick(it, 'importance', 'Importance')),
        isRead: typeof it.isRead === 'boolean' ? it.isRead : null,
      });
    }
  }
  out.sort((a, b) => b.at.localeCompare(a.at));
  return { messages: out, unrecognized, ignored, me: { name: me.name ?? null, address: me.address } };
}
