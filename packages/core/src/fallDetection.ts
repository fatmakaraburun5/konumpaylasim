/**
 * Faz 13: ani düşme / sert darbe algılama (saf, akışlı, ayırmasız).
 *
 * Girdi: ivmeölçer (yerçekimi DAHİL, g birimi) + jiroskop (rad/s) örnekleri, ~50 Hz. Yerel modül (Kotlin
 * `FallDetector.kt`, Swift `FallDetector.swift`) AYNI eşikleri ve aşamaları kendi arka plan iş parçacığında çalıştırır;
 * JS'e yalnızca doğrulanmış aday olayı gelir. Bu dosya kuralın tek kaynağıdır (testler, web demosu, yerel modülün
 * aldığı `FALL_THRESHOLDS`).
 *
 * Aşamalar (tek yönlü; her örnek O(1), örnek başına bellek ayırma yok):
 *
 *   idle ──|a|<freeFallG── free_fall ──(≥ freeFallMinMs)── await_impact ──|a|≥impactG── impact
 *     ▲                                                         │ impactWindowMs doldu → idle (reddedildi)
 *     │                                                         ▼
 *     └── cooldown ◄── (aday üretildi ya da reddedildi) ◄── verify (hareketsizlik + yön değişimi penceresi)
 *
 *   Ayrıca serbest düşüş olmadan |a| ≥ hardImpactG (ör. öne kapaklanma, cep) doğrudan `impact`e girer.
 *
 * Yanlış alarm önleme:
 *  - Darbe en az `impactMinSamples` ardışık örnek eşiğin üstünde olmalı (tek örnek gürültü sayılmaz).
 *  - Darbe çevresinde (±`gyroWindowMs`) açısal hız sıçraması (`gyroSpikeRadS`) gerekir: dönmeden çarpma (masaya
 *    vurma, zıplama) düşme sayılmaz. Geriye dönük bakış halka tampondan (`SensorRing`).
 *  - "Telefon elden düştü" imzası: saf serbest düşüş (min |a| < `dropPureG`) + kısa darbe darbesi
 *    (< `dropPulseMaxMs`) → reddedilir (insan düşüşünde beden darbeyi yumuşatır, darbe daha geniştir).
 *  - Darbeden sonra `settleMs` beklenir, ardından `verifyMs` boyunca hareketsizlik (|a|≈1 g, düşük jiroskop)
 *    ve düşme öncesine göre en az `orientationChangeDeg` yön değişimi aranır (çok sert darbede yön şartı yok).
 *  - Aday üretildikten ya da doğrulama reddedildikten sonra `cooldownMs` boyunca yeni aday yok.
 *  - Son güvenlik: 15 sn "İyi misin?" geri sayımı (`fallAlert.ts`).
 *
 * Eşikler [Varsayım]: literatürdeki bel/cep yerleşimi değerleri; sahada kayıtlı izlerle ayarlanacak.
 */

export interface FallThresholds {
  /** Beklenen örnekleme hızı (Hz). Yerel modül bu hızı ister. */
  sampleRateHz: number;
  /** Serbest düşüş: |a| bunun altında (g). */
  freeFallG: number;
  /** Serbest düşüş en az bu kadar sürmeli (ms). */
  freeFallMinMs: number;
  /** Daha uzun "serbest düşüş" (ör. telefon havada fırlatıldı / sensör hatası) reddedilir (ms). */
  freeFallMaxMs: number;
  /** Serbest düşüşün bitiminden sonra darbe bu süre içinde gelmeli (ms). */
  impactWindowMs: number;
  /** Darbe eşiği (g). */
  impactG: number;
  /** Serbest düşüş olmadan da kabul edilen sert darbe eşiği (g). */
  hardImpactG: number;
  /** Darbe eşiğinin üstünde ardışık en az örnek. */
  impactMinSamples: number;
  /** Darbe çevresinde açısal hız sıçraması eşiği (rad/s, vektör büyüklüğü). */
  gyroSpikeRadS: number;
  /** Jiroskop sıçraması darbe tepe anının ± bu kadar içinde aranır (ms). */
  gyroWindowMs: number;
  /** "Elden düşen telefon": serbest düşüşte min |a| bunun altında ... (g) */
  dropPureG: number;
  /** ... ve darbe genişliği bundan kısa ise reddedilir (ms). */
  dropPulseMaxMs: number;
  /** Darbeden sonra sekme/yuvarlanma için beklenen süre (ms). */
  settleMs: number;
  /** Hareketsizlik doğrulama penceresi (ms). */
  verifyMs: number;
  /** Hareketsiz sayılma: ||a| − 1 g| bundan küçük (g) ... */
  stillAccelTolG: number;
  /** ... ve |ω| bundan küçük (rad/s) ... */
  stillGyroRadS: number;
  /** ... örneklerin en az bu oranında. */
  stillFraction: number;
  /** Düşme öncesi ve sonrası yerçekimi yönü farkı en az (derece). */
  orientationChangeDeg: number;
  /** Aday ya da doğrulama reddinden sonra sessiz süre (ms). */
  cooldownMs: number;
}

