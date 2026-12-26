import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../src/model/tree.js';
import { emptyOverlay, moveNode } from '../src/model/overlay.js';
import {
  canSaveLayout, entryFor, orderedChildren, placeNode, resetPosition, insertNode, resetLayout, discardLayout,
  layoutChangeCount, layoutChangedKeys, layoutChanges, rebaseLayout, carryOnLayout,
} from '../src/model/arrange.js';
import { MAX_OFFSET } from '../src/layout/mindmap.js';
import { P, I, payloadOf, treeOf } from './fixtures.js';

// Projekt 1 mit Unterprojekt 2.
//   10 ─ 11, 12, 13      20 (Projekt 2)      30, 31, 32 direkt unter der Wurzel
const data = (nodes = {}, can_save = true) => ({
  ...payloadOf([P(1), P(2, 1)], [
    I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 10 }), I(13, { parent_id: 10 }),
    I(20, { project_id: 2 }), I(30), I(31), I(32),
  ]),
  layout: { can_save, nodes },
});
const E = (parent, extra = {}) => ({ parent, pos: null, side: null, rank: null, ...extra });
// Eine Änderung in der Auflage: nur die Felder, die vom geladenen Stand abweichen.
const C = (parent, extra = {}) => ({ parent, ...extra });
const baseParent = (payload) => {
  const base = buildTree(payload);
  return (key) => base.nodes.get(key)?.parent ?? null;
};

test('canSaveLayout liest das Recht aus den Kartendaten', () => {
  assert.equal(canSaveLayout(data()), true);
  assert.equal(canSaveLayout(data({}, false)), false);
  assert.equal(canSaveLayout(payloadOf([P(1)], [])), false);
});

test('entryFor: der geladene Eintrag gilt nur unter seinem Elternknoten', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }), i12: E('i99', { pos: [1, 1] }) });
  const tree = treeOf(payload);
  assert.deepEqual(entryFor(payload, emptyOverlay(), tree, 'i11'), E('i10', { pos: [80, 20] }));
  assert.equal(entryFor(payload, emptyOverlay(), tree, 'i12'), null);
  assert.equal(entryFor(payload, emptyOverlay(), tree, 'i13'), null);
  assert.equal(entryFor(payload, emptyOverlay(), tree, 'p1'), null);
  assert.equal(entryFor(payload, emptyOverlay(), tree, 'gibt-es-nicht'), null);
});

test('entryFor: nach dem Umhängen in der Karte gilt der alte Eintrag nicht mehr', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }) });
  const moved = moveNode(emptyOverlay(), treeOf(payload), payload, 'i11', 'i30');
  assert.equal(entryFor(payload, moved, treeOf(payload, moved), 'i11'), null);
});

test('entryFor: die Auflage geht vor, null verdeckt den geladenen Eintrag, ein fremder Elternknoten zählt nicht', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }) });
  const tree = treeOf(payload);
  assert.deepEqual(entryFor(payload, { ...emptyOverlay(), layout: { i11: E('i10', { rank: 4 }) } }, tree, 'i11'), E('i10', { rank: 4 }));
  assert.equal(entryFor(payload, { ...emptyOverlay(), layout: { i11: null } }, tree, 'i11'), null);
  // für einen früheren Elternknoten gemacht: Der geladene Eintrag gilt weiter
  assert.deepEqual(entryFor(payload, { ...emptyOverlay(), layout: { i11: E('i30', { rank: 4 }) } }, tree, 'i11'), E('i10', { pos: [80, 20] }));
});

test('orderedChildren: Rang zuerst, der Rest wie bisher', () => {
  const payload = data({ i13: E('i10', { rank: 0 }), i12: E('i10', { rank: 1 }) });
  assert.deepEqual(orderedChildren(payload, emptyOverlay(), treeOf(payload), 'i10'), ['i13', 'i12', 'i11']);
  assert.deepEqual(orderedChildren(data(), emptyOverlay(), treeOf(data()), 'i10'), ['i11', 'i12', 'i13']);
  assert.deepEqual(orderedChildren(data(), emptyOverlay(), treeOf(data()), 'x'), []);
});

