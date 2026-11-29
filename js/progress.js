/**
 * progress.js
 *
 * Lernstand nach dem Leitner-System, getrennt von den Karten und pro Person:
 * lernstand/<name>.json. Wer lernt, ist der in den Einstellungen eingetragene
 * Name („Name (wer lernt)“), sonst der GitHub-Name des Tokens.
 * Karten, Wissen und Lücken bleiben gemeinsam.
 *
 *  - Jede Karte liegt in Stufe 1 bis 5. Richtig: eine Stufe weiter, Pause 1, 2, 4, 8, 16 Tage.
 *    Falsch: zurück in Stufe 1, morgen wieder fällig.
 *  - Mehrere Geräte: pro Karte gilt der neueste Stand (Zeitstempel), nichts wird überschrieben.
 *  - Tagesstatistik pro Gerät, damit sich parallele Zähler nicht gegenseitig überschreiben.
 *  - Glossar-Flash: Begriffs-Fortschritt in einer eigenen Datei lernstand/<name>-begriffe.json,
 *    damit ältere App-Stände ihn beim Speichern des Karten-Lernstands nicht verlieren.
 */

import { SyncError, hasValidSettings, settingsTarget, dataDir, getTextFile, putTextFile, fetchLogin } from './github-sync.js';
import { showToast } from './ui.js';

const CACHE_KEY = 'lernkartei.lernstand';
const DEVICE_KEY = 'lernkartei.geraet';
const LOGIN_KEY = 'lernkartei.anmeldung';
const SAVE_DELAY_MS = 3000;
export const MAX_BOX = 5;
/** Pause in Tagen je Stufe (Index = Stufe). */
export const BOX_DAYS = [0, 1, 2, 4, 8, 16];
/** Glossar-Flash: an so vielen verschiedenen Tagen mit „Sitzt“ bewertet gilt ein Begriff als sicher. */
export const TERM_SAFE_DAYS = 3;
const TERM_KEEP_DAYS = 6;

const ps = {
  entries: new Map(), // Karten-ID → { b: Stufe, f: fällig (JJJJ-MM-TT), z: zuletzt (ISO), r: richtig, w: falsch }
  login: null, // GitHub-Name der Person, die gerade lernt
  days: {}, // Datum → Geräte-ID → { neu, richtig, falsch }
  sha: null,
  remoteExists: false,
  loaded: false,
  pending: new Set(),
  pendingDays: false,
  terms: new Map(), // Begriffs-Schlüssel → { t: Tage mit „Sitzt“ (JJJJ-MM-TT), z: zuletzt (ISO), r: sitzt, h: halb, w: nicht }
  pendingTerms: new Set(),
  timer: null,
  queue: Promise.resolve(),
  getSettings: () => ({}),
  onChange: () => {},
  failNotified: false,
  revision: 0, // steigt bei jedem Laden von GitHub
};

/* ------------------------------------------------------------------ */
/* Wer lernt?                                                          */
/* ------------------------------------------------------------------ */

const tokenTail = (settings) => String(settings.token || '').slice(-8);

/** Zuletzt ermittelter Name für diesen Token (damit es auch offline funktioniert). */
function cachedLogin(settings) {
  try {
    const saved = JSON.parse(localStorage.getItem(LOGIN_KEY) || 'null');
    return saved && saved.tail === tokenTail(settings) ? saved.login : null;
  } catch {
    return null;
  }
}

/** Ermittelt die lernende Person über den Token; offline gilt der zuletzt bekannte Name. */
async function ensureLogin(settings) {
  try {
    const login = await fetchLogin(settings);
    try {
      localStorage.setItem(LOGIN_KEY, JSON.stringify({ tail: tokenTail(settings), login }));
    } catch {
      /* nur Komfort */
    }
    return login;
  } catch (err) {
    const cached = cachedLogin(settings);
    if (cached) return cached;
    throw err;
  }
}

/** Dateiname aus dem Namen: Kleinbuchstaben, Umlaute ausgeschrieben, z. B. „Jürgen Müller“ → juergen-mueller. */
function slugName(name) {
  return String(name)
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unbenannt';
}

/** Dateiname des aktuellen Lernstands ohne Endung (oder null, solange unbekannt). */
export function learnerFileName() {
  return ps.login ? slugName(ps.login) : null;
}

/** Name der Person, deren Lernstand gerade gilt (oder null, solange unbekannt). */
export function currentLearner() {
  return ps.login;
}

