/**
 * Faz 13: Düşük Pil Tasarruf Modu (uygulamanın kendi güç kısıtı; saf).
 *
 * Giriş / çıkış (histerezisli, tek reducer):
 *  - Otomatik: şarjda değil ve pil ≤ eşik (varsayılan %15, ayarlardan %10–%30, 5'er adım) → AÇIK.
 *  - İşletim sistemi tasarruf modu (iOS Düşük Güç Modu / Android Pil Tasarrufu) açıksa da AÇIK [Varsayım].
 *  - Elle "Şimdi aç" (kullanıcı) → şarja takılana ya da elle kapatılana kadar AÇIK.
 *  - Çıkış: şarja takıldı ya da pil ≥ eşik + `exitHysteresisPct` (titremeyi önler); elle açıldıysa yalnızca şarj / elle.
 *  - Pil bilinmiyorsa (null) durum DEĞİŞMEZ.
 *
 * Son nefes (`last_gasp`): şarjda değilken pil ≤ `lastGaspPct` olunca BİR KEZ: son doğrulanmış koordinat + zaman
 * damgası + pil hemen diske yazılır ve tek paket zorla yayınlanır (cihaz kapanmadan önce alıcı son yeri görsün).
 * Yeniden kurulma: şarj ya da pil ≥ lastGaspPct + 5.
 *
 * Etkisi (`POWER_SAVER_POLICY`): takip matrisi en az 'low' bandına iner (`selectTrackingPlan({ powerSaver })`),
 * sabitken ön planda da en seyrek aralık; harita efektleri / pin animasyonu kapanır; ETA ve adres yenilemeleri
 * seyrekleşir; widget fotoğraf indirme gibi zorunlu olmayan arka plan işleri ertelenir. SOS, Güvenli Dönüş ve
 * düşme algılama ASLA kısılmaz (güvenlik).
 */
import { MINUTE, SECOND, type EpochMs } from './time';

export const POWER_SAVER_LIMITS = {
  defaultThresholdPct: 15,
  minThresholdPct: 10,
  maxThresholdPct: 30,
  thresholdStepPct: 5,
  exitHysteresisPct: 5,
  lastGaspPct: 3,
} as const;

export const POWER_SAVER_STORAGE_KEY = 'konum.power_saver.v1';

export interface PowerSaverSettings {
  /** Eşikte otomatik aç. */
  auto: boolean;
  threshold_pct: number;
  /** İşletim sistemi tasarruf moduna uy. */
  follow_os: boolean;
}

export const DEFAULT_POWER_SAVER_SETTINGS: Readonly<PowerSaverSettings> = Object.freeze({
  auto: true,
  threshold_pct: POWER_SAVER_LIMITS.defaultThresholdPct,
  follow_os: true,
});

export type PowerSaverReason = 'auto' | 'os' | 'manual';

export interface PowerSaverState {
  active: boolean;
  reason: PowerSaverReason | null;
  since: EpochMs | null;
  /** Elle açma isteği (şarja takılınca düşer). */
  manual: boolean;
  /** Bu deşarjda son nefes yapıldı mı. */
  last_gasp_done: boolean;
  last_pct: number | null;
  charging: boolean | null;
  /** İşletim sistemi tasarruf modu (son bilinen). */
  os_low_power: boolean;
}

export const initialPowerSaverState = (): PowerSaverState => ({
  active: false,
  reason: null,
  since: null,
  manual: false,
  last_gasp_done: false,
  last_pct: null,
  charging: null,
  os_low_power: false,
});

/** Eşik 10..30 aralığına ve 5'lik adıma oturtulur. */
export function clampThreshold(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : POWER_SAVER_LIMITS.defaultThresholdPct;
  const step = POWER_SAVER_LIMITS.thresholdStepPct;
  const r = Math.round(n / step) * step;
  return Math.max(POWER_SAVER_LIMITS.minThresholdPct, Math.min(POWER_SAVER_LIMITS.maxThresholdPct, r));
}

