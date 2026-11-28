/**
 * Faz 14: kesin buluşma kartında hava + gün batımı ve "Burada Buluşalım" toplanma pini.
 *
 *  - Hava: yalnızca AÇIK HAVA mekânı (core `isOutdoorVenue`: Places türü / ad sezgisi) ve konumu bilinen mekânda,
 *    başlangıç ≤ 48 sa (tahmin ufku) içindeyse; pencere başlangıç → +2 sa. Uyarı yoksa ikon yok.
 *  - Gün batımı: açık / kapalı fark etmez (yolculuk ve dönüş için), başlangıç gün batımına yakınsa.
 *  - Toplanma pini: mekân konumunda, kitle = "Katılacağım" diyen üyeler; etkinlik bitince kalkar.
 */
import { formatClock, HOUR, isMeetPin, isOutdoorVenue, PIN_TEXT, venueOf, type EpochMs, type EventDoc, type UserId } from '@konum/core';
import { useRouter } from 'expo-router';
import { useMemo, useRef } from 'react';
import { View } from 'react-native';
import { useWeatherSignal } from '../../services/weather/useWeatherSignal';
import { selectPlaceNotes, useNotesStore } from '../../state/notesStore';
import { Button, useTheme } from '../../ui';
import { PinSheet, type PinSheetHandle } from '../pins/PinSheet';
import { WeatherChip } from '../pins/WeatherChip';

export function EventWeather({ doc, me, now }: { doc: EventDoc; me: UserId; now: EpochMs }) {
  const { spacing } = useTheme();
  const router = useRouter();
  const sheet = useRef<PinSheetHandle>(null);
  const venue = venueOf(doc);
  const loc = venue?.location ?? null;
  const starts = doc.starts_at;
  const outdoor = venue ? isOutdoorVenue({ name: venue.name, address: venue.address }) : false;
  const inHorizon = starts !== null && starts - now <= 48 * HOUR && starts + 2 * HOUR > now;
  const points = useMemo(() => (loc ? [loc] : []), [loc]);
  const view = useWeatherSignal(points, inHorizon && starts !== null ? { from: starts, to: starts + 2 * HOUR } : null, (ms) => formatClock(ms), { weather: outdoor });
  const notes = useNotesStore((s) => s.placeNotes);
  const pin = useMemo(() => selectPlaceNotes({ placeNotes: notes }, now).find((n) => isMeetPin(n) && n.pin.event_id === doc.event_id), [notes, now, doc.event_id]);
  const going = [doc.owner_id, ...doc.invitee_ids.filter((u) => doc.answers[u]?.status === 'going')].filter((u) => u !== me);
  return (
    <View style={{ gap: spacing.xs }} testID="event-weather">
      <WeatherChip view={view} testID="event-weather-chip" />
      {loc && doc.stage === 'final' ? (
        pin ? (
          <Button title={`👋 ${pin.text} · haritada gör`} variant="secondary" onPress={() => router.navigate('/')} testID="event-meet-pin-open" />
        ) : (
          <Button
            title={PIN_TEXT.meetDrop}
            variant="secondary"
            onPress={() =>
              sheet.current?.present({
                kind: 'meet',
                position: { lat: loc.lat, lng: loc.lng, accuracy: null },
                eventId: doc.event_id,
                eventStartsAt: starts,
                eventName: venue?.name ?? doc.title,
                audience: going,
              })
            }
            testID="event-meet-pin"
          />
        )
      ) : null}
      <PinSheet ref={sheet} />
    </View>
  );
}
