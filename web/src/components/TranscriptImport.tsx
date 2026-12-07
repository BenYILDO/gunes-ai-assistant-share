import { FileText, Loader2, Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, type CalendarMeeting, type MeetingItem, type WikiPageMeta } from '../lib/api';
import { Button } from './ui';
import { useToast } from './Toasts';

const MAX_CHARS = 300_000;
const FIELD = 'rounded-lg border border-line bg-black/20 px-2.5 py-1.5 text-xs outline-none focus:border-[color:var(--accent)]/60';
const SELECT = 'rounded-lg border border-line bg-black/30 px-2 py-1.5 text-xs text-ink outline-none focus:border-[color:var(--accent)]/60';
const PLACEHOLDER =
  'Buraya yapıştırın ya da dosya yükleyin.\n\nDesteklenen biçimler:\n  Ayşe Kaya   0:05          (Teams: ad + süre, metin altta)\n  [00:05] Ayşe Kaya: Merhaba\n  Ayşe Kaya: Merhaba         (zamansız)\n  .vtt / .srt altyazı, .docx (Teams Word) dosyaları\n  Düz metin (konuşmacı adı yoksa tek parça eklenir)';

/** Yerel saat → datetime-local değeri */
const localNow = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const splitNames = (raw: string) =>
  raw
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter((x) => x.length > 1);

/**
 * Hazır transkript ekle (yapıştır ya da .txt/.vtt/.srt yükle): ses kaydı olmadan normal toplantı hattına girer.
 * Konuşmacı adları metinden otomatik alınır; katılımcıları elle de ekleyebilirsiniz.
 */
