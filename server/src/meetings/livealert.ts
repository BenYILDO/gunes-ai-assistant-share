/**
 * Dinleme sırasında "ses gelmiyor" uyarısı. Güneş karşı tarafın sesini uzun süre duymazsa (ör. kulaklık profili değişti,
 * hoparlör yanlış) bir dürtme bırakır: "Toplantıda şu an ses var mı?" ve Windows bildirimi gösterir (arayüz kapalıysa).
 * Hiçbir şey kaydedilmez/gönderilmez; yalnızca yerel bildirim.
 */
import { getStore } from '../store/index.js';
import { createNudge, desktopToast, uiVisible } from '../nudges.js';
import { callWatcher } from './callwatch.js';
import { captureHooks } from './capture.js';

export function liveAlertText(kind: 'remote' | 'mic', seconds: number) {
  return kind === 'remote'
    ? {
        title: 'Toplantıda ses duyamıyorum',
        message: `Dinlemeye başladım ama karşı tarafın sesi ${seconds} sn'dir gelmiyor. **Toplantıda şu an ses var mı?** Konuşan yoksa sorun değil. Siz duyuyor ve ben duymuyorsam kulaklık/hoparlör değişmiş olabilir: Güneş penceresindeki "Dinleme" kutusundan hoparlörü seçin, kayıt hemen yeni cihazla devam eder.`,
      }
    : {
        title: 'Mikrofondan ses gelmiyor',
        message: `Yüz yüze dinlemedeyim ama mikrofondan ${seconds} sn'dir ses gelmiyor. Odada konuşma yoksa sorun değil; aksi halde "Dinleme" kutusundan mikrofonu değiştirin.`,
      };
}

export function installLiveAlerts() {
  captureHooks.callJoined = () => callWatcher.snapshot().status === 'joined';
  captureHooks.onSilence = (kind, info, seconds) => {
    const t = liveAlertText(kind, seconds);
    void (async () => {
      const store = getStore();
      const s = await createNudge(store, t.title, t.message).catch(() => null);
      if (!uiVisible()) desktopToast(t.title, t.message.replace(/\*\*/g, ''), s?.id);
    })();
    void info;
  };
}
