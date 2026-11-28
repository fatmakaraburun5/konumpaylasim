/**
 * Faz 13: düşme algılama durumu ve "İyi misin? (15 sn)" yürütücüsü.
 *
 *  - Geçişlerin TEK kaynağı core `fallAlertReduce` (saf). Bu dosya yalnızca olayları sıraya koyar ve reducer'ın
 *    döndürdüğü yan etkileri yürütür: alarm başlat/durdur, SOS gönder (aynı `op_id`), SMS yedeği, dedektöre sessiz süre.
 *  - Olaylar eşzamanlı ve sırayla işlenir (`dispatch` içinde yeniden giriş kuyruğa alınır): "İyiyim" ile süre
 *    dolumu aynı anda gelse ilk işlenen kazanır, ikinci etkisizdir.
 *  - Geri sayım zamanlayıcısı yalnızca `countdown` evresinde çalışır (250 ms); evreden çıkınca / devre dışı
 *    bırakılınca / sıfırlanınca HEMEN temizlenir. Kalan süre mutlak `deadline`dan hesaplanır (zamanlayıcı geç
 *    kalsa da 15 sn uzamaz; uygulama öne gelince `tick` hemen çağrılır).
 *  - Tercih (`enabled`) yalnızca cihazda (`konum.fall_detection.v1`); sensör verisi hiçbir yere yazılmaz.
 */
import {
  FALL_ALERT_LIMITS,
  fallAlertReduce,
  initialFallAlert,
  uuidV4,
  type EpochMs,
  type FallAlertEffect,
  type FallAlertEvent,
  type FallAlertState,
  type FallInfo,
  type FallSendReason,
} from '@konum/core';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

export const FALL_STORAGE_KEY = 'konum.fall_detection.v1';
const TICK_MS = 250;

export interface FallCandidateInput {
  /** Aday anı (cihaz duvar saati). */
  at: EpochMs;
  impact_at: EpochMs;
  peak_g: number;
}

export interface FallState {
  hydrated: boolean;
  enabled: boolean;
  /** Sensör modülü var mı (null = bilinmiyor). */
  available: boolean | null;
  alert: FallAlertState;
  /** Son gönderim sonucu (arayüz için). */
  lastSos: { fall_id: string; sos_id: string | null; error: string | null } | null;
  hydrate(): Promise<void>;
  setEnabled(v: boolean): Promise<void>;
  setAvailable(v: boolean | null): void;
  /** Dedektörden doğrulanmış aday. Süren akış varsa yok sayılır (reducer). */
  onCandidate(c: FallCandidateInput): void;
  imOk(): void;
  help(): void;
  retry(): void;
  dismiss(): void;
  tick(): void;
  dispatch(e: FallAlertEvent): void;
  /** Çıkış / testler: zamanlayıcı ve alarm dahil her şey durur, tercih korunur. */
  reset(): void;
}

export interface FallStoreDeps {
  now: () => EpochMs;
  newId: () => string;
  read: () => Promise<unknown>;
  write: (v: { enabled: boolean; decided_at: EpochMs }) => Promise<void>;
  /** Alarm (ses + titreşim + yüksek öncelikli bildirim). */
  alarmStart: (fallId: string, deadline: EpochMs) => void;
  alarmStop: (fallId: string) => void;
  /** Taze konum ölçümü şimdiden başlasın (sosStore.prepare). */
  prepareFix: () => void;
  /** SOS (origin 'fall', aynı op_id). */
  sendSos: (fall: FallInfo, reason: FallSendReason) => Promise<{ ok: true; sos_id: string } | { ok: false; message: string; offline: boolean; code?: string }>;
  /** Çevrimdışı: Faz 9 SMS yedeği (mesaj uygulaması hazır dolu açılır). */
  smsFallback: (fallId: string) => void;
  suppressDetector: (until: EpochMs) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
}

