import { describe, expect, it } from 'vitest';
import {
  cleanExtras,
  contactChannelId,
  contactDelivery,
  DeliveredLocationSchema,
  HOUR,
  MINUTE,
  nextContactPref,
  parseContactPrefs,
  pushSenderOf,
  signalBadgeOf,
  signalHintOf,
  SIGNAL_TEXT,
} from '../src';

const T0 = Date.UTC(2026, 10, 29, 10, 0);
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);

describe('Faz 15 · sinyal kesintisi', () => {
  it('ipucu: hareketteyken doğruluk sıçraması tünel, duranda kötü doğruluk kapalı alan', () => {
    expect(signalHintOf({ accuracy: 12, prevAccuracy: 10, speed_mps: 15, moving: true })).toBeNull();
    expect(signalHintOf({ accuracy: 180, prevAccuracy: 10, speed_mps: 15, moving: true })).toBe('under');
    expect(signalHintOf({ accuracy: 60, prevAccuracy: 8, speed_mps: 10, moving: false })).toBe('under');
    expect(signalHintOf({ accuracy: 120, prevAccuracy: 100, speed_mps: 0, moving: false })).toBe('weak');
  });

  it('rozet: gecikmede çıkar, molada / çok eskide çıkmaz, sinyal dönünce "Yeniden canlı"', () => {
    const base = { recorded_at: T0, server_ts: T0, hbMs: MINUTE, now: T0 + 4 * MINUTE };
    const gap = signalBadgeOf({ ...base, status: 'delayed' }, clock)!;
    expect(gap.text).toBe(SIGNAL_TEXT.badge);
    expect(gap.since).toBe('Son güncelleme 10:00 · 4 dk önce');
    expect(signalBadgeOf({ ...base, status: 'delayed', brk: T0 + 15 * MINUTE })).toBeNull();
    expect(signalBadgeOf({ ...base, status: 'stale' })).toBeNull();
    // 2 saatlik sessizlik tünel değildir: Faz 3 "Bağlantısı kopmuş olabilir" kalır.
    expect(signalBadgeOf({ ...base, now: T0 + 2 * HOUR, status: 'offline_suspected' })).toBeNull();
    // İpucu bırakıldıysa beklenen aralık geçer geçmez (delayed beklemeden).
    expect(signalBadgeOf({ ...base, now: T0 + 90_000, status: 'recent', sig: 'under' })?.hint).toBe('under');
    expect(signalBadgeOf({ ...base, now: T0 + 30_000, status: 'live', sig: 'under' })).toBeNull();
    const back = signalBadgeOf({ recorded_at: T0 + 10 * MINUTE, server_ts: T0 + 10 * MINUTE, hbMs: MINUTE, now: T0 + 10 * MINUTE + 5000, status: 'live', lastGapSeenAt: T0 + 6 * MINUTE });
    expect(back?.kind).toBe('recovered');
  });

  it('paket: sig / brk temizlenir ve okunur, bozuk değer paketi düşürmez', () => {
    expect(cleanExtras({ sig: 'under', brk: T0 + 1.5 })).toEqual({ sig: 'under', brk: T0 + 2 });
    expect(cleanExtras({ sig: 'x' as never })).toEqual({});
    const loc = DeliveredLocationSchema.parse({ v: 1, share_id: 's', sender_id: 'a', lat: 1, lng: 1, accuracy: 5, timestamp: T0, share_mode: 'timed', server_ts: T0, activity_state: 'still', sig: 'bozuk' });
    expect(loc.sig).toBeUndefined();
  });
});

describe('Faz 15 · kişi bazlı bildirim', () => {
  const muted = nextContactPref({ mode: 'muted', sound: 'default', mute_ms: HOUR }, T0)!;
  const hi = nextContactPref({ mode: 'highlight', sound: 'konum_chime', mute_ms: null }, T0)!;

  it('sessiz kişi: rutin düşer, doğrudan sessiz gelir, SOS her zaman çalar; süresi geçince normal', () => {
    expect(contactDelivery('movement', muted, T0).kind).toBe('drop');
    expect(contactDelivery('ping', muted, T0).kind).toBe('quiet');
    expect(contactDelivery('sos', muted, T0).kind).toBe('as_is');
    expect(contactDelivery('safe_return_started', muted, T0).kind).toBe('as_is');
    expect(contactDelivery('movement', muted, T0 + HOUR).kind).toBe('as_is');
  });

  it('öne çıkar: özel ses + kanal; SOS sesi değişmez', () => {
    expect(contactDelivery('zone_event', hi, T0)).toEqual({ kind: 'highlight', sound: 'konum_chime' });
    expect(contactDelivery('sos', hi, T0).kind).toBe('as_is');
    expect(contactChannelId('konum_chime')).toBe('contact_hi_chime');
    expect(nextContactPref({ mode: 'normal', sound: 'konum_bell', mute_ms: null }, T0)).toBeNull();
  });

  it('gönderen alanı ve bozuk profil kaydı', () => {
    expect(pushSenderOf({ type: 'sos', sos_id: 'x', sender_id: 'ayse' })).toBe('ayse');
    expect(pushSenderOf({ type: 'widget_refresh', from: 'can' })).toBe('can');
    expect(pushSenderOf({ type: 'event_cancelled', event_id: 'e' })).toBeNull();
    expect(Object.keys(parseContactPrefs({ ayse: hi, can: 'bozuk', mehmet: { mode: 'x' } }))).toEqual(['ayse', 'mehmet']);
  });
});
