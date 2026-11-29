/**
 * Faz 16: çalışma anı ortam kapısı. Derleme anı kapısı `config/appEnv.js` (app.config.ts) ile aynı ortam adlarını
 * kullanır; burada YALNIZCA çalışan uygulamanın gerçekten doğru Firebase projesine bağlandığı doğrulanır.
 *
 *  - mock: emülatör zorunlu, proje `demo-konum`. Web'de bellek içi demo sunucusu (init.web.ts).
 *  - staging / production: emülatör YASAK, proje kimliği derlemede verilenle aynı olmalı, `demo-` olmamalı.
 *  - production: App Check debug sağlayıcısı / token YASAK; demo sunucusu hiç başlatılamaz.
 *
 * Kural ihlalinde `ensureFirebase()` hata fırlatır: uygulama yanlış projeye (ya da canlıda sahte veriye) yazmaktansa
 * hiç bağlanmaz.
 */
import Constants from 'expo-constants';

export const APP_ENVS = ['mock', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];
export const MOCK_PROJECT_ID = 'demo-konum';

interface Extra {
  appEnv?: unknown;
  firebaseProjectId?: unknown;
  privacyPolicyUrl?: unknown;
  kvkkNoticeUrl?: unknown;
}

function extra(): Extra {
  try {
    return (Constants.expoConfig?.extra as Extra | undefined) ?? {};
  } catch {
    return {};
  }
}

/** Derlemedeki ortam. Bilinmeyen / eksik değer `mock` sayılır (gerçek projeye hiç bağlanmaz). */
export function appEnv(): AppEnv {
  const v = extra().appEnv;
  return typeof v === 'string' && (APP_ENVS as readonly string[]).includes(v) ? (v as AppEnv) : 'mock';
}

export function expectedProjectId(): string {
  const v = extra().firebaseProjectId;
  return typeof v === 'string' && v.length > 0 ? v : appEnv() === 'mock' ? MOCK_PROJECT_ID : '';
}

export function legalLinks(): { privacyPolicyUrl: string | null; kvkkNoticeUrl: string | null } {
  const e = extra();
  const s = (v: unknown) => (typeof v === 'string' && /^https:\/\//.test(v) ? v : null);
  return { privacyPolicyUrl: s(e.privacyPolicyUrl), kvkkNoticeUrl: s(e.kvkkNoticeUrl) };
}

export interface RuntimeEnvInput {
  appEnv: AppEnv;
  /** `getApp().options.projectId` (yerel yapılandırma dosyasından). */
  projectId: string | null | undefined;
  /** Derlemede beklenen proje (`extra.firebaseProjectId`). */
  expectedProjectId: string;
  usingEmulators: boolean;
  appCheckDebug: boolean;
}

/** Saf: boş dizi = geçti. */
export function runtimeEnvViolations(i: RuntimeEnvInput): string[] {
  const out: string[] = [];
  const pid = i.projectId ?? '';
  if (i.appEnv === 'mock') {
    if (!i.usingEmulators) out.push('mock ortamı emülatör olmadan çalışmaz');
    if (pid !== MOCK_PROJECT_ID) out.push(`mock ortamı "${MOCK_PROJECT_ID}" bekliyor, yapılandırma "${pid || '?'}"`);
    return out;
  }
  if (i.usingEmulators) out.push(`${i.appEnv} ortamında emülatöre bağlanılamaz`);
  if (!pid || pid.startsWith('demo-')) out.push(`${i.appEnv} ortamında geçersiz proje "${pid || '?'}"`);
  else if (i.expectedProjectId && pid !== i.expectedProjectId) out.push(`proje uyuşmuyor: ${pid} ≠ ${i.expectedProjectId}`);
  if (i.appEnv === 'production' && i.appCheckDebug) out.push('üretimde App Check debug sağlayıcısı kullanılamaz');
  return out;
}

export class AppEnvError extends Error {
  constructor(readonly violations: string[]) {
    super(`[konum] ortam kapısı: ${violations.join('; ')}`);
    this.name = 'AppEnvError';
  }
}

export function assertRuntimeEnv(i: RuntimeEnvInput): void {
  const v = runtimeEnvViolations(i);
  if (v.length > 0) throw new AppEnvError(v);
}

/** Web demo sunucusu yalnızca mock'ta açılır (canlı derlemeye sahte veri sızmasın). */
export function assertMockAllowed(where: string): void {
  if (appEnv() !== 'mock') throw new AppEnvError([`${where}: demo (mock) sağlayıcısı ${appEnv()} ortamında kullanılamaz`]);
}
