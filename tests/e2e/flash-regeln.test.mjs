// Glossar-Flash, Regeln im Detail: Abstand „Nicht“ (3) und „Halb“ (6), Rundengröße, begonnene zuerst,
// „Nicht“ zieht einen Tag ab, sicher nach 3 Tagen, immer vorwärts, Begriffe pro Runde, Würfelmix,
// Trotzdem wiederholen, Zusammenführen mit einem anderen Gerät, Pause behält die Restzeit,
// Wake Lock nach dem Zurückkehren, Reiterwechsel während der Denkzeit.
import { startApp, check, finish, defaultSeed } from './harness.mjs';

const pad = (n) => String(n).padStart(2, '0');
const term = (n, p = '') => ({ begriff: `${p}Begriff ${pad(n)}`, kurz: `Bedeutung ${p}${pad(n)}`, funktion: `Wofür ${p}${pad(n)}` });
const merker = {
  schema: 1,
  id: 'mpa-flash-regeln',
  fach: 'mpa',
  titel: 'Flash-Regeln',
  bloecke: [
    { id: 'A', titel: 'Großes Thema', glossar: Array.from({ length: 12 }, (_, i) => term(i + 1)) },
    { id: 'B', titel: 'Kleines Thema', glossar: [term(1), term(1, 'B-'), term(2, 'B-')] },
  ],
};
const OLD = '2000-01-01T00:00:00.000Z';
const remote = {
  version: 1,
  begriffe: {
    'mpa|begriff 12': { t: [], z: OLD, r: 0, h: 0, w: 1 }, // begonnen (letzter im Glossar), älter als jede neue Bewertung
    'mpa|fremder begriff': { t: ['2000-01-01'], z: OLD, r: 1, h: 0, w: 0 }, // nur auf dem anderen Gerät
  },
};
const FILE = 'lernstand/salty88-begriffe.json';
const BIG = '.flash-theme[data-theme="mpa-flash-regeln|A"]';

