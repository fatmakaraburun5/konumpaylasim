/**
 * Faz 14: kilit ekranı canlı çubuğunun "Arkadaşın varış dakikası" akışı. f14Services yazar:
 *   kaynak 1: haritadaki etkin "Burada Buluşalım" pinleri (benim ya da bana paylaşılan) + pinin kitlesindeki
 *             arkadaşların gelen canlı konumu → core `meetArrivals` (ağsız kuş uçuşu tahmini)
 *   kaynak 2: Faz 10 kesin buluşmanın ETA şeridi (45 dk penceresi, `buildEtaBoard`, yerel tahmin)
 * En yakın varacak TEK kişi tutulur. Koordinat YOK; yalnızca ad, hedef adı ve mutlak varış saati.
 * `last` kapanış sebebi için: kişi vardıysa "Ayşe geldi" kartı, paylaşımı kesildiyse sebepsiz hemen kapanır.
 */
import type { LiveFriendEtaInput } from '@konum/core';
import { createStore } from 'zustand/vanilla';

export interface FriendEtaState {
  eta: LiveFriendEtaInput | null;
  /** Son gösterilen kişinin son durumu (null'a düşünce kapanış sebebi). */
  lastArrived: boolean;
  set(e: LiveFriendEtaInput | null, arrived?: boolean): void;
  reset(): void;
}

export const friendEtaStore = createStore<FriendEtaState>()((set) => ({
  eta: null,
  lastArrived: false,
  set: (eta, arrived = false) => set({ eta, lastArrived: arrived }),
  reset: () => set({ eta: null, lastArrived: false }),
}));
