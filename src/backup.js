// Sicherung der Bibliothek (Index, Lesefortschritt, Einstellungen) als kleine JSON-Datei.
// Enthält nie Comic-Dateien und keine Cover (die werden beim Verbinden neu erzeugt).
// Liegt die Datei im Comic-Ordner, liest die App sie beim Verbinden des Ordners automatisch ein.

export const BACKUP_NAME = 'comicreader-backup.json';
export const BACKUP_RE = /^comicreader-backup.*\.json$/i;

const FIELDS = ['key', 'name', 'size', 'title', 'format', 'pages', 'chapters', 'page', 'lastRead', 'added',
  'series', 'seriesManual', 'number', 'manga', 'metaChecked', 'folder'];
const FILL = ['series', 'seriesManual', 'number', 'manga', 'folder'];           // nur ergänzen, wenn lokal leer

export function buildBackup(comics, prefs, now = Date.now()) {
  return {
    app: 'comic-reader',
    version: 1,
    exported: now,
    prefs,
    comics: comics.map(c => Object.fromEntries(FIELDS.filter(f => c[f] !== undefined && c[f] !== null).map(f => [f, c[f]]))),
  };
}

/** Kurzer Fingerabdruck des Inhalts (ohne Zeitstempel): erkennt, ob sich seit der letzten Sicherung etwas geändert hat. */
export function fingerprint(backup) {
  const s = JSON.stringify([backup.comics, backup.prefs]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h) + ':' + s.length;
}

export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Keine gültige Sicherung (kein JSON).'); }
  if (!data || data.app !== 'comic-reader' || !Array.isArray(data.comics)) throw new Error('Keine Sicherung dieser App.');
  if (data.version > 1) throw new Error('Die Sicherung stammt aus einer neueren Version der App.');
  data.comics = data.comics.filter(c => c && typeof c.key === 'string' && c.key && typeof c.name === 'string'
    && Number.isFinite(c.pages) && c.pages > 0);
  return data;
}

/**
 * Führt eine Sicherung mit den lokalen Comics zusammen: Unbekannte Comics kommen dazu (ohne Cover),
 * bei bekannten gewinnt der jüngere Lesestand, fehlende Angaben werden ergänzt. Nichts wird gelöscht.
 */
export function mergeBackup(local, data) {
  const byKey = new Map(local.map(c => [c.key, c]));
  const changed = [];
  let added = 0, updated = 0;
  for (const b of data.comics) {
    const c = byKey.get(b.key);
    if (!c) {
      const rec = { ...b, page: b.page || 0, lastRead: b.lastRead || 0, added: b.added || Date.now(), title: b.title || b.name, coverData: null };
      local = [...local, rec];
      byKey.set(rec.key, rec);
      changed.push(rec);
      added++;
      continue;
    }
    let touched = false;
    if ((b.lastRead || 0) > (c.lastRead || 0)) { c.page = b.page || 0; c.lastRead = b.lastRead; touched = true; updated++; }
    for (const f of FILL) if ((c[f] === undefined || c[f] === null || c[f] === '') && b[f] !== undefined && b[f] !== null) { c[f] = b[f]; touched = true; }
    if (touched) changed.push(c);
  }
  return { comics: local, changed, added, updated };
}