export function TranscriptImport({ projects, calendar, wikiPeople, onDone }: { projects: WikiPageMeta[]; calendar: CalendarMeeting[]; wikiPeople: string[]; onDone: (m: MeetingItem) => void }) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [filename, setFilename] = useState('');
  const [title, setTitle] = useState('');
  const [when, setWhen] = useState(localNow());
  const [event, setEvent] = useState('');
  const [project, setProject] = useState('');
  const [people, setPeople] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(() => {
    try {
      return localStorage.getItem('gunes.keepOriginal') !== '0';
    } catch {
      return true;
    }
  });
  const toggleKeep = (v: boolean) => {
    setKeep(v);
    try {
      localStorage.setItem('gunes.keepOriginal', v ? '1' : '0');
    } catch {
      /* saklama yok: yalnız bu oturum */
    }
  };

  const addPeople = (raw: string) => {
    const names = splitNames(raw);
    if (!names.length) return;
    setPeople((p) => [...p, ...names.filter((n) => !p.some((o) => o.toLocaleLowerCase('tr') === n.toLocaleLowerCase('tr')))]);
    setDraft('');
  };

  const readFile = async (f: File) => {
    const isDocx = /\.docx$/i.test(f.name);
    if (f.size > (isDocx ? 10 : 3) * 1024 * 1024) return toast(`Dosya çok büyük (en çok ${isDocx ? 10 : 3} MB).`, 'error');
    let t: string;
    try {
      t = isDocx ? await api.extractDocx(f) : await f.text();
    } catch (e) {
      return toast((e as Error).message, 'error');
    }
    // PDF gibi diğer ikili dosyalar okunamaz: metni kopyalayıp yapıştırın
    if (t.slice(0, 2000).includes('\u0000')) return toast('Bu dosya düz metin değil (.txt, .vtt, .srt, .md ya da .docx olmalı). PDF ise metni kopyalayıp yapıştırın.', 'error');
    setText(t);
    setFilename(f.name);
    if (fileRef.current) fileRef.current.value = '';
  };

  const submit = async () => {
    if (text.trim().length < 20) return toast('Transkript metni çok kısa.', 'error');
    if (text.length > MAX_CHARS) return toast(`Metin çok uzun (en çok ${MAX_CHARS.toLocaleString('tr-TR')} karakter). Bölerek ekleyin.`, 'error');
    setBusy(true);
    try {
      const r = await api.meetingTranscript({
        text,
        title: title.trim() || undefined,
        filename: filename || undefined,
        attendees: [...people, ...splitNames(draft)],
        event: event || undefined,
        project: project || undefined,
        startedAt: when ? new Date(when).toISOString() : undefined,
        keepOriginal: keep,
      });
      const d = r.detected;
      toast(
        d.speakers.length
          ? `${d.cues} satır, ${d.speakers.length} konuşmacı bulundu${d.unnamed ? ` (${d.unnamed} etiket adlandırılmayı bekliyor)` : ''}. Güneş özet ve önerileri hazırlıyor.`
          : 'Konuşmacı adı bulunamadı; metin tek parça olarak eklendi. "Ad: metin" biçimiyle yazarsanız kişiler otomatik tanınır.',
      );
      setText('');
      setFilename('');
      setTitle('');
      setPeople([]);
      setDraft('');
      onDone(r.meeting);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Toplantı adı (boşsa dosya adı)" className={`${FIELD} min-w-[160px] flex-1`} />
        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Toplantı zamanı" className={`${FIELD} [color-scheme:dark]`} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select value={event} onChange={(e) => setEvent(e.target.value)} aria-label="Takvim kaydı" className={`${SELECT} max-w-[230px]`}>
          <option value="">Takvim kaydı bağla (isteğe bağlı)</option>
          {calendar.map((c) => (
            <option key={c.external_id} value={c.external_id}>
              {new Date(c.occurred_at).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })} · {c.subject}
            </option>
          ))}
        </select>
        <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Proje" className={`${SELECT} max-w-[210px]`}>
          <option value="">Proje seç (isteğe bağlı)</option>
          {projects
            .filter((p) => p.kind === 'project')
            .map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.title}
              </option>
            ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <div className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-ink-faint">Katılımcılar (isteğe bağlı: metindeki konuşmacılar otomatik eklenir)</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {people.map((n) => (
            <span key={n} className="inline-flex items-center gap-1 rounded-full border border-line bg-white/[0.05] py-0.5 pl-2 pr-1 text-[11px]">
              {n}
              <button onClick={() => setPeople((p) => p.filter((x) => x !== n))} aria-label={`${n} kişisini kaldır`} className="rounded-full p-0.5 text-ink-faint hover:text-ink">
                <X size={10} />
              </button>
            </span>
          ))}
          <input
            value={draft}
            list="transcript-people"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addPeople(draft);
              }
            }}
            onBlur={() => addPeople(draft)}
            placeholder="Ad yazıp Enter (wiki'deki kişiler önerilir)"
            className={`${FIELD} min-w-[200px] flex-1`}
          />
          <datalist id="transcript-people">
            {wikiPeople.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <div className="text-[10.5px] font-medium uppercase tracking-[0.14em] text-ink-faint">Transkript</div>
          {filename && (
            <span className="inline-flex items-center gap-1 text-[11px] text-ink-dim">
              <FileText size={11} /> {filename}
            </span>
          )}
          <input ref={fileRef} type="file" accept=".txt,.vtt,.srt,.md,.text,.docx,text/plain,text/vtt,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden onChange={(e) => e.target.files?.[0] && void readFile(e.target.files[0])} />
          <Button size="sm" className="ml-auto" onClick={() => fileRef.current?.click()}>
            <Upload size={12} /> Dosya yükle
          </Button>
        </div>
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFilename('');
          }}
          rows={9}
          spellCheck={false}
          aria-label="Transkript metni"
          placeholder={PLACEHOLDER}
          className={`${FIELD} scroll-thin w-full resize-y font-mono leading-relaxed`}
        />
        <div className="flex items-center gap-2 text-[11px] text-ink-faint">
          <span className={text.length > MAX_CHARS ? 'text-danger' : ''}>
            {text.length.toLocaleString('tr-TR')} / {MAX_CHARS.toLocaleString('tr-TR')} karakter
          </span>
          <Button size="sm" variant="primary" className="ml-auto" disabled={busy || text.trim().length < 20} onClick={() => void submit()}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />} Toplantıya aktar
          </Button>
        </div>
      </div>
      <label className="flex cursor-pointer items-start gap-2 text-xs text-ink-dim">
        <input type="checkbox" checked={keep} onChange={(e) => toggleKeep(e.target.checked)} className="mt-0.5 accent-[color:var(--accent)]" />
        <span>
          Transkriptin aslını sakla
          <span className="block text-[11px] text-ink-faint">Özet ve iyileştirme sonrası da özgün metne dönebilirsiniz (toplantıdan indirilir). Yalnızca bu bilgisayarda tutulur, toplantı silinince silinir.</span>
        </span>
      </label>
      <p className="text-[11px] leading-relaxed text-ink-faint">
        Ses kaydı olmadığı için ses tanıma yapılmaz: kişiler metindeki adlardan alınır ("Konuşmacı 1" gibi etiketler panelden adlandırılır). Sonrası normal toplantıyla aynıdır: Güneş özet ve önerileri çıkarır, onayınızla kart/wiki/hafızaya işlenir. Metin yalnızca bu bilgisayardaki Güneş sunucusuna gider.
      </p>
    </div>
  );
}
