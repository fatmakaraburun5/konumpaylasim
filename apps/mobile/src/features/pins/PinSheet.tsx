/**
 * Faz 14: "Park Yerim" / "Burada Buluşalım" pini — oluşturma ve düzenleme alt sayfası (NoteSheet deseni).
 *
 *  Park:  [🚗 Araç] [🚉 Toplu taşıma] [🚲 Bisiklet]
 *         Blok  [ B2      ]
 *         Kat   (-3)(-2)(-1)(Zemin)(1)(2)(3)  [ serbest ]
 *         Kolon / renk / kod  (Mavi)(Kırmızı)…  [ serbest ]
 *         İpucu (Giriş kapısı yakını)(Asansör yanı)…  [ serbest ]
 *         Önizleme: "B2 Blok · -2. Kat · Mavi Kolon"
 *  Buluşma: başlık [ Burada Buluşalım ]
 *  Ortak:  Ne zaman kalksın: (Paylaşım bitince)(1 saat)(4 saat)(1 gün)(Etkinlik bitince)
 *          Kimler görsün: (Yalnızca ben) + arkadaş seçici (izin kilitli satırlar Faz 8 deseni)
 *
 * Kitle kuralı core `pinAudienceAllowed` (sunucu aynısını uygular): park → konum görme izni verdiklerin, görünmezken
 * kimse; buluşma → konum görme izni verdiklerin ya da seni buluşmaya çağırmana izin verenler.
 */
