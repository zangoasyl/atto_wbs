# Änderungen

English: [CHANGELOG.md](CHANGELOG.md)

## 1.1.4 – 2026-12-26

Drei Punkte, die nach 1.1.3 offen waren. Die Datenbank ändert sich nicht;
wer von 1.1.2 oder früher kommt, braucht die Migration aus 1.1.3.

- **Beim Aktualisieren offene Karten (bis 1.1.2)** können nicht mehr
  speichern: Der Server lehnt ab und bittet, die Seite neu zu laden; die
  ungespeicherten Änderungen bleiben als Entwurf erhalten. Bisher konnten
  alte und neue Tabs zusammen Tickets doppelt anlegen. Hat ein neuer Tab den
  Entwurf eines alten schon übernommen, wird er nicht noch einmal angeboten;
  kam im alten Tab etwas dazu, erkennt die Karte, was davon schon gespeichert
  ist.
- **Entwürfe aus 1.1.1 und 1.1.2:** War ein Ticket aus einem gelöschten Ast
  herausgezogen und fehlt sein Ziel inzwischen, nennt der Konflikt jetzt auch
  alles, was unter dem Ticket hängt. Bisher löschte „Trotzdem löschen“ es
  ungenannt mit.
- **Sehr viele lange, bearbeitete Notizen** bremsen das Laden nicht mehr: Bei
  Bearbeitungen, die über einen Tag her sind, liest attoWBS den Text nicht
  mehr. Sonst bildet die Datenbank die Prüfsumme.
- **Änderungsliste:** Lange Einträge liefen unten aus ihrem Feld heraus; sie
  brechen jetzt um.
- README und Handbuch gibt es auch auf Englisch.
- Wer beim Aktualisieren von 1.1.3 ein Löschen in Arbeit hat, wird bei
  Tickets mit bearbeiteten Notizen womöglich einmal unnötig gefragt.

## 1.1.3 – 2026-12-23

Die nach 1.1.2 noch offenen Punkte (außer der Prüfung mit echtem Safari).
**Neue Tabelle:** Nach dem Austauschen der Dateien ist
`redmine:plugins:migrate` nötig (siehe README, „Aktualisieren“).

- **Löschen trifft nur, was die Karte als gelöscht zeigte:** Fiel der Umzug
  eines Tickets aus einem gelöschten Ast weg, weil sein Ziel verschwunden
  war, konnte das Ticket still mitgelöscht werden. Jetzt nennt ein Konflikt
  es und fragt.
- **Löschen übersieht keine fremde Änderung mehr:** Jede Abweichung vom
  gesehenen Stand muss sich durch eine eigene Änderung erklären lassen, sonst
  fragt die Karte – auch bei Terminen, die nur mittelbar verschoben wurden,
  bei bearbeiteten Notizen und nach einem Löschen, das Redmine zuvor
  abgelehnt hatte (dort galt bisher der neue Stand als gesehen, und das
  nächste Speichern löschte die fremde Änderung mit). attoWBS wartet auf
  laufende Änderungen im selben Baum, auch auf Beziehungen und
  Zeitbuchungen, die gerade entstehen, und prüft erst dann. Dauert das
  länger als zehn Sekunden, sagt die Karte es, statt „Unerwarteter Fehler“
  zu melden. Kommt zwischen Prüfung und Löschen eine Zeitbuchung dazu, wird
  das Löschen zurückgenommen. Eigene Terminverschiebungen über Vorgänger sind kein
  Konflikt mehr.
- **Löschkonflikte** nennen jedes Ticket, über das „Trotzdem löschen“
  entscheidet, auch solche, die eine sehr große Karte nicht lädt, und sagen,
  was inzwischen nicht mehr darunter hängt. Meist genügt eine Antwort.
  Unteraufgaben, die man nicht sehen darf, führen zu einer Absage ohne
  Nummer. Hineingezogene Tickets werden auch bei mehr als 50 Änderungen
  zuverlässig mitgelöscht.
- **Konflikt bleibt bestehen:** Wer ein strittiges Ticket zum Löschen
  vormerkte und wiederherstellte, überschrieb danach still den fremden Wert.
