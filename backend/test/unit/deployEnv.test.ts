/** Faz 16: sunucu ortam kapısı ve depodaki `.env.<ortam>` dosyaları. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deployEnvViolations } from '../../functions/src/deployEnv';

const envFile = (name: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path.join(__dirname, '../../functions', name), 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
};

describe('Faz 16 sunucu ortam kapısı', () => {
  it('emülatör her zaman geçer', () => {
    expect(deployEnvViolations({ env: {}, projectId: 'demo-konum', isEmulator: true })).toEqual([]);
  });

  it('staging dosyası kendi projesinde geçer, yanlış projede durur', () => {
    const env = envFile('.env.staging');
    expect(deployEnvViolations({ env, projectId: 'konum-staging', isEmulator: false })).toEqual([]);
    expect(deployEnvViolations({ env, projectId: 'konum-prod', isEmulator: false }).join()).toMatch(/uyuşmuyor/);
    expect(deployEnvViolations({ env, projectId: 'demo-konum', isEmulator: false }).join()).toMatch(/geçersiz proje/);
  });

  it('production: depodaki dosya sağlayıcılar bağlanana kadar BİLEREK durur; doğru ayarla geçer', () => {
    const env = envFile('.env.production');
    const v = deployEnvViolations({ env, projectId: 'konum-prod', isEmulator: false }).join('\n');
    expect(v).toMatch(/SMS_PROVIDER/);
    expect(v).toMatch(/EMAIL_PROVIDER/);
    const ok = { ...env, SMS_PROVIDER: 'netgsm', EMAIL_PROVIDER: 'sendgrid' };
    expect(deployEnvViolations({ env: ok, projectId: 'konum-prod', isEmulator: false })).toEqual([]);
    const bad = { ...ok, APP_CHECK_ENFORCE: 'false', VERIFICATION_MOCK_OK: 'true', LINK_DOMAIN: 'konum.example.com' };
    expect(deployEnvViolations({ env: bad, projectId: 'konum-prod', isEmulator: false })).toHaveLength(3);
    expect(deployEnvViolations({ env: {}, projectId: 'konum-prod', isEmulator: false }).join()).toMatch(/DEPLOY_ENV/);
  });
});
