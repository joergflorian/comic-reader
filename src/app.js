// Bibliothek, Import und Zusammenspiel mit dem Reader.
//
// Dateien werden NICHT kopiert. Pro Sitzung hält die App nur das File-Objekt (handles); dauerhaft gespeichert
// werden Metadaten, Cover und Lesefortschritt. Nach einem Neustart wählt man die Datei erneut (Safari darf sich
// iCloud-Dateien nicht dauerhaft merken), die Zuordnung läuft über "Dateiname|Größe".

import { openComic, UnsupportedComicError } from './archive.js';
import { allComics, putComic, deleteComic, fileKey, requestPersistence } from './db.js';
import { Reader } from './reader.js';
import { dlog, now, ms } from './debug.js';
import { seriesOf } from './series.js';
import { el } from './dom.js';
import { icon } from './icons.js';

const BUILD = '16 (17.12.2026)';
const $ = sel => document.querySelector(sel);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const handles = new Map();     // key -> File (nur diese Sitzung)
let comics = [];               // Datensätze aus der DB
let pendingKey = null;         // Comic, für den gerade die Datei gewählt wird
let saveTimer = null;
let pickStart = 0;             // nur für die Zeitmessung im Debug-Log
let active = null;             // Datensatz des geöffneten Comics
let libScroll = 0;             // Scrollposition der Bibliothek, solange gelesen wird

const COMIC_RE = /\.(cbz|cbr|zip|rar|pdf)$/i;
const FOLDER_PICK = 'webkitdirectory' in HTMLInputElement.prototype;   // Safari ab iOS 18.4
const collapsed = new Set(JSON.parse(localStorage.getItem('cr.collapsed') || '[]'));
const selected = new Set();
const SIZES = { s: 118, m: 150, l: 200 };
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

const state = {
  sort: localStorage.getItem('cr.sort') || 'recent',
  group: localStorage.getItem('cr.group') || 'series',
  filter: localStorage.getItem('cr.filter') || 'all',
  size: localStorage.getItem('cr.size') || 'm',
  hideRead: localStorage.getItem('cr.hideRead') === '1',     // gelesene Comics ausblenden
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
const seriesName = c => c.series || seriesOf(c.name);
const compareVolumes = (a, b) => ((a.number != null && b.number != null) ? a.number - b.number : 0) || collator.compare(a.name, b.name);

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
    await putComic(rec).catch(() => {});
    url ? fixed++ : lost++;
  }
  if (fixed || lost) dlog(`Covers umgestellt: ${fixed} ok, ${lost} neu zu erzeugen`);
}

// ---------------------------------------------------------------- Sheets (Menüs von unten)
function openSheet(title, ...nodes) {
  const sh = $('#libSheet');
  sh.querySelector('.sheet-body').replaceChildren(
    el('div', { class: 'sheet-head' }, el('h2', {}, title), el('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Fertig')),
    ...nodes.filter(Boolean));
  sh.hidden = false;
}
function closeSheet() { $('#libSheet').hidden = true; }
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
];

function visibleComics() {
  const q = state.query.trim().toLowerCase();
  const pass = (FILTERS.find(f => f[0] === state.filter) || FILTERS[0])[2];
  const list = comics.filter(c => pass(c) && (!q || c.title.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)));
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
    if (read) { c.page = Math.max(0, c.pages - 1); c.lastRead = c.lastRead || t; }
    else { c.page = 0; c.lastRead = 0; }
  }
  await Promise.all(list.map(c => putComic(c).catch(() => {})));
  render();
}