const app = await startApp({
  clock: true,
  seed: { ...defaultSeed(), 'merker/mpa-flash-regeln.json': JSON.stringify(merker), [FILE]: JSON.stringify(remote) },
});
try {
  const { page, repo, errors } = app;
  const run = (ms) => page.clock.runFor(ms);
  const phase = () => page.getAttribute('#flash-card', 'data-phase');
  const front = async () => (await page.textContent('.flash-front')).trim();
  const count = () => page.textContent('#flash-view .flash-count');
  const saved = () => JSON.parse(repo.text(FILE)).begriffe;
  const keyOf = (name) => `mpa|${name.toLowerCase()}`;
  const base = await page.evaluate(() => Date.now());
  const setDay = async (n) => {
    await page.clock.setSystemTime(base + n * 86400000);
    await page.evaluate(() => document.querySelector('#practice-mode .seg[data-mode="heute"]').click());
    await run(200);
    await page.evaluate(() => document.querySelector('#practice-mode .seg[data-mode="flash"]').click());
    await run(300);
  };
  const waitSave = async () => {
    await run(4000);
    await page.waitForTimeout(700);
  };
  /** Spielt eine Runde: Taste je Karte aus keyFor(index, begriff); merkt Begriffe, Beschriftung, Stufe, Ergebnis. */
  async function playRound(keyFor = () => '3', afterRate = async () => {}) {
    const log = { seq: [], labels: new Set(), stages: [], results: [] };
    for (let i = 0; i < 80 && (await page.locator('#flash-card').count()); i++) {
      await run(5100);
      if ((await phase()) !== 'bewerten') throw new Error(`Phase ${await phase()} statt bewerten`);
      const name = await front();
      log.seq.push(name);
      log.labels.add(await page.textContent('#flash-card .face-label'));
      log.stages.push(await page.textContent('#flash-card .tag-stage'));
      await page.keyboard.press(keyFor(i, name));
      await run(100);
      log.results.push(await page.textContent('#flash-result'));
      await afterRate(i, name);
      await run(5100);
    }
    return log;
  }

  await page.click('#practice-mode .seg[data-mode="flash"]');
  await run(300);
  await page.click('#practice-fach-btn');
  await run(200);
  const mpaCount = (await page.textContent('#fach-sheet .sheet-option[data-key="mpa"] .sheet-count')).trim();
  check('Gleich benannte Begriffe zählen einmal (12 + 3 − 1 = 14)', mpaCount === '14', mpaCount);
  await page.click('#fach-sheet .sheet-option[data-key="mpa"]');
  await run(300);
  check('Begriffe pro Runde: Standard 10', (await page.inputValue('#flash-size')) === '10');

  /* ---------- Tag 1: Abstände, Rundengröße, begonnene zuerst ---------- */
  await page.click(BIG);
  await run(200);
  check('Runde auf 10 begrenzt (12 Begriffe im Thema)', (await count()).trim() === '0 / 10 erledigt', await count());
  const day1 = await playRound(
    (i) => (i === 0 ? '1' : i === 1 ? '2' : '3'),
    async (i) => {
      if (i === 1) check('Halb: Hinweis', (await page.textContent('#flash-result')).includes('Halb. Kommt in dieser Runde noch einmal'));
    },
  );
  const [F, H] = day1.seq;
  check('„Nicht“ kommt nach genau 3 anderen Begriffen', day1.seq.indexOf(F, 1) === 4, JSON.stringify(day1.seq));
  check('„Halb“ kommt nach genau 6 anderen Begriffen', day1.seq.indexOf(H, 2) === 8, JSON.stringify(day1.seq));
  check('Runde: 10 Begriffe, 12 Karten', day1.seq.length === 12 && new Set(day1.seq).size === 10);
  check('Begonnene Begriffe zuerst in die Runde (Begriff 12 trotz Platz 12)', day1.seq.includes('Begriff 12'));
  check('Immer vorwärts (Tag 1)', day1.labels.size === 1 && day1.labels.has('Begriff'));
  const done1 = await page.textContent('#flash-done');
  check('Abschluss zählt richtig', done1.includes('10 Begriffe') && done1.includes('8 beim ersten Versuch'), done1);
  check('Nächste Runde mit Rest', (await page.textContent('#flash-more')).includes('2 offen'));

  await waitSave();
  const s1 = saved();
  check('Halb gezählt', s1[keyOf(H)].h === 1 && s1[keyOf(H)].t.length === 1, JSON.stringify(s1[keyOf(H)]));
  check('Nicht gezählt', s1[keyOf(F)].w === (F === 'Begriff 12' ? 2 : 1), JSON.stringify(s1[keyOf(F)]));
  check('Anderes Gerät: fremder Begriff bleibt erhalten', Boolean(s1['mpa|fremder begriff']) && s1['mpa|fremder begriff'].r === 1);
  check('Anderes Gerät: eigene neuere Bewertung gewinnt', s1['mpa|begriff 12'].t.length === 1 && s1['mpa|begriff 12'].z > OLD, JSON.stringify(s1['mpa|begriff 12']));

  // Das andere Gerät speichert inzwischen einen neueren Stand: der muss beim nächsten Speichern gewinnen
  const other = saved();
  other['mpa|fremder begriff'] = { t: ['2000-01-01'], z: '2099-01-01T00:00:00.000Z', r: 9, h: 0, w: 0 };
  repo.files.set(FILE, { content: Buffer.from(JSON.stringify({ version: 1, begriffe: other }), 'utf8'), sha: 'anderes-geraet-1' });

  await page.click('#flash-more');
  await run(200);
  check('Zweite Runde mit dem Rest', (await count()).trim() === '0 / 2 erledigt', await count());
  await playRound();
  await waitSave();
  check('Anderes Gerät: dessen neuerer Stand gewinnt', saved()['mpa|fremder begriff'].r === 9, JSON.stringify(saved()['mpa|fremder begriff']));
  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);
  check('Thema heute erledigt', (await page.textContent(BIG)).includes('✓ heute'));

  // Trotzdem wiederholen: läuft auch, wenn heute alles erledigt ist
  await page.click(BIG);
  await run(200);
  check('Erledigt: Hinweis statt Runde', (await page.textContent('#flash-done')).includes('Für heute erledigt'));
  await page.click('#flash-done .btn:has-text("Trotzdem wiederholen")');
  await run(200);
  check('Trotzdem wiederholen startet eine Runde', (await count()).trim() === '0 / 10 erledigt', await count());

  // Reiterwechsel während der Denkzeit: Zeit läuft weiter, Vollbild endet
  await run(3000);
  await page.evaluate(() => document.querySelector('#practice-mode .seg[data-mode="heute"]').click());
  await run(100);
  check('Reiterwechsel beendet das Vollbild', !(await page.evaluate(() => document.body.classList.contains('flash-immersive'))));
  await page.evaluate(() => document.querySelector('#practice-mode .seg[data-mode="flash"]').click());
  await run(2200);
  check('Denkzeit läuft nach dem Zurückwechseln weiter (nicht neu)', (await phase()) === 'bewerten');

  // Pause in der Runde: hält an, ohne zu beenden; die gelaufene Zeit bleibt
  const pauseText = () => page.textContent('#flash-pause');
  await page.click('#flash-pause');
  await run(100);
  await page.keyboard.press('3');
  await run(100);
  check('Pause beim Bewerten: Bewerten gesperrt, Runde läuft weiter', (await phase()) === 'bewerten' && (await page.locator('.flash-rate').count()) === 0 && (await pauseText()).includes('Weiter') && (await page.locator('#flash-card').count()) === 1);
  await page.click('#flash-pause');
  await run(100);
  check('Weiter: Bewerten wieder möglich', (await page.locator('.flash-rate').count()) === 1 && (await pauseText()).includes('Pause'));
  await page.keyboard.press('3');
  await run(2000);
  await page.click('#flash-pause');
  await run(10000);
  check('Pause beim Nachlesen hält an', (await phase()) === 'nachlesen' && (await page.textContent('#flash-read')).includes('Pause'));
  await page.keyboard.press(' ');
  await run(3200);
  check('Leertaste setzt fort, Restzeit bleibt (2 s + 3,2 s)', (await phase()) === 'denken');
  await run(1000);
  await page.keyboard.press('p');
  await run(9000);
  check('Pause in der Denkzeit hält an', (await phase()) === 'denken' && (await page.textContent('#flash-think')).includes('Pause'));
  await page.click('#flash-think');
  await run(4200);
  check('Antippen der Leiste setzt fort (1 s + 4,2 s)', (await phase()) === 'bewerten');
  check('Pause beendet nicht: Runde läuft weiter', (await page.locator('#flash-card').count()) === 1 && (await page.locator('.flash-rate').count()) === 1);
  await page.click('#flash-quit');
  await run(200);
  check('Beenden führt zur Themenliste', (await page.locator(BIG).count()) === 1 && !(await page.evaluate(() => document.body.classList.contains('flash-immersive'))));

  /* ---------- Tag 2: Begriffe pro Runde, „Nicht“ zieht einen Tag ab ---------- */
  await setDay(1);
  await page.selectOption('#flash-size', '20');
  await page.click(BIG);
  await run(200);
  check('Begriffe pro Runde: 20 wählbar', (await count()).trim() === '0 / 12 erledigt', await count());
  let dropped = null;
  const day2 = await playRound(
    (i) => (i === 0 ? '1' : '3'),
    async (i, name) => {
      if (i !== 0) return;
      await waitSave();
      dropped = { name, entry: saved()[keyOf(name)] };
    },
  );
  check('„Nicht“ zieht den gezählten Tag ab', dropped && dropped.entry.t.length === 0, JSON.stringify(dropped));
  check('Immer vorwärts (Tag 2)', day2.labels.size === 1 && day2.labels.has('Begriff'));
  check('Stufe „Tag 1 von 3“ sichtbar', day2.stages.filter((t) => t === 'Tag 1 von 3').length === 12, JSON.stringify(day2.stages));
  check('Nach „Nicht“: „Tag 0 von 3“ statt „Neu“', day2.stages.includes('Tag 0 von 3') && !day2.stages.includes('Neu'), JSON.stringify(day2.stages));
  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);

  /* ---------- Tag 3 und 4: sicher nach 3 Tagen ---------- */
  await setDay(2);
  await page.click(BIG);
  await run(200);
  const day3 = await playRound();
  const safeNow = day3.results.filter((r) => r.includes('jetzt sicher')).length;
  check('Tag 3: sicher nach dem dritten Tag', safeNow === 11, `${safeNow} ${JSON.stringify(day3.results)}`);
  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);
  const row3 = await page.textContent(BIG);
  check('Themenzeile: 11/12 sicher, Rest heute schon dran', row3.includes('11/12 sicher') && row3.includes('✓ heute'), row3);

  await setDay(3);
  await page.click(BIG);
  await run(200);
  check('Sichere Begriffe kommen nicht mehr', (await count()).trim() === '0 / 1 erledigt', await count());
  const day4 = await playRound();
  check('Letzter Begriff jetzt sicher', day4.seq[0] === dropped.name && day4.results[0].includes('jetzt sicher'), JSON.stringify(day4));
  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);
  const row4 = await page.textContent(BIG);
  check('Thema fertig', row4.includes('12/12 sicher') && row4.includes('✓ fertig'), row4);
  await waitSave();
  const s4 = saved();
  check('Gespeichert: alle 12 mit 3 Tagen', Array.from({ length: 12 }, (_, i) => s4[keyOf(`Begriff ${pad(i + 1)}`)]).every((e) => e && e.t.length >= 3));
  check('Begriffe pro Runde bleibt gespeichert', (await page.evaluate(() => JSON.parse(localStorage.getItem('lernkartei.flash')).size)) === 20);

  /* ---------- Würfelmix: offene Begriffe aus allen Themen ---------- */
  await page.click('#flash-dice');
  await run(200);
  check('Würfelmix: nur offene Begriffe des Fachs', (await count()).trim() === '0 / 2 erledigt', await count());
  const mix = await playRound();
  check('Würfelmix: Begriffe aus dem anderen Thema', mix.seq.every((n) => n.startsWith('B-')), JSON.stringify(mix.seq));
  check('Würfelmix: Abschluss', (await page.textContent('#flash-done')).includes('Würfelmix'));
  await page.click('#flash-done .btn:has-text("Anderes Thema")');
  await run(200);

  /* ---------- Durchlauf: Pause behält die Restzeit, Wake Lock nach dem Zurückkehren ---------- */
  await page.evaluate(() => {
    window.__wl = { req: 0, rel: 0 };
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: async () => { window.__wl.req += 1; return { release: async () => { window.__wl.rel += 1; } }; } },
    });
    window.__vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
  });
  const visibility = async (state) => {
    await page.evaluate((s) => {
      window.__vis = s;
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await run(50);
  };
  await page.click('#flash-auto-start');
  await run(3000);
  await page.click('#flash-pause');
  await run(10000);
  check('Durchlauf: Pause-Knopf hält an', (await phase()) === 'denken' && (await page.textContent('#flash-auto-bar')).includes('Pause') && (await page.textContent('#flash-pause')).includes('Weiter'));
  await page.click('#flash-pause');
  await run(2200);
  check('Durchlauf: Weiter behält die Restzeit (3 s + 2,2 s)', (await phase()) === 'nachlesen');
  await page.click('#flash-card');
  await run(8000);
  check('Durchlauf: Antippen hält ebenfalls an', (await phase()) === 'nachlesen' && (await page.textContent('#flash-pause')).includes('Weiter'));
  await page.keyboard.press(' ');
  await run(200);
  await visibility('hidden');
  await visibility('visible');
  const wl = await page.evaluate(() => window.__wl);
  check('Wake Lock nach dem Zurückkehren neu angefordert', wl.req === 2, JSON.stringify(wl));
  await page.click('#flash-auto-quit');
  await run(200);
  check('Durchlauf: Beenden-Knopf führt zur Themenliste', (await page.locator(BIG).count()) === 1);
  await visibility('hidden');
  await visibility('visible');
  const wl2 = await page.evaluate(() => window.__wl);
  check('Nach dem Beenden kein neuer Wake Lock', wl2.req === 2 && wl2.rel >= 1, JSON.stringify(wl2));

  /* ---------- Sekunden je Schritt: 5, 8, 10, 12 ---------- */
  const secondOptions = await page.$$eval('#flash-seconds option', (o) => o.map((x) => x.value).join(','));
  check('Sekunden je Schritt: 5, 8, 10, 12 (Standard 5)', secondOptions === '5,8,10,12' && (await page.inputValue('#flash-seconds')) === '5', secondOptions);
  await page.selectOption('#flash-seconds', '12');
  await run(100);
  check('Beschreibung zeigt die gewählte Zeit', (await page.textContent('.flash-lead')).includes('12 Sekunden nachdenken'));
  await page.click(BIG);
  await run(200);
  await page.click('#flash-done .btn:has-text("Trotzdem wiederholen")');
  await run(200);
  await run(11500);
  check('12 s: nach 11,7 s noch Nachdenken', (await phase()) === 'denken');
  await run(600);
  check('12 s: Antwort nach 12 s', (await phase()) === 'bewerten');
  await page.keyboard.press('3');
  await run(11500);
  check('12 s: nach 11,5 s noch Nachlesen', (await phase()) === 'nachlesen');
  await run(700);
  check('12 s: nächster Begriff nach 12 s', (await phase()) === 'denken');
  await page.click('#flash-quit');
  await run(200);
  check('Sekunden je Schritt bleibt gespeichert', (await page.evaluate(() => JSON.parse(localStorage.getItem('lernkartei.flash')).seconds)) === 12 && (await page.inputValue('#flash-seconds')) === '12');

  check('Keine Fehler in der Konsole', errors.length === 0, errors.join(' | '));
} finally {
  await app.close();
}
finish();
