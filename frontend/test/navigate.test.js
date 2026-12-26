import test from 'node:test';
import assert from 'node:assert/strict';
import { neighbour } from '../src/model/navigate.js';
import { buildView } from '../src/model/viewtree.js';
import { visibleChildren } from '../src/model/tree.js';
import { layoutMindmap } from '../src/layout/mindmap.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

// Wurzel r in der Mitte. Rechts a (Kinder a1, a2) und b (Kind b1), links c (Kind c1).
function view(overrides = {}) {
  const boxes = new Map(Object.entries({
    r: { x: 0, y: 0, w: 100, h: 40, dir: 0 },
    a: { x: 150, y: -30, w: 100, h: 28, dir: 1 },
    b: { x: 150, y: 30, w: 100, h: 28, dir: 1 },
    a1: { x: 300, y: -50, w: 100, h: 28, dir: 1 },
    a2: { x: 300, y: -10, w: 100, h: 28, dir: 1 },
    b1: { x: 300, y: 30, w: 100, h: 28, dir: 1 },
    c: { x: -200, y: 6, w: 100, h: 28, dir: -1 },
    c1: { x: -350, y: 6, w: 100, h: 28, dir: -1 },
    ...overrides.boxes,
  }));
  const children = { r: ['a', 'b', 'c'], a: ['a1', 'a2'], b: ['b1'], c: ['c1'], ...overrides.children };
  const parents = {};
  for (const [parent, list] of Object.entries(children)) for (const child of list) parents[child] = parent;
  for (const key of overrides.gone ?? []) boxes.delete(key);
  return {
    boxes,
    parentOf: (key) => parents[key] ?? null,
    childrenOf: (key) => (children[key] ?? []).filter((child) => boxes.has(child)),
  };
}

test('Von der Wurzel geht es nach rechts und links zum nächstgelegenen Hauptast der Seite', () => {
  assert.equal(neighbour(view(), 'r', 'right'), 'b'); // b liegt näher an der Mitte der Wurzel als a
  assert.equal(neighbour(view(), 'r', 'left'), 'c');
});

test('Die Wurzel hat nichts über und unter sich', () => {
  assert.equal(neighbour(view(), 'r', 'up'), null);
  assert.equal(neighbour(view(), 'r', 'down'), null);
});

test('Hat die Wurzel auf einer Seite keinen Ast, bleibt die Auswahl', () => {
  const lonely = view({ children: { r: ['a', 'b'] }, gone: ['c', 'c1'] });
  assert.equal(neighbour(lonely, 'r', 'left'), null);
});

test('Nach außen geht es zum Kind, das der eigenen Mitte am nächsten liegt', () => {
  assert.equal(neighbour(view(), 'a', 'right'), 'a1'); // gleich weit: das erste
  assert.equal(neighbour(view({ boxes: { a2: { x: 300, y: -28, w: 100, h: 28, dir: 1 } } }), 'a', 'right'), 'a2');
  assert.equal(neighbour(view(), 'c', 'left'), 'c1');
});

test('Nach innen geht es zum Elternknoten', () => {
  assert.equal(neighbour(view(), 'a', 'left'), 'r');
  assert.equal(neighbour(view(), 'a1', 'left'), 'a');
  assert.equal(neighbour(view(), 'c', 'right'), 'r');
  assert.equal(neighbour(view(), 'c1', 'right'), 'c');
});

test('Ein Blatt oder ein zugeklappter Ast hat nach außen nichts', () => {
  assert.equal(neighbour(view(), 'a1', 'right'), null);
  const collapsed = view({ children: { a: [] }, gone: ['a1', 'a2'] });
  assert.equal(neighbour(collapsed, 'a', 'right'), null);
});

test('Hoch und runter geht es zum Geschwister darüber und darunter', () => {
  assert.equal(neighbour(view(), 'a', 'down'), 'b');
  assert.equal(neighbour(view(), 'b', 'up'), 'a');
  assert.equal(neighbour(view(), 'a1', 'down'), 'a2');
  assert.equal(neighbour(view(), 'a2', 'up'), 'a1');
});

test('Am Ende der Geschwister geht es zum nächsten Knoten derselben Spalte', () => {
  assert.equal(neighbour(view(), 'a2', 'down'), 'b1');
  assert.equal(neighbour(view(), 'b1', 'up'), 'a2');
});

test('Ganz oben und ganz unten bleibt die Auswahl', () => {
  assert.equal(neighbour(view(), 'a1', 'up'), null);
  assert.equal(neighbour(view(), 'b1', 'down'), null);
  assert.equal(neighbour(view(), 'c', 'up'), null);
});

