import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Headphones, Loader2, Mic, Volume2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type LiveDevices } from '../lib/api';
import { levelPct, liveHint, selectedName } from '../lib/liveDevices';
import { useSettings } from '../lib/settings';
import { useToast } from './Toasts';

/**
 * Dinleme sırasında küçük kutu: hangi mikrofon ve hoparlör dinleniyor, canlı seviye, "ses yok" teşhisi.
 * Cihaz değiştirince kayıt hemen yeni cihazla yeni bir parça olarak devam eder; bitince parçalar sırayla işlenir.
 * Ayarlar → Dinleme kutusu ile kapatılabilir.
 */
export function LiveDevicesBox() {
  const settings = useSettings();
  const toast = useToast();
  const [d, setD] = useState<LiveDevices | null>(null);
  const [mini, setMini] = useState(false);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!settings.listenBox) return;
    let alive = true;
    const tick = () => void api.liveDevices().then((x) => alive && setD(x)).catch(() => undefined);
    tick();
    const t = setInterval(() => document.visibilityState === 'visible' && tick(), 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [settings.listenBox]);

  if (!settings.listenBox || !d || !d.active || d.stopping || hiddenFor === d.meetingId) return null;

  const change = async (patch: { mic?: string; spk?: string }) => {
    setBusy(true);
    try {
      const x = await api.liveSetDevices({ mic: patch.mic ?? d.sel.mic, spk: patch.spk ?? d.sel.spk });
      setD(x);
      toast('Kayıt yeni cihazla devam ediyor (yeni parça). Bitince parçalar sırayla birleşir.');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const hint = liveHint(d);
  const top = (xs: { db: number }[]) => xs.reduce((m, x) => Math.max(m, x.db), -120);
  const micName = selectedName(d.available?.in ?? [], d.sel.mic);
  const spkName = selectedName(d.available?.out ?? [], d.sel.spk);

  const Meter = ({ db }: { db: number }) => (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10" aria-hidden>
      <div className="h-full rounded-full bg-[color:var(--ok)] transition-[width] duration-500" style={{ width: `${levelPct(db)}%` }} />
    </div>
  );

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 12 }}
        className="glass-solid fixed bottom-16 left-5 z-[55] w-[min(320px,calc(100vw-40px))] rounded-2xl p-3 text-xs shadow-xl"
        role="region"
        aria-label="Dinleme cihazları"
      >
        <div className="flex items-center gap-2">
          <Headphones size={14} className="text-accent" />
          <span className="font-display text-[13px] font-semibold">Dinliyorum</span>
          {d.segment > 0 && <span className="text-[10.5px] text-ink-faint">parça {d.segment + 1}</span>}
          <button className="ml-auto rounded p-0.5 text-ink-faint hover:text-ink" onClick={() => setMini((v) => !v)} title={mini ? 'Aç' : 'Küçült'} aria-label={mini ? 'Aç' : 'Küçült'}>
            <ChevronDown size={14} className={mini ? 'rotate-180' : ''} />
          </button>
          <button className="rounded p-0.5 text-ink-faint hover:text-ink" onClick={() => setHiddenFor(d.meetingId)} title="Bu dinleme için gizle" aria-label="Gizle">
            <X size={14} />
          </button>
        </div>

        {!mini && (
          <div className="mt-2 space-y-2.5">
            <label className="block">
              <span className="mb-0.5 flex items-center gap-1 text-[10.5px] uppercase tracking-[0.12em] text-ink-faint">
                <Mic size={11} /> Mikrofon
              </span>
              <select disabled={busy} value={micName} onChange={(e) => void change({ mic: e.target.value })} className="w-full rounded-lg border border-line bg-black/30 px-2 py-1 text-ink">
                <option value="">Otomatik (hepsini dinle, sizinkini seç)</option>
                {(d.available?.in ?? []).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
              <div className="mt-1">
                <Meter db={top(d.mics)} />
              </div>
            </label>

            {!d.inPerson && (
              <label className="block">
                <span className="mb-0.5 flex items-center gap-1 text-[10.5px] uppercase tracking-[0.12em] text-ink-faint">
                  <Volume2 size={11} /> Hoparlör / kulaklık (karşı taraf)
                </span>
                <select disabled={busy} value={spkName} onChange={(e) => void change({ spk: e.target.value })} className="w-full rounded-lg border border-line bg-black/30 px-2 py-1 text-ink">
                  <option value="">Otomatik (tüm çıkışları dinle)</option>
                  {(d.available?.out ?? []).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
                <div className="mt-1">
                  <Meter db={top(d.speakers)} />
                </div>
              </label>
            )}

            {busy && (
              <div className="flex items-center gap-1.5 text-ink-dim">
                <Loader2 size={12} className="animate-spin" /> Cihaz değiştiriliyor…
              </div>
            )}
            {hint && <div className={`rounded-lg border px-2 py-1.5 leading-snug ${hint.level === 'warn' ? 'border-[color:var(--warn)]/40 text-warn' : 'border-line text-ink-dim'}`}>{hint.text}</div>}
            <div className="text-[10.5px] leading-snug text-ink-faint">Cihazı değiştirirseniz kayıt hemen yeni cihazla devam eder; öncesi ve sonrası peş peşe tek transkript olur.</div>
          </div>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
