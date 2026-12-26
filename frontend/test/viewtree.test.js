// Die Sicht: was von der Karte gezeichnet wird (ganze Karte, Fokus-Ast, nur bestimmte Knoten).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildView, resolveFocus, shownSelection } from '../src/model/viewtree.js';
import { visibleChildren } from '../src/model/tree.js';
import { I, P, payloadOf, standard, treeOf } from './fixtures.js';

// Kinder wie die Steuerung sie liefert: sichtbar, in Baumreihenfolge.
const viewOf = (tree, options = {}, showClosed = true) => buildView({ tree, childrenOf: (key) => visibleChildren(tree, key, { showClosed }), ...options });

test('Ohne Angaben ist die Sicht die ganze Karte', () => {
  const tree = treeOf(standard());
  const view = viewOf(tree);
  assert.equal(view.rootKey, 'p1');
  assert.deepEqual(view.kidsOf('p1'), visibleChildren(tree, 'p1', { showClosed: true }));
  assert.deepEqual(view.kidsOf('i11'), ['i12', 'i13', 'i14']);
  assert.equal(view.parentOf('i12'), 'i11');
  assert.equal(view.parentOf('p1'), null);
  assert.equal(view.node('i12'), tree.nodes.get('i12'));
  assert.equal(view.has('i15'), true);
  assert.equal(view.has('i999'), false);
  assert.equal(view.keys().length, tree.nodes.size);
  assert.equal(view.keys()[0], 'p1');
});

test('Die Reihenfolge von keys() ist die Lesereihenfolge: Eltern vor Kindern, Geschwister der Reihe nach', () => {
  const tree = treeOf(payloadOf([P(1)], [I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 10 }), I(13, { parent_id: 11 }), I(20)]));
  assert.deepEqual(viewOf(tree).keys(), ['p1', 'i10', 'i11', 'i13', 'i12', 'i20']);
});

test('Was die Steuerung ausblendet (erledigte Tickets), gehört nicht zur Sicht', () => {
  const tree = treeOf(payloadOf([P(1)], [I(10), I(11, { parent_id: 10, closed: true, status_id: 5 }), I(12, { parent_id: 11, closed: true, status_id: 5 })]));
  const view = viewOf(tree, {}, false);
  assert.deepEqual(view.keys(), ['p1', 'i10']);
  assert.equal(view.has('i11'), false);
  assert.deepEqual(view.kidsOf('i11'), []);
});

test('keep beschränkt auf diese Knoten und ihre Vorfahren', () => {
  const tree = treeOf(standard());
  const view = viewOf(tree, { keep: new Set(['i15', 'i21']) });
  assert.deepEqual(view.keys(), ['p1', 'p2', 'i20', 'i21', 'i10', 'i11', 'i14', 'i15'].filter((key) => view.has(key)));
  assert.deepEqual(new Set(view.keys()), new Set(['p1', 'i10', 'i11', 'i14', 'i15', 'p2', 'i20', 'i21']));
  assert.deepEqual(view.kidsOf('i11'), ['i14']);
  assert.deepEqual(view.kidsOf('i15'), []);
  assert.equal(view.has('i12'), false);
  assert.equal(view.has('p3'), false);
});

test('keep ohne Treffer lässt nur die Wurzel; unbekannte Schlüssel stören nicht', () => {
  const tree = treeOf(standard());
  assert.deepEqual(viewOf(tree, { keep: new Set() }).keys(), ['p1']);
  assert.deepEqual(viewOf(tree, { keep: new Set(['i999']) }).keys(), ['p1']);
});

test('Fokus: Die Wurzel der Sicht ist der Fokus-Knoten', () => {
  const tree = treeOf(standard());
  const view = viewOf(tree, { focusKey: 'i11' });
  assert.equal(view.rootKey, 'i11');
  assert.equal(view.parentOf('i11'), null);
  assert.deepEqual(view.keys(), ['i11', 'i12', 'i13', 'i14', 'i15']);
  assert.equal(view.has('i10'), false);
  assert.equal(view.has('p1'), false);
  assert.equal(view.parentOf('i15'), 'i14');
});