/** Ist die lernende Person auch Besitzer des Daten-Repositorys? */
function isOwner(settings) {
  return Boolean(ps.login) && ps.login.toLowerCase() === String(settings.user).toLowerCase();
}

/** Zähler, der sich ändert, sobald ein neuer Stand von GitHub geladen wurde. */
export function progressRevision() {
  return ps.revision;
}

/* ------------------------------------------------------------------ */
/* Datum                                                               */
/* ------------------------------------------------------------------ */

/** Heutiges Datum in Ortszeit als JJJJ-MM-TT. */
export function today() {
  return dateString(new Date());
}

function dateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dateString(new Date(y, m - 1, d + n));
}

function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'geraet';
  }
}

/* ------------------------------------------------------------------ */
/* Zusammenführen und lokaler Speicher                                 */
/* ------------------------------------------------------------------ */

function normEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const b = Math.min(MAX_BOX, Math.max(1, Number(raw.b) || 1));
  return {
    b,
    f: /^\d{4}-\d{2}-\d{2}$/.test(raw.f) ? raw.f : today(),
    z: raw.z ? String(raw.z) : '',
    r: Number(raw.r) || 0,
    w: Number(raw.w) || 0,
  };
}

/** Übernimmt fremde Einträge, wenn sie neuer sind als die eigenen. */
function mergeEntries(karten) {
  for (const [id, raw] of Object.entries(karten || {})) {
    const remote = normEntry(raw);
    if (!remote) continue;
    const local = ps.entries.get(id);
    if (!local || remote.z > local.z) ps.entries.set(id, remote);
  }
}

/** Tageszähler: pro Datum und Gerät gilt jeweils der höhere Wert. */
function mergeDays(tage) {
  for (const [day, devices] of Object.entries(tage || {})) {
    const target = (ps.days[day] = ps.days[day] || {});
    for (const [device, counts] of Object.entries(devices || {})) {
      const mine = (target[device] = target[device] || { neu: 0, richtig: 0, falsch: 0 });
      for (const key of ['neu', 'richtig', 'falsch']) mine[key] = Math.max(mine[key] || 0, Number(counts[key]) || 0);
    }
  }
}

function normTerm(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const days = (Array.isArray(raw.t) ? raw.t : []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return {
    t: [...new Set(days)].sort().slice(-TERM_KEEP_DAYS),
    z: raw.z ? String(raw.z) : '',
    r: Number(raw.r) || 0,
    h: Number(raw.h) || 0,
    w: Number(raw.w) || 0,
  };
}

/** Begriffe: pro Begriff gilt der neueste Stand (wie bei den Karten). */
function mergeTerms(begriffe) {
  for (const [key, raw] of Object.entries(begriffe || {})) {
    const remote = normTerm(raw);
    if (!remote) continue;
    const local = ps.terms.get(key);
    if (!local || remote.z > local.z) ps.terms.set(key, remote);
  }
}

function serializeTerms() {
  return { version: 1, begriffe: Object.fromEntries(ps.terms) };
}

function serialize() {
  // Ältere Tage als 60 Tage werden nicht mehr gebraucht
  const cutoff = addDays(today(), -60);
  const tage = Object.fromEntries(Object.entries(ps.days).filter(([day]) => day >= cutoff));
  return { version: 1, karten: Object.fromEntries(ps.entries), tage };
}

function cacheTarget(settings) {
  return `${settingsTarget(settings)}|${ps.login ? slugName(ps.login) : ''}`;
}

function persist() {
  const settings = ps.getSettings();
  if (!hasValidSettings(settings) || !ps.login) return;
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        target: cacheTarget(settings),
        ...serialize(),
        sha: ps.sha,
        remoteExists: ps.remoteExists,
        pending: [...ps.pending],
        pendingDays: ps.pendingDays,
        begriffe: Object.fromEntries(ps.terms),
        pendingTerms: [...ps.pendingTerms],
      }),
    );
  } catch {
    /* Speicher voll: Stand bleibt für diese Sitzung erhalten */
  }
}

/** Stellt den Stand dieses Geräts wieder her (auch offline). */
export function restoreProgress() {
  ps.entries = new Map();
  ps.days = {};
  ps.sha = null;
  ps.remoteExists = false;
  ps.loaded = false;
  ps.pending = new Set();
  ps.pendingDays = false;
  ps.terms = new Map();
  ps.pendingTerms = new Set();
  const settings = ps.getSettings();
  ps.login = hasValidSettings(settings) ? settings.learner || cachedLogin(settings) : null;
  if (!hasValidSettings(settings) || !ps.login) return;
  mergeCache(settings);
}