export const FALL_THRESHOLDS: Readonly<FallThresholds> = Object.freeze({
  sampleRateHz: 50,
  freeFallG: 0.55,
  freeFallMinMs: 80,
  freeFallMaxMs: 1_500,
  impactWindowMs: 600,
  impactG: 2.8,
  hardImpactG: 6,
  impactMinSamples: 2,
  gyroSpikeRadS: 4,
  gyroWindowMs: 250,
  dropPureG: 0.15,
  dropPulseMaxMs: 60,
  settleMs: 600,
  verifyMs: 2_000,
  stillAccelTolG: 0.3,
  stillGyroRadS: 1,
  stillFraction: 0.8,
  orientationChangeDeg: 30,
  cooldownMs: 30_000,
});

/** Eşikleri sınır değerlerle doğrular (yerel modüle gönderilmeden önce de). Geçersizse hata mesajları. */
export function validateFallThresholds(t: FallThresholds): string[] {
  const errs: string[] = [];
  const range = (k: keyof FallThresholds, min: number, max: number) => {
    const v = t[k];
    if (!Number.isFinite(v) || v < min || v > max) errs.push(`${k} ${min}..${max} olmalı (${v})`);
  };
  range('sampleRateHz', 20, 200);
  range('freeFallG', 0.1, 0.9);
  range('freeFallMinMs', 40, 1_000);
  range('freeFallMaxMs', 200, 5_000);
  range('impactWindowMs', 100, 2_000);
  range('impactG', 1.5, 10);
  range('hardImpactG', 2, 16);
  range('impactMinSamples', 1, 10);
  range('gyroSpikeRadS', 0.5, 20);
  range('gyroWindowMs', 50, 1_000);
  range('dropPureG', 0, 0.5);
  range('dropPulseMaxMs', 0, 200);
  range('settleMs', 0, 3_000);
  range('verifyMs', 500, 10_000);
  range('stillAccelTolG', 0.05, 1);
  range('stillGyroRadS', 0.1, 5);
  range('stillFraction', 0.5, 1);
  range('orientationChangeDeg', 0, 180);
  range('cooldownMs', 5_000, 600_000);
  if (t.hardImpactG <= t.impactG) errs.push('hardImpactG impactG’den büyük olmalı');
  if (t.freeFallMaxMs <= t.freeFallMinMs) errs.push('freeFallMaxMs freeFallMinMs’den büyük olmalı');
  return errs;
}

// --- halka tampon --------------------------------------------------------------------------------

/**
 * Sabit kapasiteli sensör halka tamponu (Float64Array sütunlar; ekleme O(1), bellek ayırma yok).
 * Sütunlar: t (ms), ax, ay, az (g), |a| (g), |ω| (rad/s).
 */