import {
  NOTE_DURATIONS,
  NOTE_LIMITS,
  PARK_HINT_CHIPS,
  PARK_LEVEL_CHIPS,
  PARK_SPOT_CHIPS,
  PIN_LIMITS,
  PIN_TEXT,
  parkLabel,
  pinDurationMs,
  sanitizeParkDetail,
  type MapPin,
  type NotePosition,
  type ParkMode,
  type PinKind,
  type PinScope,
  type PlaceNote,
  type UserId,
} from '@konum/core';
import { BottomSheetBackdrop, BottomSheetModal, BottomSheetScrollView, BottomSheetTextInput, type BottomSheetBackdropProps } from '@gorhom/bottom-sheet';
import { useRouter } from 'expo-router';
import { useCallback, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Platform, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { now as serverNow } from '../../lib/clock';
import { useFriends } from '../../state/friendsStore';
import { useIsInvisible } from '../../state/invisibleStore';
import { notesStore } from '../../state/notesStore';
import { usePublishTargets } from '../../state/sharingStore';
import { Button, Chip, MIN_TOUCH, SheetHeader, Text, useTheme } from '../../ui';
import { pickerRowAccess } from '../access/accessModel';
import { useCanFn } from '../access/useAccess';
import { RecipientPicker } from '../share/RecipientPicker';

export interface PinSheetRequest {
  kind: PinKind;
  position: NotePosition;
  note?: MapPin | null;
  /** Etkinlikten bırakılan toplanma pini. */
  eventId?: string | null;
  eventStartsAt?: number | null;
  eventName?: string | null;
  /** Ön seçili kişiler (etkinlikte "Katılacağım" diyenler). */
  audience?: readonly UserId[];
}

export interface PinSheetHandle {
  present: (req: PinSheetRequest) => void;
  dismiss: () => void;
}

const MODES: { id: ParkMode; label: string }[] = [
  { id: 'car', label: '🚗 Araç' },
  { id: 'transit', label: '🚉 Toplu taşıma' },
  { id: 'bike', label: '🚲 Bisiklet' },
];

// Web önizlemesinde BottomSheetTextInput odak kaybında `TextInput.State.currentlyFocusedInput` hatası verir (rn-web).
const SheetInput = Platform.OS === 'web' ? TextInput : BottomSheetTextInput;

const TIMED = NOTE_DURATIONS.filter((d) => d.ms <= 24 * 3_600_000 && d.ms >= 3_600_000);

export function PinSheet({ onSaved, ref }: { onSaved?: (n: PlaceNote) => void; ref?: Ref<PinSheetHandle> }) {
  const { colors, spacing, radius, typography } = useTheme();
  const insets = useSafeAreaInsets();
  const sheet = useRef<BottomSheetModal>(null);
  const router = useRouter();
  const friends = useFriends();
  const can = useCanFn();
  const invisible = useIsInvisible();
  const sharing = usePublishTargets().length > 0;

  const [req, setReq] = useState<PinSheetRequest>({ kind: 'park', position: { lat: 0, lng: 0, accuracy: null } });
  const [mode, setMode] = useState<ParkMode>('car');
  const [block, setBlock] = useState('');
  const [level, setLevel] = useState('');
  const [spot, setSpot] = useState('');
  const [hint, setHint] = useState('');
  const [title, setTitle] = useState('');
  const [scope, setScope] = useState<PinScope>('timed');
  const [timedMs, setTimedMs] = useState(4 * 3_600_000);
  const [audience, setAudience] = useState<ReadonlySet<UserId>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      present: (r) => {
        const n = r.note ?? null;
        const p = n?.pin.park ?? null;
        setReq(r);
        setMode(p?.mode ?? 'car');
        setBlock(p?.block ?? '');
        setLevel(p?.level ?? '');
        setSpot(p?.spot ?? '');
        setHint(p?.hint ?? '');
        setTitle(n && r.kind === 'meet' ? n.text : '');
        setScope(n?.pin.scope ?? (r.eventId ? 'event' : 'timed'));
        setTimedMs(4 * 3_600_000);
        setAudience(new Set(n?.visible_to ?? r.audience ?? []));
        setError(null);
        setBusy(false);
        sheet.current?.present();
      },
      dismiss: () => sheet.current?.dismiss(),
    }),
    [],
  );

  const park = req.kind === 'park';
  const detail = sanitizeParkDetail({ mode, block, level, spot, hint });
  const preview = park ? (parkLabel(detail) ?? 'Yalnızca konum (not yok)') : null;
  const audienceLocked = park && invisible;

  const accessFor = (uid: UserId) => {
    if (park) return pickerRowAccess('note_audience', uid, can);
    return can('location_view', uid, 'given') || can('meetup_invite', uid, 'received') ? null : pickerRowAccess('meetup_invite', uid, can);
  };

  const toggle = (uid: UserId) => {
    if (!audience.has(uid) && audience.size >= NOTE_LIMITS.maxAudience) {
      setError(`En çok ${NOTE_LIMITS.maxAudience} kişi seçebilirsin.`);
      return;
    }
    setAudience((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await notesStore.getState().upsertPlace({
      note_id: req.note?.note_id ?? null,
      emoji: null,
      text: park ? (parkLabel(detail) ?? PIN_TEXT.parkTitle) : title.trim() || PIN_TEXT.meetTitle,
      position: req.position,
      visible_to: audienceLocked ? [] : [...audience],
      duration_ms: pinDurationMs(scope, timedMs, serverNow(), req.eventStartsAt ?? null),
      pin: { kind: req.kind, scope, event_id: park ? null : (req.eventId ?? null), park: park ? detail : null },
    });
    setBusy(false);
    if (!r.ok) {
      setError(r.error.message);
      return;
    }
    sheet.current?.dismiss();
    onSaved?.(r.note);
  };

  const renderBackdrop = useCallback(
    (p: BottomSheetBackdropProps) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} pressBehavior="close" />,
    [],
  );

  const input = (value: string, set: (v: string) => void, placeholder: string, label: string) => (
    <SheetInput
      value={value}
      onChangeText={(v) => set(v.slice(0, PIN_LIMITS.partMaxChars))}
      placeholder={placeholder}
      placeholderTextColor={colors.textSecondary}
      accessibilityLabel={label}
      maxLength={PIN_LIMITS.partMaxChars}
      style={[typography.body, styles.input, { color: colors.text, backgroundColor: colors.surfaceAlt, borderRadius: radius.md, paddingHorizontal: spacing.sm }]}
    />
  );
  const chips = (list: readonly string[], value: string, set: (v: string) => void, label: string) => (
    <View style={[styles.wrap, { gap: spacing.xs }]} accessibilityLabel={label}>
      {list.map((c) => (
        <Chip key={c} label={c} selected={value === c} onPress={() => set(value === c ? '' : c)} />
      ))}
    </View>
  );
  const section = (heading: string, children: React.ReactNode) => (
    <View style={{ paddingHorizontal: spacing.md, gap: spacing.xs }}>
      <Text variant="label" color="textSecondary">
        {heading}
      </Text>
      {children}
    </View>
  );

  const editing = !!req.note;
  const heading = park ? (editing ? 'Park yerini düzenle' : PIN_TEXT.parkDrop) : editing ? 'Buluşma noktasını düzenle' : PIN_TEXT.meetDrop;
  const sub = park
    ? 'Kat, blok ya da kolon rengi ekle; dönüşte aracını kolayca bul. Yeni park yeri eskisinin yerine geçer.'
    : req.eventName
      ? `${req.eventName} için toplanma noktası. Katılanlar buraya mesafe ve varış süresi görür.`
      : 'Seçtiğin arkadaşlar haritada bu noktayı ve buraya kalan süreyi görür.';

  return (
    <BottomSheetModal
      ref={sheet}
      snapPoints={['92%']}
      enableDynamicSizing={false}
      backdropComponent={renderBackdrop}
      backgroundStyle={{ backgroundColor: colors.surface }}
      handleIndicatorStyle={{ backgroundColor: colors.border }}
      keyboardBehavior="interactive"
      android_keyboardInputMode="adjustResize"
    >
      <BottomSheetScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl, gap: spacing.md }} keyboardShouldPersistTaps="handled" testID="pin-sheet">
        <SheetHeader title={heading} subtitle={sub} onClose={() => sheet.current?.dismiss()} />

        {park ? (
          <>
            <View style={[styles.wrap, { paddingHorizontal: spacing.md, gap: spacing.xs }]} accessibilityRole="radiogroup" accessibilityLabel="Nasıl geldin">
              {MODES.map((m) => (
                <Chip key={m.id} label={m.label} selected={mode === m.id} onPress={() => setMode(m.id)} />
              ))}
            </View>
            {section('Blok', input(block, setBlock, 'ör. B2', 'Blok'))}
            {section(
              'Kat',
              <>
                {chips(PARK_LEVEL_CHIPS, level, setLevel, 'Kat seçenekleri')}
                {input(level, setLevel, 'ör. -2 ya da Otopark 3', 'Kat')}
              </>,
            )}
            {section(
              'Kolon / renk / kod',
              <>
                {chips(PARK_SPOT_CHIPS, spot, setSpot, 'Kolon rengi')}
                {input(spot, setSpot, 'ör. Mavi Kolon, P3-114', 'Kolon, renk ya da kod')}
              </>,
            )}
            {section(
              'İpucu',
              <>
                {chips(PARK_HINT_CHIPS, hint, setHint, 'İpucu seçenekleri')}
                {input(hint, setHint, 'ör. Doğu Kapısı Yakını', 'İpucu')}
              </>,
            )}
            <View style={[styles.preview, { marginHorizontal: spacing.md, padding: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surfaceAlt }]} testID="pin-sheet-preview">
              <Text variant="label">{`🅿️ ${preview}`}</Text>
            </View>
          </>
        ) : (
          section('Başlık', input(title, setTitle, PIN_TEXT.meetTitle, 'Buluşma noktası başlığı'))
        )}

        {section(
          'Ne zaman kalksın',
          <View style={[styles.wrap, { gap: spacing.xs }]} accessibilityRole="radiogroup">
            {sharing || scope === 'session' ? <Chip label="Paylaşımım bitince" selected={scope === 'session'} onPress={() => setScope('session')} /> : null}
            {TIMED.map((d) => (
              <Chip key={d.id} label={d.label} selected={scope === 'timed' && timedMs === d.ms} onPress={() => (setScope('timed'), setTimedMs(d.ms))} />
            ))}
            {!park && req.eventId ? <Chip label="Etkinlik bitince" selected={scope === 'event'} onPress={() => setScope('event')} /> : null}
          </View>,
        )}

        <View style={{ gap: spacing.xs }}>
          <Text variant="heading" style={{ paddingHorizontal: spacing.md }}>
            {`Kimler görsün${audience.size > 0 && !audienceLocked ? ` (${audience.size})` : ''}`}
          </Text>
          {audienceLocked ? (
            <Text variant="caption" color="textSecondary" style={{ paddingHorizontal: spacing.md }} testID="pin-sheet-invisible">
              {PIN_TEXT.invisibleParkPrivate}
            </Text>
          ) : (
            <>
              <View style={[styles.wrap, { paddingHorizontal: spacing.md }]}>
                <Chip label="Yalnızca ben" selected={audience.size === 0} onPress={() => setAudience(new Set())} />
              </View>
              <RecipientPicker
                friends={friends}
                selected={audience}
                onToggle={toggle}
                access={accessFor}
                onAddFriend={() => {
                  sheet.current?.dismiss();
                  router.push('/friends');
                }}
              />
            </>
          )}
        </View>

        <View style={{ paddingHorizontal: spacing.md, gap: spacing.xs }}>
          {error ? (
            <Text variant="label" color="danger" accessibilityLiveRegion="assertive">
              {error}
            </Text>
          ) : null}
          <Button title={editing ? 'Kaydet' : park ? 'Park yerini sabitle' : 'Pini bırak'} size="lg" onPress={() => void save()} loading={busy} testID="pin-sheet-save" />
        </View>
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
  input: { minHeight: MIN_TOUCH, flex: 0 },
  preview: {},
});
