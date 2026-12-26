// Der erste Besuch einer Karte: was ausgeklappt beginnt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXPAND_ALL_LIMIT, firstVisitCollapsed } from '../src/model/firstvisit.js';

// Baum aus { schlüssel: [kinder] }
const kidsIn = (tree) => (key) => tree[key] ?? [];

test('Eine kleine Karte beginnt ganz ausgeklappt', () => {
  const tree = { p1: ['i1', 'i2'], i1: ['i3'], i3: ['i4'] };
  assert.deepEqual(firstVisitCollapsed('p1', kidsIn(tree)), []);
  // genau an der Grenze: fünf Knoten, Grenze fünf
  assert.deepEqual(firstVisitCollapsed('p1', kidsIn(tree), 5), []);
});

test('Eine große Karte beginnt bis Ebene 2: Zugeklappt ist, was dort Kinder hat', () => {
  const tree = { p1: ['i1', 'i2'], i1: ['i3', 'i5'], i3: ['i4'], i2: ['i6'], i6: ['i7'], i7: ['i8'] };
  // neun Knoten, Grenze acht
  assert.deepEqual(firstVisitCollapsed('p1', kidsIn(tree), 8), ['i3', 'i6']);
  // Blätter der Ebene 2 (i5) und tiefere Knoten (i7) bleiben unberührt
});

test('Die Grenze gilt für die Zahl aller Knoten samt Wurzel', () => {
  const tree = { p1: [] };
  const hub = [];
  for (let n = 1; n < EXPAND_ALL_LIMIT; n += 1) hub.push(`i${n}`);
  tree.p1 = ['a'];
  tree.a = ['b'];
  tree.b = hub.slice(0, EXPAND_ALL_LIMIT - 3); // Wurzel + a + b + 147 = 150
  assert.deepEqual(firstVisitCollapsed('p1', kidsIn(tree)), []);
  tree.b = hub.slice(0, EXPAND_ALL_LIMIT - 2); // 151
  assert.deepEqual(firstVisitCollapsed('p1', kidsIn(tree)), ['b']);
});
