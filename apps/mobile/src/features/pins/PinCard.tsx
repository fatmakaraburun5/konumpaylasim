/**
 * Faz 14: haritada pine dokununca alt kart (PlaceNoteCard yerine).
 *
 *  Buluşma: 👋 "Burada Buluşalım" · Erim bıraktı · 3 sa kaldı · [🌧️ 9° · 🌇 17:38]
 *           katılımcılar: "Ayşe · 6 dk · 450 m", "Can · geldi", "Sen · 1,2 km"  (cihazda, kuş uçuşu; ağ yok)
 *           [Rotayı göster] [Düzenle] [Kaldır]
 *  Park:    🅿️ "Park Yerim" · "B2 Blok · -2. Kat · Mavi Kolon" · "Aracına 320 m" · [Rotayı göster] [Düzenle] [Kaldır]
 */
import {
  arrivalLabel,
  formatClock,
  formatDistanceTr,
  formatNoteLeft,
  haversineM,
  HOUR,
  meetArrivals,
  parkLabel,
  parkTitle,
  PIN_LIMITS,
  type EpochMs,
  type LatLng,
  type MapPin,
  type UserId,
} from '@konum/core';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useWeatherSignal } from '../../services/weather/useWeatherSignal';
import type { IncomingFriendLocation } from '../../state/incomingStore';
import { Button, cardShadow, Text, useTheme } from '../../ui';
import { audienceText } from '../notes/PlaceNoteCard';
import { PIN_COLORS } from './PinBadge';
import { WeatherChip } from './WeatherChip';

export interface PinCardProps {
  note: MapPin;
  myUid: UserId | null;
  names: Record<UserId, string>;
  now: EpochMs;
  incoming: readonly IncomingFriendLocation[];
  myPosition: LatLng | null;
  /** Etkinliğe bağlı pinde plan saati (hava / gün batımı penceresi). */
  eventStartsAt?: EpochMs | null;
  deleting?: boolean;
  onRoute: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function PinCard({ note, myUid, names, now, incoming, myPosition, eventStartsAt = null, deleting = false, onRoute, onEdit, onDelete, onClose }: PinCardProps) {
  const { colors, radius, spacing } = useTheme();
  const mine = myUid !== null && note.owner_id === myUid;
  const meet = note.pin.kind === 'meet';
  const owner = mine ? 'Sen bıraktın' : `${names[note.owner_id] ?? 'Arkadaşın'} bıraktı`;
  const c = PIN_COLORS[note.pin.kind];

  const arrivals = useMemo(() => {
    if (!meet) return [];
    const members = new Set([note.owner_id, ...note.visible_to]);
    const people = incoming
      .filter((f) => members.has(f.senderId) && f.senderId !== myUid && f.freshness !== 'stale')
      .map((f) => ({ uid: f.senderId, lat: f.location.lat, lng: f.location.lng, speed_mps: f.location.speed_mps ?? null }));
    return meetArrivals(note, people).slice(0, 4);
  }, [meet, note, incoming, myUid]);
  const myDist = myPosition ? Math.round(haversineM(myPosition, note.position)) : null;

  const from = eventStartsAt && eventStartsAt > now - HOUR ? eventStartsAt : now;
  const weather = useWeatherSignal([note.position], { from, to: from + 2 * HOUR }, (ms) => formatClock(ms), { weather: meet });

  const title = meet ? note.text : parkTitle(note.pin.park?.mode ?? 'car');
  const detail = meet ? null : parkLabel(note.pin.park);

  return (
    <View
      style={[cardShadow, { backgroundColor: colors.surface, borderRadius: radius.xl, padding: spacing.md, gap: spacing.sm, borderTopWidth: 4, borderTopColor: c }]}
      accessibilityLabel={meet ? 'Buluşma noktası kartı' : 'Park yeri kartı'}
      testID={meet ? 'meet-pin-card' : 'park-pin-card'}
    >
      <View style={[styles.row, { gap: spacing.sm }]}>
        <View style={[meet ? styles.round : styles.square, { borderColor: c }]}>
          <Text variant="heading" maxFontSizeMultiplier={1}>
            {note.emoji ?? (meet ? '👋' : '🅿️')}
          </Text>
        </View>
        <View style={styles.flex}>
          <Text variant="heading" accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          {detail ? (
            <Text variant="body" numberOfLines={2} testID="park-pin-detail">
              {detail}
            </Text>
          ) : null}
          <Text variant="caption" color="textSecondary" numberOfLines={1}>
            {`${owner} · ${formatNoteLeft(note.expires_at, now)}${note.pin.scope === 'session' ? ' · paylaşım bitince kalkar' : note.pin.scope === 'event' ? ' · etkinlik bitince kalkar' : ''}`}
          </Text>
          {mine ? (
            <Text variant="caption" color="textSecondary" numberOfLines={1}>
              {audienceText(note, names)}
            </Text>
          ) : null}
        </View>
      </View>

      <WeatherChip view={weather} testID="pin-weather" />

      {meet ? (
        <View style={{ gap: 2 }} testID="meet-arrivals">
          {arrivals.map((a) => (
            <Text key={a.uid} variant="label" style={{ color: a.arrived ? colors.live : colors.text }}>
              {arrivalLabel(names[a.uid] ?? 'Arkadaşın', a)}
            </Text>
          ))}
          {myDist !== null ? (
            <Text variant="label" color="textSecondary">
              {myDist <= PIN_LIMITS.arrivedRadiusM ? 'Sen · buradasın' : `Sen · ${formatDistanceTr(myDist)}`}
            </Text>
          ) : null}
        </View>
      ) : myDist !== null ? (
        <Text variant="label" color="textSecondary" testID="park-distance">
          {mine
            ? myDist <= PIN_LIMITS.arrivedRadiusM
              ? 'Park yerindesin'
              : `${note.pin.park?.mode === 'transit' ? 'Durağa' : 'Aracına'} ${formatDistanceTr(myDist)}`
            : myDist <= PIN_LIMITS.arrivedRadiusM
              ? 'Bu noktadasın'
              : `Sana ${formatDistanceTr(myDist)}`}
        </Text>
      ) : null}

      <View style={[styles.row, { gap: spacing.xs }]}>
        <Button title="Rotayı göster" variant="secondary" onPress={onRoute} style={styles.flex} testID="pin-route" />
        {mine ? <Button title="Düzenle" variant="secondary" onPress={onEdit} style={styles.flex} disabled={deleting} testID="pin-edit" /> : null}
        {mine ? <Button title="Kaldır" variant="danger" onPress={onDelete} style={styles.flex} loading={deleting} testID="pin-delete" /> : null}
      </View>
      <Button title="Kapat" variant="ghost" onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  flex: { flex: 1 },
  round: { width: 44, height: 44, borderRadius: 22, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  square: { width: 44, height: 44, borderRadius: 10, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
});
