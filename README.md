# attoWBS

Redmine plugin: shows the issue hierarchy of a project and its subprojects as
a mind map. Issues can be created, edited, assigned and re-parented by drag
and drop right in the map; the graphical arrangement is saved and shared.

![The map with legend, warnings, details sidebar and overview window](docs/images/map.png)

- Download: [Releases](https://github.com/zangoasyl/atto_wbs/releases)
- User guide: [docs/user-guide.md](docs/user-guide.md)
- Changes: [CHANGELOG.md](CHANGELOG.md)
- Deutsch: [README.de.md](README.de.md), [Bedienungsanleitung](docs/bedienung.md)

The user interface is available in English and German.

## Features

- Mind map of projects, subprojects and issues with automatic layout; nodes
  can also be placed freely, reordered and moved to the left or right side.
  The arrangement belongs to the issue and is the same for everyone.
- Create, rename, delete and re-parent issues (drag and drop, or cut and
  paste with the keyboard), including moves into another project of the map.
- Changes are collected and saved together; conflicts with other people's
  edits are shown per issue and field.
- Colouring by status, tracker, priority, assignee, version or progress;
  legend with drag-to-assign; context menu; multi-selection; detail sidebar
  with comments.
- Roll-ups (spent and estimated hours, progress, date range) per branch;
  warnings (overdue, blocked, unassigned, unestimated, stale).
- Search, filters (including saved Redmine queries), focus on a branch,
  overview window, grouping by version, assignee, status, tracker or priority.
- Branch colours, icons and labelled frames.
- Export as PNG, SVG or PDF (print dialog); presentation mode.

## Requirements

- Redmine 7.0 or later
- PostgreSQL or MySQL/MariaDB (with MySQL use `utf8mb4` if emoji are to be
  used in frame labels – the same applies to Redmine itself)
  MySQL 8.0 or later and MariaDB 10.6 or later are recommended: older
  versions work, but the clean-up after saving may wait for other sessions'
  locks there. attoWBS runs with the READ COMMITTED isolation level that
  Redmine requires for MySQL as well as with the database default
  (REPEATABLE READ). The arrangement is always saved under READ COMMITTED;
  this rules out `binlog_format=STATEMENT` (the defaults ROW and MIXED work).
  The server remembers for 30 days in the table `atto_wbs_saves` what became
  of a save. If the answer does not arrive, the map asks for it. A save that
  has not started yet becomes void then; one that counts as aborted changes
  nothing from that point on. Whether it is still running is told by a lock of
  the database session (PostgreSQL: advisory lock, MySQL/MariaDB:
  `GET_LOCK`). Where there is none – people who are not logged in, another
  Galera node, `advisory_locks: false` – it counts as running for up to 5
  minutes after its last sign of life. Behind a pooler that shares sessions
  (PgBouncer in transaction mode), `config/database.yml` must set
  `advisory_locks: false`, as Rails requires there anyway.
- A current version of Chrome, Edge, Firefox or Safari. The automated browser
  tests run in Chromium, Firefox and WebKit; Safari itself has not been tested
  yet – reports are welcome.

No Node.js and no build step are needed on the server.

## Installation

1. Download `atto_wbs-<version>.zip` from the
   [releases](https://github.com/zangoasyl/atto_wbs/releases) and unpack it
   into the `plugins` directory of Redmine. The folder must be named
   `atto_wbs`. Or use Git instead:

   ```
   cd plugins
   git clone -b v1.1.4 https://github.com/zangoasyl/atto_wbs.git
   ```

2. `bundle exec rake redmine:plugins:migrate RAILS_ENV=production`
3. Restart Redmine. (Redmine compiles the plugin's script and stylesheet
   itself when it starts.)
4. Enable the module “attoWBS” in the project (Settings › Modules) and grant
   the permissions under Administration › Roles and permissions:
   - **View attoWBS** – open the map
   - **Save arrangement** – save positions, order, branch colours, icons and
     frames

## Updating

Replace the folder `plugins/atto_wbs` with the new version (with Git:
`git fetch --tags && git checkout v<version>` in that folder), run
`bundle exec rake redmine:plugins:migrate RAILS_ENV=production` and then
restart Redmine. Running `migrate` is right even if the database has not
changed. Version 1.1.3 adds a table.

Anyone who has the map open during the update is asked to reload the page;
unsaved changes are kept as a draft. Maps opened with version 1.1.2 or earlier
are told so when saving: the server no longer accepts anything from them.

## Uninstalling

1. `bundle exec rake redmine:plugins:migrate NAME=atto_wbs VERSION=0 RAILS_ENV=production`
   (removes the tables `atto_wbs_nodes`, `atto_wbs_frames`,
   `atto_wbs_frame_nodes` and `atto_wbs_saves` and the plugin's entries in
   `schema_migrations`;
   issues are not touched)
2. Remove the folder `plugins/atto_wbs` and restart Redmine.

As usual for plugins, the server then keeps only what Redmine itself holds
about the plugin: the plugin settings (table `settings`), the module
activation per project and as default for new projects (`enabled_modules`,
`settings`), the two permissions in the roles (`roles`) and Redmine's
compiled copies of script and stylesheet in
`public/assets/plugin_assets/atto_wbs`. This does no harm and applies again
if attoWBS is installed anew; the saved arrangement then starts empty. To
drop it, disable the module in the projects and in the default before
uninstalling, remove the permissions from the roles and delete the folder
with the copies afterwards; only the plugin settings stay even then.

## Settings

Administration › Plugins › attoWBS › Configure:

- **Load limit** (default 2,000 issues per map): above it only open issues
  are loaded, and the map says so.
- **Warnings**: each rule can be switched off; the number of days after which
  an open issue counts as stale.

## Good to know

- Redmine's own permissions and workflows apply to issues; the server checks
  every change independently of the map. Journal entries and notifications are
  created as if the issue itself had been edited.
- attoWBS does not delete issues with logged time.
- The map can be panned and zoomed by touch; editing needs a mouse or keyboard.
- Performance measurements: [docs/geschwindigkeit.md](docs/geschwindigkeit.md)
  (German).

## Reporting problems

Please open an [issue](https://github.com/zangoasyl/atto_wbs/issues) and name
the versions of Redmine, attoWBS, the database and the browser. English and
German are both fine.

## Development

Docker and Node.js are needed for tests and for bundling the script only. The
sources of the map are ES modules in `frontend/src`; the bundle
`assets/javascripts/atto_wbs.js` is checked in. Code comments are in German.

| Command | Effect |
|---|---|
| `dev/up` / `dev/down` | Start / stop Redmine with the plugin: http://127.0.0.1:3777 |
| `dev/seed` | Create test data (`dev/seed 500` or `2000` for large projects); sign in as `admin` / `attowbs-dev` |
| `dev/test-ruby` | Ruby tests on PostgreSQL (`dev/test-ruby mysql` for MariaDB) |
| `npm test` | JavaScript tests, lint, and a check that the bundle is up to date |
| `npm run build` | Build the bundle |
| `npm run e2e` | Browser tests against the running Redmine |
| `dev/e2e-parallel` | The same tests in all three browsers at once |
| `dev/package` | Build the release package (`pkg/atto_wbs-<version>.zip`) |
| `dev/prod-check` | Install, check and uninstall the package in a fresh Redmine (production mode) |

The [German README](README.de.md) describes them in more detail.

## Licence

GPL-2.0-or-later, see [LICENSE](LICENSE). No third-party runtime libraries.
