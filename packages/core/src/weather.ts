/**
 * Faz 14: canlı hava durumu katmanı — sağlayıcıdan bağımsız model, önbellek + yedek zinciri, uyarı kuralları.
 *
 *   WeatherProvider (arayüz)          Open-Meteo (anahtarsız, varsayılan) · MET Norway (yedek) · demo · test
 *        ▲   sırayla denenir
 *   WeatherService.get(lat, lng)      ızgara hücresi (0,1° ≈ 11 km) başına önbellek:
 *                                     taze ≤ 30 dk → ağ yok · hata → son önbellek (≤ 6 sa, `stale: true`) · yoksa null
 *                                     aynı hücreye eşzamanlı istek TEK uçuş; hata sonrası 5 dk geri çekilme
 *   weatherSignal(forecast, pencere)  yağış (yağmur / sağanak / kar / dolu-gök gürültüsü), soğuk, ani düşüş
 *   sunsetHint (sun.ts)               ağsız
 *
 * Gizlilik: sağlayıcıya TAM koordinat gitmez, hücre merkezi gider (0,1° yuvarlama). Kimlik / hesap bilgisi gitmez.
 * Veri alınamazsa arayüz bozulmaz: sinyal yoksa ikon hiç çizilmez.
 */
import { HOUR, MINUTE, type EpochMs } from './time';

export const PRECIP_KINDS = ['none', 'drizzle', 'rain', 'shower', 'snow', 'sleet', 'thunder'] as const;
export type PrecipKind = (typeof PRECIP_KINDS)[number];

export interface WeatherHour {
  /** Saatin başlangıcı (UTC epoch ms). */
  at: EpochMs;
  temp_c: number;
  /** Saatlik yağış miktarı (mm). */
  precip_mm: number;
  /** Yağış olasılığı 0..100 (sağlayıcı vermiyorsa null). */
  precip_prob: number | null;
  kind: PrecipKind;
}

export interface WeatherForecast {
  provider: string;
  /** Hücre merkezi (sorgulanan nokta). */
  lat: number;
  lng: number;
  fetched_at: EpochMs;
  hours: WeatherHour[];
}

export interface WeatherQuery {
  lat: number;
  lng: number;
}

/** Tek bir sağlayıcı. Uygulama hangi sağlayıcının kullanıldığını bilmez. */
export interface WeatherProvider {
  readonly id: string;
  hourly(q: WeatherQuery, signal?: AbortSignal): Promise<WeatherForecast>;
}

/** Kalıcı önbellek (AsyncStorage vb.); isteğe bağlı. */
export interface WeatherStore {
  load(): Promise<Record<string, WeatherForecast> | null>;
  save(entries: Record<string, WeatherForecast>): Promise<void>;
}

export const WEATHER_CACHE = {
  /** Izgara adımı (derece). */
  gridDeg: 0.1,
  freshMs: 30 * MINUTE,
  /** Hata / çevrimdışıyken bu yaşa kadar son önbellek gösterilir. */
  staleMaxMs: 6 * HOUR,
  /** Hata sonrası aynı hücre için yeniden deneme beklemesi. */
  failBackoffMs: 5 * MINUTE,
  /** Kalıcı önbellekte en çok hücre. */
  maxCells: 24,
  /** Sağlayıcı başına zaman aşımı. */
  timeoutMs: 6_000,
} as const;

const round1 = (v: number, step: number) => Math.round(v / step) * step;

/** Hücre anahtarı + sağlayıcıya gidecek merkez (tam koordinat dışarı çıkmaz). */
export function weatherCell(lat: number, lng: number, step: number = WEATHER_CACHE.gridDeg): { key: string; lat: number; lng: number } {
  const la = Number(round1(lat, step).toFixed(2));
  const ln = Number(round1(lng, step).toFixed(2));
  return { key: `${la.toFixed(2)},${ln.toFixed(2)}`, lat: la, lng: ln };
}

export interface WeatherResult {
  forecast: WeatherForecast;
  /** Ağ alınamadı, son önbellek gösteriliyor. */
  stale: boolean;
}

