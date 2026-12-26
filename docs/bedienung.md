# attoWBS – Bedienungsanleitung

attoWBS zeigt die Tickets eines Projekts und seiner Unterprojekte als Mindmap.
In der Karte lassen sich Tickets anlegen, bearbeiten, umhängen und zuweisen;
die grafische Anordnung wird gespeichert und ist für alle dieselbe.

Die Karte öffnest du im Projekt über den Reiter **attoWBS**. Die wichtigsten
Kürzel zeigt jederzeit die Schaltfläche **?** in der Werkzeugleiste.

![Die Karte: oben die Werkzeugleiste, links die Legende mit den Warnhinweisen, rechts die Details des gewählten Tickets, unten rechts das Übersichtsfenster](bilder/karte.png)

## Inhalt

1. [Die Karte lesen](#1-die-karte-lesen)
2. [Tickets anlegen, umbenennen, löschen](#2-tickets-anlegen-umbenennen-löschen)
3. [Umhängen](#3-umhängen)
4. [Sammeln, speichern, Konflikte](#4-sammeln-speichern-konflikte)
5. [Anordnen](#5-anordnen)
6. [Finden, filtern, Fokus](#6-finden-filtern-fokus)
7. [Einfärben, Legende, Werte setzen](#7-einfärben-legende-werte-setzen)
8. [Summen und Warnhinweise](#8-summen-und-warnhinweise)
9. [Seitenleiste „Details“](#9-seitenleiste-details)
10. [Gestalten: Astfarben, Symbole, Rahmen](#10-gestalten-astfarben-symbole-rahmen)
11. [Export und Präsentation](#11-export-und-präsentation)
12. [Tastenkürzel](#12-tastenkürzel)
13. [Rechte](#13-rechte)
14. [Grenzen](#14-grenzen)

## 1. Die Karte lesen

- In der **Mitte** steht das geöffnete Projekt. Darunter hängen seine Tickets
  ohne Oberticket und seine Unterprojekte als eigene Äste, darunter deren
  Tickets und Unterprojekte.
- Du siehst nur, was du in Redmine ohnehin sehen darfst.
- Eine **Karte** zeigt Nummer und Betreff, in der Dichte „Standard“ dazu die
  Summenzeile (gebucht / geschätzt · Fortschritt) und einen Fortschrittsbalken.
  Die Auswahl **Karte** in der Werkzeugleiste schaltet zwischen „Kompakt“,
  „Standard“ und „Ausführlich“.
- Der kleine Kreis am Ast klappt ihn zu und auf (Leertaste). Am zugeklappten
  Ast steht, wie viele Knoten er verbirgt.
- **Erledigte Tickets** sind anfangs ausgeblendet; „Erledigte zeigen“ blendet
  sie ein. In den Summen zählen sie immer mit.
- Hängt ein Ticket unter einem Ticket außerhalb der Karte (anderes Projekt),
  steht es unter seinem Projektknoten und trägt den Hinweis „↗ #Nummer“.
- **Zoomen:** Mausrad, zwei Finger oder `+` / `−`; **Einpassen** (`0`) zeigt
  die ganze Karte. **Verschieben:** auf der leeren Fläche ziehen.
- Das **Übersichtsfenster** unten rechts (`M`) zeigt die ganze Karte im
  Kleinen; ein Klick oder Ziehen darin verschiebt den Ausschnitt.
- Zoom, zugeklappte Äste, Einfärbung, Filter und Dichte merkt sich die Karte
  je Person im Browser.

## 2. Tickets anlegen, umbenennen, löschen

| Was | Wie |
|---|---|
| Unteraufgabe anlegen | Knoten wählen, `Tab` – Betreff tippen, `Enter` |
| Geschwister anlegen | Knoten wählen, `Enter` |
| Umbenennen | `F2` oder Klick auf den Betreff des gewählten Tickets |
| Zum Löschen vormerken | `Entf`; das Kontextmenü stellt es wieder her |
| Rückgängig / Wiederholen | `Strg+Z` / `Strg+Y` |

Ein neues Ticket bekommt den Tracker seines Obertickets, wenn der im Projekt
erlaubt ist. Status, Zuständige, Priorität und Weiteres setzt du über das
Kontextmenü (Rechtsklick) oder in der Seitenleiste.

Mit einem Ticket löscht Redmine auch dessen Unteraufgaben; die Karte nennt
vor dem Speichern, wie viele das sind. Gelöscht wird nur, was die Karte dir
als gelöscht gezeigt hat. Hängen darunter Unteraufgaben, die du nicht sehen
darfst, lehnt attoWBS das Löschen ab. Tickets, auf denen Zeit gebucht ist,
löscht attoWBS nicht – das geht nur in Redmine selbst.

## 3. Umhängen

- **Ziehen:** Ein Ticket auf ein anderes ziehen macht es zu dessen
  Unteraufgabe; auf einen Projektknoten gezogen wird es oberstes Ticket des
  Projekts. Während des Ziehens sagt ein Hinweis am Zeiger, was Loslassen
  bedeutet – oder warum es nicht geht.
- **Ohne Maus:** Ticket wählen, `Strg+X` (vormerken), Ziel wählen, `Strg+V`.
  Dasselbe steht im Kontextmenü als „Ausschneiden“ und „Hier einfügen“.
  `Esc` hebt das Vormerken auf.
- **Mehrere Tickets** wandern gemeinsam: mit `Strg`+Klick, `Umschalt`+Klick
  oder einem Auswahlrahmen (auf der leeren Fläche mit gedrückter
  Umschalt-Taste ziehen) wählen, dann ziehen oder ausschneiden.
- **In ein anderes Projekt:** Liegt das Ziel in einem anderen Projekt der
  Karte, wechselt das Ticket samt Unteraufgaben das Projekt. Die Karte fragt
  vorher nach und nennt Projekt und Anzahl.
- Projektknoten lassen sich nicht umhängen.

## 4. Sammeln, speichern, Konflikte

Änderungen an Tickets werden **gesammelt**. Geänderte Knoten sind markiert,
die Schaltfläche **Änderungen** listet alles auf, und einzelne Einträge
lassen sich dort verwerfen. **Speichern** (`Strg+S`) schreibt alles nach
Redmine – mit Verlaufseinträgen und Benachrichtigungen wie bei einer
Änderung im Ticket selbst.

- Was Redmine ablehnt (fehlendes Recht, Workflow, Pflichtfeld), bleibt mit dem
  Grund in der Änderungsliste stehen; der Rest ist gespeichert.
- **Konflikt:** Hat inzwischen jemand anders dasselbe Feld geändert, zeigt die
  Liste beide Werte. Du entscheidest je Ticket: „Meinen Wert durchsetzen“
  oder „Fremden Stand behalten“. Letzteres ist gesperrt (mit Grund), solange
  sich ein strittiger Umzug nicht zurücknehmen lässt. Verglichen wird immer
  mit dem Stand, den du vor dir hattest – auch wenn ein Speichern sehr viele
  Änderungen auf einmal schreibt oder vorher nachsehen musste: Eine fremde
  Änderung wird nicht still überschrieben. Ebenso löscht die Karte kein
  Ticket, das jemand anders geändert, kommentiert, mit einer Beziehung
  versehen, in ein anderes Projekt verschoben oder um eine Unteraufgabe
  ergänzt hat, seit du es vor dir hattest – auch nicht Augenblicke nach dem
  Laden, auch nicht während eines Speicherns in mehreren Portionen, und
  ebenso wenig ein Ticket, das du unter ein gelöschtes gezogen hast. Redmine
  erkennt das am Verlauf des Tickets: an dem, was seit dem geladenen Stand
  hinzukam, und von wem. Deine eigenen Änderungen daran (aus diesem
  Speichern, aus einem zweiten Tab oder eine, deren Antwort verloren ging)
  stehen dem Löschen deshalb nicht im Weg; auch ein neuer Beobachter hält es
  nicht auf.
- **Löschkonflikt:** Er nennt jedes Ticket, um das es geht: ob das Ticket
  selbst geändert wurde, welche Unteraufgaben geändert wurden und welche
  dazugekommen sind, auch solche, die eine sehr große Karte nicht lädt. Was
  jemand inzwischen herausgezogen hat, nennt er auch; es wird nicht
  mitgelöscht. „Trotzdem löschen“ gilt genau dafür; ändert danach noch jemand
  etwas, fragt die Karte wieder.
  Ziehst du ein Ticket aus einem Ast heraus und löschst den Ast, bleibt das
  Ticket erhalten. Entfällt der Umzug, weil sein Ziel inzwischen fehlt oder
  selbst gelöscht würde, löscht die Karte den Ast nicht, sondern nennt das
  Ticket und fragt. Ist der Umzug noch strittig, steht das Löschen als
  „Zurückgehalten“ in der Liste: Entscheide den Umzug, dann geht beides mit
  dem nächsten Speichern. Hängen zwei gelöschte Tickets in Redmine inzwischen
  untereinander, steht am einen, dass es mit dem anderen gelöscht wird.
- **Was sich nicht mehr ausführen lässt, sagt die Karte:** Steht das Ziel
  eines Umzugs nicht mehr in der Karte (gelöscht, verschoben, nicht mehr
  sichtbar oder – in sehr großen Karten – inzwischen erledigt), entfällt der
  Umzug. Hat Redmine ihn dabei mit einem Grund abgelehnt, nennt der Hinweis
  diesen Grund. Ein neues Ticket, dessen Oberticket nicht mehr in der Karte
  steht, hängt an der Mitte. Steht ein geändertes Ticket selbst nicht mehr in
  der Karte (gelöscht, nicht mehr sichtbar oder – in sehr großen Karten –
  inzwischen erledigt), sagt der Hinweis je Ticket, was in Redmine gilt:
  gespeichert, abgelehnt (mit Grund), von jemand anderem geändert, oder
  welche Felder dort anders stehen als gesendet. „Gespeichert“ heißt es nur,
  wenn Redmine das belegt. Lässt es sich nicht klären, sagt die Karte auch
  das; prüfe das Ticket dann in Redmine.
- Verlässt du die Seite mit ungespeicherten Änderungen, warnt der Browser.
  Nach einem Absturz oder versehentlichen Schließen bietet die Karte beim
  nächsten Öffnen an, den **Entwurf wiederherzustellen**.
- **Mehrere Tabs:** Jeder Browser-Tab hat seinen eigenen Entwurf. Ist die
  Karte noch in einem anderen Tab offen, bietet sie dessen Entwurf nicht an,
  sondern sagt nur, dass es ihn gibt. Mehrere liegengebliebene Entwürfe
  kommen nacheinander, der jüngste zuerst; der nächste, sobald hier nichts
  Ungespeichertes mehr da ist. Wer einen Entwurf wiederherstellt, übernimmt ihn. War der frühere Tab doch noch offen, sendet
  er nichts mehr und fragt, was mit den Änderungen dort geschehen soll:
  „Hier verwerfen“ oder „Trotzdem hier behalten“. Behältst du sie und
  speicherst in beiden Tabs, entstehen neue Tickets doppelt; davor warnt der
  Hinweis. Stammt ein Entwurf aus einer früheren Fassung, lade die Karte
  auch in den anderen Tabs neu; speichern können sie dort nicht mehr.
  Kann der Browser keinen Entwurf mehr ablegen (sein Speicher ist voll oder
  gesperrt), sagt die Karte es: Speichere dann bald.
- **Reißt die Verbindung beim Speichern ab,** fragt die Karte in Redmine nach,
  was aus diesem Speichern wurde, und macht damit weiter, als wäre die
  Antwort gekommen. Kam die Anfrage nie an, sendet sie sie von selbst einmal
  neu. Nichts wird doppelt angelegt, auch kein Rahmen: Redmine führt ein
  Speichern höchstens einmal aus – auch eines, das noch in der Warteschlange
  des Servers steht. Die Meldung danach nennt alles, was dieses Speichern
  erreicht hat, auch die Teile vor dem Abbruch.
- Eine Änderung, die du inzwischen zurückgenommen hast, die aber schon in
  Redmine stand, stellt dasselbe Speichern wieder zurück; das gilt auch für
  einen Umzug unter ein eben neu angelegtes Ticket, für Beschreibung und
  benutzerdefinierte Felder und für einen neuen Rahmen, den du wieder
  entfernt hast (er wird in Redmine wieder entfernt). Bleiben danach nur
  Konflikte, öffnet sich die Änderungsliste.
- **Lädst du die Seite mitten im Speichern neu** (oder schließt sie, oder der
  Browser stürzt ab), bietet die Karte beim nächsten Öffnen den Entwurf an
  und sagt beim Wiederherstellen, was davon gespeichert wurde. Solange das
  nicht geklärt ist, gilt die Karte als ungespeichert, auch wenn sie
  „0 Änderungen“ zeigt. Scheitert das Nachfragen, weil deine Anmeldung
  abgelaufen ist, sagt die Karte das (und nicht „Verbindung abgebrochen“):
  Melde dich in einem zweiten Tab an und speichere dann hier.
- **Redmine arbeitet noch:** Bricht die Verbindung ab, während Redmine noch
  an deinem Speichern arbeitet (etwa weil ein vorgeschalteter Proxy die
  Geduld verliert), wartet die Karte und fragt von selbst wieder nach,
  höchstens etwa zwei Minuten lang. Mit **Nicht länger warten** brichst du
  das jederzeit ab und arbeitest weiter; erst das nächste „Speichern“ fragt
  wieder nach. Beim Wiederherstellen eines Entwurfs führt **Trotzdem
  weiterarbeiten** zum selben Ziel. Bis das geklärt ist, kann ein neues
  Ticket doppelt in der Karte stehen – in Redmine entsteht es nur einmal.
- **Nach einem Update von attoWBS** bittet ein Hinweis darum, die Seite neu
  zu laden. Ungespeicherte Änderungen bleiben als Entwurf erhalten.
- Dasselbe gilt für die **Anordnung** – Plätze, Reihenfolge, Astfarben,
  Symbole und Rahmen (neue, geänderte, entfernte): Geht die Antwort auf ihr
  Speichern verloren, fragt die Karte nach, was angekommen ist. Was ankam und
  stehen blieb, gilt als gespeichert; was nicht ankam, steht weiter zum
  Speichern da; was ankam und inzwischen zurückgenommen ist, geht mit dem
  nächsten „Speichern“ auf den Wert davor zurück (ein entfernter Rahmen
  entsteht dabei neu). „Rückgängig“ führt so nie in einen Zustand, in dem
  Karte und Redmine verschieden sind und „Speichern“ aus ist. Einen gleich
  aussehenden Rahmen einer anderen Person hält die Karte nicht für den
  eigenen. Wurde dir inzwischen das Recht „Anordnung speichern“ entzogen,
  sagt die Meldung das.
- Nach dem Neuladen fragt die Karte beim Wiederherstellen des Entwurfs
  ebenso nach, schreibt dabei aber nichts: Eine Änderung, die du
  zurückgenommen hattest und die schon in Redmine stand, steht danach als
  ungespeicherte Änderung zurück auf den alten Wert da („Speichern (1)“) und
  geht erst mit deinem nächsten Klick auf „Speichern“ hinaus. Für
  Beschreibung und benutzerdefinierte Felder holt die Karte dazu die Angaben
  der betroffenen Tickets; sind sie gerade nicht zu erreichen oder ist die
  Anmeldung abgelaufen, sagt sie das, bleibt ungespeichert und sieht beim
  nächsten „Speichern“ zuerst nach.
- Was sich dabei nicht von selbst richten lässt, sagt die Karte ausdrücklich
  – und behauptet dann nicht, alles habe schon in Redmine gestanden:
  - Ein neues Ticket, das du wieder entfernt hast, das Redmine aber schon
    angelegt hatte, löscht die Karte nicht eigenmächtig. Es steht dann in der
    Karte, ist ausgewählt, und der Hinweis nennt es; willst du es nicht,
    lösche es dort, sofern du es darfst.
  - Ein schon angekommener Umzug weg von einem Oberticket, das nicht oder
    nicht mehr in der Karte liegt (etwa weil es inzwischen gelöscht wurde),
    lässt sich hier nicht zurücknehmen – hänge das Ticket bei Bedarf in
    Redmine zurück, sofern es das frühere Oberticket noch gibt.
  - Ein Löschen, das schon angekommen war, lässt sich nicht zurücknehmen.
  - Steht ein Ticket, an dem du eine Änderung zurückgenommen hast, nicht mehr
    in der Karte (gelöscht, nicht mehr sichtbar oder – in sehr großen Karten –
    inzwischen erledigt), kann die Änderung trotzdem angekommen sein. Die
    Karte kann das weder sehen noch richten; der Hinweis nennt das Ticket –
    prüfe es in Redmine.
  - Gibt Redmine zu einem Ticket keine Auskunft (etwa weil du es nicht mehr
    sehen darfst), lässt sich nicht nachsehen, ob eine zurückgenommene
    Änderung an Beschreibung oder benutzerdefinierten Feldern angekommen ist.
    Auch dann nennt der Hinweis das Ticket – prüfe es in Redmine. In diesen
    beiden Fällen sagt die Karte, dass sich nicht alles klären ließ.

Kommentare aus der Seitenleiste werden sofort gespeichert, unabhängig von
„Speichern“.

![Zwei gesammelte Änderungen: ein neues Ticket (grün gestrichelt) und ein umgehängtes (Punkt an der Ecke); rechts die Liste, oben „Speichern (2)“](bilder/aenderungen.png)

## 5. Anordnen

Die Karte ordnet sich selbst an. Zusätzlich kannst du Knoten **frei
platzieren**:

- Einen Knoten **ins Leere ziehen** – oder mit gedrückter `Alt`-Taste
  überallhin: Er liegt dann frei, sein Ast wandert mit.
- **Zwischen Geschwister ziehen** reiht ihn dort ein. So legst du die
  Reihenfolge der Äste fest; an der Mitte auch die Seite (links oder rechts).
- **Position zurücksetzen** gibt einen Knoten wieder der Automatik;
  **Neu anordnen** setzt die ganze Karte zurück (mit Rückfrage).

Die Anordnung gehört zum Ticket: Sie ist für alle Personen und in jeder
Karte dieselbe, in der der Knoten erscheint. Gespeichert wird sie mit
„Speichern“, wenn du das Recht **„Anordnung speichern“** hast. Ohne das Recht
kannst du trotzdem verschieben und gestalten – es gilt dann nur bis zum
Neuladen, und die Karte sagt das.

## 6. Finden, filtern, Fokus

- **Suche** (`Strg+F` oder `/`): Treffer in Nummer und Betreff werden
  hervorgehoben; `Enter` und die Pfeile neben dem Feld springen von Treffer zu
  Treffer, auch in zugeklappte Äste.
- **Filter:** nach Status (offen, erledigt oder alle), Zuständigen
  („ich“, „niemand“ oder eine Person), Tracker, Zielversion, Priorität, „nur
  Tickets mit Warnung“ oder einer **gespeicherten Abfrage** aus Redmine. Was
  nicht passt, tritt wahlweise zurück oder wird ausgeblendet. Die Zeile
  „n von m Tickets“ sagt, wie viele passen. „ich“ trifft wie in Redmine auch,
  was einer deiner Gruppen zugewiesen ist. Sucht der Filter erledigte Tickets,
  während sie ausgeblendet sind, sagt die Karte das und bietet „Erledigte
  zeigen“ an; hat sie die erledigten gar nicht geladen (siehe „Grenzen“),
  sagt sie stattdessen das.
- **Fokus:** Doppelklick auf einen Knoten (oder `F`) zeigt nur dessen Ast.
  Die Pfadzeile über der Karte führt zurück; `Umschalt+F` oder ein
  Doppelklick auf die Mitte zeigt wieder alles. Die Adresse der Seite merkt
  sich den Fokus – sie lässt sich als Link weitergeben.
- **Ansicht „nach …“:** Dieselben Tickets, gruppiert nach Version,
  Zuständigen, Status, Tracker oder Priorität. Ein Ticket in eine andere
  Gruppe zu ziehen setzt diesen Wert. Hierarchie und Anordnung ändern sich in
  dieser Ansicht nicht.

## 7. Einfärben, Legende, Werte setzen

**Färben** in der Werkzeugleiste färbt die Karten nach Status, Tracker,
Priorität, Zuständigen, Zielversion oder Fortschritt. Die **Legende** links
zeigt die Werte mit ihrer Anzahl:

- Klick auf einen Eintrag hebt die Tickets mit diesem Wert hervor.
- Ein Ticket auf einen Eintrag ziehen (oder den Eintrag auf ein Ticket)
  **setzt den Wert** – etwa den Status oder die zuständige Person. Mit einer
  Mehrfachauswahl gilt das für alle gewählten Tickets.

Dieselben Werte setzt das **Kontextmenü** (Rechtsklick, `Umschalt+F10`):
Tracker, Status, Priorität, Zuständige, Zielversion, Fortschritt. Angeboten
wird nur, was Rechte und Workflow für das Ticket erlauben; bei allem
Gesperrten steht der Grund – am Fuß des Menüs, sobald der Eintrag mit Maus
oder Tastatur angesteuert ist. Der Platz dafür ist von Anfang an
freigehalten: Das Menü bewegt sich nach dem Öffnen nicht mehr.

![Ansicht „nach Zuständigen“: dieselben Tickets, je Person ein Ast, eingefärbt nach Zuständigen](bilder/ansicht-nach-person.png)

## 8. Summen und Warnhinweise

- Jeder Knoten trägt die **Summen seines Asts**: gebuchte und geschätzte
  Stunden, Fortschritt (nach Schätzung gewichtet), im Tooltip und in der
  Dichte „Ausführlich“ auch den Zeitraum vom frühesten Beginn bis zum
  spätesten Ende. Gebucht über der Schätzung steht in Rot.
- Der **Zeitraum** steht in Rot, wenn sein Ende vorbei ist und im Ast noch
  ein offenes Ticket überfällig ist. In einer Ansicht nach Gruppen nennt der
  Tooltip einer Gruppe die Summen ihrer Tickets.
- **Warnhinweise** (gelbes Dreieck): überfällig, blockiert durch ein offenes
  Ticket, ohne Zuständige, ohne Schätzung, lange unverändert. Am zugeklappten
  Ast steht die Zahl der Tickets mit Warnung darunter – gezählt wird, was die
  Karte gerade zeigt. In der Legende hebt ein Klick auf eine Warnung die
  betroffenen Tickets hervor. „Lange unverändert“ zählt die Tage in deiner
  Zeitzone.
- Welche Warnungen es gibt und ab wie vielen Tagen ein Ticket als „lange
  unverändert“ gilt, legt die Administration in den Plugin-Einstellungen fest.

## 9. Seitenleiste „Details“

**Details** (`I`) zeigt rechts das gewählte Ticket: Felder, Beschreibung,
Verlauf und ein Kommentarfeld.

- Felder ändern: Betreff, Tracker, Status, Priorität, Zuständige, Zielversion,
  Beginn, Fälligkeit, geschätzte Zeit, Fortschritt, Beschreibung und einfache
  benutzerdefinierte Felder. Die Änderung wandert in die Änderungsliste und
  wird mit „Speichern“ geschrieben.
- Die geschätzte Zeit nimmt die Schreibweisen an, die auch Redmines Formular
  kennt: `2`, `2,5`, `1:30`, `1h30`, `90m`.
- Bei **mehreren gewählten Tickets** gilt eine Eingabe für alle; Felder mit
  unterschiedlichen Werten zeigen „(verschieden)“.
- Felder, die Redmine aus den Unteraufgaben berechnet oder die Rolle und
  Workflow sperren, sind gesperrt; über den Feldern steht, welche und
  warum.
- Ein **Kommentar** wird sofort gespeichert. Scheitert das, bleibt der Text
  stehen und der Grund steht am Feld. Ist inzwischen ein anderes Ticket
  gewählt, meldet es die Karte und führt mit „Ticket zeigen“ zurück.

## 10. Gestalten: Astfarben, Symbole, Rahmen

Alles in diesem Abschnitt gehört zur gemeinsamen Anordnung (Recht
„Anordnung speichern“).

- **Astfarbe** (Kontextmenü): färbt die Linien eines Asts; Unteräste erben
  sie, bis einer eine eigene bekommt.
- **Symbole** (Kontextmenü): bis zu drei Zeichen an einem Knoten – Flagge,
  Stern, Frage, Achtung, Haken, Uhr, Idee, Risiko, Schloss, Stecknadel.
  Das Untermenü bleibt nach einem Häkchen offen, bis ein Klick daneben oder
  `Esc` es schließt (mit der Tastatur: einmal `Esc` für das Untermenü, ein
  zweites Mal für das Menü).
- **Rahmen** (Kontextmenü „Rahmen“): ein beschrifteter farbiger Rahmen um
  einen Ast oder um die gewählten Knoten. Doppelklick auf die Beschriftung
  ändert sie; Rechtsklick darauf ändert die Farbe oder entfernt den Rahmen.
  Ein Rahmen ist an seine Knoten gebunden und wandert mit ihnen. Die
  Beschriftung steht je nach Farbe in heller oder dunkler Schrift. Ein
  Rahmen fasst höchstens 500 Knoten; was ihn darüber brächte, nimmt das
  Speichern nicht an und sagt das.

## 11. Export und Präsentation

**Export** öffnet einen Dialog:

- **PNG** (Bild) in einfacher bis dreifacher Auflösung oder **SVG**
  (Vektorgrafik), jeweils die ganze Karte oder der aktuelle Ausschnitt.
- **PDF oder Drucken:** Papierformat und Ausrichtung wählen; es öffnet sich
  der Druckdialog des Browsers. Für eine PDF-Datei dort „Als PDF speichern“
  wählen. Die Karte wird auf eine Seite eingepasst – auch dann, wenn der
  Drucker ein kleineres Blatt nimmt als gewählt.
- Wahlweise mit **Titel, Datum und Legende**.

Exportiert wird die Karte, wie sie gerade ist: mit Fokus, Filter,
zugeklappten Ästen und auch ungespeicherten Änderungen. Auswahl,
Suchtreffer und Bedienelemente – die Klappzeichen offener Äste und die Marke
„frei platziert“ – erscheinen nicht. Während ein PNG entsteht, sagt die
Karte das – auch bei mehreren zugleich, bis das letzte fertig ist. Bei sehr
großen Karten verringert sie die Auflösung des PNG und nennt die erreichte;
wird das Bild kleiner als auf dem Bildschirm, verweist sie auf SVG und PDF,
die in jeder Größe scharf bleiben. Scheitert ein Export, bleibt die Meldung
stehen, bis du sie schließt oder den nächsten Export beginnst. Jede dieser
Meldungen nennt ihren Export – Format, Uhrzeit des Starts, Bereich und beim
PNG die Auflösung, etwa „PNG von 14:03:27 (Ganze Karte, dreifach)“ –, damit
sich bei mehreren zugleich jede zuordnen lässt.

- Das **PNG** und das **PDF** sehen aus wie der Bildschirm, auf jedem Rechner.
- Die **SVG-Datei** bleibt klein und lässt sich weiterbearbeiten. Fehlt auf
  einem Rechner die Schrift von Redmine, zeigt er eine ähnliche; die Breiten
  der Texte sind festgehalten, es läuft nichts ineinander.
- „Aktueller Ausschnitt“ enthält nur, was im Ausschnitt zu sehen ist – auch
  in der SVG-Datei steht vom Rest der Karte nichts.
- Im Druckdialog setzt der Browser auf Wunsch Adresse und Datum auf das
  Blatt („Kopf- und Fußzeilen“); das lässt sich dort abschalten.

**Präsentation** zeigt die Karte im Vollbild Schritt für Schritt: erst das
Gesamtbild, dann jeden Hauptast für sich – wahlweise auch die Äste der
zweiten und dritten Ebene. Eine Leiste am unteren Rand nennt den Ast und
seine Summen; ihre Schaltflächen sind auch mit `Tab` erreichbar. „Zurück“
des Browsers beendet die Präsentation. Weiter mit `→`, Leertaste oder Klick,
zurück mit `←`, `Pos1` und `Ende` springen an den Anfang und das Ende, `Esc`
beendet. Ändern lässt sich währenddessen nichts. Zeigt die Karte inzwischen
nicht mehr alles, was vorgeführt werden sollte (etwa weil die Treffer einer
Abfrage erst jetzt eintreffen), endet die Präsentation von selbst und sagt
das.

## 12. Tastenkürzel

Auf dem Mac gilt `⌘` an Stelle von `Strg`.

| Taste | Wirkung |
|---|---|
| `←` `→` `↑` `↓` | Zum Nachbarn wechseln |
| `Umschalt` + Pfeil | Nachbarn zur Auswahl hinzunehmen |
| `Strg+A` | Alle gezeigten Tickets wählen |
| `Tab` | Unteraufgabe anlegen |
| `Enter` | Geschwister anlegen |
| `F2` | Umbenennen |
| `Entf` | Zum Löschen vormerken |
| `Strg+X` / `Strg+V` | Zum Umhängen vormerken / unter dem gewählten Knoten einfügen |
| Leertaste | Ast auf- oder zuklappen |
| `Strg+Z` / `Strg+Y` | Rückgängig / Wiederholen |
| `Strg+S` | Speichern |
| `+` / `−` / `0` | Vergrößern / verkleinern / ganze Karte einpassen |
| `Umschalt+F10` | Kontextmenü |
| `Strg+F` oder `/` | In der Karte suchen |
| `F` / `Umschalt+F` | Nur den Ast zeigen / wieder alles zeigen |
| `I` | Details ein- oder ausblenden |
| `M` | Übersichtsfenster ein- oder ausblenden |
| `?` | Hilfe |
| `Esc` | Vormerken aufheben, Suche beenden, Hervorhebung aufheben, Auswahl aufheben |

`Tab` und `Enter` sagen, warum gerade nichts angelegt werden kann – etwa bei
mehreren gewählten Tickets, in der Ansicht „nach …“ oder ohne das nötige
Recht. `Tab` bleibt dann in der Karte: Mit `Esc` (Auswahl aufheben) und
danach `Tab` oder mit `Umschalt+Tab` verlässt du sie. Wer in der Karte
nirgends Tickets anlegen darf, kommt mit `Tab` immer weiter zum nächsten
Element der Seite.

## 13. Rechte

- **attoWBS ansehen:** die Karte öffnen. Gezeigt wird nur, was Redmine der
  Person ohnehin zeigt.
- **Anordnung speichern:** Plätze, Reihenfolge, Astfarben, Symbole und Rahmen
  speichern. Geprüft wird das Recht im geöffneten Projekt.
- Für Tickets gelten Redmines eigene Rechte: anlegen, bearbeiten,
  Unteraufgaben verwalten (für das Umhängen), löschen, Kommentare schreiben.
  Ein Projektwechsel braucht das Recht zum Bearbeiten im alten und zum
  Anlegen im neuen Projekt.
- Was du nicht darfst, ist in der Karte gesperrt und nennt den Grund. Der
  Server prüft alles unabhängig davon noch einmal.
- Geschlossene Projekte sind nur lesbar.

## 14. Grenzen

- **Ladegrenze:** Hat eine Karte mehr Tickets als in den Plugin-Einstellungen
  festgelegt (Vorgabe 2.000), lädt sie nur die offenen und sagt das in einem
  Hinweis; „Erledigte zeigen“ ruht dann. Sind auch das zu viele, lädt sie nur
  die ersten bis zur Grenze. Die Summen zählen nur, was geladen ist. Ein
  Ticket, dessen Oberticket deshalb fehlt, trägt „⋯ #Nummer“ (statt
  „↗ #Nummer“ für ein Oberticket außerhalb der Karte); der Tooltip nennt den
  Grund.
- **Eine Anordnung je Knoten:** Erscheint ein Ticket in mehreren Karten
  (Projekt und Oberprojekt), ist seine Anordnung überall dieselbe. Platz und
  Reihenfolge gelten dabei zu dem Elternknoten, unter dem der Knoten beim
  Anordnen hing. Hängt er in einer anderen Karte unter einem anderen – eine
  Unteraufgabe, deren Oberticket dort nicht zu sehen ist, oder ein Ticket
  unter einem Zwischenprojekt, das dort fehlt –, steht er dort selbsttätig
  eingereiht. Wer ihn in dieser Karte neu anordnet, ersetzt die Anordnung
  aus der anderen. Farbe und Symbole sind davon nicht berührt: Sie gelten
  überall.
- **Touch:** Verschieben und Zoomen der Karte funktionieren mit dem Finger;
  zum Bearbeiten braucht es Maus oder Tastatur.
- **PDF:** entsteht über den Druckdialog des Browsers.
