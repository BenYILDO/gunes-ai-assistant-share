# Güneş'i Power Automate'ten tetikleme

Akış "tara" der → Güneş Outlook/Teams/takvimi tarar → bitince sonuç aynı HTTP eyleminin çıktısı olur.
Claude sohbet penceresi gerekmez; Güneş bilgisayarda açık (`npm start`) olmalı.

## 1. Güneş tarafı

`.env` içine:

```
GUNES_HOOK_KEY=<en az 24 karakter, rastgele>
GUNES_HOOK_PUBLIC_URL=https://gunes.ornek.com
```

Güneş'i yeniden başlatın. Açılışta `Dış çağrı ucu: http://127.0.0.1:4318/hook/scan` satırı görünmeli.
Anahtar boşsa uç hiç açılmaz.

## 2. Bilgisayarı internete (yalnızca bu porta) açmak

Power Automate buluttan gelir, `127.0.0.1`'e ulaşamaz. **Yalnızca 4318'i** gösteren bir tünel kurun
(4317 ana arayüzdür, ASLA tünele vermeyin):

```powershell
cloudflared tunnel --url http://127.0.0.1:4318
```

Kalıcı adres için adlandırılmış Cloudflare Tunnel kullanın. Kurumsal ağda tünel kurmak IT onayı isteyebilir.

## 3. Power Automate akışı

Eylem: **HTTP** (premium bağlayıcı).

| Alan | Değer |
|---|---|
| Method | `POST` |
| URI | `https://gunes.ornek.com/hook/scan` |
| Headers | `x-api-key` = anahtar (Güvenli giriş/Secure inputs açın) |
| Body | `{}` ya da `{"kind":"morning"}` |
| Ayarlar → Asynchronous pattern | **Açık** (varsayılan) |
| Ayarlar → Timeout | `PT15M` |

Tarama 85 sn içinde bitmezse Güneş `202 + Location` döner; HTTP eylemi bunu kendiliğinden bekleyip
sonuç gelince devam eder. Ek bir "döngü" gerekmez.

## 4. Dönen sonuç (JSON)

```
status            ok | skipped (yeni gelişme yok) | error
message           kısa açıklama
newEvents[]       yeni mail/Teams/takvim kayıtları (source, from, subject, summary, needsReply, importance, link, at)
cardsCreated[]    açılan kartlar (id, title, status, priority, dueDate, requestedBy, waitingOn)
cardsUpdated[]    güncellenen kartlar
urgent[]          açık, kritik ya da süresi geçmiş işler
awaitingReply[]   son 3 günde cevap bekleyen kayıtlar
suggestions[]     Güneş'in önerileri
questions[]       Güneş'in size sorduğu sorular
headline          tarama özeti başlığı
```

Akışta `status` alanına koşul koyun: `error` ise bildirim/uyarı, `ok` ise `urgent` ve `awaitingReply`'ı Teams/mail ile kendinize gönderin
(gönderme Power Automate'in işidir; Güneş mail/mesaj göndermez).

## Notlar

- `kind`: `tracker` (varsayılan, son taramadan beri yenilikler) · `morning` (sabah özeti).
- Aynı anda ikinci "tara" yeni tarama başlatmaz, süren taramaya bağlanır.
- Sonuçta mail gövdesi yoktur; özet, gönderen, konu ve bağlantı vardır.
- Tarama Claude üyeliğinizi kullanır: çok sık tetiklemeyin (kullanım limiti için bkz. `GUNES_USAGE_*`).
- Elle test: `curl -X POST -H "x-api-key: ANAHTAR" https://gunes.ornek.com/hook/scan`
