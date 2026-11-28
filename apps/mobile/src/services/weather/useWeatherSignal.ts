/**
 * Faz 14: kart bileşenleri için hava + gün batımı sinyali.
 *  - Noktalar (mekân ya da rota örnekleri, core `routeWeatherPoints` ≤ 3) hücreye indirgenir; aynı hücre tek istek.
 *  - Önce önbellek (`peek`, senkron) → ilk çizimde ağ beklenmez; sonra `get` (taze değilse ağ).
 *  - Pencere (plan saati) değişince yeniden hesap; ağ isteği yalnızca hücre değişince ya da önbellek bayatlayınca.
 *  - Düşük Pil Tasarruf Modu'nda ağ isteği yapılmaz, yalnızca önbellek (Faz 13 politikası).
 */
import { sunsetHint, weatherCell, weatherSignal, worstSignal, type EpochMs, type SunsetHint, type WeatherResult, type WeatherSignal } from '@konum/core';
import { useEffect, useMemo, useState } from 'react';
import { powerSaverActiveNow } from '../../state/powerSaverStore';
import { weatherService } from './weatherService';

export interface WeatherView {
  signal: WeatherSignal | null;
  sunset: SunsetHint | null;
}

export function useWeatherSignal(
  points: readonly { lat: number; lng: number }[],
  window: { from: EpochMs; to: EpochMs } | null,
  fmtTime: (ms: EpochMs) => string,
  opts: { weather?: boolean } = {},
): WeatherView {
  const wantWeather = opts.weather !== false;
  const cellsKey = points.map((p) => weatherCell(p.lat, p.lng).key).join('|');
  const [results, setResults] = useState<Record<string, WeatherResult | null>>({});

  useEffect(() => {
    if (!wantWeather || !points.length) return;
    let alive = true;
    const svc = weatherService();
    const seed: Record<string, WeatherResult | null> = {};
    for (const p of points) seed[weatherCell(p.lat, p.lng).key] = svc.peek(p.lat, p.lng);
    setResults(seed);
    if (powerSaverActiveNow()) return;
    void Promise.all(points.map(async (p) => [weatherCell(p.lat, p.lng).key, await svc.get(p.lat, p.lng)] as const)).then((pairs) => {
      if (alive) setResults(Object.fromEntries(pairs));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellsKey, wantWeather]);

  const winFrom = window?.from ?? null;
  const winTo = window?.to ?? null;
  return useMemo(() => {
    if (winFrom === null || winTo === null || !points.length) return { signal: null, sunset: null };
    const w = { from: winFrom, to: winTo };
    const signal = wantWeather ? worstSignal(Object.values(results).map((r) => (r ? weatherSignal(r, w, fmtTime) : null))) : null;
    const last = points[points.length - 1]!;
    return { signal, sunset: sunsetHint(w, last.lat, last.lng) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, winFrom, winTo, cellsKey, wantWeather]);
}