test('placeNode: legt einen Knoten frei ab und lässt die alte Auflage unberührt', () => {
  const payload = data();
  const tree = treeOf(payload);
  const before = emptyOverlay();
  const after = placeNode(before, payload, tree, 'i12', { pos: [140, -60] });
  assert.deepEqual(after.layout, { i12: C('i10', { pos: [140, -60] }) });
  assert.deepEqual(before.layout, {});
  assert.deepEqual(entryFor(payload, after, tree, 'i12').pos, [140, -60]);
});

test('placeNode: behält Rang und Seite, die Seite zählt nur bei Kindern der Wurzel', () => {
  const payload = data({ i12: E('i10', { rank: 2, side: 'L' }) });
  const tree = treeOf(payload);
  const after = placeNode(emptyOverlay(), payload, tree, 'i12', { pos: [10, 10], side: 'R' });
  assert.deepEqual(after.layout.i12, C('i10', { pos: [10, 10] }));
  assert.deepEqual(entryFor(payload, after, tree, 'i12'), E('i10', { pos: [10, 10], rank: 2, side: 'L' }));
  const main = placeNode(emptyOverlay(), payload, tree, 'i30', { pos: [10, 10], side: 'L' });
  assert.deepEqual(main.layout.i30, C('p1', { pos: [10, 10], side: 'L' }));
});

test('placeNode: bei Kindern der Wurzel bleiben die übrigen auf ihrer Seite', () => {
  const payload = data({ i31: E('p1', { side: 'L' }) });
  const tree = treeOf(payload);
  const sides = { p2: 'R', i10: 'R', i30: 'R', i31: 'L', i32: 'L' };
  const after = placeNode(emptyOverlay(), payload, tree, 'i30', { pos: [60, 0], side: 'L', sides });
  assert.deepEqual(after.layout, {
    i30: C('p1', { pos: [60, 0], side: 'L' }),
    p2: C('p1', { side: 'R' }), i10: C('p1', { side: 'R' }), i32: C('p1', { side: 'L' }),
  });
  // weiter unten wird nichts festgehalten
  assert.deepEqual(Object.keys(placeNode(emptyOverlay(), payload, tree, 'i12', { pos: [1, 1], sides }).layout), ['i12']);
});

test('placeNode: unbrauchbare Position, Wurzel und unbekannter Knoten ändern nichts', () => {
  const payload = data();
  const tree = treeOf(payload);
  const before = emptyOverlay();
  assert.equal(placeNode(before, payload, tree, 'i12', { pos: [NaN, 1] }), before);
  assert.equal(placeNode(before, payload, tree, 'i12', { pos: null }), before);
  assert.equal(placeNode(before, payload, tree, 'p1', { pos: [1, 1] }), before);
  assert.equal(placeNode(before, payload, tree, 'i99', { pos: [1, 1] }), before);
});

test('placeNode: zurück auf den gespeicherten Stand ist keine Änderung mehr', () => {
  const payload = data({ i12: E('i10', { pos: [50, 50] }) });
  const tree = treeOf(payload);
  const moved = placeNode(emptyOverlay(), payload, tree, 'i12', { pos: [90, 90] });
  const back = placeNode(moved, payload, tree, 'i12', { pos: [50, 50] });
  assert.deepEqual(back.layout, {});
  assert.equal(layoutChangeCount(payload, back, tree), 0);
  const same = placeNode(moved, payload, tree, 'i12', { pos: [90, 90] });
  assert.equal(same, moved);
});

