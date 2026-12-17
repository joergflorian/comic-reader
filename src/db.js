// Bibliothek in IndexedDB. Gespeichert werden nur Metadaten, Cover und Lesefortschritt, nie die Comic-Dateien selbst.
//
// Datensatz (Schlüssel = "Dateiname|Größe", damit eine Datei nach dem Neustart wiedererkannt wird):
//   { key, name, size, title, format, pages, chapters, page, lastRead, added, coverData (Data-URL des Covers) }

const DB_NAME = 'comicreader';
const STORE = 'comics';

let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const fileKey = file => `${file.name}|${file.size}`;

export const allComics = () => run('readonly', s => s.getAll());
export const getComic = key => run('readonly', s => s.get(key));
export const putComic = rec => run('readwrite', s => { s.put(rec); });
export const deleteComic = key => run('readwrite', s => { s.delete(key); });

/** Bittet den Browser, den Speicher nicht automatisch zu räumen (Safari räumt sonst ungenutzte Web-Daten). */
export async function requestPersistence() {
  try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; }
  catch { return false; }
}