// Gruppierungsarten: liefert für ein Comic den Gruppennamen; "order" sortiert die Gruppen, "inner" die Comics darin
const NO_FOLDER = 'Ohne Ordner', SINGLES = 'Einzelbände';
const STATUS_ORDER = ['Angefangen', 'Ungelesen', 'Gelesen'];
const GROUPINGS = {
  folder: { label: 'Nach Ordner', of: c => c.folder || NO_FOLDER, last: [NO_FOLDER], inner: 'name' },
  series: { label: 'Nach Serie', of: seriesName, last: [SINGLES], inner: 'name', singles: true },
  status: { label: 'Nach Lesestatus', of: c => isRead(c) ? 'Gelesen' : c.lastRead ? 'Angefangen' : 'Ungelesen', order: STATUS_ORDER },
  format: { label: 'Nach Format', of: c => formatLabel(c.format) },
  letter: { label: 'Nach Anfangsbuchstabe', of: c => { const ch = c.title.trim().charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; }, last: ['#'] },
};
const READING_KEY = '\u0000reading';

function isGrouped() { return state.group in GROUPINGS && (state.group !== 'folder' || comics.some(c => c.folder)); }

function groupComics(list, mode) {
  const g = GROUPINGS[mode];
  const groups = new Map();
  for (const c of list) {
    const name = g.of(c);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(c);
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

function readingList() {
  return comics.filter(c => c.lastRead && !isRead(c)).sort((a, b) => b.lastRead - a.lastRead).slice(0, 8);
}

function render() {
  $('#library').style.setProperty('--card-min', (SIZES[state.size] || 150) + 'px');
  $('#library').classList.toggle('selecting', state.select);
  const grid = $('#grid');
  const full = visibleComics();
  // Gelesene ausblenden (nicht bei der Suche und nicht im Filter "Gelesen", sonst fände man sie nicht mehr)
  const hide = state.hideRead && state.filter !== 'read' && !state.query.trim();
  const list = hide ? full.filter(c => !isRead(c)) : full;
  const hiddenN = full.length - list.length;
  const showAll = el('button', { class: 'btn', type: 'button', onclick: () => setHideRead(false) }, 'Einblenden');
  const hint = hiddenN ? el('p', { class: 'muted none hidden-hint' }, `${comicsN(hiddenN)} gelesen und ausgeblendet. `, showAll) : null;
  if (!list.length && comics.length) {
    grid.replaceChildren(hiddenN ? el('p', { class: 'muted none' }, 'Alles gelesen ✓ ', showAll) : el('p', { class: 'muted none' }, 'Keine Comics in dieser Ansicht.'));
  } else if (!isGrouped()) {
    grid.replaceChildren(...[el('div', { class: 'grid' }, ...list.map(card)), hint].filter(Boolean));
  } else {
    const sections = [];
    const section = (name, items, key, opts) => {
      const open = !collapsed.has(key);
      sections.push(el('section', { class: 'group' }, groupHeader(name, items, key, opts), open ? el('div', { class: 'grid' }, ...items.map(card)) : null));
    };
    const reading = !state.query.trim() && state.filter === 'all' && state.group !== 'status' ? readingList() : [];
    if (reading.length) section('Weiterlesen', reading, READING_KEY, { markable: false });
    for (const [name, items] of groupComics(full, state.group)) {
      const visible = hide ? items.filter(c => !isRead(c)) : items;
      if (visible.length) section(name, visible, state.group + ':' + name, { all: items });   // Kopfzeile zählt weiter alle Bände
    }
    grid.replaceChildren(...[...sections, hint].filter(Boolean));
  }
  $('#empty').hidden = comics.length > 0;
  renderFilters();
  renderHeader();
  renderBanner();
  renderSelbar();
}

function renderFilters() {
  const box = $('#filters');
  box.hidden = !comics.length;
  box.replaceChildren(...FILTERS.map(([key, label, fn]) =>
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
    const unread = list.filter(c => !isRead(c));
    head.append(el('button', {
      class: 'group-action', type: 'button',
      'aria-label': unread.length ? `${name}: ${comicsN(unread.length)} als gelesen markieren` : `${name}: alle Comics als ungelesen markieren`,
      onclick: () => {
        const msg = unread.length
          ? `${comicsN(unread.length)} in „${name}“ als gelesen markieren?`
          : `${comicsN(list.length)} in „${name}“ als ungelesen zurücksetzen? Der Lesefortschritt geht dabei verloren.`;
        if (confirm(msg)) setRead(unread.length ? unread : list, !!unread.length);
      },
    }, unread.length ? 'Alle gelesen' : 'Alle ungelesen'));
  }
  return head;
}

function card(c) {
  const linked = handles.has(c.key);
  const sel = state.select && selected.has(c.key);
  const li = el('div', { class: 'card' + (linked ? '' : ' offline') + (sel ? ' selected' : '') + (isRead(c) ? ' read' : ''), 'data-key': c.key });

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
      if (c.coverData) { c.coverData = null; putComic(c).catch(() => {}); dlog(`Cover kaputt: ${c.name}`); }
    };
    img.src = c.coverData;
    cover.append(img);
  }
  if (state.select) cover.append(el('span', { class: 'check' + (sel ? ' on' : ''), 'aria-hidden': 'true' }, sel ? '✓' : ''));
  else if (isRead(c)) cover.append(el('span', { class: 'done', 'aria-label': 'Gelesen' }, '✓'));
  if (c.lastRead && !isRead(c)) {
    const pct = c.pages > 1 ? Math.round(100 * Math.min(c.page + 1, c.pages) / c.pages) : 0;
    cover.append(el('div', { class: 'progress' }, el('i', { style: `width:${pct}%` })));
  }

  const meta = c.lastRead ? `Seite ${c.page + 1} von ${c.pages} · ${formatLabel(c.format)}` : `${c.pages} Seiten · ${formatLabel(c.format)}`;
  open.append(cover, el('div', { class: 'card-title' }, c.title), el('div', { class: 'card-meta' }, meta));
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
    choice('Aus Bibliothek entfernen', 'Die Datei selbst bleibt unverändert', () => { closeSheet(); removeComic(c); }, 'danger'));
}

