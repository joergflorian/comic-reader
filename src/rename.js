// Umbenannte Dateien wiedererkennen.
//
// Ein Comic wird über "Dateiname|Größe" gefunden (db.js). Wird eine Datei in der Dateien-App umbenannt, passt der Schlüssel nicht mehr.
// Die Größe in Bytes bleibt aber gleich. Beim Verbinden wird deshalb jede "neue" Datei mit den Einträgen verglichen, die ihre Datei
// nicht mehr gefunden haben: Gibt es zu einer Größe genau einen verwaisten Eintrag und genau eine neue Datei, ist es dasselbe Comic.
// Mehrdeutige Fälle (mehrere Dateien mit exakt gleicher Größe) werden nie geraten, sondern wie neue Comics behandelt.

export const MIN_RENAME_SIZE = 64 * 1024;       // winzige Dateien können zufällig gleich groß sein

/**
 * @param {{key:string,size:number}[]} orphans  Einträge, deren Datei in der Auswahl fehlt
 * @param {{name:string,size:number}[]} fresh   Dateien der Auswahl, die zu keinem Eintrag passen
 * @returns {{rec:object,file:object}[]}        eindeutig zugeordnete Paare
 */
export function matchRenames(orphans, fresh) {
  const bySize = (list, get) => {
    const m = new Map();
    for (const x of list) { const s = get(x); if (s >= MIN_RENAME_SIZE) (m.get(s) || m.set(s, []).get(s)).push(x); }
    return m;
  };
  const o = bySize(orphans, r => r.size), f = bySize(fresh, x => x.size);
  const pairs = [];
  for (const [size, recs] of o) {
    const files = f.get(size);
    if (recs.length === 1 && files && files.length === 1) pairs.push({ rec: recs[0], file: files[0] });
  }
  return pairs;
}
