// Das Paket für die Auslieferung (dev/package): was der Server braucht, und nichts aus der Entwicklung.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('../../', import.meta.url));
// Die Dateien, die das Paket aus dem eingecheckten Stand enthielte.
const list = () => execFileSync(`${root}dev/package`, ['--list'], { cwd: root, encoding: 'utf8' }).trim().split('\n');

test('Das Paket enthält, was der Server braucht, und die Anleitungen', () => {
  const files = new Set(list());
  for (const must of [
    'init.rb', 'LICENSE', 'README.md', 'README.de.md', 'docs/bedienung.md', 'docs/user-guide.md',
    'app/controllers/atto_wbs_controller.rb', 'app/views/atto_wbs/show.html.erb', 'app/views/settings/_atto_wbs_settings.html.erb',
    'assets/javascripts/atto_wbs.js', 'assets/stylesheets/atto_wbs.css',
    'config/routes.rb', 'config/locales/de.yml', 'config/locales/en.yml',
    'db/migrate/001_create_atto_wbs_nodes.rb', 'db/migrate/002_add_decor_and_frames.rb',
    'lib/atto_wbs.rb', 'lib/atto_wbs/tree_builder.rb',
  ]) assert.ok(files.has(`atto_wbs/${must}`), `${must} fehlt im Paket`);
});

for (const guide of ['bedienung.md', 'user-guide.md']) test(`Jedes Bild, das ${guide} zeigt, liegt im Paket`, () => {
  const files = new Set(list());
  const shown = [...readFileSync(`${root}docs/${guide}`, 'utf8').matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((match) => match[1]);
  assert.ok(shown.length >= 3, 'die Anleitung zeigt Bilder');
  for (const image of shown) assert.ok(files.has(`atto_wbs/docs/${image}`), `${image} fehlt im Paket`);
});

test('Im Paket liegt alles im Ordner atto_wbs und nichts aus der Entwicklung', () => {
  const stray = list().filter((file) => !file.startsWith('atto_wbs/')
    || /^atto_wbs\/(dev|e2e|frontend|test|node_modules|pkg|\.superpowers|docs\/superpowers)(\/|$)/.test(file)
    || /(^|\/)(package(-lock)?\.json|eslint\.config\.js|\.gitignore|\.gitattributes)$/.test(file));
  assert.deepEqual(stray, []);
});
