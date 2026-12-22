// Gemerkter Comic-Ordner (nur am PC, File System Access API).
// Eigene kleine Datenbank, damit die Bibliothek (db.js) unberührt bleibt. Gespeichert wird nur der Zugriff, keine Datei.

const DB_NAME = 'comicreader-folder', STORE = 'dir', KEY = 'comics';

function run(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

export const savedFolder = () => run('readonly', s => s.get(KEY));
export const saveFolder = handle => run('readwrite', s => s.put(handle, KEY));

/** Darf die App den Ordner lesen? `ask` = den Browser danach fragen (nur direkt nach einem Tipp erlaubt). */
export async function folderAccess(handle, ask) {
  const options = { mode: 'read' };
  if (await handle.queryPermission(options) === 'granted') return true;
  return ask && await handle.requestPermission(options) === 'granted';
}

/** Alle Dateien samt Unterordnern, mit demselben Pfad wie bei der Ordnerwahl über das Dateifeld. */
export async function folderFiles(dir, prefix = dir.name) {
  const files = [];
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.')) continue;
    const path = `${prefix}/${entry.name}`;
    if (entry.kind === 'directory') { files.push(...await folderFiles(entry, path)); continue; }
    const file = await entry.getFile();
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    files.push(file);
  }
  return files;
}