- **Speichern nach einem Verbindungsabbruch:** Jede Anfrage trägt eine
  Kennung, und der Server merkt sich 30 Tage, was daraus wurde. Fehlt die
  Antwort, holt die Karte sie ab, statt am Stand zu raten, und speichert mit
  dem Rest weiter. Kam die Anfrage nie an, sendet sie sie einmal neu; käme
  die erste doch noch an, führt der Server sie nicht mehr aus. Damit legt
  auch ein Speichern, das noch in der Warteschlange des Servers steht, nichts
  mehr doppelt an.
- **Neuladen mitten im Speichern:** Bisher galt der Entwurf danach als nie
  gesendet, und Wiederherstellen und Speichern legte neue Tickets doppelt an.
  Jetzt steht vor jeder Anfrage im Entwurf, was unterwegs ist, und beim
  Wiederherstellen sagt die Karte, was gespeichert wurde.
- **Mehrere Tabs:** Jeder Tab hat seinen eigenen Entwurf; Wiederherstellen
  übernimmt ihn. Bisher konnten zwei Tabs dieselben neuen Tickets anlegen,
  und ein unbeteiligter Tab räumte fremde Entwürfe weg. Ein übernommener Tab
  sendet nichts mehr, bis die Person entscheidet. Das gilt auch, wenn ein
  Tab gerade rechnet oder abstürzt. Nimmt der Browser keinen Entwurf mehr
  an, sagt es die Karte.
- **Abgebrochenes Speichern in sehr großen Karten:** Starb der Server mitten
  im Speichern und war das neue Ticket bis zum Nachsehen erledigt, legte die
  Karte es noch einmal an. Jetzt nennt Redmine ihr auch Tickets, die sie
  nicht lädt.
- **Redmine arbeitet noch:** Die Karte fragt von selbst weiter, höchstens
  zwei Minuten, zeigt das sofort und lässt sich jederzeit unterbrechen. Ein
  Entwurf, dessen Ausgang noch offen ist, lässt sich mit „Trotzdem
  weiterarbeiten“ zurückholen.
- **Meldungen** nach einer verlorenen Antwort nennen auch, was dasselbe
  Speichern davor schon gespeichert hatte. Zu Tickets, die nicht mehr in der
  Karte stehen, sagen sie je Ticket, was in Redmine gilt, statt nur
  „entfallen“.
- **Fehler nach dem Festschreiben:** Scheitert in Redmine etwas, wenn ein
  Ticket oder Kommentar schon gespeichert ist (etwa eine nicht erreichbare
  Warteschlange für E-Mails), hieß es bisher „abgelehnt“, und jedes weitere
  Speichern legte das Ticket noch einmal an. Jetzt gilt es als gespeichert;
  der Fehler steht im Protokoll des Servers. Umgekehrt heißt es nicht mehr
  „gespeichert“, wenn ein anderes Plugin beim Speichern einen Fehler der
  Datenbank verschluckt hat und Redmine deshalb alles zurücknahm.
- **Rahmen:** Eigene neue Rahmen erkennt die Karte an der vergebenen Nummer
  statt an Uhrzeiten; die doppelte Stunde am Ende der Sommerzeit spielt keine
  Rolle mehr. Ein Ticket, das jemand während des Speicherns aus der Karte
  verschiebt, gerät nicht mehr in den Rahmen, und ein Platz landet nicht mehr
  in der Zeile eines gleichzeitig umgehängten Knotens. Zwei, die dieselben
  Knoten zugleich anordnen, verklemmen sich nicht mehr.
- **Nach einem Update** bittet die Karte darum, die Seite neu zu laden. Tabs,
  die noch Version 1.1.2 zeigen, können das nicht: Lade sie nach dem
  Aktualisieren einmal selbst neu.
- **Hinweise über der Karte** nutzen auf schmalen Karten die verfügbare
  Breite und liegen nicht mehr unter Legende, Übersichtsfenster oder
  Änderungsliste. Dringendes steht oben, Schaltflächen bleiben erreichbar.