// ---------------------------------------------------------------- Banner, Auswahlmodus, Ansicht, Probleme
function renderBanner() {
  const banner = $('#banner');
  const unlinked = comics.filter(c => !handles.has(c.key)).length;
  if (!comics.length || !unlinked) { banner.hidden = true; return; }
  const folder = localStorage.getItem('cr.folder');
  const total = comics.length, linked = total - unlinked;
  let text;
  if (!FOLDER_PICK) text = `${unlinked} Comics sind noch nicht mit ihrer Datei verbunden. Wähle die Dateien aus.`;
  else if (!linked) text = folder
    ? `Zum Lesen den Ordner „${folder}“ einmal wählen. Alle Comics werden sofort verbunden, ohne etwas zu kopieren.`
    : 'Zum Lesen den Comic-Ordner einmal wählen. Alle Comics werden sofort verbunden, ohne etwas zu kopieren.';
  else text = `${linked} von ${total} Comics verbunden. Wähle den Ordner erneut für die restlichen ${unlinked}.`;
  banner.hidden = false;
  banner.replaceChildren(el('p', {}, text),
    el('button', { class: 'btn primary', type: 'button', onclick: () => pick(FOLDER_PICK ? 'folder' : 'files', 'Alle verbinden') },
      FOLDER_PICK ? 'Ordner wählen' : 'Dateien verbinden'));
}

function pick(kind, why) {                                  // muss synchron aus einem Tippen aufgerufen werden
  pendingKey = null;
  pickStart = now();
  dlog('Klick: ' + why);
  (kind === 'folder' ? $('#folderPicker') : $('#picker')).click();
}

function openAddMenu() {
  if (!FOLDER_PICK) return pick('files', 'Dateien hinzufügen');
  openSheet('Comics hinzufügen',
    choice('Ordner wählen', 'Empfohlen: alle Comics im Ordner und in Unterordnern, Unterordner werden Gruppen', () => { closeSheet(); pick('folder', 'Ordner wählen'); }),
    choice('Einzelne Dateien wählen', 'Nur ausgewählte CBZ-, CBR-, ZIP- oder PDF-Dateien', () => { closeSheet(); pick('files', 'Dateien hinzufügen'); }));
}

