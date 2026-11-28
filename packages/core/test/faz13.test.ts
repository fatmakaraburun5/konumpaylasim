import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POWER_SAVER_SETTINGS,
  FALL_ALERT_LIMITS,
  FALL_THRESHOLDS,
  FallDetector,
  SensorRing,
  clampThreshold,
  fallAlertReduce,
  fallCountdownLeft,
  initialFallAlert,
  initialPowerSaverState,
  powerSaverReduce,
  runFallTrace,
  selectTrackingPlan,
  sosPushText,
  syntheticFallTrace,
  validateFallThresholds,
  type FallAlertState,
  type FallInfo,
  type PowerSaverState,
} from '../src';

const fall = (id = 'f1'): FallInfo => ({ fall_id: id, op_id: '00000000-0000-4000-8000-000000000001', detected_at: 1_000, peak_g: 4 });

describe('Faz 13 · düşme dedektörü', () => {
  it('eşikler geçerli; bozuk eşik reddedilir', () => {
    expect(validateFallThresholds(FALL_THRESHOLDS)).toEqual([]);
    expect(() => new FallDetector({ ...FALL_THRESHOLDS, impactG: 50 })).toThrow();
  });

  it('gerçek düşme imzası tek aday üretir', () => {
    const evs = runFallTrace(new FallDetector(), syntheticFallTrace('fall'));
    const c = evs.filter((e) => e.type === 'candidate');
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ type: 'candidate' });
    if (c[0]?.type === 'candidate') {
      expect(c[0].peak_g).toBeGreaterThan(FALL_THRESHOLDS.impactG);
      expect(c[0].orientation_change_deg).toBeGreaterThan(60);
    }
  });

  it.each([
    ['phone_drop', 'dropped_phone'],
    ['fall_then_get_up', 'not_still'],
  ] as const)('%s yanlış alarm üretmez (%s)', (kind, reason) => {
    const evs = runFallTrace(new FallDetector(), syntheticFallTrace(kind));
    expect(evs.some((e) => e.type === 'candidate')).toBe(false);
    expect(evs.some((e) => e.type === 'rejected' && e.reason === reason)).toBe(true);
  });

  it.each(['table_tap', 'sit_down', 'walking'] as const)('%s hiç aday üretmez', (kind) => {
    expect(runFallTrace(new FallDetector(), syntheticFallTrace(kind)).some((e) => e.type === 'candidate')).toBe(false);
  });

  it('cooldown: hemen ardından ikinci düşme aday üretmez, süre sonra üretir', () => {
    const det = new FallDetector();
    const a = syntheticFallTrace('fall', 0);
    const end = a[a.length - 1]!.t;
    const b = syntheticFallTrace('fall', end + 20);
    const c = syntheticFallTrace('fall', end + FALL_THRESHOLDS.cooldownMs + 1_000);
    const evs = runFallTrace(det, [...a, ...b, ...c]).filter((e) => e.type === 'candidate');
    expect(evs).toHaveLength(2);
  });

  it('halka tampon kapasiteyi aşmaz, en yeni örnekleri tutar', () => {
    const r = new SensorRing(4);
    for (let i = 0; i < 10; i++) r.push(i, 0, 0, 1, 1, i);
    expect(r.size).toBe(4);
    expect(r.maxGyro(0, 100)).toBe(9);
    expect(r.maxGyro(0, 6)).toBe(6);
  });
});

