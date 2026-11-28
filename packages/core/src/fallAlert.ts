/**
 * Faz 13: "İyi misin? (15 sn)" geri sayımının TEK deterministik durum makinesi (saf; UI, servis ve testler aynı kuralı
 * kullanır).
 *
 *   idle ──detected──► countdown(deadline = at + 15 sn)
 *     ▲                  │  "İyiyim / İptal Et" → idle (+ sessiz süre)          [alarm_stop, suppress]
 *     │                  │  15 sn doldu (tick)  → sending(reason: timeout)       [alarm_stop, send_sos]
 *     │                  │  "Yardım İste"       → sending(reason: help)          [alarm_stop, send_sos]
 *     │                  ▼
 *     │               sending ──send_ok──► sent ──dismiss / sos_resolved──► idle
 *     │                  └──send_failed──► failed ("Tekrar dene" → sending, aynı op_id) ──dismiss──► idle
 *     └─────────────────────────────────────────────────────────────────────────────────────────
 *
 * Çift tetikleme / yarış koruması:
 *  - countdown / sending / sent / failed sürerken yeni `detected` YOK SAYILIR (tek alarm).
 *  - `send_sos` yan etkisi her düşme (`fall_id`) için YALNIZCA BİR KEZ üretilir; yeniden deneme aynı `op_id` ile
 *    (sunucu `runOp` aynı yanıtı döner) → aynı düşme için iki SOS açılamaz.
 *  - Eski düşmeye ait geç gelen `send_ok` / `send_failed` (farklı `fall_id`) yok sayılır.
 *  - Süre dolumu ve "Yardım İste" aynı ana denk gelirse ilk işlenen kazanır; ikincisi `sending`de etkisizdir.
 *  - Saat geri giderse (`at` < detected_at) geri sayım uzamaz: kalan süre en çok 15 sn.
 */
import type { EpochMs } from './time';
import { SECOND } from './time';

export const FALL_ALERT_LIMITS = {
  /** Geri sayım (saniye). */
  countdownS: 15,
  /** "İyiyim" sonrası yeni alarm için sessiz süre. [Varsayım] */
  suppressAfterOkMs: 60 * SECOND,
  /** Gönderilmiş düşmelerin akılda tutulduğu en çok kimlik sayısı (idempotency). */
  rememberIds: 16,
} as const;

export type FallSendReason = 'timeout' | 'help';

export interface FallInfo {
  fall_id: string;
  /** Sunucu idempotency anahtarı (uuid); yeniden denemede değişmez. */
  op_id: string;
  detected_at: EpochMs;
  peak_g: number;
}

export type FallAlertState =
  | { phase: 'idle'; suppress_until: EpochMs | null; sent_ids: readonly string[] }
  | { phase: 'countdown'; fall: FallInfo; deadline: EpochMs; sent_ids: readonly string[] }
  | { phase: 'sending'; fall: FallInfo; reason: FallSendReason; sent_ids: readonly string[] }
  | { phase: 'sent'; fall: FallInfo; reason: FallSendReason; sos_id: string; at: EpochMs; sent_ids: readonly string[] }
  | { phase: 'failed'; fall: FallInfo; reason: FallSendReason; message: string; offline: boolean; sent_ids: readonly string[] };

export type FallAlertEvent =
  | { type: 'detected'; fall: FallInfo; at: EpochMs }
  | { type: 'tick'; at: EpochMs }
  | { type: 'im_ok'; at: EpochMs }
  | { type: 'help'; at: EpochMs }
  | { type: 'send_ok'; fall_id: string; sos_id: string; at: EpochMs }
  | { type: 'send_failed'; fall_id: string; message: string; offline: boolean; at: EpochMs }
  | { type: 'retry'; at: EpochMs }
  | { type: 'dismiss'; at: EpochMs }
  /** Özellik kapatıldı / çıkış: her şey durur (gönderim yarıda kalırsa sunucu yanıtı yok sayılır). */
  | { type: 'disable'; at: EpochMs };

export type FallAlertEffect =
  | { type: 'alarm_start'; fall_id: string; deadline: EpochMs }
  | { type: 'alarm_stop'; fall_id: string }
  | { type: 'send_sos'; fall: FallInfo; reason: FallSendReason }
  /** Çevrimdışı: yerel SMS SOS yedeği (Faz 9) tetiklenir. */
  | { type: 'sms_fallback'; fall_id: string }
  /** Dedektöre sessiz süre. */
  | { type: 'suppress_detector'; until: EpochMs };

export interface FallAlertStep {
  state: FallAlertState;
  effects: FallAlertEffect[];
}

export const initialFallAlert = (): FallAlertState => ({ phase: 'idle', suppress_until: null, sent_ids: [] });

/** Kalan tam saniye (15 … 1; 0 = süre doldu). Saat geri gitse de en çok `countdownS`. */
export function fallCountdownLeft(s: FallAlertState, now: EpochMs): number {
  if (s.phase !== 'countdown') return 0;
  const left = Math.ceil((s.deadline - now) / SECOND);
  return Math.max(0, Math.min(FALL_ALERT_LIMITS.countdownS, left));
}

/** Geri sayım ilerlemesi 1 → 0 (halka). */
export function fallCountdownFraction(s: FallAlertState, now: EpochMs): number {
  if (s.phase !== 'countdown') return 0;
  const total = FALL_ALERT_LIMITS.countdownS * SECOND;
  return Math.max(0, Math.min(1, (s.deadline - now) / total));
}