// ---------------------------------------------------------------- Kopfzeile
let resumeKey = null;
const setIcon = (sel, name) => $(sel).replaceChildren(icon(name));

function openMoreMenu() {
  const problems = getProblems();
  openSheet('Menü',
    choice('Ansicht und Sortierung', 'Gruppieren, sortieren, Kartengröße', openViewSheet),
    choice(state.hideRead ? 'Gelesene einblenden' : 'Gelesene ausblenden', 'Gelesene Comics aus der Liste nehmen oder wieder zeigen', () => { closeSheet(); setHideRead(!state.hideRead); }),
    choice('Comics auswählen', 'Mehrere auf einmal als gelesen markieren oder entfernen', startSelect),
    choice(FOLDER_PICK ? 'Ordner neu verbinden' : 'Dateien verbinden', 'Nach einem Neustart nötig, damit die Comics lesbar sind', () => { closeSheet(); pick(FOLDER_PICK ? 'folder' : 'files', 'Menü: verbinden'); }),
    problems.length ? choice(`Nicht lesbare Dateien (${problems.length})`, 'Anzeigen, warum sie fehlen', openProblems) : null,
    choice('Hilfe', 'Verbinden, Lesen, Gesten und wo die Daten liegen', openHelp));
}

function initHeader() {
  setIcon('#searchBtn', 'search'); setIcon('#viewBtn', 'arrow-up-down'); setIcon('#selectBtn', 'square-check-big');
  setIcon('#addBtn', 'plus'); setIcon('#moreBtn', 'ellipsis');
  $('#viewBtn').addEventListener('click', openViewSheet);
  $('#hideBtn').addEventListener('click', () => setHideRead(!state.hideRead));
  $('#selectBtn').addEventListener('click', () => { if (state.select) endSelect(); else startSelect(); });
  $('#moreBtn').addEventListener('click', openMoreMenu);
  $('#resumeBtn').addEventListener('click', () => { if (resumeKey) openFromLibrary(resumeKey); });
  $('#linkBtn').addEventListener('click', () => {
    const open = comics.filter(c => !handles.has(c.key)).length;
    if (open) pick(FOLDER_PICK ? 'folder' : 'files', 'Status: verbinden');       // synchron aus dem Tippen, sonst blockt iOS den Dialog
    else toast(`Alle ${comicsN(comics.length)} sind verbunden.`);
  });
  // Schmal: die Suche ist ein Symbol, das sich zum Feld aufklappt
  const box = $('#searchBox'), input = $('#search');
  $('#searchBtn').addEventListener('click', () => { box.classList.add('open'); input.focus(); });
  input.addEventListener('blur', () => { if (!input.value) box.classList.remove('open'); });
}

