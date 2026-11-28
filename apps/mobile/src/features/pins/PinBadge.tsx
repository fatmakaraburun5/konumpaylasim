/**
 * Faz 14: harita pin rozetleri (native ve web aynı görünüm; işaretçi kabı F4Markers).
 *  - "Burada Buluşalım": mor yuvarlak 👋 + altında "Buluşalım" etiketi, seçiliyken dolu.
 *  - "Park Yerim": mavi köşeli P rozeti (🅿️ / 🚉 / 🚲) + üstünde kat/blok kısaltması ("B2 · -2").
 * Ucu (sap) noktadadır: işaretçi çapası alt orta.
 */
import { blockText, levelText, type MapPin } from '@konum/core';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../ui';

export const PIN_COLORS = { meet: '#7C3AED', park: '#2563EB' } as const;

export function pinShortLabel(n: MapPin): string {
  if (n.pin.kind === 'meet') return 'Buluşalım';
  const p = n.pin.park;
  const short = [blockText(p?.block)?.replace(/ Blok$/, ''), levelText(p?.level)?.replace(/\. Kat$| Kat$/, '')].filter(Boolean).join(' · ');
  return short || (p?.mode === 'transit' ? 'Durak' : p?.mode === 'bike' ? 'Bisiklet' : 'Park');
}

export function PinBadge({ note, selected }: { note: MapPin; selected: boolean }) {
  const meet = note.pin.kind === 'meet';
  const c = PIN_COLORS[note.pin.kind];
  return (
    <View style={styles.wrap}>
      <View style={[styles.tag, { backgroundColor: c }]}>
        <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={1} style={styles.tagText}>
          {pinShortLabel(note)}
        </Text>
      </View>
      <View style={[meet ? styles.round : styles.square, { borderColor: c, backgroundColor: selected ? c : '#FFFFFF' }]}>
        <Text variant="label" maxFontSizeMultiplier={1} style={styles.emoji}>
          {note.emoji ?? (meet ? '👋' : '🅿️')}
        </Text>
      </View>
      <View style={[styles.stem, { backgroundColor: c }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', width: 96 },
  round: { width: 38, height: 38, borderRadius: 19, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  square: { width: 36, height: 36, borderRadius: 9, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 18, lineHeight: 22 },
  stem: { width: 3, height: 9, marginTop: -1 },
  tag: { marginBottom: 2, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, maxWidth: 96 },
  tagText: { color: '#FFFFFF', fontWeight: '700', fontSize: 11 },
});
