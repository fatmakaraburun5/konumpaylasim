# Faz 16: Firebase entegrasyonu ve canlıya geçiş

Bu belge üç şeyi bir arada verir: (1) soyut servislerin Firebase adaptörlerine nasıl bağlandığı ve ortam bayrağı,
(2) güvenlik kuralları, sunucu kuralları ve maliyet notları, (3) iOS / Android kurulum rehberi ve adım adım
**Canlıya Geçiş Kontrol Listesi**. Mağaza ayrıntıları için ayrıca `docs/RELEASE_CHECKLIST.md`.

`[Varsayım]` etiketli her şey gerçek proje açılınca doğrulanmalıdır.

---

## 1. Adaptör haritası ve veri akışı

Uygulama kodu servisleri arayüz üzerinden çağırır. Her arayüzün iki uygulaması var: native dosya (`x.ts`, Firebase)
ve web dosyası (`x.web.ts`, bellek içi demo sunucusu). Metro paketleyicisi platforma göre birini seçer; native pakete
demo kodu girmez (`__tests__/faz16AppEnv.test.ts` bunu her test turunda denetler).

| Alan | Arayüz / modül (apps/mobile/src) | Firebase adaptörü | Mock (web) |
|---|---|---|---|
| Kimlik, oturum | `services/firebase/authClient.ts` | Firebase Auth telefon girişi; Faz 10 `dsid` claim'li özel token; `device_register` / `device_heartbeat` / `device_revoke` | `authClient.web.ts` (kod 123456) |
| Callable çağrıları | `services/firebase/callTransport.ts` + `callables.ts` | `httpsCallable(functions('europe-west1'), ad)`; App Check token'ı otomatik; `op_id` ile idempotent | `callTransport.web.ts` → `demoServer().call()` |
| Canlı konum yayını | `firebase/publisher.ts`, `services/location/pipeline.ts` | RTDB `live/{alıcı}/{paylaşım}` tek düğüm üzerine yazma; `live_trail` yalnızca çevrimdışı kuyruk boşaltırken | `liveRepo.web.ts` |
| Canlı konum okuma | `firebase/liveRepo.ts`, `state/incomingStore.ts` | RTDB `onValue` (yalnızca kendi `live/{ben}` düğümü) | `liveRepo.web.ts` |
| Paylaşımlar, istekler, izinler, arkadaşlar | `sharesRepo`, `requestsRepo`, `grantsRepo`, `profileRepo` | Firestore `onSnapshot`, yalnızca okuma; yazma her zaman callable | `*.web.ts` |
| Etkinlik, buluşma, not, SOS, Güvenli Dönüş, bölgeler, cihazlar | `eventsRepo`, `meetupsRepo`, `placeNotesRepo`, `sosRepo`, `safeReturnRepo`, `zonesRepo`, `devicesRepo` | Firestore `onSnapshot` (kural: yalnızca üye / sahip) | `*.web.ts` |
| Push | `services/notifications/*` | FCM (`@react-native-firebase/messaging`) + `expo-notifications` kanalları; sunucu `functions/src/push.ts` (FCM HTTP v1, APNs başlıkları) | `push.web.ts` (simüle kilit ekranı) |
| Sunucu tetikleri | `backend/functions/src/index.ts` | Cloud Scheduler, Cloud Tasks, Firestore tetikleyicileri | demo sunucusunun zamanlayıcıları |

```
Telefon (A)                         Firebase (europe-west1 / eur3)                    Telefon (B)
-----------                         ------------------------------                    -----------
konum hattı ── seyreltme ──► RTDB live/B/share  ─(kural: share_acl aktif)──► onValue ─► harita
  (hareket matrisi, pil,           ▲
   noteKey tekilleştirme)          │ ACL aynası (share_acl_reconciler)
                                   │
düğmeler ── callable ──► Cloud Functions ── transaction ──► Firestore ──► onSnapshot ─► durum kartları
                              │
                              ├── Cloud Tasks (süre dolumu, Güvenli Dönüş, fotoğraf silme)
                              ├── Scheduler (1 dk bakım, 15 dk duraksama, günlük pasif hesap)
                              └── FCM ──────────────────────────────────────────────► bildirim
```

