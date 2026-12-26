// Die Verdrahtung in main.js: Jedes Modul unter app/ bekommt genau das gereicht, was es nennt und benutzt, und
// main.js nimmt von ihm nur, was es zurückgibt. Den gemeinsamen Zustand erreicht ein Modul nur als state.X; kein
// Name bleibt frei. Ein vergessener oder vertippter Name fiele sonst erst auf, wenn der Zweig, der ihn braucht,
// einmal durchlaufen wird. Geprüft wird der Quelltext, nicht der Lauf – ohne Kommentare und ohne den Inhalt von
// Zeichenketten. Was beim Erzeugen zu früh gelesen oder gerufen wird und ob alles Gereichte dann schon da ist,
// zeigt der Lauf: creating.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { codeOf, declaredIn, exportedBy, standsAlone, stateNames, writtenIn } from './source.js';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const read = (file) => codeOf(readFileSync(path.join(src, file), 'utf8'));
const main = read('main.js');
const mainText = readFileSync(path.join(src, 'main.js'), 'utf8'); // mit dem Inhalt der Zeichenketten: die Namen in live([…])

// Der Text zwischen der geschweiften Klammer an der Stelle „open“ und ihrem Gegenstück.
function braced(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '{') depth += 1;
    else if (text[at] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, at);
    }
  }
  throw new Error('Klammer ohne Gegenstück');
}

// Die Einträge eines Objekts (oder eines zerlegten Parameters) auf der obersten Ebene, als Text.
function entriesOf(body) {
  const entries = [];
  let depth = 0;
  let part = '';
  for (const char of `${body},`) {
    if ('({['.includes(char)) depth += 1;
    if (')}]'.includes(char)) depth -= 1;
    if (char === ',' && depth === 0) {
      if (/^[A-Za-z_$]/.test(part.trim())) entries.push(part.trim());
      part = '';
    } else part += char;
  }
  return entries;
}

// Ihre Schlüssel.
const keysOf = (body) => entriesOf(body).map((entry) => entry.match(/^[A-Za-z_$][\w$]*/)[0]);

const names = (list) => [...(list ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1]);

const files = readdirSync(path.join(src, 'app')).filter((file) => file.endsWith('.js')).sort();
// Was main.js davon einführt. Alles andere unter app/ führt ein Modul dort ein (Festwerte, Teile der Steuerung).
const introduced = files.filter((file) => mainText.includes(` from './app/${file}'`));
// Ohne den gemeinsamen Zustand kommen davon aus: die Steuerung und die lebenden Zugriffe selbst.
const STATELESS = ['controller.js', 'live.js'];

// Die Fabriken, die einen Zustand annehmen:
//   { factory, file, text: die ganze Datei, body: alles ab dem Rumpf der Fabrik, deps, used, written,
//     returned: was die Fabrik zurückgibt }
const modules = introduced.flatMap((file) => {
  const text = read(`app/${file}`);
  const head = text.match(/export function (\w+)\(\{/);
  if (!head) return [];
  const params = braced(text, head.index + head[0].length - 1);
  if (!keysOf(params).includes('state')) return [];
  const body = text.slice(head.index + head[0].length + params.length);
  return [{
    factory: head[1],
    file,
    text,
    body,
    deps: keysOf(params),
    used: stateNames(body),
    written: writtenIn(body),
    // die letzte Anweisung der Fabrik: return { … };
    returned: keysOf(text.match(/\n {2}return \{([^}]*)\};\n\}\s*$/)?.[1] ?? ''),
  }];
});

// Wo main.js eine Fabrik ruft und was es aus ihrem Ergebnis nimmt: const { a, b } = fabrik({ … })
const wired = new Map(modules.map(({ factory }) => {
  const taken = main.match(new RegExp(`const \\{([^}]*)\\} = ${factory}\\(\\{`));
  return [factory, { at: main.indexOf(`${factory}({`), taken: keysOf(taken?.[1] ?? '') }];
}));

// Die Zellen des gemeinsamen Zustands: die Schlüssel von createLive({ … }) in main.js.
const cells = keysOf(braced(main, main.indexOf('createLive({') + 'createLive('.length));

