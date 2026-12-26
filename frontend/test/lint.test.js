// Der Lint (eslint.config.js): Er meldet, was den Tests am Quelltext nicht auffällt – einen vertippten oder
// freien Namen, Unbenutztes –, kennt je Ordner die richtigen Namen der Umgebung und läuft mit „npm test“.
// Dass der Quelltext selbst ohne Treffer ist, prüft „npm run lint“; hier geht es darum, dass er etwas fände.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: root });
// Was der Lint zu diesem Quelltext meldete, läge er unter diesem Pfad: ['regel: name', …]
async function hits(code, file) {
  const [result] = await eslint.lintText(code, { filePath: `${root}${file}` });
  return result.messages.map((message) => `${message.ruleId}: ${message.message.match(/'([^']+)'/)?.[1] ?? message.message}`).sort();
}

// Je geprüftem Ort eine Datei, die es dort geben könnte.
const BROWSER = ['frontend/src/app/probe.js', 'frontend/src/probe.js'];
const NODE = ['frontend/test/probe.test.js', 'frontend/probe.mjs', 'dev/probe.mjs', 'eslint.config.js'];
const BOTH = ['e2e/probe.spec.js']; // Node; was page.evaluate(…) bekommt, läuft im Browser
// Namen, die es im Browser (window.name, window.event, window.toolbar …) oder in Node (module, require …) von
// sich aus gibt – und die der Quelltext als eigene führt: als Parameter, als gereichten Baustein, als Variable.
const TAKEN_IN_BROWSER = ['viewport', 'toolbar', 'name', 'status', 'event', 'parent', 'top', 'frames', 'open', 'close', 'closed',
  'history', 'origin', 'confirm', 'length', 'find', 'model', 'onclick', 'when'];
const TAKEN_IN_NODE = ['module', 'require', 'exports', 'global', '__dirname', '__filename'];

test('Der Lint meldet einen vertippten Namen und Unbenutztes – an jedem geprüften Ort', async () => {
  const code = "import { thing } from './thing.js';\nconst count = 1;\nexport const out = cuont + 1;\n";
  for (const file of [...BROWSER, ...NODE, ...BOTH]) {
    assert.deepEqual(await hits(code, file), ['no-undef: cuont', 'no-unused-vars: count', 'no-unused-vars: thing'], file);
  }
});

test('Je Ort gelten die Namen seiner Umgebung: im Browser kein process, in Node kein document', async () => {
  const browser = 'export const lang = document.documentElement.lang;\n';
  const node = 'export const dir = process.cwd();\n';
  for (const file of BROWSER) {
    assert.deepEqual(await hits(browser, file), [], file);
    assert.deepEqual(await hits(node, file), ['no-undef: process'], file);
  }
  for (const file of NODE) {
    assert.deepEqual(await hits(node, file), [], file);
    assert.deepEqual(await hits(browser, file), ['no-undef: document'], file);
  }
  for (const file of BOTH) {
    assert.deepEqual(await hits(browser, file), [], file);
    assert.deepEqual(await hits(node, file), [], file);
  }
});

// Der Fall, um den es geht: Ein Baustein benutzt toolbar, bekommt es aber nicht (mehr) gereicht. Im Browser
// griffe er dann still auf window.toolbar – und kein Test am Quelltext merkte es. Deshalb gilt je Ort nur eine
// ausdrückliche Liste der Namen der Umgebung, nicht alles, was ein Browser kennt.
test('Ein vergessener eigener Name fällt auch auf, wenn die Umgebung einen gleichnamigen hat: viewport, toolbar, name, status, event …', async () => {
  const using = (names) => `export const probe = () => [${names.join(', ')}];\n`;
  const undefinedAll = (names) => names.map((name) => `no-undef: ${name}`).sort();
  for (const file of [...BROWSER, ...BOTH]) {
    assert.deepEqual(await hits(using(TAKEN_IN_BROWSER), file), undefinedAll(TAKEN_IN_BROWSER), file);
  }
  for (const file of [...NODE, ...BOTH]) {
    assert.deepEqual(await hits(using(TAKEN_IN_NODE), file), undefinedAll(TAKEN_IN_NODE), file);
  }
  // Wie im Quelltext: Die Fabrik bekommt toolbar nicht mehr gereicht, benutzt es aber noch.
  const factory = 'export function createFind({ state, notice }) {\n  return { clear: () => { toolbar.find.clear(); notice.hide(state.findText); } };\n}\n';
  assert.deepEqual(await hits(factory, BROWSER[0]), ['no-undef: toolbar']);
  const handler = 'export const bind = (node, run) => node.addEventListener(\'click\', () => { event.preventDefault(); run(name, status); });\n';
  assert.deepEqual(await hits(handler, BROWSER[0]), ['no-undef: event', 'no-undef: name', 'no-undef: status']);
});

