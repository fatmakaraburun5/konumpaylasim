/**
 * Faz 14: rota kartında (EtaCard) yol boyunca hava uyarısı. Rota en çok 3 örnek noktaya (farklı hücreler) indirgenir,
 * pencere = şimdi → varış. Uyarı yoksa hiçbir şey çizilmez.
 */
import { formatClock, MINUTE, routeWeatherPoints, type EpochMs, type LatLng } from '@konum/core';
import { useMemo } from 'react';
import { useWeatherSignal } from '../../services/weather/useWeatherSignal';
import { WeatherChip } from './WeatherChip';

export function RouteWeather({ route, from, to, now, etaS }: { route: readonly LatLng[] | null; from: LatLng | null; to: LatLng; now: EpochMs; etaS: number | null }) {
  const pts = useMemo(() => routeWeatherPoints(route && route.length > 1 ? route : from ? [from, to] : [to]), [route, from, to]);
  // Pencere dakikaya yuvarlanır: her render yeni pencere üretmesin.
  const start = Math.floor(now / MINUTE) * MINUTE;
  const view = useWeatherSignal(pts, { from: start, to: start + Math.max(15 * MINUTE, (etaS ?? 0) * 1000) }, (ms) => formatClock(ms));
  return <WeatherChip view={view} testID="route-weather" />;
}
