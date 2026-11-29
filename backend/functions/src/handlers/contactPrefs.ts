/**
 * Faz 15: kişi bazlı bildirim tercihi — `contact_pref_set`.
 *
 * Veri: `users/{uid}.contact_prefs[arkadaş]` (belge yalnızca sahibine açık). "Normal" kayıt silinir. Yalnızca kabul
 * edilmiş arkadaş için (yabancı / engelli `not_friends`). Tercih izinlere, paylaşımlara ve karşı tarafa DOKUNMAZ;
 * yalnızca `sendPushToUser` bildirimi düşürür / sessizleştirir / öne çıkarır (core `contactDelivery`).
 * Kayıt sınırı aşılırsa en eski güncellenen kayıt silinir.
 */
import {
  CALLABLES,
  CONTACT_NOTIFY_LIMITS,
  type ContactPrefSetRequestSchema,
  type ContactPrefSetResponse,
  nextContactPref,
  parseContactPrefs,
} from '@konum/core';
import { FieldValue } from 'firebase-admin/firestore';
import type { z } from 'zod';
import type { CallCtx } from '../callable';
import { refs } from '../docs';
import { fail } from '../errors';
import { isFriend, readCaller, readPairStates } from '../graph';
import { runOp } from '../ops';

export async function contactPrefSet(ctx: CallCtx, data: z.output<typeof ContactPrefSetRequestSchema>): Promise<ContactPrefSetResponse> {
  return runOp<ContactPrefSetResponse>(ctx, data.op_id, CALLABLES.contactPrefSet, data, async (tx) => {
    const now = ctx.now;
    const me = await readCaller(tx, ctx.uid);
    const [pair] = await readPairStates(tx, ctx.uid, [data.friend_id]);
    if (data.friend_id === ctx.uid || !isFriend(pair)) throw fail('not_friends');
    const pref = nextContactPref({ mode: data.mode, sound: data.sound, mute_ms: data.mute_ms }, now);
    const key = `contact_prefs.${data.friend_id}`;
    if (!pref) {
      tx.update(refs.user(ctx.uid), { [key]: FieldValue.delete() });
      return { response: { friend_id: data.friend_id, pref: null } };
    }
    const update: Record<string, unknown> = { [key]: pref };
    const existing = parseContactPrefs(me.contact_prefs);
    const others = Object.entries(existing).filter(([k]) => k !== data.friend_id);
    if (others.length >= CONTACT_NOTIFY_LIMITS.maxEntries) {
      others.sort((a, b) => a[1].updated_at - b[1].updated_at);
      for (const [k] of others.slice(0, others.length - CONTACT_NOTIFY_LIMITS.maxEntries + 1)) update[`contact_prefs.${k}`] = FieldValue.delete();
    }
    tx.update(refs.user(ctx.uid), update);
    return { response: { friend_id: data.friend_id, pref } };
  });
}