// Namen, die ein Modul nur benutzen darf, wenn es sie gereicht bekommt, einführt oder selbst erklärt: was in
// main.js gilt (dort stand der Quelltext der Module einmal), was irgendein Modul annimmt oder zurückgibt und
// was irgendeine Datei herausgibt. Ein Name, den niemand kennt (ein Tippfehler), fällt hier nicht auf.
const walk = (dir) => readdirSync(path.join(src, dir), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? walk(`${dir}${entry.name}/`) : entry.name.endsWith('.js') ? [`${dir}${entry.name}`] : []));
const known = new Set([
  ...declaredIn(main),
  ...modules.flatMap(({ deps, returned }) => [...deps, ...returned]),
  ...walk('').flatMap((file) => exportedBy(read(file))),
]);
// Was davon in einer Datei für sich steht, ohne dort erklärt zu sein.
const freeIn = (text) => {
  const declared = declaredIn(text);
  return [...known].filter((name) => !declared.has(name) && standsAlone(text, name)).sort();
};

test('Der Quelltext wird ohne Kommentare und ohne den Inhalt von Zeichenketten und Mustern gelesen; ${…} bleibt', () => {
  const code = codeOf([
    "a = 'state.x'; b = \"state.y\"; // state.z",
    '/* state.v */ c = `text state.w ${state.inner + `${state.nested}`} state.u`;',
    'd = /state\\.r[/]/g.test(e); f = g / h / state.divided;',
  ].join('\n'));
  assert.deepEqual(stateNames(code), ['inner', 'nested', 'divided']);
  assert.equal(code.length, codeOf(code).length);
});

test('Schreiben in den Zustand wird in jeder Form erkannt', () => {
  const forms = [
    'state.a = 1', 'state.a += 1', 'state.a -= 1', 'state.a *= 2', 'state.a /= 2', 'state.a %= 2', 'state.a **= 2',
    'state.a <<= 1', 'state.a >>= 1', 'state.a >>>= 1', 'state.a &= 1', 'state.a |= 1', 'state.a ^= 1',
    'state.a &&= b', 'state.a ||= b', 'state.a ??= b', 'state.a++', 'state.a--', '++state.a', '--state.a', 'delete state.a',
    '[state.a] = list', '[b, state.a] = list', '[b, ...state.a] = list', '[state.a = 1] = list',
    '({ key: state.a } = thing)', '({ b, ...state.a } = thing)', '[{ key: [b, state.a] }] = list',
    'for (state.a of list) run()', 'for (state.a in thing) run()', 'for ([b, state.a] of list) run()',
  ];
  for (const form of forms) assert.deepEqual(writtenIn(form), ['a'], form);
});

test('Lesen gilt nicht als Schreiben', () => {
  const forms = [
    'b = state.a', 'state.a == 1', 'state.a === b', 'state.a != b', 'state.a !== b', 'state.a <= 1', 'state.a >= 1',
    'b = state.a + +c', 'b = c++ + state.a', 'b = c - -state.a', 'b = state.a || c', 'b = state.a ?? c', 'b = state.a && c',
    'b = state.a ? 1 : 2', 'b = [state.a]', 'b = [state.a, 1].length', 'run({ key: state.a })', 'b = { key: [state.a] }',
    'const [b = state.a] = list', 'const { b = state.a } = thing', '[b = state.a] = list', '({ key: b = state.a } = thing)',
    'if ([state.a].includes(b)) run()', 'for (const b of state.a) run()', 'state.a.size = 1', 'state.a[0] = 1', 'other.state.a = 1',
  ];
  for (const form of forms) assert.deepEqual(writtenIn(form), [], form);
});

test('Ein Name steht für sich, wenn er weder Eigenschaft noch Schlüssel ist', () => {
  for (const form of ['run(name)', 'b = c ? name : d', '[...name]', '{ name }', 'b = { key: name }', 'name.size']) {
    assert.equal(standsAlone(form, 'name'), true, form);
  }
  for (const form of ['b.name', 'b?.name', 'b = { name: 1 }', 'run({ c,\n  name: 1 })', 'rename()', 'names']) {
    assert.equal(standsAlone(form, 'name'), false, form);
  }
});

test('Erklärt ist, was eingeführt, als Variable, Funktion oder Parameter genannt oder zerlegt wird', () => {
  const code = [
    "import { a, b as c } from './x.js';", "import d from './y.js';",
    'const e = 1;', 'let f;', 'const { g, key: h, ...i } = thing;', 'const [j, k = 2] = list;',
    'function l(m, { n, o = 3 }, ...p) {}', 'const q = (r, s) => r;', 'const u = v => v;', 'const w = async ({ x }) => x;',
    'try { run(); } catch (y) { run(y); }', 'for (const [z, aa] of list) run();',
  ].join('\n');
  assert.deepEqual([...declaredIn(code)].sort(),
    ['a', 'aa', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 'u', 'v', 'w', 'x', 'y', 'z']);
  assert.deepEqual(exportedBy('export function a() {}\nexport const b = 1;\nexport async function c() {}\nexport { d, e as f };'),
    ['a', 'b', 'c', 'd', 'f']);
});

