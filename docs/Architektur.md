# Architektur

Der Comic Reader ist eine **Progressive Web App ohne Build-Schritt**: statische Dateien (HTML, CSS, ES-Module), ausgeliefert von GitHub Pages. Es gibt keinen Server, keine Datenbank im Netz und keine Konten. Alles läuft im Browser des Geräts.

## Randbedingungen

Diese Bedingungen bestimmen fast jede Entscheidung (Begründungen in [Entscheidungen](Entscheidungen.md)):

| Randbedingung | Folge |
|---|---|
| Zielgerät ist das iPad, Safari bzw. Home-Bildschirm-App, kein Mac für Entwicklung | Web statt native App; Test über den Browser am PC und auf dem echten iPad |
| Comics liegen in iCloud Drive, 1–2 GB je Datei (CBZ, CBR, ZIP, PDF) | Dateien dürfen nicht in den Browser-Speicher kopiert werden; es wird nur seitenweise gelesen |
| Safari merkt sich Dateizugriffe nicht über Neustarts | Dateien werden pro Sitzung neu „verbunden“; alles Gemerkte hängt an Dateiname und Größe |
| Wenig Arbeitsspeicher auf dem iPad | Wenige Seiten gleichzeitig dekodieren, Object-URLs und Bitmaps freigeben |
| Safari räumt Webdaten bei Speichermangel | Sicherungsdatei, Bitte um dauerhaften Speicher |

## Überblick

```mermaid
flowchart LR
  subgraph Gerät["iPad (Safari / Home-Bildschirm)"]
    UI["app.js<br/>Bibliothek, Import, Menüs"]
    R["reader.js<br/>Lese-Bildschirm"]
    A["archive.js<br/>einheitliche Archiv-Schnittstelle"]
    S["series.js · rename.js<br/>Erkennung"]
    DB[("IndexedDB<br/>comics")]
    LS[("localStorage<br/>Einstellungen")]
    SW["sw.js<br/>Service Worker"]
    Z["zip.js"]
    L["libarchive (WASM)"]
    P["pdf.js"]
  end
  Files[("Dateien-App / iCloud Drive")]
  GH[("GitHub Pages<br/>statische Dateien")]
  UI --> R
  UI --> S
  UI <--> DB
  UI <--> LS
  R --> A
  UI --> A
  A --> Z
  A --> L
  A --> P
  A -- "File.slice()" --> Files
  SW <--> GH
```

Es verlassen nie Comic-Daten das Gerät. Das Netz wird nur benutzt, um die App selbst (HTML, JS, CSS, Bibliotheken) zu laden.

## Module

| Datei | Aufgabe |
|---|---|
| `index.html` | Gerüst: Bibliothek (`#library`), Reader (`#reader`), Dialog-Container (`#libSheet`), versteckte Datei-Eingaben (`#folderPicker`, `#picker`, `#backupPicker`) |
| `src/app.js` | Hauptprogramm: Bibliothek (Gruppen, Filter, Suche, Weiterlesen, Auswahlmodus), Import und Verbinden, Menüs und Dialoge, Hilfe, Sicherung, Protokoll-Anzeige, Start und Service-Worker-Anmeldung |
| `src/reader.js` | Klasse `Reader`: Anzeige, Gesten, Zoom, Doppelseiten, Manga, Kapitel, Seitenübersicht, Schieber mit Vorschau, nächster Band, Wake Lock |
| `src/archive.js` | `openComic(file)` liefert für CBZ/ZIP, CBR/RAR und PDF dieselbe Schnittstelle (`pageCount`, `getPage(i)`, `readMeta()`, `close()`); Seitensortierung, Kapitel, ComicInfo.xml |
| `src/rar5.js` | Minimaler RAR-Kopfdaten-Leser (RAR4 und RAR5): liest nur Header per `Blob.slice`, baut je Seite ein kleines „Mini-RAR“ für libarchive |
| `src/db.js` | IndexedDB-Zugriff (`allComics`, `getComic`, `putComic`, `deleteComic`), `fileKey`, `requestPersistence` |
| `src/series.js` | Serienname aus Dateinamen, Normalisierung (`seriesKey`), automatische Zusammenführung und Vorschläge (`analyzeSeries`), Bandnummer |
| `src/rename.js` | `matchRenames`: erkennt umbenannte Dateien über identische Größe |
| `src/backup.js` | Format, Erzeugen, Prüfen und Zusammenführen der Sicherung |
| `src/history.js` | Verlauf unter „Gelesen“: Zeitgruppen und die aufklappbare Seitenvorschau |
| `src/folder.js`, `src/platform.js` | Gemerkter Ordner und Dateien löschen (nur PC); Erkennung von Gerät und Ordnerwahl |
| `kurzbefehl/` | Signierter Kurzbefehl, den die App am iPad zum Installieren anbietet (gebaut mit `tools/kurzbefehl.py`) |
| `src/debug.js` | Logger (Ringpuffer, Persistenz, optionaler Versand an den Testserver) |
| `src/dom.js`, `src/icons.js` | Hilfsfunktion `el()` zum Aufbau von DOM-Knoten; Lucide-Symbole als Pfade |
| `src/version.js` | Versionsangabe, wird von `tools/release.mjs` geschrieben |
| `sw.js` | Service Worker |
| `vendor/` | Eingebundene Fremdbibliotheken, unverändert (siehe `vendor/README.md`) |
| `tools/` | `devserver.py` (Testserver mit Protokoll), `release.mjs` (Versionswerkzeug), `cbr2cbz.mjs` (CBR → CBZ umpacken) |

