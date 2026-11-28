/**
 * Faz 13: harita üst şeridinde Düşük Pil Tasarruf Modu göstergesi (yalnızca AÇIKKEN). Tek satır, harita
 * yüksekliğini yemez; dokununca "Düşme ve Pil" ayarları açılır.
 */
import { clampThreshold } from '@konum/core';
import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { usePowerSaver } from '../../state/powerSaverStore';
import { cardShadow, Text, useTheme } from '../../ui';

export const POWER_ROUTE = '/safety-power' as const;

export function PowerSaverChip() {
  const { colors, radius, spacing } = useTheme();
  const router = useRouter();
  const st = usePowerSaver((s) => s.state);
  const th = usePowerSaver((s) => s.settings.threshold_pct);
  if (!st.active) return null;
  const pct = st.last_pct === null ? null : Math.round(st.last_pct);
  const why = st.reason === 'manual' ? 'elle açık' : st.reason === 'os' ? 'telefon tasarrufu' : `≤ %${clampThreshold(th)}`;
  return (
    <View style={{ paddingHorizontal: spacing.md, alignItems: 'flex-start' }} pointerEvents="box-none">
      <Pressable
        onPress={() => router.push(POWER_ROUTE)}
        accessibilityRole="button"
        accessibilityLabel={`Pil tasarrufu açık${pct === null ? '' : `, pil yüzde ${pct}`}. Ayarlar için dokun.`}
        testID="power-saver-chip"
        style={({ pressed }) => [
          styles.chip,
          cardShadow,
          { backgroundColor: pressed ? colors.warning : colors.warningSoft, borderColor: colors.warning, borderRadius: radius.pill, paddingHorizontal: spacing.sm },
        ]}
      >
        <Text variant="label" style={{ color: colors.text }} numberOfLines={1}>
          {`🔋 Pil tasarrufu${pct === null ? '' : ` · %${pct}`} · ${why}`}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { minHeight: 32, justifyContent: 'center', borderWidth: 1 },
});
