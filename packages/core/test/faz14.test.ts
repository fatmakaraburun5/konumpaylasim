import { describe, expect, it } from 'vitest';
import {
  applyLiveOp,
  buildLiveContent,
  createWeatherService,
  isOutdoorVenue,
  meetArrivals,
  MINUTE,
  HOUR,
  parkLabel,
  parseOpenMeteo,
  parsePlaceNote,
  pinAudienceAllowed,
  pinDurationMs,
  pinNoteText,
  pinShouldClear,
  planLiveActivity,
  PlaceNoteUpsertRequestSchema,
  replacedPins,
  routeWeatherPoints,
  sanitizeParkDetail,
  sunTimes,
  sunsetHint,
  weatherCell,
  weatherSignal,
  type LiveBuildInputV2,
  type LiveRuntime,
  type WeatherForecast,
  type WeatherProvider,
} from '../src';

const T = Date.UTC(2026, 10, 28, 15, 0); // 18:00 İstanbul
const fmt = (ms: number) => new Date(ms + 3 * HOUR).toISOString().slice(11, 16);

describe('Faz 14 · pinler', () => {
  it('kat / blok notu okunur etikete dönüşür', () => {
    const d = sanitizeParkDetail({ mode: 'car', block: 'B2', level: '-2', spot: 'Mavi', hint: 'Doğu Kapısı Yakını' });
    expect(parkLabel(d)).toBe('B2 Blok · -2. Kat · Mavi Kolon · Doğu Kapısı Yakını');
    expect(parkLabel(sanitizeParkDetail({ level: 'zemin' }))).toBe('Zemin Kat');
    expect(pinNoteText({ kind: 'park', scope: 'timed', event_id: null, park: sanitizeParkDetail({ mode: 'transit' }) }, null)).toBe('İndiğim durak');
    expect(pinNoteText({ kind: 'meet', scope: 'timed', event_id: null, park: null }, '')).toBe('Burada Buluşalım');
  });

  it('şema: park pini etkinliğe bağlanamaz; eski belge pin alanı olmadan okunur', () => {
    const base = { op_id: '7c1b1f2e-5f0a-4a3b-9b1c-2d3e4f5a6b7c', text: 'x', position: { lat: 41, lng: 29 }, duration_ms: HOUR };
    expect(PlaceNoteUpsertRequestSchema.safeParse({ ...base, pin: { kind: 'park', event_id: 'e1' } }).success).toBe(false);
    expect(PlaceNoteUpsertRequestSchema.parse({ ...base, pin: { kind: 'meet', event_id: 'e1' } }).pin?.scope).toBe('timed');
    const old = parsePlaceNote({ note_id: 'n', owner_id: 'a', emoji: null, text: 't', position: { lat: 1, lng: 2, accuracy: null }, visible_to: [], created_at: 1, updated_at: 1, expires_at: 2 });
    expect(old?.pin).toBeNull();
  });

  it('yuva: yeni park pini eskisinin yerine geçer, toplanma pini etkinlik başına', () => {
    const mk = (id: string, kind: 'park' | 'meet', event_id: string | null = null) => ({
      note_id: id,
      owner_id: 'me',
      expires_at: T + HOUR,
      pin: { kind, scope: 'timed' as const, event_id, park: null },
    });
    const list = [mk('p1', 'park'), mk('m1', 'meet', 'e1'), mk('m2', 'meet', null), { ...mk('x', 'park'), owner_id: 'other' }];
    expect(replacedPins(list, 'me', { kind: 'park', event_id: null }, null, T).map((n) => n.note_id)).toEqual(['p1']);
    expect(replacedPins(list, 'me', { kind: 'meet', event_id: 'e1' }, null, T).map((n) => n.note_id)).toEqual(['m1']);
    expect(replacedPins(list, 'me', { kind: 'meet', event_id: 'e1' }, 'm1', T)).toEqual([]);
  });

  it('kitle: park görünmezken kimseye; toplanma meetup_invite ile de olur', () => {
    expect(pinAudienceAllowed({ kind: 'park', locationView: true, meetupInvite: false, ownerInvisible: true })).toBe(false);
    expect(pinAudienceAllowed({ kind: 'park', locationView: true, meetupInvite: false, ownerInvisible: false })).toBe(true);
    expect(pinAudienceAllowed({ kind: 'meet', locationView: false, meetupInvite: true, ownerInvisible: true })).toBe(true);
    expect(pinAudienceAllowed({ kind: 'meet', locationView: false, meetupInvite: false, ownerInvisible: false })).toBe(false);
  });

  it('kapsam: oturum / etkinlik temizliği ve süre', () => {
    const pin = (scope: 'session' | 'event') => ({ expires_at: T + HOUR, pin: { kind: 'meet' as const, scope, event_id: 'e1', park: null } });
    expect(pinShouldClear(pin('session'), { now: T, ownerSharing: false, eventEnded: () => false })).toBe(true);
    expect(pinShouldClear(pin('session'), { now: T, ownerSharing: true, eventEnded: () => false })).toBe(false);
    expect(pinShouldClear(pin('event'), { now: T, ownerSharing: true, eventEnded: () => true })).toBe(true);
    expect(pinDurationMs('event', HOUR, T, T + 2 * HOUR)).toBe(24 * HOUR); // 5 sa gerek → 1 gün
    expect(pinDurationMs('event', HOUR, T, T - HOUR)).toBe(4 * HOUR);
  });

  it('toplanma noktasına mesafe / ETA (ağsız)', () => {
    const a = meetArrivals({ position: { lat: 41, lng: 29, accuracy: null } }, [
      { uid: 'ayse', lat: 41.004, lng: 29 },
      { uid: 'can', lat: 41.0002, lng: 29 },
    ]);
    expect(a[0]).toMatchObject({ uid: 'can', arrived: true, eta_min: 0 });
    expect(a[1]!.uid).toBe('ayse');
    expect(a[1]!.eta_min).toBeGreaterThanOrEqual(5);
  });
});

