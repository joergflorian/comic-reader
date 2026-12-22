// Bibliothek, Import und Zusammenspiel mit dem Reader.
//
// Dateien werden NICHT kopiert. Pro Sitzung hält die App nur das File-Objekt (handles); dauerhaft gespeichert
// werden Metadaten, Cover und Lesefortschritt. Nach einem Neustart wählt man die Datei erneut (Safari darf sich
// iCloud-Dateien nicht dauerhaft merken), die Zuordnung läuft über "Dateiname|Größe".

import { openComic, UnsupportedComicError } from './archive.js';
import { allComics, putComic, deleteComic, fileKey, requestPersistence } from './db.js';
import { Reader } from './reader.js';
import { matchRenames } from './rename.js';
import { VERSION_TEXT } from './version.js';
import { dlog, now, ms, getLog, logStats, clearLog, debugOn, sessionId } from './debug.js';
import { seriesOf, seriesKey, analyzeSeries, volumeNumber } from './series.js';
import { el } from './dom.js';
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
const SIZES = { xs: 86, s: 118, m: 150, l: 200 };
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
function toast(text, { error = false, sticky = false } = {}) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('error', error);
  t.hidden = false;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { t.hidden = true; }, error ? 6000 : 2500);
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
function setModal(box) {
  const from = document.activeElement;
  for (const id of ['#library', '#selbar']) $(id).inert = !!box;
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
function openSheet(title, ...nodes) {
  const sh = $('#libSheet');
  sh.classList.toggle('tall', TALL_SHEETS.has(title));
  const body = sh.querySelector('.sheet-body');
  body.replaceChildren(
    el('div', { class: 'sheet-head' }, el('h2', {}, title), el('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Fertig')),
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
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#libSheet').hidden) closeSheet(); });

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
  ['unread', 'Ungelesen', c => !c.lastRead],
  ['progress', 'Angefangen', c => c.lastRead > 0 && !isRead(c)],
  ['read', 'Gelesen', c => isRead(c)],
  ['new', 'Neu', c => c.isNew && !c.lastRead],       // erscheint nur, solange es Neues gibt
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
    if (read) { c.page = Math.max(0, c.pages - 1); c.lastRead = c.lastRead || t; }
    else { c.page = 0; c.lastRead = 0; }
  }
  await Promise.all(list.map(c => putComic(c).catch(dbFail)));
  render();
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

function groupComics(list, mode) {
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
  if (g.singles) {                                   // Serien mit nur einem Band in einer Sammelgruppe zusammenfassen
    const singles = [];
    for (const [name, items] of [...groups]) if (items.length === 1) { singles.push(items[0]); groups.delete(name); }
    if (singles.length) groups.set(SINGLES, singles);
  }
  const rank = n => g.order ? g.order.indexOf(n) : (g.last && g.last.includes(n) ? 1 : 0);
  const names = [...groups.keys()].sort((a, b) => (rank(a) - rank(b)) || collator.compare(a, b));
  if (g.inner === 'name') for (const items of groups.values()) items.sort(compareVolumes);
  return names.map(n => [n, groups.get(n)]);
}

const inProgress = () => comics.filter(c => c.lastRead && !isRead(c)).sort((a, b) => b.lastRead - a.lastRead);
/** Weiterlesen: pro Serie nur der zuletzt gelesene Band, neueste zuerst. */
function readingList() {
  const seen = new Set();
  return inProgress().filter(c => { const k = groupKey(seriesName(c)); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Gelesene ausblenden (nicht bei der Suche und nicht im Filter "Gelesen", sonst fände man sie nicht mehr)
const hidingRead = () => state.readMode === 'hide' && state.filter !== 'read' && !state.query.trim();

function render() {
  rebuildSeries();
  $('#library').style.setProperty('--card-min', (SIZES[state.size] || 150) + 'px');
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
  if (!list.length && comics.length) {
    grid.replaceChildren(hiddenN ? el('p', { class: 'muted none' }, 'Alles gelesen ✓ ', showAll) : el('p', { class: 'muted none' }, 'Keine Comics in dieser Ansicht.'));
  } else if (!isGrouped()) {
    grid.replaceChildren(...[container(list), hint].filter(Boolean));
  } else {
    const sections = [];
    const section = (name, items, key, opts) => {
      const open = !collapsed.has(key);
      sections.push(el('section', { class: 'group' }, groupHeader(name, items, key, opts), open ? container(items) : null));
    };
    for (const [name, items] of groupComics(full, state.group)) {
      const visible = hide ? items.filter(c => !isRead(c)) : items;
      if (visible.length) section(name, visible, state.group + ':' + name, { all: items });   // Kopfzeile zählt weiter alle Bände
    }
    grid.replaceChildren(...[...sections, hint].filter(Boolean));
  }
  $('#empty').hidden = comics.length > 0;
  renderFilters();
  renderHeader();
  renderShelf();
  renderInfobar();
  renderSelbar();
}

function renderFilters() {
  const box = $('#filters');
  box.hidden = !comics.length;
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
    onclick: () => {
      if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
      localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed]));
      render();
    },
  }, el('span', { class: 'chev', 'aria-hidden': 'true' }, '▾'), el('span', { class: 'name' }, name),
  el('span', { class: 'count' }, readN ? `${readN} von ${all.length} gelesen` : String(all.length)));
  const head = el('div', { class: 'group-head' }, title);

  if (markable && state.select) {
    const all = list.every(c => selected.has(c.key));
    head.append(el('button', {
      class: 'group-action', type: 'button',
      onclick: () => { for (const c of list) all ? selected.delete(c.key) : selected.add(c.key); render(); },
    }, all ? 'Abwählen' : 'Alle wählen'));
  } else if (markable) {
    if (state.group === 'series' && name !== SINGLES) {
      head.append(el('button', {
        class: 'group-action', type: 'button', 'aria-label': `Serie „${name}“ ändern oder zusammenführen`, title: 'Serie ändern oder zusammenführen',
        onclick: () => openSeriesSheet(all),
      }, icon('pencil')));
    }
    const unread = list.filter(c => !isRead(c));
    const label = unread.length ? `${comicsN(unread.length)} in „${name}“ als gelesen markieren` : `Alle in „${name}“ als ungelesen zurücksetzen`;
    head.append(el('button', {
      class: 'group-action', type: 'button', 'aria-label': label, title: label,
      onclick: () => {
        const msg = unread.length
          ? `${comicsN(unread.length)} in „${name}“ als gelesen markieren?`
          : `${comicsN(list.length)} in „${name}“ als ungelesen zurücksetzen? Der Lesefortschritt geht dabei verloren.`;
        if (confirm(msg)) setRead(unread.length ? unread : list, !!unread.length);
      },
    }, icon(unread.length ? 'check-check' : 'rotate-ccw')));
  }
  return head;
}

