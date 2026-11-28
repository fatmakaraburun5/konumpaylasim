/**
 * Web demo · Faz 14: hava durumu sağlayıcısı benzetimi (gerçekte Open-Meteo → MET Norway). FAZ 14 paneli senaryoyu
 * seçer; `calls` gerçek ağ isteği sayısıdır (önbellek isabetinde artmaz → 30 dk TTL panelde görülür).
 */
import { HOUR, type WeatherForecast, type WeatherHour, type WeatherProvider } from '@konum/core';
import { createStore } from 'zustand/vanilla';
import { now as serverNow } from '../../lib/clock';

export type WeatherScenario = 'rain' | 'snow' | 'drop' | 'clear' | 'down';

export const weatherSim = createStore<{ scenario: WeatherScenario; calls: number }>()(() => ({ scenario: 'rain', calls: 0 }));

function hoursFor(s: WeatherScenario, start: number): WeatherHour[] {
  return Array.from({ length: 36 }, (_, i) => {
    const at = start + i * HOUR;
    const base: WeatherHour = { at, temp_c: 14 - i * 0.2, precip_mm: 0, precip_prob: 5, kind: 'none' };
    if (s === 'rain' && i >= 1 && i <= 4) return { ...base, precip_mm: 1.6, precip_prob: 80, kind: i === 2 ? 'shower' : 'rain' };
    if (s === 'snow') return { ...base, temp_c: 0 - i * 0.1, precip_mm: i >= 1 && i <= 5 ? 0.6 : 0, precip_prob: i >= 1 && i <= 5 ? 70 : 10, kind: i >= 1 && i <= 5 ? 'snow' : 'none' };
    if (s === 'drop') return { ...base, temp_c: i < 1 ? 15 : Math.max(4, 15 - (i - 0) * 3.5) };
    return { ...base, temp_c: 19 };
  });
}

export const demoWeatherProvider: WeatherProvider = {
  id: 'demo',
  async hourly(q) {
    weatherSim.setState((st) => ({ calls: st.calls + 1 }));
    const s = weatherSim.getState().scenario;
    if (s === 'down') throw new Error('demo_down');
    const start = Math.floor(serverNow() / HOUR) * HOUR - HOUR;
    const f: WeatherForecast = { provider: 'demo', lat: q.lat, lng: q.lng, fetched_at: serverNow(), hours: hoursFor(s, start) };
    return f;
  },
};