// Die Kehrseite: Ein Name, der freigegeben ist, darf kein eigener sein – sonst entstünde dieselbe Lücke neu,
// sobald seine Erklärung einmal fehlt. Das gilt auch für die Namen der Sprache (Map, escape …).
test('Ein freigegebener Name der Umgebung oder der Sprache darf kein eigener Name sein – in keiner Form der Erklärung', async () => {
  const own = 'atto/no-own-global';
  const forms = [
    ['export const draw = (document) => document.title;\n', 'document'],
    ['export function draw({ window, node }) { return [window, node]; }\n', 'window'],
    ['const performance = 1;\nexport const out = performance;\n', 'performance'],
    ['export function setTimeout(run) { return run(); }\n', 'setTimeout'],
    ['import { URL } from \'./url.js\';\nexport const out = new URL(\'x:\');\n', 'URL'],
    ['export const run = (fn) => { try { fn(); } catch (console) { return console; } return null; };\n', 'console'],
    ['export const sizes = (list) => { for (const document of list) document.size += 1; };\n', 'document'],
    ['export const escape = (text) => text;\n', 'escape'],
    ['export const count = (Map) => Map.size;\n', 'Map'],
  ];
  for (const [source, name] of forms) assert.deepEqual(await hits(source, BROWSER[0]), [`${own}: ${name}`], source);
  // je Ort seine Liste: process ist in Node freigegeben, im Browser ein eigener Name wie jeder andere
  const code = 'export const run = (process) => process.steps;\n';
  for (const file of BROWSER) assert.deepEqual(await hits(code, file), [], file);
  for (const file of [...NODE, ...BOTH]) assert.deepEqual(await hits(code, file), [`${own}: process`], file);
  // und eigene Namen, die niemand sonst vergibt, bleiben frei – auch mehrfach nebeneinander, auch verschachtelt
  const fine = 'export const run = (toolbar, { name, event }) => { const status = [toolbar, name, event]; return (top) => [status, top]; };\nexport const next = (name, top) => [name, top];\n';
  for (const file of [...BROWSER, ...NODE, ...BOTH]) assert.deepEqual(await hits(fine, file), [], file);
});

// Dieselbe Lücke unter eigenen Namen: Verdeckt ein innerer Name einen äußeren und fehlt seine Erklärung einmal,
// gilt still der äußere. Deshalb heißt innen nichts wie weiter außen – auch nicht wie etwas, das erst später erklärt ist.
test('Ein eigener Name, der einen anderen eigenen verdeckt, fällt auf – an jedem Ort und in jeder Form der Erklärung', async () => {
  const forms = [
    // wie einst ensureDetails in controller.js: Die Wahl der Aufrufer hieß wie der Verlauf der Karte
    ['const history = [];\nexport const all = () => history;\nexport const ensure = (keys, { history = false } = {}) => [keys, history];\n', 'history'],
    // wie einst in e2e/frames.spec.js: Ein Eintrag der Liste hieß wie die Funktion, die die Rahmen der Seite sucht
    ['const frames = (list) => list.length;\nexport const empty = (sent) => sent.filter((frames) => !frames);\nexport const count = frames;\n', 'frames'],
    ['export const run = (list) => { for (const item of list) { const list = item.below; item.count = list.length; } };\n', 'list'],
    ['export const run = (list) => { const first = () => { const seen = list[0]; return seen; }; const seen = first(); return seen; };\n', 'seen'],
    ['import { read } from \'./read.js\';\nexport const run = () => { function read() { return 1; } return read(); };\nexport const other = read;\n', 'read'],
    ['export const run = (error, go) => { try { go(); } catch (error) { return error; } return error; };\n', 'error'],
  ];
  for (const file of [...BROWSER, ...NODE, ...BOTH]) {
    for (const [code, name] of forms) assert.deepEqual(await hits(code, file), [`no-shadow: ${name}`], `${file}: ${code}`);
  }
});

