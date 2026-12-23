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

/** Alle Dateien samt Unterordnern, mit demselben Pfad wie bei der Ordnerwahl über das Dateifeld.
 *  Was sich nicht lesen lässt (gesperrt, nicht aus der Cloud geladen), landet mit seinem Namen in `unreadable`. */
export async function folderFiles(dir, unreadable = [], prefix = dir.name) {
  const files = [];
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.')) continue;
    const path = `${prefix}/${entry.name}`;
    try {
      if (entry.kind === 'directory') { files.push(...await folderFiles(entry, unreadable, path)); continue; }
      const file = await entry.getFile();
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      files.push(file);
    } catch { unreadable.push(entry.name); }
  }
  return files;
}

/** Darf die App in den Ordner schreiben? Fragt den Browser, deshalb nur direkt nach einem Tipp aufrufen. */
export async function folderWritable(handle) {
  const options = { mode: 'readwrite' };
  if (await handle.queryPermission(options) === 'granted') return true;
  return await handle.requestPermission(options) === 'granted';
}

/** Löscht eine Datei endgültig. `parts` ist der Weg unterhalb des Ordners, `same` prüft, ob dort noch dieselbe Datei liegt. */
export async function removeFile(dir, parts, same) {
  for (const name of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
  const name = parts[parts.length - 1];
  if (!same(await (await dir.getFileHandle(name)).getFile())) throw new Error('Die Datei hat sich geändert. Ordner neu verbinden.');
  await dir.removeEntry(name);
}
