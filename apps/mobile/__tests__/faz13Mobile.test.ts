/**
 * Faz 13 mobil (ana yollar): fallStore yürütücüsü — 15 sn içinde iptal, 15 sn sonunda TEK gönderim (aynı op_id),
 * çevrimdışı SMS yedeği, zamanlayıcının temizlenmesi; powerSaverRuntime — düşük pil geçişi ve son nefes tek sefer.
 */
import type { FallInfo } from '@konum/core';
import { createFallStore, type FallStoreDeps } from '../src/state/fallStore';
import { __resetPowerSaverRuntimeForTests, applyPowerSaverEvent, evaluatePowerSaver, loadPowerSaver, setPowerSaverSettings } from '../src/services/power/powerSaverRuntime';

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};

function harness(over: Partial<FallStoreDeps> = {}) {
  let t = 1_000_000;
  const log: string[] = [];
  const sends: { fall: FallInfo; reason: string }[] = [];
  let intervals = 0;
  let cleared = 0;
  const timers = new Map<number, () => void>();
  let nextId = 1;
  const store = createFallStore({
    now: () => t,
    newId: () => '00000000-0000-4000-8000-00000000000' + nextId++,
    read: async () => ({ enabled: true }),
    write: async () => undefined,
    alarmStart: (id) => log.push(`start:${id}`),
    alarmStop: (id) => log.push(`stop:${id}`),
    prepareFix: () => log.push('prepare'),
    sendSos: async (fall, reason) => {
      sends.push({ fall, reason });
      return { ok: true, sos_id: 'sos1' };
    },
    smsFallback: (id) => log.push(`sms:${id}`),
    suppressDetector: () => log.push('suppress'),
    setInterval: (fn) => {
      intervals++;
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearInterval: (h) => {
      cleared++;
      timers.delete(h as number);
    },
    ...over,
  });
  return {
    store,
    log,
    sends,
    advance: (ms: number) => {
      t += ms;
      for (const fn of [...timers.values()]) fn();
    },
    timers: () => timers.size,
    counts: () => ({ intervals, cleared }),
  };
}

describe('Faz 13 · fallStore', () => {
  it('İyiyim: anında iptal, gönderim yok, zamanlayıcı temizlenir', async () => {
    const h = harness();
    await h.store.getState().hydrate();
    h.store.getState().onCandidate({ at: 1, impact_at: 1, peak_g: 4 });
    expect(h.store.getState().alert.phase).toBe('countdown');
    expect(h.timers()).toBe(1);
    h.advance(5_000);
    h.store.getState().imOk();
    expect(h.store.getState().alert.phase).toBe('idle');
    expect(h.timers()).toBe(0);
    h.advance(20_000);
    await flush();
    expect(h.sends).toHaveLength(0);
    expect(h.log).toEqual(['prepare', 'start:fall_1', 'stop:fall_1', 'suppress']);
  });

  it('15 sn yanıt yoksa TEK gönderim; ikinci aday ve Yardım İste etkisiz', async () => {
    const h = harness();
    await h.store.getState().hydrate();
    h.store.getState().onCandidate({ at: 1, impact_at: 1, peak_g: 4 });
    h.advance(14_000);
    expect(h.sends).toHaveLength(0);
    h.advance(1_000);
    h.store.getState().help();
    h.store.getState().onCandidate({ at: 2, impact_at: 2, peak_g: 5 });
    h.advance(1_000);
    await flush();
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]!.reason).toBe('timeout');
    expect(h.store.getState().alert).toMatchObject({ phase: 'sent', sos_id: 'sos1' });
    expect(h.timers()).toBe(0);
  });

  it('çevrimdışı: SMS yedeği tetiklenir, yeniden deneme aynı op_id', async () => {
    let n = 0;
    const h = harness({
      sendSos: async (fall) => {
        n++;
        h2.ops.push(fall.op_id);
        return n === 1 ? { ok: false, message: 'İnternet yok', offline: true } : { ok: true, sos_id: 'sos2' };
      },
    });
    const h2 = { ops: [] as string[] };
    await h.store.getState().hydrate();
    h.store.getState().onCandidate({ at: 1, impact_at: 7, peak_g: 4 });
    h.store.getState().help();
    await flush();
    expect(h.store.getState().alert.phase).toBe('failed');
    expect(h.log).toContain('sms:fall_7');
    h.store.getState().retry();
    await flush();
    expect(h.store.getState().alert.phase).toBe('sent');
    expect(new Set(h2.ops).size).toBe(1);
  });

  it('kapalıyken aday yok sayılır; reset zamanlayıcıyı ve alarmı durdurur', async () => {
    const h = harness({ read: async () => ({ enabled: false }) });
    await h.store.getState().hydrate();
    h.store.getState().onCandidate({ at: 1, impact_at: 1, peak_g: 4 });
    expect(h.store.getState().alert.phase).toBe('idle');
    await h.store.getState().setEnabled(true);
    h.store.getState().onCandidate({ at: 1, impact_at: 3, peak_g: 4 });
    h.store.getState().reset();
    expect(h.timers()).toBe(0);
    expect(h.log).toContain('stop:fall_3');
  });
});

describe('Faz 13 · powerSaverRuntime', () => {
  beforeEach(() => __resetPowerSaverRuntimeForTests());

  it('%15 eşiğinde açılır, şarjda kapanır; son nefes tek sefer', async () => {
    expect((await evaluatePowerSaver(40, false, 1)).active).toBe(false);
    expect((await evaluatePowerSaver(15, false, 2)).active).toBe(true);
    const a = await evaluatePowerSaver(3, false, 3);
    const b = await evaluatePowerSaver(2, false, 4);
    expect([a.lastGasp, b.lastGasp]).toEqual([true, false]);
    expect((await evaluatePowerSaver(2, true, 5)).active).toBe(false);
  });

  it('eşik ayarı kalıcı ve sınırlı; işletim sistemi tasarrufuna uyar', async () => {
    await setPowerSaverSettings({ threshold_pct: 27 }, 1);
    expect((await loadPowerSaver()).settings.threshold_pct).toBe(25);
    expect((await evaluatePowerSaver(24, false, 2)).active).toBe(true);
    __resetPowerSaverRuntimeForTests();
    expect((await loadPowerSaver()).settings.threshold_pct).toBe(25); // AsyncStorage'dan
    const s = await applyPowerSaverEvent({ type: 'battery', pct: 80, charging: false, os_low_power: true, at: 3 });
    expect(s.state).toMatchObject({ active: true, reason: 'os' });
  });
});