const container = items => el('div', { class: state.view === 'list' ? 'list' : 'grid' }, ...items.map(card));

function card(c) {
  const linked = handles.has(c.key);
  const sel = state.select && selected.has(c.key);
  const li = el('div', { class: 'card' + (linked ? '' : ' offline') + (sel ? ' selected' : '') + (state.readMode === 'dim' && isRead(c) ? ' read' : ''), 'data-key': c.key });

  const open = el('button', { class: 'card-open', type: 'button', 'aria-label': `${c.title} ${state.select ? 'auswählen' : 'öffnen'}` });
  // Lange drücken öffnet das Menü, kurzes Tippen öffnet das Comic
  let lpTimer = null, lpFired = false, sx = 0, sy = 0;
  const cancelLp = () => clearTimeout(lpTimer);
  open.addEventListener('pointerdown', e => {
    if (state.select) return;
    lpFired = false; sx = e.clientX; sy = e.clientY;
    lpTimer = setTimeout(() => { lpFired = true; openCardMenu(c); }, 550);
  });
  open.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancelLp(); });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) open.addEventListener(t, cancelLp);
  open.addEventListener('contextmenu', e => e.preventDefault());
  open.addEventListener('click', () => {
    if (lpFired) { lpFired = false; return; }
    if (state.select) { selected.has(c.key) ? selected.delete(c.key) : selected.add(c.key); render(); return; }
    openFromLibrary(c.key);
  });

  const cover = el('div', { class: 'cover' });
  if (c.coverData) {
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.onerror = () => {                       // Bild nicht darstellbar: entfernen, beim nächsten Verbinden neu erzeugen
      img.remove();
      if (c.coverData) { c.coverData = null; putComic(c).catch(dbFail); dlog(`Cover kaputt: ${c.name}`, 'warn'); }
    };
    img.src = c.coverData;
    cover.append(img);
  }
  if (state.select) cover.append(el('span', { class: 'check' + (sel ? ' on' : ''), 'aria-hidden': 'true' }, sel ? '✓' : ''));
  else if (isRead(c)) cover.append(el('span', { class: 'done', 'aria-label': 'Gelesen' }, '✓'));
  else if (c.isNew && !c.lastRead) cover.append(el('span', { class: 'new-badge' }, 'Neu'));
  if (c.lastRead && !isRead(c)) {
    const pct = c.pages > 1 ? Math.round(100 * Math.min(c.page + 1, c.pages) / c.pages) : 0;
    cover.append(el('div', { class: 'progress' }, el('i', { style: `width:${pct}%` })));
  }

  const meta = c.lastRead ? `Seite ${c.page + 1} von ${c.pages} · ${formatLabel(c.format)}` : `${c.pages} Seiten · ${formatLabel(c.format)}`;
  const extra = [seriesName(c) !== c.title ? seriesName(c) : '', c.folder, c.size < 1048576 ? '<1 MB' : `${(c.size / 1048576).toFixed(0)} MB`].filter(Boolean).join(' · ');
  open.append(cover, el('div', { class: 'card-text' }, el('div', { class: 'card-title' }, c.title), el('div', { class: 'card-meta' }, meta), el('div', { class: 'card-extra' }, extra)));
  li.append(open);
  if (!state.select) {
    li.append(el('button', { class: 'card-menu', type: 'button', 'aria-label': `${c.title}: Menü`, onclick: () => openCardMenu(c) }, '⋯'));
  }
  return li;
}

function openCardMenu(c) {
  const read = isRead(c);
  const info = [c.name, `${(c.size / 1048576).toFixed(0)} MB`, `${c.pages} Seiten`, c.folder].filter(Boolean).join(' · ');
  openSheet(c.title,
    el('p', { class: 'muted small' }, info),
    choice(read ? 'Als ungelesen markieren' : 'Als gelesen markieren', '', () => { closeSheet(); setRead([c], !read); }),
    c.lastRead && !read ? choice('Lesefortschritt zurücksetzen', 'Beginnt wieder bei Seite 1', () => { closeSheet(); setRead([c], false); }) : null,
    choice('Serie ändern', `Jetzt: ${seriesName(c)}`, () => openSeriesSheet([c])),
    choice('Aus Bibliothek entfernen', 'Die Datei selbst bleibt unverändert', () => { closeSheet(); removeComic(c); }, 'danger'));
}

