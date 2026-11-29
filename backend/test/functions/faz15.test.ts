/**
 * Faz 15: kişi bazlı bildirim tercihi (`contact_pref_set`) ve push uyarlaması (`adjustPushForContact`).
 */
import { ContactPrefSetRequestSchema, contactDelivery, HOUR, nextContactPref } from '@konum/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CallCtx } from '../../functions/src/callable';
import { contactPrefSet } from '../../functions/src/handlers/contactPrefs';
import { adjustPushForContact, buildMovementPush } from '../../functions/src/push';
import { db } from '../../functions/src/admin';
import { type TestUser, cleanupRulesEnv, newUser, opId } from '../helpers/emulator';
import { befriend } from '../review/helpers';

afterAll(async () => {
  await cleanupRulesEnv();
});

const ctxOf = (u: TestUser, now = Date.now()): CallCtx => ({ uid: u.uid, phone_e164: null, now });
let A: TestUser;
let B: TestUser;
let C: TestUser;

beforeAll(async () => {
  [A, B, C] = await Promise.all([newUser('Ayşe'), newUser('Bora'), newUser('Cem')]);
  await befriend(A, B);
});

const req = (friend_id: string, extra: Record<string, unknown>) => ContactPrefSetRequestSchema.parse({ op_id: opId(), friend_id, ...extra });

describe('Faz 15 kişi bazlı bildirim', () => {
  it('sessiz / öne çıkar kaydedilir, normal kaydı siler, arkadaş olmayana yazılmaz', async () => {
    const now = Date.now();
    const r = await contactPrefSet(ctxOf(A, now), req(B.uid, { mode: 'muted', mute_ms: HOUR }));
    expect(r.pref).toMatchObject({ mode: 'muted', muted_until: now + HOUR });
    expect((await db().doc(`users/${A.uid}`).get()).get(`contact_prefs.${B.uid}.mode`)).toBe('muted');
    await contactPrefSet(ctxOf(A), req(B.uid, { mode: 'highlight', sound: 'konum_bell' }));
    expect((await db().doc(`users/${A.uid}`).get()).get(`contact_prefs.${B.uid}.sound`)).toBe('konum_bell');
    const off = await contactPrefSet(ctxOf(A), req(B.uid, { mode: 'normal' }));
    expect(off.pref).toBeNull();
    expect((await db().doc(`users/${A.uid}`).get()).get(`contact_prefs.${B.uid}`)).toBeUndefined();
    await expect(contactPrefSet(ctxOf(A), req(C.uid, { mode: 'muted' }))).rejects.toMatchObject({ details: { code: 'not_friends' } });
  });

  it('push: sessizde hareket düşer, öne çıkarmada kanal + ses, SOS hiç değişmez', () => {
    const now = Date.now();
    const muted = nextContactPref({ mode: 'muted', sound: 'default', mute_ms: null }, now);
    const hi = nextContactPref({ mode: 'highlight', sound: 'konum_chime', mute_ms: null }, now);
    const move = buildMovementPush('Bora', B.uid, 'departed', now);
    expect(adjustPushForContact(move, contactDelivery('movement', muted, now))).toBeNull();
    const up = adjustPushForContact(move, contactDelivery('movement', hi, now))!;
    expect(up.android?.notification?.channelId).toBe('contact_hi_chime');
    expect(up.android?.notification?.sound).toBe('konum_chime');
    expect((up.apns?.payload?.aps as Record<string, unknown>).sound).toBe('konum_chime.wav');
    expect((up.data as Record<string, string>).cn).toBe('hi:konum_chime');
    expect(contactDelivery('sos', muted, now).kind).toBe('as_is');
  });
});