test('Der gemeinsame Zustand hat Zellen, und main.js benutzt keinen freien Namen', () => {
  assert.ok(cells.length > 10, `nur ${cells.length} Zellen gefunden`);
  assert.deepEqual(freeIn(main), []);
});

test('Jede Datei unter app/, die main.js einführt, ist ein Modul mit Zustand, das main.js genau einmal erzeugt; jede andere führt ein Modul dort ein', () => {
  assert.deepEqual(modules.map(({ file }) => file), introduced.filter((file) => !STATELESS.includes(file)));
  for (const file of files.filter((name) => !introduced.includes(name))) {
    assert.ok(files.some((other) => readFileSync(path.join(src, 'app', other), 'utf8').includes(` from './${file}'`)), `${file} führt niemand ein`);
  }
  for (const { factory } of modules) {
    assert.equal(main.split(`${factory}({`).length - 1, 1, `${factory} wird nicht genau einmal erzeugt`);
  }
});

// Datum, Uhrzeit und Zahlen richten sich nach der Sprache der Seite. main.js liest sie einmal und reicht sie
// als locale weiter; läse ein Baustein sie selbst, gäbe es zwei Quellen dafür.
test('Die Sprache der Seite liest nur main.js – jeder andere Baustein bekommt locale gereicht', () => {
  assert.deepEqual(walk('').filter((file) => /\bdocumentElement\s*\.\s*lang\b/.test(read(file))), ['main.js']);
});

for (const { factory, file, text, body, deps, used, written, returned } of modules) {
  const { at, taken } = wired.get(factory);
  const call = braced(main, at + factory.length + 1);
  const given = keysOf(call);
  const state = mainText.slice(at, at + factory.length + 2 + call.length).match(/\bstate: live\(\[([^\]]*)\](?:,\s*\[([^\]]*)\])?\)/);

  test(`${file}: main.js reicht, was ${factory} annimmt – nicht weniger, nicht mehr`, () => {
    assert.deepEqual([...given].sort(), [...deps].sort());
  });

  test(`${file}: Was ${factory} annimmt, benutzt es auch`, () => {
    for (const dep of deps) assert.match(body, new RegExp(`\\b${dep.replace('$', '\\$')}\\b`), `${dep} wird nicht benutzt`);
  });

  test(`${file}: Der gereichte Zustand deckt sich mit dem benutzten, schreibbar ist genau, was geschrieben wird`, () => {
    assert.ok(state, 'state: live([…], […]) fehlt');
    const readable = names(state[1]);
    const write = names(state[2]);
    assert.deepEqual([...readable, ...write].sort(), [...used].sort());
    assert.deepEqual([...write].sort(), [...written].sort());
  });

  test(`${file}: main.js nimmt von ${factory} genau, was es zurückgibt`, () => {
    assert.ok(returned.length > 0, 'return { … } am Ende der Fabrik nicht gefunden');
    assert.deepEqual([...taken].sort(), [...returned].sort());
  });

  // Wer state weiterreicht oder zerlegt (const { controller } = state), hält einen Wert fest, der veraltet –
  // und entzieht sich der Prüfung, was gelesen und was geschrieben wird.
  test(`${file}: Den Zustand erreicht ${factory} nur als state.X`, () => {
    const other = [...text.matchAll(/(?<![\w$.])state(?![\w$])(?!\.[A-Za-z_$])/g)].map((match) => text.slice(0, match.index).split('\n').length);
    assert.equal(other.length, 1, `state steht in den Zeilen ${other.join(', ')} – erwartet nur als Parameter der Fabrik`);
  });

  // Ein vergessenes „state.“: Der Name einer Zelle steht in einem Modul nie für sich – auch nicht als eigene
  // Variable, damit niemand raten muss, was gemeint ist.
  test(`${file}: Kein Name des gemeinsamen Zustands steht ohne „state.“ da`, () => {
    assert.deepEqual(cells.filter((name) => standsAlone(text, name)), []);
  });

  // Ohne Gültigkeitsbereiche: Ein Name gilt als erklärt, wenn die Datei ihn irgendwo erklärt, und ein Name,
  // den niemand kennt (ein Tippfehler), fällt nicht auf – dafür gibt es den Lint.
  test(`${file}: Was ${factory} an bekannten Namen benutzt, bekommt es gereicht, führt es ein oder erklärt es selbst`, () => {
    assert.deepEqual(freeIn(text), []);
  });
}