export function parsePowerSaverSettings(raw: unknown): PowerSaverSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_POWER_SAVER_SETTINGS };
  const o = raw as Record<string, unknown>;
  return {
    auto: typeof o.auto === 'boolean' ? o.auto : DEFAULT_POWER_SAVER_SETTINGS.auto,
    threshold_pct: clampThreshold(o.threshold_pct),
    follow_os: typeof o.follow_os === 'boolean' ? o.follow_os : DEFAULT_POWER_SAVER_SETTINGS.follow_os,
  };
}

export function parsePowerSaverState(raw: unknown): PowerSaverState {
  const d = initialPowerSaverState();
  if (!raw || typeof raw !== 'object') return d;
  const o = raw as Record<string, unknown>;
  const reason = o.reason === 'auto' || o.reason === 'os' || o.reason === 'manual' ? o.reason : null;
  const active = o.active === true && reason !== null;
  return {
    active,
    reason: active ? reason : null,
    since: active && typeof o.since === 'number' ? o.since : null,
    manual: o.manual === true,
    last_gasp_done: o.last_gasp_done === true,
    last_pct: typeof o.last_pct === 'number' && Number.isFinite(o.last_pct) ? o.last_pct : null,
    charging: typeof o.charging === 'boolean' ? o.charging : null,
    os_low_power: o.os_low_power === true,
  };
}

export type PowerSaverEvent =
  | { type: 'battery'; pct: number | null; charging: boolean | null; os_low_power?: boolean | null; at: EpochMs }
  | { type: 'manual_on'; at: EpochMs }
  | { type: 'manual_off'; at: EpochMs }
  | { type: 'settings'; at: EpochMs };

export interface PowerSaverStep {
  state: PowerSaverState;
  entered: boolean;
  exited: boolean;
  /** Bu adımda son nefes yapılmalı (tek sefer). */
  last_gasp: boolean;
}

/** Tek, deterministik geçiş fonksiyonu. `os_low_power` verilmezse son bilinen değer kullanılır. */
export function powerSaverReduce(prev: PowerSaverState, settings: PowerSaverSettings, e: PowerSaverEvent): PowerSaverStep {
  const s: PowerSaverState = { ...prev };
  let lastGasp = false;
  if (e.type === 'battery') {
    if (e.charging !== null) s.charging = e.charging;
    if (e.pct !== null && Number.isFinite(e.pct)) s.last_pct = Math.max(0, Math.min(100, e.pct));
    if (e.os_low_power !== undefined && e.os_low_power !== null) s.os_low_power = e.os_low_power;
  } else if (e.type === 'manual_on') {
    s.manual = true;
  } else if (e.type === 'manual_off') {
    s.manual = false;
  }
  const pct = s.last_pct;
  const charging = s.charging === true;
  const osLowPower = s.os_low_power;
  if (charging) s.manual = false; // elle açma şarja kadar

  // Son nefes (tek sefer / deşarj).
  if (charging || (pct !== null && pct >= POWER_SAVER_LIMITS.lastGaspPct + 5)) s.last_gasp_done = false;
  else if (pct !== null && pct <= POWER_SAVER_LIMITS.lastGaspPct && !s.last_gasp_done) {
    s.last_gasp_done = true;
    lastGasp = true;
  }

  const th = clampThreshold(settings.threshold_pct);
  let want: PowerSaverReason | null = null;
  if (s.manual) want = 'manual';
  else if (!charging && settings.follow_os && osLowPower) want = 'os';
  else if (!charging && settings.auto && pct !== null) {
    if (pct <= th) want = 'auto';
    else if (prev.active && prev.reason === 'auto' && pct < th + POWER_SAVER_LIMITS.exitHysteresisPct) want = 'auto'; // histerezis
  } else if (!charging && settings.auto && pct === null && prev.active && prev.reason === 'auto') {
    want = 'auto'; // pil okunamadı: durum korunur
  }

  const wasActive = prev.active;
  s.active = want !== null;
  s.reason = want;
  s.since = s.active ? (wasActive && prev.since !== null ? prev.since : e.at) : null;
  return { state: s, entered: !wasActive && s.active, exited: wasActive && !s.active, last_gasp: lastGasp };
}

