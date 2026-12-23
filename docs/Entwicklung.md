# Entwicklung

## Voraussetzungen

- **Python 3** für den Testserver (`tools/devserver.py`)
- **Node.js 20 oder neuer** für `tools/release.mjs` und `tools/cbr2cbz.mjs`
- Ein Browser mit Entwicklerwerkzeugen. Für Mobil-Tests reicht die Größenemulation, für die endgültige Prüfung braucht es das iPad.
- Git, optional `gh` (GitHub CLI)

Die App selbst braucht **kein** `npm install` und keinen Build. `package.json` listet nur die Pakete für `tools/cbr2cbz.mjs` und die Quellen der eingebundenen Bibliotheken.

## Lokal starten

```
python tools/devserver.py 8080
```

Dann `http://localhost:8080/index.html?debug=1` öffnen. Vom iPad aus geht die Adresse des PCs im selben WLAN, z. B. `http://192.168.1.106:8080/index.html?debug=1`.

Hinweise:

- Der Service Worker wird nur über HTTPS registriert. Auf `localhost` läuft die App ohne ihn. Zum Testen des Service Workers lokal `?sw` an die Adresse hängen.
- Mit `?debug=1` schickt die App ihr Protokoll gebündelt an `POST /log`; der Server schreibt es nach `logs/app.log` (rotiert bei 1 MB, höchstens 2000 Zeilen je Sitzung, Anfragen bis 64 KB). `GET /log?tail=200` zeigt die letzten Zeilen. Der Server druckt keine Zugriffe auf die Konsole.
- Der Testserver ist nur für das lokale Netz gedacht und nicht abgesichert. Nicht im Internet betreiben.

## Ordner

```
index.html, styles.css, sw.js, manifest.webmanifest   App-Gerüst
src/                 JavaScript-Module der App (siehe Architektur)
vendor/              Fremdbibliotheken, unverändert eingebunden
icons/               App-Symbole
tools/               Testserver, Release-Werkzeug, CBR→CBZ
docs/                diese Dokumentation
testdata/            lokale Testdateien (nicht im Repository)
logs/                lokales Protokoll und Skizzen (nicht im Repository)
```

`testdata/`, `logs/`, `node_modules/` und alle Comic-Dateien sind in `.gitignore`. **Es werden nie Comics ins Repository oder auf GitHub Pages gelegt.**

## Konventionen

- Reines JavaScript als ES-Module, kein Framework, kein Transpiler. Zielplattform ist aktuelles Safari (iOS 17+, Ordnerauswahl ab iOS 18.4).
- Kommentare und Oberflächentexte auf Deutsch, Namen im Code auf Englisch oder Deutsch wie im Bestand.
- Oberfläche über `el()` aufbauen, keine Texte per `innerHTML` einsetzen.
- Symbole nur aus dem vorhandenen Lucide-Satz (`src/icons.js`). Neue Symbole aus dem Lucide-Paket übernehmen, nicht selbst zeichnen.
- Jede Meldung an den Nutzer ist Deutsch, kurz und ohne Schuldzuweisung.
- Neue `src/*.js` oder `vendor/*`-Dateien müssen in `ASSETS` von `sw.js` eingetragen werden.
- Protokollzeilen mit `dlog('Text')`, `dlog('Text', 'warn')` oder `dlog('Text', 'error')`.

## Prüfen

Es gibt keine automatisierte Testsuite. Geprüft wird so:

1. **Syntax:** `node --check` für jede Datei.

   ```
   for f in src/*.js sw.js; do node --check "$f"; done
   ```

2. **Im Browser** mit den kleinen Testdateien aus `testdata/` (z. B. `small.cbz` mit 6 Seiten, `spread.cbz` mit 12 Seiten und Doppelseiten). Dateien lassen sich über die Eingaben `#picker` bzw. `#folderPicker` setzen. Die Reihenfolge ist: Import, Öffnen, Blättern, Zoomen, Schließen, Neu laden, Zustand prüfen.
3. **Konsole ohne Fehler** und `Mehr → Protokoll` ohne Fehlerzeilen.
4. **Schmale und breite Fenster** (390 px Handy, 820/1180 px iPad) prüfen.
5. **Auf dem iPad** prüfen. Vieles lässt sich am PC nicht nachstellen: Gesten, Teilen-Blatt, iCloud-Verhalten, Wake Lock, Speicherdruck, Home-Indikator.

Reine Logik (`series.js`, `rename.js`, `backup.js`) lässt sich mit Node direkt prüfen, weil die Module keine Browser-Funktionen importieren:

```
node -e "import('./src/series.js').then(m => console.log(m.seriesKey('The Walking Dead #12')))"
```

## Versionen und Veröffentlichen

