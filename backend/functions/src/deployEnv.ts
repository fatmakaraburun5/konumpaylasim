/**
 * Faz 16: sunucu ortam kapısı. `functions/.env.<takma ad>` (staging / production) `DEPLOY_ENV` verir; Firebase CLI bu
 * dosyayı hem yükleme anında (fonksiyon keşfi) hem çalışma anında yükler. Kapı modül yüklenirken çalışır: üretimde
 * kural tutmazsa `firebase deploy` keşif aşamasında DURUR, yanlış yapılandırılmış sürüm canlıya çıkmaz.
 *
 * Gizli değerler (PHONE_HMAC_PEPPER, GOOGLE_MAPS_SERVER_KEY, SMS / e-posta sağlayıcı anahtarları) bu dosyalarda
 * DEĞİL, Secret Manager'dadır; keşif anında görünmezler, bu yüzden burada denetlenmezler.
 */
import { LINK_DOMAIN_DEFAULT, normalizeLinkDomain } from '@konum/core';

export const DEPLOY_ENVS = ['emulator', 'staging', 'production'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];

export interface DeployEnvInput {
  env: Record<string, string | undefined>;
  projectId: string;
  isEmulator: boolean;
}

export function deployEnvOf(i: DeployEnvInput): DeployEnv {
  if (i.isEmulator) return 'emulator';
  const v = i.env.DEPLOY_ENV;
  return v === 'production' ? 'production' : 'staging';
}

/** Saf: boş dizi = geçti. */
export function deployEnvViolations(i: DeployEnvInput): string[] {
  const env = deployEnvOf(i);
  if (env === 'emulator') return [];
  const out: string[] = [];
  const e = i.env;
  if (!e.DEPLOY_ENV) out.push('DEPLOY_ENV tanımlı değil (functions/.env.<staging|production>)');
  else if (e.DEPLOY_ENV !== 'staging' && e.DEPLOY_ENV !== 'production') out.push(`DEPLOY_ENV geçersiz: ${e.DEPLOY_ENV}`);
  if (!i.projectId || i.projectId.startsWith('demo-')) out.push(`gerçek ortamda geçersiz proje: "${i.projectId || '?'}"`);
  if (e.EXPECTED_PROJECT_ID && i.projectId && e.EXPECTED_PROJECT_ID !== i.projectId) {
    out.push(`proje uyuşmuyor: ${i.projectId} ≠ EXPECTED_PROJECT_ID ${e.EXPECTED_PROJECT_ID} (yanlış .env dosyası)`);
  }
  if (env === 'production') {
    if (e.APP_CHECK_ENFORCE === 'false') out.push('üretimde APP_CHECK_ENFORCE=false olamaz');
    if (e.VERIFICATION_MOCK_OK === 'true') out.push('üretimde VERIFICATION_MOCK_OK=true olamaz (sahte doğrulama kodu)');
    for (const k of ['SMS_PROVIDER', 'EMAIL_PROVIDER'] as const) {
      if (!e[k] || e[k] === 'mock') out.push(`üretimde ${k} gerçek bir sağlayıcı olmalı (mock / boş olamaz)`);
    }
    const d = e.LINK_DOMAIN ? normalizeLinkDomain(e.LINK_DOMAIN) : null;
    if (!d || d === LINK_DOMAIN_DEFAULT) out.push('üretimde LINK_DOMAIN gerçek alan adı olmalı (yer tutucu konum.example.com)');
  }
  return out;
}

export function assertDeployEnv(i: DeployEnvInput): DeployEnv {
  const v = deployEnvViolations(i);
  if (v.length > 0) throw new Error(`[konum] sunucu ortam kapısı (${deployEnvOf(i)}):\n - ${v.join('\n - ')}`);
  return deployEnvOf(i);
}