/** Legt den gespeicherten Stand dieser Person auf dem Gerät über den aktuellen. */
function mergeCache(settings) {
  try {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!cache || cache.target !== cacheTarget(settings)) return;
    mergeEntries(cache.karten);
    mergeDays(cache.tage);
    ps.sha = cache.sha || ps.sha;
    ps.remoteExists = ps.remoteExists || Boolean(cache.remoteExists);
    for (const id of Array.isArray(cache.pending) ? cache.pending : []) ps.pending.add(id);
    ps.pendingDays = ps.pendingDays || Boolean(cache.pendingDays);
    mergeTerms(cache.begriffe);
    for (const key of Array.isArray(cache.pendingTerms) ? cache.pendingTerms : []) ps.pendingTerms.add(key);
  } catch {
    /* defekter Zwischenspeicher: neu laden */
  }
}

/* ------------------------------------------------------------------ */
/* Laden und Speichern                                                 */
/* ------------------------------------------------------------------ */

/** Lernstand der lernenden Person, z. B. lernstand/salty88.json. */
function filePath(settings) {
  return `${dataDir(settings)}lernstand/${slugName(ps.login)}.json`;
}

/** Begriffs-Fortschritt des Glossar-Flash, z. B. lernstand/salty88-begriffe.json. */
function termPath(settings) {
  return `${dataDir(settings)}lernstand/${slugName(ps.login)}-begriffe.json`;
}

function parseTerms(text) {
  if (!text || !text.trim()) return {};
  try {
    return JSON.parse(text).begriffe || {};
  } catch {
    throw new SyncError('invalid', 'Die Datei mit dem Begriffs-Lernstand enthält kein gültiges JSON.');
  }
}

/** Gemeinsame Datei der ersten Version (vor der Trennung nach Personen). */
function legacyPath(settings) {
  return `${dataDir(settings)}lernstand.json`;
}

function runExclusive(task) {
  const run = ps.queue.then(task, task);
  ps.queue = run.catch(() => {});
  return run;
}

function parseRemote(text) {
  if (!text || !text.trim()) return { karten: {}, tage: {} };
  try {
    const data = JSON.parse(text);
    return { karten: data.karten || {}, tage: data.tage || {} };
  } catch {
    throw new SyncError('invalid', 'Die Datei lernstand.json enthält kein gültiges JSON.');
  }
}

/** Lädt den Lernstand von GitHub und führt ihn mit dem lokalen zusammen. */
export function loadProgress() {
  return runExclusive(async () => {
    const settings = ps.getSettings();
    if (!hasValidSettings(settings)) return false;
    try {
      // Eingetragener Name hat Vorrang; sonst der GitHub-Name des Tokens
      const login = settings.learner || (await ensureLogin(settings));
      if (ps.login && login !== ps.login) {
        // Anderer Token, andere Person: deren eigenen Stand verwenden
        restoreProgress();
      }
      if (!ps.login) {
        // Erster Start: bereits gegebene Antworten behalten und mit dem Gerätestand zusammenführen
        ps.login = login;
        mergeCache(settings);
      }
      const { text, sha } = await getTextFile(settings, filePath(settings));
      const remote = parseRemote(text);
      mergeEntries(remote.karten);
      mergeDays(remote.tage);
      ps.sha = sha;
      ps.remoteExists = text !== null;
      mergeTerms(parseTerms((await getTextFile(settings, termPath(settings))).text));
      // Erste Version hatte einen gemeinsamen Lernstand: der gehört dem Repository-Besitzer
      if (text === null && isOwner(settings)) {
        const legacy = await getTextFile(settings, legacyPath(settings));
        if (legacy.text !== null) {
          const old = parseRemote(legacy.text);
          mergeEntries(old.karten);
          mergeDays(old.tage);
          ps.pending = new Set(ps.entries.keys());
          ps.pendingDays = true;
          ps.remoteExists = true; // keine zusätzliche Übernahme aus cards.json
        }
      }
      ps.loaded = true;
      ps.revision += 1;
      persist();
      ps.onChange();
      if (hasPending()) scheduleSave();
      return true;
    } catch (err) {
      if (!(err instanceof SyncError) || err.code !== 'network') showToast(`Lernstand nicht geladen: ${err.message}`, 'error');
      return false;
    }
  });
}

export function scheduleSave(delay = SAVE_DELAY_MS) {
  clearTimeout(ps.timer);
  ps.timer = setTimeout(() => saveProgress(), delay);
}