- **Gleichzeitiges Speichern:** Kommen sich zwei Änderungen in der Datenbank
  in die Quere, setzt attoWBS die eigene noch einmal an, statt sie
  abzulehnen.
- **Kommentare:** Fehlt auf einen Kommentar nur die Antwort, sagt die Karte,
  dass nicht feststeht, ob er gespeichert ist, statt zum erneuten Senden zu
  raten.
- **Kleinigkeiten:** Sind beim Heranholen zwei Wege gleich lang, rückt der
  Knoten auch bei Bruchteilen von Pixeln senkrecht.
- **Entwicklung:** Der Lint meldet eigene Namen, die einander verdecken. Die
  Verdrahtungsprüfung baut die Karte im Test wirklich auf, statt den
  Quelltext auszurechnen.

## 1.1.2 – 2026-12-22

Die Punkte, die nach 1.1.1 als gering eingestuft und zurückgestellt waren.
Keine Änderung an der Datenbank.

- **Anordnung speichern nach einem Verbindungsabbruch:** Was für Tickets
  und neue Rahmen schon galt, gilt jetzt für die ganze Anordnung – Plätze,
  Reihenfolge, Astfarben, Symbole, geänderte und entfernte Rahmen. Geht die
  Antwort verloren, hält sich die Karte nicht mehr für gespeichert: Sie
  sieht nach, was angekommen ist, und merkt sich den offenen Ausgang auch
  im Entwurf. Bisher zeigte die Karte nach „Rückgängig“ den alten Stand,
  Redmine führte den neuen, und „Speichern“ war aus. Jetzt geht, was ankam
  und zurückgenommen wurde, mit dem nächsten Speichern auf den Wert davor
  zurück. Eine angekommene Rahmen-Löschung wird erkannt (bisher: „1 Rahmen
  wurde nicht gespeichert“). Die Meldungen dazu sagen, was der Fall ist:
  „gespeichert“, wenn alles ankam; dass nachgesehen ist und der Rest zum
  Speichern dasteht; oder dass das Recht inzwischen entzogen wurde.
- **Löschen:** Ein Löschauftrag trägt jetzt immer den Stand, den die Person
  vor sich hatte – auch für ein Ticket, das unter ein gelöschtes gezogen
  wurde. Bisher konnte eine fremde Änderung, die während eines Speicherns in
  mehreren Portionen kam, unbemerkt mitgelöscht werden; bei hineingezogenen
  Tickets galt das auch nach verlorener Antwort oder aus einem Entwurf.
  Gemessen wird nicht mehr an der Uhr, sondern am Verlauf: Der Stand der
  Karte nennt eine Verlaufsmarke, und jeder Eintrag eines anderen seither –
  auch ein Kommentar oder eine Beziehung, auch in derselben Sekunde – ist ein
  Konflikt, ebenso ein anderes Projekt als das gesehene oder eine neue
  Unteraufgabe. Stammen alle Einträge seither von der Person selbst, wird
  gelöscht – bisher endete das Löschen nach einer eigenen, schon
  angekommenen Änderung (zweiter Tab, verlorene Antwort) als Konflikt mit
  dem eigenen Stand. Ein Umzug wird nicht mehr still zum Löschen, wenn
  jemand sein Ziel unter ein gelöschtes Ticket hängt. Ein Browser-Tab, der
  noch das Bündel der Vorversion geladen hat, löscht wie bisher nur bei
  unverändertem Stand.
- **Nachsehen, während Redmine noch arbeitet:** Bricht die Verbindung ab,
  während der Server noch speichert, konnte das Nachsehen einen halb
  geschriebenen Stand lesen und Unterwegs-Befindliches ein zweites Mal
  senden. Jetzt fragt die Karte ausdrücklich nach (`data?settle=1`); läuft
  ein Speichern derselben Person in diesem Projekt noch, übernimmt sie
  nichts, sendet nichts und sagt, dass Redmine noch arbeitet – auch beim
  Wiederherstellen eines Entwurfs und für die Anordnung.
