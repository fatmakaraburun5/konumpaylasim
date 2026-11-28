/**
 * Faz 14 oturum servisleri (sharingCoordinator `startSessionServices` içinden):
 *
 *   notesStore (pinler) + incomingStore + eventsStore   → friendEtaStore (kilit ekranı "arkadaşın varış dakikası")
 *   sharingStore (paylaşım bitti) / eventsStore (bitti)  → oturum / etkinlik kapsamlı pinlerin temizliği
 *   60 sn'lik nabız                                     → süre dolumu, ETA tazeleme (Tasarruf Modu'nda 2 dk)
 *
 * Gereksiz iş yapılmaz: ETA yeniden hesabı en sık 15 sn'de bir (gelen her konum paketinde değil), kilit ekranı
 * güncellemesi ise yalnızca varış ≥ 2 dk kayınca (core `planLiveActivity` imzası). Ağ isteği YOK (kuş uçuşu tahmin).
 */
import {
  buildEtaBoard,
  isMeetPin,
  isMapPin,
  LIVE_FRIEND_ETA_MAX_MS,
  meetArrivals,
  MINUTE,
  pickMapEtaEvent,
  pinShouldClear,
  POWER_SAVER_POLICY,
  type EpochMs,
  type LiveFriendEtaInput,
  type MapPin,
  type UserId,
} from '@konum/core';
import { now as serverClockNow } from '../lib/clock';
import { authStore } from '../state/authStore';
import { eventsStore } from '../state/eventsStore';
import { friendEtaStore } from '../state/friendEtaStore';
import { friendsStore, selectFriends } from '../state/friendsStore';
import { incomingStore, selectVisibleIncoming } from '../state/incomingStore';
import { notesStore, selectPlaceNotes } from '../state/notesStore';
import { powerSaverActiveNow } from '../state/powerSaverStore';
import { sharingStore } from '../state/sharingStore';
import { liveSessionsNow } from './f12Services';

const MIN_RECALC_MS = 15_000;
const PULSE_MS = 60_000;

export interface FriendEtaCandidate {
  uid: UserId;
  target_key: string;
  target_name: string;
  eta_min: number;
  arrived: boolean;
}

/** Saf: pinler + gelen konumlar + (varsa) ETA şeridi adayları → en yakın varacak kişi. Testlerde de kullanılır. */
export function pickFriendEta(i: {
  me: UserId;
  pins: readonly MapPin[];
  incoming: readonly { senderId: UserId; lat: number; lng: number; speed?: number | null; automotive?: boolean; usable: boolean }[];
  board: readonly FriendEtaCandidate[];
}): { best: FriendEtaCandidate | null; all: FriendEtaCandidate[] } {
  const live = new Map(i.incoming.filter((f) => f.usable).map((f) => [f.senderId, f]));
  const all: FriendEtaCandidate[] = [...i.board];
  for (const pin of i.pins) {
    if (!isMeetPin(pin)) continue;
    // Pinin tarafları: sahibi + kitlesi; ben hariç, yalnızca bana konumu gelenler (karşılıklı izin zaten süzdü).
    const members = new Set([pin.owner_id, ...pin.visible_to]);
    members.delete(i.me);
    const people = [...members].flatMap((u) => {
      const f = live.get(u);
      return f ? [{ uid: u, lat: f.lat, lng: f.lng, speed_mps: f.speed ?? null, automotive: f.automotive }] : [];
    });
    for (const a of meetArrivals(pin, people)) {
      all.push({ uid: a.uid, target_key: `pin:${pin.note_id}`, target_name: pin.text || 'Buluşma noktası', eta_min: a.eta_min ?? 0, arrived: a.arrived });
    }
  }
  const moving = all.filter((c) => !c.arrived && c.eta_min * MINUTE <= LIVE_FRIEND_ETA_MAX_MS).sort((a, b) => a.eta_min - b.eta_min);
  return { best: moving[0] ?? null, all };
}

let tracked: { uid: UserId; target_key: string; started_at: EpochMs } | null = null;

