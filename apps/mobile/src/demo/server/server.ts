/**
 * Bellek içi demo sunucusu (yalnızca web önizlemesi).
 *
 * Gerçek backend'in (Cloud Functions + Firestore + RTDB kuralları) davranışını, uygulamanın gördüğü
 * sözleşmeler düzeyinde taklit eder:
 *  - callable'lar: user_bootstrap, share_start / extend / stop / revoke, friend_request_send / respond /
 *    cancel, friendship_remove. Girdi core zod şemalarıyla doğrulanır, süreler core `resolveDuration` /
 *    `extendExpiry` ile hesaplanır, kimlikler core `shareId` / `friendshipId` ile üretilir. Her çağrı
 *    150–400 ms gecikir ve `op_id` ile tekilleştirilir.
 *  - dinleyiciler: profil, arkadaşlıklar (bekleyen dahil), giden istekler, giden / gelen paylaşımlar,
 *    canlı gelen kutusu. Değişiklikler commit sonrası eşzamansız iletilir.
 *  - RTDB çok yollu yazma: `database.rules.json`'daki `live_locations` kuralı birebir uygulanır
 *    (gönderen aktif ve süresi dolmamış paylaşımın sahibi mi, zorunlu / izinli alanlar, zaman penceresi,
 *    share_mode ve expires_at ACL ile aynı mı). Bir yol reddedilirse tüm yazma reddedilir.
 *  - süpürücü (1 sn): süresi dolan paylaşımı `expired` ile bitirir ve alıcı kopyasını siler; botları yürütür.
 *
 * Faz 2 (backend `handlers/links.ts`, `linkAcl.ts`, `handlers/maps.ts` ile aynı sözleşme):
 *  - `link_share_create / extend / stop`: token `crypto.getRandomValues` (32 bayt) + core `encodeLinkToken`;
 *    sunucu YALNIZCA `linkTokenHash(token)` saklar, düz token ve URL (core `buildLinkUrl`, `LINK_DOMAIN_DEFAULT`)
 *    yalnızca create yanıtında döner, op kaydına girmez. Yanıtı kaybolan create tekrarında token YENİLENİR.
 *    Durdurma / süre dolumu sırası: kayıt → `link_acl` mezar taşı → `link_live` silme (açık izleyici anında görür).
 *  - `link_live/{hash}`: `database.rules.json` kuralı (yazma: ACL aktif + gönderen + alanlar; okuma: ACL aktif ve
 *    süresi dolmamış, kimlik gerekmez). Kural sonradan reddederse açık dinleyici `permission_denied` alır.
 *  - `route_compute` / `geocode_reverse`: önbellek (core `routeCacheKey` 5 dk, uid kapsamlı; `geocodeCell` 30 gün)
 *    → günlük kota (core `MAPS_DAILY_LIMITS`) → sahte Google (`fakeGoogle.ts`, Google JSON biçimi) → core
 *    `parseRoutesResponse` / `parseReverseGeocodeResponse`. Önbellek isabeti kota yemez. Demo panelinden
 *    "Google yanıt vermesin" açılınca önbellekte olmayan her istek `maps_unavailable` alır.
 *
 * Faz 3 (backend `database.rules.json` + `handlers/battery.ts` ile aynı sözleşme):
 *  - Paketler isteğe bağlı `hb`, `q`, `recorded_at` taşır. `q === 1` (çevrimdışı kuyruk) iken zaman penceresi 24 sa'e
 *    genişler AMA nokta düğümdekinden yeni ve ACL `started_at`'ten eski olmamalıdır.
 *  - `live_trail/{receiver}/{share_id}/{point_id}`: kuyruk noktalarının izi (yalnızca alıcı okur, paylaşım bitince silinir).
 *  - `battery_low_notify`: core `lowBatteryTrigger` oturum başına; alıcıya "Ayşe Yılmaz'ın pili azaldı" push'u (koordinat YOK).
 *  - Botlar: paketlerde matris `hb`'si; Ayşe'nin pili %14'e düşer (push + seyrek güncelleme), Mehmet'in bağlantısı kopar
 *    (demo süreyi atlar: son paket ~1 saat önceye çekilir).
 *
 * Faz 4 (backend `handlers/ping.ts`, `notes.ts`, `sos.ts` + kurallarla aynı anlam):
 *  - `ping_send`: kabul edilmiş arkadaş, çift başına 20 sn soğuma, saatlik tavan → RTDB `ping_inbox/{to}/{id}` + push.
 *  - `place_note_upsert / delete`: Firestore `place_notes` (sahibi + `visible_to` okur), en çok 20 aktif not.
 *  - `emergency_contacts_set`, `sos_send / update / resolve / ack`: Firestore `sos_alerts`; tam konum + adres (önbellek /
 *    sahte Google, kota dışı) + harita bağlantısı + pil + rota; alıcılara yüksek öncelikli push. Aktif SOS varken yeni
 *    gönderim aynı belgeyi günceller. Bot alıcılar birkaç saniye sonra "Gördüm" der (gönderene push).
 *  - Canlı paketlerde isteğe bağlı durum notu (`note` 1..60 + `note_exp`, ikisi birlikte); `link_live`'a not gitmez.
 *  - Demo paneli: Ayşe / Mehmet ping, Ayşe durum notu, park yeri notu, Ayşe SOS + "güvende".
 *
 * Faz 5 (backend `zone_*` / `meetup_*` callable'larıyla aynı anlam; SPEC "Callable'lar"):
 *  - `zone_upsert / delete`: `users/{uid}/zones` (yalnızca sahibi okur), en çok 15 bölge, kural alıcıları kabul edilmiş
 *    arkadaşlar (diğerleri SESSİZCE düşer, alıcısız kural silinir), düzenlemede `created_at` korunur.
 *  - `zone_event_report`: eski olay `stale`, kapalı bölge `disabled`, kural penceresi (`localClock`, bölgenin dilimi)
 *    `outside_window`, aynı bölge + yön 5 dk `cooldown`, günlük 60 `daily_limit`; notify → alıcılara `zone_event` push'u
 *    (koordinat YOK), start_share → yanıtta. Her olay `zone_events`'e loglanır.
 *  - `meetup_suggest`: merkez + yayılım → too_close / too_far → önbellek (10 dk, kota yemez) → günlük kota → "Google yanıt
 *    vermesin" (places_unavailable) → sahte Places (`fakePlaces.ts`) → en yakın K → mod başına sahte Route Matrix →
 *    `rankMeetupCandidates`; boş hücre `fallbackEta` (estimated). `meetup_share / respond / cancel`: `meetups` + push.
 *  - Demo paneli: Ayşe eve vardı (bot kuralı → bana zone_event), Ayşe buluşma noktası önersin (bana meetup → kart).
 *
 * Faz 6 (backend `handlers/user.ts`, `favorites.ts`, `widget.ts` ile aynı anlam; SPEC §1–2):
 *  - Profiller `gender` (bot: Ayşe / Zeynep / Elif kadın, Mehmet / Can erkek) ve çizim avatar taşır (`avatars.ts`;
 *    gerçek kişi fotoğrafı YOK, Can fotoğrafsız → baş harfler). Arkadaş kopyası (`member_profiles`) ad + fotoğraf +
 *    cinsiyet; bekleyen istek kopyası yalnızca ad. Okumada Storage adresleri yerel `blob:` / `data:` adresine çözülür.
 *  - `user_bootstrap`: profil OLUŞTURULURKEN (demo: ilk kez ad verilirken) `gender` zorunlu → `gender_required`;
 *    sonra verilmezse kalır, `null` reddedilir. `avatar_url` + `avatar_thumb_url` üretim biçimli Storage adresi, aynı
 *    sürümün `_160` kardeşi (core `checkAvatarPair`); fotoğraf değişince eski sürümün iki nesnesi silinir.
 *  - `storageUpload / storageDelete`: `storage.rules` (yalnızca sahibi, `AVATAR_FILE_RE`, image/jpeg, boyut sınırları).
 *  - `favorites_set`: kabul edilmiş arkadaş olmayanlar sessizce düşer (core `sanitizeFavorites`); arkadaşlık
 *    kaldırılınca iki tarafın listesinden de çıkar.
 *  - `widget_token_issue / revoke`: token yalnızca yanıtta (op kaydına girmez, her çağrı aynı cihazın eskisini iptal
 *    edip YENİSİNİ verir), sunucu sha256 özetini saklar; günde 20 üretim, en çok 5 aktif cihaz.
 *  - `widget_quick_share` (OTURUMSUZ, yetki = token): token_invalid → token_expired → not_favorite → not_friend →
 *    rate_limited (token başına saatte 6 başarılı çağrı) → core `quickShareExpiry` (started / extended /
 *    already_active). `op_id` token başına tekilleştirilir. Sonra gönderene `resume_tracking` + görünür
 *    `quick_share_started` push'u (koordinat YOK).
 *  - `widget_refresh` (yalnızca veri): bir paylaşımın aktifliği değişince, alıcı göndereni favorilerinde tutuyorsa.
 *  - Demo paneli: token'ın sunucuda süresi dolsun, hız sınırı dolsun, favorileri boşalt / geri yükle.
 *
 * Faz 8 (backend `handlers/access.ts` ve daraltılan Faz 1–6 işleyicileriyle aynı anlam; docs/PHASE8.md §3–§4, §6):
 *  - Arkadaşlık izin DEĞİLDİR: her etkileşim yönlü `permission_grants/{granter}_{grantee}` kaydına dayanır (core
 *    `access.ts`; `areFriends` tek başına hiçbir yetki vermez). Belge geçişleri core'un saf fonksiyonlarıyla
 *    (`withGranted`, `withRevoked`, `withPendingRequest`, `withResponse`, `planPermissionRequest`). Ret anları
 *    belgede BOŞ, sunucuya özel tabloda (`perm_declines`) tutulur; soğumadaki istek sessizce `sent` döner.
 *  - Onay kapısı: güncel `CONSENT_VERSION` onaylanmadan koruyucu olmayan her callable `consent_required` (op tekrarından
 *    ÖNCE; core `consentExemptCall`). `consent_accept` sürüm + özet uyuşmazsa `consent_required`.
 *  - Görünmez mod: `invisible_set(true)` giden paylaşımların anlık görüntüsünü alıp hepsini `stopped_by_sender` ile
 *    bitirir, QR bağlantılarını kapatır; görünmezken RTDB yazıları reddedilir, paylaşım / uzatma / bağlantı / hızlı
 *    paylaşım `invisible_mode`, bölge olayı `suppressed:'invisible'`. Görünür olunca yalnızca seçilenler geri gelir.
 *  - Tohum (`withPhase8`): Ayşe / Mehmet / Zeynep bana `location_view` vermiş (`migration`), Can vermemiş; benim
 *    kimseye iznim yok; acil kişi listeleri `sos_alert`; benim onayım YOK (kapı görünür). Botlar bana yalnızca
 *    `location_view` izni varken paylaşır; isteğime 6 sn sonra yanıt verir (Can izin verir ve 1 saat paylaşır).
 *
 * Faz 7 (backend `handlers/events.ts`, `handlers/privacy.ts` ile aynı anlam; docs/PHASE7.md):
 *  - `event_create … event_cancel`: core `createEventDoc` / `reduceEvent` (saf durum makinesi). Davet yalnızca bana
 *    `meetup_invite` vermiş arkadaşlara (`canInvite`); diğerleri sessizce düşer, SAYISI döner. Etkiler → bildirim kutusu
 *    (`users/{uid}/notices`, 30 gün) + push; hatırlatıcılar `event_reminders` (1 gün önce, gün sabahı 08:00).
 *  - Süpürücü: yanıt süresi / gün sonu / tamamlanma `tick`'i, zamanı gelen hatırlatmalar (2 sa'ten geç kalan `stale`).
 *  - Tek seferde oylama: davetli katılımı, mekanı ve saati TEK yanıtta işaretler; herkes yanıtlayınca ya da süre dolunca
 *    sonuçların tamamı düzenleyene düşer, düzenleyen onaylar (eşitlikte kazananı seçer).
 *  - Botlar üye olduğu etkinlikte birkaç saniye sonra tek yanıt verir (Can "Katılamayacağım" + not; diğerleri katılır, bir
 *    mekan ve saat seçer); seçenekler değişince eksik kalan seçimi tamamlar. Bot sahibi sonuçlar gelince onaylar.
 *  - Eski (aşamalı oylama) biçimindeki etkinlik kayıtları açılışta atılır (`withPhase7`).
 *  - `privacy_settings_set`: `users/{uid}.privacy` (+ RTDB aynası anlamı): pil paylaşımı KAPALIYKEN canlı paketlerde
 *    `battery_pct` / `is_charging` reddedilir ve `battery_low_notify` `suppressed` döner. Botlar pil paylaşır.
 *  - `movement_report`: etkin paylaşımlarımın alıcılarına (tercihi açık olanlara) "yola çıktı"; 30 dk soğuma.
 *  - Tohum (`withPhase7`): Ayşe / Mehmet / Zeynep bana `meetup_invite` vermiş (etkinliğe davet edilebilirler), Can vermemiş.
 *
 * Durum tarayıcıda `localStorage`'a yazılır (erişilemezse yalnızca bellekte kalır). Sunucu saati = cihaz saati.
 */
import {
  EmergencyContactsSetRequestSchema,
  geohashEncode,
  isSosActive,
  NOTE_LIMITS,
  PING_LIMITS,
  pingHourBucket,
  pingPushText,
  PingSendRequestSchema,
  PlaceNoteDeleteRequestSchema,
  PlaceNoteUpsertRequestSchema,
  sanitizeNoteText,
  SOS_LIMITS,
  SOS_MESSAGE,
  sosAckPushText,
  SosAckRequestSchema,
  sosHourBucket,
  sosMapsUrl,
  sosPushText,
  sosResolvedPushText,
  SosResolveRequestSchema,
  SosSendRequestSchema,
  SosUpdateRequestSchema,
  statusNoteExtras,
  PACKET_NOTE_MAX_CHARS,
  type PingKind,
  type PingSendResponse,
  type PlaceNote,
  type PlaceNoteDeleteResponse,
  type PlaceNoteUpsertResponse,
  type SosAlert,
  type SosAlertResponse,
  type SosLocation,
  type SosRoute,
  type SosSendResponse,
  type StatusNote,
  BatteryLowNotifyRequestSchema,
  buildPackets,
  canExtend,
  lowBatteryPushText,
  lowBatteryTrigger,
  PACKET_LIMITS,
  selectTrackingPlan,
  TRAIL_FIELDS,
  type BatteryLowNotifyResponse,
  type LowBatteryState,
  type MotionState,
  type PacketExtras,
  type PushData,
  DAY,
  DurationError,
  encodeLinkToken,
  extendExpiry,
  formatInviteCode,
  geocodeCell,
  geocodeQueryPoint,
  GeocodeReverseRequestSchema,
  GEOCODE_POLICY,
  isLinkTokenHash,
  LINK_DOMAIN_DEFAULT,
  LINK_LIMITS,
  LINK_LIVE_FIELDS,
  LINK_TOKEN_BYTES,
  LinkShareCreateRequestSchema,
  LinkShareExtendRequestSchema,
  LinkShareStopRequestSchema,
  linkTokenHash,
  MAPS_DAILY_LIMITS,
  parseReverseGeocodeResponse,
  parseRoutesResponse,
  quotaDay,
  buildLinkUrl,
  routeCacheKey,
  RouteComputeRequestSchema,
  routesRequestBody,
  ROUTE_POLICY,
  FriendRequestRespondSchema,
  FriendRequestSendSchema,
  friendshipId,
  HOUR,
  maskPhone,
  MINUTE,
  normalizeInviteCode,
  offsetFnForTimeZone,
  resolveDuration,
  SECOND,
  SERVER_TIMESTAMP,
  ShareExtendRequestSchema,
  ShareRevokeRequestSchema,
  shareId,
  ShareStartRequestSchema,
  ShareStopRequestSchema,
  sortedPair,
  toFanoutUpdate,
  uuidV4,
  type DurationChoice,
  type EpochMs,
  type ErrorCode,
  type Friendship,
  type LatLng,
  type LinkEndReason,
  type LinkShareCreateResponse,
  type LinkShareUpdateResponse,
  type LinkShareView,
  type MapsQuotaKind,
  type OutgoingShareView,
  type ShareEndReason,
  type ShareMode,
  type UserId,
  type UserProfile,
} from '@konum/core';
import {
  fallbackEta,
  isMeetupActive,
  localClock,
  matchZoneRules,
  MEETUP_LIMITS,
  meetupCacheKey,
  meetupCenter,
  MeetupCancelRequestSchema,
  meetupPushText,
  MeetupRespondRequestSchema,
  meetupResponsePushText,
  meetupScore,
  MeetupShareRequestSchema,
  meetupSpreadM,
  MeetupSuggestRequestSchema,
  nearestCandidates,
  parsePlacesNearbyResponse,
  parseRouteMatrixResponse,
  placesNearbyRequestBody,
  rankMeetupCandidates,
  routeMatrixRequestBody,
  searchRadiusM,
  ZONE_EVENT_LOG_TTL_MS,
  ZONE_LIMITS,
  ZoneDeleteRequestSchema,
  ZoneEventReportRequestSchema,
  zoneEventPushText,
  ZoneUpsertRequestSchema,
  type Meetup,
  type MeetupCategory,
  type MeetupEta,
  type MeetupParticipant,
  type MeetupResponse,
  type MeetupSuggestion,
  type MeetupSuggestResponse,
  type TravelMode,
  type Zone,
  type ZoneDeleteResponse,
  type ZoneEventLog,
  type ZoneEventReportResponse,
  type ZoneRule,
  type ZoneTrigger,
  type ZoneUpsertResponse,
} from '@konum/core';
import {
  avatarObjectPathFromUrl,
  avatarObjectPaths,
  checkAvatarPair,
  FavoritesSetRequestSchema,
  generateWidgetToken,
  isGender,
  parseAvatarObjectPath,
  ProfileFieldsF6Schema,
  QUICK_SHARE_LIMITS,
  quickShareExpiry,
  quickSharePushText,
  resolveProfileGender,
  sanitizeFavorites,
  WIDGET_QUICK_SHARE_ENDPOINT,
  WidgetQuickShareRequestSchema,
  WidgetTokenIssueRequestSchema,
  widgetTokenHash,
  WidgetTokenRevokeRequestSchema,
  type FavoritesSetResponse,
  type Gender,
  type PublicProfile,
  type WidgetQuickShareResponse,
  type WidgetTokenIssueResponse,
  type WidgetTokenRevokeResponse,
} from '@konum/core';
import {
  canInvite,
  canPing,
  canRequestPermission,
  canSendSos,
  canShareLocation,
  canZoneNotify,
  CONSENT_VERSION,
  ConsentAcceptRequestSchema,
  consentExemptCall,
  withConsentHistory,
  consentRequired,
  ConsentWithdrawSchema,
  emptyGrantDoc,
  grantedScopes,
  grantId,
  hasGrant,
  INVISIBLE_SNAPSHOT_MAX,
  InvisibleSetRequestSchema,
  isCurrentConsent,
  isInvisible,
  meetupEtaAllowed,
  noteAudienceAllowed,
  haversineM,
  pinAudienceAllowed,
  pinEmoji,
  pinNoteText,
  replacedPins,
  sanitizeParkDetail,
  type PinMeta,
  pendingScopes,
  liveRequestScopes,
  PERMISSION_REQUESTS_PER_DAY,
  permissionGrantedText,
  permissionRequestText,
  PermissionRequestRespondSchema,
  PermissionRequestSendSchema,
  PermissionSetSchema,
  pingLocationAllowed,
  planInvisibleOn,
  planInvisibleRestore,
  planPermissionRequest,
  REVOKE_EFFECTS,
  withGranted,
  withPendingRequest,
  withResponse,
  withRevoked,
  type AccessScope,
  type ConsentAcceptResponse,
  type ConsentRecord,
  type ConsentWithdrawResponse,
  type GrantVia,
  type InvisibleSetResponse,
  type InvisibleState,
  type PairAccessInput,
  type PermissionGrantDoc,
  type PermissionRequestRespondResponse,
  type PermissionRequestSendResponse,
  type PermissionSetResponse,
  type ProfileConsent,
  type RequestableScope,
} from '@konum/core';
import {
  effectiveRequestStatus as lrEffectiveStatus,
  LOCATION_REQUEST_LIMITS,
  LocationRequestCancelSchema,
  LocationRequestRespondSchema,
  LocationRequestSendSchema,
  locationRequestAnsweredText,
  locationRequestPushText,
  requestId as locationRequestId,
  type LocationRequestCancelResponse,
  type LocationRequestRespondResponse,
  type LocationRequestSendResponse,
  type LocationRequestStatus,
} from '@konum/core';
import {
  addDaysToDate,
  createEventDoc,
  EVENT_LIMITS,
  EVENT_REMINDER_KINDS,
  EVENT_REMINDER_MAX_LATENESS_MS,
  EventCancelRequestSchema,
  eventCancelledPushText,
  EventCreateRequestSchema,
  EventFinalizeRequestSchema,
  EventInviteAddRequestSchema,
  EventOptionsSetRequestSchema,
  eventInvitePushText,
  eventNextActionAt,
  eventReminderId,
  eventReminderPlan,
  eventReminderPushText,
  eventReminderRecipients,
  EventRespondRequestSchema,
  eventRsvpPushText,
  eventStagePushText,
  eventTally,
  EventUpdateRequestSchema,
  goingInvitees,
  isActiveEventStage,
  isAnswerComplete,
  localDateOf,
  MOVEMENT_LIMITS,
  movementPushText,
  MovementReportRequestSchema,
  NOTICE_LIST_LIMIT,
  NOTICE_RETENTION_MS,
  parseEventDoc,
  parsePrivacy,
  PrivacySettingsSetRequestSchema,
  reduceEvent,
  timeCandidates,
  type EventAction,
  type EventCtx,
  type EventDoc,
  type EventEffect,
  type EventNotice,
  type EventNoticeType,
  type EventReminderKind,
  type EventResponse,
  type EventResult,
  type EventVenueInput,
  type MovementReportResponse,
  type PrivacySettings,
  type PrivacySettingsResponse,
} from '@konum/core';
import {
  approachMarkId,
  approachPushText,
  APPROACH_LIMITS,
  ApproachReportRequestSchema,
  bytesToBase64,
  canViewProof,
  createSafeReturnDoc,
  DEST_STATES,
  destinationKey,
  isFreshCapture,
  PACKET_F9_LIMITS,
  PATHS,
  PROOF_ID_RE,
  PROOF_LIMITS,
  ProofCreateRequestSchema,
  ProofDeleteRequestSchema,
  proofExpiresAt,
  ProofGetRequestSchema,
  reduceSafeReturn,
  SAFE_RETURN_LIMITS,
  safeReturnAlarmMessage,
  SafeReturnCheckInRequestSchema,
  safeReturnDuePushText,
  safeReturnEndedPushText,
  SafeReturnIdRequestSchema,
  SafeReturnStartRequestSchema,
  safeReturnStartedPushText,
  SafeReturnUpdateRequestSchema,
  sanitizeDestName,
  sanitizeProofCaption,
  toProofView,
  validateProofJpeg,
  type ApproachReportResponse,
  type ApproachReportStatus,
  type DestState,
  type PhotoProofDoc,
  type ProofCreateResponse,
  type ProofDeleteResponse,
  type ProofEndReason,
  type ProofGetResponse,
  type SafeReturnAction,
  type SafeReturnDoc,
  type SafeReturnFix,
  type SafeReturnResponse,
  type SafeReturnStatus,
  type SosSafeReturnInfo,
} from '@konum/core';
import {
  type ChallengeResponse,
  type DeviceActivatedResponse,
  DeviceHeartbeatRequestSchema,
  type DeviceHeartbeatResponse,
  DeviceRegisterRequestSchema,
  type DeviceRegisterResponse,
  DeviceRevokeRequestSchema,
  type DeviceRevokeResponse,
  DeviceSecondFactorSendRequestSchema,
  DeviceSecondFactorVerifyRequestSchema,
  DEVICE_GATE_EXEMPT,
  EMPTY_RECOVERY,
  type MigrationManifestResponse,
  RecoveryChannelStartRequestSchema,
  RecoveryChannelVerifyRequestSchema,
  type RecoveryResponse,
  SECURITY_LIMITS,
  challengeView,
  checkOtp,
  cleanDeviceModel,
  deviceView,
  formatOtp,
  isGmail,
  localDateTimeToEpoch,
  maskEmail,
  migrationDigest,
  migrationKeys,
  needsSecondFactor,
  normalizeEmail,
  orderedDigest,
  revokedDeviceKey,
  type ChallengeRecord,
  type DeviceSessionDoc,
  type RecoverySummary,
  type VerificationChannel,
  type VerificationPurpose,
} from '@konum/core';
import {
  ContactPrefSetRequestSchema,
  contactDelivery,
  nextContactPref,
  parseContactPrefs,
  pushSenderOf,
  type ContactNotifyPref,
  type ContactPrefSetResponse,
} from '@konum/core';
import { z } from 'zod';
import { botAvatarUrls, DEMO_STORAGE_BUCKET, DEMO_STORAGE_HOST, DemoAvatarStore, DemoStorageError, uriToDataUrl } from './avatars';
import { fakeComputeRoutes, fakeReverseGeocode } from './fakeGoogle';
import { fakePlacesNearby, fakeRouteMatrix } from './fakePlaces';
import { demoCurrentDsid, demoCurrentUid } from '../web/session';
import { safeStorage } from './storage';
import { DEMO_PROOF_FALLBACK } from './proofFallback';
import { DemoProofObjects } from './proofObjects';
import {
  AYSE_PATH,
  DEMO_ME,
  DEMO_ME_FAVORITES,
  DEMO_ME_INVITE,
  DEMO_ME_NAME,
  EXTRA_SPOTS,
  jitter,
  MEHMET_SPOT,
  NAME_POOL,
  NAME_POOL_GENDER,
  PEOPLE,
  pointAlong,
  ZEYNEP_SPOT,
} from './world';

export const DEMO_STORAGE_KEY = 'konum.demo.server.v1';
const DB_VERSION = 3;

// --- kayıt şekilleri -------------------------------------------------------------------------

interface UserRec {
  uid: UserId;
  display_name: string;
  invite_code: string;
  created_at: EpochMs;
  time_zone: string;
  // --- Faz 6 (eski kayıtlarda yok: `withPhase6` tamamlar) ---
  /** `null` yalnızca Faz 6 öncesi (eski) hesap ya da henüz adı verilmemiş demo hesabı. */
  gender: Gender | null;
  /** Üretim biçimli Storage adresleri (okumada yerel adrese çözülür). */
  avatar_url: string | null;
  avatar_thumb_url: string | null;
  avatar_version: number | null;
  /** Sıralı favoriler (yalnızca sahibi okur). */
  favorite_ids: UserId[];
  // --- Faz 8 (eski kayıtlarda yok: `withPhase8` tamamlar) ---
  invisible: InvisibleState | null;
  consent: ProfileConsent | null;
  /** Görünmez moddan son çıkış anı (backend `users.visible_since`; bu andan önceki bölge olayı düşer). */
  visible_since?: EpochMs | null;
  // --- Faz 7 (eski kayıtlarda yok: `withPhase7` tamamlar) ---
  /** `users/{uid}.privacy` (+ RTDB aynası `privacy/{uid}`); `null` = hiç ayarlanmadı (varsayılan: pil KAPALI). */
  privacy?: PrivacySettings | null;
  /** Faz 15: kişi bazlı bildirim tercihleri (yalnızca `contact_pref_set`). */
  contact_prefs?: Record<UserId, ContactNotifyPref>;
}

/** Firestore `widget_tokens/{sha256(token)}` (istemciye tamamen kapalı; düz token SAKLANMAZ). */
interface WidgetTokenRec {
  uid: UserId;
  device_id: string;
  created_at: EpochMs;
  expires_at: EpochMs;
  last_used_at: EpochMs | null;
  uses: { window_start: EpochMs; count: number };
  revoked: boolean;
  revoked_at: EpochMs | null;
}

interface FriendshipRec extends Friendship {
  target_id: UserId;
  accepted_at: EpochMs | null;
}

interface OutgoingRec {
  id: string;
  via: 'invite_code' | 'phone';
  label: string;
  created_at: EpochMs;
  expires_at: EpochMs;
  friendship_id: string | null;
  /** Demo: hedef bu anda isteği kendiliğinden kabul eder. */
  auto_accept_at: EpochMs | null;
}

interface ShareRec {
  share_id: string;
  session_id: string;
  audience: 'friend';
  sender_id: UserId;
  receiver_id: UserId;
  status: 'active' | 'ended';
  share_mode: ShareMode;
  started_at: EpochMs;
  expires_at: EpochMs | null;
  ended_at: EpochMs | null;
  end_reason: ShareEndReason | null;
  version: number;
  extended_count: number;
  in_response_to: string | null;
  updated_at: EpochMs;
}

/** RTDB `share_acl/{id}`: aktif kayıt ya da `{status:'ended', version, ended_at}` mezar taşı. */
interface AclRec {
  status: 'active' | 'ended';
  version: number;
  sender_id?: UserId;
  receiver_id?: UserId;
  share_mode?: ShareMode;
  expires_at?: EpochMs;
  /** Faz 3: aktif aynada paylaşımın başlangıcı (kuyruk noktası bundan eski olamaz). */
  started_at?: EpochMs;
  ended_at?: EpochMs;
}

/** Firestore `link_shares/{link_id}` (core `LinkShare`; düz token YOK, yalnızca özet). */
interface LinkRec {
  link_id: string;
  session_id: string;
  audience: 'link';
  sender_id: UserId;
  token_hash: string;
  status: 'active' | 'ended';
  share_mode: ShareMode;
  started_at: EpochMs;
  expires_at: EpochMs | null;
  ended_at: EpochMs | null;
  end_reason: LinkEndReason | null;
  version: number;
  extended_count: number;
  updated_at: EpochMs;
}

/** RTDB `link_acl/{token_hash}`: aktif kayıt ya da mezar taşı (backend `StoredLinkAcl`). İstemciye kapalı. */
interface LinkAclRec {
  status: 'active' | 'ended';
  version: number;
  sender_id?: UserId;
  link_id?: string;
  share_mode?: ShareMode;
  expires_at?: EpochMs;
  /** Faz 3 (bkz. AclRec). */
  started_at?: EpochMs;
  ended_at?: EpochMs;
  end_reason?: LinkEndReason;
}

/** Firestore `route_cache/{routeCacheKey(..., uid)}` (yalnızca sunucu). */
interface RouteCacheRec {
  uid: UserId;
  distance_m: number;
  duration_s: number;
  polyline: string;
  computed_at: EpochMs;
  expire_at: EpochMs;
}

/** Firestore `geocode_cache/{geohash7}` (kullanıcılar arası paylaşılır: Google'a hücre merkezi sorulur). */
interface GeocodeCacheRec {
  label: string | null;
  created_at: EpochMs;
  expire_at: EpochMs;
}

/** `maps_quota/{uid}_{gün}`: Google'a giden çağrılar (kota) + demo paneli için önbellek isabetleri. */
interface MapsQuotaRec {
  route: number;
  geocode: number;
  route_hits: number;
  geocode_hits: number;
  /** Faz 5: buluşma noktası sorguları (Places + matris) ve önbellek isabetleri. */
  meetup?: number;
  meetup_hits?: number;
}

/** Faz 5: `zone_events` kaydı (+ demo kimliği). */
interface ZoneEventRec extends ZoneEventLog {
  id: string;
  purge_at: EpochMs;
}

type BotKind = 'walker' | 'heartbeat' | 'stale' | 'idle';

/** Faz 3: düşük pil tetikleyicisi oturum başına (backend `battery_alerts/{uid}_{session_id}`). */
interface BatteryAlertRec {
  uid: UserId;
  session_id: string;
  state: LowBatteryState;
  /** 24 sa içindeki bildirim anları (oturum başına ≤ 6). */
  sent: EpochMs[];
}

/** Demo paneli: en son giden düşük pil bildirimi (benim pilim azaldığında alıcılarıma). */
export interface DemoBatteryNotice {
  at: EpochMs;
  pct: number;
  receivers: string[];
  title: string;
  body: string;
}

/** FCM benzeri demo push'u (yalnızca uygulama açıkken dinleyiciye gider). */
export interface DemoPushMessage {
  notification?: { title: string; body: string };
  data: Record<string, string>;
}

interface BotRec {
  uid: UserId;
  kind: BotKind;
  battery: number;
  charging: boolean;
  /** Yürüyüşün başladığı an (konum = yol üzerinde geçen süre × hız). */
  walk_origin: EpochMs;
  /** Bir sonraki paket anı. */
  next_at: EpochMs;
  spot: LatLng;
  /** Faz 3: bağlantısı koptu (paket göndermiyor; "Mehmet'in bağlantısı kopsun"). */
  offline?: boolean;
}

interface Db {
  v: number;
  seeded_at: EpochMs;
  users: Record<UserId, UserRec>;
  invites: Record<string, UserId>;
  friendships: Record<string, FriendshipRec>;
  outgoing: Record<UserId, Record<string, OutgoingRec>>;
  shares: Record<string, ShareRec>;
  acl: Record<string, AclRec>;
  /** RTDB `live_locations/{receiver}/{share_id}` (server_ts çözülmüş). */
  live: Record<UserId, Record<string, Record<string, unknown>>>;
  ops: Record<string, { at: EpochMs; response: unknown }>;
  bots: Record<UserId, BotRec>;
  name_seq: number;
  // --- Faz 2 (eski kayıtlarda yok: `withPhase2` tamamlar) ---
  links: Record<string, LinkRec>;
  link_acl: Record<string, LinkAclRec>;
  /** RTDB `link_live/{token_hash}` (server_ts çözülmüş). */
  link_live: Record<string, Record<string, unknown>>;
  route_cache: Record<string, RouteCacheRec>;
  geocode_cache: Record<string, GeocodeCacheRec>;
  maps_quota: Record<string, MapsQuotaRec>;
  /** Demo paneli: "Google yanıt vermesin" (anahtar yok / Google hatası benzetimi). */
  maps_down: boolean;
  // --- Faz 3 (eski kayıtlarda yok: `withPhase3` tamamlar) ---
  phase3: boolean;
  /** RTDB `live_trail/{receiver}/{share_id}/{point_id}` (server_ts çözülmüş). */
  trail: Record<UserId, Record<string, Record<string, Record<string, unknown>>>>;
  battery_alerts: Record<string, BatteryAlertRec>;
  battery_notice: DemoBatteryNotice | null;
  // --- Faz 4 (eski kayıtlarda yok: `withPhase4` tamamlar) ---
  phase4: boolean;
  /** RTDB `ping_inbox/{to}/{ping_id}` (null alanlar yazılmaz). */
  ping_inbox: Record<UserId, Record<string, Record<string, unknown>>>;
  /** Çift başına son ping (`{from}_{to}`) ve saatlik sayaç (`{uid}_{saat}`). */
  ping_pair: Record<string, EpochMs>;
  ping_hour: Record<string, number>;
  /** Firestore `place_notes/{note_id}`. */
  place_notes: Record<string, PlaceNote>;
  /** Firestore `sos_alerts/{sos_id}` + saatlik sayaç. */
  sos: Record<string, SosAlert>;
  sos_hour: Record<string, number>;
  /** Demo: bot alıcının otomatik "Gördüm" anı (`{sos_id}|{uid}` → an). */
  sos_auto_ack: Record<string, EpochMs>;
  /** `users/{uid}.emergency_contacts`. */
  emergency: Record<UserId, UserId[]>;
  /** Bot durum notları (bot paketlerine eklenir). */
  bot_notes: Record<UserId, StatusNote>;
  // --- Faz 5 (eski kayıtlarda yok: `withPhase5` tamamlar) ---
  /** Firestore `users/{uid}/zones/{zone_id}`. */
  zones: Record<UserId, Record<string, Zone>>;
  /** Firestore `users/{uid}/zone_events` (en yeni önde). */
  zone_events: Record<UserId, ZoneEventRec[]>;
  /** `zone_cooldowns/{uid}_{zone_id}_{transition}` → son bildirim anı; günlük sayaç `{uid}_{gün}`. */
  zone_cooldowns: Record<string, EpochMs>;
  zone_daily: Record<string, number>;
  /** Firestore `meetups/{meetup_id}` ve `meetup_cache/{key}`. */
  meetups: Record<string, Meetup>;
  meetup_cache: Record<string, { response: MeetupSuggestResponse; expire_at: EpochMs }>;
  /** Demo: bot alıcının otomatik "Geliyorum" anı (`{meetup_id}|{uid}` → an). */
  meetup_auto: Record<string, EpochMs>;
  // --- Faz 6 (eski kayıtlarda yok: `withPhase6` tamamlar) ---
  phase6: boolean;
  /** Firestore `widget_tokens/{sha256Hex(token)}`. */
  widget_tokens: Record<string, WidgetTokenRec>;
  /** Günlük token üretim sayacı `{uid}_{gün}` (backend `rate_limits/..._widget_token`). */
  widget_issue: Record<string, number>;
  /** `widget_quick_share` op kaydı `{token_hash}:{op_id}` (token başına tekilleştirme). */
  widget_ops: Record<string, { at: EpochMs; response: WidgetQuickShareResponse }>;
  // --- Faz 8 (eski kayıtlarda yok: `withPhase8` tamamlar) ---
  phase8: boolean;
  /** Firestore `permission_grants/{granter}_{grantee}` (`declined_at` her zaman boş yazılır). */
  grants: Record<string, PermissionGrantDoc>;
  /** Sunucuya özel ret anları (`permission_declines/{granter}_{grantee}`): isteyene sızmaz. */
  perm_declines: Record<string, PermissionGrantDoc['declined_at']>;
  /** Günlük izin isteği sayacı `{uid}_{gün}`. */
  perm_day: Record<string, number>;
  /** Demo: bot granter'ın isteğime otomatik yanıt anı (`{granter}_{grantee}` → an). */
  perm_auto: Record<string, EpochMs>;
  /** `users/{uid}/consents/{version}`. */
  consents: Record<UserId, Record<string, ConsentRecord>>;
  // --- Konum İste (eski kayıtlarda yok: `withPhase8` tamamlar) ---
  /** Firestore `location_requests/{requester}_{target}`. */
  loc_requests: Record<string, LocReqRec>;
  /** Günlük konum isteği sayacı `{uid}_{gün}`. */
  loc_req_day: Record<string, number>;
  /** Demo: bot hedefin isteğime otomatik yanıt anı (istek kimliği → an). */
  loc_req_auto: Record<string, EpochMs>;
  // --- Faz 7 (eski kayıtlarda yok: `withPhase7` tamamlar) ---
  phase7: boolean;
  /** Firestore `events/{event_id}`. */
  events: Record<string, EventDoc>;
  /** `event_reminders/{event_id}_{kind}` (istemciye kapalı). */
  event_reminders: Record<string, EventReminderRec>;
  /** `users/{uid}/notices` (en yeni önde, 30 gün). */
  notices: Record<UserId, EventNotice[]>;
  /** Saatlik / günlük etkinlik sayaçları `{uid}_{tür}_{pencere}`. */
  event_rate: Record<string, number>;
  /** Demo: bot üyenin bir sonraki etkinlik adımı (`{event_id}|{uid}` → an). */
  event_auto: Record<string, EpochMs>;
  /** `movement_cooldowns/{uid}` → son "yola çıktı" bildirimi anı. */
  movement_cooldown: Record<UserId, EpochMs>;
  /** Demo paneli: en son "yola çıktı" raporum. */
  movement_last: { at: EpochMs; status: MovementReportResponse['status']; notified: number } | null;
  // --- Faz 9 (eski kayıtlarda yok: `withPhase9` tamamlar) ---
  phase9: boolean;
  /** Firestore `photo_proofs/{proof_id}` (istemciye kapalı). Bayt sahte Storage'da (`proofObjects.ts`). */
  proofs: Record<string, ProofRec>;
  /** Faz 9 hız sınırı sayaçları `{uid}|{tür}|{pencere başlangıcı}` (proof_create, proof_get, approach_report, safe_return_start). */
  f9_rate: Record<string, number>;
  /** Firestore `approach_marks/{uid}_{session}_{dest_key}` (tek sefer kaydı, 48 sa). */
  approach_marks: Record<string, ApproachMarkRec>;
  /** Firestore `safe_returns/{id}` (yalnızca sahibi okur). */
  safe_returns: Record<string, SafeReturnRec>;
  /** Bot hedef durumu (bot paketlerine `dest_*` olarak eklenir). */
  bot_dest: Record<UserId, { name: string; state: DestState; eta: number | null }>;
  /** Demo paneli: en son "Neredeyse vardım" raporum. */
  approach_last: { at: EpochMs; status: ApproachReportStatus; notified: number; dest_name: string } | null;
  /** Demo paneli: simüle Mesajlar ekranında hazırlanan SMS'ler (en yeni önde, en çok 10). */
  sms_log: DemoSmsLogEntry[];
  // --- Faz 10 (eski kayıtlarda yok: `withPhase10` tamamlar) ---
  phase10: boolean;
  /** Firestore `device_sessions/{dsid}`. */
  devices: Record<string, DeviceSessionDoc>;
  /** Firestore `revoked_devices/{uid}_{dsid|legacy}` (+ RTDB aynası). */
  revoked_devices: Record<string, { reason: string; at: EpochMs }>;
  /** `recovery_channels/{uid}` (düz e-posta / telefon yalnızca sunucuda). */
  recovery: Record<UserId, DemoRecoveryRec>;
  /** `verification_challenges/{id}`. */
  challenges: Record<string, ChallengeRecord>;
  f10_rate: Record<string, number>;
  /** Demo paneli: "gönderilen" son kodlar (gerçekte SMS / e-postada). */
  f10_outbox: { at: EpochMs; channel: VerificationChannel; to_masked: string; code: string; purpose: VerificationPurpose }[];
  /** Simüle eski telefon (konum yayınlayan diğer cihaz). */
  old_device: DemoOldDevice | null;
}

interface DemoRecoveryRec {
  email: string | null;
  email_verified_at: EpochMs | null;
  phone_e164: string | null;
  sms_verified_at: EpochMs | null;
  updated_at: EpochMs;
}

interface DemoOldDevice {
  dsid: string;
  model: string;
  writes_ok: number;
  last_write_at: EpochMs;
  denied: number;
  revoked_at: EpochMs | null;
  /** Sessiz `session_revoked` push'unun eski telefona ulaştığı an (arka plan görevi durur). */
  push_at: EpochMs | null;
  stopped_at: EpochMs | null;
  new_signin_push_at: EpochMs | null;
}

/** Faz 10: demo hesabının giriş numarası (sunucu tarafı; gerçekte Firebase Auth). */
const DEMO_PHONE = '+905321234567';

/** Faz 9: `photo_proofs` kaydı (+ TTL). */
type ProofRec = PhotoProofDoc & { purge_at: EpochMs };
/** Faz 9: `safe_returns` kaydı (+ TTL). */
type SafeReturnRec = SafeReturnDoc & { purge_at: EpochMs };
interface ApproachMarkRec {
  uid: UserId;
  session_id: string;
  dest_key: string;
  created_at: EpochMs;
  purge_at: EpochMs;
}
/** Demo paneli: SMS yedeği günlüğü (yalnızca demo; gerçek uygulamada SMS içeriği bize ulaşmaz). */
export interface DemoSmsLogEntry {
  at: EpochMs;
  numbers: string[];
  body: string;
  result: 'sent' | 'cancelled';
}

/** Backend `EventReminderDoc` (TTL alanı yok). */
interface EventReminderRec {
  event_id: string;
  kind: EventReminderKind;
  due_at: EpochMs;
  /** Planlandığı andaki başlangıç: değiştiyse hatırlatma geçersiz. */
  starts_at: EpochMs;
  sent: boolean;
  sent_at: EpochMs | null;
  outcome: 'sent' | 'stale' | null;
}

interface LocReqRec {
  request_id: string;
  requester_id: UserId;
  target_id: UserId;
  status: LocationRequestStatus;
  created_at: EpochMs;
  expires_at: EpochMs;
  responded_at: EpochMs | null;
  share_id: string | null;
  updated_at: EpochMs;
}

/** Faz 1'de kaydedilmiş demo durumuna Faz 2 alanlarını ekler (demo verisi silinmeden). */
function withPhase2(db: Db): Db {
  db.links ??= {};
  db.link_acl ??= {};
  db.link_live ??= {};
  db.route_cache ??= {};
  db.geocode_cache ??= {};
  db.maps_quota ??= {};
  db.maps_down ??= false;
  return db;
}

/**
 * Faz 3 kaydına Faz 4 alanlarını ekler. Ayşe ve Mehmet'in acil kişisi benim (Ayşe SOS senaryosu); benim acil
 * kişilerim BOŞ başlar (ilk SOS'ta seçim ekranı görünsün).
 */
function withPhase4(db: Db): Db {
  db.ping_inbox ??= {};
  db.ping_pair ??= {};
  db.ping_hour ??= {};
  db.place_notes ??= {};
  db.sos ??= {};
  db.sos_hour ??= {};
  db.sos_auto_ack ??= {};
  db.emergency ??= {};
  db.bot_notes ??= {};
  if (!db.phase4) {
    db.phase4 = true;
    db.emergency[PEOPLE.ayse.uid] ??= [DEMO_ME];
    db.emergency[PEOPLE.mehmet.uid] ??= [DEMO_ME];
  }
  return db;
}

/** Faz 4 kaydına Faz 5 alanlarını ekler (demo verisi silinmeden). */
function withPhase5(db: Db): Db {
  db.zones ??= {};
  db.zone_events ??= {};
  db.zone_cooldowns ??= {};
  db.zone_daily ??= {};
  db.meetups ??= {};
  db.meetup_cache ??= {};
  db.meetup_auto ??= {};
  return db;
}

/** Kişinin demo cinsiyeti (bot / isim havuzu); bilinmiyorsa null. */
function demoGenderOf(uid: UserId, name: string): Gender | null {
  const p = Object.values(PEOPLE).find((x) => x.uid === uid);
  return p?.gender ?? NAME_POOL_GENDER[name] ?? null;
}

/**
 * Faz 5 kaydına Faz 6 alanlarını ekler (demo verisi silinmeden): botlara cinsiyet + çizim avatar, benim favorilerim
 * (Ayşe, Mehmet, Zeynep). Benim cinsiyetim eski kayıtta `null` kalır (eski hesap: uygulama cinsiyet seçimi ister).
 */
function withPhase6(db: Db): Db {
  db.widget_tokens ??= {};
  db.widget_issue ??= {};
  db.widget_ops ??= {};
  for (const u of Object.values(db.users)) {
    u.gender ??= u.uid === DEMO_ME ? null : demoGenderOf(u.uid, u.display_name);
    u.avatar_url ??= null;
    u.avatar_thumb_url ??= null;
    u.avatar_version ??= null;
    u.favorite_ids ??= [];
  }
  if (!db.phase6) {
    db.phase6 = true;
    for (const u of Object.values(db.users)) {
      if (u.uid === DEMO_ME || u.avatar_url) continue;
      const a = botAvatarUrls(u.uid);
      if (a) Object.assign(u, a);
    }
    const me = db.users[DEMO_ME];
    if (me && me.favorite_ids.length === 0) {
      me.favorite_ids = DEMO_ME_FAVORITES.filter((id) => db.friendships[friendshipId(DEMO_ME, id)]?.status === 'accepted');
    }
    // Kabul edilmiş arkadaşlıklardaki profil kopyaları yeni alanlarla tazelenir (bekleyenler yalnızca ad).
    for (const f of Object.values(db.friendships)) {
      for (const m of Object.keys(f.member_profiles)) {
        const u = db.users[m];
        const cur = f.member_profiles[m] as Partial<PublicProfile> & { display_name: string };
        f.member_profiles[m] =
          f.status === 'accepted' && u
            ? { display_name: cur.display_name || u.display_name, avatar_url: u.avatar_url, gender: u.gender, avatar_thumb_url: u.avatar_thumb_url }
            : { display_name: cur.display_name, avatar_url: null, gender: null, avatar_thumb_url: null };
      }
    }
  }
  return db;
}

/** Faz 2 kaydına Faz 3 alanlarını ekler. Düşük pil hikâyesi artık Ayşe'nin: Mehmet'in pili %47'ye alınır. */
function withPhase3(db: Db): Db {
  db.trail ??= {};
  db.battery_alerts ??= {};
  db.battery_notice ??= null;
  if (!db.phase3) {
    db.phase3 = true;
    const m = db.bots[PEOPLE.mehmet.uid];
    if (m && m.battery === 14) m.battery = MEHMET_BATTERY;
  }
  return db;
}

/** Botlara / sanal kişilere güncel onay (benim onayım YOK: kapı görünür). */
function demoConsentOf(uid: UserId, at: EpochMs): ProfileConsent | null {
  return uid === DEMO_ME ? null : { version: CONSENT_VERSION, accepted_at: at };
}

/** İzin yazar (sunucu adına, tohum / göç). Kendisine izin yazılmaz. */
function seedGrant(db: Db, granter: UserId, grantee: UserId, scope: AccessScope, via: GrantVia, now: EpochMs): void {
  if (granter === grantee) return;
  const id = grantId(granter, grantee);
  const cur = db.grants[id] ?? emptyGrantDoc(granter, grantee, now);
  if (hasGrant(cur, scope)) return;
  db.grants[id] = withGranted(cur, [scope], via, now);
}

/**
 * Faz 6 kaydına Faz 8 alanlarını ekler (demo verisi silinmeden; DB_VERSION değişmez). Göç: YALNIZCA botların etkin
 * paylaşımları için gönderen → alıcı `location_view` (`migration`; benim başlattığım eski paylaşıma benim adıma izin
 * yazılmaz, gerçek backend'deki gibi uzatılamaz ve geri yüklenmez), Ayşe / Mehmet / Zeynep → ben `location_view`, acil
 * kişi listeleri → `sos_alert` (`emergency_contact`). Benim onayım boş kalır (kapı görünür), botlarınki günceldir.
 */
function withPhase8(db: Db): Db {
  db.grants ??= {};
  db.perm_declines ??= {};
  db.perm_day ??= {};
  db.perm_auto ??= {};
  db.consents ??= {};
  db.loc_requests ??= {};
  db.loc_req_day ??= {};
  db.loc_req_auto ??= {};
  for (const u of Object.values(db.users)) {
    u.invisible ??= null;
    if (u.consent === undefined) u.consent = demoConsentOf(u.uid, u.created_at);
  }
  if (!db.phase8) {
    db.phase8 = true;
    const now = Date.now();
    for (const sh of Object.values(db.shares)) {
      if (sh.sender_id !== DEMO_ME && sh.status === 'active' && (sh.expires_at === null || sh.expires_at > now)) seedGrant(db, sh.sender_id, sh.receiver_id, 'location_view', 'migration', now);
    }
    for (const id of [PEOPLE.ayse.uid, PEOPLE.mehmet.uid, PEOPLE.zeynep.uid]) {
      if (db.friendships[friendshipId(id, DEMO_ME)]?.status === 'accepted') seedGrant(db, id, DEMO_ME, 'location_view', 'migration', now);
    }
    for (const [owner, list] of Object.entries(db.emergency ?? {})) for (const c of list) seedGrant(db, owner, c, 'sos_alert', 'emergency_contact', now);
  }
  return db;
}

/**
 * Faz 8 kaydına Faz 7 alanlarını ekler (demo verisi silinmeden; DB_VERSION değişmez). Botlar pil paylaşır (demo onayı),
 * benim tercihim boş (varsayılan: pil KAPALI, "yola çıktı" AÇIK; ilk açılış akışı sorar). Tohum: Ayşe / Mehmet / Zeynep
 * bana `meetup_invite` vermiş (etkinliğe davet edilebilirler), Can vermemiş (seçicide "izin iste").
 */
function withPhase7(db: Db): Db {
  db.events ??= {};
  db.event_reminders ??= {};
  db.notices ??= {};
  db.event_rate ??= {};
  db.event_auto ??= {};
  db.movement_cooldown ??= {};
  db.movement_last ??= null;
  // Aşamalı oylamadan kalan (artık geçersiz biçimdeki) etkinlikler, hatırlatıcıları ve bot adımlarıyla atılır.
  const dropped = new Set(Object.keys(db.events).filter((id) => parseEventDoc(db.events[id]) === null));
  if (dropped.size > 0) {
    for (const id of dropped) delete db.events[id];
    for (const [rid, rem] of Object.entries(db.event_reminders)) if (dropped.has(rem.event_id)) delete db.event_reminders[rid];
    for (const key of Object.keys(db.event_auto)) if (dropped.has(key.split('|')[0] ?? '')) delete db.event_auto[key];
    for (const [uid, list] of Object.entries(db.notices)) db.notices[uid] = list.filter((n) => !dropped.has(n.event_id));
  }
  for (const u of Object.values(db.users)) {
    if (u.privacy !== undefined) continue;
    u.privacy = u.uid === DEMO_ME ? null : { battery_share: true, movement_alerts: true, updated_at: u.created_at };
  }
  if (!db.phase7) {
    db.phase7 = true;
    const now = Date.now();
    for (const id of [PEOPLE.ayse.uid, PEOPLE.mehmet.uid, PEOPLE.zeynep.uid]) {
      if (db.friendships[friendshipId(id, DEMO_ME)]?.status === 'accepted') seedGrant(db, id, DEMO_ME, 'meetup_invite', 'migration', now);
    }
  }
  return db;
}

/** Faz 9 kaydına Faz 10 alanlarını ekler (demo verisi silinmeden; DB_VERSION değişmez). */
function withPhase10(db: Db): Db {
  db.devices ??= {};
  db.revoked_devices ??= {};
  db.recovery ??= {};
  db.challenges ??= {};
  db.f10_rate ??= {};
  db.f10_outbox ??= [];
  db.old_device ??= null;
  db.phase10 ??= true;
  return db;
}

/** Faz 7 kaydına Faz 9 alanlarını ekler (demo verisi silinmeden; DB_VERSION değişmez). */
function withPhase9(db: Db): Db {
  db.proofs ??= {};
  db.f9_rate ??= {};
  db.approach_marks ??= {};
  db.safe_returns ??= {};
  db.bot_dest ??= {};
  db.approach_last ??= null;
  db.sms_log ??= [];
  db.phase9 ??= true;
  return db;
}

// --- hata modeli -----------------------------------------------------------------------------

/** Firebase `HttpsError` benzeri: istemci `details.code` → core ERROR_CODES eşlemesini kullanır. */
export class DemoHttpsError extends Error {
  readonly code: string;
  /** Backend `ErrorDetails` gibi: `code` + ekler (ör. `event_vote_tie` → `leaders`). */
  readonly details: { code: ErrorCode; [extra: string]: unknown };
  constructor(code: ErrorCode, message?: string, extra: Record<string, unknown> = {}) {
    super(message ?? code);
    this.name = 'DemoHttpsError';
    this.code = `functions/${TRANSPORT[code]}`;
    this.details = { ...extra, code };
  }
}

const TRANSPORT: Record<ErrorCode, string> = {
  invalid_argument: 'invalid-argument',
  invalid_duration: 'invalid-argument',
  not_friends: 'failed-precondition',
  share_not_active: 'failed-precondition',
  already_expired: 'failed-precondition',
  rate_limited: 'resource-exhausted',
  unauthenticated: 'unauthenticated',
  unavailable: 'unavailable',
  internal: 'internal',
  // Faz 2
  link_not_found: 'not-found',
  link_limit_reached: 'resource-exhausted',
  maps_unavailable: 'unavailable',
  quota_exceeded: 'resource-exhausted',
  route_not_found: 'not-found',
  // Faz 4
  no_emergency_contacts: 'failed-precondition',
  sos_not_active: 'failed-precondition',
  note_not_found: 'not-found',
  note_limit_reached: 'resource-exhausted',
  // Faz 5
  zone_not_found: 'not-found',
  zone_limit_reached: 'resource-exhausted',
  meetup_not_found: 'not-found',
  // Faz 6
  gender_required: 'invalid-argument',
  token_invalid: 'unauthenticated',
  token_expired: 'unauthenticated',
  not_favorite: 'failed-precondition',
  not_friend: 'failed-precondition',
  // Faz 8
  not_permitted: 'failed-precondition',
  invisible_mode: 'failed-precondition',
  consent_required: 'failed-precondition',
  permission_cooldown: 'resource-exhausted',
  // Faz 7
  event_not_found: 'not-found',
  event_not_owner: 'permission-denied',
  event_stage_mismatch: 'failed-precondition',
  event_options_invalid: 'invalid-argument',
  event_vote_tie: 'failed-precondition',
  event_no_attendees: 'failed-precondition',
  event_date_invalid: 'invalid-argument',
  event_note_too_long: 'invalid-argument',
  event_invitee_limit: 'resource-exhausted',
  event_started: 'failed-precondition',
  event_limit_reached: 'resource-exhausted',
  // Faz 9 (backend `errors.ts` ile aynı)
  proof_not_found: 'not-found',
  proof_expired: 'failed-precondition',
  proof_invalid: 'invalid-argument',
  proof_stale_capture: 'failed-precondition',
  proof_limit_reached: 'resource-exhausted',
  safe_return_active: 'failed-precondition',
  safe_return_not_active: 'failed-precondition',
  safe_return_extend_limit: 'failed-precondition',
  // Faz 10 (backend `errors.ts` ile aynı)
  session_revoked: 'unauthenticated',
  device_registration_required: 'failed-precondition',
  device_not_found: 'not-found',
  device_is_current: 'failed-precondition',
  second_factor_required: 'failed-precondition',
  otp_invalid: 'invalid-argument',
  otp_expired: 'failed-precondition',
  otp_locked: 'resource-exhausted',
  otp_resend_wait: 'resource-exhausted',
  email_invalid: 'invalid-argument',
  email_in_use: 'already-exists',
  verification_unavailable: 'unavailable',
};

/** RTDB kural reddi (RNFB `database/permission-denied` ile aynı biçim). */
export class DemoPermissionDenied extends Error {
  readonly code = 'database/permission-denied';
  constructor(reason: string) {
    super(`PERMISSION_DENIED: ${reason}`);
    this.name = 'DemoPermissionDenied';
  }
}

const fail = (code: ErrorCode, message?: string, extra?: Record<string, unknown>): never => {
  throw new DemoHttpsError(code, message, extra);
};

// --- yardımcılar -----------------------------------------------------------------------------

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const randomHex32 = () => uuidV4().replace(/-/g, '');
/** Backend `newProofId`: 15 rastgele bayt → 20 karakter base64url (core `PROOF_ID_RE`). */
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function newProofId(): string {
  const bytes = new Uint8Array(20);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => B64URL[b & 63]).join('');
}
/**
 * Backend `outgoingId(uid, via, değer)` gibi deterministik 32 hex: aynı kişiye tekrar istek aynı kaydı tazeler.
 * (Kriptografik değil; yalnızca demo kimliği.)
 */
function stableHex32(input: string): string {
  let out = '';
  for (let round = 0; out.length < 32; round++) {
    let h = 0x811c9dc5 ^ round;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 32);
}
const randomBetween = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const otherMember = (f: Friendship, uid: UserId): UserId => (f.member_ids[0] === uid ? f.member_ids[1] : f.member_ids[0]);

const DEFAULT_TZ = 'Europe/Istanbul';

// --- Faz 7 demo verisi -------------------------------------------------------------------------

/** "Ayşe etkinliğe davet etsin": Ayşe'nin hazır 3 mekanı. */
const AYSE_EVENT_VENUES: EventVenueInput[] = [
  { name: 'Moda Sahili Çay Bahçesi', address: 'Caferağa, Moda Cd., Kadıköy', location: { lat: 40.9819, lng: 29.0254 }, place_id: null },
  { name: 'Yeldeğirmeni Kitap Kafe', address: 'Rasimpaşa, Karakolhane Cd., Kadıköy', location: { lat: 40.9958, lng: 29.0305 }, place_id: null },
  { name: 'Kadıköy Çarşı Kahvecisi', address: 'Osmanağa, Güneşli Bahçe Sk., Kadıköy', location: { lat: 40.9905, lng: 29.0275 }, place_id: null },
];
/** Can her davete "Katılamayacağım" der (300 karakterlik not örneği). */
const CAN_EVENT_NOTE = 'Bu hafta sonu ailemin yanındayım, kusura bakmayın. Fotoğrafları gruba atarsanız çok sevinirim, bir dahakini ben ayarlıyorum!';

/** Etkinlik etkisinden doğan tek gönderim (bildirim kutusu + push). */
interface EventOutgoing {
  to: UserId[];
  type: EventNoticeType;
  text: { title: string; body: string };
  data: Record<string, string> & { event_id: string };
}
/** Backend `LIMITS.linkCreatePerHour` ile aynı. [Varsayım] */
const LINK_CREATE_PER_HOUR = 20;
/** Faz 6: backend `WIDGET_TOKEN_LIMITS` ile aynı (günlük üretim, aynı anda aktif cihaz). [Varsayım] */
const WIDGET_TOKEN_ISSUE_PER_DAY = 20;
const WIDGET_TOKEN_MAX_ACTIVE = 5;

/** `ops` kaydındaki create yanıtı: düz token ve URL olmadan (backend `storedCreate`). */
function storedLinkCreate(r: LinkShareCreateResponse): Record<string, unknown> {
  const { token: _token, url: _url, ...rest } = r;
  return { ...rest, token_omitted: true };
}
const OUTGOING_TTL_MS = 30 * DAY;
const AUTO_ACCEPT_MS = 6 * SECOND;
const WALK_SPEED_MPS = 1.25;
const WALKER_INTERVAL_MS = 5 * SECOND;
/** Mehmet telefonunu cebinde unutmuş: seyrek nabız; arada "Az önce" görünür. */
const HEARTBEAT_INTERVAL_MS = 12 * MINUTE;
/** Faz 3: bot pilleri (Mehmet artık düşük pilde değil; düşük pil senaryosu Ayşe'nin). */
const MEHMET_BATTERY = 47;
export const AYSE_BATTERY = 64;
export const AYSE_LOW_BATTERY = 14;
/**
 * Faz 3 "Mehmet'in bağlantısı kopsun": son paketi bu kadar geriye çekilir (demo bekleme süresini atlar).
 * Mehmet hareketsiz, arka planda: hb 15 dk → 4·hb + 30 sn = 60,5 dk sonra "Bağlantısı kopmuş olabilir".
 */
const MEHMET_OFFLINE_AGE_MS = 63 * MINUTE;
/** Faz 3: `live_trail` noktalarının saklama süresi (backend TTL önerisi 24 sa). */
const TRAIL_TTL_MS = DAY;
/** Dünyanın tazelendiği yaş: bot paylaşımları yeniden başlatılır (uzun aradan sonra açılınca boş harita olmasın). */
const WORLD_REFRESH_MS = 6 * HOUR;
/** Faz 8 demo: "Sözleşme güncellendi" düğmesi onayımı bu eski sürüme çeker (kapı "Metin güncellendi" ile açılır). */
export const DEMO_OLD_CONSENT_VERSION = '2026-06-01';

export interface QueryHandle {
  unsubscribe: () => void;
}

interface Sub {
  compute: () => unknown;
  cb: (v: unknown) => void;
  last: string | null;
  live: boolean;
}

export interface DemoSnapshot {
  /** Benim alıcılara teslim edilmiş son konum kopyalarım (sunucuda ne var). */
  myDeliveries: { receiverId: UserId; name: string; timestamp: EpochMs; battery: number | null; expiresAt: EpochMs | null }[];
  myActiveShares: number;
  ayseSharing: boolean;
  mehmetSharing: boolean;
  /** Faz 2: aktif QR bağlantılarım ve izleyicide açık dinleyici sayısı (token sahipleri). */
  myActiveLinks: number;
  linkViewers: number;
  /** Faz 2: "Google yanıt vermesin" açık mı, bugünkü (UTC) Maps sayaçları (benim). */
  mapsDown: boolean;
  maps: { route: number; routeHits: number; geocode: number; geocodeHits: number; routeLimit: number; geocodeLimit: number };
  /** Faz 3: süren tüm giden hedeflerim (arkadaş + bağlantı, süresizler dahil). */
  myLiveTargets: number;
  ayseBattery: number | null;
  mehmetOffline: boolean;
  /** Benim pilim azaldığında alıcılarıma giden son bildirim. */
  batteryNotice: DemoBatteryNotice | null;
  /** "Alıcı tarafı" önizlemesi: bir alıcının sunucudaki kopyası (canlı düğüm + eşitlenen iz). */
  receiverView: { receiverId: UserId; name: string; live: Record<string, unknown>; trail: Record<string, unknown>[] } | null;
  /** Faz 4: acil kişilerim (adlar), son SOS'um, Ayşe'nin SOS / not durumu, bana görünür yer notu ve ping sayısı. */
  f4: {
    myEmergencyContacts: string[];
    mySos: { status: 'active' | 'resolved'; recipients: number; acks: number; updates: number } | null;
    ayseSosActive: boolean;
    ayseNote: boolean;
    placeNotesForMe: number;
    pingsForMe: number;
  };
  /** Faz 5: demo Ev bölgem, son bölge olayım, aktif buluşma önerileri ve bugünkü öneri kotası. */
  f5: {
    homeZone: { zone_id: string; name: string; center: LatLng; radius_m: number; rules: number; enabled: boolean } | null;
    myZones: number;
    lastZoneEvent: { zone_name: string; transition: ZoneTrigger; at: EpochMs; notified: number; suppressed: string | null } | null;
    activeMeetups: number;
    meetupQueries: number;
    meetupHits: number;
    meetupLimit: number;
  };
  /** Faz 6: cinsiyetim / fotoğrafım, favorilerim (adlar, widget sırası), aktif widget token'ım ve bu saatteki kullanım. */
  f6: {
    myGender: Gender | null;
    myPhoto: boolean;
    favorites: string[];
    activeWidgetTokens: number;
    quickSharesThisHour: number;
  };
  /**
   * Faz 8: görünmez miyim, konumumun şu an teslim edildiği kişiler ("Arkadaşlarım beni görüyor mu?"; görünmezken 0),
   * izin özetleri (adlar), bekleyen istekler ve onay durumum.
   */
  f8: {
    myInvisible: boolean;
    myDeliveriesCount: number;
    seesMe: string[];
    /** Benim konum izni verdiklerim / bana konum izni verenler. */
    givenLocation: string[];
    receivedLocation: string[];
    grants: { given: number; received: number };
    pendingIncoming: number;
    pendingOutgoing: number;
    ayseGrantsMe: boolean;
    mehmetGrantsPing: boolean;
    consent: { version: string; current: boolean } | null;
  };
  /** Faz 7: etkinlik sayıları, gizlilik tercihlerim ve son "yola çıktı" raporum. */
  f7: {
    activeEvents: number;
    pendingReminders: number;
    nextReminderAt: EpochMs | null;
    privacy: PrivacySettings;
    lastMovement: { at: EpochMs; status: MovementReportResponse['status']; notified: number } | null;
    movementCooldownLeftMs: number;
  };
  /** Faz 9: anlık fotoğraflar, yaklaşma, Güvenli Dönüş ve SMS yedeği günlüğü. */
  f9: {
    myProof: { proof_id: string; expires_at: EpochMs } | null;
    ayseProof: { proof_id: string; expires_at: EpochMs; caption: string | null } | null;
    /** Sahte Storage'daki `proofs/` nesneleri (süre dolunca 0'a iner). */
    proofObjects: number;
    ayseDest: { name: string; state: DestState; eta: number | null } | null;
    lastApproach: { at: EpochMs; status: ApproachReportStatus; notified: number; dest_name: string } | null;
    mySafeReturn: { status: SafeReturnStatus; destination: string; due_at: EpochMs; grace_until: EpochMs; contacts: string[]; sos_id: string | null } | null;
    ayseSafeReturn: { status: SafeReturnStatus; destination: string; due_at: EpochMs; grace_until: EpochMs; sos_id: string | null } | null;
    lastSms: DemoSmsLogEntry | null;
  };
  /** Faz 10: cihaz oturumları, eski telefon simülasyonu, kurtarma, yakın buluşma. */
  f10: {
    devices: number;
    activeDevices: number;
    oldPhone: { model: string; status: DeviceSessionDoc['status']; writesOk: number; lastWriteAgoS: number; denied: number; stopped: boolean; newSigninPush: boolean } | null;
    recovery: RecoverySummary;
    lastCode: { at: EpochMs; channel: VerificationChannel; to_masked: string; code: string; purpose: VerificationPurpose } | null;
    soonEvent: { title: string; starts_at: EpochMs | null; venue: string } | null;
  };
}

/** Faz 6: widget önizlemesinin ham kaynağı (`widgetSource`). Avatar adresi yerel (gösterilebilir) adrestir. */
export interface DemoWidgetSource {
  profile: { display_name: string; gender: Gender | null } | null;
  favorite_ids: UserId[];
  friends: {
    uid: UserId;
    display_name: string;
    gender: Gender | null;
    avatar_thumb_url: string | null;
    avatar_version: number | null;
    incoming: { active: boolean; last_seen_at: EpochMs | null; battery_pct: number | null; position: LatLng | null } | null;
  }[];
  outgoing: { receiver_id: UserId; status: 'active' | 'ended'; expires_at: EpochMs | null }[];
  tokens: { device_id: string; expires_at: EpochMs; revoked: boolean; uses: { window_start: EpochMs; count: number } }[];
}

export class DemoServer {
  private db: Db;
  private subs = new Set<Sub>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private sweeper: ReturnType<typeof setInterval> | null = null;
  /** `reset()` sonrası: hiçbir şey diske yazılmaz (sayfa yenilenirken `pagehide` eski durumu geri yazmasın). */
  private disposed = false;
  private lastPrune = 0;
  /** Faz 10: işlenen çağrının cihaz oturumu (`dsid` iddiası). */
  private callDsid: string | null = null;
  private lastF9Prune = 0;
  /** Açık `link_live` dinleyicileri (demo paneli: "izleyici açık"). */
  private linkListeners = 0;
  /** Faz 3: FCM benzeri push dinleyicileri (uygulama `registerPushToken` ile abone olur). */
  private pushListeners = new Map<UserId, Set<(m: DemoPushMessage) => void>>();
  /** Faz 6: sahte Storage (yüklenen avatarlar; ana durumdan ayrı anahtarda). */
  private avatars = new DemoAvatarStore();
  /** Faz 9: sahte Storage `proofs/{uid}/{proof_id}.jpg` (istemciye kapalı). */
  private proofObjects = new DemoProofObjects();

  constructor() {
    this.db = this.load() ?? this.seed(Date.now());
    if (Date.now() - this.db.seeded_at > WORLD_REFRESH_MS) this.refreshBots(Date.now());
    this.sweep();
    this.sweeper = setInterval(() => this.sweep(), SECOND);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => this.flush());
    }
  }

  // --- kalıcılık ------------------------------------------------------------------------------

  private load(): Db | null {
    const raw = safeStorage.get(DEMO_STORAGE_KEY);
    if (!raw) return null;
    try {
      const db = JSON.parse(raw) as Db;
      if (!db || db.v !== DB_VERSION || !db.users || !db.users[DEMO_ME]) return null;
      const cutoff = Date.now() - DAY;
      for (const [k, op] of Object.entries(db.ops)) if (op.at < cutoff) delete db.ops[k];
      return withPhase10(withPhase9(withPhase7(withPhase8(withPhase6(withPhase5(withPhase4(withPhase3(withPhase2(db)))))))));
    } catch {
      return null;
    }
  }

  private flush(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    if (this.disposed) return;
    safeStorage.set(DEMO_STORAGE_KEY, JSON.stringify(this.db));
  }

  /** Değişikliği yayınla: dinleyicileri tazele, diske yaz (gecikmeli). */
  private commit(): void {
    if (this.disposed) return;
    if (!this.notifyTimer) this.notifyTimer = setTimeout(() => this.notify(), randomBetween(15, 45));
    if (!this.persistTimer) this.persistTimer = setTimeout(() => this.flush(), 300);
  }

  private notify(): void {
    this.notifyTimer = null;
    for (const s of this.subs) this.deliver(s);
  }

  private deliver(s: Sub): void {
    if (!s.live) return;
    let value: unknown;
    try {
      value = s.compute();
    } catch {
      return;
    }
    const key = JSON.stringify(value);
    if (key === s.last) return;
    s.last = key;
    s.cb(clone(value));
  }

  /** Sorgu aboneliği: ilk değer kısa bir "ağ" gecikmesiyle, sonrakiler yalnızca değişince gelir. */
  subscribe<T>(compute: () => T, cb: (v: T) => void): () => void {
    const sub: Sub = { compute, cb: cb as (v: unknown) => void, last: null, live: true };
    this.subs.add(sub);
    const t = setTimeout(() => this.deliver(sub), randomBetween(60, 180));
    return () => {
      sub.live = false;
      clearTimeout(t);
      this.subs.delete(sub);
    };
  }

  // --- dünya ----------------------------------------------------------------------------------

  private seed(now: EpochMs): Db {
    const db: Db = {
      v: DB_VERSION,
      seeded_at: now,
      users: {},
      invites: {},
      friendships: {},
      outgoing: {},
      shares: {},
      acl: {},
      live: {},
      ops: {},
      bots: {},
      name_seq: 0,
      links: {},
      link_acl: {},
      link_live: {},
      route_cache: {},
      geocode_cache: {},
      maps_quota: {},
      maps_down: false,
      phase3: true,
      trail: {},
      battery_alerts: {},
      battery_notice: null,
      phase4: false,
      ping_inbox: {},
      ping_pair: {},
      ping_hour: {},
      place_notes: {},
      sos: {},
      sos_hour: {},
      sos_auto_ack: {},
      emergency: {},
      bot_notes: {},
      zones: {},
      zone_events: {},
      zone_cooldowns: {},
      zone_daily: {},
      meetups: {},
      meetup_cache: {},
      meetup_auto: {},
      phase6: false,
      widget_tokens: {},
      widget_issue: {},
      widget_ops: {},
      phase8: false,
      grants: {},
      perm_declines: {},
      perm_day: {},
      perm_auto: {},
      consents: {},
      loc_requests: {},
      loc_req_day: {},
      loc_req_auto: {},
      phase7: false,
      events: {},
      event_reminders: {},
      notices: {},
      event_rate: {},
      event_auto: {},
      movement_cooldown: {},
      movement_last: null,
      phase9: true,
      proofs: {},
      f9_rate: {},
      approach_marks: {},
      safe_returns: {},
      bot_dest: {},
      approach_last: null,
      sms_log: [],
      phase10: true,
      devices: {},
      revoked_devices: {},
      recovery: {},
      challenges: {},
      f10_rate: {},
      f10_outbox: [],
      old_device: null,
    };
    this.db = db;
    withPhase4(db);
    // Ben: görünen ad boş, ilk girişte ad ekranı açılır (ad alanında "Deniz Kaya" hazır gelir).
    this.addUser(DEMO_ME, '', DEMO_ME_INVITE, now - 30 * DAY);
    for (const p of Object.values(PEOPLE)) this.addUser(p.uid, p.name, p.invite, now - 60 * DAY);
    // Arkadaşlarım: profil kopyalarında benim adım "Deniz Kaya" (ad ekranında değişirse güncellenir).
    const friendsOf: [UserId, number][] = [
      [PEOPLE.ayse.uid, 21],
      [PEOPLE.mehmet.uid, 14],
      [PEOPLE.zeynep.uid, 9],
      [PEOPLE.can.uid, 3],
    ];
    for (const [uid, daysAgo] of friendsOf) this.makeFriends(DEMO_ME, uid, now - daysAgo * DAY, DEMO_ME_NAME);
    // Bekleyen istek: Elif beni davet koduyla eklemek istiyor.
    this.addPendingRequest(PEOPLE.elif.uid, DEMO_ME, now - 25 * MINUTE);
    // Faz 6: bot cinsiyetleri + çizim avatarlar, benim favorilerim (Ayşe, Mehmet, Zeynep).
    withPhase6(db);

    db.bots[PEOPLE.ayse.uid] = { uid: PEOPLE.ayse.uid, kind: 'walker', battery: 64, charging: false, walk_origin: now - 9 * MINUTE, next_at: now, spot: AYSE_PATH[0] as LatLng };
    db.bots[PEOPLE.mehmet.uid] = { uid: PEOPLE.mehmet.uid, kind: 'heartbeat', battery: MEHMET_BATTERY, charging: false, walk_origin: now, next_at: now + 8 * MINUTE, spot: MEHMET_SPOT };
    db.bots[PEOPLE.zeynep.uid] = { uid: PEOPLE.zeynep.uid, kind: 'stale', battery: 41, charging: false, walk_origin: now, next_at: Number.MAX_SAFE_INTEGER, spot: ZEYNEP_SPOT };
    db.bots[PEOPLE.can.uid] = { uid: PEOPLE.can.uid, kind: 'idle', battery: 88, charging: true, walk_origin: now, next_at: Number.MAX_SAFE_INTEGER, spot: EXTRA_SPOTS[0] as LatLng };
    // Faz 8: Ayşe / Mehmet / Zeynep bana konum izni vermiş, Can vermemiş; benim kimseye iznim yok, onayım yok.
    withPhase8(db);
    // Faz 7: botlar pil paylaşır, Ayşe / Mehmet / Zeynep bana etkinlik daveti izni vermiş.
    withPhase7(db);
    withPhase9(db);
    withPhase10(db);
    this.seedBotShares(now);
    return db;
  }

  /** Bot paylaşımları ve son paketleri (tohumlama: kural dışı, sunucu adına doğrudan yazılır). */
  private seedBotShares(now: EpochMs): void {
    const ayse = PEOPLE.ayse.uid;
    const mehmet = PEOPLE.mehmet.uid;
    const zeynep = PEOPLE.zeynep.uid;
    this.startBotShare(ayse, { kind: 'preset', preset: 'h8' }, now - 50 * MINUTE);
    this.startBotShare(mehmet, { kind: 'weekly' }, now - 2 * DAY);
    this.startBotShare(zeynep, { kind: 'preset', preset: 'h8' }, now - 150 * MINUTE);
    const bots = this.db.bots;
    if (bots[ayse]) {
      bots[ayse].walk_origin = now - 9 * MINUTE;
      bots[ayse].next_at = now;
    }
    if (bots[mehmet]) bots[mehmet].next_at = now + 8 * MINUTE;
    this.seedPacket(zeynep, ZEYNEP_SPOT, now - 2 * HOUR - 4 * MINUTE, 41, null);
    this.seedPacket(mehmet, MEHMET_SPOT, now - 4 * MINUTE, bots[mehmet]?.battery ?? MEHMET_BATTERY, 0, this.botHb(mehmet));
    this.botPublish(ayse, now, true);
  }

  private refreshBots(now: EpochMs): void {
    this.db.seeded_at = now;
    this.seedBotShares(now);
    this.commit();
  }

  private addUser(uid: UserId, name: string, invite: string, createdAt: EpochMs): UserRec {
    const u: UserRec = {
      uid,
      display_name: name,
      invite_code: invite,
      created_at: createdAt,
      time_zone: DEFAULT_TZ,
      gender: uid === DEMO_ME ? null : demoGenderOf(uid, name),
      avatar_url: null,
      avatar_thumb_url: null,
      avatar_version: null,
      favorite_ids: [],
      invisible: null,
      consent: demoConsentOf(uid, createdAt),
    };
    this.db.users[uid] = u;
    this.db.invites[invite] = uid;
    return u;
  }

  /** Kabul edilmiş arkadaşlıktaki profil kopyası (Faz 6: fotoğraf + cinsiyet; adresler saklanan üretim biçimi). */
  private publicProfile(uid: UserId, fallbackName?: string): PublicProfile {
    const u = this.db.users[uid];
    return {
      display_name: u?.display_name || fallbackName || '',
      avatar_url: u?.avatar_url ?? null,
      gender: u?.gender ?? null,
      avatar_thumb_url: u?.avatar_url ? (u.avatar_thumb_url ?? null) : null,
    };
  }

  /** Bekleyen istek kopyası: YALNIZCA ad (SPEC §1.1; fotoğraf ve cinsiyet kabulden sonra yayılır). */
  private pendingProfile(uid: UserId): PublicProfile {
    return { display_name: this.db.users[uid]?.display_name ?? '', avatar_url: null, gender: null, avatar_thumb_url: null };
  }

  /** Okuma: Storage adreslerini tarayıcının gösterebileceği yerel adrese çevirir (bkz. `avatars.ts`). */
  private resolvedProfile(p: PublicProfile): PublicProfile {
    const main = this.avatars.resolve(p.avatar_url);
    return { ...p, avatar_url: main, avatar_thumb_url: main ? (this.avatars.resolve(p.avatar_thumb_url) ?? main) : null };
  }

  private makeFriends(a: UserId, b: UserId, at: EpochMs, nameForA?: string): FriendshipRec {
    const id = friendshipId(a, b);
    const f: FriendshipRec = {
      id,
      member_ids: sortedPair(a, b),
      status: 'accepted',
      requested_by: b,
      via: 'invite_code',
      member_profiles: { [a]: this.publicProfile(a, nameForA), [b]: this.publicProfile(b) },
      created_at: at,
      updated_at: at,
      target_id: a,
      accepted_at: at,
    };
    this.db.friendships[id] = f;
    return f;
  }

  private addPendingRequest(from: UserId, to: UserId, at: EpochMs): FriendshipRec {
    const id = friendshipId(from, to);
    const f: FriendshipRec = {
      id,
      member_ids: sortedPair(from, to),
      status: 'pending',
      requested_by: from,
      via: 'invite_code',
      member_profiles: { [from]: this.pendingProfile(from) },
      created_at: at,
      updated_at: at,
      target_id: to,
      accepted_at: null,
    };
    this.db.friendships[id] = f;
    const target = this.db.users[to];
    const oid = stableHex32(`${from}|invite_code|${target?.invite_code ?? to}`);
    (this.db.outgoing[from] ??= {})[oid] = {
      id: oid,
      via: 'invite_code',
      label: formatInviteCode(target?.invite_code ?? DEMO_ME_INVITE),
      created_at: at,
      expires_at: at + OUTGOING_TTL_MS,
      friendship_id: id,
      auto_accept_at: null,
    };
    return f;
  }

  private areFriends(a: UserId, b: UserId): boolean {
    if (a === b) return false;
    return this.db.friendships[friendshipId(a, b)]?.status === 'accepted';
  }

  // --- Faz 8: yönlü izinler -------------------------------------------------------------------------

  /** `granter`ın `grantee`ye verdiği izin belgesi (yoksa null). */
  private grantOf(granter: UserId, grantee: UserId): PermissionGrantDoc | null {
    if (granter === grantee) return null;
    return this.db.grants[grantId(granter, grantee)] ?? null;
  }

  /** Çiftin sunucu durumu (X = eylemi yapan). Core `access.ts` koşulları bununla değerlendirilir. */
  private pair(x: UserId, y: UserId): PairAccessInput {
    const ux = this.db.users[x];
    return {
      friend: this.areFriends(x, y),
      grantXtoY: this.grantOf(x, y),
      grantYtoX: this.grantOf(y, x),
      invisibleX: isInvisible(ux),
      consentX: !consentRequired(ux?.consent),
    };
  }

  private grantScope(granter: UserId, grantee: UserId, scope: AccessScope, via: GrantVia, now: EpochMs): void {
    seedGrant(this.db, granter, grantee, scope, via, now);
  }

  /** Çiftin iki yöndeki izin belgeleri silinir (arkadaşlık bitti). */
  private dropPairGrants(a: UserId, b: UserId): void {
    for (const id of [grantId(a, b), grantId(b, a)]) {
      delete this.db.grants[id];
      delete this.db.perm_declines[id];
      delete this.db.perm_auto[id];
    }
  }

  /** `owner`ın `action` kurallarından `other` çıkar; alıcısı kalmayan kural silinir. */
  private stripZoneRecipient(owner: UserId, other: UserId, action: ZoneRule['action'], now: EpochMs): void {
    for (const z of Object.values(this.db.zones[owner] ?? {})) {
      if (!z.rules.some((r) => r.action === action && r.recipient_ids.includes(other))) continue;
      z.rules = z.rules
        .map((r) => (r.action === action ? { ...r, recipient_ids: r.recipient_ids.filter((u) => u !== other) } : r))
        .filter((r) => r.recipient_ids.length > 0);
      z.updated_at = now;
    }
  }

  /** Geri alma zinciri (core `REVOKE_EFFECTS`; granter = G, grantee = E). Alıcıya neden söylenmez. */
  private applyRevokeEffects(g: UserId, e: UserId, scope: AccessScope, now: EpochMs): void {
    for (const effect of REVOKE_EFFECTS[scope]) {
      switch (effect) {
        case 'end_shares': {
          const sh = this.db.shares[shareId(g, e)];
          if (sh) this.endShare(sh, sh.expires_at !== null && sh.expires_at <= now ? 'expired' : 'stopped_by_sender', now);
          break;
        }
        case 'remove_from_note_audience':
          for (const n of Object.values(this.db.place_notes)) {
            if (n.owner_id === g && n.visible_to.includes(e)) n.visible_to = n.visible_to.filter((u) => u !== e);
          }
          break;
        case 'remove_from_zone_start_share':
          this.stripZoneRecipient(g, e, 'start_share', now);
          break;
        case 'remove_from_favorites': {
          const u = this.db.users[g];
          if (u) u.favorite_ids = (u.favorite_ids ?? []).filter((x) => x !== e);
          break;
        }
        case 'remove_from_zone_notify':
          this.stripZoneRecipient(e, g, 'notify', now);
          break;
      }
    }
  }

  /** İzni kaldırır + zincir. Dönen: kaldırıldı mı. */
  private revokeScope(granter: UserId, grantee: UserId, scope: AccessScope, now: EpochMs): boolean {
    const cur = this.grantOf(granter, grantee);
    if (!cur || !hasGrant(cur, scope)) return false;
    this.db.grants[grantId(granter, grantee)] = withRevoked(cur, [scope], now);
    this.applyRevokeEffects(granter, grantee, scope, now);
    return true;
  }

  /**
   * Firestore `permission_grants where granter_id == uid` ∪ `where grantee_id == uid` (ret anları boş), granter olduğum
   * belgelere `permission_declines where granter_id == uid` birleşir (mobil `grantsRepo` ile aynı): kartım reddettiğim
   * kapsamları göstermez; isteyen tarafın belgesinde ret anı yoktur.
   */
  grantsOf(uid: UserId): PermissionGrantDoc[] {
    return Object.values(this.db.grants)
      .filter((d) => d.granter_id === uid || d.grantee_id === uid)
      .sort((a, b) => `${a.granter_id}_${a.grantee_id}`.localeCompare(`${b.granter_id}_${b.grantee_id}`))
      .map((d) => ({ ...d, declined_at: d.granter_id === uid ? { ...(this.db.perm_declines[grantId(d.granter_id, d.grantee_id)] ?? {}) } : {} }));
  }

  private nextVirtualName(): string {
    const used = new Set(Object.values(this.db.users).map((u) => u.display_name));
    for (let i = 0; i < NAME_POOL.length; i++) {
      const name = NAME_POOL[(this.db.name_seq + i) % NAME_POOL.length] as string;
      if (!used.has(name)) {
        this.db.name_seq += i + 1;
        return name;
      }
    }
    this.db.name_seq += 1;
    return `${NAME_POOL[this.db.name_seq % NAME_POOL.length]} ${this.db.name_seq}`;
  }

  private createVirtualUser(invite: string, now: EpochMs): UserRec {
    const uid = `u${randomHex32().slice(0, 10)}`;
    const u = this.addUser(uid, this.nextVirtualName(), invite, now - 40 * DAY);
    const spot = EXTRA_SPOTS[Object.keys(this.db.bots).length % EXTRA_SPOTS.length] as LatLng;
    this.db.bots[uid] = { uid, kind: 'idle', battery: 70, charging: false, walk_origin: now, next_at: Number.MAX_SAFE_INTEGER, spot };
    return u;
  }

  private randomInviteCode(): string {
    for (;;) {
      const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
      let body = '';
      for (let i = 0; i < 6; i++) body += alphabet[Math.floor(Math.random() * alphabet.length)];
      const code = `LOC-${body}`;
      if (!this.db.invites[code]) return code;
    }
  }

  // --- paylaşım çekirdeği ------------------------------------------------------------------------

  private toView(s: ShareRec): OutgoingShareView {
    return {
      share_id: s.share_id,
      session_id: s.session_id,
      receiver_id: s.receiver_id,
      status: s.status,
      share_mode: s.share_mode,
      started_at: s.started_at,
      expires_at: s.expires_at,
      end_reason: s.end_reason,
      version: s.version,
    };
  }

  /** ACL aynası + alıcıdaki son paketin expires_at / share_mode hizalaması (backend `alignLiveCopy`). */
  private mirrorAcl(s: ShareRec): void {
    if (s.status === 'active') {
      const acl: AclRec = { status: 'active', version: s.version, sender_id: s.sender_id, receiver_id: s.receiver_id, share_mode: s.share_mode, started_at: s.started_at };
      if (s.expires_at !== null) acl.expires_at = s.expires_at;
      this.db.acl[s.share_id] = acl;
      const copy = this.db.live[s.receiver_id]?.[s.share_id];
      if (copy) {
        copy.share_mode = s.share_mode;
        if (s.expires_at === null) delete copy.expires_at;
        else copy.expires_at = s.expires_at;
      }
    } else {
      this.db.acl[s.share_id] = { status: 'ended', version: s.version, ended_at: s.ended_at ?? Date.now() };
      const inbox = this.db.live[s.receiver_id];
      if (inbox) delete inbox[s.share_id];
      // Faz 3 (backend `removeLiveCopy`): canlı kopya + iz tek atomik silmeyle kalkar.
      this.removeTrail(s.receiver_id, s.share_id);
    }
  }

  private removeTrail(receiver: UserId, id: string): void {
    const t = this.db.trail[receiver];
    if (!t || !t[id]) return;
    delete t[id];
    if (Object.keys(t).length === 0) delete this.db.trail[receiver];
  }

  private endShare(s: ShareRec, reason: ShareEndReason, now: EpochMs): boolean {
    if (s.status !== 'active') {
      // Zaten bitmiş: canlı kopya kaldıysa yine de silinir (idempotent).
      const inbox = this.db.live[s.receiver_id];
      if (inbox) delete inbox[s.share_id];
      this.removeTrail(s.receiver_id, s.share_id);
      return false;
    }
    s.status = 'ended';
    s.end_reason = reason;
    s.ended_at = now;
    s.version += 1;
    s.updated_at = now;
    this.mirrorAcl(s);
    this.widgetRefresh(s);
    return true;
  }

  /**
   * Faz 6 (backend `notifyWidgetRefresh`): paylaşımın AKTİFLİĞİ değişti → alıcı göndereni favorilerinde tutuyorsa
   * yalnızca veri `widget_refresh` push'u (widget yenilenir). Koordinat yok.
   */
  private widgetRefresh(s: ShareRec): void {
    const receiver = this.db.users[s.receiver_id];
    if (!receiver || !(receiver.favorite_ids ?? []).includes(s.sender_id)) return;
    const data: Extract<PushData, { type: 'widget_refresh' }> = { type: 'widget_refresh', from: s.sender_id };
    this.push(s.receiver_id, { data });
  }

  private startShare(sender: UserId, receiver: UserId, sessionId: string, mode: ShareMode, expiresAt: EpochMs | null, now: EpochMs): ShareRec {
    const id = shareId(sender, receiver);
    const prev = this.db.shares[id];
    const wasActive = prev?.status === 'active';
    const version = Math.max(prev?.version ?? 0, this.db.acl[id]?.version ?? 0) + 1;
    const s: ShareRec = {
      share_id: id,
      session_id: sessionId,
      audience: 'friend',
      sender_id: sender,
      receiver_id: receiver,
      status: 'active',
      share_mode: mode,
      started_at: now,
      expires_at: expiresAt,
      ended_at: null,
      end_reason: null,
      version,
      extended_count: 0,
      in_response_to: null,
      updated_at: now,
    };
    this.db.shares[id] = s;
    this.mirrorAcl(s);
    if (!wasActive) this.widgetRefresh(s);
    return s;
  }

  private startBotShare(bot: UserId, duration: DurationChoice, startedAt: EpochMs): ShareRec | null {
    // Faz 8: bot bana yalnızca `location_view` izni varken (ve görünür + onaylıyken) paylaşır.
    if (!canShareLocation(this.pair(bot, DEMO_ME))) return null;
    const r = resolveDuration(duration, startedAt, offsetFnForTimeZone(DEFAULT_TZ));
    return this.startShare(bot, DEMO_ME, uuidV4(), r.share_mode, r.expires_at, startedAt);
  }

  private seedPacket(bot: UserId, at: LatLng, timestamp: EpochMs, battery: number, speed: number | null, hb?: number): void {
    const s = this.db.shares[shareId(bot, DEMO_ME)];
    if (!s || s.status !== 'active') return;
    const [packet] = buildPackets(
      { lat: at.lat, lng: at.lng, accuracy: 12, speed_mps: speed, heading: null, timestamp, mocked: false },
      { batteryLevel: battery / 100, isCharging: false },
      bot,
      [{ share_id: s.share_id, receiver_id: DEMO_ME, share_mode: s.share_mode, expires_at: s.expires_at }],
      Date.now(),
      undefined,
      hb !== undefined ? { hb } : {},
    );
    if (!packet) return;
    for (const [path, value] of Object.entries(toFanoutUpdate([packet]))) {
      const [, receiver, id] = path.split('/');
      if (!receiver || !id) continue;
      (this.db.live[receiver] ??= {})[id] = { ...(value as Record<string, unknown>), server_ts: timestamp };
    }
  }

  /**
   * Bot paketi: uygulamanın kendi yayıncısıyla aynı yoldan (core buildPackets → toFanoutUpdate → kural denetimi).
   * Dönen değer: gelen kutusuna yazıldı mı. Paylaşımı olmayan bot da bir sonraki ana ertelenir (süpürücü
   * her saniye boşuna "değişti" demesin).
   */
  /**
   * Faz 3: botun hareket durumu ve uygulama evresi → core matris satırı (paketteki `hb` + gönderim aralığı).
   * Ayşe haritaya bakarak yürüyor (ön plan: 5 sn, hb 1 dk; düşük pilde 10 sn, hb 2 dk); Mehmet'in telefonu
   * masada, ekran kilitli (arka plan, hareketsiz: GPS kapalı, hb 15 dk).
   */
  private botPlan(botId: UserId) {
    const bot = this.db.bots[botId];
    const walker = bot?.kind === 'walker';
    const motion: MotionState = walker ? 'walking' : 'stationary';
    return selectTrackingPlan({
      hasActiveOutgoingShare: true,
      appPhase: walker ? 'foreground' : 'background',
      motion,
      batteryPct: bot?.battery ?? null,
      isCharging: bot?.charging ?? false,
      canUseGeofence: true,
    });
  }

  private botHb(botId: UserId): number {
    return this.botPlan(botId).row.heartbeatMs;
  }

  /** Botun bir sonraki paket aralığı (matris satırından; Faz 1 sabitleri alt sınır). */
  private botIntervalMs(bot: BotRec): number {
    const row = this.botPlan(bot.uid).row;
    if (bot.kind === 'walker') return Math.max(WALKER_INTERVAL_MS, row.sendMinIntervalMs);
    if (bot.kind === 'heartbeat') return Math.max(HEARTBEAT_INTERVAL_MS, row.heartbeatMs);
    return Number.MAX_SAFE_INTEGER;
  }

  private botPublish(botId: UserId, now: EpochMs, force = false): boolean {
    const bot = this.db.bots[botId];
    if (!bot) return false;
    if (!force && now < bot.next_at) return false;
    if (bot.offline) {
      bot.next_at = Number.MAX_SAFE_INTEGER;
      return false;
    }
    const s = this.db.shares[shareId(botId, DEMO_ME)];
    if (!s || s.status !== 'active' || !hasGrant(this.grantOf(botId, DEMO_ME), 'location_view')) {
      bot.next_at = now + this.botIntervalMs(bot);
      return false;
    }
    let at: LatLng = bot.spot;
    let speed: number | null = 0;
    let heading: number | null = null;
    let accuracy = 14;
    if (bot.kind === 'walker') {
      const p = pointAlong(AYSE_PATH, ((now - bot.walk_origin) / 1000) * WALK_SPEED_MPS, false);
      const j = jitter(Math.floor(now / 1000), 2);
      at = { lat: p.lat + j.lat, lng: p.lng + j.lng };
      speed = WALK_SPEED_MPS + ((Math.floor(now / 1000) % 7) - 3) * 0.05;
      heading = p.heading;
      accuracy = 6 + (Math.floor(now / 1000) % 5);
      bot.next_at = now + this.botIntervalMs(bot);
    } else {
      const j = jitter(Math.floor(now / 60_000), 4);
      at = { lat: bot.spot.lat + j.lat, lng: bot.spot.lng + j.lng };
      bot.next_at = now + this.botIntervalMs(bot);
    }
    const extras: PacketExtras = { hb: this.botHb(botId), ...statusNoteExtras(this.db.bot_notes[botId], now), ...this.botF9Extras(botId, now) };
    const packets = buildPackets(
      { lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6, accuracy, speed_mps: speed, heading, timestamp: now, mocked: false },
      { batteryLevel: bot.battery / 100, isCharging: bot.charging },
      botId,
      [{ share_id: s.share_id, receiver_id: DEMO_ME, share_mode: s.share_mode, expires_at: s.expires_at }],
      now,
      bot.kind === 'walker' ? 'walking' : 'still',
      extras,
    );
    try {
      this.applyFanoutNow(toFanoutUpdate(packets), botId, now);
      return true;
    } catch {
      // kural reddi (ör. tam bu an süresi doldu): bot sessizce atlar
      return false;
    }
  }

  // --- süpürücü -----------------------------------------------------------------------------------

  private sweep(): void {
    const now = Date.now();
    let changed = false;
    for (const s of Object.values(this.db.shares)) {
      if (s.status === 'active' && s.expires_at !== null && s.expires_at <= now) {
        this.endShare(s, 'expired', now);
        changed = true;
      }
    }
    for (const [owner, list] of Object.entries(this.db.outgoing)) {
      for (const o of Object.values(list)) {
        if (o.expires_at <= now) {
          delete list[o.id];
          changed = true;
          continue;
        }
        if (o.auto_accept_at !== null && o.auto_accept_at <= now) {
          o.auto_accept_at = null;
          const f = o.friendship_id ? this.db.friendships[o.friendship_id] : undefined;
          if (f && f.status === 'pending' && f.requested_by === owner) this.acceptFriendship(f, now);
          delete list[o.id];
          changed = true;
        }
      }
    }
    for (const bot of Object.values(this.db.bots)) {
      if (bot.next_at <= now) {
        this.botPublish(bot.uid, now);
        changed = true; // next_at ilerledi (kalıcı durum değişti)
      }
    }
    // Faz 2: süresi dolan bağlantı (backend süre dolumu görevi + tarama): `expired`, mezar taşı, link_live silinir.
    for (const l of Object.values(this.db.links)) {
      if (l.status === 'active' && l.expires_at !== null && l.expires_at <= now) {
        this.endLink(l, 'expired', now);
        changed = true;
      }
    }
    if (this.sweepPhase4(now)) changed = true;
    if (this.sweepPhase5(now)) changed = true;
    if (this.sweepPhase8(now)) changed = true;
    if (this.sweepLocationRequests(now)) changed = true;
    if (this.sweepPhase7(now)) changed = true;
    if (this.sweepPhase9(now)) changed = true;
    if (this.sweepPhase10(now)) changed = true;
    if (now - this.lastPrune > MINUTE) {
      this.lastPrune = now;
      if (this.prunePhase2(now)) changed = true;
      if (this.prunePhase6(now)) changed = true;
      if (this.prunePhase7(now)) changed = true;
    }
    if (changed) this.commit();
  }

  /** Eski Faz 2 kayıtları (TTL alanlarının karşılığı): biten bağlantı 1 gün, mezar taşı 1 gün, önbellekler süresiyle. */
  private prunePhase2(now: EpochMs): boolean {
    let changed = false;
    for (const l of Object.values(this.db.links)) {
      if (l.status === 'ended' && (l.ended_at ?? now) < now - DAY) {
        delete this.db.links[l.link_id];
        changed = true;
      }
    }
    for (const [hash, acl] of Object.entries(this.db.link_acl)) {
      if (acl.status === 'ended' && (acl.ended_at ?? now) < now - DAY) {
        delete this.db.link_acl[hash];
        changed = true;
      }
    }
    const drop = <T,>(rec: Record<string, T>, gone: (k: string, v: T) => boolean) => {
      for (const [k, v] of Object.entries(rec)) {
        if (!gone(k, v)) continue;
        delete rec[k];
        changed = true;
      }
    };
    // Faz 3: 24 sa'ten eski iz noktaları (backend bekçi turu) ve eski düşük pil durumları.
    for (const [receiver, byShare] of Object.entries(this.db.trail)) {
      for (const [id, pts] of Object.entries(byShare)) {
        for (const [pid, p] of Object.entries(pts)) {
          if (typeof p.timestamp === 'number' && p.timestamp < now - TRAIL_TTL_MS) {
            delete pts[pid];
            changed = true;
          }
        }
        if (Object.keys(pts).length === 0) delete byShare[id];
      }
      if (Object.keys(byShare).length === 0) delete this.db.trail[receiver];
    }
    drop(this.db.battery_alerts, (_k, r) => (r.sent[r.sent.length - 1] ?? r.state.firedAt ?? now) < now - 2 * DAY);
    drop(this.db.route_cache, (_k, r) => r.expire_at <= now);
    drop(this.db.geocode_cache, (_k, r) => r.expire_at <= now);
    const today = quotaDay(now);
    drop(this.db.maps_quota, (k) => !k.endsWith(`_${today}`));
    return changed;
  }

  private acceptFriendship(f: FriendshipRec, now: EpochMs): void {
    f.status = 'accepted';
    f.accepted_at = now;
    f.updated_at = now;
    for (const m of f.member_ids) f.member_profiles[m] = this.publicProfile(m);
    // İsteyenin giden kaydı kalkar.
    const list = this.db.outgoing[f.requested_by];
    if (list) for (const o of Object.values(list)) if (o.friendship_id === f.id) delete list[o.id];
  }

  // --- RTDB çok yollu yazma (kurallar) -----------------------------------------------------------

  /** `writeFanout` karşılığı: kısa gecikme, sonra kural denetimi ve atomik uygulama. */
  async applyFanout(map: Record<string, unknown>, authUid: UserId | null): Promise<void> {
    await new Promise((r) => setTimeout(r, randomBetween(40, 120)));
    this.applyFanoutNow(map, authUid, Date.now());
  }

  private applyFanoutNow(map: Record<string, unknown>, authUid: UserId | null, now: EpochMs): void {
    if (!authUid) throw new DemoPermissionDenied('auth == null');
    // Faz 10: kapatılan cihazın (ya da kayıttan sonra dsid'siz belirtecin) yazımı kurallarca reddedilir.
    if (this.f10Revoked(authUid, demoCurrentDsid())) throw new DemoPermissionDenied('revoked_devices: cihaz oturumu kapatıldı');
    // Faz 8: görünmez kullanıcının konum yazısı kurallarca reddedilir (silme serbest).
    if (isInvisible(this.db.users[authUid]) && Object.values(map).some((v) => v !== null && v !== undefined)) {
      throw new DemoPermissionDenied('görünmez mod: konum yazılamaz');
    }
    const writes: { receiver: UserId; id: string; value: Record<string, unknown> | null }[] = [];
    const linkWrites: { hash: string; value: Record<string, unknown> | null }[] = [];
    const trailWrites: { receiver: UserId; id: string; point: string; value: Record<string, unknown> | null }[] = [];
    for (const [path, value] of Object.entries(map)) {
      const lm = /^\/?link_live\/([^/]+)$/.exec(path);
      if (lm) {
        linkWrites.push({ hash: lm[1] as string, value: this.checkLinkLiveWrite(lm[1] as string, value, authUid, now, path) });
        continue;
      }
      // Faz 3: çevrimdışı iz (`live_trail/{receiver}/{share_id}/{point_id}`); üst düğüme toplu yazma reddedilir.
      const tm = /^\/?live_trail\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
      if (tm) {
        const [receiver, id, point] = [tm[1] as string, tm[2] as string, tm[3] as string];
        trailWrites.push({ receiver, id, point, value: this.checkTrailWrite(receiver, id, point, value, authUid, now, path) });
        continue;
      }
      const m = /^\/?live_locations\/([^/]+)\/([^/]+)$/.exec(path);
      if (!m) throw new DemoPermissionDenied(`yazma izni yok: ${path}`);
      const receiver = m[1] as string;
      const id = m[2] as string;
      const acl = this.db.acl[id];
      if (!acl || acl.status !== 'active' || acl.sender_id !== authUid || acl.receiver_id !== receiver) {
        throw new DemoPermissionDenied(`paylaşım aktif değil: ${path}`);
      }
      if (value === null || value === undefined) {
        writes.push({ receiver, id, value: null });
        continue;
      }
      if (acl.expires_at !== undefined && acl.expires_at <= now) throw new DemoPermissionDenied(`süre doldu: ${path}`);
      const v = { ...(value as Record<string, unknown>) };
      const sv = v.server_ts as { '.sv'?: unknown } | undefined;
      if (!sv || sv['.sv'] !== SERVER_TIMESTAMP['.sv']) throw new DemoPermissionDenied('server_ts sunucu zamanı olmalı');
      v.server_ts = now;
      this.validatePacket(v, id, authUid, acl, now, path, this.db.live[receiver]?.[id] ?? null);
      writes.push({ receiver, id, value: v });
    }
    // Çok yollu yazma atomiktir: buraya kadar hiçbir yol reddedilmediyse hepsi uygulanır.
    for (const w of writes) {
      const inbox = (this.db.live[w.receiver] ??= {});
      if (w.value === null) delete inbox[w.id];
      else inbox[w.id] = w.value;
    }
    for (const w of linkWrites) {
      if (w.value === null) delete this.db.link_live[w.hash];
      else this.db.link_live[w.hash] = w.value;
    }
    for (const w of trailWrites) {
      if (w.value === null) {
        const pts = this.db.trail[w.receiver]?.[w.id];
        if (pts) delete pts[w.point];
      } else ((this.db.trail[w.receiver] ??= {})[w.id] ??= {})[w.point] = w.value;
    }
    this.commit();
  }

  /**
   * Faz 3: `database.rules.json` → `live_trail/$receiver_id/$share_id/$point_id` (yazma: ACL aktif + gönderen +
   * alıcı + süresi dolmamış; alanlar core `TRAIL_FIELDS`; `q === 1`; zaman penceresi 24 sa ve ≥ ACL `started_at`).
   */
  private checkTrailWrite(
    receiver: UserId,
    id: string,
    point: string,
    value: unknown,
    auth: UserId,
    now: EpochMs,
    path: string,
  ): Record<string, unknown> | null {
    const deny = (why: string): never => {
      throw new DemoPermissionDenied(`${why}: ${path}`);
    };
    const acl = this.db.acl[id];
    if (!acl || acl.status !== 'active' || acl.sender_id !== auth || acl.receiver_id !== receiver) deny('paylaşım aktif değil');
    const a = acl as AclRec;
    if (a.expires_at !== undefined && a.expires_at <= now) deny('süre doldu');
    if (value === null || value === undefined) return null;
    if (!/^[0-9]{13}-[0-9]{3}$/.test(point)) deny('point_id');
    const v = { ...(value as Record<string, unknown>) };
    const sv = v.server_ts as { '.sv'?: unknown } | undefined;
    if (!sv || sv['.sv'] !== SERVER_TIMESTAMP['.sv']) deny('server_ts sunucu zamanı olmalı');
    v.server_ts = now;
    for (const k of ['v', 'lat', 'lng', 'accuracy', 'timestamp', 'recorded_at', 'q', 'server_ts']) if (!(k in v)) deny(`eksik alan ${k}`);
    const allowed = new Set<string>(TRAIL_FIELDS);
    for (const k of Object.keys(v)) if (!allowed.has(k)) deny(`izinsiz alan ${k}`);
    const num = (k: string) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? (v[k] as number) : deny(`${k} sayı olmalı`));
    if (v.v !== 1 || v.q !== 1) deny('v / q');
    const lat = num('lat');
    const lng = num('lng');
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) deny('koordinat');
    const acc = num('accuracy');
    if (acc < 0 || acc > 1000) deny('accuracy');
    if ('battery_pct' in v) {
      // Faz 7 kuralı: `privacy/{auth.uid}/battery_share === true` değilse pil alanı yazılamaz.
      if (!this.batteryShareOf(auth)) deny('pil paylaşımı kapalı');
      const b = num('battery_pct');
      if (!Number.isInteger(b) || b < 0 || b > 100) deny('battery_pct');
    }
    const ts = num('timestamp');
    if (!Number.isInteger(ts) || ts < now - PACKET_LIMITS.maxQueuedSampleAgeMs || ts > now + 60_000) deny('timestamp penceresi');
    if (a.started_at !== undefined && ts < a.started_at) deny('paylaşımdan eski nokta');
    const rec = num('recorded_at');
    if (!Number.isInteger(rec) || rec < PACKET_LIMITS.minRecordedAtMs || rec > now + PACKET_LIMITS.maxRecordedAheadMs) deny('recorded_at');
    return v;
  }

  /**
   * `database.rules.json` → `link_live/$token_hash` `.write` + alan `.validate` kuralları. Dönen: yazılacak değer
   * (server_ts çözülmüş) ya da silme için null. Reddedilirse `DemoPermissionDenied` (yazmanın tamamı düşer).
   */
  private checkLinkLiveWrite(hash: string, value: unknown, auth: UserId, now: EpochMs, path: string): Record<string, unknown> | null {
    const deny = (why: string): never => {
      throw new DemoPermissionDenied(`${why}: ${path}`);
    };
    const acl = isLinkTokenHash(hash) ? this.db.link_acl[hash] : undefined;
    if (!acl || acl.status !== 'active' || acl.sender_id !== auth) deny('bağlantı aktif değil');
    const a = acl as LinkAclRec;
    if (value === null || value === undefined) return null;
    if (a.expires_at !== undefined && a.expires_at <= now) deny('bağlantının süresi doldu');
    const v = { ...(value as Record<string, unknown>) };
    const sv = v.server_ts as { '.sv'?: unknown } | undefined;
    if (!sv || sv['.sv'] !== SERVER_TIMESTAMP['.sv']) deny('server_ts sunucu zamanı olmalı');
    v.server_ts = now;
    for (const k of ['v', 'lat', 'lng', 'accuracy', 'timestamp', 'server_ts', 'sender_name', 'share_mode']) if (!(k in v)) deny(`eksik alan ${k}`);
    const allowed = new Set<string>(LINK_LIVE_FIELDS);
    for (const k of Object.keys(v)) if (!allowed.has(k)) deny(`izinsiz alan ${k}`);
    const num = (k: string) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? (v[k] as number) : deny(`${k} sayı olmalı`));
    if (v.v !== 1) deny('v');
    const lat = num('lat');
    const lng = num('lng');
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) deny('koordinat');
    const acc = num('accuracy');
    if (acc < 0 || acc > 1000) deny('accuracy');
    if ('heading' in v) {
      const h = num('heading');
      if (h < 0 || h >= 360) deny('heading');
    }
    if ('speed_mps' in v) {
      const sp = num('speed_mps');
      if (sp < 0 || sp > 120) deny('speed_mps');
    }
    if ('battery_pct' in v) {
      // Faz 7 kuralı: `privacy/{auth.uid}/battery_share === true` değilse pil alanı yazılamaz.
      if (!this.batteryShareOf(auth)) deny('pil paylaşımı kapalı');
      const b = num('battery_pct');
      if (!Number.isInteger(b) || b < 0 || b > 100) deny('battery_pct');
    }
    this.validateF3Fields(v, deny, false);
    const ts = num('timestamp');
    if (!Number.isInteger(ts) || ts > now + 60_000) deny('timestamp penceresi');
    // RTDB kuralıyla aynı: 2 dk'lık taze pencere yalnızca kuyruk dışı (q !== 1) noktalar için; kuyruk noktası her
    // yaşta "düğümden yeni" ve "paylaşımdan sonra" olmalı (eski kuyruk noktası yeni canlıyı ezmesin).
    if (v.q === 1) {
      const cur = this.db.link_live[hash];
      if (ts < now - PACKET_LIMITS.maxQueuedSampleAgeMs) deny('timestamp penceresi');
      if (cur && typeof cur.timestamp === 'number' && ts <= cur.timestamp) deny('kuyruk noktası canlı noktadan eski');
      if (a.started_at !== undefined && ts < a.started_at) deny('paylaşımdan eski nokta');
    } else if (ts < now - 120_000) deny('timestamp penceresi');
    if (typeof v.sender_name !== 'string' || v.sender_name.length < 1 || v.sender_name.length > 80) deny('sender_name');
    if (!['timed', 'until_end_of_day', 'weekly', 'indefinite'].includes(v.share_mode as string)) deny('share_mode');
    if (v.share_mode !== a.share_mode) deny('share_mode ACL ile aynı değil');
    if (a.expires_at !== undefined) {
      if (v.expires_at !== a.expires_at) deny('expires_at ACL ile aynı değil');
    } else if ('expires_at' in v) deny('süresiz bağlantıda expires_at olmamalı');
    return v;
  }

  private validatePacket(
    v: Record<string, unknown>,
    id: string,
    auth: UserId,
    acl: AclRec,
    now: EpochMs,
    path: string,
    existing: Record<string, unknown> | null,
  ): void {
    const deny = (why: string): never => {
      throw new DemoPermissionDenied(`${why}: ${path}`);
    };
    const required = ['v', 'share_id', 'sender_id', 'lat', 'lng', 'accuracy', 'activity_state', 'timestamp', 'share_mode', 'server_ts'];
    for (const k of required) if (!(k in v)) deny(`eksik alan ${k}`);
    // Faz 3: isteğe bağlı `hb`, `q`, `recorded_at` (core DELIVERED_OPTIONAL_F3_FIELDS); Faz 4: `note`, `note_exp`.
    // Faz 9: `photo_id`, `photo_exp`, `dest_name`, `dest_state`, `dest_eta` (core DELIVERED_OPTIONAL_F9_FIELDS).
    const allowed = new Set([...required, 'speed_mps', 'heading', 'battery_pct', 'is_charging', 'expires_at', 'hb', 'q', 'recorded_at', 'note', 'note_exp', 'photo_id', 'photo_exp', 'dest_name', 'dest_state', 'dest_eta']);
    for (const k of Object.keys(v)) if (!allowed.has(k)) deny(`izinsiz alan ${k}`);
    const num = (k: string) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? (v[k] as number) : deny(`${k} sayı olmalı`));
    if (v.v !== 1) deny('v');
    if (v.share_id !== id) deny('share_id');
    if (v.sender_id !== auth) deny('sender_id');
    const lat = num('lat');
    const lng = num('lng');
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) deny('koordinat');
    const acc = num('accuracy');
    if (acc < 0 || acc > 1000) deny('accuracy');
    if ('speed_mps' in v) {
      const sp = num('speed_mps');
      if (sp < 0 || sp > 120) deny('speed_mps');
    }
    if ('heading' in v) {
      const h = num('heading');
      if (h < 0 || h >= 360) deny('heading');
    }
    if ('battery_pct' in v) {
      // Faz 7 kuralı: `privacy/{auth.uid}/battery_share === true` değilse pil alanı yazılamaz.
      if (!this.batteryShareOf(auth)) deny('pil paylaşımı kapalı');
      const b = num('battery_pct');
      if (!Number.isInteger(b) || b < 0 || b > 100) deny('battery_pct');
    }
    if ('is_charging' in v && (!this.batteryShareOf(auth) || typeof v.is_charging !== 'boolean')) deny('is_charging');
    if (!['still', 'walking', 'running', 'cycling', 'automotive', 'unknown'].includes(v.activity_state as string)) deny('activity_state');
    this.validateF3Fields(v, deny, true);
    // Faz 4 (RTDB kuralı): `note` 1..60 karakter ve `note_exp` sayı; ikisi birlikte.
    if ('note' in v || 'note_exp' in v) {
      if (!('note' in v) || !('note_exp' in v)) deny('note ve note_exp birlikte olmalı');
      if (typeof v.note !== 'string' || v.note.length < 1 || v.note.length > PACKET_NOTE_MAX_CHARS) deny('note');
      num('note_exp');
    }
    this.validateF9Fields(v, deny, now);
    const ts = num('timestamp');
    if (!Number.isInteger(ts) || ts > now + 60_000) deny('timestamp penceresi');
    // Faz 3 (RTDB kuralıyla aynı): kuyruktan gelen nokta (q: 1) 24 sa'e kadar eski olabilir, ama HER YAŞTA düğümdekinden
    // yeni ve paylaşımdan sonra olmalı; 2 dk'lık taze pencere yalnızca kuyruk dışı noktalar için.
    if (v.q === 1) {
      if (ts < now - PACKET_LIMITS.maxQueuedSampleAgeMs) deny('timestamp penceresi');
      if (existing && typeof existing.timestamp === 'number' && ts <= existing.timestamp) deny('kuyruk noktası canlı noktadan eski');
      if (acl.started_at !== undefined && ts < acl.started_at) deny('paylaşımdan eski nokta');
    } else if (ts < now - 120_000) deny('timestamp penceresi');
    if (!['timed', 'until_end_of_day', 'weekly', 'indefinite'].includes(v.share_mode as string)) deny('share_mode');
    if (v.share_mode !== acl.share_mode) deny('share_mode ACL ile aynı değil');
    if (acl.expires_at !== undefined) {
      if (v.expires_at !== acl.expires_at) deny('expires_at ACL ile aynı değil');
    } else if ('expires_at' in v) deny('süresiz paylaşımda expires_at olmamalı');
  }

  /** Faz 3 alanları (`hb` 10 sn–6 sa tam sayı, `q === 1`, `recorded_at` yalnızca arkadaş paketinde). */
  private validateF3Fields(v: Record<string, unknown>, deny: (why: string) => never, withRecordedAt: boolean): void {
    const int = (k: string) => (typeof v[k] === 'number' && Number.isInteger(v[k]) ? (v[k] as number) : deny(`${k} tam sayı olmalı`));
    if ('hb' in v) {
      const hb = int('hb');
      if (hb < PACKET_LIMITS.minHeartbeatMs || hb > PACKET_LIMITS.maxHeartbeatMs) deny('hb');
    }
    if ('q' in v && v.q !== 1) deny('q');
    if ('recorded_at' in v) {
      if (!withRecordedAt) deny('izinsiz alan recorded_at');
      const r = int('recorded_at');
      if (r < PACKET_LIMITS.minRecordedAtMs || r > Date.now() + PACKET_LIMITS.maxRecordedAheadMs) deny('recorded_at');
    }
  }

  // --- okuma (dinleyiciler) ----------------------------------------------------------------------

  /** `users/{uid}` (yalnızca sahibi okur). Faz 6: cinsiyet, avatar (yerel adrese çözülmüş), sürüm, favoriler. */
  profileOf(uid: UserId): UserProfile | null {
    const u = this.db.users[uid];
    if (!u) return null;
    const main = this.avatars.resolve(u.avatar_url);
    return {
      user_id: uid,
      display_name: u.display_name,
      avatar_url: main,
      invite_code: u.invite_code,
      created_at: u.created_at,
      rtdb_instance: 0,
      gender: u.gender ?? null,
      avatar_thumb_url: main ? (this.avatars.resolve(u.avatar_thumb_url) ?? main) : null,
      avatar_version: main ? (u.avatar_version ?? null) : null,
      favorite_ids: [...(u.favorite_ids ?? [])],
      invisible: u.invisible ?? null,
      consent: u.consent ?? null,
      privacy: u.privacy ?? null,
      contact_prefs: { ...(u.contact_prefs ?? {}) },
    };
  }

  friendshipsOf(uid: UserId): FriendshipRec[] {
    return Object.values(this.db.friendships)
      .filter((f) => (f.status === 'accepted' && f.member_ids.includes(uid)) || (f.status === 'pending' && f.target_id === uid))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((f) => ({
        ...f,
        member_profiles: Object.fromEntries(Object.entries(f.member_profiles).map(([m, p]) => [m, this.resolvedProfile(p)])),
      }));
  }

  outgoingRequestsOf(uid: UserId): { id: string; via: 'invite_code' | 'phone'; label: string; created_at: EpochMs; expires_at: EpochMs }[] {
    return Object.values(this.db.outgoing[uid] ?? {}).map((o) => ({ id: o.id, via: o.via, label: o.label, created_at: o.created_at, expires_at: o.expires_at }));
  }

  sharesWhere(field: 'sender_id' | 'receiver_id', uid: UserId): ShareRec[] {
    return Object.values(this.db.shares)
      .filter((s) => s[field] === uid)
      .sort((a, b) => a.share_id.localeCompare(b.share_id));
  }

  inboxOf(uid: UserId): Record<string, Record<string, unknown>> {
    return this.db.live[uid] ?? {};
  }

  /** Faz 3: `live_trail/{uid}` (okuma kuralı: yalnızca alıcı). */
  trailOf(uid: UserId): Record<string, Record<string, Record<string, unknown>>> {
    return this.db.trail[uid] ?? {};
  }

  /** Faz 3: push aboneliği (FCM token kaydı karşılığı). Dönen fonksiyon aboneliği kapatır. */
  subscribePush(uid: UserId, cb: (m: DemoPushMessage) => void): () => void {
    const set = this.pushListeners.get(uid) ?? new Set();
    set.add(cb);
    this.pushListeners.set(uid, set);
    return () => {
      set.delete(cb);
    };
  }

  /** Faz 15: kişi tercihiyle bastırılan push sayısı (panel gösterir). */
  contactDropped = 0;

  private push(uid: UserId, original: DemoPushMessage): void {
    // Faz 15: backend `sendPushToUser` ile aynı kural (rutin düşer, doğrudan sessiz, öne çıkan özel sesle).
    const from = pushSenderOf(original.data as unknown as PushData);
    const pref = from ? parseContactPrefs(this.db.users[uid]?.contact_prefs)[from] : undefined;
    const d = contactDelivery(original.data.type as PushData['type'], pref, Date.now());
    if (d.kind === 'drop') {
      this.contactDropped++;
      this.commit();
      return;
    }
    const m: DemoPushMessage = d.kind === 'as_is' ? original : { ...original, data: { ...original.data, cn: d.kind === 'quiet' ? 'quiet' : `hi:${d.sound}` } };
    const set = this.pushListeners.get(uid);
    if (!set || set.size === 0) return;
    // FCM gecikmesi
    setTimeout(() => {
      for (const cb of [...set]) {
        try {
          cb(clone(m));
        } catch {
          // dinleyici hatası sunucuyu etkilemez
        }
      }
    }, randomBetween(250, 700));
  }

  /** Firestore `link_shares where sender_id == uid` (kural: yalnızca gönderen okur). */
  linksWhere(uid: UserId): LinkRec[] {
    return Object.values(this.db.links)
      .filter((l) => l.sender_id === uid)
      .sort((a, b) => a.started_at - b.started_at || a.link_id.localeCompare(b.link_id));
  }

  /** `link_live/$token_hash` `.read` kuralı: kimlik gerekmez; ACL aktif ve süresi dolmamış olmalı. */
  private linkReadAllowed(hash: string, now: EpochMs): boolean {
    if (!isLinkTokenHash(hash)) return false;
    const acl = this.db.link_acl[hash];
    return !!acl && acl.status === 'active' && (acl.expires_at === undefined || acl.expires_at > now);
  }

  /**
   * Token sahibinin RTDB dinleyicisi (`onValue(link_live/{hash})`). İzin yoksa (ya da sonradan kalkarsa:
   * mezar taşı, süre dolumu) dinleyici `permission_denied` ile iptal edilir; izin varken düğüm silinirse `null`.
   */
  listenLinkLive(hash: string, onValue: (v: Record<string, unknown> | null) => void, onDenied: () => void): () => void {
    let open = true;
    this.linkListeners++;
    this.commit();
    const close = () => {
      if (!open) return;
      open = false;
      this.linkListeners--;
      unsub();
      this.commit();
    };
    const unsub = this.subscribe(
      () => (this.linkReadAllowed(hash, Date.now()) ? { ok: true as const, value: this.db.link_live[hash] ?? null } : { ok: false as const }),
      (r) => {
        if (!open) return;
        if (r.ok) onValue(r.value);
        else {
          close();
          onDenied();
        }
      },
    );
    return close;
  }

  // --- callable'lar ----------------------------------------------------------------------------

  async call(name: string, payload: unknown, authUid: UserId | null, authDsid: string | null = null): Promise<unknown> {
    await new Promise((r) => setTimeout(r, randomBetween(150, 400)));
    // Faz 6: widget uzantısı / AppWidget alıcısı oturumsuz çağırır; yetki = token (op_id token başına).
    if (name === 'widget_quick_share') {
      const r = this.widgetQuickShareCall(payload, Date.now());
      this.commit();
      return clone(r);
    }
    if (!authUid) fail('unauthenticated');
    const uid = authUid as UserId;
    // Faz 10 cihaz kapısı (backend `deviceGate`): kapatılan cihaz / ilk kayıttan sonra dsid'siz belirteç; onaydan ÖNCE.
    if (!(DEVICE_GATE_EXEMPT as readonly string[]).includes(name) && this.f10Revoked(uid, authDsid)) fail(authDsid ? 'session_revoked' : 'device_registration_required');
    this.callDsid = authDsid;
    // Faz 8 onay ön kapısı (backend `consentGate`): koruyucu işlemler ve user_bootstrap muaf; op tekrarından ÖNCE.
    if (!consentExemptCall(name, payload) && consentRequired(this.db.users[uid]?.consent)) fail('consent_required');
    const opId = (payload as { op_id?: unknown } | null)?.op_id;
    const opKey = typeof opId === 'string' ? `${uid}:${name}:${opId}` : null;
    const now = Date.now();
    const replay = opKey ? this.db.ops[opKey] : undefined;
    // Faz 6: token üretimi op kaydına girmez; her çağrı (aynı op_id dahil) yeni token verir (backend ile aynı).
    if (name === 'widget_token_issue') {
      const r = this.widgetTokenIssueCall(payload, uid, now);
      this.commit();
      return clone(r);
    }
    if (opKey && replay) {
      if (name !== 'link_share_create') return clone(replay.response);
      // Yanıtı kaybolan create: düz token saklanmadığı için token YENİLENİR (backend ile aynı).
      const renewed = this.linkCreateReplay(replay.response, uid, now);
      this.db.ops[opKey] = { at: replay.at, response: storedLinkCreate(renewed) };
      this.commit();
      return clone(renewed);
    }
    const response = this.dispatch(name, payload, uid, now);
    // Op kaydına düz token ve URL GİRMEZ.
    if (opKey) this.db.ops[opKey] = { at: now, response: name === 'link_share_create' ? storedLinkCreate(response as LinkShareCreateResponse) : clone(response) };
    this.commit();
    return clone(response);
  }

  private dispatch(name: string, payload: unknown, uid: UserId, now: EpochMs): unknown {
    switch (name) {
      case 'user_bootstrap':
        return this.userBootstrap(payload, uid, now);
      case 'share_start':
        return this.shareStartCall(payload, uid, now);
      case 'share_extend':
        return this.shareExtendCall(payload, uid, now);
      case 'share_stop':
        return this.shareStopCall(payload, uid, now);
      case 'share_revoke':
        return this.shareRevokeCall(payload, uid, now);
      case 'friend_request_send':
        return this.friendRequestSend(payload, uid, now);
      case 'friend_request_respond':
        return this.friendRequestRespond(payload, uid, now);
      case 'friend_request_cancel':
        return this.friendRequestCancel(payload, uid, now);
      case 'friendship_remove':
        return this.friendshipRemove(payload, uid, now);
      case 'invite_code_regenerate':
        return this.inviteCodeRegenerate(uid, now);
      case 'link_share_create':
        return this.linkShareCreate(payload, uid, now);
      case 'link_share_extend':
        return this.linkShareExtend(payload, uid, now);
      case 'link_share_stop':
        return this.linkShareStop(payload, uid, now);
      case 'route_compute':
        return this.routeCompute(payload, uid, now);
      case 'geocode_reverse':
        return this.geocodeReverse(payload, uid, now);
      case 'battery_low_notify':
        return this.batteryLowNotify(payload, uid, now);
      // Faz 4
      case 'ping_send':
        return this.pingSendCall(payload, uid, now);
      case 'place_note_upsert':
        return this.placeNoteUpsertCall(payload, uid, now);
      case 'place_note_delete':
        return this.placeNoteDeleteCall(payload, uid, now);
      case 'emergency_contacts_set':
        return this.emergencyContactsSetCall(payload, uid, now);
      case 'sos_send':
        return this.sosSendCall(payload, uid, now);
      case 'sos_update':
        return this.sosUpdateCall(payload, uid, now);
      case 'sos_resolve':
        return this.sosResolveCall(payload, uid, now);
      case 'sos_ack':
        return this.sosAckCall(payload, uid, now);
      // Faz 5
      case 'zone_upsert':
        return this.zoneUpsertCall(payload, uid, now);
      case 'zone_delete':
        return this.zoneDeleteCall(payload, uid, now);
      case 'zone_event_report':
        return this.zoneEventReportCall(payload, uid, now);
      case 'meetup_suggest':
        return this.meetupSuggestCall(payload, uid, now);
      case 'meetup_share':
        return this.meetupShareCall(payload, uid, now);
      case 'meetup_respond':
        return this.meetupRespondCall(payload, uid, now);
      case 'meetup_cancel':
        return this.meetupCancelCall(payload, uid, now);
      // Faz 6
      case 'favorites_set':
        return this.favoritesSetCall(payload, uid, now);
      // Faz 15
      case 'contact_pref_set':
        return this.contactPrefSetCall(payload, uid, now);
      case 'widget_token_revoke':
        return this.widgetTokenRevokeCall(payload, uid, now);
      // Faz 8
      case 'permission_request_send':
        return this.permissionRequestSendCall(payload, uid, now);
      case 'permission_request_respond':
        return this.permissionRequestRespondCall(payload, uid, now);
      case 'permission_set':
        return this.permissionSetCall(payload, uid, now);
      case 'invisible_set':
        return this.invisibleSetCall(payload, uid, now);
      case 'consent_accept':
        return this.consentAcceptCall(payload, uid, now);
      case 'consent_withdraw':
        return this.consentWithdrawCall(payload, uid, now);
      // Konum İste
      case 'location_request_send':
        return this.locationRequestSendCall(payload, uid, now);
      case 'location_request_respond':
        return this.locationRequestRespondCall(payload, uid, now);
      case 'location_request_cancel':
        return this.locationRequestCancelCall(payload, uid, now);
      // Faz 7
      case 'event_create':
        return this.eventCreateCall(payload, uid, now);
      case 'event_respond': {
        const d = this.parse(EventRespondRequestSchema, payload);
        return this.mutateEvent(d.event_id, uid, now, { type: 'respond', status: d.status, note: d.note, venue_option_id: d.venue_option_id, time_option_id: d.time_option_id });
      }
      case 'event_finalize': {
        const d = this.parse(EventFinalizeRequestSchema, payload);
        return this.mutateEvent(d.event_id, uid, now, { type: 'finalize', venue_option_id: d.venue_option_id, time_option_id: d.time_option_id });
      }
      case 'event_options_set': {
        const d = this.parse(EventOptionsSetRequestSchema, payload);
        return this.mutateEvent(d.event_id, uid, now, { type: 'options_set', venues: d.venues, minutes: d.minutes });
      }
      case 'event_update': {
        const d = this.parse(EventUpdateRequestSchema, payload);
        return this.mutateEvent(d.event_id, uid, now, {
          type: 'update',
          ...(d.title !== undefined ? { title: d.title } : {}),
          ...(d.description !== undefined ? { description: d.description } : {}),
          ...(d.date !== undefined ? { date: d.date } : {}),
        });
      }
      case 'event_invite_add':
        return this.eventInviteAddCall(payload, uid, now);
      case 'event_cancel': {
        const d = this.parse(EventCancelRequestSchema, payload);
        return this.mutateEvent(d.event_id, uid, now, { type: 'cancel' });
      }
      case 'privacy_settings_set':
        return this.privacySettingsSetCall(payload, uid, now);
      case 'movement_report':
        return this.movementReportCall(payload, uid, now);
      // Faz 9
      case 'proof_create':
        return this.proofCreateCall(payload, uid, now);
      case 'proof_get':
        return this.proofGetCall(payload, uid, now);
      case 'proof_delete':
        return this.proofDeleteCall(payload, uid, now);
      case 'approach_report':
        return this.approachReportCall(payload, uid, now);
      case 'safe_return_start':
        return this.safeReturnStartCall(payload, uid, now);
      case 'safe_return_update': {
        const d = this.parse(SafeReturnUpdateRequestSchema, payload);
        return this.mutateSafeReturn(d.safe_return_id, uid, now, { type: 'update', fix: { ...d.fix, timestamp: Math.min(d.fix.timestamp, now) } });
      }
      case 'safe_return_check_in': {
        const d = this.parse(SafeReturnCheckInRequestSchema, payload);
        return this.mutateSafeReturn(d.safe_return_id, uid, now, { type: 'check_in', reason: d.reason }, d.fix ? { ...d.fix, timestamp: Math.min(d.fix.timestamp, now) } : null);
      }
      case 'safe_return_extend': {
        const d = this.parse(SafeReturnIdRequestSchema, payload);
        return this.mutateSafeReturn(d.safe_return_id, uid, now, { type: 'extend' });
      }
      case 'safe_return_cancel': {
        const d = this.parse(SafeReturnIdRequestSchema, payload);
        return this.mutateSafeReturn(d.safe_return_id, uid, now, { type: 'cancel' });
      }
      // Faz 10
      case 'device_register':
        return this.deviceRegisterCall(payload, uid, now);
      case 'device_second_factor_send':
        return this.deviceSecondFactorSendCall(payload, uid, now);
      case 'device_second_factor_verify':
        return this.deviceSecondFactorVerifyCall(payload, uid, now);
      case 'device_heartbeat':
        return this.deviceHeartbeatCall(payload, uid, this.callDsid, now);
      case 'device_revoke':
        return this.deviceRevokeCall(payload, uid, this.callDsid, now);
      case 'device_sign_out':
        return this.deviceSignOutCall(uid, this.callDsid, now);
      case 'recovery_channel_start':
        return this.recoveryStartCall(payload, uid, now);
      case 'recovery_channel_verify':
        return this.recoveryVerifyCall(payload, uid, now);
      case 'recovery_channel_remove':
        return this.recoveryRemoveCall(uid, now);
      case 'account_migration_manifest':
        return this.migrationManifestCall(uid, now);
      default:
        return fail('invalid_argument', `Demo sunucusunda yok: ${name}`);
    }
  }

  private parse<S extends z.ZodType>(schema: S, payload: unknown): z.output<S> {
    const r = schema.safeParse(payload);
    if (!r.success) fail('invalid_argument');
    return (r as { data: z.output<S> }).data;
  }

  /**
   * Faz 6 (backend `userBootstrap`): `gender` profil OLUŞTURULURKEN zorunlu. Demo hesabı tohumda adsız hazır
   * bekler; bu yüzden "oluşturma" = kayıt yok YA DA ilk kez ad veriliyor (ad ekranı). Sonraki çağrılarda verilmezse
   * mevcut değer kalır (eski hesapta `null` → uygulama cinsiyet seçimi ister), `null` şemada reddedilir.
   * `avatar_url` / `avatar_thumb_url`: demo kovasındaki `avatars/{uid}/...` adresi, küçük boy aynı sürümün `_160`
   * kardeşi; `avatar_url: null` fotoğrafı kaldırır. Değişen ad / fotoğraf / cinsiyet arkadaş kopyalarına yayılır.
   */
  private userBootstrap(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(
      z
        .object({
          op_id: z.uuid().optional(),
          display_name: z.string().trim().min(1).max(40).optional(),
          time_zone: z.string().min(1).max(64),
          avatar_url: z.url({ protocol: /^https$/ }).max(2048).nullable().optional(),
        })
        .extend(ProfileFieldsF6Schema.shape),
      payload,
    );
    if (data.avatar_url) this.assertAvatarUrl(data.avatar_url, uid, 'main');
    if (data.avatar_thumb_url) this.assertAvatarUrl(data.avatar_thumb_url, uid, 'thumb');
    if (checkAvatarPair(data.avatar_url, data.avatar_thumb_url, uid) !== 'ok') fail('invalid_argument', 'Küçük avatar ana avatarla eşleşmiyor');
    let u = this.db.users[uid];
    const creating = !u || (data.display_name !== undefined && !u.display_name.trim() && u.gender === null);
    const g = resolveProfileGender(isGender(u?.gender) ? (u?.gender ?? null) : null, data.gender, creating);
    if (!g.ok) return fail('gender_required');
    const created = !u;
    if (!u) u = this.addUser(uid, '', this.randomInviteCode(), now);
    u.time_zone = data.time_zone;
    let changed = false;
    if (data.display_name && data.display_name !== u.display_name) {
      u.display_name = data.display_name;
      changed = true;
    }
    if (g.changed) {
      u.gender = g.gender;
      changed = true;
    }
    if (data.avatar_url !== undefined) {
      const thumb = data.avatar_url ? (data.avatar_thumb_url ?? null) : null;
      const version = data.avatar_url ? (parseAvatarObjectPath(avatarObjectPathFromUrl(data.avatar_url) ?? '')?.version ?? null) : null;
      if (data.avatar_url !== u.avatar_url || thumb !== u.avatar_thumb_url) {
        const oldVersion = u.avatar_version;
        u.avatar_url = data.avatar_url;
        u.avatar_thumb_url = thumb;
        u.avatar_version = version;
        changed = true;
        // Önceki sürümün iki nesnesi silinir (en iyi çaba; backend `deleteAvatarObjects`).
        if (oldVersion !== null && oldVersion !== version) {
          const old = avatarObjectPaths(uid, oldVersion);
          this.avatars.remove(old.main, 'server');
          this.avatars.remove(old.thumb, 'server');
        }
      }
    }
    if (changed) {
      // Kabul edilmiş arkadaşlıklardaki profil kopyaları güncellenir (bekleyen istek kopyası yalnızca ad).
      for (const f of Object.values(this.db.friendships)) {
        if (!f.member_profiles[uid]) continue;
        f.member_profiles[uid] = f.status === 'accepted' ? this.publicProfile(uid) : this.pendingProfile(uid);
      }
    }
    return { user: this.profileOf(uid), created, server_now: now };
  }

  /** Backend `assertAvatarUrl`: yalnızca demo kovasındaki `avatars/{uid}/{sürüm}(_160).jpg` (serbest https yok). */
  private assertAvatarUrl(url: string, uid: UserId, kind: 'main' | 'thumb'): void {
    const m = /^https:\/\/([^/?#:@]+)\/v0\/b\/([^/?#]+)\/o\/([^/?#]+)(?:\?[^#]*)?$/.exec(url);
    if (!m || m[1] !== DEMO_STORAGE_HOST || decodeURIComponent(m[2] ?? '') !== DEMO_STORAGE_BUCKET) fail('invalid_argument', 'Avatar adresi geçersiz');
    const ref = parseAvatarObjectPath(avatarObjectPathFromUrl(url) ?? '');
    if (!ref || ref.uid !== uid || ref.thumb !== (kind === 'thumb')) fail('invalid_argument', 'Avatar adresi geçersiz');
  }

  private shareStartCall(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(ShareStartRequestSchema, payload);
    if (isInvisible(this.db.users[uid])) fail('invisible_mode');
    let resolved: { share_mode: ShareMode; expires_at: EpochMs | null };
    try {
      resolved = resolveDuration(data.duration, now, offsetFnForTimeZone(data.time_zone));
    } catch (e) {
      if (e instanceof DurationError) fail('invalid_duration', e.message);
      throw e;
    }
    const sessionId = uuidV4();
    const started: ShareRec[] = [];
    const skipped: UserId[] = [];
    const needsGrant: UserId[] = [];
    for (const r of [...new Set(data.receiver_ids)]) {
      if (!this.areFriends(uid, r)) {
        skipped.push(r);
        continue;
      }
      // Faz 8: alıcıda `location_view` yoksa bayrakla aynı işlemde yazılır (`share`), değilse yalnızca çağırana döner.
      if (!hasGrant(this.grantOf(uid, r), 'location_view')) {
        if (!data.grant_location_view) {
          needsGrant.push(r);
          continue;
        }
        this.grantScope(uid, r, 'location_view', 'share', now);
      }
      started.push(this.startShare(uid, r, sessionId, resolved.share_mode, resolved.expires_at, now));
    }
    return { session_id: sessionId, shares: started.map((s) => this.toView(s)), skipped_receiver_ids: skipped, needs_grant_receiver_ids: needsGrant, server_now: now };
  }

  private shareExtendCall(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(ShareExtendRequestSchema, payload);
    if (isInvisible(this.db.users[uid])) fail('invisible_mode');
    const active = Object.values(this.db.shares).filter((s) => s.sender_id === uid && s.session_id === data.session_id && s.status === 'active');
    if (active.length === 0) fail('share_not_active');
    // Faz 8: uzatma da paylaşımdır; alıcı başına izin yeniden doğrulanır.
    const allowed = active.filter((s) => canShareLocation(this.pair(uid, s.receiver_id)));
    if (allowed.length === 0) fail('not_permitted');
    const extendable = allowed.filter((s) => canExtend(s, now));
    if (extendable.length === 0) {
      if (allowed.some((s) => s.expires_at !== null && s.expires_at <= now)) fail('already_expired');
      fail('invalid_duration', 'Süresiz paylaşım uzatılamaz');
    }
    for (const s of extendable) {
      const r = extendExpiry(s, data.minutes, now);
      s.share_mode = r.share_mode;
      s.expires_at = r.expires_at;
      s.version += 1;
      s.extended_count += 1;
      s.updated_at = now;
      this.mirrorAcl(s);
    }
    const first = extendable[0] as ShareRec;
    return {
      session_id: data.session_id,
      shares: extendable.map((s) => this.toView(s)),
      expires_at: Math.max(...extendable.map((s) => s.expires_at as number)),
      share_mode: first.share_mode,
      server_now: now,
    };
  }

  private shareStopCall(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(ShareStopRequestSchema, payload);
    const only = data.receiver_ids ? new Set(data.receiver_ids) : null;
    const targets = Object.values(this.db.shares).filter((s) => s.sender_id === uid && s.session_id === data.session_id && (!only || only.has(s.receiver_id)));
    for (const s of targets) {
      const reason: ShareEndReason = s.expires_at !== null && s.expires_at <= now ? 'expired' : 'stopped_by_sender';
      this.endShare(s, reason, now);
    }
    return { session_id: data.session_id, shares: targets.map((s) => this.toView(s)), server_now: now };
  }

  private shareRevokeCall(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(ShareRevokeRequestSchema, payload);
    if (data.sender_id === uid) fail('invalid_argument');
    const id = shareId(data.sender_id, uid);
    const s = this.db.shares[id];
    if (s) this.endShare(s, 'revoked_by_receiver', now);
    return { share_id: id, status: 'ended', server_now: now };
  }

  private friendRequestSend(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(FriendRequestSendSchema, payload);
    let target: UserRec | undefined;
    let label: string;
    if (data.via === 'invite_code') {
      const code = normalizeInviteCode(data.invite_code);
      if (!code) return fail('invalid_argument');
      label = formatInviteCode(code);
      const known = this.db.invites[code];
      // Demo: tanınmayan her geçerli kod yeni (sanal) bir kişiye aittir.
      target = known ? this.db.users[known] : this.createVirtualUser(code, now);
    } else {
      label = maskPhone(data.phone_e164);
      target = this.createVirtualUser(this.randomInviteCode(), now);
    }
    const response = { status: 'sent' as const, server_now: now };
    if (!target || target.uid === uid) return response;
    const fid = friendshipId(uid, target.uid);
    const existing = this.db.friendships[fid];
    if (existing?.status === 'pending' && existing.requested_by === target.uid) {
      // Karşılıklı istek: hemen kabul.
      this.acceptFriendship(existing, now);
      return response;
    }
    const oid = stableHex32(`${uid}|${data.via}|${data.via === 'invite_code' ? label : data.phone_e164}`);
    let friendship: string | null = null;
    if (!existing) {
      const f: FriendshipRec = {
        id: fid,
        member_ids: sortedPair(uid, target.uid),
        status: 'pending',
        requested_by: uid,
        via: data.via,
        member_profiles: { [uid]: this.pendingProfile(uid) },
        created_at: now,
        updated_at: now,
        target_id: target.uid,
        accepted_at: null,
      };
      this.db.friendships[fid] = f;
      friendship = fid;
    } else if (existing.status === 'pending' && existing.requested_by === uid) friendship = fid;
    (this.db.outgoing[uid] ??= {})[oid] = {
      id: oid,
      via: data.via,
      label,
      created_at: now,
      expires_at: now + OUTGOING_TTL_MS,
      friendship_id: friendship,
      auto_accept_at: friendship ? now + AUTO_ACCEPT_MS : null,
    };
    return response;
  }

  private friendRequestRespond(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(FriendRequestRespondSchema, payload);
    const f = this.db.friendships[data.friendship_id];
    if (!f || f.status !== 'pending' || f.target_id !== uid) return { friendship_id: data.friendship_id, status: data.accept ? 'accepted' : 'declined', server_now: now };
    if (data.accept) this.acceptFriendship(f, now);
    else {
      delete this.db.friendships[f.id];
      const list = this.db.outgoing[f.requested_by];
      if (list) for (const o of Object.values(list)) if (o.friendship_id === f.id) o.friendship_id = null;
    }
    return { friendship_id: f.id, status: data.accept ? 'accepted' : 'declined', server_now: now };
  }

  private friendRequestCancel(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(z.object({ op_id: z.uuid(), outgoing_id: z.string().regex(/^[0-9a-f]{32}$/) }), payload);
    const list = this.db.outgoing[uid];
    const o = list?.[data.outgoing_id];
    if (list && o) {
      delete list[o.id];
      const f = o.friendship_id ? this.db.friendships[o.friendship_id] : undefined;
      if (f && f.status === 'pending' && f.requested_by === uid) delete this.db.friendships[f.id];
    }
    return { outgoing_id: data.outgoing_id, status: 'cancelled', server_now: now };
  }

  private friendshipRemove(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(z.object({ op_id: z.uuid(), friendship_id: z.string().min(1).max(300) }), payload);
    const f = this.db.friendships[data.friendship_id];
    const response = { friendship_id: data.friendship_id, status: 'removed' as const, server_now: now };
    if (!f || !f.member_ids.includes(uid)) return response;
    const other = otherMember(f, uid);
    delete this.db.friendships[f.id];
    // Faz 4: iki tarafın acil kişi listesinden de çıkar.
    for (const [a, b] of [[uid, other], [other, uid]] as const) {
      const list = this.db.emergency[a];
      if (list) this.db.emergency[a] = list.filter((x) => x !== b);
      // Faz 6: iki tarafın favori listesinden de çıkar.
      const ua = this.db.users[a];
      if (ua) ua.favorite_ids = (ua.favorite_ids ?? []).filter((x) => x !== b);
      // Faz 5: iki tarafın bölge kurallarından karşı taraf çıkarılır (alıcısız kural silinir).
      this.dropZoneRecipient(a, b, now);
      // Faz 8: karşı taraf aktif SOS'un alıcılarından çıkar.
      this.pruneSosRecipients(a, (r) => r !== b, now);
    }
    for (const id of [shareId(uid, other), shareId(other, uid)]) {
      const s = this.db.shares[id];
      if (s) this.endShare(s, 'friendship_removed', now);
    }
    // Konum İste: iki yöndeki bekleyen istek iptal.
    for (const id of [locationRequestId(uid, other), locationRequestId(other, uid)]) {
      const r = this.db.loc_requests[id];
      if (r && r.status === 'pending') Object.assign(r, { status: 'cancelled', responded_at: now, updated_at: now });
    }
    // Faz 8: iki yöndeki izin belgeleri silinir.
    this.dropPairGrants(uid, other);
    // Faz 7: birinin sahibi, diğerinin davetlisi olduğu etkin etkinliklerden davetli çıkar.
    this.removePairFromEvents(uid, other, now);
    return response;
  }

  private inviteCodeRegenerate(uid: UserId, now: EpochMs) {
    const u = this.db.users[uid];
    if (!u) return fail('unauthenticated');
    delete this.db.invites[u.invite_code];
    u.invite_code = this.randomInviteCode();
    this.db.invites[u.invite_code] = uid;
    return { invite_code: u.invite_code, server_now: now };
  }

  // --- Faz 3: düşük pil bildirimi -----------------------------------------------------------------

  /** `battery_low_notify` (backend `handlers/battery.ts`): oturumun göndereni ve aktif paylaşımı olmalı. */
  private batteryLowNotify(payload: unknown, uid: UserId, now: EpochMs): BatteryLowNotifyResponse {
    const req = this.parse(BatteryLowNotifyRequestSchema, payload);
    const shares = Object.values(this.db.shares).filter(
      (s) => s.sender_id === uid && s.session_id === req.session_id && s.status === 'active' && (s.expires_at === null || s.expires_at > now),
    );
    if (shares.length === 0) fail('share_not_active');
    // Faz 7: pil paylaşımı kapalıysa (varsayılan) alıcıya düşük pil bildirimi GİTMEZ; tetikleyici durumu değişmez.
    if (!this.batteryShareOf(uid)) {
      return { status: 'suppressed', armed: this.db.battery_alerts[`${uid}_${req.session_id}`]?.state.armed ?? true, receivers: 0, server_now: now };
    }
    return this.applyBatteryAlert(uid, req.session_id, req.battery_pct, req.is_charging ?? false, shares, now);
  }

  /**
   * Sunucu aynı saf tetikleyiciyi (core `lowBatteryTrigger`) oturum durumuyla uygular: düşüş başına bir kez, 30 dk
   * tak-çıkar koruması, oturum başına 24 sa'te ≤ 6. Bildirim alıcı başına; metin core `lowBatteryPushText`.
   */
  private applyBatteryAlert(uid: UserId, sessionId: string, pct: number, charging: boolean, shares: ShareRec[], now: EpochMs): BatteryLowNotifyResponse {
    const key = `${uid}_${sessionId}`;
    const prev = this.db.battery_alerts[key] ?? null;
    const r = lowBatteryTrigger(prev?.state ?? null, pct, charging, now);
    const sent = (prev?.sent ?? []).filter((t) => t > now - DAY);
    let status: BatteryLowNotifyResponse['status'] = 'noop';
    let receivers = 0;
    if (r.fire) {
      if (sent.length >= 6) status = 'suppressed';
      else {
        status = 'notified';
        sent.push(now);
        const name = this.db.users[uid]?.display_name ?? '';
        const text = lowBatteryPushText(name, pct);
        const data: Extract<PushData, { type: 'battery_low' }> = { type: 'battery_low', share_id: '', battery_pct: String(Math.round(pct)) };
        for (const s of shares) {
          receivers++;
          this.push(s.receiver_id, { notification: text, data: { ...data, share_id: s.share_id } });
        }
        if (uid === DEMO_ME) {
          this.db.battery_notice = {
            at: now,
            pct: Math.round(pct),
            receivers: shares.map((s) => this.db.users[s.receiver_id]?.display_name ?? s.receiver_id),
            title: text.title,
            body: text.body,
          };
        }
      }
    } else if (prev && !prev.state.armed && r.state.armed) status = 'rearmed';
    else if (pct <= 15 && !charging) status = 'suppressed';
    this.db.battery_alerts[key] = { uid, session_id: sessionId, state: r.state, sent };
    return { status, armed: r.state.armed, receivers, server_now: now };
  }

  // --- Faz 4: ping, notlar, SOS -----------------------------------------------------------------

  /** Süpürücü (her saniye): süresi geçen ping / yer notu silinir, 24 sa'i aşan SOS `timeout`, bot "Gördüm"leri. */
  private sweepPhase4(now: EpochMs): boolean {
    let changed = false;
    for (const [to, inbox] of Object.entries(this.db.ping_inbox)) {
      for (const [id, p] of Object.entries(inbox)) {
        if (typeof p.expires_at === 'number' && p.expires_at <= now) {
          delete inbox[id];
          changed = true;
        }
      }
      if (Object.keys(inbox).length === 0) delete this.db.ping_inbox[to];
    }
    for (const n of Object.values(this.db.place_notes)) {
      if (n.expires_at <= now) {
        delete this.db.place_notes[n.note_id];
        changed = true;
      }
    }
    for (const a of Object.values(this.db.sos)) {
      if (a.status === 'active' && now - a.created_at > SOS_LIMITS.activeMaxMs) {
        this.resolveSos(a, 'timeout', now, false);
        changed = true;
      } else if (a.status === 'resolved' && a.resolved_at !== null && now - a.resolved_at > 2 * DAY) {
        delete this.db.sos[a.sos_id];
        changed = true;
      }
    }
    for (const [key, at] of Object.entries(this.db.sos_auto_ack)) {
      if (at > now) continue;
      delete this.db.sos_auto_ack[key];
      const [sosId, who] = key.split('|');
      const a = sosId ? this.db.sos[sosId] : undefined;
      if (a && who && a.status === 'active') this.ackSos(a, who, now);
      changed = true;
    }
    return changed;
  }

  private nameOf(uid: UserId): string {
    return this.db.users[uid]?.display_name || 'Arkadaşın';
  }

  private pingSendCall(payload: unknown, uid: UserId, now: EpochMs): PingSendResponse {
    const req = this.parse(PingSendRequestSchema, payload);
    return this.pingSendNow(uid, req, now);
  }

  /** Backend `ping_send`: arkadaşlık (sızdırmadan `not_friends`), soğuma, saatlik tavan, eski konum → null. */
  private pingSendNow(
    from: UserId,
    req: { to: UserId; kind: PingKind; location: { lat: number; lng: number; accuracy: number; timestamp: number } | null; eta_s: number | null },
    now: EpochMs,
  ): PingSendResponse {
    if (req.to === from || !this.areFriends(from, req.to)) fail('not_friends');
    // Faz 8: alıcının bana `ping` izni şart; konum yalnızca `location_view` (ben → o) varken ve görünürken.
    const access = this.pair(from, req.to);
    if (!canPing(access)) fail('not_permitted');
    const pairKey = `${from}_${req.to}`;
    const last = this.db.ping_pair[pairKey];
    if (last !== undefined && now - last < PING_LIMITS.perPairCooldownMs) fail('rate_limited');
    const hourKey = `${from}_${pingHourBucket(now)}`;
    const count = this.db.ping_hour[hourKey] ?? 0;
    if (count >= PING_LIMITS.perUserPerHour) fail('rate_limited');
    // "Yoldayım" ETA'sı da konumdan türer: konumla aynı koşulda (location_view ∧ görünür) kalır.
    const locationAllowed = pingLocationAllowed(access);
    const location = req.location && req.location.timestamp >= now - PING_LIMITS.maxLocationAgeMs && locationAllowed ? req.location : null;
    const etaS = locationAllowed && req.kind === 'on_way' ? req.eta_s : null;
    const ping_id = `p${randomHex32().slice(0, 19)}`;
    const expires_at = now + PING_LIMITS.ttlMs;
    // RTDB null saklamaz: boş alanlar yazılmaz (okuma tarafı null yapar).
    const rec: Record<string, unknown> = { ping_id, from, kind: req.kind, sent_at: now, expires_at };
    if (location) rec.location = location;
    if (etaS !== null) rec.eta_s = etaS;
    (this.db.ping_inbox[req.to] ??= {})[ping_id] = rec;
    this.db.ping_pair[pairKey] = now;
    this.db.ping_hour[hourKey] = count + 1;
    const data: Extract<PushData, { type: 'ping' }> = { type: 'ping', ping_id, from, kind: req.kind };
    this.push(req.to, { notification: pingPushText(this.nameOf(from), req.kind, etaS), data });
    return { ping_id, expires_at, server_now: now };
  }

  pingInboxOf(uid: UserId): Record<string, Record<string, unknown>> {
    return this.db.ping_inbox[uid] ?? {};
  }

  /** RTDB kuralı: yalnızca alıcı kendi kutusundan SİLER. */
  deletePing(uid: UserId, pingId: string, authUid: UserId | null): void {
    if (!authUid || authUid !== uid) throw new DemoPermissionDenied(`yazma izni yok: ping_inbox/${uid}/${pingId}`);
    const inbox = this.db.ping_inbox[uid];
    if (!inbox || !inbox[pingId]) return;
    delete inbox[pingId];
    this.commit();
  }

  private placeNoteUpsertCall(payload: unknown, uid: UserId, now: EpochMs): PlaceNoteUpsertResponse {
    const req = this.parse(PlaceNoteUpsertRequestSchema, payload);
    const replaced: string[] = [];
    if (req.pin) {
      // Faz 14 (backend ile aynı): aynı yuvadaki eski pin silinir.
      for (const old of replacedPins(Object.values(this.db.place_notes), uid, req.pin, req.note_id, now)) {
        delete this.db.place_notes[old.note_id];
        replaced.push(old.note_id);
      }
    }
    return { note: clone(this.upsertNote(uid, req, now)), replaced_ids: replaced, server_now: now };
  }

  /** Backend `place_note_upsert`: metin temizlenir, `visible_to` yalnızca kabul edilmiş arkadaşlar (sessizce süzülür). */
  private upsertNote(
    owner: UserId,
    req: {
      note_id: string | null;
      emoji: string | null;
      text: string;
      position: { lat: number; lng: number; accuracy: number | null };
      visible_to: UserId[];
      duration_ms: number;
      pin?: PinMeta | null;
    },
    now: EpochMs,
  ): PlaceNote {
    const pin: PinMeta | null = req.pin ? { ...req.pin, park: req.pin.kind === 'park' ? sanitizeParkDetail(req.pin.park) : null } : null;
    const text = pin ? pinNoteText(pin, req.text) : sanitizeNoteText(req.text);
    if (!text) return fail('invalid_argument');
    const emoji = pin ? pinEmoji(pin) : req.emoji ? sanitizeNoteText(req.emoji, NOTE_LIMITS.maxEmojiChars) : null;
    // Faz 8: yalnızca sahibin `location_view` izni verdiği arkadaşlar (diğerleri sessizce düşer).
    // Faz 14: pinlerde core `pinAudienceAllowed` (park: görünmezken kimse; toplanma: meetup_invite da yeter).
    const visible_to = [...new Set(req.visible_to)]
      .filter((u) => {
        if (u === owner || !this.areFriends(owner, u)) return false;
        const pr = this.pair(owner, u);
        if (!pin) return noteAudienceAllowed(pr);
        return pinAudienceAllowed({ kind: pin.kind, locationView: hasGrant(pr.grantXtoY, 'location_view'), meetupInvite: hasGrant(pr.grantYtoX, 'meetup_invite'), ownerInvisible: pr.invisibleX });
      })
      .slice(0, NOTE_LIMITS.maxAudience);
    const position = { lat: req.position.lat, lng: req.position.lng, accuracy: req.position.accuracy };
    if (req.note_id) {
      const cur = this.db.place_notes[req.note_id];
      if (!cur || cur.owner_id !== owner) return fail('note_not_found');
      if ((cur.pin?.kind ?? null) !== (pin?.kind ?? null)) return fail('invalid_argument');
      const next: PlaceNote = { ...cur, emoji, text, position, visible_to, updated_at: now, expires_at: now + req.duration_ms, pin };
      this.db.place_notes[cur.note_id] = next;
      return next;
    }
    const active = Object.values(this.db.place_notes).filter((n) => n.owner_id === owner && n.expires_at > now).length;
    if (active >= NOTE_LIMITS.maxActivePlaceNotes) fail('note_limit_reached');
    const note: PlaceNote = {
      note_id: `n${randomHex32().slice(0, 19)}`,
      owner_id: owner,
      emoji,
      text,
      position,
      visible_to,
      created_at: now,
      updated_at: now,
      expires_at: now + req.duration_ms,
      pin,
    };
    this.db.place_notes[note.note_id] = note;
    return note;
  }

  private placeNoteDeleteCall(payload: unknown, uid: UserId, now: EpochMs): PlaceNoteDeleteResponse {
    const req = this.parse(PlaceNoteDeleteRequestSchema, payload);
    const n = this.db.place_notes[req.note_id];
    if (!n) return { note_id: req.note_id, deleted: false, server_now: now };
    if (n.owner_id !== uid) fail('note_not_found');
    delete this.db.place_notes[req.note_id];
    return { note_id: req.note_id, deleted: true, server_now: now };
  }

  /** Firestore `place_notes where owner_id == uid` ∪ `where visible_to array-contains uid` (TTL silmeden önce süresi geçen de gelir). */
  placeNotesFor(uid: UserId): PlaceNote[] {
    return Object.values(this.db.place_notes)
      .filter((n) => n.owner_id === uid || n.visible_to.includes(uid))
      .sort((a, b) => a.note_id.localeCompare(b.note_id));
  }

  private emergencyContactsSetCall(payload: unknown, uid: UserId, now: EpochMs) {
    const req = this.parse(EmergencyContactsSetRequestSchema, payload);
    const contact_ids = [...new Set(req.contact_ids)].filter((c) => c !== uid && this.areFriends(uid, c)).slice(0, SOS_LIMITS.maxContacts);
    // Faz 8: seçilen her kişiye `sos_alert` (`emergency_contact`), listeden çıkanlardan silinir.
    for (const old of this.db.emergency[uid] ?? []) if (!contact_ids.includes(old)) this.revokeScope(uid, old, 'sos_alert', now);
    for (const c of contact_ids) this.grantScope(uid, c, 'sos_alert', 'emergency_contact', now);
    this.db.emergency[uid] = contact_ids;
    // Aktif SOS: listeden çıkan kişi tam konumu okumayı hemen bırakır (yeni kişi sessizce eklenmez).
    this.pruneSosRecipients(uid, (r) => contact_ids.includes(r), now);
    return { contact_ids, server_now: now };
  }

  /** Backend `writeSosRecipientPrune`: gönderenin aktif SOS'larının alıcıları `keep` ile süzülür. */
  private pruneSosRecipients(sender: UserId, keep: (uid: UserId) => boolean, now: EpochMs): void {
    for (const a of Object.values(this.db.sos)) {
      if (a.sender_id !== sender || a.status !== 'active') continue;
      const next = a.recipient_ids.filter(keep);
      if (next.length !== a.recipient_ids.length) this.db.sos[a.sos_id] = { ...a, recipient_ids: next, updated_at: now };
    }
  }

  /**
   * Backend `sosAudience`: listedeki ve hâlâ arkadaş olan kişiler; Faz 8 öncesi listeden kalan (arkadaş ama
   * `sos_alert` izni yok) kişiye ilk kullanımda `via:'migration'` yazılır.
   */
  private sosAudience(uid: UserId, now: EpochMs, migrate: boolean): UserId[] {
    const out: UserId[] = [];
    for (const c of this.db.emergency[uid] ?? []) {
      if (c === uid || !this.areFriends(uid, c)) continue;
      const migratable = !hasGrant(this.grantOf(uid, c), 'sos_alert');
      // Göç izni yalnızca yazma adımında (`migrate`); okuma adımında göçe uygun kişi de alıcı sayılır.
      if (migratable && migrate) this.grantScope(uid, c, 'sos_alert', 'migration', now);
      if ((migratable && !migrate) || canSendSos(this.pair(uid, c))) out.push(c);
    }
    return out;
  }

  emergencyContactsOf(uid: UserId): UserId[] {
    return [...(this.db.emergency[uid] ?? [])];
  }

  /** Sunucu tarafı adres: geocode önbelleği → sahte Google (kota uygulanmaz); hata yutulur → null. */
  private sosAddress(loc: { lat: number; lng: number }, now: EpochMs): string | null {
    try {
      const cell = geocodeCell(loc);
      const hit = this.db.geocode_cache[cell];
      if (hit && hit.expire_at > now) return hit.label;
      if (this.db.maps_down) return null;
      const parsed = parseReverseGeocodeResponse(fakeReverseGeocode(geocodeQueryPoint(cell)));
      if (!parsed.ok) return null;
      this.db.geocode_cache[cell] = { label: parsed.label, created_at: now, expire_at: now + GEOCODE_POLICY.cacheTtlMs };
      return parsed.label;
    } catch {
      return null;
    }
  }

  private sosSendCall(payload: unknown, uid: UserId, now: EpochMs): SosSendResponse {
    const req = this.parse(SosSendRequestSchema, payload);
    return this.sosSendNow(uid, req, now, false);
  }

  /**
   * Backend `sos_send`: acil kişiler (arkadaşlığı geçerli olanlar) boşsa `no_emergency_contacts`; saatlik tavan;
   * aktif SOS varsa YENİSİ açılmaz, mevcut olan yeni konumla güncellenip tekrar push edilir (aynı sos_id).
   */
  private sosSendNow(
    uid: UserId,
    req: {
      location: SosLocation;
      battery_pct: number | null;
      is_charging: boolean | null;
      route: SosRoute | null;
      address: string | null;
      origin?: 'manual' | 'fall';
      fall?: { reason: 'timeout' | 'help'; detected_at: number } | null;
    },
    now: EpochMs,
    demoBypassLimit: boolean,
  ): SosSendResponse {
    // Faz 8: yalnızca `sos_alert` izni olan arkadaşlar (core `canSendSos`; eski liste için göç); görünmez mod SOS'u
    // engellemez.
    const recipients = this.sosAudience(uid, now, false);
    if (recipients.length === 0) fail('no_emergency_contacts');
    const hourKey = `${uid}_${sosHourBucket(now)}`;
    const count = this.db.sos_hour[hourKey] ?? 0;
    if (!demoBypassLimit && count >= SOS_LIMITS.maxSendsPerHour) fail('rate_limited');
    this.db.sos_hour[hourKey] = count + 1;
    this.sosAudience(uid, now, true);
    const address = req.address ?? this.sosAddress(req.location, now);
    const existing = Object.values(this.db.sos).find((a) => a.sender_id === uid && a.status === 'active');
    let alert: SosAlert;
    if (existing) {
      alert = {
        ...existing,
        recipient_ids: recipients,
        location: req.location,
        address,
        maps_url: sosMapsUrl(req.location.lat, req.location.lng),
        battery_pct: req.battery_pct,
        is_charging: req.is_charging,
        route: req.route,
        updated_at: now,
        update_count: existing.update_count + 1,
      };
    } else {
      alert = {
        sos_id: `s${randomHex32().slice(0, 19)}`,
        sender_id: uid,
        sender_name: this.nameOf(uid),
        recipient_ids: recipients,
        status: 'active',
        resolve_reason: null,
        message: SOS_MESSAGE,
        location: req.location,
        address,
        maps_url: sosMapsUrl(req.location.lat, req.location.lng),
        battery_pct: req.battery_pct,
        is_charging: req.is_charging,
        route: req.route,
        created_at: now,
        updated_at: now,
        resolved_at: null,
        acks: {},
        update_count: 0,
        // Faz 13: düşme kaynaklı uyarı.
        ...(req.origin === 'fall' ? { origin: 'fall' as const, fall: req.fall ?? { reason: 'timeout' as const, detected_at: now } } : {}),
      };
    }
    this.db.sos[alert.sos_id] = alert;
    // Faz 8: görünmezken SOS gider ve görünmez mod GERİ YÜKLEMESİZ kapanır.
    const sender = this.db.users[uid];
    if (sender && isInvisible(sender)) {
      sender.invisible = null;
      sender.visible_since = now;
    }
    const text = sosPushText(alert);
    const data: Extract<PushData, { type: 'sos' }> = { type: 'sos', sos_id: alert.sos_id, sender_id: uid, ...(alert.origin === 'fall' ? { origin: 'fall' } : {}) };
    for (const r of recipients) {
      this.push(r, { notification: text, data });
      // Demo: bot alıcı birkaç saniye sonra "Gördüm" der.
      if (r !== DEMO_ME && this.db.bots[r] && alert.acks[r] === undefined) this.db.sos_auto_ack[`${alert.sos_id}|${r}`] = now + randomBetween(4_000, 9_000);
    }
    return { sos: clone(alert), recipients: recipients.length, server_now: now };
  }

  /** Gönderen değilse / aktif değilse `sos_not_active` (başkasının SOS'unun varlığı sızmaz). */
  private ownActiveSos(uid: UserId, sosId: string): SosAlert {
    const a = this.db.sos[sosId];
    if (!a || a.sender_id !== uid || a.status !== 'active') return fail('sos_not_active');
    return a;
  }

  private sosUpdateCall(payload: unknown, uid: UserId, now: EpochMs): SosAlertResponse {
    const req = this.parse(SosUpdateRequestSchema, payload);
    const cur = this.ownActiveSos(uid, req.sos_id);
    // Faz 8: alıcılar geçerli kişilerle KESİŞİR (çıkan / engellenen / arkadaşlığı biten yeni konumu almaz).
    const valid = new Set(this.sosAudience(uid, now, false));
    const recipient_ids = cur.recipient_ids.filter((r) => valid.has(r));
    const a: SosAlert = recipient_ids.length === cur.recipient_ids.length ? cur : { ...cur, recipient_ids };
    this.db.sos[a.sos_id] = a;
    // Çok sık güncelleme: hata değil, mevcut belge döner.
    if (now - a.updated_at < SOS_LIMITS.updateMinIntervalMs) return { sos: clone(a), server_now: now };
    const next: SosAlert = {
      ...a,
      location: req.location,
      maps_url: sosMapsUrl(req.location.lat, req.location.lng),
      battery_pct: req.battery_pct,
      is_charging: req.is_charging,
      route: req.route,
      updated_at: now,
      update_count: a.update_count + 1,
    };
    this.db.sos[a.sos_id] = next;
    return { sos: clone(next), server_now: now };
  }

  private resolveSos(a: SosAlert, reason: SosAlert['resolve_reason'], now: EpochMs, notify: boolean): SosAlert {
    const next: SosAlert = { ...a, status: 'resolved', resolve_reason: reason, resolved_at: now, updated_at: now };
    this.db.sos[a.sos_id] = next;
    for (const k of Object.keys(this.db.sos_auto_ack)) if (k.startsWith(`${a.sos_id}|`)) delete this.db.sos_auto_ack[k];
    if (notify) {
      const data: Extract<PushData, { type: 'sos_resolved' }> = { type: 'sos_resolved', sos_id: a.sos_id, sender_id: a.sender_id };
      for (const r of a.recipient_ids) this.push(r, { notification: sosResolvedPushText(a.sender_name), data });
    }
    return next;
  }

  private sosResolveCall(payload: unknown, uid: UserId, now: EpochMs): SosAlertResponse {
    const req = this.parse(SosResolveRequestSchema, payload);
    const a = this.db.sos[req.sos_id];
    if (!a || a.sender_id !== uid) return fail('sos_not_active');
    if (a.status !== 'active') return { sos: clone(a), server_now: now };
    return { sos: clone(this.resolveSos(a, 'safe', now, true)), server_now: now };
  }

  /** İlk "Gördüm"de gönderene push. */
  private ackSos(a: SosAlert, uid: UserId, now: EpochMs): SosAlert {
    if (a.acks[uid] !== undefined) return a;
    const next: SosAlert = { ...a, acks: { ...a.acks, [uid]: now } };
    this.db.sos[a.sos_id] = next;
    const data: Extract<PushData, { type: 'sos_ack' }> = { type: 'sos_ack', sos_id: a.sos_id, by: uid };
    this.push(a.sender_id, { notification: sosAckPushText(this.nameOf(uid)), data });
    return next;
  }

  private sosAckCall(payload: unknown, uid: UserId, now: EpochMs): SosAlertResponse {
    const req = this.parse(SosAckRequestSchema, payload);
    const a = this.db.sos[req.sos_id];
    if (!a || !a.recipient_ids.includes(uid)) return fail('sos_not_active');
    return { sos: clone(this.ackSos(a, uid, now)), server_now: now };
  }

  /** Firestore `sos_alerts where sender_id == uid` / `where recipient_ids array-contains uid`. */
  sosAlertsWhere(field: 'sender_id' | 'recipient_ids', uid: UserId): SosAlert[] {
    return Object.values(this.db.sos)
      .filter((a) => (field === 'sender_id' ? a.sender_id === uid : a.recipient_ids.includes(uid)))
      .sort((a, b) => a.created_at - b.created_at);
  }

  // --- Faz 5: bölgeler (geofence) ve buluşma noktası ------------------------------------------------

  /** Süpürücü: süresi geçen buluşma önerileri (1 gün sonra), önbellek, eski bölge olayları ve soğumalar. */
  private sweepPhase5(now: EpochMs): boolean {
    let changed = false;
    for (const m of Object.values(this.db.meetups)) {
      if (m.expires_at + DAY <= now) {
        delete this.db.meetups[m.meetup_id];
        changed = true;
      }
    }
    for (const [k, c] of Object.entries(this.db.meetup_cache)) {
      if (c.expire_at <= now) {
        delete this.db.meetup_cache[k];
        changed = true;
      }
    }
    for (const [uid, list] of Object.entries(this.db.zone_events)) {
      const kept = list.filter((e) => e.purge_at > now);
      if (kept.length !== list.length) {
        this.db.zone_events[uid] = kept;
        changed = true;
      }
    }
    for (const [k, at] of Object.entries(this.db.zone_cooldowns)) {
      if (now - at > DAY) {
        delete this.db.zone_cooldowns[k];
        changed = true;
      }
    }
    for (const [key, at] of Object.entries(this.db.meetup_auto)) {
      if (at > now) continue;
      delete this.db.meetup_auto[key];
      const [id, who] = key.split('|');
      const m = id ? this.db.meetups[id] : undefined;
      if (m && who && m.to.includes(who) && isMeetupActive(m, now) && !m.responses[who]) {
        m.responses = { ...m.responses, [who]: 'accepted' };
        const data: Extract<PushData, { type: 'meetup_response' }> = { type: 'meetup_response', meetup_id: m.meetup_id, by: who, response: 'accepted' };
        this.push(m.from, { notification: meetupResponsePushText(this.nameOf(who), 'accepted', m.place), data });
      }
      changed = true;
    }
    return changed;
  }

  /** Arkadaşlık bitti: `owner`'ın kurallarından `other` çıkar; alıcısı kalmayan kural silinir. */
  private dropZoneRecipient(owner: UserId, other: UserId, now: EpochMs): void {
    for (const z of Object.values(this.db.zones[owner] ?? {})) {
      if (!z.rules.some((r) => r.recipient_ids.includes(other))) continue;
      z.rules = z.rules.map((r) => ({ ...r, recipient_ids: r.recipient_ids.filter((u) => u !== other) })).filter((r) => r.recipient_ids.length > 0);
      z.updated_at = now;
    }
  }

  zonesOf(uid: UserId): Zone[] {
    return Object.values(this.db.zones[uid] ?? {}).sort((a, b) => a.created_at - b.created_at);
  }

  zoneEventsOf(uid: UserId, max: number): ZoneEventLog[] {
    return (this.db.zone_events[uid] ?? []).slice(0, max).map(({ id: _id, purge_at: _p, ...e }) => e);
  }

  /** Firestore `meetups where from == uid` / `where to array-contains uid`. */
  meetupsWhere(field: 'from' | 'to', uid: UserId): Meetup[] {
    return Object.values(this.db.meetups)
      .filter((m) => (field === 'from' ? m.from === uid : m.to.includes(uid)))
      .sort((a, b) => b.created_at - a.created_at);
  }

  private zoneUpsertCall(payload: unknown, uid: UserId, now: EpochMs): ZoneUpsertResponse {
    const req = this.parse(ZoneUpsertRequestSchema, payload);
    return this.upsertZone(uid, req, now);
  }

  private upsertZone(uid: UserId, req: z.output<typeof ZoneUpsertRequestSchema>, now: EpochMs): ZoneUpsertResponse {
    const name = sanitizeNoteText(req.name, ZONE_LIMITS.nameMaxChars);
    if (!name) return fail('invalid_argument');
    const mine = (this.db.zones[uid] ??= {});
    const existing = req.zone_id ? mine[req.zone_id] : undefined;
    if (req.zone_id && !existing) return fail('zone_not_found');
    if (!existing && Object.keys(mine).length >= ZONE_LIMITS.maxZones) return fail('zone_limit_reached');
    const dropped = new Set<UserId>();
    const rules: ZoneRule[] = [];
    for (const r of req.rules) {
      // Faz 8: bildirim alıcısı bana `zone_notify` vermiş olmalı; paylaşım alıcısına benim `location_view` iznim
      // olmalı (kayıtta görünmezlik denetlenmez: kural ileride çalışır).
      const kept = [...new Set(r.recipient_ids)].filter((u) => {
        const access = { ...this.pair(uid, u), invisibleX: false };
        const ok = u !== uid && (r.action === 'notify' ? canZoneNotify(access) : canShareLocation(access));
        if (!ok) dropped.add(u);
        return ok;
      });
      // Alıcısı kalmayan kural silinir.
      if (kept.length > 0) rules.push({ ...r, recipient_ids: kept });
    }
    const zone: Zone = {
      zone_id: existing?.zone_id ?? `z${randomHex32().slice(0, 19)}`,
      owner_id: uid,
      kind: req.kind,
      name,
      emoji: req.emoji ? sanitizeNoteText(req.emoji, 8) : null,
      center: { lat: Math.round(req.center.lat * 1e6) / 1e6, lng: Math.round(req.center.lng * 1e6) / 1e6 },
      radius_m: Math.round(req.radius_m),
      rules,
      enabled: req.enabled,
      time_zone: req.time_zone,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    mine[zone.zone_id] = zone;
    return { zone, dropped_recipient_ids: [...dropped], server_now: now };
  }

  private zoneDeleteCall(payload: unknown, uid: UserId, now: EpochMs): ZoneDeleteResponse {
    const req = this.parse(ZoneDeleteRequestSchema, payload);
    const mine = this.db.zones[uid] ?? {};
    const deleted = !!mine[req.zone_id];
    delete mine[req.zone_id];
    for (const t of ['arrive', 'leave']) delete this.db.zone_cooldowns[`${uid}_${req.zone_id}_${t}`];
    return { zone_id: req.zone_id, deleted, server_now: now };
  }

  private zoneEventReportCall(payload: unknown, uid: UserId, now: EpochMs): ZoneEventReportResponse {
    const req = this.parse(ZoneEventReportRequestSchema, payload);
    return this.zoneEventNow(uid, req.zone_id, req.transition, req.occurred_at, now);
  }

  /** Backend `zone_event_report` (koordinat almaz, push'a ve loga koordinat girmez). */
  private zoneEventNow(uid: UserId, zoneId: string, transition: ZoneTrigger, occurredAt: EpochMs, now: EpochMs): ZoneEventReportResponse {
    const zone = this.db.zones[uid]?.[zoneId];
    if (!zone) return fail('zone_not_found');
    const occurred = occurredAt > now + MINUTE ? now : occurredAt;
    const respond = (r: Omit<ZoneEventReportResponse, 'server_now'>): ZoneEventReportResponse => {
      const list = (this.db.zone_events[uid] ??= []);
      list.unshift({ id: randomHex32().slice(0, 20), zone_id: zoneId, transition, occurred_at: occurred, notified: r.notified, suppressed: r.suppressed, purge_at: now + ZONE_EVENT_LOG_TTL_MS });
      if (list.length > 200) list.length = 200;
      return { ...r, server_now: now };
    };
    // Faz 8: görünmezken (ya da görünmezken olmuş) hiçbir olay bildirilmez / paylaşım açmaz.
    const visibleSince = this.db.users[uid]?.visible_since;
    if (isInvisible(this.db.users[uid]) || (typeof visibleSince === 'number' && occurred < visibleSince)) {
      return respond({ notified: 0, start_share: [], suppressed: 'invisible' });
    }
    if (now - occurred > ZONE_LIMITS.maxEventAgeMs) return respond({ notified: 0, start_share: [], suppressed: 'stale' });
    if (!zone.enabled) return respond({ notified: 0, start_share: [], suppressed: 'disabled' });
    const offsetMin = offsetFnForTimeZone(zone.time_zone)(occurred);
    const rules = matchZoneRules(zone, transition, localClock(occurred, offsetMin));
    if (rules.length === 0) return respond({ notified: 0, start_share: [], suppressed: 'outside_window' });
    const start_share = rules
      .filter((r) => r.action === 'start_share' && r.share_duration)
      .map((r) => ({
        rule_id: r.rule_id,
        recipient_ids: r.recipient_ids.filter((u) => canShareLocation(this.pair(uid, u))),
        duration: r.share_duration as DurationChoice,
      }))
      .filter((r) => r.recipient_ids.length > 0);
    const notifyTo = [...new Set(rules.filter((r) => r.action === 'notify').flatMap((r) => r.recipient_ids))].filter((u) => canZoneNotify(this.pair(uid, u)));
    if (notifyTo.length === 0) return respond({ notified: 0, start_share, suppressed: null });
    const cdKey = `${uid}_${zoneId}_${transition}`;
    const last = this.db.zone_cooldowns[cdKey];
    if (last !== undefined && now - last < ZONE_LIMITS.serverCooldownMs) return respond({ notified: 0, start_share, suppressed: 'cooldown' });
    const dayKey = `${uid}_${quotaDay(now)}`;
    const today = this.db.zone_daily[dayKey] ?? 0;
    if (today >= ZONE_LIMITS.maxEventsPerDay) return respond({ notified: 0, start_share, suppressed: 'daily_limit' });
    const text = zoneEventPushText(this.nameOf(uid), zone.name, transition);
    const data: Extract<PushData, { type: 'zone_event' }> = { type: 'zone_event', from: uid, zone_name: zone.name, transition };
    for (const to of notifyTo) this.push(to, { notification: text, data });
    this.db.zone_cooldowns[cdKey] = now;
    this.db.zone_daily[dayKey] = today + 1;
    return respond({ notified: notifyTo.length, start_share, suppressed: null });
  }

  private midpointSuggestion(center: LatLng, participants: readonly MeetupParticipant[]): MeetupSuggestion {
    const etas: MeetupEta[] = participants.map((p) => ({ key: p.key, ...fallbackEta(p.position, center, p.mode), estimated: true }));
    return {
      place: { place_id: null, name: 'Orta nokta', address: null, location: center, primary_type: null, category: 'midpoint' },
      etas,
      ...meetupScore(etas),
    };
  }

  private meetupSuggestCall(payload: unknown, uid: UserId, now: EpochMs): MeetupSuggestResponse {
    const req = this.parse(MeetupSuggestRequestSchema, payload);
    const keys = req.participants.map((p) => p.key);
    if (new Set(keys).size !== keys.length || !keys.includes('me')) return fail('invalid_argument');
    return this.suggestMeetup(uid, req.participants, req.category, now);
  }

  /** Backend `meetup_suggest` (SPEC sırası: yedekler → önbellek → kota → anahtar → Places → matris → sıralama). */
  private suggestMeetup(uid: UserId, participants: readonly MeetupParticipant[], category: MeetupCategory, now: EpochMs): MeetupSuggestResponse {
    const points = participants.map((p) => p.position);
    const center = meetupCenter(points);
    const spread = meetupSpreadM(center, points);
    const radius = searchRadiusM(spread);
    const out = (suggestions: MeetupSuggestion[], fallback: MeetupSuggestResponse['fallback'], cached = false): MeetupSuggestResponse => ({
      center,
      search_radius_m: radius,
      suggestions,
      fallback,
      cached,
      server_now: now,
    });
    const midpoint = () => [this.midpointSuggestion(center, participants)];
    if (spread * 2 < MEETUP_LIMITS.tooCloseM) return out(midpoint(), 'too_close');
    if (spread > MEETUP_LIMITS.maxSpreadM) return out([], 'too_far');
    // Backend `meetupCacheDocId` gibi: önbellek kullanıcıya ve katılımcı ANAHTARLARINA özel. Yanıttaki ETA anahtarları
    // çağırana göredir ('me'); aynı hücrelerdeki başka bir çağıranın (ör. bot) isteği bu kaydı kullanmamalı.
    const keyed = participants.map((p) => `${p.key}@${geohashEncode(p.position.lat, p.position.lng, 6)}:${p.mode}`).sort();
    const key = `${uid}|${meetupCacheKey(center, category, participants)}|${keyed.join(',')}`;
    const hit = this.db.meetup_cache[key];
    const q = this.quota(uid, now);
    if (hit && hit.expire_at > now) {
      q.meetup_hits = (q.meetup_hits ?? 0) + 1;
      return { ...clone(hit.response), cached: true, server_now: now };
    }
    if ((q.meetup ?? 0) >= MEETUP_LIMITS.perUserDailyLimit) return out(midpoint(), 'quota_exceeded');
    if (this.db.maps_down) return out(midpoint(), 'places_unavailable');
    q.meetup = (q.meetup ?? 0) + 1;
    const placesRes = fakePlacesNearby(placesNearbyRequestBody(center, radius, category));
    if (placesRes.status !== 200) return out(midpoint(), 'places_unavailable');
    const places = parsePlacesNearbyResponse(placesRes.json, category);
    if (places.length === 0) return out(midpoint(), 'no_results');
    const top = nearestCandidates(places, center);
    // Mod başına tek matris (aynı moddaki katılımcılar kaynak, adaylar hedef).
    const cells = new Map<string, { duration_s: number; distance_m: number } | null>();
    const modes = [...new Set(participants.map((p) => p.mode))] as TravelMode[];
    for (const mode of modes) {
      const origins = participants.filter((p) => p.mode === mode);
      const r = fakeRouteMatrix(routeMatrixRequestBody(origins.map((p) => p.position), top.map((t) => t.location), mode));
      const grid = r.status === 200 ? parseRouteMatrixResponse(r.json, origins.length, top.length) : [];
      origins.forEach((p, oi) => top.forEach((_t, di) => cells.set(`${p.key}|${di}`, grid[oi]?.[di] ?? null)));
    }
    const candidates = top.map((place, di) => ({
      place,
      etas: participants.map((p): MeetupEta => {
        const c = cells.get(`${p.key}|${di}`);
        return c ? { key: p.key, duration_s: c.duration_s, distance_m: c.distance_m, estimated: false } : { key: p.key, ...fallbackEta(p.position, place.location, p.mode), estimated: true };
      }),
    }));
    const res = out(rankMeetupCandidates(candidates, participants.map((p) => p.key), center), null);
    this.db.meetup_cache[key] = { response: clone(res), expire_at: now + MEETUP_LIMITS.cacheTtlMs };
    return res;
  }

  private meetupShareCall(payload: unknown, uid: UserId, now: EpochMs): MeetupResponse {
    const req = this.parse(MeetupShareRequestSchema, payload);
    return { meetup: this.shareMeetup(uid, req, now), server_now: now };
  }

  /** Backend `meetup_share`: alıcılar kabul edilmiş arkadaş (değilse sessizce düşer), 'me' → gönderenin uid'i. */
  private shareMeetup(uid: UserId, req: z.output<typeof MeetupShareRequestSchema>, now: EpochMs): Meetup {
    const candidates = [...new Set(req.to)].filter((u) => u !== uid && this.areFriends(uid, u));
    // Faz 8: alıcı bana `meetup_invite` vermiş olmalı (arkadaş ama izinsizse `not_permitted`).
    const to = candidates.filter((u) => canInvite(this.pair(uid, u)));
    if (to.length === 0) return fail(candidates.length > 0 ? 'not_permitted' : 'not_friends');
    // ETA konumdan türer: yalnızca BENİM ETA'm kalır ve o da yalnızca TÜM alıcılara `location_view` iznim varsa ve
    // görünürsem. Başka katılımcının ETA'sı hiç saklanmaz (backend ile aynı): kalıp kalmaması onun görünmezliğini ya da
    // izinlerini öneren kişiye sızdırırdı.
    const myEtaOk = to.every((y) => meetupEtaAllowed(this.pair(uid, y)));
    const etaKept = (key: UserId): boolean => key === uid && myEtaOk;
    const m: Meetup = {
      meetup_id: `m${randomHex32().slice(0, 19)}`,
      from: uid,
      from_name: this.nameOf(uid),
      to,
      place: req.place,
      etas: req.etas.map((e) => ({ ...e, key: e.key === 'me' ? uid : e.key })).filter((e) => etaKept(e.key)),
      meet_at: req.meet_at,
      note: req.note ? sanitizeNoteText(req.note, 120) : null,
      responses: {},
      status: 'active',
      created_at: now,
      expires_at: now + MEETUP_LIMITS.shareTtlMs,
    };
    this.db.meetups[m.meetup_id] = m;
    const data: Extract<PushData, { type: 'meetup' }> = { type: 'meetup', meetup_id: m.meetup_id, from: uid };
    for (const r of to) {
      this.push(r, { notification: meetupPushText(m.from_name, m.place), data });
      // Demo: bot alıcılar birkaç saniye sonra "Geliyorum" der.
      if (this.db.bots[r]) this.db.meetup_auto[`${m.meetup_id}|${r}`] = now + 6 * SECOND;
    }
    return m;
  }

  private meetupRespondCall(payload: unknown, uid: UserId, now: EpochMs): MeetupResponse {
    const req = this.parse(MeetupRespondRequestSchema, payload);
    const m = this.db.meetups[req.meetup_id];
    if (!m || !m.to.includes(uid) || !isMeetupActive(m, now)) return fail('meetup_not_found');
    m.responses = { ...m.responses, [uid]: req.response };
    const data: Extract<PushData, { type: 'meetup_response' }> = { type: 'meetup_response', meetup_id: m.meetup_id, by: uid, response: req.response };
    this.push(m.from, { notification: meetupResponsePushText(this.nameOf(uid), req.response, m.place), data });
    return { meetup: m, server_now: now };
  }

  private meetupCancelCall(payload: unknown, uid: UserId, now: EpochMs): MeetupResponse {
    const req = this.parse(MeetupCancelRequestSchema, payload);
    const m = this.db.meetups[req.meetup_id];
    if (!m || m.from !== uid) return fail('meetup_not_found');
    // [Varsayım] Alıcılara push yok; kart dinleyiciyle kapanır.
    m.status = 'cancelled';
    return { meetup: m, server_now: now };
  }

  // --- Faz 6: favoriler, widget token'ları, tek tuşla paylaşım, avatar Storage ------------------------

  /** Faz 8: favori = tek tuşla paylaşım hedefi → yalnızca `location_view` izni verdiğim kabul edilmiş arkadaşlar. */
  private acceptedFriendIds(uid: UserId): Set<UserId> {
    const out = new Set<UserId>();
    for (const f of Object.values(this.db.friendships)) {
      if (f.status !== 'accepted' || !f.member_ids.includes(uid)) continue;
      const other = otherMember(f, uid);
      if (hasGrant(this.grantOf(uid, other), 'location_view')) out.add(other);
    }
    return out;
  }

  /** `favorites_set`: tüm liste; kabul edilmiş arkadaş olmayanlar SESSİZCE düşer (core `sanitizeFavorites`). */
  private favoritesSetCall(payload: unknown, uid: UserId, _now: EpochMs): FavoritesSetResponse {
    const req = this.parse(FavoritesSetRequestSchema, payload);
    const u = this.db.users[uid];
    if (!u) return fail('unauthenticated');
    u.favorite_ids = sanitizeFavorites(req.favorite_ids, this.acceptedFriendIds(uid));
    return { favorite_ids: [...u.favorite_ids] };
  }

  private contactPrefSetCall(payload: unknown, uid: UserId, now: EpochMs): ContactPrefSetResponse {
    const req = this.parse(ContactPrefSetRequestSchema, payload);
    const u = this.db.users[uid];
    if (!u) return fail('unauthenticated');
    if (!this.areFriends(uid, req.friend_id)) return fail('not_friends');
    const pref = nextContactPref({ mode: req.mode, sound: req.sound, mute_ms: req.mute_ms }, now);
    const next = { ...(u.contact_prefs ?? {}) };
    if (pref) next[req.friend_id] = pref;
    else delete next[req.friend_id];
    u.contact_prefs = next;
    return { friend_id: req.friend_id, pref };
  }

  private newWidgetToken(): string {
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
    if (!c?.getRandomValues) return fail('internal', 'Güvenli rastgele sayı üreteci yok');
    return generateWidgetToken((n) => c.getRandomValues!(new Uint8Array(n)));
  }

  /**
   * `widget_token_issue` (oturum): aynı cihazın eski token'ları + 5 aktif cihaz sınırını aşan en eskiler iptal, yeni
   * token (30 gün). Düz token yalnızca yanıtta; sunucuda `widgetTokenHash(token)` anahtarı. Günde en çok 20 üretim.
   */
  private widgetTokenIssueCall(payload: unknown, uid: UserId, now: EpochMs): WidgetTokenIssueResponse {
    const req = this.parse(WidgetTokenIssueRequestSchema, payload);
    if (!this.db.users[uid]) return fail('unauthenticated');
    const dayKey = `${uid}_${quotaDay(now)}`;
    const issued = this.db.widget_issue[dayKey] ?? 0;
    if (issued >= WIDGET_TOKEN_ISSUE_PER_DAY) fail('rate_limited');
    const live = Object.values(this.db.widget_tokens).filter((t) => t.uid === uid && !t.revoked && t.expires_at > now);
    const same = live.filter((t) => t.device_id === req.device_id);
    const others = live.filter((t) => t.device_id !== req.device_id).sort((a, b) => b.created_at - a.created_at);
    for (const t of [...same, ...others.slice(Math.max(0, WIDGET_TOKEN_MAX_ACTIVE - 1))]) {
      t.revoked = true;
      t.revoked_at = now;
    }
    const token = this.newWidgetToken();
    const expires_at = now + QUICK_SHARE_LIMITS.tokenTtlMs;
    this.db.widget_tokens[widgetTokenHash(token)] = {
      uid,
      device_id: req.device_id,
      created_at: now,
      expires_at,
      last_used_at: null,
      uses: { window_start: now, count: 0 },
      revoked: false,
      revoked_at: null,
    };
    this.db.widget_issue[dayKey] = issued + 1;
    return { token, expires_at, endpoint_path: WIDGET_QUICK_SHARE_ENDPOINT };
  }

  /** `widget_token_revoke` (oturum): `device_id` ya da `null` = tüm cihazlar (çıkış). */
  private widgetTokenRevokeCall(payload: unknown, uid: UserId, now: EpochMs): WidgetTokenRevokeResponse {
    const req = this.parse(WidgetTokenRevokeRequestSchema, payload);
    let revoked = 0;
    for (const t of Object.values(this.db.widget_tokens)) {
      if (t.uid !== uid || t.revoked || (req.device_id !== null && t.device_id !== req.device_id)) continue;
      t.revoked = true;
      t.revoked_at = now;
      revoked++;
    }
    return { revoked };
  }

  /**
   * `widget_quick_share` (OTURUMSUZ; yetki = token). Sıra backend ile aynı: token yok / iptal → `token_invalid`;
   * süresi dolmuş → `token_expired`; profil yok → `token_invalid`; hedef favori değil (ya da kendisi) →
   * `not_favorite`; kabul edilmiş arkadaş değil → `not_friend`; token başına saatte 6 BAŞARILI çağrı →
   * `rate_limited`. Karar core `quickShareExpiry`; yeni paylaşım `share_start` ile aynı iç fonksiyondan
   * (`startShare`). Sonra gönderene sessiz `resume_tracking` + görünür `quick_share_started`.
   */
  private widgetQuickShareCall(payload: unknown, now: EpochMs): WidgetQuickShareResponse {
    const req = this.parse(WidgetQuickShareRequestSchema, payload);
    const hash = widgetTokenHash(req.token);
    const tok = this.db.widget_tokens[hash];
    if (!tok || tok.revoked) return fail('token_invalid');
    if (tok.expires_at <= now) return fail('token_expired');
    const opKey = `${hash}:${req.op_id}`;
    const replay = this.db.widget_ops[opKey];
    if (replay) return clone(replay.response);
    const owner = tok.uid;
    const user = this.db.users[owner];
    if (!user) return fail('token_invalid');
    // Faz 8 (backend sırası): onay → görünmez değil → favori → arkadaş → `location_view` izni.
    if (consentRequired(user.consent)) fail('consent_required');
    if (isInvisible(user)) fail('invisible_mode');
    const to = req.to_uid;
    if (to === owner || !(user.favorite_ids ?? []).includes(to)) fail('not_favorite');
    if (!this.areFriends(owner, to)) fail('not_friend');
    if (!canShareLocation(this.pair(owner, to))) fail('not_permitted');
    const uses = now - tok.uses.window_start < HOUR ? { ...tok.uses } : { window_start: now, count: 0 };
    if (uses.count >= QUICK_SHARE_LIMITS.perTokenPerHour) {
      fail('rate_limited', `Tekrar denemek için ${Math.ceil((uses.window_start + HOUR - now) / MINUTE)} dk`);
    }
    const id = shareId(owner, to);
    const current = this.db.shares[id] ?? null;
    const decision = quickShareExpiry(current, now);

    // --- yazmalar ---
    tok.uses = { window_start: uses.window_start, count: uses.count + 1 };
    tok.last_used_at = now;
    let share: ShareRec;
    if (decision.status === 'started') {
      share = this.startShare(owner, to, uuidV4(), decision.share_mode, decision.expires_at, now);
    } else {
      share = current as ShareRec;
      if (decision.status === 'extended') {
        share.share_mode = decision.share_mode;
        share.expires_at = decision.expires_at;
        share.version += 1;
        share.extended_count += 1;
        share.updated_at = now;
        this.mirrorAcl(share);
      }
    }
    const toName = (this.db.friendships[friendshipId(owner, to)]?.member_profiles[to]?.display_name || this.nameOf(to)).slice(0, 80);
    const res: WidgetQuickShareResponse = { status: decision.status, share_id: share.share_id, expires_at: share.expires_at, to_name: toName };
    this.db.widget_ops[opKey] = { at: now, response: clone(res) };
    const wake: Extract<PushData, { type: 'resume_tracking' }> = { type: 'resume_tracking', session_ids: share.session_id, level: '1' };
    this.push(owner, { data: wake });
    const visible: Extract<PushData, { type: 'quick_share_started' }> = {
      type: 'quick_share_started',
      share_id: share.share_id,
      to_name: toName,
      expires_at: share.expires_at === null ? '' : String(share.expires_at),
    };
    this.push(owner, { notification: quickSharePushText(toName, decision.status), data: visible });
    return res;
  }

  /** Süpürücü (dakikada bir): 1 günden eski op kayıtları, iptal / süresi dolmuş token'lar (backend TTL `purge_at`). */
  private prunePhase6(now: EpochMs): boolean {
    let changed = false;
    for (const [k, op] of Object.entries(this.db.widget_ops)) {
      if (op.at < now - DAY) {
        delete this.db.widget_ops[k];
        changed = true;
      }
    }
    for (const [k, t] of Object.entries(this.db.widget_tokens)) {
      const deadAt = t.revoked ? (t.revoked_at ?? now) : t.expires_at;
      if (deadAt + DAY < now) {
        delete this.db.widget_tokens[k];
        changed = true;
      }
    }
    const today = quotaDay(now);
    for (const k of Object.keys(this.db.widget_issue)) {
      if (!k.endsWith(`_${today}`)) {
        delete this.db.widget_issue[k];
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Sahte Storage yüklemesi (RNFB `ref(path).putFile` / `putString` karşılığı): `storage.rules` uygulanır, dönen
   * indirme adresi üretim biçimidir. `source`: base64 JPEG veri adresi ya da `blob:` adresi (web görüntü
   * düzenleyicisinin çıktısı). Kural reddi `DemoStorageError` (`storage/unauthorized`).
   */
  async storageUpload(path: string, source: string, contentType: string, authUid: UserId | null): Promise<{ download_url: string; size: number }> {
    await new Promise((r) => setTimeout(r, randomBetween(250, 700)));
    const dataUrl = await uriToDataUrl(source);
    return this.avatars.put(path, dataUrl, contentType, authUid, Date.now(), uuidV4());
  }

  /**
   * Uygulamanın web yükleyicisinin (`services/profile/avatarUpload.web.ts`) beklediği kısa yol: oturumdaki demo
   * kullanıcısı adına `storageUpload` (kurallar aynı). Dönen: indirme adresi.
   */
  async putAvatarObject(path: string, dataUri: string): Promise<string> {
    return (await this.storageUpload(path, dataUri, 'image/jpeg', demoCurrentUid())).download_url;
  }

  /** Sahte Storage silme (yalnızca sahibi). Nesne yoksa sessizce geçer. */
  async storageDelete(path: string, authUid: UserId | null): Promise<void> {
    await new Promise((r) => setTimeout(r, randomBetween(80, 200)));
    if (!authUid) throw new DemoStorageError('storage/unauthenticated');
    this.avatars.remove(path, authUid);
  }

  /** Saklanan Storage adresi → tarayıcının gösterebileceği yerel adres (yoksa null). */
  resolveAvatarUrl(url: string | null | undefined): string | null {
    return this.avatars.resolve(url);
  }

  /** Demo paneli / test: Storage'da nesne var mı. */
  storageHas(path: string): boolean {
    return this.avatars.has(path);
  }

  /**
   * Widget önizlemesinin ham kaynağı (demo paneli `buildWidgetSnapshot` girdisini bundan kurar): profil, favoriler,
   * arkadaşlar (cinsiyet, yerel küçük avatar, bana paylaşımı + son paketi), giden paylaşımlarım, token'larım.
   */
  widgetSource(uid: UserId): DemoWidgetSource {
    const now = Date.now();
    const u = this.db.users[uid];
    const friends: DemoWidgetSource['friends'] = [];
    for (const f of Object.values(this.db.friendships)) {
      if (f.status !== 'accepted' || !f.member_ids.includes(uid)) continue;
      const other = otherMember(f, uid);
      const p = this.resolvedProfile(f.member_profiles[other] ?? this.publicProfile(other));
      const inc = this.db.shares[shareId(other, uid)];
      const active = !!inc && inc.status === 'active' && (inc.expires_at === null || inc.expires_at > now);
      const live = active && inc ? this.db.live[uid]?.[inc.share_id] : undefined;
      friends.push({
        uid: other,
        display_name: p.display_name || this.nameOf(other),
        gender: p.gender,
        avatar_thumb_url: p.avatar_thumb_url,
        avatar_version: this.db.users[other]?.avatar_version ?? null,
        incoming: active
          ? {
              active: true,
              last_seen_at: typeof live?.timestamp === 'number' ? live.timestamp : null,
              battery_pct: typeof live?.battery_pct === 'number' ? live.battery_pct : null,
              position: typeof live?.lat === 'number' && typeof live?.lng === 'number' ? { lat: live.lat, lng: live.lng } : null,
            }
          : null,
      });
    }
    return {
      profile: u ? { display_name: u.display_name, gender: u.gender ?? null } : null,
      favorite_ids: [...(u?.favorite_ids ?? [])],
      friends: friends.sort((a, b) => a.display_name.localeCompare(b.display_name, 'tr')),
      outgoing: Object.values(this.db.shares)
        .filter((s) => s.sender_id === uid)
        .map((s) => ({ receiver_id: s.receiver_id, status: s.status, expires_at: s.expires_at })),
      tokens: Object.values(this.db.widget_tokens)
        .filter((t) => t.uid === uid)
        .map((t) => ({ device_id: t.device_id, expires_at: t.expires_at, revoked: t.revoked, uses: { ...t.uses } })),
    };
  }

  /** Widget yer etiketi: hücre önbelleği ya da sahte Google (kota dışı, sunucu içi); ilk virgüle kadar kısa adres. */
  placeLabelAt(p: LatLng): string | null {
    const cell = geocodeCell(p);
    const hit = this.db.geocode_cache[cell];
    let label: string | null;
    if (hit) label = hit.label;
    else {
      const parsed = parseReverseGeocodeResponse(fakeReverseGeocode(geocodeQueryPoint(cell)));
      label = parsed.ok ? parsed.label : null;
    }
    return label ? (label.split(',')[0]?.trim() || null) : null;
  }

  /** Demo paneli "Widget oturumu sunucuda dolsun": token'larımın süresi sunucuda dolar (istemci bilmez). */
  expireWidgetTokens(uid: UserId, deviceId: string | null): number {
    const now = Date.now();
    let n = 0;
    for (const t of Object.values(this.db.widget_tokens)) {
      if (t.uid !== uid || t.revoked || t.expires_at <= now || (deviceId !== null && t.device_id !== deviceId)) continue;
      t.expires_at = now - 1;
      n++;
    }
    if (n) this.commit();
    return n;
  }

  /** Demo paneli "Hız sınırı dolsun": token'larımın bu saatlik penceresi 6/6 olur. */
  exhaustWidgetTokens(uid: UserId, deviceId: string | null): number {
    const now = Date.now();
    let n = 0;
    for (const t of Object.values(this.db.widget_tokens)) {
      if (t.uid !== uid || t.revoked || t.expires_at <= now || (deviceId !== null && t.device_id !== deviceId)) continue;
      t.uses = { window_start: now, count: QUICK_SHARE_LIMITS.perTokenPerHour };
      n++;
    }
    if (n) this.commit();
    return n;
  }

  /** Demo paneli: favorilerimi sunucu adına ayarlar (`favorites_set` ile aynı temizlik). Dönen: saklanan liste. */
  setFavoritesOf(uid: UserId, ids: readonly UserId[]): UserId[] {
    const u = this.db.users[uid];
    if (!u) return [];
    u.favorite_ids = sanitizeFavorites(ids, this.acceptedFriendIds(uid));
    this.commit();
    return [...u.favorite_ids];
  }

  private f6View(): DemoSnapshot['f6'] {
    const now = Date.now();
    const me = this.db.users[DEMO_ME];
    const mine = Object.values(this.db.widget_tokens).filter((t) => t.uid === DEMO_ME && !t.revoked && t.expires_at > now);
    return {
      myGender: me?.gender ?? null,
      myPhoto: !!me?.avatar_url,
      favorites: (me?.favorite_ids ?? []).map((id) => this.nameOf(id)),
      activeWidgetTokens: mine.length,
      quickSharesThisHour: mine.reduce((n, t) => n + (now - t.uses.window_start < HOUR ? t.uses.count : 0), 0),
    };
  }

  // --- Faz 2: bağlantı (QR) paylaşımı -------------------------------------------------------------

  private linkView(l: LinkRec): LinkShareView {
    return {
      link_id: l.link_id,
      session_id: l.session_id,
      token_hash: l.token_hash,
      status: l.status,
      share_mode: l.share_mode,
      started_at: l.started_at,
      expires_at: l.expires_at,
      end_reason: l.end_reason,
      version: l.version,
      extended_count: l.extended_count,
    };
  }

  /**
   * `link_acl/{hash}` aynası (backend `mirrorLinkAcl` + `alignLinkLive` / `removeLinkLive`), sürüm korumalı.
   * Bitişte sıra: mezar taşı → `link_live` silme. Açık izleyiciler commit sonrası aynı anda görür.
   */
  private mirrorLinkAcl(l: LinkRec, now: EpochMs): void {
    const cur = this.db.link_acl[l.token_hash];
    if (cur && cur.version > l.version) return;
    if (l.status === 'active') {
      const acl: LinkAclRec = { status: 'active', version: l.version, sender_id: l.sender_id, link_id: l.link_id, share_mode: l.share_mode, started_at: l.started_at };
      if (l.expires_at !== null) acl.expires_at = l.expires_at;
      this.db.link_acl[l.token_hash] = acl;
      const copy = this.db.link_live[l.token_hash];
      if (copy) {
        copy.share_mode = l.share_mode;
        if (l.expires_at === null) delete copy.expires_at;
        else copy.expires_at = l.expires_at;
      }
    } else {
      const t: LinkAclRec = { status: 'ended', version: l.version, ended_at: l.ended_at ?? now };
      if (l.end_reason) t.end_reason = l.end_reason;
      this.db.link_acl[l.token_hash] = t;
      delete this.db.link_live[l.token_hash];
    }
  }

  /** Eski özeti kapatır (token yenileme): mezar taşı + canlı kopya silinir. */
  private closeLinkHash(hash: string, version: number, now: EpochMs): void {
    this.db.link_acl[hash] = { status: 'ended', version, ended_at: now, end_reason: 'stopped_by_sender' };
    delete this.db.link_live[hash];
  }

  private endLink(l: LinkRec, reason: LinkEndReason, now: EpochMs): boolean {
    if (l.status !== 'active') {
      this.mirrorLinkAcl(l, now); // idempotent: kalan ACL / canlı kopya kapanır
      return false;
    }
    l.status = 'ended';
    l.end_reason = reason;
    l.ended_at = now;
    l.version += 1;
    l.updated_at = now;
    this.mirrorLinkAcl(l, now);
    return true;
  }

  private isLinkLive(l: LinkRec, now: EpochMs): boolean {
    return l.status === 'active' && (l.expires_at === null || l.expires_at > now);
  }

  /** Sunucu token'ı: 32 bayt kriptografik rastgele (crypto.getRandomValues) → core base64url. */
  private newToken(): string {
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
    if (!c?.getRandomValues) return fail('internal', 'Güvenli rastgele sayı üreteci yok');
    return encodeLinkToken(c.getRandomValues(new Uint8Array(LINK_TOKEN_BYTES)));
  }

  /** Firestore otomatik kimliği gibi: 20 karakter [A-Za-z0-9]. */
  private newLinkId(): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
    const bytes = c?.getRandomValues ? c.getRandomValues(new Uint8Array(20)) : Uint8Array.from({ length: 20 }, () => Math.floor(Math.random() * 256));
    let id = '';
    for (const b of bytes) id += alphabet[b % alphabet.length];
    return this.db.links[id] ? this.newLinkId() : id;
  }

  private linkCreateResponse(l: LinkRec, token: string, now: EpochMs): LinkShareCreateResponse {
    return { ...this.linkView(l), token, url: buildLinkUrl(LINK_DOMAIN_DEFAULT, token), server_now: now };
  }

  private linkShareCreate(payload: unknown, uid: UserId, now: EpochMs): LinkShareCreateResponse {
    const data = this.parse(LinkShareCreateRequestSchema, payload);
    let resolved: { share_mode: ShareMode; expires_at: EpochMs | null };
    try {
      resolved = resolveDuration(data.duration, now, offsetFnForTimeZone(data.time_zone));
    } catch (e) {
      if (e instanceof DurationError) fail('invalid_duration', e.message);
      throw e;
    }
    if (!this.db.users[uid]) fail('unauthenticated');
    if (isInvisible(this.db.users[uid])) fail('invisible_mode');
    const mine = Object.values(this.db.links).filter((l) => l.sender_id === uid);
    if (mine.filter((l) => this.isLinkLive(l, now)).length >= LINK_LIMITS.maxActivePerUser) fail('link_limit_reached');
    if (mine.filter((l) => l.started_at > now - HOUR).length >= LINK_CREATE_PER_HOUR) fail('rate_limited');
    const token = this.newToken();
    const l: LinkRec = {
      link_id: this.newLinkId(),
      session_id: uuidV4(),
      audience: 'link',
      sender_id: uid,
      token_hash: linkTokenHash(token),
      status: 'active',
      share_mode: resolved.share_mode,
      started_at: now,
      expires_at: resolved.expires_at,
      ended_at: null,
      end_reason: null,
      version: 1,
      extended_count: 0,
      updated_at: now,
    };
    this.db.links[l.link_id] = l;
    // ACL yanıttan ÖNCE yazılır: gönderenin ilk konum örneği hemen kabul edilsin.
    this.mirrorLinkAcl(l, now);
    return this.linkCreateResponse(l, token, now);
  }

  private linkCreateReplay(stored: unknown, uid: UserId, now: EpochMs): LinkShareCreateResponse {
    const linkId = (stored as { link_id?: unknown } | null)?.link_id;
    const cur = typeof linkId === 'string' ? this.db.links[linkId] : undefined;
    if (!cur || cur.sender_id !== uid || !this.isLinkLive(cur, now)) return fail('share_not_active');
    const staleHash = cur.token_hash;
    const token = this.newToken();
    cur.token_hash = linkTokenHash(token);
    cur.version += 1;
    cur.updated_at = now;
    this.closeLinkHash(staleHash, cur.version, now);
    this.mirrorLinkAcl(cur, now);
    return this.linkCreateResponse(cur, token, now);
  }

  /** Gönderenin kendi bağlantısı; yok ya da başkasınınsa AYNI hata (kimlik taraması yok). */
  private ownLink(uid: UserId, linkId: string): LinkRec {
    const l = this.db.links[linkId];
    if (!l || l.sender_id !== uid) return fail('link_not_found');
    return l;
  }

  private linkShareExtend(payload: unknown, uid: UserId, now: EpochMs): LinkShareUpdateResponse {
    const data = this.parse(LinkShareExtendRequestSchema, payload);
    if (isInvisible(this.db.users[uid])) fail('invisible_mode');
    const l = this.ownLink(uid, data.link_id);
    if (l.status !== 'active') fail('share_not_active');
    if (!canExtend(l, now)) {
      if (l.expires_at !== null && l.expires_at <= now) fail('already_expired');
      fail('invalid_duration', 'Süresiz paylaşım uzatılamaz');
    }
    const r = extendExpiry(l, data.minutes, now);
    l.share_mode = r.share_mode;
    l.expires_at = r.expires_at;
    l.version += 1;
    l.extended_count += 1;
    l.updated_at = now;
    this.mirrorLinkAcl(l, now);
    return { ...this.linkView(l), server_now: now };
  }

  private linkShareStop(payload: unknown, uid: UserId, now: EpochMs): LinkShareUpdateResponse {
    const data = this.parse(LinkShareStopRequestSchema, payload);
    const l = this.ownLink(uid, data.link_id);
    // Süresi dolmuş ama taranmamış: neden "expired" kalır (doğru metin için).
    const reason: LinkEndReason = l.expires_at !== null && l.expires_at <= now ? 'expired' : 'stopped_by_sender';
    this.endLink(l, reason, now);
    return { ...this.linkView(l), server_now: now };
  }

  // --- Faz 2: Maps vekili (route_compute, geocode_reverse) ----------------------------------------

  private quota(uid: UserId, now: EpochMs): MapsQuotaRec {
    return (this.db.maps_quota[`${uid}_${quotaDay(now)}`] ??= { route: 0, geocode: 0, route_hits: 0, geocode_hits: 0 });
  }

  /** Google çağrısından ÖNCE bir birim ayırır (backend `reserveMapsQuota`; başarısız çağrı birimi geri vermez). */
  private reserveQuota(uid: UserId, kind: MapsQuotaKind, now: EpochMs): void {
    const q = this.quota(uid, now);
    if (q[kind] >= MAPS_DAILY_LIMITS[kind]) fail('quota_exceeded');
    q[kind] += 1;
  }

  private routeCompute(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(RouteComputeRequestSchema, payload);
    const key = routeCacheKey(data.origin, data.destination, data.travel_mode, now, uid);
    // 1. Önbellek (kota sayılmaz).
    const hit = this.db.route_cache[key];
    if (hit && hit.uid === uid && hit.expire_at > now) {
      this.quota(uid, now).route_hits += 1;
      return { distance_m: hit.distance_m, duration_s: hit.duration_s, polyline: hit.polyline, cached: true, computed_at: hit.computed_at };
    }
    // 2. Anahtar / Google erişimi, 3. kota.
    if (this.db.maps_down) fail('maps_unavailable');
    this.reserveQuota(uid, 'route', now);
    // 4. "Google" (backend gibi: DRIVE'da Essentials SKU, FieldMask yalnızca süre + mesafe + çizgi).
    const body = routesRequestBody(data.origin, data.destination, data.travel_mode, { drivePreference: 'TRAFFIC_UNAWARE' });
    const r = fakeComputeRoutes(body);
    if (r.status === 400 || r.status === 404) fail('route_not_found');
    if (r.status !== 200) fail('maps_unavailable');
    const parsed = parseRoutesResponse(r.json);
    if (!parsed) return fail('route_not_found');
    this.db.route_cache[key] = { uid, ...parsed, computed_at: now, expire_at: now + ROUTE_POLICY.cacheTtlMs };
    return { distance_m: parsed.distance_m, duration_s: parsed.duration_s, polyline: parsed.polyline, cached: false, computed_at: now };
  }

  private geocodeReverse(payload: unknown, uid: UserId, now: EpochMs) {
    const data = this.parse(GeocodeReverseRequestSchema, payload);
    const cell = geocodeCell(data);
    const hit = this.db.geocode_cache[cell];
    if (hit && hit.expire_at > now) {
      this.quota(uid, now).geocode_hits += 1;
      return { label: hit.label, cell, cached: true };
    }
    if (this.db.maps_down) fail('maps_unavailable');
    this.reserveQuota(uid, 'geocode', now);
    // Google'a kullanıcının tam konumu değil HÜCRE MERKEZİ sorulur.
    const parsed = parseReverseGeocodeResponse(fakeReverseGeocode(geocodeQueryPoint(cell)));
    if (!parsed.ok) return fail('maps_unavailable');
    this.db.geocode_cache[cell] = { label: parsed.label, created_at: now, expire_at: now + GEOCODE_POLICY.cacheTtlMs };
    return { label: parsed.label, cell, cached: false };
  }

  // --- demo kontrolleri (yan panel) ------------------------------------------------------------

  /**
   * "Bitişe 2 dk kalsın": aktif paylaşımlarımın bitişini öne çeker. Toplam süre korunur
   * (başlangıç da aynı kadar geri alınır), böylece uyarı anı (core extendPromptAt) hemen geçmiş olur.
   * Dönen değer: kısaltılan paylaşım sayısı.
   */
  shortenMyActiveShares(remainingMs: number): number {
    const now = Date.now();
    let n = 0;
    for (const s of Object.values(this.db.shares)) {
      if (s.sender_id !== DEMO_ME || s.status !== 'active' || s.expires_at === null) continue;
      const delta = s.expires_at - now - remainingMs;
      if (delta <= 0) continue;
      s.expires_at -= delta;
      s.started_at -= delta;
      if (s.share_mode === 'until_end_of_day' || s.share_mode === 'weekly') s.share_mode = 'timed';
      s.version += 1;
      s.updated_at = now;
      this.mirrorAcl(s);
      n++;
    }
    // Faz 2: QR bağlantılarım da (süresiz olanlar hariç). ACL + link_live expires_at hizalanır.
    for (const l of Object.values(this.db.links)) {
      if (l.sender_id !== DEMO_ME || !this.isLinkLive(l, now) || l.expires_at === null) continue;
      const delta = l.expires_at - now - remainingMs;
      if (delta <= 0) continue;
      l.expires_at -= delta;
      l.started_at -= delta;
      if (l.share_mode === 'until_end_of_day' || l.share_mode === 'weekly') l.share_mode = 'timed';
      l.version += 1;
      l.updated_at = now;
      this.mirrorLinkAcl(l, now);
      n++;
    }
    if (n) this.commit();
    return n;
  }

  myShortenableShares(): number {
    const now = Date.now();
    const shares = Object.values(this.db.shares).filter((s) => s.sender_id === DEMO_ME && s.status === 'active' && s.expires_at !== null && s.expires_at > now).length;
    const links = Object.values(this.db.links).filter((l) => l.sender_id === DEMO_ME && this.isLinkLive(l, now) && l.expires_at !== null).length;
    return shares + links;
  }

  /**
   * "Bağlantıyı sunucudan iptal et": en yeni aktif bağlantımı sunucu tarafında bitirir (başka cihazdan
   * "Paylaşımı durdur" ile aynı yol: kayıt → mezar taşı → link_live silme). Dönen: iptal edildi mi.
   */
  revokeLatestLink(): boolean {
    const now = Date.now();
    const live = Object.values(this.db.links)
      .filter((l) => l.sender_id === DEMO_ME && this.isLinkLive(l, now))
      .sort((a, b) => b.started_at - a.started_at);
    const l = live[0];
    if (!l) return false;
    this.endLink(l, 'stopped_by_sender', now);
    this.commit();
    return true;
  }

  /** "Google yanıt vermesin": önbellekte olmayan route_compute / geocode_reverse → maps_unavailable. */
  setMapsDown(down: boolean): void {
    this.db.maps_down = down;
    this.commit();
  }

  isSharingWithMe(bot: UserId): boolean {
    const s = this.db.shares[shareId(bot, DEMO_ME)];
    return !!s && s.status === 'active' && (s.expires_at === null || s.expires_at > Date.now());
  }

  botStopSharing(bot: UserId): boolean {
    const s = this.db.shares[shareId(bot, DEMO_ME)];
    if (!s) return false;
    const ok = this.endShare(s, 'stopped_by_sender', Date.now());
    this.commit();
    return ok;
  }

  /** Bot bana yeni bir paylaşım başlatır (1 saat) ve hemen taze bir paket gönderir. */
  botStartSharing(bot: UserId): boolean {
    // Faz 8: bot bana yalnızca `location_view` izni varken paylaşır.
    const ok = this.botShareNow(bot, Date.now());
    if (ok) this.commit();
    return ok;
  }

  /** "Arkadaşlık isteği gelsin": önce Elif (değilse yeni bir sanal kişi) bana istek gönderir. */
  incomingFriendRequest(): string {
    const now = Date.now();
    const elif = PEOPLE.elif.uid;
    const fid = friendshipId(elif, DEMO_ME);
    let from: UserId = elif;
    if (this.db.friendships[fid]) from = this.createVirtualUser(this.randomInviteCode(), now).uid;
    this.addPendingRequest(from, DEMO_ME, now);
    this.commit();
    return this.db.users[from]?.display_name ?? 'Biri';
  }

  // --- Faz 3 demo paneli ------------------------------------------------------------------------

  /**
   * "Ayşe'nin pili %14'e düşsün": Ayşe'nin pili değişir, telefonu hemen yeni paket yayınlar (pil değişti) ve
   * düşük pil tetikleyicisi değişince `battery_low_notify` çağırır → bana push. Dönen: bildirim durumu.
   */
  setAyseBattery(pct: number): BatteryLowNotifyResponse['status'] | 'not_sharing' {
    const now = Date.now();
    const bot = this.db.bots[PEOPLE.ayse.uid];
    if (!bot) return 'not_sharing';
    bot.battery = Math.max(0, Math.min(100, Math.round(pct)));
    bot.charging = false;
    const s = this.db.shares[shareId(PEOPLE.ayse.uid, DEMO_ME)];
    if (!s || s.status !== 'active' || (s.expires_at !== null && s.expires_at <= now)) {
      this.commit();
      return 'not_sharing';
    }
    this.botPublish(PEOPLE.ayse.uid, now, true);
    const r = this.applyBatteryAlert(PEOPLE.ayse.uid, s.session_id, bot.battery, false, [s], now);
    this.commit();
    return r.status;
  }

  /**
   * "Mehmet'in bağlantısı kopsun": Mehmet'in telefonu çekim alanı dışında, paket gelmiyor. Demo bekleme süresini
   * atlar: son paketi ~1 saat önceye çekilir (hb 15 dk → 4·hb + 30 sn aşıldı). Paylaşım yoksa / çok yeniyse
   * haftalık paylaşım 2 gün önce başlamış gibi kurulur.
   */
  mehmetDisconnect(): boolean {
    const now = Date.now();
    const id = PEOPLE.mehmet.uid;
    const bot = this.db.bots[id];
    if (!bot || !this.areFriends(id, DEMO_ME)) return false;
    let s = this.db.shares[shareId(id, DEMO_ME)];
    const at = now - MEHMET_OFFLINE_AGE_MS;
    if (!s || s.status !== 'active' || (s.expires_at !== null && s.expires_at <= now) || s.started_at > at) {
      s = this.startBotShare(id, { kind: 'weekly' }, now - 2 * DAY) ?? undefined;
      if (!s) return false;
    }
    bot.offline = true;
    bot.kind = 'heartbeat';
    bot.next_at = Number.MAX_SAFE_INTEGER;
    this.seedPacket(id, bot.spot, at, bot.battery, 0, this.botHb(id));
    this.commit();
    return true;
  }

  /** Mehmet'in bağlantısı geri gelir: hemen taze paket. */
  mehmetReconnect(): boolean {
    const bot = this.db.bots[PEOPLE.mehmet.uid];
    if (!bot) return false;
    bot.offline = false;
    const ok = this.botPublish(PEOPLE.mehmet.uid, Date.now(), true);
    this.commit();
    return ok;
  }

  // --- Faz 15 demo paneli: tünel / metro ve mola -------------------------------------------------

  /**
   * Bot tünele / metroya girer: `agoMs` önce son paketi (`sig: under`, doğruluk 160 m) gönderir ve susar. Alıcı
   * haritasında son bilinen noktada "Sinyal zayıf / Kapalı alan" rozeti çıkar. `brk` verilirse mola paketi
   * ("☕ Moladayım" + bitiş): rozet ÇIKMAZ.
   */
  botGoesDark(botId: UserId, mode: 'tunnel' | 'break', agoMs: number): boolean {
    const now = Date.now();
    const bot = this.db.bots[botId];
    const s = this.db.shares[shareId(botId, DEMO_ME)];
    if (!bot || !s || s.status !== 'active' || !hasGrant(this.grantOf(botId, DEMO_ME), 'location_view')) return false;
    const at = now - agoMs;
    const pos = this.botPosition(botId);
    const extras: PacketExtras =
      mode === 'tunnel'
        ? { hb: this.botHb(botId), sig: 'under' }
        : { hb: this.botHb(botId), note: '☕ Moladayım', note_exp: now + 15 * MINUTE, brk: now + 15 * MINUTE };
    const [packet] = buildPackets(
      { lat: pos.lat, lng: pos.lng, accuracy: mode === 'tunnel' ? 160 : 12, speed_mps: mode === 'tunnel' ? 9 : 0, heading: null, timestamp: at, mocked: false },
      { batteryLevel: bot.battery / 100, isCharging: bot.charging },
      botId,
      [{ share_id: s.share_id, receiver_id: DEMO_ME, share_mode: s.share_mode, expires_at: s.expires_at }],
      now,
      mode === 'tunnel' ? 'automotive' : 'still',
      extras,
    );
    if (!packet) return false;
    for (const [path, value] of Object.entries(toFanoutUpdate([packet]))) {
      const [, receiver, id] = path.split('/');
      if (!receiver || !id) continue;
      (this.db.live[receiver] ??= {})[id] = { ...(value as Record<string, unknown>), server_ts: at };
    }
    bot.offline = true;
    bot.next_at = Number.MAX_SAFE_INTEGER;
    this.commit();
    return true;
  }

  /** Bot tünelden / moladan çıkar: hemen taze paket (rozet "Yeniden canlı"ya döner). */
  botBackOnline(botId: UserId): boolean {
    const bot = this.db.bots[botId];
    if (!bot) return false;
    bot.offline = false;
    const ok = this.botPublish(botId, Date.now(), true);
    this.commit();
    return ok;
  }

  /** Panel: kişi tercihiyle bastırılan push sayısı + tercihlerim. */
  contactPrefsOf(uid: UserId): Record<UserId, ContactNotifyPref> {
    return parseContactPrefs(this.db.users[uid]?.contact_prefs);
  }

  // --- Faz 4 demo paneli ------------------------------------------------------------------------

  /** Botun şu anki konumu: bana giden canlı paketi, yoksa durduğu yer. */
  private botPosition(bot: UserId): { lat: number; lng: number; accuracy: number } {
    const live = this.db.live[DEMO_ME]?.[shareId(bot, DEMO_ME)];
    if (live && typeof live.lat === 'number' && typeof live.lng === 'number') {
      return { lat: live.lat, lng: live.lng, accuracy: typeof live.accuracy === 'number' ? live.accuracy : 12 };
    }
    const b = this.db.bots[bot];
    const at = b?.kind === 'walker' ? (AYSE_PATH[2] as LatLng) : (b?.spot ?? MEHMET_SPOT);
    return { lat: at.lat, lng: at.lng, accuracy: 10 };
  }

  /** "Ayşe 'Buradayım' göndersin" / "Mehmet 'Yoldayım'": bot bana ping atar (demo: soğuma atlanır). Dönen: gönderildi mi. */
  botPing(bot: UserId, kind: PingKind, etaS: number | null = null): boolean {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return false;
    delete this.db.ping_pair[`${bot}_${DEMO_ME}`];
    const pos = this.botPosition(bot);
    try {
      this.pingSendNow(bot, { to: DEMO_ME, kind, location: kind === 'here' || etaS !== null ? { ...pos, timestamp: now } : null, eta_s: etaS }, now);
    } catch {
      return false;
    }
    this.commit();
    return true;
  }

  /** Bot durum notu (null = kaldır); bot hemen yeni paket yayınlar. Dönen: bana canlı paylaşıyor mu. */
  setBotStatusNote(bot: UserId, note: { emoji: string | null; text: string; ms: number } | null): boolean {
    const now = Date.now();
    if (note) this.db.bot_notes[bot] = { emoji: note.emoji, text: note.text, expires_at: now + note.ms };
    else delete this.db.bot_notes[bot];
    const sharing = this.isSharingWithMe(bot);
    const b = this.db.bots[bot];
    if (sharing && b && !b.offline) this.botPublish(bot, now, true);
    this.commit();
    return sharing;
  }

  hasBotStatusNote(bot: UserId): boolean {
    const n = this.db.bots[bot] ? this.db.bot_notes[bot] : undefined;
    return !!n && n.expires_at > Date.now();
  }

  /** "Ayşe park yeri notu paylaşsın": bulunduğu yerde, yalnızca bana görünür, 4 saat (varsa aynı notu tazeler). */
  botPlaceNote(bot: UserId): boolean {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return false;
    const pos = this.botPosition(bot);
    const existing = Object.values(this.db.place_notes).find((n) => n.owner_id === bot && n.text === 'Park yeri burası' && n.expires_at > now);
    this.upsertNote(
      bot,
      { note_id: existing?.note_id ?? null, emoji: '🅿️', text: 'Park yeri burası', position: { lat: pos.lat - 0.0004, lng: pos.lng + 0.0003, accuracy: 8 }, visible_to: [DEMO_ME], duration_ms: 4 * HOUR },
      now,
    );
    this.commit();
    return true;
  }

  /**
   * Faz 14: "Ayşe 'Burada Buluşalım' pini bıraksın": yürüdüğü yolun sonunda (Altıyol), bana görünür, 4 saat; Ayşe yolun
   * başından yürümeye başlar → haritada / kilit ekranında varış dakikası azalır.
   */
  botMeetPin(bot: UserId): boolean {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return false;
    this.grantScope(bot, DEMO_ME, 'location_view', 'manual', now);
    // Pin Bahariye'nin güney ucunda (bana yakın); Ayşe kuzey uçta, geri dönerken pine doğru yürür (git-gel yolu).
    const start = AYSE_PATH[0] as LatLng;
    this.upsertNote(
      bot,
      { note_id: null, emoji: null, text: 'Bahariye girişi', position: { lat: start.lat, lng: start.lng, accuracy: 6 }, visible_to: [DEMO_ME], duration_ms: 4 * HOUR, pin: { kind: 'meet', scope: 'timed', event_id: null, park: null } },
      now,
    );
    const b = this.db.bots[bot];
    if (b?.kind === 'walker') {
      b.walk_origin = now - Math.round((this.ayseePathLen() / WALK_SPEED_MPS) * 1000);
      b.next_at = now;
    }
    this.refreshBotPacket(bot, now);
    this.commit();
    return true;
  }

  private ayseePathLen(): number {
    let len = 0;
    for (let i = 1; i < AYSE_PATH.length; i++) len += haversineM(AYSE_PATH[i - 1]!, AYSE_PATH[i]!);
    return len;
  }

  /** Faz 14: "Ayşe buluşma noktasına vardı": yürüyüş pinin olduğu uca sarılır (≤ 60 m → "Ayşe geldi"). */
  botArriveAtMeetPin(bot: UserId): boolean {
    const now = Date.now();
    const b = this.db.bots[bot];
    if (!b || b.kind !== 'walker') return false;
    b.walk_origin = now - Math.round(((2 * this.ayseePathLen()) / WALK_SPEED_MPS) * 1000) + 4_000;
    b.next_at = now;
    this.refreshBotPacket(bot, now);
    this.commit();
    return true;
  }

  /** Faz 14: "Ayşe park yerini paylaşsın": kat / blok notlu park pini, bana görünür. */
  botParkPin(bot: UserId): boolean {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return false;
    this.grantScope(bot, DEMO_ME, 'location_view', 'manual', now);
    const pos = this.botPosition(bot);
    this.upsertNote(
      bot,
      {
        note_id: null,
        emoji: null,
        text: '',
        position: { lat: 40.9877, lng: 29.0301, accuracy: 8 },
        visible_to: [DEMO_ME],
        duration_ms: 4 * HOUR,
        pin: { kind: 'park', scope: 'timed', event_id: null, park: { mode: 'car', block: 'B2', level: '-2', spot: 'Mavi', hint: 'Doğu Kapısı Yakını' } },
      },
      now,
    );
    // Yuva kuralı: Ayşe'nin önceki park pini kalkar.
    const mine = Object.values(this.db.place_notes).filter((n) => n.owner_id === bot && n.pin?.kind === 'park').sort((a, b2) => b2.created_at - a.created_at);
    for (const old of mine.slice(1)) delete this.db.place_notes[old.note_id];
    this.commit();
    return true;
  }

  /**
   * "Ayşe SOS göndersin": acil kişisi benim; tam konum (±6 m), adres, pil %23, bana doğru rota. Dönen: sos_id
   * ya da gönderilemedi (arkadaş değil).
   */
  botSos(bot: UserId): string | null {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return null;
    const list = this.db.emergency[bot] ?? [];
    if (!list.includes(DEMO_ME)) this.db.emergency[bot] = [DEMO_ME, ...list].slice(0, SOS_LIMITS.maxContacts);
    // Faz 8: acil kişi seçimi `sos_alert` izni demektir (emergency_contacts_set ile aynı).
    this.grantScope(bot, DEMO_ME, 'sos_alert', 'emergency_contact', now);
    const b = this.db.bots[bot];
    if (b) {
      b.battery = 23;
      b.charging = false;
    }
    const pos = this.botPosition(bot);
    try {
      const r = this.sosSendNow(
        bot,
        {
          location: { lat: pos.lat, lng: pos.lng, accuracy: 6, timestamp: now },
          battery_pct: 23,
          is_charging: false,
          route: { destination_label: this.nameOf(DEMO_ME), eta_s: 9 * 60, distance_m: 1_800 },
          address: null,
        },
        now,
        true,
      );
      if (b && this.isSharingWithMe(bot) && !b.offline) this.botPublish(bot, now, true);
      this.commit();
      return r.sos.sos_id;
    } catch {
      return null;
    }
  }

  /** "Ayşe güvende": botun aktif SOS'u `safe` ile kapanır, bana "güvende" push'u. Dönen: kapatılacak SOS var mıydı. */
  botSosResolve(bot: UserId): boolean {
    const a = Object.values(this.db.sos).find((x) => x.sender_id === bot && isSosActive(x));
    if (!a) return false;
    this.resolveSos(a, 'safe', Date.now(), true);
    this.commit();
    return true;
  }

  private f4View(): DemoSnapshot['f4'] {
    const now = Date.now();
    const ayse = PEOPLE.ayse.uid;
    const mine = Object.values(this.db.sos)
      .filter((a) => a.sender_id === DEMO_ME)
      .sort((a, b) => b.created_at - a.created_at)[0];
    return {
      myEmergencyContacts: (this.db.emergency[DEMO_ME] ?? []).map((u) => this.nameOf(u)),
      mySos: mine ? { status: mine.status, recipients: mine.recipient_ids.length, acks: Object.keys(mine.acks).length, updates: mine.update_count } : null,
      ayseSosActive: Object.values(this.db.sos).some((a) => a.sender_id === ayse && isSosActive(a)),
      ayseNote: this.hasBotStatusNote(ayse),
      placeNotesForMe: Object.values(this.db.place_notes).filter((n) => n.expires_at > now && (n.owner_id === DEMO_ME || n.visible_to.includes(DEMO_ME))).length,
      pingsForMe: Object.keys(this.db.ping_inbox[DEMO_ME] ?? {}).length,
    };
  }

  // --- Faz 5 demo paneli ------------------------------------------------------------------------

  /** Demo Ev bölgem (ad "Ev", tür home). */
  private myHomeZone(): Zone | null {
    return Object.values(this.db.zones[DEMO_ME] ?? {}).find((z) => z.kind === 'home') ?? null;
  }

  /**
   * "Ev bölgemi buraya kaydet (demo)": verilen noktada 150 m Ev bölgesi + "Vardığımda Ayşe'ye bildir" + "Çıkınca Ayşe
   * ile 1 saat paylaş" (her gün, gün boyu). Varsa aynı bölge güncellenir. Dönen: bölge ya da null (Ayşe arkadaş değil).
   */
  saveDemoHomeZone(at: LatLng): Zone | null {
    const now = Date.now();
    const ayse = PEOPLE.ayse.uid;
    if (!this.areFriends(DEMO_ME, ayse)) return null;
    const existing = this.myHomeZone();
    const res = this.upsertZone(
      DEMO_ME,
      {
        op_id: uuidV4(),
        zone_id: existing?.zone_id ?? null,
        kind: 'home',
        name: 'Ev',
        emoji: '🏠',
        center: at,
        radius_m: ZONE_LIMITS.defaultRadiusM,
        rules: [
          { rule_id: uuidV4(), trigger: 'arrive', action: 'notify', recipient_ids: [ayse], share_duration: null, days_mask: 127, window: null, enabled: true },
          { rule_id: uuidV4(), trigger: 'leave', action: 'start_share', recipient_ids: [ayse], share_duration: { kind: 'preset', preset: 'h1' }, days_mask: 127, window: null, enabled: true },
        ],
        enabled: true,
        time_zone: this.db.users[DEMO_ME]?.time_zone ?? DEFAULT_TZ,
      },
      now,
    );
    // Yeni kurulumda eski soğumalar senaryoyu bastırmasın.
    for (const t of ['arrive', 'leave']) delete this.db.zone_cooldowns[`${DEMO_ME}_${res.zone.zone_id}_${t}`];
    this.commit();
    return res.zone;
  }

  /** "Ayşe eve vardı": Ayşe'nin Ev bölgesi (kuralı: vardığımda Deniz'e bildir) → bana `zone_event` push'u. */
  botZoneArrive(bot: UserId): ZoneEventReportResponse | null {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return null;
    const existing = Object.values(this.db.zones[bot] ?? {}).find((z) => z.kind === 'home');
    // Faz 8: kural her seferinde yeniden yazılır (alıcı izni sonradan verildiyse kural geri gelsin; izinsizse düşer).
    const at = existing?.center ?? this.db.bots[bot]?.spot ?? (AYSE_PATH[0] as LatLng);
    const home = this.upsertZone(
      bot,
      {
        op_id: uuidV4(),
        zone_id: existing?.zone_id ?? null,
        kind: 'home',
        name: 'Ev',
        emoji: '🏠',
        center: { lat: at.lat, lng: at.lng },
        radius_m: ZONE_LIMITS.defaultRadiusM,
        rules: [{ rule_id: uuidV4(), trigger: 'arrive', action: 'notify', recipient_ids: [DEMO_ME], share_duration: null, days_mask: 127, window: null, enabled: true }],
        enabled: true,
        time_zone: DEFAULT_TZ,
      },
      now,
    ).zone;
    // Demo: tekrar denenebilsin diye sunucu soğuması atlanır (filtre ve kurallar aynı).
    delete this.db.zone_cooldowns[`${bot}_${home.zone_id}_arrive`];
    try {
      const r = this.zoneEventNow(bot, home.zone_id, 'arrive', now, now);
      this.commit();
      return r;
    } catch {
      return null;
    }
  }

  /** "Ayşe buluşma noktası önersin": Ayşe + ben (`myPos`) için kafe önerisi → ilki bana paylaşılır (push + kart). */
  botMeetupSuggest(bot: UserId, myPos: LatLng): string | null {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return null;
    const pos = this.botPosition(bot);
    try {
      const participants: MeetupParticipant[] = [
        { key: 'me', position: { lat: pos.lat, lng: pos.lng }, mode: 'WALK' },
        { key: DEMO_ME, position: { lat: myPos.lat, lng: myPos.lng }, mode: 'WALK' },
      ];
      const res = this.suggestMeetup(bot, participants, 'cafe', now);
      const best = res.suggestions[0];
      if (!best) return null;
      const m = this.shareMeetup(
        bot,
        { op_id: uuidV4(), to: [DEMO_ME], place: best.place, etas: best.etas, meet_at: now + 30 * MINUTE, note: 'Kahve içelim mi? ☕' },
        now,
      );
      this.commit();
      return m.meetup_id;
    } catch {
      return null;
    }
  }

  private f5View(): DemoSnapshot['f5'] {
    const now = Date.now();
    const home = this.myHomeZone();
    const last = (this.db.zone_events[DEMO_ME] ?? [])[0];
    const q = this.db.maps_quota[`${DEMO_ME}_${quotaDay(now)}`];
    return {
      homeZone: home ? { zone_id: home.zone_id, name: home.name, center: home.center, radius_m: home.radius_m, rules: home.rules.length, enabled: home.enabled } : null,
      myZones: Object.keys(this.db.zones[DEMO_ME] ?? {}).length,
      lastZoneEvent: last
        ? { zone_name: this.db.zones[DEMO_ME]?.[last.zone_id]?.name ?? 'Bölge', transition: last.transition, at: last.occurred_at, notified: last.notified, suppressed: last.suppressed }
        : null,
      activeMeetups: Object.values(this.db.meetups).filter((m) => isMeetupActive(m, now) && (m.from === DEMO_ME || m.to.includes(DEMO_ME))).length,
      meetupQueries: q?.meetup ?? 0,
      meetupHits: q?.meetup_hits ?? 0,
      meetupLimit: MEETUP_LIMITS.perUserDailyLimit,
    };
  }

  // --- Faz 8: izin istekleri, kişi izinleri, görünmez mod, onay ------------------------------------

  /** Backend `permission_request_send`. Yanıt her zaman `sent` | `already_granted` (ret soğuması sızmaz). */
  private permissionRequestSendCall(payload: unknown, uid: UserId, now: EpochMs): PermissionRequestSendResponse {
    const req = this.parse(PermissionRequestSendSchema, payload);
    return this.permissionRequestNow(uid, req.target_id, req.scopes, now);
  }

  private permissionRequestNow(uid: UserId, target: UserId, scopes: readonly RequestableScope[], now: EpochMs): PermissionRequestSendResponse {
    if (target === uid) fail('invalid_argument');
    if (!canRequestPermission(this.pair(uid, target))) fail('not_friends');
    // Hedefin bana verdiği belge (granter = hedef); soğuma için sunucuya özel ret anları birleştirilir.
    const id = grantId(target, uid);
    const current = this.db.grants[id] ?? null;
    const plan = planPermissionRequest(current ? { ...current, declined_at: this.db.perm_declines[id] ?? {} } : null, scopes, now);
    const answer = (status: PermissionRequestSendResponse['status']): PermissionRequestSendResponse => ({ status, server_now: now });
    if (plan.kind === 'already_granted') return answer('already_granted');
    // Hepsi zaten (isteyenin gördüğü) bekleyen istekte: yazma / push yok, yanıt yine `sent`.
    if (plan.kind === 'noop') return answer('sent');
    if (plan.kind === 'cooldown') return fail('permission_cooldown');
    const dayKey = `${uid}_${quotaDay(now)}`;
    const count = this.db.perm_day[dayKey] ?? 0;
    if (count >= PERMISSION_REQUESTS_PER_DAY) fail('rate_limited');
    this.db.perm_day[dayKey] = count + 1;
    this.db.grants[id] = withPendingRequest(current ?? emptyGrantDoc(target, uid, now), plan.scopes, now);
    // Reddedilmiş / ret soğumasındaki kapsamlar granter'a gizli kalır (ret anı yeni istek anına taşınır), push yok.
    if (plan.hidden.length > 0) {
      const declined = { ...(this.db.perm_declines[id] ?? {}) };
      for (const sc of plan.hidden) declined[sc] = now;
      this.db.perm_declines[id] = declined;
    }
    if (plan.added.length === 0) return answer('sent');
    const data: Extract<PushData, { type: 'permission_request' }> = { type: 'permission_request', from: uid, scopes: plan.live.join(',') };
    this.push(target, { notification: { title: 'İzin isteği', body: permissionRequestText(this.db.users[uid]?.display_name || 'Bir arkadaşın', plan.live) }, data });
    // Demo: bot granter 6 sn sonra yanıt verir (sweepPhase8).
    if (target !== DEMO_ME && this.db.bots[target]) this.db.perm_auto[id] = now + AUTO_ACCEPT_MS;
    return answer('sent');
  }

  private grantedPush(to: UserId, by: UserId, scopes: readonly AccessScope[]): void {
    const data: Extract<PushData, { type: 'permission_granted' }> = { type: 'permission_granted', by, scopes: scopes.join(',') };
    this.push(to, { notification: { title: 'İzin verildi', body: permissionGrantedText(this.db.users[by]?.display_name || 'Arkadaşın', scopes) }, data });
  }

  /** Backend `permission_request_respond` (çağıran = granter). Retde push yok. */
  private permissionRequestRespondCall(payload: unknown, uid: UserId, now: EpochMs): PermissionRequestRespondResponse {
    const req = this.parse(PermissionRequestRespondSchema, payload);
    const requester = req.requester_id;
    if (requester === uid) fail('invalid_argument');
    if (!this.areFriends(uid, requester)) fail('not_friends');
    let resolved: { share_mode: ShareMode; expires_at: EpochMs | null } | null = null;
    if (req.share) {
      try {
        resolved = resolveDuration(req.share.duration, now, offsetFnForTimeZone(req.share.time_zone));
      } catch (e) {
        if (e instanceof DurationError) fail('invalid_duration', e.message);
        throw e;
      }
    }
    const id = grantId(uid, requester);
    const base = this.db.grants[id] ?? emptyGrantDoc(uid, requester, now);
    const r = withResponse({ ...base, declined_at: this.db.perm_declines[id] ?? {} }, req.grant_scopes, now, 'request');
    // Salt ret istemci belgesine dokunmaz (isteyen "bekliyor" görmeye devam eder); ret anları ayrı kayıtta.
    if (r.granted.length > 0) this.db.grants[id] = { ...r.doc, declined_at: {} };
    if (r.declined.length > 0) this.db.perm_declines[id] = r.doc.declined_at;
    let share: PermissionRequestRespondResponse['share'] = null;
    let share_skipped: PermissionRequestRespondResponse['share_skipped'] = null;
    if (resolved) {
      if (!hasGrant(this.grantOf(uid, requester), 'location_view')) share_skipped = 'no_location_view';
      else if (isInvisible(this.db.users[uid])) share_skipped = 'invisible';
      else {
        const sessionId = uuidV4();
        const sh = this.startShare(uid, requester, sessionId, resolved.share_mode, resolved.expires_at, now);
        share = { session_id: sessionId, shares: [this.toView(sh)] };
      }
    }
    if (r.granted.length > 0) this.grantedPush(requester, uid, r.granted);
    return { granted_scopes: r.granted, declined_scopes: r.declined, share, share_skipped, server_now: now };
  }

  /** Backend `permission_set`: açmak arkadaşlık + onay ister; kapatmak her zaman çalışır ve zinciri uygular. */
  private permissionSetCall(payload: unknown, uid: UserId, now: EpochMs): PermissionSetResponse {
    const req = this.parse(PermissionSetSchema, payload);
    const grantee = req.grantee_id;
    if (grantee === uid) fail('invalid_argument');
    if (req.granted) {
      if (!this.areFriends(uid, grantee)) fail('not_friends');
      this.grantScope(uid, grantee, req.scope, 'manual', now);
    } else {
      this.revokeScope(uid, grantee, req.scope, now);
    }
    return { grantee_id: grantee, scopes: grantedScopes(this.grantOf(uid, grantee)), server_now: now };
  }

  /** Giden etkin paylaşımlar ve bağlantılar `stopped_by_sender` ile biter (görünmez ol, onayı geri çek). */
  private endOutgoing(uid: UserId, now: EpochMs): { shares: ShareRec[]; links: number } {
    const shares = Object.values(this.db.shares).filter((sh) => sh.sender_id === uid && sh.status === 'active');
    for (const sh of shares) this.endShare(sh, sh.expires_at !== null && sh.expires_at <= now ? 'expired' : 'stopped_by_sender', now);
    let links = 0;
    for (const l of Object.values(this.db.links)) {
      if (l.sender_id === uid && this.isLinkLive(l, now) && this.endLink(l, 'stopped_by_sender', now)) links++;
    }
    return { shares, links };
  }

  /** Backend `invisible_set`. Arkadaşa "görünmez oldu" denmez; görünür olunca yalnızca seçilenler geri gelir. */
  private invisibleSetCall(payload: unknown, uid: UserId, now: EpochMs): InvisibleSetResponse {
    const req = this.parse(InvisibleSetRequestSchema, payload);
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    const prev = me.invisible?.on ? me.invisible : null;
    if (req.invisible) {
      const active = Object.values(this.db.shares).filter((sh) => sh.sender_id === uid && sh.status === 'active');
      const fresh = planInvisibleOn(active, now);
      // Zaten görünmezse eski anlık görüntü korunur (yalnızca yeni kişiler eklenir).
      const kept = prev?.snapshot ?? [];
      const snapshot = [...kept, ...fresh.filter((f) => !kept.some((k) => k.receiver_id === f.receiver_id))].slice(0, INVISIBLE_SNAPSHOT_MAX);
      const ended = this.endOutgoing(uid, now);
      // Faz 14: paylaşılmış park pinleri özelleşir.
      for (const n of Object.values(this.db.place_notes)) {
        if (n.owner_id === uid && n.pin?.kind === 'park' && n.visible_to.length) n.visible_to = [];
      }
      // Faz 9: etkin anlık fotoğraf biter (nesne hemen silinir); Güvenli Dönüş sürer.
      this.endProofsOf(uid, 'invisible', now);
      me.invisible = { on: true, since: prev?.since ?? now, snapshot, links_ended: (prev?.links_ended ?? 0) + ended.links };
      return { invisible: true, restored_receiver_ids: [], skipped_receiver_ids: [], server_now: now };
    }
    const restoreIds = [...new Set(req.restore_receiver_ids ?? [])].filter((id) => id !== uid);
    const snapshot = prev?.snapshot ?? [];
    if (me.invisible) me.visible_since = now;
    me.invisible = null;
    const plan = planInvisibleRestore(snapshot, restoreIds, now, (id) => canShareLocation(this.pair(uid, id)));
    const skipped = new Set<UserId>(plan.skipped_receiver_ids);
    const restored: UserId[] = [];
    // Aynı bitiş = aynı oturum.
    const sessions = new Map<string, string>();
    for (const { entry, duration } of plan.restore) {
      let resolved: { share_mode: ShareMode; expires_at: EpochMs | null };
      try {
        resolved = resolveDuration(duration, now, offsetFnForTimeZone(DEFAULT_TZ));
      } catch {
        skipped.add(entry.receiver_id);
        continue;
      }
      const key = `${resolved.share_mode}:${resolved.expires_at ?? 'none'}`;
      const sid = sessions.get(key) ?? uuidV4();
      sessions.set(key, sid);
      this.startShare(uid, entry.receiver_id, sid, resolved.share_mode, resolved.expires_at, now);
      restored.push(entry.receiver_id);
    }
    return { invisible: false, restored_receiver_ids: restored, skipped_receiver_ids: [...skipped].filter((id) => !restored.includes(id)), server_now: now };
  }

  /** Backend `consent_accept`: gösterilen metin = onaylanan metin (sürüm + özet), değilse `consent_required`. */
  private consentAcceptCall(payload: unknown, uid: UserId, now: EpochMs): ConsentAcceptResponse {
    const req = this.parse(ConsentAcceptRequestSchema, payload);
    if (!isCurrentConsent(req)) fail('consent_required');
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    if (me.consent?.version === req.version) return { consent: { ...me.consent }, server_now: now };
    const consent: ProfileConsent = { version: req.version, accepted_at: now };
    const recs = (this.db.consents[uid] ??= {});
    // Ekleme amaçlı (backend ile aynı): önceki onay + geri çekme anı geçmişe taşınır.
    const history = withConsentHistory(recs[req.version]);
    recs[req.version] = {
      user_id: uid,
      version: req.version,
      text_sha256: req.text_sha256,
      scrolled_to_bottom: true,
      accepted_at: now,
      platform: req.platform,
      app_version: req.app_version,
      withdrawn_at: null,
      ...(history.length ? { history } : {}),
    };
    me.consent = consent;
    return { consent, server_now: now };
  }

  /**
   * Backend `consent_withdraw`: giden paylaşımlar ve bağlantılar biter, aktif SOS kapanır, yer notları silinir,
   * önerilen buluşmalar iptal olur; kayda `withdrawn_at`, profil onayı boşalır.
   */
  private consentWithdrawCall(payload: unknown, uid: UserId, now: EpochMs): ConsentWithdrawResponse {
    this.parse(ConsentWithdrawSchema, payload);
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    const ended = this.endOutgoing(uid, now);
    // Aktif SOS kapanır ("güvende" push'u), yer notları silinir, önerdiğim etkin buluşmalar iptal olur.
    for (const a of Object.values(this.db.sos)) if (a.sender_id === uid && a.status === 'active') this.resolveSos(a, 'safe', now, true);
    for (const n of Object.values(this.db.place_notes)) if (n.owner_id === uid) delete this.db.place_notes[n.note_id];
    for (const m of Object.values(this.db.meetups)) if (m.from === uid && isMeetupActive(m, now)) m.status = 'cancelled';
    // Faz 9: anlık fotoğraf biter; etkin Güvenli Dönüş iptal edilir (kişilere "iptal etti").
    this.endProofsOf(uid, 'consent_withdrawn', now);
    for (const d of Object.values(this.db.safe_returns)) if (d.owner_id === uid && d.status === 'active') this.applySafeReturn(d.safe_return_id, { type: 'cancel' }, now);
    const rec = me.consent ? this.db.consents[uid]?.[me.consent.version] : undefined;
    if (rec) rec.withdrawn_at = now;
    me.consent = null;
    return { consent: null, shares_ended: ended.shares.length, links_ended: ended.links, server_now: now };
  }

  /** Demo: botlar isteğime 6 sn sonra yanıt verir (hepsini verir); Can konum izni verince 1 saat paylaşır. */
  private sweepPhase8(now: EpochMs): boolean {
    let changed = false;
    for (const [id, at] of Object.entries(this.db.perm_auto)) {
      if (at > now) continue;
      delete this.db.perm_auto[id];
      changed = true;
      const doc = this.db.grants[id];
      if (!doc || !this.areFriends(doc.granter_id, doc.grantee_id)) continue;
      const full = { ...doc, declined_at: this.db.perm_declines[id] ?? {} };
      const pending = liveRequestScopes(full, now);
      if (pending.length === 0) continue;
      const r = withResponse(full, pending, now, 'request');
      if (r.granted.length === 0) continue;
      this.db.grants[id] = { ...r.doc, declined_at: {} };
      this.grantedPush(doc.grantee_id, doc.granter_id, r.granted);
      if (doc.granter_id === PEOPLE.can.uid && doc.grantee_id === DEMO_ME && r.granted.includes('location_view')) this.botShareNow(doc.granter_id, now);
    }
    const today = quotaDay(now);
    for (const k of Object.keys(this.db.perm_day)) {
      if (k.endsWith(`_${today}`)) continue;
      delete this.db.perm_day[k];
      changed = true;
    }
    return changed;
  }

  /** Bot bana 1 saatlik paylaşım başlatır (izin şart) ve hemen bir paket gönderir. Dönen: başladı mı. */
  private botShareNow(bot: UserId, now: EpochMs): boolean {
    const s = this.startBotShare(bot, { kind: 'preset', preset: 'h1' }, now);
    if (!s) return false;
    const b = this.db.bots[bot];
    if (b && b.kind === 'walker') b.walk_origin = now - 3 * MINUTE;
    // Hareketsiz bot (Can) paylaşırken seyrek nabız gönderir.
    if (b && b.kind === 'idle') b.kind = 'heartbeat';
    if (b) b.offline = false;
    this.botPublish(bot, now, true);
    return true;
  }


  // --- Konum İste (backend `handlers/requests.ts` ile aynı anlam) -----------------------------------

  /** Firestore `location_requests where requester_id == uid` ∪ `where target_id == uid`. */
  locationRequestsOf(uid: UserId): LocReqRec[] {
    return Object.values(this.db.loc_requests)
      .filter((r) => r.requester_id === uid || r.target_id === uid)
      .sort((a, b) => a.request_id.localeCompare(b.request_id))
      .map((r) => ({ ...r }));
  }

  private liveShare(sender: UserId, receiver: UserId, now: EpochMs): ShareRec | null {
    const s = this.db.shares[shareId(sender, receiver)];
    return s && s.status === 'active' && (s.expires_at === null || s.expires_at > now) ? s : null;
  }

  private locationRequestSendCall(payload: unknown, uid: UserId, now: EpochMs): LocationRequestSendResponse {
    const req = this.parse(LocationRequestSendSchema, payload);
    return this.locationRequestNow(uid, req.target_id, now);
  }

  private locationRequestNow(uid: UserId, target: UserId, now: EpochMs): LocationRequestSendResponse {
    if (target === uid) fail('invalid_argument');
    if (!this.areFriends(uid, target)) fail('not_friends');
    const id = locationRequestId(uid, target);
    if (this.liveShare(target, uid, now)) return { request_id: id, status: 'already_sharing', expires_at: null, server_now: now };
    const existing = this.db.loc_requests[id];
    if (existing && existing.status === 'pending' && existing.expires_at > now) {
      return { request_id: id, status: 'pending', expires_at: existing.expires_at, server_now: now };
    }
    if (existing && now - existing.created_at < LOCATION_REQUEST_LIMITS.pairCooldownMs) {
      fail('rate_limited');
    }
    const dayKey = `${uid}_${quotaDay(now)}`;
    const count = this.db.loc_req_day[dayKey] ?? 0;
    if (count >= LOCATION_REQUEST_LIMITS.perDay) fail('rate_limited');
    this.db.loc_req_day[dayKey] = count + 1;
    const rec: LocReqRec = {
      request_id: id,
      requester_id: uid,
      target_id: target,
      status: 'pending',
      created_at: now,
      expires_at: now + LOCATION_REQUEST_LIMITS.ttlMs,
      responded_at: null,
      share_id: null,
      updated_at: now,
    };
    this.db.loc_requests[id] = rec;
    const text = locationRequestPushText(this.db.users[uid]?.display_name);
    const data: Extract<PushData, { type: 'location_request' }> = { type: 'location_request', request_id: id, from: uid, title: text.title, body: text.body };
    this.push(target, { notification: text, data });
    if (target !== DEMO_ME && this.db.bots[target]) this.db.loc_req_auto[id] = now + AUTO_ACCEPT_MS;
    return { request_id: id, status: 'pending', expires_at: rec.expires_at, server_now: now };
  }

  private answeredPush(rec: LocReqRec, status: 'approved' | 'rejected'): void {
    const text = locationRequestAnsweredText(this.db.users[rec.target_id]?.display_name, status);
    const data: Extract<PushData, { type: 'location_request_answered' }> = { type: 'location_request_answered', request_id: rec.request_id, by: rec.target_id, status };
    this.push(rec.requester_id, { notification: text, data });
  }

  private locationRequestRespondCall(payload: unknown, uid: UserId, now: EpochMs): LocationRequestRespondResponse {
    const req = this.parse(LocationRequestRespondSchema, payload);
    const rec = this.db.loc_requests[req.request_id];
    if (!rec || rec.target_id !== uid) return fail('invalid_argument', 'İstek bulunamadı');
    if (rec.status !== 'pending') return fail('invalid_argument', 'İstek artık geçerli değil');
    if (rec.expires_at <= now) return fail('already_expired', 'İsteğin süresi doldu');
    if (!req.accept) {
      Object.assign(rec, { status: 'rejected', responded_at: now, updated_at: now });
      this.answeredPush(rec, 'rejected');
      return { request_id: rec.request_id, status: 'rejected', session_id: null, share: null, server_now: now };
    }
    return this.approveLocationRequest(rec, req.duration ?? { kind: 'preset', preset: 'h1' }, req.time_zone ?? DEFAULT_TZ, now);
  }

  private approveLocationRequest(rec: LocReqRec, duration: DurationChoice, tz: string, now: EpochMs): LocationRequestRespondResponse {
    const uid = rec.target_id;
    const requester = rec.requester_id;
    if (isInvisible(this.db.users[uid])) fail('invisible_mode');
    if (!this.areFriends(uid, requester)) fail('not_friends');
    let resolved: { share_mode: ShareMode; expires_at: EpochMs | null };
    try {
      resolved = resolveDuration(duration, now, offsetFnForTimeZone(tz));
    } catch (e) {
      if (e instanceof DurationError) fail('invalid_duration', e.message);
      throw e;
    }
    // Kabul = hedef → isteyen `location_view` (ters yön yazılmaz).
    if (!hasGrant(this.grantOf(uid, requester), 'location_view')) this.grantScope(uid, requester, 'location_view', 'location_request', now);
    if (!canShareLocation(this.pair(uid, requester))) fail('not_permitted');
    const current = this.liveShare(uid, requester, now);
    let share: ShareRec;
    if (current && (current.expires_at === null || (resolved.expires_at !== null && current.expires_at >= resolved.expires_at))) {
      share = current; // kabul asla kısaltmaz
    } else if (current) {
      Object.assign(current, { share_mode: resolved.share_mode, expires_at: resolved.expires_at, version: current.version + 1, updated_at: now, in_response_to: rec.request_id });
      this.mirrorAcl(current);
      share = current;
    } else {
      share = this.startShare(uid, requester, uuidV4(), resolved.share_mode, resolved.expires_at, now);
      share.in_response_to = rec.request_id;
    }
    Object.assign(rec, { status: 'approved', responded_at: now, share_id: share.share_id, updated_at: now });
    this.answeredPush(rec, 'approved');
    return { request_id: rec.request_id, status: 'approved', session_id: share.session_id, share: this.toView(share), server_now: now };
  }

  private locationRequestCancelCall(payload: unknown, uid: UserId, now: EpochMs): LocationRequestCancelResponse {
    const req = this.parse(LocationRequestCancelSchema, payload);
    const rec = this.db.loc_requests[req.request_id];
    if (!rec || rec.requester_id !== uid) return fail('invalid_argument', 'İstek bulunamadı');
    if (rec.status === 'pending') Object.assign(rec, { status: lrEffectiveStatus(rec, now) === 'expired' ? 'expired' : 'cancelled', responded_at: now, updated_at: now });
    return { status: rec.status, server_now: now } as LocationRequestCancelResponse;
  }

  /** Süresi dolan istek `expired`; bot hedefler isteğime 6 sn sonra yanıt verir (Zeynep reddeder, diğerleri 1 saat onaylar). */
  private sweepLocationRequests(now: EpochMs): boolean {
    let changed = false;
    for (const r of Object.values(this.db.loc_requests)) {
      if (r.status === 'pending' && r.expires_at <= now) {
        Object.assign(r, { status: 'expired', updated_at: now });
        changed = true;
      }
    }
    for (const [id, at] of Object.entries(this.db.loc_req_auto)) {
      if (at > now) continue;
      delete this.db.loc_req_auto[id];
      changed = true;
      const r = this.db.loc_requests[id];
      if (!r || r.status !== 'pending') continue;
      const rejects = r.target_id === PEOPLE.zeynep.uid || isInvisible(this.db.users[r.target_id]);
      if (rejects) {
        Object.assign(r, { status: 'rejected', responded_at: now, updated_at: now });
        this.answeredPush(r, 'rejected');
        continue;
      }
      try {
        this.approveLocationRequest(r, { kind: 'preset', preset: 'h1' }, DEFAULT_TZ, now);
        const b = this.db.bots[r.target_id];
        if (b) {
          if (b.kind === 'walker') b.walk_origin = now - 3 * MINUTE;
          if (b.kind === 'idle') b.kind = 'heartbeat';
          b.offline = false;
        }
        this.botPublish(r.target_id, now, true);
      } catch {
        // izin / arkadaşlık değiştiyse yanıt yok (istek süresi dolunca expired olur)
      }
    }
    const today = quotaDay(now);
    for (const k of Object.keys(this.db.loc_req_day)) {
      if (k.endsWith(`_${today}`)) continue;
      delete this.db.loc_req_day[k];
      changed = true;
    }
    return changed;
  }

  /** Demo paneli: "Mehmet konumunu istiyor" — Mehmet bana konum isteği gönderir (bekleme atlanır). */
  friendRequestsMyLocation(who: 'mehmet' | 'ayse' | 'can' = 'mehmet'): boolean {
    const now = Date.now();
    const from = PEOPLE[who].uid;
    if (!this.areFriends(from, DEMO_ME)) return false;
    const id = locationRequestId(from, DEMO_ME);
    const prev = this.db.loc_requests[id];
    if (prev && prev.status !== 'pending') delete this.db.loc_requests[id];
    // Ben ona zaten paylaşıyorsam istek oluşmaz: demo için önce o paylaşım biter.
    const mine = this.liveShare(DEMO_ME, from, now);
    if (mine) this.endShare(mine, 'stopped_by_sender', now);
    try {
      this.locationRequestNow(from, DEMO_ME, now);
    } catch {
      return false;
    }
    this.commit();
    return true;
  }

  // --- Faz 8 demo paneli ------------------------------------------------------------------------

  /** "Can konumunu görmek istiyor": Can bana `location_view` isteği gönderir (push + "İzin istekleri" kartı). */
  canRequestsMyLocation(): boolean {
    const now = Date.now();
    const can = PEOPLE.can.uid;
    if (!this.areFriends(can, DEMO_ME)) return false;
    const id = grantId(DEMO_ME, can);
    if (hasGrant(this.db.grants[id], 'location_view')) return false;
    // Demo: tekrar denenebilsin diye soğuma ve eski ret anı atlanır.
    delete this.db.perm_declines[id];
    const cur = this.db.grants[id];
    if (cur?.pending) this.db.grants[id] = { ...cur, pending: null };
    try {
      this.permissionRequestNow(can, DEMO_ME, ['location_view'], now);
    } catch {
      return false;
    }
    this.commit();
    return true;
  }

  ayseGrantsMe(): boolean {
    return hasGrant(this.grantOf(PEOPLE.ayse.uid, DEMO_ME), 'location_view');
  }

  /**
   * "Ayşe iznini geri alsın": Ayşe bana verdiği konum iznini kaldırır → paylaşımı sıradan bir durdurma gibi biter
   * (bana neden söylenmez). İzin yokken basılırsa Ayşe izni yeniden verir ve paylaşır. Dönen: yeni durum.
   */
  ayseRevokes(): 'revoked' | 'granted' | null {
    const now = Date.now();
    const ayse = PEOPLE.ayse.uid;
    if (!this.areFriends(ayse, DEMO_ME)) return null;
    if (this.ayseGrantsMe()) {
      this.revokeScope(ayse, DEMO_ME, 'location_view', now);
      this.commit();
      return 'revoked';
    }
    this.grantScope(ayse, DEMO_ME, 'location_view', 'manual', now);
    this.botShareNow(ayse, now);
    this.commit();
    return 'granted';
  }

  /** "Mehmet sana ping izni versin": Mehmet bana `ping` izni verir (bana "Mehmet sana izin verdi: …" push'u). */
  mehmetGrantsPing(): boolean {
    const now = Date.now();
    const mehmet = PEOPLE.mehmet.uid;
    if (!this.areFriends(mehmet, DEMO_ME) || hasGrant(this.grantOf(mehmet, DEMO_ME), 'ping')) return false;
    this.grantScope(mehmet, DEMO_ME, 'ping', 'manual', now);
    this.grantedPush(DEMO_ME, mehmet, ['ping']);
    this.commit();
    return true;
  }

  /** "Sözleşme güncellendi (yeniden onay)": onayım eski sürüme çekilir → uygulama "Metin güncellendi" kapısını açar. */
  bumpConsent(): void {
    const me = this.db.users[DEMO_ME];
    if (!me) return;
    me.consent = { version: DEMO_OLD_CONSENT_VERSION, accepted_at: me.consent?.accepted_at ?? Date.now() - 30 * DAY };
    this.commit();
  }

  /** Onayımı tamamen siler (ilk açılış kapısı). */
  resetConsent(): void {
    const me = this.db.users[DEMO_ME];
    if (!me) return;
    me.consent = null;
    this.commit();
  }

  private f8View(): DemoSnapshot['f8'] {
    const now = Date.now();
    const me = this.db.users[DEMO_ME];
    const seesMe = Object.entries(this.db.live)
      .filter(([r, inbox]) => r !== DEMO_ME && !!inbox[shareId(DEMO_ME, r)])
      .map(([r]) => this.nameOf(r))
      .sort((a, b) => a.localeCompare(b, 'tr'));
    const docs = Object.values(this.db.grants);
    const names = (list: PermissionGrantDoc[], pick: (d: PermissionGrantDoc) => UserId) => list.map((d) => this.nameOf(pick(d))).sort((a, b) => a.localeCompare(b, 'tr'));
    return {
      myInvisible: isInvisible(me),
      myDeliveriesCount: seesMe.length,
      seesMe,
      givenLocation: names(docs.filter((d) => d.granter_id === DEMO_ME && hasGrant(d, 'location_view')), (d) => d.grantee_id),
      receivedLocation: names(docs.filter((d) => d.grantee_id === DEMO_ME && hasGrant(d, 'location_view')), (d) => d.granter_id),
      grants: {
        given: docs.filter((d) => d.granter_id === DEMO_ME && grantedScopes(d).length > 0).length,
        received: docs.filter((d) => d.grantee_id === DEMO_ME && grantedScopes(d).length > 0).length,
      },
      pendingIncoming: docs.filter((d) => d.granter_id === DEMO_ME && liveRequestScopes({ ...d, declined_at: this.db.perm_declines[grantId(d.granter_id, d.grantee_id)] ?? {} }, now).length > 0).length,
      pendingOutgoing: docs.filter((d) => d.grantee_id === DEMO_ME && pendingScopes(d, now).length > 0).length,
      ayseGrantsMe: this.ayseGrantsMe(),
      mehmetGrantsPing: hasGrant(this.grantOf(PEOPLE.mehmet.uid, DEMO_ME), 'ping'),
      consent: me?.consent ? { version: me.consent.version, current: !consentRequired(me.consent) } : null,
    };
  }

  private receiverView(): DemoSnapshot['receiverView'] {
    const candidates = [PEOPLE.ayse.uid, ...Object.keys(this.db.live).filter((r) => r !== DEMO_ME && r !== PEOPLE.ayse.uid).sort()];
    for (const r of candidates) {
      const id = shareId(DEMO_ME, r);
      const live = this.db.live[r]?.[id];
      if (!live) continue;
      const trail = Object.entries(this.db.trail[r]?.[id] ?? {})
        .map(([pid, p]): Record<string, unknown> => ({ id: pid, ...p }))
        .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
      return { receiverId: r, name: this.db.users[r]?.display_name ?? r, live, trail };
    }
    return null;
  }


  // --- Faz 7: gizlilik ayarları ve "yola çıktı" ---------------------------------------------------

  /** RTDB aynası `privacy/{uid}/battery_share` (kural girdisi): yalnızca açıkça açılmışsa true. */
  private batteryShareOf(uid: UserId): boolean {
    return parsePrivacy(this.db.users[uid]?.privacy).battery_share;
  }

  /** Backend `privacySettingsSet`: verilmeyen alan korunur; kapatmak onaysız da yapılabilir (call() kapısı). */
  private privacySettingsSetCall(payload: unknown, uid: UserId, now: EpochMs): PrivacySettingsResponse {
    const d = this.parse(PrivacySettingsSetRequestSchema, payload);
    const u = this.db.users[uid];
    if (!u) return fail('unauthenticated');
    const prev = parsePrivacy(u.privacy);
    const next: PrivacySettings = { battery_share: d.battery_share ?? prev.battery_share, movement_alerts: d.movement_alerts ?? prev.movement_alerts, updated_at: now };
    u.privacy = next;
    return { privacy: { ...next }, server_now: now };
  }

  private movementReportCall(payload: unknown, uid: UserId, now: EpochMs): MovementReportResponse {
    const d = this.parse(MovementReportRequestSchema, payload);
    const r = this.movementNow(uid, d.at, now);
    if (uid === DEMO_ME) this.db.movement_last = { at: now, status: r.status, notified: r.notified_count };
    return r;
  }

  /**
   * Backend `movementReport`: alıcılar = şu an ETKİN paylaşımlarımın alıcıları ve "yola çıktı" tercihi açık olanlar.
   * Görünmezken / geç rapor / 30 dk soğuma / alıcı yoksa bildirim gitmez. Push'ta koordinat YOK.
   */
  private movementNow(uid: UserId, at: EpochMs, now: EpochMs): MovementReportResponse {
    const done = (status: MovementReportResponse['status'], n = 0): MovementReportResponse => ({ status, notified_count: n, server_now: now });
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    if (isInvisible(me)) return done('invisible');
    if (now - at > MOVEMENT_LIMITS.maxReportAgeMs || at > now + MOVEMENT_LIMITS.maxReportAgeMs) return done('stale');
    const last = this.db.movement_cooldown[uid] ?? null;
    if (last !== null && now - last < MOVEMENT_LIMITS.cooldownMs) return done('cooldown');
    const receivers = [
      ...new Set(
        Object.values(this.db.shares)
          .filter((s) => s.sender_id === uid && s.status === 'active' && (s.expires_at === null || s.expires_at > now))
          .map((s) => s.receiver_id),
      ),
    ];
    const to = receivers.filter((r) => parsePrivacy(this.db.users[r]?.privacy).movement_alerts);
    if (to.length === 0) return done('no_recipients');
    this.db.movement_cooldown[uid] = now;
    const data: Extract<PushData, { type: 'movement' }> = { type: 'movement', from: uid, kind: 'departed' };
    for (const r of to) this.push(r, { notification: movementPushText(me.display_name, 'departed'), data });
    return done('sent', to.length);
  }

  // --- Faz 7: etkinlikler -------------------------------------------------------------------------

  /** Firestore `events where member_ids array-contains uid orderBy updated_at desc limit 50`. */
  eventsOf(uid: UserId): EventDoc[] {
    return Object.values(this.db.events)
      .filter((e) => e.member_ids.includes(uid))
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 50);
  }

  /** `users/{uid}/notices orderBy created_at desc limit NOTICE_LIST_LIMIT` (30 gün). */
  noticesOf(uid: UserId): EventNotice[] {
    const cutoff = Date.now() - NOTICE_RETENTION_MS;
    return (this.db.notices[uid] ?? []).filter((n) => n.created_at > cutoff).slice(0, NOTICE_LIST_LIMIT);
  }

  private eventCtx(doc: Pick<EventDoc, 'time_zone'>, now: EpochMs): EventCtx {
    return { now, offsetAt: offsetFnForTimeZone(doc.time_zone) };
  }

  /** Saatlik / günlük sayaç (backend `rate_limits`): doluysa `rate_limited`; dönen fonksiyon BAŞARIDA sayar. */
  private eventRate(uid: UserId, kind: 'create' | 'action', limit: number, windowMs: number, now: EpochMs): () => void {
    const key = `${uid}_${kind}_${Math.floor(now / windowMs)}`;
    const n = this.db.event_rate[key] ?? 0;
    if (n >= limit) fail('rate_limited');
    return () => {
      this.db.event_rate[key] = n + 1;
    };
  }

  private eventFail(r: Extract<EventResult, { ok: false }>): never {
    return fail(r.error, undefined, r.extra);
  }

  /** Davet edilebilirler (Faz 8 `canInvite`): bana `meetup_invite` vermiş, kabul edilmiş arkadaşlar. */
  private eventInvitees(owner: UserId, candidates: readonly UserId[]): { allowed: UserId[]; anyFriend: boolean } {
    const list = [...new Set(candidates)].filter((u) => u !== owner && this.db.users[u]);
    const friends = list.filter((u) => this.areFriends(owner, u));
    return { allowed: friends.filter((u) => canInvite(this.pair(owner, u))), anyFriend: friends.length > 0 };
  }

  private eventCreateCall(payload: unknown, uid: UserId, now: EpochMs): EventResponse {
    return this.createEventAs(uid, this.parse(EventCreateRequestSchema, payload), now);
  }

  private createEventAs(uid: UserId, d: z.output<typeof EventCreateRequestSchema>, now: EpochMs): EventResponse {
    const counted = this.eventRate(uid, 'create', EVENT_LIMITS.createsPerDay, DAY, now);
    const active = Object.values(this.db.events).filter((e) => e.owner_id === uid && isActiveEventStage(e.stage)).length;
    if (active >= EVENT_LIMITS.maxActivePerOwner) fail('event_limit_reached');
    const { allowed, anyFriend } = this.eventInvitees(uid, d.invitee_ids);
    if (allowed.length === 0) fail(anyFriend ? 'not_permitted' : 'not_friends');
    const names: Record<UserId, string> = {};
    for (const u of [uid, ...allowed]) names[u] = this.db.users[u]?.display_name ?? '';
    const id = `e${randomHex32().slice(0, 19)}`;
    const r = createEventDoc(
      id,
      uid,
      {
        title: d.title,
        description: d.description,
        date: d.date,
        time_zone: d.time_zone,
        invitee_ids: allowed,
        names,
        venue_options: d.venue_options,
        time_minutes: d.time_minutes,
        vote_window_ms: d.vote_window_ms,
      },
      { now, offsetAt: offsetFnForTimeZone(d.time_zone) },
    );
    if (!r.ok) return this.eventFail(r);
    counted();
    this.commitEvent(r.doc, r.effects, now);
    const asked = [...new Set(d.invitee_ids)].filter((u) => u !== uid).length;
    return { event: clone(r.doc), skipped_count: asked - allowed.length, server_now: now };
  }

  /** Backend `mutateEvent`: üye değilse / yoksa AYNI `event_not_found`; değişiklik yoksa yazma ve bildirim yok. */
  private mutateEvent(eventId: string, uid: UserId, now: EpochMs, action: EventAction, skipped = 0): EventResponse {
    const doc = this.db.events[eventId];
    if (!doc || !doc.member_ids.includes(uid)) return fail('event_not_found');
    const counted = this.eventRate(uid, 'action', EVENT_LIMITS.actionsPerHour, HOUR, now);
    const r = reduceEvent(doc, uid, action, this.eventCtx(doc, now));
    if (!r.ok) return this.eventFail(r);
    counted();
    if (r.changed) this.commitEvent(r.doc, r.effects, now);
    return { event: clone(r.doc), skipped_count: skipped, server_now: now };
  }

  private eventInviteAddCall(payload: unknown, uid: UserId, now: EpochMs): EventResponse {
    const d = this.parse(EventInviteAddRequestSchema, payload);
    const doc = this.db.events[d.event_id];
    if (!doc || !doc.member_ids.includes(uid)) return fail('event_not_found');
    if (doc.owner_id !== uid) return fail('event_not_owner');
    const fresh = [...new Set(d.invitee_ids)].filter((u) => u !== doc.owner_id && !doc.invitee_ids.includes(u));
    const { allowed, anyFriend } = this.eventInvitees(uid, fresh);
    if (fresh.length > 0 && allowed.length === 0) return fail(anyFriend ? 'not_permitted' : 'not_friends');
    const names: Record<UserId, string> = {};
    for (const u of allowed) names[u] = this.db.users[u]?.display_name ?? '';
    return this.mutateEvent(d.event_id, uid, now, { type: 'invite_add', invitee_ids: allowed, names }, fresh.length - allowed.length);
  }

  /** Belge + hatırlatıcılar + bildirim kutusu + push (backend `commitResult`); sonra bot adımları planlanır. */
  private commitEvent(doc: EventDoc, effects: readonly EventEffect[], now: EpochMs): void {
    this.db.events[doc.event_id] = clone(doc);
    this.writeEventReminders(doc, effects);
    for (const o of this.eventOutgoing(doc, effects, now)) this.deliverEventNotice(o, now);
    this.scheduleEventBots(doc, now);
  }

  /** Backend `eventOutgoing`: alıcılar üyelerle sınırlı ve tekil; metinler core push metinleri. */
  private eventOutgoing(doc: EventDoc, effects: readonly EventEffect[], now: EpochMs): EventOutgoing[] {
    const members = new Set(doc.member_ids);
    const ownerName = doc.names[doc.owner_id] ?? '';
    const out: EventOutgoing[] = [];
    for (const e of effects) {
      if (e.type === 'reminders') continue;
      const to = [...new Set(e.to)].filter((u) => members.has(u));
      if (to.length === 0) continue;
      const id = doc.event_id;
      switch (e.type) {
        case 'invite':
          out.push({ to, type: 'event_invite', text: eventInvitePushText(ownerName, doc), data: { type: 'event_invite', event_id: id, from: doc.owner_id } });
          break;
        case 'stage':
          out.push({ to, type: 'event_stage', text: eventStagePushText(e.notice, doc, now), data: { type: 'event_stage', event_id: id, notice: e.notice } });
          break;
        case 'rsvp':
          out.push({
            to,
            type: 'event_rsvp',
            text: eventRsvpPushText(doc.names[e.by] ?? '', doc, e.status, e.note, e.venue_option_id, e.time_option_id),
            data: { type: 'event_rsvp', event_id: id, by: e.by, status: e.status },
          });
          break;
        case 'cancelled':
          out.push({ to, type: 'event_cancelled', text: eventCancelledPushText(ownerName, doc), data: { type: 'event_cancelled', event_id: id } });
          break;
      }
    }
    return out;
  }

  private deliverEventNotice(o: EventOutgoing, now: EpochMs): void {
    for (const u of o.to) {
      const notice: EventNotice = { notice_id: `n${randomHex32().slice(0, 19)}`, type: o.type, event_id: o.data.event_id, title: o.text.title, body: o.text.body, created_at: now };
      this.db.notices[u] = [notice, ...(this.db.notices[u] ?? [])].slice(0, NOTICE_LIST_LIMIT * 2);
      this.push(u, { notification: o.text, data: o.data });
    }
  }

  /** Backend `writeReminders`: listede olmayan türler iptal, olanlar (yeniden) planlanır. */
  private writeEventReminders(doc: EventDoc, effects: readonly EventEffect[]): void {
    const eff = [...effects].reverse().find((e): e is Extract<EventEffect, { type: 'reminders' }> => e.type === 'reminders');
    if (!eff) return;
    for (const kind of EVENT_REMINDER_KINDS) {
      const id = eventReminderId(doc.event_id, kind);
      const item = eff.items.find((i) => i.kind === kind);
      if (!item || doc.starts_at === null) {
        delete this.db.event_reminders[id];
        continue;
      }
      this.db.event_reminders[id] = { event_id: doc.event_id, kind, due_at: item.due_at, starts_at: doc.starts_at, sent: false, sent_at: null, outcome: null };
    }
  }

  /** Backend `fireReminder`: etkinlik hâlâ `final` ve başlangıç aynıysa; 2 sa'ten geç kalan `stale`. */
  private fireEventReminder(id: string, now: EpochMs): void {
    const rem = this.db.event_reminders[id];
    if (!rem || rem.sent) return;
    const doc = this.db.events[rem.event_id];
    if (!doc || doc.stage !== 'final' || doc.starts_at !== rem.starts_at) {
      delete this.db.event_reminders[id];
      return;
    }
    if (now - rem.due_at > EVENT_REMINDER_MAX_LATENESS_MS || now >= doc.starts_at) {
      Object.assign(rem, { sent: true, sent_at: now, outcome: 'stale' });
      return;
    }
    this.deliverEventNotice(
      {
        to: eventReminderRecipients(doc, rem.kind),
        type: 'event_reminder',
        text: eventReminderPushText(rem.kind, doc),
        data: { type: 'event_reminder', event_id: doc.event_id, kind: rem.kind },
      },
      now,
    );
    Object.assign(rem, { sent: true, sent_at: now, outcome: 'sent' });
  }

  /** Sistem eylemi (tick / üye çıkarma): değiştiyse yazar ve bildirir. */
  private applyEventSystem(eventId: string, action: EventAction, now: EpochMs): boolean {
    const doc = this.db.events[eventId];
    if (!doc) return false;
    const r = reduceEvent(doc, 'system', action, this.eventCtx(doc, now));
    if (!r.ok || !r.changed) return false;
    this.commitEvent(r.doc, r.effects, now);
    return true;
  }

  /** Backend `removePairFromEvents`: sahibi biri, davetlisi diğeri olan etkin etkinliklerden davetli çıkar. */
  private removePairFromEvents(a: UserId, b: UserId, now: EpochMs): void {
    for (const doc of Object.values(this.db.events)) {
      if (!isActiveEventStage(doc.stage) || !doc.member_ids.includes(a) || !doc.member_ids.includes(b)) continue;
      const target = doc.owner_id === a ? b : doc.owner_id === b ? a : null;
      if (target) this.applyEventSystem(doc.event_id, { type: 'remove_member', uid: target }, now);
    }
  }

  /** Süpürücü: yanıt süresi / gün sonu / tamamlanma, hatırlatmalar, bot adımları. */
  private sweepPhase7(now: EpochMs): boolean {
    let changed = false;
    for (const doc of Object.values(this.db.events)) {
      if (!isActiveEventStage(doc.stage)) continue;
      const at = eventNextActionAt(doc);
      if (at !== null && at <= now && this.applyEventSystem(doc.event_id, { type: 'tick' }, now)) changed = true;
    }
    for (const [id, rem] of Object.entries(this.db.event_reminders)) {
      if (rem.sent || rem.due_at > now) continue;
      this.fireEventReminder(id, now);
      changed = true;
    }
    for (const [key, at] of Object.entries(this.db.event_auto)) {
      if (at > now) continue;
      delete this.db.event_auto[key];
      changed = true;
      const [id, bot] = key.split('|');
      const doc = id ? this.db.events[id] : undefined;
      if (!doc || !bot) continue;
      const action = this.botEventAction(doc, bot, now);
      if (!action) continue;
      const r = reduceEvent(doc, bot, action, this.eventCtx(doc, now));
      if (r.ok && r.changed) this.commitEvent(r.doc, r.effects, now);
    }
    return changed;
  }

  private prunePhase7(now: EpochMs): boolean {
    let changed = false;
    for (const doc of Object.values(this.db.events)) {
      if (isActiveEventStage(doc.stage) || (doc.ended_at ?? doc.updated_at) + EVENT_LIMITS.retentionMs > now) continue;
      delete this.db.events[doc.event_id];
      changed = true;
    }
    for (const [id, rem] of Object.entries(this.db.event_reminders)) {
      if (rem.starts_at + DAY > now && this.db.events[rem.event_id]) continue;
      delete this.db.event_reminders[id];
      changed = true;
    }
    const cutoff = now - NOTICE_RETENTION_MS;
    for (const [uid, list] of Object.entries(this.db.notices)) {
      const kept = list.filter((n) => n.created_at > cutoff);
      if (kept.length === list.length) continue;
      this.db.notices[uid] = kept;
      changed = true;
    }
    for (const key of Object.keys(this.db.event_rate)) {
      const parts = key.split('_');
      const win = parts[parts.length - 2] === 'create' ? DAY : HOUR;
      if ((Number(parts[parts.length - 1]) + 1) * win > now) continue;
      delete this.db.event_rate[key];
      changed = true;
    }
    for (const [uid, at] of Object.entries(this.db.movement_cooldown)) {
      if (now - at <= MOVEMENT_LIMITS.cooldownMs) continue;
      delete this.db.movement_cooldown[uid];
      changed = true;
    }
    return changed;
  }

  /** Demo: bot üyelerin sıradaki adımı (varsa) birkaç saniye sonraya planlanır. */
  private scheduleEventBots(doc: EventDoc, now: EpochMs): void {
    if (!isActiveEventStage(doc.stage)) return;
    doc.member_ids.forEach((u, i) => {
      if (!this.db.bots[u]) return;
      const key = `${doc.event_id}|${u}`;
      if (this.db.event_auto[key] !== undefined || !this.botEventAction(doc, u, now)) return;
      this.db.event_auto[key] = now + (4 + ((i * 3) % 7)) * SECOND;
    });
  }

  /**
   * Demo botunun etkinlikteki sıradaki adımı. Davetli: yanıtı yoksa (ya da seçenek değişince eksik kaldıysa) TEK yanıt
   * verir: Can "Katılamayacağım" + not, diğerleri katılır ve bir mekan + saat seçer. `final`'de yanıtı olmayan (sonradan
   * eklenen) bot katılır. Bot sahip: sonuçlar gelince onaylar, eşitlikte ilk lideri seçer. Yapacak bir şey yoksa null.
   */
  private botEventAction(doc: EventDoc, bot: UserId, now: EpochMs): EventAction | null {
    const isOwner = bot === doc.owner_id;
    const answer = doc.answers[bot];
    if (doc.stage === 'final') {
      if (isOwner || answer || (doc.starts_at !== null && now >= doc.starts_at)) return null;
      return { type: 'respond', status: 'going' };
    }
    if (doc.stage !== 'voting') return null;
    if (isOwner) {
      if (doc.results_at === null || goingInvitees(doc).length === 0) return null;
      const venue = eventTally(doc, 'venue', now);
      const time = eventTally(doc, 'time', now);
      if (time.leaders.length === 0) return null;
      return {
        type: 'finalize',
        venue_option_id: venue.leaders.length > 1 ? (venue.leaders[0] ?? null) : null,
        time_option_id: time.leaders.length > 1 ? (time.leaders[0] ?? null) : null,
      };
    }
    if (answer && (answer.status === 'not_going' || isAnswerComplete(doc, answer, now))) return null;
    if (bot === PEOPLE.can.uid) return { type: 'respond', status: 'not_going', note: CAN_EVENT_NOTE };
    const seed = [...bot].reduce((a, c) => a + c.charCodeAt(0), 0);
    const times = timeCandidates(doc, now);
    if (times.length === 0) return null;
    const venue = doc.venue_options[seed % doc.venue_options.length];
    const time = times[(seed >> 1) % times.length];
    return { type: 'respond', status: 'going', venue_option_id: venue?.option_id ?? null, time_option_id: time?.option_id ?? null };
  }

  // --- Faz 7 demo paneli --------------------------------------------------------------------------

  /** "Ayşe etkinliğe davet etsin": yarın için 3 mekanlı, 2 saat seçenekli etkinlik; bana davet. Dönen: hata kodu ya da kimlik. */
  botCreateEvent(bot: UserId): { ok: true; event_id: string } | { ok: false; code: ErrorCode } {
    const now = Date.now();
    const tz = this.db.users[bot]?.time_zone ?? DEFAULT_TZ;
    const date = addDaysToDate(localDateOf(now, offsetFnForTimeZone(tz)), 1);
    try {
      const r = this.createEventAs(
        bot,
        {
          op_id: uuidV4(),
          title: 'Moda’da kahvaltı',
          description: 'Uzun zamandır toplanamadık. Yarın kahvaltıda buluşalım mı? Katılımını, mekanı ve saati tek seferde işaretle.',
          date,
          time_zone: tz,
          invitee_ids: [DEMO_ME],
          venue_options: AYSE_EVENT_VENUES.map((v) => ({ name: v.name, address: v.address ?? null, location: v.location ?? null, place_id: v.place_id ?? null })),
          time_minutes: [10 * 60, 11 * 60 + 30],
          vote_window_ms: 2 * HOUR,
        },
        now,
      );
      this.commit();
      return { ok: true, event_id: r.event.event_id };
    } catch (e) {
      return { ok: false, code: e instanceof DemoHttpsError ? e.details.code : 'internal' };
    }
  }

  /** "Hatırlatmayı şimdi gönder": üyesi olduğum her kesinleşmiş etkinliğin sıradaki hatırlatması hemen gider. */
  fireMyEventRemindersNow(): number {
    const now = Date.now();
    const next = new Map<string, string>();
    for (const [id, rem] of Object.entries(this.db.event_reminders)) {
      const doc = this.db.events[rem.event_id];
      if (rem.sent || !doc || !doc.member_ids.includes(DEMO_ME)) continue;
      const cur = next.get(rem.event_id);
      if (!cur || (this.db.event_reminders[cur]?.due_at ?? Infinity) > rem.due_at) next.set(rem.event_id, id);
    }
    for (const id of next.values()) this.fireEventReminder(id, now);
    if (next.size) this.commit();
    return next.size;
  }

  /** "Mehmet yola çıksın": botun hareket raporu (demo: soğuma sıfırlanır). */
  botDeparture(bot: UserId): MovementReportResponse['status'] {
    const now = Date.now();
    delete this.db.movement_cooldown[bot];
    const r = this.movementNow(bot, now, now);
    this.commit();
    return r.status;
  }

  private f7View(): DemoSnapshot['f7'] {
    const now = Date.now();
    const mine = Object.values(this.db.events).filter((e) => e.member_ids.includes(DEMO_ME));
    const pending = Object.values(this.db.event_reminders).filter((r) => !r.sent && mine.some((e) => e.event_id === r.event_id));
    const nextRem = pending.sort((a, b) => a.due_at - b.due_at)[0] ?? null;
    return {
      activeEvents: mine.filter((e) => isActiveEventStage(e.stage)).length,
      pendingReminders: pending.length,
      nextReminderAt: nextRem?.due_at ?? null,
      privacy: parsePrivacy(this.db.users[DEMO_ME]?.privacy),
      lastMovement: this.db.movement_last,
      movementCooldownLeftMs: Math.max(0, (this.db.movement_cooldown[DEMO_ME] ?? 0) + MOVEMENT_LIMITS.cooldownMs - now),
    };
  }

  // --- Faz 9: anlık fotoğraf ispatı (backend `handlers/proofs.ts`) --------------------------------

  /** Pencere başlıklı sayaç (backend `rate_limits`): doluysa `code` (+ `retry_after_ms`); geçerse sayar. */
  private f9Rate(uid: UserId, kind: string, limit: number, windowMs: number, now: EpochMs, code: ErrorCode = 'rate_limited'): void {
    const start = Math.floor(now / windowMs) * windowMs;
    const key = `${uid}|${kind}|${start}`;
    const n = this.db.f9_rate[key] ?? 0;
    if (n >= limit) fail(code, undefined, { retry_after_ms: start + windowMs - now });
    this.db.f9_rate[key] = n + 1;
  }

  /** Sahibin süresi dolmamış etkin fotoğrafı (en çok bir tane). */
  private activeProofOf(uid: UserId, now: EpochMs): ProofRec | null {
    return Object.values(this.db.proofs).find((p) => p.owner_id === uid && p.state === 'active' && p.expires_at > now) ?? null;
  }

  /** Fotoğrafı bitirir ve nesneyi hemen siler; bot sahibi yeni paket yayınlar (paketten `photo_*` düşer). */
  private endProof(p: ProofRec, reason: ProofEndReason, now: EpochMs): void {
    if (p.state !== 'active') return;
    this.proofObjects.remove(p.storage_path);
    this.db.proofs[p.proof_id] = { ...p, state: 'ended', end_reason: reason, ended_at: now, object_deleted: true, purge_at: Math.max(p.expires_at, now) + PROOF_LIMITS.purgeAfterMs };
    this.refreshBotPacket(p.owner_id, now);
  }

  private endProofsOf(uid: UserId, reason: ProofEndReason, now: EpochMs): number {
    let n = 0;
    for (const p of Object.values(this.db.proofs)) {
      if (p.owner_id !== uid || p.state !== 'active') continue;
      this.endProof(p, p.expires_at <= now ? 'expired' : reason, now);
      n++;
    }
    return n;
  }

  /** Bot bana paylaşıyorsa hemen yeni paket (paket alanları değişti). */
  private refreshBotPacket(bot: UserId, now: EpochMs): void {
    const b = this.db.bots[bot];
    if (b && !b.offline && this.isSharingWithMe(bot)) this.botPublish(bot, now, true);
  }

  /** Bot paketinin Faz 9 alanları: etkin fotoğraf + hedef durumu. */
  private botF9Extras(bot: UserId, now: EpochMs): PacketExtras {
    const out: PacketExtras = {};
    const p = this.activeProofOf(bot, now);
    if (p) {
      out.photo_id = p.proof_id;
      out.photo_exp = p.expires_at;
    }
    const d = this.db.bot_dest?.[bot];
    if (d) {
      out.dest_name = d.name;
      out.dest_state = d.state;
      if (d.state === 'near' && d.eta !== null) out.dest_eta = d.eta;
    }
    return out;
  }

  /** RTDB kuralı (`database.rules.json`): `photo_id` + `photo_exp` birlikte; `dest_name` + `dest_state`; `dest_eta` yalnızca near. */
  private validateF9Fields(v: Record<string, unknown>, deny: (why: string) => never, now: EpochMs): void {
    const int = (k: string) => (typeof v[k] === 'number' && Number.isInteger(v[k]) ? (v[k] as number) : deny(`${k} tam sayı olmalı`));
    if ('photo_id' in v || 'photo_exp' in v) {
      if (!('photo_id' in v) || !('photo_exp' in v)) deny('photo_id ve photo_exp birlikte olmalı');
      if (typeof v.photo_id !== 'string' || !PROOF_ID_RE.test(v.photo_id)) deny('photo_id');
      const exp = int('photo_exp');
      if (exp <= 0 || exp > now + PACKET_F9_LIMITS.photoExpMaxAheadMs) deny('photo_exp');
    }
    if ('dest_name' in v || 'dest_state' in v) {
      if (!('dest_name' in v) || !('dest_state' in v)) deny('dest_name ve dest_state birlikte olmalı');
      if (typeof v.dest_name !== 'string' || v.dest_name.length < 1 || v.dest_name.length > PACKET_F9_LIMITS.destNameMaxChars) deny('dest_name');
      if (!(DEST_STATES as readonly unknown[]).includes(v.dest_state)) deny('dest_state');
    }
    if ('dest_eta' in v) {
      if (v.dest_state !== 'near') deny('dest_eta yalnızca near');
      const eta = int('dest_eta');
      if (eta < 0 || eta > PACKET_F9_LIMITS.destEtaMax) deny('dest_eta');
    }
  }

  /**
   * Backend `proof_create`: tazelik → JPEG doğrulama (core `validateProofJpeg`, EXIF / COM atılır) → günlük sınır →
   * görünmez değil → önceki etkin fotoğraf `replaced` (nesnesi hemen silinir) → yeni kayıt (1 saat).
   */
  private proofCreateCall(payload: unknown, uid: UserId, now: EpochMs): ProofCreateResponse {
    const req = this.parse(ProofCreateRequestSchema, payload);
    if (!isFreshCapture(req.captured_at, now)) fail('proof_stale_capture');
    const img = validateProofJpeg(req.jpeg_b64, { width: req.width, height: req.height });
    if (!img.ok) return fail('proof_invalid', undefined, { reason: img.reason });
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    this.f9Rate(uid, 'proof_create', PROOF_LIMITS.perDay, DAY, now, 'proof_limit_reached');
    if (isInvisible(me)) fail('invisible_mode');
    let replaced: string | null = null;
    for (const p of Object.values(this.db.proofs)) {
      if (p.owner_id !== uid || p.state !== 'active') continue;
      this.endProof(p, p.expires_at <= now ? 'expired' : 'replaced', now);
      replaced ??= p.proof_id;
    }
    const proof_id = newProofId();
    const expires_at = proofExpiresAt(now);
    const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
    const doc: ProofRec = {
      proof_id,
      owner_id: uid,
      caption: sanitizeProofCaption(req.caption),
      source: 'camera',
      width: img.width,
      height: img.height,
      bytes: img.bytes.length,
      position: req.position
        ? { lat: round6(req.position.lat), lng: round6(req.position.lng), accuracy: req.position.accuracy === null ? null : Math.round(req.position.accuracy) }
        : null,
      captured_at: Math.min(req.captured_at, now),
      created_at: now,
      expires_at,
      state: 'active',
      end_reason: null,
      ended_at: null,
      object_deleted: false,
      storage_path: PATHS.proofObject(uid, proof_id),
      purge_at: expires_at + PROOF_LIMITS.purgeAfterMs,
    };
    this.db.proofs[proof_id] = doc;
    this.proofObjects.put(doc.storage_path, bytesToBase64(img.bytes));
    return { proof: toProofView(doc), replaced_proof_id: replaced, server_now: now };
  }

  /**
   * Backend `proof_get`: erişim HER istekte core `canViewProof` ile (sahibinden etkin paylaşım + sahibi görünür).
   * Erişimi olmayan `proof_not_found` (varlık sızmaz), süresi dolan / nesnesi silinen `proof_expired`.
   */
  private proofGetCall(payload: unknown, uid: UserId, now: EpochMs): ProofGetResponse {
    const req = this.parse(ProofGetRequestSchema, payload);
    const doc = this.db.proofs[req.proof_id];
    if (!doc || doc.owner_id !== req.owner_id) return fail('proof_not_found');
    const owner = this.db.users[doc.owner_id];
    const sh = doc.owner_id === uid ? undefined : this.db.shares[shareId(doc.owner_id, uid)];
    const access = canViewProof({
      proof: doc,
      viewerId: uid,
      now,
      hasActiveShareFromOwner: !!sh && sh.status === 'active' && (sh.expires_at === null || sh.expires_at > now),
      ownerInvisible: !owner || isInvisible(owner),
    });
    if (access === 'not_found') return fail('proof_not_found');
    if (access === 'expired') return fail('proof_expired');
    this.f9Rate(uid, 'proof_get', 240, HOUR, now);
    const b64 = this.proofObjects.get(doc.storage_path);
    if (!b64) return fail('proof_expired');
    return { proof: toProofView(doc), jpeg_b64: b64, server_now: now };
  }

  /** Backend `proof_delete` (onaydan muaf): yalnızca sahibi; biten fotoğrafta `deleted: false`. */
  private proofDeleteCall(payload: unknown, uid: UserId, now: EpochMs): ProofDeleteResponse {
    const req = this.parse(ProofDeleteRequestSchema, payload);
    const doc = this.db.proofs[req.proof_id];
    if (!doc || doc.owner_id !== uid) return fail('proof_not_found');
    if (doc.state !== 'active') {
      if (!doc.object_deleted) {
        this.proofObjects.remove(doc.storage_path);
        this.db.proofs[doc.proof_id] = { ...doc, object_deleted: true };
      }
      return { proof_id: doc.proof_id, deleted: false, server_now: now };
    }
    this.endProof(doc, 'deleted', now);
    return { proof_id: doc.proof_id, deleted: true, server_now: now };
  }

  // --- Faz 9: 200 m yaklaşma (backend `handlers/approach.ts`) ---------------------------------------

  private approachReportCall(payload: unknown, uid: UserId, now: EpochMs): ApproachReportResponse {
    const req = this.parse(ApproachReportRequestSchema, payload);
    const r = this.approachNow(uid, req, now, false);
    if (uid === DEMO_ME) this.db.approach_last = { at: now, status: r.status, notified: r.notified_count, dest_name: sanitizeDestName(req.dest_name) };
    return r;
  }

  /**
   * Oturum + hedef başına TEK bildirim (`approach_marks`). Alıcılar: yeni işaretlenen oturumların etkin paylaşım
   * alıcıları ve "yola çıktı / neredeyse vardım" tercihini kapatmamış olanlar. Push'ta koordinat YOK.
   */
  private approachNow(
    uid: UserId,
    req: { session_ids: string[]; dest_key: string; dest_name: string; distance_m: number; eta_min: number; at: EpochMs },
    now: EpochMs,
    demoBypassLimit: boolean,
  ): ApproachReportResponse {
    const done = (status: ApproachReportStatus, n = 0): ApproachReportResponse => ({ status, notified_count: n, server_now: now });
    const me = this.db.users[uid];
    if (!me) return fail('unauthenticated');
    if (!demoBypassLimit) this.f9Rate(uid, 'approach_report', APPROACH_LIMITS.perHour, HOUR, now);
    if (isInvisible(me)) return done('invisible');
    if (now - req.at > APPROACH_LIMITS.maxReportAgeMs || req.at > now + APPROACH_LIMITS.maxReportAgeMs) return done('stale');
    const sessions = [...new Set(req.session_ids)];
    const live = Object.values(this.db.shares).filter(
      (s) => s.sender_id === uid && s.status === 'active' && (s.expires_at === null || s.expires_at > now) && sessions.includes(s.session_id),
    );
    const marked = (sid: string) => !!this.db.approach_marks[approachMarkId(uid, sid, req.dest_key)];
    const fresh = sessions.filter((sid) => !marked(sid) && live.some((s) => s.session_id === sid));
    if (fresh.length === 0) return done(sessions.some(marked) ? 'already_sent' : 'no_recipients');
    for (const sid of fresh) {
      this.db.approach_marks[approachMarkId(uid, sid, req.dest_key)] = { uid, session_id: sid, dest_key: req.dest_key, created_at: now, purge_at: now + APPROACH_LIMITS.markTtlMs };
    }
    const to = [...new Set(live.filter((s) => fresh.includes(s.session_id)).map((s) => s.receiver_id))].filter(
      (r) => parsePrivacy(this.db.users[r]?.privacy).movement_alerts,
    );
    if (to.length === 0) return done('no_recipients');
    const destName = sanitizeDestName(req.dest_name);
    const data: Extract<PushData, { type: 'approach' }> = { type: 'approach', from: uid, dest_name: destName, eta_min: String(Math.round(req.eta_min)) };
    const text = approachPushText(me.display_name, destName, req.eta_min, req.distance_m);
    for (const r of to) this.push(r, { notification: text, data });
    return done('sent', to.length);
  }

  // --- Faz 9: Güvenli Dönüş (backend `handlers/safeReturn.ts`) --------------------------------------

  /** TTL: sürerken başlangıç + 3 sa + son uyarı + 7 gün; bitince bitiş + 7 gün. */
  private safeReturnRec(doc: SafeReturnDoc): SafeReturnRec {
    const base = doc.status === 'active' ? doc.started_at + SAFE_RETURN_LIMITS.maxTotalMs + SAFE_RETURN_LIMITS.graceMs : (doc.ended_at ?? doc.updated_at);
    return { ...doc, purge_at: base + SAFE_RETURN_LIMITS.purgeAfterMs };
  }

  private static stripPurge(r: SafeReturnRec): SafeReturnDoc {
    const { purge_at: _p, ...doc } = r;
    return doc;
  }

  /**
   * Alıcı kuralı (SOS ile aynı): kabul edilmiş arkadaş + benden `sos_alert` izni; izinsiz ama acil kişi listemdeki
   * arkadaşa ilk kullanımda göç izni (`migration`). Diğerleri sessizce düşer.
   */
  private safeReturnAudience(uid: UserId, ids: readonly UserId[], now: EpochMs, migrate: boolean): UserId[] {
    const em = this.db.emergency[uid] ?? [];
    const out: UserId[] = [];
    for (const c of new Set(ids)) {
      if (c === uid || !this.areFriends(uid, c)) continue;
      if (canSendSos(this.pair(uid, c))) out.push(c);
      else if (em.includes(c)) {
        if (migrate) this.grantScope(uid, c, 'sos_alert', 'migration', now);
        out.push(c);
      }
    }
    return out;
  }

  private safeReturnStartCall(payload: unknown, uid: UserId, now: EpochMs): SafeReturnResponse {
    const req = this.parse(SafeReturnStartRequestSchema, payload);
    return this.safeReturnStartNow(uid, req, now, false);
  }

  private safeReturnStartNow(uid: UserId, req: z.output<typeof SafeReturnStartRequestSchema>, now: EpochMs, demoBypassLimit: boolean): SafeReturnResponse {
    if (!this.db.users[uid]) return fail('unauthenticated');
    if (!demoBypassLimit) this.f9Rate(uid, 'safe_return_start', SAFE_RETURN_LIMITS.startsPerDay, DAY, now);
    if (Object.values(this.db.safe_returns).some((d) => d.owner_id === uid && d.status === 'active')) fail('safe_return_active');
    const contacts = this.safeReturnAudience(uid, req.contact_ids, now, true);
    if (contacts.length === 0) fail('no_emergency_contacts');
    const doc = createSafeReturnDoc({
      safe_return_id: `sr${randomHex32().slice(0, 18)}`,
      owner_id: uid,
      owner_name: this.nameOf(uid),
      contact_ids: contacts,
      destination: req.destination,
      duration_min: req.duration_min,
      fix: { ...req.fix, timestamp: Math.min(req.fix.timestamp, now) },
      time_zone: req.time_zone,
      now,
    });
    this.db.safe_returns[doc.safe_return_id] = this.safeReturnRec(doc);
    const text = safeReturnStartedPushText(doc.owner_name, doc.destination.name, doc.duration_min);
    const data: Extract<PushData, { type: 'safe_return_started' }> = { type: 'safe_return_started', safe_return_id: doc.safe_return_id, from: uid, due_at: String(doc.due_at) };
    for (const c of doc.contact_ids) this.push(c, { notification: text, data });
    return { safe_return: clone(doc), notified_count: doc.contact_ids.length, server_now: now };
  }

  /** Sahibin callable'ları (update / check_in / extend / cancel): core `reduceSafeReturn`. */
  private mutateSafeReturn(id: string, uid: UserId, now: EpochMs, action: SafeReturnAction, checkInFix: SafeReturnFix | null = null): SafeReturnResponse {
    const cur = this.db.safe_returns[id];
    if (!cur || cur.owner_id !== uid) return fail('safe_return_not_active');
    // Varışta gelen konum (son konumdan yeniyse) önce yazılır; sıklık sınırı uygulanmaz.
    if (checkInFix && cur.status === 'active' && checkInFix.timestamp > cur.last_fix.timestamp) this.db.safe_returns[id] = { ...cur, last_fix: checkInFix };
    if (action.type === 'update' && cur.status === 'active') {
      const gap = action.fix.timestamp - cur.last_fix.timestamp;
      if (gap > 0 && gap < SAFE_RETURN_LIMITS.updateMinIntervalMs - 5 * SECOND) {
        return fail('rate_limited', undefined, { retry_after_ms: SAFE_RETURN_LIMITS.updateMinIntervalMs - gap });
      }
    }
    return { safe_return: clone(this.applySafeReturn(id, action, now)), server_now: now };
  }

  /** Geçişi uygular, etkileri gönderir (bitiş → kişilere push). Hata → fırlatır. */
  private applySafeReturn(id: string, action: SafeReturnAction, now: EpochMs): SafeReturnDoc {
    const cur = this.db.safe_returns[id];
    if (!cur) return fail('safe_return_not_active');
    const r = reduceSafeReturn(DemoServer.stripPurge(cur), action, now);
    if (r.error) return fail(r.error);
    if (r.changed) this.db.safe_returns[id] = this.safeReturnRec(r.doc);
    for (const e of r.effects) if (e.kind === 'ended') this.safeReturnEndedPush(r.doc, e.reason);
    return r.doc;
  }

  private safeReturnEndedPush(doc: SafeReturnDoc, reason: 'arrived' | 'checked_in' | 'cancelled'): void {
    const text = safeReturnEndedPushText(doc.owner_name, doc.destination.name, reason);
    const data: Extract<PushData, { type: 'safe_return_ended' }> = { type: 'safe_return_ended', safe_return_id: doc.safe_return_id, from: doc.owner_id, reason };
    for (const c of doc.contact_ids) if (this.areFriends(doc.owner_id, c)) this.push(c, { notification: text, data });
  }

  /** "A", "A ve B", "A, B ve C"; kimse yoksa "acil durum kişilerin". */
  private contactNames(ids: readonly UserId[]): string {
    const names = ids.map((id) => this.nameOf(id));
    if (names.length === 0) return 'acil durum kişilerin';
    if (names.length === 1) return names[0] as string;
    return `${names.slice(0, -1).join(', ')} ve ${names[names.length - 1]}`;
  }

  /**
   * Backend `tickSafeReturn` (Cloud Tasks `due_at` / `grace_until` + dakikalık süpürücü; demo: her saniye):
   * `due` → sahibin cihazlarına "Güvende misin?"; `alarm` → aynı işlemde SOS (`origin: 'safe_return'`).
   */
  private tickSafeReturn(id: string, now: EpochMs): 'noop' | 'due' | 'alarm' | 'alarm_no_contacts' | 'not_active' {
    const cur = this.db.safe_returns[id];
    if (!cur) return 'not_active';
    const r = reduceSafeReturn(DemoServer.stripPurge(cur), { type: 'tick' }, now);
    if (!r.changed) return cur.status === 'active' ? 'noop' : 'not_active';
    let doc = r.doc;
    let outcome: 'noop' | 'due' | 'alarm' | 'alarm_no_contacts' = 'noop';
    for (const e of r.effects) {
      if (e.kind === 'due') {
        const data: Extract<PushData, { type: 'safe_return_due' }> = { type: 'safe_return_due', safe_return_id: doc.safe_return_id, grace_until: String(doc.grace_until) };
        this.push(doc.owner_id, { notification: safeReturnDuePushText(this.contactNames(doc.contact_ids)), data });
        outcome = 'due';
      } else if (e.kind === 'alarm') {
        const sos = this.safeReturnAlarmSos(doc, now);
        if (sos) {
          doc = reduceSafeReturn(doc, { type: 'alarm_opened', sos_id: sos.sos_id }, now).doc;
          outcome = 'alarm';
        } else outcome = 'alarm_no_contacts';
      }
    }
    this.db.safe_returns[id] = this.safeReturnRec(doc);
    return outcome;
  }

  /**
   * Backend `openOrRefreshSos` (origin `safe_return`): alıcılar = seçilen kişiler ∩ arkadaş ∩ `sos_alert` (göç yalnızca
   * acil kişi listesindekilere). Son bildirilen konum + doğruluk + pil + adres + harita bağlantısı. Aktif SOS varsa
   * aynı kayıt tazelenir (alıcılar birleşir, daha yeni konum kalır, kaynağı / mesajı korunur). Görünmez mod kapanır.
   */
  private safeReturnAlarmSos(doc: SafeReturnDoc, now: EpochMs): SosAlert | null {
    const owner = doc.owner_id;
    const recipients = this.safeReturnAudience(owner, doc.contact_ids, now, true);
    if (recipients.length === 0) return null;
    const fix = doc.last_fix;
    const location: SosLocation = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, timestamp: fix.timestamp };
    const address = this.sosAddress(location, now);
    const info: SosSafeReturnInfo = { safe_return_id: doc.safe_return_id, destination_name: doc.destination.name, duration_min: doc.duration_min, due_at: doc.due_at };
    const existing = Object.values(this.db.sos).find((a) => a.sender_id === owner && a.status === 'active');
    let alert: SosAlert;
    if (existing) {
      const newer = fix.timestamp > existing.location.timestamp;
      alert = {
        ...existing,
        recipient_ids: [...new Set([...existing.recipient_ids, ...recipients])],
        ...(newer ? { location, address, maps_url: sosMapsUrl(location.lat, location.lng), battery_pct: fix.battery_pct, is_charging: fix.is_charging } : {}),
        updated_at: now,
        update_count: existing.update_count + 1,
      };
    } else {
      alert = {
        sos_id: `s${randomHex32().slice(0, 19)}`,
        sender_id: owner,
        sender_name: this.nameOf(owner),
        recipient_ids: recipients,
        status: 'active',
        resolve_reason: null,
        message: safeReturnAlarmMessage(doc.destination.name, doc.duration_min),
        location,
        address,
        maps_url: sosMapsUrl(location.lat, location.lng),
        battery_pct: fix.battery_pct,
        is_charging: fix.is_charging,
        route: null,
        created_at: now,
        updated_at: now,
        resolved_at: null,
        acks: {},
        update_count: 0,
        origin: 'safe_return',
        safe_return: info,
      };
    }
    this.db.sos[alert.sos_id] = alert;
    const sender = this.db.users[owner];
    if (sender && isInvisible(sender)) {
      sender.invisible = null;
      sender.visible_since = now;
    }
    const text = sosPushText(alert);
    const data: Extract<PushData, { type: 'sos' }> = { type: 'sos', sos_id: alert.sos_id, sender_id: owner, origin: 'safe_return' };
    for (const r of alert.recipient_ids) {
      this.push(r, { notification: text, data });
      if (r !== DEMO_ME && this.db.bots[r] && alert.acks[r] === undefined) this.db.sos_auto_ack[`${alert.sos_id}|${r}`] = now + randomBetween(4_000, 9_000);
    }
    return alert;
  }

  /** Firestore `safe_returns where owner_id == uid` (kural: yalnızca sahibi okur). */
  safeReturnsOf(uid: UserId): SafeReturnDoc[] {
    return Object.values(this.db.safe_returns)
      .filter((d) => d.owner_id === uid)
      .sort((a, b) => a.started_at - b.started_at)
      .map((d) => DemoServer.stripPurge(d));
  }

  /** Süpürücü: fotoğraf süresi (1 sa) → nesne silinir; Güvenli Dönüş tik'i; TTL'ler. */
  private sweepPhase9(now: EpochMs): boolean {
    let changed = false;
    for (const p of Object.values(this.db.proofs)) {
      if (p.state === 'active' && p.expires_at <= now) {
        this.endProof(p, 'expired', now);
        changed = true;
      } else if (p.state === 'ended' && !p.object_deleted) {
        this.proofObjects.remove(p.storage_path);
        this.db.proofs[p.proof_id] = { ...p, object_deleted: true };
        changed = true;
      } else if (p.state === 'ended' && p.purge_at <= now) {
        delete this.db.proofs[p.proof_id];
        changed = true;
      }
    }
    for (const d of Object.values(this.db.safe_returns)) {
      if (d.status === 'active' && d.due_at <= now && (d.due_notified_at === null || now >= d.grace_until)) {
        this.tickSafeReturn(d.safe_return_id, now);
        changed = true;
      } else if (d.status !== 'active' && d.purge_at <= now) {
        delete this.db.safe_returns[d.safe_return_id];
        changed = true;
      }
    }
    if (now - this.lastF9Prune > MINUTE) {
      this.lastF9Prune = now;
      for (const [k, m] of Object.entries(this.db.approach_marks)) {
        if (m.purge_at > now) continue;
        delete this.db.approach_marks[k];
        changed = true;
      }
      for (const k of Object.keys(this.db.f9_rate)) {
        if (Number(k.split('|')[2]) >= now - 2 * DAY) continue;
        delete this.db.f9_rate[k];
        changed = true;
      }
    }
    return changed;
  }

  // --- Faz 9 demo paneli ------------------------------------------------------------------------

  /**
   * "Ayşe anlık fotoğraf paylaşsın": `proof_create` ile aynı yoldan (kamera kaynağı, taze çekim), açıklama ve aynı
   * metinli durum notu (1 saat). `jpeg` tarayıcıda o an çizilen kare; yoksa gömülü küçük JPEG. Dönen: kimlik ya da kod.
   */
  botProof(bot: UserId, caption: string, jpeg: { base64: string; width: number; height: number } | null): { ok: true; proof_id: string; expires_at: EpochMs } | { ok: false; code: string } {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return { ok: false, code: 'not_friends' };
    const img = jpeg ?? DEMO_PROOF_FALLBACK;
    const pos = this.botPosition(bot);
    try {
      const r = this.proofCreateCall(
        { op_id: uuidV4(), source: 'camera', jpeg_b64: img.base64, width: img.width, height: img.height, captured_at: now - 1_500, caption, position: pos },
        bot,
        now,
      );
      this.db.bot_notes[bot] = { emoji: '📷', text: caption, expires_at: r.proof.expires_at };
      this.refreshBotPacket(bot, now);
      this.commit();
      return { ok: true, proof_id: r.proof.proof_id, expires_at: r.proof.expires_at };
    } catch (e) {
      return { ok: false, code: (e as DemoHttpsError).details?.code ?? 'internal' };
    }
  }

  /**
   * "Fotoğrafın süresini 1 saat ileri sar": etkin fotoğrafların (benim ve botların) bitişi `ms` öne çekilir; süpürücü
   * hemen bitirir, Storage nesnesi silinir, bot paketinden `photo_*` düşer. Dönen: biten fotoğraf sayısı.
   */
  fastForwardProofs(ms: number = HOUR): number {
    const now = Date.now();
    let n = 0;
    for (const p of Object.values(this.db.proofs)) {
      if (p.state !== 'active') continue;
      const shifted = { ...p, created_at: p.created_at - ms, captured_at: p.captured_at - ms, expires_at: p.expires_at - ms };
      this.db.proofs[p.proof_id] = shifted;
      if (shifted.expires_at <= now) n++;
      const note = this.db.bot_notes[p.owner_id];
      if (note && this.db.bots[p.owner_id]) this.db.bot_notes[p.owner_id] = { ...note, expires_at: Math.min(note.expires_at, shifted.expires_at) };
    }
    this.sweepPhase9(now);
    this.commit();
    return n;
  }

  /**
   * "Ayşe hedefine 200 m yaklaşsın": Ayşe'nin paylaşım oturumu için `approach_report` (kitap kafe hedefi, 180 m,
   * 1 dk) → bana "Ayşe: Neredeyse vardım (1 dk)" + paket `dest_state: near`. Tek sefer: tekrar basınca bildirim
   * gitmez (`already_sent`), durum "vardı"ya geçer. Dönen: sunucu durumu ya da null (paylaşım yok).
   */
  botApproach(bot: UserId): { status: ApproachReportStatus; notified: number; dest_state: DestState } | null {
    const now = Date.now();
    const s = this.db.shares[shareId(bot, DEMO_ME)];
    if (!s || s.status !== 'active' || (s.expires_at !== null && s.expires_at <= now)) return null;
    // Hedefin koordinatı yalnızca Ayşe'nin "cihazında": sunucu koordinatsız anahtarı görür.
    const center = { lat: 40.9958, lng: 29.0305 };
    const name = 'Kitap Kafe';
    const prev = this.db.bot_dest[bot];
    const next: DestState = prev?.state === 'near' ? 'arrived' : 'near';
    this.db.bot_dest[bot] = { name, state: next, eta: next === 'near' ? 1 : null };
    const r = this.approachNow(
      bot,
      { session_ids: [s.session_id], dest_key: destinationKey('point', null, center), dest_name: name, distance_m: next === 'near' ? 180 : 40, eta_min: 1, at: now },
      now,
      true,
    );
    this.refreshBotPacket(bot, now);
    this.commit();
    return { status: r.status, notified: r.notified_count, dest_state: next };
  }

  /**
   * "Ayşe Güvenli Dönüş başlatsın ve yanıt vermesin": 15 dk'lık zamanlayıcı (hedef Ev, acil kişi ben). Demo kısaltması:
   * süre 20 sn sonra dolar, son uyarı 20 sn sürer → sunucu alarmı (SOS `origin: 'safe_return'`, son konum + pil).
   * Ayşe'nin önceki etkin zamanlayıcısı sessizce iptal edilir. Dönen: alarma kalan sn ya da hata kodu.
   */
  botSafeReturnStart(bot: UserId): { ok: true; alarm_in_s: number } | { ok: false; code: string } {
    const now = Date.now();
    if (!this.areFriends(bot, DEMO_ME)) return { ok: false, code: 'not_friends' };
    const list = this.db.emergency[bot] ?? [];
    if (!list.includes(DEMO_ME)) this.db.emergency[bot] = [DEMO_ME, ...list].slice(0, SOS_LIMITS.maxContacts);
    this.grantScope(bot, DEMO_ME, 'sos_alert', 'emergency_contact', now);
    for (const d of Object.values(this.db.safe_returns)) {
      if (d.owner_id === bot && d.status === 'active') this.db.safe_returns[d.safe_return_id] = { ...d, status: 'cancelled', ended_at: now, updated_at: now };
    }
    const b = this.db.bots[bot];
    if (b) {
      b.battery = 31;
      b.charging = false;
    }
    const pos = this.botPosition(bot);
    try {
      const r = this.safeReturnStartNow(
        bot,
        {
          op_id: uuidV4(),
          duration_min: 15,
          destination: { kind: 'point', name: 'Ev', zone_id: null },
          contact_ids: [DEMO_ME],
          fix: { lat: pos.lat, lng: pos.lng, accuracy: 9, timestamp: now - 2_000, battery_pct: 31, is_charging: false },
          time_zone: DEFAULT_TZ,
        },
        now,
        true,
      );
      const id = r.safe_return.safe_return_id;
      const rec = this.db.safe_returns[id];
      if (rec) this.db.safe_returns[id] = { ...rec, due_at: now + 20 * SECOND, grace_until: now + 40 * SECOND };
      this.refreshBotPacket(bot, now);
      this.commit();
      return { ok: true, alarm_in_s: 40 };
    } catch (e) {
      return { ok: false, code: (e as DemoHttpsError).details?.code ?? 'internal' };
    }
  }

  /**
   * "Güvenli Dönüş: süreyi bitir" (benim etkin zamanlayıcım): `due` → süre şimdi dolar (son uyarı + "Güvende misin?"
   * push'u); `alarm` → son uyarı da biter, sunucu alarmı açar. Dönen: tik sonucu ya da null (etkin zamanlayıcı yok).
   */
  expireMySafeReturn(stage: 'due' | 'alarm'): string | null {
    const now = Date.now();
    const cur = Object.values(this.db.safe_returns).find((d) => d.owner_id === DEMO_ME && d.status === 'active');
    if (!cur) return null;
    const patch =
      stage === 'due'
        ? { due_at: Math.min(cur.due_at, now), grace_until: Math.min(cur.grace_until, now + SAFE_RETURN_LIMITS.graceMs) }
        : { due_at: Math.min(cur.due_at, now - SAFE_RETURN_LIMITS.graceMs), grace_until: now };
    this.db.safe_returns[cur.safe_return_id] = { ...cur, ...patch };
    const r = this.tickSafeReturn(cur.safe_return_id, now);
    this.commit();
    return r;
  }

  /** Demo SMS yedeği: simüle Mesajlar ekranında Gönder / Vazgeç (yalnızca demo günlüğü; gerçekte bize ulaşmaz). */
  logSms(numbers: readonly string[], body: string, result: 'sent' | 'cancelled'): void {
    this.db.sms_log = [{ at: Date.now(), numbers: [...numbers], body, result }, ...(this.db.sms_log ?? [])].slice(0, 10);
    this.commit();
  }

  private f9View(): DemoSnapshot['f9'] {
    const now = Date.now();
    const ayse = PEOPLE.ayse.uid;
    const mine = this.activeProofOf(DEMO_ME, now);
    const ap = this.activeProofOf(ayse, now);
    const sr = (uid: UserId) =>
      Object.values(this.db.safe_returns)
        .filter((d) => d.owner_id === uid)
        .sort((a, b) => b.started_at - a.started_at)[0] ?? null;
    const my = sr(DEMO_ME);
    const as = sr(ayse);
    return {
      myProof: mine ? { proof_id: mine.proof_id, expires_at: mine.expires_at } : null,
      ayseProof: ap ? { proof_id: ap.proof_id, expires_at: ap.expires_at, caption: ap.caption } : null,
      proofObjects: this.proofObjects.paths().length,
      ayseDest: this.db.bot_dest[ayse] ?? null,
      lastApproach: this.db.approach_last,
      mySafeReturn: my
        ? { status: my.status, destination: my.destination.name, due_at: my.due_at, grace_until: my.grace_until, contacts: my.contact_ids.map((c) => this.nameOf(c)), sos_id: my.sos_id }
        : null,
      ayseSafeReturn: as ? { status: as.status, destination: as.destination.name, due_at: as.due_at, grace_until: as.grace_until, sos_id: as.sos_id } : null,
      lastSms: this.db.sms_log[0] ?? null,
    };
  }

  // --- Faz 10: cihaz oturumları + iki adımlı kurtarma (backend `handlers/devices.ts` ile aynı karar) ------------------

  private f10Revoked(uid: UserId, dsid: string | null): boolean {
    return !!this.db.revoked_devices[revokedDeviceKey(uid, dsid)];
  }

  private f10RateOk(uid: UserId, key: string, limit: number, windowMs: number, now: EpochMs): void {
    const k = `${uid}|${key}|${Math.floor(now / windowMs)}`;
    const n = this.db.f10_rate[k] ?? 0;
    if (n >= limit) fail('rate_limited', undefined, { retry_after_ms: windowMs - (now % windowMs) });
    this.db.f10_rate[k] = n + 1;
  }

  private f10NewId(): string {
    return newProofId();
  }

  private f10Recovery(uid: UserId): DemoRecoveryRec {
    return (this.db.recovery[uid] ??= { email: null, email_verified_at: null, phone_e164: DEMO_PHONE, sms_verified_at: null, updated_at: 0 });
  }

  private f10Summary(uid: UserId): RecoverySummary {
    const c = this.db.recovery[uid];
    if (!c) return { ...EMPTY_RECOVERY };
    const sms = c.phone_e164 ? { masked: maskPhone(c.phone_e164), verified_at: c.sms_verified_at } : null;
    const email = c.email ? { masked: maskEmail(c.email), verified_at: c.email_verified_at, gmail: isGmail(c.email) } : null;
    return { sms, email, two_step: !!(sms?.verified_at && email?.verified_at), updated_at: c.updated_at };
  }

  private f10Challenge(uid: UserId, channel: VerificationChannel, purpose: VerificationPurpose, to: string, dsid: string | null, now: EpochMs): { rec: ChallengeRecord; code: string } {
    const code = formatOtp(Math.floor(Math.random() * 10 ** SECURITY_LIMITS.otpDigits));
    const rec: ChallengeRecord = {
      challenge_id: this.f10NewId(),
      owner_id: uid,
      channel,
      purpose,
      to,
      to_masked: channel === 'sms' ? maskPhone(to) : maskEmail(to),
      code_hash: `demo:${code}`,
      attempts: 0,
      sends: 1,
      state: 'pending',
      created_at: now,
      expires_at: now + SECURITY_LIMITS.otpTtlMs,
      resend_at: now + SECURITY_LIMITS.otpResendMs,
      dsid,
    };
    this.db.challenges[rec.challenge_id] = rec;
    this.db.f10_outbox = [{ at: now, channel, to_masked: rec.to_masked, code, purpose }, ...this.db.f10_outbox].slice(0, 10);
    return { rec, code };
  }

  /** Kod denetimi: yanlış deneme kayda işlenir; hata denetimden SONRA fırlatılır (backend ile aynı). */
  private f10Verify(uid: UserId, challengeId: string, code: string, purposes: readonly VerificationPurpose[], now: EpochMs): ChallengeRecord {
    const rec = this.db.challenges[challengeId];
    if (!rec || rec.owner_id !== uid || !purposes.includes(rec.purpose)) return fail('otp_expired');
    const r = checkOtp(rec, code, (c) => `demo:${c}`, now);
    this.db.challenges[challengeId] = r.record;
    if (!r.ok) {
      this.commit();
      return fail(r.code);
    }
    return r.record;
  }

  private f10Activate(d: DeviceSessionDoc, via: VerificationChannel[], now: EpochMs): void {
    this.db.devices[d.dsid] = { ...d, status: 'active', activated_at: now, last_seen_at: now, verified_by: via };
    this.db.revoked_devices[revokedDeviceKey(d.owner_id, null)] = { reason: 'enforced', at: now };
    const active = Object.values(this.db.devices)
      .filter((x) => x.owner_id === d.owner_id && x.status === 'active' && x.dsid !== d.dsid)
      .sort((a, b) => b.last_seen_at - a.last_seen_at);
    for (const o of active.slice(SECURITY_LIMITS.maxActiveDevices - 1)) this.f10Kill(o, 'limit', d.dsid, now);
  }

  private f10Kill(d: DeviceSessionDoc, reason: DeviceSessionDoc['revoke_reason'], by: string, now: EpochMs): void {
    this.db.devices[d.dsid] = { ...d, status: 'revoked', publishing: false, revoked_at: now, revoke_reason: reason, revoked_by: by };
    this.db.revoked_devices[revokedDeviceKey(d.owner_id, d.dsid)] = { reason: reason ?? 'remote', at: now };
    const old = this.db.old_device;
    if (old && old.dsid === d.dsid) this.db.old_device = { ...old, revoked_at: now, push_at: now + 1_500 };
  }

  private f10Token(uid: UserId, dsid: string): string {
    return `demo:${uid}:${dsid}`;
  }

  private deviceRegisterCall(payload: unknown, uid: UserId, now: EpochMs): DeviceRegisterResponse {
    const d = this.parse(DeviceRegisterRequestSchema, payload);
    this.f10RateOk(uid, 'device_register', 30, DAY, now);
    const ih = `install:${d.device.install_id}`;
    const model = cleanDeviceModel(d.device.model);
    const mine = Object.values(this.db.devices).filter((x) => x.owner_id === uid);
    const same = mine.filter((x) => x.install_hash === ih && x.status !== 'revoked').sort((a, b) => b.created_at - a.created_at)[0];
    const migrated = mine.some((x) => x.install_hash !== ih);
    // SMS ile giriş numaranın sahipliğini kanıtlar (sunucudaki device_register ile aynı).
    const rc = this.f10Recovery(uid);
    if (!rc.sms_verified_at) this.db.recovery[uid] = { ...rc, phone_e164: rc.phone_e164 ?? DEMO_PHONE, sms_verified_at: now, updated_at: now };
    if (same?.status === 'active') {
      const next = { ...same, last_seen_at: now, model, app_version: d.device.app_version };
      this.db.devices[same.dsid] = next;
      return { status: 'active', device: deviceView(next), custom_token: this.f10Token(uid, same.dsid), challenge: null, migrated, server_now: now };
    }
    const base: DeviceSessionDoc = same ?? {
      dsid: this.f10NewId(),
      owner_id: uid,
      install_hash: ih,
      platform: d.device.platform,
      model,
      os_version: d.device.os_version,
      app_version: d.device.app_version,
      status: 'pending',
      created_at: now,
      activated_at: null,
      last_seen_at: now,
      publishing: false,
      publishing_at: null,
      verified_by: [],
      revoked_at: null,
      revoke_reason: null,
      revoked_by: null,
    };
    const ch = this.db.recovery[uid];
    if (needsSecondFactor({ emailVerified: !!(ch?.email && ch.email_verified_at), knownInstall: false }) === 'none') {
      this.f10Activate(base, ['sms'], now);
      return { status: 'active', device: deviceView(this.db.devices[base.dsid]!), custom_token: this.f10Token(uid, base.dsid), challenge: null, migrated, server_now: now };
    }
    this.db.devices[base.dsid] = { ...base, last_seen_at: now };
    const c = this.f10Challenge(uid, 'email', 'device_second_factor', ch!.email!, base.dsid, now);
    return { status: 'needs_second_factor', device: deviceView(base), custom_token: null, challenge: challengeView(c.rec, c.code), migrated, server_now: now };
  }

  private deviceSecondFactorSendCall(payload: unknown, uid: UserId, now: EpochMs): ChallengeResponse {
    const d = this.parse(DeviceSecondFactorSendRequestSchema, payload);
    const dev = this.db.devices[d.dsid];
    const ch = this.db.recovery[uid];
    if (!dev || dev.owner_id !== uid || dev.status !== 'pending' || !ch?.email || !ch.email_verified_at) return fail('device_not_found');
    const latest = Object.values(this.db.challenges)
      .filter((c) => c.owner_id === uid && c.dsid === d.dsid)
      .sort((a, b) => b.created_at - a.created_at)[0];
    if (latest && latest.state === 'pending' && now < latest.resend_at) return fail('otp_resend_wait', undefined, { retry_after_ms: latest.resend_at - now });
    this.f10RateOk(uid, 'otp_send', SECURITY_LIMITS.otpSendsPerDay, DAY, now);
    if (latest?.state === 'pending') this.db.challenges[latest.challenge_id] = { ...latest, state: 'expired' };
    const c = this.f10Challenge(uid, 'email', 'device_second_factor', ch.email, d.dsid, now);
    return { challenge: challengeView(c.rec, c.code), server_now: now };
  }

  private deviceSecondFactorVerifyCall(payload: unknown, uid: UserId, now: EpochMs): DeviceActivatedResponse {
    const d = this.parse(DeviceSecondFactorVerifyRequestSchema, payload);
    const rec = this.f10Verify(uid, d.challenge_id, d.code, ['device_second_factor'], now);
    const dev = this.db.devices[d.dsid];
    if (!dev || dev.owner_id !== uid || dev.status !== 'pending' || rec.dsid !== dev.dsid) return fail('device_not_found');
    this.f10Activate(dev, ['sms', 'email'], now);
    const migrated = Object.values(this.db.devices).some((x) => x.owner_id === uid && x.dsid !== dev.dsid);
    const old = this.db.old_device;
    if (old && this.db.devices[old.dsid]?.status === 'active') this.db.old_device = { ...old, new_signin_push_at: now };
    return { device: deviceView(this.db.devices[dev.dsid]!), custom_token: this.f10Token(uid, dev.dsid), migrated, server_now: now };
  }

  private deviceHeartbeatCall(payload: unknown, uid: UserId, dsid: string | null, now: EpochMs): DeviceHeartbeatResponse {
    const d = this.parse(DeviceHeartbeatRequestSchema, payload);
    if (!dsid) return fail('device_registration_required');
    const dev = this.db.devices[dsid];
    if (!dev || dev.owner_id !== uid) return fail('device_not_found');
    if (dev.status === 'revoked') return fail('session_revoked');
    const next = { ...dev, last_seen_at: now, publishing: d.publishing, publishing_at: dev.publishing !== d.publishing ? now : dev.publishing_at };
    this.db.devices[dsid] = next;
    return { device: deviceView(next), written: true, server_now: now };
  }

  private deviceRevokeCall(payload: unknown, uid: UserId, dsid: string | null, now: EpochMs): DeviceRevokeResponse {
    const d = this.parse(DeviceRevokeRequestSchema, payload);
    if (!dsid) return fail('device_registration_required');
    if (d.dsid === dsid) return fail('device_is_current');
    const me = this.db.devices[dsid];
    if (!me || me.status !== 'active') return fail('session_revoked');
    const mine = Object.values(this.db.devices).filter((x) => x.owner_id === uid && x.dsid !== dsid && x.status !== 'revoked');
    const targets = d.all_others ? mine : mine.filter((x) => x.dsid === d.dsid);
    if (!d.all_others && targets.length === 0) return fail('device_not_found');
    for (const t of targets) this.f10Kill(t, d.all_others ? 'all_others' : 'remote', dsid, now);
    let stopped = 0;
    if (d.stop_shares) {
      for (const s of Object.values(this.db.shares)) if (s.sender_id === uid && this.endShare(s, 'stopped_by_sender', now)) stopped++;
      for (const l of Object.values(this.db.links)) if (l.sender_id === uid && this.endLink(l, 'stopped_by_sender', now)) stopped++;
    }
    return { revoked: targets.map((t) => t.dsid), stopped_shares: stopped, server_now: now };
  }

  private deviceSignOutCall(uid: UserId, dsid: string | null, now: EpochMs): { signed_out: boolean; server_now: EpochMs } {
    const dev = dsid ? this.db.devices[dsid] : undefined;
    if (!dev || dev.owner_id !== uid || dev.status === 'revoked') return { signed_out: false, server_now: now };
    this.f10Kill(dev, 'signed_out', dev.dsid, now);
    return { signed_out: true, server_now: now };
  }

  private recoveryStartCall(payload: unknown, uid: UserId, now: EpochMs): ChallengeResponse {
    const d = this.parse(RecoveryChannelStartRequestSchema, payload);
    const c = this.f10Recovery(uid);
    const email = d.channel === 'email' ? normalizeEmail(d.email ?? '') : null;
    if (d.channel === 'email' && !email) return fail('email_invalid');
    this.f10RateOk(uid, 'otp_send', SECURITY_LIMITS.otpSendsPerDay, DAY, now);
    const to = d.channel === 'email' ? email! : c.phone_e164 ?? DEMO_PHONE;
    const r = this.f10Challenge(uid, d.channel, d.channel === 'email' ? 'link_email' : 'verify_phone', to, null, now);
    return { challenge: challengeView(r.rec, r.code), server_now: now };
  }

  private recoveryVerifyCall(payload: unknown, uid: UserId, now: EpochMs): RecoveryResponse {
    const d = this.parse(RecoveryChannelVerifyRequestSchema, payload);
    const rec = this.f10Verify(uid, d.challenge_id, d.code, ['link_email', 'verify_phone'], now);
    const c = this.f10Recovery(uid);
    if (rec.purpose === 'link_email') this.db.recovery[uid] = { ...c, email: rec.to, email_verified_at: now, updated_at: now };
    else this.db.recovery[uid] = { ...c, phone_e164: rec.to, sms_verified_at: now, updated_at: now };
    return { recovery: this.f10Summary(uid), server_now: now };
  }

  private recoveryRemoveCall(uid: UserId, now: EpochMs): RecoveryResponse {
    const c = this.f10Recovery(uid);
    this.db.recovery[uid] = { ...c, email: null, email_verified_at: null, updated_at: now };
    return { recovery: this.f10Summary(uid), server_now: now };
  }

  private migrationManifestCall(uid: UserId, now: EpochMs): MigrationManifestResponse {
    const friends = Object.values(this.db.friendships)
      .filter((f) => f.status === 'accepted' && f.member_ids.includes(uid))
      .map((f) => migrationKeys.friendship(f.member_ids.find((m) => m !== uid) ?? ''));
    const grants = Object.values(this.db.grants)
      .filter((g) => g.granter_id === uid || g.grantee_id === uid)
      .map((g) => migrationKeys.grant(g.granter_id, g.grantee_id, Object.entries(g.scopes ?? {}).filter(([, v]) => v != null).map(([k]) => k)))
      .filter((k) => !k.endsWith(':'));
    const u = this.db.users[uid];
    return {
      manifest: {
        generated_at: now,
        items: {
          friendships: migrationDigest(friends),
          permission_grants: migrationDigest(grants),
          favorites: orderedDigest(u?.favorite_ids ?? []),
          zones: migrationDigest(Object.keys(this.db.zones[uid] ?? {}).map(migrationKeys.zone)),
          consents: migrationDigest(u?.consent ? [migrationKeys.consent(u.consent.version, u.consent.accepted_at ?? null)] : []),
        },
      },
      server_now: now,
    };
  }

  /** Firestore `device_sessions where owner_id == uid` (iptal edilen cihaz da okur). */
  deviceSessionsOf(uid: UserId): DeviceSessionDoc[] {
    return Object.values(this.db.devices)
      .filter((d) => d.owner_id === uid)
      .sort((a, b) => b.last_seen_at - a.last_seen_at)
      .map((d) => clone(d));
  }

  /** `users/{uid}/security/recovery`. */
  recoverySummaryOf(uid: UserId): RecoverySummary | null {
    return this.db.recovery[uid] ? this.f10Summary(uid) : null;
  }

  /** Eski telefon simülasyonu: etkinken her 30 sn konum paketi; kapatılınca yazımı reddedilir, push'la durur. */
  private sweepPhase10(now: EpochMs): boolean {
    const old = this.db.old_device;
    if (!old) return false;
    const dev = this.db.devices[old.dsid];
    if (!dev) return false;
    if (dev.status === 'active') {
      if (now - (old.last_write_at ?? 0) < 30 * SECOND) return false;
      this.db.old_device = { ...old, writes_ok: old.writes_ok + 1, last_write_at: now };
      this.db.devices[old.dsid] = { ...dev, last_seen_at: now, publishing: true };
      return true;
    }
    if (old.stopped_at) return false;
    if (now - (old.last_write_at ?? 0) >= 30 * SECOND && old.denied === 0) {
      // İptalden sonraki ilk yazım: kural reddi (PERMISSION_DENIED).
      this.db.old_device = { ...old, denied: 1, last_write_at: now };
      return true;
    }
    if (old.push_at !== null && now >= old.push_at) {
      this.db.old_device = { ...old, stopped_at: now };
      return true;
    }
    return false;
  }

  /**
   * Demo paneli "Yeni telefona geç": bu tarayıcıdaki etkin oturum "eski telefon" olur (konum yayını açık, her 30 sn),
   * kurtarma e-postası yoksa `deniz.kaya@gmail.com` doğrulanmış eklenir (iki adımlı). Ardından kabuk oturumu kapatıp
   * yeni kurulum kimliğiyle girişe döner: SMS (123456) + e-posta kodu.
   */
  prepareNewPhoneSwitch(currentDsid: string | null): { ok: true; email: string; old_model: string } | { ok: false; reason: string } {
    const now = Date.now();
    const dev = currentDsid ? this.db.devices[currentDsid] : undefined;
    if (!dev || dev.status !== 'active') return { ok: false, reason: 'Önce giriş yap (bu cihaz kayıtlı olmalı).' };
    const old_model = dev.model.includes('eski') ? dev.model : `${dev.model} (eski telefon)`;
    this.db.devices[dev.dsid] = { ...dev, model: old_model, publishing: true, publishing_at: now, last_seen_at: now };
    const c = this.f10Recovery(DEMO_ME);
    if (!c.email || !c.email_verified_at) this.db.recovery[DEMO_ME] = { ...c, email: 'deniz.kaya@gmail.com', email_verified_at: now, updated_at: now };
    this.db.old_device = { dsid: dev.dsid, model: old_model, writes_ok: 1, last_write_at: now, denied: 0, revoked_at: null, push_at: null, stopped_at: null, new_signin_push_at: null };
    this.commit();
    return { ok: true, email: maskEmail(this.db.recovery[DEMO_ME]!.email!), old_model };
  }

  /**
   * "Ayşe 40 dk sonrası için buluşma kursun": bugün ~40 dk sonra, Moda Sahili Çay Bahçesi; Mehmet, Zeynep ve ben
   * "Katılacağım" — doğrudan kesinleşir. 45 dk penceresi hemen açık: "Kim ne kadar uzakta?" şeridi görünür.
   */
  botCreateSoonEvent(startAt: EpochMs | null = null): { ok: true; event_id: string; starts_at: EpochMs } | { ok: false; code: string } {
    const now = Date.now();
    const owner = PEOPLE.ayse.uid;
    const tz = this.db.users[owner]?.time_zone ?? DEFAULT_TZ;
    const off = offsetFnForTimeZone(tz);
    // Faz 14: belirli saatte (ör. gün batımında) kurulabilir.
    const target = startAt !== null && startAt > now + 20 * MINUTE ? startAt : now + 40 * MINUTE;
    const date = localDateOf(target, off);
    const startUtc = Math.ceil(target / (5 * MINUTE)) * 5 * MINUTE;
    const minute = Math.round((startUtc - localDateTimeToEpoch(date, 0, off)) / MINUTE);
    const members = [owner, DEMO_ME, PEOPLE.mehmet.uid, PEOPLE.zeynep.uid];
    const names: Record<UserId, string> = {};
    for (const u of members) names[u] = this.db.users[u]?.display_name ?? '';
    const r = createEventDoc(
      `e${randomHex32().slice(0, 19)}`,
      owner,
      {
        title: 'Moda’da akşam çayı',
        description: 'Sahilde çay ve sohbet. Gelirken haber verin!',
        date,
        time_zone: tz,
        invitee_ids: members.filter((u) => u !== owner),
        names,
        venue_options: [AYSE_EVENT_VENUES[0]!].map((v) => ({ name: v.name, address: v.address ?? null, location: v.location ?? null, place_id: v.place_id ?? null })),
        time_minutes: [minute],
        vote_window_ms: 2 * HOUR,
      },
      { now, offsetAt: off },
    );
    if (!r.ok) return { ok: false, code: r.error };
    const t = r.doc.time_options[0]!;
    const v = r.doc.venue_options[0]!;
    const answers: EventDoc['answers'] = {};
    for (const u of members.filter((x) => x !== owner)) answers[u] = { status: 'going', note: null, venue_option_id: v.option_id, time_option_id: t.option_id, at: now };
    const doc: EventDoc = {
      ...r.doc,
      answers,
      stage: 'final',
      respond_by: null,
      results_at: now,
      results_reason: 'all_answered',
      venue_option_id: v.option_id,
      time_option_id: t.option_id,
      starts_at: t.starts_at,
      finalized_at: now,
      seq: r.doc.seq + 1,
      version: r.doc.version + 1,
      updated_at: now,
    };
    const plan = eventReminderPlan(doc, now, off);
    this.commitEvent(doc, [{ type: 'stage', notice: 'final', to: [DEMO_ME] }, { type: 'reminders', items: plan }], now);
    // Mehmet'in son paketi taze olsun (12 dk'lık nabız; şerit 10 dk'dan eski konumu "~" gösterir).
    this.refreshBotPacket(PEOPLE.mehmet.uid, now);
    this.commit();
    return { ok: true, event_id: doc.event_id, starts_at: doc.starts_at! };
  }

  /** "Ayşe mekana vardı": Faz 9 hedef alanı `arrived` (mekan adıyla) → şeritte "Ayşe · Vardı". */
  botArriveAtSoonEvent(bot: UserId): boolean {
    const now = Date.now();
    const ev = this.soonEvent();
    if (!ev) return false;
    const venue = ev.venue_options.find((o) => o.option_id === ev.venue_option_id);
    if (!venue) return false;
    this.db.bot_dest[bot] = { name: venue.name.slice(0, 30), state: 'arrived', eta: null };
    this.refreshBotPacket(bot, now);
    this.commit();
    return true;
  }

  /** "Buluşma saatini geç (31 dk)": başlangıç 31 dk geriye çekilir → şerit kapanır. */
  endSoonEvent(): boolean {
    const ev = this.soonEvent();
    if (!ev || ev.starts_at === null) return false;
    const shift = ev.starts_at - Date.now() + 31 * MINUTE;
    const opt = ev.time_options.map((o) => (o.option_id === ev.time_option_id ? { ...o, starts_at: o.starts_at - shift } : o));
    this.db.events[ev.event_id] = { ...ev, starts_at: ev.starts_at - shift, time_options: opt, version: ev.version + 1, updated_at: Date.now() };
    this.commit();
    return true;
  }

  private soonEvent(): EventDoc | null {
    const now = Date.now();
    return (
      Object.values(this.db.events)
        .filter((e) => e.stage === 'final' && e.member_ids.includes(DEMO_ME) && e.starts_at !== null && e.starts_at > now - 2 * HOUR)
        .sort((a, b) => (a.starts_at ?? 0) - (b.starts_at ?? 0))[0] ?? null
    );
  }

  private f10View(): DemoSnapshot['f10'] {
    const now = Date.now();
    const old = this.db.old_device;
    const dev = old ? this.db.devices[old.dsid] : undefined;
    const ev = this.soonEvent();
    return {
      devices: Object.values(this.db.devices).filter((d) => d.owner_id === DEMO_ME).length,
      activeDevices: Object.values(this.db.devices).filter((d) => d.owner_id === DEMO_ME && d.status === 'active').length,
      oldPhone: old && dev
        ? {
            model: old.model,
            status: dev.status,
            writesOk: old.writes_ok,
            lastWriteAgoS: Math.round((now - old.last_write_at) / 1000),
            denied: old.denied,
            stopped: old.stopped_at !== null,
            newSigninPush: old.new_signin_push_at !== null,
          }
        : null,
      recovery: this.f10Summary(DEMO_ME),
      lastCode: this.db.f10_outbox[0] ?? null,
      soonEvent: ev ? { title: ev.title, starts_at: ev.starts_at, venue: ev.venue_options.find((o) => o.option_id === ev.venue_option_id)?.name ?? '' } : null,
    };
  }

  snapshot(): DemoSnapshot {
    const deliveries: DemoSnapshot['myDeliveries'] = [];
    for (const [receiver, inbox] of Object.entries(this.db.live)) {
      if (receiver === DEMO_ME) continue; // kendi gelen kutum (botların paketleri)
      const copy = inbox[shareId(DEMO_ME, receiver)];
      if (!copy) continue;
      deliveries.push({
        receiverId: receiver,
        name: this.db.users[receiver]?.display_name ?? receiver,
        timestamp: copy.timestamp as number,
        battery: typeof copy.battery_pct === 'number' ? copy.battery_pct : null,
        expiresAt: typeof copy.expires_at === 'number' ? copy.expires_at : null,
      });
    }
    deliveries.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    const now = Date.now();
    const q = this.db.maps_quota[`${DEMO_ME}_${quotaDay(now)}`];
    return {
      myDeliveries: deliveries,
      myActiveShares: this.myShortenableShares(),
      ayseSharing: this.isSharingWithMe(PEOPLE.ayse.uid),
      mehmetSharing: this.isSharingWithMe(PEOPLE.mehmet.uid),
      myActiveLinks: Object.values(this.db.links).filter((l) => l.sender_id === DEMO_ME && this.isLinkLive(l, now)).length,
      linkViewers: this.linkListeners,
      myLiveTargets:
        Object.values(this.db.shares).filter((s) => s.sender_id === DEMO_ME && s.status === 'active' && (s.expires_at === null || s.expires_at > now)).length +
        Object.values(this.db.links).filter((l) => l.sender_id === DEMO_ME && this.isLinkLive(l, now)).length,
      ayseBattery: this.db.bots[PEOPLE.ayse.uid]?.battery ?? null,
      mehmetOffline: this.db.bots[PEOPLE.mehmet.uid]?.offline === true,
      batteryNotice: this.db.battery_notice,
      receiverView: this.receiverView(),
      f4: this.f4View(),
      f5: this.f5View(),
      f6: this.f6View(),
      f7: this.f7View(),
      f8: this.f8View(),
      f9: this.f9View(),
      f10: this.f10View(),
      mapsDown: this.db.maps_down,
      maps: {
        route: q?.route ?? 0,
        routeHits: q?.route_hits ?? 0,
        geocode: q?.geocode ?? 0,
        geocodeHits: q?.geocode_hits ?? 0,
        routeLimit: MAPS_DAILY_LIMITS.route,
        geocodeLimit: MAPS_DAILY_LIMITS.geocode,
      },
    };
  }

  /** Demo sunucusunu sıfırlar (kalıcı durum silinir; uygulama tarafını kabuk temizler). */
  reset(): void {
    this.disposed = true;
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.notifyTimer = null;
    for (const s of this.subs) s.live = false;
    this.subs.clear();
    safeStorage.remove(DEMO_STORAGE_KEY);
    this.avatars.reset();
    this.proofObjects.reset();
  }
}