- **Speichern in Portionen:** Geht die Antwort auf eine Portion verloren,
  gilt nur als „vielleicht angekommen“, was mit dieser Portion hinausging –
  nicht mehr auch die späteren, nie gesendeten (Folge waren falsche Hinweise
  und ein neues Ticket, das als angelegt galt). Ein Umzug wird jetzt auch
  zurückgehalten, wenn jemand das Ticket inzwischen in ein anderes Projekt
  verschoben hat (bisher zählte nur das Oberticket).
- **Ladegrenze:** Eine gespeicherte Änderung, die ihr Ticket erledigt und es
  damit aus einer sehr großen Karte nimmt, heißt nicht mehr „Die Änderungen
  … entfallen“, sondern: gespeichert, das Ticket steht nicht mehr in der
  Karte. Das sagt die Karte nur, wenn Redmine es belegt: Die Auskunft je
  Ticket nennt dafür auf Wunsch auch seinen Stand (`details?state=1`), und
  jedes gesendete Feld muss dort so stehen – auch beim Wiederherstellen
  eines Entwurfs, wo die Meldung jetzt den Betreff nennt.
- **Wiederherstellen:** Scheitert das Nachsehen dabei, behauptet der Hinweis
  nicht mehr, der Server sei nicht erreichbar.
- **Rahmen:** Ein gleich aussehender Rahmen einer anderen Person gilt nach
  einer verlorenen Antwort nicht mehr als der eigene – wer den eigenen
  inzwischen wieder entfernt hatte, hätte sonst den fremden gelöscht. Der
  Server nennt dazu je Rahmen, wer ihn zuletzt gespeichert hat und wann.
  Kein Rahmen wächst mehr über 500 Knoten: Was ihn darüber brächte, wird mit
  diesem Grund abgelehnt (bisher ließ sich ein solcher Rahmen danach nicht
  mehr ändern); ein Rahmen an der Grenze bleibt beschriftbar, färbbar und
  löschbar.
- **Server:** Plätze und Rahmen einer Anfrage werden gemeinsam gespeichert –
  ganz oder gar nicht. Scheitert das endgültig, sagt die Antwort das
  (bisher: Fehler 500, die Plätze waren aber schon gespeichert). Das
  Aufräumen verwaister Zeilen räumt je Anfrage höchstens 5.000 weg, den
  Rest beim nächsten Speichern (50.000 Zeilen kosteten bisher einmal rund
  eine Sekunde, jetzt zehnmal 0,1–0,2 s).
- **Export:** Jede Meldung zu einem Export nennt ihn – „PNG von 14:03:27
  (Ganze Karte, dreifach) – …“. Scheitern zwei Exporte zugleich, standen
  bisher zwei gleiche Sätze da.
- **Englische Oberfläche:** Ja/Nein-Felder zeigen „Yes“ und „No“ (bisher
  die internen Schlüssel).
- **Kleinigkeiten:** Wechselt von mehreren gewählten Tickets nur eines das
  Projekt, steht die Rückfrage in der Einzahl. Ein Knoten wird ohne freien
  Platz nicht mehr auf dem längeren Weg ins Bild geholt, wenn zwei Lagen
  sich nur um Bruchteile eines Pixels unterscheiden.
- **Entwicklung:** `npm run lint` (ESLint: freie und unbenutzte Namen) ist
  Teil von `npm test`; nichts davon gelangt ins Paket. Neue Unit-Tests für
  das Speichern-Modul und die Verdrahtung; ein Ruby-Test liest beide
  Sprachdateien mit dem echten Parser. `dev/test-ruby` reicht Filter mit
  „|“ richtig weiter.

## 1.1.1 – 2026-12-22

Die Punkte, die nach der Abschlussprüfung von 1.1.0 offen geblieben waren.
Keine Änderung an der Datenbank.