export class SensorRing {
  readonly capacity: number;
  private readonly t: Float64Array;
  private readonly ax: Float64Array;
  private readonly ay: Float64Array;
  private readonly az: Float64Array;
  private readonly am: Float64Array;
  private readonly gm: Float64Array;
  private head = 0;
  private len = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 2) throw new Error('SensorRing kapasitesi ≥ 2 tam sayı olmalı');
    this.capacity = capacity;
    this.t = new Float64Array(capacity);
    this.ax = new Float64Array(capacity);
    this.ay = new Float64Array(capacity);
    this.az = new Float64Array(capacity);
    this.am = new Float64Array(capacity);
    this.gm = new Float64Array(capacity);
  }

  get size(): number {
    return this.len;
  }

  push(t: number, ax: number, ay: number, az: number, am: number, gm: number): void {
    const i = this.head;
    this.t[i] = t;
    this.ax[i] = ax;
    this.ay[i] = ay;
    this.az[i] = az;
    this.am[i] = am;
    this.gm[i] = gm;
    this.head = (i + 1) % this.capacity;
    if (this.len < this.capacity) this.len++;
  }

  clear(): void {
    this.head = 0;
    this.len = 0;
  }

  /** Eskiden yeniye k. örneğin dizini (0 = en eski). */
  private idx(k: number): number {
    return (this.head - this.len + k + this.capacity) % this.capacity;
  }

  /** [from, to] aralığındaki en yüksek |ω|; örnek yoksa 0. */
  maxGyro(from: number, to: number): number {
    let m = 0;
    for (let k = this.len - 1; k >= 0; k--) {
      const i = this.idx(k);
      const tt = this.t[i]!;
      if (tt < from) break;
      if (tt <= to && this.gm[i]! > m) m = this.gm[i]!;
    }
    return m;
  }

  /**
   * [from, to] aralığındaki ivme vektörlerinin ortalaması (yerçekimi yönü). Örnek yoksa null.
   * `out` dizisine yazar (ayırma yok).
   */
  meanAccel(from: number, to: number, out: [number, number, number]): boolean {
    let n = 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let k = this.len - 1; k >= 0; k--) {
      const i = this.idx(k);
      const tt = this.t[i]!;
      if (tt < from) break;
      if (tt > to) continue;
      sx += this.ax[i]!;
      sy += this.ay[i]!;
      sz += this.az[i]!;
      n++;
    }
    if (n === 0) return false;
    out[0] = sx / n;
    out[1] = sy / n;
    out[2] = sz / n;
    return true;
  }
}

// --- akışlı dedektör ------------------------------------------------------------------------------

export type FallStage = 'idle' | 'free_fall' | 'await_impact' | 'impact' | 'verify' | 'cooldown';

export type FallRejectReason = 'free_fall_too_long' | 'no_impact' | 'no_rotation' | 'dropped_phone' | 'not_still' | 'no_orientation_change';

export interface FallCandidate {
  type: 'candidate';
  /** Darbe tepe anı (örnek saati, ms). */
  impact_at: number;
  /** Aday anı (doğrulama bitişi). */
  at: number;
  peak_g: number;
  peak_gyro: number;
  free_fall_ms: number;
  orientation_change_deg: number | null;
}

export interface FallRejected {
  type: 'rejected';
  at: number;
  reason: FallRejectReason;
}

export type FallDetectorEvent = FallCandidate | FallRejected;

const RAD2DEG = 180 / Math.PI;

function angleDeg(a: readonly number[], b: readonly number[]): number | null {
  const na = Math.hypot(a[0]!, a[1]!, a[2]!);
  const nb = Math.hypot(b[0]!, b[1]!, b[2]!);
  if (na < 0.3 || nb < 0.3) return null; // yerçekimi kestirilemedi
  const c = (a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!) / (na * nb);
  return Math.acos(Math.max(-1, Math.min(1, c))) * RAD2DEG;
}

/**
 * Akışlı düşme dedektörü. `push` her örnekte çağrılır; çoğu örnekte `null` döner.
 * Örnek saatleri artan olmalı; geri giden ya da 1 sn'den büyük boşluklu örnek durumu sıfırlar (sensör uykusu).
 */
