// Baut die Karte im Test wirklich auf – main.js mit allen Modulen unter app/, auf einer Attrappe von Dokument und
// Fenster (dom.js) – und schreibt mit, was schon BEIM ERZEUGEN erreicht wird. Der gemeinsame Zustand ist da noch
// leer, und die meisten Module gibt es noch nicht: Was dann gelesen oder gerufen wird, ist zu früh.
// Mitgeschrieben wird der Lauf, nicht der Quelltext. Deshalb zählt jede Form, in der eine Stelle erreicht wird
// (eigene Funktionen, new, call, Rückrufe, fremde Bausteine …), und nur, was wirklich läuft – und liest: Schreiben
// zählt nicht, und was hinter einem await steht, läuft später.
//
// Was der Lauf nicht zeigt, meldet er als „ungelaufen“ (unrunIn): Stellen in Funktionen, die beim Erzeugen liefen, die
// selbst aber in keinem der Läufe drankamen – der andere Zweig einer Verzweigung, der Rückruf einer leeren Liste, ein
// Vorgabewert. Ist davon nichts übrig, hat der Test alles gesehen, was beim Erzeugen laufen kann.
//
// Gebündelt wird wie für die Auslieferung (build.mjs), mit zwei Unterschieden: Um das, was die Dateien unter app/
// herausgeben, legt sich „watched“, und neuere Kurzformen (?., ??=) werden zu einfachen Verzweigungen, die V8 zählt.
import { Session } from 'node:inspector';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { build, transform } from 'esbuild';
import { options } from '../build.mjs';
import { createLive } from '../src/app/live.js';
import { createPage } from './dom.js';
import { codeOf, exportedBy } from './source.js';
import { tellPresets } from './syntax.js';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const app = path.join(src, 'app') + path.sep;
const target = 'es2019';
const isWatched = (file) => file === 'main.js' || (file.startsWith('app/') && file !== 'app/live.js'); // unter src/; live.js prüft live.test.js
const isFactory = (name) => /^(create|bind)[A-Z]/.test(name);

// Das Bündel der Karte für createdBy. changed: { 'app/render.js': (text) => text } ändert Dateien nur für diesen Bau;
// eine Datei, die es nicht gibt, kommt so hinzu (ihr Text ist vorher leer).
export async function bundleMap(changed = {}) {
  const presets = [];
  const textOf = (file) => {
    const name = path.relative(src, file).split(path.sep).join('/');
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const now = changed[name] ? changed[name](text) : text;
    if (changed[name] && now === text) throw new Error(`${name}: Die Änderung greift nicht`);
    if (name !== 'main.js') return now;
    if (now.split(' start(container);').length !== 2) throw new Error('main.js: Der Aufruf start(container) steht nicht genau einmal da');
    return now.replace(' start(container);', ' globalThis.started = start(container);'); // so sieht der Test, wie es ausging
  };
  const plugin = {
    name: 'watched',
    setup(bundler) {
      bundler.onResolve({ filter: /^\.{1,2}\// }, ({ path: to, resolveDir, namespace }) => {
        const file = path.resolve(resolveDir, to);
        return { path: file, namespace: file.startsWith(app) && namespace !== 'watched' ? 'watched' : 'file' };
      });
      bundler.onLoad({ filter: /./, namespace: 'watched' }, ({ path: file }) => {
        const name = path.basename(file);
        const lines = exportedBy(codeOf(textOf(file))).map((given) => `import { ${given} as real_${given} } from './${name}';
export const ${given} = watched('${name}', '${given}', real_${given});`);
        return { contents: lines.join('\n'), resolveDir: path.dirname(file) };
      });
      bundler.onLoad({ filter: /\.js$/ }, ({ path: file }) => {
        const text = textOf(file);
        return { contents: isWatched(path.relative(src, file).split(path.sep).join('/')) ? tellPresets(text, presets) : text };
      });
    },
  };
  const { outputFiles } = await build({ ...options, target, write: false, absWorkingDir: path.resolve(src, '../..'), plugins: [plugin, ...(options.plugins ?? [])], logLevel: 'silent' });
  return { code: outputFiles[0].text, presets };
}

