# Datenmodell

Die App speichert **nur Metadaten, Cover und Lesefortschritt**. Comic-Dateien werden nie kopiert oder gespeichert.

## IndexedDB

- Datenbank: `comicreader`, Version 1
- Object Store: `comics`, `keyPath: 'key'`
- Zugriff: `src/db.js`

### Schlüssel

`key = "<Dateiname>|<Größe in Bytes>"`, z. B. `Hellboy v01.cbz|183450123`.

Damit erkennt die App eine Datei nach dem Neustart wieder, ohne die Datei lesen zu müssen. Folgen:

- Zwei Dateien mit gleichem Namen **und** gleicher Größe in verschiedenen Ordnern sind für die App dasselbe Comic.
- Wird eine Datei umbenannt, ändert sich der Schlüssel. `src/rename.js` ordnet den alten Datensatz dem neuen Schlüssel zu, wenn genau eine verwaiste Datensatz-Größe und genau eine neue Datei dieselbe Größe (mindestens 64 KB) haben. Bei Mehrdeutigkeit wird nicht geraten.

### Datensatz

| Feld | Typ | Bedeutung |
|---|---|---|
| `key` | string | Schlüssel, siehe oben |
| `name` | string | Dateiname |
| `size` | number | Dateigröße in Bytes |
| `title` | string | Anzeigetitel (ComicInfo „Title“, sonst Serie + Nummer, sonst aus dem Dateinamen) |
| `format` | `'cbz' \| 'cbr' \| 'pdf'` | erkanntes Format |
| `pages` | number | Seitenzahl |
| `chapters` | `{ title, start }[]` | Kapitel bei Sammelbänden mit Unterordnern, sonst `[]` |
| `page` | number | zuletzt gelesene Seite (0-basiert) |
| `lastRead` | number (ms) | Zeitpunkt des letzten Lesens, `0` = nie gelesen |
| `added` | number (ms) | Zeitpunkt des Einlesens |
| `coverData` | string \| null | Cover als Data-URL (JPEG) |
| `folder` | string (optional) | Ordnername beim Verbinden (Unterordner mit ` › ` verbunden); leer = ohne Gruppe |
| `series` | string (optional) | Serie aus ComicInfo.xml |
| `seriesManual` | string (optional) | von Hand zugewiesene Serie, hat Vorrang |
| `number` | number (optional) | Bandnummer aus ComicInfo.xml |
| `manga` | boolean (optional) | ComicInfo: Manga von rechts nach links |
| `metaChecked` | boolean | ComicInfo wurde bereits gelesen |
| `index` | object (optional) | RAR: gespeicherter Kopfdaten-Index, damit das Öffnen nicht alle Header erneut liest |
| `marked` | `true` (optional) | von Hand als gelesen abgehakt |
| `trash` | `true` (optional) | zum Löschen vorgemerkt |
| `isNew` | `true` (optional) | „Neu“-Marke, gesetzt wenn die Bibliothek beim Einlesen schon Comics hatte; entfällt beim Öffnen oder Markieren |

**Gelesen** heißt: `lastRead > 0` und `page >= pages - 1`. **Angefangen**: `lastRead > 0` und nicht gelesen.

## localStorage

| Schlüssel | Inhalt |
|---|---|
| `cr.settings` | Reader-Vorgaben: Doppelseite (`spread`), Ränder (`trim`) |
| `cr.seriesPrefs` | Reader-Einstellungen je Serie (`rtl`, `fit`) |
| `cr.folder` | Name des zuletzt gewählten Ordners (für die Infoleiste) |
| `cr.view`, `cr.size`, `cr.sort`, `cr.group`, `cr.filter`, `cr.readMode` | Bibliotheks-Ansicht |
| `cr.theme` | Erscheinungsbild: `system` (Vorgabe), `light` oder `dark`; Teil der Sicherung |
| `cr.collapsed` | eingeklappte Gruppen |
| `cr.dismissedMerges` | abgelehnte Zusammenführungs-Vorschläge |
| `cr.problems` | nicht lesbare Dateien mit Grund (höchstens 200) |
| `cr.backupHash`, `cr.backupSeen`, `cr.lastExport`, `cr.backupSnooze` | Stand der letzten Sicherung und Erinnerung |
| `cr.helpSeen`, `cr.hint` | Einmal-Hinweise (Reader-Hilfe, Home-Bildschirm-Tipp) |
| `cr.fitFill` | Einmal-Migration: „Füllen“ ist Standard, alte Anpassungen wurden zurückgesetzt |
| `cr.log`, `cr.logPrev` | Protokoll dieser und der vorigen Sitzung |

