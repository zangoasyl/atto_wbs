import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, visibleChildren } from '../src/model/tree.js';

const project = (id, parent_id = null, extra = {}) => ({ id, name: `P${id}`, identifier: `p${id}`, parent_id, closed: false, ...extra });
const issue = (id, extra = {}) => ({ id, project_id: 1, parent_id: null, subject: `T${id}`, closed: false, ...extra });
const payload = (projects, issues) => ({ root: `p${projects[0].id}`, projects, issues });

test('leeres Projekt: nur die Wurzel', () => {
  const tree = buildTree(payload([project(1)], []));
  assert.equal(tree.rootKey, 'p1');
  assert.equal(tree.nodes.size, 1);
  const root = tree.nodes.get('p1');
  assert.deepEqual(root.children, []);
  assert.equal(root.kind, 'project');
  assert.equal(root.parent, null);
  assert.equal(root.id, 1);
});

test('Ticket ohne Oberticket hängt am Projekt', () => {
  const tree = buildTree(payload([project(1)], [issue(5)]));
  const node = tree.nodes.get('i5');
  assert.equal(node.parent, 'p1');
  assert.equal(node.kind, 'issue');
  assert.equal(node.extParent, null);
  assert.equal(node.data.subject, 'T5');
  assert.deepEqual(tree.nodes.get('p1').children, ['i5']);
});

test('Ticket unter Ticket', () => {
  const tree = buildTree(payload([project(1)], [issue(1), issue(2, { parent_id: 1 })]));
  assert.equal(tree.nodes.get('i2').parent, 'i1');
  assert.deepEqual(tree.nodes.get('i1').children, ['i2']);
  assert.deepEqual(tree.nodes.get('p1').children, ['i1']);
});

test('Oberticket außerhalb der Karte: Ticket hängt am Projekt und merkt sich das Oberticket', () => {
  const tree = buildTree(payload([project(1)], [issue(7, { parent_id: 99 })]));
  const node = tree.nodes.get('i7');
  assert.equal(node.parent, 'p1');
  assert.equal(node.extParent, 99);
});

test('Unterprojekte stehen vor Tickets, Tickets nach Nummer', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [issue(3), issue(1)]));
  assert.deepEqual(tree.nodes.get('p1').children, ['p2', 'i1', 'i3']);
  assert.equal(tree.nodes.get('p2').parent, 'p1');
});

test('Unterprojekte behalten die gelieferte Reihenfolge', () => {
  const tree = buildTree(payload([project(1), project(9, 1), project(4, 1)], []));
  assert.deepEqual(tree.nodes.get('p1').children, ['p9', 'p4']);
});

test('Ticket eines Unterprojekts hängt an dessen Knoten', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [issue(4, { project_id: 2 })]));
  assert.equal(tree.nodes.get('i4').parent, 'p2');
});

test('Ticket mit unbekanntem Projekt geht nicht verloren, sondern hängt an der Wurzel', () => {
  const tree = buildTree(payload([project(1)], [issue(4, { project_id: 77 })]));
  assert.equal(tree.nodes.get('i4').parent, 'p1');
});

test('showClosed true zeigt alles', () => {
  const tree = buildTree(payload([project(1)], [issue(1), issue(2, { closed: true })]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: true }), ['i1', 'i2']);
});

test('showClosed false blendet erledigte aus', () => {
  const tree = buildTree(payload([project(1)], [issue(1), issue(2, { closed: true })]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['i1']);
});

test('showClosed false behält ein erledigtes Ticket mit offenem Nachfahren', () => {
  const tree = buildTree(payload([project(1)], [
    issue(1, { closed: true }),
    issue(2, { parent_id: 1, closed: true }),
    issue(3, { parent_id: 2 }),
    issue(4, { parent_id: 1, closed: true }),
  ]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['i1']);
  assert.deepEqual(visibleChildren(tree, 'i1', { showClosed: false }), ['i2']);
  assert.deepEqual(visibleChildren(tree, 'i2', { showClosed: false }), ['i3']);
});

test('showClosed false behält ein erledigtes Ticket mit ungespeicherter Änderung', () => {
  const tree = buildTree(payload([project(1)], [
    issue(1), issue(2, { closed: true, state: 'changed' }), issue(3, { closed: true, state: 'deleted' }), issue(4, { closed: true }),
  ]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['i1', 'i2', 'i3']);
});

test('showClosed false behält auch den erledigten Weg zu einem ungespeichert geänderten Ticket', () => {
  const tree = buildTree(payload([project(1)], [
    issue(1, { closed: true }), issue(2, { parent_id: 1, closed: true, state: 'changed' }), issue(3, { parent_id: 1, closed: true }),
  ]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['i1']);
  assert.deepEqual(visibleChildren(tree, 'i1', { showClosed: false }), ['i2']);
});

test('Projektknoten bleiben auch ohne offene Tickets sichtbar', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [issue(1, { project_id: 2, closed: true })]));
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['p2']);
  assert.deepEqual(visibleChildren(tree, 'p2', { showClosed: false }), []);
});

