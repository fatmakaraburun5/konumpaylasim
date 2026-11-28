/**
 * Faz 14: "Park Yerim" / "Burada Buluşalım" pinleri (`place_note_upsert` + `pin`). Kişi başına tek park pini (yenisi
 * eskisini siler), metin / emoji sunucuda kat-blok ayrıntısından üretilir, tür düzenlemede değişmez, görünmezken park
 * pini kimseye görünmez ve görünmez olunca mevcut park pini özelleşir; toplanma pini görünmezken de paylaşılır.
 */
import { MINUTE, PlaceNoteUpsertRequestSchema } from '@konum/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../functions/src/admin';
import type { CallCtx } from '../../functions/src/callable';
import { invisibleSet } from '../../functions/src/handlers/access';
import { placeNoteUpsert } from '../../functions/src/handlers/notes';
import { type TestUser, cleanupRulesEnv, newUser, opId } from '../helpers/emulator';
import { befriend } from '../review/helpers';

afterAll(async () => {
  await cleanupRulesEnv();
});

const ctxOf = (u: TestUser, now = Date.now()): CallCtx => ({ uid: u.uid, phone_e164: null, now });
let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  [A, B] = await Promise.all([newUser('Ayşe'), newUser('Bora')]);
  await befriend(A, B);
});

const park = (extra: Record<string, unknown> = {}) =>
  PlaceNoteUpsertRequestSchema.parse({
    op_id: opId(),
    text: 'x',
    position: { lat: 41, lng: 29, accuracy: 5 },
    visible_to: [B.uid],
    duration_ms: 4 * 60 * MINUTE,
    pin: { kind: 'park', park: { mode: 'car', block: 'B2', level: '-2', spot: 'Mavi', hint: null } },
    ...extra,
  });

describe('Faz 14 pinler', () => {
  it('park: metin sunucuda, tek park pini (yenisi eskisini siler), tür değişmez', async () => {
    const now = Date.now();
    const r1 = await placeNoteUpsert(ctxOf(A, now), park());
    expect(r1.note).toMatchObject({ text: 'B2 Blok · -2. Kat · Mavi Kolon', emoji: '🅿️', visible_to: [B.uid], pin: { kind: 'park', scope: 'timed' } });
    const r2 = await placeNoteUpsert(ctxOf(A, now + 1_000), park({ pin: { kind: 'park', park: { mode: 'transit', level: 'Zemin' } } }));
    expect(r2.replaced_ids).toEqual([r1.note.note_id]);
    expect((await db().doc(`place_notes/${r1.note.note_id}`).get()).exists).toBe(false);
    expect(r2.note.text).toBe('Zemin Kat');
    await expect(placeNoteUpsert(ctxOf(A, now + 2_000), park({ note_id: r2.note.note_id, pin: { kind: 'meet' } }))).rejects.toBeTruthy();
  });

  it('görünmez: park pini özelleşir, yeni park pini kimseye; toplanma pini paylaşılır', async () => {
    const now = Date.now();
    const p = await placeNoteUpsert(ctxOf(A, now), park());
    expect(p.note.visible_to).toEqual([B.uid]);
    await invisibleSet(ctxOf(A, now + 1_000), { op_id: opId(), invisible: true });
    expect((await db().doc(`place_notes/${p.note.note_id}`).get()).get('visible_to')).toEqual([]);
    const p2 = await placeNoteUpsert(ctxOf(A, now + 2_000), park());
    expect(p2.note.visible_to).toEqual([]);
    const m = await placeNoteUpsert(ctxOf(A, now + 3_000), park({ text: 'Kapı 3 önü', pin: { kind: 'meet', event_id: null } }));
    expect(m.note).toMatchObject({ text: 'Kapı 3 önü', emoji: '👋', visible_to: [B.uid] });
  });
});