const remember = (ids: readonly string[], id: string): string[] => [...ids.filter((x) => x !== id), id].slice(-FALL_ALERT_LIMITS.rememberIds);

function startSending(s: Extract<FallAlertState, { phase: 'countdown' }>, reason: FallSendReason): FallAlertStep {
  const { fall } = s;
  return {
    state: { phase: 'sending', fall, reason, sent_ids: remember(s.sent_ids, fall.fall_id) },
    effects: [
      { type: 'alarm_stop', fall_id: fall.fall_id },
      { type: 'send_sos', fall, reason },
    ],
  };
}

const same = (s: FallAlertState): FallAlertStep => ({ state: s, effects: [] });

export function fallAlertReduce(s: FallAlertState, e: FallAlertEvent): FallAlertStep {
  switch (e.type) {
    case 'detected': {
      if (s.phase !== 'idle') return same(s); // tek alarm: süren akış varken yeni aday yok
      if (s.sent_ids.includes(e.fall.fall_id)) return same(s); // aynı düşme ikinci kez
      if (s.suppress_until !== null && e.at < s.suppress_until) return same(s);
      const deadline = e.at + FALL_ALERT_LIMITS.countdownS * SECOND;
      return {
        state: { phase: 'countdown', fall: e.fall, deadline, sent_ids: s.sent_ids },
        effects: [{ type: 'alarm_start', fall_id: e.fall.fall_id, deadline }],
      };
    }
    case 'tick':
      if (s.phase !== 'countdown') return same(s);
      return fallCountdownLeft(s, e.at) === 0 ? startSending(s, 'timeout') : same(s);
    case 'help':
      return s.phase === 'countdown' ? startSending(s, 'help') : same(s);
    case 'im_ok': {
      if (s.phase !== 'countdown') return same(s);
      // Son milisaniye: süre çoktan dolduysa (tick gecikti) iptal yine kazanır — kullanıcı yanıt verdi.
      const until = e.at + FALL_ALERT_LIMITS.suppressAfterOkMs;
      return {
        state: { phase: 'idle', suppress_until: until, sent_ids: s.sent_ids },
        effects: [
          { type: 'alarm_stop', fall_id: s.fall.fall_id },
          { type: 'suppress_detector', until },
        ],
      };
    }
    case 'send_ok':
      if (s.phase !== 'sending' || s.fall.fall_id !== e.fall_id) return same(s);
      return same({ phase: 'sent', fall: s.fall, reason: s.reason, sos_id: e.sos_id, at: e.at, sent_ids: s.sent_ids });
    case 'send_failed':
      if (s.phase !== 'sending' || s.fall.fall_id !== e.fall_id) return same(s);
      return {
        state: { phase: 'failed', fall: s.fall, reason: s.reason, message: e.message, offline: e.offline, sent_ids: s.sent_ids },
        effects: e.offline ? [{ type: 'sms_fallback', fall_id: s.fall.fall_id }] : [],
      };
    case 'retry':
      // Aynı düşme, aynı op_id: sunucu ikinci SOS açmaz.
      if (s.phase !== 'failed') return same(s);
      return {
        state: { phase: 'sending', fall: s.fall, reason: s.reason, sent_ids: s.sent_ids },
        effects: [{ type: 'send_sos', fall: s.fall, reason: s.reason }],
      };
    case 'dismiss':
      if (s.phase === 'sent' || s.phase === 'failed') return same({ phase: 'idle', suppress_until: null, sent_ids: s.sent_ids });
      return same(s);
    case 'disable': {
      const effects: FallAlertEffect[] = s.phase === 'countdown' ? [{ type: 'alarm_stop', fall_id: s.fall.fall_id }] : [];
      return { state: { phase: 'idle', suppress_until: null, sent_ids: s.sent_ids }, effects };
    }
  }
}

// --- metinler -------------------------------------------------------------------------------------

export const FALL_TEXT = {
  title: 'İyi misin?',
  body: 'Sert bir düşme algıladık. Yanıt vermezsen acil durum kişilerine tam konumun ve pil durumun gönderilecek.',
  ok: 'İyiyim / İptal Et',
  help: 'Yardım İste',
  sending: 'Acil durum kişilerine gönderiliyor…',
  sentTimeout: 'Yanıt vermediğin için acil durum kişilerine haber verildi.',
  sentHelp: 'Yardım isteğin acil durum kişilerine gönderildi.',
  notifTitle: 'Düşme algılandı — İyi misin?',
  notifBody: (s: number) => `${s} sn içinde yanıt vermezsen acil kişilerine konumun gönderilecek.`,
  settingsTitle: 'Düşme algılama',
  settingsBody:
    'Telefonun sert bir düşme ve ardından hareketsizlik algılarsa 15 saniyelik "İyi misin?" geri sayımı başlar. Yanıt vermezsen acil durum kişilerine tam konumun ve pil yüzden gider. Sensör verisi cihazdan çıkmaz.',
} as const;

/** SOS push metni (düşme kaynaklı). Ham koordinat yok (Faz 4 kuralı). */
export function fallPushTitle(senderName: string, reason: FallSendReason | null | undefined): string {
  const n = senderName || 'Bir arkadaşın';
  return reason === 'help' ? `ACİL: ${n} düştü ve yardım istiyor` : `ACİL: ${n} düşmüş olabilir`;
}

export function fallPushLead(reason: FallSendReason | null | undefined): string {
  return reason === 'help' ? 'Sert bir düşmeden sonra yardım istedi' : 'Sert bir düşme algılandı ve 15 sn içinde yanıt vermedi';
}