// ---------------------------------------------------------------- Banner, Auswahlmodus, Ansicht, Probleme
function renderInfobar() {
  const bar = $('#infobar');
  const rows = [];
  if (updateAvailable) {
    rows.push(el('div', { class: 'ib-row' }, icon('refresh-cw'), el('span', { class: 'txt' }, 'Neue Version verfügbar. Beim Aktualisieren startet die App neu, der Ordner muss danach einmal erneut gewählt werden.'),
      el('button', { class: 'btn small primary', type: 'button', onclick: applyUpdate }, 'Aktualisieren')));
  }
  const unlinked = comics.filter(c => !handles.has(c.key)).length;
  if (comics.length && unlinked) {
    const total = comics.length, linked = total - unlinked;
    const folder = localStorage.getItem('cr.folder');
    const text = !FOLDER_PICK ? `${unlinked} Comics sind nicht verbunden.`
      : !linked ? `Ordner nicht verbunden${folder ? `: „${folder}“` : ''}.`
      : `Ordner nicht verbunden. ${linked} von ${total} Comics sind gerade lesbar.`;
    rows.push(el('div', { class: 'ib-row' }, icon('folder-check'), el('span', { class: 'txt' }, text),
      el('button', { class: 'btn small', type: 'button', onclick: () => pick(FOLDER_PICK ? 'folder' : 'files', 'Infoleiste: verbinden') },   // synchron aus dem Tippen
        FOLDER_PICK ? 'Ordner verbinden' : 'Dateien verbinden')));
  }
  // Die Sicherungs-Erinnerung steht unabhängig davon, ob gerade alles verbunden ist (sonst käme sie bei einzelnen fehlenden Dateien nie)
  const due = backupDue();
  if (due) {
    rows.push(el('div', { class: 'ib-row' }, icon('download'), el('span', { class: 'txt' }, 'Sicherung nicht aktuell. Lesestand und Serien in Dateien sichern.'),
      el('button', { class: 'btn small', type: 'button', onclick: exportBackup }, 'Sichern'),
      el('button', { class: 'tool slim', type: 'button', 'aria-label': 'Erinnerung 3 Tage ausblenden', onclick: () => { localStorage.setItem('cr.backupSnooze', String(Date.now() + 3 * 864e5)); render(); } }, icon('x'))));
  }
  $('#settingsBtn').classList.toggle('dot', updateAvailable || backupDue(true));      // Punkt am Zahnrad: Update bereit oder Sicherung nicht aktuell
  bar.hidden = !rows.length;
  bar.replaceChildren(...rows);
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
function currentBackup() { return buildBackup(comics, gatherPrefs()); }

/** Fällig, wenn es Lesestand gibt, sich seit der letzten Sicherung etwas geändert hat und die letzte älter als 24 Stunden ist. */
function backupDue(ignoreSnooze = false) {
  if (!comics.some(c => c.lastRead > 0)) return false;
  if (!ignoreSnooze && Date.now() < Number(localStorage.getItem('cr.backupSnooze') || 0)) return false;
  if (!ignoreSnooze && Date.now() - Number(localStorage.getItem('cr.lastExport') || 0) < 864e5) return false;
  return fingerprint(currentBackup()) !== localStorage.getItem('cr.backupHash');
}

async function exportBackup() {                           // synchron aus einem Tippen starten (Teilen-Blatt braucht eine Geste)
  const data = currentBackup();
  const file = new File([JSON.stringify(data)], BACKUP_NAME, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'Comic-Reader Sicherung' });
    else {
      const a = el('a', { href: URL.createObjectURL(file), download: BACKUP_NAME });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;             // abgebrochen: nichts merken
    toast('Sichern ging nicht: ' + ((e && e.message) || e), { error: true });
    return;
  }
  localStorage.setItem('cr.backupHash', fingerprint(data));
  localStorage.setItem('cr.backupSeen', String(data.exported));
  localStorage.setItem('cr.lastExport', String(Date.now()));
  dlog(`Sicherung gespeichert: ${data.comics.length} Comics`);
  toast('Sicherung gespeichert. Lege sie in den Comic-Ordner: Dann wird sie beim Verbinden automatisch eingelesen.');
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
  const res = mergeBackup(comics, best);
  comics = res.comics;
  await Promise.all(res.changed.map(r => putComic(r).catch(dbFail)));
  applyPrefs(best.prefs);
  localStorage.setItem('cr.backupSeen', String(best.exported));
  dlog(`Sicherung eingelesen: ${res.added} neu, ${res.updated} Lesestände`);
  return res;
}
const restoredText = r => `Sicherung eingelesen: ${comicsN(r.added)} neu, ${r.updated} Lesestände aktualisiert.`;

function pick(kind, why) {                                  // muss synchron aus einem Tippen aufgerufen werden
  pendingKey = resumeKey;
  pickStart = now();
  dlog('Klick: ' + why);
  (kind === 'folder' ? $('#folderPicker') : $('#picker')).click();
}

// ---------------------------------------------------------------- Kopfzeile, Regal "Weiterlesen"
const setIcon = (sel, name) => $(sel).replaceChildren(icon(name));

function initHeader() {
  // Kopfzeile bleibt oben stehen; Gruppenköpfe und Importbalken rasten direkt darunter ein
  const top = $('#top'), lib = $('#library');
  const measure = () => lib.style.setProperty('--top-h', Math.round(top.getBoundingClientRect().height) + 'px');
  new ResizeObserver(measure).observe(top);
  measure();
  setIcon('#searchBtn', 'search'); setIcon('#settingsBtn', 'settings');
  $('#viewBtn').replaceChildren(icon('sliders-horizontal'), el('span', { class: 'lbl' }, 'Darstellung'));
  $('#selectBtn').replaceChildren(icon('square-check-big'), el('span', { class: 'lbl' }, 'Auswählen'));
  $('#viewBtn').addEventListener('click', e => (lpopAnchor === e.currentTarget ? closeLpop() : openViewPop(e.currentTarget)));
  $('#settingsBtn').addEventListener('click', e => (lpopAnchor === e.currentTarget ? closeLpop() : openGearPop(e.currentTarget)));
  $('#selectBtn').addEventListener('click', () => { if (state.select) endSelect(); else startSelect(); });
  $('#foldBtn').addEventListener('click', () => {
    const keys = groupKeys();
    if (keys.some(k => !collapsed.has(k))) for (const k of keys) collapsed.add(k); else collapsed.clear();
    saveCollapsed(); render();
  });
  $('#emptyPick').addEventListener('click', () => pick(FOLDER_PICK ? 'folder' : 'files', 'Leer: verbinden'));
  // Schmal: die Suche ist ein Symbol, das sich zum Feld aufklappt
  const box = $('#searchBox'), input = $('#search');
  $('#searchBtn').addEventListener('click', () => { box.classList.add('open'); input.focus(); });
  input.addEventListener('blur', () => { if (!input.value) box.classList.remove('open'); });
}

