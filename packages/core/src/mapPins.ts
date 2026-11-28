/**
 * Faz 14: "Burada Buluşalım" toplanma pini ve kat / blok notlu "Park Yerim" pini.
 *
 * Yeni koleksiyon AÇILMADI: iki pin de Faz 4 yer notunun (`place_notes/{id}`) türlenmiş hâlidir; `pin` alanı
 * türü, kapsamı ve park ayrıntısını taşır. Böylece aynı callable'lar (`place_note_upsert` / `place_note_delete`),
 * aynı Firestore kuralları (sahibi + `visible_to`), aynı süpürücü / TTL ve hesap silme temizliği geçerlidir.
 *
 * Kurallar (sunucu `place_note_upsert` uygular, istemci aynı fonksiyonlarla önden gösterir):
 *  - Park pini: kişi başına TEK etkin park pini. Yenisi bırakılınca eskisi aynı işlemde silinir.
 *  - Toplanma pini: kişi başına etkinlik başına tek (etkinliksiz serbest pin de tek yuva). Yenisi eskisinin yerine geçer.
 *  - Kitle (karşılıklı izin, Faz 8):
 *      park  → sahibin `location_view` izni verdiği arkadaşlar (park yeri = sahibin nerede olduğu bilgisi).
 *              Sahip GÖRÜNMEZ ise kitle boşalır (yalnızca kendisi görür); görünmez olunca mevcut park pini özelleşir.
 *      meet  → sahibin verdiği `location_view` YA DA arkadaşın sahibe verdiği `meetup_invite` (Faz 5 davet yönü;
 *              toplanma noktası bir mekândır, sahibin konumu değildir).
 *              Görünmez mod toplanma pinini engellemez.
 *    Mola (Faz 12) pinleri etkilemez: pin canlı konum değildir.
 *  - Kapsam: `timed` (seçilen süre), `session` (sahibin arkadaş paylaşımları bitince istemci siler; sunucu süresi en
 *    çok 1 gün), `event` (etkinlik başlangıcı + 3 saate kadar; etkinlik iptal / bitince istemci siler).
 *  - Koordinat yalnızca belgede (Firestore kuralı okuyucuyu sınırlar); push / kilit ekranı metninde YOK.
 */
import type { UserId } from './model';
import { haversineM } from './geo';
import { formatDistanceTr } from './mapsPolicy';
import { NOTE_DURATIONS, NOTE_LIMITS, sanitizeNoteText, type PlaceNote } from './notes';
import { HOUR, MINUTE, type EpochMs } from './time';
import { PARK_MODES, PIN_LIMITS, PinMetaSchema, type ParkDetail, type ParkMode, type PinKind, type PinMeta, type PinScope } from './mapPinSchema';

export * from './mapPinSchema';

export type MapPin = PlaceNote & { pin: PinMeta };

export const isMapPin = (n: PlaceNote): n is MapPin => !!n.pin;
export const isParkPin = (n: PlaceNote): n is MapPin => n.pin?.kind === 'park';
export const isMeetPin = (n: PlaceNote): n is MapPin => n.pin?.kind === 'meet';

// --- metin ------------------------------------------------------------------------------------

export const PIN_TEXT = {
  meetTitle: 'Burada Buluşalım',
  parkTitle: 'Park Yerim',
  transitTitle: 'İndiğim durak',
  bikeTitle: 'Bisikletim burada',
  meetDrop: '👋 Burada Buluşalım',
  parkDrop: '🅿️ Park Yerim',
  parkPrivate: 'Yalnızca sen görüyorsun',
  invisibleParkPrivate: 'Görünmezken park yerin yalnızca sana görünür',
  removed: 'Pin kaldırıldı',
} as const;

export const PIN_EMOJI: Record<PinKind | ParkMode, string> = { meet: '👋', park: '🅿️', car: '🅿️', transit: '🚉', bike: '🚲' };

/** Hızlı çipler (kat / renk). Kullanıcı serbest de yazabilir. */
export const PARK_LEVEL_CHIPS = ['-3', '-2', '-1', 'Zemin', '1', '2', '3'] as const;
export const PARK_SPOT_CHIPS = ['Mavi', 'Kırmızı', 'Yeşil', 'Sarı', 'Turuncu', 'Mor'] as const;
export const PARK_HINT_CHIPS = ['Giriş kapısı yakını', 'Asansör yanı', 'Doğu Kapısı Yakını', 'Batı Kapısı Yakını'] as const;