test('resetPosition: der Knoten reiht sich wieder ein, Rang und Seite bleiben', () => {
  const payload = data({ i12: E('i10', { pos: [50, 50], rank: 1 }), i13: E('i10', { pos: [9, 9] }) });
  const tree = treeOf(payload);
  const after = resetPosition(emptyOverlay(), payload, tree, 'i12');
  assert.deepEqual(after.layout, { i12: C('i10', { pos: null }) });
  assert.deepEqual(entryFor(payload, after, tree, 'i12'), E('i10', { rank: 1 }));
  // auch ohne Rang und Seite geht nur die Position weg; was andere inzwischen ergänzt haben, bleibt
  const bare = resetPosition(emptyOverlay(), payload, tree, 'i13');
  assert.deepEqual(bare.layout, { i13: C('i10', { pos: null }) });
  assert.equal(entryFor(payload, bare, tree, 'i13'), null);
  // ein nur in der Auflage frei platzierter Knoten verschwindet aus ihr
  const placed = placeNode(emptyOverlay(), payload, tree, 'i11', { pos: [5, 5] });
  assert.deepEqual(resetPosition(placed, payload, tree, 'i11').layout, {});
  // nichts zurückzusetzen
  const before = emptyOverlay();
  assert.equal(resetPosition(before, payload, tree, 'i30'), before);
});

test('insertNode: sortiert unter den Geschwistern um und vergibt allen einen Rang', () => {
  const payload = data();
  const tree = treeOf(payload);
  const after = insertNode(emptyOverlay(), payload, tree, 'i13', 'i11');
  assert.deepEqual(after.layout, { i13: C('i10', { rank: 0 }), i11: C('i10', { rank: 1 }), i12: C('i10', { rank: 2 }) });
  assert.deepEqual(orderedChildren(payload, after, tree, 'i10'), ['i13', 'i11', 'i12']);
  const end = insertNode(after, payload, tree, 'i13', null);
  assert.deepEqual(orderedChildren(payload, end, tree, 'i10'), ['i11', 'i12', 'i13']);
});

test('insertNode: an derselben Stelle ändert nichts', () => {
  const payload = data();
  const tree = treeOf(payload);
  const before = emptyOverlay();
  assert.equal(insertNode(before, payload, tree, 'i12', 'i13'), before);
  assert.equal(insertNode(before, payload, tree, 'i13', null), before);
  assert.equal(insertNode(before, payload, tree, 'i12', 'i12'), before);
  assert.equal(insertNode(before, payload, tree, 'p1', null), before);
});

test('insertNode: ein frei platzierter Knoten kehrt an die Stelle in den Stapel zurück', () => {
  const payload = data({ i12: E('i10', { pos: [50, 50] }) });
  const tree = treeOf(payload);
  const after = insertNode(emptyOverlay(), payload, tree, 'i12', 'i13');
  assert.deepEqual(after.layout.i12, C('i10', { pos: null, rank: 1 }));
  assert.equal(entryFor(payload, after, tree, 'i12').pos, null);
});

test('insertNode: freie Positionen der Geschwister bleiben', () => {
  const payload = data({ i11: E('i10', { pos: [50, 50] }) });
  const tree = treeOf(payload);
  const after = insertNode(emptyOverlay(), payload, tree, 'i13', 'i12');
  assert.deepEqual(after.layout.i11, C('i10', { rank: 0 }));
  assert.deepEqual(entryFor(payload, after, tree, 'i11'), E('i10', { pos: [50, 50], rank: 0 }));
});

test('insertNode: nach dem Umhängen unter dem neuen Elternknoten', () => {
  const payload = data({ i30: E('p1', { rank: 5, side: 'L' }) });
  const moved = moveNode(emptyOverlay(), treeOf(payload), payload, 'i30', 'i10');
  const tree = treeOf(payload, moved);
  const after = insertNode(moved, payload, tree, 'i30', 'i12');
  assert.deepEqual(orderedChildren(payload, after, tree, 'i10'), ['i11', 'i30', 'i12', 'i13']);
  assert.deepEqual(after.layout.i30, C('i10', { rank: 1 }));
  assert.equal(after.edits.i30.parent, 'i10');
});

