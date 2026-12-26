// Was ein Modul unter app/ schon beim Erzeugen erreicht – geprüft am laufenden Code: creating.js baut die Karte auf
// einer Attrappe von Dokument und Fenster wirklich auf, in der Reihenfolge von main.js, und schreibt mit. Wie die
// Module verdrahtet sind (wer was gereicht bekommt), prüft wiring.test.js am Quelltext.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { bundleMap, bundleProbe, createdBy, unrunIn } from './creating.js';
import { standard } from './fixtures.js';
import { tellPresets } from './syntax.js';

const src = new URL('../src/', import.meta.url);
const main = readFileSync(new URL('main.js', src), 'utf8');

// --- Die Karte selbst ---

const container = { dataUrl: '/data', userId: '7', projectKey: 'alpha', projectsUrl: '/projects', issuesUrl: '/issues' };
const answers = () => standard();
const words = (text) => ({ document }) => {
  const node = document.createElement('script');
  node.setAttribute('id', 'atto-wbs-i18n');
  node.textContent = text;
  document.body.append(node);
};
const remembered = (state) => ({ 'attoWbs:7:alpha': JSON.stringify(state) });
// Je Zweig, der beim Erzeugen vorkommt, ein Lauf, in dem er drankommt. Bleibt einer übrig, nennt ihn der Test unten:
// Dann fehlt hier ein Lauf.
const PAGES = {
  'zum ersten Mal, die Daten sind noch unterwegs': { container },
  'zum ersten Mal, bis die Karte steht': { container, answers },
  'mit gemerkter Sicht': { container, answers, storage: remembered({ collapsed: ['i10'], detailsOpen: false, legendOpen: false, minimapOpen: false, showClosed: true, groupBy: 'status_id', density: 'detailed' }) },
  'mit einem Ast in der Adresse, auf schmaler Fläche': { container, answers, hash: '#focus=i11', size: { width: 400, height: 300 } },
  'mit einem unbrauchbaren Ast in der Adresse': { container, answers, hash: '#focus=??' },
  'mit Übersetzungen, ohne Sprache der Seite': { container, answers, lang: '', change: words('{"loading":"Lädt"}') },
  'mit unlesbaren Übersetzungen, ohne Speicher im Browser': { container, answers, change: (page) => {
    words('{')(page);
    Object.defineProperty(page.window, 'localStorage', { get() { throw new Error('gesperrt'); } });
  } },
  'in einem Browser, in dem Tabs miteinander reden können': { container, answers, change: ({ window }) => {
    window.BroadcastChannel = class {};
  } },
  'im Vollbild': { container, answers, change: ({ document, area }) => { document.fullscreenElement = area; } },
  'bevor das Dokument fertig ist': { container, change: ({ document }) => { document.readyState = 'loading'; } },
};
const map = await bundleMap();
const runs = {};
for (const [name, page] of Object.entries(PAGES)) runs[name] = await createdBy(map, page);

// Was beim Erzeugen gelesen oder gerufen wird, und warum es dort nicht schadet. Jeder Eintrag ist eine Entscheidung: Ein
// neuer Fund braucht einen Eintrag mit Begründung oder eine andere Lösung, und ein Eintrag, den es nicht mehr braucht, muss weg.
const HARMLESS = {
  'stage.js: fitHeight: state.presenting': 'bindStage setzt beim Erzeugen einmal die Höhe der Karte. fitHeight fragt dafür nur, ob '
    + 'gerade präsentiert wird, und hält nichts fest: Jeder spätere Aufruf (resize, Beginn und Ende der Präsentation) liest neu.',
};
// Ohne Sprache der Seite richtet sich das Datum nach dem Browser: locale ist dann mit Absicht leer.
const withoutLanguage = (entry) => /^[a-z]+\.js: locale ist leer$/.test(entry);