const defaultDeps = (): FallStoreDeps => ({
  now: () => Date.now(),
  newId: uuidV4,
  read: async () => {
    const raw = await AsyncStorage.getItem(FALL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  },
  write: (v) => AsyncStorage.setItem(FALL_STORAGE_KEY, JSON.stringify(v)),
  alarmStart: () => undefined,
  alarmStop: () => undefined,
  prepareFix: () => undefined,
  sendSos: async () => ({ ok: false, message: 'Bağlı değil', offline: false }),
  smsFallback: () => undefined,
  suppressDetector: () => undefined,
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
});

export function createFallStore(overrides: Partial<FallStoreDeps> = {}): StoreApi<FallState> & { setDeps(d: Partial<FallStoreDeps>): void } {
  let deps: FallStoreDeps = { ...defaultDeps(), ...overrides };
  let ticker: unknown = null;
  let busy = false;
  const queue: FallAlertEvent[] = [];
  let generation = 0;

  const stopTicker = () => {
    if (ticker !== null) deps.clearInterval(ticker);
    ticker = null;
  };

  const store = createStore<FallState>()((set, get) => {
    const run = (effects: readonly FallAlertEffect[]) => {
      for (const ef of effects) {
        switch (ef.type) {
          case 'alarm_start':
            deps.prepareFix();
            deps.alarmStart(ef.fall_id, ef.deadline);
            break;
          case 'alarm_stop':
            deps.alarmStop(ef.fall_id);
            break;
          case 'suppress_detector':
            deps.suppressDetector(ef.until);
            break;
          case 'sms_fallback':
            deps.smsFallback(ef.fall_id);
            break;
          case 'send_sos': {
            const gen = generation;
            const fallId = ef.fall.fall_id;
            void deps
              .sendSos(ef.fall, ef.reason)
              .catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : 'Gönderilemedi', offline: false }))
              .then((r) => {
                if (gen !== generation) return; // reset / devre dışı sonrası geç yanıt
                const at = deps.now();
                if (r.ok) {
                  set({ lastSos: { fall_id: fallId, sos_id: r.sos_id, error: null } });
                  get().dispatch({ type: 'send_ok', fall_id: fallId, sos_id: r.sos_id, at });
                } else {
                  set({ lastSos: { fall_id: fallId, sos_id: null, error: r.message } });
                  get().dispatch({ type: 'send_failed', fall_id: fallId, message: r.message, offline: r.offline, at });
                }
              });
            break;
          }
        }
      }
    };

    const syncTicker = () => {
      const counting = get().alert.phase === 'countdown';
      if (counting && ticker === null) ticker = deps.setInterval(() => get().tick(), TICK_MS);
      else if (!counting) stopTicker();
    };

    return {
      hydrated: false,
      enabled: false,
      available: null,
      alert: initialFallAlert(),
      lastSos: null,

      hydrate: async () => {
        try {
          const v = (await deps.read()) as { enabled?: unknown } | null;
          set({ enabled: v?.enabled === true, hydrated: true });
        } catch {
          set({ hydrated: true });
        }
      },

      setEnabled: async (v) => {
        set({ enabled: v });
        if (!v) get().dispatch({ type: 'disable', at: deps.now() });
        await deps.write({ enabled: v, decided_at: deps.now() }).catch(() => undefined);
      },

      setAvailable: (v) => set({ available: v }),

      onCandidate: (c) => {
        if (!get().enabled) return;
        const fall: FallInfo = { fall_id: `fall_${Math.round(c.impact_at)}`, op_id: deps.newId(), detected_at: c.at, peak_g: c.peak_g };
        get().dispatch({ type: 'detected', fall, at: deps.now() });
      },
      imOk: () => get().dispatch({ type: 'im_ok', at: deps.now() }),
      help: () => get().dispatch({ type: 'help', at: deps.now() }),
      retry: () => get().dispatch({ type: 'retry', at: deps.now() }),
      dismiss: () => get().dispatch({ type: 'dismiss', at: deps.now() }),
      tick: () => {
        if (get().alert.phase === 'countdown') get().dispatch({ type: 'tick', at: deps.now() });
      },

      dispatch: (e) => {
        queue.push(e);
        if (busy) return; // yeniden giriş: sıraya alındı
        busy = true;
        try {
          while (queue.length) {
            const ev = queue.shift()!;
            const step = fallAlertReduce(get().alert, ev);
            if (step.state !== get().alert) set({ alert: step.state });
            syncTicker();
            run(step.effects);
          }
        } finally {
          busy = false;
        }
      },

      reset: () => {
        generation++;
        queue.length = 0;
        const a = get().alert;
        if (a.phase === 'countdown') deps.alarmStop(a.fall.fall_id);
        stopTicker();
        set({ alert: initialFallAlert(), lastSos: null });
      },
    };
  });

  return Object.assign(store, {
    setDeps: (d: Partial<FallStoreDeps>) => {
      deps = { ...deps, ...d };
    },
  });
}

export const fallStore = createFallStore();

export function useFallStore<T>(selector: (s: FallState) => T): T {
  return useStore(fallStore, selector);
}

export { FALL_ALERT_LIMITS };