test('insertNode: unter der Wurzel bekommt der Knoten die Seite der Spalte, die übrigen bleiben', () => {
  const payload = data();
  const tree = treeOf(payload);
  const sides = { p2: 'R', i10: 'R', i30: 'R', i31: 'L', i32: 'L' };
  const after = insertNode(emptyOverlay(), payload, tree, 'i10', 'i32', { side: 'L', sides });
  assert.deepEqual(orderedChildren(payload, after, tree, 'p1'), ['p2', 'i30', 'i31', 'i10', 'i32']);
  assert.equal(after.layout.i10.side, 'L');
  assert.deepEqual(['p2', 'i30', 'i31', 'i32'].map((key) => after.layout[key].side), ['R', 'R', 'L', 'L']);
});

test('insertNode: nur die Seite wechseln ist eine Änderung', () => {
  const payload = data();
  const tree = treeOf(payload);
  const after = insertNode(emptyOverlay(), payload, tree, 'i32', null, { side: 'R' });
  assert.equal(after.layout.i32.side, 'R');
});

test('resetLayout: alle gespeicherten Einträge sollen weg, ungespeicherte fallen weg', () => {
  const payload = data({ i11: E('i10', { pos: [1, 1] }), i12: E('i99', { rank: 1 }) });
  const tree = treeOf(payload);
  const placed = placeNode(emptyOverlay(), payload, tree, 'i30', { pos: [5, 5] });
  assert.deepEqual(resetLayout(placed, payload).layout, { i11: null, i12: null });
  const clean = data();
  const before = emptyOverlay();
  assert.equal(resetLayout(before, clean), before);
});

test('discardLayout verwirft nur die Anordnung', () => {
  const payload = data();
  const tree = treeOf(payload);
  const moved = moveNode(emptyOverlay(), tree, payload, 'i30', 'i10');
  const placed = placeNode(moved, payload, treeOf(payload, moved), 'i11', { pos: [5, 5] });
  const after = discardLayout(placed);
  assert.deepEqual(after.layout, {});
  assert.deepEqual(after.edits, moved.edits);
  assert.equal(discardLayout(moved), moved);
});

test('layoutChanges: nur was vom gespeicherten Stand abweicht', () => {
  const payload = data({ i11: E('i10', { pos: [1, 1] }), i12: E('i10', { rank: 3 }) });
  const tree = treeOf(payload);
  let overlay = placeNode(emptyOverlay(), payload, tree, 'i13', { pos: [7, 7] });
  overlay = resetPosition(overlay, payload, tree, 'i11');
  assert.deepEqual(layoutChanges(payload, overlay, tree, baseParent(payload)), { i13: C('i10', { pos: [7, 7] }), i11: C('i10', { pos: null }) });
  assert.equal(layoutChangeCount(payload, overlay, tree), 2);
  assert.deepEqual(layoutChanges(payload, emptyOverlay(), tree, baseParent(payload)), {});
});

test('layoutChanges: neue Tickets und noch nicht gespeichertes Umhängen warten', () => {
  const payload = data();
  const moved = moveNode(emptyOverlay(), treeOf(payload), payload, 'i30', 'i10');
  const tree = treeOf(payload, moved);
  let overlay = insertNode(moved, payload, tree, 'i30', 'i11');
  overlay = { ...overlay, layout: { ...overlay.layout, n1: E('i10', { pos: [1, 1] }) } };
  const nodes = layoutChanges(payload, overlay, tree, baseParent(payload));
  assert.deepEqual(Object.keys(nodes).sort(), ['i11', 'i12', 'i13']);
  assert.equal(layoutChangeCount(payload, overlay, tree), 4); // i30 zählt als ungespeichert, n1 gibt es im Baum nicht
});

test('layoutChanges: ein Eintrag für einen früheren Elternknoten bewirkt nichts', () => {
  const payload = data();
  const tree = treeOf(payload);
  const placed = placeNode(emptyOverlay(), payload, tree, 'i11', { pos: [5, 5] });
  const moved = moveNode(placed, tree, payload, 'i11', 'i30');
  const after = treeOf(payload, moved);
  assert.equal(layoutChangeCount(payload, moved, after), 0);
  assert.deepEqual(layoutChanges(payload, moved, after, baseParent(payload)), {});
});

