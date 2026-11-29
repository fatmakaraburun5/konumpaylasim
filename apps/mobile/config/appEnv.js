/**
 * Faz 16: çalışma ortamı (`APP_ENV`) ve canlıya geçiş kapıları. Saf CommonJS: hem `app.config.ts` (derleme anı)
 * hem jest testleri doğrudan `require` eder; uygulama paketine girmez (çalışma anı karşılığı src/lib/appEnv.ts).
 *
 * Üç ortam:
 *  - `mock`: gerçek Firebase'e HİÇ dokunmaz. Web önizlemesinde (ve WebView demo APK'sında) bellek içi demo sunucusu,
 *    native geliştirme derlemesinde Local Emulator Suite (`demo-konum` projesi). Varsayılan budur: ortam
 *    unutulursa kimse yanlışlıkla canlı veriye yazmasın.
 *  - `staging`: gerçek, ayrı bir Firebase projesi (test numaraları açık, App Check debug sağlayıcısına izin var).
 *    Paket kimliği `.staging` ekiyle: telefonda canlı uygulamanın yanına kurulur, verileri karışmaz.
 *  - `production`: mağaza derlemesi. Emülatör, App Check debug token'ı, demo proje kimliği, yer tutucu paket /
 *    alan adı / Maps anahtarı varsa derleme DURUR.
 */
const fs = require('node:fs');
const path = require('node:path');

/** @typedef {'mock' | 'staging' | 'production'} AppEnv */
const APP_ENVS = /** @type {const} */ (['mock', 'staging', 'production']);

/** [Varsayım, 2026-11-25 kararı] Mağaza paket kimliği. */
const BASE_BUNDLE_ID = 'com.konumpaylasim.app';
const MOCK_PROJECT_ID = 'demo-konum';
const LINK_DOMAIN_PLACEHOLDER = 'konum.example.com';

/** @param {Record<string, string | undefined>} env */
function val(env, name) {
  const v = env[name];
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

/**
 * Ortamı çöz. Öncelik: `APP_ENV` > EAS profili (`production` / `staging` / `preview`) > eski `APP_VARIANT=production`
 * > `mock`. Geçersiz değer hata verir (sessizce mock'a düşmek üretimi mock'la yayımlatabilirdi).
 * @param {Record<string, string | undefined>} env
 * @returns {AppEnv}
 */
function resolveAppEnv(env) {
  const raw = val(env, 'APP_ENV');
  if (raw) {
    if (!APP_ENVS.includes(/** @type {AppEnv} */ (raw))) throw new Error(`[konum] APP_ENV geçersiz: "${raw}" (mock | staging | production)`);
    return /** @type {AppEnv} */ (raw);
  }
  const profile = val(env, 'EAS_BUILD_PROFILE');
  if (profile === 'production') return 'production';
  if (profile === 'staging' || profile === 'preview') return 'staging';
  if (val(env, 'APP_VARIANT') === 'production') return 'production';
  return 'mock';
}

/**
 * Ortama göre sabit profil: paket kimliği, görünen ad, Firebase yapılandırma dosyaları.
 * @param {AppEnv} appEnv
 */
function envProfile(appEnv) {
  const suffix = appEnv === 'production' ? '' : appEnv === 'staging' ? '.staging' : '.dev';
  return {
    appEnv,
    bundleId: `${BASE_BUNDLE_ID}${suffix}`,
    appName: appEnv === 'production' ? 'Konum' : appEnv === 'staging' ? 'Konum Test' : 'Konum Dev',
    googleServicesJson: `./firebase/${appEnv}/google-services.json`,
    googleServiceInfoPlist: `./firebase/${appEnv}/GoogleService-Info.plist`,
  };
}

/** google-services.json / plist içindeki proje kimliği (okunamazsa null). */
function projectIdInFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.json')) return JSON.parse(text)?.project_info?.project_id ?? null;
    const m = /<key>PROJECT_ID<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** Dosyadaki paket adı / bundle id (okunamazsa null). Android'de birden çok istemci olabilir: hepsi döner. */
function bundleIdsInFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      const clients = JSON.parse(text)?.client ?? [];
      return clients.map((c) => c?.client_info?.android_client_info?.package_name).filter(Boolean);
    }
    const m = /<key>BUNDLE_ID<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
    return m ? [m[1]] : [];
  } catch {
    return [];
  }
}

