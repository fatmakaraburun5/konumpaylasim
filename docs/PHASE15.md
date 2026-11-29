# Faz 15: Tünel / metro "Sinyal zayıf / Kapalı alan" rozeti ve kişi bazlı bildirim sesi / sessiz kişi

İstekteki 1–3. maddeler (Burada Buluşalım / Park Yerim pinleri, hava + gün batımı katmanı, kilit ekranı canlı
çubuğu) Faz 14'te yapıldı: bkz. [`PHASE14.md`](PHASE14.md). Bu faz 4. ve 5. maddeleri ekler.

## 1. Tünel / metro / kapalı alan son durum rozeti (`core/signalGap.ts`)

```
gönderen konum hattı                              alıcı (incomingStore → FriendMarker / IncomingStrip)
 her örnek: signalHintOf(doğruluk, önceki, hız)    Faz 3 receiverStatus (hb'ye göre) + paket sig / brk
   under: hareket + doğruluk ≥150 m ya da 4× sıçrama   → signalBadgeOf
   weak : doğruluk ≥100 m                               gap       "📶 Sinyal zayıf / Kapalı alan"
 ipucu değişince yayın zorlanır (sig alanı)              + "Son güncelleme 14:05 · 3 dk önce" (son bilinen noktada)
 mola: brk = mola bitişi                                recovered "✓ Yeniden canlı" (ilk 60 sn)
```

| Kural | Değer |
| --- | --- |
| Rozet ne zaman | Faz 3 durumu `delayed` / `offline_suspected`, ya da gönderen ipucu bıraktı ve beklenen aralık (`hb`) geçti |
| Ne zaman YOK | Mola (`brk` ileride), 30 dk'dan uzun sessizlik (ipucu varsa 90 dk) → Faz 3 "Bağlantısı kopmuş olabilir" [Varsayım], paylaşım bitti / Görünmez (paket zaten silinir) |
| Görünüm | Pin soluklaşmaz (kişi durmadı), etiket "Sinyal zayıf / Kapalı alan", ikinci satır son güncelleme zamanı; üst şeritte aynı metin |
| Toparlanma | Yeni paket gelince durum `live`, rozet kalkar; ilk dakika "Yeniden canlı" |
| Paket | İsteğe bağlı `sig` (`weak` / `under`) ve `brk` (≤ 31 dk ileri); RTDB kuralları ve sözleşme testi güncellendi; bağlantı (QR) izleyicilerine gitmez |

Yeniden çizim maliyeti: rozet mevcut 1 sn'lik alıcı saatinden hesaplanır, yeni dinleyici / ağ isteği yok. Native
işaretçide bit eşlem yalnızca rozet türü ya da son nokta değişince yeniden çizilir.

## 2. Kişi bazlı bildirim: Öne çıkar + özel ses / Sessiz kişi (`core/contactNotify.ts`)

Kayıt: `users/{ben}.contact_prefs[arkadaş]` (yalnızca sahibi okur, yalnızca `contact_pref_set` yazar; normal = kayıt
silinir; en çok 200 kişi). Tercih izinlere, paylaşıma ve karşı tarafa dokunmaz; karşı taraf bir şey görmez.

| Kademe | Bildirimler | Sessiz kişi | Öne çıkar |
| --- | --- | --- | --- |
| critical | SOS, Güvendeyim, SOS görüldü, Güvenli Dönüş başladı / bitti / alarm | her zaman çalar | değişmez (SOS alarm sesi kalır) |
| routine | yola çıktı, bölge giriş / çıkış, 200 m yaklaşma, düşük pil, paylaşım başladı, yanıtlar | hiç gönderilmez | özel ses + iOS time-sensitive |
| direct | ping, buluşma önerisi, konum isteği, izin isteği, etkinlik daveti | sessiz (afiş / ses yok, listede durur) | özel ses |
| system | widget, oturum, yeni cihaz, hatırlatmalar | dokunulmaz | dokunulmaz |

- Sunucu: `sendPushToUser` her push'ta `contactDelivery` uygular (kritik / sistem türlerinde belge okunmaz),
  `adjustPushForContact` Android kanalını (`contact_quiet` / `contact_hi_<ses>`) ve iOS `sound` + `interruption-level`'ı
  ayarlar, `data.cn` ile işaretler.
- İstemci `NotificationSoundManager` (`services/notifications/contactSounds.ts`): kanalları kurar, ön plan sunumunda ve
  yerelde gösterilen bildirimlerde (Android veri-only konum isteği, bölge olayı) aynı kuralı uygular.
- Sesler: `assets/sounds/konum_chime.wav`, `konum_bell.wav`, `konum_pulse.wav` (Çan / Zil / Nabız; expo-notifications
  `sounds`). Sessiz süre: 1 sa / 8 sa / süresiz.
- Ekran: Arkadaşlar > kişi > "Bildirimler" kartı (Normal · Öne çıkar + ses · Sessiz kişi + süre).

## 3. Demo

Web önizlemede "FAZ 15 SENARYOLARI": Ayşe metroya girsin / sinyali gelsin / molaya çıksın, Mehmet'i sessize al,
Mehmet yola çıksın (bastırılan sayaç), Mehmet ping, Ayşe'yi öne çıkar, Ayşe ping, kişi ekranı. Duman testi
`apps/mobile/e2e/faz15-smoke.cjs` (25 denetim).

## 4. Varsayımlar ve açık noktalar

- Tünel algısı doğruluk sıçraması + hız sezgisi; gerçek metro / tünel kayıtlarıyla eşik ayarı gerekir.
- 30 dk'yı aşan sessizlik tünel sayılmaz.
- Cihazda ses önizlemesi yok (web demoda tarayıcı tonu çalar); seçilen ses ilk bildirimde duyulur.
- Android'de kullanıcı kanal sesini sistem ayarından değiştirebilir; uygulama kanalı yeniden kurmaz.
- Native kod (kanallar, ses dosyaları) bu ortamda derlenmedi.
