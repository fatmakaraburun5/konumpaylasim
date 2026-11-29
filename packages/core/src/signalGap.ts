/**
 * Faz 15: tünel / metro / kapalı alan "Sinyal zayıf / Kapalı alan" rozeti (saf).
 *
 * Amaç: alıcı, güncelleme kesintisini "durdu" ya da "paylaşımı kapattı" diye yorumlamasın.
 *
 * Gönderen tarafı (isteğe bağlı paket alanı `sig`): konum hattı her örnekte `signalHintOf` ile ipucu üretir.
 *   - `under`: hareket hâlindeyken (araç / koşu / ≥ 4 m/s) doğruluk birden kötüleşti (≥ 150 m ya da önceki değerin
 *     4 katı): tünel, metro, yeraltı geçidi. GPS kesildiği an genellikle hücre ağı hâlâ vardır; paket bu an çıkar.
 *   - `weak`: doğruluk ≥ 100 m (kapalı alan / bina içi).
 *   İpucu değişince yayın zorlanır (alıcı kesintiden ÖNCE haberdar olsun).
 * Mola (Faz 12): paket `brk` = mola bitişi taşır; molada rozet GÖSTERİLMEZ (kişi bilerek durdu).
 * Görünmez Ol / paylaşım bitti: paket silinir, işaretçi zaten kalkar (rozet çıkmaz).
 *
 * Alıcı tarafı (`signalBadgeOf`): Faz 3 alıcı durumu `delayed` / `offline_suspected` iken ya da gönderen ipucu
 * bıraktıysa ve beklenen aralık geçtiyse rozet; `stale` (6 sa+) ise rozet yok (Faz 3 "Uzun süredir güncelleme yok").
 * Yeni paket gelince durum `live` olur, rozet kendiliğinden kalkar; ilk 60 sn "Yeniden canlı" kısa notu gösterilir.
 */
import { formatAgo, formatClock } from './format';
import { SIGNAL_HINTS, type SignalHint } from './packet';
import type { ReceiverStatus } from './receiverStatus';
import { MINUTE, SECOND, type EpochMs } from './time';

export { SIGNAL_HINTS, type SignalHint };

export const SIGNAL_RULES = {
  weakAccuracyM: 100,
  underAccuracyM: 150,
  underJumpFactor: 4,
  movingSpeedMps: 4,
  /** İpuçlu pakette beklenen aralığın bu oranı geçince rozet (tam `delayed` eşiğini beklemeden). */
  hintedOverdueFactor: 1,
  /** Sinyal dönünce "Yeniden canlı" notu süresi. */
  recoveredMs: 60 * SECOND,
  /**
   * Rozet en çok bu kadar sessizliğe kadar (tünel / metro dakikalar sürer). Daha uzunsa Faz 3 "Bağlantısı kopmuş
   * olabilir" kalır [Varsayım]. Gönderen ipucu bıraktıysa (gerçekten yeraltına girdi) daha uzun.
   */
  maxGapMs: 30 * MINUTE,
  maxHintedGapMs: 90 * MINUTE,
  /** Mola en çok bu kadar ileride olabilir (paket kuralı). */
  maxBreakAheadMs: 31 * MINUTE,
} as const;

export const SIGNAL_TEXT = {
  badge: 'Sinyal zayıf / Kapalı alan',
  short: 'Sinyal zayıf',
  recovered: 'Yeniden canlı',
} as const;

/** Gönderen: bu örnek için ipucu. `prevAccuracy` = bir önceki örneğin doğruluğu. Saf. */
export function signalHintOf(i: { accuracy: number; prevAccuracy: number | null; speed_mps: number | null; moving: boolean }): SignalHint | null {
  const moving = i.moving || (i.speed_mps ?? 0) >= SIGNAL_RULES.movingSpeedMps;
  const jumped = i.prevAccuracy !== null && i.prevAccuracy > 0 && i.accuracy >= i.prevAccuracy * SIGNAL_RULES.underJumpFactor;
  if (moving && (i.accuracy >= SIGNAL_RULES.underAccuracyM || (jumped && i.accuracy >= SIGNAL_RULES.weakAccuracyM / 2))) return 'under';
  if (i.accuracy >= SIGNAL_RULES.weakAccuracyM) return 'weak';
  return null;
}

export interface SignalBadge {
  kind: 'gap' | 'recovered';
  /** "Sinyal zayıf / Kapalı alan" ya da "Yeniden canlı". */
  text: string;
  /** "Son güncelleme 14:05 · 6 dk önce" (yalnızca gap). */
  since: string | null;
  /** Gönderen ipucu (yoksa yalnızca sessizlikten çıkarıldı). */
  hint: SignalHint | null;
  /** Son bilinen ölçüm anı. */
  last_at: EpochMs;
}

export interface SignalBadgeInput {
  status: ReceiverStatus;
  /** Gösterilen (son bilinen) koordinatın ölçüm anı. */
  recorded_at: EpochMs;
  /** Son paketin sunucuya ulaştığı an. */
  server_ts: EpochMs;
  /** Beklenen aralık (Faz 3 `effectiveHbMs`). */
  hbMs: number;
  sig?: SignalHint | null;
  brk?: EpochMs | null;
  /** Bu kişi için en son gap rozetinin görüldüğü an (alıcı hafızası; "Yeniden canlı" için). */
  lastGapSeenAt?: EpochMs | null;
  now: EpochMs;
}

export function signalBadgeOf(i: SignalBadgeInput, fmtClock: (ms: EpochMs) => string = formatClock): SignalBadge | null {
  if (i.brk && i.brk > i.now) return null;
  if (i.status === 'stale') return null;
  const silence = Math.max(0, i.now - i.server_ts);
  if (silence > (i.sig ? SIGNAL_RULES.maxHintedGapMs : SIGNAL_RULES.maxGapMs)) return null;
  const gap =
    i.status === 'delayed' ||
    i.status === 'offline_suspected' ||
    (!!i.sig && i.status !== 'live' && silence > i.hbMs * SIGNAL_RULES.hintedOverdueFactor);
  if (gap) {
    return {
      kind: 'gap',
      text: SIGNAL_TEXT.badge,
      since: `Son güncelleme ${fmtClock(i.recorded_at)} · ${formatAgo(i.recorded_at, i.now)}`,
      hint: i.sig ?? null,
      last_at: i.recorded_at,
    };
  }
  if (i.status === 'live' && i.lastGapSeenAt && i.server_ts > i.lastGapSeenAt && i.now - i.server_ts <= SIGNAL_RULES.recoveredMs) {
    return { kind: 'recovered', text: SIGNAL_TEXT.recovered, since: null, hint: null, last_at: i.recorded_at };
  }
  return null;
}
