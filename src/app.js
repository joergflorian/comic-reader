// Bibliothek, Import und Zusammenspiel mit dem Reader.
//
// Dateien werden NICHT kopiert. Pro Sitzung hält die App nur das File-Objekt (handles); dauerhaft gespeichert
// werden Metadaten, Cover und Lesefortschritt. Nach einem Neustart wählt man die Datei erneut (Safari darf sich
// iCloud-Dateien nicht dauerhaft merken), die Zuordnung läuft über "Dateiname|Größe".

import { openComic, UnsupportedComicError } from './archive.js';
import { allComics, putComic, deleteComic, fileKey, requestPersistence } from './db.js';
import { Reader, pageThumb } from './reader.js';
import { historyGroups, whenText, pageStrip } from './history.js';
import { matchRenames } from './rename.js';
import { VERSION_TEXT } from './version.js';
import { dlog, now, ms, getLog, logStats, clearLog, debugOn, sessionId } from './debug.js';
import { seriesOf, seriesKey, analyzeSeries, volumeNumber } from './series.js';
import { el, backCloses } from './dom.js';
import { APPLE, ANDROID, CAN_REMEMBER } from './platform.js';
import { savedFolder, saveFolder, folderAccess, folderFiles, folderWritable, removeFile } from './folder.js';
import { icon } from './icons.js';
import { BACKUP_NAME, BACKUP_RE, buildBackup, fingerprint, parseBackup, mergeBackup } from './backup.js';

const BUILD = VERSION_TEXT;                       // Version steht in src/version.js (geschrieben von tools/release.mjs)
const $ = sel => document.querySelector(sel);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

let updateAvailable = false;     // neue App-Version ist geladen, wartet aber auf den Tipp (sonst gingen die verbundenen Dateien verloren)
let dbWarned = false;
/** Schreibfehler der Datenbank: ins Protokoll, einmal pro Sitzung sichtbar melden (sonst geht Lesestand unbemerkt verloren). */
function dbFail(err) {
  dlog(`Speichern fehlgeschlagen: ${(err && err.name) || ''} ${(err && err.message) || err}`, 'error');
  if (!dbWarned) { dbWarned = true; toast('Speichern ist fehlgeschlagen. Lesestand und Änderungen gehen evtl. verloren (Speicher voll?).', { error: true }); }
}

const handles = new Map();     // key -> File (nur diese Sitzung)
let comics = [];               // Datensätze aus der DB
let pendingKey = null;         // Comic, für den gerade die Datei gewählt wird
let resumeKey = null;          // nach einem Update: Comic, das nach dem Verbinden wieder aufgehen soll
let saveTimer = null;
let pickStart = 0;             // nur für die Zeitmessung im Debug-Log
let active = null;             // Datensatz des geöffneten Comics
let libScroll = 0;             // Scrollposition der Bibliothek, solange gelesen wird

const COMIC_RE = /\.(cbz|cbr|zip|rar|pdf)$/i;
const FOLDER_PICK = 'webkitdirectory' in HTMLInputElement.prototype;   // Safari ab iOS 18.4
const collapsed = new Set(JSON.parse(localStorage.getItem('cr.collapsed') || '[]'));
const selected = new Set();
const SIZES = { xs: 72, s: 96, m: 122, l: 170 };          // Mindestbreite eines Covers je Stufe (bestimmt die Spaltenzahl)
const PHONE_SIZES = { xs: 58, s: 76, m: 100, l: 150 };     // Handy: 5, 4, 3 und 2 Spalten
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

const state = {
  sort: localStorage.getItem('cr.sort') || 'recent',
  group: localStorage.getItem('cr.group') || 'series',
  filter: localStorage.getItem('cr.filter') || 'all',
  size: localStorage.getItem('cr.size') || 'm',
  readMode: localStorage.getItem('cr.readMode') || (localStorage.getItem('cr.hideRead') === '1' ? 'hide' : 'dim'),   // gelesene: show | dim | hide
  view: localStorage.getItem('cr.view') || 'grid',          // grid | list
  query: '',
  select: false,
};

// ---------------------------------------------------------------- Hilfsfunktionen
let toastTimer = null;
function toast(text, { error = false, sticky = false, action = null } = {}) {
  const t = $('#toast');
  t.replaceChildren(el('span', {}, text));
  if (action) t.append(el('button', { class: 'btn', type: 'button', onclick: () => { t.hidden = true; action.run(); } }, icon(action.icon), action.label));
  t.classList.toggle('error', error);
  t.hidden = false;
  t.onclick = sticky && action ? e => { if (!e.target.closest('button')) t.hidden = true; } : null;   // bleibt, bis man sie antippt
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { t.hidden = true; }, action ? 8000 : error ? 6000 : 2500);
}
const hideToast = () => { $('#toast').hidden = true; };

const titleFromName = name => name.replace(/\.(cbz|cbr|zip|rar|pdf)$/i, '').replace(/_/g, ' ').trim();
const metaTitle = m => m && (m.title || (m.series ? m.series + (m.number != null ? ' #' + m.number : '') : null));
const formatLabel = f => ({ cbz: 'CBZ', cbr: 'CBR', pdf: 'PDF' }[f] || f.toUpperCase());
const comicsN = n => `${n} ${n === 1 ? 'Comic' : 'Comics'}`;
const isRead = c => c.lastRead > 0 && c.page >= c.pages - 1;
// Kurztitel für kleine Flächen: ohne Klammerzusätze wie "(2026) (digital) (Empire)"
const shortTitle = t => t.replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim() || t;
const seriesName = c => c.seriesManual || c.series || seriesOf(c.name);      // von Hand zugewiesen > ComicInfo > aus dem Dateinamen

// Intelligente Gruppierung: Schreibvarianten und sichere Zusätze werden automatisch zusammengelegt, weitere Fälle als Vorschlag angeboten
const DISMISSED_KEY = 'cr.dismissedMerges';
let seriesInfo = { alias: new Map(), canon: k => k, suggestions: [] };
function rebuildSeries() {
  const by = new Map();
  for (const c of comics) {
    const name = seriesName(c), k = seriesKey(name);
    if (!by.has(k)) by.set(k, { key: k, spellings: new Map(), count: 0, pinned: false });
    const e = by.get(k);
    e.count++; e.pinned = e.pinned || !!c.seriesManual;
    e.spellings.set(name, (e.spellings.get(name) || 0) + 1);
  }
  const entries = [...by.values()].map(e => ({ key: e.key, count: e.count, pinned: e.pinned, name: [...e.spellings].sort((a, b) => (b[1] - a[1]) || collator.compare(a[0], b[0]))[0][0] }));
  seriesInfo = analyzeSeries(entries);
  seriesInfo.entries = entries.filter(e => !seriesInfo.alias.has(e.key));
  let dismissed = []; try { dismissed = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]'); } catch { /* ignorieren */ }
  seriesInfo.suggestions = seriesInfo.suggestions.filter(s => !dismissed.includes(s.id));
}
const groupKey = name => {
  let k = seriesKey(name);
  for (let i = 0; i < 5 && seriesInfo.alias.has(k); i++) k = seriesInfo.alias.get(k);     // Alias-Ketten bis zum Ende auflösen
  return k;
};
const sameSeries = (a, b) => groupKey(seriesName(a)) === groupKey(seriesName(b));
// Reihenfolge in einer Serie: erst Unterserie (bei zusammengeführten Titeln, z. B. "Inferno" vor/nach "Dark Descent"), dann Bandnummer, dann Name
const subSeries = c => seriesKey(c.series || seriesOf(c.name));
const volOf = c => c.number != null ? c.number : volumeNumber(c.name);
const compareVolumes = (a, b) => {
  const sa = subSeries(a), sb = subSeries(b);
  if (sa !== sb) return collator.compare(sa, sb);
  const na = volOf(a), nb = volOf(b);
  if ((na != null) !== (nb != null)) return na != null ? -1 : 1;                  // mit Nummer vor ohne Nummer (sonst ist die Reihenfolge nicht eindeutig)
  return ((na != null && nb != null) ? na - nb : 0) || collator.compare(a.name, b.name);
};

async function makeCover(blob) {
  const W = 360, MAX_H = 540;
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      bitmap = img;
    } finally { URL.revokeObjectURL(url); }
  }
  const w = bitmap.width || bitmap.naturalWidth, h = bitmap.height || bitmap.naturalHeight;
  const scale = Math.min(W / w, MAX_H / h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap.close) bitmap.close();
  return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Cover fehlgeschlagen')), 'image/jpeg', 0.82));
}

// Covers liegen als Data-URL (Text) in der Datenbank. Gespeicherte Blobs und Blob-URLs sind auf iOS anfällig:
// sie können beim Laden als kaputtes Bild enden. Text ist immer lesbar.
function toDataUrl(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error || new Error('Cover nicht lesbar'));
    r.readAsDataURL(blob);
  });
}
async function makeCoverData(pageBlob) { return toDataUrl(await makeCover(pageBlob)); }
async function decodes(url) {
  try { const img = new Image(); img.src = url; await img.decode(); return img.naturalWidth > 0; } catch { return false; }
}

/** Alte Blob-Covers einmalig umwandeln und prüfen. Nicht lesbare werden beim nächsten Verbinden neu erzeugt. */
async function migrateCovers() {
  let fixed = 0, lost = 0;
  for (const rec of comics) {
    if (rec.coverData || !('cover' in rec)) continue;
    let url = null;
    try { if (rec.cover) { url = await toDataUrl(rec.cover); if (!(await decodes(url))) url = null; } } catch { url = null; }
    rec.coverData = url;
    delete rec.cover;
    await putComic(rec).catch(dbFail);
    url ? fixed++ : lost++;
  }
  if (fixed || lost) dlog(`Covers umgestellt: ${fixed} ok, ${lost} neu zu erzeugen`);
}