for (const [name, { created, found, failed }] of Object.entries(runs)) {
  test(`Die Karte entsteht ${name} – kein Modul liest oder ruft dabei, was main.js erst später füllt`, () => {
    assert.equal(failed, null, `Der Aufbau scheitert: ${failed?.stack ?? failed}\n(Kennt die Attrappe etwas nicht, das es im Browser gibt? Dann gehört es in dom.js.)`);
    if (PAGES[name].answers) assert.ok(created.includes('controller.js: createController'), 'Die Karte lädt nicht');
    assert.deepEqual(found.filter((entry) => !(entry in HARMLESS) && !(PAGES[name].lang === '' && withoutLanguage(entry))), []);
  });
}

test('Jede Ausnahme wird gebraucht und ist begründet', () => {
  const found = new Set(Object.values(runs).flatMap((run) => run.found));
  for (const [entry, reason] of Object.entries(HARMLESS)) {
    assert.ok(found.has(entry), `${entry}: kommt nicht mehr vor`);
    assert.ok(reason.length >= 40, `${entry}: Begründung fehlt`);
  }
});

// Damit steht auch fest, dass nichts durchrutscht: Alles, was beim Erzeugen laufen kann, lief in einem der Läufe.
test('Beim Erzeugen bleibt kein Zweig, kein Rückruf und kein Vorgabewert übrig, der in keinem der Läufe drankam', () => {
  assert.deepEqual(unrunIn(Object.values(runs)), [], 'Dafür fehlt oben (PAGES) ein Lauf');
});

