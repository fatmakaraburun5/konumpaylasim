# Faz 14: Burada Buluşalım / Park Yerim pinleri, hava + gün batımı katmanı, kilit ekranı canlı çubuğu v2

## 1. Pinler (Faz 4 yer notları üzerine)

Pinler yeni bir koleksiyon değil; `place_notes` belgesine eklenen `pin` alanıdır (`core/mapPinSchema.ts`,
`core/mapPins.ts`). Aynı `place_note_upsert` / `place_note_delete` çağrıları, kurallar, süpürücü ve TTL kullanılır.

| Tür | Davranış |
| --- | --- |
| 👋 Burada Buluşalım (`meet`) | Haritada uzun bas / nokta kartı → başlık + kitle + kapsam. Kartta her katılımcı için "Ayşe · 6 dk · 450 m", 60 m içinde "geldi" (cihazda, kuş uçuşu + hız; ağ yok). |
| 🅿️ Park Yerim (`park`) | Haritadaki 🅿️ düğmesi: tek dokunuş, yalnızca sen, 1 gün. "Düzenle" ile araç / toplu taşıma / bisiklet, blok, kat, bölge / renk / kod, ipucu ve kitle. Kişi başına tek park pini (yenisi eskisini aynı işlemde siler, `replaced_ids`). |
| Kapsam | `timed` (süre seçimi), `session` (paylaşım bitince istemci siler; sunucu en çok 1 gün), `event` (etkinlik bitince / iptalde). |
| Kaldır | Kartta "Kaldır" tek dokunuş. |

Karşılıklı izin (`pinAudienceAllowed`, sunucuda zorunlu): park pini için sahibinin `location_view` vermiş olması;
buluşma pini için `location_view` verilmiş ya da arkadaştan `meetup_invite` alınmış olması. Görünmez Ol açıkken park
pini kitlesi boş kalır; Görünmez'e geçişte var olan park pinleri gizlenir (buluşma pini paylaşımda kalır).

## 2. Hava ve gün batımı (`core/weather.ts`, `core/sun.ts`)

- Arayüz: `WeatherProvider` (Open-Meteo → MET Norway yedeği), `WeatherStore` (AsyncStorage `konum.weather.v1`, en çok 24 hücre).
- Gizlilik ve maliyet: yalnızca 0,1° hücre merkezi gönderilir; hücre 30 dk taze, hata durumunda son önbellek 6 sa
  ("eski" işaretli); aynı anda tek istek; hatadan sonra 5 dk geri çekilme; Tasarruf Modu'nda yeni istek yok.
- Kurallar (`WEATHER_RULES`, [Varsayım]): yağış olasılığı ≥ %50 ve yağmur ≥ 0,3 mm / kar ≥ 0,1 mm; soğuk ≤ 5°; 3 sa içinde ≥ 6° düşüş.
- Yalnızca açık hava mekânında (ad / Places türü sezgisi), buluşma pininde ve rotada (en çok 3 nokta). Veri yoksa ikon gizli.
- Gün batımı NOAA formülüyle cihazda hesaplanır; plan gün batımından 90 dk önce / 45 dk sonra aralığındaysa 🌇, sonrası 🌙.
- Küçük ikon (pin kartı, etkinlik kartı, ETA kartı); dokununca kısa özet.

## 3. Kilit ekranı canlı çubuğu v2 (`core/liveActivity.ts`, Faz 12 genişletildi)

| Akış | İçerik | Biter |
| --- | --- | --- |
| `safe_return` | Güvenli Dönüş geri sayımı, "Güvendeyim" · "+15 dk" | güvende / alarm / iptal |
| `share` | Kalan paylaşım süresi (Faz 12) | süre / iptal / Görünmez / Mola |
| `friend_eta` | "Ayşe · Bahariye girişi · 6 dk" (45 dk içinde) | "Ayşe geldi" (4 dk) ya da sebepsiz kapanır |

Öncelik `safe_return > share > friend_eta`; ikinci akış `detail` satırında. Düğmeler `actions` listesiyle gelir
(iOS ActivityKit + Dynamic Island, Android sürekli bildirim). Gereksiz güncelleme yok: ETA yeniden hesabı en sık 15 sn,
yayın yalnızca varış ≥ 2 dk kayınca (imza).

## 4. Demo

Web önizlemede "FAZ 14 SENARYOLARI" paneli; duman testi `apps/mobile/e2e/faz14-smoke.cjs` (26 denetim).

## 5. Varsayımlar ve açık noktalar

- Açık hava algısı ad / tür sezgisi; soğuk eşiği 5°; arkadaş ETA'sı yalnızca 45 dk içinde.
- Open-Meteo ticari kullanımda lisans ister; ticari sürümde anahtar / sağlayıcı değişimi yalnızca `providers.ts`.
- Swift / Kotlin değişiklikleri bu ortamda derlenmedi.