const lowerTr = (s: string) => s.toLocaleLowerCase('tr-TR');

function part(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return sanitizeNoteText(raw, PIN_LIMITS.partMaxChars);
}

/** "B2" → "B2 Blok"; zaten "blok" geçiyorsa olduğu gibi. */
export function blockText(raw: string | null | undefined): string | null {
  const s = part(raw);
  if (!s) return null;
  return /blok|block/i.test(s) ? s : `${s} Blok`;
}

/** "-2" → "-2. Kat", "zemin" → "Zemin Kat", "2. kat" olduğu gibi. */
export function levelText(raw: string | null | undefined): string | null {
  const s = part(raw);
  if (!s) return null;
  if (/kat/i.test(s)) return s;
  if (/^zemin$/i.test(s)) return 'Zemin Kat';
  if (/^-?\d{1,2}$/.test(s)) return `${s}. Kat`;
  return s;
}

/** "Mavi" → "Mavi Kolon"; renk dışı serbest metin olduğu gibi. */
export function spotText(raw: string | null | undefined): string | null {
  const s = part(raw);
  if (!s) return null;
  return (PARK_SPOT_CHIPS as readonly string[]).some((c) => lowerTr(c) === lowerTr(s)) ? `${s} Kolon` : s;
}

export function sanitizeParkDetail(d: Partial<ParkDetail> | null | undefined): ParkDetail {
  return {
    mode: d?.mode && (PARK_MODES as readonly string[]).includes(d.mode) ? d.mode : 'car',
    block: part(d?.block),
    level: part(d?.level),
    spot: part(d?.spot),
    hint: part(d?.hint),
  };
}

/** "B2 Blok · -2. Kat · Mavi Kolon · Doğu Kapısı Yakını" (boşsa null). */
export function parkLabel(d: ParkDetail | null | undefined): string | null {
  if (!d) return null;
  const parts = [blockText(d.block), levelText(d.level), spotText(d.spot), part(d.hint)].filter((x): x is string => !!x);
  return parts.length ? parts.join(' · ') : null;
}

export function parkTitle(mode: ParkMode): string {
  return mode === 'transit' ? PIN_TEXT.transitTitle : mode === 'bike' ? PIN_TEXT.bikeTitle : PIN_TEXT.parkTitle;
}

/** Yer notu metni (60 karakter) = ayrıntı etiketi; boşsa başlık. Ayrıntının kendisi `pin.park`'ta tam durur. */
export function pinNoteText(meta: PinMeta, custom: string | null | undefined): string {
  if (meta.kind === 'meet') return sanitizeNoteText(custom ?? '') ?? PIN_TEXT.meetTitle;
  const label = parkLabel(meta.park);
  const s = label ?? parkTitle(meta.park?.mode ?? 'car');
  return s.length > NOTE_LIMITS.maxChars ? `${s.slice(0, NOTE_LIMITS.maxChars - 1)}…` : s;
}

export function pinEmoji(meta: PinMeta): string {
  return meta.kind === 'meet' ? PIN_EMOJI.meet : PIN_EMOJI[meta.park?.mode ?? 'car'];
}

// --- süre / kapsam ----------------------------------------------------------------------------

/**
 * Kapsam → sunucuya gidecek `duration_ms` (Faz 4 izinli süre değerlerinden biri). `event` için başlangıç + 3 sa'i
 * kapsayan en kısa süre seçilir; etkinlik geçmişse 1 saat.
 */
export function pinDurationMs(scope: PinScope, timedMs: number, now: EpochMs, eventStartsAt: EpochMs | null = null): number {
  if (scope === 'session') return PIN_LIMITS.sessionMaxMs;
  if (scope === 'event') {
    const need = eventStartsAt === null ? HOUR : Math.max(HOUR, eventStartsAt + PIN_LIMITS.eventAfterStartMs - now);
    return (NOTE_DURATIONS.find((d) => d.ms >= need) ?? NOTE_DURATIONS[NOTE_DURATIONS.length - 1]!).ms;
  }
  return timedMs;
}

