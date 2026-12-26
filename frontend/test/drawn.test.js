// Rechnungen rund um eine Zeichnung: Zähler einer Sicht, die wandernde Auswahl, die Ausdehnung samt Rahmen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundsWithFrames, countBelow, drawnAncestor, keysBelow, leavesBelow, shownIssues, warningTotals } from '../src/model/drawn.js';
import { buildView } from '../src/model/viewtree.js';
import { visibleChildren } from '../src/model/tree.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

// p1 ─ i10 ─ i11 ─ i13
//         └ i12
//    └ i20
const tree = treeOf(payloadOf([P(1)], [I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 10 }), I(13, { parent_id: 11 }), I(20)]));
const viewOf = (options = {}) => buildView({ tree, childrenOf: (key) => visibleChildren(tree, key, { showClosed: true }), ...options });

test('shownIssues: die Daten der Tickets der Sicht, ohne Projekte', () => {
  assert.deepEqual(shownIssues(viewOf()).map((data) => data.id), [10, 11, 13, 12, 20]);
  assert.deepEqual(shownIssues(viewOf({ focusKey: 'i11' })).map((data) => data.id), [11, 13]);
  assert.deepEqual(shownIssues(viewOf({ keep: new Set(['i12']) })).map((data) => data.id), [10, 12]);
});

test('countBelow und keysBelow: alle Nachfahren, gleich wie tief', () => {
  const view = viewOf();
  assert.equal(countBelow(view, 'p1'), 5);
  assert.equal(countBelow(view, 'i10'), 3);
  assert.equal(countBelow(view, 'i13'), 0);
  assert.deepEqual(keysBelow(view.kidsOf, 'i10').sort(), ['i11', 'i12', 'i13']);
  assert.deepEqual(keysBelow(view.kidsOf, 'i20'), []);
  assert.equal(keysBelow(view.kidsOf, 'p1').length, countBelow(view, 'p1'));
});

test('leavesBelow: die Blätter eines Asts; ein Blatt zählt sich selbst', () => {
  const view = viewOf();
  assert.equal(leavesBelow(view, 'p1'), 3); // i13, i12, i20
  assert.equal(leavesBelow(view, 'i10'), 2);
  assert.equal(leavesBelow(view, 'i20'), 1);
});

test('warningTotals: zählt Knoten mit Warnung und jede Regel – nur für das, was die Sicht zeigt', () => {
  const byNode = new Map([['i10', ['overdue']], ['i13', ['overdue', 'stale']], ['i20', ['unassigned']], ['i12', []], ['i99', ['blocked']]]);
  assert.deepEqual(warningTotals(viewOf(), byNode), { totals: { overdue: 2, stale: 1, unassigned: 1 }, count: 3 });
  assert.deepEqual(warningTotals(viewOf({ focusKey: 'i11' }), byNode), { totals: { overdue: 1, stale: 1 }, count: 1 });
  assert.deepEqual(warningTotals(viewOf(), new Map()), { totals: {}, count: 0 });
});

test('drawnAncestor: der nächste gezeichnete Vorfahr – in der Sicht gesucht, außerhalb von ihr im Baum', () => {
  const view = viewOf();
  const only = (...keys) => (key) => keys.includes(key);
  // i11 ist zugeklappt: i13 steht nicht da
  assert.equal(drawnAncestor('i13', { drawn: only('p1', 'i10', 'i11', 'i12', 'i20'), view, nodes: tree.nodes }), 'i11');
  // i10 ist zugeklappt
  assert.equal(drawnAncestor('i13', { drawn: only('p1', 'i10', 'i20'), view, nodes: tree.nodes }), 'i10');
  // Der Knoten gehört nicht zur Sicht (Fokus auf einen anderen Ast): über den Baum bis zu etwas Gezeichnetem – oder nichts
  const branch = viewOf({ focusKey: 'i11' });
  assert.equal(drawnAncestor('i12', { drawn: only('i11', 'i13'), view: branch, nodes: tree.nodes }), null);
  assert.equal(drawnAncestor('i12', { drawn: only('p1', 'i10'), view: branch, nodes: tree.nodes }), 'i10');
  // Was gezeichnet ist, bleibt
  assert.equal(drawnAncestor('i12', { drawn: only('i12'), view, nodes: tree.nodes }), 'i12');
});

test('drawnAncestor endet auch in einem Kreis', () => {
  const nodes = new Map([['a', { parent: 'b' }], ['b', { parent: 'a' }]]);
  const view = { has: () => false, parentOf: () => null };
  assert.equal(drawnAncestor('a', { drawn: () => false, view, nodes }), null);
});

test('boundsWithFrames: Rahmen dehnen die Karte, ihre Beschriftung ragt um die halbe Höhe nach oben', () => {
  const bounds = { x: 0, y: 0, w: 100, h: 50 };
  assert.deepEqual(boundsWithFrames(bounds, [], 14), bounds);
  // ganz innen: nichts ändert sich
  assert.deepEqual(boundsWithFrames(bounds, [{ x: 10, y: 10, w: 20, h: 20 }], 14), bounds);
  // oben bündig: nur die Beschriftung ragt hinaus
  assert.deepEqual(boundsWithFrames(bounds, [{ x: 10, y: 0, w: 20, h: 20 }], 14), { x: 0, y: -7, w: 100, h: 57 });
  // links und unten hinaus, zwei Rahmen
  assert.deepEqual(
    boundsWithFrames(bounds, [{ x: -6, y: 10, w: 20, h: 20 }, { x: 90, y: 40, w: 16, h: 16 }], 14),
    { x: -6, y: 0, w: 112, h: 56 },
  );
});
