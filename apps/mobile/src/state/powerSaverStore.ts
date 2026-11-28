/**
 * Faz 13: Düşük Pil Tasarruf Modu'nun arayüz aynası (harita çipi, ayarlar ekranı, PulseRing / ETA kısıtları).
 * Gerçek durumun sahibi `services/power/powerSaverRuntime` (kalıcı, arka plan hattıyla ortak); bu depo yalnızca
 * onun değişikliklerini yansıtır ve kullanıcı eylemlerini ona iletir.
 */
import {
  DEFAULT_POWER_SAVER_SETTINGS,
  initialPowerSaverState,
  type PowerSaverSettings,
  type PowerSaverState,
} from '@konum/core';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { applyPowerSaverEvent, loadPowerSaver, onPowerSaverChange, setPowerSaverSettings } from '../services/power/powerSaverRuntime';

export interface PowerSaverUiState {
  hydrated: boolean;
  settings: PowerSaverSettings;
  state: PowerSaverState;
  hydrate(): Promise<void>;
  setThreshold(pct: number): Promise<void>;
  setAuto(v: boolean): Promise<void>;
  setFollowOs(v: boolean): Promise<void>;
  manual(on: boolean): Promise<void>;
}

export const powerSaverStore = createStore<PowerSaverUiState>()((set) => ({
  hydrated: false,
  settings: { ...DEFAULT_POWER_SAVER_SETTINGS },
  state: initialPowerSaverState(),
  hydrate: async () => {
    const s = await loadPowerSaver();
    set({ hydrated: true, settings: s.settings, state: s.state });
  },
  setThreshold: async (pct) => {
    await setPowerSaverSettings({ threshold_pct: pct }, Date.now());
  },
  setAuto: async (v) => {
    await setPowerSaverSettings({ auto: v }, Date.now());
  },
  setFollowOs: async (v) => {
    await setPowerSaverSettings({ follow_os: v }, Date.now());
  },
  manual: async (on) => {
    await applyPowerSaverEvent({ type: on ? 'manual_on' : 'manual_off', at: Date.now() });
  },
}));

// Süreç içi tek dinleyici (modül ömrü boyunca; depo uygulama ile yaşar).
onPowerSaverChange((s) => powerSaverStore.setState({ hydrated: true, settings: s.settings, state: s.state }));

export function usePowerSaver<T>(selector: (s: PowerSaverUiState) => T): T {
  return useStore(powerSaverStore, selector);
}

/** Harita efektleri / ağır yenilemeler kısılsın mı (tek bakış noktası). */
export const usePowerSaverActive = (): boolean => usePowerSaver((s) => s.state.active);
export const powerSaverActiveNow = (): boolean => powerSaverStore.getState().state.active;