export interface WeatherService {
  /** Önbellekten ya da ağdan; hiçbir şey yoksa null (arayüz ikonu gizler). Asla fırlatmaz. */
  get(lat: number, lng: number): Promise<WeatherResult | null>;
  /** Yalnızca önbellek (render sırasında senkron okuma; ağ yok). */
  peek(lat: number, lng: number): WeatherResult | null;
  clear(): void;
}

export interface WeatherServiceDeps {
  providers: readonly WeatherProvider[];
  now: () => EpochMs;
  store?: WeatherStore | null;
  /** Çevrimdışıysa ağ denenmez (son önbellek). */
  online?: () => boolean;
}

// Çekirdek DOM / Node türlerine bağlı değil: zamanlayıcı ve iptal globalThis'ten (RN, tarayıcı, Node hepsinde var).
type Timer = unknown;
interface AbortSignal {
  readonly aborted: boolean;
}
const G = globalThis as unknown as {
  setTimeout: (f: () => void, ms: number) => Timer;
  clearTimeout: (t: Timer) => void;
  AbortController?: new () => { signal: AbortSignal; abort(): void };
};
const setTimeout = (f: () => void, ms: number) => G.setTimeout(f, ms);
const clearTimeout = (t: Timer) => G.clearTimeout(t);

function withTimeout<T>(p: (signal: AbortSignal | undefined) => Promise<T>, ms: number): Promise<T> {
  const ctl = G.AbortController ? new G.AbortController() : null;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      ctl?.abort();
      reject(new Error('weather_timeout'));
    }, ms);
    p(ctl?.signal).then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export function createWeatherService(deps: WeatherServiceDeps): WeatherService {
  let cache: Record<string, WeatherForecast> = {};
  const failedAt = new Map<string, EpochMs>();
  const inflight = new Map<string, Promise<WeatherResult | null>>();
  let hydrated: Promise<void> | null = null;

  const hydrate = () =>
    (hydrated ??= (async () => {
      try {
        const saved = await deps.store?.load();
        if (saved) cache = { ...saved, ...cache };
      } catch {
        // bozuk önbellek yok sayılır
      }
    })());

  const persist = () => {
    const keys = Object.keys(cache).sort((a, b) => cache[b]!.fetched_at - cache[a]!.fetched_at);
    for (const k of keys.slice(WEATHER_CACHE.maxCells)) delete cache[k];
    void deps.store?.save(cache).catch(() => undefined);
  };

  const fromCache = (key: string, now: EpochMs): WeatherResult | null => {
    const f = cache[key];
    if (!f) return null;
    const age = now - f.fetched_at;
    if (age <= WEATHER_CACHE.freshMs) return { forecast: f, stale: false };
    if (age <= WEATHER_CACHE.staleMaxMs) return { forecast: f, stale: true };
    return null;
  };

  return {
    peek(lat, lng) {
      return fromCache(weatherCell(lat, lng).key, deps.now());
    },
    async get(lat, lng) {
      await hydrate();
      const cell = weatherCell(lat, lng);
      const now = deps.now();
      const hit = fromCache(cell.key, now);
      if (hit && !hit.stale) return hit;
      const failed = failedAt.get(cell.key);
      if ((failed !== undefined && now - failed < WEATHER_CACHE.failBackoffMs) || deps.online?.() === false) return hit;
      const running = inflight.get(cell.key);
      if (running) return running;
      const job = (async (): Promise<WeatherResult | null> => {
        for (const p of deps.providers) {
          try {
            const f = await withTimeout((signal) => p.hourly({ lat: cell.lat, lng: cell.lng }, signal), WEATHER_CACHE.timeoutMs);
            if (!f.hours.length) continue;
            const stamped = { ...f, lat: cell.lat, lng: cell.lng, fetched_at: deps.now() };
            cache[cell.key] = stamped;
            failedAt.delete(cell.key);
            persist();
            return { forecast: stamped, stale: false };
          } catch {
            // sıradaki sağlayıcı
          }
        }
        failedAt.set(cell.key, deps.now());
        return fromCache(cell.key, deps.now());
      })();
      inflight.set(cell.key, job);
      try {
        return await job;
      } finally {
        inflight.delete(cell.key);
      }
    },
    clear() {
      cache = {};
      failedAt.clear();
      void deps.store?.save({}).catch(() => undefined);
    },
  };
}

