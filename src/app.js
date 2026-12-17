// Bibliothek, Import und Zusammenspiel mit dem Reader.
//
// Dateien werden NICHT kopiert. Pro Sitzung hält die App nur das File-Objekt (handles); dauerhaft gespeichert
// werden Metadaten, Cover und Lesefortschritt. Nach einem Neustart wählt man die Datei erneut (Safari darf sich
// iCloud-Dateien nicht dauerhaft merken), die Zuordnung läuft über "Dateiname|Größe".

import { openComic, UnsupportedComicError } from './archive.js';
import { allComics, putComic, deleteComic, fileKey, requestPersistence } from './db.js';
import { Reader } from './reader.js';
import { dlog, now, ms } from './debug.js';

const $ = sel => document.querySelector(sel);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const handles = new Map();     // key -> File (nur diese Sitzung)
let comics = [];               // Datensätze aus der DB
let pendingKey = null;         // Comic, für den gerade die Datei gewählt wird
let coverUrls = [];
let saveTimer = null;
let active = null;             // Datensatz des geöffneten Comics

const state = {
  sort: localStorage.getItem('cr.sort') || 'recent',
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

function render() {
  for (const u of coverUrls) URL.revokeObjectURL(u);
  coverUrls = [];
  const grid = $('#grid');
  const list = visibleComics();
  grid.replaceChildren(...list.map(card));
  $('#empty').hidden = comics.length > 0;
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
  p.textContent = unlinked === comics.length
    ? 'Nach einem Neustart müssen die Dateien neu ausgewählt werden. Du kannst alle auf einmal verbinden.'
    : `${unlinked} Comics sind noch nicht mit ihrer Datei verbunden.`;
  const b = document.createElement('button');
  b.className = 'btn primary';
  b.type = 'button';
  b.textContent = 'Dateien verbinden';
  b.addEventListener('click', () => { pendingKey = null; $('#picker').click(); });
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

async function handleFiles(files) {
  const list = [...files];
  if (!list.length) return;
  requestPersistence();
  const errors = [];
  let first = null;
  for (const [i, file] of list.entries()) {
    const key = fileKey(file);
    handles.set(key, file);
    let rec = comics.find(c => c.key === key);
    if (!rec) {
      toast(`Lese ${file.name} (${i + 1}/${list.length}) …`, { sticky: true });
      try {
        rec = await importFile(file);
      } catch (e) {
        handles.delete(key);
        errors.push(`${file.name}: ${e instanceof UnsupportedComicError ? e.message : (e && e.message) || e}`);
        continue;
      }
    }
    first = first || rec;
  }
  hideToast();
  render();
  if (errors.length) toast(errors.join('\n'), { error: true });
  const wanted = pendingKey && comics.find(c => c.key === pendingKey);
  if (wanted && handles.has(wanted.key)) { pendingKey = null; return startReading(wanted); }
  if (wanted) { toast('Das war nicht die passende Datei. Bitte die Datei mit dem gleichen Namen wählen.', { error: true }); return; }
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
    toast(`Bitte „${rec.name}“ auswählen.`);
    $('#picker').click();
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
  flushProgress();
  active = null;
  $('#library').hidden = false;
  render();
  if (history.state && history.state.reader) history.back();
}

const reader = new Reader($('#reader'), { onPage, onClose: afterClose });
addEventListener('popstate', () => { if (!$('#reader').hidden) reader.close(); });
addEventListener('pagehide', flushProgress);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushProgress(); });

// ---------------------------------------------------------------- Start
$('#add').addEventListener('click', () => { pendingKey = null; $('#picker').click(); });
$('#picker').addEventListener('change', e => {
  const files = e.target.files;
  handleFiles(files).finally(() => { e.target.value = ''; });
});
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
$('#sort').value = state.sort;
$('#sort').addEventListener('change', e => { state.sort = e.target.value; localStorage.setItem('cr.sort', state.sort); render(); });

comics = await allComics();
render();

// Offline-Fähigkeit: nur über HTTPS (oder mit ?sw=1 lokal), damit lokale Entwicklung nicht gecacht wird
if ('serviceWorker' in navigator && (location.protocol === 'https:' || new URLSearchParams(location.search).has('sw'))) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

if (navigator.standalone === false && !localStorage.getItem('cr.hint')) {
  localStorage.setItem('cr.hint', '1');
  toast('Tipp: Über „Teilen“ → „Zum Home-Bildschirm“ startet die App im Vollbild und funktioniert offline.');
}