test('Hoch und runter wechselt nie die Seite der Karte', () => {
  const both = view({ boxes: { c: { x: -200, y: 80, w: 100, h: 28, dir: -1 } } });
  assert.equal(neighbour(both, 'b', 'down'), null); // c liegt tiefer, aber links
});

test('Geschwister zählen nach ihrer Lage, nicht nach ihrer Reihenfolge', () => {
  // a2 ist frei platziert und liegt jetzt über a1
  const moved = view({ boxes: { a2: { x: 420, y: -120, w: 100, h: 28, dir: 1 } } });
  assert.equal(neighbour(moved, 'a1', 'up'), 'a2');
  assert.equal(neighbour(moved, 'a2', 'down'), 'a1');
  assert.equal(neighbour(moved, 'a2', 'left'), 'a');
});

test('Ein Knoten, der nicht gezeichnet ist, hat keine Nachbarn', () => {
  assert.equal(neighbour(view(), 'gibtsnicht', 'down'), null);
  assert.equal(neighbour(view({ gone: ['a1'] }), 'a1', 'left'), null);
});

test('Eine unbekannte Richtung tut nichts', () => {
  assert.equal(neighbour(view(), 'a', 'diagonal'), null);
});

// Gruppen-Sicht: Die Tickets einer Gruppe g stehen in Spalten (box.col) – a, b | c, d | e.
function grid(dir = 1) {
  const x = (col) => (dir > 0 ? 300 + col * 110 : -400 - col * 110);
  const cell = (col, row) => ({ x: x(col), y: -40 + row * 40, w: 100, h: 28, dir, col });
  return view({
    boxes: {
      g: { x: dir > 0 ? 150 : -250, y: -14, w: 100, h: 28, dir },
      a: cell(0, 0), b: cell(0, 1), c: cell(1, 0), d: cell(1, 1), e: cell(2, 0),
    },
    children: { r: ['g'], g: ['a', 'b', 'c', 'd', 'e'] },
    gone: ['a1', 'a2', 'b1', 'c1'],
  });
}

test('In einem Block aus Spalten führen die Pfeile zur Seite erst in die Nachbarspalte – auf die nächste Höhe', () => {
  const v = grid();
  assert.equal(neighbour(v, 'a', 'right'), 'c');
  assert.equal(neighbour(v, 'b', 'right'), 'd');
  assert.equal(neighbour(v, 'c', 'right'), 'e');
  assert.equal(neighbour(v, 'd', 'right'), 'e'); // die letzte Spalte ist kürzer
  assert.equal(neighbour(v, 'e', 'right'), null); // außen ist Schluss
  assert.equal(neighbour(v, 'e', 'left'), 'c');
  assert.equal(neighbour(v, 'd', 'left'), 'b');
  assert.equal(neighbour(v, 'a', 'left'), 'g');  // aus der ersten Spalte zur Gruppe
  assert.equal(neighbour(v, 'g', 'right'), 'b'); // von der Gruppe zum nächstgelegenen Ticket der ersten Spalte
});

test('Hoch und runter bleiben in der Spalte', () => {
  const v = grid();
  assert.equal(neighbour(v, 'a', 'down'), 'b');
  assert.equal(neighbour(v, 'c', 'down'), 'd');
  assert.equal(neighbour(v, 'd', 'up'), 'c');
  assert.equal(neighbour(v, 'b', 'down'), null);
  assert.equal(neighbour(v, 'e', 'down'), null);
});

test('Links der Wurzel wachsen die Spalten nach links', () => {
  const v = grid(-1);
  assert.equal(neighbour(v, 'a', 'left'), 'c');
  assert.equal(neighbour(v, 'c', 'left'), 'e');
  assert.equal(neighbour(v, 'e', 'left'), null);
  assert.equal(neighbour(v, 'e', 'right'), 'c');
  assert.equal(neighbour(v, 'a', 'right'), 'g');
  assert.equal(neighbour(v, 'g', 'left'), 'b');
});