- **Speichern nach einem Verbindungsabbruch:** „Speichern“ stellt jetzt auch
  einen zurückgenommenen Umzug unter ein eben neu angelegtes Ticket zurück;
  weiteres Umhängen gilt nicht mehr als Konflikt mit dem eigenen Wert. Ein
  neues Ticket, das wieder entfernt wurde, aber schon in Redmine angelegt
  war, wird genannt, steht in der Karte und ist ausgewählt – gelöscht wird
  es nicht eigenmächtig. Nach „Entwurf wiederherstellen“ sieht die Karte auch
  für Beschreibung und benutzerdefinierte Felder nach und stellt
  Zurückgenommenes zurück; gelingt das nicht (keine Verbindung, Anmeldung
  abgelaufen), sagt sie es und bleibt ungespeichert. Rahmen: Der Entwurf wird
  auch angeboten, wenn nur ein Rahmen betroffen ist; ein wieder entfernter,
  doch angekommener Rahmen wird beim Speichern aus Redmine entfernt, ein
  behaltener entsteht nicht doppelt.
- **Speichern mit mehr als 50 Änderungen:** Ein solches Speichern geht in
  Portionen hinaus. Bisher galt ab der zweiten Portion der frisch
  übernommene Stand als Grundlage – was jemand anderes seit dem Laden an
  einem dieser Tickets geändert hatte, wurde ohne Hinweis überschrieben
  (oder das Ticket gelöscht). Jetzt gilt für jede Änderung der Stand, den
  man vor sich hatte: Der Konflikt erscheint wie in der ersten Portion, der
  Rest wird gespeichert. Dasselbe gilt, wenn die Karte vor dem Senden zu
  einem neuen Rahmen nachsieht.
- **Nachsehen, was angekommen ist:** Ist dabei die Anmeldung abgelaufen, sagt
  die Karte das (statt „Verbindung abgebrochen“). Bleibt offen, ob eine
  zurückgenommene Änderung angekommen ist – das Ticket steht nicht mehr in
  der Karte, oder Redmine gibt zu ihm keine Auskunft –, nennt die Karte das
  Ticket, statt „Alles stand schon in Redmine“ zu melden. Ein angekommener
  neuer Rahmen entsteht nicht doppelt, wenn eines seiner Tickets inzwischen
  nicht mehr geladen ist. Das Angebot „Entwurf wiederherstellen“ sagt dazu,
  wenn beim letzten Speichern die Antwort verloren ging.
- **Hinweise nach dem Speichern:** Entfällt ein Umzug, nennt der Hinweis
  Redmines Grund; sonst heißt es „Das Ziel steht nicht mehr in der Karte“.
  „Alles stand schon in Redmine“ erscheint nicht mehr neben einer
  Einschränkung. Ein angekommener Umzug, dessen früheres Oberticket es nicht
  mehr gibt, wird als nicht zurücknehmbar gemeldet. Gibt es das Projekt beim
  Speichern nicht mehr, sagt der Hinweis das (bisher stand dort ein interner
  Schlüssel).
- **Server:** Ein Deadlock beim Speichern von Anordnung oder Rahmen wird bis
  zu dreimal wiederholt (bisher einmal). Ebenso MariaDBs Fehler 1020 „Record
  has changed since last read“ (REPEATABLE READ mit
  `innodb_snapshot_isolation`, Vorgabe ab MariaDB 11.6): Ändern zwei Personen
  im selben Augenblick dieselbe Zeile, endete das dort bisher mit einem
  Fehler 500.
- **Server:** Das Aufräumen verwaister Zeilen hält das Speichern nicht mehr
  auf: Es wartet nicht auf fremde Sperren (bisher auf MySQL/MariaDB bis zu
  50 s) und sperrt nichts, solange es nichts aufzuräumen gibt (`SKIP LOCKED`:
  PostgreSQL, MySQL ab 8.0, MariaDB ab 10.6; ältere Fassungen löschen wie
  bisher). Die Suche danach bleibt auch bei sehr vielen Tickets schnell
  (`NOT EXISTS` statt `NOT IN`; PostgreSQL brauchte sonst ab rund 260.000
  Tickets zig Sekunden je Speichern).