Alle Schlüssel beginnen mit `cr.`.

## Sicherungsdatei

Datei `comicreader-backup.json` (Name muss auf `^comicreader-backup.*\.json$` passen, damit auch Kopien wie `comicreader-backup (1).json` erkannt werden).

```json
{
  "app": "comic-reader",
  "version": 1,
  "exported": 1766000000000,
  "prefs": {
    "settings": { "spread": "auto", "trim": true },
    "seriesPrefs": { "Hellboy": { "rtl": false, "fit": "fill" } },
    "folder": "Comics",
    "view": { "cr.sort": "recent", "cr.group": "series" }
  },
  "comics": [
    {
      "key": "Hellboy v01.cbz|183450123",
      "name": "Hellboy v01.cbz",
      "size": 183450123,
      "title": "Hellboy #1",
      "format": "cbz",
      "pages": 120,
      "page": 41,
      "lastRead": 1765990000000,
      "added": 1765000000000,
      "series": "Hellboy",
      "number": 1,
      "folder": "Hellboy"
    }
  ]
}
```

Enthalten sind je Comic nur diese Felder: `key, name, size, title, format, pages, chapters, page, lastRead, added, series, seriesManual, number, manga, metaChecked, folder, marked, trash`. **Keine Cover, keine Comics, kein `isNew`, kein RAR-Index** (werden beim Verbinden neu erzeugt).

### Einspielen (Regeln)

1. Unbekannte Comics werden **hinzugefügt** (ohne Cover; das Cover entsteht beim Verbinden).
2. Bei bekannten Comics **gewinnt der jüngere Lesestand** (`lastRead` größer).
3. Fehlende Angaben (`series`, `seriesManual`, `number`, `manga`, `folder`) werden ergänzt, vorhandene nicht überschrieben.
4. Es wird **nichts gelöscht**.
5. Einstellungen (`prefs`) füllen nur Lücken: Serien-Einstellungen, die lokal fehlen, Reader-Vorgaben, Ordnername und Ansicht werden nur übernommen, wenn lokal noch nichts gesetzt ist.

Die Prüfung (`parseBackup`) verlangt `app === 'comic-reader'` und eine Comic-Liste. Jeder Eintrag wird Feld für Feld geprüft (`cleanComic`): Pflicht sind `key`, `name` und eine positive Seitenzahl, alle anderen Felder werden nur mit passendem Typ übernommen, unbekannte Felder verworfen. Eine beschädigte oder von Hand bearbeitete Datei kann die Bibliothek so nicht lahmlegen. Eine Sicherung mit `version > 1` wird abgelehnt („stammt aus einer neueren Version“).

### Wann wird erinnert?

Die App erinnert (gelbe Zeile und Punkt am Zahnrad), wenn es Lesestand gibt, sich der Inhalt seit der letzten Sicherung geändert hat (Fingerabdruck über Comics und Einstellungen) und die letzte Sicherung älter als 24 Stunden ist.

## Versionierung des Datenformats

- IndexedDB-Schema: Version 1. Neue Felder können ohne Migration ergänzt werden, weil Datensätze freie Objekte sind. Beim Lesen ist jedes optionale Feld optional.
- Sicherungsformat: `version: 1`.
- Wird eine Änderung nötig, die alte Daten unbrauchbar machte, muss die IndexedDB-Version erhöht und eine Migration in `onupgradeneeded` ergänzt werden.
