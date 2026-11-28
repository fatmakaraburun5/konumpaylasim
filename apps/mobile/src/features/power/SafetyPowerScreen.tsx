/**
 * Faz 13: "Düşme ve Pil" ayarları (app/(main)/safety-power.tsx; Gizlilik Merkezi ve harita pil çipi açar).
 *
 *   Düşme algılama: aç / kapat (cihazda), sensör yoksa uyarı, acil kişi yoksa uyarı + seçim yolu.
 *   Düşük Pil Tasarruf Modu: anlık durum (açık/kapalı, neden, pil), otomatik eşik (%10–%30), telefon tasarrufuna uy,
 *   "Şimdi aç / kapat", tasarrufta nelerin kısıldığı listesi.
 */
import { clampThreshold, FALL_TEXT, POWER_SAVER_EFFECTS, POWER_SAVER_LIMITS, powerSaverStatusText } from '@konum/core';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fallStore, useFallStore } from '../../state/fallStore';
import { powerSaverStore, usePowerSaver } from '../../state/powerSaverStore';
import { useSosStore } from '../../state/sosStore';
import { Button, cardShadow, Chip, IconButton, Text, useTheme } from '../../ui';

const THRESHOLDS: number[] = [];
for (let p = POWER_SAVER_LIMITS.minThresholdPct; p <= POWER_SAVER_LIMITS.maxThresholdPct; p += POWER_SAVER_LIMITS.thresholdStepPct) THRESHOLDS.push(p);

export function SafetyPowerScreen() {
  const { colors, radius, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const fallEnabled = useFallStore((s) => s.enabled);
  const fallHydrated = useFallStore((s) => s.hydrated);
  const fallAvailable = useFallStore((s) => s.available);
  const contacts = useSosStore((s) => s.emergencyContacts);
  const contactsLoaded = useSosStore((s) => s.contactsLoaded);
  const settings = usePowerSaver((s) => s.settings);
  const st = usePowerSaver((s) => s.state);
  const hydrated = usePowerSaver((s) => s.hydrated);

  useEffect(() => {
    if (!fallHydrated) void fallStore.getState().hydrate();
    if (!hydrated) void powerSaverStore.getState().hydrate();
  }, [fallHydrated, hydrated]);

  const card = [cardShadow, { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm }];
  const status = powerSaverStatusText(st, settings);
  const noContacts = contactsLoaded && contacts.length === 0;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]} testID="safety-power-screen">
      <View style={[styles.header, { paddingTop: insets.top + spacing.xs, paddingHorizontal: spacing.xs }]}>
        <IconButton icon="chevronLeft" accessibilityLabel="Geri" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <Text variant="title" accessibilityRole="header" style={styles.flex} numberOfLines={1}>
          Düşme ve Pil
        </Text>
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing.md, gap: spacing.md, paddingBottom: insets.bottom + spacing.xl }}>
        <View style={card} testID="fall-settings">
          <View style={[styles.row, { gap: spacing.sm }]}>
            <View style={styles.flex}>
              <Text variant="heading">{FALL_TEXT.settingsTitle}</Text>
            </View>
            <Switch
              value={fallEnabled}
              onValueChange={(v) => void fallStore.getState().setEnabled(v)}
              disabled={fallAvailable === false}
              accessibilityLabel={FALL_TEXT.settingsTitle}
              testID="fall-switch"
            />
          </View>
          <Text variant="body" color="textSecondary">
            {FALL_TEXT.settingsBody}
          </Text>
          {fallAvailable === false ? (
            <Text variant="label" color="warning">
              Bu cihazda hareket sensörü kullanılamıyor.
            </Text>
          ) : null}
          {fallEnabled && noContacts ? (
            <>
              <Text variant="label" color="danger" testID="fall-no-contacts">
                Acil durum kişin yok: düşme algılansa da kimseye haber gidemez.
              </Text>
              <Button title="Acil durum kişisi seç" variant="secondary" onPress={() => router.push('/')} />
            </>
          ) : null}
          <Text variant="caption" color="textSecondary">
            Yanlış alarmları azaltmak için: telefonun elden düşmesi, masaya vurma, oturma ve düşüp hemen kalkma alarm başlatmaz. "İyiyim" dedikten sonra 60 sn yeni alarm çıkmaz.
          </Text>
        </View>

        <View style={card} testID="power-settings">
          <View style={[styles.row, { gap: spacing.sm }]}>
            <View style={[styles.dot, { backgroundColor: st.active ? colors.warning : colors.live }]} />
            <View style={styles.flex}>
              <Text variant="heading" testID="power-status-title">
                {status.title}
              </Text>
              <Text variant="caption" color="textSecondary" testID="power-status-body">
                {status.body}
              </Text>
            </View>
          </View>
          <Button
            title={st.active && st.reason === 'manual' ? 'Tasarrufu kapat' : st.active ? 'Açık (şarja takınca kapanır)' : 'Şimdi aç'}
            variant={st.active ? 'secondary' : 'primary'}
            disabled={st.active && st.reason !== 'manual'}
            onPress={() => void powerSaverStore.getState().manual(!(st.active && st.reason === 'manual'))}
            testID="power-manual"
          />
          <View style={[styles.row, { gap: spacing.sm }]}>
            <Text variant="body" style={styles.flex}>
              Pil azalınca kendiliğinden aç
            </Text>
            <Switch value={settings.auto} onValueChange={(v) => void powerSaverStore.getState().setAuto(v)} accessibilityLabel="Pil azalınca kendiliğinden aç" testID="power-auto" />
          </View>
          <Text variant="label" color="textSecondary">
            Eşik
          </Text>
          <View style={[styles.wrap, { gap: spacing.xs }]}>
            {THRESHOLDS.map((p) => (
              <Chip
                key={p}
                label={`%${p}`}
                selected={clampThreshold(settings.threshold_pct) === p}
                disabled={!settings.auto}
                onPress={() => void powerSaverStore.getState().setThreshold(p)}
                testID={`power-th-${p}`}
              />
            ))}
          </View>
          <Text variant="caption" color="textSecondary">
            {`Pil %${clampThreshold(settings.threshold_pct) + POWER_SAVER_LIMITS.exitHysteresisPct}'e çıkınca ya da şarja takınca kapanır.`}
          </Text>
          <View style={[styles.row, { gap: spacing.sm }]}>
            <Text variant="body" style={styles.flex}>
              Telefonun tasarruf moduna uy
            </Text>
            <Switch value={settings.follow_os} onValueChange={(v) => void powerSaverStore.getState().setFollowOs(v)} accessibilityLabel="Telefonun tasarruf moduna uy" />
          </View>
        </View>

        <View style={card}>
          <Text variant="heading">Tasarruf modunda</Text>
          {POWER_SAVER_EFFECTS.map((t) => (
            <Text key={t} variant="body" color="textSecondary">
              {`• ${t}`}
            </Text>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
  dot: { width: 12, height: 12, borderRadius: 6 },
});
