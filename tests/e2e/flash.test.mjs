// Glossar-Flash: Themenwahl, Denkzeit, Bewerten, Nachlesen, Wiederholen, Speichern, immer vorwärts,
// Vollbild, wacher Bildschirm, Durchlauf, Browser ohne Vollbild (iPhone), Home-Bildschirm-Manifest
import { startApp, check, finish } from './harness.mjs';

const app = await startApp({ clock: true });
try {
  const { page, repo, errors } = app;
  const run = (ms) => page.clock.runFor(ms);
  const phase = () => page.getAttribute('#flash-card', 'data-phase');
  // Das Wort „gewusst“ darf im Flash nirgends vorkommen; jede Ansicht wird mitgeschrieben
  const wordHits = [];
  const noWord = async (where) => {
    const text = await page.evaluate(() => document.getElementById('flash-view').innerText);
    if (/gewusst/i.test(text)) wordHits.push(`${where}: ${text.match(/.{0,30}gewusst.{0,20}/i)[0]}`);
  };

  await page.click('#practice-mode .seg[data-mode="flash"]');
  await run(300);
  check('Flash sichtbar, Karten ausgeblendet', (await page.isVisible('#flash-view')) && !(await page.isVisible('#practice-area')) && !(await page.isVisible('#session-bar')));
  check('Überschrift', (await page.textContent('.flash-title')).includes('Glossar-Flash'));
  const row = page.locator('.flash-theme').first();
  check('Thema mit Stand', (await page.locator('.flash-theme').count()) === 1 && (await row.textContent()).includes('0/4 sicher'), await row.textContent());

  await page.click('#practice-fach-btn');
  await run(200);
  const title = (await page.textContent('#fach-sheet-title')).trim();
  const rewe = await page.textContent('#fach-sheet .sheet-option[data-key="rewe"] .sheet-count');
  check('Fach-Blatt zählt Begriffe', title === 'Fach wählen · Begriffe' && rewe.trim() === '4', `${title} / ${rewe}`);
  await page.click('#fach-sheet .sheet-option[data-key="rewe"]');
  await run(300);

  // Vollbild und Wake Lock mitschreiben (echtes Vollbild und Wake Lock gibt es im Test-Browser nicht verlässlich)
  await page.evaluate(() => {
    window.__fs = { req: 0, exit: 0 };
    window.__wl = { req: 0, rel: 0 };
    Element.prototype.requestFullscreen = function () {
      window.__fs.req += 1;
      return Promise.resolve();
    };
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => (window.__fs.req > window.__fs.exit ? document.documentElement : null) });
    document.exitFullscreen = () => {
      window.__fs.exit += 1;
      return Promise.resolve();
    };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: async () => { window.__wl.req += 1; return { release: async () => { window.__wl.rel += 1; } }; } },
    });
  });
  const counters = () => page.evaluate(() => ({ fs: window.__fs, wl: window.__wl }));

  await page.locator('.flash-theme').first().click();
  await run(200);
  const immersive = () => page.evaluate(() => document.body.classList.contains('flash-immersive'));
  check('Runde im Vollbild: Kopf und Menü ausgeblendet', (await immersive()) && !(await page.isVisible('.bottom-nav')) && !(await page.isVisible('#practice-fach-btn')));
  const c1 = await counters();
  check('Echtes Vollbild und Wake Lock angefordert', c1.fs.req === 1 && c1.wl.req === 1, JSON.stringify(c1));
  check('Runde startet mit Denkzeit', (await phase()) === 'denken' && (await page.textContent('#flash-think')).includes('Nachdenken'));
  check('Kein Aufdecken-Knopf', (await page.locator('#flash-view button:has-text("Aufdecken")').count()) === 0);
  check('Begriff vorne, Antwort verdeckt', (await page.textContent('#flash-card .face-label')) === 'Begriff' && (await page.locator('#flash-answer').count()) === 0);
  await page.click('#flash-card', { force: true });
  await run(100);
  check('Antippen deckt nicht auf', (await phase()) === 'denken');
  check('Knöpfe Beenden und Pause sichtbar', (await page.textContent('#flash-quit')).includes('Beenden') && (await page.textContent('#flash-pause')).includes('Pause'));
  await page.click('#flash-pause');
  await run(100);
  check('Pause beendet nicht: Vollbild und Karte bleiben', (await immersive()) && (await page.locator('#flash-card').count()) === 1 && (await page.textContent('#flash-pause')).includes('Weiter'));
  await page.click('#flash-pause');
  await run(100);
  await run(4400);
  check('Nach 4,7 s noch verdeckt', (await phase()) === 'denken' && (await page.locator('#flash-answer').count()) === 0);
  await run(600);
  await noWord('Bewerten');
  check('Bewerten-Knopf heißt „Sitzt“', (await page.textContent('.flash-rate [data-rating="ja"]')).includes('Sitzt'));
  check('Antwort erscheint nach 5 s von selbst', (await phase()) === 'bewerten' && (await page.isVisible('#flash-answer')) && (await page.textContent('#flash-answer')).includes('Bedeutung'));

  const firstTerm = (await page.textContent('.flash-front')).trim();
  await page.keyboard.press('1');
  await run(100);
  await noWord('Nachlesen nach Nicht');
  check('Nicht: Hinweis und Nachlesen', (await phase()) === 'nachlesen' && (await page.textContent('#flash-result')).includes('noch einmal') && (await page.textContent('#flash-read')).includes('Nachlesen'));
  await run(4500);
  check('Nachlesen läuft volle 5 s (nach 4,6 s noch da)', (await phase()) === 'nachlesen');
  await run(600);
  check('Nächster Begriff kommt von selbst', (await phase()) === 'denken');

  // Rest der Runde: alles „Sitzt“; der mit „Nicht“ bewertete Begriff kommt wieder
  const seen = [];
  for (let i = 0; i < 10 && (await page.locator('#flash-card').count()); i++) {
    seen.push((await page.textContent('.flash-front')).trim());
    await run(5200);
    await page.keyboard.press('3');
    await run(100);
    await noWord('Nachlesen nach Sitzt');
    await run(5200);
  }
  check('Mit „Nicht“ bewerteter Begriff kommt wieder', seen.includes(firstTerm) && seen.length === 4, JSON.stringify(seen));
  await noWord('Rundenabschluss');
  check('Runde geschafft', (await page.isVisible('#flash-done')) && (await page.textContent('#flash-done')).includes('3 beim ersten Versuch'), await page.textContent('#flash-done').catch(() => ''));

  await run(4000);
  await page.waitForTimeout(800);
  const file = [...repo.files.keys()].find((p) => /^lernstand\/.+-begriffe\.json$/.test(p));
  const saved = file ? JSON.parse(repo.text(file)).begriffe : {};
  const entries = Object.values(saved);
  check('Begriffs-Lernstand in eigener Datei', Boolean(file) && entries.length === 4 && entries.every((e) => e.t.length === 1), `${file} ${JSON.stringify(saved).slice(0, 160)}`);
  const cardFile = [...repo.files.keys()].find((p) => /^lernstand\/[^/]+\.json$/.test(p) && !p.endsWith('-begriffe.json'));
  check('Karten-Lernstand unberührt', !cardFile || !repo.text(cardFile).includes('begriffe'));

  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);
  const c2 = await counters();
  check('Vollbild endet beim Verlassen', !(await immersive()) && (await page.isVisible('.bottom-nav')) && c2.fs.exit === 1 && c2.wl.rel === 1, JSON.stringify(c2));
  check('Thema heute erledigt', (await page.locator('.flash-theme').first().textContent()).includes('✓ heute'));

  // Durchlauf: läuft von selbst, Pause per Antippen, zählt nicht
  const savedBefore = repo.text(file);
  await page.click('#flash-auto-start');
  await run(200);
  const autoCount = () => page.textContent('#flash-view .flash-count');
  check('Durchlauf startet im Vollbild', (await immersive()) && (await phase()) === 'denken' && (await autoCount()).includes('1 / 4'), await autoCount());
  await noWord('Durchlauf');
  check('Durchlauf ohne Bewerten', (await page.locator('.flash-rate').count()) === 0);
  await run(5200);
  check('Antwort erscheint von selbst', (await phase()) === 'nachlesen' && (await page.isVisible('#flash-answer')));
  await run(5200);
  check('Nächster Begriff von selbst', (await phase()) === 'denken' && (await autoCount()).includes('2 / 4'), await autoCount());
  await page.click('#flash-card');
  await run(12000);
  check('Antippen pausiert', (await autoCount()).includes('2 / 4') && (await page.textContent('#flash-auto-bar')).includes('Pause'));
  await page.keyboard.press(' ');
  await run(5200);
  check('Leertaste setzt fort', (await phase()) === 'nachlesen');
  for (let i = 0; i < 6; i++) await run(5200);
  check('Läuft endlos weiter (Runde 2)', (await autoCount()).includes('Runde 2'), await autoCount());
  await page.keyboard.press('Escape');
  await run(200);
  const c3 = await counters();
  check('Esc beendet Durchlauf und Vollbild', !(await immersive()) && (await page.locator('.flash-theme').count()) === 1 && c3.wl.req === c3.wl.rel && c3.fs.req === c3.fs.exit, JSON.stringify(c3));
  await run(4000);
  await page.waitForTimeout(500);
  check('Durchlauf speichert keinen Lernstand', repo.text(file) === savedBefore);

  // Nächster Tag: Abfrage bleibt vorwärts (Begriff sehen, Bedeutung nennen)
  await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + 86400000);
  await page.click('#practice-mode .seg[data-mode="heute"]');
  await run(200);
  await page.click('#practice-mode .seg[data-mode="flash"]');
  await run(200);
  check('Neuer Tag: wieder offen', (await page.locator('.flash-theme').first().textContent()).includes('4 offen'));
  await page.locator('.flash-theme').first().click();
  await run(200);
  check('Tag 2: Abfrage bleibt vorwärts', (await page.textContent('#flash-card .face-label')) === 'Begriff');
  await run(5200);
  check('Tag 2: Bedeutung als Antwort', (await page.textContent('#flash-answer .face-label')) === 'Bedeutung');

  await page.reload();
  await page.waitForTimeout(500);
  await page.clock.runFor(2500);
  check('Modus bleibt nach Neuladen, ohne hängendes Vollbild', (await page.isVisible('#flash-view')) && !(await immersive()) && (await page.isVisible('.bottom-nav')));

  // Home-Bildschirm: Manifest verlinkt, gültig und eigenständig; Apple-Angaben vorhanden
  const home = await page.evaluate(async () => {
    const link = document.querySelector('link[rel="manifest"]');
    const res = link ? await fetch(link.href) : null;
    const manifest = res && res.ok ? await res.json() : null;
    const meta = (n) => document.querySelector(`meta[name="${n}"]`)?.content || '';
    return { manifest, capable: meta('apple-mobile-web-app-capable'), title: meta('apple-mobile-web-app-title') };
  });
  const m = home.manifest || {};
  check('Manifest für den Home-Bildschirm', m.display === 'standalone' && m.start_url === './' && m.scope === './' && Boolean(m.name), JSON.stringify(m));
  check('Apple-Angaben für den Home-Bildschirm', home.capable === 'yes' && home.title === 'Lernkartei', JSON.stringify(home));
  await noWord('Themenliste');
  check('Kein „gewusst“ im ganzen Flash', wordHits.length === 0, wordHits.join(' | '));
  check('Keine Fehler in der Konsole', errors.length === 0, errors.join(' | '));
} finally {
  await app.close();
}

