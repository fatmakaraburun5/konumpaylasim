# Faz 13: Ani düşme / sert darbe algılama ("İyi misin? (15 sn)") ve Düşük Pil Tasarruf Modu

## 1. Mimari

```
modules/konum-fall (yerel, UI DIŞI iş parçacığı)            JS (React Native)
┌───────────────────────────────────────────────┐           ┌────────────────────────────────────────────┐
│ Android: SensorManager → HandlerThread        │  onFall   │ f13Services → fallStore.onCandidate         │
│   ivmeölçer (wake-up, 50 Hz, 2 sn toplu teslim)│ ────────► │ fallStore = core fallAlertReduce yürütücüsü│
│   + jiroskop → GyroTrack (zaman sıralama)     │ (yalnız   │   alarm_start / alarm_stop                 │
│ iOS: CMMotionManager → seri OperationQueue    │  aday)    │   send_sos → sosStore.send(origin 'fall',  │
│ FallDetector (core ile birebir, O(1), ayırmasız│           │              aynı op_id)                   │
│   SensorRing halka tampon)                    │           │   sms_fallback → Faz 9 SMS yedeği          │
└───────────────────────────────────────────────┘           │   suppress_detector → yerel sessiz süre    │
                                                            └────────────────────────────────────────────┘
pil olayları (expo-battery: seviye + şarj + işletim sistemi tasarrufu)
   → powerSaverRuntime (kalıcı `konum.power_saver.v1`, tek kuyruk) ← konum hattı (arka plan görevi, her örnek)
   → core powerSaverReduce → takip planı (en az 'low' bant), harita efektleri, ETA/adres aralığı, son nefes
```

Kuralların tek kaynağı core'dadır: `fallDetection.ts` (eşikler + akışlı dedektör + halka tampon + sentetik izler),
`fallAlert.ts` (15 sn durum makinesi), `powerSaver.ts` (giriş/çıkış, son nefes, politika). Yerel Kotlin/Swift
dedektörleri aynı aşama ve eşik adlarını kullanır; eşikler JS'den `configure` ile gönderilir (sınırlar
`validateFallThresholds` ile aynı).

## 2. Sensör filtresi (core `FALL_THRESHOLDS`, [Varsayım] sahada ayarlanacak)

| Aşama | Koşul |
| --- | --- |
| Serbest düşüş | \|a\| < 0,55 g, en az 80 ms, en çok 1,5 sn |
| Darbe | serbest düşüşten sonra 600 ms içinde \|a\| ≥ 2,8 g, en az 2 ardışık örnek; ya da serbest düşüşsüz \|a\| ≥ 6 g |
| Dönme | darbe tepe anı ± 250 ms içinde \|ω\| ≥ 4 rad/sn (halka tampondan geriye + ileriye bakış) |
| Elden düşen telefon | serbest düşüşte min \|a\| < 0,15 g VE darbe genişliği < 60 ms → ret |
| Doğrulama | darbeden 600 ms sonra 2 sn: örneklerin ≥ %80'i hareketsiz (\|\|a\|−1 g\| < 0,3, \|ω\| < 1 rad/sn) ve yön ≥ 30° değişmiş (≥ 6 g'de yön şartı yok) |
| Cooldown | aday sonrası 30 sn; geç aşama reddinde 5 sn; "İyiyim" sonrası 60 sn |

Reddedilenler (testli): telefon elden düştü, düşüp hemen kalktı, masaya vurma, oturma, yürüyüş.

## 3. "İyi misin? (15 sn)" durum makinesi (core `fallAlertReduce`)

```
idle ─detected─► countdown (deadline = an + 15 sn)    [alarm_start: titreşim döngüsü + sos_alarm bildirimi]
countdown ─İyiyim / İptal Et─► idle (+60 sn sessiz)   [alarm_stop, suppress_detector]  → gönderim YOK
countdown ─15 sn doldu─► sending(timeout)             [alarm_stop, send_sos]
countdown ─Yardım İste─► sending(help)                [alarm_stop, send_sos]
sending ─send_ok─► sent (Faz 4 "Uyarı gönderildi" ekranı devralır) ─SOS çözüldü─► idle
sending ─send_failed─► failed (çevrimdışıysa sms_fallback) ─retry (aynı op_id)─► sending
```

- Tek alarm: countdown/sending/sent/failed sürerken yeni aday yok sayılır; aynı `fall_id` ikinci kez alarm açmaz.
- İdempotent gönderim: `op_id` düşme anında üretilir, yeniden denemede değişmez → sunucu `runOp` aynı yanıtı döner.
  Ayrıca aktif SOS varken sunucu yeni belge açmaz (aynı `sos_id` tazelenir).