- **Server:** Wer einen Rahmen ändert, sperrt zuerst dessen Zeile. Löscht
  ihn jemand im selben Augenblick, heißt es nicht mehr „gespeichert“ für
  einen Rahmen, den es nicht mehr gibt; und ein Rahmen, dessen letztes altes
  Mitglied gerade verschwindet, während er ein neues bekommt, wird nicht mehr
  weggeräumt.
- **Server:** Für die Grenze von 5.000 Rahmen-Mitgliedern je Anfrage zählen
  nur Rahmen, die gespeichert werden.
- **Anzeige:** Ein angesprungener Knoten landet auch in einer schmalen Fläche
  (offene Seitenleiste) nicht mehr unter dem Übersichtsfenster, wenn die
  Legende ihn zur Seite schiebt. In der Mehrfachauswahl steht „gilt für alle
  gewählten Tickets“ nicht mehr über dem Satz, dass es eines davon nicht
  mehr gibt.
- **Export:** Laufen mehrere PNG-Exporte zugleich, steht „Das Bild wird
  erzeugt …“, bis der letzte fertig ist. Verringerte Auflösung und Fehler
  werden je Export gemeldet; eine Fehlermeldung verschwindet nicht mehr, weil
  ein anderer Export gelingt.
  Antwortet der Abruf einer Schriftdatei nicht, geht der PNG-Export nach
  8 s mit der Schrift des Rechners weiter, statt mit jedem weiteren Export
  daran zu hängen.
- **PDF und Drucken:** Auf A4 und Letter hochkant füllt die Karte jetzt das
  Blatt. Bisher galt dort die Mindestbreite der Redmine-Seite (900 px,
  breiter als das Blatt), und Chromium wie Firefox verkleinerten die Karte
  auf etwa vier Fünftel (gemessen auf A4: 151 statt 189 mm breit). Nimmt der
  Drucker ein kleineres Blatt als gewählt oder kennt der Browser das
  Seitenformat nicht (Safari vor 18.2), passt die Karte trotzdem auf eine
  Seite. Geprüft ist das jetzt auch in Firefox mit einem echten PDF aus
  dessen eigenem Druckweg und in WebKit an der Druckansicht.
- **Kontextmenü:** Im Untermenü „Symbole“ verdeckt der Sperrgrund am unteren
  Fensterrand keine Zeile mehr; das Untermenü ist dafür von Anfang an so
  breit wie sein längster möglicher Grund. Wer ein langes Untermenü mit der
  Tastatur öffnet, sieht den markierten Wert auch in einem niedrigen Fenster.
- **Präsentation:** Endet sie von selbst, weil die Karte nicht mehr alles
  zeigt, was vorgeführt werden sollte, sagt ein Hinweis das; lief sie ohne
  Vollbild, passt die Karte danach wieder ins Fenster.
- **Technik:** Die Auswahllisten der Seitenleiste enthalten keinen losen Text
  „null“ mehr (im Browser unsichtbar). Die zweite, ungenutzte Zählung der
  Warnungen entfällt. Neue Tests führen Zeitzone des Servers, Tag und Warnung
  sowie die Gruppen der angemeldeten Person und den Filter „mir zugewiesen“
  zusammen.
- **Technik:** `frontend/src/main.js` (2.626 Zeilen) ist in Module mit
  ausdrücklich gereichten Abhängigkeiten zerlegt (`frontend/src/app/`, reine
  Rechnungen unter `frontend/src/model/`); `main.js` erzeugt und verdrahtet
  sie nur noch (517 Zeilen). Das Verhalten ist unverändert. Tests am
  Quelltext prüfen, dass jedes Modul genau bekommt, was es benutzt.
- **Entwicklung:** `ATTO_RC=1 dev/test-ruby mysql` fährt die Ruby-Tests auf
  MariaDB unter READ COMMITTED; `dev/seed` trägt die veröffentlichte Adresse
  als Hostnamen ein; `dev/prod-check` bricht mit einer Meldung ab, wenn
  Testdaten oder Hostname nicht stehen.

## 1.1.0 – 2026-12-22

Nacharbeit: die bei der Prüfung von 1.0.0 zurückgestellten Punkte.