Die Version steht an einer Stelle: `package.json`. Format `Hauptversion.Meilenstein.Veröffentlichung`, bis zur Freigabe mit Zusatz „RC“ (Release Candidate), in der App als `1.0.34 RC` zu lesen.

```
node tools/release.mjs            nächste Veröffentlichung:  1.0.34 RC -> 1.0.35 RC
node tools/release.mjs --minor    nächster Meilenstein:      1.0.35 RC -> 1.1.0 RC
node tools/release.mjs --major    nächste Hauptversion:      1.1.0 RC  -> 2.0.0 RC
node tools/release.mjs --final    Freigabe ohne RC:          1.0.35 RC -> 1.0.36
node tools/release.mjs --same     nichts hochzählen, Dateien nur abgleichen
```

Das Werkzeug schreibt `package.json`, `package-lock.json`, `src/version.js` (Anzeige in der App) und den Cache-Namen in `sw.js`, ergänzt `CHANGELOG.md` mit den Commit-Titeln seit dem letzten Tag und prüft **vor dem Schreiben** die Syntax aller Module sowie, dass jede `src/*.js` und jede Datei der Liste `ASSETS` in `sw.js` stimmt (eine fehlende Datei würde die Installation des Service Workers scheitern lassen). Unbekannte Optionen werden abgelehnt. Es committet und pusht nichts selbst.

Ablauf einer Veröffentlichung:

1. Änderungen lokal bauen und testen (siehe oben).
2. `node tools/release.mjs`, bei Bedarf die Änderungsliste in `CHANGELOG.md` verständlich umschreiben.
3. Committen und taggen:

   ```
   git add -A
   git commit -m "Release 1.0.35 RC: <Kurzbeschreibung>"
   git tag v1.0.35-rc
   git push origin main
   git push origin v1.0.35-rc
   ```

4. GitHub Pages baut automatisch (etwa eine Minute). Prüfen, ob die neue Version live ist:

   ```
   curl -s https://joergflorian.github.io/comic-reader/src/version.js
   curl -s https://joergflorian.github.io/comic-reader/sw.js | grep CACHE
   ```

5. Auf dem iPad die App ganz schließen und neu öffnen; unten muss die neue Version stehen.

**Veröffentlicht wird erst nach ausdrücklicher Freigabe durch den Eigentümer.**

## Hosting

GitHub Pages, Quelle `main`, Wurzelordner `/`. Jeder Push auf `main` veröffentlicht. Das Repository ist öffentlich und steht unter MIT-Lizenz.

## Bibliotheken aktualisieren

Die Dateien in `vendor/` sind unveränderte Builds. Zum Aktualisieren das Paket installieren (`npm install`), den Build aus `node_modules` nach `vendor/` kopieren, Lizenztext in `vendor/licenses/` prüfen, `vendor/README.md` anpassen und **alles im Browser und auf dem iPad testen** (CBZ, RAR4, RAR5, PDF). Die libarchive-Bibliothek wird im Code über einen Reader-Pool angesprochen (siehe `src/archive.js`), ein Update kann dort Folgen haben.

## Kurzbefehl neu bauen

`python tools/kurzbefehl.py` erzeugt die unsignierte Datei unter `logs/kurzbefehl/`. Signieren geht nur auf einem Mac:

```sh
shortcuts sign --mode anyone --input comics-loeschen.shortcut --output "Comic-Papierkorb.shortcut"
```

Die signierte Datei als `kurzbefehl/comics-loeschen.shortcut` ablegen.

## CBR in CBZ umpacken

Solide, verschlüsselte oder mehrteilige RAR-Archive kann die App nicht lesen. Am PC lassen sie sich verlustfrei umpacken:

```
npm install
node tools/cbr2cbz.mjs <datei.cbr | ordner> [--out <zielordner>] [--force]
```

## Fehlersuche für Entwickler

| Was | Wo |
|---|---|
| Protokoll auf dem Gerät | **Mehr → Protokoll** (Diese/Vorherige Sitzung, Kopieren, Teilen) |
| Protokoll am PC | `logs/app.log` oder `http://localhost:8080/log?tail=200`, mit `?debug=1` |
| Fehler im Reader | Zeilen „Öffnen:“, „Anzeigen Seite“, „Import:“ mit Zeiten |
| Service Worker | Browser-Entwicklerwerkzeuge → Anwendung → Service Workers, oder `?sw` lokal |
| Gespeicherte Daten | Entwicklerwerkzeuge → Anwendung → IndexedDB `comicreader` und localStorage (`cr.*`) |
| Alles zurücksetzen (Test) | In den Entwicklerwerkzeugen IndexedDB `comicreader` löschen und `localStorage.clear()` |
