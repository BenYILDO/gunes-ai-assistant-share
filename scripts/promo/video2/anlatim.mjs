/**
 * Güneş 2. tanıtım videosu: sahne metinleri + ElevenLabs seslendirmesi (zaman damgalı).
 *   node --use-system-ca scripts/promo/video2/anlatim.mjs <ciktiKlasoru> [sahneId ...]
 * ELEVENLABS_API_KEY .env dosyasından okunur (hiçbir yere yazdırılmaz). Çıktı: <klasor>/<id>.mp3 + <id>.json (karakter zamanları).
 * Metin gerçek kişi/müşteri içermez; tüm örnekler uydurmadır.
 *
 * Ton notu: "Güneş" burada yıldız değil, projenin/asistanın adı. Cümleler kısa, noktalama nefes payı bırakır.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export const SAHNELER = [
  { id: 's1', text: 'Birkaç hafta önce size Güneş\'i tanıtmıştım, kendi yapay zekâ asistanımı. Epey büyüdü... Artık toplantılara da katılıyor.' },
  { id: 's2', text: 'Teams\'te biri beni aradığında Güneş sorar: "Bu aramaya katılayım mı?" Evet dediğim an dinlemeye başlar. Ekran paylaşımı yok, izin penceresi yok. Ve onay vermeden, tek saniye bile kaydetmez.' },
  { id: 's3', text: 'Yüz yüze toplantı mı? "Yüz yüze"yi seçiyorum, Güneş mikrofonu açıyor. İsterseniz önce sesli bir duyuru yapıyor: "Merhaba, ben Güneş, notları tutmak için dinleyeceğim." Varsayılan olarak kapalı; ayarlardan açılıyor.' },
  { id: 's4', text: 'Konuşulanlar bu bilgisayarda yazıya dökülüyor, kimin ne dediği ayrılıyor. Tanımadığı sese adını bir kez yazıyorum, sonraki toplantıda hatırlıyor. Aynı adı iki sese verirsem, tek kişide birleştiriyor.' },
  { id: 's5', text: 'Toplantı bitince özet, kararlar ve aksiyonlar hazır. Bir kart aç, şunu hafızana al, takip mailini hazırla; hepsi benim onayımla. Mail bile sadece taslak metni. Güneş hiçbir zaman mail göndermez.' },
  { id: 's6', text: 'İncelemeyi sohbetle de yürütüyorum. "Bu satır yanlış duyulmuş" diyorum, düzeltiyor. Sıradaki adımı da kendisi söylüyor.' },
  { id: 's7', text: 'Toplantıdan yarım saat önce hazırlık notum hazır. Bugün ekranında sıradaki toplantı, geri sayım ve karar bekleyen işlerim var.' },
  { id: 's8', text: 'Ve evet, bir de evcil hayvan ekledik; karmaşa yaratmasın diye varsayılan olarak kapalı. Neden mi? Güneş ile aranızda küçük bir bağ kurulsun, her gün uğramak bir alışkanlığa dönüşsün diye. Mama veriyorsunuz, puan topluyorsunuz, rozet kazanıyorsunuz, hatta tilkiye geçebiliyorsunuz. Ceza yok, sadece nazik bir hatırlatma.' },
  { id: 's9', text: 'Tek kuralım şuydu: Güneş\'in yapamayacaklarını kodla sabitlemek. Mail göndermez, kartı kendi kapatmaz, onaysız hiçbir şey uygulamaz. Ve hâlâ kendi bilgisayarımda çalışıyor.' },
  { id: 's10', text: 'Sizce sıradaki özellik ne olmalı? Yorumlarda buluşalım.' },
];

/** ffmpeg çıktısından süre (sn) */
function sureOku(ffmpeg, file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr || '');
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

/** Zaman damgası vermeyen motorlar (Azure) için karakter zamanlarını süreye göre tahmin eder; noktalama duraklama payı alır. */
function tahminiHizalama(text, sure) {
  const chars = [...text];
  const w = chars.map((c) => (/[.!?…]/.test(c) ? 9 : /[,:;—-]/.test(c) ? 4 : c === ' ' ? 0.6 : 1));
  const toplam = w.reduce((a, b) => a + b, 0);
  let t = 0;
  const bas = [], bit = [];
  for (const x of w) { bas.push(+t.toFixed(3)); t += (x / toplam) * sure; bit.push(+t.toFixed(3)); }
  return { characters: chars, character_start_times_seconds: bas, character_end_times_seconds: bit };
}

