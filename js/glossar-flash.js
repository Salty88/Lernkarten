/**
 * glossar-flash.js
 *
 * Glossar-Flash im Reiter „Üben“: Begriffe aus den Glossaren der Merker
 * auswendig lernen, in kleinen Runden je Thema.
 *
 *  1. Begriff sehen, 5 Sekunden nachdenken
 *  2. Bedeutung und „Wofür“ erscheinen von selbst
 *  3. Selbst bewerten: nicht, halb, sitzt
 *  4. 5 Sekunden nachlesen, dann kommt der nächste Begriff von selbst
 *
 * „Nicht“ kommt in derselben Runde nach wenigen Begriffen wieder, „halb“ etwas
 * später. Die Runde endet, wenn jeder Begriff einmal mit „Sitzt“ bewertet ist. Ein Begriff
 * ist sicher, wenn er an drei verschiedenen Tagen mit „Sitzt“ bewertet wurde. Abgefragt wird
 * immer vorwärts: Begriff sehen, Bedeutung nennen.
 * Begriffe pro Runde wählbar (10, 20, 30, 50). „🎲 Würfelmix“: zufällige offene
 * Begriffe aus allen Themen des gewählten Fachs.
 * Gleich benannte Begriffe eines Fachs zählen als ein Begriff.
 *
 * Vollbild: Eine Runde und der „▶ Durchlauf“ laufen über den ganzen Bildschirm
 * (Kopf und Menüleiste ausgeblendet). Wo der Browser es kann (iPad, Mac,
 * Android), zusätzlich echtes Vollbild; der Bildschirm bleibt wach (Wake Lock).
 * Durchlauf: läuft wie ein Bildschirmschoner von selbst (Begriff, Antwort,
 * nächster Begriff) und zählt nicht für „sicher“. Antippen pausiert.
 */

import { el, button, plural, norm } from './ui.js';
import { renderInline, plainText } from './richtext.js';
import { startThinkTimer } from './think-timer.js';
import { store, fachLabel, fachName, FAECHER } from './wissen-data.js';
import { fachIcon } from './fach-sheet.js';
import { getTerm, isTermSafe, termKnownToday, recordTerm, TERM_SAFE_DAYS } from './progress.js';

/** Sekunden je Schritt (Nachdenken und Nachlesen), wählbar; Standard 5. */
export const FLASH_SECONDS = 5;
export const SECOND_CHOICES = [5, 8, 10, 12];
export const FLASH_ROUND_SIZE = 10;
export const ROUND_SIZES = [10, 20, 30, 50];
const AGAIN_GAP = 3; // „nicht“: nach so vielen Begriffen wieder
const HALF_GAP = 6; // „halb“: etwas später wieder
const PREFS_KEY = 'lernkartei.flash';
const ALL = '__all__';

const $ = (id) => document.getElementById(id);

const fl = {
  fach: ALL,
  theme: null, // ausgewähltes Thema (Objekt aus collectThemes)
  repeat: false, // Wiederholungsrunde trotz „heute erledigt“
  queue: [],
  roundKeys: [],
  missed: new Set(), // nicht beim ersten Versuch richtig
  current: null, // { item, phase, rating }
  timer: null,
  view: 'pick', // pick | run | done | auto
  lastTheme: null,
  size: FLASH_ROUND_SIZE, // Begriffe pro Runde
  seconds: FLASH_SECONDS, // Sekunden je Schritt
  gen: 0, // steigt bei jedem Zeichnen; alte Zeitleisten lösen dann nichts mehr aus
  immersive: false,
  auto: null, // Durchlauf: { items, index, label, phase, startedAt, paused, elapsed, round }
};
let wakeLock = null;

/* ------------------------------------------------------------------ */
/* Daten                                                               */
/* ------------------------------------------------------------------ */

/** Schlüssel eines Begriffs: Fach und normalisierter Name. */
export function termKey(fach, begriff) {
  return `${fach}|${norm(begriff).replace(/\s+/g, ' ').trim()}`;
}

