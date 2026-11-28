/**
 * Faz 13: "İyi misin? (15 sn)" tam ekran kartı (MapHome'da her zaman bağlı; yalnızca fallStore evresi idle değilken
 * görünür). Yüksek görünürlük: koyu kırmızı zemin, dev saniye sayacı + azalan halka, iki büyük düğme.
 *
 *   countdown  → "İyiyim / İptal Et" (anında iptal, gönderim yok) · "Yardım İste" (hemen gönder)
 *   sending    → "Acil durum kişilerine gönderiliyor…" (kapatılamaz)
 *   sent       → kart kapanır; Faz 4 "Uyarı gönderildi" ekranı (SosActiveScreen: gördü bilgisi, 112, Güvendeyim) açılır
 *   failed     → hata + "Tekrar dene" (aynı op_id) · "SMS ile gönder" (çevrimdışı) · "112'yi ara" · "Kapat"
 *
 * Sayaç yalnızca bu bileşende 250 ms'de bir yeniden çizilir (harita / üst ağaç yeniden çizilmez). Ekran okuyucu her
 * 5 saniyede bir kalan süreyi duyurur.
 */
import { EMERGENCY_NUMBER, FALL_ALERT_LIMITS, FALL_TEXT, fallCountdownFraction, fallCountdownLeft } from '@konum/core';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Linking, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fallStore, useFallStore } from '../../state/fallStore';
import { useFriendNames } from '../../state/friendsStore';
import { sosStore, useSosStore } from '../../state/sosStore';
import { Overlay, Text, useTheme } from '../../ui';
import { SOS_FG } from '../sos/sosModel';

const BG = '#7F1D1D';
const RING = 196;

function useCountdownNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/** Büyük düğme (≥ 72 pt). light: beyaz zemin; danger: parlak kırmızı; ghost: çerçeve. */
function FallButton({ title, onPress, tone, testID }: { title: string; onPress: () => void; tone: 'light' | 'danger' | 'ghost'; testID?: string }) {
  const { radius } = useTheme();
  const bg = tone === 'light' ? '#FFFFFF' : tone === 'danger' ? '#DC2626' : 'transparent';
  const fg = tone === 'light' ? BG : '#FFFFFF';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
      testID={testID}
      style={({ pressed }) => [styles.btn, { borderRadius: radius.lg, backgroundColor: bg, borderColor: tone === 'ghost' ? 'rgba(255,255,255,0.7)' : bg, opacity: pressed ? 0.8 : 1 }]}
    >
      <Text variant="title" selectable={false} style={{ color: fg }} numberOfLines={1}>
        {title}
      </Text>
    </Pressable>
  );
}