// Eine einzelne Fabrik mit diesem Rumpf, wie sie unter app/ steht, und ein kleines main.js, das sie erzeugt. Für Proben.
export async function bundleProbe(body) {
  const presets = [];
  const files = {
    'app/probe.js': `function createProbe({ state, render, toolbar, list }) {\n${body}\n}`,
    'main.js': `let x = 1;
      let y = 2;
      const render = () => 0;
      const toolbar = { set() {}, on() {}, bind() {}, size: 3 };
      globalThis.started = (async function start() {
        const live = watched('live.js', 'createLive', createLive)({ x: [() => x, (value) => { x = value; }], y: [() => y] });
        watched('probe.js', 'createProbe', createProbe)({ state: live(['y'], ['x']), render, toolbar, list: ['b', 'a'] });
        await null;
      })();`,
  };
  const parts = await Promise.all(Object.entries(files)
    .map(async ([file, text]) => `// frontend/src/${file}\n${(await transform(tellPresets(text, presets), { target })).code}`));
  return { code: `(() => {\n${parts.join('')}})();\n`, presets };
}

// Aus welcher Datei unter src/ eine Stelle des Bündels stammt: esbuild nennt sie vor jedem Modul.
function originsOf(code) {
  const starts = [...code.matchAll(/^ *\/\/ frontend\/src\/(\S+)$/gm)].map((match) => [match.index, match[1]]);
  if (!starts.some(([, file]) => file === 'main.js')) throw new Error('Das Bündel nennt seine Dateien nicht mehr so, wie es dieser Test erwartet');
  return (at) => starts.findLast(([start]) => start <= at)?.[1] ?? '';
}

// --- Was lief: V8 zählt je Funktion und je Zweig ---
const session = new Session();
session.connect();
function profiler(method, params) {
  let answer;
  session.post(`Profiler.${method}`, params, (error, result) => {
    if (error) throw new Error(error.message);
    answer = result;
  });
  return answer;
}

profiler('enable');
profiler('startPreciseCoverage', { callCount: true, detailed: true }); // einmal für alle Läufe: Jeder Beginn kostet

const UNRUN = 1;
const RAN = 2;
// Trägt je Zeichen des Bündels ein, was nach dieser Zählung gilt: RAN, UNRUN (steht in einer Funktion, die lief, lief
// selbst aber nicht) oder nichts (seine Funktion lief nicht: Sie ist nur erklärt). RAN bleibt, was es einmal war.
function mark(marks, functions) {
  const now = new Uint8Array(marks.length);
  // von außen nach innen: Innere Bereiche überschreiben die äußeren
  for (const { ranges: [whole, ...parts] } of functions.toSorted(({ ranges: [a] }, { ranges: [b] }) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)) {
    now.fill(whole.count ? RAN : 0, whole.startOffset, whole.endOffset);
    if (whole.count) for (const part of parts) now.fill(part.count ? RAN : UNRUN, part.startOffset, part.endOffset);
  }
  now.forEach((value, at) => { if (value > marks[at]) marks[at] = value; });
}

// Methoden, die ihren Rückruf nur rufen, wenn es etwas zu durchlaufen gibt, melden im Lauf, ob es etwas gab.
const TELL_ITEMS = `for (const [type, names] of [[Array, ['forEach', 'map', 'flatMap', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'some', 'every', 'reduce', 'reduceRight', 'sort']], [Map, ['forEach']], [Set, ['forEach']]]) {
  for (const name of names) {
    const real = type.prototype[name];
    Object.defineProperty(type.prototype, name, { configurable: true, writable: true, value(...args) {
      if (typeof args[0] === 'function') items(name, (this.length ?? this.size) >= (name === 'sort' ? 2 : 1));
      return real.apply(this, args);
    } });
  }
}
const { from } = Array;
Array.from = function (given, ...rest) {
  const list = from(given);
  if (rest.length) items('Array.from', list.length > 0);
  return from.call(this, list, ...rest);
};
for (const name of ['replace', 'replaceAll']) {
  const real = String.prototype[name];
  Object.defineProperty(String.prototype, name, { configurable: true, writable: true, value(pattern, by) {
    if (typeof by === 'function') items(name, this.search(pattern) >= 0);
    return real.call(this, pattern, by);
  } });
}`;

