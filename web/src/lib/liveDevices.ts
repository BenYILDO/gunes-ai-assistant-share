/** Dinleme kutusu mantığı (saf): seviye çubuğu, seçili cihaz, "ses yok" teşhisi. */
import type { LiveDevicesOn } from './api';

/** dBFS → 0..100 (-70 dB ve altı boş, -20 dB ve üstü dolu) */
export const levelPct = (db: number) => Math.round(Math.max(0, Math.min(100, ((db + 70) / 50) * 100)));

/** Sunucudaki seçim ("ad parçası", '' = otomatik) → listedeki tam ad ('' = otomatik) */
export function selectedName(list: string[], match: string) {
  if (!match) return '';
  const m = match.toLowerCase();
  return list.find((n) => n.toLowerCase().includes(m)) ?? '';
}

export interface Hint {
  level: 'info' | 'warn';
  text: string;
}

/**
 * "Ses yok" teşhisi. Karşı taraf sessizse nedenleri sıralar; arama uygulaması mikrofonu kullanmıyorsa (arama başlamadıysa)
 * sessizlik normaldir ve uyarı verilmez.
 */
export function liveHint(d: Pick<LiveDevicesOn, 'inPerson' | 'remoteSilentSec' | 'micSilentSec' | 'callJoined' | 'sel' | 'available' | 'error'>): Hint | null {
  if (d.error) return { level: 'warn', text: d.error };
  if (!d.inPerson && d.remoteSilentSec >= 15 && d.callJoined) {
    const outs = d.available?.out ?? [];
    const other = d.sel.spk && outs.length > 1 ? ' Seçili hoparlör yanlış olabilir: listeden başka birini seçin.' : outs.length > 1 ? ' Teams başka bir çıkış cihazına çalıyor olabilir: listeden kulaklığınızı ya da hoparlörü seçin.' : '';
    return {
      level: 'warn',
      text: `Karşı tarafın sesi ${d.remoteSilentSec} sn'dir gelmiyor. Toplantıda şu an konuşan var mı, siz duyuyor musunuz?${other} Kulaklık aramada "Hands-Free" profiline geçmiş olabilir; Güneş yeni cihazı otomatik izler, yine de gelmezse hoparlörü elle seçin.`,
    };
  }
  if (d.micSilentSec >= 20 && (d.inPerson || d.callJoined)) {
    return { level: 'warn', text: `Mikrofondan ${d.micSilentSec} sn'dir ses gelmiyor. Teams'te susturulmuş olabilir ya da başka bir mikrofon seçili; listeden değiştirebilirsiniz.` };
  }
  if (!d.inPerson && !d.callJoined && d.remoteSilentSec >= 15) return { level: 'info', text: 'Arama henüz başlamadı gibi görünüyor; ses gelince seviye çubuğu hareket eder.' };
  return null;
}