- Olaylar `fallStore.dispatch` içinde sırayla işlenir; "İyiyim" ile süre dolumu aynı anda gelirse ilk işlenen kazanır.
- Kalan süre mutlak `deadline`dan; uygulama öne gelince `tick` hemen çağrılır (arka planda geciken zamanlayıcı süreyi uzatmaz).
- Zamanlayıcı yalnızca countdown'da; çıkışta / kapatmada / sıfırlamada temizlenir, titreşim ve bildirim geri çekilir.

Paket (Faz 4 `sos_send`, `origin: 'fall'`, `fall: { reason, detected_at }`): tam koordinat (`lat`, `lng`), doğruluk,
okunabilir adres + harita bağlantısı, anlık pil yüzdesi ve şarj durumu. Push başlığı "ACİL: Ayşe düşmüş olabilir"
(Yardım İste'de "düştü ve yardım istiyor"); push gövdesinde koordinat YOK (Faz 4 kuralı). Alıcı kartı "DÜŞME ALARMI".
İstemci `origin: 'safe_return'` gönderemez (şema).

Çevrimdışı: Faz 9 kararı korunur — SMS yedeği açıksa mesaj uygulaması hazır dolu açılır; uygulama SMS'i kendisi
GÖNDERMEZ (`SEND_SMS` izni yok, Play politikası; iOS'ta zaten mümkün değil). SOS arka planda yeniden denenir, giderse
kart kendiliğinden "gönderildi"ye geçer.

## 4. Düşük Pil Tasarruf Modu (core `powerSaver.ts`)

- Otomatik: şarjda değil ve pil ≤ eşik (varsayılan %15; ayarlardan %10/15/20/25/30) → açık; eşik + 5'e çıkınca ya da şarjda
  kapanır. İşletim sistemi tasarruf modu açıksa da açık (ayarla kapatılabilir). "Şimdi aç" şarja kadar.
- Etki: takip matrisi en az 'low' bandı (aralıklar ≈ 2×, doğruluk bir kademe düşük); sabit + ön planda 60 sn / 30 m /
  5 dk kalp atışı; harita nabız halkaları durur; ETA 5 dk, adres 10 dk; widget/canlı sayaç fotoğraf indirmesi ertelenir;
  canlı sayaç nabzı 2 dk. SOS, Güvenli Dönüş ve düşme algılama kısılmaz.
- Son nefes: pil ≤ %3 ve şarjda değilken deşarj başına BİR KEZ (kalıcı bayrak; ön plan ve arka plan aynı kuyruktan
  geçtiği için iki kez olmaz): son doğrulanmış konum + zaman + pil diske yazılır (Faz 9 lastFix) ve tek paket zorla yayınlanır.
- Gösterge: haritada "🔋 Pil tasarrufu · %14 · ≤ %15" çipi (yalnızca açıkken); Gizlilik Merkezi → "Düşme algılama ve pil
  tasarrufu" ekranı (durum, eşik, kısılanlar listesi).

## 5. Dosyalar

- core: `fallDetection.ts`, `fallAlert.ts`, `powerSaver.ts`, `sos.ts` (origin `fall`), `trackingMatrix.ts` (`powerSaver`).
- yerel: `apps/mobile/modules/konum-fall` (Kotlin `FallDetector.kt` + `KonumFallModule.kt`, Swift `KonumFallModule.swift`).
- mobil: `state/fallStore.ts`, `state/powerSaverStore.ts`, `services/f13Services.ts`, `services/power/*`,
  `services/notifications/fallNotifications.ts`, `features/fall/FallCheckCard.tsx`, `features/power/*`,
  `app/(main)/safety-power.tsx`; konum hattı (`pipeline.ts`) tasarruf + son nefes.
- sunucu: `handlers/sos.ts`, `push.ts`, `docs.ts` (origin/fall alanları).
- testler: core `test/faz13.test.ts` (18), mobil `__tests__/faz13Mobile.test.ts` (6), sunucu `test/functions/faz13.test.ts`,
  web duman `e2e/faz13-smoke.cjs` (23 denetim).

## 6. Bilinen sınırlar / geçiş listesi

- [ ] Yerel modül derlenmedi (Xcode / Android SDK yok): ilk development build'de `prebuild` + cihazda doğrulama.
- [ ] Eşikler sentetik izlerle ayarlı; gerçek düşme / bırakma kayıtlarıyla sahada ince ayar gerekir.
- [ ] iOS: uygulama askıya alınmışsa (paylaşım yok, arka plan konum oturumu kapalı) sensör güncellemesi gelmez.
- [ ] Android: ekran kapalıyken algılama wake-up ivmeölçere bağlı (cihazların çoğunda var; yoksa uyku sırasında gecikir).
- [ ] Android 14+ tam ekran niyeti (USE_FULL_SCREEN_INTENT) kullanılmadı; uyarı `sos_alarm` kanalında heads-up bildirim.
- [ ] Sürüş sırasında (araç sarsıntısı) ayrıca bastırma yok [Varsayım: 15 sn geri sayım son güvence].
