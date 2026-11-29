/**
 * Faz 15: kişi bazlı bildirim tercihi ("Özel bildirim sesi / Öne çıkar" ve "Sessiz kişi").
 *
 * Kayıt: `users/{ben}.contact_prefs[arkadaş_uid]` (belge yalnızca sahibine açık; yalnızca `contact_pref_set` yazar).
 * Tercih YALNIZCA bildirimin nasıl çalacağını değiştirir: izinler, paylaşımlar, uygulama içi kutular ve harita aynı
 * kalır (sessize alınan kişinin konumu yine görünür, paylaşımı sürer; karşı tarafa hiçbir şey söylenmez).
 *
 * Bildirimler üç kademede:
 *  - `critical`: SOS, "Güvendeyim", Güvenli Dönüş alarmı / başlangıç / bitiş, düşme. Tercih UYGULANMAZ: sessiz kişi de
 *    çalar, özel ses SOS alarm sesinin yerine geçmez (Faz 4 / 7 / 9 kuralları).
 *  - `routine`: hareket ("yola çıktı"), bölge girişi / çıkışı, 200 m yaklaşma, düşük pil, paylaşım başladı, yanıt
 *    bildirimleri. Sessiz kişide HİÇ gönderilmez; öne çıkarılan kişide özel ses + iOS `time-sensitive`.
 *  - `direct`: kişinin doğrudan bana yönelttiği eylemler (ping "Buradayım", buluşma önerisi, konum isteği, izin
 *    isteği, etkinlik daveti). Sessiz kişide SESSİZ teslim edilir (bildirim merkezinde durur, çalmaz, ekrana düşmez);
 *    öne çıkarılan kişide özel ses.
 *  - `system`: kişiden gelmeyen / veri-only bildirimler (widget yenileme, oturum, yeni cihaz). Dokunulmaz.
 *
 * "Sessiz" süreli olabilir (1 sa / 8 sa / süresiz); süresi geçen kayıt "normal" sayılır.
 */
import { z } from 'zod';
import type { PushData } from './contracts';
import { HOUR, type EpochMs } from './time';
import type { UserId } from './model';

export const CONTACT_NOTIFY_MODES = ['normal', 'highlight', 'muted'] as const;
export type ContactNotifyMode = (typeof CONTACT_NOTIFY_MODES)[number];

/** Uygulamayla gelen sesler (Android `res/raw/<id>`, iOS paket `<id>.wav`). `default` = sistem sesi. */
export const CONTACT_SOUNDS = ['default', 'konum_chime', 'konum_bell', 'konum_pulse'] as const;
export type ContactSound = (typeof CONTACT_SOUNDS)[number];

export const CONTACT_SOUND_LABEL: Record<ContactSound, string> = {
  default: 'Varsayılan',
  konum_chime: 'Çan',
  konum_bell: 'Zil',
  konum_pulse: 'Nabız',
};

export const CONTACT_NOTIFY_LIMITS = {
  /** En çok bu kadar kişi için kayıt (fazlası en eski güncellenen silinerek açılır). */
  maxEntries: 200,
  /** Süreli sessiz seçenekleri (ms); null = süresiz. */
  muteDurations: [1 * HOUR, 8 * HOUR, null] as readonly (number | null)[],
  maxMuteMs: 7 * 24 * HOUR,
} as const;

export interface ContactNotifyPref {
  mode: ContactNotifyMode;
  /** Öne çıkarmada çalacak ses (normal / sessizde yok sayılır). */
  sound: ContactSound;
  /** Sessiz bitişi (sunucu saati); null = süresiz. Yalnızca `muted`. */
  muted_until: EpochMs | null;
  updated_at: EpochMs;
}

export const DEFAULT_CONTACT_PREF: ContactNotifyPref = { mode: 'normal', sound: 'default', muted_until: null, updated_at: 0 };

export const ContactNotifyPrefSchema = z.object({
  mode: z.enum(CONTACT_NOTIFY_MODES).catch('normal'),
  sound: z.enum(CONTACT_SOUNDS).catch('default'),
  muted_until: z.number().int().positive().nullable().catch(null).default(null),
  updated_at: z.number().int().nonnegative().catch(0).default(0),
});

export const ContactPrefSetRequestSchema = z
  .object({
    op_id: z.string().uuid(),
    friend_id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
    mode: z.enum(CONTACT_NOTIFY_MODES),
    sound: z.enum(CONTACT_SOUNDS).default('default'),
    /** Sessiz süresi (ms); null / yok = süresiz. Yalnızca `muted`. */
    mute_ms: z.number().int().positive().max(CONTACT_NOTIFY_LIMITS.maxMuteMs).nullable().default(null),
  })
  .strict();
export interface ContactPrefSetResponse {
  friend_id: UserId;
  /** null = kayıt silindi (normal + varsayılan ses). */
  pref: ContactNotifyPref | null;
}

export type ContactNotifyTier = 'critical' | 'routine' | 'direct' | 'system';

export const PUSH_TIER: Record<PushData['type'], ContactNotifyTier> = {
  sos: 'critical',
  sos_resolved: 'critical',
  sos_ack: 'critical',
  safe_return_started: 'critical',
  safe_return_ended: 'critical',
  safe_return_due: 'critical',
  movement: 'routine',
  zone_event: 'routine',
  approach: 'routine',
  battery_low: 'routine',
  share_started: 'routine',
  meetup_response: 'routine',
  event_rsvp: 'routine',
  location_request_answered: 'routine',
  permission_granted: 'routine',
  ping: 'direct',
  meetup: 'direct',
  location_request: 'direct',
  permission_request: 'direct',
  event_invite: 'direct',
  friend_request: 'system',
  share_ending_soon: 'system',
  link_ending_soon: 'system',
  resume_tracking: 'system',
  tracking_stalled: 'system',
  quick_share_started: 'system',
  widget_refresh: 'system',
  event_stage: 'system',
  event_reminder: 'system',
  event_cancelled: 'system',
  session_revoked: 'system',
  device_new_signin: 'system',
};