Der Code hat keine Frameworks. UI wird mit `el(tag, attrs, ...children)` aufgebaut und bei Änderungen neu gerendert (`render()` in `app.js`). Texte (auch Dateinamen und Inhalte aus Archiven) kommen immer über `el()`/`textContent` in den DOM. `innerHTML` wird nur für die festen Symbolpfade in `icons.js` benutzt.

## Ablauf: Comics verbinden und lesen

```mermaid
sequenceDiagram
  actor N as Nutzer
  participant App as app.js
  participant DB as IndexedDB
  participant Arc as archive.js
  participant F as Datei (File)
  participant R as Reader
  N->>App: Ordner wählen (File-Liste)
  App->>App: handles.set(Dateiname|Größe, File)
  App->>DB: bekannte Comics laden
  alt neue Datei
    App->>Arc: openComic(file)
    Arc->>F: slice() nur Kopfdaten
    App->>Arc: getPage(0) für Cover
    App->>DB: Datensatz speichern (Metadaten, Cover)
  else umbenannt (gleiche Größe)
    App->>DB: Datensatz auf neuen Schlüssel umhängen
  end
  N->>App: Comic antippen
  App->>Arc: openComic(handles.get(key))
  App->>R: open(comic, Startseite, Serien-Einstellungen)
  loop je Seite
    R->>Arc: getPage(i)
    Arc->>F: slice() nur diese Seite
    R-->>App: onPage(i) → Lesestand
    App->>DB: Lesestand speichern (verzögert)
  end
```

### Verbinden

Beim Ordner-Wählen liefert der Browser eine Liste von `File`-Objekten. `app.js` merkt sich jede Datei in der `handles`-Map (Schlüssel `Dateiname|Größe`). Das Verbinden kostet nichts, es wird keine Datei gelesen. Nur **unbekannte** Dateien werden eingelesen (Cover, Seitenzahl, Metadaten). Danach versucht `adoptRenamed`, übrig gebliebene alte Datensätze mit neuen Dateien gleicher Größe zu verbinden (Umbenennungen).

### Lesen

Der `Reader` bekommt ein Archiv-Objekt von `openComic`. Er lädt die aktuelle Seite mit Priorität, bestellt die folgenden Seiten im Voraus (`prefetch`) und gibt weit entfernte Seiten wieder frei (`trim`). Jeder Seitenwechsel trägt ein Token, damit eine langsam geladene alte Seite eine neuere nicht überschreibt.

### Archive

| Format | Weg |
|---|---|
| CBZ/ZIP | zip.js liest das Inhaltsverzeichnis und je Seite nur deren Bytes (`BlobReader` über das `File`) |
| CBR/RAR | `rar5.js` liest die Header und merkt sich Position/Größe jeder Seite (Index wird gespeichert). Für jede Seite baut es aus den Seitenbytes ein kleines, gültiges RAR. libarchive (WASM) entpackt es in einem Worker-Pool |
| PDF | pdf.js mit Bereichsanfragen über das `File`, jede Seite wird auf ein Canvas gerendert und als JPEG geliefert |

Nicht unterstützt (und klar gemeldet): solide, verschlüsselte oder mehrteilige RAR. Dafür gibt es `tools/cbr2cbz.mjs`.

### Löschen