const hours = (temps: number[], extra: (i: number) => Partial<WeatherForecast['hours'][number]> = () => ({})): WeatherForecast => ({
  provider: 't',
  lat: 41,
  lng: 29,
  fetched_at: T,
  hours: temps.map((t, i) => ({ at: T + i * HOUR, temp_c: t, precip_mm: 0, precip_prob: 0, kind: 'none', ...extra(i) })),
});

describe('Faz 14 · hava durumu', () => {
  it('yağış, kar, ani düşüş, soğuk kuralları', () => {
    const rain = weatherSignal({ forecast: hours([12, 11, 10], (i) => (i === 1 ? { precip_mm: 1.2, precip_prob: 80, kind: 'rain' } : {})), stale: false }, { from: T, to: T + 2 * HOUR }, fmt);
    expect(rain).toMatchObject({ alert: 'rain', emoji: '🌧️', title: 'Yağmur bekleniyor' });
    expect(rain!.summary).toContain('%80 yağış');
    const snow = weatherSignal({ forecast: hours([1, 0], () => ({ precip_mm: 0.4, precip_prob: 60, kind: 'snow' })), stale: false }, { from: T, to: T + HOUR }, fmt);
    expect(snow!.alert).toBe('snow');
    const drop = weatherSignal({ forecast: hours([16, 13, 9]), stale: false }, { from: T, to: T + 3 * HOUR }, fmt);
    expect(drop!.alert).toBe('drop');
    const cold = weatherSignal({ forecast: hours([4, 4]), stale: true }, { from: T, to: T + HOUR }, fmt);
    expect(cold).toMatchObject({ alert: 'cold', stale: true });
    const fine = weatherSignal({ forecast: hours([18, 18], () => ({ precip_mm: 0.2, precip_prob: 30, kind: 'drizzle' })), stale: false }, { from: T, to: T + HOUR }, fmt);
    expect(fine!.alert).toBeNull();
    expect(weatherSignal({ forecast: hours([18]), stale: false }, { from: T + 10 * HOUR, to: T + 11 * HOUR }, fmt)).toBeNull();
  });

  it('önbellek: taze isabet ağ yok, tek uçuş, hata → yedek sağlayıcı → son önbellek', async () => {
    let now = T;
    let calls = 0;
    let failA = false;
    const a: WeatherProvider = { id: 'a', hourly: async (q) => (calls++, failA ? Promise.reject(new Error('x')) : { ...hours([10]), lat: q.lat, lng: q.lng, provider: 'a' }) };
    const b: WeatherProvider = { id: 'b', hourly: async () => Promise.reject(new Error('down')) };
    const svc = createWeatherService({ providers: [a, b], now: () => now });
    const [r1, r2] = await Promise.all([svc.get(41.0123, 29.0456), svc.get(41.0301, 29.0322)]);
    expect(calls).toBe(1); // aynı hücre, tek uçuş
    expect(r1!.forecast.lat).toBe(41); // tam koordinat gitmez
    expect(r2).toEqual(r1);
    await svc.get(41.01, 29.04);
    expect(calls).toBe(1);
    now += 40 * MINUTE;
    failA = true;
    const stale = await svc.get(41.01, 29.04);
    expect(stale).toMatchObject({ stale: true });
    now += 7 * HOUR;
    expect(await svc.get(41.01, 29.04)).toBeNull();
    expect(weatherCell(41.06, 29.04).key).toBe('41.10,29.00');
  });

  it('Open-Meteo ayrıştırıcı ve açık hava sezgisi, rota örnekleri', () => {
    const f = parseOpenMeteo(
      { hourly: { time: [T / 1000], temperature_2m: [7.5], precipitation: [2], precipitation_probability: [90], weather_code: [81] } },
      { lat: 41, lng: 29 },
      T,
    );
    expect(f.hours[0]).toMatchObject({ temp_c: 7.5, kind: 'shower', precip_prob: 90 });
    expect(isOutdoorVenue({ name: 'Maçka Parkı' })).toBe(true);
    expect(isOutdoorVenue({ name: 'Zorlu AVM' })).toBe(false);
    expect(isOutdoorVenue({ name: 'Kafe', outdoor: true })).toBe(true);
    const route = Array.from({ length: 50 }, (_, i) => ({ lat: 41 + i * 0.01, lng: 29 }));
    expect(routeWeatherPoints(route)).toHaveLength(3);
    expect(routeWeatherPoints(route.slice(0, 3))).toHaveLength(1);
  });

  it('gün batımı (ağsız): İstanbul 28 Kasım ≈ 17:38 (UTC+3)', () => {
    const s = sunTimes(T, 41.0082, 28.9784);
    expect(Math.abs(s.sunset! - Date.UTC(2026, 10, 28, 14, 38))).toBeLessThan(5 * MINUTE);
    const sunset = s.sunset!;
    expect(sunsetHint({ from: sunset - 60 * MINUTE, to: sunset }, 41.0082, 28.9784)).toMatchObject({ kind: 'sunset' });
    expect(sunsetHint({ from: sunset + 20 * MINUTE, to: sunset + 2 * HOUR }, 41.0082, 28.9784)).toMatchObject({ kind: 'dark' });
    expect(sunsetHint({ from: sunset - 5 * HOUR, to: sunset - 4 * HOUR }, 41.0082, 28.9784)).toBeNull();
  });
});