describe('Faz 13 · 15 sn geri sayım', () => {
  const detect = (s: FallAlertState, at = 1_000, id = 'f1') => fallAlertReduce(s, { type: 'detected', fall: fall(id), at });

  it('İyiyim → anında iptal, gönderim yok', () => {
    const a = detect(initialFallAlert());
    expect(a.effects[0]).toMatchObject({ type: 'alarm_start' });
    const b = fallAlertReduce(a.state, { type: 'im_ok', at: 5_000 });
    expect(b.state.phase).toBe('idle');
    expect(b.effects.map((e) => e.type)).toEqual(['alarm_stop', 'suppress_detector']);
    // iptal sonrası sessiz süre: yeni aday yok sayılır
    expect(detect(b.state, 6_000, 'f2').state.phase).toBe('idle');
    // süre dolsa da tick gönderim yapmaz
    expect(fallAlertReduce(b.state, { type: 'tick', at: 20_000 }).effects).toEqual([]);
  });

  it('15 sn yanıt yoksa TEK gönderim; çift tick / yardım ikinci SOS açmaz', () => {
    let s = detect(initialFallAlert()).state;
    expect(fallCountdownLeft(s, 1_000)).toBe(FALL_ALERT_LIMITS.countdownS);
    expect(fallAlertReduce(s, { type: 'tick', at: 15_999 }).effects).toEqual([]);
    const sent = fallAlertReduce(s, { type: 'tick', at: 16_000 });
    expect(sent.effects.filter((e) => e.type === 'send_sos')).toHaveLength(1);
    s = sent.state;
    expect(s.phase).toBe('sending');
    for (const e of [{ type: 'tick', at: 16_100 }, { type: 'help', at: 16_200 }, { type: 'detected', fall: fall('f1'), at: 16_300 }] as const) {
      expect(fallAlertReduce(s, e).effects).toEqual([]);
    }
    // eski düşmenin geç yanıtı yok sayılır
    expect(fallAlertReduce(s, { type: 'send_ok', fall_id: 'eski', sos_id: 'x', at: 17_000 }).state.phase).toBe('sending');
    const ok = fallAlertReduce(s, { type: 'send_ok', fall_id: 'f1', sos_id: 's1', at: 17_000 });
    expect(ok.state).toMatchObject({ phase: 'sent', sos_id: 's1', reason: 'timeout' });
    // aynı düşme kimliği yeniden gelirse alarm açılmaz
    const idle = fallAlertReduce(ok.state, { type: 'dismiss', at: 18_000 }).state;
    expect(detect(idle, 19_000, 'f1').state.phase).toBe('idle');
  });

  it('Yardım İste hemen gönderir; çevrimdışı hata SMS yedeğini tetikler; yeniden deneme aynı op_id', () => {
    const s = detect(initialFallAlert()).state;
    const h = fallAlertReduce(s, { type: 'help', at: 3_000 });
    expect(h.effects.find((e) => e.type === 'send_sos')).toMatchObject({ reason: 'help' });
    const f = fallAlertReduce(h.state, { type: 'send_failed', fall_id: 'f1', message: 'İnternet yok', offline: true, at: 4_000 });
    expect(f.effects).toEqual([{ type: 'sms_fallback', fall_id: 'f1' }]);
    const r = fallAlertReduce(f.state, { type: 'retry', at: 5_000 });
    const send = r.effects.find((e) => e.type === 'send_sos');
    expect(send && send.type === 'send_sos' && send.fall.op_id).toBe(fall().op_id);
  });

  it('saat geri giderse geri sayım uzamaz', () => {
    const s = detect(initialFallAlert(), 10_000).state;
    expect(fallCountdownLeft(s, 0)).toBe(15);
  });

  it('push metni düşme kaynaklı, koordinat yok', () => {
    const t = sosPushText({ sender_name: 'Ayşe', address: 'Kadıköy', location: { lat: 41.1, lng: 29.1, accuracy: 8, timestamp: 1 }, battery_pct: 40, origin: 'fall', fall: { reason: 'timeout', detected_at: 1 } });
    expect(t.title).toBe('ACİL: Ayşe düşmüş olabilir');
    expect(t.body).toContain('Pil %40');
    expect(t.body).not.toContain('41.1');
  });
});

describe('Faz 13 · Düşük Pil Tasarruf Modu', () => {
  const S = DEFAULT_POWER_SAVER_SETTINGS;
  const bat = (s: PowerSaverState, pct: number | null, charging = false, at = 1) => powerSaverReduce(s, S, { type: 'battery', pct, charging, at });

  it('%15 ve altında otomatik açılır, %20e kadar açık kalır (histerezis), şarjda kapanır', () => {
    let st = initialPowerSaverState();
    expect(bat(st, 16).state.active).toBe(false);
    const on = bat(st, 15);
    expect(on.entered).toBe(true);
    st = on.state;
    expect(bat(st, 18).state.active).toBe(true);
    expect(bat(st, 20).exited).toBe(true);
    expect(bat(st, 10, true).state.active).toBe(false);
    expect(bat(st, null).state.active).toBe(true);
  });

  it('eşik 10..30 ve 5 adım; elle açma şarja kadar', () => {
    expect(clampThreshold(3)).toBe(10);
    expect(clampThreshold(23)).toBe(25);
    expect(clampThreshold(99)).toBe(30);
    let st = powerSaverReduce(initialPowerSaverState(), S, { type: 'manual_on', at: 1 }).state;
    expect(st).toMatchObject({ active: true, reason: 'manual' });
    st = bat(st, 80).state;
    expect(st.active).toBe(true);
    expect(bat(st, 80, true).state.active).toBe(false);
  });

  it('son nefes %3te bir kez', () => {
    let st = bat(initialPowerSaverState(), 4).state;
    const g = bat(st, 3);
    expect(g.last_gasp).toBe(true);
    st = g.state;
    expect(bat(st, 2).last_gasp).toBe(false);
    st = bat(st, 50, true).state;
    expect(bat(st, 3).last_gasp).toBe(true);
  });

  it('takip planı tasarrufta en az düşük bant, sabit + ön planda en seyrek', () => {
    const base = { hasActiveOutgoingShare: true, batteryPct: 60, isCharging: false } as const;
    const walkN = selectTrackingPlan({ ...base, appPhase: 'foreground', motion: 'walking' });
    const walkS = selectTrackingPlan({ ...base, appPhase: 'foreground', motion: 'walking', powerSaver: true });
    expect(walkS.battery).toBe('low');
    expect(walkS.row.osIntervalMs).toBe(walkN.row.osIntervalMs * 2);
    const still = selectTrackingPlan({ ...base, appPhase: 'foreground', motion: 'stationary', powerSaver: true });
    expect(still.row.osIntervalMs).toBe(60_000);
    expect(selectTrackingPlan({ ...base, isCharging: true, appPhase: 'foreground', motion: 'walking', powerSaver: true }).battery).toBe('charging');
  });
});