if (process.argv[1] && process.argv[1].endsWith('anlatim.mjs')) {
  const args = process.argv.slice(2);
  const azure = args.includes('--azure');
  const rest = args.filter((a) => a !== '--azure');
  const out = rest[0];
  if (!out) { console.error('Kullanım: node --use-system-ca anlatim.mjs <ciktiKlasoru> [--azure] [sahneId ...]'); process.exit(1); }
  const env = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
  const val = (k) => process.env[k] || new RegExp(`^${k}=(.+)$`, 'm').exec(env)?.[1]?.trim().replace(/^"|"$/g, '');
  const only = rest.slice(1);
  mkdirSync(out, { recursive: true });
  const list = SAHNELER.filter((x) => !only.length || only.includes(x.id));

  if (azure) {
    // GEÇİCİ/YEDEK: Azure çok dilli sinir sesi (zaman damgası yok → tahmini hizalama)
    const KEY = val('AZURE_SPEECH_KEY'), REGION = val('AZURE_SPEECH_REGION');
    if (!KEY || !REGION) { console.error('AZURE_SPEECH_KEY/REGION bulunamadı (.env).'); process.exit(1); }
    const VOICE = process.env.AZ_VOICE || 'en-US-AvaMultilingualNeural';
    const ffmpeg = process.env.FFMPEG || 'ffmpeg';
    const esc = (x) => x.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
    for (const s of list) {
      const sent = s.text.match(/[^.!?…]+[.!?…]*/g).map((x) => esc(x.trim())).filter(Boolean);
      const body = sent.join(' <break time="240ms"/> ');
      const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="tr-TR"><voice name="${VOICE}"><lang xml:lang="tr-TR"><prosody rate="+2%" pitch="+1%">${body}</prosody></lang></voice></speak>`;
      const r = await fetch(`https://${REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': KEY, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-48khz-192kbitrate-mono-mp3', 'User-Agent': 'gunes-video' },
        body: ssml,
      });
      if (!r.ok) { console.error(s.id, r.status, (await r.text()).slice(0, 200)); process.exit(1); }
      const f = join(out, `${s.id}.mp3`);
      writeFileSync(f, Buffer.from(await r.arrayBuffer()));
      const sure = sureOku(ffmpeg, f);
      writeFileSync(join(out, `${s.id}.json`), JSON.stringify({ text: s.text, estimated: true, alignment: tahminiHizalama(s.text, sure) }));
      console.log('✓ azure', s.id, s.text.length, 'karakter', sure.toFixed(1), 'sn');
    }
  } else {
    const KEY = val('ELEVENLABS_API_KEY');
    if (!KEY) { console.error('ELEVENLABS_API_KEY bulunamadı (.env).'); process.exit(1); }
    const VOICE = process.env.EL_VOICE || 'cbqdgvVi3C6sgxIWpqIh'; // 1. videodaki ses
    const MODEL = process.env.EL_MODEL || 'eleven_multilingual_v2';
    for (const s of list) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}/with-timestamps?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': KEY, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: s.text,
          model_id: MODEL,
          // daha insansı: düşük kararlılık (tonlama oynar), biraz stil, hafif yavaş tempo
          voice_settings: { stability: 0.38, similarity_boost: 0.8, style: 0.32, use_speaker_boost: true, speed: 0.96 },
        }),
      });
      const j = await r.json();
      if (!r.ok) { console.error(s.id, r.status, JSON.stringify(j).slice(0, 300)); process.exit(1); }
      writeFileSync(join(out, `${s.id}.mp3`), Buffer.from(j.audio_base64, 'base64'));
      writeFileSync(join(out, `${s.id}.json`), JSON.stringify({ text: s.text, alignment: j.alignment }));
      console.log('✓ elevenlabs', s.id, s.text.length, 'karakter');
    }
  }
}