test('rebaseLayout: neue Schlüssel werden zu Nummern, Gespeichertes fällt weg', () => {
  const layout = { n1: E('i10', { pos: [1, 1] }), i11: E('n1', { rank: 0 }), i12: E('i10', { rank: 2 }), i13: null, i30: null, i77: E('p1', { rank: 1 }) };
  const fresh = data({ i12: E('i10', { rank: 2 }), i13: E('i10', { pos: [3, 3] }) });
  const renamed = (key) => (key === 'n1' ? 'i40' : key);
  const exists = (key) => key !== 'i77';
  assert.deepEqual(rebaseLayout(layout, fresh, renamed, exists), {
    i40: C('i10', { pos: [1, 1] }), i11: C('i40', { rank: 0 }), i13: null,
  });
  assert.deepEqual(rebaseLayout(undefined, fresh), {});
});

// --- Nur was die Person geändert hat (Befunde der Prüfung von Etappe 3) ---
// Die Auflage merkt je Knoten nur die geänderten Felder. So überschreibt
// Umsortieren keine Position, die inzwischen jemand anderes gespeichert hat.

test('Umsortieren merkt und sendet nur den Rang, nie Position oder Seite der Geschwister', () => {
  const payload = data();
  const tree = treeOf(payload);
  const sorted = insertNode(emptyOverlay(), payload, tree, 'i13', 'i12');
  const expected = { i11: { parent: 'i10', rank: 0 }, i13: { parent: 'i10', rank: 1 }, i12: { parent: 'i10', rank: 2 } };
  assert.deepEqual(sorted.layout, expected);
  assert.deepEqual(layoutChanges(payload, sorted, tree, baseParent(payload)), expected);
});

test('Hat inzwischen jemand ein Geschwister frei platziert, bleibt dessen Position beim Umsortieren stehen', () => {
  const stale = data();
  const sorted = insertNode(emptyOverlay(), stale, treeOf(stale), 'i13', 'i12');
  // Die Karte lädt neu (etwa nach dem Speichern von Tickets) und bringt die fremde Position mit.
  const fresh = data({ i11: E('i10', { pos: [60, 170] }) });
  const tree = treeOf(fresh);
  assert.deepEqual(entryFor(fresh, sorted, tree, 'i11'), E('i10', { pos: [60, 170], rank: 0 }));
  assert.deepEqual(layoutChanges(fresh, sorted, tree, baseParent(fresh)).i11, { parent: 'i10', rank: 0 });
});

test('Einen Hauptast bewegen hält bei den anderen nur die Seite fest', () => {
  const payload = data({ i31: E('p1', { pos: [200, 40] }) });
  const tree = treeOf(payload);
  const sides = { i10: 'R', p2: 'L', i30: 'R', i31: 'L', i32: 'R' };
  const placed = placeNode(emptyOverlay(), payload, tree, 'i30', { pos: [90, 10], side: 'R', sides });
  assert.deepEqual(placed.layout.i31, { parent: 'p1', side: 'L' });
  assert.deepEqual(placed.layout.i30, { parent: 'p1', pos: [90, 10], side: 'R' });
  assert.deepEqual(entryFor(payload, placed, tree, 'i31'), E('p1', { pos: [200, 40], side: 'L' }));
  assert.deepEqual(layoutChanges(payload, placed, tree, baseParent(payload)).i31, { parent: 'p1', side: 'L' });
});

test('Position zurücksetzen merkt nur die Position', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20], rank: 2 }) });
  const tree = treeOf(payload);
  const reset = resetPosition(emptyOverlay(), payload, tree, 'i11');
  assert.deepEqual(reset.layout, { i11: { parent: 'i10', pos: null } });
  assert.deepEqual(entryFor(payload, reset, tree, 'i11'), E('i10', { rank: 2 }));
  assert.deepEqual(layoutChanges(payload, reset, tree, baseParent(payload)), { i11: { parent: 'i10', pos: null } });
});