test('Erzeugt wird jedes Modul, das main.js einführt, genau einmal und in der Reihenfolge, in der main.js es nennt', () => {
  const { created } = runs['zum ersten Mal, bis die Karte steht'];
  const calls = [...main.matchAll(/(?<!function )\b((?:create|bind)[A-Z]\w*)\(\{/g)].map((match) => match[1]);
  const factories = readdirSync(new URL('app/', src)).filter((file) => main.includes(` from './app/${file}'`) && file !== 'live.js').map((file) => {
    const [, factory] = readFileSync(new URL(`app/${file}`, src), 'utf8').match(/^export (?:async )?function ((?:create|bind)[A-Z]\w*)\(/m) ?? [];
    return `${file}: ${factory}`;
  });
  assert.ok(factories.length > 15, `nur ${factories.length} Module gefunden`);
  const wired = created.filter((entry) => factories.includes(entry));
  assert.deepEqual([...wired].sort(), factories.sort());
  assert.deepEqual(wired.map((entry) => entry.split(': ')[1]), calls.filter((name) => wired.some((entry) => entry.endsWith(`: ${name}`))));
});

// --- Gegenproben an den echten Modulen ---

// Fügt eine Zeile als erste Anweisung in diese Fabrik ein.
const inside = (factory, line) => (text) => {
  const from = text.indexOf(`export function ${factory}(`);
  let at = text.indexOf('(', from);
  for (let depth = 0; ; at += 1) {
    if ('({'.includes(text[at])) depth += 1;
    if (')}'.includes(text[at])) depth -= 1;
    if (depth === 0) break;
  }
  const body = text.indexOf('{', at) + 1;
  return `${text.slice(0, body)}\n${line}\n${text.slice(body)}`;
};
const swap = (from, to) => (text) => {
  assert.equal(text.split(from).length, 2, `„${from}“ steht nicht genau einmal da`);
  return text.replace(from, to);
};
const createdWith = async (changed, page = PAGES['zum ersten Mal, bis die Karte steht']) => createdBy(await bundleMap(changed), page);
const newIn = ({ found }) => found.filter((entry) => !(entry in HARMLESS));

test('Gegenprobe: Jede Form, in der ein echtes Modul beim Erzeugen zu früh liest, fällt auf', async () => {
  const run = await createdWith({
    'app/persist.js': inside('createPersist', 'let early; early = () => state.controller; early();'),
    'app/focus.js': inside('createFocus', 'const early = () => () => state.editor; early()();'),
    'app/layout.js': inside('createLayout', 'class Early { now = state.mapView; } new Early();'),
    'app/values.js': inside('createValues', 'const early = { refresh() { return state.lastScale; } }; early.refresh();'),
    'app/editing.js': inside('createEditing', 'function early() { return state.groupBy; } early.call(null); early.apply(null, []);'),
    'app/viewoptions.js': inside('createViewOptions', 'Array.from([1], () => state.menu);'),
    'app/export.js': inside('createExport', 'const early = (options) => options.done(); early({ done: () => state.lastLegend });'),
    'app/present.js': inside('createPresent', 'const early = state.lastLayout;'),
    'app/render.js': inside('createRender', 'const early = () => fitMap(); early();'),
  });
  assert.deepEqual(newIn(run), [
    'persist.js: early: state.controller',
    'focus.js: (…): state.editor',
    'layout.js: Early: state.mapView',
    'values.js: refresh: state.lastScale',
    'editing.js: early: state.groupBy',
    // fitMap gehört bindStage: Was es liest, steht mit im Fund
    'render.js: early → fitMap()',
    'render.js: early → fitMap: state.lastBounds',
    'viewoptions.js: from → (…): state.menu',
    'export.js: early → done: state.lastLegend',
    'present.js: state.lastLayout',
  ]);
});

test('Gegenprobe: Was ein echtes Modul beim Erzeugen nur schreibt, erst nach einem await liest oder unter gleichem Namen anderswo erklärt, fällt nicht auf', async () => {
  const run = await createdWith({
    'app/viewoptions.js': inside('createViewOptions', 'const reset = () => { state.highlight = null; }; reset();'),
    'app/focus.js': inside('createFocus', '(async () => { await null; return state.editor; })();'),
    'app/export.js': inside('createExport', 'const setup = () => { const done = () => 1; done(); }; const late = () => { const done = () => state.menu; return done; }; setup();'),
  });
  assert.equal(run.failed, null);
  assert.deepEqual(newIn(run), []);
});

test('Gegenprobe: Was erst später entsteht und fertig gereicht wird, lässt den Aufbau scheitern', async () => {
  const { failed } = await createdWith({ 'main.js': swap('locale, render: () => render(), persist,', 'locale, render, persist,') });
  assert.match(String(failed), /Cannot access 'render' before initialization/);
  // … und wer einen spät gebundenen Befehl schon beim Erzeugen ruft, ebenso
  const early = await createdWith({ 'app/stage.js': inside('bindStage', 'fitStep();') });
  assert.match(String(early.failed), /Cannot access 'fitStep' before initialization/);
  assert.deepEqual(newIn(early), ['stage.js: fitStep()', 'main.js: () => fitStep()']);
});

test('Gegenprobe: Eine Variable von main.js, die beim Reichen noch leer ist, fällt auf', async () => {
  const run = await createdWith({ 'main.js': swap('view, viewId, viewport, safeStorage,', 'view: mapView, viewId, viewport, safeStorage,') });
  assert.ok(newIn(run).includes('persist.js: view ist leer'), newIn(run).join('\n'));
});

test('Gegenprobe: Ruft ein Baustein der Oberfläche schon beim Aufbau einen Rückruf von main.js, fällt es auf', async () => {
  const run = await createdWith({ 'main.js': swap('  toolbar.setShowClosed(showClosed);', '  viewport.set({ zoom: 1, panX: 0, panY: 0 });\n  toolbar.setShowClosed(showClosed);') });
  assert.ok(newIn(run).some((entry) => entry.startsWith('main.js: ({ zoom }) => {')), newIn(run).join('\n'));
});

test('Gegenprobe: Ein Zweig, der in keinem Lauf drankommt, wird genannt – auch der einer Kurzform, der Rückruf einer leeren Liste und ein Vorgabewert', async () => {
  const run = await createdWith({
    'app/stage.js': inside('bindStage', 'if (container.dataset.never) fitStep();\ncontainer.never?.(state.mapView);'),
    'app/persist.js': inside('createPersist', '[].forEach(() => state.controller);\nconst early = (a = state.controller) => a; early(1);'),
  });
  assert.deepEqual(newIn(run), []);
  const known = new Set(unrunIn([runs['zum ersten Mal, bis die Karte steht']]));
  assert.deepEqual(unrunIn([run]).filter((entry) => !known.has(entry)), [
    'stage.js: fitStep();', 'stage.js: : _a.call(container, state.mapView)', 'persist.js: forEach ohne Eintrag', 'persist.js: Vorgabe a = state.controller',
  ]);
});

// Module, die nicht main.js, sondern ein anderes Modul unter app/ erzeugt, laufen ohne weiteres Zutun mit.
test('Gegenprobe: Auch die Steuerung und ein neues Modul, das sie erzeugt, werden geprüft', async () => {
  const run = await createdWith({
    'app/controller.js': (text) => `import { createExtra } from './extra.js';\n${inside('createController', 'let later = null; createExtra({ get later() { return later; }, tell: () => 1 }); onChange(\'early\');')(text)}`,
    'app/extra.js': () => 'export function createExtra({ later, tell }) {\n  tell();\n  return { later };\n}\n',
  });
  assert.equal(run.failed, null);
  assert.ok(run.created.includes('extra.js: createExtra'));
  assert.deepEqual(newIn(run), ['extra.js: later', 'extra.js: tell()', 'controller.js: onChange()']);
});

// --- Proben: eine kleine Fabrik, je Form eine ---

const probe = async (body) => createdBy(await bundleProbe(body));

test('Gelesen ist beim Erzeugen, was der Lauf erreicht – offen, über eigene Funktionen und in jeder anderen Form des Aufrufs', async () => {
  for (const [body, ...expected] of [
    ['const now = state.x;', 'state.x'],
    ['toolbar.set({ on: () => state.y, now: state.x });', 'state.x'],
    ['state.x += 1;', 'state.x'], // liest, bevor es schreibt
    ['f();\nfunction f() { return state.x; }', 'f: state.x'],
    ['const a = () => b();\nconst b = () => { c(); };\nfunction c() { if (state.x) toolbar.set(state.y); }\na();', 'a → b → c: state.x', 'a → b → c: state.y'],
    ['function f(a = state.x) { return a; }\nf();', 'f: state.x'],
    ['function f(n) { if (n) f(n - 1); else toolbar.set(state.x); }\nf(1);', 'f → f: state.x'],
    ['list.forEach((item) => toolbar.set(item, state.x));', 'forEach → (…): state.x'],
    ['const twice = (fn) => { fn(); fn(); };\ntwice(() => toolbar.set(state.x));', 'twice → (…): state.x'],
    // was die Regel am Quelltext übersah
    ['let read;\nread = () => state.x;\nread();', 'read: state.x'], // erst zugewiesen, dann gerufen
    ['function f() { return () => state.x; }\nf()();', '(…): state.x'], // gerufen wird, was eine Funktion zurückgibt
    ['function Thing() { this.x = state.x; }\nconst thing = new Thing();', 'Thing: state.x'],
    ['class Thing { x = state.x; }\nconst thing = new Thing();', 'Thing: state.x'],
    ['const api = { refresh() { toolbar.set(state.x); } };\napi.refresh();', 'refresh: state.x'], // Methode eines eigenen Objekts
    ['const api = { get now() { return state.x; } };\ntoolbar.set(api.now);', 'now: state.x'],
    ['function read() { return state.x; }\nread.call(null);', 'read: state.x'],
    ['function read() { return state.x; }\nread.apply(null, []);', 'read: state.x'],
    ['function read() { return state.x; }\nread.bind(null)();', 'read: state.x'],
    ['function tag() { return state.x; }\nconst text = tag`a`;', 'tag: state.x'],
    ['const all = Array.from(list, (item) => state.x + item);', 'from → (…): state.x'], // eine fremde Funktion, die sofort ruft
    ['const text = \'a\'.replaceAll(\'a\', () => state.x);', 'replaceAll → (…): state.x'],
    ['const setup = (options) => options.done();\nsetup({ done: () => state.x });', 'setup → done: state.x'], // Funktion in einem gereichten Objekt
    ['const setup = ({ done }) => done();\nsetup({ done: () => state.x });', 'setup → done: state.x'], // … und in einer Zerlegung
    // ein gereichter Befehl
    ['const setup = () => render();\nsetup();', 'setup → render()'],
    ['const draw = render;\n[draw].forEach((fn) => fn());', 'forEach → (…) → render()'],
  ]) {
    const { found, failed } = await probe(body);
    assert.equal(failed, null, body);
    assert.deepEqual(found, expected.map((entry) => `probe.js: ${entry}`), body);
  }
});

test('Nicht gelesen ist, was erst später läuft, was nur geschrieben wird und was bloß gleich heißt', async () => {
  for (const body of [
    'const f = () => state.x;\ntoolbar.on(\'x\', f);',
    'toolbar.bind({ move: () => state.x, zoom() { return render(); } });',
    'function f() { return () => state.x; }\nconst later = f();',
    'const twice = (fn) => { fn(); };\nconst later = () => twice(() => state.x);',
    'const on = (run) => { toolbar.later = () => run(); };\non(render);',
    'function read() { return state.x; }\nlist.forEach(() => 1);\nconst run = (read) => read();\nrun(() => 1);',
    // wo die Regel am Quelltext zu streng war
    'function setup() { const done = () => toolbar.set(1); done(); }\nfunction later() { const done = () => state.x; return done; }\nsetup();',
    'async function load() { await list; toolbar.set(state.x); }\nload();',
    'function reset() { state.x = null; }\nreset();',
  ]) {
    const { found, failed } = await probe(body);
    assert.equal(failed, null, body);
    assert.deepEqual(found, [], body);
  }
});

test('Ungelaufen ist, was in keinem Lauf drankam und etwas lesen oder rufen könnte', async () => {
  for (const [body, ...expected] of [
    ['if (toolbar.never) { render(); }', '{ render(); }'],
    ['const a = toolbar.never ? state.x : 1;', '? state.x'],
    ['const a = toolbar.never && state.x;', '&& state.x'],
    ['const a = toolbar.size ?? state.x;', ': state.x'],
    ['toolbar.never?.(state.x);', ': _a.call(toolbar, state.x)'],
    ['let a = 1;\na ||= state.x;', '|| (a = state.x)'],
    ['if (toolbar.size) return {};\nrender();', 'render();'],
    ['for (const item of []) render(item);', 'render(item);'],
    ['try { list.at(0); } catch { render(); }', 'catch { render(); }'],
    ['switch (toolbar.size) { case 1: render(); break; default: }', 'case 1: render(); break;'],
    ['const f = (a = state.x) => a;\nf(1);', 'Vorgabe a = state.x'],
    ['const { size: a = render() } = toolbar;', 'Vorgabe a = render()'],
    ['[].map(() => state.x);\nnew Map().forEach(() => state.x);\nArray.from([], () => state.x);', 'map ohne Eintrag', 'forEach ohne Eintrag', 'Array.from ohne Eintrag'],
    ['[2].sort(() => state.x);\n\'a\'.replace(/b/, () => state.x);', 'sort ohne Eintrag', 'replace ohne Eintrag'],
    // nichts davon kann etwas erreichen – oder es läuft ohnehin erst später
    ['if (toolbar.never) return null;\nconst a = toolbar.never ? 1 : list;\nconst later = () => (a ? render() : state.x);\nconst f = (b = 1, c = () => state.x) => [b, c];\nf(1, 2);'],
  ]) assert.deepEqual(unrunIn([await probe(body)]), expected.map((entry) => `probe.js: ${entry}`), body);
});

test('Jeder Vorgabewert, der etwas liest oder ruft, meldet sich – auch einer in einem anderen', () => {
  const told = ['z = f()'];
  assert.equal(tellPresets('const f = (a = g((b = h()) => b), { c = 1, d = s.x } = {}) => a;', told),
    'const f = (a = (preset(1), g((b = (preset(2), h())) => b)), { c = 1, d = (preset(3), s.x) } = {}) => a;');
  assert.deepEqual(told, ['z = f()', 'a = g((b = h()) => b)', 'b = h()', 'd = s.x']);
});