let scripts = 0;

// Lässt ein Bündel auf einer frischen Seite laufen. page: siehe createPage in dom.js.
// → { created: ['stage.js: bindStage', …] in der Reihenfolge des Erzeugens,
//     found: was beim Erzeugen gelesen oder gerufen wurde, jedes einmal:
//        'stage.js: fitHeight: state.presenting'   bindStage rief fitHeight, und die las state.presenting
//        'stage.js: state.presenting'              dasselbe offen, ohne Umweg
//        'stage.js: setup → render()'              ein gereichter Befehl wurde gerufen
//        'stage.js: scene ist leer'                gereicht wurde eine Variable, die noch nichts enthielt
//        'main.js: () => fitStep()'                ein Rückruf von main.js lief, bevor alles verdrahtet war
//     failed: der Fehler, an dem der Aufbau oder das Laden scheiterte – oder null,
//     … und, was unrunIn braucht }
export async function createdBy({ code, presets }, page = {}) {
  const filename = `atto-wbs-aufbau-${scripts += 1}.js`;
  const originOf = originsOf(code);
  const environment = createPage(page);
  const created = [];
  const found = new Set();
  const cells = new Set();                       // der Quelltext der Zugriffe, die main.js in createLive nennt
  const marks = new Uint8Array(code.length);     // was beim Erzeugen lief (siehe mark)
  const lists = new Map();                       // Aufruf mit einem Rückruf je Eintrag: Stelle → { name, any: gab es Einträge? }
  const presetsRead = new Set();
  const running = [];                            // die Dateien, deren Fabrik gerade läuft
  let wiring = true;                             // main.js verdrahtet noch
  let failed = null;

  // Was seit dem letzten Aufruf lief.
  const takeCoverage = () => profiler('takePreciseCoverage').result.find((script) => script.url === filename)?.functions ?? [];

  // Die Funktionen von der Fabrik bis hierher, und die Stelle der innersten.
  const wayHere = () => {
    const { prepareStackTrace, stackTraceLimit } = Error;
    Object.assign(Error, { prepareStackTrace: (error, frames) => frames, stackTraceLimit: 200 });
    const sites = new Error().stack;
    Object.assign(Error, { prepareStackTrace, stackTraceLimit });
    const factory = sites.findIndex((site) => site.getFunctionName() === 'atCreation');
    const way = sites.slice(0, factory < 0 ? sites.length : factory).filter((site) => (site.getFileName() ?? filename) === filename);
    const names = way.map((site) => site.getFunctionName()?.replace(/^.*[. ]|\]$/g, '') || '(…)').reverse();
    return { names: names.slice(factory < 0 ? names.lastIndexOf('start') + 1 : 1), at: way[0]?.getPosition() ?? 0 };
  };
  const note = (what) => {
    if (!running.length && !wiring) return;
    const names = wayHere().names.join(' → ');
    found.add(`${running.at(-1) ?? 'main.js'}: ${names}${names && (what.endsWith('()') ? ' → ' : ': ')}${what}`);
  };

  // Was eine Fabrik gereicht bekommt. Es meldet sich, wenn sie beim Erzeugen einen Befehl ruft oder einen lebenden
  // Zugriff liest – und wenn schon beim Reichen nichts da ist: Dann hielte sie eine Variable fest, die noch leer war.
  const listening = (file, given) => {
    const properties = Object.getOwnPropertyDescriptors(given);
    for (const [name, property] of Object.entries(properties)) {
      const { value, get } = property;
      if (get) property.get = () => { note(name); return get.call(given); };
      else if (value == null) found.add(`${file}: ${name} ist leer`);
      else if (typeof value === 'function') {
        property.value = (...args) => {
          note(`${name}()`);
          return value(...args);
        };
      }
    }
    return Object.create(Object.getPrototypeOf(given), properties);
  };

  Object.assign(environment, {
    createLive,
    watched(file, name, real) {
      if (typeof real !== 'function' || !isFactory(name)) return real;
      if (name === 'createLive') {
        return (given) => real(Object.fromEntries(Object.entries(given).map(([cell, [get, set]]) => {
          for (const access of [get, set]) if (access) cells.add(String(access));
          return [cell, [() => { note(`state.${cell}`); return get(); }, set]];
        })));
      }
      return function atCreation(given, ...rest) {
        created.push(`${file}: ${name}`);
        const afterwards = !wiring && !running.length; // erst nach dem Laden erzeugt: die Steuerung
        if (afterwards) takeCoverage();
        running.push(file);
        try {
          return real(listening(file, given), ...rest);
        } finally {
          running.pop();
          if (afterwards) mark(marks, takeCoverage());
        }
      };
    },
    items(name, any) {
      if (!running.length) return;
      const { at } = wayHere();
      lists.set(at, { name, any: any || Boolean(lists.get(at)?.any) });
    },
    preset: (index) => presetsRead.add(index),
    console: { ...console, warn: (label, error) => { failed ??= error ?? label; } }, // main.js meldet so, woran das Laden scheitert
  });

  const context = vm.createContext(environment);
  vm.runInContext(TELL_ITEMS, context);
  if (page.answers) {
    // Die Antworten entstehen in der Seite: Ihre Listen sind dann auch solche, die sich melden.
    context.answerWith = (url) => JSON.stringify(page.answers(url));
    context.fetch = vm.runInContext(`(url) => Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' },
      json: async () => JSON.parse(answerWith(url)) })`, context);
  }
  takeCoverage(); // was bis hier lief, zählt nicht
  try {
    new vm.Script(code, { filename }).runInContext(context);
    wiring = false;
    const functions = takeCoverage();
    mark(marks, functions);
    const start = functions.find((item) => item.functionName === 'start').ranges[0];
    marks.fill(0, code.indexOf('await ', start.startOffset), start.endOffset); // das läuft erst, wenn alles verdrahtet ist
    for (const { ranges: [{ startOffset: from, endOffset: to, count }] } of functions) {
      const text = code.slice(from, to);
      if (count && from > start.startOffset && to < start.endOffset && originOf(from) === 'main.js' && !cells.has(text)) {
        found.add(`main.js: ${text.replace(/\s+/g, ' ').slice(0, 60)}`);
      }
    }
    await Promise.race([context.started, new Promise((resolve) => { setImmediate(resolve); })]);
  } catch (error) {
    failed = error;
  }
  return { created, found: [...found], failed, code, presets, originOf, marks, lists, presetsRead };
}

