/**
 * Faz 13: düşme algılama kaynaklı SOS (`origin: 'fall'`). Push başlığı düşme metniyle, koordinatsız; aynı op_id ile
 * yeniden deneme ikinci uyarı açmaz (idempotent); istemci `safe_return` kaynağı gönderemez.
 */
import { SosSendRequestSchema } from '@konum/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../functions/src/admin';
import type { CallCtx } from '../../functions/src/callable';
import { emergencyContactsSet, sosResolve, sosSend } from '../../functions/src/handlers/sos';
import type { PushMessage, PushSender } from '../../functions/src/push';
import { type TestUser, cleanupRulesEnv, newUser, opId } from '../helpers/emulator';
import { befriend } from '../review/helpers';

afterAll(async () => {
  await cleanupRulesEnv();
});

const ctxOf = (u: TestUser, now = Date.now()): CallCtx => ({ uid: u.uid, phone_e164: null, now });
const here = (now: number) => ({ lat: 41.008238, lng: 28.978359, accuracy: 7, timestamp: now - 2_000 });

let A: TestUser;
let B: TestUser;

beforeAll(async () => {
  [A, B] = await Promise.all([newUser('Ayşe'), newUser('Bora')]);
  await befriend(A, B);
});

describe('sos_send origin fall', () => {
  it('düşme alarmı: origin + fall kaydı, düşme push metni, aynı op_id tek uyarı', async () => {
    const sent: { uid: string; msg: PushMessage }[] = [];
    const send: PushSender = async (uid, msg) => {
      sent.push({ uid, msg });
      return { sent: 1, removed: 0 };
    };
    const t0 = Date.now();
    await emergencyContactsSet(ctxOf(A, t0), { op_id: opId(), contact_ids: [B.uid] });
    const op = opId();
    const req = SosSendRequestSchema.parse({ op_id: op, location: here(t0), battery_pct: 12, origin: 'fall', fall: { reason: 'timeout', detected_at: t0 - 16_000 }, address: 'Kadıköy' });
    const r1 = await sosSend(ctxOf(A, t0), req, { send });
    expect(r1.sos).toMatchObject({ origin: 'fall', fall: { reason: 'timeout' }, battery_pct: 12, location: { lat: 41.008238, accuracy: 7 } });
    const push = sent[0]!.msg;
    expect(push.notification?.title).toBe('ACİL: Ayşe düşmüş olabilir');
    expect(push.notification?.body).toContain('Pil %12');
    expect(push.notification?.body).not.toContain('41.008');
    expect(push.data).toMatchObject({ type: 'sos', origin: 'fall' });

    const r2 = await sosSend(ctxOf(A, t0 + 1_000), req, { send });
    expect(r2.sos.sos_id).toBe(r1.sos.sos_id);
    const docs = await db().collection('sos_alerts').where('sender_id', '==', A.uid).get();
    expect(docs.size).toBe(1);
    await sosResolve(ctxOf(A, t0 + 2_000), { op_id: opId(), sos_id: r1.sos.sos_id });
  });

  it("istemci 'safe_return' kaynağı gönderemez", () => {
    expect(() => SosSendRequestSchema.parse({ op_id: opId(), location: here(Date.now()), origin: 'safe_return' })).toThrow();
  });
});