- **Speichern und Konflikte – nichts geht still verloren:** Scheitert ein
  neues Oberticket, bleiben seine Unteraufgaben zurück und nennen den Grund.
  Gibt es das Ziel eines Umzugs in Redmine nicht mehr, sagt die Karte das.
  „Fremden Stand behalten“ ist gesperrt, solange sich der strittige Umzug
  nicht zurücknehmen lässt. Nach einem Verbindungsabbruch bleibt „Speichern“
  möglich, und der eigene angekommene Wert gilt nicht als fremder Konflikt.
  Ein eigener Kommentar verdeckt keine fremde Änderung mehr.
- **Anordnung und Rahmen:** Eine große Anordnung geht in Portionen an den
  Server. Ein Rahmen entsteht auch dann, wenn eines seiner Tickets nicht mehr
  existiert; gleichzeitiges Speichern zweier Personen endet nicht mehr mit
  einem Fehler. Ein Hauptast, an seine eigene Stelle zurückgelegt, ändert
  nichts mehr.
- **Seitenleiste:** Ein nicht mehr angebotener Wert eines Auswahlfelds bleibt
  mit seinem Namen stehen. Links in Beschreibung und Kommentaren führen in
  das Projekt des Tickets. Stunden nehmen Redmines Schreibweisen an („1h30“,
  „90m“). In einer Mehrfachauswahl mit verschwundenen Tickets gelten die
  Felder für die übrigen. Über den Feldern steht sichtbar, welche gesperrt
  sind und warum.
- **Filter, Summen, Ansichten:** Der Filter „ich“ trifft auch, was einer
  Gruppe der Person zugewiesen ist. Sucht der Filter erledigte Tickets,
  während sie ausgeblendet sind, sagt die Karte das und bietet „Erledigte
  zeigen“ an. „⚠ n“ am zugeklappten Ast zählt nur, was die Karte zeigt.
  Gruppenknoten haben einen Tooltip mit ihren Summen. „Lange unverändert“
  zählt in der Zeitzone der Person. Ein angesprungener Knoten liegt nicht
  mehr unter Legende oder Übersichtsfenster. Tab und Enter nennen den Grund,
  wenn sie gerade nichts anlegen dürfen.
- **Export und Präsentation:** „Zurück“ des Browsers beendet die Präsentation.
  Ein gescheiterter Druck hinterlässt keine Druckansicht. Während ein PNG
  entsteht, sagt die Karte das; bei verringerter Auflösung nennt sie die
  erreichte und die gewünschte – mit Verweis auf SVG und PDF bei sehr kleinen
  Bildern. Die Schaltflächen der Präsentationsleiste sind mit Tab erreichbar.
- **Zugänglichkeit:** Der Grund eines gesperrten Menüeintrags steht sichtbar
  am Fuß des Menüs. Die Beschriftung der Rahmen ist auf jeder Farbe gut
  lesbar (mindestens 4,5:1). Der Knoten, der eine Astfarbe trägt, nennt sie
  der Hilfstechnik. Das Symbol-Untermenü bleibt nach einem Häkchen offen.
- **Technik:** gemeinsames Gerüst der Dialoge; weitere Sicht-Logik als reine,
  einzeln getestete Funktionen; `dev/e2e-parallel` prüft drei Browser
  gleichzeitig, jeder gegen ein eigenes Redmine (ein Aufruf je Rechner).
  `dev/package` baut nichts, solange nicht alles eingecheckt ist;
  `dev/prod-check` hält fest, was nach der Deinstallation auf dem Server
  bleibt.

Aus der Abschlussprüfung der Nacharbeit (drei unabhängige Prüfer):

- **Speichern nach einem Verbindungsabbruch:** Solange nicht nachgesehen ist,
  gilt die Karte als ungespeichert – der Browser warnt beim Verlassen, der
  Entwurf bleibt und wird angeboten. Ein gespeicherter Umzug wird nicht mehr
  als „entfällt“ gemeldet. Entfallen Änderungen, weil ihr Ticket nicht mehr
  in der Karte steht, nennt die Karte die Tickets. Die Rücknahme eines schon
  angekommenen Umzugs weg von einem Oberticket außerhalb der Karte schreibt
  nichts Falsches mehr, sondern wird gemeldet. „Speichern“ zum Nachsehen sagt
  es, wenn danach nur Konflikte bleiben, und öffnet die Änderungsliste.
