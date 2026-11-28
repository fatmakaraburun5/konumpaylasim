/**
 * Faz 13 oturum servisleri (sharingCoordinator `startSessionServices` içinden):
 *
 *   yerel düşme dedektörü (modules/konum-fall, UI dışı iş parçacığı) ── onFall ──► fallStore.onCandidate
 *   fallStore (core fallAlertReduce) ── alarm / SOS (origin 'fall', aynı op_id) / SMS yedeği ──► sosStore
 *   "İyi misin?" bildirim eylemleri (İyiyim / Yardım İste) ───────────────────────► fallStore
 *   uygulama öne geldi ──► fallStore.tick (arka planda geciken zamanlayıcı süreyi uzatmaz)
 *   pil olayları (expo-battery) ──► powerSaverRuntime ──► son nefes: son konumu kaydet + tek paket yayınla
 *
 * Kapanışta (çıkış / oturum sonu) TÜM kaynaklar bırakılır: sensör kaydı + iş parçacığı, dinleyiciler, zamanlayıcı,
 * titreşim, bildirim.
 */
import { FALL_THRESHOLDS, FallDetector, type SyntheticSample } from '@konum/core';
import { AppState, Platform } from 'react-native';
import { isFallModuleAvailable, startNativeFallDetection, suppressNativeFall } from '../../modules/konum-fall';
import { fallStore } from '../state/fallStore';
import { powerSaverStore } from '../state/powerSaverStore';
import { sosStore } from '../state/sosStore';
import { fallResponseAction, startFallAlarm, stopFallAlarm } from './notifications/fallNotifications';
import * as Notifications from './notifications/expoNotifications';
import { applyPowerSaverEvent, resetPowerSaverSession } from './power/powerSaverRuntime';
import { subscribeBattery } from './power/batterySource';

export interface F13Deps {
  /** Tek ölçüm + yayın (paylaşım sürüyorsa). */
  publishNow: () => void;
}

// --- JS dedektörü (web demosu; yerel modül yokken sentetik iz beslemesi) -------------------------------

let jsDetector: FallDetector | null = null;

/** Sentetik / kayıtlı izi JS dedektöründen geçirir (demo + testler). Aday → fallStore. */
export function feedFallSamples(samples: readonly SyntheticSample[]): { candidates: number; rejected: string[] } {
  jsDetector ??= new FallDetector(FALL_THRESHOLDS);
  let candidates = 0;
  const rejected: string[] = [];
  for (const s of samples) {
    const e = jsDetector.push(s.t, s.ax, s.ay, s.az, s.gx, s.gy, s.gz);
    if (!e) continue;
    if (e.type === 'candidate') {
      candidates++;
      fallStore.getState().onCandidate({ at: Date.now(), impact_at: Date.now() - (s.t - e.impact_at), peak_g: e.peak_g });
    } else rejected.push(e.reason);
  }
  return { candidates, rejected };
}

export function resetJsFallDetector(): void {
  jsDetector?.reset();
}

function wireFallStore(): void {
  fallStore.setDeps({
    alarmStart: startFallAlarm,
    alarmStop: stopFallAlarm,
    prepareFix: () => sosStore.getState().prepare(),
    sendSos: async (fall, reason) => {
      const r = await sosStore.getState().send({ origin: 'fall', fall: { reason, detected_at: fall.detected_at }, opId: fall.op_id });
      if (r.ok) return { ok: true, sos_id: r.sos_id };
      const offline = sosStore.getState().offline !== 'online' || r.error.code === 'unavailable';
      return { ok: false, message: r.error.message, offline, code: r.error.code };
    },
    smsFallback: () => {
      // Faz 9 kararı: SMS kullanıcının mesaj uygulamasında hazır dolu açılır (SEND_SMS izni yok).
      if (sosStore.getState().offlineDecisionNow() === 'offer_sms') void sosStore.getState().sendSms();
    },
    suppressDetector: (until) => {
      suppressNativeFall(until);
      jsDetector?.suppressUntil(until);
    },
  });
}

export function startF13Services(_uid: string, deps: F13Deps): () => void {
  const unsubs: (() => void)[] = [];
  let disposed = false;
  let stopNative: (() => void) | null = null;

  wireFallStore();
  const available = Platform.OS === 'web' || isFallModuleAvailable();
  fallStore.getState().setAvailable(available);

  const syncDetector = () => {
    const want = !disposed && fallStore.getState().enabled;
    if (want && !stopNative && Platform.OS !== 'web') {
      stopNative = startNativeFallDetection(FALL_THRESHOLDS, (e) => fallStore.getState().onCandidate({ at: e.at, impact_at: e.impact_at, peak_g: e.peak_g }));
      if (!stopNative) fallStore.getState().setAvailable(false);
    } else if (!want && stopNative) {
      stopNative();
      stopNative = null;
    }
  };
  void fallStore.getState().hydrate().then(syncDetector);
  unsubs.push(fallStore.subscribe((s, p) => s.enabled !== p.enabled && syncDetector()));

  // Arka planda yakalanan / gecikmiş geri sayım: öne gelince hemen değerlendirilir (deadline mutlak).
  const appSub = AppState.addEventListener('change', (st) => {
    if (st === 'active') fallStore.getState().tick();
  });
  unsubs.push(() => appSub.remove());

  // Bildirim eylemleri.
  const responseSub = Notifications.addNotificationResponseReceivedListener((r) => {
    const a = fallResponseAction(r);
    if (!a) return;
    const cur = fallStore.getState().alert;
    if (cur.phase !== 'countdown' || cur.fall.fall_id !== a.fall_id) return;
    if (a.action === 'ok') fallStore.getState().imOk();
    else if (a.action === 'help') fallStore.getState().help();
    else fallStore.getState().tick();
  });
  unsubs.push(() => responseSub.remove());

  // Çevrimdışı arka plan denemesi sonradan başardı → kart "gönderildi"ye geçer. SOS çözülünce (Güvendeyim) akış biter.
  unsubs.push(
    sosStore.subscribe((s, p) => {
      const a = fallStore.getState().alert;
      if (a.phase === 'sent' && p.outgoing?.sos_id === a.sos_id && (!s.outgoing || s.outgoing.status !== 'active')) {
        fallStore.getState().dismiss();
        return;
      }
      if (a.phase === 'failed' && s.outgoing && s.outgoing !== p.outgoing && s.outgoing.status === 'active' && s.outgoing.origin === 'fall') {
        fallStore.getState().dispatch({ type: 'send_ok', fall_id: a.fall.fall_id, sos_id: s.outgoing.sos_id, at: Date.now() });
      }
    }),
  );

  // Düşük Pil Tasarruf Modu: pil olayları → kalıcı durum; son nefes → son konum + tek paket.
  void powerSaverStore.getState().hydrate();
  unsubs.push(
    subscribeBattery((b) => {
      if (disposed) return;
      void applyPowerSaverEvent({ type: 'battery', pct: b.pct, charging: b.charging, os_low_power: b.osLowPower, at: Date.now() }).then((step) => {
        if (!disposed && step.last_gasp) deps.publishNow();
      });
    }),
  );

  return () => {
    disposed = true;
    stopNative?.();
    stopNative = null;
    for (const u of unsubs.splice(0)) u();
    fallStore.getState().reset();
    jsDetector = null;
    void resetPowerSaverSession(Date.now());
  };
}
