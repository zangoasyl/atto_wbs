# attoWBS

Redmine-Plugin: zeigt die Ticket-Hierarchie eines Projekts samt Unterprojekten
als Mindmap. Tickets lassen sich in der Karte anlegen, bearbeiten, zuweisen
und per Drag & Drop umhängen; die grafische Anordnung wird gespeichert und
ist für alle dieselbe.

- Bedienungsanleitung: [docs/bedienung.md](docs/bedienung.md)
- Herunterladen: [Releases](https://github.com/zangoasyl/atto_wbs/releases)
- English: [README.md](README.md)
- Oberfläche in Deutsch und Englisch

## Was es kann

- **Mindmap** aus Projekten, Unterprojekten und Tickets mit automatischer
  Anordnung; Knoten lassen sich zusätzlich frei platzieren, in eine
  Reihenfolge bringen und auf die linke oder rechte Seite legen. Die
  Anordnung gehört zum Ticket und wird gemeinsam gespeichert.
- **Bearbeiten in der Karte:** Tickets anlegen, umbenennen, löschen und
  umhängen (Drag & Drop oder Ausschneiden/Einfügen per Tastatur), auch in ein
  anderes Projekt der Karte.
- **Sammeln, dann speichern:** Änderungen stehen in einer Liste und werden
  gemeinsam geschrieben; Konflikte mit fremden Änderungen werden je Ticket
  und Feld gezeigt.
- **Steuern:** Einfärben nach Status, Tracker, Priorität, Zuständigen,
  Version oder Fortschritt; Legende mit Zuweisen per Ziehen; Kontextmenü;
  Mehrfachauswahl; Seitenleiste mit Details, Verlauf und Kommentar.
- **Überblick:** Summen je Ast (gebucht, geschätzt, Fortschritt, Zeitraum),
  Warnhinweise (überfällig, blockiert, ohne Zuständige, ohne Schätzung, lange
  unverändert), Suche, Filter (auch gespeicherte Abfragen), Fokus auf einen
  Ast, Übersichtsfenster, Ansicht nach Version, Person, Status, Tracker oder
  Priorität.
- **Gestalten:** Astfarben, Symbole, beschriftete Rahmen.
- **Export und Präsentation:** PNG, SVG, PDF über den Druckdialog;
  Präsentation im Vollbild, Ast für Ast.

## Voraussetzungen

- Redmine 7.0 oder neuer
- PostgreSQL oder MySQL/MariaDB. Auf MySQL/MariaDB sollte die Datenbank
  `utf8mb4` verwenden, sonst lassen sich Emoji in Rahmen-Beschriftungen nicht
  speichern (das gilt für Redmine insgesamt).
  Empfohlen sind MySQL ab 8.0 und MariaDB ab 10.6: Ältere Fassungen
  funktionieren, nur kann dort das Aufräumen nach dem Speichern auf die
  Sperren anderer warten. attoWBS läuft mit der Isolationsstufe READ
  COMMITTED, die Redmine für MySQL verlangt, ebenso wie mit der Vorgabe der
  Datenbank (REPEATABLE READ). Die Anordnung speichert es immer unter READ
  COMMITTED; `binlog_format=STATEMENT` geht damit nicht (die Vorgaben ROW und
  MIXED gehen).
  Was aus einem Speichern wurde, merkt sich der Server 30 Tage in der Tabelle
  `atto_wbs_saves`. Bleibt die Antwort aus, fragt die Karte danach. Ein
  Speichern, das noch nicht begonnen hat, wird dabei ungültig; eines, das als
  abgebrochen gilt, ändert ab da nichts mehr. Ob es noch läuft, sagt eine
  Sperre der Datenbank-Sitzung (PostgreSQL: Advisory Lock, MySQL/MariaDB:
  `GET_LOCK`). Wo es sie nicht gibt – nicht angemeldete Personen, ein anderer
  Galera-Knoten, `advisory_locks: false` –, gilt es bis zu 5 Minuten nach
  seinem letzten Lebenszeichen als laufend. Hinter einem Verteiler, der
  Sitzungen teilt (PgBouncer im Transaktionsmodus), muss in
  `config/database.yml` `advisory_locks: false` stehen, wie Rails es dort
  ohnehin verlangt.
- Aktuelle Version von Chrome, Edge, Firefox oder Safari. Die Browser-Tests
  laufen in Chromium, Firefox und WebKit; mit echtem Safari ist attoWBS noch
  nicht geprüft.

Auf dem Server ist weder Node noch ein Build-Schritt nötig.

## Installation

1. `atto_wbs-<version>.zip` von den
   [Releases](https://github.com/zangoasyl/atto_wbs/releases) laden und im
   Verzeichnis `plugins` der Redmine-Installation entpacken. Der Ordner muss
   `atto_wbs` heißen. Oder stattdessen mit Git:

   ```
   cd plugins
   git clone -b v1.1.4 https://github.com/zangoasyl/atto_wbs.git
   ```

2. `bundle exec rake redmine:plugins:migrate RAILS_ENV=production`
3. Redmine neu starten. (Skript und Stylesheet des Plugins übersetzt Redmine
   beim Start selbst.)
4. Im Projekt unter Einstellungen › Module „attoWBS“ einschalten und den
   Rollen unter Administration › Rollen und Rechte die Rechte geben:
   - **attoWBS ansehen** – die Karte öffnen
   - **Anordnung speichern** – Plätze, Reihenfolge, Astfarben, Symbole und
     Rahmen speichern

Unterprojekte erscheinen in der Karte, wenn dort die Ticketverfolgung aktiv
ist; attoWBS muss dort nicht eigens eingeschaltet sein.

## Aktualisieren

Den Ordner `plugins/atto_wbs` durch die neue Fassung ersetzen (mit Git: dort
`git fetch --tags && git checkout v<version>`),
`bundle exec rake redmine:plugins:migrate RAILS_ENV=production` ausführen und
danach Redmine neu starten. Der Schritt mit `migrate` ist auch dann richtig,
wenn sich an der Datenbank nichts geändert hat. Version 1.1.3 bringt eine
neue Tabelle mit.

Wer die Karte beim Aktualisieren offen hat, wird gebeten, die Seite neu zu
laden; ungespeicherte Änderungen bleiben als Entwurf erhalten. Karten aus
Version 1.1.2 oder früher erfahren das beim Speichern: Der Server nimmt von
ihnen nichts mehr an.

## Deinstallieren

1. `bundle exec rake redmine:plugins:migrate NAME=atto_wbs VERSION=0 RAILS_ENV=production`
   – entfernt die Tabellen `atto_wbs_nodes`, `atto_wbs_frames` und
   `atto_wbs_frame_nodes` (die gespeicherte Anordnung), `atto_wbs_saves`
   (der Verbleib der letzten Speichervorgänge) und die Einträge des
   Plugins in `schema_migrations`. Tickets bleiben unberührt.
2. Den Ordner `plugins/atto_wbs` löschen und Redmine neu starten.

Auf dem Server bleibt danach – wie bei Plugins üblich – nur, was Redmine
selbst über das Plugin führt: die Einstellungen des Plugins (Tabelle
`settings`), die Aktivierung des Moduls in den Projekten und als Vorgabe für
neue Projekte (`enabled_modules`, `settings`), die beiden Rechte in den
Rollen (`roles`) und Redmines übersetzte Kopien von Skript und Stylesheet im
Ordner `public/assets/plugin_assets/atto_wbs`. Das stört nicht und gilt
wieder, wenn attoWBS erneut installiert wird; die gespeicherte Anordnung
beginnt dann leer. Wer es nicht behalten will, schaltet vor dem
Deinstallieren das Modul in den Projekten und in der Vorgabe ab, nimmt die
Rechte aus den Rollen und löscht danach den Ordner mit den Kopien; nur die
Einstellungen des Plugins bleiben auch dann stehen.

## Einstellungen

Administration › Plugins › attoWBS › Konfigurieren:

- **Ladegrenze** (Vorgabe 2.000 Tickets je Karte): Hat eine Karte mehr
  Tickets, lädt sie nur die offenen und sagt das in einem Hinweis.
- **Warnhinweise:** jede Regel einzeln abschaltbar; ab wie vielen Tagen ein
  offenes Ticket als „lange unverändert“ gilt.

## Gut zu wissen

- Für Tickets gelten Redmines eigene Rechte und Workflows; der Server prüft
  jede Änderung unabhängig von der Karte. Verlaufseinträge und
  Benachrichtigungen entstehen wie bei einer Änderung im Ticket selbst.
- Tickets, auf denen Zeit gebucht ist, löscht attoWBS nicht.
- Die Anordnung eines Knotens ist in jeder Karte dieselbe, in der er
  erscheint (Projekt und Oberprojekt).
- Mit dem Finger lässt sich die Karte verschieben und zoomen; zum Bearbeiten
  braucht es Maus oder Tastatur.
- Geschwindigkeit: siehe [docs/geschwindigkeit.md](docs/geschwindigkeit.md).

## Entwicklung

Voraussetzung: Docker und Node (nur für Tests und zum Bündeln der Skripte).
Die Skripte unter `dev/`, die Tests und die Quellen der Karte gehören zum
Quellstand; das Paket für die Auslieferung enthält sie nicht.

| Befehl | Wirkung |
|---|---|
| `dev/up` | Redmine 7.0.4 mit dem Plugin starten: http://127.0.0.1:3777 |
| `dev/seed` | Testdaten anlegen (`dev/seed 500` bzw. `2000` für große Projekte) |
| `dev/test-ruby` | Ruby-Tests auf PostgreSQL (`dev/test-ruby mysql` auf MariaDB, mit `ATTO_RC=1` unter READ COMMITTED) |
| `npm test` | JavaScript-Tests, Lint und die Prüfung, dass das eingecheckte Bündel aktuell ist |
| `npm run lint` | nur der Lint (ESLint): vertippte, freie und unbenutzte Namen in Quelltext, Tests und Skripten |
| `npm run build` | Skripte zu `assets/javascripts/atto_wbs.js` bündeln |
| `npm run e2e` | Browser-Tests gegen das laufende Redmine |
| `ATTO_WBS_BROWSERS=firefox npm run e2e` | dieselben Tests in Firefox (`npx playwright install firefox`) |
| `dev/e2e-webkit` | dieselben Tests in WebKit, im Playwright-Image (braucht keine Systempakete) |
| `dev/e2e-parallel` | dieselben Tests in allen drei Browsern gleichzeitig, jeder gegen ein eigenes Wegwerf-Redmine; getestet wird der eingecheckte Stand (`dev/e2e-parallel firefox webkit` für eine Auswahl). Auf einem Rechner läuft immer nur ein Aufruf; ein zweiter wird mit Rückgabewert 3 abgewiesen |
| `ATTO_WBS_PERF=1 npx playwright test -c e2e/playwright.config.js e2e/perf.spec.js` | Geschwindigkeit messen (nach `dev/seed 500` und `dev/seed 2000`) |
| `dev/package` | Paket für die Auslieferung aus dem eingecheckten Stand bauen (`pkg/atto_wbs-<version>.zip`); bricht ab, solange etwas nicht eingecheckt ist |
| `dev/prod-check` | Paket in ein frisches Redmine (Produktionsmodus, Unterpfad) installieren, prüfen, deinstallieren und erneut installieren (`pg` oder `mysql`); hält dabei fest, was nach der Deinstallation auf dem Server bleibt |
| `dev/rails console` | Rails-Konsole im Container |
| `dev/down` | System anhalten |

Anmeldung im Entwicklungssystem: `admin` / `attowbs-dev`, ebenso `alice`
(Manager), `bob` (Entwickler), `carol` (Berichterstatter), `dave` (Leser).

Die Quellen der Karte liegen als ES-Module unter `frontend/src`; ausgeliefert
wird das eingecheckte Bündel `assets/javascripts/atto_wbs.js`. `main.js`
erzeugt die Bausteine und verdrahtet die Module:

| Ordner | Inhalt |
|---|---|
| `app/` | was die Karte tut – Zeichnen, Auswahl, Ziehen und Ablegen, Tasten, Seitenleiste, Speichern, Export, Präsentation; `controller.js` hält Daten und ungespeicherte Änderungen |
| `model/` | reine Rechnungen ohne Oberfläche: Baum, Auflage der Änderungen, Filter, Warnungen, Summen, Rahmen |
| `layout/` | Anordnung der Knoten |
| `view/` | die Zeichnung (SVG), Ausschnitt, Einfärben |
| `ui/` | Bedienelemente: Werkzeugleiste, Menüs, Dialoge, Seitenleiste, Hinweise |
| `export/` | SVG, PNG, PDF und Druck |
| `state/` | Verlauf (Rückgängig), Entwurf, gemerkte Ansicht |

## Lizenz

GPL-2.0-or-later, siehe `LICENSE`. Keine fremden Laufzeit-Bibliotheken.