/** Oturum / etkinlik kapsamlı pinin istemci tarafı temizliği gerekiyor mu? */
export function pinShouldClear(
  pin: Pick<MapPin, 'pin' | 'expires_at'>,
  ctx: { now: EpochMs; ownerSharing: boolean; eventEnded: (eventId: string) => boolean },
): boolean {
  if (pin.expires_at <= ctx.now) return true;
  if (pin.pin.scope === 'session') return !ctx.ownerSharing;
  if (pin.pin.scope === 'event' && pin.pin.event_id) return ctx.eventEnded(pin.pin.event_id);
  return false;
}

/** Aynı yuvadaki eski pinler (yenisi bunların yerine geçer). */
export function pinSlotOf(meta: Pick<PinMeta, 'kind' | 'event_id'>): string {
  return meta.kind === 'park' ? 'park' : `meet:${meta.event_id ?? '-'}`;
}

export function replacedPins<T extends Pick<PlaceNote, 'note_id' | 'owner_id' | 'pin' | 'expires_at'>>(
  existing: readonly T[],
  owner: UserId,
  meta: Pick<PinMeta, 'kind' | 'event_id'>,
  keepId: string | null,
  now: EpochMs,
): T[] {
  const slot = pinSlotOf(meta);
  return existing.filter((n) => n.owner_id === owner && n.note_id !== keepId && n.expires_at > now && n.pin && pinSlotOf(n.pin) === slot);
}

// --- kitle (sunucu ile aynı kural) -----------------------------------------------------------

export interface PinAudienceInput {
  kind: PinKind;
  /** Sahip → arkadaş `location_view`. */
  locationView: boolean;
  /** Arkadaş → sahip `meetup_invite` (arkadaş, sahibin onu buluşmaya çağırmasına izin vermiş; Faz 5 yönü). */
  meetupInvite: boolean;
  ownerInvisible: boolean;
}

export function pinAudienceAllowed(i: PinAudienceInput): boolean {
  if (i.kind === 'park') return i.locationView && !i.ownerInvisible;
  return i.locationView || i.meetupInvite;
}

// --- toplanma noktasına mesafe / ETA (cihazda; ağ yok) -------------------------------------------

export interface MeetArrival {
  uid: UserId;
  distance_m: number;
  eta_min: number | null;
  arrived: boolean;
}

/** Yürüme ≈ 1,3 m/sn, araç ≈ 8 m/sn (şehir içi); kuş uçuşuna %30 kıvrım payı. Faz 10 ETA şeridiyle aynı mantık. */
export function roughEtaMin(distanceM: number, mode: 'walk' | 'drive'): number {
  const speed = mode === 'drive' ? 8 : 1.3;
  return Math.max(1, Math.round((distanceM * 1.3) / speed / 60));
}

export function meetArrivals(
  pin: Pick<PlaceNote, 'position'>,
  people: readonly { uid: UserId; lat: number; lng: number; speed_mps?: number | null; automotive?: boolean }[],
): MeetArrival[] {
  return people
    .map((p) => {
      const d = Math.round(haversineM(p, pin.position));
      const arrived = d <= PIN_LIMITS.arrivedRadiusM;
      const drive = p.automotive === true || (typeof p.speed_mps === 'number' && p.speed_mps > 7) || d > 3_000;
      return { uid: p.uid, distance_m: d, arrived, eta_min: arrived ? 0 : roughEtaMin(d, drive ? 'drive' : 'walk') };
    })
    .sort((a, b) => a.distance_m - b.distance_m);
}

/** "Ayşe · 6 dk · 450 m" / "Ayşe · geldi". */
export function arrivalLabel(name: string, a: MeetArrival): string {
  const first = name.trim().split(/\s+/)[0] || name;
  return a.arrived ? `${first} · geldi` : `${first} · ${a.eta_min} dk · ${formatDistanceTr(a.distance_m)}`;
}

export const PIN_STALE_MS = 10 * MINUTE;

/** Okuma tarafı (gevşek): bozuk `pin` alanı pini sıradan yer notuna düşürür, belgeyi atmaz. */
export function parsePinMeta(raw: unknown): PinMeta | null {
  const r = PinMetaSchema.safeParse(raw);
  if (!r.success) return null;
  return { ...r.data, park: r.data.park ? sanitizeParkDetail(r.data.park) : null };
}
