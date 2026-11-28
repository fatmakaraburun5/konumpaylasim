/**
 * Faz 13: yerel düşme algılama modülünün JS sarmalayıcısı (modules/konum-fall).
 *
 *  - iOS: CMMotionManager device motion, seri arka plan OperationQueue (ios/KonumFallModule.swift)
 *  - Android: SensorManager, HandlerThread + donanım toplu teslimi (android/.../KonumFallModule.kt)
 *
 * Örnekleme ve filtreleme tamamen yerelde, UI iş parçacığı dışında; JS'e yalnızca doğrulanmış aday (`onFall`) gelir.
 * Eşikler core `FALL_THRESHOLDS`'tan `configure` ile gider (tek kaynak). Modül yoksa (Expo Go, web, jest) tüm işlevler
 * güvenli varsayılan döner ve servis "kullanılamıyor" der.
 * [Varsayım] Yerel kod bu ortamda derlenmedi (Xcode / Android SDK yok).
 */
import type { FallThresholds } from '@konum/core';
import { requireOptionalNativeModule } from 'expo-modules-core';

export interface NativeFallEvent {
  impact_at: number;
  /** Duvar saati (ms), cihaz. */
  at: number;
  peak_g: number;
  peak_gyro: number;
  free_fall_ms: number;
  orientation_change_deg: number | null;
  source: 'ios' | 'android' | 'js';
}

interface Subscription {
  remove: () => void;
}

export interface KonumFallNative {
  isAvailable: () => boolean;
  hasGyroscope: () => boolean;
  configure: (t: Record<string, number>) => void;
  suppressUntil: (wallMs: number) => void;
  start: () => boolean;
  stop: () => void;
  isRunning: () => boolean;
  addListener: (event: 'onFall', cb: (e: unknown) => void) => Subscription;
}

let native: KonumFallNative | null | undefined;
function mod(): KonumFallNative | null {
  if (native === undefined) {
    try {
      native = requireOptionalNativeModule<KonumFallNative>('KonumFall');
    } catch {
      native = null;
    }
  }
  return native;
}

/** Testler / web demosu için yerel modülü değiştirir (null = yok). */
export function __setNativeFallModuleForTests(m: KonumFallNative | null | undefined): void {
  native = m;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Yerelden gelen olayı doğrular (bozuk olay yok sayılır). */
export function parseFallEvent(v: unknown): NativeFallEvent | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const at = num(o.at);
  const impact = num(o.impact_at);
  const peak = num(o.peak_g);
  if (at === null || at <= 0 || impact === null || peak === null || peak < 0 || peak > 64) return null;
  const src = o.source === 'ios' || o.source === 'android' ? o.source : 'js';
  return {
    impact_at: Math.round(impact),
    at: Math.round(at),
    peak_g: peak,
    peak_gyro: num(o.peak_gyro) ?? 0,
    free_fall_ms: Math.max(0, num(o.free_fall_ms) ?? 0),
    orientation_change_deg: num(o.orientation_change_deg),
    source: src,
  };
}

export function isFallModuleAvailable(): boolean {
  const m = mod();
  if (!m) return false;
  try {
    return m.isAvailable();
  } catch {
    return false;
  }
}

/**
 * Algılamayı başlatır; durdurma işlevi döner (modül yoksa null). Durdurma dinleyiciyi kaldırır ve yerel sensör
 * kaydını + iş parçacığını kapatır (idempotent).
 */
export function startNativeFallDetection(thresholds: Readonly<FallThresholds>, onFall: (e: NativeFallEvent) => void): (() => void) | null {
  const m = mod();
  if (!m || !isFallModuleAvailable()) return null;
  let sub: Subscription | null = null;
  try {
    m.configure({ ...thresholds } as unknown as Record<string, number>);
    sub = m.addListener('onFall', (raw) => {
      const e = parseFallEvent(raw);
      if (e) onFall(e);
    });
    if (!m.start()) {
      sub.remove();
      return null;
    }
  } catch {
    sub?.remove();
    return null;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    sub?.remove();
    try {
      m.stop();
    } catch {
      /* yok sayılır */
    }
  };
}

export function suppressNativeFall(untilWallMs: number): void {
  try {
    mod()?.suppressUntil(untilWallMs);
  } catch {
    /* yok sayılır */
  }
}