/** Themen (Miniblöcke) mit Glossar, je Begriff einmal. */
function collectThemes() {
  const themes = [];
  for (const merker of store.merker) {
    for (const block of merker.bloecke) {
      const seen = new Set();
      const items = [];
      for (const g of block.glossar || []) {
        const key = termKey(merker.fach, g.begriff);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ key, g, merker, block });
      }
      if (!items.length) continue;
      themes.push({ id: `${merker.id}|${block.id}`, fach: merker.fach, merker, block, items });
    }
  }
  return themes;
}

function themesFor(fach) {
  return collectThemes().filter((t) => fach === ALL || t.fach === fach);
}

/** Begriffe eines Fachs (gleich benannte einmal gezählt). */
function uniqueKeys(themes) {
  return new Set(themes.flatMap((t) => t.items.map((i) => i.key)));
}

function themeStats(theme) {
  const keys = theme.items.map((i) => i.key);
  const safe = keys.filter(isTermSafe).length;
  const open = keys.filter((k) => !isTermSafe(k) && !termKnownToday(k)).length;
  return { total: keys.length, safe, open };
}

/** Fach-Auswahl im Flash-Modus: Anzahl der Begriffe je Fach. */
export function flashFachOptions() {
  const themes = collectThemes();
  const present = new Set(themes.map((t) => t.fach));
  const extra = [...present].filter((k) => k.startsWith('x:')).sort((a, b) => a.localeCompare(b, 'de'));
  return [ALL, ...FAECHER.map((f) => f.id), ...extra].map((key) => ({
    key,
    kurz: key === ALL ? 'Alle Fächer' : fachLabel(key),
    name: key === ALL ? '' : fachName(key),
    count: uniqueKeys(key === ALL ? themes : themes.filter((t) => t.fach === key)).size,
    empty: key !== ALL && !present.has(key),
  }));
}

/** Text ohne Kennzeichen wie [Ergänzung]. */
function bare(text) {
  return plainText(String(text || '')).replace(/^\s*\[(Ergänzung|Korrektur)\]\s*/i, '').trim();
}

/* ------------------------------------------------------------------ */
/* Einstellungen pro Gerät                                             */
/* ------------------------------------------------------------------ */

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (typeof p.lastTheme === 'string') fl.lastTheme = p.lastTheme;
    if (ROUND_SIZES.includes(p.size)) fl.size = p.size;
    if (SECOND_CHOICES.includes(p.seconds)) fl.seconds = p.seconds;
  } catch {
    /* Standardwerte */
  }
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ lastTheme: fl.lastTheme, size: fl.size, seconds: fl.seconds }));
  } catch {
    /* nur Komfort */
  }
}

/* ------------------------------------------------------------------ */
/* Runde                                                               */
/* ------------------------------------------------------------------ */

function shuffle(items) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Offene Begriffe eines Themas: begonnene zuerst, dann neue in Glossar-Reihenfolge.
 * Würfelmix: offene Begriffe zufällig gemischt.
 */
function openItems(theme, repeat) {
  if (repeat) return theme.mix ? shuffle(theme.items) : theme.items.slice();
  const open = theme.items.filter((i) => !isTermSafe(i.key) && !termKnownToday(i.key));
  if (theme.mix) return shuffle(open);
  const started = open.filter((i) => getTerm(i.key));
  return [...started, ...open.filter((i) => !getTerm(i.key))];
}

/** Würfelmix über alle Themen des gewählten Fachs (gleich benannte Begriffe einmal). */
function diceTheme() {
  const seen = new Set();
  const items = themesFor(fl.fach)
    .flatMap((t) => t.items)
    .filter((i) => !seen.has(i.key) && seen.add(i.key));
  return { id: `mix|${fl.fach}`, mix: true, fach: fl.fach, block: { titel: '🎲 Würfelmix' }, items };
}

function startTheme(theme, { repeat = false } = {}) {
  stopTimer();
  enterImmersive();
  fl.theme = theme;
  fl.repeat = repeat;
  if (!theme.mix) fl.lastTheme = theme.id;
  savePrefs();
  const items = openItems(theme, repeat).slice(0, fl.size);
  if (!items.length) {
    fl.view = 'done';
    fl.queue = [];
    fl.roundKeys = [];
    render();
    return;
  }
  fl.queue = shuffle(items);
  fl.roundKeys = items.map((i) => i.key);
  fl.missed = new Set();
  fl.view = 'run';
  nextItem();
}

