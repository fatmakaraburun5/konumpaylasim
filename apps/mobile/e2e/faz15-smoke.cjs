/**
 * Faz 15 web önizleme duman testi (Playwright, tek dosyalık `dist-web/index.html`).
 *
 *   EXPO_OFFLINE=1 CI=1 npm run web:export && node e2e/faz14-smoke.cjs
 *   SHOTS=/yol/ekran-goruntuleri node e2e/faz14-smoke.cjs
 *
 * Denetlenenler: Ayşe metroya girer → son bilinen noktada "Sinyal zayıf / Kapalı alan" rozeti + son güncelleme
 * zamanı (pin soluklaşmaz); sinyal gelince "Yeniden canlı"; molada rozet yok; Mehmet sessizdeyken "yola çıktı" hiç
 * gelmez, ping sessiz; Ayşe öne çıkarılınca ping "ÖNE ÇIKAN · Çan"; kişi ekranında Bildirimler kartı; konsol hatası yok.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.resolve(ROOT, process.env.DIST || 'dist-web');
const PORT = Number(process.env.PORT || 4397);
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
const panel = (p) => p.getByTestId('faz15-section');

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

    // 1) Tünel / metro rozeti
    const r1 = await runRow(p, 'Ayşe metroya girsin (tünel / kapalı alan)');
    check('Ayşe metroda', /metroda/.test(r1), r1);
    check('rozet: Sinyal zayıf / Kapalı alan', await waitPhone(p, 'Sinyal zayıf / Kapalı alan', 12000));
    check('rozet: son güncelleme zamanı', await waitPhone(p, /Son güncelleme \d{1,2}:\d{2} · \d dk önce/, 6000));
    check('📶 rozeti son bilinen noktada', await phone(p).locator('[data-testid^="friend-marker-signal-"]').first().isVisible().catch(() => false));
    check('"Bağlantısı kopmuş olabilir" denmez', !(await phoneText(p)).includes('Bağlantısı kopmuş olabilir · Ayşe'));
    await shot(p, '01-sinyal-zayif-kapali-alan');
    await runRow(p, "Ayşe'nin sinyali geri gelsin");
    check('sinyal dönünce: Yeniden canlı', await waitPhone(p, 'Yeniden canlı', 8000));
    check('rozet kalktı', !(await phoneText(p)).includes('Sinyal zayıf / Kapalı alan'));
    await shot(p, '02-yeniden-canli');

    // 2) Mola: rozet yok
    await runRow(p, 'Ayşe molaya çıksın (rozet çıkmamalı)');
    check('mola notu görünür', await waitPhone(p, 'Moladayım', 8000));
    await p.waitForTimeout(1500);
    check('molada sinyal rozeti yok', !(await phoneText(p)).includes('Sinyal zayıf / Kapalı alan'));
    await runRow(p, "Ayşe'nin sinyali geri gelsin");

    // 3) Sessiz kişi
    const m1 = await runRow(p, await p.getByText(/^Mehmet'i sessize al/).first().innerText());
    check('Mehmet sessizde', /sessizde/.test(m1), m1);
    const departTitle = await p.getByText(/^Mehmet yola çıksın · bastırılan bildirim/).first().innerText();
    await runRow(p, departTitle);
    await p.waitForTimeout(1500);
    const departTitle2 = await p.getByText(/^Mehmet yola çıksın · bastırılan bildirim/).first().innerText();
    check('"Mehmet yola çıktı" bastırıldı (sayaç arttı)', /bildirim: [1-9]/.test(departTitle2), departTitle2);
    check('yola çıktı bildirimi gelmedi', !(await phoneText(p)).includes('yola çıktı'));
    const pr = await runRow(p, 'Mehmet "Yoldayım" göndersin');
    check('Mehmet ping gönderdi', /Gönderildi/.test(pr), pr);
    check('ping sessiz kişi olarak geldi', await waitPhone(p, 'SESSİZ KİŞİ', 8000));
    await shot(p, '03-sessiz-kisi-kilit-ekrani');
    await p.evaluate(() => window.__konumDemo.setScreenLocked(false));

    // 4) Öne çıkar
    const h1 = await runRow(p, await p.getByText(/^Ayşe'yi öne çıkar/).first().innerText());
    check('Ayşe öne çıkarıldı', /öne çıkarıldı/.test(h1), h1);
    const ap = await runRow(p, 'Ayşe "Buradayım" göndersin');
    check('Ayşe ping gönderdi', /Gönderildi/.test(ap), ap);
    check('ping: ÖNE ÇIKAN · Çan', await waitPhone(p, 'ÖNE ÇIKAN · Çan', 8000));
    await shot(p, '04-one-cikan-kisi');
    await p.evaluate(() => window.__konumDemo.setScreenLocked(false));

    // 5) Kişi ekranı
    await runRow(p, 'Kişi ekranını aç (Mehmet · Bildirimler)');
    const card = phone(p).getByTestId('contact-notify-card');
    check('kişi ekranında Bildirimler kartı', await card.isVisible({ timeout: 6000 }).catch(() => false));
    check('özet: Sessiz · saate kadar', /Sessiz · \d{1,2}:\d{2}'a kadar/.test(await phone(p).getByTestId('contact-notify-summary').innerText().catch(() => '')));
    await card.scrollIntoViewIfNeeded().catch(() => undefined);
    await shot(p, '05-kisi-bildirim-sessiz');
    await phone(p).getByTestId('contact-notify-highlight').click();
    await p.waitForTimeout(800);
    check('öne çıkar: ses seçenekleri', await phone(p).getByTestId('contact-notify-sounds').isVisible().catch(() => false));
    await phone(p).getByTestId('contact-sound-konum_bell').click();
    await p.waitForTimeout(800);
    check('özet: Öne çıkar · Zil', (await phone(p).getByTestId('contact-notify-summary').innerText().catch(() => '')).includes('Öne çıkar · Zil'));
    check('SOS notu', (await card.innerText()).includes('her zaman çalar'));
    await shot(p, '06-kisi-bildirim-one-cikar');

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