export class FallDetector {
  readonly thresholds: Readonly<FallThresholds>;
  private readonly ring: SensorRing;
  private stage: FallStage = 'idle';
  private lastT = -Infinity;
  // serbest düşüş
  private ffStart = 0;
  private ffEnd = 0;
  private ffMin = 1;
  // darbe
  private impStart = 0;
  private impEnd = 0;
  private above = 0;
  private peakG = 0;
  private peakAt = 0;
  private hadFreeFall = false;
  // doğrulama
  private verifyFrom = 0;
  private verifyTo = 0;
  private stillN = 0;
  private totalN = 0;
  private peakGyro = 0;
  private gyroUntil = 0;
  private cooldownUntil = 0;
  private readonly pre: [number, number, number] = [0, 0, 1];
  private readonly post: [number, number, number] = [0, 0, 1];
  private hasPre = false;

  constructor(thresholds: Readonly<FallThresholds> = FALL_THRESHOLDS) {
    const errs = validateFallThresholds(thresholds);
    if (errs.length) throw new Error(`Geçersiz düşme eşikleri: ${errs.join('; ')}`);
    this.thresholds = thresholds;
    // ~3 sn geçmiş: düşme öncesi yön + darbe çevresi jiroskop + doğrulama ortalaması.
    this.ring = new SensorRing(Math.ceil(thresholds.sampleRateHz * 3.2));
  }

  get currentStage(): FallStage {
    return this.stage;
  }

  reset(): void {
    this.stage = 'idle';
    this.ring.clear();
    this.lastT = -Infinity;
    this.cooldownUntil = 0;
  }

  /** Dışarıdan sessiz süre (ör. kullanıcı "İyiyim" dedi). */
  suppressUntil(t: number): void {
    this.cooldownUntil = Math.max(this.cooldownUntil, t);
    this.stage = 'cooldown';
  }