// --- uyarı kuralları -----------------------------------------------------------------------------

export const WEATHER_RULES = {
  /** Bu olasılık ve miktarın üstü "yağış var" (olasılık yoksa yalnızca miktar). */
  precipProbMin: 50,
  precipMmMin: 0.3,
  snowMmMin: 0.1,
  /** Pencerede en düşük sıcaklık bu ve altıysa "soğuk". [Varsayım] */
  coldC: 5,
  /** 3 saat içinde bu kadar düşüş "ani sıcaklık düşüşü". */
  dropC: 6,
  dropWindowMs: 3 * HOUR,
  /** Plan penceresi en az (kısa buluşmada da bir saati kapsasın). */
  minWindowMs: HOUR,
} as const;

export type WeatherAlertKind = 'thunder' | 'snow' | 'sleet' | 'shower' | 'rain' | 'drizzle' | 'drop' | 'cold';

export interface WeatherSignal {
  /** En önemli uyarı; null = uyarı yok (ikon yine de sade sıcaklıkla gösterilebilir). */
  alert: WeatherAlertKind | null;
  emoji: string;
  /** Kısa başlık: "Yağmur bekleniyor". */
  title: string;
  /** Dokununca: "19:00–21:00 · %70 yağış · 8° → 3°". */
  summary: string;
  temp_c: number;
  min_c: number;
  max_prob: number | null;
  /** Uyarının ilk saati (yağış) ya da düşüşün bittiği saat. */
  at: EpochMs | null;
  stale: boolean;
}

const SEVERITY: Record<WeatherAlertKind, number> = { thunder: 8, snow: 7, sleet: 6, shower: 5, rain: 4, drizzle: 3, drop: 2, cold: 1 };

export const WEATHER_EMOJI: Record<WeatherAlertKind | 'clear', string> = {
  thunder: '⛈️',
  snow: '🌨️',
  sleet: '🌨️',
  shower: '🌧️',
  rain: '🌧️',
  drizzle: '🌦️',
  drop: '🌡️',
  cold: '🥶',
  clear: '🌤️',
};

export const WEATHER_TITLE: Record<WeatherAlertKind, string> = {
  thunder: 'Gök gürültülü sağanak',
  snow: 'Kar bekleniyor',
  sleet: 'Karla karışık yağmur',
  shower: 'Sağanak bekleniyor',
  rain: 'Yağmur bekleniyor',
  drizzle: 'Hafif yağmur',
  drop: 'Hava birden soğuyor',
  cold: 'Hava soğuk',
};

const hhmm = (at: EpochMs, fmt: (ms: EpochMs) => string) => fmt(at);
const deg = (c: number) => `${Math.round(c)}°`;

/**
 * Pencere [from, to] için uyarı. Saat dilimi biçimi çağırandan (`fmtTime`), çekirdek saat dilimi bilmez.
 * Penceredeki saat yoksa (tahmin ufku dışı) null → ikon gizlenir.
 */
