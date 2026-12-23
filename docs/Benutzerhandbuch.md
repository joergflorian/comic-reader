# Benutzerhandbuch

Dieses Handbuch beschreibt die Bedienung des Comic Readers auf dem iPad. Was auf Windows und Android anders ist, steht unter [Installieren](#1-installieren) und [Comics verbinden](#2-comics-verbinden). Die Anleitung zum eigenen Gerät steht in der App unter **Mehr → Hilfe**.

## Inhalt

1. [Installieren](#1-installieren)
2. [Comics verbinden](#2-comics-verbinden)
3. [Die Bibliothek](#3-die-bibliothek)
4. [Serien und Gruppen](#4-serien-und-gruppen)
5. [Lesen](#5-lesen)
6. [Sicherung und Daten](#6-sicherung-und-daten)
7. [Updates](#7-updates)
8. [Probleme lösen](#8-probleme-lösen)
9. [Unterstützte Formate und Grenzen](#9-unterstützte-formate-und-grenzen)

## 1. Installieren

1. Die Adresse der App in **Safari** öffnen.
2. **Teilen → Zum Home-Bildschirm**. Danach startet die App im Vollbild, ohne Safari-Leisten.
3. Die App einmal vom Home-Bildschirm öffnen.

**Windows und Android:** Die Adresse in Edge oder Chrome öffnen und im Browser-Menü **App installieren** bzw. **Zum Startbildschirm hinzufügen** wählen. Unter Android schließt die Zurück-Taste offene Fenster und Menüs, am PC öffnet ein Rechtsklick das Menü am Comic.

Die App sieht nur die Dateien, die du ihr ausdrücklich zeigst. Sie liegt nicht im App Store und braucht keinen Account.

## 2. Comics verbinden

Die App **kopiert keine Comics**. Sie liest die Dateien nur, wenn du ein Comic öffnest, und dann nur die Seiten, die gerade gebraucht werden. Deshalb funktionieren auch Dateien mit 1–2 GB aus iCloud Drive.

| Aktion | Wo |
|---|---|
| Ordner verbinden | **Mehr → Ordner wählen**, oder in der Hinweiszeile **Ordner verbinden** |
| Einzelne Dateien verbinden | **Mehr → Einzelne Dateien wählen** |

Am **PC** (Edge, Chrome) merkt sich die App den gewählten Ordner. Fragt der Browser nach einem Neustart, **Ordner verbinden** tippen und den Zugriff bei jedem Besuch erlauben. Unter **Android** wird der Ordner wie am iPad jedes Mal neu gewählt, und die Comics müssen auf dem Gerät oder der SD-Karte liegen.

Wichtig zu wissen:

- **Nach jedem Neustart der App den Ordner einmal erneut wählen.** Safari erlaubt Webseiten keinen dauerhaften Zugriff auf Dateien. Lesestand, Cover und Einstellungen bleiben dabei erhalten, verbunden wird nur der Zugriff.
- Beim Verbinden werden **neue** Comics eingelesen (Cover, Seitenzahl, Titel), **bekannte** nur wieder verbunden. Das Einlesen kann bei vielen Comics etwas dauern, der Bildschirm bleibt währenddessen an.
- **Umbenannte Dateien** erkennt die App an der Dateigröße. Der Lesestand bleibt erhalten. Ist die Zuordnung nicht eindeutig (zwei Dateien mit gleicher Größe), rät die App nicht.
- Liegt eine Datei nur in iCloud und ist nicht geladen, dauert das erste Öffnen länger. Die App zeigt dann einen Hinweis.
- Beim Öffnen der Ordnerwahl nennt ein Hinweis den Weg für den Fall, dass lange nichts passiert: iPadOS gibt die Dateien erst weiter, wenn sie bereitstehen. Am besten den ganzen Comic-Ordner in der Dateien-App auf **Geladen behalten** stellen.
- Haben einzelne Comics keine Datei (gelöscht, verschoben oder nicht mitgewählt), steht oben „10 von 359 Comics haben keine verbundene Datei“. **Welche?** listet sie auf; **Entfernen** nimmt nur den Eintrag aus der Bibliothek. **Alle entfernen** fragt vorher nach.
- Beim Einlesen eines Ordners erscheint nach wenigen Sekunden „*Name* (1,3 GB) wird aus iCloud geladen … 0:42“. Mit **Überspringen** geht es mit der nächsten Datei weiter. Die übersprungene Datei steht unter *Mehr → Nicht lesbare Dateien* und wird beim nächsten Verbinden erneut versucht. **Abbrechen** beendet das Einlesen; was schon gelesen ist, bleibt. Am sichersten: vorher in der Dateien-App den Ordner lange drücken → **Jetzt laden**.
- Ist in einem Ordner die Datei `comicreader-backup.json` (siehe [Sicherung](#6-sicherung-und-daten)), wird sie beim Verbinden automatisch eingespielt.

## 3. Die Bibliothek

### Weiterlesen

Oben stehen bis zu **drei Karten, eine pro Serie**: das angefangene Comic mit Cover, Serie, Band, Seite und Fortschrittsbalken oder, wenn du einen Band fertig gelesen hast, der nächste als **Als Nächstes**. Nur als gelesen abgehakte Bände zählen dafür nicht. Alle angefangenen zeigt der Filter **Angefangen**.

Ein Einzelheft ohne Bandnummer steht unter **Einzelband**, sein Name unter dem Cover.

### Filter und Suche

- **Alle · Ungelesen · Angefangen · Gelesen** schalten die Ansicht um, die Zahlen zeigen die Anzahl.
- **Neu** erscheint nur, wenn beim Verbinden neue Comics dazugekommen sind. Ein Comic ist neu, bis du es öffnest, als gelesen markierst oder unter **Mehr → Neu-Markierungen entfernen** die Marke löschst. Beim allerersten Einlesen einer leeren Bibliothek gibt es keine „Neu“-Marken.
- Das **Suchfeld** findet Titel, Dateiname, Serie und Ordner. Findet es nichts, setzt **Suche und Filter zurücksetzen** alles zurück.

### Gelesen (Verlauf)

Der Filter **Gelesen** zeigt, was du zuletzt fertig gelesen hast, nach Tagen und Monaten. Nur abgehakte Comics stehen unter **Nur abgehakt**.

- Ein Comic antippen klappt darunter bis zu 12 Seiten aus dem Heft auf.
- Eine Seite antippen liest ab dort, **ohne den Lesestand zu ändern**.
- **Nochmal lesen** beginnt von vorn und zählt wie gewohnt.

### Darstellung

Das Menü ist eine schmale Leiste unter dem Knopf. Jede Zeile zeigt Symbol, Name und darunter die **aktuelle Wahl**. Antippen klappt links daneben eine Liste mit den Möglichkeiten auf; eine Auswahl wirkt sofort. Neben das Menü tippen oder Esc schließt alles.

| Knopf | Möglichkeiten |
|---|---|
| Anordnung | Raster oder Liste |
| Größe | Winzig, Klein, Mittel, Groß (Karten im Raster, Umschlag und Schrift in der Liste) |
| Sortieren | Zuletzt gelesen, Name A–Z, Hinzugefügt; bei Gruppierung nach Serie oder Ordner ordnet das die Gruppen, die Bände darin bleiben nach Nummer |
| Gruppieren | Keine, Ordner, Serie, Status, Format, Anfangsbuchstabe |
| Gelesene Comics | Zeigen, Abdunkeln, Ausblenden |
| Hell/Dunkel | System (folgt dem iPad), Hell, Dunkel |

Im hellen Erscheinungsbild sind die Fläche und die Dialoge hell, die Kopfleiste mit den Infozeilen bleibt dunkel. Der **Reader ist immer dunkel**, damit das Lesen nicht blendet.

### Gruppen

- Im Raster stehen die Serien **nebeneinander**. Passt eine nicht mehr in die Reihe, läuft sie in der nächsten mit „Forts.“ weiter.
- **Zuklappen** bzw. **Aufklappen** oben klappt alle Gruppen auf einmal. Eine zugeklappte Serie erscheint als Stapel.
- Die Kopfzeile einer Gruppe antippen klappt sie auf oder zu. Die Kopfzeile bleibt beim Scrollen oben sichtbar.
- In der **Listenansicht** markiert **Alle gelesen** (bzw. **Alle ungelesen**) rechts die ganze Gruppe.
- **Serie ändern** (Listenansicht, bei „Gruppieren nach Serie“) öffnet die Serien-Zuweisung, siehe [Serien und Gruppen](#4-serien-und-gruppen).

### Einzelne Comics

- **Antippen** öffnet das Comic. Ist der Ordner nicht verbunden, fragt die App nach dem Ordner und öffnet es danach.
- **„⋯“ unter dem Cover** oder **lang drücken** öffnet das Menü: als gelesen oder ungelesen markieren, wieder bei Seite 1 beginnen, Serie ändern, aus der Bibliothek entfernen. Markieren und Entfernen lassen sich mit **Rückgängig** zurücknehmen.
- **Entfernte Comics** bleiben auch beim nächsten Verbinden draußen und stehen unter **Mehr → Entfernte Comics**. Die Datei selbst bleibt unverändert.

### Auswählen

Comics antippen oder bei einer Serie **Alle wählen**, dann oben **Als gelesen**, **Als ungelesen**, **Serie**, **Entfernen** oder **Vormerken** (am PC **Datei löschen**), zum Schluss **Fertig**.

### Dateien löschen

**Entfernen** lässt die Datei stehen. Um die Datei selbst loszuwerden:

**Am PC** (Edge, Chrome): **„⋯“ → Datei löschen …** oder in der Auswahl. Nach der Rückfrage ist die Datei endgültig weg, ohne Papierkorb.

**iPad, iPhone, Android:** Die App darf keine Dateien löschen. **„⋯“ → Zum Löschen vormerken**, die Liste steht unter **Mehr → Zum Löschen vorgemerkt**. Die Dateien löschst du in der Dateien-App und wählst dann den Ordner erneut; was fehlt, verschwindet aus der Bibliothek.

**iPad und iPhone mit Kurzbefehl:** In der Liste **Mit Kurzbefehl löschen**, im Teilen-Menü **Comic-Papierkorb** wählen, danach **Ja, aus der Bibliothek entfernen**.

Einmalig einrichten:

1. In der Liste **Kurzbefehl einrichten** aufklappen, **Kurzbefehl installieren** tippen, die geladene Datei öffnen und **Kurzbefehl hinzufügen**. Endet der Name auf `.html`, in der Dateien-App zuerst diese Endung löschen.
2. Im Kurzbefehl den Schritt **Ordner auswählen** entfernen und bei **Datei aus …** den Comic-Ordner wählen. Aus dem Teilen-Menü kann der Kurzbefehl nicht nachfragen.
3. Unter **ⓘ** **Im Teilen-Menü anzeigen** einschalten.
4. Bricht das Löschen mit einer Meldung ab: in den Einstellungen unter **Kurzbefehle › Erweitert** das Löschen ohne Bestätigung erlauben. Das gilt dann für alle Kurzbefehle.
5. Zuerst mit der Kopie eines Comics probieren.

## 4. Serien und Gruppen

**Automatisch.** Bei „Gruppieren nach Serie“ leitet die App die Serie aus ComicInfo.xml im Comic ab, sonst aus dem Dateinamen („Yoko Tsuno 14 - Wotans Feuer.cbr“ → „Yoko Tsuno“). Sie legt von selbst zusammen:

- Schreibvarianten („Event Horizon - Inferno“ und „Event Horizon: Inferno“),
- Zusätze wie „Part Two“, „Book 2“, „Deluxe Edition“,
- einzelne Tippfehler in langen Wörtern („Metronom“ und „Metronome“).

**Von Hand.** Wenn die Automatik falsch liegt:

1. **Serie ändern** in der Gruppenkopfzeile der Liste, **Serie** in der Auswahl oder **Serie ändern** im Kartenmenü.
2. Einen Namen eintippen oder eine vorhandene Serie wählen. Wählst du eine vorhandene Serie, werden die Gruppen zusammengeführt.
3. **Automatisch** hebt die Zuweisung wieder auf.

**Gruppen aufräumen** (unter **Mehr**) zeigt Serien, die vermutlich zusammengehören, die die App aber nicht von selbst zusammenlegt. Du bestätigst mit **Zusammenführen** oder lässt sie mit **Getrennt lassen** stehen. Innerhalb einer Serie sortiert die App nach Bandnummer, sonst nach Name.

## 5. Lesen

### Bedienung

| Geste | Wirkung |
|---|---|
| Rand links oder rechts antippen (je ein Viertel der Breite) | Blättern. Bei vergrößerter Seite scrollt das Antippen zuerst weiter und blättert erst am Seitenende. |
| Nach links oder rechts wischen | Blättern (bei Manga umgekehrt) |
| Mitte antippen | Leisten ein-/ausblenden |
| Doppeltippen | Zoomen: Ganze Seite → Breite → 2,5× → zurück |
| Zwei Finger | Frei zoomen |
| Ein Finger bei Zoom | Verschieben |
| Lang nach unten wischen | Zurück zur Bibliothek |
| Auf „12 / 48“ tippen | Seitenzahl eintippen und springen |
| Schieber unten ziehen | Springen. Hältst du kurz an, erscheint die Seite als Vorschau. |

Der **Zoom bleibt beim Umblättern erhalten**: Die nächste Seite beginnt links oben (bei Manga rechts oben), beim Zurückblättern am Ende der vorigen Seite. Ganz herauszoomen setzt zurück.

Nach einem **Sprung** um mehr als zwei Seiten (Schieber, Seitenzahl, Übersicht) steht kurz oben links **↩ Seite N**. Ein Tippen führt zurück.

### Untere Leiste

| Kachel | Funktion |
|---|---|
| Übersicht | Vorschaubilder aller Seiten (nicht bei CBR, dort wäre das Entpacken zu aufwendig) |
| Kapitel | Liste zum Springen, wenn der Sammelband Unterordner hat |
| Anpassen | **Füllen** (Standard: Seite bleibt ganz sichtbar und wird bis zu 15 % gestreckt), **Ganze Seite**, **Breite** |
| Doppelseite | Auto (nur im Querformat), Immer, Aus |
| Richtung | nach rechts oder nach links (Manga) |
| Ränder | Weiße oder schwarze Ränder automatisch abschneiden |

Jeder Tipp auf **Anpassen** schaltet zur nächsten Anpassung weiter. Auf dem Handy ist die Leiste niedriger, damit mehr von der Seite sichtbar bleibt.

Oben im Reader stehen Serie und Band. Ein ungelesenes oder fertiges Comic nur anzusehen ändert seinen Lesestand nicht: erst das Weiterblättern zählt.

Ein gelber Rahmen zeigt, was nicht auf der Grundeinstellung steht. **Anpassen** und **Richtung** gelten je Serie, **Doppelseite** und **Ränder** überall. Das „?“ oben im Reader erklärt alle Symbole.

### Letzte Seite

Tippe auf der letzten Seite noch einmal oder blättere weiter: Am rechten Rand (bei Manga am linken) erscheint **Nächster Band** mit dem Cover des nächsten ungelesenen Bandes. Antippen öffnet ihn. Zurück geht es oben links mit **Bibliothek**. Folgt kein ungelesener Band, steht dort „Ende“ mit dem Knopf **Bibliothek**.

### Bildschirm

Beim Lesen bleibt der Bildschirm an. Nach 20 Minuten ohne Tippen oder Umblättern darf er wieder ausgehen.

## 6. Sicherung und Daten

**Was wo liegt:** Lesestand, Serien, Cover und Einstellungen liegen **nur im Speicher von Safari auf diesem Gerät**. Die Comics bleiben in iCloud. Ein anderes Gerät hat eine eigene, leere Bibliothek.

**Risiko:** Ist das iPad fast voll, kann iOS Websitedaten löschen. Dann sind Lesestand und Serien weg (die Comics nicht). Die App bittet Safari darum, den Speicher zu behalten, eine Garantie gibt es nicht.

**Sicherung:**

- **Mehr → Sicherung speichern** erzeugt `comicreader-backup.json` und öffnet das Teilen-Blatt. Dort **In Dateien sichern** und am besten **in den Comic-Ordner** legen. Das ist ein Tippen, Safari darf nicht selbst in iCloud schreiben. Unter Windows öffnet sich **Speichern unter** im gemerkten Comic-Ordner; unter Android landet die Datei im Download-Ordner, von dort in den Comic-Ordner verschieben.
- Die Sicherung enthält Lesestand, Titel, Serien, Bandnummern, Ordner und deine Ansichts-Einstellungen. Sie enthält **keine Cover und keine Comics** (Cover entstehen beim Verbinden neu).
- Ein **Punkt an „Mehr“** zeigt, dass Neues ungesichert ist. Nach zwei Wochen ohne Sicherung kommt eine Hinweiszeile; das **×** blendet sie drei Tage aus.
- **Einspielen:** Liegt die Sicherung im Comic-Ordner, wird sie beim **Ordner wählen** automatisch eingelesen. Alternativ **Mehr → Sicherung einspielen**. Beim Einspielen wird nichts gelöscht; bei bekannten Comics gewinnt der jüngere Lesestand.

## 7. Updates

Die App prüft bei jedem Öffnen, ob es eine neue Version gibt. Ist noch nichts verbunden, lädt sie die neue Version von selbst.

Sind Comics verbunden, wartet sie auf dich, damit die Verbindung nicht ungefragt verloren geht:

- In der Bibliothek erscheint ein **gelber Punkt an „Mehr“** und eine Zeile **„Neue Version verfügbar“** mit dem Knopf **Aktualisieren** (auch unter **Mehr → Neue Version installieren**).
- Beim Lesen steht oben rechts ein Chip **Update**.

Nach dem Tippen startet die App neu. Wähle den Comic-Ordner einmal erneut: Das zuletzt geöffnete Comic geht dann auf derselben Seite weiter. (Safari erlaubt es nicht, die Verbindung zu den Dateien über den Neustart zu behalten, deshalb ist dieser eine Schritt nötig.) Die Version steht unten in der Bibliothek und unter **Mehr**, z. B. „Version 1.0.34 RC“. RC steht für Release Candidate, also „fast fertig, wird getestet“.

## 8. Probleme lösen

| Problem | Lösung |
|---|---|
| Comic öffnet nicht, „Ordner nicht verbunden“ | **Ordner verbinden** tippen und den Comic-Ordner wählen. Das ist nach jedem App-Neustart nötig. |
| Comic nicht lesbar | **Mehr → Nicht lesbare Dateien** (erscheint, wenn es welche gibt). Solide, verschlüsselte oder mehrteilige RAR-Archive lassen sich am PC mit `tools/cbr2cbz.mjs` verlustfrei in CBZ umpacken (siehe [Entwicklung](Entwicklung.md)). |
| Erstes Öffnen dauert lange | Die Datei liegt nur in iCloud und wird erst geladen. In der Dateien-App lässt sie sich vorab laden (antippen, „Jetzt laden“). |
| Cover fehlt oder ist grau | Ordner erneut verbinden, die App erzeugt fehlende Cover neu. |
| Falsche Gruppierung | Siehe [Serien und Gruppen](#4-serien-und-gruppen). |
| Lesestand weg | **Mehr → Sicherung einspielen** oder die Sicherung im Comic-Ordner ablegen und den Ordner verbinden. |
| Etwas verhält sich seltsam | **Mehr → Hilfe → Protokoll öffnen → Teilen** und die Datei weitergeben. Das Protokoll bleibt auf dem Gerät, bis du es teilst. Dateinamen deiner Comics können darin vorkommen. |

## 9. Unterstützte Formate und Grenzen

| Format | Hinweis |
|---|---|
| CBZ, ZIP | Voll unterstützt, auch sehr große Dateien. |
| CBR, RAR | RAR4 und RAR5, **nur nicht-solide, unverschlüsselte, einteilige** Archive. Das Entpacken ist langsamer (etwa 3 MB/s auf dem iPad), die App lädt Seiten deshalb im Voraus. |
| PDF | Seiten werden einzeln gerendert. |
| ComicInfo.xml | Wird gelesen (Titel, Serie, Bandnummer, Manga-Richtung). |
| EPUB und andere | Nicht unterstützt. |

Weitere Grenzen:

- Dauerhafter Dateizugriff ohne erneutes Wählen ist mit Safari nicht möglich.
- Es gibt keine Synchronisierung zwischen Geräten (außer über die Sicherungsdatei von Hand).
- Die App läuft offline, sobald sie einmal geladen wurde. Zum Lesen brauchst du die Dateien auf dem Gerät oder in iCloud.