function recompute(now: EpochMs): void {
  const me = authStore.getState().uid;
  if (!me) return;
  const incoming = selectVisibleIncoming(incomingStore.getState(), now);
  const pins = selectPlaceNotes(notesStore.getState(), now).filter(isMapPin);
  const usable = incoming.map((f) => ({
    senderId: f.senderId,
    lat: f.location.lat,
    lng: f.location.lng,
    speed: f.location.speed_mps ?? null,
    automotive: f.location.activity_state === 'automotive',
    usable: f.freshness !== 'stale' && f.verified?.status !== 'offline_suspected',
  }));
  // Faz 10 ETA şeridi (45 dk penceresi açık kesin buluşma).
  const ev = pickMapEtaEvent(Object.values(eventsStore.getState().events), me, now);
  const board: FriendEtaCandidate[] = [];
  if (ev) {
    const b = buildEtaBoard({
      doc: ev,
      viewer: me,
      now,
      points: usable.filter((u) => u.usable).map((u) => ({ uid: u.senderId, lat: u.lat, lng: u.lng, accuracy: 30, timestamp: now, speed_mps: u.speed, activity_state: u.automotive ? 'automotive' : null })),
    });
    for (const e of b.entries) {
      if (e.is_me || e.eta_min === null || e.status === 'stale') continue;
      board.push({ uid: e.uid, target_key: `event:${ev.event_id}`, target_name: b.venue_name, eta_min: e.eta_min, arrived: e.status === 'arrived' });
    }
  }
  const { best, all } = pickFriendEta({ me, pins, incoming: usable, board });
  const st = friendEtaStore.getState();
  if (tracked) {
    const still = all.find((c) => c.uid === tracked!.uid && c.target_key === tracked!.target_key);
    if (still?.arrived) {
      tracked = null;
      st.set(null, true); // "Ayşe geldi" kartı
      return;
    }
  }
  if (!best) {
    if (st.eta) st.set(null, false); // paylaşımı bitti / görünmez / mola / uzaklaştı: sebepsiz kapanır
    tracked = null;
    return;
  }
  if (!tracked || tracked.uid !== best.uid || tracked.target_key !== best.target_key) tracked = { uid: best.uid, target_key: best.target_key, started_at: now };
  const f = selectFriends(friendsStore.getState()).find((x) => x.uid === best.uid);
  const next: LiveFriendEtaInput = {
    uid: best.uid,
    name: f?.displayName ?? 'Arkadaşın',
    gender: f?.gender ?? null,
    avatar_key: null,
    target_name: best.target_name,
    arrive_at: now + best.eta_min * MINUTE,
    started_at: tracked.started_at,
    computed_at: now,
    arrived: false,
  };
  st.set(next, false);
}

/** Oturum / etkinlik kapsamlı pinlerimi temizle (sunucu süresi zaten en geç 1 gün). */
function clearScopedPins(now: EpochMs, sharingEnded: boolean): void {
  const me = authStore.getState().uid;
  if (!me) return;
  const events = eventsStore.getState().events;
  const pending = notesStore.getState().pending;
  for (const n of Object.values(notesStore.getState().placeNotes)) {
    if (n.owner_id !== me || !isMapPin(n) || pending[n.note_id]) continue;
    const clear = pinShouldClear(n, {
      now,
      // Oturum kapsamı yalnızca "paylaşım şimdi bitti" geçişinde temizlenir (pin paylaşım yokken bırakılmaz).
      ownerSharing: !sharingEnded,
      eventEnded: (id) => {
        const ev = events[id];
        return !!ev && (ev.stage === 'completed' || ev.stage === 'cancelled' || ev.stage === 'expired');
      },
    });
    if (clear && n.expires_at > now) void notesStore.getState().deletePlace(n.note_id);
  }
}

export function startF14Services(): () => void {
  const unsubs: (() => void)[] = [];
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) return;
    const wait = Math.max(0, last + MIN_RECALC_MS - Date.now());
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      recompute(serverClockNow());
    }, wait);
  };
  unsubs.push(incomingStore.subscribe(schedule));
  unsubs.push(notesStore.subscribe(schedule));
  unsubs.push(eventsStore.subscribe(schedule));

  let wasSharing = liveSessionsNow().length > 0;
  unsubs.push(
    sharingStore.subscribe(() => {
      const sharing = liveSessionsNow().length > 0;
      if (wasSharing && !sharing) clearScopedPins(serverClockNow(), true);
      wasSharing = sharing;
    }),
  );
  unsubs.push(eventsStore.subscribe(() => clearScopedPins(serverClockNow(), false)));

  let beat = 0;
  const pulse = setInterval(() => {
    beat++;
    if (powerSaverActiveNow() && beat % Math.max(1, Math.round(POWER_SAVER_POLICY.livePulseMs / PULSE_MS)) !== 0) return;
    schedule();
  }, PULSE_MS);
  unsubs.push(() => clearInterval(pulse));
  schedule();
  return () => {
    if (timer) clearTimeout(timer);
    unsubs.forEach((u) => u());
  };
}

export function resetF14State(): void {
  tracked = null;
  friendEtaStore.getState().reset();
}
