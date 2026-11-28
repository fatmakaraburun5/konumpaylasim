/**
 * Faz 14: uygulamanın tek hava durumu hizmeti (core `createWeatherService`): hücre başına 30 dk taze önbellek,
 * hata / çevrimdışıda ≤ 6 sa son önbellek, tek uçuş, 5 dk geri çekilme, kalıcı önbellek (AsyncStorage, ≤ 24 hücre).
 * Arayüz yalnızca `useWeatherSignal` üzerinden okur; veri yoksa ikon çizilmez.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createWeatherService, type WeatherForecast, type WeatherService } from '@konum/core';
import { now as serverNow } from '../../lib/clock';
import { weatherProviders } from './providers';

const KEY = 'konum.weather.v1';

let svc: WeatherService | null = null;

export function weatherService(): WeatherService {
  svc ??= createWeatherService({
    providers: weatherProviders(),
    now: serverNow,
    store: {
      load: async () => {
        const raw = await AsyncStorage.getItem(KEY);
        return raw ? (JSON.parse(raw) as Record<string, WeatherForecast>) : null;
      },
      save: (e) => AsyncStorage.setItem(KEY, JSON.stringify(e)),
    },
  });
  return svc;
}

/** Çıkış / demo senaryo değişimi: önbellek temizlenir (hava durumu hesaba bağlı değil ama demo için sıfırlanır). */
export function resetWeatherService(): void {
  svc?.clear();
  svc = null;
}
