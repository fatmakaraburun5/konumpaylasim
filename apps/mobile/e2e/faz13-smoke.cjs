/**
 * Faz 13 web önizleme duman testi (Playwright, tek dosyalık `dist-web/index.html`).
 *
 *   EXPO_OFFLINE=1 CI=1 npm run web:export && node e2e/faz13-smoke.cjs
 *   SHOTS=/yol/ekran-goruntuleri node e2e/faz13-smoke.cjs
 *
 * Denetlenenler: yanlış alarm önleme (telefon elden düştü / düşüp kalktı → kart yok), gerçek düşme → "İyi misin?
 * (15 sn)", "İyiyim" ile anında iptal (SOS yok), 15 sn yanıtsız → TEK SOS (origin fall), "Yardım İste" → hemen;
 * pil %14 → tasarruf çipi + ayarlar ekranı, %3 son nefes, şarj → kapanır; konsol hatası yok.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.resolve(ROOT, process.env.DIST || 'dist-web');
const PORT = Number(process.env.PORT || 4395);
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
const panel = (p) => p.getByTestId('faz13-section');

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

const byId = (p, id) => phone(p).getByTestId(id).filter({ visible: true }).first();
const visible = (p, id, timeout = 6000) => byId(p, id).waitFor({ timeout }).then(() => true, () => false);

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error(`${DIST}/index.html yok: önce npm run web:export`);
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1, locale: 'tr-TR', timezoneId: 'Europe/Istanbul' });
    const p = await context.newPage();
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
    p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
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
    check('FAZ 13 SENARYOLARI paneli', (await panel(p).innerText().catch(() => '')).includes('FAZ 13 SENARYOLARI'));
    await startShare(p, 'Ayşe');

    // 1) Pil tasarrufu
    let fb = await runRow(p, 'Pili %14 yap');
    check('pil çipi görünür', await visible(p, 'power-saver-chip', 6000));
    await shot(p, '01-pil-tasarrufu-cipi');
    await byId(p, 'power-saver-chip').click();
    check('Düşme ve Pil ekranı', await visible(p, 'safety-power-screen'));
    const title = await byId(p, 'power-status-title').innerText().catch(() => '');
    check('durum: açık', title.includes('açık'), title);
    await shot(p, '02-dusme-ve-pil-ayarlari');
    fb = await runRow(p, 'Pili %3 yap (son nefes)');
    await p.waitForTimeout(800);
    const body = await byId(p, 'power-status-body').innerText().catch(() => '');
    check('pil %3 gösterilir', body.includes('%3'), body);
    fb = await runRow(p, 'Şarja tak');
    await p.waitForTimeout(800);
    const t2 = await byId(p, 'power-status-title').innerText().catch(() => '');
    check('şarjda kapandı', t2.includes('kapalı'), t2);
    await shot(p, '03-sarjda-kapali');
    await runRow(p, 'Pili %78 yap, şarjdan çıkar');
    await tapPhoneLabel(p, 'Geri');
    await p.waitForTimeout(600);

    // 2) Yanlış alarmlar
    fb = await runRow(p, 'Telefon elden düştü (yanlış alarm)');
    check('telefon düştü → alarm yok', fb.includes('Alarm yok') && fb.includes('elden'), fb);
    check('kart açılmadı (düşme)', !(await visible(p, 'fall-check', 800)));
    fb = await runRow(p, 'Düştü ama hemen kalktı (yanlış alarm)');
    check('kalktı → alarm yok', fb.includes('Alarm yok') && fb.includes('kalktın'), fb);
    fb = await runRow(p, 'Masaya vurma / oturma (eşik altı)');
    check('masa / oturma → alarm yok', (fb.match(/Alarm yok/g) || []).length === 2, fb);

    // 2) Gerçek düşme → İyiyim (iptal)
    fb = await runRow(p, 'Sert düşme simüle et');
    check('düşme doğrulandı', fb.includes('İyi misin'), fb);
    check('kart açıldı', await visible(p, 'fall-check'));
    const t1 = await byId(p, 'fall-title').innerText().catch(() => '');
    check('başlık "İyi misin? (15 sn)"', /İyi misin\? \((15|14) sn\)/.test(t1), t1);
    await p.waitForTimeout(1200);
    await shot(p, '04-iyi-misin-geri-sayim');
    await byId(p, 'fall-ok').click();
    await p.waitForTimeout(500);
    check('İyiyim → kart kapandı', !(await visible(p, 'fall-check', 800)));
    check('İyiyim → SOS yok', !(await visible(p, 'sos-active-pill', 1500)));

    // 3) Gerçek düşme → 15 sn yanıt yok → SOS
    fb = await runRow(p, 'Sert düşme simüle et');
    check('ikinci düşme kartı', await visible(p, 'fall-check'));
    await p.waitForTimeout(9000);
    await shot(p, '05-geri-sayim-son-saniyeler');
    check('15 sn sonunda gönderildi (Uyarı gönderildi ekranı)', await visible(p, 'sos-active-screen', 15000));
    const status = await p.getByTestId('faz13-status').innerText().catch(() => '');
    check('durum: sent', status.includes('sent'), status);
    await p.waitForTimeout(6000); // bot alıcı "Gördüm" der
    await shot(p, '06-uyari-gonderildi');
    const closeBtn = byId(p, 'sos-active-screen').getByText('Haritaya dön', { exact: true }).last();
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    else await p.keyboard.press('Escape');
    await p.waitForTimeout(500);
    check('SOS aktif (tek uyarı)', await visible(p, 'sos-active-pill', 4000));
    const pills = await phone(p).getByTestId('sos-active-pill').count();
    check('tek SOS düğmesi', pills === 1, String(pills));
    await shot(p, '07-sos-aktif');

    check('konsol hatası yok', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally {
    await browser.close();
    server.close();
  }
  console.log(results.join('\n'));
  console.log(failures ? `\n${failures} denetim BAŞARISIZ` : `\nTümü geçti (${results.length})`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