Am PC löscht die App die Datei selbst (`removeFile` in `folder.js`, nach Rückfrage und Schreibrecht). Anderswo wird nur vorgemerkt (`trash`). Wird danach derselbe Ordner vollständig gewählt, entfernt `dropDeleted` die vorgemerkten Comics, deren Datei fehlt. Am iPad kann die Liste zusätzlich über das Teilen-Menü an den Kurzbefehl gehen; die App erfährt das Ergebnis nicht und fragt deshalb nach.

## Zustand und Speicher

- **IndexedDB** `comicreader`, Store `comics`: ein Datensatz je Comic, siehe [Datenmodell](Datenmodell.md).
- **localStorage**: Ansichts-Einstellungen, Serien-Vorgaben des Readers, Protokoll, kleine Merker.
- **Im Speicher (je Sitzung)**: `comics` (Datensätze), `handles` (Dateien), `seriesInfo` (Ergebnis der Serienerkennung), Filter/Auswahl-Zustand.

Fortschritt wird nach jedem Seitenwechsel mit 800 ms Verzögerung gespeichert und beim Verlassen (Schließen, `pagehide`, App im Hintergrund) sofort.

## Gruppierung und Serien

`groupComics` bildet je nach Einstellung Gruppen (Ordner, Serie, Status, Format, A–Z). Für „Serie“ gilt: `c.seriesManual` (von Hand) vor `c.series` (ComicInfo.xml) vor `seriesOf(Dateiname)`. Bei jedem `render()` läuft `rebuildSeries()` und ruft `analyzeSeries()`: Es normalisiert die Namen zu Schlüsseln (`seriesKey`), legt eindeutige Fälle zusammen (Präfix mit nur beschreibenden Zusätzen, einzelner Tippfehler) und sammelt unsichere Fälle als Vorschläge. Von Hand zugewiesene Namen werden nie wegzusammengeführt.

## Service Worker und Updates

Strategie (`sw.js`):

- **App-Code** (HTML, JS, CSS): zuerst aus dem Netz mit 3 Sekunden Zeitlimit, sonst aus dem Cache. Updates kommen damit sofort an, die App startet auch offline.
- **`vendor/` und `icons/`**: zuerst aus dem Cache.
- Der Cache heißt `comicreader-<Version>`. Eine neue Version erzeugt einen neuen Cache, der alte wird beim Aktivieren gelöscht.
- Der Service Worker wird nur über HTTPS registriert. Ändert sich der Controller, lädt die Seite nur dann neu, wenn dabei nichts verloren geht: Ist noch nichts verbunden und läuft kein Import, geschieht es sofort. Sind Comics verbunden (die `File`-Objekte gibt es nur im Speicher) oder läuft ein Import, erscheint ein gelber Punkt am Zahnrad mit einer Zeile „Aktualisieren“ (im Reader ein Chip „Update“ oben rechts). Beim Tippen wird der Lesestand gesichert, das offene Comic unter `cr.resume` vermerkt und neu geladen. Nach dem Neustart wählt man den Ordner einmal erneut (`pendingKey`/`resumeKey`), dann öffnet sich dasselbe Comic auf derselben Seite.
- Beim Installieren holt der Service Worker alle Dateien mit `cache: 'reload'`, damit der neue Cache nicht alte Dateien aus dem HTTP-Cache enthält. Eine Fehlerantwort (z. B. 503 während des Deployments) ersetzt eine intakte Kopie im Cache nicht.

Wichtig bei neuen Dateien: Neue Module und Bibliotheken müssen in `ASSETS` in `sw.js` stehen, sonst fehlen sie offline.

## Oberfläche

- Dunkles Design, Akzentfarbe Gelb. Ein Symbolsatz (Lucide, ISC), keine selbst gezeichneten Symbole.
- Bibliothek: klebender Kopf (`.lib-top`, Höhe als `--top-h` gemessen), klebende Gruppenköpfe.
- Dialoge: `#libSheet` ist auf dem Handy ein Fenster von unten, ab 700 px Breite ein Fenster in der Mitte; Hilfe, Protokoll und „Gruppen aufräumen“ nutzen fast die ganze Höhe. Menüs an der Kopfzeile sind Popover (`openLpop`).
- Reader: Leisten blenden sich nach 2,5 s aus; die untere Leiste liegt über dem Home-Indikator des iPads (Gesten dort werden vom System geschluckt).

## Protokoll (Logger)

`debug.js` führt immer ein Protokoll (400 Zeilen im Speicher, 200 gesichert, dazu die vorige Sitzung). Mit `?debug=1` sendet die App Zeilen gebündelt an `POST /log` des Testservers (`tools/devserver.py`), begrenzt auf 800 Zeilen je Sitzung. Anzeige in der App: **Mehr → Protokoll**.
