/**
 * Faz 13: düşme "İyi misin?" yerel bildirimi ve alarmı.
 *
 *  - Kanal: Faz 7 `sos_alarm` (IMPORTANCE_MAX, rahatsız etme modunu aşabilir, alarm sesi + uzun titreşim). Kilit
 *    ekranında ve ekran kapalıyken heads-up olarak öne çıkar; iOS'ta `timeSensitive` (Critical Alerts Apple onayı
 *    beklediği için kapalı, bkz. Faz 4).
 *  - Kategori `FALL_CHECK`: "İyiyim / İptal Et" (`FALL_OK`) ve "Yardım İste" (`FALL_HELP`). Kilit açmak İSTENMEZ:
 *    yaralı kullanıcı Face ID / kod giremeyebilir; eylemler yalnızca kendi alarmını iptal eder / hızlandırır.
 *  - Ön planda: tam ekran kart (FallCheckCard) + `Vibration` döngüsü. Bildirim afişi gösterilmez (handler).
 *  - Tüm zamanlayıcılar ve titreşim `stopFallAlarm` ile HEMEN temizlenir; bildirim geri çekilir.
 */
import { FALL_ALERT_LIMITS, FALL_TEXT, type EpochMs } from '@konum/core';
import { Platform, Vibration } from 'react-native';
import { CHANNELS } from './constants';
import * as Notifications from './expoNotifications';

export const FALL_CATEGORY = 'FALL_CHECK';
export const FALL_ACTION_OK = 'FALL_OK';
export const FALL_ACTION_HELP = 'FALL_HELP';
export const fallNotificationId = (fallId: string) => `fall-${fallId}`;

export interface FallLocalData {
  type: 'fall_check_local';
  fall_id: string;
  deadline: EpochMs;
  [key: string]: unknown;
}

export async function configureFallCategory(): Promise<void> {
  await Notifications.setNotificationCategoryAsync(
    FALL_CATEGORY,
    [
      { identifier: FALL_ACTION_OK, buttonTitle: FALL_TEXT.ok, options: { opensAppToForeground: true, isAuthenticationRequired: false } },
      { identifier: FALL_ACTION_HELP, buttonTitle: FALL_TEXT.help, options: { opensAppToForeground: true, isAuthenticationRequired: false, isDestructive: true } },
    ],
    { showTitle: true },
  ).catch(() => undefined);
}

/** Bildirim yanıtı → 'ok' | 'help' | 'open' (gövdeye dokunma) | null (başka bildirim). */
export function fallResponseAction(r: Pick<Notifications.NotificationResponse, 'actionIdentifier' | 'notification'>): { action: 'ok' | 'help' | 'open'; fall_id: string } | null {
  const data = r.notification.request.content.data as Partial<FallLocalData> | null | undefined;
  if (!data || data.type !== 'fall_check_local' || typeof data.fall_id !== 'string') return null;
  const action = r.actionIdentifier === FALL_ACTION_OK ? 'ok' : r.actionIdentifier === FALL_ACTION_HELP ? 'help' : 'open';
  return { action, fall_id: data.fall_id };
}

// --- alarm ----------------------------------------------------------------------------------------

let vibrateTimer: ReturnType<typeof setInterval> | null = null;
let activeId: string | null = null;

const PATTERN_ANDROID = [0, 700, 400];

/** Alarm başlat: titreşim döngüsü + yüksek öncelikli yerel bildirim (ekranı uyandırır). Aynı düşme ikinci kez başlamaz. */
export function startFallAlarm(fallId: string, deadline: EpochMs): void {
  if (activeId === fallId) return;
  stopFallAlarm(activeId ?? fallId);
  activeId = fallId;
  try {
    if (Platform.OS === 'android') Vibration.vibrate(PATTERN_ANDROID, true);
    else if (Platform.OS === 'ios') {
      Vibration.vibrate();
      vibrateTimer = setInterval(() => Vibration.vibrate(), 1_100);
    }
  } catch {
    /* titreşim yok */
  }
  const data: FallLocalData = { type: 'fall_check_local', fall_id: fallId, deadline };
  void Notifications.scheduleNotificationAsync({
    identifier: fallNotificationId(fallId),
    content: {
      title: FALL_TEXT.notifTitle,
      body: FALL_TEXT.notifBody(FALL_ALERT_LIMITS.countdownS),
      data,
      categoryIdentifier: FALL_CATEGORY,
      sound: true,
      priority: Notifications.AndroidNotificationPriority.MAX,
      interruptionLevel: 'timeSensitive',
      sticky: true,
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNELS.sosAlarm } : null,
  }).catch(() => undefined);
}

export function stopFallAlarm(fallId: string): void {
  if (vibrateTimer !== null) clearInterval(vibrateTimer);
  vibrateTimer = null;
  try {
    Vibration.cancel();
  } catch {
    /* yok */
  }
  if (activeId === fallId) activeId = null;
  void Notifications.dismissNotificationAsync(fallNotificationId(fallId)).catch(() => undefined);
  void Notifications.cancelScheduledNotificationAsync(fallNotificationId(fallId)).catch(() => undefined);
}
