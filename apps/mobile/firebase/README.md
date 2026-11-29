# Firebase yapılandırma dosyaları (ortam başına)

`APP_ENV` (mock | staging | production) hangi klasörün kullanılacağını seçer (bkz. `config/appEnv.js`, `docs/GO_LIVE.md`).

| Klasör | Proje | Paket / Bundle ID | Depoda mı? |
|---|---|---|---|
| `mock/` | `demo-konum` (yalnızca Local Emulator Suite) | `com.konumpaylasim.app.dev` | Evet, SAHTE değerler |
| `staging/` | test projesi (ör. `konum-staging`) | `com.konumpaylasim.app.staging` | Hayır |
| `production/` | canlı proje (ör. `konum-prod`) | `com.konumpaylasim.app` | Hayır |

`staging/` ve `production/` klasörlerine Firebase konsolundan (Proje ayarları → Uygulamalarınız) indirilen
`google-services.json` ve `GoogleService-Info.plist` konur. Bu dosyalar depoya girmez (`.gitignore`); EAS'ta
"file" türü gizli ortam değişkeni olarak verilir (`GOOGLE_SERVICES_JSON`, `GOOGLE_SERVICE_INFO_PLIST`).

Derleme dosyadaki proje kimliğini `FIREBASE_PROJECT_ID` ile, paket adını ortamın paket kimliğiyle karşılaştırır;
tutmazsa durur (staging dosyasıyla canlı derleme çıkmasın).
