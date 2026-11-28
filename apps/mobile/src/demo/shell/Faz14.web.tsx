/**
 * Web önizleme · Faz 14 (yalnızca tarayıcı paketi): "FAZ 14 SENARYOLARI".
 *
 *  - Pinler: Ayşe "Burada Buluşalım" pini bırakır ve yürür (pin kartında / kilit ekranında varış dakikası azalır),
 *    vardığında "Ayşe geldi"; Ayşe kat / blok notlu park pinini paylaşır; benim park yerim tek dokunuşla.
 *  - Hava: demo sağlayıcı senaryosu (yağmur / kar / ani soğuma / açık / sağlayıcı çöktü); gerçek ağ isteği sayacı
 *    önbelleği gösterir (aynı hücre 30 dk boyunca yeniden istenmez).
 *  - Kilit ekranı: Güvenli Dönüş başlat → canlı çubuk Güvenli Dönüş'e geçer (öncelik), paylaşım ikinci satırda.
 */
import { formatClock, MINUTE, nearestSunset, PIN_TEXT, SAFE_RETURN_LIMITS } from '@konum/core';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { resetWeatherService } from '../../services/weather/weatherService';
import { friendEtaStore } from '../../state/friendEtaStore';
import { locationStore } from '../../state/locationStore';
import { notesStore } from '../../state/notesStore';
import { safeReturnStore } from '../../state/safeReturnStore';
import { sosStore } from '../../state/sosStore';
import { Text } from '../../ui';
import { demoControls } from '../controls';
import { liveSim } from '../web/liveSim';
import { weatherSim, type WeatherScenario } from '../web/weatherSim';
import type { ControlRow } from './Faz3.web';

const SCENARIOS: { id: WeatherScenario; label: string }[] = [
  { id: 'rain', label: 'yağmur (1–4 sa sonra, %80)' },
  { id: 'snow', label: 'kar (0°)' },
  { id: 'drop', label: 'ani soğuma (15° → 4°)' },
  { id: 'clear', label: 'açık (ikon görünmez)' },
  { id: 'down', label: 'sağlayıcı çöktü (son önbellek / gizli)' },
];

const MODA = { lat: 40.9819, lng: 29.0254 };