test('Was dem geladenen Stand schon entspricht, steht nicht in der Auflage', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }) });
  const tree = treeOf(payload);
  assert.deepEqual(placeNode(emptyOverlay(), payload, tree, 'i11', { pos: [80, 20] }).layout, {});
  const moved = placeNode(emptyOverlay(), payload, tree, 'i11', { pos: [10, 10] });
  assert.deepEqual(moved.layout, { i11: { parent: 'i10', pos: [10, 10] } });
  assert.deepEqual(placeNode(moved, payload, tree, 'i11', { pos: [80, 20] }).layout, {});
});

test('Ein Eintrag der Auflage für einen früheren Elternknoten verdeckt den gespeicherten nicht', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }) });
  const tree = treeOf(payload);
  // i11 wurde unter i30 eingereiht, das Umhängen danach verworfen: Es hängt wieder unter i10.
  const overlay = { ...emptyOverlay(), layout: { i11: { parent: 'i30', rank: 0 } } };
  assert.deepEqual(entryFor(payload, overlay, tree, 'i11'), E('i10', { pos: [80, 20] }));
  assert.equal(layoutChangeCount(payload, overlay, tree), 0);
  assert.deepEqual(layoutChanges(payload, overlay, tree, baseParent(payload)), {});
});

test('Ein geladener Eintrag für einen anderen Elternknoten zählt nicht als Grundlage', () => {
  // i11 hing früher unter i30 und hat von dort noch einen Eintrag.
  const payload = data({ i11: E('i30', { pos: [5, 5], rank: 3 }) });
  const tree = treeOf(payload);
  const placed = placeNode(emptyOverlay(), payload, tree, 'i11', { pos: [40, 40] });
  assert.deepEqual(placed.layout, { i11: { parent: 'i10', pos: [40, 40] } });
  assert.deepEqual(entryFor(payload, placed, tree, 'i11'), E('i10', { pos: [40, 40] }));
});

test('Ein ganzer Eintrag aus einem älteren Entwurf gilt weiter und überschreibt wie bisher', () => {
  const payload = data({ i11: E('i10', { pos: [80, 20] }) });
  const tree = treeOf(payload);
  const overlay = { ...emptyOverlay(), layout: { i11: E('i10', { rank: 4 }) } };
  assert.deepEqual(entryFor(payload, overlay, tree, 'i11'), E('i10', { rank: 4 }));
  assert.deepEqual(layoutChanges(payload, overlay, tree, baseParent(payload)), { i11: { parent: 'i10', pos: null, rank: 4 } });
});

test('rebaseLayout: Was der neue Stand schon enthält, fällt feldweise weg', () => {
  const layout = { i11: { parent: 'i10', rank: 0 }, i12: { parent: 'i10', rank: 2, pos: [9, 9] }, i13: { parent: 'i10', pos: null } };
  // Gespeichert und zusammengeführt: i11 trägt den Rang und die fremde Position; bei i12 fehlt die Position noch.
  const fresh = data({ i11: E('i10', { pos: [60, 170], rank: 0 }), i12: E('i10', { rank: 2 }) });
  assert.deepEqual(rebaseLayout(layout, fresh), { i12: { parent: 'i10', pos: [9, 9] } });
});

test('placeNode: weiter als MAX_OFFSET vom Elternknoten lässt sich nichts ablegen', () => {
  const payload = data();
  const tree = treeOf(payload);
  const placed = placeNode(emptyOverlay(), payload, tree, 'i12', { pos: [40729, -37208] });
  assert.deepEqual(placed.layout.i12.pos, [MAX_OFFSET, -MAX_OFFSET]);
  assert.equal(MAX_OFFSET, 5000);
});

// --- Einträge, die nur Farbe oder Symbole tragen (Etappe 6): parent ist null ---

const D = (extra = {}) => ({ parent: null, pos: null, side: null, rank: null, ...extra });

