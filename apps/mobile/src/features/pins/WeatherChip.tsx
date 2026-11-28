/**
 * Faz 14: kompakt hava durumu / gün batımı ikonu (etkinlik kartı, buluşma pini kartı, rota kartı).
 *
 *  - Uyarı yoksa ve gün batımına yakın değilse HİÇ çizilmez (dikkat dağıtmaz).
 *  - Tek satır, 28 pt: "🌧️ 11°" · "🌇 17:38". Dokununca altında kısa özet açılır/kapanır:
 *    "Yağmur bekleniyor · 19:00–21:00 · %80 yağış · 11° → 9°".
 *  - Veri alınamazsa (çevrimdışı / sağlayıcı yok) sessizce gizlenir; son önbellek gösteriliyorsa "son bilinen".
 */
import { formatClock } from '@konum/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { WeatherView } from '../../services/weather/useWeatherSignal';
import { Text, useTheme } from '../../ui';

export function WeatherChip({ view, testID = 'weather-chip' }: { view: WeatherView; testID?: string }) {
  const { colors, radius, spacing } = useTheme();
  const [open, setOpen] = useState(false);
  const w = view.signal?.alert ? view.signal : null;
  const sun = view.sunset;
  if (!w && !sun) return null;
  const parts: string[] = [];
  if (w) parts.push(`${w.emoji} ${Math.round(w.min_c)}°`);
  if (sun) parts.push(`${sun.kind === 'sunset' ? '🌇' : '🌙'} ${formatClock(sun.at)}`);
  const lines: string[] = [];
  if (w) lines.push(`${w.title} · ${w.summary}`);
  if (sun) lines.push(sun.kind === 'sunset' ? `Gün batımı ${formatClock(sun.at)}` : `Gün ${formatClock(sun.at)}'de batıyor, hava kararmış olacak`);
  const a11y = lines.join('. ');
  return (
    <View style={styles.wrap} testID={testID}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={a11y}
        accessibilityState={{ expanded: open }}
        hitSlop={8}
        style={({ pressed }) => [
          styles.chip,
          {
            borderRadius: radius.pill,
            paddingHorizontal: spacing.sm,
            backgroundColor: pressed ? colors.border : colors.surfaceAlt,
            borderColor: w ? colors.warning : colors.border,
          },
        ]}
      >
        <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={1.3} style={{ color: colors.text }}>
          {parts.join('  ·  ')}
        </Text>
      </Pressable>
      {open ? (
        <View style={{ marginTop: spacing.xxs, gap: 2 }} testID={`${testID}-summary`}>
          {lines.map((l) => (
            <Text key={l} variant="caption" color="textSecondary">
              {l}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'flex-start' },
  chip: { minHeight: 28, justifyContent: 'center', borderWidth: 1 },
});
