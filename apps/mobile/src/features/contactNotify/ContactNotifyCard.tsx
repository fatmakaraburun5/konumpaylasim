/**
 * Faz 15: kişi ekranındaki "Bildirimler" kartı (Arkadaşlar > kişi). Üç seçenek:
 *   Normal · Öne çıkar (+ ses: Varsayılan / Çan / Zil / Nabız) · Sessiz kişi (+ 1 sa / 8 sa / Süresiz)
 * Seçim iyimser uygulanır (`contactPrefsStore`), sunucu `contact_pref_set`. İzinler ve paylaşım değişmez; SOS,
 * Güvenli Dönüş ve düşme uyarıları her zaman çalar (kartın altında söylenir).
 */
import {
  CONTACT_NOTIFY_TEXT,
  CONTACT_SOUND_LABEL,
  CONTACT_SOUNDS,
  contactPrefSummary,
  formatClock,
  HOUR,
  type ContactNotifyMode,
  type UserId,
} from '@konum/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useStore } from 'zustand';
import { now as serverNow } from '../../lib/clock';
import { contactPrefsStore, useContactPref } from '../../state/contactPrefsStore';
import { cardShadow, Chip, Text, useTheme } from '../../ui';
import { previewContactSound } from './previewSound';

const MUTE_OPTIONS: { id: string; label: string; ms: number | null }[] = [
  { id: '1h', label: '1 saat', ms: HOUR },
  { id: '8h', label: '8 saat', ms: 8 * HOUR },
  { id: 'inf', label: 'Süresiz', ms: null },
];

export function ContactNotifyCard({ friendId, name }: { friendId: UserId; name: string }) {
  const { colors, radius, spacing } = useTheme();
  const [now] = useState(() => serverNow());
  const pref = useContactPref(friendId, now);
  const busy = useStore(contactPrefsStore, (s) => !!s.busy[friendId]);
  const error = useStore(contactPrefsStore, (s) => s.error);
  const set = (mode: ContactNotifyMode, sound = pref.sound, muteMs: number | null = null) => void contactPrefsStore.getState().set(friendId, mode, sound, muteMs);
  const modes: { id: ContactNotifyMode; label: string; hint: string }[] = [
    { id: 'normal', label: CONTACT_NOTIFY_TEXT.normal, hint: CONTACT_NOTIFY_TEXT.normalHint },
    { id: 'highlight', label: CONTACT_NOTIFY_TEXT.highlight, hint: CONTACT_NOTIFY_TEXT.highlightHint },
    { id: 'muted', label: CONTACT_NOTIFY_TEXT.muted, hint: CONTACT_NOTIFY_TEXT.mutedHint },
  ];
  const active = modes.find((m) => m.id === pref.mode)!;

  return (
    <View style={[cardShadow, { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm }]} testID="contact-notify-card">
      <View style={styles.row}>
        <Text variant="heading" style={styles.flex}>
          {CONTACT_NOTIFY_TEXT.title}
        </Text>
        <Text variant="label" color={pref.mode === 'muted' ? 'textSecondary' : pref.mode === 'highlight' ? 'live' : 'textSecondary'} testID="contact-notify-summary">
          {contactPrefSummary(pref, now, (ms) => formatClock(ms))}
        </Text>
      </View>
      <View style={[styles.wrap, { gap: spacing.xs }]}>
        {modes.map((m) => (
          <Chip
            key={m.id}
            label={m.label}
            selected={pref.mode === m.id}
            disabled={busy}
            onPress={() => set(m.id, pref.sound, null)}
            accessibilityHint={m.hint}
            testID={`contact-notify-${m.id}`}
          />
        ))}
      </View>
      <Text variant="label" color="textSecondary">
        {pref.mode === 'muted' ? `${name}: ${active.hint}` : active.hint}
      </Text>

      {pref.mode === 'highlight' ? (
        <View style={{ gap: spacing.xs }} testID="contact-notify-sounds">
          <Text variant="label">Bildirim sesi</Text>
          <View style={[styles.wrap, { gap: spacing.xs }]}>
            {CONTACT_SOUNDS.map((s) => (
              <Chip
                key={s}
                label={`${pref.sound === s ? '♪ ' : ''}${CONTACT_SOUND_LABEL[s]}`}
                selected={pref.sound === s}
                disabled={busy}
                onPress={() => {
                  previewContactSound(s);
                  if (pref.sound !== s) set('highlight', s);
                }}
                testID={`contact-sound-${s}`}
              />
            ))}
          </View>
        </View>
      ) : null}

      {pref.mode === 'muted' ? (
        <View style={{ gap: spacing.xs }} testID="contact-notify-mute">
          <Text variant="label">Ne kadar süre?</Text>
          <View style={[styles.wrap, { gap: spacing.xs }]}>
            {MUTE_OPTIONS.map((o) => {
              const selected = o.ms === null ? pref.muted_until === null : pref.muted_until !== null && Math.abs(pref.muted_until - pref.updated_at - o.ms) < 60_000;
              return <Chip key={o.id} label={o.label} selected={selected} disabled={busy} onPress={() => set('muted', 'default', o.ms)} testID={`contact-mute-${o.id}`} />;
            })}
          </View>
        </View>
      ) : null}

      <Text variant="caption" color="textSecondary">
        {CONTACT_NOTIFY_TEXT.sosNote}
      </Text>
      {error ? (
        <Text variant="label" color="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  flex: { flex: 1 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
});
