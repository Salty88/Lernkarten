// Glossar-Flash: Themenwahl, Denkzeit, Bewerten, Nachlesen, Wiederholen, Speichern, Richtungswechsel
import { startApp, check, finish } from './harness.mjs';

const app = await startApp({ clock: true });
try {
  const { page, repo, errors } = app;
  const run = (ms) => page.clock.runFor(ms);
  const phase = () => page.getAttribute('#flash-card', 'data-phase');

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

  await page.locator('.flash-theme').first().click();
  await run(200);
  const immersive = () => page.evaluate(() => document.body.classList.contains('flash-immersive'));
  check('Runde im Vollbild: Kopf und Menü ausgeblendet', (await immersive()) && !(await page.isVisible('.bottom-nav')) && !(await page.isVisible('#practice-fach-btn')));
  check('Runde startet mit Denkzeit', (await phase()) === 'denken' && (await page.textContent('#flash-think')).includes('Nachdenken'));
  check('Kein Aufdecken-Knopf', (await page.locator('#flash-view button:has-text("Aufdecken")').count()) === 0);
  check('Begriff vorne, Antwort verdeckt', (await page.textContent('#flash-card .face-label')) === 'Begriff' && (await page.locator('#flash-answer').count()) === 0);
  await page.click('#flash-card', { force: true });
  await page.keyboard.press(' ');
  await run(100);
  check('Antwort nicht vorzeitig', (await phase()) === 'denken');
  await run(5200);
  check('Antwort erscheint nach 5 s von selbst', (await phase()) === 'bewerten' && (await page.isVisible('#flash-answer')) && (await page.textContent('#flash-answer')).includes('Bedeutung'));

  const firstTerm = (await page.textContent('.flash-front')).trim();
  await page.keyboard.press('1');
  await run(100);
  check('Nicht gewusst: Hinweis und Nachlesen', (await phase()) === 'nachlesen' && (await page.textContent('#flash-result')).includes('noch einmal') && (await page.textContent('#flash-read')).includes('Nachlesen'));
  await page.keyboard.press(' ');
  await run(100);
  check('Nachlesen läuft volle 5 s', (await phase()) === 'nachlesen');
  await run(5200);
  check('Nächster Begriff kommt von selbst', (await phase()) === 'denken');

  // Rest der Runde: alles gewusst; der nicht gewusste Begriff kommt wieder
  const seen = [];
  for (let i = 0; i < 10 && (await page.locator('#flash-card').count()); i++) {
    seen.push((await page.textContent('.flash-front')).trim());
    await run(5200);
    await page.keyboard.press('3');
    await run(5300);
  }
  check('Nicht gewusster Begriff kommt wieder', seen.includes(firstTerm) && seen.length === 4, JSON.stringify(seen));
  check('Runde geschafft', (await page.isVisible('#flash-done')) && (await page.textContent('#flash-done')).includes('3 auf Anhieb'), await page.textContent('#flash-done').catch(() => ''));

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
  check('Vollbild endet beim Verlassen', !(await immersive()) && (await page.isVisible('.bottom-nav')));
  check('Thema heute erledigt', (await page.locator('.flash-theme').first().textContent()).includes('✓ heute'));

  // Durchlauf: läuft von selbst, Pause per Antippen, zählt nicht
  const savedBefore = repo.text(file);
  await page.click('#flash-auto-start');
  await run(200);
  const autoCount = () => page.textContent('#flash-view .flash-count');
  check('Durchlauf startet im Vollbild', (await immersive()) && (await phase()) === 'denken' && (await autoCount()).includes('1 / 4'), await autoCount());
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
  check('Esc beendet Durchlauf und Vollbild', !(await immersive()) && (await page.locator('.flash-theme').count()) === 1);
  await run(4000);
  await page.waitForTimeout(500);
  check('Durchlauf speichert keinen Lernstand', repo.text(file) === savedBefore);

  // Nächster Tag: Richtung wechselt (Bedeutung sehen, Begriff nennen)
  await page.clock.setSystemTime(Date.now() + 86400000);
  await page.click('#practice-mode .seg[data-mode="heute"]');
  await run(200);
  await page.click('#practice-mode .seg[data-mode="flash"]');
  await run(200);
  check('Neuer Tag: wieder offen', (await page.locator('.flash-theme').first().textContent()).includes('4 offen'));
  await page.locator('.flash-theme').first().click();
  await run(200);
  check('Richtung gewechselt', (await page.textContent('#flash-card .face-label')) === 'Welcher Begriff ist gemeint?');
  await run(5200);
  check('Rückwärts: Begriff als Antwort', (await page.textContent('#flash-answer .face-label')) === 'Begriff');

  await page.reload();
  await page.waitForTimeout(500);
  await page.clock.runFor(2500);
  check('Modus bleibt nach Neuladen', await page.isVisible('#flash-view'));
  check('Keine Fehler in der Konsole', errors.length === 0, errors.join(' | '));
} finally {
  await app.close();
}
finish();
