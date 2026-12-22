// Leitet aus einem Dateinamen den Serientitel ab: "Yoko Tsuno 14 - Wotans Feuer.cbr" -> "Yoko Tsuno".
// Reine Heuristik; Dateien ohne erkennbare Nummer behalten ihren bereinigten Namen als eigene "Serie".

export function seriesOf(fileName) {
  let s = fileName.replace(/\.(cbz|cbr|zip|rar|pdf)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')                 // (2020) (Digital) [Scan] ...
    .replace(/\s+/g, ' ').trim();
  const rules = [
    /\s*[-–:]\s*(part|teil|book|buch|chapter|kapitel|volume|vol\.?)\b.*$/i,                  // "... - Part One"
    /\s+(vol(?:ume)?|v|band|bd|nr|no|issue|book|part|teil|tome|t|kapitel|chapter)\.?\s*#?\d+.*$/i,   // "... v03", "... Band 4"
    /\s*#\s*\d+.*$/,                                                                         // "... #12"
    /\s+\d+(?:\s*[-–]\s*\d+)?(?:\s*[-–:]\s.*)?$/,                                            // "... 14 - Titel", "... 001-016"
    /\s*[-–:]\s*(book|buch)?\s*\d+$/i,
  ];
  for (const re of rules) {
    const t = s.replace(re, '').trim();
    if (t && t !== s) { s = t; break; }
  }
  return s.replace(/[\s,\-–:]+$/, '').trim() || fileName;
}

/** Vergleichsschlüssel für Serientitel: ignoriert Groß-/Kleinschreibung, Akzente, Satzzeichen ("Inferno: Teil" = "Inferno - Teil") und ein führendes "The". */
export function seriesKey(name) {
  const k = String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[\u2010-\u2015\u2018\u201C-\u201F]/g, ' ')          // typografische Striche und Anführungszeichen wie normale Trenner
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9À-￿]+/g, ' ')
    .replace(/^(the|a|an|der|die|das|le|la|les)\s+(?=\S)/, '')
    .replace(/\s+/g, ' ').trim();
  return k || String(name).toLowerCase();
}

// ---------------------------------------------------------------- Intelligente Gruppierung
// Eingabe: alle Serien der Bibliothek als { key, name, count, pinned }. "pinned" = vom Nutzer von Hand zugewiesen (wird nie automatisch verschoben).
// Ausgabe:
//   alias        Map Schlüssel -> Zielschlüssel für sichere Fälle, die automatisch zusammengelegt werden:
//                  - Tippfehler (ein Buchstabe Unterschied in einem Wort ab 6 Buchstaben): "Metronom" / "Metronome"
//                  - Zusatz ist nur ein Band-/Ausgabenhinweis: "Into the Unbeing" / "Into the Unbeing Part One", "... Deluxe Edition"
//   suggestions  Vorschläge, die der Nutzer bestätigt: { target, members: [Schlüssel], count }
//                  - ein Titel steckt am Anfang anderer: "Event Horizon" + "Event Horizon Inferno"
//                  - gemeinsamer Anfang mehrerer Serien: "Event Horizon Inferno" + "Event Horizon Dark Descent" -> "Event Horizon"
//                  - zwei Buchstaben Unterschied in einem langen Wort (ab 8 Buchstaben)

const DESC = /^(\d{1,2}|i{1,3}|iv|vi{0,3}|ix|x{1,3}|xi{1,3}|xiv|xv|one|two|three|four|five|six|seven|eight|nine|ten|part|parts|teil|book|buch|volume|vol|band|bd|tome|issue|chapter|kapitel|deluxe|edition|omnibus|collection|complete|hc|tpb|anniversary|special|library|compendium|integral|gesamtausgabe|ausgabe|premiere|expanded|ultimate|oversized|absolute)$/;

function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Gleiche Wortzahl und genau ein Wort unterscheidet sich um höchstens `max` Buchstaben (Wort mindestens `minLen` lang): "Metronom"/"Metronome", aber nicht "Folge A"/"Folge B". */
function typo(ta, tb, max, minLen) {
  if (ta.length !== tb.length) return false;
  let diff = -1;
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] === tb[i]) continue;
    if (diff >= 0) return false;
    diff = i;
  }
  if (diff < 0) return false;
  const a = ta[diff], b = tb[diff];
  return a.length >= minLen && b.length >= minLen && a[0] === b[0] && distance(a, b, max) <= max;
}

const isPrefix = (a, b) => a.length < b.length && a.every((t, i) => t === b[i]);