// ---------------------------------------------------------------- Dialoge (Tablet: Fenster in der Mitte, Handy: von unten)
// Solange ein Fenster oder Menü offen ist, ist der Hintergrund gesperrt (inert: auch für VoiceOver und Tab).
// Der Fokus geht ins Fenster und beim Schließen zurück zum Auslöser.
let opener = null;
let releaseModal = () => {}, releaseSelect = null;
function setModal(box) {
  releaseModal();
  releaseModal = box ? backCloses(() => { closeLpop(); closeSheet(); }) : () => {};
  const from = document.activeElement;
  $('#library').inert = !!box;
  if (box) {
    if (!opener && from !== document.body) opener = from;
    box.setAttribute('tabindex', '-1');
    box.focus({ preventScroll: true });
  } else if (opener) {
    if (opener.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }
}

const TALL_SHEETS = new Set(['Hilfe', 'Protokoll', 'Gruppen aufräumen']);   // nutzen fast die ganze Höhe
const CANCEL_SHEETS = new Set(['Serie ändern', 'Datei löschen']);                            // mit Eingabe oder Rückfrage: Schließen verwirft sie
function openSheet(title, ...nodes) {
  const sh = $('#libSheet');
  sh.classList.toggle('tall', TALL_SHEETS.has(title));
  const body = sh.querySelector('.sheet-body');
  body.replaceChildren(
    el('div', { class: 'sheet-head' }, el('h2', {}, title), el('button', { class: 'btn', type: 'button', onclick: closeSheet }, CANCEL_SHEETS.has(title) || title.endsWith(' entfernen?') ? 'Abbrechen' : 'Fertig')),
    ...nodes.filter(Boolean));
  body.setAttribute('role', 'dialog');
  body.setAttribute('aria-modal', 'true');
  body.setAttribute('aria-label', title);
  sh.hidden = false;
  setModal(body);
}
function closeSheet() {
  if ($('#libSheet').hidden) return;
  $('#libSheet').hidden = true;
  setModal(null);
}
$('#libSheet').addEventListener('click', e => { if (e.target === e.currentTarget) closeSheet(); });
// preventDefault: sonst schlösse dieselbe Taste über den CloseWatcher auch das darunter (die Auswahl)
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#libSheet').hidden) { e.preventDefault(); closeSheet(); } });

const choice = (title, desc, onclick, cls = '') =>
  el('button', { class: 'choice ' + cls, type: 'button', onclick }, el('strong', {}, title), desc ? el('span', { class: 'muted' }, desc) : null);

function segRow(label, value, options, onPick) {
  const group = el('div', { class: 'seg', role: 'group', 'aria-label': label });
  for (const [v, t] of options) group.append(el('button', { class: 'seg-btn', type: 'button', 'aria-pressed': String(value === v), onclick: () => onPick(v) }, t));
  return el('div', { class: 'row' }, el('div', { class: 'label' }, label), group);
}

// ---------------------------------------------------------------- Bibliothek anzeigen
const FILTERS = [
  ['all', 'Alle', () => true],
  ['new', 'Neu', c => c.isNew && !c.lastRead],       // erscheint nur, solange es Neues gibt
  ['unread', 'Ungelesen', c => !c.lastRead],
  ['progress', 'Angefangen', c => c.lastRead > 0 && !isRead(c)],
  ['read', 'Gelesen', c => isRead(c)],
];

function visibleComics() {
  const q = state.query.trim().toLowerCase();
  const pass = (FILTERS.find(f => f[0] === state.filter) || FILTERS[0])[2];
  const list = comics.filter(c => pass(c) && (!q || c.title.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || seriesName(c).toLowerCase().includes(q) || (c.folder || '').toLowerCase().includes(q)));
  const by = {
    recent: (a, b) => (b.lastRead - a.lastRead) || (b.added - a.added),
    added: (a, b) => b.added - a.added,
    name: (a, b) => collator.compare(a.title, b.title),
  }[state.sort];
  return list.sort(by);
}

async function setRead(list, read) {
  const t = Date.now();
  for (const c of list) {
    delete c.isNew;
    if (read) {
      if (!c.lastRead) c.marked = true;                // nie im Reader geöffnet: nur abgehakt
      c.page = Math.max(0, c.pages - 1); c.lastRead = c.lastRead || t;
    } else { c.page = 0; c.lastRead = 0; delete c.marked; }
  }
  await Promise.all(list.map(c => putComic(c).catch(dbFail)));
  render();
}

/** Markieren aus dem Menü eines Comics: die Seite, bei der man war, lässt sich zurückholen. */
async function setReadUndoable(list, read, text) {
  const before = list.map(c => [c, { page: c.page, lastRead: c.lastRead, isNew: c.isNew, marked: c.marked }]);
  await setRead(list, read);
  toast(text, { action: { icon: 'undo-2', label: 'Rückgängig', run: async () => {
    const back = before.filter(([c]) => comics.includes(c));           // inzwischen Entfernte nicht wieder anlegen
    for (const [c, state] of back) { Object.assign(c, state); if (!state.isNew) delete c.isNew; if (!state.marked) delete c.marked; }
    await Promise.all(back.map(([c]) => putComic(c).catch(dbFail)));
    render();
  } } });
}

// Gruppierungsarten: liefert für ein Comic den Gruppennamen; "order" sortiert die Gruppen, "inner" die Comics darin
const NO_FOLDER = 'Ohne Ordner', SINGLES = 'Einzelbände';
const STATUS_ORDER = ['Angefangen', 'Ungelesen', 'Gelesen'];
const GROUPINGS = {
  folder: { label: 'Nach Ordner', of: c => c.folder || NO_FOLDER, last: [NO_FOLDER], inner: 'name' },
  series: { label: 'Nach Serie', of: seriesName, key: groupKey, last: [SINGLES], inner: 'name', singles: true },
  status: { label: 'Nach Lesestatus', of: c => isRead(c) ? 'Gelesen' : c.lastRead ? 'Angefangen' : 'Ungelesen', order: STATUS_ORDER },
  format: { label: 'Nach Format', of: c => formatLabel(c.format) },
  letter: { label: 'Nach A–Z', of: c => { const ch = c.title.trim().charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; }, last: ['#'] },
};

function isGrouped() { return state.group in GROUPINGS && (state.group !== 'folder' || comics.some(c => c.folder)); }

function groupComics(list, mode, mergeSingles = state.view === 'list') {
  const g = GROUPINGS[mode];
  let groups = new Map();
  if (g.key) {
    // Schreibvarianten ("Inferno: 1" / "Inferno - 1", Groß-/Kleinschreibung) landen in einer Gruppe; angezeigt wird die häufigste Schreibweise
    const byKey = new Map();
    for (const c of list) {
      const name = g.of(c), k = g.key(name);
      if (!byKey.has(k)) byKey.set(k, { items: [], spellings: new Map() });
      const e = byKey.get(k);
      e.items.push(c);
      e.spellings.set(name, (e.spellings.get(name) || 0) + 1);
    }
    for (const [k, { items, spellings }] of byKey) {
      // Schreibweise: bevorzugt die der Zielserie selbst (z. B. der kürzere Titel), sonst die häufigste
      const own = [...spellings].filter(([n]) => seriesKey(n) === k);
      const pool = own.length ? own : [...spellings];
      const best = pool.sort((a, b) => (b[1] - a[1]) || collator.compare(a[0], b[0]))[0][0];
      groups.set(best, items);
    }
  } else {
    for (const c of list) {
      const name = g.of(c);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(c);
    }
  }
  if (g.singles && mergeSingles) {                   // Liste: Serien mit nur einem Band in einer Sammelgruppe zusammenfassen
    const singles = [];
    for (const [name, items] of [...groups]) if (items.length === 1) { singles.push(items[0]); groups.delete(name); }
    if (singles.length) groups.set(SINGLES, singles);
  }
  const rank = n => g.order ? g.order.indexOf(n) : (g.last && g.last.includes(n) ? 1 : 0);
  // Serien und Ordner folgen der gewählten Sortierung (ungelesene danach nach Namen), die Bände darin bleiben nach Nummer
  const stamp = g.inner !== 'name' || state.sort === 'name' ? null : state.sort === 'added' ? c => c.added || 0 : c => c.lastRead || 0;
  const newest = new Map(stamp ? [...groups].map(([n, items]) => [n, Math.max(...items.map(stamp))]) : []);
  const names = [...groups.keys()].sort((a, b) => (rank(a) - rank(b)) || ((newest.get(b) || 0) - (newest.get(a) || 0)) || collator.compare(a, b));
  if (g.inner === 'name') for (const items of groups.values()) items.sort(compareVolumes);
  return names.map(n => [n, groups.get(n)]);
}

const inProgress = () => comics.filter(c => c.lastRead && !isRead(c)).sort((a, b) => b.lastRead - a.lastRead);
/** Der nächste ungelesene Band nach `rec` unter den Comics seiner Serie (bereits gelesene werden übersprungen). */
function nextAfter(series, rec) {
  const list = [...series].sort(compareVolumes);
  const i = list.findIndex(c => c.key === rec.key);
  return i >= 0 ? list.slice(i + 1).find(c => !isRead(c)) || null : null;
}

/**
 * Weiterlesen: je Serie eine Karte, neueste zuerst. Es zählt, was zuletzt gelesen wurde: ein angefangener Band oder,
 * nach einem fertigen, der nächste ("Als Nächstes"). Nur als gelesen Abgehaktes (`marked`) löst nichts aus.
 */
function readingList() {
  const bySeries = new Map();                          // einmal gruppieren: bei Hunderten Comics spürbar schneller
  for (const c of comics) {
    const key = groupKey(seriesName(c));
    if (!bySeries.has(key)) bySeries.set(key, []);
    bySeries.get(key).push(c);
  }
  const newest = items => items.reduce((a, c) => !a || c.lastRead > a.lastRead ? c : a, null);
  const list = [];
  for (const series of bySeries.values()) {
    const started = newest(series.filter(c => c.lastRead && !isRead(c)));
    const done = newest(series.filter(c => isRead(c) && !c.marked));
    const next = done && (!started || done.lastRead > started.lastRead) ? nextAfter(series, done) : null;
    if (next) list.push({ c: next, at: done.lastRead, next: !next.lastRead });
    else if (started) list.push({ c: started, at: started.lastRead, next: false });
  }
  return list.sort((a, b) => b.at - a.at);
}

// Gelesene ausblenden (nicht bei der Suche und nicht im Filter "Gelesen", sonst fände man sie nicht mehr)
const hidingRead = () => state.readMode === 'hide' && state.filter !== 'read' && !state.query.trim();

function render() {
  if (strip && (!inHistory() || !visibleComics().some(c => c.key === strip.key))) closeStrip();
  rebuildSeries();
  countSeries();
  $('#library').dataset.size = state.size;
  $('#library').classList.toggle('selecting', state.select);
  if (state.filter === 'new' && !comics.some(FILTERS.find(f => f[0] === 'new')[2])) { state.filter = 'all'; localStorage.setItem('cr.filter', 'all'); }   // muss vor dem Aufbau der Liste passieren
  const grid = $('#grid');
  const full = visibleComics();
  const hide = hidingRead();
  const list = hide ? full.filter(c => !isRead(c)) : full;
  const hiddenN = full.length - list.length;
  const showAll = el('button', { class: 'btn', type: 'button', onclick: () => setReadMode('dim') }, 'Einblenden');
  const hint = hiddenN ? el('p', { class: 'muted none hidden-hint' }, `${comicsN(hiddenN)} gelesen und ausgeblendet. `, showAll) : null;
  lastCols = columns();
  selectionPainters = [];
  if (!list.length && comics.length) {
    grid.replaceChildren(hiddenN ? el('p', { class: 'muted none' }, 'Alles gelesen. ', showAll)
      : el('p', { class: 'muted none' }, 'Keine Comics in dieser Ansicht. ', el('button', { class: 'btn', type: 'button', onclick: resetView }, 'Suche und Filter zurücksetzen')));
  } else {
    const groups = !inHistory() && isGrouped() ? groupComics(full, state.group)
      .map(([name, items]) => makeGroup(name, items, hide ? items.filter(c => !isRead(c)) : items))
      .filter(g => g.visible.length) : null;
    let body;
    if (inHistory()) body = historyView(list, lastCols);
    else if (state.view === 'list') {
      body = groups
        ? groups.map(g => el('section', { class: 'group' }, groupHeader(g.name, g.visible, g.key, { all: g.all }), collapsed.has(g.key) ? null : listOf(g.visible)))
        : [listOf(list)];
    } else {
      body = [groups ? flow(groups, lastCols) : el('div', { class: 'shelfgrid', style: `--cols:${lastCols}` }, ...list.map(c => card(c, shortTitle(c.title) + pageSuffix(c))))];
    }
    grid.replaceChildren(...[...body, hint].filter(Boolean));
  }
  $('#empty').hidden = comics.length > 0;
  renderFilters();
  renderHeader();
  renderShelf();
  renderInfobar();
  renderSelbar();
}

function resetView() {
  state.query = $('#search').value = '';
  state.filter = 'all';
  localStorage.setItem('cr.filter', 'all');
  render();
}

// ---------------------------------------------------------------- Verlauf (Filter „Gelesen“)
const inHistory = () => state.filter === 'read';
let strip = null;                                    // aufgeklappte Seiten: { key, linked, el, dispose }

function closeStrip() {
  if (strip && strip.dispose) strip.dispose();
  strip = null;
}

/** Beim Lesen lädt die Vorschau nicht weiter (sonst ist dasselbe Archiv zweimal offen); zurück in der Bibliothek baut sie sich neu auf. */
function pauseStrip() {
  if (!strip || !strip.dispose) return;
  strip.dispose();
  strip.el = null;
}

function toggleStrip(c) {
  const same = strip && strip.key === c.key;
  closeStrip();
  if (!same) strip = { key: c.key };
  render();
  if (strip) strip.el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Der Streifen bleibt beim Neuaufbau stehen; neu gebaut wird er nur, wenn das Comic inzwischen verbunden ist. */
function stripFor(c) {
  const linked = handles.has(c.key);
  if (strip.el && strip.linked === linked) return strip.el;
  if (strip.dispose) strip.dispose();
  const t = readerTitle(c);
  Object.assign(strip, { linked }, pageStrip({
    name: t.volume ? `${t.title}, ${t.volume}` : t.title,
    info: `${c.marked ? 'abgehakt' : `fertig ${whenText(c.lastRead)}`}, ${c.pages} Seiten`,
    total: c.pages,
    open: linked ? () => openComic(handles.get(c.key), { index: c.index }) : null,
    thumb: pageThumb,
    onPage: page => { pauseStrip(); startReading(c, page); },   // richtig lesen, ohne den Lesestand zu ändern
    onAgain: () => { pauseStrip(); openFromLibrary(c.key); },
    slowTip: `Dauert es lange, liegt das Comic noch ${APPLE ? 'in iCloud' : 'in der Cloud'}. ${LOAD_TIP}`,
    onClose: () => toggleStrip(c),
    onConnect: () => connect('Verlauf'),
  }));
  return strip.el;
}

/** Überschriften nach Zeit, darunter Raster oder Liste; die Seiten klappen unter der Reihe des Comics auf. */
function historyView(list, cols) {
  return historyGroups(list).flatMap(([title, items]) => {
    const rows = state.view === 'list';
    const cells = items.map(c => {
      const t = readerTitle(c);
      return card(c, t.volume ? `${t.title}, ${t.volume.replace(' ', '\u00a0')}` : t.title, c.marked ? '' : whenText(c.lastRead));
    });
    const at = strip ? items.findIndex(c => c.key === strip.key) : -1;
    if (at >= 0) cells.splice(rows ? at + 1 : Math.min(items.length, (Math.floor(at / cols) + 1) * cols), 0, stripFor(items[at]));
    return [el('h2', { class: 'history-head' }, title),
      el('div', { class: (rows ? 'list' : 'shelfgrid') + ' history', style: rows ? null : `--cols:${cols}` }, ...cells)];
  });
}

// ---------------------------------------------------------------- Regal: Serien nebeneinander in einem Raster
let lastCols = 0;
function columns() {
  const w = $('#grid').clientWidth || innerWidth - 40;
  const gap = innerWidth <= 700 ? 14 : 20;
  const sizes = innerWidth <= 500 ? PHONE_SIZES : SIZES;           // iPad im Split View behält seine Größen
  return Math.max(2, Math.floor((w + gap) / ((sizes[state.size] || sizes.m) + gap)));
}

let seriesTotals = new Map();                       // Bände je Serie in der ganzen Bibliothek (nicht nur in der Ansicht)
function countSeries() {
  seriesTotals = new Map();
  for (const c of comics) { const k = groupKey(seriesName(c)); seriesTotals.set(k, (seriesTotals.get(k) || 0) + 1); }
}
const isSingle = items => state.view !== 'list' && state.group === 'series' && seriesTotals.get(groupKey(seriesName(items[0]))) === 1;
const pageSuffix = c => c.lastRead && !isRead(c) ? ` · S.\u00a0${c.page + 1}` : '';     // die Seitenzahl bleibt bei „S.“

function makeGroup(name, all, visible) {
  const series = state.group === 'series';
  const readN = all.filter(isRead).length;
  const count = readN ? `${readN} von ${all.length} gelesen` : series ? `${all.length} ${all.length === 1 ? 'Band' : 'Bände'}` : comicsN(all.length);
  const numbers = new Map();
  if (series) for (const c of all) { const n = volOf(c); if (n != null) numbers.set(n, (numbers.get(n) || 0) + 1); }
  // Unter dem Cover steht nur "Band n"; ist die Nummer doppelt oder unbekannt, der Kurztitel
  const label = c => {
    const n = series ? volOf(c) : null, short = shortTitle(c.title);
    const base = n != null && numbers.get(n) === 1 ? `Band ${n}` : short === name && !(series && all.length === 1) ? `${c.pages} Seiten` : short;
    return base + pageSuffix(c);
  };
  const oneShot = series && all.length === 1 && shortTitle(all[0].title) === name;    // Einzelheft ohne Bandnummer: der Name steht unter dem Cover
  return { name, key: state.group + ':' + name, all, visible, count, label, single: isSingle(all), oneShot };
}

function toggleFold(key) {
  if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
  saveCollapsed();
  render();
}
const foldButton = (g, withCount) => el('button', { class: 'group-title', type: 'button', 'aria-expanded': String(!collapsed.has(g.key)), onclick: () => toggleFold(g.key) },
  el('span', { class: 'chev', 'aria-hidden': 'true' }, icon('chevron-down')), el('span', { class: 'name' }, g.name), withCount ? el('span', { class: 'count' }, g.count) : null);

let selectionPainters = [];                          // Kopfzeilen und Stapel, die ihren Auswahlzustand zeigen (je Aufbau neu)
const toggleAll = list => {
  const all = list.every(c => selected.has(c.key));
  for (const c of list) all ? selected.delete(c.key) : selected.add(c.key);
  selectionChanged(list);
};

/** Nur die Auswahl neu zeichnen: die Bibliothek bleibt stehen (bei hunderten Comics sonst spürbar träge). */
function paintSelection(changed = comics) {
  $('#library').classList.toggle('selecting', state.select);
  for (const c of changed) {
    const node = cardNodes.get(c);
    if (node && node.li.isConnected) updateCard(node, c);
  }
  for (const paint of selectionPainters) paint();
}

/** Die Liste hat je nach Modus andere Kopfzeilen und wird deshalb ganz neu aufgebaut. */
function selectionChanged(changed) {
  if (state.view === 'list') return render();
  paintSelection(changed);
  renderSelbar();
}

/** Auswahlmodus an oder aus. */
function selectModeChanged() {
  if (state.view === 'list') return render();
  paintSelection();
  renderFilters();
  renderHeader();
  renderShelf();
  renderSelbar();
}

/** Verteilt die Gruppen lückenlos auf die Spalten. Eine Serie, die nicht mehr in die Reihe passt, läuft in der nächsten weiter. */
function flow(groups, cols) {
  const cells = [];
  let used = 0;
  for (const g of groups) {
    if (!g.single && collapsed.has(g.key)) {
      if (used >= cols) used = 0;
      cells.push(closedGroup(g, used + 1));
      used++;
      continue;
    }
    const n = g.visible.length;
    if (n > 1 && cols - used === 1) used = 0;             // keine Serie mit nur einem Platz am Reihenende beginnen
    for (let i = 0; i < n;) {
      if (used >= cols) used = 0;
      const k = Math.min(n - i, cols - used);
      cells.push(segment(g, i, k, used + 1, i + k < n));
      i += k; used += k;
    }
  }
  return el('div', { class: 'shelfgrid', style: `--cols:${cols}` }, ...cells);
}

function segment(g, from, k, start, more) {
  const cont = from > 0;
  const head = el('div', { class: 'sg-head' }, cont ? el('span', { class: 'sg-cont' }, g.name + ' ', el('small', {}, 'Forts.'))
    : g.single ? el('div', { class: 'group-title' }, el('span', { class: 'name' }, g.oneShot ? 'Einzelband' : g.name))
    : foldButton(g, k > 1));
  if (!cont && !g.single && k > 1) {
    const button = el('button', { class: 'sg-all', type: 'button', onclick: () => toggleAll(g.visible) });
    const paint = () => { button.textContent = g.visible.every(c => selected.has(c.key)) ? 'Abwählen' : 'Alle wählen'; };
    paint();
    selectionPainters.push(paint);
    head.append(button);
  }
  return el('section', { class: 'sgroup' + (cont ? ' from' : '') + (more ? ' to' : '') + (k === 1 ? ' narrow' : '') + (g.oneShot ? ' oneshot' : ''), style: `grid-column:${start} / span ${k};--k:${k}` },
    head, el('div', { class: 'sg-cards' }, ...g.visible.slice(from, from + k).map(c => card(c, g.label(c)))));
}

// Zugeklappt: ein Stapel mit dem nächsten ungelesenen Band
function closedGroup(g, start) {
  const next = g.visible.find(c => !isRead(c)) || g.visible[0];
  const cover = coverEl(next), mark = el('span', { class: 'check', 'aria-hidden': 'true' });
  cover.append(mark);
  const stack = el('button', { class: 'stack', type: 'button', onclick: () => (state.select ? toggleAll(g.visible) : toggleFold(g.key)) },
    el('i'), el('i'), cover, el('span', { class: 'card-label' }, g.count));
  const paint = () => {
    const sel = state.select && g.visible.every(c => selected.has(c.key));
    stack.classList.toggle('selected', sel);
    mark.classList.toggle('on', sel);
    mark.replaceChildren(...(sel ? [icon('check-check')] : []));
    stack.setAttribute('aria-label', state.select ? `${g.name} auswählen` : `${g.name} aufklappen`);
  };
  paint();
  selectionPainters.push(paint);
  return el('section', { class: 'sgroup closed narrow', style: `grid-column:${start} / span 1` },
    el('div', { class: 'sg-head' }, foldButton(g, false)), stack);
}

function renderFilters() {
  const box = $('#filters');
  box.hidden = !comics.length || state.select;
  const newN = comics.filter(FILTERS.find(f => f[0] === 'new')[2]).length;
  box.replaceChildren(...FILTERS.filter(([key]) => key !== 'new' || newN).map(([key, label, fn]) =>
    el('button', {
      class: 'seg-btn', type: 'button', 'aria-pressed': String(state.filter === key),
      onclick: () => { state.filter = key; localStorage.setItem('cr.filter', key); render(); },
    }, label + ' ', el('span', { class: 'n' }, String(comics.filter(fn).length)))));
}

// Kopfzeile einer Gruppe: Ein-/Ausklappen und alle Comics als gelesen/ungelesen markieren (bzw. in der Auswahl wählen)
function groupHeader(name, list, key, { markable = true, all = list } = {}) {
  const readN = all.filter(isRead).length;
  const title = el('button', {
    class: 'group-title', type: 'button', 'aria-expanded': String(!collapsed.has(key)),
    onclick: () => toggleFold(key),
  }, el('span', { class: 'chev', 'aria-hidden': 'true' }, icon('chevron-down')), el('span', { class: 'name' }, name),
  el('span', { class: 'count' }, readN ? `${readN} von ${all.length} gelesen` : state.group === 'series' ? `${all.length} ${all.length === 1 ? 'Band' : 'Bände'}` : comicsN(all.length)));
  const head = el('div', { class: 'group-head' }, title);

  if (markable && state.select) {
    const all = list.every(c => selected.has(c.key));
    head.append(el('button', {
      class: 'group-action', type: 'button',
      onclick: () => toggleAll(list),
    }, all ? 'Abwählen' : 'Alle wählen'));
  } else if (markable) {
    if (state.group === 'series' && name !== SINGLES) {
      head.append(el('button', {
        class: 'group-action', type: 'button', 'aria-label': `Serie ändern: „${name}“ bearbeiten oder zusammenführen`, title: 'Serie ändern oder zusammenführen',
        onclick: () => openSeriesSheet(all),
      }, icon('pencil'), 'Serie ändern'));
    }
    const unread = list.filter(c => !isRead(c));
    const label = unread.length ? `Alle gelesen: ${comicsN(unread.length)} in „${name}“ als gelesen markieren` : `Alle ungelesen: „${name}“ zurücksetzen`;
    head.append(el('button', {
      class: 'group-action', type: 'button', 'aria-label': label, title: label,
      onclick: () => {
        const msg = unread.length
          ? `${comicsN(unread.length)} in „${name}“ als gelesen markieren?`
          : `${comicsN(list.length)} in „${name}“ als ungelesen zurücksetzen? Der Lesefortschritt geht dabei verloren.`;
        if (confirm(msg)) setRead(unread.length ? unread : list, !!unread.length);
      },
    }, icon(unread.length ? 'check-check' : 'rotate-ccw'), unread.length ? 'Alle gelesen' : 'Alle ungelesen'));
  }
  return head;
}

const listOf = items => el('div', { class: 'list' }, ...items.map(c => card(c)));

const progressPercent = c => c.lastRead && !isRead(c) ? (c.pages > 1 ? Math.round(100 * Math.min(c.page + 1, c.pages) / c.pages) : 0) : null;

function coverImg(c) {
  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.onerror = () => {                       // Bild nicht darstellbar: entfernen, beim nächsten Verbinden neu erzeugen
    img.remove();
    if (c.coverData) { c.coverData = null; putComic(c).catch(dbFail); dlog(`Cover kaputt: ${c.name}`, 'warn'); }
  };
  img.src = c.coverData;
  return img;
}

/** Cover für den Stapel einer zugeklappten Gruppe. */
function coverEl(c) {
  const cover = el('div', { class: 'cover' });
  if (c.coverData) cover.append(coverImg(c));
  const pct = progressPercent(c);
  if (pct != null) cover.append(el('div', { class: 'progress' }, el('i', { style: `width:${pct}%` })));
  return cover;
}

const cardNodes = new WeakMap();              // Datensatz -> fertige Karte, wird bei jedem Aufbau wiederverwendet
let cardCount = 0;

function buildCard(c) {
  const node = { img: null, src: null, mark: null, kind: '', bar: null, text: '' };
  const menu = el('button', { class: 'card-menu', type: 'button', onclick: () => openCardMenu(c, menu) }, icon('ellipsis'));
  const open = el('button', { class: 'card-open', type: 'button' });
  const when = el('div', { class: 'card-when' });      // nur im Verlauf gefüllt
  // Lange drücken öffnet das Menü, kurzes Tippen öffnet das Comic
  let lpTimer = null, lpFired = false, sx = 0, sy = 0;
  const cancelLp = () => clearTimeout(lpTimer);
  open.addEventListener('pointerdown', e => {
    lpFired = false;                          // die Karte lebt weiter: ein altes "lang gedrückt" darf den Tipp nicht schlucken
    if (state.select) return;
    sx = e.clientX; sy = e.clientY;
    lpTimer = setTimeout(() => { lpFired = true; openCardMenu(c, menu); }, 550);
  });
  open.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancelLp(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) open.addEventListener(t, cancelLp);
  open.addEventListener('contextmenu', e => {           // Rechtsklick am PC, langes Drücken unter Android
    e.preventDefault();
    if (state.select) return;
    cancelLp();
    lpFired = true;
    openCardMenu(c, menu);
  });
  open.addEventListener('click', () => {
    if (lpFired) { lpFired = false; return; }
    if (state.select) { selected.has(c.key) ? selected.delete(c.key) : selected.add(c.key); selectionChanged([c]); return; }
    if (inHistory()) toggleStrip(c);
    else openFromLibrary(c.key);
  });
  const cover = el('div', { class: 'cover' });
  const label = el('div', { class: 'card-label' }), title = el('div', { class: 'card-title' }), meta = el('div', { class: 'card-meta' }), extra = el('div', { class: 'card-extra' });
  open.append(cover, el('div', { class: 'card-text' }, label, when, title, meta, extra));
  const status = el('span', { id: `card-state-${++cardCount}`, hidden: '' });
  open.setAttribute('aria-describedby', status.id);
  return Object.assign(node, { li: el('div', {}, open, menu, status), open, menu, cover, label, when, title, meta, extra, status });
}

const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

function updateCard(node, c) {
  const sel = state.select && selected.has(c.key);
  node.li.className = 'card' + (handles.has(c.key) ? '' : ' offline') + (sel ? ' selected' : '') + (state.readMode === 'dim' && isRead(c) ? ' read' : '');
  node.li.setAttribute('data-key', c.key);
  const unfolds = inHistory() && !state.select;
  node.open.setAttribute('aria-label', unfolds ? `${c.title}: Seiten zeigen` : `${c.title} ${state.select ? 'auswählen' : 'öffnen'}`);
  if (unfolds) node.open.setAttribute('aria-expanded', String(!!strip && strip.key === c.key));
  else node.open.removeAttribute('aria-expanded');
  setText(node.when, node.whenText);
  node.menu.setAttribute('aria-label', `${c.title}: Menü`);
  node.menu.hidden = state.select;
  setText(node.status, [isRead(c) ? 'Gelesen' : c.lastRead ? `Seite ${c.page + 1} von ${c.pages}` : c.isNew ? 'Neu' : '', c.trash ? 'zum Löschen vorgemerkt' : '', handles.has(c.key) ? '' : 'nicht verbunden'].filter(Boolean).join(', '));

  if (node.src !== c.coverData) {
    if (node.img) node.img.remove();
    node.img = c.coverData ? coverImg(c) : null;
    if (node.img) node.cover.prepend(node.img);
    node.src = c.coverData;
  }
  const pct = progressPercent(c);
  if (pct == null) { if (node.bar) { node.bar.remove(); node.bar = null; } }
  else {
    if (!node.bar) { node.bar = el('div', { class: 'progress' }, el('i')); node.cover.append(node.bar); }
    node.bar.firstChild.style.width = pct + '%';
  }
  const kind = state.select ? (sel ? 'on' : 'check') : c.trash ? 'trash' : isRead(c) ? 'done' : c.isNew && !c.lastRead ? 'new' : '';
  if (kind !== node.kind) {
    if (node.mark) node.mark.remove();
    node.mark = kind === 'done' ? el('span', { class: 'done', role: 'img', 'aria-label': 'Gelesen' }, icon('check-check'))
      : kind === 'new' ? el('span', { class: 'new-badge' }, 'Neu')
      : kind === 'trash' ? el('span', { class: 'done trash', role: 'img', 'aria-label': 'Zum Löschen vorgemerkt' }, icon('trash-2'))
      : kind ? el('span', { class: 'check' + (sel ? ' on' : ''), 'aria-hidden': 'true' }, sel ? icon('check-check') : null) : null;
    if (node.mark) node.cover.append(node.mark);
    node.kind = kind;
  }
  setText(node.label, node.text);
  setText(node.title, shortTitle(c.title));                // der volle Name steht im Menü des Comics
  setText(node.meta, isRead(c) ? 'Gelesen' : c.lastRead ? `Seite ${c.page + 1} von ${c.pages}` : `${c.pages} Seiten`);
  setText(node.extra, [state.group !== 'series' && seriesName(c) !== c.title ? seriesName(c) : '', c.folder, c.size < 1048576 ? '<1 MB' : `${(c.size / 1048576).toFixed(0)} MB`].filter(Boolean).join(' · '));
}

/** Die Karte eines Comics; label ist die kurze Zeile unter dem Cover im Raster. */
function card(c, label = '', when = '') {
  let node = cardNodes.get(c);
  if (!node) { node = buildCard(c); cardNodes.set(c, node); }
  node.text = label;
  node.whenText = when;
  updateCard(node, c);
  return node.li;
}

/** Kleines Menü am Band (drei Punkte oder lang drücken). */
function openCardMenu(c, anchor) {
  const read = isRead(c);
  const info = [`${c.pages} Seiten`, sizeText(c.size), c.folder].filter(Boolean).join(' · ');
  const run = fn => () => { closeLpop(); fn(); };
  openLpop(anchor, 'cardmenu', [
    el('div', { class: 'pop-head' }, el('strong', {}, c.title), el('span', { class: 'muted' }, info)),
    el('div', { class: 'msep' }),
    mitem(read ? 'rotate-ccw' : 'circle-check', read ? 'Als ungelesen markieren' : 'Als gelesen markieren', run(() => setReadUndoable([c], !read, `„${shortTitle(c.title)}“ ${read ? 'als ungelesen markiert' : 'als gelesen markiert'}`))),
    c.lastRead && !read ? mitem('rotate-ccw', 'Wieder bei Seite 1 beginnen', run(() => setReadUndoable([c], false, `„${shortTitle(c.title)}“ beginnt wieder bei Seite 1`))) : null,
    mitem('tag', 'Serie ändern', run(() => openSeriesSheet([c])), seriesName(c)),
    el('div', { class: 'msep' }),
    mitem('x', 'Aus Bibliothek entfernen', run(() => removeComics([c])), '', 'danger'),
    canDelete(c) ? mitem('trash-2', 'Datei löschen …', run(() => askDelete([c])), '', 'danger') : null,
    !CAN_REMEMBER ? mitem('trash-2', c.trash ? 'Vormerkung zum Löschen aufheben' : 'Zum Löschen vormerken', run(() => setTrash([c], !c.trash))) : null,
  ], c.title);
}

// ---------------------------------------------------------------- Banner, Auswahlmodus, Ansicht, Probleme
function renderInfobar() {
  const bar = $('#infobar');
  const unlinked = comics.filter(c => !handles.has(c.key)).length;
  $('#library').classList.toggle('none-linked', unlinked === comics.length);   // nichts verbunden: nicht alles abdunkeln
  let row = null;                                  // höchstens ein Hinweis
  const due = backupDue();                          // baut die ganze Sicherung: nur einmal je Aufbau
  if (updateAvailable) {
    row = el('div', { class: 'ib-row' }, icon('refresh-cw'), el('span', { class: 'txt' }, `Neue Version verfügbar. Beim Aktualisieren startet die App neu${savedDir ? '' : ', der Ordner muss danach einmal erneut gewählt werden'}.`),
      el('button', { class: 'btn small primary', type: 'button', onclick: applyUpdate }, 'Aktualisieren'));
  } else if (comics.length && unlinked) {
    const total = comics.length, linked = total - unlinked;
    const folder = localStorage.getItem('cr.folder');
    const text = !FOLDER_PICK ? `${unlinked} Comics sind nicht verbunden.`
      : !linked ? `Ordner nicht verbunden${folder ? `: „${folder}“` : ''}.`
      : `${unlinked} von ${total} Comics ${unlinked === 1 ? 'hat' : 'haben'} keine verbundene Datei.`;
    row = el('div', { class: 'ib-row connect' }, icon('folder-check'), el('span', { class: 'txt' }, text),
      linked ? el('button', { class: 'btn small quiet', type: 'button', onclick: openUnlinked }, 'Welche?') : null,
      el('button', { class: 'btn small', type: 'button', onclick: () => connect('Infoleiste: verbinden') },   // synchron aus dem Tippen
        FOLDER_PICK ? 'Ordner verbinden' : 'Dateien verbinden'));
  } else if (backupNotice(due)) {
    row = el('div', { class: 'ib-row' }, icon('download'), el('span', { class: 'txt' }, 'Seit über zwei Wochen nicht gesichert. Lesestand und Serien in Dateien sichern.'),
      el('button', { class: 'btn small', type: 'button', onclick: exportBackup }, 'Sichern'),
      el('button', { class: 'tool slim', type: 'button', 'aria-label': 'Erinnerung 3 Tage ausblenden', onclick: () => { localStorage.setItem('cr.backupSnooze', String(Date.now() + 3 * 864e5)); render(); } }, icon('x')));
  }
  $('#settingsBtn').classList.toggle('dot', updateAvailable || due);      // Punkt an "Mehr": Update bereit oder Sicherung nicht aktuell
  bar.hidden = !row;
  bar.replaceChildren(...(row ? [row] : []));
}

// ---------------------------------------------------------------- Sicherung (Index, Lesefortschritt, Einstellungen)
// Safari darf nicht selbst in iCloud schreiben: Speichern braucht einen Tipp (Teilen-Blatt → "In Dateien sichern").
// Einlesen läuft automatisch, sobald eine Sicherung im verbundenen Comic-Ordner liegt.
const VIEW_KEYS = ['cr.sort', 'cr.group', 'cr.size', 'cr.readMode', 'cr.view', 'cr.theme'];
function gatherPrefs() {
  let settings = null;
  try { settings = JSON.parse(localStorage.getItem('cr.settings') || 'null'); } catch { /* ignorieren */ }
  return {
    seriesPrefs: readPrefs(), settings, folder: localStorage.getItem('cr.folder'),
    view: Object.fromEntries(VIEW_KEYS.map(k => [k, localStorage.getItem(k)]).filter(([, v]) => v != null)),
  };
}
function applyPrefs(p) {                                  // nur Lücken füllen, nie Vorhandenes überschreiben
  if (!p) return;
  const mine = readPrefs();
  let added = false;
  for (const [k, v] of Object.entries(p.seriesPrefs || {})) if (!(k in mine)) { mine[k] = v; added = true; }
  if (added) localStorage.setItem(PREFS_KEY, JSON.stringify(mine));
  if (p.settings && !localStorage.getItem('cr.settings')) localStorage.setItem('cr.settings', JSON.stringify(p.settings));
  if (p.folder && !localStorage.getItem('cr.folder')) localStorage.setItem('cr.folder', p.folder);
  const keys = { 'cr.sort': 'sort', 'cr.group': 'group', 'cr.size': 'size', 'cr.readMode': 'readMode', 'cr.view': 'view', 'cr.theme': 'theme' };
  for (const [k, v] of Object.entries(p.view || {})) {
    if (k in keys && localStorage.getItem(k) == null) { localStorage.setItem(k, v); state[keys[k]] = v; }
  }
  applyTheme();
}
function currentBackup() { return buildBackup(comics, gatherPrefs(), Date.now(), getRemoved()); }

/** Es gibt Lesestand, der noch nicht gesichert ist. */
function backupDue() {
  if (!comics.some(c => c.lastRead > 0)) return false;
  return fingerprint(currentBackup()) !== localStorage.getItem('cr.backupHash');
}

/** Die Hinweiszeile kommt erst, wenn zwei Wochen lang nicht gesichert wurde; vorher reicht der Punkt an "Mehr". */
function backupNotice(due) {
  if (!due) return false;
  let since = Number(localStorage.getItem('cr.lastExport') || localStorage.getItem('cr.backupSince') || 0);
  if (!since) { since = Date.now(); localStorage.setItem('cr.backupSince', String(since)); }
  return Date.now() - since >= 14 * 864e5 && Date.now() >= Number(localStorage.getItem('cr.backupSnooze') || 0);
}

/** "heute", "gestern", "vor 5 Tagen" */
function ago(t) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'heute' : days === 1 ? 'gestern' : `vor ${days} Tagen`;
}
function backupAge() {
  if (!comics.length) return '';
  const last = Number(localStorage.getItem('cr.lastExport') || 0);
  if (!backupDue()) return last ? 'aktuell' : '';
  return last ? ago(last) : 'noch nie';
}

function download(file) {
  const a = el('a', { href: URL.createObjectURL(file), download: file.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** Teilen-Blatt, wo es geht; sonst als Download. Chrome und Edge sagen bei canShare() ja und lehnen dann z. B. JSON ab. */
async function shareOrDownload(file, title, share = true) {
  if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return 'shared'; }
    catch (e) {
      if (e && e.name === 'AbortError') throw e;          // selbst abgebrochen
      dlog(`Teilen abgelehnt, stattdessen Download: ${(e && e.message) || e}`, 'warn');
    }
  }
  download(file);
  return 'downloaded';
}

/** „Speichern unter“ (Chrome, Edge): der Dialog startet im gemerkten Comic-Ordner.
 *  Gibt 'folder' zurück, wenn die Datei dort liegt, sonst 'saved'. */
async function saveAs(file) {
  const options = { id: 'backup', suggestedName: file.name, types: [{ description: 'Comic-Reader Sicherung', accept: { 'application/json': ['.json'] } }] };
  if (savedDir) options.startIn = savedDir;
  const handle = await window.showSaveFilePicker(options);
  const out = await handle.createWritable();
  await out.write(file);
  await out.close();
  return savedDir && await savedDir.resolve(handle).catch(() => null) ? 'folder' : 'saved';
}

async function exportBackup() {                           // synchron aus einem Tippen starten (Dialog und Teilen-Blatt brauchen eine Geste)
  const data = currentBackup();
  const file = new File([JSON.stringify(data)], BACKUP_NAME, { type: 'application/json' });
  let how;
  try {                                                   // iPad: Teilen-Blatt („In Dateien sichern“); PC: „Speichern unter“; sonst Download
    how = !APPLE && window.showSaveFilePicker
      ? await saveAs(file).catch(e => {
        if (e && e.name === 'AbortError') throw e;
        dlog(`Speichern unter ging nicht, stattdessen Download: ${(e && e.message) || e}`, 'warn');
        download(file);
        return 'downloaded';
      })
      : await shareOrDownload(file, 'Comic-Reader Sicherung', APPLE);
  }
  catch (e) {
    if (e && e.name === 'AbortError') return;             // abgebrochen: nichts merken
    toast('Sichern ging nicht: ' + ((e && e.message) || e), { error: true });
    return;
  }
  localStorage.setItem('cr.backupHash', fingerprint(data));
  localStorage.setItem('cr.backupSeen', String(data.exported));
  localStorage.setItem('cr.lastExport', String(Date.now()));
  dlog(`Sicherung gespeichert: ${data.comics.length} Comics`);
  toast(how === 'folder' ? 'Sicherung im Comic-Ordner gespeichert.'
    : how === 'downloaded' ? 'Sicherung liegt im Download-Ordner. Verschiebe sie in den Comic-Ordner: Dann wird sie beim Verbinden automatisch eingelesen.'
    : 'Sicherung gespeichert. Lege sie in den Comic-Ordner: Dann wird sie beim Verbinden automatisch eingelesen.');
  render();
}

/** Liest die jüngste Sicherung aus den Dateien ein. Ohne force nur, wenn sie neuer ist als die zuletzt gesicherte oder eingelesene. */
async function importBackupFiles(files, { force = false } = {}) {
  let best = null, lastError = null;
  for (const f of files) {
    try { const d = parseBackup(await f.text()); if (!best || d.exported > best.exported) best = d; }
    catch (e) { lastError = e; }
  }
  if (!best) { if (force && lastError) throw lastError; return null; }
  if (!force && best.exported <= Number(localStorage.getItem('cr.backupSeen') || 0)) { dlog('Sicherung im Ordner ist nicht neuer, übersprungen'); return null; }
  const res = mergeBackup(comics, best, getRemoved());
  comics = res.comics;
  setRemoved(res.removed);
  await Promise.all(res.changed.map(r => putComic(r).catch(dbFail)));
  applyPrefs(best.prefs);
  localStorage.setItem('cr.backupSeen', String(best.exported));
  dlog(`Sicherung eingelesen: ${res.added} neu, ${res.updated} Lesestände`);
  return res;
}
const restoredText = r => `Sicherung eingelesen: ${comicsN(r.added)} neu, ${r.updated} Lesestände aktualisiert.`;

let savedDir = null;                                        // gemerkter Comic-Ordner (nur am PC)

async function chooseFolder() {
  let chosen;
  try { chosen = await window.showDirectoryPicker({ id: 'comics', mode: 'read' }); }
  catch (e) {
    if (e.name !== 'AbortError') toast(`Der Ordner ließ sich nicht öffnen: ${e.message}`, { error: true });
    return;
  }
  savedDir = chosen;
  await saveFolder(savedDir).catch(dbFail);
  await readFolder();
}

const UNREADABLE = 'ließ sich im Ordner nicht lesen (gesperrt oder nicht geladen)';
const chooseAction = before => ({ icon: 'folder', label: 'Ordner wählen', run: () => { if (before) before(); chooseFolder(); } });

/** Liest den gemerkten Ordner ein. false = er ließ sich nicht lesen. */
async function readFolder(options) {
  toast('Lese den Ordner …', { sticky: true });
  const unreadable = [];
  let files;
  try { files = await folderFiles(savedDir, unreadable); }
  catch (e) {
    dlog(`Gemerkter Ordner nicht lesbar: ${(e && e.message) || e}`, 'warn');
    toast(`Der Ordner „${savedDir.name}“ ist nicht erreichbar.`, { error: true, sticky: true, action: chooseAction() });
    return false;
  }
  hideToast();
  setProblems(getProblems().filter(p => p.reason !== UNREADABLE || !files.some(f => f.name === p.name)));    // geht wieder
  await handleFiles(files, { ...options, unreadable });
  return true;
}

/** Gemerkten Ordner wieder verbinden. `ask` = den Browser um die Freigabe bitten (nur direkt nach einem Tipp). */
async function reconnect(ask, options) {
  if (!savedDir) return;
  if (await folderAccess(savedDir, ask).catch(() => false)) return readFolder(options);
  if (ask) toast('Ohne Freigabe kann die App den Ordner nicht lesen.', { error: true });
  return false;
}

/** Ein bestimmtes Comic aus dem gemerkten Ordner öffnen. Liegt es nicht (mehr) darin: sagen und neu wählen lassen. */
async function openRemembered(rec) {
  if (!(await reconnect(true)) || importing || handles.has(rec.key)) return;
  toast(`„${shortTitle(rec.title)}“ liegt nicht im Ordner „${savedDir.name}“.`,
    { error: true, sticky: true, action: chooseAction(() => { pendingKey = rec.key; }) });
}

/** "Ordner verbinden": erst den gemerkten Ordner, sonst wählen lassen. */
function connect(why) {
  if (!savedDir) return pick(FOLDER_PICK ? 'folder' : 'files', why);
  pendingKey = resumeKey;
  dlog('Klick: ' + why);
  reconnect(true);
}

function pick(kind, why) {                                  // muss synchron aus einem Tippen aufgerufen werden
  pendingKey = resumeKey;
  pickStart = now();
  dlog('Klick: ' + why);
  if (kind === 'folder' && CAN_REMEMBER) { chooseFolder(); return; }
  (kind === 'folder' ? $('#folderPicker') : $('#picker')).click();
}

// ---------------------------------------------------------------- Kopfzeile, "Weiterlesen"
function initHeader() {
  // Die Werkzeugzeile bleibt oben stehen; Importbalken und Gruppenköpfe der Liste rasten direkt darunter ein
  const top = $('#top'), lib = $('#library');
  const measure = () => lib.style.setProperty('--top-h', Math.round(top.getBoundingClientRect().height) + 'px');
  new ResizeObserver(measure).observe(top);
  measure();
  // Drehen oder Fensterbreite: Spaltenzahl des Regals neu bestimmen
  new ResizeObserver(() => requestAnimationFrame(() => { if (!lib.hidden && comics.length && columns() !== lastCols) render(); })).observe($('#grid'));
  $('#searchIcon').replaceChildren(icon('search'));
  $('#settingsBtn').replaceChildren(icon('settings'), 'Mehr');
  $('#viewBtn').replaceChildren(icon('sliders-horizontal'), 'Darstellung');
  $('#selectBtn').replaceChildren(icon('square-check-big'), 'Auswählen');
  $('#viewBtn').addEventListener('click', e => (lpopAnchor === e.currentTarget ? closeLpop() : openViewPop(e.currentTarget)));
  $('#settingsBtn').addEventListener('click', e => (lpopAnchor === e.currentTarget ? closeLpop() : openGearPop(e.currentTarget)));
  $('#selectBtn').addEventListener('click', startSelect);
  $('#foldBtn').addEventListener('click', () => {
    const keys = groupKeys();
    if (keys.some(k => !collapsed.has(k))) for (const k of keys) collapsed.add(k); else collapsed.clear();
    saveCollapsed(); render();
  });
  $('#emptyPick').addEventListener('click', () => connect('Leer: verbinden'));
}

function renderHeader() {
  $('#libActions').hidden = state.select;                 // im Auswahlmodus stehen an dieser Stelle die Aktionen
  $('#top').hidden = !comics.length;                       // leere Bibliothek: nichts zu filtern, ordnen oder suchen
  $('.lib-search').hidden = !comics.length;
  // Alle Gruppen ein- oder ausklappen, nur bei Gruppierung
  const fold = $('#foldBtn'), keys = inHistory() ? [] : groupKeys();
  fold.hidden = !keys.length;
  if (keys.length) {
    const anyOpen = keys.some(k => !collapsed.has(k)), word = anyOpen ? 'Zuklappen' : 'Aufklappen';
    fold.replaceChildren(icon(anyOpen ? 'chevrons-down-up' : 'chevrons-up-down'), word);
    fold.title = anyOpen ? 'Alle zuklappen' : 'Alle aufklappen';
    fold.setAttribute('aria-label', fold.title);
  }
}

function renderShelf() {
  const shelf = $('#shelf');
  const list = state.query.trim() || state.filter !== 'all' ? [] : readingList().slice(0, 3);
  shelf.hidden = !list.length;
  shelf.classList.toggle('dim', state.select);            // bleibt stehen, damit beim Auswählen nichts springt
  shelf.inert = state.select;
  const frac = c => Math.max(0, Math.min(1, (c.page + 1) / Math.max(1, c.pages)));
  shelf.replaceChildren(el('div', { class: 'shelf-row' }, ...list.map(({ c, next }) => {
    const n = volOf(c);
    const where = next ? (n != null ? `Als Nächstes: Band ${n}` : 'Als Nächstes')
      : n != null ? `Weiterlesen: Band ${n}, S. ${c.page + 1}` : `Weiterlesen: S. ${c.page + 1} von ${c.pages}`;
    return el('button', {
      class: 'shelf-card', type: 'button', 'aria-label': next ? `Als Nächstes: ${c.title}` : `Weiterlesen: ${c.title}, Seite ${c.page + 1} von ${c.pages}`,
      onclick: () => openFromLibrary(c.key),
    }, c.coverData ? el('img', { class: 'sh-cover', src: c.coverData, alt: '' }) : el('span', { class: 'sh-cover' }),
    el('span', { class: 'sh-text' },
      el('strong', {}, n != null ? seriesName(c) : shortTitle(c.title)),
      el('span', { class: 'muted' }, where),
      next ? null : el('span', { class: 'sh-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.round(frac(c) * 100)}%` }))));
  })));
}

// ---------------------------------------------------------------- Popover (Darstellung, Mehr)
let lpopAnchor = null;
function closeLpop() {
  const back = $('.lpop-back');
  if (lpopAnchor) lpopAnchor.setAttribute('aria-expanded', 'false');
  lpopAnchor = null;
  if (back) { back.remove(); setModal(null); }
}
function openLpop(anchor, cls, nodes, label) {
  const old = $('.lpop');
  if (old && lpopAnchor === anchor) { old.replaceChildren(...nodes.filter(Boolean)); return; }   // Inhalt tauschen, Position bleibt
  closeLpop();
  const pop = el('div', { class: 'lpop ' + cls, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || anchor.getAttribute('aria-label') || anchor.title }, ...nodes.filter(Boolean));
  const back = el('div', { class: 'lpop-back', onclick: e => { if (e.target === back) closeLpop(); } }, pop);
  document.body.append(back);
  anchor.setAttribute('aria-expanded', 'true');
  lpopAnchor = anchor;
  const r = anchor.getBoundingClientRect(), w = Math.min({ menu: 330, cardmenu: 300 }[cls] || 400, innerWidth - 24);
  pop.style.width = w + 'px';
  pop.style.left = Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px';
  pop.style.maxHeight = (innerHeight - 16) + 'px';
  const h = pop.offsetHeight;
  let top = r.bottom + 8;
  if (top + h > innerHeight - 8) top = r.top - 8 - h >= 8 ? r.top - 8 - h : Math.max(8, innerHeight - h - 8);   // unten kein Platz: darüber
  pop.style.top = top + 'px';
  setModal(pop);
}
addEventListener('keydown', e => { if (e.key === 'Escape' && lpopAnchor) { e.preventDefault(); closeLpop(); } });

const mitem = (name, label, onclick, value = '', cls = '') =>
  el('button', { class: 'mitem ' + cls, type: 'button', role: 'menuitem', onclick }, icon(name), el('span', {}, label), value ? el('span', { class: 'val' }, value) : null);

// Erscheinungsbild: System (folgt dem iPad), Hell oder Dunkel. Der Reader bleibt immer dunkel.
const THEMES = ['system', 'light', 'dark'];
const themeMode = () => { const t = localStorage.getItem('cr.theme'); return THEMES.includes(t) ? t : 'system'; };
const media = window.matchMedia('(prefers-color-scheme: light)');
function applyTheme() {
  const m = themeMode();
  const light = m === 'light' || (m === 'system' && media.matches);
  if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme;
}
media.addEventListener('change', applyTheme);
applyTheme();

// Darstellung: schmale Symbolleiste unter dem Knopf, das Untermenü klappt nach links auf.
// Das Symbol jedes Knopfs zeigt die aktuelle Wahl; Namen stehen als Tooltip und für Bildschirmleser.
let viewSub = null;                       // id der gerade aufgeklappten Einstellung
function viewGroups() {
  const pick = (key, store) => v => { state[key] = v; localStorage.setItem(store, v); render(); };
  const sq = (v, name, px) => [v, name, 'rectangle-vertical', px];
  return [
    { id: 'view', name: 'Anordnung', short: 'Anordnung', value: state.view, set: pick('view', 'cr.view'),
      opts: [['grid', 'Raster', 'layout-grid'], ['list', 'Liste', 'list']] },
    { id: 'size', name: 'Größe', short: 'Größe', value: state.size, set: pick('size', 'cr.size'),
      opts: [sq('xs', 'Winzig', 11), sq('s', 'Klein', 14), sq('m', 'Mittel', 17), sq('l', 'Groß', 21)] },
    { id: 'sort', name: 'Sortieren', short: 'Sortieren', value: state.sort, set: pick('sort', 'cr.sort'),
      opts: [['recent', 'Zuletzt gelesen', 'history'], ['name', 'Name A–Z', 'arrow-down-a-z'], ['added', 'Hinzugefügt', 'calendar-plus']] },
    { id: 'group', name: 'Gruppieren', short: 'Gruppieren', value: state.group, set: pick('group', 'cr.group'),
      opts: [['none', 'Keine Gruppen', 'ban'], ['folder', 'Nach Ordner', 'folder'], ['series', 'Nach Serie', 'library'], ['status', 'Nach Status', 'circle-check'], ['format', 'Nach Format', 'file-text'], ['letter', 'Nach A–Z', 'a-large-small']] },
    { id: 'read', name: 'Gelesene Comics', short: 'Gelesene', value: state.readMode, set: v => setReadMode(v),
      opts: [['show', 'Zeigen', 'eye'], ['dim', 'Abdunkeln', 'contrast'], ['hide', 'Ausblenden', 'eye-off']] },
    { id: 'theme', name: 'Hell/Dunkel', short: 'Hell/Dunkel', value: themeMode(), set: v => { localStorage.setItem('cr.theme', v); applyTheme(); },
      opts: [['system', 'System', 'monitor-smartphone'], ['light', 'Hell', 'sun'], ['dark', 'Dunkel', 'moon']] },
  ];
}

// Kurzform der gewählten Einstellung, steht unter dem Namen in der schmalen Leiste
const VALUE_SHORT = { recent: 'Zuletzt', none: 'Keine', folder: 'Ordner', series: 'Serie', status: 'Status', format: 'Format', letter: 'A–Z' };

function vbtn(ic, label, px, onclick, cls = '', text = '', value = '') {
  const b = el('button', { class: 'vb ' + cls, type: 'button', title: label, 'aria-label': label, onclick }, icon(ic), text ? el('span', {}, text) : null,
    value ? el('span', { class: 'vval' }, value) : null);
  if (px) { const svg = b.firstChild; svg.style.width = svg.style.height = px + 'px'; svg.style.margin = `0 ${(22 - px) / 2}px`; }   // gleiche Breite, damit der Text bündig steht
  return b;
}

function fillStrip() {
  const strip = $('.vstrip');
  if (!strip) return;
  const kids = [];
  let flyFor = null;
  for (const g of viewGroups()) {
    const cur = g.opts.find(o => o[0] === g.value) || g.opts[0];
    const open = viewSub === g.id;
    const main = vbtn(cur[2], `${g.name}: ${cur[1]}`, cur[3], () => { viewSub = open ? null : g.id; fillStrip(); }, open ? 'act' : '', g.short, VALUE_SHORT[cur[0]] || cur[1]);
    main.setAttribute('aria-expanded', String(open));
    const wrap = el('div', { class: 'vwrap' }, main);
    if (open) {
      const fly = el('div', { class: 'vfly', role: 'group', 'aria-label': g.name });
      for (const [v, name, ic, px] of g.opts) {
        const b = vbtn(ic, name, px, () => { g.set(v); fillStrip(); }, v === g.value ? 'on' : '', name);
        b.setAttribute('aria-pressed', String(v === g.value));
        fly.append(b);
      }
      wrap.append(fly);
      flyFor = [main, fly];
    }
    kids.push(wrap);
  }
  const hadFocus = strip.contains(document.activeElement);
  strip.replaceChildren(...kids);
  if (flyFor) placeFly(...flyFor);
  if (hadFocus) (flyFor ? flyFor[0] : strip).focus({ preventScroll: true });   // Neuaufbau darf den Fokus nicht verlieren
}

// Untermenü auf Höhe des Knopfs, aber vollständig im Bild; der Pfeil zeigt auf den Knopf
function placeFly(main, fly) {
  const m = main.getBoundingClientRect(), h = fly.offsetHeight, wrapTop = m.top;
  let top = m.top + m.height / 2 - h / 2;
  top = Math.max(8, Math.min(top, innerHeight - h - 8));
  fly.style.top = (top - wrapTop) + 'px';
  fly.style.setProperty('--ay', (m.top + m.height / 2 - top - 6) + 'px');
}

function openViewPop(anchor = $('#viewBtn')) {
  closeLpop();
  viewSub = null;
  const strip = el('div', { class: 'vstrip', role: 'toolbar', 'aria-label': 'Darstellung', 'aria-orientation': 'vertical' });
  const back = el('div', { class: 'lpop-back vback', onclick: e => { if (e.target === back) closeLpop(); } }, strip);
  document.body.append(back);
  anchor.setAttribute('aria-expanded', 'true');
  lpopAnchor = anchor;
  const r = anchor.getBoundingClientRect();
  strip.style.top = (r.bottom + 8) + 'px';
  // Schmaler Bildschirm: am rechten Rand ausrichten, damit das Untermenü (bis 300 px) links noch Platz hat
  strip.style.right = (innerWidth < 600 ? 10 : Math.max(12, innerWidth - r.right)) + 'px';
  fillStrip();
  strip.style.top = Math.max(8, Math.min(r.bottom + 8, innerHeight - strip.offsetHeight - 8)) + 'px';
  setModal(strip);
}

function openGearPop(anchor = $('#settingsBtn')) {
  const problems = getProblems();
  const linked = comics.filter(c => handles.has(c.key)).length;
  openLpop(anchor, 'menu', [
    updateAvailable ? mitem('refresh-cw', 'Neue Version installieren', () => { closeLpop(); applyUpdate(); }, 'verfügbar') : null,
    mitem('folder-check', FOLDER_PICK ? 'Ordner wählen' : 'Dateien wählen', () => { closeLpop(); pick(FOLDER_PICK ? 'folder' : 'files', 'Mehr: verbinden'); },
      comics.length ? `${linked} von ${comics.length} verbunden` : ''),
    FOLDER_PICK ? mitem('files', 'Einzelne Dateien wählen', () => { closeLpop(); pick('files', 'Mehr: Dateien'); }) : null,
    problems.length ? mitem('triangle-alert', 'Nicht lesbare Dateien', () => { closeLpop(); openProblems(); }, String(problems.length)) : null,
    el('div', { class: 'msep' }),
    mitem('download', 'Sicherung speichern', () => { closeLpop(); exportBackup(); }, backupAge()),
    mitem('upload', 'Sicherung einspielen', () => { closeLpop(); $('#backupPicker').click(); }),
    trashList().length ? mitem('trash-2', 'Zum Löschen vorgemerkt', () => { closeLpop(); openTrash(); }, String(trashList().length)) : null,
    getRemoved().length ? mitem('eye-off', 'Entfernte Comics', () => { closeLpop(); openRemoved(); }, String(getRemoved().length)) : null,
    el('div', { class: 'msep' }),
    mitem('circle-question-mark', 'Hilfe', () => { closeLpop(); openHelp(); }),
    comics.some(c => c.isNew) ? mitem('check-check', 'Neu-Markierungen entfernen', async () => {
      closeLpop();
      const list = comics.filter(c => c.isNew);
      for (const c of list) delete c.isNew;
      await Promise.all(list.map(c => putComic(c).catch(dbFail)));
      render();
    }, String(comics.filter(c => c.isNew).length)) : null,
    mitem('sparkles', 'Gruppen aufräumen', () => { closeLpop(); openMergeSheet(); }, seriesInfo.suggestions.length ? `${seriesInfo.suggestions.length} Vorschläge` : ''),
    el('p', { class: 'muted small ver' }, 'Version ' + BUILD + (debugOn ? ' · Debug' : '')),
  ]);
}

function renderSelbar() {
  if (state.select && !releaseSelect) releaseSelect = backCloses(endSelect);
  else if (!state.select && releaseSelect) { releaseSelect(); releaseSelect = null; }
  const bar = $('#selbar');
  bar.hidden = !state.select;
  if (!state.select) return;
  const n = selected.size;
  const act = (name, label, fn, cls = '') => el('button', { class: 'tool-text ' + cls, type: 'button', disabled: n ? null : '', onclick: fn }, icon(name), label);
  bar.replaceChildren(
    el('span', { class: 'sel-count', role: 'status' }, n ? `${n} gewählt` : 'Comics antippen'),
    act('check-check', 'Als gelesen', () => bulkRead(true)),
    act('rotate-ccw', 'Als ungelesen', () => bulkRead(false)),
    act('tag', 'Serie', () => openSeriesSheet(comics.filter(c => selected.has(c.key)), endSelect)),
    act('x', 'Entfernen', bulkRemove, 'danger'),
    CAN_REMEMBER ? act('trash-2', 'Datei löschen', bulkDelete, 'danger') : act('trash-2', 'Vormerken', bulkTrash),
    el('button', { class: 'tool-text primary', type: 'button', onclick: endSelect }, icon('circle-check'), 'Fertig'));
}
function startSelect() { state.select = true; selected.clear(); closeSheet(); closeLpop(); selectModeChanged(); }
function endSelect() { state.select = false; selected.clear(); selectModeChanged(); }
async function bulkRead(read) {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length) return;
  if (!read && list.some(c => c.lastRead > 0) && !confirm(`Lesestand von ${comicsN(list.length)} zurücksetzen?\nDie Seitenzahl, bei der du aufgehört hast, geht dabei verloren.`)) return;
  endSelect();
  await setReadUndoable(list, read, `${comicsN(list.length)} als ${read ? 'gelesen' : 'ungelesen'} markiert`);
}
async function bulkRemove() {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length) return;
  state.select = false;
  selected.clear();
  await removeComics(list);
}

// ---------------------------------------------------------------- Dateien löschen
// Am PC löscht die App selbst (gemerkter Ordner). iPad, iPhone und Android geben einer Web-App kein Schreibrecht:
// dort merkt man vor, löscht im Dateimanager, und beim nächsten Ordner-Wählen verschwindet, was fehlt.

/** Weg der Datei unterhalb des gemerkten Ordners, oder null. */
function pathInFolder(c) {
  const file = handles.get(c.key), path = (file && file.webkitRelativePath) || '';
  return savedDir && path.startsWith(savedDir.name + '/') ? path.split('/').slice(1) : null;
}
const canDelete = c => CAN_REMEMBER && !!pathInFolder(c);

function askDelete(list) {
  const one = list.length === 1;
  openSheet('Datei löschen',
    el('p', {}, `${one ? 'Diese Datei wird' : `Diese ${list.length} Dateien werden`} endgültig aus dem Ordner „${savedDir.name}“ gelöscht. ${one ? 'Sie kommt' : 'Sie kommen'} nicht in den Papierkorb, „Rückgängig“ gibt es nicht.`),
    el('div', { class: 'chapters' }, ...list.map(c => el('div', { class: 'removed-row' },
      el('span', { class: 'removed-text' }, el('strong', {}, c.name), el('span', { class: 'muted small' }, pathInFolder(c).slice(0, -1).join(' › ') || savedDir.name))))),
    el('button', { class: 'btn danger with-icon', type: 'button', onclick: () => deleteFiles(list) }, icon('trash-2'), 'Endgültig löschen'));
}

async function deleteFiles(list) {                          // synchron aus einem Tippen starten (Schreibrecht braucht eine Geste)
  const dir = savedDir;
  const granted = await folderWritable(dir).catch(() => false);
  closeSheet();
  if (!granted) { toast('Ohne Schreibrecht kann die App nichts löschen.', { error: true }); return; }
  const gone = [], failed = [];
  for (const c of list) {
    try {
      const parts = pathInFolder(c);
      if (!parts) throw new Error('nicht verbunden');
      await removeFile(dir, parts, file => fileKey(file) === c.key);
      gone.push(c);
      handles.delete(c.key);
      await deleteComic(c.key).catch(dbFail);
      dlog(`Datei gelöscht: ${parts.join('/')}`);
    } catch (e) {
      failed.push(c);
      dlog(`Löschen ging nicht: ${c.name}: ${(e && e.message) || e}`, 'warn');
    }
  }
  const keys = new Set(gone.map(c => c.key));
  comics = comics.filter(c => !keys.has(c.key));
  if (state.select) endSelect();
  render();
  const what = gone.length === 1 ? `„${shortTitle(gone[0].title)}“` : comicsN(gone.length);
  if (failed.length) toast(`${gone.length ? `${what} gelöscht. ` : ''}${failed.length === 1 ? `„${shortTitle(failed[0].title)}“` : comicsN(failed.length)} ließ sich nicht löschen. Näheres im Protokoll.`, { error: true, sticky: true });
  else if (gone.length) toast(`${what} gelöscht.`);
}

function bulkDelete() {
  const list = comics.filter(c => selected.has(c.key));
  const can = list.filter(canDelete);
  if (!can.length) { toast('Keine der gewählten Dateien ist verbunden. Erst den Ordner verbinden.', { error: true }); return; }
  askDelete(can);
}

async function setTrash(list, on) {
  for (const c of list) { if (on) c.trash = true; else delete c.trash; }
  await Promise.all(list.map(c => putComic(c).catch(dbFail)));
  render();
  if (!on) return;
  toast(`${list.length === 1 ? `„${shortTitle(list[0].title)}“` : comicsN(list.length)} zum Löschen vorgemerkt. Die Liste steht unter „Mehr“.`,
    { action: { icon: 'undo-2', label: 'Rückgängig', run: () => setTrash(list, false) } });
}

async function bulkTrash() {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length) return;
  endSelect();
  await setTrash(list, true);
}

const trashList = () => comics.filter(c => c.trash).sort((a, b) => collator.compare(`${a.folder || ''}/${a.name}`, `${b.folder || ''}/${b.name}`));

// iPad und iPhone: Ein selbst angelegter Kurzbefehl darf, was die Web-App nicht darf. Er bekommt je Zeile einen Pfad im Comic-Ordner.
const SHORTCUT = 'Comic-Papierkorb';      // ohne Umlaut: aus einem Dateinamen übernimmt macOS „ö“ zerlegt, der Aufruf findet es dann nicht
function folderPath(c) {
  const file = handles.get(c.key), rel = (file && file.webkitRelativePath) || '';
  if (rel) return rel.split('/').slice(1).join('/');
  const root = localStorage.getItem('cr.folder');          // ohne Unterordner steht im Datensatz der Ordner selbst
  return c.folder && c.folder !== root ? `${c.folder.split(' › ').join('/')}/${c.name}` : c.name;
}
// Über das Teilen-Menü läuft der Kurzbefehl, ohne die App zu verlassen (eine shortcuts://-Adresse öffnet „Kurzbefehle“).
async function shareToShortcut(list) {                        // synchron aus einem Tippen starten (Teilen braucht eine Geste)
  try { await navigator.share({ text: list.map(folderPath).join('\n') }); }
  catch (e) {
    if (e && e.name === 'AbortError') return;
    dlog(`Teilen ging nicht: ${(e && e.message) || e}`, 'warn');
    toast('Teilen ging nicht. Nutze „Liste kopieren“.', { error: true });
  }
}

/** Zugeklappter Abschnitt wie in der Hilfe, für alles, was man nur selten braucht. */
function fold(title, ...nodes) {
  const body = el('div', { hidden: '' }, ...nodes);
  const head = el('button', { type: 'button', 'aria-expanded': 'false', onclick: () => {
    body.hidden = !body.hidden;
    head.setAttribute('aria-expanded', String(!body.hidden));
    head.lastChild.replaceWith(icon(body.hidden ? 'chevron-right' : 'chevron-down'));
  } }, el('span', {}, title), icon('chevron-right'));
  return el('section', { class: 'help-part fold' }, el('h3', {}, head), body);
}

// Die Datei ist auf einem Mac signiert (tools/kurzbefehl.py), sonst nimmt iPadOS sie nicht an.
const shortcutSetup = () => fold('Kurzbefehl einrichten (nur einmal)',
  el('a', { class: 'btn with-icon', href: 'kurzbefehl/comics-loeschen.shortcut', download: `${SHORTCUT}.shortcut` }, icon('download'), 'Kurzbefehl installieren'),
  el('ol', {}, ...['Datei öffnen und „Kurzbefehl hinzufügen“ antippen',
    'Schritt „Ordner auswählen“ entfernen, bei „Datei aus …“ den Comic-Ordner wählen',
    'Unter ⓘ „Im Teilen-Menü anzeigen“ einschalten',
    'Mit der Kopie eines Comics probieren'].map(t => el('li', {}, t))),
  el('p', { class: 'muted small' }, 'Endet die Datei auf „.html“, lösche diese Endung in der Dateien-App. Bricht das Löschen ab: Einstellungen › Kurzbefehle › Erweitert, Löschen ohne Bestätigung erlauben (gilt für alle Kurzbefehle).'));

function openTrash(shared = []) {                            // shared: eben an den Kurzbefehl übergeben
  const list = trashList();
  if (!list.length) { openSheet('Zum Löschen vorgemerkt', el('p', { class: 'muted small' }, 'Nichts vorgemerkt.')); return; }
  const sent = shared.filter(c => c.trash && comics.includes(c));
  const shortcut = APPLE && !!navigator.share;
  const where = APPLE ? 'in der Dateien-App' : 'im Dateimanager';
  const text = () => list.map(c => `${c.folder ? c.folder + ' › ' : ''}${c.name}`).join('\n');
  const byHand = [
    el('p', { class: 'muted small' }, `${shortcut ? 'Die' : 'Die App darf hier keine Dateien löschen. Die'} Dateien ${where} löschen, dann den Ordner erneut wählen: Was fehlt, verschwindet auch aus der Bibliothek.`),
    el('button', { class: 'btn with-icon', type: 'button', onclick: async () => {
      try { await navigator.clipboard.writeText(text()); toast('Liste kopiert.'); } catch { toast('Kopieren ging nicht.', { error: true }); }
    } }, icon('files'), 'Liste kopieren'),
  ];
  openSheet('Zum Löschen vorgemerkt',
    el('div', { class: 'chapters' }, ...list.map(c => el('div', { class: 'removed-row' },
      el('span', { class: 'removed-text' }, el('strong', {}, c.name), el('span', { class: 'muted small' }, c.folder || localStorage.getItem('cr.folder') || '')),
      el('button', { class: 'btn', type: 'button', onclick: async () => { await setTrash([c], false); openTrash(); } }, 'Doch behalten')))),
    // Die App erfährt nicht, ob der Kurzbefehl gelöscht hat: nachfragen statt raten
    sent.length ? el('p', {}, 'Sind die Dateien gelöscht? Die App kann das nicht selbst sehen.') : null,
    sent.length ? el('button', { class: 'btn primary with-icon', type: 'button', onclick: () => confirmDeleted(sent) }, icon('check'), 'Ja, aus der Bibliothek entfernen') : null,
    shortcut ? el('button', { class: sent.length ? 'btn with-icon' : 'btn primary with-icon', type: 'button', onclick: () => { shareToShortcut(list); openTrash(list); } }, icon('trash-2'), `${comicsN(list.length)} mit Kurzbefehl löschen`) : null,
    shortcut ? el('p', { class: 'muted small' }, `Im Teilen-Menü „${SHORTCUT}“ wählen.`) : null,
    ...(shortcut ? [el('div', {}, shortcutSetup(), fold('Ohne Kurzbefehl löschen', ...byHand))] : byHand));
}

/** Nach dem Wählen des ganzen Ordners: vorgemerkte Comics, deren Datei fehlt, sind gelöscht. */
async function dropDeleted(pickedKeys) {
  const known = comics.filter(c => !c.trash);
  if (known.length && !known.some(c => pickedKeys.has(c.key))) return 0;   // gleicher Name, aber nicht unser Ordner
  const gone = comics.filter(c => c.trash && !pickedKeys.has(c.key));
  if (gone.length) await forget(gone);
  return gone.length;
}

/** Comics, deren Datei gelöscht ist, aus der Bibliothek nehmen (nicht in die Liste „Entfernte“). */
async function forget(list) {
  for (const c of list) { handles.delete(c.key); await deleteComic(c.key).catch(dbFail); dlog(`Vorgemerkt und gelöscht: ${c.name}`); }
  const keys = new Set(list.map(c => c.key));
  comics = comics.filter(c => !keys.has(c.key));
}

async function confirmDeleted(list) {
  const linked = list.filter(c => handles.has(c.key)).map(c => [c.key, handles.get(c.key)]);
  await forget(list);
  closeSheet();
  render();
  toast(list.length === 1 ? `„${shortTitle(list[0].title)}“ aus der Bibliothek entfernt` : `${comicsN(list.length)} aus der Bibliothek entfernt`,
    { action: { icon: 'undo-2', label: 'Rückgängig', run: () => { for (const [key, file] of linked) handles.set(key, file); restoreComics(list).then(fillRestored); } } });
}

// Einige Comics haben eine Datei, andere nicht: gelöscht, verschoben oder nicht mitgewählt
function openUnlinked() {
  const list = comics.filter(c => !handles.has(c.key)).sort((a, b) => collator.compare(`${a.folder || ''}/${a.name}`, `${b.folder || ''}/${b.name}`));
  openSheet('Comics ohne Datei',
    el('p', { class: 'muted small' }, 'Für diese Comics hat die App keine Datei. „Entfernen“ nimmt nur den Eintrag aus der Bibliothek, keine Datei. Zurückholen geht unter „Mehr → Entfernte Comics“.'),
    el('div', { class: 'chapters' }, ...list.map(c => el('div', { class: 'removed-row' },
      el('span', { class: 'removed-text' }, el('strong', {}, c.name), el('span', { class: 'muted small' }, c.folder || localStorage.getItem('cr.folder') || '')),
      el('button', { class: 'btn', type: 'button', onclick: async () => {
        await removeComics([c]);
        if (!comics.some(x => !handles.has(x.key))) { closeSheet(); return; }   // leeres Blatt läge am iPhone unter der Meldung
        const body = $('#libSheet .sheet-body'), at = body.scrollTop;
        openUnlinked();
        body.scrollTop = at;                                                      // an derselben Stelle weitermachen
      } }, 'Entfernen')))),
    list.length > 1 ? el('button', { class: 'btn with-icon', type: 'button', onclick: () => askRemove(list) }, icon('x'), `Alle ${list.length} entfernen`) : null);
}

function askRemove(list) {                                   // viele auf einmal: erst fragen
  openSheet(`${comicsN(list.length)} entfernen?`,
    el('p', {}, 'Nur die Einträge verschwinden aus der Bibliothek. Keine Datei wird gelöscht.'),
    el('p', { class: 'muted small' }, 'Zurückholen kannst du sie unter „Mehr → Entfernte Comics“.'),
    el('button', { class: 'btn danger with-icon', type: 'button', onclick: async () => { closeSheet(); await removeComics(list); } }, icon('x'), `${comicsN(list.length)} entfernen`));
}

// ---------------------------------------------------------------- Entfernte Comics
// Entfernte bleiben auch beim nächsten Verbinden draußen und lassen sich zurückholen (ohne Cover und RAR-Index gespeichert).
const REMOVED_KEY = 'cr.removed';
function getRemoved() { try { const list = JSON.parse(localStorage.getItem(REMOVED_KEY) || '[]'); return Array.isArray(list) ? list : []; } catch { return []; } }
function setRemoved(list) { try { localStorage.setItem(REMOVED_KEY, JSON.stringify(list)); } catch (e) { dbFail(e); } }

async function removeComics(list) {
  const gone = [];
  for (const c of list) {
    try { await deleteComic(c.key); gone.push(c); } catch (e) { dbFail(e); break; }
  }
  const keys = new Set(gone.map(c => c.key)), t = Date.now();
  comics = comics.filter(c => !keys.has(c.key));          // die Datei bleibt verbunden: "Rückgängig" ist sofort lesbar
  setRemoved([...getRemoved().filter(r => !keys.has(r.key)), ...gone.map(({ coverData, index, cover, isNew, ...rest }) => ({ ...rest, removed: t }))]);
  dlog(`Entfernt: ${gone.length} Comics`);
  render();
  if (gone.length) toast(gone.length === 1 ? `„${shortTitle(gone[0].title)}“ entfernt` : `${comicsN(gone.length)} entfernt`,
    { action: { icon: 'undo-2', label: 'Rückgängig', run: () => restoreComics(gone).then(fillRestored) } });
}

async function restoreComics(records) {
  const keys = new Set(records.map(r => r.key));
  for (const { removed, ...rec } of records) {
    if (comics.some(c => c.key === rec.key)) continue;
    rec.coverData = rec.coverData || null;
    comics.push(rec);                                     // vor dem Speichern: ein zweiter Tipp sieht es schon
    await putComic(rec).catch(dbFail);
  }
  setRemoved(getRemoved().filter(r => !keys.has(r.key)));
  render();
}

/** Cover für Zurückgeholte im Hintergrund nachholen, falls die Dateien verbunden sind; währenddessen gilt die Sperre eines Imports. */
async function fillRestored() {
  if (importing) return;
  importing = true;
  cancelled = false;
  try { await backfillMeta(); } finally { importing = false; }
  render();
}

function openRemoved() {
  const list = getRemoved().sort((a, b) => b.removed - a.removed);
  const back = async items => { await restoreComics(items); openRemoved(); fillRestored(); };
  openSheet('Entfernte Comics',
    el('p', { class: 'muted small' }, list.length ? 'Sie bleiben auch beim nächsten Verbinden draußen. Die Dateien selbst sind unverändert.' : 'Nichts entfernt.'),
    list.length ? el('div', { class: 'chapters' }, ...list.map(r => el('div', { class: 'removed-row' },
      el('span', { class: 'removed-text' }, el('strong', {}, shortTitle(r.title || r.name)), el('span', { class: 'muted small' }, `${ago(r.removed || Date.now())} entfernt`)),
      el('button', { class: 'btn', type: 'button', onclick: () => back([r]) }, icon('undo-2'), 'Zurückholen')))) : null,
    list.length > 1 ? el('button', { class: 'btn', type: 'button', onclick: () => back(list) }, 'Alle zurückholen') : null);
}

function setReadMode(mode) {
  state.readMode = mode;
  localStorage.setItem('cr.readMode', mode);
  render();
}

function openHelp() {
  let parts = 0;                                             // nur das erste Thema ist offen
  const part = (title, ...items) => {
    const list = el('ul', { hidden: parts ? '' : null }, ...items.map(([lead, text]) => el('li', {}, lead ? el('strong', {}, lead + ' ') : null, text)));
    const head = el('button', { type: 'button', 'aria-expanded': String(!parts), onclick: () => {
      list.hidden = !list.hidden;
      head.setAttribute('aria-expanded', String(!list.hidden));
      head.lastChild.replaceWith(icon(list.hidden ? 'chevron-right' : 'chevron-down'));
    } }, el('span', {}, title), icon(parts ? 'chevron-right' : 'chevron-down'));
    parts++;
    return el('section', { class: 'help-part' }, el('h3', {}, head), list);
  };
  const errors = logStats().error;
  openSheet('Hilfe',
    el('div', { class: 'help-grid' },
      part('Comics verbinden',
        ['Ordner wählen:', 'Mehr → „Ordner wählen“ oder in der Hinweiszeile „Ordner verbinden“. Den Comic-Ordner auswählen. Es wird nichts kopiert, die App liest die Dateien nur beim Lesen.'],
        ['Nach jedem Neustart:', (CAN_REMEMBER ? 'Edge und Chrome merken sich den Ordner. Fragt der Browser, tippe „Ordner verbinden“ und erlaube den Zugriff bei jedem Besuch.' : `den Ordner einmal erneut wählen. ${APPLE ? 'Safari' : 'Der Browser'} erlaubt keinen dauerhaften Zugriff.`) + ' Fortschritt, Cover und Einstellungen bleiben erhalten.'],
        ['Neue und umbenannte Comics:', 'Ordner erneut wählen. Neue werden eingelesen, bekannte nur wieder verbunden. Umbenannte Dateien erkennt die App an der Dateigröße, der Lesestand bleibt.'],
        ['Formate:', 'CBZ, ZIP, CBR (RAR4 und RAR5) und PDF. Solide oder verschlüsselte RAR-Archive gehen nicht, sie stehen dann unter Mehr → „Nicht lesbare Dateien“.'],
        APPLE ? ['iCloud:', 'Liegt eine Datei nur in der Cloud, lädt iOS sie erst beim Lesen, das dauert bei 1–2 GB eine Weile. Die App zeigt dann „wird aus iCloud geladen“ mit einer Zeit und den Knopf „Überspringen“. Am sichersten: in der Dateien-App den Ordner lange drücken → „Jetzt laden“ und warten, dann erst verbinden. Während des Einlesens bleibt der Bildschirm an.']
        : ANDROID ? ['Speicherort:', 'Die Comics müssen auf dem Gerät oder auf der SD-Karte liegen. Dauert eine Datei lange, erscheint der Knopf „Überspringen“.']
        : ['Cloud-Ordner:', `Liegt eine Datei nur in der Cloud (iCloud, OneDrive), wird sie erst beim Lesen geladen. Am sichersten vorher: ${LOAD_TIP}`]),
      part('Bibliothek',
        ['Weiterlesen:', 'oben bis zu drei Karten, eine pro Serie: das angefangene Comic oder, wenn du einen Band fertig hast, „Als Nächstes“. Alle angefangenen zeigt der Filter „Angefangen“.'],
        ['Filter und Suche:', 'Alle, Neu, Ungelesen, Angefangen, Gelesen. „Neu“ erscheint, wenn beim Ordner-Verbinden neue Comics dazugekommen sind (bis du sie öffnest oder unter Mehr die Markierung entfernst). Die Suche findet Titel, Dateiname, Serie und Ordner.'],
        ['Gelesen:', 'der Verlauf, nach dem Datum, an dem du fertig warst. Ein Comic antippen klappt Seiten aus dem Heft auf. Eine Seite antippen liest ab dort, ohne den Lesestand zu ändern; „Nochmal lesen“ beginnt wirklich von vorn.'],
        ['Serien:', 'stehen nebeneinander. Passt eine nicht mehr in die Reihe, läuft sie in der nächsten mit „Forts.“ weiter. Den Namen antippen klappt sie zu, „Zuklappen“ oben klappt alle zu.'],
        ['Darstellung:', 'Raster oder Liste, Größe von Winzig bis Groß, Sortierung, Gruppieren nach Ordner, Serie, Status, Format oder A–Z, gelesene Comics zeigen, abdunkeln oder ausblenden, Hell/Dunkel (System, Hell oder Dunkel; der Reader bleibt immer dunkel).'],
        ['Auswählen:', 'Comics antippen oder bei einer Serie „Alle wählen“, dann oben Als gelesen, Als ungelesen, Serie oder Entfernen.'],
        ['Einzelnes Comic:', '„⋯“ unter dem Cover oder lang drücken: gelesen/ungelesen, wieder bei Seite 1, Serie ändern, entfernen.'],
        ['Entfernen:', 'die Datei bleibt unverändert. Direkt danach „Rückgängig“, später Mehr → „Entfernte Comics“. Entfernte bleiben auch beim nächsten Verbinden draußen.'],
        CAN_REMEMBER ? ['Datei löschen:', '„⋯“ → „Datei löschen …“ oder in der Auswahl. Die Datei ist dann endgültig weg, ohne Papierkorb. Der Browser fragt nach dem Schreibrecht für den Ordner.']
          : ['Zum Löschen vormerken:', `die App darf hier keine Dateien löschen. „⋯“ → „Zum Löschen vormerken“, die Liste steht unter Mehr.${APPLE ? ' Dort gibt „Mit Kurzbefehl löschen“ die Liste über das Teilen-Menü an einen Kurzbefehl, den du einmal installierst. Oder lösche' : ' Lösche'} die Dateien ${APPLE ? 'in der Dateien-App' : 'im Dateimanager'} und wähle den Ordner erneut: Was fehlt, verschwindet aus der Bibliothek.`]),
      part('Serien und Gruppen',
        ['Automatisch:', 'Bei „Gruppieren nach Serie“ fasst die App Schreibvarianten („Event Horizon - Inferno“ und „Event Horizon: Inferno“), Zusätze wie „Part Two“ und einzelne Tippfehler selbst zusammen.'],
        ['Von Hand:', '„Serie“ in der Auswahl (eine ganze Serie zuerst mit „Alle wählen“) oder „Serie ändern“ im Menü eines Comics. Einen vorhandenen Namen wählen führt Serien zusammen, „Automatisch“ hebt die Zuweisung auf.'],
        ['Gruppen aufräumen:', 'Unter Mehr. Zeigt Vorschläge, die du zusammenführen oder getrennt lassen kannst.'],
        ['Reihenfolge:', 'Innerhalb einer Serie nach Bandnummer, sonst nach Name.']),
      part('Lesen',
        ['Blättern:', 'Rand links oder rechts antippen oder wischen. Bei vergrößerter Seite scrollt das Antippen erst weiter.'],
        ['Leisten und Zoom:', 'Mitte antippen blendet Leisten ein und aus. Doppeltippen zoomt, zwei Finger zoomen frei, ein Finger verschiebt. Beim Umblättern bleibt der Zoom erhalten, die nächste Seite beginnt links oben (bei Manga rechts oben). Ganz herauszoomen setzt zurück.'],
        ['Schließen:', 'langes Wischen nach unten oder „Bibliothek“ oben links.'],
        ['Untere Leiste:', 'Übersicht (Vorschaubilder, nicht bei CBR), Kapitel, Anpassen, Doppelseite, Richtung, Ränder.'],
        ['Anpassen:', 'Füllen (Standard, Seite wird bis 15 % gestreckt, bleibt ganz sichtbar), Ganze Seite oder Breite. Gilt je Serie.'],
        ['Doppelseite:', 'Auto zeigt zwei Seiten nur im Querformat. Richtung „nach links“ ist für Manga (je Serie). Ränder schneidet weiße oder schwarze Ränder ab.'],
        ['Springen:', 'auf „12 / 48“ tippen und die Seitenzahl eintippen, oder den Schieber ziehen (hältst du an, siehst du die Seite). Nach einem Sprung erscheint oben links kurz „Seite N“, damit kommst du zurück.'],
        ['Bildschirm:', 'Beim Lesen bleibt der Bildschirm an. Nach 20 Minuten ohne Eingabe darf er wieder ausgehen.'],
        ['Letzte Seite:', 'Noch einmal tippen oder weiterblättern: am Rand erscheint der nächste Band, antippen öffnet ihn. „Bibliothek“ führt zurück. Das „?“ oben im Reader erklärt alle Symbole.']),
      part('Sicherung und Daten',
        ['Wo liegt was:', `Fortschritt, Cover und Einstellungen liegen nur im Speicher ${APPLE ? 'von Safari' : 'dieses Browsers'} auf diesem Gerät. Die Comics bleiben ${APPLE ? 'in iCloud' : 'in deinem Ordner'}. Ein anderes Gerät hat eine eigene, leere Bibliothek.`],
        ['Risiko:', (APPLE ? 'Bei knappem Speicher kann iOS Websitedaten löschen.' : 'Löschst du die Websitedaten im Browser, gehen sie verloren.') + ' Dann sind Lesestand und Serien weg, die Comics nicht.'],
        ['Sicherung speichern:', 'Mehr → „Sicherung speichern“ legt Lesestand, Serien und Einstellungen als kleine Datei ab (ohne Cover und Comics), die du in deiner Cloud sichern kannst.' + (!APPLE && window.showSaveFilePicker ? ' Du wählst, wohin; am besten in den Comic-Ordner.' : '') + ' Ein Punkt an „Mehr“ zeigt, dass Neues ungesichert ist; nach zwei Wochen kommt eine Hinweiszeile.'],
        ['Einspielen:', 'Mehr → „Sicherung einspielen“. Liegt die Datei „comicreader-backup.json“ im Comic-Ordner, wird sie beim Ordner wählen automatisch eingespielt.'],
        ['Vollbild:', APPLE ? 'In Safari Teilen → „Zum Home-Bildschirm“, dann startet die App ohne Safari-Leisten.' : 'Im Browser-Menü „App installieren“ oder „Zum Startbildschirm hinzufügen“, dann startet die App ohne Browser-Leisten.']),
      part('Updates und Probleme',
        ['Update:', 'Die App prüft bei jedem Öffnen. Ist noch nichts verbunden, lädt sie die neue Version selbst. Sind Comics verbunden, erscheint ein gelber Punkt an „Mehr“ und eine Zeile mit „Aktualisieren“. Danach startet die App neu' + (CAN_REMEMBER ? '' : ', du wählst den Ordner einmal erneut') + ' und das zuletzt geöffnete Comic geht auf derselben Seite weiter. Die Version steht unten in der Bibliothek und unter Mehr.'],
        ['Comic öffnet nicht:', 'Der Ordner ist nicht verbunden. Ordner erneut wählen.'],
        ['Fehlersuche:', '„Protokoll öffnen“ unten in dieser Hilfe zeigt, was die App getan hat. „Kopieren“ oder „Teilen“ schickt es weiter.'],
        ['Kein Zugriff auf Dateien:', APPLE ? 'Dateien-App prüfen, ob der Ordner vollständig aus iCloud geladen ist.' : `${ICLOUD_HINT}`])),
    el('button', { class: 'btn help-log', type: 'button', onclick: () => openLog() }, icon('file-text'), errors ? `Protokoll öffnen (${errors} Fehler)` : 'Protokoll öffnen'));
}
const saveCollapsed = () => localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed]));
function groupKeys() {
  if (!isGrouped()) return [];
  const hide = hidingRead();                             // komplett ausgeblendete Gruppen stehen nicht in der Liste
  return groupComics(visibleComics(), state.group)
    .filter(([, items]) => (!hide || items.some(c => !isRead(c))) && !isSingle(items))     // Einzelbände haben nichts zum Zuklappen
    .map(([n]) => state.group + ':' + n);
}

