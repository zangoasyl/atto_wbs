import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentationSteps, branchKeys, DEPTHS } from '../src/model/present.js';

// r ─ a ─ a1 ─ a11 ─ a111
//       └ a2
//   ├ b
//   └ c ─ c1
const KIDS = { r: ['a', 'b', 'c'], a: ['a1', 'a2'], a1: ['a11'], a11: ['a111'], c: ['c1'] };
const kidsOf = (key) => KIDS[key] ?? [];
const steps = (depth) => presentationSteps({ rootKey: 'r', kidsOf, depth });

test('Tiefe 1: das Gesamtbild, dann jeder Hauptast in Reihenfolge – auch ein einzelnes Blatt', () => {
  assert.deepEqual(steps(1), ['r', 'a', 'b', 'c']);
});

test('Tiefe 2: unter jedem Hauptast die Knoten, die selbst Unterknoten haben, in Vorordnung', () => {
  assert.deepEqual(steps(2), ['r', 'a', 'a1', 'b', 'c']); // a2 und c1 sind Blätter: kein eigener Schritt
});

test('Tiefe 3 geht eine Ebene weiter', () => {
  assert.deepEqual(steps(3), ['r', 'a', 'a1', 'a11', 'b', 'c']);
});

test('Ohne Äste gibt es nur das Gesamtbild; eine unbrauchbare Tiefe zählt als 1', () => {
  assert.deepEqual(presentationSteps({ rootKey: 'r', kidsOf: () => [], depth: 3 }), ['r']);
  assert.deepEqual(steps('x'), steps(1));
  assert.deepEqual(steps(0), steps(1));
  assert.deepEqual(steps(99), steps(3));
  assert.deepEqual(DEPTHS, [1, 2, 3]);
});

test('Ein Knoten kommt nur einmal vor, auch wenn die Hierarchie einen Kreis hätte', () => {
  const loop = { r: ['a'], a: ['b'], b: ['a'] };
  assert.deepEqual(presentationSteps({ rootKey: 'r', kidsOf: (key) => loop[key] ?? [], depth: 3 }), ['r', 'a', 'b']);
});

test('branchKeys: der Knoten und alles darunter', () => {
  assert.deepEqual([...branchKeys('a', kidsOf)].sort(), ['a', 'a1', 'a11', 'a111', 'a2']);
  assert.deepEqual([...branchKeys('b', kidsOf)], ['b']);
  assert.equal(branchKeys('r', kidsOf).size, 9);
});
