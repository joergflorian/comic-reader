# Comic Reader (PWA)

Ein Comic-Reader für den Browser, gebaut für das iPad (Safari, "Zum Home-Bildschirm"). Er liest **CBZ, ZIP, CBR (RAR5) und PDF**
auch bei sehr großen Dateien (1–2 GB), ohne sie zu kopieren: Es werden nur die Seiten gelesen, die gerade gebraucht werden.

## Benutzen

1. Die Adresse der App in Safari öffnen, dann **Teilen → Zum Home-Bildschirm**.
2. **Comics hinzufügen** und Dateien in der Dateien-App wählen (auch aus iCloud Drive).
3. Safari darf sich den Zugriff auf Dateien nicht dauerhaft merken. Nach einem Neustart ein Comic antippen und die Datei erneut wählen
   (oder **Dateien verbinden** für alle auf einmal). Cover, Lesefortschritt und Einstellungen bleiben gespeichert.

Gespeichert werden nur Metadaten, Cover und Lesefortschritt (IndexedDB), nie die Comic-Dateien selbst. Es gibt keinen Server, der Daten bekommt.

## Funktionen

- Tippen links/rechts, Wischen, Pinch-Zoom, Doppeltippen zum Zoomen
- Doppelseite (automatisch im Querformat), Rechts-nach-links für Manga, Anpassung auf Seite oder Breite
- Kapitelliste für Sammelbände (Unterordner im Archiv)
- Bibliothek mit Cover, Suche und Sortierung

## CBR-Hinweis

CBR werden direkt im Browser entpackt, ohne die ganze Datei zu laden (nur nicht-solide RAR5-Archive). Das Entpacken läuft auf dem iPad mit
etwa 3 MB/s, die Seiten werden deshalb im Hintergrund vorgeladen. Schneller und für alle RAR-Varianten geeignet ist das einmalige
verlustfreie Umpacken in CBZ:

```
npm install
node tools/cbr2cbz.mjs <datei.cbr | ordner> [--out <zielordner>] [--force]
```

## Versionen

Zählweise `1.0.<nn> RC` (Hauptversion.Meilenstein.Veröffentlichung, „RC“ = Release Candidate bis zur Freigabe), zu sehen unten in der Bibliothek und unter **Mehr**. Die Version steht
nur in `package.json`; `node tools/release.mjs` zieht sie nach `src/version.js` und in den Cache-Namen des Service Workers nach und ergänzt
`CHANGELOG.md` aus den Commit-Titeln seit dem letzten Tag. Ablauf je Veröffentlichung: Änderungen committen, `node tools/release.mjs`
(`--final` für die Freigabe ohne RC, `--minor` für den nächsten Meilenstein), Release committen, mit `git tag v1.0.31-rc` markieren, pushen. Vor dem Veröffentlichen wird immer nachgefragt.

## Entwicklung

```
python tools/devserver.py 8080     # statischer Server; mit ?debug=1 an der Adresse sammelt er das Protokoll der App in logs/app.log
```

### Protokoll (Logger)

Die App führt immer ein kleines Protokoll (`src/debug.js`): die letzten 400 Zeilen im Speicher, die letzten 200 gesichert im Gerät, dazu die
Sitzung davor (hilft nach Abstürzen). Anzeigen, kopieren oder teilen: **Mehr → Protokoll**. Es verlässt das Gerät nur, wenn man es teilt.

Mit `?debug=1` schickt die App die Zeilen zusätzlich gebündelt an den Testserver. Das ist mehrfach begrenzt (höchstens 800 Zeilen je Sitzung,
gleiche Zeilen in Folge werden zusammengefasst, Server rotiert `logs/app.log` bei 1 MB). Im Code: `dlog('Text')`, `dlog('Text', 'warn')`, `dlog('Text', 'error')`.

Die App besteht aus statischen Dateien ohne Build-Schritt. Eingebundene Bibliotheken: siehe `vendor/README.md`.

## Lizenz

MIT, siehe `LICENSE`. Die mitgelieferten Bibliotheken in `vendor/` (zip.js, libarchive.js, pdf.js, Lucide-Icons) behalten ihre eigenen Lizenzen, siehe `vendor/licenses/`.
