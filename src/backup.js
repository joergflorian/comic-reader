// Sicherung der Bibliothek (Index, Lesefortschritt, Einstellungen) als kleine JSON-Datei.
// Enthält nie Comic-Dateien und keine Cover (die werden beim Verbinden neu erzeugt).
// Liegt die Datei im Comic-Ordner, liest die App sie beim Verbinden des Ordners automatisch ein.

export const BACKUP_NAME = 'comicreader-backup.json';
export const BACKUP_RE = /^comicreader-backup.*\.json$/i;

const FIELDS = ['key', 'name', 'size', 'title', 'format', 'pages', 'chapters', 'page', 'lastRead', 'added',
  'series', 'seriesManual', 'number', 'manga', 'metaChecked', 'folder', 'marked', 'trash'];
const FILL = ['series', 'seriesManual', 'number', 'manga', 'folder'];           // nur ergänzen, wenn lokal leer

// Nach key sortiert: sonst hinge der Fingerabdruck davon ab, ob die Liste gerade eingelesen oder aus der DB geladen wurde.
export function buildBackup(comics, prefs, now = Date.now(), removed = []) {
  const clean = (list, fields) => [...list].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(c => Object.fromEntries(fields.filter(f => c[f] !== undefined && c[f] !== null).map(f => [f, c[f]])));
  return {
    app: 'comic-reader',
    version: 1,
    exported: now,
    prefs,
    comics: clean(comics, FIELDS),
    ...(removed.length ? { removed: clean(removed, [...FIELDS, 'removed']) } : {}),
  };
}

/** Kurzer Fingerabdruck des Inhalts (ohne Zeitstempel): erkennt, ob sich seit der letzten Sicherung etwas geändert hat. */
export function fingerprint(backup) {
  const s = JSON.stringify([backup.comics, backup.prefs, ...(backup.removed ? [backup.removed] : [])]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h) + ':' + s.length;
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Keine gültige Sicherung (kein JSON).'); }
  if (!data || data.app !== 'comic-reader' || !Array.isArray(data.comics)) throw new Error('Keine Sicherung dieser App.');
  if (data.version > 1) throw new Error('Die Sicherung stammt aus einer neueren Version der App.');
  data.comics = data.comics.map(cleanComic).filter(Boolean);
  data.removed = (Array.isArray(data.removed) ? data.removed : []).map(r => {
    const c = cleanComic(r);
    if (c && Number.isFinite(r.removed)) c.removed = r.removed;
    return c;
  }).filter(Boolean);
  return data;
}

const STR = ['title', 'format', 'series', 'seriesManual', 'folder'];
const NUM = ['size', 'page', 'lastRead', 'added'];
/** Übernimmt nur bekannte Felder mit passendem Typ: eine beschädigte oder von Hand bearbeitete Datei darf die Bibliothek nicht lahmlegen. */
function cleanComic(c) {
  if (!c || typeof c !== 'object' || typeof c.key !== 'string' || !c.key || typeof c.name !== 'string' || !c.name) return null;
  if (!Number.isFinite(c.pages) || c.pages <= 0 || c.pages > 100000) return null;
  const out = { key: c.key, name: c.name, pages: Math.floor(c.pages) };
  for (const f of STR) if (typeof c[f] === 'string') out[f] = c[f];
  for (const f of NUM) if (Number.isFinite(c[f]) && c[f] >= 0) out[f] = c[f];
  if (Number.isFinite(c.number)) out.number = c.number;
  if (typeof c.manga === 'boolean') out.manga = c.manga;
  if (typeof c.metaChecked === 'boolean') out.metaChecked = c.metaChecked;
  if (c.marked === true) out.marked = true;
  if (c.trash === true) out.trash = true;
  if (Array.isArray(c.chapters)) out.chapters = c.chapters.filter(x => x && typeof x.title === 'string' && Number.isFinite(x.start));
  if (!out.format) out.format = /\.(cbr|rar)$/i.test(c.name) ? 'cbr' : /\.pdf$/i.test(c.name) ? 'pdf' : 'cbz';
  return out;
}

/**
 * Führt eine Sicherung mit den lokalen Comics zusammen: Unbekannte Comics kommen dazu (ohne Cover),
 * bei bekannten gewinnt der jüngere Lesestand, fehlende Angaben werden ergänzt. Nichts wird gelöscht.
 * Entfernte Comics (hier oder in der Sicherung) kommen nicht wieder dazu.
 */
export function mergeBackup(local, data, localRemoved = []) {
  const byKey = new Map(local.map(c => [c.key, c]));
  const removed = [...localRemoved];
  const out = new Set(removed.map(c => c.key));
  for (const r of data.removed || []) if (!byKey.has(r.key) && !out.has(r.key)) { removed.push(r); out.add(r.key); }
  const changed = [];
  let added = 0, updated = 0;
  for (const b of data.comics) {
    const c = byKey.get(b.key);
    if (!c && out.has(b.key)) continue;
    if (!c) {
      const rec = { ...b, page: b.page || 0, lastRead: b.lastRead || 0, added: b.added || Date.now(), title: b.title || b.name, coverData: null };
      local = [...local, rec];
      byKey.set(rec.key, rec);
      changed.push(rec);
      added++;
      continue;
    }
    let touched = false;
    if ((b.lastRead || 0) > (c.lastRead || 0)) {
      c.page = b.page || 0; c.lastRead = b.lastRead; touched = true; updated++;
      if (b.marked) c.marked = true; else delete c.marked;
    }
    for (const f of FILL) if ((c[f] === undefined || c[f] === null || c[f] === '') && b[f] !== undefined && b[f] !== null) { c[f] = b[f]; touched = true; }
    if (touched) changed.push(c);
  }
  return { comics: local, changed, added, updated, removed };
}
