/** Günlük scrum sıklığı: ne zaman otomatik scrum bırakılır (saf mantık; tercih tarayıcıda saklanır). */
export type ScrumMode = 'off' | 'first' | 'every' | 'times';

export const SCRUM_MODES: { id: ScrumMode; label: string }[] = [
  { id: 'first', label: 'Günde bir kez (ilk açılışta)' },
  { id: 'times', label: 'Günde birkaç kez (belli saatlerde)' },
  { id: 'every', label: 'Her açılışta' },
  { id: 'off', label: 'Kapalı' },
];

/** "09:00, 13:30" → ["09:00","13:30"] (geçersizler atılır, sıralı, tekrarsız) */
export function parseTimes(s: string): string[] {
  const out = new Set<string>();
  for (const part of s.split(/[,\s;]+/)) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(part.trim());
    if (!m) continue;
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h > 23 || mi > 59) continue;
    out.add(`${String(h).padStart(2, '0')}:${m[2]}`);
  }
  return [...out].sort();
}

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/**
 * Şimdi scrum bırakılmalı mı?
 * @param last son scrum'un zamanı (ms) ya da null
 * times modunda: şimdiye kadar geçmiş en son saat dilimi, son scrum'dan sonra başladıysa bırakılır.
 */
export function shouldLeaveScrum(mode: ScrumMode, timesStr: string, last: number | null, now: Date): boolean {
  if (mode === 'off') return false;
  if (mode === 'every') return true;
  const lastD = last === null ? null : new Date(last);
  if (mode === 'first') return !lastD || ymd(lastD) !== ymd(now);
  const slots = parseTimes(timesStr).filter((t) => t <= hm(now));
  if (!slots.length) return false; // bugünün ilk saati henüz gelmedi
  const slot = slots[slots.length - 1]!;
  if (!lastD || ymd(lastD) !== ymd(now)) return true;
  return hm(lastD) < slot;
}

const KEY = 'gunes.lastScrum';
export const loadLastScrum = (): number | null => {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};
export const saveLastScrum = (t: number) => {
  try {
    localStorage.setItem(KEY, String(t));
  } catch {
    /* yoksay */
  }
};
