/**
 * Faz 13: pil olay kaynağı (expo-battery). Tek abonelik kümesi: seviye + şarj durumu + işletim sistemi tasarruf modu.
 * Dönen işlev üç dinleyicinin hepsini kaldırır (sızıntı yok). Okuma hatası → null alanlar.
 */
import * as Battery from 'expo-battery';

export interface BatterySnapshot {
  /** 0..100; bilinmiyorsa null. */
  pct: number | null;
  charging: boolean | null;
  osLowPower: boolean | null;
}

const toCharging = (s: Battery.BatteryState): boolean | null =>
  s === Battery.BatteryState.CHARGING || s === Battery.BatteryState.FULL ? true : s === Battery.BatteryState.UNPLUGGED || s === Battery.BatteryState.NOT_CHARGING ? false : null;

export async function readBattery(): Promise<BatterySnapshot> {
  try {
    const [level, state, low] = await Promise.all([Battery.getBatteryLevelAsync(), Battery.getBatteryStateAsync(), Battery.isLowPowerModeEnabledAsync().catch(() => null)]);
    return { pct: level >= 0 ? Math.round(level * 100) : null, charging: toCharging(state), osLowPower: low };
  } catch {
    return { pct: null, charging: null, osLowPower: null };
  }
}

/** Değişiklikleri bildirir (her olayda tam anlık görüntü). */
export function subscribeBattery(cb: (s: BatterySnapshot) => void): () => void {
  const subs: { remove: () => void }[] = [];
  const refresh = () => void readBattery().then(cb);
  try {
    subs.push(Battery.addBatteryLevelListener(refresh));
    subs.push(Battery.addBatteryStateListener(refresh));
    subs.push(Battery.addLowPowerModeListener(refresh));
  } catch {
    /* modül yok (jest / Expo Go): yalnızca ilk okuma */
  }
  refresh();
  return () => {
    for (const s of subs.splice(0)) s.remove();
  };
}
