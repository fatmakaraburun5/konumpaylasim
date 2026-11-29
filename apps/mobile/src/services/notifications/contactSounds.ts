/**
 * Faz 15: `NotificationSoundManager` — kişi bazlı ses / sessiz kişi kuralının istemci tarafı.
 *
 * Asıl karar sunucuda verilir (push `adjustPushForContact`: rutin düşer, doğrudan sessiz gelir, öne çıkarılan özel
 * kanal / sesle gelir) ve `data.cn` ile işaretlenir. İstemci bunu:
 *  - ön plan sunumunda (`setNotificationHandler`) uygular: `quiet` → afiş + ses yok, `hi:*` → afiş + ses;
 *  - yerelde gösterdiği bildirimlerde (Android veri-only konum isteği, ön plan bölge olayı vb.) kanal / ses seçer;
 *    `cn` yoksa (eski sunucu, yerel olay) aynı core kuralını (`contactDelivery`) kendi tercih kopyasıyla uygular.
 * Kanal sesi Android'de sonradan değişmez: ses başına ayrı kanal (`contact_hi_<ses>`), sessiz için `contact_quiet`.
 * Arayüz, sağlayıcıdan bağımsızdır (expo-notifications bugün; başka bildirim kitaplığı aynı arayüzü uygular).
 */
import {
  CONTACT_CHANNELS,
  CONTACT_SOUND_LABEL,
  CONTACT_SOUNDS,
  contactChannelId,
  contactDelivery,
  pushSenderOf,
  type ContactDelivery,
  type ContactSound,
  type PushData,
} from '@konum/core';
import { contactPrefOf } from '../../state/contactPrefsStore';
import { now as serverNow } from '../../lib/clock';
import * as Notifications from './expoNotifications';

export interface NotificationSoundManager {
  configureChannels(): Promise<void>;
  /** Gelen bildirim verisi için karar (sunucu işareti öncelikli). */
  deliveryFor(data: Record<string, unknown> | null | undefined): ContactDelivery;
  /** Yerel gösterim: kanal + ses + iOS kesinti düzeyi (drop → null). */
  localPresentation(
    data: Record<string, unknown> | null | undefined,
    base: { channelId: string; sound: string | false; interruptionLevel?: Notifications.InterruptionLevel },
  ): { channelId: string; sound: string | false; interruptionLevel?: Notifications.InterruptionLevel } | null;
}

function parseCn(cn: unknown): ContactDelivery | null {
  if (cn === 'quiet') return { kind: 'quiet' };
  if (typeof cn === 'string' && cn.startsWith('hi:')) {
    const s = cn.slice(3) as ContactSound;
    return { kind: 'highlight', sound: (CONTACT_SOUNDS as readonly string[]).includes(s) ? s : 'default' };
  }
  return null;
}

export const notificationSoundManager: NotificationSoundManager = {
  async configureChannels() {
    await Notifications.setNotificationChannelAsync(CONTACT_CHANNELS.quiet, {
      name: 'Sessize alınan kişiler',
      description: 'Sessize aldığın kişilerin ping ve istekleri: ses ve afiş yok, bildirim listesinde durur',
      importance: Notifications.AndroidImportance.LOW,
      sound: null,
      enableVibrate: false,
    });
    for (const s of CONTACT_SOUNDS) {
      await Notifications.setNotificationChannelAsync(contactChannelId(s), {
        name: `Öne çıkan kişiler · ${CONTACT_SOUND_LABEL[s]}`,
        description: 'Öne çıkardığın kişilerin hareket, varış ve doğrudan bildirimleri',
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
        sound: s === 'default' ? 'default' : `${s}.wav`,
        enableVibrate: true,
      });
    }
  },

  deliveryFor(data) {
    const marked = parseCn(data?.cn);
    if (marked) return marked;
    const type = data?.type;
    if (typeof type !== 'string') return { kind: 'as_is' };
    const from = pushSenderOf(data as unknown as PushData);
    if (!from) return { kind: 'as_is' };
    return contactDelivery(type as PushData['type'], contactPrefOf(from), serverNow());
  },

  localPresentation(data, base) {
    const d = this.deliveryFor(data);
    if (d.kind === 'drop') return null;
    if (d.kind === 'quiet') return { channelId: CONTACT_CHANNELS.quiet, sound: false, interruptionLevel: 'passive' };
    if (d.kind === 'highlight') return { channelId: contactChannelId(d.sound), sound: d.sound === 'default' ? 'default' : `${d.sound}.wav`, interruptionLevel: 'timeSensitive' };
    return base;
  },
};