/** Bildirimin kimden geldiği (alanı yoksa null: kişi tercihi uygulanmaz). */
export function pushSenderOf(data: PushData): UserId | null {
  const d = data as Record<string, unknown>;
  const v = d.from ?? d.sender_id ?? d.by;
  return typeof v === 'string' && v.length > 0 ? (v as UserId) : null;
}

/** Süresi geçmiş sessiz → normal. Saf. */
export function effectiveContactPref(p: ContactNotifyPref | null | undefined, now: EpochMs): ContactNotifyPref {
  if (!p) return DEFAULT_CONTACT_PREF;
  if (p.mode === 'muted' && p.muted_until !== null && p.muted_until <= now) return { ...p, mode: 'normal', muted_until: null };
  return p;
}

export type ContactDelivery =
  /** Hiç gönderme. */
  | { kind: 'drop' }
  /** Değiştirmeden gönder. */
  | { kind: 'as_is' }
  /** Sesiz teslim: Android `contact_quiet` kanalı (IMPORTANCE_LOW), iOS `interruption-level: passive`, ses yok. */
  | { kind: 'quiet' }
  /** Öne çıkar: Android `contactChannelId(sound)` (IMPORTANCE_HIGH), iOS `time-sensitive` + ses. */
  | { kind: 'highlight'; sound: ContactSound };

/** Tek karar noktası (sunucu push'u ve istemcinin yerel / ön plan bildirimi aynı kuralı kullanır). Saf. */
export function contactDelivery(type: PushData['type'], pref: ContactNotifyPref | null | undefined, now: EpochMs): ContactDelivery {
  const tier = PUSH_TIER[type] ?? 'system';
  if (tier === 'critical' || tier === 'system') return { kind: 'as_is' };
  const p = effectiveContactPref(pref, now);
  if (p.mode === 'muted') return tier === 'routine' ? { kind: 'drop' } : { kind: 'quiet' };
  if (p.mode === 'highlight') return { kind: 'highlight', sound: p.sound };
  return { kind: 'as_is' };
}

/** Android kanal kimlikleri (kanal sesi sonradan değişmez: ses başına ayrı kanal). */
export const CONTACT_CHANNELS = {
  quiet: 'contact_quiet',
  highlightPrefix: 'contact_hi_',
} as const;

export function contactChannelId(sound: ContactSound): string {
  return `${CONTACT_CHANNELS.highlightPrefix}${sound === 'default' ? 'default' : sound.replace('konum_', '')}`;
}

/** iOS APNs `sound` değeri (paket içi dosya adı). */
export function contactIosSound(sound: ContactSound): string {
  return sound === 'default' ? 'default' : `${sound}.wav`;
}

/** Ayar ekranı özeti: "Sessiz · 18:40'a kadar", "Öne çıkar · Çan", "Normal". */
export function contactPrefSummary(p: ContactNotifyPref, now: EpochMs, fmtClock: (ms: EpochMs) => string): string {
  const e = effectiveContactPref(p, now);
  if (e.mode === 'muted') return e.muted_until ? `Sessiz · ${fmtClock(e.muted_until)}'a kadar` : 'Sessiz';
  if (e.mode === 'highlight') return `Öne çıkar · ${CONTACT_SOUND_LABEL[e.sound]}`;
  return 'Normal';
}

/** Yeni tercih (sunucu ve demo aynı dönüştürmeyi kullanır). `null` = varsayılana dönüş, kayıt silinir. */
export function nextContactPref(
  req: { mode: ContactNotifyMode; sound: ContactSound; mute_ms: number | null },
  now: EpochMs,
): ContactNotifyPref | null {
  if (req.mode === 'normal') return null;
  if (req.mode === 'muted') return { mode: 'muted', sound: 'default', muted_until: req.mute_ms ? now + req.mute_ms : null, updated_at: now };
  return { mode: 'highlight', sound: req.sound, muted_until: null, updated_at: now };
}

export const CONTACT_NOTIFY_TEXT = {
  title: 'Bildirimler',
  normal: 'Normal',
  normalHint: 'Genel bildirim ayarların geçerli.',
  highlight: 'Öne çıkar',
  highlightHint: 'Hareket, varış ve doğrudan bildirimleri özel sesle ve öne çıkararak gelir.',
  muted: 'Sessiz kişi',
  mutedHint: 'Rutin konum, hareket ve varış bildirimleri gelmez; ping ve istekler sessiz düşer. Paylaşım ve izinler aynı kalır.',
  sosNote: 'Acil durum (SOS), Güvenli Dönüş ve düşme uyarıları her zaman çalar.',
} as const;

/** Profildeki ham `contact_prefs` → doğrulanmış harita (bozuk kayıt atlanır). Saf. */
export function parseContactPrefs(raw: unknown): Record<UserId, ContactNotifyPref> {
  const out: Record<UserId, ContactNotifyPref> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const r = ContactNotifyPrefSchema.safeParse(v);
    if (r.success) out[k as UserId] = r.data;
  }
  return out;
}

export const ContactPrefSetResponseSchema = z.object({
  friend_id: z.string(),
  pref: ContactNotifyPrefSchema.nullable(),
}) as unknown as z.ZodType<ContactPrefSetResponse>;