// Was in keinem der Läufe (desselben Bündels) drankam, obwohl die Funktion darum herum beim Erzeugen lief:
//   ['stage.js: fitMap();', 'persist.js: forEach ohne Eintrag', 'layout.js: Vorgabe entryOf = state.controller.layoutEntry', …]
// Nur, was etwas lesen oder rufen kann: Ein Zweig wie „return;“ erreicht nichts.
export function unrunIn(runs) {
  const [{ code, presets, originOf }] = runs;
  const marks = new Uint8Array(code.length);
  for (const run of runs) run.marks.forEach((value, at) => { if (value > marks[at]) marks[at] = value; });
  const found = [];
  const add = (at, what) => {
    const file = originOf(at);
    if (isWatched(file)) found.push(`${file.replace(/^app\//, '')}: ${what}`);
  };
  for (let at = marks.indexOf(UNRUN); at >= 0; at = marks.indexOf(UNRUN, at)) {
    const from = at;
    while (marks[at] === UNRUN) at += 1;
    const text = code.slice(from, at).replace(/\s+/g, ' ').trim();
    if (/[.(`]/.test(text)) add(from, text);
  }
  for (const at of new Set(runs.flatMap((run) => [...run.lists.keys()]))) {
    const calls = runs.map((run) => run.lists.get(at)).filter(Boolean);
    if (!calls.some((call) => call.any)) add(at, `${calls[0].name} ohne Eintrag`);
  }
  presets.forEach((text, index) => {
    const at = code.indexOf(`preset(${index})`);
    if (marks[at] === RAN && !runs.some((run) => run.presetsRead.has(index))) add(at, `Vorgabe ${text}`);
  });
  return found;
}