test('Ein Eintrag nur mit Farbe oder Symbolen ist keine Anordnung', () => {
  const payload = data({ i11: D({ color: 'red' }), p1: D({ icons: ['flag'] }), i12: E('i10', { rank: 0, color: 'blue' }) });
  const tree = treeOf(payload);
  assert.equal(entryFor(payload, emptyOverlay(), tree, 'i11'), null);
  assert.deepEqual(entryFor(payload, emptyOverlay(), tree, 'i12'), E('i10', { rank: 0 })); // Farbe ist nicht Teil des Platzes
});

test('„Neu anordnen“ lässt Einträge ohne Platz in Ruhe – Farbe und Symbole bleiben', () => {
  const only = data({ i11: D({ color: 'red' }), p1: D({ icons: ['flag'] }) });
  const empty = emptyOverlay();
  assert.equal(resetLayout(empty, only), empty); // nichts ist angeordnet
  const mixed = data({ i11: D({ color: 'red' }), i12: E('i10', { rank: 0, color: 'blue' }) });
  const reset = resetLayout(emptyOverlay(), mixed);
  assert.deepEqual(reset.layout, { i12: null });
  assert.deepEqual(layoutChangedKeys(mixed, reset, treeOf(mixed)), ['i12']);
  assert.deepEqual(layoutChanges(mixed, reset, treeOf(mixed), baseParent(mixed)), { i12: null });
});