// ---------------------------------------------------------------- Serie zuweisen, Gruppen aufräumen
/** Weist den Comics eine Serie von Hand zu (gilt vor ComicInfo und Dateiname). name = '' setzt auf automatisch zurück. */
async function assignSeries(list, name) {
  name = name.trim().replace(/\s+/g, ' ');
  for (const c of list) {
    if (name) c.seriesManual = name; else delete c.seriesManual;
    await putComic(c).catch(dbFail);
  }
  dlog(`Serie ${name ? `„${name}“ zugewiesen` : 'auf automatisch gesetzt'}: ${list.length} Comics`);
  render();
}

function openSeriesSheet(list, onDone) {
  if (!list.length) return;
  const counts = new Map();
  for (const c of list) { const n = seriesName(c); counts.set(n, (counts.get(n) || 0) + 1); }
  const start = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const input = el('input', { class: 'field', type: 'text', value: start, 'aria-label': 'Name der Serie', enterkeyhint: 'done', autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false' });
  const known = (seriesInfo.entries || []).map(e => e.name);
  const sugg = el('div', { class: 'chapters sugg' });
  let typed = false;                                 // das vorbelegte Feld soll die Liste nicht schon filtern
  const apply = async name => { closeSheet(); await assignSeries(list, name); if (onDone) onDone(); };
  const ok = el('button', { class: 'btn primary', type: 'button', onclick: () => input.value.trim() && apply(input.value) }, 'Zuweisen');
  const refresh = () => {
    const q = typed ? seriesKey(input.value) : '';
    const hits = known.filter(n => n !== input.value.trim() && (!q || seriesKey(n).includes(q) || q.includes(seriesKey(n)))).sort((a, b) => collator.compare(a, b));
    sugg.replaceChildren(...hits.map(n => el('button', { class: 'choice', type: 'button', onclick: () => { input.value = n; typed = true; refresh(); } }, el('strong', {}, n))));
    ok.disabled = !input.value.trim();
  };
  input.addEventListener('input', () => { typed = true; refresh(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && input.value.trim()) apply(input.value); });
  refresh();
  const manual = list.some(c => c.seriesManual);
  openSheet('Serie ändern',
    el('p', { class: 'muted small' }, `${comicsN(list.length)}${list.length === 1 ? `: ${list[0].title}` : ''}. Tippe einen Namen oder wähle eine vorhandene Serie, um zusammenzuführen.`),
    el('label', { class: 'fieldlabel' }, 'Name der Serie', input),
    sugg,
    el('div', { class: 'row two' }, ok, manual ? el('button', { class: 'btn', type: 'button', onclick: () => apply('') }, 'Automatisch') : null));
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

function openMergeSheet() {
  const list = seriesInfo.suggestions;
  const nameOf = k => (seriesInfo.entries.find(e => e.key === k) || {}).name || k;
  const countOf = k => (seriesInfo.entries.find(e => e.key === k) || {}).count || 0;
  const blocks = list.map(sg => {
    const input = el('input', { class: 'field', type: 'text', value: sg.target, 'aria-label': 'Neuer Name der Serie', autocomplete: 'off', spellcheck: 'false' });
    return el('div', { class: 'merge' },
      el('div', { class: 'muted small' }, `${sg.members.length} Serien, ${comicsN(sg.count)}:`),
      el('ul', { class: 'merge-list' }, ...sg.members.map(k => el('li', {}, `${nameOf(k)} `, el('span', { class: 'muted' }, `(${countOf(k)})`)))),
      el('label', { class: 'fieldlabel' }, 'Zusammenführen als', input),
      el('div', { class: 'row two' },
        el('button', { class: 'btn primary', type: 'button', onclick: async () => {
          const name = input.value.trim();
          if (!name) return;
          const keys = new Set(sg.members);
          await assignSeries(comics.filter(c => keys.has(groupKey(seriesName(c)))), name);
          openMergeSheet();
        } }, 'Zusammenführen'),
        el('button', { class: 'btn', type: 'button', onclick: () => {
          let d = []; try { d = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]'); } catch { /* ignorieren */ }
          localStorage.setItem(DISMISSED_KEY, JSON.stringify([...d, sg.id].slice(-300)));
          rebuildSeries(); openMergeSheet();
        } }, 'Getrennt lassen')));
  });
  openSheet('Gruppen aufräumen',
    el('p', { class: 'muted small' }, list.length
      ? 'Diese Serien könnten zusammengehören. Eindeutige Fälle (Schreibvarianten, „Part One“, Tippfehler) legt die App schon von selbst zusammen.'
      : 'Keine Vorschläge. Eindeutige Fälle (Schreibvarianten, „Part One“, Tippfehler) legt die App von selbst zusammen. Einzelne Comics kannst du über ihr Menü oder die Auswahl einer Serie zuweisen.'),
    ...blocks);
  if (!list.length) $('#libSheet').classList.remove('tall');          // ohne Vorschläge kein fast leeres Riesenfenster
}

// ---------------------------------------------------------------- Protokoll anzeigen, kopieren, teilen
function logText(which) {
  const head = [`Comic Reader ${BUILD}`, navigator.userAgent, `${innerWidth}x${innerHeight}, ${navigator.standalone ? 'Home-Bildschirm' : 'Browser'}`,
    `Sitzung ${sessionId} (${which === 'previous' ? 'vorherige' : 'diese'}), ${new Date().toLocaleString('de-DE')}`, ''];
  return head.concat(getLog(which)).join('\n');
}
function openLog(which = 'current') {
  const st = logStats(which), lines = getLog(which);
  const box = el('pre', { class: 'logbox', tabindex: '0' }, lines.slice(-250).join('\n') || '(leer)');
  const act = (name, label, fn, cls = '') => el('button', { class: 'btn ' + cls, type: 'button', onclick: fn }, icon(name), label);
  openSheet('Protokoll',
    segRow('Sitzung', which, [['current', 'Diese'], ['previous', 'Vorherige']], v => openLog(v)),
    el('p', { class: 'muted small' }, `${st.lines} Zeilen, ${st.warn} Warnungen, ${st.error} Fehler. Es bleibt auf diesem Gerät, solange du es nicht teilst. Dateinamen deiner Comics können darin vorkommen.`),
    box,
    el('div', { class: 'row two' },
      act('files', 'Kopieren', async () => {
        try { await navigator.clipboard.writeText(logText(which)); toast('Protokoll kopiert.'); } catch { toast('Kopieren ging nicht. Nutze „Teilen“.', { error: true }); }
      }),
      act('upload', 'Teilen', async () => {
        const file = new File([logText(which)], 'comicreader-protokoll.txt', { type: 'text/plain' });
        try { await shareOrDownload(file, 'Comic-Reader Protokoll'); }
        catch (e) { if (!e || e.name !== 'AbortError') toast('Teilen ging nicht: ' + ((e && e.message) || e), { error: true }); }
      }),
      act('x', 'Leeren', () => { clearLog(); openLog(which); }, 'danger')));
  box.scrollTop = box.scrollHeight;
}

// Dateien, die nicht importiert werden konnten (z. B. solide RAR-Archive), bleiben dauerhaft einsehbar
const PROBLEMS_KEY = 'cr.problems';
function getProblems() { try { return JSON.parse(localStorage.getItem(PROBLEMS_KEY) || '[]'); } catch { return []; } }
function setProblems(list) { localStorage.setItem(PROBLEMS_KEY, JSON.stringify(list.slice(-200))); }
function addProblem(file, reason) {
  setProblems([...getProblems().filter(p => p.name !== file.name), { name: file.name, size: file.size, reason, t: Date.now() }]);
}
function clearProblem(name) {
  const list = getProblems();
  if (list.some(p => p.name === name)) setProblems(list.filter(p => p.name !== name));
}
function openProblems() {
  const list = getProblems();
  openSheet('Nicht lesbare Dateien',
    el('p', { class: 'muted small' }, `Diese Dateien konnten nicht gelesen werden oder wurden übersprungen. Nicht geladen oder offline: ${LOAD_TIP} Dann den Ordner erneut verbinden. Solide oder verschlüsselte RAR-Archive lassen sich mit dem PC-Skript tools/cbr2cbz.mjs verlustfrei in CBZ umpacken.`),
    el('div', { class: 'chapters' }, ...list.map(p => el('div', { class: 'problem' },
      el('strong', {}, p.name), el('span', { class: 'muted small' }, [p.size ? sizeText(p.size) : '', p.reason].filter(Boolean).join(' · '))))),
    el('button', { class: 'btn', type: 'button', onclick: () => { setProblems([]); closeSheet(); } }, 'Liste leeren'));
}

// ---------------------------------------------------------------- Import
let markNewImports = false;      // gesetzt, wenn die Bibliothek schon Comics hatte: dann sind neue Dateien "Neu"

class SkippedError extends Error {}
class SaveError extends Error {}                 // die Datei war lesbar, nur das Speichern im Browser ging nicht
let storageFull = false;
const saveNew = rec => putComic(rec).catch(e => {
  storageFull = !!e && e.name === 'QuotaExceededError';
  dlog(`Speichern fehlgeschlagen: ${(e && e.name) || ''} ${(e && e.message) || e}`, 'error');
  throw new SaveError(storageFull ? 'Der Speicher des Browsers ist voll. Das Comic wurde nicht gespeichert.' : 'Speichern im Browser fehlgeschlagen.');
});
const SLOW_AFTER_S = 4;          // so lange darf eine Datei brauchen, bevor der iCloud-Hinweis erscheint
const sizeText = bytes => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`;
let skipNow = null, cancelled = false;
$('#skipBtn').addEventListener('click', () => skipNow && skipNow());
$('#cancelBtn').addEventListener('click', () => { cancelled = true; dlog('Einlesen abgebrochen'); if (skipNow) skipNow(); });

/**
 * Führt die Arbeit an einer Datei aus. Dauert sie länger als ein paar Sekunden (iCloud lädt die Datei erst beim Lesen),
 * erscheint ein Hinweis mit Sekundenzähler und der Knopf „Überspringen“. Überspringen wirft SkippedError und setzt ctx.skipped,
 * damit die liegengebliebene Arbeit im Hintergrund nichts mehr speichert.
 */
async function withSlowHint(verb, i, n, file, work) {
  const ctx = { skipped: false };
  const base = `${verb} ${i + 1} von ${n}: ${file.name}`;
  const t0 = now();
  const btn = $('#skipBtn');
  const skip = new Promise((_, reject) => { skipNow = () => { ctx.skipped = true; reject(new SkippedError('übersprungen')); }; });
  skip.catch(() => {});
  showProgress(base, i / n);
  const tick = setInterval(() => {
    const s = Math.round((now() - t0) / 1000);
    if (s < SLOW_AFTER_S) return;
    btn.hidden = false;
    showProgress(`${APPLE ? 'Wird aus iCloud geladen' : 'Datei wird geladen'} … ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (${sizeText(file.size)}): ${file.name}`, i / n);
  }, 1000);
  try { return await Promise.race([work(ctx), skip]); }
  finally { clearInterval(tick); skipNow = null; btn.hidden = true; }
}

// Lesefehler, wenn die Datei nur in der Cloud liegt und nicht geladen werden kann
const LOAD_TIP = APPLE ? 'In der Dateien-App den Ordner lange drücken → „Jetzt laden“ oder „Geladen behalten“.'
  : ANDROID ? 'Liegt sie vollständig auf dem Gerät?'
  : 'Im Explorer den Ordner rechts anklicken → „Immer auf diesem Gerät beibehalten“.';
const ICLOUD_HINT = `Datei nicht geladen oder offline. ${LOAD_TIP}`;
const NOT_LOADED = APPLE ? 'noch nicht aus iCloud geladen' : 'noch nicht geladen';
function readReason(e) {
  if (e instanceof UnsupportedComicError || e instanceof SaveError) return e.message;
  if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return ICLOUD_HINT;
  dlog(`Unbekannter Lesefehler: ${(e && e.message) || e}`, 'warn');          // Wortlaut der Bibliotheken ist englisch: nur ins Protokoll
  return 'Die Datei ließ sich nicht lesen. Vielleicht ist sie beschädigt oder nicht vollständig geladen.';
}

const openFailed = (rec, e, retry) => toast(`${shortTitle(rec.title)}: ${readReason(e)}`, { error: true, sticky: true, action: { icon: 'rotate-ccw', label: 'Erneut versuchen', run: retry } });

async function importFile(file, ctx = { skipped: false }) {
  const t0 = now();
  const comic = await openComic(file);
  dlog(`Import: ${file.name} (${(file.size / 1048576).toFixed(0)} MB) geöffnet in ${ms(t0)}`);
  try {
    if (ctx.skipped) throw new SkippedError('übersprungen');
    const t1 = now();
    // Ist die erste Seite defekt, die nächsten versuchen; sonst ohne Cover importieren (Nachbearbeiten holt es später nach)
    let coverData = null;
    for (let i = 0; i < Math.min(3, comic.pageCount) && !coverData; i++) {
      try { coverData = await makeCoverData(await comic.getPage(i)); }
      catch (e) { dlog(`Import: Cover von Seite ${i + 1} nicht möglich: ${(e && e.message) || e}`, 'warn'); }
    }
    dlog(`Import: Cover ${coverData ? 'erzeugt' : 'fehlt'} in ${ms(t1)}, gesamt ${ms(t0)}`);
    const meta = await comic.readMeta();
    if (ctx.skipped) throw new SkippedError('übersprungen');
    const rec = {
      key: fileKey(file), name: file.name, size: file.size,
      title: comic.title || metaTitle(meta) || titleFromName(file.name),
      format: comic.format, pages: comic.pageCount, chapters: comic.chapters || [],
      page: 0, lastRead: 0, added: Date.now(), coverData, metaChecked: true, ...(markNewImports ? { isNew: true } : {}),
      index: comic.index || null,         // RAR: Kopfdaten-Index, damit das Öffnen nicht erneut alle Header liest
    };
    applyMeta(rec, meta);
    await saveNew(rec);
    if (!comics.some(c => c.key === rec.key)) comics.push(rec);
    return rec;
  } finally {
    await comic.close();
  }
}

// ComicInfo.xml: Serie und Bandnummer verbessern die Gruppierung, Manga-Flag stellt die Leserichtung vor
function applyMeta(rec, meta) {
  rec.metaChecked = true;
  if (!meta) return;
  if (meta.series) rec.series = meta.series;
  if (meta.number != null) rec.number = meta.number;
  if (meta.manga) rec.manga = true;
}

const needsBackfill = c => !c.metaChecked || !c.coverData;

/** Bereits importierte Comics: fehlende Metadaten (ComicInfo) und fehlende oder kaputte Covers nachholen, sobald verbunden. */
async function backfillMeta() {
  const todo = comics.filter(c => needsBackfill(c) && handles.has(c.key));
  if (!todo.length) return;
  dlog(`Nachbearbeiten: ${todo.length} Comics (Metadaten/Covers)`);
  for (const [i, rec] of todo.entries()) {
    if (cancelled) break;
    let ok = false;
    try {
      await withSlowHint('Ergänze', i, todo.length, { name: rec.name, size: rec.size }, async ctx => {
        const comic = await openComic(handles.get(rec.key), { index: rec.index });
        try {
          if (!rec.metaChecked) { const meta = await comic.readMeta(); if (!ctx.skipped) applyMeta(rec, meta); }
          if (!rec.coverData) { const cover = await makeCoverData(await comic.getPage(0)); if (!ctx.skipped) rec.coverData = cover; }
          ok = !ctx.skipped;
        } finally { await comic.close(); }
      });
    } catch (e) {
      ok = false;
      dlog(e instanceof SkippedError ? `Nachbearbeiten übersprungen: ${rec.name}` : `Nachbearbeiten-Fehler: ${rec.name}: ${(e && e.message) || e}`, 'warn');
    }
    if (!ok && !rec.coverData && rec.metaChecked !== true) rec.metaChecked = false;      // nur nach erfolgreichem Lesen als erledigt zählen
    if (ok) rec.metaChecked = true;
    if (comics.includes(rec)) await putComic(rec).catch(dbFail);               // zwischenzeitlich entfernte nicht wieder anlegen
    if (!(i % 10)) render();
  }
  showProgress(null);
}

// Ordnername aus webkitRelativePath: Gibt es Unterordner, ist der gewählte Ordner nur die Wurzel und fällt weg.
function folderNames(list) {
  const rel = f => (f.webkitRelativePath || '').split('/');
  const hasSub = list.some(f => rel(f).length > 2);
  return new Map(list.map(f => {
    const parts = rel(f);
    if (parts.length < 2) return [f, undefined];          // Einzeldatei-Auswahl: Gruppe unverändert lassen
    const dirs = parts.slice(0, -1);
    if (hasSub) return [f, dirs.slice(1).join(' › ')];     // direkt im Hauptordner liegend: ohne Gruppe (kommt ans Ende)
    return [f, dirs.join(' › ')];
  }));
}

function showProgress(text, fraction = 0) {
  const box = $('#progress');
  box.hidden = text == null;
  if (text == null) return;
  box.querySelector('.progress-text').textContent = text;
  box.querySelector('progress').value = fraction;
}

// Bildschirm wach halten, solange importiert wird (sonst drosselt iOS die Seite im Hintergrund)
let wakeLock = null, importing = false;
async function acquireWakeLock() {
  if (!navigator.wakeLock || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
    dlog('Bildschirm bleibt an (Wake Lock)');
  } catch (e) { dlog('Wake Lock nicht möglich: ' + ((e && e.message) || e), 'warn'); }
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

async function handleFiles(files, { auto = false, unreadable = [] } = {}) {
  if (importing) { toast('Es läuft gerade ein Import. Bitte warten, bis er fertig ist.'); return; }
  const picked = [...files];
  const list = picked.filter(f => COMIC_RE.test(f.name) && !f.name.startsWith('._') && f.size > 0);
  let restored = null;
  const backups = picked.filter(f => BACKUP_RE.test(f.name) && !f.name.startsWith('._'));
  if (backups.length) restored = await importBackupFiles(backups).catch(e => { dlog('Sicherung lesen: ' + ((e && e.message) || e)); return null; });
  dlog(`Auswahl: ${picked.length} Dateien, ${list.length} Comics, ${pickStart ? ms(pickStart) : '?'} nach dem Tippen`);
  for (const name of unreadable) addProblem({ name }, UNREADABLE);
  if (!list.length) {
    if (unreadable.length) { render(); toast(`${unreadable.length === 1 ? `${unreadable[0]} ließ` : `${unreadable.length} Einträge ließen`} sich nicht lesen.`, { error: true, sticky: true, action: { icon: 'file-text', label: 'Details', run: openProblems } }); }
    else if (restored) { render(); toast(restoredText(restored)); }
    else if (backups.length) toast('Die Sicherung im Ordner ist schon eingelesen.');
    else if (picked.length) toast('Keine Comics gefunden (CBZ, CBR, ZIP oder PDF).', { error: true });
    return;
  }
  requestPersistence();
  // Wer genau eine entfernte Datei wählt, will sie zurück
  const back = list.length === 1 && !list[0].webkitRelativePath ? getRemoved().filter(r => r.key === fileKey(list[0])) : [];
  if (back.length) await restoreComics(back);
  const out = new Set(getRemoved().map(r => r.key));
  const root = ((list.find(f => f.webkitRelativePath) || {}).webkitRelativePath || '').split('/')[0];
  const sameRoot = !!root && root === localStorage.getItem('cr.folder');    // derselbe ganze Ordner wie zuletzt
  if (root) localStorage.setItem('cr.folder', root);
  const folders = folderNames(list);
  const errors = [], skipped = [];
  const dirty = [];
  const fresh = [];
  let first = null;
  for (const file of list) {
    const key = fileKey(file);
    const dup = handles.get(key) === file || (fresh.some(f => fileKey(f) === key));
    handles.set(key, file);                            // Verbinden kostet nichts: nur merken, nicht lesen
    if (out.has(key)) continue;                        // entfernt: nicht wieder einlesen
    const rec = comics.find(c => c.key === key);
    if (!rec) { if (!dup) fresh.push(file); continue; }
    const folder = folders.get(file);
    if (folder !== undefined && (rec.folder || '') !== folder) { rec.folder = folder; dirty.push(rec); }
    first = first || rec;
  }
  const folderPick = list.some(f => f.webkitRelativePath);
  const renamed = await adoptRenamed(fresh, new Set(list.map(fileKey)), folderPick, folders);
  if (folderPick) for (const key of keepRemoved(fresh, new Set(list.map(fileKey)))) out.add(key);
  await Promise.all(dirty.map(r => putComic(r).catch(dbFail)));
  const deleted = sameRoot && !unreadable.length ? await dropDeleted(new Set(list.map(fileKey))) : 0;
  render();
  const needMeta = comics.some(c => needsBackfill(c) && handles.has(c.key));
  markNewImports = comics.length > 0;
  if (fresh.length || needMeta) { importing = true; await acquireWakeLock(); }
  cancelled = false;
  let left = 0;                                        // nach „Abbrechen“ nicht mehr eingelesen
  let unsaved = 0;                                     // gelesen, aber nicht gespeichert
  try {
    for (const [i, file] of fresh.entries()) {
      const key = fileKey(file);
      if (cancelled) { handles.delete(key); left++; continue; }
      try {
        const rec = await withSlowHint('Lese ein:', i, fresh.length, file, ctx => importFile(file, ctx));
        const folder = folders.get(file);
        if (folder) { rec.folder = folder; await saveNew(rec); }           // leer = ohne Gruppe
        clearProblem(file.name);
        first = first || rec;
        if (!(i % 5)) render();                          // Bibliothek wächst sichtbar mit
      } catch (e) {
        handles.delete(key);
        if (cancelled && e instanceof SkippedError) { left++; continue; }
        if (e instanceof SkippedError) {
          dlog(`Import übersprungen: ${file.name} (${(file.size / 1048576).toFixed(0)} MB)`, 'warn');
          skipped.push(file.name);
          addProblem(file, `übersprungen, ${NOT_LOADED}`);
          continue;
        }
        if (e instanceof SaveError) unsaved++;
        const reason = readReason(e);
        dlog(`Import-Fehler: ${file.name} (${(file.size / 1048576).toFixed(0)} MB): ${(e && e.name) || ''} ${(e && e.message) || ''}`, 'warn');
        errors.push(`${file.name}: ${reason}`);
        addProblem(file, reason);
      }
    }
    await backfillMeta();
  } finally {
    importing = false;
    releaseWakeLock();
  }
  hideToast();
  showProgress(null);
  render();
  if (fresh.length) dlog(`Import fertig: ${fresh.length} neu, ${errors.length} Fehler`);
  const done = fresh.length - errors.length - skipped.length - left;
  const bad = [...errors.map(e => e.split(': ')[0]), ...unreadable];
  const broken = bad.length - unsaved;
  if (bad.length || skipped.length) {
    const parts = [
      broken ? `${comicsN(broken)} nicht lesbar${broken === 1 && !unsaved ? `: ${bad[0]}` : ''}` : '',
      unsaved ? `${comicsN(unsaved)} nicht gespeichert (${storageFull ? 'Speicher des Browsers voll' : 'Speichern fehlgeschlagen'})` : '',
      skipped.length ? `${comicsN(skipped.length)} übersprungen (${NOT_LOADED})` : '',
      done > 0 ? `${done} neu eingelesen` : '',
      cancelled ? 'Einlesen abgebrochen' : '',
    ].filter(Boolean);
    toast(parts.join('. ') + '.', { error: true, sticky: true, action: { icon: 'file-text', label: 'Details', run: openProblems } });
  } else if (cancelled) toast(`Einlesen abgebrochen. ${done} neu eingelesen.`);
  else if (deleted) toast(`${deleted === 1 ? 'Eine gelöschte Datei' : `${deleted} gelöschte Dateien`} aus der Bibliothek genommen.${restored ? ' ' + restoredText(restored) : ''}`);
  else if (list.length > 1 || renamed) toast(`${comicsN(list.filter(f => !out.has(fileKey(f))).length)} verbunden${fresh.length ? `, ${fresh.length} neu eingelesen` : ''}${renamed ? `, ${renamed} umbenannte erkannt (Lesestand bleibt)` : ''}.${restored ? ' ' + restoredText(restored) : ''}`);
  const wanted = pendingKey && comics.find(c => c.key === pendingKey);
  if (wanted && handles.has(wanted.key)) { pendingKey = resumeKey = null; return startReading(wanted); }
  if (wanted && list.length === 1) { toast('Das war nicht die passende Datei. Bitte die Datei mit dem gleichen Namen wählen.', { error: true }); return; }
  pendingKey = resumeKey = null;
  if (!auto && list.length === 1 && first && !errors.length && !unreadable.length) startReading(first);       // beim stillen Verbinden nichts von selbst öffnen
}

/** Umbenannte, aber entfernte Comics: der Eintrag in der Sperrliste zieht mit. Kürzt `fresh` und gibt die neuen Schlüssel zurück. */
function keepRemoved(fresh, pickedKeys) {
  const removed = getRemoved();
  const pairs = matchRenames(removed.filter(r => !pickedKeys.has(r.key)), fresh);
  for (const { rec, file } of pairs) {
    rec.key = fileKey(file);
    rec.name = file.name;
    fresh.splice(fresh.indexOf(file), 1);
    dlog(`Entfernt bleibt entfernt, auch umbenannt: ${file.name}`);
  }
  if (pairs.length) setRemoved(removed);
  return pairs.map(p => p.rec.key);
}

/**
 * Dateien, die in der Dateien-App umbenannt wurden, erkennen: gleiche Größe, alter Name nicht mehr vorhanden.
 * Der Eintrag zieht auf den neuen Namen um und behält Lesestand, Cover und Index; Titel und Gruppe ergeben sich aus dem neuen Namen.
 * `fresh` wird dabei um die erkannten Dateien gekürzt. Gibt die Zahl der erkannten Umbenennungen zurück.
 */
async function adoptRenamed(fresh, pickedKeys, folderPick, folders) {
  if (!fresh.length) return 0;
  // Beim Ordner-Wählen zählt jeder Eintrag ohne Datei; bei Einzeldateien nur nicht verbundene (sonst könnte ein fremdes Comic gleicher Größe passen)
  const orphans = comics.filter(c => !pickedKeys.has(c.key) && (folderPick || !handles.has(c.key)));
  const pairs = matchRenames(orphans, fresh);
  if (!pairs.length) return 0;
  const prefs = readPrefs();
  let prefsChanged = false;
  for (const { rec, file } of pairs) {
    const oldKey = rec.key, oldName = rec.name, oldSeries = seriesName(rec);
    const autoTitle = rec.title === titleFromName(oldName);
    handles.delete(oldKey);
    rec.key = fileKey(file);
    rec.name = file.name;
    if (autoTitle) rec.title = titleFromName(file.name);
    const folder = folders.get(file);
    if (folder !== undefined) rec.folder = folder;
    await putComic(rec);                                   // erst den neuen Datensatz sichern, dann den alten löschen
    await deleteComic(oldKey).catch(dbFail);
    handles.set(rec.key, file);
    if (pendingKey === oldKey) pendingKey = rec.key;
    const newSeries = seriesName(rec);
    if (newSeries !== oldSeries && prefs[oldSeries] && !prefs[newSeries]) { prefs[newSeries] = prefs[oldSeries]; prefsChanged = true; }
    fresh.splice(fresh.indexOf(file), 1);
    dlog(`Umbenannt erkannt: „${oldName}“ → „${file.name}“ (${(file.size / 1048576).toFixed(0)} MB), Lesestand Seite ${rec.page + 1} bleibt`);
  }
  if (prefsChanged) localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  return pairs.length;
}

// ---------------------------------------------------------------- Lesen
// Leserichtung und Anpassung merkt sich die App pro Serie (z. B. Manga immer von rechts nach links)
const PREFS_KEY = 'cr.seriesPrefs';
const readPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch { return {}; } };
function prefsFor(rec) {
  const all = readPrefs(), name = seriesName(rec);
  const saved = all[name] || all[Object.keys(all).find(k => seriesKey(k) === seriesKey(name))];
  if (saved) return saved;
  return rec.manga ? { rtl: true } : {};
}
function savePrefs(rec, prefs) {
  const all = readPrefs(), name = seriesName(rec);
  for (const k of Object.keys(all)) if (k !== name && seriesKey(k) === seriesKey(name)) delete all[k];   // andere Schreibweisen derselben Serie
  all[name] = prefs;
  localStorage.setItem(PREFS_KEY, JSON.stringify(all));
}

/** Überschrift im Reader: Serie, darunter der Band; ohne eindeutige Nummer der Kurztitel. */
function readerTitle(rec) {
  const n = volOf(rec);
  const twin = n != null && comics.some(c => c !== rec && sameSeries(c, rec) && volOf(c) === n);
  return n != null && !twin ? { title: seriesName(rec), volume: `Band ${n}` } : { title: shortTitle(rec.title), volume: '' };
}

const nextComic = rec => nextAfter(comics.filter(c => sameSeries(c, rec)), rec);

/** Vom Reader aus direkt zum nächsten Band wechseln (ohne Umweg über die Bibliothek). */
async function continueWith(rec) {
  if (!handles.has(rec.key)) return;
  const ticket = ++openTicket, old = reader.comic;
  toast('Öffne …', { sticky: true });
  let comic;
  try {
    comic = await openComic(handles.get(rec.key), { index: rec.index });
  } catch (e) {
    if (ticket !== openTicket) return;
    hideToast();
    openFailed(rec, e, () => continueWith(rec));
    return;
  }
  if (ticket !== openTicket) { comic.close().catch(() => {}); return; }       // inzwischen zurückgegangen oder etwas anderes geöffnet
  hideToast();
  flushProgress();
  active = rec;
  if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(dbFail); }
  const start = rec.page >= rec.pages - 1 ? 0 : rec.page;
  peeking = false;
  markOpened(rec, start);
  await reader.open(comic, { ...readerTitle(rec), startPage: start, prefs: prefsFor(rec) });
  if (old) old.close().catch(() => {});
}

function openFromLibrary(key) {
  const rec = comics.find(c => c.key === key);
  if (!rec) return;
  if (!handles.has(key)) {              // muss synchron im Tippen passieren, sonst blockt iOS den Dateidialog
    pendingKey = key;
    pickStart = now();
    if (savedDir) { openRemembered(rec); return; }     // gemerkter Ordner: nur die Freigabe holen
    if (CAN_REMEMBER) { chooseFolder(); return; }
    if (FOLDER_PICK) {                  // ein Ordner verbindet gleich alle Comics, nicht nur dieses
      const folder = localStorage.getItem('cr.folder');
      if (!APPLE) toast(folder ? `Bitte den Ordner „${folder}“ wählen, dann sind alle verbunden.` : 'Bitte den Comic-Ordner wählen, dann sind alle verbunden.');   // fürs iPad sagt es der Wartehinweis
      $('#folderPicker').click();
    } else {
      toast(`Bitte „${rec.name}“ auswählen.`);
      $('#picker').click();
    }
    return;
  }
  startReading(rec);
}

// Jeder neue Öffnen-Versuch (und das Schließen des Readers) macht ältere ungültig: bleibt ein Comic beim Laden hängen
// (iCloud), kann man einfach ein anderes antippen.
let openTicket = 0, openingKey = null, slowOpen = null;
async function startReading(rec, from = null) {
  if (openingKey === rec.key || !$('#reader').hidden) return;  // zweites Tippen auf dasselbe Comic während des Öffnens ignorieren
  const ticket = ++openTicket;
  openingKey = rec.key;
  try { await openForReading(rec, ticket, from); } finally { if (ticket === openTicket) openingKey = null; }
}

async function openForReading(rec, ticket, from) {
  toast('Öffne …', { sticky: true });
  clearTimeout(slowOpen);
  slowOpen = setTimeout(() => toast(`Öffne … Dateien aus ${APPLE ? 'iCloud' : 'der Cloud'} werden dabei erst geladen und brauchen etwas länger.`, { sticky: true }), 3000);
  let comic;
  try {
    const t0 = now();
    comic = await openComic(handles.get(rec.key), { index: rec.index });
    dlog(`Öffnen: ${rec.name} (${comic.format}, ${comic.pageCount} Seiten) in ${ms(t0)}`);
    if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(dbFail); }
  } catch (e) {
    if (ticket !== openTicket) return;
    clearTimeout(slowOpen);
    hideToast();
    openFailed(rec, e, () => startReading(rec, from));
    return;
  }
  if (ticket !== openTicket) { comic.close().catch(() => {}); return; }
  clearTimeout(slowOpen);
  hideToast();
  active = rec;
  libScroll = window.scrollY;
  history.pushState({ reader: true }, '');
  $('#library').hidden = true;
  const start = from ?? (rec.page >= rec.pages - 1 ? 0 : rec.page);   // fertig gelesen: von vorn
  peeking = from != null;                                             // aus dem Verlauf: nur lesen, nichts merken
  if (!peeking) markOpened(rec, start);
  await reader.open(comic, { ...readerTitle(rec), startPage: start, prefs: prefsFor(rec) });
}

// Ein ungelesenes oder fertiges Comic nur ansehen ändert den Lesestand nicht: erst das Weiterblättern zählt.
let openedAt = null;
let peeking = false;                                  // Seite aus dem Verlauf angetippt: Blättern ändert nichts
function markOpened(rec, start) {
  openedAt = !rec.lastRead || isRead(rec) ? start : null;
  if (rec.isNew) { delete rec.isNew; putComic(rec).catch(dbFail); }        // gesehen ist nicht mehr neu
}

function onPage(page, last = page) {
  if (!active || peeking) return;
  if (openedAt != null) {
    if (page === openedAt && last < active.pages - 1) return;
    openedAt = null;
  }
  active.page = last >= active.pages - 1 ? last : page;           // Doppelseite: ist die letzte Seite im Paar, zählt der Band als gelesen
  active.lastRead = Date.now();
  delete active.isNew;
  delete active.marked;                                  // jetzt wirklich gelesen
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushProgress, 800);
}

function flushProgress() {
  clearTimeout(saveTimer);
  if (active) putComic(active).catch(dbFail);
}

function afterClose() {
  openTicket++; openingKey = null;                    // ein noch laufender Wechsel zum nächsten Band ist damit hinfällig
  hideToast();
  dispatchEvent(new Event('cr-reader-closed'));
  flushProgress();
  active = null;
  $('#library').hidden = false;
  render();
  window.scrollTo(0, libScroll);                      // dort weitermachen, wo man in der Bibliothek war
  if (history.state && history.state.reader) history.back();
}

// Einmalig: "Füllen" ist die Standardansicht. Früher gespeicherte Anpassungen (damals war "Ganze Seite" Vorgabe) werden verworfen,
// danach gilt wieder, was man selbst pro Serie wählt.
if (!localStorage.getItem('cr.fitFill')) {
  try {
    const all = readPrefs();
    for (const k of Object.keys(all)) { delete all[k].fit; if (!Object.keys(all[k]).length) delete all[k]; }
    localStorage.setItem(PREFS_KEY, JSON.stringify(all));
    const st = JSON.parse(localStorage.getItem('cr.settings') || 'null');
    if (st && 'fit' in st) { delete st.fit; localStorage.setItem('cr.settings', JSON.stringify(st)); }
  } catch { /* ignorieren */ }
  localStorage.setItem('cr.fitFill', '1');
}

const reader = new Reader($('#reader'), {
  onPage, onClose: afterClose, onUpdate: () => applyUpdate(),
  onPrefs: prefs => { if (active) savePrefs(active, prefs); },
  onEnd: () => {
    const next = active && nextComic(active);
    return next ? { title: next.title, short: shortTitle(next.title), cover: next.coverData || null, linked: handles.has(next.key) } : null;
  },
  onNext: () => { const next = active && nextComic(active); if (next) continueWith(next); },
});
addEventListener('popstate', () => { if (!$('#reader').hidden) reader.close(); });
addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => {
  dlog('Sichtbarkeit: ' + document.visibilityState);
  if (document.hidden) flushProgress();
  else if (importing) acquireWakeLock();              // Wake Lock wird beim Verlassen der App freigegeben
});

// ---------------------------------------------------------------- Start
initHeader();
if (!APPLE) {                                               // der Text im HTML ist der fürs iPad
  $('#emptyText').textContent = 'Wähle deinen Comic-Ordner. Die App liest alles darin ein, Unterordner werden zu Gruppen.';
  $('#emptyNote').textContent = 'Die Dateien werden nicht kopiert. Die App liest nur die Seiten, die du gerade ansiehst. '
    + (CAN_REMEMBER ? 'Den Ordner merkt sich der Browser.' : 'Nach einem Neustart wählst du den Ordner einmal erneut.');
}
for (const id of ['#picker', '#folderPicker']) {
  $(id).addEventListener('change', e => {
    const files = e.target.files;
    dlog(`change (${id}): ${files.length} Dateien nach ${pickStart ? ms(pickStart) : '?'}`);
    if (files.length) toast(`${files.length} Dateien erhalten, lese Liste …`, { sticky: true });
    else hideToast();
    handleFiles(files).catch(err => toast(String((err && err.message) || err), { error: true })).finally(() => { e.target.value = ''; });
  });
}
// iPadOS reicht die Auswahl erst weiter, wenn es die Dateien bereit hat. Liegen welche nur in iCloud, sieht die App bis dahin nichts:
// deshalb steht der Hinweis schon beim Öffnen der Ordnerwahl da.
if (APPLE) {
  $('#folderPicker').addEventListener('click', () => {
    const folder = localStorage.getItem('cr.folder');
    toast(`Wähle ${folder ? `den Ordner „${folder}“` : 'deinen Comic-Ordner'}. Passiert danach lange nichts, liegen Dateien noch in iCloud: ${LOAD_TIP}`,
      { sticky: true, action: { icon: 'x', label: 'Schließen', run: () => {} } });
  });
  $('#folderPicker').addEventListener('cancel', hideToast);
}
$('#backupPicker').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  try { const r = await importBackupFiles(files, { force: true }); render(); toast(restoredText(r)); }
  catch (err) { toast(String((err && err.message) || err), { error: true }); }
});
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });

/** Update einspielen: Lesestand sichern, merken, was gerade offen war, neu laden. Nach dem Neustart führt der Ordner-Dialog direkt dorthin zurück. */
async function applyUpdate() {
  const resume = active && !peeking ? { key: active.key, page: active.page, at: Date.now() } : null;
  clearTimeout(saveTimer);
  if (active) await putComic(active).catch(dbFail);
  try { resume ? localStorage.setItem('cr.resume', JSON.stringify(resume)) : localStorage.removeItem('cr.resume'); } catch { /* ignorieren */ }
  dlog(`Update wird eingespielt${resume ? ` (zurück zu ${resume.key}, Seite ${resume.page + 1})` : ''}`);
  location.reload();
}

try {
  comics = await allComics();
  await migrateCovers();
} catch (e) {
  dlog('Datenbank nicht verfügbar: ' + ((e && e.message) || e), 'error');
  toast('Die Bibliothek konnte nicht geöffnet werden (privater Modus oder Speicher gesperrt?). Lesestand wird nicht gespeichert.', { error: true });
}
render();
// Am PC: den gemerkten Ordner ohne Nachfrage verbinden, wenn der Browser die Freigabe noch hat
if (CAN_REMEMBER) {
  savedFolder().then(dir => { if (dir) { savedDir = dir; return reconnect(false, { auto: true }); } })
    .catch(e => dlog('Gemerkter Ordner: ' + ((e && e.message) || e), 'warn'));
}
// Nach einem Update: das zuvor geöffnete Comic merken, der nächste Ordner-Dialog öffnet es wieder (Safari erlaubt den Dialog nicht ohne Tippen)
try {
  const r = JSON.parse(localStorage.getItem('cr.resume') || 'null');
  localStorage.removeItem('cr.resume');
  const rec = r && Date.now() - r.at < 10 * 60 * 1000 && comics.find(c => c.key === r.key);
  if (rec) {
    pendingKey = resumeKey = rec.key;
    toast(`Aktualisiert. Ordner verbinden, dann geht es bei „${rec.title}“ auf Seite ${rec.page + 1} weiter.`, { sticky: true });
    setTimeout(() => { if (resumeKey === rec.key && !handles.size) hideToast(); }, 15000);
  }
} catch { /* ignorieren */ }
$('#version').textContent = 'Version ' + BUILD;
dlog(`Start: Version ${BUILD} · ${navigator.standalone ? 'Home-Bildschirm' : 'Browser'} · ${innerWidth}×${innerHeight} · Ordnerwahl ${FOLDER_PICK ? 'ja' : 'nein'} · ${comics.length} Comics · ${navigator.userAgent}`);

// Offline-Fähigkeit: nur über HTTPS (oder mit ?sw=1 lokal), damit lokale Entwicklung nicht gecacht wird
if ('serviceWorker' in navigator && (location.protocol === 'https:' || new URLSearchParams(location.search).has('sw'))) {
  const hadController = !!navigator.serviceWorker.controller;
  // Neue App-Version erkannt: neu laden, aber nur wenn dabei nichts verloren geht. Ein Neuladen vergisst die verbundenen Dateien
  // (Safari merkt sie sich nicht) und bricht einen Import ab. Dann erst beim nächsten Start.
  const safeToReload = () => $('#reader').hidden && !importing && handles.size === 0;
  const updateReady = () => {
    if (safeToReload()) { location.reload(); return; }
    if (!updateAvailable) { updateAvailable = true; dlog('Neue Version bereit, wartet auf Tipp (Dateien verbunden, Import oder Reader offen)'); reader.setUpdate(true); render(); }
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) updateReady(); });
  navigator.serviceWorker.register('sw.js').then(reg => {
    // Die Home-Bildschirm-App wird beim Öffnen oft nur "aufgeweckt": deshalb bei jedem Sichtbarwerden nach Updates fragen
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    reg.update().catch(() => {});
  }).catch(() => {});
}

if (navigator.standalone === false && !localStorage.getItem('cr.hint')) {
  localStorage.setItem('cr.hint', '1');
  toast('Tipp: Über „Teilen“ → „Zum Home-Bildschirm“ startet die App im Vollbild und funktioniert offline.');
}