test('tiefe Kette mit 300 Ebenen', () => {
  const issues = [];
  for (let i = 1; i <= 300; i++) issues.push(issue(i, { parent_id: i > 1 ? i - 1 : null, closed: i < 300 }));
  const tree = buildTree(payload([project(1)], issues));
  assert.equal(tree.nodes.get('i300').parent, 'i299');
  assert.deepEqual(visibleChildren(tree, 'p1', { showClosed: false }), ['i1']);
});

// --- Etappe 2: Schlüssel, Zustände und Hilfen für das Bearbeiten ---

import { descendants, isDescendant, depthOf, projectIdOf, carriedAlong, foreignProject } from '../src/model/tree.js';

test('Ticket mit eigenem Schlüssel und Elternschlüssel', () => {
  const tree = buildTree(payload([project(1)], [
    issue(1),
    { ...issue(2), key: 'i2', parent_key: 'n1' },
    { id: null, key: 'n1', parent_key: 'i1', project_id: 1, subject: 'Neu', closed: false, state: 'new', changed: [], held: null },
  ]));
  assert.equal(tree.nodes.get('n1').parent, 'i1');
  assert.equal(tree.nodes.get('n1').id, null);
  assert.equal(tree.nodes.get('i2').parent, 'n1');
  assert.deepEqual(tree.nodes.get('i1').children, ['n1']);
});

test('neue Tickets stehen hinter den bestehenden, in der Reihenfolge ihres Anlegens', () => {
  const fresh = (n) => ({ id: null, key: `n${n}`, parent_key: 'p1', project_id: 1, subject: '', closed: false, state: 'new' });
  const tree = buildTree(payload([project(1)], [fresh(10), fresh(2), issue(7), issue(3)]));
  assert.deepEqual(tree.nodes.get('p1').children, ['i3', 'i7', 'n2', 'n10']);
});

test('Elternschlüssel auf Projektknoten löst vom Oberticket', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [issue(1), { ...issue(2, { parent_id: 1 }), parent_key: 'p2' }]));
  assert.equal(tree.nodes.get('i2').parent, 'p2');
  assert.equal(tree.nodes.get('i2').extParent, null);
});

test('unbekannter Elternschlüssel: Ticket hängt an seinem Projekt', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [{ ...issue(2, { project_id: 2 }), parent_key: 'n99' }]));
  assert.equal(tree.nodes.get('i2').parent, 'p2');
});

test('Zustand, geänderte Felder und zurückgehaltenes Ergebnis stehen am Knoten', () => {
  const held = { status: 'conflict' };
  const tree = buildTree(payload([project(1)], [{ ...issue(1), state: 'changed', changed: ['subject'], held }, issue(2)]));
  assert.equal(tree.nodes.get('i1').state, 'changed');
  assert.deepEqual(tree.nodes.get('i1').changed, ['subject']);
  assert.equal(tree.nodes.get('i1').held, held);
  assert.equal(tree.nodes.get('i2').state, null);
  assert.deepEqual(tree.nodes.get('i2').changed, []);
  assert.equal(tree.nodes.get('i2').held, null);
});

test('gelöschter Knoten: er und alles darunter gilt als entfernt', () => {
  const tree = buildTree(payload([project(1)], [
    { ...issue(1), state: 'deleted' }, issue(2, { parent_id: 1 }), issue(3, { parent_id: 2 }), issue(4),
  ]));
  assert.equal(tree.nodes.get('i1').removed, true);
  assert.equal(tree.nodes.get('i2').removed, true);
  assert.equal(tree.nodes.get('i3').removed, true);
  assert.equal(tree.nodes.get('i4').removed, false);
  assert.equal(tree.nodes.get('p1').removed, false);
});

test('Nachfahren, Tiefe und Projekt eines Knotens', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [
    issue(1), issue(2, { parent_id: 1 }), issue(3, { parent_id: 2 }), issue(4, { project_id: 2 }),
  ]));
  assert.deepEqual(descendants(tree, 'i1'), ['i2', 'i3']);
  assert.deepEqual(descendants(tree, 'i3'), []);
  assert.equal(isDescendant(tree, 'i3', 'i1'), true);
  assert.equal(isDescendant(tree, 'i1', 'i3'), false);
  assert.equal(isDescendant(tree, 'i1', 'i1'), false);
  assert.equal(depthOf(tree, 'p1'), 0);
  assert.equal(depthOf(tree, 'i3'), 3);
  assert.equal(projectIdOf(tree, 'p2'), 2);
  assert.equal(projectIdOf(tree, 'i4'), 2);
  assert.equal(projectIdOf(tree, 'i3'), 1);
});