- **Hinweise und Seitenleiste:** Ein stehender Hinweis wird nicht mehr bei
  jeder Zeichnung neu aufgebaut (Fokus und Klick auf seine Schaltfläche gingen
  verloren). Scheitert ein Kommentar, während ein anderes Ticket gewählt ist,
  meldet es die Karte und führt zurück. Eine gelöschte Abfrage heißt „gibt es
  nicht mehr“. Über der Ladegrenze widersprechen sich die Hinweise zum Filter
  „erledigt“ nicht mehr. Stunden wie in Redmines Formular („1:75“, „5.“).
- **Tastatur:** Tab und Enter nennen den Grund auch auf einem Gruppenknoten,
  bei mehreren gewählten Tickets und während des Speicherns; der Hinweis
  nennt den Weg aus der Karte (Esc, dann Tab). Wer in der Karte nirgends
  anlegen darf, behält Tab. In der Präsentation bleibt der Fokus nicht mehr
  auf einer gesperrten Schaltfläche der Leiste hängen.
- **Kontextmenü:** Der Fuß mit dem Sperrgrund verschiebt das Menü nicht mehr
  unter dem Zeiger und ändert seine Breite nicht.
- **Server:** Die Grenze für Rahmen-Mitglieder je Anfrage kostet nur den
  Rahmen, der nicht mehr hineinpasst; Löschungen gehen immer. Auf
  MySQL/MariaDB macht ein Deadlock beim Aufräumen aus einem gelungenen
  Speichern keinen Fehler mehr, und ein Deadlock beim Speichern wird einmal
  wiederholt.
- **Export:** Die Prozentzahl im Hinweis zur verringerten Auflösung stimmt
  (115 % statt 114 %); die Zeichenfläche wird auch nach einem Fehler
  freigegeben.

Keine Änderung an der Datenbank; ein Update von 1.0.0 braucht nur die neuen
Dateien und einen Neustart.

## 1.0.0 – 2026-12-22

Erste Fassung.

- **Mindmap** der Ticket-Hierarchie eines Projekts samt Unterprojekten für
  Redmine 7.0, mit automatischer Anordnung auf beide Seiten der Mitte.
- **Bearbeiten in der Karte:** Tickets anlegen, umbenennen, löschen und
  umhängen – per Drag & Drop oder per Tastatur (Ausschneiden und Einfügen),
  auch in ein anderes Projekt der Karte. Rechte und Workflows von Redmine
  gelten unverändert.
- **Sammeln, dann speichern:** Änderungsliste, Rückgängig und Wiederholen,
  Entwurf im Browser; Konflikte mit fremden Änderungen je Ticket und Feld.
- **Gespeicherte Anordnung:** frei platzierte Knoten, Reihenfolge und Seite
  gehören zum Ticket und sind für alle gleich; eigenes Recht „Anordnung
  speichern“.
- **Steuern:** Einfärben nach sechs Feldern, Legende mit Zuweisen per Ziehen,
  Kontextmenü, Mehrfachauswahl, Seitenleiste mit Details, Verlauf und
  Kommentar.
- **Überblick:** Summen je Ast, Warnhinweise, Suche, Filter mit gespeicherten
  Abfragen, Fokus auf einen Ast, Übersichtsfenster, Ansicht nach Version,
  Person, Status, Tracker oder Priorität.
- **Gestalten:** Astfarben, Symbole, beschriftete Rahmen.
- **Export und Präsentation:** PNG, SVG, PDF über den Druckdialog;
  Präsentation im Vollbild.
- Oberfläche in Deutsch und Englisch; PostgreSQL und MySQL/MariaDB.
- Ausgelegt auf flüssige Bedienung bis etwa 500 Tickets je Karte, bedienbar
  bis zur Ladegrenze von 2.000 (Messwerte: `docs/geschwindigkeit.md`).
