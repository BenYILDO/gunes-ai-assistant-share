# Güneş 2. tanıtım videosu (1080×1350, LinkedIn 4:5)

Hepsi yerelde, ek paket gerektirmez (Node 22+, Edge, ffmpeg). Görüntülerdeki tüm veri uydurmadır.

1. **Seslendirme** — `node --use-system-ca scripts/promo/video2/anlatim.mjs <calisma>/ses [--azure]`
   (ElevenLabs anahtarı `.env`'den ya da `ELEVENLABS_API_KEY` ortam değişkeninden; ücretsiz planda yalnız hazır sesler, `EL_VOICE=<id>`).
2. **Gerçek ekranlar** — geçici veri klasöründe, Supabase KAPALI:
   `GUNES_DATA_DIR=<gecici> SUPABASE_URL= SUPABASE_SERVICE_ROLE_KEY= GUNES_PORT=4398 node --import tsx server/src/demo.ts`
   sonra `... scripts/promo/video2/seed.mts`, sunucuyu başlatın, `SHOT_H=1500 node scripts/promo/video2/shots.mjs <calisma>/shots 4398`.
3. **Kırpma** (ffmpeg `crop=w:h:x:y`, çıktı `<calisma>/shots/c_*.jpg`): yuzyuze 2292×739+94+273 · bugun→c_bugunA 2400×760+40+700 · bugun→c_popup 806×534+1637+2021 · detay-1b tam · detay-2 1580×800+0+215 · detay-3 1580×930+0+400 · sohbet-1 980×1000+1500+190 · pet 1516×1527+484+737.
4. **Render** — `FFMPEG=<ffmpeg.exe> node scripts/promo/video2/render.mjs <calisma> video <cikis.mp4>` (sahne: `sahne.html`; kareler Edge ile alınır, ses ElevenLabs zamanlarına göre hizalanır).
