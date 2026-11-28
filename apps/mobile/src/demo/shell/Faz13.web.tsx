/**
 * Web önizleme · Faz 13 (yalnızca tarayıcı paketi): "FAZ 13 SENARYOLARI".
 *
 *  - Düşme: sentetik ivmeölçer + jiroskop izi (core `syntheticFallTrace`, 50 Hz) JS dedektöründen geçer — cihazda aynı
 *    kural yerel modülde, UI dışı iş parçacığında çalışır. Gerçek düşme → "İyi misin? (15 sn)"; telefonun elden
 *    düşmesi / düşüp hemen kalkma → alarm yok (reddetme nedeni gösterilir).
 *  - Pil: %14 (tasarruf açılır), %3 (son nefes: son konum hemen gönderilir), şarja tak, telefon tasarruf modu.
 */
import { syntheticFallTrace, type FallRejectReason, type FallTraceKind } from '@konum/core';
import { View } from 'react-native';
import { useStore } from 'zustand';
import { feedFallSamples, resetJsFallDetector } from '../../services/f13Services';
import { fallStore } from '../../state/fallStore';
import { powerSaverStore } from '../../state/powerSaverStore';
import { sosStore } from '../../state/sosStore';
import { Text } from '../../ui';
import { setDemoBatteryPct, setDemoCharging, setDemoOsLowPower } from '../web/device';
import type { ControlRow } from './Faz3.web';

const REJECT_TEXT: Record<FallRejectReason, string> = {
  dropped_phone: 'telefon elden düştü (saf serbest düşüş + sivri darbe)',
  not_still: 'darbeden sonra hareket sürdü (kalktın)',
  no_rotation: 'darbede dönme yok (masaya vurma / zıplama)',
  no_impact: 'serbest düşüşten sonra darbe yok',
  free_fall_too_long: 'serbest düşüş çok uzun (fırlatma / sensör)',
  no_orientation_change: 'yön değişmedi',
};

async function ensureDemoReady(): Promise<string | null> {
  if (!fallStore.getState().enabled) await fallStore.getState().setEnabled(true);
  // Demo: önceki senaryonun "İyiyim" sessiz süresi (60 sn) yeni denemeyi engellemesin.
  if (fallStore.getState().alert.phase === 'idle') fallStore.getState().reset();
  const sos = sosStore.getState();
  if (sos.emergencyContacts.length === 0) {
    const r = await sos.setEmergencyContacts(['ayse']);
    if (!r.ok) return `Acil kişi kaydedilemedi: ${r.error.message}`;
  }
  return null;
}

function runTrace(kind: FallTraceKind): string {
  // Her senaryo yeni dedektör zamanıyla (önceki senaryonun sessiz süresi demoyu kilitlemesin).
  resetJsFallDetector();
  const r = feedFallSamples(syntheticFallTrace(kind, Date.now() - 6_000));
  if (r.candidates > 0) return 'Düşme doğrulandı → "İyi misin? (15 sn)" açıldı.';
  const why = r.rejected.map((x) => REJECT_TEXT[x as FallRejectReason] ?? x);
  return why.length ? `Alarm yok: ${why.join(', ')}.` : 'Alarm yok: eşik aşılmadı.';
}

export function Faz13Section({ renderRow }: { renderRow: (r: ControlRow) => React.ReactElement }) {
  const fall = { enabled: useStore(fallStore, (s) => s.enabled), phase: useStore(fallStore, (s) => s.alert.phase) };
  const ps = useStore(powerSaverStore, (s) => s.state);
  const rows: ControlRow[] = [
    {
      key: 'f13-fall',
      title: 'Sert düşme simüle et',
      hint: '0,3 g serbest düşüş → ~4 g darbe + 6 rad/sn dönme → yerde hareketsiz. 15 sn içinde "İyiyim" demezsen acil kişine (Ayşe) tam konum + pil gider.',
      run: async () => (await ensureDemoReady()) ?? runTrace('fall'),
    },
    {
      key: 'f13-drop',
      title: 'Telefon elden düştü (yanlış alarm)',
      hint: 'Saf serbest düşüş + 40 ms sivri darbe: insan düşüşü değil, alarm başlamaz.',
      run: async () => (await ensureDemoReady()) ?? runTrace('phone_drop'),
    },
    {
      key: 'f13-getup',
      title: 'Düştü ama hemen kalktı (yanlış alarm)',
      hint: 'Darbe var ama ardından yürüyüş: hareketsizlik doğrulaması geçmez.',
      run: async () => (await ensureDemoReady()) ?? runTrace('fall_then_get_up'),
    },
    {
      key: 'f13-tap',
      title: 'Masaya vurma / oturma (eşik altı)',
      hint: 'Dönmesiz 3,4 g vuruş ve 1,8 g oturma: aday bile oluşmaz.',
      run: async () => {
        const e = await ensureDemoReady();
        if (e) return e;
        const a = runTrace('table_tap');
        const b = runTrace('sit_down');
        return `Masa: ${a} Oturma: ${b}`;
      },
    },
    {
      key: 'f13-bat14',
      title: 'Pili %14 yap',
      hint: 'Eşik %15: Düşük Pil Tasarruf Modu kendiliğinden açılır. Haritada 🔋 çipi; konum seyrekleşir, nabız halkaları durur.',
      run: () => (setDemoCharging(false), setDemoBatteryPct(14), 'Pil %14.'),
    },
    {
      key: 'f13-bat3',
      title: 'Pili %3 yap (son nefes)',
      hint: 'Kapanmadan önce son doğrulanmış konum + zaman + pil hemen kaydedilir ve paylaştığın kişilere tek paket gider (deşarj başına bir kez).',
      run: () => (setDemoCharging(false), setDemoBatteryPct(3), 'Pil %3.'),
    },
    {
      key: 'f13-charge',
      title: 'Şarja tak',
      hint: 'Tasarruf modu kapanır (elle açılmış olsa da), son nefes yeniden kurulur.',
      run: () => (setDemoCharging(true), 'Şarjda.'),
    },
    {
      key: 'f13-reset',
      title: 'Pili %78 yap, şarjdan çıkar',
      hint: 'Başlangıç durumu.',
      run: () => (setDemoOsLowPower(false), setDemoCharging(false), setDemoBatteryPct(78), 'Pil %78.'),
    },
  ];
  return (
    <View style={{ gap: 6 }} testID="faz13-section">
      <Text variant="caption" color="textSecondary" style={{ letterSpacing: 1 }}>
        FAZ 13 SENARYOLARI
      </Text>
      <Text variant="label" color="textSecondary" style={{ fontWeight: '400' }} testID="faz13-status">
        {`Düşme algılama ${fall.enabled ? 'açık' : 'kapalı'} · ${fall.phase} · Pil tasarrufu ${ps.active ? `açık (${ps.reason})` : 'kapalı'}${ps.last_pct === null ? '' : ` · %${Math.round(ps.last_pct)}`}`}
      </Text>
      {rows.map(renderRow)}
    </View>
  );
}