describe('Faz 14 · kilit ekranı canlı çubuğu (3 akış)', () => {
  const base = (o: Partial<LiveBuildInputV2> = {}): LiveBuildInputV2 => ({
    sessions: [],
    people: () => ({ name: 'Ayşe Yılmaz', gender: 'female', avatar_key: null }),
    breakUntil: null,
    invisible: false,
    eta: null,
    now: T,
    me: { uid: 'me', name: 'Erim', gender: null, avatar_key: null },
    safeReturn: null,
    friendEta: null,
    ...o,
  });
  const share = [{ session_id: 's1', started_at: T - 10 * MINUTE, expires_at: T + 50 * MINUTE, receiver_ids: ['ayse'] }];
  const sr = { phase: 'running' as const, started_at: T - 5 * MINUTE, due_at: T + 25 * MINUTE, grace_until: T + 27 * MINUTE, destination_name: 'Ev', can_extend: true };
  const friend = { uid: 'can', name: 'Can Demir', gender: 'male' as const, avatar_key: null, target_name: 'Buluşma noktası', arrive_at: T + 8 * MINUTE, started_at: T - 2 * MINUTE, computed_at: T, arrived: false };

  it('öncelik: Güvenli Dönüş > paylaşım > arkadaş ETA; diğeri tek satır', () => {
    const all = buildLiveContent(base({ sessions: share, safeReturn: sr, friendEta: friend }))!;
    expect(all).toMatchObject({ mode: 'safe_return', title: 'Güvenli Dönüş · Ev', ends_at: sr.due_at });
    expect(all.actions.map((a) => a.id)).toEqual(['safe_ok', 'safe_extend']);
    expect(all.detail).toContain('Ayşe');
    const f = buildLiveContent(base({ friendEta: friend }))!;
    expect(f).toMatchObject({ mode: 'friend_eta', title: 'Can yolda', subtitle: 'Buluşma noktası · ~8 dk', ends_at: friend.arrive_at });
    expect(buildLiveContent(base({ sessions: share, friendEta: friend }))!.detail).toBe("Can ~8 dk'da Buluşma noktası");
    const warn = buildLiveContent(base({ safeReturn: { ...sr, phase: 'final_warning' } }))!;
    expect(warn).toMatchObject({ phase: 'warning', title: 'Güvende misin?', ends_at: sr.grace_until });
    // görünmez: paylaşım düşer, Güvenli Dönüş kalır (güvenlik)
    expect(buildLiveContent(base({ sessions: share, safeReturn: sr, invisible: true }))!.mode).toBe('safe_return');
    expect(buildLiveContent(base({ friendEta: { ...friend, arrive_at: T + 2 * HOUR } }))).toBeNull();
  });

  it('yaşam döngüsü: Güvendeyim → "Güvende" kartı; arkadaş gitti → hemen; ETA ±1 dk güncelleme yok', () => {
    let rt: LiveRuntime = { active: null, dismiss_at: null };
    const step = (next: ReturnType<typeof buildLiveContent>, reason: Parameters<typeof planLiveActivity>[0]['reason'], now = T) => {
      const op = planLiveActivity({ rt, next, reason, now, newId: () => 'a1' });
      rt = applyLiveOp(rt, op);
      return op;
    };
    expect(step(buildLiveContent(base({ safeReturn: sr })), null).op).toBe('start');
    const end = step(null, 'safe', T + MINUTE);
    expect(end).toMatchObject({ op: 'end', immediate: false });
    expect(rt.active!.content.title).toBe('Güvende olduğun bildirildi');
    rt = { active: null, dismiss_at: null };
    step(buildLiveContent(base({ friendEta: friend })), null);
    expect(step(buildLiveContent(base({ friendEta: { ...friend, arrive_at: friend.arrive_at + 50_000, computed_at: T + 30_000 }, now: T + 30_000 })), null, T + 30_000).op).toBe('none');
    expect(step(buildLiveContent(base({ friendEta: { ...friend, arrive_at: friend.arrive_at + 4 * MINUTE } })), null).op).toBe('update');
    expect(step(null, 'friend_gone')).toMatchObject({ op: 'end', immediate: true });
    step(buildLiveContent(base({ friendEta: friend })), null);
    step(null, 'friend_arrived');
    expect(rt.active!.content.title).toBe('Can geldi');
  });
});
