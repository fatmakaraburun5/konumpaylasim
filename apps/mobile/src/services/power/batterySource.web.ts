/** Faz 13 · web demo: pil kaynağı = demo paneli (demo/web/device). */
import { demoBatteryPct, demoCharging, demoOsLowPower, onDemoBatteryChange } from '../../demo/web/device';
import type { BatterySnapshot } from './batterySource';

export type { BatterySnapshot } from './batterySource';

const snap = (): BatterySnapshot => ({ pct: demoBatteryPct(), charging: demoCharging(), osLowPower: demoOsLowPower() });

export async function readBattery(): Promise<BatterySnapshot> {
  return snap();
}

export function subscribeBattery(cb: (s: BatterySnapshot) => void): () => void {
  const off = onDemoBatteryChange(() => cb(snap()));
  cb(snap());
  return off;
}
