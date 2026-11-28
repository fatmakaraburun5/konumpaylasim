/**
 * Faz 14 web önizleme duman testi (Playwright, tek dosyalık `dist-web/index.html`).
 *
 *   EXPO_OFFLINE=1 CI=1 npm run web:export && node e2e/faz14-smoke.cjs
 *   SHOTS=/yol/ekran-goruntuleri node e2e/faz14-smoke.cjs
 *
 * Denetlenenler: arkadaşın park pini (kat / blok notu), "Burada Buluşalım" pini + katılımcı ETA + hava ikonu ve özeti,
 * tek dokunuşla park yerim + kat / blok düzenleme, kilit ekranı canlı çubuğu: arkadaş ETA → paylaşım (ETA ikinci satır)
 * → Güvenli Dönüş önceliği → "Güvendeyim" → "Güvende olduğun bildirildi"; açık hava etkinliğinde hava / gün batımı;
 * hava sağlayıcı önbelleği (ağ isteği sayacı); konsol hatası yok.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.resolve(ROOT, process.env.DIST || 'dist-web');
const PORT = Number(process.env.PORT || 4396);
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(DIST, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

let failures = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

const phone = (p) => p.getByTestId('demo-phone');
const phoneText = (p) => phone(p).innerText().catch(() => '');
const panel = (p) => p.getByTestId('faz14-section');

/** Telefonda metin görünene kadar bekler (true/false). */
async function waitPhone(p, re, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const t = await phoneText(p);
    if (typeof re === 'string' ? t.includes(re) : re.test(t)) return true;
    await p.waitForTimeout(250);
  }
  return false;
}

/** Telefonda görünen (en sondaki) metne/etikete dokunur. */
async function tapPhone(p, text, opts = {}) {
  const loc = phone(p).getByText(text, { exact: opts.exact ?? true }).filter({ visible: true }).last();
  await loc.click({ timeout: opts.timeout ?? 8000 });
}
async function tapPhoneLabel(p, label, opts = {}) {
  const loc = phone(p).getByLabel(label, { exact: opts.exact ?? true }).filter({ visible: true }).last();
  await loc.click({ timeout: opts.timeout ?? 8000 });
}
/** Demo panelindeki satır (erişilebilirlik etiketi = satır başlığı). */
async function runRow(p, title) {
  const row = p.getByLabel(title, { exact: true }).first();
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await p.waitForTimeout(400);
  return (await p.getByTestId('demo-feedback').innerText().catch(() => '')).trim();
}