İş mantığı (`packages/core`) Firebase'i hiç bilmez: aynı saf fonksiyonlar sunucuda, istemcide ve demo sunucusunda
çalışır (ör. `contactDelivery`, `signalBadgeOf`, `trackingMatrix`).

## 2. Ortam bayrağı: `APP_ENV` = mock | staging | production

| | mock | staging | production |
|---|---|---|---|
| Ne için | geliştirme, web önizleme, demo APK | iki cihazlı canlı test | mağaza |
| Firebase | yok: web'de demo sunucusu, native'de Local Emulator Suite (`demo-konum`) | ayrı gerçek proje `konum-staging` [Varsayım] | `konum-prod` [Varsayım] |
| Paket / Bundle ID | `com.konumpaylasim.app.dev` | `com.konumpaylasim.app.staging` | `com.konumpaylasim.app` |
| Görünen ad | Konum Dev | Konum Test | Konum |
| Yapılandırma dosyaları | `apps/mobile/firebase/mock/` (depoda, sahte) | `firebase/staging/` (depoya girmez) | `firebase/production/` (depoya girmez) |
| App Check | emülatör | debug sağlayıcısına izin (geliştirme derlemesi) | Play Integrity / App Attest, debug YASAK |
| Test telefon numaraları | gerekmez | açık (+90 555 000 00 01 / 02, kod 123456) | kapalı |
| EAS profili | `development` | `staging` | `production` |

Varsayılan `mock`: ortam unutulursa uygulama gerçek veriye hiç dokunmaz.

**Mock sızıntısına karşı beş kapı:**

1. **Derleme anı** (`apps/mobile/config/appEnv.js`, `app.config.ts`). staging ve production'da şunlar derlemeyi
   durdurur: `FIREBASE_PROJECT_ID` yok ya da `demo-` ile başlıyor, yapılandırma dosyası başka projeye ya da başka
   paket kimliğine ait, `EXPO_PUBLIC_USE_EMULATORS=1`. production'da ayrıca App Check debug token'ı, eksik Maps
   anahtarı, yer tutucu `LINK_DOMAIN`, eksik `APPLE_TEAM_ID`, eksik gizlilik / KVKK bağlantısı.
2. **Çalışma anı** (`src/lib/appEnv.ts`, `services/firebase/init.ts`). İlk Firebase çağrısından önce
   `getApp().options.projectId` derlemede beklenen projeyle karşılaştırılır. mock emülatörsüz, staging / production
   emülatörle açılmaz. Kural tutmazsa `ensureFirebase()` hata verir, uygulama hiçbir yere yazmaz.
3. **Demo sunucusu** (`init.web.ts`). Yalnızca `mock`'ta başlar; web önizleme derlemesi (`npm run web:export`)
   dışarıdan ne verilirse verilsin `APP_ENV=mock` ile derlenir.