function nextItem() {
  stopTimer();
  const item = fl.queue.shift();
  if (!item) {
    fl.current = null;
    fl.view = 'done';
    render();
    return;
  }
  fl.current = { item, phase: 'denken', rating: null, startedAt: Date.now() };
  render();
  window.scrollTo(0, 0);
}

function reveal() {
  const cur = fl.current;
  if (!cur || cur.phase !== 'denken' || !cur.ready) return;
  stopTimer();
  cur.phase = 'bewerten';
  render();
}

function rate(rating) {
  const cur = fl.current;
  if (!cur || cur.phase !== 'bewerten' || cur.paused) return;
  cur.rating = rating;
  cur.entry = recordTerm(cur.item.key, rating);
  if (rating !== 'ja') {
    fl.missed.add(cur.item.key);
    const gap = rating === 'nein' ? AGAIN_GAP : HALF_GAP;
    fl.queue.splice(Math.min(gap, fl.queue.length), 0, cur.item);
  }
  cur.phase = 'nachlesen';
  cur.startedAt = Date.now();
  cur.ready = false;
  render();
}

function next() {
  const cur = fl.current;
  if (!cur || cur.phase !== 'nachlesen' || !cur.ready) return;
  nextItem();
}

function stopTimer() {
  if (fl.timer) fl.timer.stop();
  fl.timer = null;
}

/**
 * Laufende Zeitleiste (Nachdenken, Nachlesen): füllt sich sichtbar und löst
 * danach selbst den nächsten Schritt aus. Zählt nach der Uhrzeit, daher stimmt
 * die Zeit auch nach einem Wechsel des Reiters.
 */
function runCountdown(bar, seconds, waitingLabel, action, startedAt = fl.current.startedAt) {
  const cur = fl.current;
  const gen = fl.gen;
  const fill = bar.querySelector('.flash-lock-fill');
  const label = bar.querySelector('.flash-lock-label');
  fl.timer = startThinkTimer({
    startedAt,
    seconds,
    onTick: (remaining, share) => {
      fill.style.width = `${Math.round((1 - share) * 100)}%`;
      label.textContent = `${waitingLabel} ${remaining}`;
    },
    onDone: () => {
      fl.timer = null;
      if (gen !== fl.gen) return;
      if (cur) cur.ready = true;
      action();
    },
  });
}

function countdownBar(id) {
  const bar = el('div', 'flash-lock');
  bar.id = id;
  bar.setAttribute('role', 'timer');
  bar.append(el('span', 'flash-lock-fill'), el('span', 'flash-lock-label'));
  return bar;
}

/* ------------------------------------------------------------------ */
/* Darstellung                                                         */
/* ------------------------------------------------------------------ */

function render() {
  const root = $('flash-view');
  if (!root || root.hidden) return;
  stopTimer(); // eine laufende Zeitleiste startet beim Neuzeichnen mit derselben Startzeit neu
  fl.gen += 1;
  if (fl.view === 'auto' && fl.auto) renderAuto(root);
  else if (fl.view === 'run' && fl.current) renderRun(root);
  else if (fl.view === 'done' && fl.theme) renderDone(root);
  else renderPick(root);
}

function progressBar(share) {
  const track = el('div', 'flash-meter');
  const fill = el('div', 'flash-meter-fill');
  fill.style.width = `${Math.round(share * 100)}%`;
  track.append(fill);
  return track;
}

/** Auswahlzeile (z. B. Begriffe pro Runde, Sekunden je Schritt), pro Gerät gespeichert. */
function settingRow(id, label, choices, current, format, apply) {
  const row = el('label', 'flash-size');
  row.append(el('span', 'flash-size-label', label));
  const select = el('select', 'select select-compact');
  select.id = id;
  for (const n of choices) {
    const option = el('option', null, format(n));
    option.value = String(n);
    select.append(option);
  }
  select.value = String(current);
  select.addEventListener('change', () => {
    const value = Number(select.value);
    if (!choices.includes(value)) return;
    apply(value);
    savePrefs();
  });
  row.append(select);
  return row;
}

