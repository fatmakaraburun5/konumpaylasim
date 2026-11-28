import { Redirect, Stack, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ConsentGate } from '../../src/features/consent/ConsentScreen';
import { InvisibleRestoreSheet } from '../../src/features/invisible/InvisibleRestoreSheet';
import { ApproveLocationRequestSheet } from '../../src/features/locationRequest/ApproveLocationRequestSheet';
import { OnboardingFlow } from '../../src/features/onboarding/OnboardingFlow';
import { GenderGate } from '../../src/features/profile/GenderGate';
import { QuickShareSheet } from '../../src/features/quickShare/QuickShareSheet';
import { FinalWarning } from '../../src/features/safeReturn/FinalWarning';
import { startGateServices, startSessionServices } from '../../src/services/sharingCoordinator';
import { useAuthStore, useNeedsConsent } from '../../src/state/authStore';
import { onboardingStore, useOnboardingStore } from '../../src/state/onboardingStore';
import { FallCheckCard } from '../../src/features/fall/FallCheckCard';

/**
 * Kimlik kapısı + oturum servisleri: Firestore/RTDB dinleyicileri, yayın hedefleri → konum takibi,
 * bildirim planlama. Oturum kapanınca hepsi sökülür.
 *
 * Faz 6: cinsiyeti olmayan eski (Faz 1–5) hesap engelleyici `GenderGate` görür (servisler çalışmaya devam eder:
 * süren paylaşımlar kesilmez). Widget derin bağlantısının onay kartı (QuickShareSheet) her ekranın üstündedir.
 *
 * Faz 7: sözleşme onayından sonra ilk açılış izin akışı (OnboardingFlow, bir kez); Etkinlik Alanı ve İzin & Gizlilik
 * Merkezi ekranları.
 *
 * Faz 8: güncel Güvenlik Sözleşmesi / KVKK onayı yoksa (`useNeedsConsent`) oturum servisleri BAŞLAMAZ ve yayın
 * kesilir (publishHold); onay kapısı (ConsentGate) burada gösterilir, onaylanınca servisler başlar. Kapı açıkken
 * yalnızca onaydan muaf koruyucu yeniden denemeler sürer (`startGateServices`: bekleyen durdurmalar, görünmez olma
 * isteği, konum izni geri almaları); kapıdaki "Paylaşımlarımı durdur ve görünmez ol" onay vermeden tüm paylaşımları ve
 * QR bağlantılarını bitirir. Görünür olurken
 * geri yükleme sayfası (InvisibleRestoreSheet; Profil ve harita şeridi açar) her ekranın üstündedir.
 *
 * Faz 9: Güvenli Dönüş (`safe-return`) ve SMS yedeği (`sms-fallback`) ekranları; Güvenli Dönüş son uyarısı
 * ("Güvende misin?", FinalWarning) her ekranın üstündedir.
 */
export default function MainLayout() {
  const status = useAuthStore((s) => s.status);
  const uid = useAuthStore((s) => s.uid);
  const needsGender = useAuthStore((s) => s.status === 'ready' && !!s.profile && s.profile.gender === null);
  const needsConsent = useNeedsConsent();
  const onboardingPending = useOnboardingStore((s) => s.hydrated && !s.completed);

  useEffect(() => {
    void onboardingStore.getState().hydrate();
  }, []);

  // Faz 10: yeni telefona taşınma tamamlandı → bir kez "Aktif Cihazlar ve Oturumlar" (eski cihazı kapat).
  const migratedPending = useAuthStore((s) => s.migratedPending);
  const router = useRouter();
  useEffect(() => {
    if (status !== 'ready' || !migratedPending || needsConsent || needsGender || onboardingPending) return;
    const t = setTimeout(() => router.push('/security?migrated=1'), 300);
    return () => clearTimeout(t);
  }, [status, migratedPending, needsConsent, needsGender, onboardingPending, router]);

  useEffect(() => {
    if (status !== 'ready' || !uid) return;
    return needsConsent ? startGateServices(uid) : startSessionServices(uid);
  }, [status, uid, needsConsent]);

  if (status === 'initializing') return null;
  if (status !== 'ready') return <Redirect href={status === 'signedOut' ? '/phone' : status === 'needsSecondFactor' ? '/second-factor' : '/name'} />;
  if (needsGender) return <GenderGate />;
  // Faz 8: onay kapısı (cinsiyet kapısından sonra; servisler onaydan sonra başlar).
  if (needsConsent) return <ConsentGate />;
  // Faz 7: ilk açılış izin akışı (bir kez; servisler zaten çalışır, paylaşım engellenmez).
  if (onboardingPending) return <OnboardingFlow />;
  return (
    <>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="friends" />
        <Stack.Screen name="zones" />
        <Stack.Screen name="zone-edit" />
        <Stack.Screen name="profile" />
        <Stack.Screen name="consent" />
        <Stack.Screen name="friend/[id]" />
        {/* Faz 7 */}
        <Stack.Screen name="events/index" />
        <Stack.Screen name="events/new" options={{ presentation: 'modal' }} />
        <Stack.Screen name="events/[id]" />
        <Stack.Screen name="privacy" />
        {/* Faz 9 */}
        <Stack.Screen name="safe-return" />
        <Stack.Screen name="sms-fallback" />
        {/* Faz 10 */}
        <Stack.Screen name="security" />
        {/* Faz 11 */}
        <Stack.Screen name="appearance" />
        {/* Faz 13 */}
        <Stack.Screen name="safety-power" />
      </Stack>
      {/* Faz 13: "İyi misin? (15 sn)" — hangi ekranda olursa olsun en üstte. */}
      <FallCheckCard />
      <QuickShareSheet />
      <InvisibleRestoreSheet />
      {/* Konum İste: Onayla → süre seçici (bildirimden de açılır). */}
      <ApproveLocationRequestSheet />
      {/* Faz 9: Güvenli Dönüş süresi dolunca "Güvende misin?" (2 dk geri sayım). */}
      <FinalWarning />
    </>
  );
}