function renderHeader() {
  $('#selectBtn').setAttribute('aria-pressed', String(state.select));
  $('#selectBtn').querySelector('.lbl').textContent = state.select ? 'Fertig' : 'Auswählen';
  // Alle Gruppen ein- oder ausklappen: eigenes Symbol in der Kopfzeile, nur bei Gruppierung
  const fold = $('#foldBtn'), keys = groupKeys();
  fold.hidden = !keys.length;
  if (keys.length) {
    const anyOpen = keys.some(k => !collapsed.has(k)), label = anyOpen ? 'Alle Gruppen einklappen' : 'Alle Gruppen ausklappen';
    fold.replaceChildren(icon(anyOpen ? 'chevrons-down-up' : 'chevrons-up-down'));
    fold.title = label; fold.setAttribute('aria-label', label);
  }
}

function renderShelf() {
  const shelf = $('#shelf');
  const list = state.select || state.query.trim() || state.filter !== 'all' ? [] : readingList().slice(0, 9);
  shelf.hidden = !list.length;
  if (!list.length) return;
  const frac = c => Math.max(0, Math.min(1, (c.page + 1) / Math.max(1, c.pages)));
  const bar = (c, cls = '') => el('span', { class: 'sh-bar ' + cls, 'aria-hidden': 'true' }, el('i', { style: `width:${Math.round(frac(c) * 100)}%` }));
  const cover = (c, cls) => c.coverData ? el('img', { class: cls, src: c.coverData, alt: '' }) : el('span', { class: cls + ' ph' });
  const [main, ...rest] = list;
  const total = inProgress().length;
  shelf.replaceChildren(
    el('div', { class: 'shelf-head' }, el('h2', { class: 'shelf-title' }, 'Weiterlesen'),
      total > list.length || total > 3 ? el('button', {
        class: 'shelf-all', type: 'button', onclick: () => { state.filter = 'progress'; localStorage.setItem('cr.filter', 'progress'); render(); window.scrollTo(0, 0); },
      }, `Alle ${total} ›`) : null),
    el('div', { class: 'shelf-row' },
      el('button', {
        class: 'shelf-main', type: 'button', 'aria-label': `Weiterlesen: ${main.title}, Seite ${main.page + 1} von ${main.pages}`, onclick: () => openFromLibrary(main.key),
      }, cover(main, 'sh-cover'),
      el('span', { class: 'sh-text' }, el('strong', {}, shortTitle(main.title)), el('span', { class: 'muted' }, `Seite ${main.page + 1} von ${main.pages}`), bar(main, 'big')),
      el('span', { class: 'si-play', 'aria-hidden': 'true' }, icon('play'))),
      ...rest.map(c => el('button', {
        class: 'shelf-mini', type: 'button', 'aria-label': `Weiterlesen: ${c.title}, Seite ${c.page + 1} von ${c.pages}`, title: shortTitle(c.title), onclick: () => openFromLibrary(c.key),
      }, cover(c, 'sh-cover'), bar(c)))));
}

// ---------------------------------------------------------------- Popover (Darstellung, Mehr)
let lpopAnchor = null;
function closeLpop() {
  const back = $('.lpop-back');
  if (lpopAnchor) lpopAnchor.setAttribute('aria-expanded', 'false');
  lpopAnchor = null;
  if (back) { back.remove(); setModal(null); }
}
function openLpop(anchor, cls, nodes) {
  const old = $('.lpop');
  if (old && lpopAnchor === anchor) { old.replaceChildren(...nodes.filter(Boolean)); return; }   // Inhalt tauschen, Position bleibt
  closeLpop();
  const pop = el('div', { class: 'lpop ' + cls, role: 'dialog', 'aria-modal': 'true', 'aria-label': anchor.getAttribute('aria-label') || anchor.title }, ...nodes.filter(Boolean));
  const back = el('div', { class: 'lpop-back', onclick: e => { if (e.target === back) closeLpop(); } }, pop);
  document.body.append(back);
  anchor.setAttribute('aria-expanded', 'true');
  lpopAnchor = anchor;
  const r = anchor.getBoundingClientRect(), w = Math.min(cls === 'menu' ? 330 : 400, innerWidth - 24);
  pop.style.width = w + 'px';
  pop.style.top = (r.bottom + 8) + 'px';
  pop.style.left = Math.max(12, Math.min(r.right - w, innerWidth - w - 12)) + 'px';
  pop.style.maxHeight = Math.max(200, innerHeight - r.bottom - 24) + 'px';
  setModal(pop);
}
addEventListener('keydown', e => { if (e.key === 'Escape' && lpopAnchor) closeLpop(); });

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
    { id: 'view', name: 'Ansicht', short: 'Ansicht', value: state.view, set: pick('view', 'cr.view'),
      opts: [['grid', 'Raster', 'layout-grid'], ['list', 'Liste', 'list']] },
    { id: 'size', name: 'Größe', short: 'Größe', value: state.size, set: pick('size', 'cr.size'),
      opts: [sq('xs', 'Winzig', 11), sq('s', 'Klein', 14), sq('m', 'Mittel', 17), sq('l', 'Groß', 21)] },
    { id: 'sort', name: 'Sortieren', short: 'Sortieren', value: state.sort, set: pick('sort', 'cr.sort'),
      opts: [['recent', 'Zuletzt gelesen', 'history'], ['name', 'Name A–Z', 'arrow-down-a-z'], ['added', 'Hinzugefügt', 'calendar-plus']] },
    { id: 'group', name: 'Gruppieren', short: 'Gruppieren', value: state.group, set: pick('group', 'cr.group'),
      opts: [['none', 'Keine Gruppen', 'ban'], ['folder', 'Nach Ordner', 'folder'], ['series', 'Nach Serie', 'library'], ['status', 'Nach Status', 'circle-check'], ['format', 'Nach Format', 'file-text'], ['letter', 'Nach A–Z', 'a-large-small']] },
    { id: 'read', name: 'Gelesene Comics', short: 'Gelesene', value: state.readMode, set: v => setReadMode(v),
      opts: [['show', 'Zeigen', 'eye'], ['dim', 'Abdunkeln', 'contrast'], ['hide', 'Ausblenden', 'eye-off']] },
    { id: 'theme', name: 'Erscheinungsbild', short: 'Aussehen', value: themeMode(), set: v => { localStorage.setItem('cr.theme', v); applyTheme(); },
      opts: [['system', 'System', 'monitor-smartphone'], ['light', 'Hell', 'sun'], ['dark', 'Dunkel', 'moon']] },
  ];
}

