/**
 * Faz 14: yerel (iOS / Android) hava durumu sağlayıcıları. Sıra = yedek zinciri.
 *  1. Open-Meteo (anahtarsız, ücretsiz katman; ticari kullanımda lisans / kendi sunucusu gerekir [Varsayım]).
 *  2. MET Norway Locationforecast (anahtarsız; kimlikli User-Agent zorunlu — kişisel bilgi içermez).
 * Sağlayıcı değiştirmek: bu listeye yeni bir core `WeatherProvider` eklemek yeter (ör. canlı kurulumda kendi
 * Cloud Functions vekilimiz). Giden istekte yalnızca 0,1° yuvarlanmış hücre merkezi vardır.
 */
import { parseMetNo, parseOpenMeteo, type WeatherProvider } from '@konum/core';
import { now as serverNow } from '../../lib/clock';

type Signal = Parameters<WeatherProvider['hourly']>[1];

async function getJson(url: string, signal: Signal, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, { signal: signal as unknown as AbortSignal, headers: { Accept: 'application/json', ...headers } });
  if (!res.ok) throw new Error(`weather_http_${res.status}`);
  return res.json();
}

export const openMeteoProvider: WeatherProvider = {
  id: 'open-meteo',
  async hourly(q, signal) {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${q.lat}&longitude=${q.lng}` +
      '&hourly=temperature_2m,precipitation,precipitation_probability,weather_code&forecast_days=2&timeformat=unixtime';
    return parseOpenMeteo(await getJson(url, signal), q, serverNow());
  },
};

export const metNoProvider: WeatherProvider = {
  id: 'met-no',
  async hourly(q, signal) {
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${q.lat}&lon=${q.lng}`;
    return parseMetNo(await getJson(url, signal, { 'User-Agent': 'KonumApp/1.0 (+https://konum.example.com)' }), q, serverNow());
  },
};

export function weatherProviders(): WeatherProvider[] {
  return [openMeteoProvider, metNoProvider];
}