export function analyzeSeries(entries) {
  const tok = new Map(entries.map(e => [e.key, e.key.split(' ')]));
  const byKey = new Map(entries.map(e => [e.key, e]));
  const alias = new Map();
  const canon = k => { let n = 0; while (alias.has(k) && n++ < 10) k = alias.get(k); return k; };
  const movable = e => !e.pinned;

  // 1) Sichere Fälle: kürzere Schlüssel zuerst, damit Ketten zum kürzesten Titel laufen
  const sorted = [...entries].sort((a, b) => a.key.length - b.key.length || b.count - a.count);
  for (const b of sorted) {
    if (!movable(b)) continue;
    for (const a of sorted) {
      if (a === b || alias.has(a.key)) continue;
      const ta = tok.get(a.key), tb = tok.get(b.key);
      // Zusatz nur Band-/Ausgabenhinweis
      if (isPrefix(ta, tb) && a.key.length >= 4 && tb.slice(ta.length).every(t => DESC.test(t))) { alias.set(b.key, a.key); break; }
      // Tippfehler
      if (typo(ta, tb, 1, 6)) {
        // der größere (bei Gleichstand der kürzere) Titel gewinnt
        if (b.count < a.count || (b.count === a.count && b.key.length >= a.key.length)) { alias.set(b.key, a.key); break; }
      }
    }
  }

  // 2) Vorschläge über die verbleibenden Gruppen
  const alive = entries.filter(e => !alias.has(e.key));
  const countOf = k => alive.find(e => e.key === k)?.count || 0;
  const raw = [];
  for (const a of alive) {                                    // ein Titel steckt am Anfang anderer
    const ta = tok.get(a.key);
    if (a.key.length < 5) continue;
    const longer = alive.filter(b => b !== a && isPrefix(ta, tok.get(b.key)));
    if (longer.length) raw.push({ target: a.name, targetKey: a.key, members: [a.key, ...longer.map(b => b.key)] });
  }
  const buckets = new Map();                                  // gemeinsamer Anfang mehrerer Serien
  for (const e of alive) {
    const t = tok.get(e.key);
    if (t.length < 3) continue;
    const head = t.slice(0, 2).join(' ');
    if (head.length < 8) continue;
    if (!buckets.has(head)) buckets.set(head, []);
    buckets.get(head).push(e);
  }
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    let n = tok.get(list[0].key).length;
    for (const e of list) { const t = tok.get(e.key); let i = 0; while (i < n && i < t.length && t[i] === tok.get(list[0].key)[i]) i++; n = i; }
    if (n < 2) continue;
    const prefix = tok.get(list[0].key).slice(0, n).join(' ');
    if (alive.some(e => e.key === prefix)) continue;           // gibt es schon: Fall oben
    // Name aus dem Original: so viele Wörter, bis ihr Schlüssel den gemeinsamen Anfang erreicht (Artikel und Bindestriche zählen im Schlüssel anders)
    const parts = list[0].name.split(/\s+/);
    let used = 1;
    while (used < parts.length && !seriesKey(parts.slice(0, used).join(' ')).startsWith(prefix)) used++;
    const words = parts.slice(0, used).join(' ').replace(/[\s\-–:,.;]+$/, '');
    raw.push({ target: words, targetKey: prefix, members: list.map(e => e.key) });
  }
  for (let i = 0; i < alive.length; i++) {                    // zwei Buchstaben Unterschied bei langen Titeln
    for (let j = i + 1; j < alive.length; j++) {
      const a = alive[i], b = alive[j];
      if (typo(tok.get(a.key), tok.get(b.key), 2, 8)) { const t = a.count >= b.count ? a : b; raw.push({ target: t.name, targetKey: t.key, members: [a.key, b.key] }); }
    }
  }
  const seen = new Set(), suggestions = [];
  for (const s of raw) {
    const id = [...s.members].sort().join('|');
    if (seen.has(id)) continue;
    seen.add(id);
    suggestions.push({ ...s, id, count: s.members.reduce((n, k) => n + countOf(k), 0) });
  }
  suggestions.sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));
  return { alias, canon, suggestions };
}

/** Bandnummer aus dem Dateinamen: die erste Zahl hinter dem Seriennamen, die kein Jahr ist ("Orbit 9 01" -> 1, "Hellboy 03 - Titel" -> 3). */
export function volumeNumber(fileName) {
  let s = fileName.replace(/\.(cbz|cbr|zip|rar|pdf)$/i, '').replace(/_/g, ' ').replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+/g, ' ').trim();
  const series = seriesOf(fileName);
  if (series.length < s.length && s.startsWith(series)) s = s.slice(series.length);      // Zahlen im Serientitel ("100 Bullets") zählen nicht
  for (const m of s.matchAll(/\d+(?:\.\d+)?/g)) {
    const n = parseFloat(m[0]);
    if (!(n >= 1900 && n <= 2100)) return n;
  }
  return null;
}