function renderHeader() {
  const reading = readingList()[0];
  resumeKey = reading ? reading.key : null;
  const rb = $('#resumeBtn');
  rb.hidden = !reading;
  if (reading) {
    rb.replaceChildren(icon('play'), el('span', { class: 'label' }, `Weiter · S. ${reading.page + 1}`));
    rb.setAttribute('aria-label', `Weiterlesen: ${reading.title}, Seite ${reading.page + 1}`);
    rb.title = `Weiterlesen: ${reading.title}`;
  }
  const hb = $('#hideBtn');
  hb.replaceChildren(icon(state.hideRead ? 'eye-off' : 'eye'));
  hb.setAttribute('aria-pressed', String(state.hideRead));
  hb.setAttribute('aria-label', state.hideRead ? 'Gelesene einblenden' : 'Gelesene ausblenden');
  hb.title = hb.getAttribute('aria-label');
  const total = comics.length, linked = comics.filter(c => handles.has(c.key)).length, all = linked === total;
  const lb = $('#linkBtn');
  lb.hidden = !total;
  lb.className = all ? 'tool' : 'btn hot';
  lb.replaceChildren(icon('folder-check'), ...(all ? [] : [el('span', {}, `${linked}/${total}`)]));
  lb.setAttribute('aria-label', all ? `Alle ${total} Comics verbunden` : `${linked} von ${total} Comics verbunden, tippen zum Verbinden`);
  lb.title = lb.getAttribute('aria-label');
  $('#selectBtn').setAttribute('aria-pressed', String(state.select));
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
    el('button', { class: 'btn danger', type: 'button', disabled: n ? null : '', onclick: bulkRemove }, 'Entfernen'),
    el('button', { class: 'btn primary', type: 'button', onclick: endSelect }, 'Fertig'));
}
function startSelect() { state.select = true; selected.clear(); closeSheet(); render(); }
function endSelect() { state.select = false; selected.clear(); render(); }
async function bulkRead(read) {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length) return;
  await setRead(list, read);
  endSelect();
}
async function bulkRemove() {
  const list = comics.filter(c => selected.has(c.key));
  if (!list.length || !confirm(`${comicsN(list.length)} aus der Bibliothek entfernen?\nDie Dateien selbst bleiben unverändert.`)) return;
  for (const c of list) { await deleteComic(c.key); handles.delete(c.key); }
  comics = comics.filter(c => !selected.has(c.key));
  endSelect();
}

function setHideRead(on) {
  state.hideRead = on;
  localStorage.setItem('cr.hideRead', on ? '1' : '0');
  render();
}

function openViewSheet() {
  const rebuild = () => { render(); openViewSheet(); };
  const groupList = el('div', { class: 'chapters' }, ...Object.entries(GROUPINGS).map(([v, g]) =>
    el('button', {
      class: 'chapter', type: 'button', 'aria-pressed': String(state.group === v),
      onclick: () => { state.group = v; localStorage.setItem('cr.group', v); rebuild(); },
    }, el('span', {}, g.label), el('span', { class: 'tick' }, state.group === v ? '✓' : '')))
    .concat(el('button', {
      class: 'chapter', type: 'button', 'aria-pressed': String(state.group === 'none'),
      onclick: () => { state.group = 'none'; localStorage.setItem('cr.group', 'none'); rebuild(); },
    }, el('span', {}, 'Ohne Gruppen'), el('span', { class: 'tick' }, state.group === 'none' ? '✓' : ''))));
  const problems = getProblems();
  openSheet('Ansicht',
    segRow('Sortierung', state.sort, [['recent', 'Zuletzt gelesen'], ['name', 'Name'], ['added', 'Hinzugefügt']],
      v => { state.sort = v; localStorage.setItem('cr.sort', v); rebuild(); }),
    el('div', { class: 'row' }, el('div', { class: 'label' }, 'Gruppierung'), groupList),
    segRow('Kartengröße', state.size, [['s', 'Klein'], ['m', 'Mittel'], ['l', 'Groß']],
      v => { state.size = v; localStorage.setItem('cr.size', v); rebuild(); }),
    segRow('Gelesene Comics', state.hideRead ? 'hide' : 'show', [['show', 'Abgedunkelt anzeigen'], ['hide', 'Ausblenden']],
      v => { setHideRead(v === 'hide'); openViewSheet(); }),
    isGrouped() ? el('div', { class: 'row two' },
      el('button', { class: 'btn', type: 'button', onclick: () => { for (const k of groupKeys()) collapsed.add(k); saveCollapsed(); rebuild(); } }, 'Alle zuklappen'),
      el('button', { class: 'btn', type: 'button', onclick: () => { collapsed.clear(); saveCollapsed(); rebuild(); } }, 'Alle aufklappen')) : null,
    choice('Comics auswählen', 'Mehrere auf einmal als gelesen markieren oder entfernen', startSelect),
    problems.length ? choice(`Nicht lesbare Dateien (${problems.length})`, 'Anzeigen, warum sie fehlen', openProblems) : null,
    choice('Hilfe', 'Verbinden, Lesen, Gesten und wo die Daten liegen', openHelp));
}