test('Nach dem Speichern von „Neu anordnen“ bleibt für einen Eintrag nur mit Farbe nichts zu tun', () => {
  const after = data({ i12: D({ color: 'blue' }) }); // der Server hat den Platz gelöscht, die Farbe steht noch
  assert.deepEqual(rebaseLayout({ i12: null }, after), {});
  assert.equal(layoutChangeCount(after, { ...emptyOverlay(), layout: { i12: null } }, treeOf(after)), 0);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('insertNode: ein Hauptast, der auf seiner Seite an seine eigene Stelle zurückgelegt wird, ändert nichts', () => {
  const payload = { ...payloadOf([P(1)], [I(10), I(20), I(30), I(40)]), layout: { can_save: true, nodes: {} } };
  const tree = treeOf(payload);
  const before = emptyOverlay();
  const mains = orderedChildren(payload, before, tree, 'p1');
  assert.deepEqual(mains, ['i10', 'i20', 'i30', 'i40']);
  // Wie gezeichnet: abwechselnd rechts und links, keiner ist festgelegt.
  const sides = Object.fromEntries(mains.map((key, index) => [key, index % 2 ? 'L' : 'R']));
  const [first, second, third] = mains;
  // „Vor dem nächsten auf meiner Seite“ ist die eigene Stelle – auch wenn dazwischen einer von links steht.
  assert.equal(insertNode(before, payload, tree, first, third, { side: 'R', sides }), before);
  assert.equal(insertNode(before, payload, tree, third, null, { side: 'R', sides }), before);
  assert.equal(insertNode(before, payload, tree, second, mains[3], { side: 'L', sides }), before);
  // Auf die andere Seite gelegt oder auf der eigenen umsortiert: eine Änderung.
  assert.notEqual(insertNode(before, payload, tree, first, second, { side: 'L', sides }), before);
  assert.notEqual(insertNode(before, payload, tree, first, null, { side: 'R', sides }), before);
});

// --- Offener Ausgang: Was hinausging, steht vielleicht schon in Redmine ---

test('carryOnLayout: Ein angekommener Platz, der inzwischen zurückgenommen ist, wird zur Änderung zurück auf den Wert davor', () => {
  // Gesendet: i11 frei abgelegt (davor ohne Eintrag), i12 auf Rang 2 (davor frei abgelegt auf Rang 0).
  const was = { i12: E('i10', { pos: [5, 5], rank: 0 }) };
  const sent = { i11: C('i10', { pos: [80, 20] }), i12: C('i10', { rank: 2 }) };
  const arrived = data({ i11: E('i10', { pos: [80, 20] }), i12: E('i10', { pos: [5, 5], rank: 2 }) });
  // Alles zurückgenommen: Die Auflage ist leer, in Redmine steht das Gesendete.
  assert.deepEqual(carryOnLayout(emptyOverlay(), sent, was, arrived).layout, { i11: C('i10', { pos: null }), i12: C('i10', { rank: 0 }) });
  // Behalten: Die Auflage sagt schon, was gelten soll (rebaseLayout lässt fallen, was jetzt so gespeichert ist).
  const kept = { ...emptyOverlay(), layout: structuredClone(sent) };
  assert.equal(carryOnLayout(kept, sent, was, arrived), kept);
  // Eines behalten und weiterbewegt, eines zurückgenommen.
  const mixed = { ...emptyOverlay(), layout: { i11: C('i10', { pos: [90, 30] }) } };
  assert.deepEqual(carryOnLayout(mixed, sent, was, arrived).layout, { i11: C('i10', { pos: [90, 30] }), i12: C('i10', { rank: 0 }) });
  // Ein anderes Feld desselben Knotens geändert: Das zurückgenommene kommt dazu.
  const other = { ...emptyOverlay(), layout: { i11: C('i10', { rank: 4 }) } };
  assert.deepEqual(carryOnLayout(other, sent, was, arrived).layout.i11, C('i10', { rank: 4, pos: null }));
  // Nicht angekommen, oder jemand anderes hat den Knoten inzwischen anders gelegt: nichts zu tun.
  const untouched = emptyOverlay();
  assert.equal(carryOnLayout(untouched, sent, was, data(was)), untouched);
  assert.equal(carryOnLayout(untouched, sent, was, data({ i11: E('i10', { pos: [1, 1] }), i12: E('i10', { pos: [5, 5], rank: 7 }) })), untouched);
  // Der Knoten hängt inzwischen woanders (die Auflage ordnet ihn dort an), oder sein Eintrag soll ganz weg: Dabei bleibt es.
  for (const local of [C('i12', { rank: 0 }), null]) {
    const moved = { ...emptyOverlay(), layout: { i11: local } };
    assert.deepEqual(carryOnLayout(moved, { i11: sent.i11 }, was, arrived).layout, { i11: local });
  }
  // Ohne Vermerk bleibt alles, wie es ist.
  assert.equal(carryOnLayout(untouched, undefined, undefined, arrived), untouched);
});

test('carryOnLayout: „Neu anordnen“ kam an und ist zurückgenommen – der gespeicherte Eintrag wird wieder zur Änderung; Farbe und Symbole im Gesendeten zählen hier nicht', () => {
  const was = { i12: E('i10', { pos: [5, 5], rank: 0, color: 'red' }) };
  const gone = data({ i12: { parent: null, pos: null, side: null, rank: null, color: 'red' } }); // der Platz ist weg, die Farbe steht noch
  // null: der Eintrag soll weg. Mit neuer Farbe zugleich geht er als Eintrag mit leeren Feldern hinaus (siehe controller.js).
  for (const sent of [{ i12: null }, { i12: { parent: 'i10', pos: null, side: null, rank: null, color: 'green' } }]) {
    assert.deepEqual(carryOnLayout(emptyOverlay(), sent, was, gone).layout, { i12: C('i10', { pos: [5, 5], rank: 0 }) });
    // Soll er weiter weg, bleibt es dabei; kam das Löschen nicht an, steht er ohnehin noch da.
    const still = { ...emptyOverlay(), layout: { i12: null } };
    assert.equal(carryOnLayout(still, sent, was, gone), still);
    const asBefore = emptyOverlay();
    assert.equal(carryOnLayout(asBefore, sent, was, data(was)), asBefore);
  }
  // Nur Farbe oder Symbole gesendet: kein Platz, nichts zu tun.
  const untouched = emptyOverlay();
  assert.equal(carryOnLayout(untouched, { i12: { color: 'green' }, i11: { icons: [] } }, was, gone), untouched);
});