function renderPick(root) {
  stopTimer();
  fl.view = 'pick';
  const themes = themesFor(fl.fach);
  const head = el('div', 'flash-intro');
  head.append(
    el('h2', 'flash-title', '⚡ Glossar-Flash'),
    el('p', 'flash-lead', `Begriffe auswendig lernen: Begriff sehen, ${fl.seconds} Sekunden nachdenken, die Antwort erscheint von selbst. Bewerten, ${fl.seconds} Sekunden nachlesen, dann kommt der nächste Begriff. Sicher ist ein Begriff nach ${TERM_SAFE_DAYS} Tagen.`),
  );

  if (!themes.length) {
    const empty = el('div', 'empty-state flash-empty');
    empty.append(
      el('span', 'empty-icon', '📚'),
      el('p', 'empty-title', fl.fach === ALL ? 'Noch keine Glossare' : `In ${fachLabel(fl.fach)} gibt es noch kein Glossar`),
      el('p', 'empty-text', 'Importiere einen Merker im Reiter „Wissen“. Seine Glossare erscheinen dann hier.'),
    );
    root.replaceChildren(head, empty);
    return;
  }

  const keys = uniqueKeys(themes);
  const safeCount = [...keys].filter(isTermSafe).length;
  const summary = el('div', 'flash-summary');
  summary.append(el('p', 'flash-summary-text', `${fl.fach === ALL ? 'Alle Fächer' : fachLabel(fl.fach)}: ${safeCount} von ${plural(keys.size, 'Begriff', 'Begriffen')} sicher`), progressBar(keys.size ? safeCount / keys.size : 0));

  const parts = [head, summary];
  const startRow = el('div', 'flash-start-row');
  const last = themes.find((t) => t.id === fl.lastTheme);
  if (last && themeStats(last).open) {
    const resume = button('btn btn-primary flash-resume', `Weiter mit „${last.block.titel}“`, () => startTheme(last));
    resume.id = 'flash-resume';
    startRow.append(resume);
  }
  const autoAll = button('btn btn-secondary flash-auto-btn', '▶ Durchlauf', () => {
    const seen = new Set();
    const items = themes.flatMap((t) => t.items).filter((i) => !seen.has(i.key) && seen.add(i.key));
    startAuto(items, fl.fach === ALL ? 'Alle Fächer' : fachLabel(fl.fach));
  });
  autoAll.id = 'flash-auto-start';
  autoAll.title = 'Läuft von selbst wie ein Bildschirmschoner; zählt nicht für „sicher“';
  startRow.append(autoAll);
  const dice = button('btn btn-secondary flash-dice-btn', '🎲 Würfelmix', () => startTheme(diceTheme()));
  dice.id = 'flash-dice';
  dice.title = 'Zufällige offene Begriffe aus allen Themen, gewertet wie eine Runde';
  startRow.append(dice);
  parts.push(startRow);

  parts.push(
    settingRow('flash-size', 'Begriffe pro Runde', ROUND_SIZES, fl.size, String, (n) => {
      fl.size = n;
    }),
    settingRow('flash-seconds', 'Sekunden je Schritt', SECOND_CHOICES, fl.seconds, (n) => `${n} s`, (n) => {
      fl.seconds = n;
      renderPick(root); // Beschreibung oben zeigt die neue Zeit
    }),
  );

  // Nach Merker gruppiert
  const groups = new Map();
  for (const theme of themes) {
    if (!groups.has(theme.merker.id)) groups.set(theme.merker.id, []);
    groups.get(theme.merker.id).push(theme);
  }
  const list = el('div', 'flash-groups');
  for (const group of groups.values()) {
    const { merker } = group[0];
    const section = el('section', 'flash-group');
    const title = el('h3', 'flash-group-title');
    if (fl.fach === ALL) title.append(el('span', 'flash-group-fach', `${fachIcon(merker.fach)} ${fachLabel(merker.fach)}`));
    title.append(el('span', null, merker.titel + (merker.teil ? ` · ${merker.teil}` : '')));
    section.append(title);
    for (const theme of group) {
      const stats = themeStats(theme);
      const row = button(`flash-theme${stats.safe === stats.total ? ' is-safe' : ''}`, null, () => startTheme(theme));
      row.dataset.theme = theme.id;
      const info = el('span', 'flash-theme-info');
      info.append(el('span', 'flash-theme-name', theme.block.titel), progressBar(stats.safe / stats.total));
      const meta = el('span', 'flash-theme-meta');
      meta.append(
        el('span', 'flash-theme-safe', `${stats.safe}/${stats.total} sicher`),
        el('span', 'flash-theme-open', stats.open ? `${stats.open} offen` : stats.safe === stats.total ? '✓ fertig' : '✓ heute'),
      );
      row.append(info, meta);
      section.append(row);
    }
    list.append(section);
  }
  parts.push(list);
  root.replaceChildren(...parts);
}

