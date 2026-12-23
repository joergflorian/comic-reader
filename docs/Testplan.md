# Testplan

## Ausführen

```powershell
npm test
```

`npm test` führt erst die Logik-Tests (Node, ohne Browser) und dann die Browser-Tests (Playwright) aus: iPad (quer und hochkant) und iPhone in WebKit, Windows und Android im installierten Edge. Einzeln: `npm run test:unit` und `npm run test:e2e`. Beim ersten Mal auf einem neuen Rechner: `npm install` und `npx playwright install webkit`.

Vor jeder Veröffentlichung muss `npm test` durchlaufen.

## Drei Ebenen

| Ebene | Ordner | Was | Wann |
|---|---|---|---|
| Logik | `tests/unit/` | Serienerkennung, Umbenennen, Sicherung, RAR-Leser | bei jeder Änderung |
| Browser | `tests/e2e/` | Einlesen, Bibliothek, Reader, Bedienbarkeit, in WebKit als iPad quer, iPad hochkant und iPhone | vor jeder Veröffentlichung |
| Gerät | Liste unten | alles, was nur echtes iOS zeigt | nach jeder Veröffentlichung |

Die Testdateien (CBZ, CBR, PDF) werden beim Lauf erzeugt (`tests/fixtures.mjs`). Im Repository liegen keine Comics.

## Was wichtig ist

| Bereich | Risiko, wenn es bricht | Ebene |
|---|---|---|
| Lesestand bleibt erhalten (Neustart, Umbenennen, Sicherung) | Datenverlust | Logik und Browser |
| Einlesen: Fehler, Überspringen, iCloud-Verzögerung | App wirkt kaputt | Browser |
| Öffnen und Blättern, nächster Band | Kernfunktion | Browser |
| Filter, Gruppen, Darstellung | Comics werden nicht gefunden | Browser |
| Regal (Serien nebeneinander, Stapel), Menü am Band, Auswählen | Bibliothek nicht bedienbar | Browser |
| Liste mit Gruppen-Knöpfen, Größen am Handy, Hilfe zum Aufklappen, Rahmen im Reader | Funktion nicht auffindbar | Browser |
| Entfernen, Rückgängig, Zurückholen, Sicherung der Entfernten | Comics verschwinden oder tauchen wieder auf | Logik und Browser |
| Dialoge, Tippflächen, VoiceOver-Namen | nicht bedienbar | Browser |
| Testserver liefert nur die App aus (er ist im WLAN erreichbar) | Projektdaten einsehbar | Browser |
| CBR (RAR4/RAR5), solide und verschlüsselte Archive | Datei unlesbar ohne Erklärung | Logik |

## Am Gerät prüfen (nicht automatisierbar)

1. Ordner aus iCloud verbinden, mit mindestens einer nicht geladenen Datei: Hinweis erscheint, „Überspringen“ geht.
2. App vom Home-Bildschirm: Leisten liegen nicht unter Notch oder Home-Leiste.
3. Gesten im Reader: tippen, wischen, mit zwei Fingern zoomen, nach unten wischen.
4. Große CBR (1–2 GB, komprimiert): 30 Seiten blättern, kein Absturz.
5. PDF aus iCloud öffnen.
6. VoiceOver an: ein Comic öffnen, zwei Seiten weiter, zurück zur Bibliothek.
7. Update: gelber Punkt, „Aktualisieren“, Ordner wählen, Comic geht auf derselben Seite auf.
8. Regal quer und hochkant: Serien nebeneinander, „Forts.“ stimmt, Drehen baut sauber um, Scrollen bleibt flüssig bei vielen Comics.
9. Drei Punkte und lang drücken öffnen das Menü am Band, ohne das Comic zu öffnen.
10. Letzte Seite: erst ein Tipp holt die Karte mit dem nächsten Band.
11. Windows: Ordner wählen, Browser neu starten, Ordner ist wieder verbunden (oder ein Tipp auf „Ordner verbinden“ genügt); iCloud- oder OneDrive-Ordner mit nicht geladenen Dateien.
12. Kurzbefehl am iPad: aus der App teilen, Kopie eines Comics wird gelöscht, „Ja, aus der Bibliothek entfernen“.
13. Android: Ordner auf dem Gerät und auf der SD-Karte wählen; Zurück-Taste schließt erst Fenster, dann den Reader; App installieren, Symbol sieht rund nicht abgeschnitten aus.

## Noch nicht abgedeckt

- Komprimierte RAR-Seiten (brauchen libarchive und eine mit WinRAR erzeugte Datei)
- Große gescannte PDF-Dateien (Speicher, Tempo)
- Service Worker und Update-Ablauf
- Zoom-Gesten mit zwei Fingern
