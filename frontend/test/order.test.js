import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortByRank, ranksAfterInsert, slotAt } from '../src/layout/order.js';

test('sortByRank: Rang zuerst, der Rest dahinter in bisheriger Reihenfolge', () => {
  const ranks = { a: 2, c: 0, e: 2 };
  assert.deepEqual(sortByRank(['a', 'b', 'c', 'd', 'e'], (key) => ranks[key]), ['c', 'a', 'e', 'b', 'd']);
  assert.deepEqual(sortByRank(['a', 'b'], () => null), ['a', 'b']);
  assert.deepEqual(sortByRank([], () => 1), []);
  assert.deepEqual(sortByRank(['a', 'b'], (key) => (key === 'a' ? NaN : 0)), ['b', 'a']);
});

test('ranksAfterInsert: an den Anfang, in die Mitte, ans Ende', () => {
  assert.deepEqual(ranksAfterInsert(['a', 'b', 'c'], 'c', 'a'), { c: 0, a: 1, b: 2 });
  assert.deepEqual(ranksAfterInsert(['a', 'b', 'c'], 'a', 'c'), { b: 0, a: 1, c: 2 });
  assert.deepEqual(ranksAfterInsert(['a', 'b', 'c'], 'a', null), { b: 0, c: 1, a: 2 });
});

test('ranksAfterInsert: Knoten von woanders, unbekannte Stelle', () => {
  assert.deepEqual(ranksAfterInsert(['a', 'b'], 'x', 'b'), { a: 0, x: 1, b: 2 });
  assert.deepEqual(ranksAfterInsert(['a', 'b'], 'x', 'gibt-es-nicht'), { a: 0, b: 1, x: 2 });
  assert.deepEqual(ranksAfterInsert([], 'x'), { x: 0 });
});

// Drei gestapelte Kinder rechts der Wurzel (28 hoch, 10 Abstand), b hat ein Kind.
function stack() {
  const boxes = new Map([
    ['r', { x: -50, y: -15, w: 100, h: 30, dir: 0 }],
    ['a', { x: 100, y: -52, w: 120, h: 28, dir: 1 }],
    ['b', { x: 100, y: -14, w: 80, h: 28, dir: 1 }],
    ['c', { x: 100, y: 24, w: 100, h: 28, dir: 1 }],
    ['b1', { x: 230, y: -14, w: 60, h: 28, dir: 1 }],
  ]);
  const kids = { r: ['a', 'b', 'c'], b: ['b1'] };
  return { boxes, kidsOf: (key) => kids[key] || [] };
}

test('slotAt: oberes Viertel heißt davor, unteres danach, die Mitte gehört dem Umhängen', () => {
  const { boxes, kidsOf } = stack();
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: -12 }), { parent: 'r', before: 'b', dir: 1, x: 100, y: -19, w: 80 });
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: 12 }), { parent: 'r', before: 'c', dir: 1, x: 100, y: 19, w: 80 });
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 0 }), null);
});

test('slotAt: die Lücke gehört je zur Hälfte den beiden Nachbarn', () => {
  const { boxes, kidsOf } = stack();
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 150, y: -18 }), { parent: 'r', before: 'b', dir: 1, x: 100, y: -19, w: 80 });
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 150, y: -21 }), { parent: 'r', before: 'b', dir: 1, x: 100, y: -19, w: 120 });
});

test('slotAt: vor dem ersten und nach dem letzten', () => {
  const { boxes, kidsOf } = stack();
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: -50 }), { parent: 'r', before: 'a', dir: 1, x: 100, y: -57, w: 120 });
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: 50 }), { parent: 'r', before: null, dir: 1, x: 100, y: 57, w: 100 });
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: 56 }).before, null);
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 240, y: 12 }), { parent: 'b', before: null, dir: 1, x: 230, y: 19, w: 60 });
});

test('slotAt: im Leeren, neben der Spalte und über der Wurzel gibt es keine Stelle', () => {
  const { boxes, kidsOf } = stack();
  assert.equal(slotAt(boxes, kidsOf, { x: 500, y: 0 }), null);
  assert.equal(slotAt(boxes, kidsOf, { x: 0, y: -12 }), null);
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 200 }), null);
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 58 }), null);
});

test('slotAt: große Lücken (hohe Teilbäume) sind nur nahe an den Karten Einfügestelle', () => {
  const { boxes, kidsOf } = stack();
  boxes.get('c').y = 224; // c steht 210 unter b
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 100 }), null);
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: 29 }), { parent: 'r', before: 'c', dir: 1, x: 100, y: 22, w: 80 });
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 31 }), null);
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: 209 }), { parent: 'r', before: 'c', dir: 1, x: 100, y: 216, w: 100 });
});

test('slotAt: neben dem gezogenen Knoten und in seinem Teilbaum wird nichts eingefügt', () => {
  const { boxes, kidsOf } = stack();
  const exclude = new Set(['b', 'b1']);
  // unteres Viertel von a: danach käme b – das ist der gezogene, also vor c
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 120, y: -26 }, { exclude }), { parent: 'r', before: 'c', dir: 1, x: 100, y: -19, w: 120 });
  // über dem gezogenen selbst und unter seinem Kind: nichts
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: -12 }, { exclude }), null);
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: 0 }, { exclude }), null);
  assert.equal(slotAt(boxes, kidsOf, { x: 240, y: -12 }, { exclude }), null);
});

test('slotAt: frei platzierte Knoten stehen nicht im Stapel', () => {
  const { boxes, kidsOf } = stack();
  boxes.set('a', { ...boxes.get('a'), y: -14 - 38 });
  boxes.set('b', { ...boxes.get('b'), x: 400, y: 300, free: true });
  boxes.set('c', { ...boxes.get('c'), y: -14 });
  assert.equal(slotAt(boxes, kidsOf, { x: 420, y: 302 }), null); // über dem frei platzierten
  assert.equal(slotAt(boxes, kidsOf, { x: 120, y: -26 }).before, 'c'); // nach a kommt im Stapel c
});

test('slotAt: Kinder der Wurzel stehen in zwei Spalten', () => {
  const boxes = new Map([
    ['r', { x: -50, y: -15, w: 100, h: 30, dir: 0 }],
    ['a', { x: 100, y: -33, w: 100, h: 28, dir: 1 }],
    ['b', { x: 100, y: 5, w: 100, h: 28, dir: 1 }],
    ['c', { x: -200, y: -33, w: 100, h: 28, dir: -1 }],
    ['d', { x: -200, y: 5, w: 100, h: 28, dir: -1 }],
  ]);
  const kidsOf = (key) => (key === 'r' ? ['a', 'b', 'c', 'd'] : []);
  // nach dem letzten rechts: in der Reihenfolge vor dem ersten linken, Spalte rechts
  assert.deepEqual(slotAt(boxes, kidsOf, { x: 150, y: 30 }), { parent: 'r', before: 'c', dir: 1, x: 100, y: 38, w: 100 });
  // vor dem ersten links: der rechte Nachbar aus der anderen Spalte zählt nicht als Abstand
  assert.deepEqual(slotAt(boxes, kidsOf, { x: -150, y: -30 }), { parent: 'r', before: 'c', dir: -1, x: -200, y: -38, w: 100 });
  assert.deepEqual(slotAt(boxes, kidsOf, { x: -150, y: 30 }), { parent: 'r', before: null, dir: -1, x: -200, y: 38, w: 100 });
});