function vbtn(ic, label, px, onclick, cls = '', text = '') {
  const b = el('button', { class: 'vb ' + cls, type: 'button', title: label, 'aria-label': label, onclick }, icon(ic), text ? el('span', {}, text) : null);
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
    const main = vbtn(cur[2], `${g.name}: ${cur[1]}`, cur[3], () => { viewSub = open ? null : g.id; fillStrip(); }, open ? 'act' : '', g.short);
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
  setModal(strip);
}

function openGearPop(anchor = $('#settingsBtn')) {
  const problems = getProblems();
  const linked = comics.filter(c => handles.has(c.key)).length;
  openLpop(anchor, 'menu', [
    updateAvailable ? mitem('refresh-cw', 'Neue Version installieren', () => { closeLpop(); applyUpdate(); }, 'verfügbar') : null,
    mitem('folder-check', FOLDER_PICK ? 'Ordner wählen' : 'Dateien wählen', () => { closeLpop(); pick(FOLDER_PICK ? 'folder' : 'files', 'Mehr: verbinden'); },
      comics.length ? `${linked} von ${comics.length}` : ''),
    FOLDER_PICK ? mitem('files', 'Einzelne Dateien wählen', () => { closeLpop(); pick('files', 'Mehr: Dateien'); }) : null,
    problems.length ? mitem('triangle-alert', 'Nicht lesbare Dateien', () => { closeLpop(); openProblems(); }, String(problems.length)) : null,
    el('div', { class: 'msep' }),
    mitem('download', 'Sicherung speichern', () => { closeLpop(); exportBackup(); }, comics.length ? (backupDue(true) ? 'nicht aktuell' : 'aktuell') : ''),
    mitem('upload', 'Sicherung einspielen', () => { closeLpop(); $('#backupPicker').click(); }),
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
    mitem('file-text', 'Protokoll', () => { closeLpop(); openLog(); }, (n => n ? `${n} Fehler` : '')(logStats().error)),
    el('p', { class: 'muted small ver' }, 'Version ' + BUILD + (debugOn ? ' · Debug' : '')),
  ]);
}

function renderSelbar() {
  const bar = $('#selbar');
  bar.hidden = !state.select;
  if (!state.select) return;
  const n = selected.size;
  bar.replaceChildren(
    el('span', { class: 'sel-count' }, n ? comicsN(n) + ' gewählt' : 'Comics antippen'),
    el('button', { class: 'btn', type: 'button', disabled: n ? null : '', onclick: () => bulkRead(true) }, 'Gelesen'),
    el('button', { class: 'btn', type: 'button', disabled: n ? null : '', onclick: () => bulkRead(false) }, 'Ungelesen'),
    el('button', { class: 'btn', type: 'button', disabled: n ? null : '', onclick: () => openSeriesSheet(comics.filter(c => selected.has(c.key)), endSelect) }, icon('tag'), 'Serie'),
    el('button', { class: 'btn danger', type: 'button', disabled: n ? null : '', onclick: bulkRemove }, 'Entfernen'),
    el('button', { class: 'btn primary', type: 'button', onclick: endSelect }, 'Fertig'));
}
function startSelect() { state.select = true; selected.clear(); closeSheet(); closeLpop(); render(); }
function endSelect() { state.select = false; selected.clear(); render(); }
async function bulkRead(read) {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length) return;
  if (!read && list.some(c => c.lastRead > 0) && !confirm(`Lesestand von ${comicsN(list.length)} zurücksetzen?\nDie Seitenzahl, bei der du aufgehört hast, geht dabei verloren.`)) return;
  await setRead(list, read);
  endSelect();
}
async function bulkRemove() {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length || !confirm(`${comicsN(list.length)} aus der Bibliothek entfernen?\nDie Dateien selbst bleiben unverändert.`)) return;
  const gone = new Set();
  for (const c of list) {
    try { await deleteComic(c.key); gone.add(c.key); handles.delete(c.key); }
    catch (e) { dbFail(e); break; }
  }
  comics = comics.filter(c => !gone.has(c.key));
  endSelect();
}

function setReadMode(mode) {
  state.readMode = mode;
  localStorage.setItem('cr.readMode', mode);
  render();
}