  push(t: number, ax: number, ay: number, az: number, gx: number, gy: number, gz: number): FallDetectorEvent | null {
    if (!Number.isFinite(t) || !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return null;
    const th = this.thresholds;
    if (t <= this.lastT) return null; // geri giden / yinelenen örnek
    if (t - this.lastT > 1_000) {
      // Sensör boşluğu: yarım kalan aşamalar geçersiz (cooldown korunur).
      this.ring.clear();
      if (this.stage !== 'cooldown') this.stage = 'idle';
    }
    this.lastT = t;
    const am = Math.sqrt(ax * ax + ay * ay + az * az);
    const gm = Number.isFinite(gx) && Number.isFinite(gy) && Number.isFinite(gz) ? Math.sqrt(gx * gx + gy * gy + gz * gz) : 0;
    this.ring.push(t, ax, ay, az, am, gm);

    if (this.stage === 'cooldown') {
      if (t < this.cooldownUntil) return null;
      this.stage = 'idle';
    }
    switch (this.stage) {
      case 'idle':
        if (am < th.freeFallG) {
          this.stage = 'free_fall';
          this.ffStart = t;
          this.ffMin = am;
          this.hasPre = this.ring.meanAccel(t - 600, t - 100, this.pre);
          return null;
        }
        if (am >= th.hardImpactG) {
          this.hasPre = this.ring.meanAccel(t - 700, t - 200, this.pre);
          this.beginImpact(t, am, false);
        }
        return null;

      case 'free_fall':
        if (am < th.freeFallG) {
          if (am < this.ffMin) this.ffMin = am;
          if (t - this.ffStart > th.freeFallMaxMs) return this.reject(t, 'free_fall_too_long');
          return null;
        }
        this.ffEnd = t;
        if (this.ffEnd - this.ffStart < th.freeFallMinMs) {
          // Kısa titreşim: serbest düşüş sayılmaz (sert darbe yolu yine açık).
          this.stage = 'idle';
          if (am >= th.hardImpactG) this.beginImpact(t, am, false);
          return null;
        }
        this.stage = 'await_impact';
        if (am >= th.impactG) this.beginImpact(t, am, true);
        return null;

      case 'await_impact':
        if (am >= th.impactG) {
          this.beginImpact(t, am, true);
          return null;
        }
        if (t - this.ffEnd > th.impactWindowMs) return this.reject(t, 'no_impact');
        return null;

      case 'impact': {
        const thr = this.hadFreeFall ? th.impactG : th.hardImpactG * 0.5;
        if (am >= thr) {
          this.above++;
          this.impEnd = t;
          if (am > this.peakG) {
            this.peakG = am;
            this.peakAt = t;
          }
          return null;
        }
        // Darbe bitti.
        if (this.above < th.impactMinSamples) {
          this.stage = this.hadFreeFall ? 'await_impact' : 'idle'; // tek örneklik sıçrama: pencere sürüyor
          if (this.hadFreeFall && t - this.ffEnd > th.impactWindowMs) return this.reject(t, 'no_impact');
          return null;
        }
        const pulseMs = this.impEnd - this.impStart + 1_000 / th.sampleRateHz;
        if (this.hadFreeFall && this.ffMin < th.dropPureG && pulseMs < th.dropPulseMaxMs) return this.reject(t, 'dropped_phone');
        this.stage = 'verify';
        this.gyroUntil = this.peakAt + th.gyroWindowMs;
        this.peakGyro = this.ring.maxGyro(this.peakAt - th.gyroWindowMs, this.peakAt + th.gyroWindowMs);
        this.verifyFrom = this.impEnd + th.settleMs;
        this.verifyTo = this.verifyFrom + th.verifyMs;
        this.stillN = 0;
        this.totalN = 0;
        return null;
      }

      case 'verify': {
        if (t <= this.gyroUntil && gm > this.peakGyro) this.peakGyro = gm;
        if (t < this.verifyFrom) return null;
        if (t > this.gyroUntil && this.peakGyro < th.gyroSpikeRadS) return this.reject(t, 'no_rotation');
        this.totalN++;
        if (Math.abs(am - 1) < th.stillAccelTolG && gm < th.stillGyroRadS) this.stillN++;
        if (t < this.verifyTo) return null;
        if (this.totalN === 0 || this.stillN / this.totalN < th.stillFraction) return this.reject(t, 'not_still');
        let orient: number | null = null;
        if (this.hasPre && this.ring.meanAccel(this.verifyFrom, this.verifyTo, this.post)) orient = angleDeg(this.pre, this.post);
        if (this.peakG < th.hardImpactG && orient !== null && orient < th.orientationChangeDeg) return this.reject(t, 'no_orientation_change');
        const ev: FallCandidate = {
          type: 'candidate',
          impact_at: this.peakAt,
          at: t,
          peak_g: Math.round(this.peakG * 100) / 100,
          peak_gyro: Math.round(this.peakGyro * 100) / 100,
          free_fall_ms: this.hadFreeFall ? Math.round(this.ffEnd - this.ffStart) : 0,
          orientation_change_deg: orient === null ? null : Math.round(orient),
        };
        this.stage = 'cooldown';
        this.cooldownUntil = t + th.cooldownMs;
        return ev;
      }
    }
  }

  private beginImpact(t: number, am: number, hadFreeFall: boolean): void {
    this.stage = 'impact';
    this.hadFreeFall = hadFreeFall;
    this.impStart = t;
    this.impEnd = t;
    this.above = 1;
    this.peakG = am;
    this.peakAt = t;
    if (!hadFreeFall) this.ffMin = 1;
  }

  private reject(t: number, reason: FallRejectReason): FallRejected {
    // Doğrulamaya kadar gelmiş (darbe olmuş) adaylarda kısa sessiz süre; erken aşama retlerinde hemen boşta.
    if (reason === 'not_still' || reason === 'no_orientation_change' || reason === 'no_rotation' || reason === 'dropped_phone') {
      this.stage = 'cooldown';
      this.cooldownUntil = t + Math.min(this.thresholds.cooldownMs, 5_000);
    } else {
      this.stage = 'idle';
    }
    return { type: 'rejected', at: t, reason };
  }
}

// --- sentetik izler (testler + web demosu) ----------------------------------------------------------

export interface SyntheticSample {
  t: number;
  ax: number;
  ay: number;
  az: number;
  gx: number;
  gy: number;
  gz: number;
}

export type FallTraceKind = 'fall' | 'phone_drop' | 'table_tap' | 'sit_down' | 'fall_then_get_up' | 'walking';

/**
 * Bilinen senaryolar için sentetik iz (50 Hz). Sapmasız, belirlenimci (testler kararlı).
 *  - fall: dik duruş → 300 ms kısmi serbest düşüş (0.3 g) → 120 ms ~4 g darbe + 6 rad/s dönme → yerde yatay, hareketsiz.
 *  - phone_drop: saf serbest düşüş (0.02 g, 450 ms) → 40 ms 9 g sivri darbe → hareketsiz (yatay).
 *  - table_tap: serbest düşüş yok, 3.5 g kısa vuruş, dönme yok.
 *  - sit_down: 0.7 g hafif düşüş + 1.8 g oturma, eşik altı.
 *  - fall_then_get_up: düşme imzası, ardından kalkıp yürüme (hareketsizlik yok).
 *  - walking: 1 ± 0.35 g yürüyüş.
 */
export function syntheticFallTrace(kind: FallTraceKind, startT = 0, hz = 50): SyntheticSample[] {
  const dt = 1_000 / hz;
  const out: SyntheticSample[] = [];
  let t = startT;
  const add = (n: number, f: (i: number) => Omit<SyntheticSample, 't'>) => {
    for (let i = 0; i < n; i++) {
      out.push({ t, ...f(i) });
      t += dt;
    }
  };
  const ms = (x: number) => Math.max(1, Math.round(x / dt));
  const upright = () => ({ ax: 0, ay: 1, az: 0.02, gx: 0.02, gy: 0.01, gz: 0 });
  const flat = () => ({ ax: 0.02, ay: 0.03, az: 1, gx: 0.01, gy: 0.02, gz: 0 });
  const walk = (i: number) => ({ ax: 0.1 * Math.sin(i / 3), ay: 1 + 0.35 * Math.sin(i / 2.5), az: 0.05, gx: 0.6 * Math.sin(i / 4), gy: 0.3, gz: 0.2 });

  add(ms(1_000), upright);
  switch (kind) {
    case 'fall':
      add(ms(300), () => ({ ax: 0.1, ay: 0.3, az: 0.1, gx: 2.5, gy: 1, gz: 0.5 }));
      add(ms(120), (i) => ({ ax: 1.5, ay: 2.5 + (i === 2 ? 1.2 : 0), az: 2.6, gx: 6, gy: 2, gz: 1 }));
      add(ms(300), (i) => ({ ax: 0.3 * Math.cos(i), ay: 0.4, az: 1.2, gx: 1.5, gy: 0.5, gz: 0.2 }));
      add(ms(3_200), flat);
      break;
    case 'phone_drop':
      add(ms(450), () => ({ ax: 0.01, ay: 0.02, az: 0.01, gx: 5, gy: 1, gz: 0 }));
      add(ms(40), () => ({ ax: 3, ay: 4, az: 7.5, gx: 6, gy: 3, gz: 2 }));
      add(ms(3_500), flat);
      break;
    case 'table_tap':
      add(ms(40), () => ({ ax: 0.5, ay: 3.4, az: 0.4, gx: 0.3, gy: 0.1, gz: 0 }));
      add(ms(3_500), upright);
      break;
    case 'sit_down':
      add(ms(250), () => ({ ax: 0.05, ay: 0.7, az: 0.1, gx: 0.8, gy: 0.2, gz: 0 }));
      add(ms(100), () => ({ ax: 0.2, ay: 1.8, az: 0.3, gx: 1.2, gy: 0.3, gz: 0 }));
      add(ms(3_000), upright);
      break;
    case 'fall_then_get_up':
      add(ms(300), () => ({ ax: 0.1, ay: 0.3, az: 0.1, gx: 2.5, gy: 1, gz: 0.5 }));
      add(ms(120), () => ({ ax: 1.5, ay: 2.5, az: 2.6, gx: 6, gy: 2, gz: 1 }));
      add(ms(400), flat);
      add(ms(3_000), walk);
      break;
    case 'walking':
      add(ms(5_000), walk);
      break;
  }
  return out;
}

/** Bir izi dedektörden geçirir; üretilen olaylar. */
export function runFallTrace(det: FallDetector, samples: readonly SyntheticSample[]): FallDetectorEvent[] {
  const evs: FallDetectorEvent[] = [];
  for (const s of samples) {
    const e = det.push(s.t, s.ax, s.ay, s.az, s.gx, s.gy, s.gz);
    if (e) evs.push(e);
  }
  return evs;
}