/** Speichert sofort (z. B. beim Verlassen der App). */
export function flushProgress() {
  if (hasPending()) {
    clearTimeout(ps.timer);
    saveProgress();
  }
}

function hasPending() {
  return Boolean(ps.pending.size || ps.pendingDays || ps.pendingTerms.size);
}

/**
 * Eine Datei konfliktsicher schreiben: aktuellen Stand holen, mit dem eigenen
 * zusammenführen (merge liefert den neuen Inhalt), dann schreiben. War ein
 * anderes Gerät schneller, einmal wiederholen.
 */
async function putMerged(settings, path, merge, message) {
  for (let attempt = 0; ; attempt++) {
    try {
      const { text, sha } = await getTextFile(settings, path);
      return await putTextFile(settings, path, `${JSON.stringify(merge(text))}\n`, sha, message);
    } catch (err) {
      if (err instanceof SyncError && err.code === 'conflict' && attempt === 0) continue;
      throw err;
    }
  }
}

/** Speichert Karten-Lernstand und Begriffs-Lernstand, jeweils nur bei Änderungen. */
function saveProgress() {
  return runExclusive(async () => {
    const settings = ps.getSettings();
    if (!hasValidSettings(settings) || !ps.login || !hasPending()) return;
    try {
      if (ps.pending.size || ps.pendingDays) {
        const saving = new Set(ps.pending);
        ps.sha = await putMerged(
          settings,
          filePath(settings),
          (text) => {
            const remote = parseRemote(text);
            mergeEntries(remote.karten);
            mergeDays(remote.tage);
            return serialize();
          },
          `Lernstand ${ps.login}: ${saving.size} ${saving.size === 1 ? 'Bewertung' : 'Bewertungen'}`,
        );
        ps.remoteExists = true;
        for (const id of saving) ps.pending.delete(id);
        ps.pendingDays = false;
      }
      if (ps.pendingTerms.size) {
        const saving = new Set(ps.pendingTerms);
        await putMerged(
          settings,
          termPath(settings),
          (text) => {
            mergeTerms(parseTerms(text));
            return serializeTerms();
          },
          `Begriffe ${ps.login}: ${saving.size} ${saving.size === 1 ? 'Bewertung' : 'Bewertungen'}`,
        );
        for (const key of saving) ps.pendingTerms.delete(key);
      }
      ps.loaded = true;
      ps.failNotified = false;
      persist();
      ps.onChange();
    } catch (err) {
      persist();
      // Nur einmal melden; der Stand bleibt lokal und wird beim nächsten Mal mitgespeichert
      if (!ps.failNotified) {
        ps.failNotified = true;
        const reason = err instanceof SyncError && err.code === 'network' ? 'keine Verbindung' : err.message;
        showToast(`Lernstand noch nicht gespeichert (${reason}). Er bleibt auf dem Gerät und wird nachgeholt.`, 'error');
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Lesen und Bewerten                                                  */
/* ------------------------------------------------------------------ */

export function initProgress({ getSettings, onChange }) {
  ps.getSettings = getSettings;
  ps.onChange = onChange;
  restoreProgress();
}

export function getEntry(id) {
  return ps.entries.get(id) || null;
}

export function isDue(id, day = today()) {
  const entry = ps.entries.get(id);
  return Boolean(entry && entry.f <= day);
}

/** Neu, Lernen (Stufe 1 bis 2) oder Gelernt (ab Stufe 3). */
export function statusOf(id) {
  const entry = ps.entries.get(id);
  if (!entry) return 'neu';
  return entry.b >= 3 ? 'gelernt' : 'lernen';
}

/**
 * Speichert eine Antwort.
 * Richtig und fällig (oder neu): eine Stufe weiter. Richtig, aber noch nicht fällig
 * (freies Üben): Stufe bleibt. Falsch: Stufe 1, morgen wieder fällig.
 */
export function record(id, correct) {
  const day = today();
  const before = ps.entries.get(id);
  const entry = before ? { ...before } : { b: 0, f: day, z: '', r: 0, w: 0 };
  if (correct) {
    if (!before || before.f <= day) entry.b = Math.min(MAX_BOX, entry.b + 1);
    entry.f = !before || before.f <= day ? addDays(day, BOX_DAYS[entry.b]) : before.f;
    entry.r += 1;
  } else {
    entry.b = 1;
    entry.f = addDays(day, BOX_DAYS[1]);
    entry.w += 1;
  }
  entry.z = new Date().toISOString();
  ps.entries.set(id, entry);

  const devices = (ps.days[day] = ps.days[day] || {});
  const counts = (devices[deviceId()] = devices[deviceId()] || { neu: 0, richtig: 0, falsch: 0 });
  if (!before) counts.neu += 1;
  counts[correct ? 'richtig' : 'falsch'] += 1;

  ps.pending.add(id);
  ps.pendingDays = true;
  persist();
  scheduleSave();
  return entry;
}

/** Zähler eines Tages über alle Geräte. */
export function dayStats(day = today()) {
  const sum = { neu: 0, richtig: 0, falsch: 0 };
  for (const counts of Object.values(ps.days[day] || {})) {
    for (const key of Object.keys(sum)) sum[key] += Number(counts[key]) || 0;
  }
  return sum;
}

/** Wie viele der Karten-IDs sind an einem Tag fällig? */
export function countDue(ids, day) {
  let n = 0;
  for (const id of ids) {
    const entry = ps.entries.get(id);
    if (entry && entry.f <= day) n += 1;
  }
  return n;
}

/** Nächstes Fälligkeitsdatum nach heute (für „Heute ist nichts fällig“). */
export function nextDueDate(ids) {
  let next = null;
  const day = today();
  for (const id of ids) {
    const entry = ps.entries.get(id);
    if (entry && entry.f > day && (!next || entry.f < next)) next = entry.f;
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Glossar-Flash: Begriffe                                             */
/* ------------------------------------------------------------------ */

export function getTerm(key) {
  return ps.terms.get(key) || null;
}

/** Sicher: an TERM_SAFE_DAYS verschiedenen Tagen mit „Sitzt“ bewertet. */
export function isTermSafe(key) {
  const entry = ps.terms.get(key);
  return Boolean(entry && entry.t.length >= TERM_SAFE_DAYS);
}

/** Heute schon einmal mit „Sitzt“ bewertet? */
export function termKnownToday(key) {
  const entry = ps.terms.get(key);
  return Boolean(entry && entry.t.includes(today()));
}

/**
 * Speichert eine Begriffs-Bewertung.
 * „ja“: heutiger Tag zählt (einmal pro Tag). „halb“: nur gezählt.
 * „nein“: der zuletzt gezählte Tag fällt weg, der Begriff rückt eine Stufe zurück.
 */
export function recordTerm(key, rating) {
  const before = ps.terms.get(key);
  const entry = before ? { ...before, t: before.t.slice() } : { t: [], z: '', r: 0, h: 0, w: 0 };
  const day = today();
  if (rating === 'ja') {
    if (!entry.t.includes(day)) entry.t = [...entry.t, day].sort().slice(-TERM_KEEP_DAYS);
    entry.r += 1;
  } else if (rating === 'halb') {
    entry.h += 1;
  } else {
    entry.t = entry.t.slice(0, -1);
    entry.w += 1;
  }
  entry.z = new Date().toISOString();
  ps.terms.set(key, entry);
  ps.pendingTerms.add(key);
  persist();
  scheduleSave();
  return entry;
}

/**
 * Einmalige Übernahme der bisherigen Bewertungen aus cards.json, solange es
 * noch keinen Lernstand gibt: „gelernt“ → Stufe 2, „lernen“ → Stufe 1.
 * Nur für den Repository-Besitzer, denn die Bewertungen in cards.json stammen von ihm.
 * Gelernte Karten werden über drei Tage verteilt fällig, damit kein Berg entsteht.
 */
export function migrateFromCards(cards) {
  if (!ps.loaded || ps.remoteExists || ps.entries.size || !isOwner(ps.getSettings())) return 0;
  const day = today();
  let n = 0;
  cards.forEach((card, i) => {
    if (card.status !== 'gelernt' && card.status !== 'lernen') return;
    const gelernt = card.status === 'gelernt';
    ps.entries.set(card.id, {
      b: gelernt ? 2 : 1,
      f: gelernt ? addDays(day, 1 + (i % 3)) : day,
      z: card.letzteUebung || new Date().toISOString(),
      r: gelernt ? Math.max(1, card.wiederholungen || 1) : 0,
      w: gelernt ? 0 : 1,
    });
    ps.pending.add(card.id);
    n += 1;
  });
  if (n) {
    ps.revision += 1; // „Heute fällig“ neu aufbauen, damit übernommene Karten dabei sind
    persist();
    scheduleSave(500);
  }
  return n;
}

export function clearProgressCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* nichts zu tun */
  }
}
