/**
 * Faz 13: Düşük Pil Tasarruf Modu'nun TEK kalıcı durumu (`konum.power_saver.v1`).
 *
 * Hem ön plan (powerSaverStore, pil olayları) hem arka plan konum görevi (pipeline, her örnek / nabız) aynı
 * `applyPowerSaverEvent` üzerinden geçer: işlemler tek kuyrukta sıralanır (yarış yok), durum core
 * `powerSaverReduce` ile hesaplanır, değişince diske yazılır ve süreç içi dinleyicilere bildirilir.
 * Son nefes (`last_gasp`) kalıcı bayrakla deşarj başına BİR KEZ döner: iki yoldan ikisi birden zorla yayın yapmaz.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_POWER_SAVER_SETTINGS,
  initialPowerSaverState,
  parsePowerSaverSettings,
  parsePowerSaverState,
  POWER_SAVER_STORAGE_KEY,
  powerSaverReduce,
  type EpochMs,
  type PowerSaverEvent,
  type PowerSaverSettings,
  type PowerSaverState,
  type PowerSaverStep,
} from '@konum/core';

export interface PowerSaverSnapshot {
  settings: PowerSaverSettings;
  state: PowerSaverState;
}

let cache: PowerSaverSnapshot | null = null;
let chain: Promise<unknown> = Promise.resolve();
const listeners = new Set<(s: PowerSaverSnapshot) => void>();

function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function load(): Promise<PowerSaverSnapshot> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(POWER_SAVER_STORAGE_KEY);
    const o = raw ? (JSON.parse(raw) as { settings?: unknown; state?: unknown }) : null;
    cache = { settings: parsePowerSaverSettings(o?.settings), state: parsePowerSaverState(o?.state) };
  } catch {
    cache = { settings: { ...DEFAULT_POWER_SAVER_SETTINGS }, state: initialPowerSaverState() };
  }
  return cache;
}

async function save(next: PowerSaverSnapshot, changed: boolean): Promise<void> {
  cache = next;
  if (!changed) return;
  await AsyncStorage.setItem(POWER_SAVER_STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
  for (const l of [...listeners]) l(next);
}

const sameState = (a: PowerSaverState, b: PowerSaverState) =>
  a.active === b.active &&
  a.reason === b.reason &&
  a.manual === b.manual &&
  a.last_gasp_done === b.last_gasp_done &&
  a.last_pct === b.last_pct &&
  a.charging === b.charging &&
  a.os_low_power === b.os_low_power;

export function loadPowerSaver(): Promise<PowerSaverSnapshot> {
  return serial(load);
}

/** Olay uygula (pil okuması, elle aç/kapat). */
export function applyPowerSaverEvent(e: PowerSaverEvent): Promise<PowerSaverStep> {
  return serial(async () => {
    const cur = await load();
    const step = powerSaverReduce(cur.state, cur.settings, e);
    await save({ settings: cur.settings, state: step.state }, !sameState(cur.state, step.state));
    return step;
  });
}

export function setPowerSaverSettings(patch: Partial<PowerSaverSettings>, at: EpochMs): Promise<PowerSaverSnapshot> {
  return serial(async () => {
    const cur = await load();
    const settings = parsePowerSaverSettings({ ...cur.settings, ...patch });
    const step = powerSaverReduce(cur.state, settings, { type: 'settings', at });
    const next = { settings, state: step.state };
    await save(next, true);
    return next;
  });
}

/** Arka plan hattı için: pil okumasıyla güncelle, etkin mi + son nefes mi. Hata → kapalı (takip normal kalır). */
export async function evaluatePowerSaver(pct: number | null, charging: boolean | null, at: EpochMs): Promise<{ active: boolean; lastGasp: boolean }> {
  try {
    const step = await applyPowerSaverEvent({ type: 'battery', pct, charging, at });
    return { active: step.state.active, lastGasp: step.last_gasp };
  } catch {
    return { active: false, lastGasp: false };
  }
}

export function onPowerSaverChange(l: (s: PowerSaverSnapshot) => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Çıkış: tercihler KORUNUR (cihaz ayarı), yalnızca elle açma ve son nefes bayrağı sıfırlanır. */
export function resetPowerSaverSession(at: EpochMs): Promise<PowerSaverStep> {
  return applyPowerSaverEvent({ type: 'manual_off', at });
}

/** Testler. */
export function __resetPowerSaverRuntimeForTests(): void {
  cache = null;
  chain = Promise.resolve();
  listeners.clear();
}
