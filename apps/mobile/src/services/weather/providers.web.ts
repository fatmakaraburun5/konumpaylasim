/**
 * YALNIZCA web önizlemesi: ağ yok, demo sağlayıcısı (FAZ 14 paneli senaryoyu seçer: yağmur / kar / ani soğuma /
 * açık / sağlayıcı çöktü). Önbellek ve yedek zinciri gerçek hizmetle aynı kodu çalıştırır.
 */
import type { WeatherProvider } from '@konum/core';
import { demoWeatherProvider } from '../../demo/web/weatherSim';

export function weatherProviders(): WeatherProvider[] {
  return [demoWeatherProvider];
}
