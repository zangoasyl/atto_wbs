// Lint für die Skripte der Entwicklung: ein vertippter oder freier Name, Unbenutztes und die üblichen Fallen
// (ESLints empfohlene Regeln). Das fällt den Tests am Quelltext nicht auf – oder erst, wenn der Zweig, der
// den Namen braucht, einmal durchlaufen wird.
//   npm run lint      prüft alles; läuft auch mit „npm test“. Ohne Treffer endet er still.
// Für den Betrieb des Plugins nicht nötig; im Paket für die Auslieferung liegt diese Datei nicht.
import js from '@eslint/js';

// Die Namen der Umgebung, je Ort eine ausdrückliche Liste – nicht „alles, was ein Browser kennt“: Dort heißt
// vieles wie die eigenen Namen der Karte (window.name, .event, .status, .parent, .top, .frames, .open, .toolbar …).
// Bekäme ein Baustein toolbar nicht mehr gereicht, griffe er sonst still auf window.toolbar, und „no-undef“
// schwiege. Braucht der Quelltext einen weiteren Namen der Umgebung, meldet ihn der Lint, und er kommt hier dazu –
// ein Name, den der Quelltext selbst als eigenen führt, kann es nicht sein (Regel „atto/no-own-global“ unten).
const allowed = (names) => Object.fromEntries(names.map((name) => [name, 'readonly']));
const BROWSER = ['AbortController', 'Blob', 'CSS', 'FileReader', 'HTMLElement', 'Image', 'ResizeObserver', 'URL', 'URLSearchParams',
  'XMLSerializer', 'cancelAnimationFrame', 'clearTimeout', 'console', 'document', 'getComputedStyle', 'performance', 'queueMicrotask',
  'requestAnimationFrame', 'setTimeout', 'structuredClone', 'window'];
const NODE = ['Response', 'URL', 'console', 'performance', 'process', 'setImmediate', 'setTimeout', 'structuredClone'];
// Die Browser-Tests laufen in Node; was page.evaluate(…) bekommt, läuft im Browser – deshalb Namen aus beidem.
const E2E = ['Buffer', 'process', 'CSSPageRule', 'CanvasRenderingContext2D', 'DOMParser', 'Element', 'Event', 'HTMLCanvasElement',
  'HTMLImageElement', 'Image', 'MouseEvent', 'Node', 'NodeFilter', 'PointerEvent', 'Storage', 'URL', 'URLSearchParams',
  'cancelAnimationFrame', 'clearTimeout', 'console', 'document', 'fetch', 'getComputedStyle', 'navigator', 'performance',
  'requestAnimationFrame', 'setTimeout', 'window'];

// Eigene Regel, die Kehrseite der Listen: Ein Name, den es am Ort ohne Erklärung gibt – freigegeben oder aus der
// Sprache (Map, escape …) –, darf kein eigener Name sein. Sonst entstünde die Lücke von oben neu: Fehlte seine
// Erklärung einmal, gälte still der Name der Umgebung.
const noOwnGlobal = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { own: "'{{name}}' gibt es hier schon ohne Erklärung und darf deshalb kein eigener Name sein: Fehlte die Erklärung einmal, fiele es nicht auf." },
  },
  create(context) {
    return {
      'Program:exit'() {
        const { scopes, globalScope } = context.sourceCode.scopeManager;
        const taken = new Set(globalScope.variables.filter((variable) => !variable.defs.length).map((variable) => variable.name));
        for (const scope of scopes) {
          if (scope === globalScope) continue;
          for (const variable of scope.variables) {
            if (!taken.has(variable.name)) continue;
            for (const { name: node } of variable.defs) context.report({ node, messageId: 'own', data: { name: variable.name } });
          }
        }
      },
    };
  },
};

const rules = {
  ...js.configs.recommended.rules,
  'no-undef': 'error',
  'atto/no-own-global': 'error',
  // Nicht als unbenutzt gilt: ein Parameter vor einem benutzten, der Fehler eines catch, und was eine
  // Zerlegung nur nennt, um es aus dem Rest herauszuhalten – const { weg, ...rest } = alles.
  'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none', ignoreRestSiblings: true }],
  // Eine Funktion darf vor ihrer Erklärung gerufen werden, und eine Funktion darf nennen, was erst nach ihr
  // erklärt ist (sie läuft später). Alles andere wäre ein Zugriff, bevor es den Namen gibt.
  'no-use-before-define': ['error', { functions: false, classes: true, variables: false }],
  // Ein innerer Name verdeckt keinen äußeren, auch keinen, der erst später erklärt ist: Fehlte seine Erklärung
  // einmal, gälte still der äußere, und „no-undef“ schwiege. Die Namen der Umgebung deckt „atto/no-own-global“ ab.
  // Dass keine Ausnahme im Quelltext das zurücknimmt, prüft frontend/test/lint.test.js.
  'no-shadow': ['error', { builtinGlobals: false, hoist: 'all' }],
};

export default [
  // Erzeugtes und Fremdes: das Bündel, Pakete, Ergebnisse der Browser-Tests, weitere Arbeitsbäume.
  { ignores: ['assets/', 'pkg/', 'test-results/', 'playwright-report/', '.superpowers/', '.e2e-parallel/'] },
  // Eine Ausnahme im Quelltext (eslint-disable …), die nichts mehr unterdrückt, ist selbst ein Treffer.
  { linterOptions: { reportUnusedDisableDirectives: 'error' }, plugins: { atto: { rules: { 'no-own-global': noOwnGlobal } } } },
  // Die Karte läuft im Browser …
  { files: ['frontend/src/**/*.js'], languageOptions: { globals: allowed(BROWSER) }, rules },
  // … Tests und Skripte in Node …
  { files: ['frontend/test/**/*.js', 'frontend/*.mjs', 'dev/*.mjs', 'eslint.config.js'], languageOptions: { globals: allowed(NODE) }, rules },
  // … und die Browser-Tests in beidem.
  { files: ['e2e/**/*.js'], languageOptions: { globals: allowed(E2E) }, rules },
];