test('Die beiden bekannten Reste sind geschlossen: Ein vergessener Name in ensureDetails und in e2e/frames.spec.js fällt nicht mehr still auf einen äußeren zurück', async () => {
  for (const [file, declared, forgotten, name] of [
    ['frontend/src/app/controller.js', 'ensureDetails(keys, { history: withHistory = false } = {})', 'ensureDetails(keys)', 'withHistory'],
    ['e2e/frames.spec.js', 'sent.filter((sentFrames) => sentFrames && ', 'sent.filter(() => sentFrames && ', 'sentFrames'],
  ]) {
    const code = readFileSync(`${root}${file}`, 'utf8');
    assert.equal(code.split(declared).length, 2, `${file}: „${declared}“ steht nicht genau einmal da`);
    assert.deepEqual([...new Set(await hits(code.replace(declared, forgotten), file))], [`no-undef: ${name}`], file);
  }
});

// Eine Ausnahme im Quelltext (eslint-disable …) nähme die Prüfung still zurück. Ganz abschalten lassen sich
// Ausnahmen nicht: Für andere Regeln gibt es begründete (no-control-regex). Deshalb hier: Auch ohne jede Ausnahme bleibt es dabei.
test('Kein verdeckter Name steckt hinter einer Ausnahme im Quelltext', async () => {
  const strict = new ESLint({ cwd: root, overrideConfig: { linterOptions: { noInlineConfig: true } }, ruleFilter: ({ ruleId }) => ruleId === 'no-shadow' });
  const shadowed = (linted) => linted.flatMap(({ filePath, messages }) => messages.filter((message) => message.ruleId === 'no-shadow')
    .map((message) => `${filePath.replace(root, '')}:${message.line} ${message.message}`));
  const code = 'const frames = 1;\nexport const out = [frames, (frames) => frames];\n';
  for (const hidden of [`/* eslint-disable */\n${code}`, `/* eslint-disable no-shadow */\n${code}`, `/* eslint no-shadow: off */\n${code}`]) {
    assert.deepEqual(await hits(hidden, BROWSER[0]), [], hidden); // still, wenn niemand nachsieht
    assert.equal(shadowed(await strict.lintText(hidden, { filePath: `${root}${BROWSER[0]}` })).length, 1, hidden);
  }
  const { scripts } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
  const places = scripts.lint.replace(/^eslint --max-warnings 0 /, '').split(/\s+/).map((part) => part.replace(/"/g, ''));
  const results = await strict.lintFiles(places);
  assert.ok(results.length > 100, `nur ${results.length} Dateien geprüft`);
  assert.deepEqual(shadowed(results), []);
});

test('Nicht als unbenutzt gilt: ein Parameter vor einem benutzten, der Fehler eines catch, was eine Zerlegung nur aus dem Rest heraushält', async () => {
  const code = [
    'export const second = (first, other) => other;',
    'export function safe(run) { try { return run(); } catch (error) { return null; } }',
    'export function without({ dropped, ...rest }) { return rest; }',
    'export const keep = (thing) => { const { gone, ...kept } = thing; return kept; };',
  ].join('\n');
  assert.deepEqual(await hits(`${code}\n`, BROWSER[0]), []);
  // Ein Parameter nach dem letzten benutzten fällt auf.
  assert.deepEqual(await hits('export const first = (one, unused) => one;\n', BROWSER[0]), ['no-unused-vars: unused']);
});

test('Eine Ausnahme im Quelltext, die nichts mehr unterdrückt, fällt auf', async () => {
  const code = '// eslint-disable-next-line no-undef\nexport const fine = 1;\n';
  assert.equal((await hits(code, BROWSER[0])).length, 1);
});

test('Das erzeugte Bündel prüft der Lint nicht', async () => {
  assert.equal(await eslint.isPathIgnored(`${root}assets/javascripts/atto_wbs.js`), true);
  assert.equal(await eslint.isPathIgnored(`${root}frontend/src/main.js`), false);
});

test('„npm run lint“ prüft Quelltext, Tests, Browser-Tests und Skripte ohne Nachsicht, und „npm test“ fährt ihn mit', () => {
  const { scripts } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
  for (const place of ['frontend/src', 'frontend/test', 'e2e', 'frontend/*.mjs']) {
    assert.ok(scripts.lint.split(/\s+/).map((part) => part.replace(/"/g, '')).includes(place), `${place} fehlt in „npm run lint“`);
  }
  assert.match(scripts.lint, /^eslint\b.*--max-warnings[= ]0\b/);
  assert.match(scripts.test, /(^|&& )npm run lint( &&|$)/);
});
