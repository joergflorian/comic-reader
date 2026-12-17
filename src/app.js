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

const BUILD = '6 (17.12.2026)';
const $ = sel => document.querySelector(sel);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const handles = new Map();     // key -> File (nur diese Sitzung)
let comics = [];               // Datensätze aus der DB
let pendingKey = null;         // Comic, für den gerade die Datei gewählt wird
let coverUrls = [];
let saveTimer = null;
let pickStart = 0;             // nur für die Zeitmessung im Debug-Log
let active = null;             // Datensatz des geöffneten Comics

const COMIC_RE = /\.(cbz|cbr|zip|rar|pdf)$/i;
const FOLDER_PICK = 'webkitdirectory' in HTMLInputElement.prototype;   // Safari ab iOS 18.4
const collapsed = new Set(JSON.parse(localStorage.getItem('cr.collapsed') || '[]'));

const state = {
  sort: localStorage.getItem('cr.sort') || 'recent',
  group: localStorage.getItem('cr.group') || 'series',
  query: '',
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
const formatLabel = f => ({ cbz: 'CBZ', cbr: 'CBR', pdf: 'PDF' }[f] || f.toUpperCase());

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

// ---------------------------------------------------------------- Bibliothek anzeigen
function visibleComics() {
  const q = state.query.trim().toLowerCase();
  const list = comics.filter(c => !q || c.title.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
  const by = {
    recent: (a, b) => (b.lastRead - a.lastRead) || (b.added - a.added),
    added: (a, b) => b.added - a.added,
    name: (a, b) => collator.compare(a.title, b.title),
  }[state.sort];
  return list.sort(by);
}

const comicsN = n => `${n} ${n === 1 ? 'Comic' : 'Comics'}`;
const isRead = c => c.lastRead > 0 && c.page >= c.pages - 1;

async function setGroupRead(list, read) {
  const t = Date.now();
  for (const c of list) {
    if (read) { c.page = Math.max(0, c.pages - 1); c.lastRead = c.lastRead || t; }
    else { c.page = 0; c.lastRead = 0; }
  }
  await Promise.all(list.map(c => putComic(c).catch(() => {})));
  render();
}

// Kopfzeile einer Gruppe: Ein-/Ausklappen und (bei echten Gruppen) alle Comics als gelesen/ungelesen markieren
function groupHeader(name, list, key, { markable = true } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'group-head';

  const h = document.createElement('button');
  h.type = 'button';
  h.className = 'group-title';
  h.setAttribute('aria-expanded', String(!collapsed.has(key)));
  h.innerHTML = '<span class="chev" aria-hidden="true">▾</span><span class="name"></span><span class="count"></span>';
  h.querySelector('.name').textContent = name;
  h.querySelector('.count').textContent = list.length;
  h.addEventListener('click', () => {
    if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
    localStorage.setItem('cr.collapsed', JSON.stringify([...collapsed]));
    render();
  });
  wrap.append(h);

  if (markable) {
    const unread = list.filter(c => !isRead(c));
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'group-action';
    b.textContent = unread.length ? 'Alle gelesen' : 'Alle ungelesen';
    b.setAttribute('aria-label', unread.length
      ? `${name}: ${comicsN(unread.length)} als gelesen markieren`
      : `${name}: alle Comics als ungelesen markieren`);
    b.addEventListener('click', () => {
      const msg = unread.length
        ? `${comicsN(unread.length)} in „${name}“ als gelesen markieren?`
        : `${comicsN(list.length)} in „${name}“ als ungelesen zurücksetzen? Der Lesefortschritt geht dabei verloren.`;
      if (confirm(msg)) setGroupRead(unread.length ? unread : list, !!unread.length);
    });
    wrap.append(b);
  }
  return wrap;
}

// Gruppierungsarten: liefert für ein Comic den Gruppennamen; "order" sortiert die Gruppen, "inner" die Comics darin
const NO_FOLDER = 'Ohne Ordner', SINGLES = 'Einzelbände';
const STATUS_ORDER = ['Angefangen', 'Ungelesen', 'Gelesen'];
const GROUPINGS = {
  folder: { of: c => c.folder || NO_FOLDER, last: [NO_FOLDER], inner: 'name' },
  series: { of: c => seriesOf(c.name), last: [SINGLES], inner: 'name', singles: true },
  status: { of: c => isRead(c) ? 'Gelesen' : c.lastRead ? 'Angefangen' : 'Ungelesen', order: STATUS_ORDER },
  format: { of: c => formatLabel(c.format) },
  letter: { of: c => { const ch = c.title.trim().charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; }, last: ['#'] },
};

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
  if (g.inner === 'name') for (const items of groups.values()) items.sort((a, b) => collator.compare(a.name, b.name));
  return names.map(n => [n, groups.get(n)]);
}

function render() {
  for (const u of coverUrls) URL.revokeObjectURL(u);
  coverUrls = [];
  const grid = $('#grid');
  const list = visibleComics();
  const mode = state.group;
  const grouped = mode in GROUPINGS && (mode !== 'folder' || comics.some(c => c.folder));
  if (!grouped) {
    grid.replaceChildren(...list.map(card));
  } else {
    const nodes = [];
    if (!state.query.trim() && mode !== 'status') {
      const reading = comics.filter(c => c.lastRead && !isRead(c))
        .sort((a, b) => b.lastRead - a.lastRead).slice(0, 8);
      if (reading.length) {
        nodes.push(groupHeader('Weiterlesen', reading, '\u0000reading', { markable: false }));
        if (!collapsed.has('\u0000reading')) nodes.push(...reading.map(card));
      }
    }
    for (const [name, items] of groupComics(list, mode)) {
      const key = mode + ':' + name;
      nodes.push(groupHeader(name, items, key));
      if (!collapsed.has(key)) nodes.push(...items.map(card));
    }
    grid.replaceChildren(...nodes);
  }
  $('#empty').hidden = comics.length > 0;
  $('#group').closest('label').hidden = !comics.length;
  renderBanner();
}

function card(c) {
  const linked = handles.has(c.key);
  const li = document.createElement('div');
  li.className = 'card' + (linked ? '' : ' offline');

  const open = document.createElement('button');
  open.className = 'card-open';
  open.type = 'button';
  open.setAttribute('aria-label', `${c.title} öffnen`);
  open.addEventListener('click', () => openFromLibrary(c.key));

  const cover = document.createElement('div');
  cover.className = 'cover';
  if (c.cover) {
    const img = new Image();
    img.alt = '';
    img.loading = 'lazy';
    const url = URL.createObjectURL(c.cover);
    coverUrls.push(url);
    img.src = url;
    cover.append(img);
  }
  if (!linked) {
    const b = document.createElement('span');
    b.className = 'badge';
    b.textContent = 'Datei wählen';
    cover.append(b);
  }
  const pct = c.pages > 1 ? Math.round(100 * Math.min(c.page + 1, c.pages) / c.pages) : 0;
  if (c.lastRead) {
    const p = document.createElement('div');
    p.className = 'progress';
    p.innerHTML = `<i style="width:${pct}%"></i>`;
    cover.append(p);
  }

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = c.title;
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  meta.textContent = c.lastRead ? `Seite ${c.page + 1} von ${c.pages} · ${formatLabel(c.format)}` : `${c.pages} Seiten · ${formatLabel(c.format)}`;
  open.append(cover, title, meta);

  const menu = document.createElement('button');
  menu.className = 'card-menu';
  menu.type = 'button';
  menu.textContent = '⋯';
  menu.setAttribute('aria-label', `${c.title}: aus Bibliothek entfernen`);
  menu.addEventListener('click', () => removeComic(c));

  li.append(open, menu);
  return li;
}

function renderBanner() {
  const banner = $('#banner');
  const unlinked = comics.filter(c => !handles.has(c.key)).length;
  if (!comics.length || !unlinked) { banner.hidden = true; return; }
  banner.hidden = false;
  banner.replaceChildren();
  const p = document.createElement('p');
  p.textContent = FOLDER_PICK
    ? (unlinked === comics.length
        ? 'Zum Lesen den Comic-Ordner einmal wählen. Alle Comics darin werden sofort verbunden, ohne etwas zu kopieren.'
        : `${unlinked} Comics sind noch nicht verbunden. Wähle den Ordner erneut.`)
    : `${unlinked} Comics sind noch nicht mit ihrer Datei verbunden. Wähle die Dateien aus.`;
  const b = document.createElement('button');
  b.className = 'btn primary';
  b.type = 'button';
  b.textContent = FOLDER_PICK ? 'Alle verbinden' : 'Dateien verbinden';
  b.addEventListener('click', () => { pendingKey = null; pickStart = now(); dlog('Klick: Alle verbinden'); (FOLDER_PICK ? $('#folderPicker') : $('#picker')).click(); });
  banner.append(p, b);
}

// ---------------------------------------------------------------- Import
async function importFile(file) {
  const t0 = now();
  const comic = await openComic(file);
  dlog(`Import: ${file.name} (${(file.size / 1048576).toFixed(0)} MB) geöffnet in ${ms(t0)}`);
  try {
    const t1 = now();
    const cover = await makeCover(await comic.getPage(0));
    dlog(`Import: Cover erzeugt in ${ms(t1)}, gesamt ${ms(t0)}`);
    const rec = {
      key: fileKey(file), name: file.name, size: file.size,
      title: comic.title || titleFromName(file.name),
      format: comic.format, pages: comic.pageCount, chapters: comic.chapters || [],
      page: 0, lastRead: 0, added: Date.now(), cover,
      index: comic.index || null,         // RAR: Kopfdaten-Index, damit das Öffnen nicht erneut alle Header liest
    };
    await putComic(rec);
    comics.push(rec);
    return rec;
  } finally {
    await comic.close();
  }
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

async function handleFiles(files) {
  const picked = [...files];
  const list = picked.filter(f => COMIC_RE.test(f.name) && !f.name.startsWith('._') && f.size > 0);
  dlog(`Auswahl: ${picked.length} Dateien, ${list.length} Comics, ${pickStart ? ms(pickStart) : '?'} nach dem Tippen`);
  if (!list.length) {
    if (picked.length) toast('Keine Comics gefunden (CBZ, CBR, ZIP oder PDF).', { error: true });
    return;
  }
  requestPersistence();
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
  for (const [i, file] of fresh.entries()) {
    const key = fileKey(file);
    showProgress(`Indexiere ${i + 1} von ${fresh.length}: ${file.name}`, i / fresh.length);
    try {
      const rec = await importFile(file);
      const folder = folders.get(file);
      if (folder) { rec.folder = folder; await putComic(rec); }          // leer = ohne Gruppe
      first = first || rec;
      if (!(i % 5)) render();                          // Bibliothek wächst sichtbar mit
    } catch (e) {
      handles.delete(key);
      dlog(`Import-Fehler: ${file.name} (${(file.size / 1048576).toFixed(0)} MB): ${(e && e.name) || ''} ${(e && e.message) || e}`);
      errors.push(`${file.name}: ${e instanceof UnsupportedComicError ? e.message : (e && e.message) || e}`);
    }
  }
  hideToast();
  showProgress(null);
  render();
  if (fresh.length) dlog(`Import fertig: ${fresh.length} neu, ${errors.length} Fehler`);
  if (errors.length) toast(errors.slice(0, 4).join('\n') + (errors.length > 4 ? `\n… und ${errors.length - 4} weitere` : ''), { error: true });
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
function openFromLibrary(key) {
  const rec = comics.find(c => c.key === key);
  if (!rec) return;
  if (!handles.has(key)) {              // muss synchron im Tippen passieren, sonst blockt iOS den Dateidialog
    pendingKey = key;
    pickStart = now();
    if (FOLDER_PICK) {                  // ein Ordner verbindet gleich alle Comics, nicht nur dieses
      toast('Bitte den Comic-Ordner wählen, dann sind alle verbunden.');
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
  let comic;
  try {
    const t0 = now();
    comic = await openComic(handles.get(rec.key), { index: rec.index });
    dlog(`Öffnen: ${rec.name} (${comic.format}, ${comic.pageCount} Seiten) in ${ms(t0)}`);
    if (comic.index && !rec.index) { rec.index = comic.index; putComic(rec).catch(() => {}); }
  } catch (e) {
    hideToast();
    toast(`${rec.title}: ${(e && e.message) || e}`, { error: true });
    return;
  }
  hideToast();
  active = rec;
  history.pushState({ reader: true }, '');
  $('#library').hidden = true;
  const start = rec.page >= rec.pages - 1 ? 0 : rec.page;      // fertig gelesen: von vorn
  await reader.open(comic, { title: rec.title, startPage: start });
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
  if (history.state && history.state.reader) history.back();
}

const reader = new Reader($('#reader'), { onPage, onClose: afterClose });
addEventListener('popstate', () => { if (!$('#reader').hidden) reader.close(); });
addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => { dlog('Sichtbarkeit: ' + document.visibilityState); if (document.hidden) flushProgress(); });
addEventListener('error', e => dlog('Fehler: ' + e.message));
addEventListener('unhandledrejection', e => dlog('Promise-Fehler: ' + ((e.reason && e.reason.message) || e.reason)));

// ---------------------------------------------------------------- Start
$('#add').addEventListener('click', () => { pendingKey = null; pickStart = now(); dlog('Klick: Dateien hinzufügen'); $('#picker').click(); });
$('#addFolder').hidden = !FOLDER_PICK;
$('#addFolder').addEventListener('click', () => { pendingKey = null; pickStart = now(); dlog('Klick: Ordner wählen'); $('#folderPicker').click(); });
for (const id of ['#picker', '#folderPicker']) {
  $(id).addEventListener('change', e => {
    const files = e.target.files;
    dlog(`change (${id}): ${files.length} Dateien nach ${pickStart ? ms(pickStart) : '?'}`);
    if (files.length) toast(`${files.length} Dateien erhalten, lese Liste …`, { sticky: true });
    handleFiles(files).catch(err => toast(String((err && err.message) || err), { error: true })).finally(() => { e.target.value = ''; });
  });
}
$('#group').value = state.group;
$('#group').addEventListener('change', e => { state.group = e.target.value; localStorage.setItem('cr.group', state.group); render(); });
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
$('#sort').value = state.sort;
$('#sort').addEventListener('change', e => { state.sort = e.target.value; localStorage.setItem('cr.sort', state.sort); render(); });

comics = await allComics();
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