export function weatherSignal(
  r: WeatherResult,
  window: { from: EpochMs; to: EpochMs },
  fmtTime: (ms: EpochMs) => string,
): WeatherSignal | null {
  const to = Math.max(window.to, window.from + WEATHER_RULES.minWindowMs);
  const hours = r.forecast.hours.filter((h) => h.at + HOUR > window.from && h.at < to).sort((a, b) => a.at - b.at);
  if (!hours.length) return null;
  let alert: WeatherAlertKind | null = null;
  let alertAt: EpochMs | null = null;
  let maxProb: number | null = null;
  const bump = (k: WeatherAlertKind, at: EpochMs) => {
    if (!alert || SEVERITY[k] > SEVERITY[alert]) {
      alert = k;
      alertAt = at;
    }
  };
  for (const h of hours) {
    if (h.precip_prob !== null) maxProb = Math.max(maxProb ?? 0, h.precip_prob);
    const probOk = h.precip_prob === null || h.precip_prob >= WEATHER_RULES.precipProbMin;
    const snowy = h.kind === 'snow' || h.kind === 'sleet';
    const amountOk = h.precip_mm >= (snowy ? WEATHER_RULES.snowMmMin : WEATHER_RULES.precipMmMin);
    if (probOk && amountOk && h.kind !== 'none') bump(h.kind, h.at);
    else if (probOk && amountOk) bump('rain', h.at);
  }
  // Ani düşüş: pencere boyunca (ve hemen öncesinden) 3 saat içinde ≥ 6° düşüş.
  const span = r.forecast.hours.filter((h) => h.at + WEATHER_RULES.dropWindowMs > window.from && h.at < to).sort((a, b) => a.at - b.at);
  for (let i = 0; i < span.length; i++) {
    for (let j = i + 1; j < span.length && span[j]!.at - span[i]!.at <= WEATHER_RULES.dropWindowMs; j++) {
      if (span[i]!.temp_c - span[j]!.temp_c >= WEATHER_RULES.dropC && span[j]!.at + HOUR > window.from) bump('drop', span[j]!.at);
    }
  }
  const temps = hours.map((h) => h.temp_c);
  const min = Math.min(...temps);
  if (min <= WEATHER_RULES.coldC) bump('cold', hours[temps.indexOf(min)]!.at);
  const first = hours[0]!;
  const last = hours[hours.length - 1]!;
  const a = alert as WeatherAlertKind | null;
  const parts: string[] = [`${hhmm(Math.max(window.from, first.at), fmtTime)}–${hhmm(Math.min(to, last.at + HOUR), fmtTime)}`];
  if (maxProb !== null && maxProb > 0) parts.push(`%${Math.round(maxProb)} yağış`);
  parts.push(first.temp_c - last.temp_c >= 2 ? `${deg(first.temp_c)} → ${deg(last.temp_c)}` : deg(first.temp_c));
  if (r.stale) parts.push('son bilinen');
  return {
    alert: a,
    emoji: WEATHER_EMOJI[a ?? 'clear'],
    title: a ? WEATHER_TITLE[a] : 'Hava uygun',
    summary: parts.join(' · '),
    temp_c: first.temp_c,
    min_c: min,
    max_prob: maxProb,
    at: alertAt,
    stale: r.stale,
  };
}

// --- açık hava mekânı / rota -----------------------------------------------------------------

const OUTDOOR_RE =
  /\b(park|parkı|bahçe|bahçesi|sahil|sahili|plaj|kumsal|stad|stadyum|stadı|arena|festival|konser alanı|açık ?hava|amfi|meydan|meydanı|orman|koru|korusu|mesire|piknik|kamp|teras|iskele|marina|bostan|tepe|tepesi|göl|gölü|şelale|vadi|yayla|botanik|hayvanat|lunapark|sahne|açıkhava|rooftop|bağ|bağları)\b/i;
const OUTDOOR_TYPES = new Set([
  'park',
  'stadium',
  'amusement_park',
  'campground',
  'beach',
  'zoo',
  'tourist_attraction',
  'natural_feature',
  'rv_park',
  'marina',
  'hiking_area',
  'botanical_garden',
  'national_park',
  'plaza',
]);

/** Mekân açık hava mı? Kullanıcı işareti > Places türü > ad sezgisi. [Varsayım] ad sezgisi Türkçe anahtar sözcükler. */
export function isOutdoorVenue(v: { name?: string | null; address?: string | null; types?: readonly string[] | null; outdoor?: boolean | null }): boolean {
  if (typeof v.outdoor === 'boolean') return v.outdoor;
  if (v.types?.some((t) => OUTDOOR_TYPES.has(t))) return true;
  return OUTDOOR_RE.test(`${v.name ?? ''} ${v.address ?? ''}`.toLocaleLowerCase('tr-TR'));
}