/**
 * Derleme anı denetimi. Boş dizi = geçti. Saf değil (yalnızca dosya okur); `root` = apps/mobile.
 * @param {AppEnv} appEnv
 * @param {Record<string, string | undefined>} env
 * @param {{ root: string; googleServicesJson: string; googleServiceInfoPlist: string; bundleId: string }} files
 * @returns {string[]}
 */
function buildViolations(appEnv, env, files) {
  const out = [];
  const projectId = val(env, 'FIREBASE_PROJECT_ID');
  const emulators = val(env, 'EXPO_PUBLIC_USE_EMULATORS') === '1';
  const debugToken = val(env, 'EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN');
  const abs = (p) => path.resolve(files.root, p);

  if (appEnv === 'mock') {
    if (projectId && projectId !== MOCK_PROJECT_ID) out.push(`mock ortamı yalnızca "${MOCK_PROJECT_ID}" projesiyle çalışır (FIREBASE_PROJECT_ID=${projectId})`);
    return out;
  }

  // staging + production: gerçek proje.
  if (!projectId) out.push('FIREBASE_PROJECT_ID tanımlı değil');
  else if (projectId.startsWith('demo-')) out.push(`FIREBASE_PROJECT_ID "${projectId}" bir emülatör (demo-) projesi`);
  if (emulators) out.push('EXPO_PUBLIC_USE_EMULATORS=1 yalnızca mock ortamında kullanılabilir');

  for (const f of [files.googleServicesJson, files.googleServiceInfoPlist]) {
    if (!fs.existsSync(abs(f))) {
      out.push(`${f} bulunamadı (Firebase konsolundan ${appEnv} projesi için indirin)`);
      continue;
    }
    const pid = projectIdInFile(abs(f));
    if (projectId && pid && pid !== projectId) out.push(`${f} başka bir projeye ait (${pid} ≠ ${projectId})`);
    const ids = bundleIdsInFile(abs(f));
    if (ids.length > 0 && !ids.includes(files.bundleId)) out.push(`${f} paket kimliği ${ids.join(', ')}; beklenen ${files.bundleId}`);
  }

  if (appEnv === 'production') {
    if (debugToken) out.push('EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN üretimde boş olmalı (debug token App Check korumasını deler)');
    if (!val(env, 'GOOGLE_MAPS_IOS_API_KEY') || !val(env, 'GOOGLE_MAPS_ANDROID_API_KEY')) out.push('GOOGLE_MAPS_IOS_API_KEY ve GOOGLE_MAPS_ANDROID_API_KEY zorunlu');
    const domain = val(env, 'LINK_DOMAIN');
    if (!domain || domain.replace(/^https?:\/\//, '').replace(/\/+$/, '').toLowerCase() === LINK_DOMAIN_PLACEHOLDER) out.push('LINK_DOMAIN yer tutucu (konum.example.com); gerçek alan adı ya da <proje-id>.web.app verin');
    if (!val(env, 'APPLE_TEAM_ID')) out.push('APPLE_TEAM_ID zorunlu (widget App Group ve Universal Links)');
    if (!val(env, 'PRIVACY_POLICY_URL') || !val(env, 'KVKK_NOTICE_URL')) out.push('PRIVACY_POLICY_URL ve KVKK_NOTICE_URL zorunlu (mağaza ve uygulama içi bağlantılar)');
  }
  return out;
}

module.exports = { APP_ENVS, BASE_BUNDLE_ID, MOCK_PROJECT_ID, LINK_DOMAIN_PLACEHOLDER, resolveAppEnv, envProfile, buildViolations, projectIdInFile, bundleIdsInFile };