/** Karte eines Begriffs; die Antwort ist ab der Phase nach „denken“ sichtbar. */
function buildCard(item, phase) {
  const card = el('article', 'flash-card');
  card.id = 'flash-card';
  card.dataset.phase = phase;
  const tags = el('div', 'card-tags');
  tags.append(el('span', 'tag tag-fach', fachLabel(item.merker.fach)), el('span', 'tag', item.block.titel));
  const entry = getTerm(item.key);
  const days = entry ? entry.t.length : 0;
  tags.append(el('span', 'tag tag-stage', isTermSafe(item.key) ? '✓ sicher' : days || entry ? `Tag ${days} von ${TERM_SAFE_DAYS}` : 'Neu'));
  card.append(tags);

  card.append(el('span', 'face-label', 'Begriff'), el('p', 'flash-front', item.g.begriff));

  if (phase !== 'denken') {
    const answer = el('div', 'flash-answer');
    answer.id = 'flash-answer';
    const main = el('p', 'flash-main');
    main.append(renderInline(item.g.kurz));
    answer.append(el('span', 'face-label', 'Bedeutung'), main);
    const extra = [...(item.g.kuerzel || []), ...(item.g.synonyme || [])];
    if (extra.length) answer.append(el('p', 'flash-alias', `Auch: ${extra.join(', ')}`));
    if (item.g.funktion) {
      const sub = el('p', 'flash-sub');
      sub.append(renderInline(item.g.funktion));
      answer.append(el('span', 'face-label', 'Wofür'), sub);
    }
    card.append(answer);
  }
  return card;
}

function renderRun(root) {
  const cur = fl.current;
  const { item, phase } = cur;
  const total = fl.roundKeys.length;
  const pendingKeys = new Set(fl.queue.map((i) => i.key));
  if (!(phase === 'nachlesen' && cur.rating === 'ja')) pendingKeys.add(item.key);
  const doneCount = total - pendingKeys.size;

  const top = controlBar('flash-quit', Boolean(cur.paused), toggleRunPause, `${doneCount} / ${total} erledigt`);
  const meter = progressBar(total ? doneCount / total : 0);
  meter.classList.add('flash-round-meter');

  const card = buildCard(item, phase);

  const actions = el('div', 'flash-actions');
  if (cur.paused) {
    const share = phase === 'bewerten' ? 0 : cur.elapsed / (phaseSeconds(phase) * 1000);
    actions.append(pausedBar(phase === 'denken' ? 'flash-think' : phase === 'nachlesen' ? 'flash-read' : 'flash-rate-paused', share, toggleRunPause));
    root.replaceChildren(top, meter, card, actions, keyHint('Pausiert. „▶ Weiter“, Antippen oder Leertaste setzt fort.'));
    return;
  }
  if (phase === 'denken') {
    const bar = countdownBar('flash-think');
    actions.append(bar);
    root.replaceChildren(top, meter, card, actions, keyHint(`Die Antwort erscheint nach ${fl.seconds} Sekunden von selbst. Leertaste: Pause`));
    runCountdown(bar, fl.seconds, 'Nachdenken …', reveal);
    return;
  }
  if (phase === 'bewerten') {
    const rateRow = el('div', 'flash-rate');
    const make = (rating, cls, text) => {
      const b = button(`btn ${cls}`, text, () => rate(rating));
      b.dataset.rating = rating;
      return b;
    };
    rateRow.append(make('nein', 'btn-again', '✗ Nicht'), make('halb', 'btn-secondary flash-half', '≈ Halb'), make('ja', 'btn-known', '✓ Sitzt'));
    actions.append(rateRow);
    root.replaceChildren(top, meter, card, actions, keyHint('1: Nicht · 2: Halb · 3: Sitzt · Leertaste: Pause'));
    return;
  }
  // nachlesen
  const result = el('p', `flash-result flash-result-${cur.rating}`);
  result.id = 'flash-result';
  const newDays = cur.entry ? cur.entry.t.length : 0;
  result.textContent =
    cur.rating === 'ja'
      ? newDays >= TERM_SAFE_DAYS
        ? '✓ Sitzt. Der Begriff ist jetzt sicher.'
        : `✓ Sitzt. Tag ${newDays} von ${TERM_SAFE_DAYS}.`
      : cur.rating === 'halb'
        ? '≈ Halb. Kommt in dieser Runde noch einmal.'
        : '✗ Noch nicht. Kommt gleich noch einmal.';
  const bar = countdownBar('flash-read');
  actions.append(result, bar);
  root.replaceChildren(top, meter, card, actions, keyHint(`Der nächste Begriff kommt nach ${fl.seconds} Sekunden von selbst. Leertaste: Pause`));
  runCountdown(bar, fl.seconds, 'Nachlesen …', next);
}