/** Kısıtlama politikası (tasarruf modu açıkken). */
export const POWER_SAVER_POLICY = {
  /** Harita nabız halkası / pin hareket animasyonu. */
  mapEffects: false,
  /** ETA (rota) yeniden hesaplama aralığı (normal 15 sn). */
  etaRefreshMs: 5 * MINUTE,
  /** Adres (ters geocode) yenileme aralığı (normal 60 sn). */
  addressRefreshMs: 10 * MINUTE,
  /** Zorunlu olmayan arka plan işleri (widget fotoğraf indirme, geçmiş bakımı) ertelenir. */
  deferBackgroundJobs: true,
  /** Kilit ekranı canlı sayacı: yalnızca içerik değişince (zaten öyle), nabız 2 dk. */
  livePulseMs: 2 * MINUTE,
} as const;

/** Normal kip değerleri (gösterge ekranında karşılaştırma için). */
export const POWER_NORMAL_POLICY = {
  etaRefreshMs: 15 * SECOND,
  addressRefreshMs: 60 * SECOND,
  livePulseMs: 30 * SECOND,
} as const;

/** Aralık: tasarruf açıksa politika değeri, değilse normal. */
export const saverInterval = (active: boolean, normalMs: number, saverMs: number): number => (active ? Math.max(normalMs, saverMs) : normalMs);

export interface PowerSaverStatusText {
  title: string;
  body: string;
}

/** Gösterge metni (harita çipi + ayarlar). */
export function powerSaverStatusText(s: Pick<PowerSaverState, 'active' | 'reason' | 'last_pct' | 'charging'>, settings: Pick<PowerSaverSettings, 'threshold_pct' | 'auto'>): PowerSaverStatusText {
  const pct = s.last_pct === null ? null : Math.round(s.last_pct);
  const pctText = pct === null ? '' : ` · Pil %${pct}`;
  if (!s.active) {
    if (s.charging) return { title: 'Pil tasarrufu kapalı', body: `Şarj oluyor${pctText}` };
    return {
      title: 'Pil tasarrufu kapalı',
      body: settings.auto ? `Pil %${clampThreshold(settings.threshold_pct)} ve altına inince kendiliğinden açılır${pctText}` : `Otomatik açılma kapalı${pctText}`,
    };
  }
  const why = s.reason === 'manual' ? 'Elle açıldı' : s.reason === 'os' ? 'Telefonun tasarruf modu açık' : `Pil %${clampThreshold(settings.threshold_pct)} eşiğinin altında`;
  return { title: 'Pil tasarrufu açık', body: `${why}${pctText}. Konum daha seyrek güncelleniyor, harita efektleri kapalı.` };
}

/** Ayarlar ekranındaki "neler kısıldı" listesi. */
export const POWER_SAVER_EFFECTS: readonly string[] = [
  'Konum güncellemesi seyrekleşir: hareket ederken yaklaşık 2 kat aralık, dururken en seyrek aralık.',
  'Harita nabız halkaları ve pin animasyonları durur.',
  'Varış süresi 5 dakikada, adres 10 dakikada bir yenilenir.',
  'Fotoğraf indirme gibi zorunlu olmayan arka plan işleri ertelenir.',
  `Pil %${POWER_SAVER_LIMITS.lastGaspPct}'e inince son doğrulanmış konumun hemen kaydedilip paylaştığın kişilere gönderilir.`,
  'SOS, Güvenli Dönüş ve düşme algılama hiçbir zaman kısılmaz.',
];