function openHelp() {
  const part = (title, ...items) => el('section', { class: 'help-part' }, el('h3', {}, title),
    el('ul', {}, ...items.map(([lead, text]) => el('li', {}, lead ? el('strong', {}, lead + ' ') : null, text))));
  openSheet('Hilfe',
    el('div', { class: 'help-grid' },
      part('Comics verbinden',
        ['Ordner wählen:', 'Mehr (Zahnrad) → „Ordner wählen“ oder in der Infoleiste „Ordner verbinden“. Den Comic-Ordner in Dateien/iCloud auswählen. Es wird nichts kopiert, die App liest die Dateien nur beim Lesen.'],
        ['Nach jedem Neustart:', 'den Ordner einmal erneut wählen. Safari erlaubt keinen dauerhaften Zugriff. Fortschritt, Cover und Einstellungen bleiben erhalten.'],
        ['Neue und umbenannte Comics:', 'Ordner erneut wählen. Neue werden eingelesen, bekannte nur wieder verbunden. Umbenannte Dateien erkennt die App an der Dateigröße, der Lesestand bleibt.'],
        ['Formate:', 'CBZ, ZIP, CBR (RAR4 und RAR5) und PDF. Solide oder verschlüsselte RAR-Archive gehen nicht, sie stehen dann unter Mehr → „Nicht lesbare Dateien“.'],
        ['iCloud:', 'Liegt eine Datei nur in der Cloud, lädt iOS sie erst beim Lesen, das dauert bei 1–2 GB eine Weile. Die App zeigt dann „wird aus iCloud geladen“ mit einer Zeit und den Knopf „Überspringen“. Am sichersten: in der Dateien-App den Ordner lange drücken → „Jetzt laden“ und warten, dann erst verbinden. Während des Einlesens bleibt der Bildschirm an.']),
      part('Bibliothek',
        ['Weiterlesen:', 'oben das zuletzt gelesene Comic groß, daneben weitere angefangene (eines pro Serie). „Alle ›“ zeigt alle angefangenen.'],
        ['Filter und Suche:', 'Alle, Ungelesen, Angefangen, Gelesen. „Neu“ erscheint, wenn beim Ordner-Verbinden neue Comics dazugekommen sind (bis du sie öffnest oder unter Mehr die Markierung entfernst). Die Lupe sucht in Titel, Dateiname, Serie und Ordner.'],
        ['Darstellung (Regler-Symbol):', 'Schmale Leiste: das Symbol zeigt die aktuelle Wahl, Antippen klappt links eine Liste mit den Möglichkeiten auf. Raster oder Liste, Größe von Winzig bis Groß (auch in der Liste), Sortierung, Gruppieren nach Ordner, Serie, Status, Format oder A–Z, gelesene Comics zeigen, abdunkeln oder ausblenden, Erscheinungsbild (System, Hell oder Dunkel; der Reader bleibt immer dunkel). Das Doppelpfeil-Symbol daneben klappt alle Gruppen ein oder aus.'],
        ['Gruppen:', 'Kopfzeile antippen klappt sie auf oder zu. Der Doppelhaken markiert die ganze Gruppe als gelesen oder ungelesen.'],
        ['Auswählen (Häkchen-Symbol):', 'mehrere Comics antippen, dann Gelesen, Ungelesen, Serie oder Entfernen.'],
        ['Einzelnes Comic:', '„⋯“ auf der Karte oder lang drücken: gelesen/ungelesen, Lesefortschritt zurücksetzen, Serie ändern, aus der Bibliothek entfernen (die Datei bleibt unverändert).']),
      part('Serien und Gruppen',
        ['Automatisch:', 'Bei „Gruppieren nach Serie“ fasst die App Schreibvarianten („Event Horizon - Inferno“ und „Event Horizon: Inferno“), Zusätze wie „Part Two“ und einzelne Tippfehler selbst zusammen.'],
        ['Von Hand:', 'Stift in der Gruppenkopfzeile, „Serie“ in der Auswahl oder „Serie ändern“ im Kartenmenü. Einen vorhandenen Namen wählen führt Serien zusammen, „Automatisch“ hebt die Zuweisung auf.'],
        ['Gruppen aufräumen:', 'Unter Mehr. Zeigt Vorschläge, die du zusammenführen oder getrennt lassen kannst.'],
        ['Reihenfolge:', 'Innerhalb einer Serie nach Bandnummer, sonst nach Name.']),
      part('Lesen',
        ['Blättern:', 'Rand links oder rechts antippen oder wischen. Bei vergrößerter Seite scrollt das Antippen erst weiter.'],
        ['Leisten und Zoom:', 'Mitte antippen blendet Leisten ein und aus. Doppeltippen zoomt, zwei Finger zoomen frei, ein Finger verschiebt. Beim Umblättern bleibt der Zoom erhalten, die nächste Seite beginnt links oben (bei Manga rechts oben). Ganz herauszoomen setzt zurück.'],
        ['Schließen:', 'langes Wischen nach unten oder „Bibliothek“ oben links.'],
        ['Untere Leiste:', 'Übersicht (Vorschaubilder, nicht bei CBR), Kapitel, Anpassen, Doppelseite, Richtung, Ränder.'],
        ['Anpassen:', 'Füllen (Standard, Seite wird bis 15 % gestreckt, bleibt ganz sichtbar), Ganze Seite oder Breite. Gilt je Serie.'],
        ['Doppelseite:', 'Auto zeigt zwei Seiten nur im Querformat. Richtung „R → L“ ist für Manga (je Serie). Ränder schneidet weiße oder schwarze Ränder ab.'],
        ['Springen:', 'auf „12 / 48“ tippen und die Seitenzahl eintippen, oder den Schieber ziehen (hältst du an, siehst du die Seite). Nach einem Sprung erscheint oben links kurz „Seite N“, damit kommst du zurück.'],
        ['Bildschirm:', 'Beim Lesen bleibt der Bildschirm an. Nach 20 Minuten ohne Eingabe darf er wieder ausgehen.'],
        ['Letzte Seite:', 'Am rechten Rand erscheint der nächste Band, antippen öffnet ihn. „Bibliothek“ führt zurück. Das „?“ oben im Reader erklärt alle Symbole.']),
      part('Sicherung und Daten',
        ['Wo liegt was:', 'Fortschritt, Cover und Einstellungen liegen nur im Speicher von Safari auf diesem Gerät. Die Comics bleiben in iCloud. Ein anderes Gerät hat eine eigene, leere Bibliothek.'],
        ['Risiko:', 'Bei knappem Speicher kann iOS Websitedaten löschen. Dann sind Lesestand und Serien weg, die Comics nicht.'],
        ['Sicherung speichern:', 'Mehr → „Sicherung speichern“ legt Lesestand, Serien und Einstellungen als kleine Datei ab (ohne Cover und Comics) (ein Tippen, in iCloud sichern). Die App erinnert daran, wenn sie nicht aktuell ist.'],
        ['Einspielen:', 'Mehr → „Sicherung einspielen“. Liegt die Datei „comicreader-backup.json“ im Comic-Ordner, wird sie beim Ordner wählen automatisch eingespielt.'],
        ['Vollbild:', 'In Safari Teilen → „Zum Home-Bildschirm“, dann startet die App ohne Safari-Leisten.']),
      part('Updates und Probleme',
        ['Update:', 'Die App prüft bei jedem Öffnen. Ist noch nichts verbunden, lädt sie die neue Version selbst. Sind Comics verbunden, erscheint ein gelber Punkt am Zahnrad und eine Zeile mit „Aktualisieren“. Danach startet die App neu, du wählst den Ordner einmal erneut und das zuletzt geöffnete Comic geht auf derselben Seite weiter. Die Version steht unten in der Bibliothek und unter Mehr.'],
        ['Comic öffnet nicht:', 'Der Ordner ist nicht verbunden. Ordner erneut wählen.'],
        ['Fehlersuche:', 'Mehr → „Protokoll“ zeigt, was die App getan hat. „Kopieren“ oder „Teilen“ schickt es weiter.'],
        ['Kein Zugriff auf Dateien:', 'Dateien-App prüfen, ob der Ordner vollständig aus iCloud geladen ist.'])));
}
const saveCollapsed = () => localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed]));
function groupKeys() {
  if (!isGrouped()) return [];
  const hide = hidingRead();                             // komplett ausgeblendete Gruppen stehen nicht in der Liste
  return groupComics(visibleComics(), state.group).filter(([, items]) => !hide || items.some(c => !isRead(c))).map(([n]) => state.group + ':' + n);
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
  const sugg = el('div', { class: 'chapters' });
  const apply = async name => { closeSheet(); await assignSeries(list, name); if (onDone) onDone(); };
  const ok = el('button', { class: 'btn primary', type: 'button', onclick: () => input.value.trim() && apply(input.value) }, 'Zuweisen');
  const refresh = () => {
    const q = seriesKey(input.value);
    const hits = known.filter(n => n !== input.value.trim() && (!q || seriesKey(n).includes(q) || q.includes(seriesKey(n)))).sort((a, b) => collator.compare(a, b)).slice(0, 8);
    sugg.replaceChildren(...hits.map(n => el('button', { class: 'choice', type: 'button', onclick: () => { input.value = n; refresh(); } }, el('strong', {}, n))));
    ok.disabled = !input.value.trim();
  };
  input.addEventListener('input', refresh);
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && input.value.trim()) apply(input.value); });
  refresh();
  const manual = list.some(c => c.seriesManual);
  openSheet('Serie zuweisen',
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
        try {
          if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'Comic-Reader Protokoll' });
          else { const a = el('a', { href: URL.createObjectURL(file), download: file.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
        } catch (e) { if (!e || e.name !== 'AbortError') toast('Teilen ging nicht: ' + ((e && e.message) || e), { error: true }); }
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
    el('p', { class: 'muted small' }, 'Diese Dateien konnten nicht gelesen werden oder wurden übersprungen. Liegt eine Datei nur in iCloud: in der Dateien-App den Ordner lange drücken → „Jetzt laden“, dann den Ordner erneut verbinden. Solide oder verschlüsselte RAR-Archive lassen sich mit dem PC-Skript tools/cbr2cbz.mjs verlustfrei in CBZ umpacken.'),
    el('div', { class: 'chapters' }, ...list.map(p => el('div', { class: 'problem' },
      el('strong', {}, p.name), el('span', { class: 'muted small' }, `${(p.size / 1048576).toFixed(0)} MB · ${p.reason}`)))),
    el('button', { class: 'btn', type: 'button', onclick: () => { setProblems([]); closeSheet(); } }, 'Liste leeren'));
}