function keyHint(text) {
  return el('p', 'keyboard-hint flash-keys', text);
}

/** Kopfzeile im Ablauf: Beenden, Pause/Weiter, Stand. */
function controlBar(quitId, paused, onPause, countText) {
  const top = el('div', 'flash-top');
  const quit = button('btn btn-small btn-secondary', '✕ Beenden', () => quitRound());
  quit.id = quitId;
  const pause = button(`btn btn-small ${paused ? 'btn-primary' : 'btn-secondary'} flash-pause-btn`, paused ? '▶ Weiter' : '⏸ Pause', onPause);
  pause.id = 'flash-pause';
  pause.setAttribute('aria-pressed', String(paused));
  const left = el('div', 'flash-top-buttons');
  left.append(quit, pause);
  top.append(left, el('span', 'flash-count', countText));
  return top;
}

/** Angehaltene Zeitleiste; Antippen setzt fort. */
function pausedBar(id, share, onResume) {
  const bar = countdownBar(id);
  bar.classList.add('is-paused');
  bar.querySelector('.flash-lock-fill').style.width = `${Math.round(share * 100)}%`;
  bar.querySelector('.flash-lock-label').textContent = '⏸ Pause · antippen zum Fortsetzen';
  bar.addEventListener('click', onResume);
  return bar;
}

const phaseSeconds = () => fl.seconds;

/** Runde anhalten oder fortsetzen; die schon gelaufene Zeit bleibt erhalten. */
function toggleRunPause() {
  const cur = fl.current;
  if (!cur || fl.view !== 'run') return;
  const timed = cur.phase === 'denken' || cur.phase === 'nachlesen';
  if (cur.paused) {
    cur.paused = false;
    if (timed) cur.startedAt = Date.now() - cur.elapsed;
  } else {
    cur.paused = true;
    if (timed) cur.elapsed = Math.min(Date.now() - cur.startedAt, phaseSeconds(cur.phase) * 1000);
  }
  render();
}