export function Faz14Section({ renderRow }: { renderRow: (r: ControlRow) => React.ReactElement }) {
  const scenario = useStore(weatherSim, (s) => s.scenario);
  const calls = useStore(weatherSim, (s) => s.calls);
  const feta = useStore(friendEtaStore, (s) => s.eta);
  const live = useStore(liveSim, (s) => s.content);
  const pins = useStore(notesStore, (s) => Object.values(s.placeNotes).filter((n) => n.pin).length);
  const rows: ControlRow[] = [
    {
      key: 'f14-meet',
      title: 'Ayşe "Burada Buluşalım" pini bıraksın',
      hint: 'Bahariye girişinde toplanma noktası (sana görünür). Ayşe caddenin öbür ucundan pine doğru yürür: pin kartında "Ayşe · 9 dk · 650 m", kilit ekranında varış dakikası (paylaşım yoksa öndeki akış).',
      run: () => (demoControls.ayseMeetPin() ? 'Pin bırakıldı, Ayşe yolda. Haritada 👋 pine dokun.' : 'Ayşe arkadaşın değil.'),
    },
    {
      key: 'f14-arrive',
      title: 'Ayşe buluşma noktasına varsın',
      hint: '60 m içinde "geldi": kilit ekranında "Ayşe geldi" 4 dk kalır, sonra kalkar (≤ 15 sn içinde yeniden hesaplanır).',
      run: () => (demoControls.ayseArrivesAtMeetPin() ? 'Ayşe vardı.' : 'Önce pini bıraktır.'),
    },
    {
      key: 'f14-ayse-park',
      title: 'Ayşe park yerini paylaşsın',
      hint: 'Mavi P pini: "B2 Blok · -2. Kat · Mavi Kolon · Doğu Kapısı Yakını". Yeni park pini eskisinin yerine geçer (kişi başına tek).',
      run: () => (demoControls.ayseParkPin() ? 'Ayşe\'nin park pini haritada.' : 'Ayşe arkadaşın değil.'),
    },
    {
      key: 'f14-my-park',
      title: 'Park yerimi sabitle (AVM otoparkı)',
      hint: 'Haritadaki 🅿️ düğmesiyle aynı (tek dokunuş) + kat notu: "C Blok · -3. Kat · Kırmızı Kolon". Yalnızca sen görürsün; "Düzenle" ile paylaş.',
      run: async () => {
        const me = locationStore.getState().myPosition ?? { lat: 40.9862, lng: 29.0263, accuracy: 10 };
        const r = await notesStore.getState().upsertPlace({
          emoji: null,
          text: PIN_TEXT.parkTitle,
          position: { lat: me.lat + 0.0004, lng: me.lng - 0.0003, accuracy: 10 },
          visible_to: [],
          duration_ms: 24 * 60 * MINUTE,
          pin: { kind: 'park', scope: 'timed', event_id: null, park: { mode: 'car', block: 'C', level: '-3', spot: 'Kırmızı', hint: null } },
        });
        return r.ok ? `Sabitlendi: ${r.note.text}` : r.error.message;
      },
    },
    {
      key: 'f14-weather',
      title: `Hava senaryosu: ${SCENARIOS.find((s) => s.id === scenario)?.label}`,
      hint: 'Dokununca sıradaki senaryo; önbellek sıfırlanır. Uyarı yalnızca açık hava mekânında / rotada, kart üzerinde küçük ikon (dokun → özet).',
      run: () => {
        const i = SCENARIOS.findIndex((s) => s.id === scenario);
        const next = SCENARIOS[(i + 1) % SCENARIOS.length]!;
        weatherSim.setState({ scenario: next.id });
        if (next.id !== 'down') resetWeatherService(); // "çöktü"de son önbellek kalsın
        return `Senaryo: ${next.label}. Kartı kapatıp yeniden aç.`;
      },
    },
    {
      key: 'f14-sunset',
      title: 'Ayşe gün batımında sahilde buluşma kursun',
      hint: 'Moda Sahili Çay Bahçesi (açık hava) · gün batımından 30 dk önce. Etkinlik kartında 🌧️ / 🌇 ikonları ve "Burada Buluşalım" pini.',
      run: () => {
        let s = nearestSunset(Date.now(), MODA.lat, MODA.lng)!;
        if (s - 30 * MINUTE < Date.now() + 25 * MINUTE) s = nearestSunset(Date.now() + 24 * 60 * MINUTE, MODA.lat, MODA.lng)!;
        const r = demoControls.ayseCreatesEventAt(s - 30 * MINUTE);
        return r.ok ? `Buluşma ${formatClock(r.starts_at)} · gün batımı ${formatClock(s)}. Etkinlikler'den aç.` : `Kurulamadı (${r.code}).`;
      },
      navigates: false,
    },
    {
      key: 'f14-safe',
      title: 'Güvenli Dönüş başlat (kilit ekranı önceliği)',
      hint: '15 dk, hedef Ev, acil kişi Ayşe. Kilit ekranı / Dynamic Island Güvenli Dönüş geri sayımına geçer ("Güvendeyim" · "+15 dk"); paylaşım ve arkadaş ETA\'sı ikinci satırda.',
      run: async () => {
        if (sosStore.getState().emergencyContacts.length === 0) await sosStore.getState().setEmergencyContacts(['ayse']);
        const me = locationStore.getState().myPosition ?? { lat: 40.9862, lng: 29.0263 };
        const r = await safeReturnStore.getState().start({
          duration_min: 15,
          destination: { kind: 'point', name: 'Ev', center: { lat: me.lat + 0.004, lng: me.lng + 0.002 } },
          contact_ids: ['ayse'],
          shareLive: false,
        });
        return r.ok ? `Güvenli Dönüş başladı (en çok ${SAFE_RETURN_LIMITS.maxTotalMs / 3_600_000} sa). Telefonu kilitle.` : r.error.message;
      },
    },
    {
      key: 'f14-lock',
      title: 'Telefonu kilitle (canlı çubuğu gör)',
      hint: 'Faz 12 benzetimi: iOS kilit ekranı + Dynamic Island ya da Android canlı bildirim. FAZ 12 panelinden platform değiştirilir.',
      run: () => (demoControls.setScreenLocked(true), 'Ekran kilitlendi.'),
    },
  ];
  return (
    <View style={{ gap: 6 }} testID="faz14-section">
      <Text variant="caption" color="textSecondary" style={{ letterSpacing: 1 }}>
        FAZ 14 SENARYOLARI
      </Text>
      <Text variant="label" color="textSecondary" style={{ fontWeight: '400' }} testID="faz14-status">
        {`Pin ${pins} · hava ağ isteği ${calls} · arkadaş ETA ${feta ? `${feta.name.split(' ')[0]} ~${Math.max(1, Math.round((feta.arrive_at - Date.now()) / MINUTE))} dk` : 'yok'} · kilit ekranı ${live ? live.mode : 'kapalı'}`}
      </Text>
      {rows.map(renderRow)}
    </View>
  );
}
