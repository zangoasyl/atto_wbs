# Geschwindigkeit

attoWBS ist für Karten bis etwa 500 Tickets auf flüssige Bedienung ausgelegt
und bleibt bis zur Ladegrenze von 2.000 Tickets bedienbar. Diese Seite hält
fest, wie das gemessen wird, was herauskam und wo die Grenzen liegen.

## Messaufbau

- Testprojekte: `dev/seed 500` legt das Projekt `last-500` an, `dev/seed 2000`
  das Projekt `last-2000` (500 bzw. 2.000 Tickets in bis zu fünf Ebenen).
- Messung: `ATTO_WBS_PERF=1 npx playwright test -c e2e/playwright.config.js e2e/perf.spec.js`
  Der Test gibt je Projekt eine Zeile `PERF {…}` aus und prüft die Schwellen.
- Umgebung: Chromium (Playwright, ohne Fenster), Fenster 1440 × 900, Fläche
  der Karte 1078 × 669 px; Redmine 7.0.4 mit PostgreSQL im Entwicklungssystem
  (`dev/up`), Browser und Server auf demselben Rechner.
- Gemessen wird der schwerste Fall: **alle Tickets geladen, alle Äste
  aufgeklappt, erledigte eingeblendet** – 501 bzw. 2.001 gezeichnete Knoten.
  Beim ersten Öffnen ist eine große Karte nur bis zur zweiten Ebene
  aufgeklappt und zeigt die erledigten Tickets nicht (96 bzw. 285 Knoten);
  dort liegt alles deutlich unter den Werten unten.

Was die Zeilen bedeuten:

| Wert | Bedeutung |
| --- | --- |
| Daten | Antwortzeit des Datenendpunkts allein (bester von drei Aufrufen) |
| Gezeichnet | vom Aufruf der Seite bis zur sichtbaren Karte |
| Neuzeichnen | „Erledigte zeigen“ aus und wieder an, bis die Karte neu aufgebaut ist und der Browser das nächste Bild beginnt (das Malen selbst kommt hinzu: rund 10 ms bei 500, 35–50 ms bei 2.000 Tickets) |
| Zoomen | 60 Schritte mit dem Mausrad über den ganzen Bereich, Dauer je Bild |
| Verschieben | Ausschnitt über 60 Schritte ziehen, Dauer je Bild |
| Ziehen | ein Ticket über 64 Schritte ziehen (bei mindestens 50 % Zoom), Dauer je Bild |
| Anordnung speichern | eine Anfrage, die **allen** Knoten einen Platz gibt |

Ein Bild dauert bei 60 Hz mindestens 16,7 ms; kleiner kann der Wert nicht werden.

## Ergebnis

Stand vom 22.12.2026, Zeiten in Millisekunden, Bilddauer als Mittel / schlechtestes Bild.

### 500 Tickets (`last-500`)

| Wert | Schwelle | vorher | nachher |
| --- | --- | --- | --- |
| Daten (175 KB) | – | 128 | 123 |
| Gezeichnet | ≤ 2.500 | 558 | 494 |
| Neuzeichnen | ≤ 100 | **114** | 41 |
| Zoomen | ≤ 34 im Mittel | 23 / 50 | 21 / 50 |
| Verschieben | ≤ 34 im Mittel | 25 / 67 | 17 / 17 |
| Ziehen | ≤ 34 im Mittel | 20 / 50 | 17 / 17 |
| Anordnung speichern (500 Knoten) | ≤ 3.000 | 1.114 | 1.144 |
| „Einpassen“ zeigt alles | ja | ja (9 %) | ja (9 %) |

### 2.000 Tickets (`last-2000`)

| Wert | Schwelle | vorher | nachher |
| --- | --- | --- | --- |
| Daten (697 KB) | – | 251 | 261 |
| Gezeichnet | ≤ 8.000 | 1.480 | 1.300–1.700 |
| Neuzeichnen | ≤ 400 | **440** | 173 |
| Zoomen | ≤ 100 im Mittel | 66 / 267 | 59 / 217 |
| Verschieben | ≤ 100 im Mittel | 70 / 250 | 24 / 33 |
| Ziehen | ≤ 100 im Mittel | **120** / 333 | 22 / 67 |
| Anordnung speichern (2.000 Knoten) | ≤ 10.000 | 4.080 | 4.279 |
| „Einpassen“ zeigt alles | ja | **nein** (5 %, 956 Karten außerhalb) | ja (2 %) |