4. **Native paket testi**. `*.web.ts(x)` dışındaki hiçbir dosya `src/demo/` içinden bir şey içe aktaramaz
   (yalnızca native'de çocukları olduğu gibi döndüren `DemoShell` hariç).
5. **Sunucu** (`backend/functions/src/deployEnv.ts`). `functions/.env.staging` / `.env.production` `DEPLOY_ENV`
   ve `EXPECTED_PROJECT_ID` verir. Yanlış projeye yanlış dosya, production'da `APP_CHECK_ENFORCE=false`,
   `VERIFICATION_MOCK_OK=true`, sahte SMS / e-posta sağlayıcısı ya da yer tutucu alan adı varsa `firebase deploy`
   fonksiyon keşfinde DURUR. Hosting de production'da yer tutucu AASA / assetlinks ile durur.

## 3. Güvenlik kuralları

Kurallar `backend/firestore.rules`, `backend/database.rules.json`, `backend/storage.rules`; emülatör testleri
`backend/test/rules/`. Faz 16'da kurallar değişmedi; aşağıdaki özet canlıya geçmeden önce okunacak denetim listesidir.

- **Varsayılan kapalı.** Firestore'un son kuralı `match /{document=**} { allow read, write: if false; }`. Açık
  okuma ya da yazma yok.
- **İstemci Firestore'a yazmaz.** Tek istisna kendi FCM token'ı (`devices/{uid}/tokens`, alan doğrulamalı). Her şey
  callable'dan geçer: kimlik, App Check, arkadaşlık, **yönlü izin** (`permission_grants/{veren}_{alan}`), Görünmez Ol,
  engel, hız sınırı ve `op_id` tekrarı sunucuda denetlenir.
- **Okuma yalnızca taraflara.** Profil ve alt koleksiyonlar yalnızca sahibine; paylaşım, istek, izin, not, SOS,
  buluşma yalnızca iki tarafa ya da üye listesine; etkinlik yalnızca `member_ids` içindekilere. Sunucuya özel
  koleksiyonlar (`widget_tokens`, `photo_proofs`, `revoked_devices`, `recovery_*`, `verification_challenges`)
  istemciye tamamen kapalı.
- **İptal edilen cihaz hiçbir şey okuyamaz.** Firestore `deviceOk()` ve RTDB `revoked_devices` aynası, kara
  listedeki `uid_dsid` için tüm okuma / yazmayı keser.
- **Canlı konum (RTDB).** Alıcı yalnızca kendi `live/{ben}` düğümünü okur. Gönderen yalnızca `share_acl` aktifken,
  süre dolmamışken, doğru alıcıya, `server_ts === now` ve zaman penceresi içinde yazabilir. Süre dolduğu an kural
  yazmayı keser, sunucu taramasını beklemez. Görünmez Ol ve Mola paylaşımları sunucuda bitirir ya da paketi siler.
- **Storage.** Avatar yalnızca sahibine yazılır; anlık fotoğraf istemciye kapalı, imzalı URL ile 1 saat.
- **App Check** production'da Firestore, RTDB, Storage ve callable'larda zorunlu (konsolda "Zorunlu kıl" açılmalı,
  §6 adım 9).

## 4. Maliyet ve performans

Okuma / yazma / çağrı sayısını sınırlayan mekanizmalar zaten kodda; canlıda değiştirilmemeleri gereken eşikler:

| Mekanizma | Yer | Etki |
|---|---|---|
| Hareket matrisi (durağan / yürüme / araç), geofence uykusu | core `trackingMatrix.ts`, Faz 3 | Durağanken GPS kapalı, yayın seyrek |
| Anlamlı değişim eşiği + `noteKey` tekilleştirme | `services/location/pipeline.ts` | Aynı konum tekrar yazılmaz; yalnızca sinyal ipucu (Faz 15) değişince zorlanır |
| Düşük Pil Tasarruf Modu, %15 pil kuralı | Faz 13, Faz 3 | Pil düşükken aralık uzar |
| RTDB tek düğüm üzerine yazma | `live/{alıcı}/{paylaşım}` | Liste büyümez; okuma = tek düğüm |
| Çevrimdışı kuyruk toplu boşaltma | `services/outbox`, `live_trail` | Bağlantı dönünce tek seferde, 24 sa budama |
| Dinleyiciler yalnızca kendi kapsamına | tüm `*Repo.ts` | Sorgular `member_ids array-contains` + `status` filtresiyle |
| TTL politikaları | `firestore.indexes.json` `purge_at` alanları | Biten kayıtlar otomatik silinir (silme ücreti yok) |
| Fonksiyon tavanları | `MAX_INSTANCES = 20`, zamanlayıcılar `maxInstances: 1` | Kaçak ölçeklenme yok |
| Maps vekili kotası | `MAPS_DAILY_BUDGET`, sunucu önbelleği | Routes / Geocoding faturası sınırlı |
| Kişi bildirimi (Faz 15) | `push.ts` `contactDeliveryFor` | Profil yalnızca rutin / doğrudan türlerde okunur |

Canlıya geçmeden önce: Google Cloud Billing'de iki projeye de **bütçe uyarısı** (ör. aylık %50 / %90 / %100),
Firebase konsolunda RTDB ve Firestore kullanım grafiklerinin ilk hafta günlük takibi. Kaba hesap: aktif paylaşım
başına RTDB yazımı ≈ hareket hâlinde 15–30 sn'de bir, durağanken birkaç dakikada bir [Varsayım: sahada ölçülecek].

## 5. Kritik sunucu kuralları (Cloud Functions)

| Kural | Nasıl | Yer |
|---|---|---|
| Paylaşım süresi dolumu | Her süreli sürüm için `expires_at` anına Cloud Tasks görevi (`shareexpirytask`); dakikalık `share_expiry_sweeper` yedek; RTDB kuralı yazmayı zaten tam süresinde keser | `handlers/sweeper.ts`, `tasks.ts` |
| QR bağlantısı süresi | Aynı kuyruk `{link_id, version}` | `handlers/links.ts` |
| Güvenli Dönüş zaman aşımı | Cloud Tasks `{safe_return_id, at}` (due → "Güvende misin?", alarm → kişilere SOS kanalı); süpürücü yedeği | `handlers/safeReturn.ts` |
| Oturum / token iptali (Aktif Cihazlar) | `device_revoke`: `revoked_devices/{uid}_{dsid}` + RTDB aynası + sessiz `session_revoked` push; kurallar anında keser, callable'lar `session_revoked` döner | `handlers/devices.ts`, `callable.ts` |
| Hesap silme | Tüm belgeler, izinler, onaylar; `revokeRefreshTokens` | `handlers/user.ts` |
| Duraksayan paylaşım | 15 dk'da bir `resume_tracking` sessiz push, ikinci kaçırmada görünür bildirim | `handlers/watchdog.ts` |
| Etkinlik aşamaları, hatırlatmalar | dakikalık `event_sweeper` | `handlers/events.ts` |
| ACL tutarlılığı | `share_acl_reconciler`, `link_acl_reconciler` (yeniden denemeli), 5 dk'da bir tam denetim | `acl.ts`, `linkAcl.ts` |

## 6. Firebase projelerinin kurulumu (konsol)

Her iki proje (`konum-staging`, `konum-prod`) için aynı adımlar. Proje kimliği başka olursa `.firebaserc`,
`functions/.env.<ortam>` (`EXPECTED_PROJECT_ID`, `LINK_DOMAIN`) ve mobil `FIREBASE_PROJECT_ID` buna göre değişir.

1. Firebase konsolu → Proje ekle. Google Analytics kapalı (gerekmiyor). Plan: **Blaze** (Cloud Functions, Tasks,
   Scheduler için zorunlu).
2. **Authentication → Başlayın** (önce bu; yoksa bazı CLI adımları projeyi geri dönüşsüz Identity Platform'a
   yükseltir) → Oturum açma yöntemi → **Telefon** açık. staging'de "Test için telefon numaraları": +90 555 000 00 01
   ve 02, kod 123456. production'da test numarası yok. Ayarlar → yetkili alan adları: `<proje-id>.web.app`.
3. **Firestore** → Veritabanı oluştur → konum **eur3 (Avrupa)** [Varsayım: KVKK veri yerleşimi], üretim modu.
4. **Realtime Database** → örnek oluştur → **europe-west1**. Örnek adı `<proje-id>-default-rtdb` olmalı
   (`.firebaserc` hedefi `live`).
5. **Storage** → başlat (aynı bölge).
6. Google Cloud konsolu → API'ler: Cloud Functions, Cloud Build, Artifact Registry, Cloud Tasks, Cloud Scheduler,
   Secret Manager, Eventarc, Routes API, Geocoding API etkin.
7. **Secret Manager** (her proje): `PHONE_HMAC_PEPPER` (en az 32 rastgele karakter, iki projede FARKLI) ve
   `GOOGLE_MAPS_SERVER_KEY`. Komut: `firebase functions:secrets:set PHONE_HMAC_PEPPER --project staging`.
8. Proje ayarları → **Uygulamalarınız**: iOS uygulaması (bundle ID ortamın kimliği), Android uygulaması (paket adı
   + SHA-1 ve SHA-256, §8). Yapılandırma dosyalarını indirip `apps/mobile/firebase/<ortam>/` altına koyun.
9. **App Check**: Android → Play Integrity, iOS → App Attest (DeviceCheck yedeği). staging'de zorlamayı kapalı
   bırakın (yan yüklenen APK geçemez; `.env.staging` `APP_CHECK_ENFORCE=false`). production'da Firestore, RTDB,
   Storage ve Functions için **Zorunlu kıl**.
10. **Cloud Messaging**: iOS için APNs kimlik doğrulama anahtarı (`.p8`) yükleyin (§7).
11. Hizmet hesabı: Proje ayarları → Hizmet hesapları → yeni özel anahtar. Bu hesaba IAM'de **Sahip** rolü
    (fonksiyon yüklemesi IAM ve secret izinlerini ayarlar; Editor yetmez). JSON'u sohbete yapıştırmayın: GitHub
    depo ayarları → Environments → `staging` / `production` → secret `FIREBASE_SERVICE_ACCOUNT`.
12. GitHub Environments değişkenleri (vars): `APP_BUNDLE_ID`, `APPLE_TEAM_ID`, `ANDROID_SHA256_CERTS`.
    production ortamına "Required reviewers" ekleyin.
13. Yükleme: Actions → **Firebase yükleme** → ortam `staging`, `all`. production için `confirm` alanına `CANLI`.
    İş akışı önce core + kural + sözleşme testlerini çalıştırır, sonra yükler.

## 7. iOS kurulumu

1. Apple Developer hesabı (yıllık ücretli), Team ID → `APPLE_TEAM_ID`.
2. Identifiers: `com.konumpaylasim.app`, `.staging`, `.dev` ve her biri için widget hedefi `<id>.widgets`.
   Yetenekler: **Push Notifications**, **Time Sensitive Notifications**, **App Groups** (`group.<id>`),
   **Associated Domains** (`applinks:<LINK_DOMAIN>`), **App Attest**. Critical Alerts için Apple'a ayrı başvuru
   (developer.apple.com/contact/request/notifications-critical-alerts-entitlement); onay gelince mobilde
   `IOS_CRITICAL_ALERTS=1` ve sunucuda `SOS_CRITICAL_ALERTS=1`, birlikte.
3. Keys → yeni anahtar → **Apple Push Notifications service (APNs)** → `.p8` indir (bir kez indirilir). Firebase →
   Proje ayarları → Cloud Messaging → Apple uygulaması → APNs kimlik doğrulama anahtarı: `.p8`, Key ID, Team ID.
   Aynı anahtar iki projeye de yüklenebilir.
4. `GoogleService-Info.plist` → `apps/mobile/firebase/<ortam>/`. Derleme, plist'teki `BUNDLE_ID` ve `PROJECT_ID`'yi
   denetler.
5. Arka plan modları `location`, `remote-notification` ve Live Activities `app.config.ts`'te hazır. SOS sesi
   `sos_alarm.wav` ve Faz 15 kişi sesleri pakete `expo-notifications` eklentisiyle girer.
6. Derleme: `eas build -p ios --profile staging` (TestFlight iç test) → iki cihazlı test → `--profile production`.

## 8. Android kurulumu

1. Paket adları ortama göre (§2). Firebase'e her paket ayrı Android uygulaması olarak eklenir.
2. **SHA parmak izleri** (telefon girişi ve App Check için zorunlu):
   - Yükleme anahtarı: `keytool -list -v -keystore upload.jks -alias upload` → SHA-1 ve SHA-256.
   - Play App Signing anahtarı: Play Console → Kurulum → Uygulama bütünlüğü → Uygulama imzalama → SHA-1 / SHA-256.
   - EAS kullanılıyorsa: `eas credentials -p android`.
   İkisini de Firebase Android uygulamasına ekleyin, sonra `google-services.json`'ı YENİDEN indirin.
   `ANDROID_SHA256_CERTS` (assetlinks): Play imzalama + yükleme anahtarının SHA-256'sı, virgülle.
3. `google-services.json` → `apps/mobile/firebase/<ortam>/`. Derleme, dosyadaki `package_name` ve `project_id`'yi
   denetler.
4. **FCM bildirim kanalları** (uygulama ilk açılışta kurar; Android'de kanal sesi sonradan değişmez):

   | Kanal | Önem | Ses / özellik | Kullanım |
   |---|---|---|---|
   | `sos_alarm` | MAX | `res/raw/sos_alarm`, Rahatsız Etme'yi aşar (kullanıcı izni), uzun titreşim, kilit ekranında açık | SOS, Güvenli Dönüş alarmı, düşme |
   | `safe_return` | HIGH | varsayılan ses | "Güvende misin?" (sahibe) |
   | `movement` | HIGH | heads-up | yola çıktı, bölge, 200 m yaklaşma |
   | `ping` | HIGH | | Buradayım / Yoldayım |
   | `location_requests` | HIGH | eylemli | Konum İste |
   | `events`, `event_reminders` | HIGH | | etkinlik |
   | `security` | HIGH | | yeni cihaz girişi |
   | `contact_quiet` | LOW | sessiz | Faz 15 sessiz kişi |
   | `contact_hi_default/chime/bell/pulse` | HIGH | özel ses | Faz 15 öne çıkan kişi |

5. İzinler `app.config.ts`'te (arka plan konumu, ön plan servisi `location` türü, bildirim, Rahatsız Etme erişimi,
   kamera, rehber okuma, takvim). SMS izni BİLEREK yok.
6. Derleme: `eas build -p android --profile staging` (APK) → test → `--profile production` (AAB, Play iç test kanalı).

## 9. Ortam değişkenleri ve API anahtarı kısıtlamaları

**Mobil (EAS ortam değişkenleri, ortam başına):**

| Değişken | Gizli mi | Not |
|---|---|---|
| `APP_ENV` | hayır | eas.json profili verir |
| `FIREBASE_PROJECT_ID` | hayır | `konum-staging` / `konum-prod` |
| `GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICE_INFO_PLIST` | dosya | EAS "file" secret; yoksa `firebase/<ortam>/` |
| `GOOGLE_MAPS_IOS_API_KEY`, `GOOGLE_MAPS_ANDROID_API_KEY` | evet (pakete girer, kısıtlamayla korunur) | aşağıda |
| `LINK_DOMAIN` | hayır | `<proje-id>.web.app` |
| `APPLE_TEAM_ID` | hayır | |
| `PRIVACY_POLICY_URL`, `KVKK_NOTICE_URL` | hayır | https, Gizlilik Merkezi'nde bağlantı olarak görünür |
| `IOS_CRITICAL_ALERTS` | hayır | Apple onayı gelince 1 |
| `EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN` | evet | yalnızca staging geliştirme derlemesi; production'da derleme durur |

**Sunucu:** `functions/.env.<ortam>` (depoda, gizli değil) + Secret Manager (`PHONE_HMAC_PEPPER`,
`GOOGLE_MAPS_SERVER_KEY`, SMS / e-posta sağlayıcı anahtarları).

**Anahtar kısıtlamaları (Google Cloud → API'ler ve Hizmetler → Kimlik bilgileri):**

- iOS Maps anahtarı: Uygulama kısıtı "iOS uygulamaları" → bundle ID; API kısıtı yalnızca **Maps SDK for iOS**.
- Android Maps anahtarı: "Android uygulamaları" → paket adı + SHA-1 (yükleme + Play imzalama); API kısıtı yalnızca
  **Maps SDK for Android**.
- Sunucu anahtarı: uygulama kısıtı yok (Cloud Functions çıkış IP'si sabit değil), API kısıtı yalnızca **Routes API**
  ve **Geocoding API**; yalnızca Secret Manager'da durur, istemciye hiç gitmez.
- Firebase'in otomatik oluşturduğu "API key (auto created by Firebase)" anahtarları: API kısıtı Firebase API'leri
  (Identity Toolkit, Token Service, Firebase Installations, FCM Registration, Firestore, RTDB, App Check) ile
  sınırlandırılabilir [Varsayım: doğrulanmalı, yanlış kısıt girişi bozar]. Asıl koruma kurallar ve App Check.
- Her anahtara ayrı **kota** (Routes / Geocoding günlük üst sınır) ve faturalama uyarısı.

## 10. KVKK ve gizlilik

- Gizlilik politikası ve KVKK aydınlatma metni herkese açık https adresinde yayımlanmalı (`PRIVACY_POLICY_URL`,
  `KVKK_NOTICE_URL`; üretim derlemesi bunlar olmadan durur). Uygulama içi onay metni Faz 8 (`consents/{sürüm}`, metin
  SHA-256'sı); metin değişince sürüm artırılır, kullanıcı yeniden onaylar.
- Metinlerdeki `[Şirket unvanı]` vb. yer tutucular hukukçu onayıyla doldurulmalı. Veri sorumlusu bilgisi, VERBİS
  kaydı gerekip gerekmediği hukukçuya sorulmalı [Varsayım].
- Veri yerleşimi: Firestore eur3, RTDB / Functions europe-west1. Yurt dışı aktarım (Google, Apple / Google push
  altyapısı) aydınlatma metninde belirtilmeli.
- Minimizasyon: konum geçmişi tutulmaz, `live_trail` 24 sa, biten kayıtlar TTL ile 7 gün, anlık fotoğraf 1 sa;
  hesap silme her şeyi siler. Mağaza veri formları bu listeyle doldurulur (`RELEASE_CHECKLIST.md` §8).

## 11. Mağaza izin gerekçeleri

Uygulama içi metinler `app.config.ts`'te (konum, her zaman konum, hareket, kamera, rehber, takvim). Ek olarak:

- **Google Play, arka plan konumu beyanı**: Play Console → Uygulama içeriği → Konum izinleri. Gerekçe: "Kullanıcı
  paylaşım başlattığında, seçtiği kişilere ve seçtiği süre boyunca, ekran kapalıyken de canlı konum iletilir;
  paylaşım bitince takip durur." 30 sn'lik video: paylaşım başlatma → arka plana alma → karşı telefonda konumun
  güncellenmesi → paylaşımın bitmesi. Uygulama içi açıklama ekranı (Faz 7 izin akışı) sistem isteminden ÖNCE
  gösterilir.
- **Play, ön plan servisi türü `location`** beyanı (Android 14+): aynı gerekçe + video.
- **Play Veri güvenliği formu** ve **App Store Gizlilik etiketleri**: hassas konum (uygulama işlevi, paylaşılır:
  yalnızca seçilen kişilerle), telefon numarası, fotoğraf (isteğe bağlı), cihaz kimliği (push). İzleme yok, reklam yok.
- **App Store inceleme notu**: test hesabı (staging test numarası değil, production'da inceleme için ayrılmış gerçek
  numara ya da Apple'a özel numara) ve "Her zaman" konumun neden gerektiği. Critical Alerts kullanılıyorsa onay yazısı.

## 12. İki cihazlı canlı test (staging)

Cihaz A: Android (staging APK). Cihaz B: iPhone (TestFlight staging). İki farklı test numarası.

| # | Adım | Beklenen |
|---|---|---|
| 1 | İki cihazda kurulum, ilk açılış izin akışı, KVKK onayı | İzin istemleri açıklama ekranından sonra; onaysız harita açılmaz |
| 2 | Telefonla giriş (test numarası, 123456) | Profil oluşur, cihaz "Aktif Cihazlar"da görünür |
| 3 | A davet koduyla B'yi ekler, B kabul eder | Arkadaşlık var ama konum GÖRÜNMEZ (yönlü izin yok) |
| 4 | A, B'ye "konumu görme" izni verir; B, A'ya vermez | Yalnızca B, A'yı görebilir |
| 5 | A 15 dk paylaşım başlatır | B'de birkaç saniye içinde işaretçi; A arka plandayken ve ekran kapalıyken de güncellenir |
| 6 | A yürür / araçla gider, sonra durur | Durağanken güncelleme seyrekleşir (pil); "yola çıktı" bildirimi B'ye |
| 7 | Süre dolar | A'nın yayını tam süresinde kesilir, B'de işaretçi kalkar |
| 8 | A Görünmez Ol → tekrar görünür | Paylaşım biter, görünür olunca kendiliğinden AÇILMAZ |
| 9 | A Mola (15 dk) | B'de "Mola" rozeti, sinyal rozeti çıkmaz |
| 10 | A uçak modu 3 dk → kapat | B'de "Sinyal zayıf / Kapalı alan", dönünce "Yeniden canlı"; kuyruktaki noktalar gelir |
| 11 | B, A'yı "Sessiz kişi" yapar; A hareket eder, ping atar | Hareket bildirimi gelmez, ping sessiz düşer |
| 12 | A SOS (basılı tut, geri sayım) | B'de `sos_alarm` sesi, sessiz kişi olsa bile; Rahatsız Etme açıkken de (izin verildiyse) |
| 13 | A Güvenli Dönüş 15 dk, check-in yapmaz | Sahibe "Güvende misin?", süre sonunda B'ye alarm |
| 14 | A internet yokken SOS | SMS yedeği ekranı, mesaj uygulaması açılır |
| 15 | A QR bağlantısı oluşturur, B'nin tarayıcısında açılır | `<proje-id>.web.app/s/...` salt okunur harita; iptalde anında kapanır; uygulama kuruluysa uygulama açılır |
| 16 | A ikinci bir cihazda oturum açar, birinci cihazdan "Aktif Cihazlar" → kapat | Kapatılan cihaz hemen oturumdan düşer, okuma yapamaz |
| 17 | Etkinlik oluştur, oyla, kesinleştir, Takvime Ekle | B'de davet ve aşama bildirimleri, takvim kaydı |
| 18 | Hesap sil (B) | A'da arkadaşlık ve paylaşımlar kalkar |
| 19 | Firebase konsolu: Functions günlükleri, RTDB / Firestore kullanım | Hata yok; okuma / yazma beklenen düzeyde |

## 13. Canlıya geçiş kontrol listesi

**Proje ve sunucu**
- [ ] İki proje açıldı (Blaze), bölgeler eur3 / europe-west1, Authentication başlatıldı, Telefon açık
- [ ] RTDB örnek adları `.firebaserc` hedefleriyle aynı
- [ ] Secret Manager: `PHONE_HMAC_PEPPER` (projeler arasında farklı), `GOOGLE_MAPS_SERVER_KEY`
- [ ] `functions/.env.production`: `EXPECTED_PROJECT_ID`, `LINK_DOMAIN`, gerçek `SMS_PROVIDER` / `EMAIL_PROVIDER`
- [ ] GitHub Environments: `FIREBASE_SERVICE_ACCOUNT`, `APP_BUNDLE_ID`, `APPLE_TEAM_ID`, `ANDROID_SHA256_CERTS`; production'da onaylayıcı
- [ ] staging yüklemesi yeşil; kurallar ve sözleşme testleri iş akışında geçti
- [ ] TTL politikaları etkin (konsol → Firestore → TTL; `purge_at`)
- [ ] Bütçe uyarıları ve Maps kotaları

**İstemci**
- [ ] iOS: bundle ID'ler, yetenekler, APNs `.p8` iki projeye, App Attest, (varsa) Critical Alerts onayı
- [ ] Android: paketler, SHA-1 / SHA-256 (yükleme + Play imzalama), yeniden indirilmiş `google-services.json`
- [ ] Maps anahtarları kısıtlı (bundle / paket + SHA-1, tek API)
- [ ] `PRIVACY_POLICY_URL`, `KVKK_NOTICE_URL` yayında; KVKK metni hukukçu onaylı
- [ ] `eas build --profile production` kapılardan geçiyor

**Doğrulama**
- [ ] §12 iki cihazlı testin 19 adımı staging'de geçti
- [ ] Universal Links / App Links: `https://<alan>/.well-known/apple-app-site-association` ve `assetlinks.json` gerçek değerlerle
- [ ] production'da App Check "Zorunlu kıl" açık; test numaraları kaldırıldı
- [ ] Mağaza formları (konum beyanı + video, veri güvenliği, gizlilik etiketleri, inceleme notu)

## 14. Açık kalanlar

- **SMS / e-posta ikinci adım sağlayıcısı yazılmadı** (`backend/functions/src/verification/providers.ts`: netgsm /
  twilio_verify, sendgrid / gmail_api). production sunucu kapısı bu yüzden BİLEREK durur. staging'de kurtarma
  e-postası eklemeden test edilebilir (Firebase telefon girişi bundan bağımsız).
- Proje kimlikleri `konum-staging` / `konum-prod` ve paket kimliği `com.konumpaylasim.app` [Varsayım]; kimlik alınmışsa
  `.firebaserc`, `.env.*`, `config/appEnv.js` güncellenir.
- Native derleme bu ortamda yapılmadı; ilk `eas build` ile doğrulanmalı (RNFB 27 dinamik framework, Google Maps pod).
- Yerel `apps/mobile/firebase/mock/` dosyaları sahte: emülatör dışında hiçbir projeye bağlanmaz.
