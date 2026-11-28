/**
 * Faz 14: pin türleri ve şemaları (notes.ts bunu içe aktarır; döngüsel içe aktarma olmasın diye ayrı dosya).
 * Kurallar ve metinler: mapPins.ts.
 */
import { z } from 'zod';
import { HOUR, DAY } from './time';

export const PIN_KINDS = ['meet', 'park'] as const;
export type PinKind = (typeof PIN_KINDS)[number];

/** Araçla mı geldim, toplu taşımadan mı indim (ikon + metin değişir). */
export const PARK_MODES = ['car', 'transit', 'bike'] as const;
export type ParkMode = (typeof PARK_MODES)[number];

export const PIN_SCOPES = ['timed', 'session', 'event'] as const;
export type PinScope = (typeof PIN_SCOPES)[number];

export const PIN_LIMITS = {
  /** Kat / blok / bölge / ipucu alanlarının her biri. */
  partMaxChars: 24,
  /** Etkinliğe bağlı pin, başlangıçtan bu kadar sonra kalkar. */
  eventAfterStartMs: 3 * HOUR,
  /** Oturum kapsamlı pinin sunucu tarafı tavanı. */
  sessionMaxMs: DAY,
  /** Toplanma noktasına bu yarıçapta olan katılımcı "geldi" sayılır. */
  arrivedRadiusM: 60,
  /** "Park yerine dön" kartı: bu mesafeden uzaktaysan yürüme süresi gösterilir. */
  parkFarM: 120,
} as const;

/** Kat / blok notu. Hepsi isteğe bağlı; en az biri dolu olmalı değil (yalnızca konum da olur). */
export interface ParkDetail {
  mode: ParkMode;
  /** "B2" → "B2 Blok" */
  block: string | null;
  /** "-2" → "-2. Kat", "Zemin" → "Zemin Kat" */
  level: string | null;
  /** Bölge / renk / kod: "Mavi Kolon", "P3-114" */
  spot: string | null;
  /** Serbest ipucu: "Doğu Kapısı Yakını" */
  hint: string | null;
}

export interface PinMeta {
  kind: PinKind;
  scope: PinScope;
  /** Etkinliğe bağlı toplanma pini (Faz 7 `events/{id}`). */
  event_id: string | null;
  /** Yalnızca park pininde. */
  park: ParkDetail | null;
}


const partSchema = z.string().max(PIN_LIMITS.partMaxChars * 2).nullable().default(null);

export const ParkDetailSchema = z.object({
  mode: z.enum(PARK_MODES).default('car'),
  block: partSchema,
  level: partSchema,
  spot: partSchema,
  hint: partSchema,
});

export const PinMetaSchema = z
  .object({
    kind: z.enum(PIN_KINDS),
    scope: z.enum(PIN_SCOPES).default('timed'),
    event_id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).nullable().default(null),
    park: ParkDetailSchema.nullable().default(null),
  })
  .refine((m) => (m.kind === 'park' ? m.event_id === null : m.park === null), { message: 'pin_shape' });

