/**
 * Faz 15: kişi bazlı bildirim tercihleri ("Öne çıkar" + özel ses / "Sessiz kişi"). Doğru kaynak
 * `users/{ben}.contact_prefs` (profil dinleyicisi, authStore.profile); yazma yalnızca `contact_pref_set`.
 * İyimser: seçim hemen görünür, çağrı başarısızsa geri alınır. Tercih izinleri ve paylaşımı DEĞİŞTİRMEZ.
 */
import {
  effectiveContactPref,
  nextContactPref,
  parseContactPrefs,
  type ContactNotifyMode,
  type ContactNotifyPref,
  type ContactPrefSetResponse,
  type ContactSound,
  type EpochMs,
  type UserId,
} from '@konum/core';
import { useMemo } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { now as serverNow } from '../lib/clock';
import { toKonumError } from '../lib/errors';
import { contactPrefSet } from '../services/firebase/callables';
import { authStore, useAuthStore } from './authStore';

interface ContactPrefsState {
  /** İyimser kopyalar (null = varsayılana dönüş bekleniyor). */
  optimistic: Record<UserId, ContactNotifyPref | null>;
  busy: Record<UserId, boolean>;
  error: string | null;
  set: (friendId: UserId, mode: ContactNotifyMode, sound?: ContactSound, muteMs?: number | null) => Promise<boolean>;
  reset: () => void;
}

export const contactPrefsStore = createStore<ContactPrefsState>()((set, get) => ({
  optimistic: {},
  busy: {},
  error: null,
  set: async (friendId, mode, sound = 'default', muteMs = null) => {
    const optimistic = nextContactPref({ mode, sound, mute_ms: muteMs }, serverNow());
    set({ optimistic: { ...get().optimistic, [friendId]: optimistic }, busy: { ...get().busy, [friendId]: true }, error: null });
    try {
      const r: ContactPrefSetResponse = await contactPrefSet({ friend_id: friendId, mode, sound, mute_ms: muteMs });
      set({ optimistic: { ...get().optimistic, [friendId]: r.pref } });
      return true;
    } catch (e) {
      const { [friendId]: _drop, ...rest } = get().optimistic;
      set({ optimistic: rest, error: toKonumError(e).message });
      return false;
    } finally {
      set({ busy: { ...get().busy, [friendId]: false } });
    }
  },
  reset: () => set({ optimistic: {}, busy: {}, error: null }),
}));

/** Görünen tercih haritası: profil + iyimser kopyalar. Saf. */
export function mergeContactPrefs(profileRaw: unknown, optimistic: Record<UserId, ContactNotifyPref | null>): Record<UserId, ContactNotifyPref> {
  const out = parseContactPrefs(profileRaw);
  for (const [k, v] of Object.entries(optimistic)) {
    if (v) out[k] = v;
    else delete out[k];
  }
  return out;
}

/** Bildirim yolunun okuması (React dışı). */
export function contactPrefOf(uid: UserId, now: EpochMs = serverNow()): ContactNotifyPref {
  const all = mergeContactPrefs(authStore.getState().profile?.contact_prefs, contactPrefsStore.getState().optimistic);
  return effectiveContactPref(all[uid], now);
}

export function useContactPrefs(): Record<UserId, ContactNotifyPref> {
  const raw = useAuthStore((s) => s.profile?.contact_prefs);
  const optimistic = useStore(contactPrefsStore, (s) => s.optimistic);
  return useMemo(() => mergeContactPrefs(raw, optimistic), [raw, optimistic]);
}

export function useContactPref(uid: UserId, now: EpochMs): ContactNotifyPref {
  const all = useContactPrefs();
  return effectiveContactPref(all[uid], now);
}