Fett: Schwelle verfehlt. „Vorher“ ist der Stand vor den beiden Korrekturen unten.

## Was die Messung ergab – und was geändert wurde

**1. Die Zeichnung hing am Layout der Seite.** Das `svg`-Element füllte seine
Fläche mit `width: 100 %; height: 100 %`. Ein solches Element kann der Browser
nicht für sich neu anordnen: Sobald im selben Schritt irgendetwas außerhalb der
Zeichnung seine Lage änderte – die Zoomanzeige in der Werkzeugleiste, der
Rahmen im Übersichtsfenster, der Hinweis am Mauszeiger –, ordnete Chromium
alle Knoten der Karte neu an. Bei 2.000 Tickets (rund 22.000 Elemente, davon
6.800 Texte) kostete das etwa 140 ms **je Mausbewegung**; das Laufzeitprofil
zeigte beim Verschieben 8,3 von 12,8 Sekunden in genau diesem Neu-Layout.

Jetzt liegt die Zeichnung absolut in der Fläche und trägt deren Größe in
festen Pixeln (`sizeSvg` in `frontend/src/app/stage.js`, nachgeführt über einen
`ResizeObserver`). Dieselbe Bewegung kostet damit unter 2 ms Layout. Lage und
Größe der Fläche liest das Skript seither am umgebenden Element (`.wbs-stage`)
ab, nicht mehr an der Zeichnung. Abgesichert durch `e2e/stage.spec.js`.

**2. „Einpassen“ reichte nicht für sehr hohe Karten.** Die ganz aufgeklappte
Karte mit 2.000 Tickets ist rund 2.700 × 26.500 px groß und braucht 2,2 %
Zoom; die Grenze lag bei 5 %. Sie liegt jetzt bei 2 %. Ist eine Karte noch
größer, steht nach „Einpassen“ wie bisher die Wurzel in der Mitte.

Dabei aufgefallen und mit behoben: Die Schaltflächen und Tasten `+` / `−`
zoomten um die Mitte der ganzen Fläche, „Einpassen“ legt die Karte aber in die
Mitte **neben der Legende**. Nach „Einpassen“ rutschte die Karte beim Zoomen
deshalb zur Seite – bei 2 % bis aus dem Bild. Beide nehmen jetzt dieselbe Mitte.

Nicht geändert wurde das Speichern der Anordnung (`LayoutStore`): Es bleibt
mit 1,1 s (500 Knoten) und 4,3 s (2.000 Knoten) klar unter den Schwellen, und
gemessen ist der seltenste Fall – im Alltag ändert ein Speichern wenige Knoten.

## Grenzen

- **Zoomen großer Karten:** Ändert sich der Maßstab, setzt Chromium alle Texte
  der Zeichnung neu – auch die außerhalb des Ausschnitts. Bei 2.000
  aufgeklappten Tickets sind das rund 60 ms je Schritt; das einzelne Bild kann
  bis etwa 220 ms dauern. Verschieben und Ziehen sind davon nicht betroffen.
  Abhilfe im Alltag: Äste zuklappen, auf einen Ast fokussieren oder so
  filtern, dass Unpassendes ausgeblendet wird – zugeklappte und ausgeblendete
  Knoten zeichnet die Karte gar nicht erst.
- **Über 2.000 Tickets** lädt die Karte nur die offenen (siehe
  [Bedienung](bedienung.md), Abschnitt „Grenzen“); die Grenze steht in den
  Plugin-Einstellungen.
- **Andere Browser:** Die Zahlen oben stammen aus Chromium. Firefox und
  WebKit (Safari) sind nicht eigens vermessen; die Browser-Tests laufen in
  allen dreien.
- Die Werte gelten für einen Entwicklungsrechner ohne Last; auf anderer
  Hardware verschieben sie sich, die Verhältnisse bleiben.
