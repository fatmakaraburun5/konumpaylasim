/**
 * Faz 16: ortam bayrağı (mock / staging / production), derleme ve çalışma anı kapıları, native pakete demo sızmaması.
 */
import { runtimeEnvViolations } from '../src/lib/appEnv';

declare const __dirname: string;
interface Dirent { name: string; isDirectory(): boolean }
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as {
  readFileSync(p: string, e: 'utf8'): string;
  writeFileSync(p: string, d: string): void;
  mkdirSync(p: string, o: object): void;
  mkdtempSync(p: string): string;
  readdirSync(p: string, o: { withFileTypes: true }): Dirent[];
};
const os = require('os') as { tmpdir(): string };
const path = require('path') as { join(...p: string[]): string; resolve(...p: string[]): string; relative(a: string, b: string): string };
/* eslint-enable @typescript-eslint/no-require-imports */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const rules = require('../config/appEnv.js') as typeof import('../config/appEnv.js');

const root = path.resolve(__dirname, '..');

function tmpFirebase(env: 'staging' | 'production', projectId: string, bundleId: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konum-env-'));
  fs.mkdirSync(path.join(dir, 'firebase', env), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'firebase', env, 'google-services.json'),
    JSON.stringify({ project_info: { project_id: projectId }, client: [{ client_info: { android_client_info: { package_name: bundleId } } }] }),
  );
  fs.writeFileSync(
    path.join(dir, 'firebase', env, 'GoogleService-Info.plist'),
    `<plist><dict><key>BUNDLE_ID</key><string>${bundleId}</string><key>PROJECT_ID</key><string>${projectId}</string></dict></plist>`,
  );
  const p = rules.envProfile(env);
  return { root: dir, googleServicesJson: p.googleServicesJson, googleServiceInfoPlist: p.googleServiceInfoPlist, bundleId: p.bundleId };
}

describe('Faz 16 ortam bayrağı', () => {
  it('çözümleme: varsayılan mock, EAS profili, geçersiz değer hata', () => {
    expect(rules.resolveAppEnv({})).toBe('mock');
    expect(rules.resolveAppEnv({ EAS_BUILD_PROFILE: 'production' })).toBe('production');
    expect(rules.resolveAppEnv({ EAS_BUILD_PROFILE: 'preview' })).toBe('staging');
    expect(rules.resolveAppEnv({ APP_ENV: 'staging', EAS_BUILD_PROFILE: 'production' })).toBe('staging');
    expect(() => rules.resolveAppEnv({ APP_ENV: 'prod' })).toThrow(/geçersiz/);
    expect(rules.envProfile('production').bundleId).toBe('com.konumpaylasim.app');
    expect(rules.envProfile('staging').bundleId).toBe('com.konumpaylasim.app.staging');
  });

  it('mock: depodaki sahte dosyalar demo-konum ve .dev paketine ait', () => {
    const p = rules.envProfile('mock');
    expect(rules.projectIdInFile(path.join(root, p.googleServicesJson))).toBe('demo-konum');
    expect(rules.projectIdInFile(path.join(root, p.googleServiceInfoPlist))).toBe('demo-konum');
    expect(rules.bundleIdsInFile(path.join(root, p.googleServicesJson))).toEqual([p.bundleId]);
    expect(rules.buildViolations('mock', {}, { root, ...p })).toEqual([]);
    expect(rules.buildViolations('mock', { FIREBASE_PROJECT_ID: 'konum-prod' }, { root, ...p })).toHaveLength(1);
  });

  it('production kapısı: eksik / yanlış her şey derlemeyi durdurur', () => {
    const files = tmpFirebase('production', 'konum-staging', 'com.konumpaylasim.app.staging');
    const v = rules.buildViolations(
      'production',
      { FIREBASE_PROJECT_ID: 'konum-prod', EXPO_PUBLIC_USE_EMULATORS: '1', EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN: 'x', LINK_DOMAIN: 'konum.example.com' },
      files,
    ).join('\n');
    for (const re of [/USE_EMULATORS/, /başka bir projeye/, /paket kimliği/, /debug token/, /GOOGLE_MAPS/, /LINK_DOMAIN/, /APPLE_TEAM_ID/, /PRIVACY_POLICY_URL/]) {
      expect(v).toMatch(re);
    }
    const ok = tmpFirebase('production', 'konum-prod', 'com.konumpaylasim.app');
    expect(
      rules.buildViolations(
        'production',
        {
          FIREBASE_PROJECT_ID: 'konum-prod',
          GOOGLE_MAPS_IOS_API_KEY: 'a',
          GOOGLE_MAPS_ANDROID_API_KEY: 'b',
          LINK_DOMAIN: 'konum-prod.web.app',
          APPLE_TEAM_ID: 'ABCDE12345',
          PRIVACY_POLICY_URL: 'https://konum-prod.web.app/gizlilik',
          KVKK_NOTICE_URL: 'https://konum-prod.web.app/kvkk',
        },
        ok,
      ),
    ).toEqual([]);
  });

  it('çalışma anı kapısı', () => {
    const base = { expectedProjectId: 'konum-prod', appCheckDebug: false };
    expect(runtimeEnvViolations({ ...base, appEnv: 'mock', projectId: 'demo-konum', expectedProjectId: 'demo-konum', usingEmulators: true })).toEqual([]);
    expect(runtimeEnvViolations({ ...base, appEnv: 'mock', projectId: 'konum-prod', usingEmulators: true })).toHaveLength(1);
    expect(runtimeEnvViolations({ ...base, appEnv: 'production', projectId: 'konum-prod', usingEmulators: false })).toEqual([]);
    expect(runtimeEnvViolations({ ...base, appEnv: 'production', projectId: 'konum-staging', usingEmulators: false })[0]).toMatch(/uyuşmuyor/);
    expect(runtimeEnvViolations({ ...base, appEnv: 'production', projectId: 'demo-konum', usingEmulators: true, appCheckDebug: true })).toHaveLength(3);
  });

  it('native paket demo sunucusunu içe aktarmaz (yalnızca *.web.ts(x) ve src/demo)', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== 'node_modules' && f !== path.join(root, 'src', 'demo')) walk(f);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(e.name) || /\.web\.tsx?$/.test(e.name)) continue;
        const src = fs.readFileSync(f, 'utf8');
        for (const m of src.matchAll(/from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          const spec = m[1] ?? m[2] ?? '';
          if (/(^|\/)demo\//.test(spec) && !/demo\/shell\/DemoShell$/.test(spec)) offenders.push(`${path.relative(root, f)} → ${spec}`);
        }
      }
    };
    walk(path.join(root, 'src'));
    walk(path.join(root, 'app'));
    expect(offenders).toEqual([]);
  });
});
