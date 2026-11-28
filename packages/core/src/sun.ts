/**
 * Faz 14: gün doğumu / gün batımı — AĞ YOK, cihazda hesaplanır (NOAA basitleştirilmiş güneş konumu; ±1–2 dk).
 * Hava durumu sağlayıcısı düşse de gün batımı bilgisi her zaman vardır.
 */
import { DAY, MINUTE, type EpochMs } from './time';

const RAD = Math.PI / 180;
/** Ufuk kırılması + güneş yarıçapı (resmî gün doğumu / batımı). */
const ZENITH = 90.833;

export interface SunTimes {
  /** Kutup gecesi / gündüzü: null. */
  sunrise: EpochMs | null;
  sunset: EpochMs | null;
}

/** `at` anını içeren UTC gününün gün doğumu ve batımı (koordinat: derece). */
export function sunTimes(at: EpochMs, lat: number, lng: number): SunTimes {
  const day0 = Math.floor(at / DAY) * DAY; // UTC gece yarısı
  const jd = day0 / DAY + 2440587.5;
  const t = (jd - 2451545.0) / 36525;
  const L0 = (280.46646 + t * (36000.76983 + 0.0003032 * t)) % 360;
  const M = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const C = Math.sin(M * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * t) + Math.sin(3 * M * RAD) * 0.000289;
  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * t;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD));
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqTime =
    4 *
    (y * Math.sin(2 * L0 * RAD) -
      2 * e * Math.sin(M * RAD) +
      4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) -
      0.5 * y * y * Math.sin(4 * L0 * RAD) -
      1.25 * e * e * Math.sin(2 * M * RAD)) /
    RAD; // dakika
  const cosH = (Math.cos(ZENITH * RAD) - Math.sin(lat * RAD) * Math.sin(decl)) / (Math.cos(lat * RAD) * Math.cos(decl));
  if (cosH > 1 || cosH < -1) return { sunrise: null, sunset: null };
  const H = Math.acos(cosH) / RAD; // derece
  const noonMin = 720 - 4 * lng - eqTime; // UTC dakika
  return {
    sunrise: Math.round(day0 + (noonMin - 4 * H) * MINUTE),
    sunset: Math.round(day0 + (noonMin + 4 * H) * MINUTE),
  };
}

/** `at`'e en yakın gün batımı (yerel gün UTC gününden kayabildiği için önceki / sonraki gün de denenir). */
export function nearestSunset(at: EpochMs, lat: number, lng: number): EpochMs | null {
  let best: EpochMs | null = null;
  for (const d of [-DAY, 0, DAY]) {
    const s = sunTimes(at + d, lat, lng).sunset;
    if (s !== null && (best === null || Math.abs(s - at) < Math.abs(best - at))) best = s;
  }
  return best;
}

export const SUNSET_RULES = {
  /** Plan gün batımından en çok bu kadar önce başlıyorsa / sürüyorsa gün batımı gösterilir. */
  beforeMs: 90 * MINUTE,
  /** Gün batımından bu kadar sonrasına kadar başlayan plan için "hava kararmış olacak". */
  afterMs: 45 * MINUTE,
} as const;

export type SunsetHint = { kind: 'sunset'; at: EpochMs } | { kind: 'dark'; at: EpochMs };

/**
 * Plan penceresi [from, to] gün batımına yakınsa ipucu: başlangıç gün batımından ≤ 90 dk önce ve plan gün batımında
 * sürüyorsa → "🌇 Gün batımı 17:42"; başlangıç gün batımından sonraysa (≤ 45 dk + sonrası) → "🌙 Hava kararmış olacak".
 */
export function sunsetHint(window: { from: EpochMs; to: EpochMs }, lat: number, lng: number): SunsetHint | null {
  const sunset = nearestSunset(window.from, lat, lng);
  if (sunset === null) return null;
  if (window.from <= sunset && window.from >= sunset - SUNSET_RULES.beforeMs) return { kind: 'sunset', at: sunset };
  if (window.from < sunset && window.to >= sunset) return { kind: 'sunset', at: sunset };
  if (window.from > sunset && window.from <= sunset + SUNSET_RULES.afterMs) return { kind: 'dark', at: sunset };
  return null;
}