test('Fokus und keep zusammen: nur Treffer im Ast, Vorfahren nur bis zur Wurzel der Sicht', () => {
  const tree = treeOf(standard());
  const view = viewOf(tree, { focusKey: 'i11', keep: new Set(['i15', 'i21', 'i10']) });
  assert.deepEqual(view.keys(), ['i11', 'i14', 'i15']);
});

test('Ein Fokus auf einen unbekannten Knoten fällt auf die ganze Karte zurück', () => {
  const tree = treeOf(standard());
  assert.equal(viewOf(tree, { focusKey: 'i999' }).rootKey, 'p1');
  assert.equal(viewOf(tree, { focusKey: null }).rootKey, 'p1');
});

test('Fokus: Außerhalb des Asts gehört nichts zur Sicht – auch nicht für node()', () => {
  const tree = treeOf(standard());
  const view = viewOf(tree, { focusKey: 'i11' });
  assert.equal(view.node('p1'), undefined);
  assert.equal(view.node('i10'), undefined);
  assert.equal(view.node('i12'), tree.nodes.get('i12'));
  assert.deepEqual(view.kidsOf('i10'), []);
});

test('resolveFocus: der Knoten selbst, sonst der nächste sichtbare Vorfahr, sonst die ganze Karte', () => {
  const tree = treeOf(standard());
  const all = () => true;
  assert.equal(resolveFocus(tree, 'i11', { visible: all }), 'i11');
  assert.equal(resolveFocus(tree, null, { visible: all }), null);
  assert.equal(resolveFocus(tree, 'i999', { visible: all }), null);       // gibt es nicht
  assert.equal(resolveFocus(tree, tree.rootKey, { visible: all }), null); // die Wurzel ist die ganze Karte
  // i12 liegt unter i11 unter i10: Ist i12 nicht sichtbar, gilt i11; ist auch das nicht sichtbar, i10 …
  assert.equal(resolveFocus(tree, 'i12', { visible: (key) => key !== 'i12' }), 'i11');
  assert.equal(resolveFocus(tree, 'i12', { visible: (key) => !['i12', 'i11'].includes(key) }), 'i10');
  // … und bleibt nur die Wurzel, ist es die ganze Karte.
  assert.equal(resolveFocus(tree, 'i12', { visible: (key) => key === tree.rootKey }), null);
  assert.equal(resolveFocus(tree, 'i12', { visible: () => false }), null);
});

// --- Auswahl und Sicht ---

test('Mehrfachauswahl: was die Karte nicht mehr zeigt, fällt heraus; der führende Knoten bleibt, wenn er noch dasteht', () => {
  const shown = new Set(['i10', 'i12', 'i30']);
  const isShown = (key) => shown.has(key);
  assert.deepEqual(shownSelection(['i10', 'i11', 'i30'], 'i30', isShown), { keys: ['i10', 'i30'], primary: 'i30' });
  // Fällt der führende Knoten weg, führt der letzte der verbliebenen.
  assert.deepEqual(shownSelection(['i10', 'i11', 'i30'], 'i11', isShown), { keys: ['i10', 'i30'], primary: 'i30' });
  assert.deepEqual(shownSelection(['i11', 'i12'], 'i11', isShown), { keys: ['i12'], primary: 'i12' });
});

test('Mehrfachauswahl: steht alles noch da, ist nichts zu tun', () => {
  assert.equal(shownSelection(['i10', 'i30'], 'i10', () => true), null);
});

test('Mehrfachauswahl: steht nichts mehr da, bleibt der führende Knoten allein gewählt (er wandert dann zum sichtbaren Vorfahren)', () => {
  assert.deepEqual(shownSelection(['i11', 'i13'], 'i13', () => false), { keys: ['i13'], primary: 'i13' });
});

test('Ein einzelner oder kein gewählter Knoten bleibt, wie er ist', () => {
  assert.equal(shownSelection(['i11'], 'i11', () => false), null);
  assert.equal(shownSelection([], null, () => false), null);
});