function renderDone(root) {
  stopTimer();
  const theme = fl.theme;
  const stats = themeStats(theme);
  const box = el('div', 'empty-state flash-done');
  box.id = 'flash-done';
  const actions = el('div', 'form-actions empty-actions');
  const answered = fl.roundKeys.length;
  if (answered) {
    const first = answered - [...fl.missed].filter((k) => fl.roundKeys.includes(k)).length;
    box.append(
      el('span', 'empty-icon', '🎉'),
      el('p', 'empty-title', 'Runde geschafft!'),
      el('p', 'empty-text', `${plural(answered, 'Begriff', 'Begriffe')}, davon ${first} beim ersten Versuch richtig. „${theme.block.titel}“: ${stats.safe} von ${stats.total} sicher.`),
    );
  } else {
    box.append(
      el('span', 'empty-icon', stats.safe === stats.total ? '🏆' : '☕'),
      el('p', 'empty-title', stats.safe === stats.total ? 'Alle Begriffe sicher' : 'Für heute erledigt'),
      el('p', 'empty-text', stats.safe === stats.total ? `Alle ${stats.total} Begriffe in „${theme.block.titel}“ sind sicher.` : `Alle offenen Begriffe in „${theme.block.titel}“ waren heute schon dran. Morgen zählt der nächste Tag.`),
    );
  }
  if (stats.open) {
    const more = button('btn btn-primary', `Nächste Runde (${stats.open} offen)`, () => startTheme(theme));
    more.id = 'flash-more';
    actions.append(more);
  }
  actions.append(
    button('btn btn-secondary', '▶ Durchlauf dieses Thema', () => startAuto(theme.items, theme.block.titel)),
    button('btn btn-secondary', 'Trotzdem wiederholen', () => startTheme(theme, { repeat: true })),
    button(`btn ${stats.open ? 'btn-secondary' : 'btn-primary'}`, 'Anderes Thema', () => quitRound()),
  );
  box.append(actions);
  root.replaceChildren(box);
}

function quitRound() {
  stopTimer();
  exitImmersive();
  fl.current = null;
  fl.auto = null;
  fl.queue = [];
  fl.view = 'pick';
  render();
}

/* ------------------------------------------------------------------ */
/* Durchlauf (Bildschirmschoner)                                       */
/* ------------------------------------------------------------------ */

/** Reihenfolge: noch nicht sichere Begriffe zuerst, jeweils gemischt. */
function autoOrder(items) {
  return [...shuffle(items.filter((i) => !isTermSafe(i.key))), ...shuffle(items.filter((i) => isTermSafe(i.key)))];
}

function startAuto(items, label) {
  if (!items.length) return;
  stopTimer();
  enterImmersive();
  fl.current = null;
  fl.auto = { items: autoOrder(items), index: 0, label, phase: 'denken', startedAt: Date.now(), paused: false, elapsed: 0, round: 1 };
  fl.view = 'auto';
  render();
  window.scrollTo(0, 0);
}

function autoAdvance() {
  const a = fl.auto;
  if (!a) return;
  if (a.phase === 'denken') {
    a.phase = 'nachlesen';
  } else {
    a.phase = 'denken';
    a.index += 1;
    if (a.index >= a.items.length) {
      a.items = autoOrder(a.items);
      a.index = 0;
      a.round += 1;
    }
  }
  a.startedAt = Date.now();
  render();
}

function toggleAutoPause() {
  const a = fl.auto;
  if (!a) return;
  if (a.paused) {
    a.paused = false;
    a.startedAt = Date.now() - a.elapsed;
  } else {
    a.paused = true;
    a.elapsed = Math.min(Date.now() - a.startedAt, phaseSeconds(a.phase) * 1000);
  }
  render();
}

function renderAuto(root) {
  const a = fl.auto;
  const item = a.items[a.index];
  const top = controlBar('flash-auto-quit', a.paused, toggleAutoPause, `▶ ${a.label} · ${a.index + 1} / ${a.items.length}${a.round > 1 ? ` · Runde ${a.round}` : ''}`);
  const meter = progressBar((a.index + (a.phase === 'nachlesen' ? 0.5 : 0)) / a.items.length);
  meter.classList.add('flash-round-meter');

  const card = buildCard(item, a.phase);
  card.classList.add('flash-auto-card');
  card.addEventListener('click', toggleAutoPause);
  const actions = el('div', 'flash-actions');
  const seconds = phaseSeconds(a.phase);
  const hint = keyHint('„⏸ Pause“, Antippen oder Leertaste hält an · Läuft von selbst und zählt nicht für „sicher“.');
  if (a.paused) {
    actions.append(pausedBar('flash-auto-bar', a.elapsed / (seconds * 1000), toggleAutoPause));
    root.replaceChildren(top, meter, card, actions, hint);
    return;
  }
  const bar = countdownBar('flash-auto-bar');
  bar.addEventListener('click', toggleAutoPause);
  actions.append(bar);
  root.replaceChildren(top, meter, card, actions, hint);
  runCountdown(bar, seconds, a.phase === 'denken' ? 'Nachdenken …' : 'Nachlesen …', autoAdvance, a.startedAt);
}