async function shot(p, name) {
  if (!SHOTS) return;
  await p.waitForTimeout(300);
  await phone(p).screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function login(p) {
  await p.goto(`${ORIGIN}/`);
  await p.getByPlaceholder('5XX XXX XX XX').fill('532 123 45 67');
  await p.getByText('Kod gönder', { exact: true }).click();
  await p.locator('input[autocomplete="sms-otp"]').fill('123456', { timeout: 15000 });
  await p.getByPlaceholder('Ad Soyad').fill('Deniz Kaya', { timeout: 15000 });
  await phone(p).getByRole('radio', { name: 'Erkek' }).click();
  await tapPhone(p, 'Devam');
  const scroll = p.getByTestId('consent-scroll');
  await scroll.waitFor({ timeout: 15000 });
  await scroll.evaluate((el) => {
    const s = el.scrollHeight ? el : el.querySelector('*');
    el.scrollTop = el.scrollHeight;
    if (s) s.dispatchEvent(new Event('scroll'));
  });
  await p.waitForTimeout(500);
  await p.getByTestId('consent-accept').click();
}

/** İlk açılış rehberini adım adım geçer; görülen adımları döndürür. */
async function walkOnboarding(p, { onStep } = {}) {
  const seen = [];
  for (let i = 0; i < 14; i++) {
    const ob = p.getByTestId('onboarding');
    if (!(await ob.isVisible().catch(() => false))) {
      await p.waitForTimeout(800);
      if (!(await ob.isVisible().catch(() => false))) break;
    }
    const header = ob.locator('[data-testid^="onboarding-step-"]').first();
    const id = ((await header.getAttribute('data-testid').catch(() => '')) || '').replace('onboarding-step-', '');
    if (!id) break;
    if (seen[seen.length - 1] !== id) seen.push(id);
    if (onStep) await onStep(id);
    await p.getByTestId('onboarding-primary').click();
    await p.waitForTimeout(500);
    // Simüle sistem izin istemi: "İzin Ver" / "Uygulamayı Kullanırken İzin Ver" / "Tüm Kişilere İzin Ver" ...
    for (let k = 0; k < 3; k++) {
      const allow = phone(p).getByText(/^(İzin Ver|Uygulamayı Kullanırken İzin Ver|Tüm Kişilere İzin Ver|Her Zaman İzin Ver|Her Zaman Kullan|Etkinlik Eklemeye İzin Ver|Tamam)$/).filter({ visible: true }).last();
      if (await allow.isVisible().catch(() => false)) {
        await allow.click().catch(() => undefined);
        await p.waitForTimeout(400);
      } else break;
    }
  }
  return seen;
}



async function startShare(p, who) {
  await tapPhoneLabel(p, 'Konumumu paylaş', { timeout: 4000, exact: false });
  await p.waitForTimeout(500);
  await tapPhone(p, who, { exact: false, timeout: 4000 });
  await tapPhone(p, '1 saat', { timeout: 4000 });
  await p.waitForTimeout(300);
  await tapPhoneLabel(p, 'Paylaşımı başlat', { timeout: 4000 });
  await p.waitForTimeout(500);
  const allow = phone(p).getByText('İzin ver ve paylaş', { exact: true }).filter({ visible: true }).last();
  if (await allow.isVisible().catch(() => false)) await allow.click();
  await p.waitForTimeout(800);
  const ok = phone(p).getByText(/^(Tamam|Kapat)$/).filter({ visible: true }).last();
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await p.waitForTimeout(800);
}

const status = (p) => p.getByTestId('faz14-status').innerText().catch(() => '');

(async () => {
  const server = await serve();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1, locale: 'tr-TR', timezoneId: 'Europe/Istanbul' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/favicon|Download the React DevTools/.test(m.text())) errors.push(m.text());
  });
  try {
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    await p.goto(`${ORIGIN}/`);
    check('demo açılır', await waitPhone(p, 'Telefon numaran', 15000));
    await login(p);
    await walkOnboarding(p, {
      onStep: async (id) => {
        const cb = p.getByTestId('onboarding-sms-consent');
        if (id === 'sms' && (await cb.isVisible().catch(() => false))) await cb.click();
      },
    });
    check('harita açılır', await waitPhone(p, /Ayşe/, 15000));

    // 1) Ayşe'nin park pini
    await runRow(p, 'Ayşe park yerini paylaşsın');
    const park = phone(p).locator('[data-testid^="map-pin-park-"]').first();
    check('Ayşe\'nin park pini haritada', await park.isVisible({ timeout: 5000 }).catch(() => false));
    await park.click().catch(() => undefined);
    check('park kartı: kat / blok notu', await waitPhone(p, 'B2 Blok · -2. Kat · Mavi Kolon · Doğu Kapısı Yakını'));
    check('park kartı: mesafe', await waitPhone(p, /Sana \d/, 15000));
    await shot(p, '01-ayse-park-yeri');
    await tapPhone(p, 'Kapat');

    // 2) Burada Buluşalım + hava
    await runRow(p, 'Ayşe "Burada Buluşalım" pini bıraksın');
    await tapPhoneLabel(p, 'Konumuma ortala');
    await p.waitForTimeout(800);
    const meet = phone(p).locator('[data-testid^="map-pin-meet-"]').first();
    check('buluşma pini haritada', await meet.isVisible({ timeout: 5000 }).catch(() => false));
    await meet.click().catch(() => undefined);
    check('buluşma kartı + Ayşe varış satırı', await waitPhone(p, /Ayşe · \d+ dk · /));
    const chip = phone(p).getByTestId('pin-weather');
    check('hava ikonu (yağmur) kartta', await chip.isVisible({ timeout: 5000 }).catch(() => false));
    await shot(p, '02-burada-bulusalim');
    await chip.locator('[role="button"]').first().click().catch(() => undefined);
    check('ikona dokun → kısa özet', await waitPhone(p, /Yağmur bekleniyor|Sağanak bekleniyor/));
    await shot(p, '03-hava-ozeti');
    const calls1 = (await status(p)).match(/hava ağ isteği (\d+)/)?.[1];
    await tapPhone(p, 'Kapat');
    await tapPhoneLabel(p, 'Konumuma ortala');
    await p.waitForTimeout(600);
    await meet.click().catch(() => undefined);
    await p.waitForTimeout(800);
    const calls2 = (await status(p)).match(/hava ağ isteği (\d+)/)?.[1];
    check('önbellek: kart yeniden açılınca ağ isteği yok', calls1 !== undefined && calls1 === calls2, `${calls1} → ${calls2}`);
    await tapPhone(p, 'Kapat');

    // 3) tek dokunuşla park yerim + kat / blok
    await phone(p).getByTestId('park-here').click();
    check('tek dokunuş: Park Yerim kartı', await waitPhone(p, 'Park Yerim'));
    await phone(p).getByTestId('pin-edit').click();
    await p.waitForTimeout(600);
    const sheet = phone(p).getByTestId('pin-sheet');
    await sheet.getByLabel('Blok', { exact: true }).fill('B2');
    await shot(p, '04a-park-yeri-sayfasi');
    await sheet.getByText('-2', { exact: true }).click();
    await sheet.getByText('Mavi', { exact: true }).click();
    await p.waitForTimeout(500);
    check('önizleme etiketi', await waitPhone(p, '🅿️ B2 Blok · -2. Kat · Mavi Kolon'));
    await shot(p, '04-kat-blok-notu');
    await sheet.getByTestId('pin-sheet-save').click();
    check('kaydedildi: kartta kat / blok', await waitPhone(p, 'B2 Blok · -2. Kat · Mavi Kolon'));
    await shot(p, '05-park-yerim');
    await tapPhone(p, 'Kapat');

    // 4) kilit ekranı: arkadaş ETA (paylaşım yok)
    await p.waitForTimeout(16000); // ETA en sık 15 sn'de bir yeniden hesaplanır
    check('arkadaş ETA hesaplandı', /arkadaş ETA Ayşe ~\d+ dk/.test(await status(p)), await status(p));
    await runRow(p, 'Telefonu kilitle (canlı çubuğu gör)');
    check('kilit ekranı: Ayşe yolda', await waitPhone(p, /Ayşe (yolda|geliyor)/));
    await shot(p, '06-kilit-arkadas-eta');
    await tapPhoneLabel(p, 'Kilidi aç');

    // 5) paylaşım başlasın: paylaşım öne geçer, ETA ikinci satır
    await startShare(p, 'Mehmet');
    await runRow(p, 'Telefonu kilitle (canlı çubuğu gör)');
    check('kilit ekranı: paylaşım önde', await waitPhone(p, /konumunu görüyor/));
    check('ikinci satır: Ayşe varış', await waitPhone(p, /Ayşe ~\d+ dk'da/));
    await shot(p, '07-kilit-paylasim-ve-eta');
    await tapPhoneLabel(p, 'Kilidi aç');

    // 6) Güvenli Dönüş önceliği
    const sr = await runRow(p, 'Güvenli Dönüş başlat (kilit ekranı önceliği)');
    check('Güvenli Dönüş başladı', /başladı/.test(sr), sr);
    await p.waitForTimeout(800);
    await runRow(p, 'Telefonu kilitle (canlı çubuğu gör)');
    check('kilit ekranı: Güvenli Dönüş önde', await waitPhone(p, 'Güvenli Dönüş · Ev'));
    check('Güvendeyim / +15 dk düğmeleri', (await phoneText(p)).includes('Güvendeyim') && (await phoneText(p)).includes('+15 dk'));
    await shot(p, '08-kilit-guvenli-donus');
    await phone(p).getByTestId('live-a-safe_ok').click();
    await p.waitForTimeout(1500);
    await runRow(p, 'Telefonu kilitle (canlı çubuğu gör)');
    const t = await phoneText(p);
    check('Güvendeyim → paylaşım kartına döndü', /konumunu görüyor/.test(t) && !t.includes('Güvenli Dönüş · Ev'));
    await tapPhoneLabel(p, 'Kilidi aç');

    // 7) açık hava etkinliği: hava + gün batımı
    const ev = await runRow(p, 'Ayşe gün batımında sahilde buluşma kursun');
    check('etkinlik kuruldu', /gün batımı/.test(ev), ev);
    await tapPhoneLabel(p, 'Etkinlikler', { exact: false }).catch(() => undefined);
    await p.waitForTimeout(800);
    await tapPhone(p, 'Moda’da akşam çayı', { exact: false }).catch(() => undefined);
    await p.waitForTimeout(1200);
    const evChip = phone(p).getByTestId('event-weather-chip');
    check('etkinlik kartında hava / gün batımı ikonu', await evChip.isVisible({ timeout: 5000 }).catch(() => false));
    check('🌇 gün batımı', (await evChip.innerText().catch(() => '')).includes('🌇'));
    check('Burada Buluşalım düğmesi', await phone(p).getByTestId('event-meet-pin').isVisible().catch(() => false));
    await evChip.scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(p, '09-etkinlik-hava-gun-batimi');

    check('konsol hatası yok', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check('senaryo tamamlandı', false, String(e).slice(0, 300));
    await shot(p, 'zz-hata');
  } finally {
    console.log(results.join('\n'));
    console.log(`\n${results.length - failures}/${results.length} denetim geçti`);
    await browser.close();
    server.close();
    process.exit(failures ? 1 : 0);
  }
})();
