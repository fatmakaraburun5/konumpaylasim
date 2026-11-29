/**
 * Web önizleme · Faz 15 (yalnızca tarayıcı paketi): "FAZ 15 SENARYOLARI".
 *
 *  - Tünel / metro: Ayşe metroya girer (3 dk önce son paket, `sig: under`) → haritada son bilinen noktada
 *    "Sinyal zayıf / Kapalı alan · Son güncelleme 14:05"; sinyal gelince "Yeniden canlı". Molada rozet çıkmaz.
 *  - Kişi bazlı bildirim: Mehmet'i sessize al → "Mehmet yola çıktı" hiç gelmez (sayaç artar), ping sessiz düşer;
 *    Ayşe'yi öne çıkar (Çan) → Ayşe'nin ping'i mor kenarlı "ÖNE ÇIKAN · Çan" bildirimiyle; SOS her zaman çalar.
 */
import { contactPrefSummary, formatClock, HOUR } from '@konum/core';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { contactPrefsStore, useContactPrefs } from '../../state/contactPrefsStore';
import { grantsStore } from '../../state/grantsStore';
import { Text } from '../../ui';
import { demoControls } from '../controls';
import { PEOPLE } from '../server/world';
import type { ControlRow } from './Faz3.web';

export function Faz15Section({ renderRow }: { renderRow: (r: ControlRow) => React.ReactElement }) {
  const prefs = useContactPrefs();
  const [dropped, setDropped] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setDropped(demoControls.contactDroppedCount()), 1000);
    return () => clearInterval(t);
  }, []);
  const now = Date.now();
  const sum = (uid: string) => (prefs[uid] ? contactPrefSummary(prefs[uid]!, now, (ms) => formatClock(ms)) : 'Normal');
  const rows: ControlRow[] = [
    {
      key: 'f15-tunnel',
      title: 'Ayşe metroya girsin (tünel / kapalı alan)',
      hint: 'Son paket 3 dk önce, doğruluk 160 m, hareket hâlinde (`sig: under`). Haritada son bilinen noktada 📶 "Sinyal zayıf / Kapalı alan · Son güncelleme …" rozeti; pin soluklaşmaz, "durdu" ya da "paylaşımı kapattı" denmez.',
      run: () => (demoControls.ayseEntersTunnel() ? 'Ayşe metroda. Haritada rozetine bak.' : 'Ayşe seninle paylaşmıyor.'),
    },
    {
      key: 'f15-back',
      title: 'Ayşe\'nin sinyali geri gelsin',
      hint: 'Taze paket: rozet kalkar, ilk dakikada "✓ Yeniden canlı", sonra her zamanki "Canlı".',
      run: () => (demoControls.ayseBackOnline() ? 'Sinyal geldi.' : 'Ayşe seninle paylaşmıyor.'),
    },
    {
      key: 'f15-break',
      title: 'Ayşe molaya çıksın (rozet çıkmamalı)',
      hint: '"☕ Moladayım" + mola bitişi (`brk`) paketi, sonra sessizlik. Kişi bilerek durdu: "Sinyal zayıf" rozeti gösterilmez.',
      run: () => (demoControls.ayseTakesBreak() ? 'Ayşe molada.' : 'Ayşe seninle paylaşmıyor.'),
    },
    {
      key: 'f15-mute',
      title: `Mehmet'i sessize al (1 sa) · şu an: ${sum(PEOPLE.mehmet.uid)}`,
      hint: 'Rutin hareket / varış / pil bildirimleri hiç gelmez, ping sessiz düşer (afiş yok). Paylaşım ve izinler aynı kalır; Mehmet bir şey görmez.',
      run: async () => ((await contactPrefsStore.getState().set(PEOPLE.mehmet.uid, 'muted', 'default', HOUR)) ? 'Mehmet sessizde.' : `Kaydedilemedi: ${contactPrefsStore.getState().error}`),
    },
    {
      key: 'f15-mehmet-departs',
      title: `Mehmet yola çıksın · bastırılan bildirim: ${dropped}`,
      hint: 'Sessizdeyken "Mehmet yola çıktı" gelmez, sayaç artar. Normalde heads-up bildirimi.',
      run: () => `Sunucu: ${demoControls.mehmetDeparts()}`,
    },
    {
      key: 'f15-mehmet-ping',
      title: 'Mehmet "Yoldayım" göndersin',
      hint: 'Sessizdeyken bildirim sessiz gelir (afiş / ses yok, kilit ekranında "🔕 SESSİZ KİŞİ").',
      run: async () => {
        // Ping için benim verdiğim `ping` izni gerekir (Faz 8); demo bunu önce açar.
        await grantsStore.getState().setScope(PEOPLE.mehmet.uid, 'ping', true);
        demoControls.setScreenLocked(true);
        return demoControls.mehmetPingOnWay(12) ? 'Gönderildi, kilit ekranına bak.' : 'Gönderilemedi.';
      },
    },
    {
      key: 'f15-hi',
      title: `Ayşe'yi öne çıkar (Çan) · şu an: ${sum(PEOPLE.ayse.uid)}`,
      hint: 'Hareket, varış ve doğrudan bildirimleri özel sesle (Android ses başına kanal, iOS time-sensitive). SOS alarm sesi değişmez.',
      run: async () => ((await contactPrefsStore.getState().set(PEOPLE.ayse.uid, 'highlight', 'konum_chime')) ? 'Ayşe öne çıkarıldı.' : `Kaydedilemedi: ${contactPrefsStore.getState().error}`),
    },
    {
      key: 'f15-ayse-ping',
      title: 'Ayşe "Buradayım" göndersin',
      hint: 'Öne çıkarılmışsa mor kenarlı "🔔 ÖNE ÇIKAN · Çan" bildirimi. Görmek için telefonu kilitle.',
      run: async () => {
        await grantsStore.getState().setScope(PEOPLE.ayse.uid, 'ping', true);
        demoControls.setScreenLocked(true);
        return demoControls.aysePingHere() ? 'Gönderildi, kilit ekranına bak.' : 'Gönderilemedi.';
      },
    },
    {
      key: 'f15-reset',
      title: 'Kişi tercihlerini sıfırla',
      hint: 'Ayşe ve Mehmet "Normal".',
      run: async () => {
        await contactPrefsStore.getState().set(PEOPLE.ayse.uid, 'normal');
        await contactPrefsStore.getState().set(PEOPLE.mehmet.uid, 'normal');
        return 'Sıfırlandı.';
      },
    },
    {
      key: 'f15-screen',
      title: 'Kişi ekranını aç (Mehmet · Bildirimler)',
      hint: 'Arkadaşlar > kişi: Normal / Öne çıkar (+ ses) / Sessiz kişi (+ 1 sa / 8 sa / süresiz).',
      run: () => {
        router.push(`/friend/${PEOPLE.mehmet.uid}`);
        return 'Açıldı.';
      },
      navigates: true,
    },
  ];
  return (
    <View style={{ gap: 6 }} testID="faz15-section">
      <Text variant="caption" color="textSecondary" style={{ letterSpacing: 1 }}>
        FAZ 15 SENARYOLARI
      </Text>
      {rows.map(renderRow)}
    </View>
  );
}