function openHelp() {
  const part = (title, ...lines) => el('div', { class: 'help-part' }, el('h3', {}, title), ...lines.map(t => el('p', { class: 'muted' }, t)));
  openSheet('Hilfe',
    part('Comics verbinden', 'Über „+ Hinzufügen“ den Comic-Ordner aus Dateien/iCloud wählen. Dabei wird nichts kopiert, die App liest die Dateien nur.',
      'Nach jedem Neustart der App den Ordner einmal erneut wählen. Safari erlaubt keinen dauerhaften Zugriff. Alles Gemerkte (Fortschritt, Covers) bleibt erhalten.'),
    part('Lesen', 'Rand links/rechts antippen blättert, Mitte zeigt die Leiste, Doppeltippen zoomt, nach unten wischen schließt. Im Reader erklärt das „?“ oben alle Symbole.'),
    part('Ordnen', 'Unter „Ansicht“ gruppierst du nach Ordner, Serie, Status, Format oder Anfangsbuchstabe. Lang drücken oder „⋯“ öffnet das Menü einer Karte.'),
    part('Wo liegen die Daten?', 'Nur im Speicher von Safari auf diesem Gerät. Die Comics selbst bleiben in iCloud. Ein anderes Gerät hat eine eigene, leere Bibliothek.'));
}
const saveCollapsed = () => localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed]));
function groupKeys() {
  return isGrouped() ? [READING_KEY, ...groupComics(visibleComics(), state.group).map(([n]) => state.group + ':' + n)] : [];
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
    el('p', { class: 'muted small' }, 'Diese Dateien konnten nicht gelesen werden. Solide oder verschlüsselte RAR-Archive lassen sich mit dem PC-Skript tools/cbr2cbz.mjs verlustfrei in CBZ umpacken.'),
    el('div', { class: 'chapters' }, ...list.map(p => el('div', { class: 'problem' },
      el('strong', {}, p.name), el('span', { class: 'muted small' }, `${(p.size / 1048576).toFixed(0)} MB · ${p.reason}`)))),
    el('button', { class: 'btn', type: 'button', onclick: () => { setProblems([]); closeSheet(); } }, 'Liste leeren'));
}