// ---------------------------------------------------------------- Import
let markNewImports = false;      // gesetzt, wenn die Bibliothek schon Comics hatte: dann sind neue Dateien "Neu"

class SkippedError extends Error {}
const SLOW_AFTER_S = 4;          // so lange darf eine Datei brauchen, bevor der iCloud-Hinweis erscheint
const sizeText = bytes => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1).replace('.', ',')} GB` : `${Math.max(1, Math.round(bytes / 1048576))} MB`;
let skipNow = null;
$('#skipBtn').addEventListener('click', () => skipNow && skipNow());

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
    showProgress(`Wird aus iCloud geladen … ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (${sizeText(file.size)}): ${file.name}`, i / n);
  }, 1000);
  try { return await Promise.race([work(ctx), skip]); }
  finally { clearInterval(tick); skipNow = null; btn.hidden = true; }
}

// Lesefehler von iOS, wenn die Datei in iCloud liegt und nicht geladen werden kann
const ICLOUD_HINT = 'Datei nicht geladen oder offline. In der Dateien-App den Ordner lange drücken → „Jetzt laden“.';
function readReason(e) {
  if (e instanceof UnsupportedComicError) return e.message;
  if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return ICLOUD_HINT;
  return (e && e.message) || String(e);
}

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
    await putComic(rec);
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

async function handleFiles(files) {
  if (importing) { toast('Es läuft gerade ein Import. Bitte warten, bis er fertig ist.'); return; }
  const picked = [...files];
  const list = picked.filter(f => COMIC_RE.test(f.name) && !f.name.startsWith('._') && f.size > 0);
  let restored = null;
  const backups = picked.filter(f => BACKUP_RE.test(f.name) && !f.name.startsWith('._'));
  if (backups.length) restored = await importBackupFiles(backups).catch(e => { dlog('Sicherung lesen: ' + ((e && e.message) || e)); return null; });
  dlog(`Auswahl: ${picked.length} Dateien, ${list.length} Comics, ${pickStart ? ms(pickStart) : '?'} nach dem Tippen`);
  if (!list.length) {
    if (restored) { render(); toast(restoredText(restored)); }
    else if (backups.length) toast('Die Sicherung im Ordner ist schon eingelesen.');
    else if (picked.length) toast('Keine Comics gefunden (CBZ, CBR, ZIP oder PDF).', { error: true });
    return;
  }
  requestPersistence();
  const root = ((list.find(f => f.webkitRelativePath) || {}).webkitRelativePath || '').split('/')[0];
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
    const rec = comics.find(c => c.key === key);
    if (!rec) { if (!dup) fresh.push(file); continue; }
    const folder = folders.get(file);
    if (folder !== undefined && (rec.folder || '') !== folder) { rec.folder = folder; dirty.push(rec); }
    first = first || rec;
  }
  const renamed = await adoptRenamed(fresh, new Set(list.map(fileKey)), list.some(f => f.webkitRelativePath), folders);
  await Promise.all(dirty.map(r => putComic(r).catch(dbFail)));
  render();
  const needMeta = comics.some(c => needsBackfill(c) && handles.has(c.key));
  markNewImports = comics.length > 0;
  if (fresh.length || needMeta) { importing = true; await acquireWakeLock(); }
  try {
    for (const [i, file] of fresh.entries()) {
      const key = fileKey(file);
      try {
        const rec = await withSlowHint('Indexiere', i, fresh.length, file, ctx => importFile(file, ctx));
        const folder = folders.get(file);
        if (folder) { rec.folder = folder; await putComic(rec); }          // leer = ohne Gruppe
        clearProblem(file.name);
        first = first || rec;
        if (!(i % 5)) render();                          // Bibliothek wächst sichtbar mit
      } catch (e) {
        handles.delete(key);
        if (e instanceof SkippedError) {
          dlog(`Import übersprungen: ${file.name} (${(file.size / 1048576).toFixed(0)} MB)`, 'warn');
          skipped.push(file.name);
          addProblem(file, 'übersprungen, noch nicht aus iCloud geladen');
          continue;
        }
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
  if (errors.length) toast(`${comicsN(errors.length)} nicht lesbar${skipped.length ? `, ${skipped.length} übersprungen` : ''} (Details unter „Mehr“). ${errors[0]}`, { error: true });
  else if (skipped.length) toast(`${comicsN(skipped.length)} übersprungen (noch nicht aus iCloud geladen). Beim nächsten Verbinden wird erneut versucht. Details unter „Mehr“.`, { error: true });
  else if (list.length > 1 || renamed) toast(`${comicsN(list.length)} verbunden${fresh.length ? `, ${fresh.length} neu indexiert` : ''}${renamed ? `, ${renamed} umbenannte erkannt (Lesestand bleibt)` : ''}.${restored ? ' ' + restoredText(restored) : ''}`);
  const wanted = pendingKey && comics.find(c => c.key === pendingKey);
  if (wanted && handles.has(wanted.key)) { pendingKey = resumeKey = null; return startReading(wanted); }
  if (wanted && list.length === 1) { toast('Das war nicht die passende Datei. Bitte die Datei mit dem gleichen Namen wählen.', { error: true }); return; }
  pendingKey = resumeKey = null;
  if (list.length === 1 && first && !errors.length) startReading(first);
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

async function removeComic(c) {
  if (!confirm(`„${c.title}“ aus der Bibliothek entfernen?\nDie Datei selbst bleibt unverändert.`)) return;
  await deleteComic(c.key);
  comics = comics.filter(x => x.key !== c.key);
  handles.delete(c.key);
  render();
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

function nextComic(rec) {
  const list = comics.filter(c => sameSeries(c, rec)).sort(compareVolumes);
  const i = list.findIndex(c => c.key === rec.key);
  return i >= 0 ? list.slice(i + 1).find(c => !isRead(c)) || null : null;   // bereits gelesene Bände überspringen
}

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
    toast(`${rec.title}: ${(e && e.message) || e}`, { error: true });
    return;
  }
  if (ticket !== openTicket) { comic.close().catch(() => {}); return; }       // inzwischen zurückgegangen oder etwas anderes geöffnet
  hideToast();
  flushProgress();
  active = rec;
  if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(dbFail); }
  await reader.open(comic, { title: rec.title, startPage: rec.page >= rec.pages - 1 ? 0 : rec.page, prefs: prefsFor(rec) });
  if (old) old.close().catch(() => {});
}

function openFromLibrary(key) {
  const rec = comics.find(c => c.key === key);
  if (!rec) return;
  if (!handles.has(key)) {              // muss synchron im Tippen passieren, sonst blockt iOS den Dateidialog
    pendingKey = key;
    pickStart = now();
    if (FOLDER_PICK) {                  // ein Ordner verbindet gleich alle Comics, nicht nur dieses
      const folder = localStorage.getItem('cr.folder');
      toast(folder ? `Bitte den Ordner „${folder}“ wählen, dann sind alle verbunden.` : 'Bitte den Comic-Ordner wählen, dann sind alle verbunden.');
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
async function startReading(rec) {
  if (openingKey === rec.key || !$('#reader').hidden) return;  // zweites Tippen auf dasselbe Comic während des Öffnens ignorieren
  const ticket = ++openTicket;
  openingKey = rec.key;
  try { await openForReading(rec, ticket); } finally { if (ticket === openTicket) openingKey = null; }
}

async function openForReading(rec, ticket) {
  toast('Öffne …', { sticky: true });
  clearTimeout(slowOpen);
  slowOpen = setTimeout(() => toast('Öffne … Dateien aus iCloud werden dabei erst geladen und brauchen etwas länger.', { sticky: true }), 3000);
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
    toast(`${rec.title}: ${(e && e.message) || e}`, { error: true });
    return;
  }
  if (ticket !== openTicket) { comic.close().catch(() => {}); return; }
  clearTimeout(slowOpen);
  hideToast();
  active = rec;
  libScroll = window.scrollY;
  history.pushState({ reader: true }, '');
  $('#library').hidden = true;
  const start = rec.page >= rec.pages - 1 ? 0 : rec.page;      // fertig gelesen: von vorn
  await reader.open(comic, { title: rec.title, startPage: start, prefs: prefsFor(rec) });
}

function onPage(page, last = page) {
  if (!active) return;
  active.page = last >= active.pages - 1 ? last : page;           // Doppelseite: ist die letzte Seite im Paar, zählt der Band als gelesen
  active.lastRead = Date.now();
  delete active.isNew;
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
for (const id of ['#picker', '#folderPicker']) {
  $(id).addEventListener('change', e => {
    const files = e.target.files;
    dlog(`change (${id}): ${files.length} Dateien nach ${pickStart ? ms(pickStart) : '?'}`);
    if (files.length) toast(`${files.length} Dateien erhalten, lese Liste …`, { sticky: true });
    handleFiles(files).catch(err => toast(String((err && err.message) || err), { error: true })).finally(() => { e.target.value = ''; });
  });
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
  const resume = active ? { key: active.key, page: active.page, at: Date.now() } : null;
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
