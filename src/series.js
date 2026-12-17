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
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9À-￿]+/g, ' ')
    .replace(/^(the|a|an|der|die|das|le|la|les)\s+(?=\S)/, '')
    .replace(/\s+/g, ' ').trim();
  return k || String(name).toLowerCase();
}