// ---------------------------------------------------------------- Import
async function importFile(file) {
  const t0 = now();
  const comic = await openComic(file);
  dlog(`Import: ${file.name} (${(file.size / 1048576).toFixed(0)} MB) geöffnet in ${ms(t0)}`);
  try {
    const t1 = now();
    const coverData = await makeCoverData(await comic.getPage(0));
    dlog(`Import: Cover erzeugt in ${ms(t1)}, gesamt ${ms(t0)}`);
    const meta = await comic.readMeta();
    const rec = {
      key: fileKey(file), name: file.name, size: file.size,
      title: comic.title || metaTitle(meta) || titleFromName(file.name),
      format: comic.format, pages: comic.pageCount, chapters: comic.chapters || [],
      page: 0, lastRead: 0, added: Date.now(), coverData, metaChecked: true,
      index: comic.index || null,         // RAR: Kopfdaten-Index, damit das Öffnen nicht erneut alle Header liest
    };
    applyMeta(rec, meta);
    await putComic(rec);
    comics.push(rec);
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
    showProgress(`Ergänze ${i + 1} von ${todo.length}: ${rec.name}`, i / todo.length);
    try {
      const comic = await openComic(handles.get(rec.key), { index: rec.index });
      try {
        if (!rec.metaChecked) applyMeta(rec, await comic.readMeta());
        if (!rec.coverData) rec.coverData = await makeCoverData(await comic.getPage(0));
      } finally { await comic.close(); }
    } catch (e) { dlog(`Nachbearbeiten-Fehler: ${rec.name}: ${(e && e.message) || e}`); }
    rec.metaChecked = true;
    await putComic(rec).catch(() => {});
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
  } catch (e) { dlog('Wake Lock nicht möglich: ' + ((e && e.message) || e)); }
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

async function handleFiles(files) {
  const picked = [...files];
  const list = picked.filter(f => COMIC_RE.test(f.name) && !f.name.startsWith('._') && f.size > 0);
  dlog(`Auswahl: ${picked.length} Dateien, ${list.length} Comics, ${pickStart ? ms(pickStart) : '?'} nach dem Tippen`);
  if (!list.length) {
    if (picked.length) toast('Keine Comics gefunden (CBZ, CBR, ZIP oder PDF).', { error: true });
    return;
  }
  requestPersistence();
  const root = ((list.find(f => f.webkitRelativePath) || {}).webkitRelativePath || '').split('/')[0];
  if (root) localStorage.setItem('cr.folder', root);
  const folders = folderNames(list);
  const errors = [];
  const dirty = [];
  const fresh = [];
  let first = null;
  for (const file of list) {
    const key = fileKey(file);
    handles.set(key, file);                            // Verbinden kostet nichts: nur merken, nicht lesen
    const rec = comics.find(c => c.key === key);
    if (!rec) { fresh.push(file); continue; }
    const folder = folders.get(file);
    if (folder !== undefined && (rec.folder || '') !== folder) { rec.folder = folder; dirty.push(rec); }
    first = first || rec;
  }
  await Promise.all(dirty.map(r => putComic(r).catch(() => {})));
  render();
  const needMeta = comics.some(c => needsBackfill(c) && handles.has(c.key));
  if (fresh.length || needMeta) { importing = true; await acquireWakeLock(); }
  try {
    for (const [i, file] of fresh.entries()) {
      const key = fileKey(file);
      showProgress(`Indexiere ${i + 1} von ${fresh.length}: ${file.name}`, i / fresh.length);
      try {
        const rec = await importFile(file);
        const folder = folders.get(file);
        if (folder) { rec.folder = folder; await putComic(rec); }          // leer = ohne Gruppe
        clearProblem(file.name);
        first = first || rec;
        if (!(i % 5)) render();                          // Bibliothek wächst sichtbar mit
      } catch (e) {
        handles.delete(key);
        const reason = e instanceof UnsupportedComicError ? e.message : (e && e.message) || String(e);
        dlog(`Import-Fehler: ${file.name} (${(file.size / 1048576).toFixed(0)} MB): ${(e && e.name) || ''} ${reason}`);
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
  if (errors.length) toast(`${comicsN(errors.length)} nicht lesbar (Details unter „Ansicht“). ${errors[0]}`, { error: true });
  else if (list.length > 1) toast(`${list.length} Comics verbunden${fresh.length ? `, ${fresh.length} neu indexiert` : ''}.`);
  const wanted = pendingKey && comics.find(c => c.key === pendingKey);
  if (wanted && handles.has(wanted.key)) { pendingKey = null; return startReading(wanted); }
  if (wanted && list.length === 1) { toast('Das war nicht die passende Datei. Bitte die Datei mit dem gleichen Namen wählen.', { error: true }); return; }
  pendingKey = null;
  if (list.length === 1 && first && !errors.length) startReading(first);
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
  const saved = readPrefs()[seriesName(rec)];
  if (saved) return saved;
  return rec.manga ? { rtl: true } : {};
}
function savePrefs(rec, prefs) {
  const all = readPrefs();
  all[seriesName(rec)] = prefs;
  localStorage.setItem(PREFS_KEY, JSON.stringify(all));
}

function nextComic(rec) {
  const name = seriesName(rec);
  const list = comics.filter(c => seriesName(c) === name).sort(compareVolumes);
  const i = list.findIndex(c => c.key === rec.key);
  return i >= 0 && list.length > 1 ? list[i + 1] || null : null;
}

/** Vom Reader aus direkt zum nächsten Band wechseln (ohne Umweg über die Bibliothek). */
async function continueWith(rec) {
  if (!handles.has(rec.key)) return;
  toast('Öffne …', { sticky: true });
  let comic;
  try {
    comic = await openComic(handles.get(rec.key), { index: rec.index });
  } catch (e) {
    hideToast();
    toast(`${rec.title}: ${(e && e.message) || e}`, { error: true });
    return;
  }
  hideToast();
  flushProgress();
  const old = reader.comic;
  active = rec;
  if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(() => {}); }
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

async function startReading(rec) {
  toast('Öffne …', { sticky: true });
  const slowOpen = setTimeout(() => toast('Öffne … Dateien aus iCloud werden dabei erst geladen und brauchen etwas länger.', { sticky: true }), 3000);
  let comic;
  try {
    const t0 = now();
    comic = await openComic(handles.get(rec.key), { index: rec.index });
    dlog(`Öffnen: ${rec.name} (${comic.format}, ${comic.pageCount} Seiten) in ${ms(t0)}`);
    if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(() => {}); }
  } catch (e) {
    clearTimeout(slowOpen);
    hideToast();
    toast(`${rec.title}: ${(e && e.message) || e}`, { error: true });
    return;
  }
  clearTimeout(slowOpen);
  hideToast();
  active = rec;
  libScroll = window.scrollY;
  history.pushState({ reader: true }, '');
  $('#library').hidden = true;
  const start = rec.page >= rec.pages - 1 ? 0 : rec.page;      // fertig gelesen: von vorn
  await reader.open(comic, { title: rec.title, startPage: start, prefs: prefsFor(rec) });
}

function onPage(page) {
  if (!active) return;
  active.page = page;
  active.lastRead = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushProgress, 800);
}

function flushProgress() {
  clearTimeout(saveTimer);
  if (active) putComic(active).catch(() => {});
}

function afterClose() {
  dispatchEvent(new Event('cr-reader-closed'));
  flushProgress();
  active = null;
  $('#library').hidden = false;
  render();
  window.scrollTo(0, libScroll);                      // dort weitermachen, wo man in der Bibliothek war
  if (history.state && history.state.reader) history.back();
}

const reader = new Reader($('#reader'), {
  onPage, onClose: afterClose,
  onPrefs: prefs => { if (active) savePrefs(active, prefs); },
  onEnd: () => {
    const next = active && nextComic(active);
    return next ? { title: next.title, linked: handles.has(next.key) } : null;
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
addEventListener('error', e => dlog('Fehler: ' + e.message));
addEventListener('unhandledrejection', e => dlog('Promise-Fehler: ' + ((e.reason && e.reason.message) || e.reason)));

// ---------------------------------------------------------------- Start
$('#addBtn').addEventListener('click', openAddMenu);
initHeader();
for (const id of ['#picker', '#folderPicker']) {
  $(id).addEventListener('change', e => {
    const files = e.target.files;
    dlog(`change (${id}): ${files.length} Dateien nach ${pickStart ? ms(pickStart) : '?'}`);
    if (files.length) toast(`${files.length} Dateien erhalten, lese Liste …`, { sticky: true });
    handleFiles(files).catch(err => toast(String((err && err.message) || err), { error: true })).finally(() => { e.target.value = ''; });
  });
}
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });

comics = await allComics();
await migrateCovers();
render();
$('#version').textContent = 'Version ' + BUILD;

// Offline-Fähigkeit: nur über HTTPS (oder mit ?sw=1 lokal), damit lokale Entwicklung nicht gecacht wird
if ('serviceWorker' in navigator && (location.protocol === 'https:' || new URLSearchParams(location.search).has('sw'))) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloadWanted = false;
  // Neue App-Version erkannt: neu laden, sobald man nicht gerade liest
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    if ($('#reader').hidden) location.reload(); else reloadWanted = true;
  });
  addEventListener('cr-reader-closed', () => { if (reloadWanted) location.reload(); });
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