/* ------------------------------------------------------------------ */
/* Vollbild und wacher Bildschirm                                      */
/* ------------------------------------------------------------------ */

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && fl.immersive) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    wakeLock = null; // nicht erlaubt oder nicht unterstützt: läuft trotzdem
  }
}

/** Das System gibt den Wake Lock beim Verlassen der Seite frei; beim Zurückkommen neu anfordern. */
function onVisibility() {
  if (fl.immersive && document.visibilityState === 'visible') requestWakeLock();
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

/** Muss aus einem Antippen heraus aufgerufen werden (Vorgabe der Browser für Vollbild). */
function enterImmersive() {
  if (fl.immersive) return;
  fl.immersive = true;
  document.body.classList.add('flash-immersive');
  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  if (request && !fullscreenElement()) {
    try {
      const result = request.call(root);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      /* iPhone: kein echtes Vollbild, die Ansicht füllt trotzdem den Bildschirm */
    }
  }
  requestWakeLock();
  document.addEventListener('visibilitychange', onVisibility);
}

function exitImmersive() {
  if (!fl.immersive) return;
  fl.immersive = false;
  document.body.classList.remove('flash-immersive');
  document.removeEventListener('visibilitychange', onVisibility);
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (fullscreenElement() && exit) {
    try {
      const result = exit.call(document);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      /* nichts zu tun */
    }
  }
}

/** Ist gerade eine Runde oder ein Durchlauf im Vollbild aktiv? */
export function isFlashImmersive() {
  return fl.immersive;
}

/* ------------------------------------------------------------------ */
/* Schnittstelle zu practice.js                                        */
/* ------------------------------------------------------------------ */

/** Zeigt den Flash (fach: Fach-Schlüssel oder „__all__“). */
export function showFlash(fach) {
  const root = $('flash-view');
  root.hidden = false;
  if (fach !== fl.fach) {
    fl.fach = fach;
    if (fl.view !== 'run' || (fl.theme && fach !== ALL && fl.theme.fach !== fach)) quitRound();
  }
  render();
}

export function hideFlash() {
  stopTimer();
  exitImmersive();
  const root = $('flash-view');
  if (root) root.hidden = true;
}

/** Nach Datenänderungen: laufende Karte nicht stören, Auswahl aktualisieren. */
export function refreshFlash() {
  const root = $('flash-view');
  if (!root || root.hidden) return;
  if (fl.view === 'auto') return;
  if (fl.view === 'run' && fl.current) {
    // Thema gelöscht oder umbenannt: Runde beenden
    if (!fl.theme.mix && !collectThemes().some((t) => t.id === fl.theme.id)) quitRound();
    return;
  }
  render();
}

/** Tastatur: 1–3 bewerten, Leertaste oder P pausiert (Aufdecken und Weiter laufen von selbst). */
export function handleFlashKey(event) {
  const key = event.key;
  if (key === 'Escape' && fl.immersive) {
    quitRound();
    return true;
  }
  if (fl.view === 'auto') {
    if (key === ' ' || key === 'Enter' || key === 'p' || key === 'P') {
      toggleAutoPause();
      return true;
    }
    return false;
  }
  const cur = fl.current;
  if (fl.view !== 'run' || !cur) return false;
  const onControl = event.target instanceof HTMLElement && event.target.closest('button, a, select') !== null;
  if ((key === ' ' || key === 'p' || key === 'P') && !onControl) {
    toggleRunPause();
    return true;
  }
  if (cur.paused) return false;
  if (cur.phase === 'bewerten' && ['1', '2', '3'].includes(key)) {
    rate({ 1: 'nein', 2: 'halb', 3: 'ja' }[key]);
    return true;
  }
  return false;
}

export function initFlash() {
  loadPrefs();
}
