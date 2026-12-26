// Quelltext als Syntaxbaum lesen – mit espree, dem Parser von ESLint. Für creating.js: Ob ein Vorgabewert gelesen
// wurde (function f(a = state.x), const { b = f() } = …), zählt V8 in seiner Abdeckung nicht mit. Deshalb meldet
// sich hier jeder selbst.
import { parse } from 'espree';

// Vorgaben, die beim Lesen nichts tun: Werte, Namen und Funktionen, die nur erklärt sind.
const RESTING = new Set(['Literal', 'Identifier', 'ArrowFunctionExpression', 'FunctionExpression']);

// Schreibt vor jeden Vorgabewert, der etwas liest oder ruft, eine Meldung: a = state.x → a = (preset(0), state.x).
// told: was andere Dateien schon melden – die Nummern zählen weiter, und die neuen Vorgaben kommen hinten hinzu ('a = state.x').
export function tellPresets(text, told = []) {
  const inserts = [];
  (function walk(node) {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node.type === 'string') {
      if (node.type === 'AssignmentPattern' && !isResting(node.right)) {
        inserts.push([node.right.start, `(preset(${told.length}), `], [node.right.end, ')']);
        told.push(text.slice(node.start, node.end));
      }
      Object.values(node).forEach(walk);
    }
  })(parse(text, { ecmaVersion: 'latest', sourceType: 'module' }));
  let out = '';
  let done = 0;
  for (const [at, part] of inserts.toSorted(([a], [b]) => a - b)) {
    out += text.slice(done, at) + part;
    done = at;
  }
  return out + text.slice(done);
}

const isResting = (node) => RESTING.has(node.type)
  || (node.type === 'ArrayExpression' && node.elements.every((item) => item && isResting(item)))
  || (node.type === 'ObjectExpression' && node.properties.every((item) => item.type === 'Property' && !item.computed && isResting(item.value)))
  || (node.type === 'UnaryExpression' && isResting(node.argument));