/** Rota boyunca en çok `max` örnek nokta (başlangıç, orta, varış) — FARKLI hücrelerden; ağ isteği bu kadarla sınırlı. */
export function routeWeatherPoints<P extends { lat: number; lng: number }>(route: readonly P[], max = 3): P[] {
  if (!route.length) return [];
  const idx = max <= 1 ? [route.length - 1] : Array.from({ length: max }, (_, i) => Math.round((i * (route.length - 1)) / (max - 1)));
  const seen = new Set<string>();
  const out: P[] = [];
  for (const i of idx) {
    const p = route[i]!;
    const k = weatherCell(p.lat, p.lng).key;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

/** Birden çok noktanın sinyalinden en önemlisi (rota). */
export function worstSignal(list: readonly (WeatherSignal | null)[]): WeatherSignal | null {
  let best: WeatherSignal | null = null;
  for (const s of list) {
    if (!s) continue;
    if (!best || (s.alert ? SEVERITY[s.alert] : 0) > (best.alert ? SEVERITY[best.alert] : 0)) best = s;
  }
  return best;
}

// --- sağlayıcı yanıt ayrıştırıcıları (saf; mobil sağlayıcılar fetch + bunları kullanır) ------------------------

/** WMO hava kodu → yağış türü (Open-Meteo `weather_code`). */
export function wmoKind(code: number): PrecipKind {
  if (code >= 95) return 'thunder';
  if (code === 85 || code === 86 || (code >= 71 && code <= 77)) return 'snow';
  if (code === 66 || code === 67 || code === 56 || code === 57) return 'sleet';
  if (code >= 80 && code <= 82) return 'shower';
  if (code >= 61 && code <= 65) return 'rain';
  if (code >= 51 && code <= 55) return 'drizzle';
  return 'none';
}

/** Open-Meteo `/v1/forecast?hourly=temperature_2m,precipitation,precipitation_probability,weather_code&timeformat=unixtime`. */
export function parseOpenMeteo(json: unknown, q: WeatherQuery, now: EpochMs): WeatherForecast {
  const h = (json as { hourly?: Record<string, unknown[]> })?.hourly;
  const time = (h?.time ?? []) as number[];
  const hours: WeatherHour[] = [];
  for (let i = 0; i < time.length; i++) {
    const temp = (h?.temperature_2m as (number | null)[] | undefined)?.[i];
    if (typeof time[i] !== 'number' || typeof temp !== 'number') continue;
    const code = (h?.weather_code as (number | null)[] | undefined)?.[i];
    const mm = (h?.precipitation as (number | null)[] | undefined)?.[i];
    const prob = (h?.precipitation_probability as (number | null)[] | undefined)?.[i];
    hours.push({
      at: time[i]! * 1000,
      temp_c: temp,
      precip_mm: typeof mm === 'number' ? mm : 0,
      precip_prob: typeof prob === 'number' ? prob : null,
      kind: typeof code === 'number' ? wmoKind(code) : 'none',
    });
  }
  return { provider: 'open-meteo', lat: q.lat, lng: q.lng, fetched_at: now, hours };
}

/** MET Norway `locationforecast/2.0/compact` sembol kodu → tür. */
export function metNoKind(symbol: string | undefined): PrecipKind {
  const s = symbol ?? '';
  if (s.includes('thunder')) return 'thunder';
  if (s.includes('sleet')) return 'sleet';
  if (s.includes('snow')) return 'snow';
  if (s.includes('showers')) return 'shower';
  if (s.includes('drizzle') || s.startsWith('light')) return s.includes('rain') ? 'drizzle' : 'none';
  if (s.includes('rain')) return 'rain';
  return 'none';
}

export function parseMetNo(json: unknown, q: WeatherQuery, now: EpochMs): WeatherForecast {
  type Step = { time?: string; data?: { instant?: { details?: { air_temperature?: number } }; next_1_hours?: { summary?: { symbol_code?: string }; details?: { precipitation_amount?: number; probability_of_precipitation?: number } } } };
  const ts = ((json as { properties?: { timeseries?: Step[] } })?.properties?.timeseries ?? []) as Step[];
  const hours: WeatherHour[] = [];
  for (const s of ts) {
    const at = s.time ? Date.parse(s.time) : NaN;
    const temp = s.data?.instant?.details?.air_temperature;
    const n1 = s.data?.next_1_hours;
    if (!Number.isFinite(at) || typeof temp !== 'number' || !n1) continue;
    hours.push({
      at,
      temp_c: temp,
      precip_mm: n1.details?.precipitation_amount ?? 0,
      precip_prob: typeof n1.details?.probability_of_precipitation === 'number' ? n1.details.probability_of_precipitation : null,
      kind: metNoKind(n1.summary?.symbol_code),
    });
  }
  return { provider: 'met-no', lat: q.lat, lng: q.lng, fetched_at: now, hours };
}
