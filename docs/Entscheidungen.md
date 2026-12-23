# Entscheidungen

Kurze Begründungen der wichtigsten Entwurfsentscheidungen, damit sie später nicht aus Versehen umgeworfen werden. Jede enthält Kontext, Entscheidung und Folgen.

## E1: Web-App (PWA) statt nativer App

**Kontext.** Die bisherige Comic-App aus dem App Store wird nicht mehr gepflegt. Entwickelt wird auf einem Windows-PC ohne Mac, gelesen wird auf dem iPad.

**Entscheidung.** Eine Progressive Web App, ausgeliefert über GitHub Pages und zum Home-Bildschirm hinzugefügt.

**Folgen.** Kein Apple-Developer-Konto, kein Xcode, Updates sofort für alle. Dafür gelten Safari-Grenzen: kein dauerhafter Dateizugriff, Webdaten können bei Speichermangel gelöscht werden, Gesten am Bildschirmrand gehören dem System.

## E2: Comics werden nie kopiert

**Kontext.** Die Comics liegen in iCloud Drive, Dateien sind 1–2 GB groß, der Browser-Speicher auf dem iPad ist knapp und für Webdaten nicht zuverlässig.

**Entscheidung.** Die App hält pro Sitzung nur `File`-Objekte der gewählten Dateien. Gelesen wird immer nur der Ausschnitt, den eine Seite braucht (`Blob.slice`). Gespeichert werden Metadaten, Cover und Lesefortschritt.

**Folgen.** Nach jedem Neustart muss der Ordner erneut gewählt werden (Safari merkt sich Dateizugriffe nicht). Die Zuordnung der Daten läuft über `Dateiname|Größe` (siehe E5). Die Comic-Dateien bleiben unangetastet.

## E3: Kein Build-Schritt, kein Framework

**Kontext.** Ein Ein-Personen-Projekt mit überschaubarem Umfang. Fehlersuche soll ohne Werkzeugkette möglich sein; das Hosting ist statisch.

**Entscheidung.** Handgeschriebene ES-Module, eigene kleine DOM-Hilfe `el()`, Fremdbibliotheken unverändert in `vendor/`.

**Folgen.** Der Quelltext im Browser ist der Quelltext im Repository. Es gibt keine Minimierung und kein Tree-Shaking. Neue Dateien müssen von Hand in die Liste des Service Workers.

## E4: Service Worker „Netzwerk zuerst“ für den App-Code

**Kontext.** Neue Versionen sollen sofort ankommen, die App soll aber auch ohne Netz starten.

**Entscheidung.** App-Code wird zuerst im Netz geholt (3 s Zeitlimit), sonst aus dem Cache. Bibliotheken und Icons kommen aus dem Cache. Der Cache-Name enthält die Version.

**Folgen.** Nach einer Veröffentlichung bekommt die App die neue Version beim nächsten Öffnen. Mischstände aus altem und neuem Code werden durch den versionsbezogenen Cache und das einmalige Neuladen beim Controller-Wechsel vermieden.

## E5: Identität eines Comics = Dateiname und Größe

**Kontext.** Ohne dauerhaften Dateizugriff gibt es keinen Pfad und keinen Datei-Hash, den man billig bekommt (Hashen würde 1–2 GB lesen).

**Entscheidung.** Der Schlüssel ist `Dateiname|Größe`. Umbenennungen werden über eine eindeutig passende Größe erkannt (`src/rename.js`), nie geraten.

**Folgen.** Zwei verschiedene Dateien mit gleichem Namen und gleicher Größe gelten als dasselbe Comic. Bei mehreren Umbenennungen mit gleicher Größe wird nichts zugeordnet: Die neuen Dateien werden als neue Comics eingelesen, die alten Datensätze bleiben bestehen (der Lesestand wird nicht übertragen) und lassen sich über das Kartenmenü entfernen.

## E6: Serien werden mit Regeln erkannt, Unsicheres wird bestätigt

**Kontext.** Dateinamen sind uneinheitlich („Event Horizon - Inferno 3“, „Event Horizon: Inferno 2“). Eine automatische Gruppierung ist nötig, aber falsche Zusammenführungen sind ärgerlicher als fehlende.

**Entscheidung.** Normalisierung zu einem Vergleichsschlüssel, automatische Zusammenführung nur bei eindeutigen Mustern (beschreibende Zusätze, einzelner Tippfehler in langen Wörtern), alles andere als **Vorschlag**. Von Hand zugewiesene Serien haben immer Vorrang.

**Folgen.** Neue Namensmuster erfordern Regel-Anpassungen in `src/series.js`. Der Nutzer behält die Kontrolle über „Serie zuweisen“ und „Gruppen aufräumen“.

## E7: RAR über eigenen Kopfdaten-Leser und libarchive

**Kontext.** Viele CBR sind RAR4, einige RAR5. Eine komplette Datei von 1–2 GB zu laden, ist auf dem iPad nicht möglich.

**Entscheidung.** `rar5.js` liest nur die Header per `slice`, baut je Seite ein kleines gültiges RAR und lässt libarchive (WASM) es entpacken. Der Header-Index wird im Datensatz gespeichert.

**Folgen.** Nur nicht-solide, unverschlüsselte, einteilige Archive. Alles andere meldet die App klar und verweist auf `tools/cbr2cbz.mjs`.

## E8: Sicherung per Teilen-Blatt, nicht automatisch

**Kontext.** Safari darf nicht ohne Geste in iCloud Drive schreiben. Webdaten können verloren gehen.

**Entscheidung.** Eine kleine JSON-Datei (Lesestand, Serien, Einstellungen, ohne Cover). Der Nutzer legt sie mit einem Tippen im Teilen-Blatt ab; die App erinnert, wenn sie nicht aktuell ist. Liegt sie im Comic-Ordner, wird sie beim Verbinden automatisch eingelesen.

**Folgen.** Kein stilles Hintergrund-Backup. Dafür keine Server und keine Konten.

## E9: Kein Server, keine Konten

**Kontext.** Es liest eine Person auf einem Gerät.

**Entscheidung.** Keine eigene Server-Komponente, kein Tracking, keine Analyse. Siehe [Datenschutz](Datenschutz.md).

**Folgen.** Keine Synchronisierung zwischen Geräten. Wäre sie gewünscht, brauchte es einen Server und eine Anmeldung; das wäre ein eigener Umbau.

## E10: Eigener Logger statt Konsole

**Kontext.** Auf dem iPad gibt es keine Entwicklerkonsole, Fehler müssen sich trotzdem nachvollziehen lassen.

**Entscheidung.** Ein immer aktives, begrenztes Protokoll im Gerät, in der App anzeigbar, teilbar, und mit `?debug=1` zusätzlich gebündelt an den Testserver.

**Folgen.** Protokolle können Dateinamen enthalten; sie verlassen das Gerät nur, wenn der Nutzer sie teilt oder `?debug=1` benutzt.

## E11: Löschen am iPad über einen Kurzbefehl

**Kontext.** Safari gibt Webseiten kein Schreibrecht auf Dateien.

**Entscheidung.** Die App übergibt die Pfade der vorgemerkten Comics über das Teilen-Menü an einen Kurzbefehl. Eine `shortcuts://`-Adresse wurde verworfen, weil sie die App „Kurzbefehle“ öffnet.

**Folgen.** Aus dem Teilen-Menü kann der Kurzbefehl nicht nachfragen, der Ordner muss fest eingestellt sein. Die App erfährt das Ergebnis nicht. Die Datei muss auf einem Mac signiert werden.