export function FallCheckCard() {
  const { spacing, radius } = useTheme();
  const insets = useSafeAreaInsets();
  const alert = useFallStore((s) => s.alert);
  const contacts = useSosStore((s) => s.emergencyContacts);
  const offline = useSosStore((s) => s.offline);
  const names = useFriendNames();
  const counting = alert.phase === 'countdown';
  const now = useCountdownNow(counting);
  const left = fallCountdownLeft(alert, now);
  const frac = fallCountdownFraction(alert, now);
  // Gönderildikten sonra Faz 4 SosActiveScreen devralır (tek ekran; gördü bilgisi + "Güvendeyim" orada).
  const visible = alert.phase !== 'idle' && alert.phase !== 'sent';

  useEffect(() => {
    if (counting && (left === FALL_ALERT_LIMITS.countdownS || left % 5 === 0) && left > 0) {
      AccessibilityInfo.announceForAccessibility?.(`${FALL_TEXT.title} ${left} saniye içinde acil durum kişilerine haber verilecek.`);
    }
  }, [counting, left]);

  if (!visible) return null;
  const to = contacts.length ? contacts.map((u) => names[u] ?? 'Arkadaş').join(', ') : 'Acil durum kişilerin';

  return (
    <Overlay visible onRequestClose={alert.phase === 'countdown' ? () => fallStore.getState().imOk() : undefined} testID="fall-check">
      <View style={[styles.root, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.lg, paddingHorizontal: spacing.lg, gap: spacing.lg }]}>
        {alert.phase === 'countdown' ? (
          <>
            <View style={{ gap: spacing.xs, alignItems: 'center' }}>
              <Text variant="title" style={[styles.fg, styles.center, { fontSize: 34, lineHeight: 40 }]} accessibilityRole="header" testID="fall-title">
                {`${FALL_TEXT.title} (${left} sn)`}
              </Text>
              <Text variant="body" style={[styles.fgSoft, styles.center]}>
                {FALL_TEXT.body}
              </Text>
            </View>
            <View style={styles.ringWrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <View style={[styles.ring, { borderColor: 'rgba(255,255,255,0.25)' }]} />
              <View style={[styles.ring, styles.ringFill, { opacity: 0.35 + 0.65 * frac, transform: [{ scale: 0.86 + 0.14 * frac }] }]} />
              <Text style={styles.count} testID="fall-seconds">
                {left}
              </Text>
            </View>
            <Text variant="label" style={[styles.fgSoft, styles.center]} numberOfLines={2}>
              {`Kime: ${to}`}
            </Text>
            <View style={{ gap: spacing.sm, marginTop: 'auto' }}>
              <FallButton title={FALL_TEXT.ok} tone="light" onPress={() => fallStore.getState().imOk()} testID="fall-ok" />
              <FallButton title={FALL_TEXT.help} tone="danger" onPress={() => fallStore.getState().help()} testID="fall-help" />
            </View>
          </>
        ) : alert.phase === 'sending' ? (
          <View style={[styles.centerBox, { gap: spacing.md }]}>
            <Text variant="title" style={[styles.fg, styles.center]} accessibilityRole="header">
              {FALL_TEXT.sending}
            </Text>
            <Text variant="body" style={[styles.fgSoft, styles.center]}>
              Tam konumun, doğruluk yarıçapı, adres / harita bağlantısı ve pil yüzden gidiyor.
            </Text>
          </View>
        ) : (
          <>
            <View style={[styles.centerBox, { gap: spacing.md }]} testID="fall-failed">
              <Text variant="title" style={[styles.fg, styles.center]} accessibilityRole="header">
                Uyarı gönderilemedi
              </Text>
              <Text variant="body" style={[styles.fgSoft, styles.center]}>
                {alert.message}
              </Text>
              {alert.offline ? (
                <Text variant="label" style={[styles.fgSoft, styles.center]}>
                  İnternet gelince arka planda yeniden denenecek.
                </Text>
              ) : null}
            </View>
            <View style={{ gap: spacing.sm }}>
              <FallButton title="Tekrar dene" tone="light" onPress={() => fallStore.getState().retry()} testID="fall-retry" />
              {offline === 'offer_sms' ? <FallButton title="SMS ile gönder" tone="light" onPress={() => void sosStore.getState().sendSms()} testID="fall-sms" /> : null}
              <FallButton title={`${EMERGENCY_NUMBER}'yi ara`} tone="danger" onPress={() => void Linking.openURL(`tel:${EMERGENCY_NUMBER}`)} />
              <FallButton title="Kapat" tone="ghost" onPress={() => fallStore.getState().dismiss()} />
            </View>
          </>
        )}
        <View style={{ height: 1, borderRadius: radius.pill }} />
      </View>
    </Overlay>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  fg: { color: SOS_FG },
  fgSoft: { color: 'rgba(255,255,255,0.86)' },
  center: { textAlign: 'center' },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  ringWrap: { alignSelf: 'center', width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: RING, height: RING, borderRadius: RING / 2, borderWidth: 10 },
  ringFill: { borderColor: '#FFFFFF' },
  btn: { minHeight: 72, alignItems: 'center', justifyContent: 'center', borderWidth: 2, paddingHorizontal: 16 },
  count: { color: '#FFFFFF', fontSize: 96, fontWeight: '800', fontVariant: ['tabular-nums'] },
});