// --- „Nur Treffer“: Die Pfeiltasten wandern nur zwischen den gezeigten Knoten ---
// Dieselbe Kette wie in der Karte: Sicht (model/viewtree.js, keep = die Treffer; dort app/render.js) → Layout
// (app/layout.js) → neighbour (app/keyboard.js).
//   10 ─ 11 (Treffer), 12, 13 (Treffer)     12 liegt zwischen zwei Treffern
//   20                                      kein Treffer, nichts darunter: ganz ausgeblendet
//   30 ─ 31 (Treffer)                       30 steht nur als Weg zum Treffer da
//   40 (Treffer)
const HITS = ['i11', 'i13', 'i31', 'i40'];
const HIDDEN = ['i12', 'i20'];
function drawn(keep = null) {
  const tree = treeOf(payloadOf([P(1)], [
    I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 10 }), I(13, { parent_id: 10 }),
    I(20), I(30), I(31, { parent_id: 30 }), I(40),
  ]));
  const shown = buildView({ tree, childrenOf: (key) => visibleChildren(tree, key, { showClosed: true }), keep });
  const layout = layoutMindmap({
    rootKey: shown.rootKey,
    childrenOf: shown.kidsOf,
    sizeOf: () => ({ w: 100, h: 30 }),
    entryOf: (key) => (shown.parentOf(key) === shown.rootKey ? { side: 'R' } : null), // alle Hauptäste rechts
  });
  return { shown, go: (key, direction) => neighbour({ boxes: layout.boxes, parentOf: shown.parentOf, childrenOf: shown.kidsOf }, key, direction) };
}

test('Ohne Filter liegen die später ausgeblendeten Knoten auf dem Weg der Pfeiltasten (Ausgangslage)', () => {
  const { go } = drawn();
  assert.equal(go('i11', 'down'), 'i12');
  assert.equal(go('i13', 'up'), 'i12');
  assert.equal(go('i10', 'down'), 'i20');
  assert.equal(go('i30', 'up'), 'i20');
});

test('„Nur Treffer“: Hoch und runter überspringen die ausgeblendeten Knoten', () => {
  const { go } = drawn(new Set(HITS));
  assert.equal(go('i11', 'down'), 'i13'); // 12 dazwischen ist ausgeblendet
  assert.equal(go('i13', 'up'), 'i11');
  assert.equal(go('i10', 'down'), 'i30'); // 20 dazwischen ist ausgeblendet
  assert.equal(go('i30', 'up'), 'i10');
  assert.equal(go('i13', 'down'), 'i31'); // über das Ende der Geschwister hinaus: der nächste gezeigte der Spalte
  assert.equal(go('i30', 'right'), 'i31');
  assert.equal(go('i31', 'left'), 'i30'); // der Vorfahre steht als Weg zum Treffer da und ist erreichbar
});

test('„Nur Treffer“: Kein Pfeil führt auf einen ausgeblendeten Knoten, und jeder gezeigte ist mit den Pfeilen erreichbar', () => {
  const { shown, go } = drawn(new Set(HITS));
  assert.deepEqual(shown.keys(), ['p1', 'i10', 'i11', 'i13', 'i30', 'i31', 'i40']);
  const reached = new Set([shown.rootKey]);
  const pending = [shown.rootKey];
  while (pending.length) {
    const from = pending.pop();
    for (const direction of ['left', 'right', 'up', 'down']) {
      const to = go(from, direction);
      if (to == null) continue;
      assert.equal(shown.has(to), true, `${from} ${direction} → ${to} ist nicht gezeigt`);
      assert.equal(HIDDEN.includes(to), false, `${from} ${direction} → ${to} ist ausgeblendet`);
      if (!reached.has(to)) {
        reached.add(to);
        pending.push(to);
      }
    }
  }
  assert.deepEqual([...reached].sort(), shown.keys().sort());
  // Von einem ausgeblendeten Knoten aus gibt es keinen Nachbarn (app/keyboard.js wählt dann die Mitte).
  for (const key of HIDDEN) for (const direction of ['left', 'right', 'up', 'down']) assert.equal(go(key, direction), null);
});

test('Kennt die Sicht mehr Knoten, als gezeichnet sind, führt kein Pfeil zu einem ungezeichneten', () => {
  // Kinder und Eltern werden ungefiltert gemeldet; gezeichnet sind a1 und b1 nicht, und r fehlt für c.
  const full = view();
  const boxes = new Map([...full.boxes].filter(([key]) => !['a1', 'b1'].includes(key)));
  const children = { r: ['a', 'b', 'c'], a: ['a1', 'a2'], b: ['b1'], c: ['c1'] };
  const raw = { boxes, parentOf: full.parentOf, childrenOf: (key) => children[key] ?? [] };
  assert.equal(neighbour(raw, 'a', 'right'), 'a2'); // a1 läge näher, ist aber nicht gezeichnet
  assert.equal(neighbour(raw, 'b', 'right'), null);
  assert.equal(neighbour(raw, 'a2', 'up'), null);
  assert.equal(neighbour(raw, 'a2', 'down'), null); // b1 stünde in derselben Spalte darunter
  const orphan = { ...raw, boxes: new Map([...boxes].filter(([key]) => key !== 'r')) };
  assert.equal(neighbour(orphan, 'c', 'right'), null); // der Elternknoten ist nicht gezeichnet
});