// iPhone-Fall: Browser ohne Vollbild- und Wake-Lock-Schnittstelle
const phone = await startApp({ clock: true });
try {
  const { page, errors } = phone;
  await page.evaluate(() => {
    delete Element.prototype.requestFullscreen;
    delete Element.prototype.webkitRequestFullscreen;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
  });
  await page.click('#practice-mode .seg[data-mode="flash"]');
  await page.clock.runFor(300);
  await page.locator('.flash-theme').first().click();
  await page.clock.runFor(200);
  const full = await page.evaluate(() => {
    const r = document.getElementById('flash-view').getBoundingClientRect();
    return { immersive: document.body.classList.contains('flash-immersive'), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight };
  });
  check('Ohne Vollbild-Schnittstelle: Ansicht füllt den Bildschirm', full.immersive && full.w === full.vw && full.h === full.vh, JSON.stringify(full));
  await page.clock.runFor(5200);
  check('Ohne Vollbild-Schnittstelle: Ablauf läuft', (await page.getAttribute('#flash-card', 'data-phase')) === 'bewerten');
  await page.click('#flash-quit');
  await page.clock.runFor(200);
  check('Ohne Vollbild-Schnittstelle: Beenden klappt', !(await page.evaluate(() => document.body.classList.contains('flash-immersive'))));
  check('Ohne Vollbild-Schnittstelle: keine Fehler', errors.length === 0, errors.join(' | '));
} finally {
  await phone.close();
}
finish();
