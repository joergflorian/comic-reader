# Comic Reader

Ein Comic-Reader als **Web-App für das iPad** (Safari, „Zum Home-Bildschirm“), die auch auf Windows und Android läuft (Edge, Chrome). Er liest **CBZ, ZIP, CBR/RAR und PDF**, auch bei Dateien von 1–2 GB aus iCloud Drive, ohne sie zu kopieren: Es werden nur die Seiten gelesen, die gerade gebraucht werden.

Live: <https://joergflorian.github.io/comic-reader/>

## Funktionen

**Bibliothek**
- Cover-Raster oder Liste, vier Kartengrößen, klebender Kopf, Suche in Titel, Dateiname, Serie und Ordner
- Gruppieren nach Ordner, Serie, Status, Format oder A–Z; Sortierung nach zuletzt gelesen, Name oder Hinzugefügt
- **Weiterlesen**: zuletzt gelesenes Comic groß, weitere angefangene darunter (eines pro Serie)
- Filter Alle, Ungelesen, Angefangen, Gelesen und **Neu**
- **Intelligente Serien-Gruppierung**: erkennt Schreibvarianten, „Part Two“-Zusätze und Tippfehler selbst, schlägt Unsicheres vor, Serie lässt sich von Hand zuweisen
- Erkennt **umbenannte Dateien** automatisch und behält den Lesestand
- Auswahlmodus für viele Comics, Markieren als gelesen/ungelesen je Comic oder Gruppe

**Lesen**
- Tippen am Rand, Wischen, Pinch-Zoom, Doppeltippen, Schieber mit **Seiten-Vorschau**, Seitensprung per Zahl, **Rücksprung** nach einem Sprung
- Anpassung **Füllen** (Standard), Ganze Seite oder Breite; Doppelseite (Auto im Querformat); Manga von rechts nach links; Ränder automatisch abschneiden
- Zoom bleibt beim Umblättern erhalten; Bildschirm bleibt beim Lesen an
- Kapitelliste und Seitenübersicht, am Ende der **nächste ungelesene Band** am Rand
- ComicInfo.xml wird ausgewertet (Titel, Serie, Nummer, Manga)

**Daten**
- Lesestand, Cover und Einstellungen bleiben nach dem Neustart; nur der Dateizugriff muss neu verbunden werden (Safari-Grenze)
- Sicherung als kleine Datei, mit Erinnerung; automatisch eingelesen, wenn sie im Comic-Ordner liegt
- Eingebautes **Protokoll** für die Fehlersuche (Mehr → Hilfe → Protokoll öffnen)

## Schnellstart

1. Die Adresse in Safari öffnen, **Teilen → Zum Home-Bildschirm**.
2. In der App **Ordner verbinden** und den Comic-Ordner in Dateien/iCloud wählen.
3. Nach jedem Neustart der App den Ordner einmal erneut wählen.

Ausführlich: [Benutzerhandbuch](docs/Benutzerhandbuch.md).

## Dokumentation

| Dokument | Inhalt |
|---|---|
| [Benutzerhandbuch](docs/Benutzerhandbuch.md) | Installieren, verbinden, Bibliothek, Lesen, Sicherung, Probleme |
| [Architektur](docs/Architektur.md) | Aufbau, Module, Abläufe mit Diagrammen, Service Worker |
| [Datenmodell](docs/Datenmodell.md) | IndexedDB-Datensatz, localStorage-Schlüssel, Sicherungsformat |
| [Entwicklung](docs/Entwicklung.md) | Lokal starten, Prüfen, Versionen, Veröffentlichen, Fehlersuche |
| [Entscheidungen](docs/Entscheidungen.md) | Warum die App so gebaut ist |
| [Datenschutz](docs/Datenschutz.md) | Was gespeichert wird und was das Gerät verlässt |
| [Änderungen](CHANGELOG.md) | Versionsverlauf |

## Technik in Kürze

PWA aus statischen Dateien, **ohne Build-Schritt**: Vanilla-JavaScript (ES-Module), IndexedDB und localStorage, Service Worker. Archive über zip.js (CBZ/ZIP), einen eigenen RAR-Kopfdaten-Leser mit libarchive (WASM) und pdf.js. Fremdbibliotheken liegen unverändert in `vendor/` (siehe `vendor/README.md`). Es gibt keinen Server und kein Tracking.

```
python tools/devserver.py 8080     # lokal starten, dann http://localhost:8080/index.html?debug=1
node tools/release.mjs             # Version hochzählen (Veröffentlichung nur nach Freigabe)
node tools/cbr2cbz.mjs <ordner>    # solide/verschlüsselte RAR am PC in CBZ umpacken
```

## Version

`1.0.<nn> RC`: Hauptversion.Meilenstein.Veröffentlichung, „RC“ = Release Candidate bis zur Freigabe. Die aktuelle Version steht unten in der Bibliothek und unter **Mehr**.

## Lizenz

MIT, siehe [LICENSE](LICENSE). Die Bibliotheken in `vendor/` (zip.js, libarchive.js, pdf.js, Lucide-Symbole) behalten ihre eigenen Lizenzen, siehe `vendor/licenses/`. Die App enthält und verteilt keine Comics.

## Tests

`npm test` prüft die Logik (Node) und die App als iPad und iPhone (WebKit) sowie als Windows-PC und Android-Tablet (installiertes Edge). Beim ersten Mal: `npm install`, dann `npx playwright install webkit`. Was getestet wird und was nur am Gerät geht, steht in [docs/Testplan.md](docs/Testplan.md).