test('mitwandernde Nachfahren: nur die ununterbrochene Kette im selben Projekt', () => {
  const tree = buildTree(payload([project(1), project(2, 1), project(3, 1)], [
    issue(10), issue(11, { parent_id: 10 }), issue(12, { parent_id: 11 }),
    issue(13, { parent_id: 11, project_id: 2 }),
    issue(14, { parent_id: 11, project_id: 3 }), issue(15, { parent_id: 14 }),
  ]));
  assert.deepEqual(carriedAlong(tree, 'i10'), ['i11', 'i12']);
  assert.deepEqual(carriedAlong(tree, 'i14'), []);
  assert.deepEqual(carriedAlong(tree, 'i12'), []);
});

test('ein Kreis wird an dem Ticket aufgelöst, dessen Umhängen ihn schließt', () => {
  // In Redmine hängt 11 unter 10; die Auflage will 10 unter 11.
  const tree = buildTree(payload([project(1)], [
    issue(10, { key: 'i10', parent_key: 'i11' }), issue(11, { parent_id: 10 }), issue(12, { parent_id: 11 }),
  ]));
  assert.equal(tree.nodes.get('i10').parent, 'p1');
  assert.deepEqual(tree.nodes.get('p1').children, ['i10']);
  assert.deepEqual(descendants(tree, 'p1'), ['i10', 'i11', 'i12']);
});

test('ein Kreis ohne eigenes Umhängen landet am Projekt', () => {
  const tree = buildTree(payload([project(1), project(2, 1)], [
    issue(10, { parent_id: 11, project_id: 2 }), issue(11, { parent_id: 10, project_id: 2 }), issue(12),
  ]));
  assert.deepEqual(descendants(tree, 'p1').sort(), ['i10', 'i11', 'i12', 'p2']);
  assert.equal(tree.nodes.get('i10').parent, 'p2');
  assert.equal(tree.nodes.get('i11').parent, 'i10');
});

test('foreignProject: nennt das Projekt eines Tickets, das unter einem Knoten eines anderen Projekts hängt', () => {
  const projects = [{ id: 1, name: 'Haupt', parent_id: null }, { id: 2, name: 'Lager', parent_id: 1 }];
  const ticket = (id, project_id, parent_id = null) => ({ id, project_id, parent_id, subject: `T${id}`, status_id: 1, closed: false });
  const tree = buildTree({
    root: 'p1', projects,
    issues: [ticket(10, 1), ticket(11, 2, 10), ticket(12, 2, 11), ticket(13, 1, 12), ticket(20, 2), ticket(21, 2, 20)],
  });
  assert.equal(foreignProject(tree, 'i10'), null); // im eigenen Projekt
  assert.equal(foreignProject(tree, 'i11'), 2);    // Lager-Ticket unter einem Haupt-Ticket
  assert.equal(foreignProject(tree, 'i12'), null); // gleiches Projekt wie sein Oberticket
  assert.equal(foreignProject(tree, 'i13'), 1);    // wieder Haupt, unter einem Lager-Ticket
  assert.equal(foreignProject(tree, 'i20'), null); // direkt am eigenen Projektknoten
  assert.equal(foreignProject(tree, 'p2'), null);
  assert.equal(foreignProject(tree, 'i99'), null);
});

test('foreignProject: Ein Ticket, dessen Projektknoten fehlt, hängt an der Wurzel und nennt sein Projekt', () => {
  const tree = buildTree({
    root: 'p1', projects: [{ id: 1, name: 'Haupt', parent_id: null }],
    issues: [{ id: 5, project_id: 7, parent_id: null, subject: 'Fremd', status_id: 1, closed: false }],
  });
  assert.equal(foreignProject(tree, 'i5'), 7);
});

test('Ein Oberticket, das wegen der Ladegrenze fehlt, ist als „nicht geladen“ gekennzeichnet – nicht als außerhalb der Karte', () => {
  const tree = buildTree({
    ...payload([project(1)], [issue(8, { parent_id: 7 }), issue(9, { parent_id: 99 }), issue(10, { parent_id: 6 }), issue(11, { parent_id: 8 })]),
    omitted_parents: { 7: true, 6: false }, // 7 ist erledigt, 6 fiel dem Abschneiden zum Opfer
  });
  assert.equal(tree.nodes.get('i8').extParent, 7);
  assert.equal(tree.nodes.get('i8').extOmitted, 'closed');
  assert.equal(tree.nodes.get('i10').extOmitted, 'cut');
  assert.equal(tree.nodes.get('i9').extParent, 99);
  assert.equal(tree.nodes.get('i9').extOmitted, null); // liegt wirklich außerhalb
  assert.equal(tree.nodes.get('i11').extOmitted, null); // Oberticket ist da
  assert.equal(tree.nodes.get('p1').extOmitted, null);
  // Ohne die Angabe (kleine Karte) bleibt alles wie bisher.
  assert.equal(buildTree(payload([project(1)], [issue(8, { parent_id: 7 })])).nodes.get('i8').extOmitted, null);
});
