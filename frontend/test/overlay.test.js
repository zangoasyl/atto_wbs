import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyOverlay, isEmpty, effectiveIssues, createIssue, setField, setFields, moveNode, detachNode, deleteNode, restoreNode,
  discardChange, canDiscard, resolveMine, resolveTheirs, canResolveTheirs, goneTargets, goneIssues, pendingChanges, toRequest, rebase,
  sentBases, carryOnEdits,
} from '../src/model/overlay.js';
import { P, I, payloadOf, standard, treeOf } from './fixtures.js';

const run = (payload, steps) => steps.reduce((overlay, step) => step(overlay, treeOf(payload, overlay)), emptyOverlay());
const move = (payload, key, target) => (overlay, tree) => moveNode(overlay, tree, payload, key, target);
const remove = (payload, key) => (overlay, tree) => deleteNode(overlay, tree, key, payload);
const field = (payload, key, name, value) => (overlay) => setField(overlay, payload, key, name, value);
const add = (payload, parent, subject) => (overlay, tree) => createIssue(overlay, tree, payload, parent, subject).overlay;
const request = (payload, overlay) => toRequest(payload, overlay, treeOf(payload, overlay)).changes;
const byKey = (changes, key) => changes.find((change) => (change.key || `i${change.id}`) === key);

// --- Grundzustand ---

test('leere Auflage ändert nichts', () => {
  const payload = standard();
  const overlay = emptyOverlay();
  assert.equal(isEmpty(overlay), true);
  const issues = effectiveIssues(payload, overlay);
  assert.equal(issues.length, payload.issues.length);
  assert.equal(issues[0].key, 'i10');
  assert.equal(issues[0].state, null);
  assert.deepEqual(issues[0].changed, []);
  assert.equal(issues[0].subject, 'T10');
  assert.deepEqual(request(payload, overlay), []);
  assert.deepEqual(pendingChanges(payload, overlay, treeOf(payload, overlay)), []);
});

test('Auflage ist reines JSON und bleibt bei Befehlen unverändert', () => {
  const payload = standard();
  const before = run(payload, [field(payload, 'i10', 'subject', 'Neu')]);
  const copy = JSON.parse(JSON.stringify(before));
  const after = run(payload, [() => before, move(payload, 'i30', 'i10'), remove(payload, 'i20'), add(payload, 'i10', 'X')]);
  assert.deepEqual(before, copy);
  assert.deepEqual(JSON.parse(JSON.stringify(after)), after);
  assert.notDeepEqual(after, before);
});

// --- Anlegen ---

test('neues Ticket unter einem Ticket', () => {
  const payload = standard();
  const { overlay, key } = createIssue(emptyOverlay(), treeOf(payload), payload, 'i10', 'Konzept');
  assert.equal(key, 'n1');
  assert.equal(isEmpty(overlay), false);
  const node = treeOf(payload, overlay).nodes.get('n1');
  assert.equal(node.parent, 'i10');
  assert.equal(node.state, 'new');
  assert.equal(node.data.subject, 'Konzept');
  assert.equal(node.data.project_id, 1);
  assert.equal(node.data.tracker_id, 1);
  assert.equal(node.data.closed, false);
  const second = createIssue(overlay, treeOf(payload, overlay), payload, 'n1');
  assert.equal(second.key, 'n2');
  assert.equal(treeOf(payload, second.overlay).nodes.get('n2').parent, 'n1');
  assert.equal(treeOf(payload, second.overlay).nodes.get('n2').data.subject, '');
});

test('neues Ticket unter einem Projektknoten nimmt dessen Projekt', () => {
  const payload = standard();
  const { overlay } = createIssue(emptyOverlay(), treeOf(payload), payload, 'p2', 'Im Unterprojekt');
  assert.equal(treeOf(payload, overlay).nodes.get('n1').data.project_id, 2);
  assert.equal(treeOf(payload, overlay).nodes.get('n1').parent, 'p2');
});

test('Tracker des neuen Tickets: der des Obertickets, sonst der erste erlaubte', () => {
  const payload = payloadOf([P(1, null, { trackers: [2, 3] })], [I(1, { tracker_id: 3 }), I(2, { tracker_id: 1 })]);
  assert.equal(createIssue(emptyOverlay(), treeOf(payload), payload, 'i1').overlay.created.n1.tracker_id, 3);
  assert.equal(createIssue(emptyOverlay(), treeOf(payload), payload, 'i2').overlay.created.n1.tracker_id, 2);
  assert.equal(createIssue(emptyOverlay(), treeOf(payload), payload, 'p1').overlay.created.n1.tracker_id, 2);
});

// --- Felder ---

test('Feld ändern markiert das Ticket, Zurücksetzen leert die Auflage', () => {
  const payload = standard();
  const changed = setField(emptyOverlay(), payload, 'i10', 'subject', 'Neu');
  const node = treeOf(payload, changed).nodes.get('i10');
  assert.equal(node.state, 'changed');
  assert.deepEqual(node.changed, ['subject']);
  assert.equal(node.data.subject, 'Neu');
  assert.equal(isEmpty(setField(changed, payload, 'i10', 'subject', 'T10')), true);
});

test('Feld eines neuen Tickets ändern', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'i10', ''), field(payload, 'n1', 'subject', 'Benannt')]);
  assert.equal(overlay.created.n1.subject, 'Benannt');
  assert.equal(treeOf(payload, overlay).nodes.get('n1').state, 'new');
});

test('geänderter Status bestimmt, ob das Ticket als erledigt gilt', () => {
  const payload = standard();
  const overlay = setField(emptyOverlay(), payload, 'i30', 'status_id', 5);
  assert.equal(treeOf(payload, overlay).nodes.get('i30').data.closed, true);
});

// --- Umhängen ---

test('Umhängen im selben Projekt ändert nur das Oberticket', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i30', 'i10')]);
  assert.deepEqual(overlay.edits, { i30: { parent: 'i10' } });
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i30').parent, 'i10');
  assert.deepEqual(tree.nodes.get('i30').changed, ['parent']);
});

test('Umhängen in ein anderes Projekt nimmt die Kette im selben Projekt mit', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20')]);
  // Gemerkt wird nur der Umzug; das Projekt ergibt sich aus dem Oberticket.
  assert.deepEqual(overlay.edits, { i10: { parent: 'i20' } });
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i10').parent, 'i20');
  assert.equal(tree.nodes.get('i10').data.project_id, 2);
  assert.equal(tree.nodes.get('i11').data.project_id, 2);
  assert.equal(tree.nodes.get('i12').data.project_id, 2);
  assert.deepEqual(tree.nodes.get('i10').changed, ['parent', 'project_id']);
  assert.deepEqual(tree.nodes.get('i11').changed, ['project_id']);
  assert.equal(tree.nodes.get('i13').data.project_id, 2); // war schon dort
  assert.equal(tree.nodes.get('i14').data.project_id, 3); // fremdes Projekt bleibt
  assert.equal(tree.nodes.get('i15').data.project_id, 1); // Kette bei 14 unterbrochen
});

test('Umhängen auf einen Projektknoten macht das Ticket zum obersten des Projekts', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i11', 'p2')]);
  assert.deepEqual(overlay.edits, { i11: { parent: 'p2' } });
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i11').parent, 'p2');
  assert.equal(tree.nodes.get('i11').data.project_id, 2);
  assert.equal(tree.nodes.get('i12').data.project_id, 2);
});

test('Zurückhängen an den alten Platz leert die Auflage', () => {
  const payload = standard();
  assert.equal(isEmpty(run(payload, [move(payload, 'i10', 'i20'), move(payload, 'i10', 'p1')])), true);
  assert.equal(isEmpty(run(payload, [move(payload, 'i11', 'p2'), move(payload, 'i11', 'i10')])), true);
});

test('Umhängen auf sich selbst oder einen Nachfahren ändert nichts', () => {
  const payload = standard();
  assert.equal(isEmpty(run(payload, [move(payload, 'i10', 'i12')])), true);
  assert.equal(isEmpty(run(payload, [move(payload, 'i10', 'i10')])), true);
  assert.equal(isEmpty(run(payload, [move(payload, 'p2', 'i10')])), true);
});

test('wer unter ein schon umgehängtes Ticket kommt, nimmt dessen neues Projekt', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20'), move(payload, 'i30', 'i10')]);
  assert.deepEqual(overlay.edits.i30, { parent: 'i10' });
  assert.equal(treeOf(payload, overlay).nodes.get('i30').data.project_id, 2);
});

test('zweimal weiterziehen: fremde Unteraufgaben bleiben, wo Redmine sie lässt', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20'), move(payload, 'i10', 'p3')]);
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i10').data.project_id, 3);
  assert.equal(tree.nodes.get('i12').data.project_id, 3);
  assert.equal(tree.nodes.get('i13').data.project_id, 2); // lag nie im Projekt seines Obertickets
});

test('umgehängtes Ticket nimmt immer das Projekt des neuen Obertickets', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i13', 'i30')]);
  assert.equal(treeOf(payload, overlay).nodes.get('i13').data.project_id, 1);
});

test('neues Ticket umhängen: Oberticket, Projekt und Tracker folgen', () => {
  const payload = payloadOf([P(1), P(2, 1, { trackers: [5] })], [I(1), I(2, { project_id: 2, tracker_id: 5 })]);
  const overlay = run(payload, [add(payload, 'i1', 'Neu'), add(payload, 'n1', 'Darunter'), move(payload, 'n1', 'i2')]);
  assert.deepEqual(overlay.created.n1, { parent: 'i2', subject: 'Neu', tracker_id: 5 });
  assert.equal(overlay.created.n2.tracker_id, 5);
  assert.deepEqual(overlay.edits, {});
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('n1').data.project_id, 2);
  assert.equal(tree.nodes.get('n2').data.project_id, 2);
});

test('Tausch von Ober- und Unterticket', () => {
  const payload = payloadOf([P(1)], [I(1), I(2, { parent_id: 1 })]);
  const overlay = run(payload, [move(payload, 'i2', 'p1'), move(payload, 'i1', 'i2')]);
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i2').parent, 'p1');
  assert.equal(tree.nodes.get('i1').parent, 'i2');
  const changes = request(payload, overlay);
  assert.deepEqual(changes.map((c) => c.id), [2, 1]); // erst nach oben, dann darunter
});

// --- Löschen ---

test('Löschen markiert das Ticket; alles darunter ist mitgemeint', () => {
  const payload = standard();
  const overlay = run(payload, [remove(payload, 'i11')]);
  assert.deepEqual(overlay.deleted, ['i11']);
  const tree = treeOf(payload, overlay);
  assert.equal(tree.nodes.get('i11').state, 'deleted');
  for (const key of ['i11', 'i12', 'i13', 'i14', 'i15']) assert.equal(tree.nodes.get(key).removed, true, key);
  assert.equal(tree.nodes.get('i10').removed, false);
});

test('Löschliste bleibt klein: nur der oberste gelöschte Knoten', () => {
  const payload = standard();
  assert.deepEqual(run(payload, [remove(payload, 'i12'), remove(payload, 'i10')]).deleted, ['i10']);
  assert.deepEqual(run(payload, [remove(payload, 'i10'), remove(payload, 'i12')]).deleted, ['i10']);
  assert.deepEqual(run(payload, [remove(payload, 'i10'), remove(payload, 'i20')]).deleted, ['i10', 'i20']);
});

test('Wiederherstellen hebt das Löschen auf', () => {
  const payload = standard();
  const overlay = run(payload, [remove(payload, 'i10')]);
  assert.equal(isEmpty(restoreNode(overlay, 'i10')), true);
});

test('Löschen eines neuen Tickets entfernt es samt neuen Unteraufgaben', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'i10', 'A'), add(payload, 'n1', 'B'), remove(payload, 'n1')]);
  assert.equal(isEmpty(overlay), true);
});

test('bestehendes Ticket unter einem gelöschten neuen Ticket wird mitgelöscht', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'p1', 'A'), move(payload, 'i30', 'n1'), remove(payload, 'n1')]);
  assert.deepEqual(overlay.created, {});
  assert.deepEqual(overlay.edits, {});
  assert.deepEqual(overlay.deleted, ['i30']);
});

// --- Änderungsliste ---

test('Änderungsliste nennt je Ticket Art, Felder und alten wie neuen Wert', () => {
  const payload = standard();
  const overlay = run(payload, [
    field(payload, 'i30', 'subject', 'Neu'), move(payload, 'i30', 'i10'), add(payload, 'i10', 'Konzept'), remove(payload, 'i20'),
  ]);
  const list = pendingChanges(payload, overlay, treeOf(payload, overlay));
  assert.deepEqual(list.map((c) => [c.kind, c.key]), [['create', 'n1'], ['update', 'i30'], ['delete', 'i20']]);
  assert.deepEqual(list[0].fields, [{ field: 'subject', from: null, to: 'Konzept' }, { field: 'parent', from: null, to: 'i10' }]);
  assert.deepEqual(list[1].fields, [
    { field: 'subject', from: 'T30', to: 'Neu' },
    { field: 'parent', from: 'p1', to: 'i10' },
  ]);
  assert.equal(list[2].below, 1);
  assert.equal(list[2].held, null);
});

test('mitwandernde Unteraufgaben stehen nicht einzeln in der Liste, sondern als Anzahl', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20')]);
  const list = pendingChanges(payload, overlay, treeOf(payload, overlay));
  assert.deepEqual(list.map((c) => c.key), ['i10']);
  assert.equal(list[0].carried, 2);
  assert.deepEqual(list[0].fields, [
    { field: 'parent', from: 'p1', to: 'i20' },
    { field: 'project_id', from: 1, to: 2 },
  ]);
});

test('Änderungen an gelöschten Tickets erscheinen nicht', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i11', 'subject', 'X'), remove(payload, 'i10')]);
  const list = pendingChanges(payload, overlay, treeOf(payload, overlay));
  assert.deepEqual(list.map((c) => [c.kind, c.key, c.below]), [['delete', 'i10', 5]]);
});

// --- Anfrage an den Server ---

test('Anlegen: Reihenfolge von oben nach unten, Verweise auf neue Obertickets', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'i10', 'A'), add(payload, 'n1', 'B'), add(payload, 'p2', 'C')]);
  // In der Reihenfolge des Baums: Unterprojekte stehen vor den Tickets.
  assert.deepEqual(request(payload, overlay), [
    { op: 'create', key: 'n3', attrs: { project_id: 2, parent_id: null, subject: 'C', tracker_id: 1 } },
    { op: 'create', key: 'n1', attrs: { project_id: 1, parent_id: 10, subject: 'A', tracker_id: 1 } },
    { op: 'create', key: 'n2', attrs: { project_id: 1, parent_id: 'n1', subject: 'B', tracker_id: 1 } },
  ]);
});

test('Ändern: je Feld der geladene Wert als Grundlage', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i11', 'subject', 'Neu'), move(payload, 'i11', 'i20')]);
  const change = byKey(request(payload, overlay), 'i11');
  assert.deepEqual(change, {
    op: 'update', id: 11,
    base: { subject: 'T11', parent_id: 10, project_id: 1 },
    attrs: { subject: 'Neu', parent_id: 20, project_id: 2 },
  });
  // Die Unteraufgabe nimmt Redmine selbst mit; für sie geht nichts an den Server.
  assert.equal(byKey(request(payload, overlay), 'i12'), undefined);
});

test('Ändern: Oberticket außerhalb der Karte bleibt als Grundlage erhalten', () => {
  const payload = payloadOf([P(1), P(2, 1)], [I(1, { parent_id: 99 }), I(2)]);
  const overlay = run(payload, [move(payload, 'i1', 'i2')]);
  assert.deepEqual(request(payload, overlay)[0].base, { parent_id: 99, project_id: 1 });
  assert.deepEqual(request(payload, overlay)[0].attrs, { parent_id: 2, project_id: 1 });
});

test('Ändern: unter ein neues Ticket, auf einen Projektknoten', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'p1', 'A'), move(payload, 'i12', 'n1'), move(payload, 'i21', 'p2')]);
  const changes = request(payload, overlay);
  assert.deepEqual(byKey(changes, 'i12').attrs, { parent_id: 'n1', project_id: 1 });
  assert.deepEqual(byKey(changes, 'i21'), { op: 'update', id: 21, base: { parent_id: 20, project_id: 2 }, attrs: { parent_id: null, project_id: 2 } });
});

test('Reihenfolge: anlegen, ändern von oben nach unten, löschen', () => {
  const payload = standard();
  const overlay = run(payload, [remove(payload, 'i30'), move(payload, 'i12', 'p1'), field(payload, 'i10', 'subject', 'X'), add(payload, 'p1', 'A')]);
  assert.deepEqual(request(payload, overlay).map((c) => c.op), ['create', 'update', 'update', 'delete']);
});

test('Löschen: Änderungsstand und die bekannten Nachfahren', () => {
  const payload = standard();
  const overlay = run(payload, [remove(payload, 'i11')]);
  assert.deepEqual(request(payload, overlay), [
    { op: 'delete', id: 11, base: {
      updated_on: '2026-12-21T10:00:00Z', descendants: [12, 13, 14, 15],
      stamps: { 12: '2026-12-21T10:00:00Z', 13: '2026-12-21T10:00:00Z', 14: '2026-12-21T10:00:00Z', 15: '2026-12-21T10:00:00Z' },
    } },
  ]);
});

test('Löschen: vorher herausgezogene Unteraufgabe wird umgehängt und nicht genannt', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i12', 'p1'), remove(payload, 'i11')]);
  const changes = request(payload, overlay);
  assert.deepEqual(changes.map((c) => [c.op, c.id]), [['update', 12], ['delete', 11]]);
  assert.deepEqual(changes[1].base.descendants, [13, 14, 15]);
});

test('Löschen: hineingezogenes Ticket bekommt einen eigenen Löschauftrag statt eines Umzugs', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i20', 'i30'), remove(payload, 'i30')]);
  const changes = request(payload, overlay);
  assert.deepEqual(changes.map((c) => [c.op, c.id]).sort(), [['delete', 20], ['delete', 30]]);
  assert.deepEqual(byKey(changes, 'i30').base.descendants, []);
  assert.deepEqual(byKey(changes, 'i20').base.descendants, [21]);
});

test('Löschen: keine Änderungsaufträge für gelöschte Tickets', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i12', 'subject', 'X'), remove(payload, 'i11')]);
  assert.deepEqual(request(payload, overlay).map((c) => c.op), ['delete']);
});

// --- Nach dem Speichern ---

const saved = (payload, mutate) => {
  const next = JSON.parse(JSON.stringify(payload));
  mutate(next);
  return next;
};

test('nach erfolgreichem Speichern ist die Auflage leer', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Neu'), remove(payload, 'i30'), add(payload, 'i10', 'A')]);
  const next = saved(payload, (p) => {
    p.issues.find((i) => i.id === 10).subject = 'Neu';
    p.issues = p.issues.filter((i) => i.id !== 30);
    p.issues.push(I(345, { parent_id: 10, subject: 'A' }));
  });
  const results = [
    { key: 'n1', status: 'created', id: 345 }, { key: 'i10', status: 'updated' }, { key: 'i30', status: 'deleted' },
  ];
  assert.equal(isEmpty(rebase(overlay, next, results)), true);
});

test('Verweise auf neu angelegte Tickets werden zu Ticketnummern', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'p1', 'A'), add(payload, 'n1', 'B'), move(payload, 'i30', 'n1')]);
  // n1 ist angelegt, n2 wurde abgelehnt, der Umzug von 30 kam nicht mehr dran.
  const next = saved(payload, (p) => p.issues.push(I(345, { subject: 'A' })));
  const after = rebase(overlay, next, [
    { key: 'n1', status: 'created', id: 345 },
    { key: 'n2', status: 'rejected', errors: ['Betreff fehlt'] },
    { key: 'i30', status: 'skipped', reason: 'parent_failed' },
  ]);
  assert.deepEqual(Object.keys(after.created), ['n2']);
  assert.equal(after.created.n2.parent, 'i345');
  assert.deepEqual(after.edits.i30, { parent: 'i345' });
  assert.deepEqual(after.held.n2, { status: 'rejected', errors: ['Betreff fehlt'] });
  assert.deepEqual(after.held.i30, { status: 'skipped', reason: 'parent_failed' });
  assert.equal(treeOf(next, after).nodes.get('i30').parent, 'i345');
});

test('Konflikt bleibt als zurückgehaltene Änderung stehen und wird nicht erneut gesendet', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins'), field(payload, 'i30', 'subject', 'Geht')]);
  const next = saved(payload, (p) => {
    p.issues.find((i) => i.id === 10).subject = 'Fremd';
    p.issues.find((i) => i.id === 30).subject = 'Geht';
  });
  const clash = { key: 'i10', status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: 'x' } } };
  const after = rebase(overlay, next, [clash, { key: 'i30', status: 'updated' }]);
  assert.deepEqual(after.edits, { i10: { subject: 'Meins' } });
  assert.equal(after.held.i10.status, 'conflict');
  assert.equal(after.held.i10.fields.subject.by, 'Bob');
  assert.equal(treeOf(next, after).nodes.get('i10').held.status, 'conflict');
  assert.deepEqual(request(next, after), []);
  assert.equal(pendingChanges(next, after, treeOf(next, after))[0].held.status, 'conflict');
});

test('„Meinen Wert durchsetzen“ gibt die Änderung mit neuer Grundlage wieder frei', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins')]);
  const next = saved(payload, (p) => { p.issues.find((i) => i.id === 10).subject = 'Fremd'; });
  const held = rebase(overlay, next, [{ key: 'i10', status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } }]);
  const mine = resolveMine(held, 'i10');
  assert.deepEqual(mine.held, {});
  assert.deepEqual(request(next, mine), [{ op: 'update', id: 10, base: { subject: 'Fremd' }, attrs: { subject: 'Meins' } }]);
});

test('„Fremden Stand behalten“ verwirft nur die strittigen Felder', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins'), field(payload, 'i10', 'status_id', 5)]);
  const next = saved(payload, (p) => { p.issues.find((i) => i.id === 10).subject = 'Fremd'; });
  const held = rebase(overlay, next, [{ key: 'i10', status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } }]);
  const theirs = resolveTheirs(held, treeOf(next, held), next, 'i10');
  assert.deepEqual(theirs.edits, { i10: { status_id: 5 } });
  assert.deepEqual(theirs.held, {});
});

test('„Fremden Stand behalten“ bei strittigem Oberticket nimmt den Umzug samt Projektwechsel zurück', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20')]);
  const held = rebase(overlay, payload, [{ key: 'i10', status: 'conflict', fields: { parent_id: { mine: 20, theirs: null } } }]);
  assert.equal(isEmpty(resolveTheirs(held, treeOf(payload, held), payload, 'i10')), true);
});

test('„Fremden Stand behalten“ bei strittigem Löschen hebt das Löschen auf', () => {
  const payload = standard();
  const held = rebase(run(payload, [remove(payload, 'i10')]), payload, [{ key: 'i10', status: 'conflict', reason: 'changed' }]);
  assert.equal(isEmpty(resolveTheirs(held, treeOf(payload, held), payload, 'i10')), true);
});

test('abgelehnte und übersprungene Änderungen gehen beim nächsten Speichern wieder mit', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'X')]);
  const after = rebase(overlay, payload, [{ key: 'i10', status: 'rejected', errors: ['Nein'] }]);
  assert.equal(after.held.i10.status, 'rejected');
  assert.equal(request(payload, after).length, 1);
});

test('was es in Redmine nicht mehr gibt, fällt aus der Auflage', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i12', 'subject', 'X'), remove(payload, 'i30'), move(payload, 'i21', 'i12')]);
  const next = saved(payload, (p) => { p.issues = p.issues.filter((i) => ![12, 30].includes(i.id)); });
  const after = rebase(overlay, next, [{ key: 'i12', status: 'gone' }, { key: 'i30', status: 'gone' }, { key: 'i21', status: 'rejected', errors: ['x'] }]);
  assert.equal(isEmpty(after), true); // auch der Umzug unter das verschwundene Ticket
});

test('Wert, den inzwischen jemand anders genauso gesetzt hat, fällt weg', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Gleich'), move(payload, 'i30', 'i10')]);
  const next = saved(payload, (p) => {
    p.issues.find((i) => i.id === 10).subject = 'Gleich';
    p.issues.find((i) => i.id === 30).parent_id = 10;
  });
  assert.equal(isEmpty(rebase(overlay, next, [])), true);
});

test('Ein Befehl auf ein Ticket hebt dessen zurückgehaltenes Ergebnis auf – außer einem Konflikt um andere Felder', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins')]);
  const held = rebase(overlay, payload, [{ key: 'i10', status: 'conflict', fields: { subject: {} } }]);
  assert.deepEqual(setField(held, payload, 'i10', 'subject', 'Anders').held, {});
  assert.equal(moveNode(held, treeOf(payload, held), payload, 'i10', 'i30').held.i10.status, 'conflict'); // Betreff bleibt strittig
  assert.deepEqual(deleteNode(held, treeOf(payload, held), 'i10', payload).held, {});
  const parent = rebase(run(payload, [move(payload, 'i10', 'i30')]), payload, [{ key: 'i10', status: 'conflict', fields: { parent_id: {} } }]);
  assert.deepEqual(moveNode(parent, treeOf(payload, parent), payload, 'i10', 'i20').held, {});
});

// --- Einzelne Änderung verwerfen ---

test('Verwerfen einer Feldänderung, eines Löschens und eines neuen Tickets', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'X'), remove(payload, 'i30'), add(payload, 'p1', 'A')]);
  let current = overlay;
  for (const kind of ['create', 'update', 'delete']) {
    const tree = treeOf(payload, current);
    const change = pendingChanges(payload, current, tree).find((c) => c.kind === kind);
    assert.equal(canDiscard(current, tree, payload, change).ok, true);
    current = discardChange(current, tree, payload, change);
  }
  assert.equal(isEmpty(current), true);
});

test('Verwerfen eines Umzugs nimmt auch den Projektwechsel der Unteraufgaben zurück', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i20'), field(payload, 'i11', 'subject', 'Bleibt')]);
  const tree = treeOf(payload, overlay);
  const change = pendingChanges(payload, overlay, tree).find((c) => c.key === 'i10');
  assert.deepEqual(discardChange(overlay, tree, payload, change).edits, { i11: { subject: 'Bleibt' } });
});

test('Verwerfen eines neuen Tickets hängt bestehende Tickets darunter zurück', () => {
  const payload = standard();
  const overlay = run(payload, [add(payload, 'p1', 'A'), move(payload, 'i30', 'n1')]);
  const tree = treeOf(payload, overlay);
  const change = pendingChanges(payload, overlay, tree).find((c) => c.key === 'n1');
  assert.equal(isEmpty(discardChange(overlay, tree, payload, change)), true);
});

test('Umzug lässt sich nicht einzeln verwerfen, wenn der alte Platz jetzt unter dem Ticket liegt', () => {
  const payload = payloadOf([P(1)], [I(1), I(2, { parent_id: 1 })]);
  const overlay = run(payload, [move(payload, 'i2', 'p1'), move(payload, 'i1', 'i2')]);
  const tree = treeOf(payload, overlay);
  const list = pendingChanges(payload, overlay, tree);
  const swapBack = list.find((c) => c.key === 'i2');
  assert.equal(canDiscard(overlay, tree, payload, swapBack).ok, false);
  assert.deepEqual(discardChange(overlay, tree, payload, swapBack), overlay);
  assert.equal(canDiscard(overlay, tree, payload, list.find((c) => c.key === 'i1')).ok, true);
});

// --- Entwurf wiederbeleben und abgebrochenes Speichern abgleichen ---
import { snapshotBases, reviveDraft, adoptCreated, carryOn } from '../src/model/overlay.js';

test('snapshotBases merkt die geladenen Werte aller geänderten Felder', () => {
  const payload = standard();
  let overlay = setField(emptyOverlay(), payload, 'i10', 'subject', 'Neu');
  overlay = moveNode(overlay, treeOf(payload, overlay), payload, 'i12', 'i30');
  overlay = deleteNode(overlay, treeOf(payload, overlay), 'i20', payload);
  assert.deepEqual(snapshotBases(payload, overlay), {
    i10: { subject: 'T10' },
    i12: { parent_id: 11, project_id: 1 }, // ein Umzug hat auch das Projekt zur Grundlage
  });
  // Was gelöscht werden soll, führt die Auflage selbst mit dem gesehenen Stand (siehe delete-base.test.js).
  assert.deepEqual(overlay.doomed, { i20: { updated_on: '2026-12-21T10:00:00Z' }, i21: { updated_on: '2026-12-21T10:00:00Z', under: 20 } });
});

test('reviveDraft: unveränderter Stand übernimmt den Entwurf wie er ist', () => {
  const payload = standard();
  const overlay = setField(emptyOverlay(), payload, 'i10', 'subject', 'Neu');
  assert.deepEqual(reviveDraft(payload, overlay, snapshotBases(payload, overlay)), overlay);
});

test('reviveDraft: inzwischen fremd geändertes Feld wird zum Konflikt statt still überschrieben', () => {
  const old = standard();
  let overlay = setField(emptyOverlay(), old, 'i10', 'subject', 'Meins');
  overlay = setField(overlay, old, 'i30', 'subject', 'Auch meins');
  const bases = snapshotBases(old, overlay);
  const fresh = standard();
  fresh.issues.find((issue) => issue.id === 10).subject = 'Fremd';

  const revived = reviveDraft(fresh, overlay, bases);
  assert.deepEqual(revived.edits, overlay.edits);
  assert.deepEqual(revived.held, { i10: { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } } });
  // erst nach der Entscheidung geht die Änderung mit
  assert.deepEqual(toRequest(fresh, revived, treeOf(fresh, revived)).changes.map((change) => change.id), [30]);
});

test('reviveDraft: Ein inzwischen umgehängtes Ticket ist ein Konflikt; ein Löschziel mit anderem Stempel behält den gesehenen Stand als Grundlage', () => {
  const old = standard();
  let overlay = moveNode(emptyOverlay(), treeOf(old), old, 'i12', 'i30');
  overlay = deleteNode(overlay, treeOf(old, overlay), 'i20', old);
  const bases = snapshotBases(old, overlay);
  const fresh = standard();
  fresh.issues.find((issue) => issue.id === 12).parent_id = 10;
  fresh.issues.find((issue) => issue.id === 20).updated_on = '2026-12-22T08:00:00Z';

  const revived = reviveDraft(fresh, overlay, bases);
  assert.deepEqual(revived.held.i12, { status: 'conflict', fields: { parent_id: { mine: 30, theirs: 10 } } });
  // Wer das Löschziel geändert hat – jemand anderes oder ich selbst –, sagt der Stempel nicht: Das entscheidet der Server.
  assert.equal(revived.held.i20, undefined);
  assert.deepEqual(toRequest(fresh, revived, treeOf(fresh, revived)).changes.find((change) => change.op === 'delete'), {
    op: 'delete', id: 20, base: { updated_on: '2026-12-21T10:00:00Z', descendants: [21], stamps: { 21: '2026-12-21T10:00:00Z' } },
  });
});

test('reviveDraft: was es nicht mehr gibt oder schon so ist, fällt weg', () => {
  const old = standard();
  let overlay = setField(emptyOverlay(), old, 'i10', 'subject', 'Neu');
  overlay = setField(overlay, old, 'i21', 'subject', 'Weg');
  const bases = snapshotBases(old, overlay);
  const fresh = standard();
  fresh.issues.find((issue) => issue.id === 10).subject = 'Neu';
  fresh.issues = fresh.issues.filter((issue) => issue.id !== 21);
  assert.equal(isEmpty(reviveDraft(fresh, overlay, bases)), true);
});

test('adoptCreated erkennt Tickets, die ein abgebrochenes Speichern schon angelegt hat', () => {
  const old = standard();
  let { overlay, key: a } = createIssue(emptyOverlay(), treeOf(old), old, 'i10', 'A');
  let b;
  ({ overlay, key: b } = createIssue(overlay, treeOf(old, overlay), old, a, 'B'));
  let c;
  ({ overlay, key: c } = createIssue(overlay, treeOf(old, overlay), old, 'p2', 'C'));
  const fresh = standard();
  fresh.issues.push(I(101, { subject: 'A', parent_id: 10 }), I(102, { subject: 'B', parent_id: 101 }));

  assert.deepEqual(adoptCreated(overlay, old, fresh), [
    { key: a, status: 'created', id: 101 },
    { key: b, status: 'created', id: 102 },
  ]);
  const rebased = rebase(overlay, fresh, adoptCreated(overlay, old, fresh));
  assert.deepEqual(Object.keys(rebased.created), [c]);
});

test('carryOn macht die Weiterarbeit an einem inzwischen angelegten Ticket zur Änderung daran', () => {
  const old = standard();
  const { overlay: sent, key } = createIssue(emptyOverlay(), treeOf(old), old, 'i10', 'A');
  let now = setField(sent, old, key, 'subject', 'A2');
  now = setField(now, old, key, 'description', 'Text');
  const fresh = standard();
  fresh.issues.push(I(101, { subject: 'A', parent_id: 10 }));
  const adopted = adoptCreated(sent, old, fresh);
  assert.deepEqual(adopted, [{ key, status: 'created', id: 101 }]);
  assert.deepEqual(adoptCreated(now, old, fresh), []); // an der Auflage von jetzt ließe es sich nicht erkennen

  const carried = carryOn(now, sent, adopted);
  assert.deepEqual(carried.edits.i101, { subject: 'A2', description: 'Text' });
  assert.deepEqual(carried.detailBase.i101, { description: null }); // Grundwert: was beim Anlegen hinausging
  const rebased = rebase(carried, fresh, adopted);
  assert.deepEqual(rebased.created, {});
  assert.deepEqual(rebased.edits, { i101: { subject: 'A2', description: 'Text' } });
  const [change] = toRequest(fresh, rebased, treeOf(fresh, rebased)).changes;
  assert.deepEqual([change.op, change.id, change.attrs], ['update', 101, { subject: 'A2', description: 'Text' }]);
  assert.equal(change.base.description, null);

  // Ohne Weiterarbeit entsteht keine Änderung.
  assert.deepEqual(rebase(carryOn(sent, sent, adopted), fresh, adopted).edits, {});
});

test('adoptCreated verwechselt nichts: anderer Autor, anderer Platz, schon vorher da', () => {
  const old = standard();
  old.issues.push(I(50, { subject: 'A', parent_id: 10 })); // gab es schon
  const { overlay } = createIssue(emptyOverlay(), treeOf(old), old, 'i10', 'A');
  const fresh = standard();
  fresh.issues.push(
    I(50, { subject: 'A', parent_id: 10 }),
    I(101, { subject: 'A', parent_id: 10, author_id: 99 }), // von jemand anderem
    I(102, { subject: 'A', parent_id: 30 }),                // woanders
    I(103, { subject: 'A', parent_id: null, project_id: 1 }),
  );
  assert.deepEqual(adoptCreated(overlay, old, fresh), []);
});

test('adoptCreated ordnet gleichnamige Geschwister je einmal zu', () => {
  const old = standard();
  let { overlay, key: first } = createIssue(emptyOverlay(), treeOf(old), old, 'p1', 'Gleich');
  let second;
  ({ overlay, key: second } = createIssue(overlay, treeOf(old, overlay), old, 'p1', 'Gleich'));
  const fresh = standard();
  fresh.issues.push(I(101, { subject: 'Gleich' }));
  assert.deepEqual(adoptCreated(overlay, old, fresh), [{ key: first, status: 'created', id: 101 }]);
  assert.equal(second, 'n2');
});

// --- Befunde der Prüfung von Etappe 2 ---

const withIssue = (payload, id, change) => ({ ...payload, issues: payload.issues.map((issue) => (issue.id === id ? { ...issue, ...change } : issue)) });
const conflict = (fields) => ({ status: 'conflict', fields });

test('toRequest: Umhängen nennt immer das Projekt, auch wenn es bleibt', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i12', 'i30')]);
  assert.deepEqual(request(payload, overlay), [
    { op: 'update', id: 12, base: { parent_id: 11, project_id: 1 }, attrs: { parent_id: 30, project_id: 1 } },
  ]);
});

test('toRequest: wer einen Ast verlässt, dessen Wurzel das Projekt wechselt, geht vor der Wurzel', () => {
  // 10 ─ 11: 11 bleibt (unter 30) in Projekt 1, 10 wandert ins Unterprojekt 2.
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i11', 'i30'), move(payload, 'i10', 'p2')]);
  assert.deepEqual(request(payload, overlay).map((change) => change.id), [11, 10]);
  // gleiche Wirkung, wenn die Wurzel tiefer landet als das Kind
  const deeper = run(payload, [move(payload, 'i11', 'p1'), move(payload, 'i10', 'i21')]);
  assert.deepEqual(request(payload, deeper).map((change) => change.id), [11, 10]);
});

test('toRequest: künftige Obertickets bleiben vor ihren Unteraufgaben', () => {
  // 30 wandert ins Unterprojekt, 10 danach unter 30: erst 30, dann 10.
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i30', 'p2'), move(payload, 'i10', 'i30')]);
  assert.deepEqual(request(payload, overlay).map((change) => change.id), [30, 10]);
});

test('toRequest: gegenläufiger Tausch zwischen zwei wandernden Ästen endet und schickt alles', () => {
  // 10 ─ 11 und 20 ─ 21: 10 nach Projekt 2, 20 nach Projekt 1, die Kinder tauschen.
  const payload = standard();
  const overlay = run(payload, [
    move(payload, 'i10', 'p2'), move(payload, 'i20', 'p1'), move(payload, 'i11', 'i20'), move(payload, 'i21', 'i10'),
  ]);
  assert.deepEqual(request(payload, overlay).map((change) => change.id).sort(), [10, 11, 20, 21]);
});

test('toRequest: Löschen nennt den Stand jeder mitgelöschten Unteraufgabe', () => {
  const payload = withIssue(standard(), 11, { updated_on: '2026-12-21T12:00:00Z' });
  const overlay = run(payload, [remove(payload, 'i10')]);
  const change = request(payload, overlay)[0];
  assert.deepEqual(change.base.descendants, [11, 12, 13, 14, 15]);
  assert.deepEqual(change.base.stamps, {
    11: '2026-12-21T12:00:00Z', 12: '2026-12-21T10:00:00Z', 13: '2026-12-21T10:00:00Z',
    14: '2026-12-21T10:00:00Z', 15: '2026-12-21T10:00:00Z',
  });
});

test('reviveDraft: ein offener Konflikt bleibt, auch wenn die Grundwerte schon den fremden Stand zeigen', () => {
  const fresh = withIssue(standard(), 30, { subject: 'Fremd' });
  const overlay = { ...emptyOverlay(), edits: { i30: { subject: 'Meins' } }, held: { i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } }) } };
  const revived = reviveDraft(fresh, overlay, snapshotBases(fresh, overlay));
  assert.deepEqual(revived.held.i30, conflict({ subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } }));
  assert.deepEqual(request(fresh, revived), []);
});

test('reviveDraft: der Konflikt zeigt den jetzigen fremden Wert', () => {
  const fresh = withIssue(standard(), 30, { subject: 'Noch fremder' });
  const overlay = { ...emptyOverlay(), edits: { i30: { subject: 'Meins' } }, held: { i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } }) } };
  const revived = reviveDraft(fresh, overlay, {});
  assert.deepEqual(revived.held.i30, conflict({ subject: { mine: 'Meins', theirs: 'Noch fremder' } }));
});

test('reviveDraft: steht mein Wert inzwischen in Redmine, ist der Konflikt erledigt', () => {
  const fresh = withIssue(standard(), 30, { subject: 'Meins' });
  const overlay = { ...emptyOverlay(), edits: { i30: { subject: 'Meins' } }, held: { i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd' } }) } };
  const revived = reviveDraft(fresh, overlay, {});
  assert.deepEqual(revived.held, {});
  assert.equal(isEmpty(revived), true);
});

test('reviveDraft: Konflikt beim Umhängen und beim Löschen bleibt', () => {
  const fresh = withIssue(standard(), 12, { parent_id: 30 });
  const overlay = {
    ...emptyOverlay(), edits: { i12: { parent: 'i10' } }, deleted: ['i20'], doomed: run(fresh, [remove(fresh, 'i20')]).doomed,
    held: {
      i12: conflict({ parent_id: { mine: 10, theirs: 11 } }),
      i20: { status: 'conflict', reason: 'changed' },
      i30: { status: 'rejected', errors: ['x'] },
    },
  };
  const revived = reviveDraft(fresh, overlay, {});
  assert.deepEqual(revived.held.i12, conflict({ parent_id: { mine: 10, theirs: 30 } }));
  assert.deepEqual(revived.held.i20, { status: 'conflict', reason: 'changed' });
  assert.equal(revived.held.i30, undefined); // Abgelehntes wird einfach neu versucht
});

test('rebase: ein älterer Konflikt bekommt den jetzigen fremden Wert', () => {
  const payload = standard();
  const overlay = { ...emptyOverlay(), edits: { i30: { subject: 'Meins' } }, held: { i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } }) } };
  const fresh = withIssue(payload, 30, { subject: 'Noch fremder' });
  assert.deepEqual(rebase(overlay, fresh, []).held.i30, conflict({ subject: { mine: 'Meins', theirs: 'Noch fremder' } }));
  const same = withIssue(payload, 30, { subject: 'Fremd' });
  assert.deepEqual(rebase(overlay, same, []).held.i30.fields.subject.by, 'Bob');
});

test('Kreis aus eigener Änderung und fremdem Umhängen: nichts verschwindet, die Änderung steht in der Liste', () => {
  // Ich hänge 10 unter 30; inzwischen hängt in Redmine 30 unter 10 (genauer: unter 11).
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i10', 'i30')]);
  const fresh = withIssue(payload, 30, { parent_id: 11 });
  const held = rebase(overlay, fresh, [{ key: 'i10', status: 'rejected', errors: ['Kreis'] }], request(payload, overlay));
  const tree = treeOf(fresh, held);
  assert.equal(tree.nodes.get('i10').parent, 'p1');
  assert.equal(tree.nodes.get('i30').parent, 'i11');
  const reachable = new Set(['p1']);
  const stack = ['p1'];
  while (stack.length) for (const child of tree.nodes.get(stack.pop()).children) { reachable.add(child); stack.push(child); }
  assert.equal(reachable.size, tree.nodes.size);
  const pending = pendingChanges(fresh, held, tree);
  assert.deepEqual(pending.map((change) => [change.key, change.held?.status]), [['i10', 'rejected']]);
  assert.deepEqual(request(fresh, held).map((change) => change.id), [10]);
});

// --- Anordnung in der Auflage (Etappe 3) ---

const withLayout = (payload, nodes = {}, can_save = true) => ({ ...payload, layout: { can_save, nodes } });
const entry = (parent, extra = {}) => ({ parent, pos: null, side: null, rank: null, ...extra });

test('emptyOverlay hat eine leere Anordnung, und sie zählt nicht als Ticket-Änderung', () => {
  assert.deepEqual(emptyOverlay().layout, {});
  assert.equal(isEmpty({ ...emptyOverlay(), layout: { i30: entry('p1', { pos: [10, 20] }) } }), true);
});

test('rebase: die Anordnung neuer Tickets wandert zur Ticketnummer, auch als Elternknoten', () => {
  const payload = withLayout(standard());
  const overlay = {
    ...emptyOverlay(), seq: 2,
    created: { n1: { parent: 'i10', subject: 'A', tracker_id: 1 }, n2: { parent: 'n1', subject: 'B', tracker_id: 1 } },
    layout: { n1: entry('i10', { pos: [80, 20] }), n2: entry('n1', { rank: 0 }) },
  };
  const fresh = withLayout({ ...payload, issues: [...payload.issues, { ...payload.issues[0], id: 101, parent_id: 10, subject: 'A' }] });
  const after = rebase(overlay, fresh, [{ key: 'n1', status: 'created', id: 101 }, { key: 'n2', status: 'skipped', reason: 'parent_failed' }]);
  assert.deepEqual(after.layout, { i101: { parent: 'i10', pos: [80, 20] }, n2: { parent: 'i101', rank: 0 } });
});

test('rebase: was jetzt so gespeichert ist, fällt aus der Anordnung; der Rest bleibt', () => {
  const overlay = { ...emptyOverlay(), layout: { i30: entry('p1', { pos: [10, 20] }), i11: entry('i10', { rank: 2 }), i12: null } };
  const fresh = withLayout(standard(), { i30: entry('p1', { pos: [10, 20] }), i11: entry('i10', { rank: 1 }) });
  assert.deepEqual(rebase(overlay, fresh, []).layout, { i11: { parent: 'i10', rank: 2 } });
  // ohne gespeicherten Stand (etwa ohne Recht) bleibt alles, was etwas ändert
  assert.deepEqual(rebase(overlay, withLayout(standard(), { i12: entry('i11', { rank: 0 }) }), []).layout,
    { i30: { parent: 'p1', pos: [10, 20] }, i11: { parent: 'i10', rank: 2 }, i12: null });
});

test('rebase: Anordnung verschwundener Knoten fällt weg', () => {
  const payload = standard();
  const overlay = { ...emptyOverlay(), layout: { i30: entry('p1', { pos: [1, 2] }), i10: entry('p1', { rank: 0 }) } };
  const fresh = withLayout({ ...payload, issues: payload.issues.filter((issue) => issue.id !== 30) });
  assert.deepEqual(rebase(overlay, fresh, []).layout, { i10: { parent: 'p1', rank: 0 } });
});

test('rebase und reviveDraft kommen mit einer Auflage ohne Anordnung zurecht', () => {
  const old = { edits: { i30: { subject: 'X' } }, created: {}, deleted: [], held: {}, seq: 0 };
  assert.deepEqual(rebase(old, standard(), []).layout, {});
  assert.deepEqual(reviveDraft(standard(), old, {}).layout, {});
});

test('reviveDraft behält die Anordnung des Entwurfs', () => {
  const overlay = { ...emptyOverlay(), layout: { i30: entry('p1', { pos: [10, 20] }) } };
  assert.deepEqual(reviveDraft(withLayout(standard()), overlay, {}).layout, { i30: { parent: 'p1', pos: [10, 20] } });
});

// --- Von einem Oberticket außerhalb der Karte lösen ---

const outside = () => payloadOf([P(1), P(2, 1)], [I(1, { parent_id: 99 }), I(2), I(3, { parent_id: 1 })]);
const detach = (payload, key) => (overlay, tree) => detachNode(overlay, tree, payload, key);

test('Lösen: Das Ticket bleibt am Projektknoten, verliert aber das Oberticket außerhalb', () => {
  const payload = outside();
  const overlay = run(payload, [detach(payload, 'i1')]);
  assert.deepEqual(overlay.edits, { i1: { parent: 'p1' } });
  const node = treeOf(payload, overlay).nodes.get('i1');
  assert.equal(node.parent, 'p1');
  assert.equal(node.extParent, null);
  assert.equal(node.state, 'changed');
  assert.equal(treeOf(payload, overlay).nodes.get('i3').parent, 'i1'); // die Unteraufgabe bleibt
});

test('Lösen: an den Server geht parent_id null mit dem alten Oberticket als Grundlage', () => {
  const payload = outside();
  const overlay = run(payload, [detach(payload, 'i1')]);
  assert.deepEqual(request(payload, overlay), [
    { op: 'update', id: 1, base: { parent_id: 99, project_id: 1 }, attrs: { parent_id: null, project_id: 1 } },
  ]);
});

test('Lösen: steht in der Änderungsliste mit dem Oberticket außerhalb als altem Stand', () => {
  const payload = outside();
  const overlay = run(payload, [detach(payload, 'i1')]);
  const [change] = pendingChanges(payload, overlay, treeOf(payload, overlay));
  assert.equal(change.kind, 'update');
  assert.deepEqual(change.fields, [{ field: 'parent', from: 'x99', to: 'p1' }]);
});

test('Lösen: ohne Oberticket außerhalb, bei Projekten und unbekannten Knoten geschieht nichts', () => {
  const payload = outside();
  for (const key of ['i2', 'i3', 'p1', 'i77']) {
    const before = emptyOverlay();
    assert.equal(detachNode(before, treeOf(payload, before), payload, key), before);
  }
});

test('Lösen lässt sich einzeln verwerfen; danach gilt wieder das Oberticket außerhalb', () => {
  const payload = outside();
  const overlay = run(payload, [detach(payload, 'i1')]);
  const tree = treeOf(payload, overlay);
  const [change] = pendingChanges(payload, overlay, tree);
  assert.equal(canDiscard(overlay, tree, payload, change).ok, true);
  const after = discardChange(overlay, tree, payload, change);
  assert.ok(isEmpty(after));
  assert.equal(treeOf(payload, after).nodes.get('i1').extParent, 99);
});

test('Ein Ticket mit Oberticket außerhalb, das auf seinen Projektknoten zurückgezogen wird, ist danach oberstes Ticket', () => {
  // Der Hinweis beim Ziehen sagt „wird oberstes Ticket“ – also löst es sich dabei vom Oberticket außerhalb.
  const payload = outside();
  const overlay = run(payload, [move(payload, 'i1', 'i2'), move(payload, 'i1', 'p1')]);
  assert.deepEqual(overlay.edits, { i1: { parent: 'p1' } });
  assert.deepEqual(request(payload, overlay)[0].attrs, { parent_id: null, project_id: 1 });
});

test('Lösen: Hat Redmine das Ticket inzwischen selbst gelöst, bleibt nach dem Neuladen nichts zu tun', () => {
  const payload = outside();
  const overlay = run(payload, [detach(payload, 'i1')]);
  const fresh = payloadOf([P(1), P(2, 1)], [I(1, { parent_id: null }), I(2), I(3, { parent_id: 1 })]);
  assert.ok(isEmpty(rebase(overlay, fresh, [])));
});

// --- Befund der Prüfung Etappe 4: ein offener Konflikt darf nicht nebenbei verschwinden ---

function disputed(payload, fields) {
  // i10: mein Betreff „Meins“ gegen fremdes „Fremd“ (und, falls gewünscht, weitere strittige Felder)
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins')]);
  const next = saved(payload, (p) => { p.issues.find((i) => i.id === 10).subject = 'Fremd'; });
  return { next, held: rebase(overlay, next, [{ key: 'i10', status: 'conflict', fields }]) };
}

test('Ein anderes Feld eines strittigen Tickets zu ändern, lässt den Konflikt stehen', () => {
  const payload = standard();
  const { next, held } = disputed(payload, { subject: { mine: 'Meins', theirs: 'Fremd' } });
  const after = setField(held, next, 'i10', 'status_id', 5);
  assert.equal(after.held.i10?.status, 'conflict');
  assert.deepEqual(Object.keys(after.held.i10.fields), ['subject']);
  assert.deepEqual(request(next, after), []); // strittig: wird nicht gesendet, bis entschieden ist
  // … und auch beim Setzen für mehrere Tickets zugleich
  const many = setFields(held, next, ['i10', 'i30'], 'status_id', 5);
  assert.equal(many.held.i10?.status, 'conflict');
  assert.deepEqual(request(next, many), [{ op: 'update', id: 30, base: { status_id: 1 }, attrs: { status_id: 5 } }]);
});

test('Das strittige Feld selbst neu zu setzen, entscheidet den Konflikt für meinen neuen Wert', () => {
  const payload = standard();
  const { next, held } = disputed(payload, { subject: { mine: 'Meins', theirs: 'Fremd' } });
  const after = setField(held, next, 'i10', 'subject', 'Neu gewählt');
  assert.deepEqual(after.held, {});
  assert.deepEqual(request(next, after), [{ op: 'update', id: 10, base: { subject: 'Fremd' }, attrs: { subject: 'Neu gewählt' } }]);
});

test('Von zwei strittigen Feldern bleibt das andere strittig', () => {
  const payload = standard();
  const start = run(payload, [field(payload, 'i10', 'subject', 'Meins'), field(payload, 'i10', 'status_id', 5)]);
  const held = rebase(start, payload, [{ key: 'i10', status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' }, status_id: { mine: 5, theirs: 1 } } }]);
  const after = setField(held, payload, 'i10', 'subject', 'Neu gewählt');
  assert.deepEqual(Object.keys(after.held.i10.fields), ['status_id']);
});

test('Umhängen eines strittigen Tickets lässt den Konflikt um ein anderes Feld stehen', () => {
  const payload = standard();
  const { next, held } = disputed(payload, { subject: { mine: 'Meins', theirs: 'Fremd' } });
  const after = moveNode(held, treeOf(next, held), next, 'i10', 'i30');
  assert.equal(after.held.i10?.status, 'conflict');
});

test('Eine vom Server abgelehnte Änderung gilt nach einer neuen Eingabe als neuer Versuch', () => {
  const payload = standard();
  const overlay = run(payload, [field(payload, 'i10', 'subject', 'Meins')]);
  const held = rebase(overlay, payload, [{ key: 'i10', status: 'rejected', errors: ['Betreff ist zu lang'] }]);
  assert.equal(held.held.i10.status, 'rejected');
  assert.deepEqual(setField(held, payload, 'i10', 'status_id', 5).held, {});
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('„Fremden Stand behalten“ ist gesperrt, solange der strittige Umzug sich nicht verwerfen lässt – der Konflikt bleibt offen', () => {
  const payload = standard();
  // 11 an die Mitte, sein früheres Oberticket 10 darunter: 11 zurückzulegen hinge es unter die eigene Unteraufgabe.
  let overlay = moveNode(emptyOverlay(), treeOf(payload), payload, 'i11', 'p1');
  overlay = moveNode(overlay, treeOf(payload, overlay), payload, 'i10', 'i11');
  overlay = { ...overlay, held: { i11: { status: 'conflict', fields: { parent_id: { mine: null, theirs: 30 } } } } };
  const tree = treeOf(payload, overlay);
  assert.deepEqual(canResolveTheirs(overlay, tree, payload, 'i11'), { ok: false, reason: 'rules.discard_blocked' });
  const after = resolveTheirs(overlay, tree, payload, 'i11');
  assert.equal(after.held.i11.status, 'conflict'); // nichts ist still entschieden
  assert.equal(after.edits.i11.parent, 'p1');
  // Ohne das Hindernis geht es wie bisher.
  const free = { ...moveNode(emptyOverlay(), treeOf(payload), payload, 'i11', 'p1'), held: overlay.held };
  assert.deepEqual(canResolveTheirs(free, treeOf(payload, free), payload, 'i11'), { ok: true });
  assert.equal(isEmpty(resolveTheirs(free, treeOf(payload, free), payload, 'i11')), true);
});

test('goneTargets: Umzüge und neue Tickets, deren Ziel es im neuen Stand nicht mehr gibt', () => {
  const payload = standard();
  let overlay = moveNode(emptyOverlay(), treeOf(payload), payload, 'i30', 'i21');   // Ziel 21 verschwindet
  overlay = moveNode(overlay, treeOf(payload, overlay), payload, 'i12', 'i10');       // Ziel 10 bleibt
  const first = createIssue(overlay, treeOf(payload, overlay), payload, 'i21', 'Neu unter 21');
  const underGone = first.key;
  overlay = createIssue(first.overlay, treeOf(payload, first.overlay), payload, 'i10', 'Neu unter 10').overlay;
  const fresh = { ...payload, issues: payload.issues.filter((issue) => issue.id !== 21) };
  assert.deepEqual(goneTargets(overlay, fresh), { moves: ['i30'], created: [underGone], reasons: {} });
  assert.deepEqual(goneTargets(overlay, payload), { moves: [], created: [], reasons: {} });
  // Ein neues Ticket unter einem neuen Ticket, das gerade angelegt wurde, hat sein Ziel noch.
  const top = createIssue(emptyOverlay(), treeOf(payload), payload, 'i10', 'Eltern');
  const parentKey = top.key;
  const nested = createIssue(top.overlay, treeOf(payload, top.overlay), payload, parentKey, 'Kind').overlay;
  const made = { ...payload, issues: [...payload.issues, I(101, { parent_id: 10, subject: 'Eltern' })] };
  assert.deepEqual(goneTargets(nested, made, [{ key: parentKey, status: 'created', id: 101 }]), { moves: [], created: [], reasons: {} });
});

test('goneTargets: Ein Umzug, der gespeichert ist, gilt nicht als entfallen – auch wenn sein Ziel im neuen Stand nicht geladen ist', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i30', 'i21'), move(payload, 'i12', 'i21')]);
  // Über der Ladegrenze fehlt das inzwischen erledigte Ziel 21 im neuen Stand; es gibt es aber noch.
  const without = { ...payload, issues: payload.issues.filter((issue) => issue.id !== 21) };
  // Der Server meldet den Umzug von 30 als gespeichert (oder schon vorhanden); der von 12 ging noch nicht hinaus.
  assert.deepEqual(goneTargets(overlay, without, [{ key: 'i30', status: 'updated' }]), { moves: ['i12'], created: [], reasons: {} });
  assert.deepEqual(goneTargets(overlay, without, [{ key: 'i30', status: 'unchanged' }]), { moves: ['i12'], created: [], reasons: {} });
  assert.deepEqual(goneTargets(overlay, without, [{ key: 'i30', status: 'rejected' }]), { moves: ['i30', 'i12'], created: [], reasons: {} });
  // Ohne Antwort (nachgesehen, Entwurf): Hängt das Ticket im neuen Stand schon unter dem Ziel, ist der Umzug angekommen.
  const arrived = { ...without, issues: without.issues.map((issue) => (issue.id === 30 ? { ...issue, parent_id: 21 } : issue)) };
  assert.deepEqual(goneTargets(overlay, arrived), { moves: ['i12'], created: [], reasons: {} });
  // Ein Umzug an einen Projektknoten, den die Karte nicht mehr führt, ist entfallen – auch wenn das Ticket kein Oberticket hat.
  const toProject = run(payload, [move(payload, 'i30', 'p2')]);
  const noProject = { ...payload, projects: payload.projects.filter((project) => project.id !== 2), issues: payload.issues.filter((issue) => issue.project_id !== 2) };
  assert.deepEqual(goneTargets(toProject, noProject), { moves: ['i30'], created: [], reasons: {} });
});

test('goneTargets: Nennt der Server einen Grund für die Ablehnung eines Umzugs, dessen Ziel fehlt, kommt der Grund mit', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i30', 'i21'), move(payload, 'i12', 'i21'), move(payload, 'i15', 'i10')]);
  // Über der Ladegrenze fehlt das inzwischen erledigte Ziel 21 im neuen Stand; Redmine lehnt den Umzug darunter ab.
  const without = { ...payload, issues: payload.issues.filter((issue) => issue.id !== 21) };
  const closed = ['Ein offenes Ticket kann nicht an ein geschlossenes übergeordnetes Ticket angehängt werden'];
  const results = [
    { key: 'i30', status: 'rejected', errors: closed },
    { key: 'i12', status: 'rejected', errors: [] },               // ohne Grund: bleibt neutral
    { key: 'i15', status: 'rejected', errors: ['Anderes'] },      // sein Ziel gibt es noch: steht mit dem Grund in der Änderungsliste
  ];
  assert.deepEqual(goneTargets(overlay, without, results), { moves: ['i30', 'i12'], created: [], reasons: { i30: closed } });
});

test('goneIssues: Änderungen und vorgemerktes Löschen an Tickets, die der neue Stand nicht mehr führt', () => {
  const payload = standard();
  const without = (...ids) => ({ ...payload, issues: payload.issues.filter((issue) => !ids.includes(issue.id)) });
  const overlay = run(payload, [field(payload, 'i30', 'subject', 'Dreißig'), field(payload, 'i10', 'subject', 'Zehn'), remove(payload, 'i20')]);
  assert.deepEqual(goneIssues(overlay, payload), []);
  assert.deepEqual(goneIssues(overlay, without(30)), ['i30']);
  // Auch ein vorgemerktes Löschen entfällt: Vielleicht ist das Ticket nur nicht mehr in der Karte.
  assert.deepEqual(goneIssues(overlay, without(30, 20, 21)), ['i30', 'i20']);
  // Was dieses Speichern selbst gelöscht oder schon als verschwunden gezählt hat, ist nicht gemeint.
  assert.deepEqual(goneIssues(overlay, without(30, 20, 21), [{ key: 'i20', status: 'deleted' }, { key: 'i30', status: 'gone' }]), []);
  // Ebenso wenig, was gespeichert ist: Über der Ladegrenze fehlt ein Ticket auch, weil es jetzt erledigt ist.
  assert.deepEqual(goneIssues(overlay, without(30), [{ key: 'i30', status: 'updated' }]), []);
  assert.deepEqual(goneIssues(overlay, without(30), [{ key: 'i30', status: 'unchanged' }]), []);
  assert.deepEqual(goneIssues(overlay, without(30), [{ key: 'i30', status: 'conflict' }]), ['i30']);

  // Änderungen unter einem Ticket, das die Person ohnehin löschen wollte, zählen nicht eigens.
  // Das weiß nur der Stand davor; ohne ihn zählt jedes fehlende Ticket.
  const below = run(payload, [field(payload, 'i21', 'subject', 'Kind'), field(payload, 'i20', 'subject', 'Eltern'), remove(payload, 'i20')]);
  const doomed = (key) => key === 'i21';
  assert.deepEqual(goneIssues(below, without(20, 21), [{ key: 'i20', status: 'deleted' }], doomed), []);
  assert.deepEqual(goneIssues(below, without(20, 21), [], doomed), ['i20']);
  assert.deepEqual(goneIssues(below, without(20, 21)), ['i21', 'i20']);
});

// Offener Ausgang an bestehenden Tickets: Die Änderungen gingen hinaus (sent), dann wurde weitergearbeitet (now).
const afterOpenOutcome = (payload, sent, now, fresh, details) => {
  const carried = carryOnEdits(now, sent, sentBases(payload, sent), fresh, details);
  const bases = snapshotBases(payload, now);
  for (const [key, values] of Object.entries(carried.arrived)) bases[key] = { ...bases[key], ...values };
  return { ...carried, overlay: reviveDraft(fresh, rebase(carried.overlay, fresh, []), bases) };
};

test('carryOnEdits: Kam eine Änderung an und wurde inzwischen zurückgenommen, wird die Rücknahme zur Änderung', () => {
  const payload = standard();
  const sent = run(payload, [field(payload, 'i10', 'subject', 'B'), move(payload, 'i30', 'i10')]);
  const fresh = structuredClone(payload);
  Object.assign(fresh.issues.find((issue) => issue.id === 10), { subject: 'B', updated_on: 'später' });
  Object.assign(fresh.issues.find((issue) => issue.id === 30), { parent_id: 10, updated_on: 'später' });
  const { overlay, undeletable } = afterOpenOutcome(payload, sent, emptyOverlay(), fresh);
  assert.deepEqual(overlay.edits, { i10: { subject: 'T10' }, i30: { parent: 'p1' } });
  assert.deepEqual(overlay.held, {}); // mein eigener Stand ist kein Konflikt
  assert.deepEqual(undeletable, []);
  // Kam nichts an, bleibt die Rücknahme, was sie war: nichts.
  assert.equal(isEmpty(afterOpenOutcome(payload, sent, emptyOverlay(), payload).overlay), true);
});

test('carryOnEdits: Die Rücknahme eines Umzugs weg von einem Oberticket außerhalb der Karte wird gemeldet, nicht als „oberstes Ticket“ geschrieben', () => {
  const payload = outside(); // Ticket 1 hängt unter #99 außerhalb der Karte
  const sent = run(payload, [move(payload, 'i1', 'i2')]);
  assert.deepEqual(sentBases(payload, sent), { i1: { parent: 'x99' } });
  const fresh = structuredClone(payload);
  Object.assign(fresh.issues.find((issue) => issue.id === 1), { parent_id: 2, updated_on: 'später' });
  const arrived = afterOpenOutcome(payload, sent, emptyOverlay(), fresh);
  assert.equal(isEmpty(arrived.overlay), true); // kein Umzug an den Projektknoten: Der löste das Ticket von #99
  assert.deepEqual(arrived.stuck, [{ key: 'i1', parent: 99 }]);
  // Kam der Umzug nicht an, ist nichts zu melden.
  assert.deepEqual(afterOpenOutcome(payload, sent, emptyOverlay(), payload).stuck, []);

  // Dasselbe beim Lösen vom Oberticket: angekommen und zurückgenommen → gemeldet; nicht angekommen → nichts.
  const detached = run(payload, [detach(payload, 'i1')]);
  const free = structuredClone(payload);
  Object.assign(free.issues.find((issue) => issue.id === 1), { parent_id: null, updated_on: 'später' });
  assert.deepEqual(afterOpenOutcome(payload, detached, emptyOverlay(), free).stuck, [{ key: 'i1', parent: 99 }]);
  const pending = afterOpenOutcome(payload, detached, emptyOverlay(), payload);
  assert.deepEqual([pending.stuck, isEmpty(pending.overlay)], [[], true]);
  // Wer das Lösen nicht zurückgenommen hat, behält es als Änderung, solange es nicht angekommen ist.
  assert.deepEqual(afterOpenOutcome(payload, detached, detached, payload).overlay.edits, { i1: { parent: 'p1' } });
  assert.equal(isEmpty(afterOpenOutcome(payload, detached, detached, free).overlay), true);
});

test('carryOnEdits: Führt der neue Stand das frühere Oberticket nicht mehr, wird die Rücknahme des Umzugs gemeldet statt still fallengelassen', () => {
  const payload = standard(); // Ticket 21 hängt unter 20
  const sent = run(payload, [move(payload, 'i21', 'i10')]);
  assert.deepEqual(sentBases(payload, sent), { i21: { parent: 'i20' } });
  const fresh = structuredClone(payload);
  Object.assign(fresh.issues.find((issue) => issue.id === 21), { parent_id: 10, updated_on: 'später' });
  // Solange es 20 gibt, wird die Rücknahme zur Änderung zurück.
  assert.deepEqual(afterOpenOutcome(payload, sent, emptyOverlay(), fresh).overlay.edits, { i21: { parent: 'i20' } });
  // Inzwischen ist 20 gelöscht (oder nicht mehr sichtbar, oder – über der Ladegrenze – erledigt).
  const without = { ...fresh, issues: fresh.issues.filter((issue) => issue.id !== 20) };
  const arrived = afterOpenOutcome(payload, sent, emptyOverlay(), without);
  assert.deepEqual(arrived.stuck, [{ key: 'i21', parent: 20 }]);
  assert.equal(isEmpty(arrived.overlay), true);
});

test('carryOnEdits: Ein Entwurf mit unbrauchbarem Grundwert für den Elternknoten bringt die Karte nicht zum Absturz', () => {
  const payload = standard();
  const sent = run(payload, [move(payload, 'i30', 'i10')]);
  const fresh = structuredClone(payload);
  Object.assign(fresh.issues.find((issue) => issue.id === 30), { parent_id: 10, updated_on: 'später' });
  // Der Vermerk im Browser ist beschädigt: Wo das Ticket vorher hing, fehlt.
  const carried = carryOnEdits(emptyOverlay(), sent, { i30: { parent: null } }, fresh);
  assert.deepEqual(carried.stuck, []);
});

test('carryOnEdits: Wer nach dem Senden weitergeändert hat, bekommt den eigenen angekommenen Wert nicht als fremden Konflikt', () => {
  const payload = standard();
  const sent = run(payload, [field(payload, 'i10', 'subject', 'B')]);
  const now = run(payload, [field(payload, 'i10', 'subject', 'C')]);
  const fresh = structuredClone(payload);
  Object.assign(fresh.issues.find((issue) => issue.id === 10), { subject: 'B', updated_on: 'später' });
  const mine = afterOpenOutcome(payload, sent, now, fresh).overlay;
  assert.deepEqual(mine.edits, { i10: { subject: 'C' } });
  assert.deepEqual(mine.held, {});
  // Hat inzwischen jemand anderes geändert, bleibt es ein Konflikt.
  const foreign = structuredClone(payload);
  Object.assign(foreign.issues.find((issue) => issue.id === 10), { subject: 'Fremd', updated_on: 'später' });
  assert.equal(afterOpenOutcome(payload, sent, now, foreign).overlay.held.i10.status, 'conflict');
});

test('carryOnEdits: Detail-Felder gehen nach dem, was die Auskunft jetzt führt; zurückgenommenes Löschen, das schon geschah, wird gemeldet', () => {
  const payload = standard();
  const loaded = 'Alt';
  let sent = setField(emptyOverlay(), payload, 'i10', 'description', 'Neu', loaded);
  sent = setField(sent, payload, 'i11', 'description', 'Elf neu', loaded);
  sent = deleteNode(sent, treeOf(payload, sent), 'i30', payload);
  const now = setField(setField(emptyOverlay(), payload, 'i11', 'description', 'Elf neu', loaded), payload, 'i11', 'description', 'Elf neuer', loaded);
  const fresh = { ...payload, issues: payload.issues.filter((issue) => issue.id !== 30) };
  const details = { i10: { description: 'Neu' }, i11: { description: 'Elf neu' } };
  const { overlay, undeletable } = carryOnEdits(now, sent, sentBases(payload, sent), fresh, details);
  assert.deepEqual(overlay.edits, { i10: { description: 'Alt' }, i11: { description: 'Elf neuer' } });
  assert.deepEqual(overlay.detailBase, { i10: { description: 'Neu' }, i11: { description: 'Elf neu' } });
  assert.deepEqual(undeletable, ['i30']);
  // Ohne Auskunft bleibt es beim bisherigen Stand der Auflage.
  assert.deepEqual(carryOnEdits(now, sent, sentBases(payload, sent), fresh).overlay.edits, now.edits);
});

test('carryOnEdits: Ein Detail-Feld, das angekommen ist und seither unverändert blieb, ist erledigt', () => {
  const payload = standard();
  const sent = setField(emptyOverlay(), payload, 'i10', 'description', 'Neu', 'Alt');
  const arrived = afterOpenOutcome(payload, sent, sent, payload, { i10: { description: 'Neu' } }).overlay;
  assert.deepEqual([arrived.edits, arrived.detailBase], [{}, {}]);
  // Kam es nicht an, bleibt die Änderung mit ihrer Grundlage stehen.
  const pending = afterOpenOutcome(payload, sent, sent, payload, { i10: { description: 'Alt' } }).overlay;
  assert.deepEqual([pending.edits, pending.detailBase], [{ i10: { description: 'Neu' } }, { i10: { description: 'Alt' } }]);
});

test('carryOnEdits: Ein Umzug unter ein neues Ticket gilt als angekommen, wenn das Ticket unter dessen Nummer hängt', () => {
  const payload = standard();
  const sent = run(payload, [(overlay, tree) => createIssue(overlay, tree, payload, 'i10', 'Neu').overlay, move(payload, 'i30', 'n1')]);
  assert.deepEqual(sent.edits, { i30: { parent: 'n1' } });
  const fresh = structuredClone(payload);
  fresh.issues.push(I(101, { subject: 'Neu', parent_id: 10 }));
  Object.assign(fresh.issues.find((issue) => issue.id === 30), { parent_id: 101, updated_on: 'später' });
  const ids = { n1: 'i101' };
  const was = sentBases(payload, sent);

  // Zurückgenommen (das neue Ticket gibt es in der Auflage auch nicht mehr): Die Rücknahme wird zur Änderung zurück.
  const undone = carryOnEdits(emptyOverlay(), sent, was, fresh, {}, ids);
  assert.deepEqual(undone.overlay.edits, { i30: { parent: 'p1' } });
  assert.deepEqual(undone.arrived, { i30: { parent_id: 101, project_id: 1 } });
  // Weiter umgehängt: Der angekommene Wert ist mein eigener und wird zur Grundlage.
  const onward = run(payload, [move(payload, 'i30', 'i11')]);
  const moved = carryOnEdits(onward, sent, was, fresh, {}, ids);
  assert.deepEqual(moved.overlay.edits, { i30: { parent: 'i11' } });
  assert.deepEqual(moved.arrived, { i30: { parent_id: 101, project_id: 1 } });
  // Ohne die Zuordnung (das Ticket wurde nicht erkannt) bleibt alles, wie es ist.
  assert.deepEqual(carryOnEdits(emptyOverlay(), sent, was, fresh).overlay.edits, {});
  // Kam der Umzug nicht an, gibt es nichts zurückzustellen.
  const half = structuredClone(payload);
  half.issues.push(I(101, { subject: 'Neu', parent_id: 10 }));
  assert.deepEqual(carryOnEdits(emptyOverlay(), sent, was, half, {}, ids).overlay.edits, {});
});

// --- Der geladene Stand eilt dem gesehenen voraus (Speichern in Portionen) ---
import { holdUnseen } from '../src/model/overlay.js';

test('toRequest mit gesehenem Stand: Die Grundlage jeder Änderung kommt aus ihm, nicht aus dem geladenen', () => {
  const seen = standard();
  // Inzwischen geladen: #30 fremd umbenannt und unter #20 gehängt, #21 fremd geändert, #22 neu unter #20.
  const loaded = { ...seen, issues: [
    ...seen.issues.map((issue) => ({
      ...issue,
      ...(issue.id === 30 ? { subject: 'Fremd', parent_id: 20, project_id: 2 } : {}),
      ...(issue.id === 21 ? { updated_on: '2026-12-21T12:00:00Z' } : {}),
    })),
    I(22, { project_id: 2, parent_id: 20 }),
  ] };
  const overlay = run(seen, [field(seen, 'i30', 'subject', 'Meins'), move(seen, 'i30', 'i10'), remove(seen, 'i20')]);
  const changes = toRequest(loaded, overlay, treeOf(loaded, overlay), seen).changes;
  assert.deepEqual(byKey(changes, 'i30'), {
    op: 'update', id: 30,
    base: { subject: 'T30', parent_id: null, project_id: 1 }, attrs: { subject: 'Meins', parent_id: 10, project_id: 1 },
  });
  // #22 hat die Person nie unter #20 gesehen: Das Löschen geht nicht hinaus, bis sie darüber entschieden hat.
  assert.equal(byKey(changes, 'i20'), undefined);
  // Ohne die Angabe gilt der geladene Stand.
  assert.deepEqual(byKey(request(loaded, overlay), 'i30').base, { subject: 'Fremd', parent_id: 20, project_id: 2 });
});

test('holdUnseen: Was der neue Stand an einem Ticket anders führt als der gesehene, wird zum Konflikt – nur für die gefragten Tickets', () => {
  const seen = standard();
  const overlay = run(seen, [field(seen, 'i30', 'subject', 'Meins'), field(seen, 'i10', 'subject', 'A'), remove(seen, 'i20')]);
  const bases = snapshotBases(seen, overlay);
  const loaded = withIssue(withIssue(seen, 30, { subject: 'Fremd' }), 10, { subject: 'Auch fremd' });

  const held = holdUnseen(overlay, loaded, bases, (key) => key !== 'i10');
  assert.deepEqual(held.held, { i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd' } }) });
  assert.deepEqual(held.edits, overlay.edits);
  assert.deepEqual(overlay.held, {}); // die Auflage selbst bleibt unberührt
  // Nichts anders: dieselbe Auflage.
  assert.equal(holdUnseen(overlay, seen, bases), overlay);
  assert.equal(holdUnseen(overlay, loaded, bases, () => false), overlay);

  // Ein Ergebnis des Servers (abgelehnt) weicht dem Konflikt.
  const refused = { ...overlay, held: { i30: { status: 'rejected', errors: ['Nein'] } } };
  const stamped = withIssue(loaded, 20, { updated_on: '2026-12-21T12:00:00Z' });
  const kept = holdUnseen(refused, stamped, bases);
  assert.deepEqual(kept.held, {
    i30: conflict({ subject: { mine: 'Meins', theirs: 'Fremd' } }),
    i10: conflict({ subject: { mine: 'A', theirs: 'Auch fremd' } }),
  });
  // Ein Löschen, dessen Ticket einen anderen Stempel trägt, wird nicht zum Konflikt: Es behält den Stand der Entscheidung,
  // und der Server entscheidet, wer geändert hat.
  assert.deepEqual(kept.doomed, overlay.doomed);
});

test('holdUnseen und reviveDraft: Ein Umzug hat auch das Projekt zur Grundlage – nimmt Redmine das Ticket in ein anderes, ist das ein Konflikt, auch wenn das Oberticket blieb', () => {
  const seen = standard();
  const overlay = run(seen, [move(seen, 'i12', 'i30')]); // bleibt in Projekt 1
  const bases = snapshotBases(seen, overlay);
  assert.deepEqual(bases.i12, { parent_id: 11, project_id: 1 });
  // Jemand anderes nimmt #12 in Projekt 2; es hängt weiter unter #11.
  const loaded = withIssue(seen, 12, { project_id: 2 });
  const clash = { status: 'conflict', fields: { project_id: { mine: 1, theirs: 2 } } };
  assert.deepEqual(holdUnseen(overlay, loaded, bases).held, { i12: clash });
  assert.deepEqual(reviveDraft(loaded, overlay, bases).held, { i12: clash });
  // Wie beim Server: Hängt es auch anders, stehen beide Felder da.
  const elsewhere = withIssue(seen, 12, { parent_id: 20, project_id: 2 });
  assert.deepEqual(Object.keys(holdUnseen(overlay, elsewhere, bases).held.i12.fields).sort(), ['parent_id', 'project_id']);

  // Führt mein Umzug in dasselbe Projekt, in dem das Ticket jetzt liegt, ist nichts strittig.
  const into = run(seen, [move(seen, 'i12', 'i20')]); // nach Projekt 2
  assert.equal(holdUnseen(into, loaded, snapshotBases(seen, into)), into);
  // Unverändert: kein Konflikt. Ein älterer Entwurf ohne das Projekt in den Grundwerten verhält sich wie bisher.
  assert.equal(holdUnseen(overlay, seen, bases), overlay);
  assert.equal(holdUnseen(overlay, loaded, { i12: { parent_id: 11 } }), overlay);

  // „Meinen Wert durchsetzen“ und „Fremden Stand behalten“ gelten wie bei einem Konflikt, den der Server meldet.
  const held = holdUnseen(overlay, loaded, bases);
  assert.deepEqual(toRequest(loaded, held, treeOf(loaded, held)).changes, []);
  const mine = resolveMine(held, 'i12');
  assert.deepEqual(toRequest(loaded, mine, treeOf(loaded, mine)).changes, [
    { op: 'update', id: 12, base: { parent_id: 11, project_id: 2 }, attrs: { parent_id: 30, project_id: 1 } },
  ]);
  assert.deepEqual(resolveTheirs(held, treeOf(loaded, held), loaded, 'i12').edits, {});
});

test('carryOnEdits: Eine zurückgenommene Änderung an einem Ticket, das der neue Stand nicht mehr führt, wird gemeldet – eine behaltene nicht (die entfällt)', () => {
  const payload = standard();
  const sent = run(payload, [field(payload, 'i30', 'subject', 'B'), field(payload, 'i10', 'subject', 'A'), field(payload, 'i12', 'subject', 'C')]);
  const now = run(payload, [field(payload, 'i10', 'subject', 'A')]); // 30 und 12 zurückgenommen, 10 behalten
  const fresh = { ...payload, issues: payload.issues.filter((issue) => issue.id !== 30 && issue.id !== 10) };
  const carried = carryOnEdits(now, sent, sentBases(payload, sent), fresh);
  assert.deepEqual(carried.vanished, ['i30']);
  // Auch ein inzwischen vorgemerktes Löschen des Tickets zählt nicht: Darüber sagt goneIssues, was gilt.
  const doomed = run(payload, [field(payload, 'i10', 'subject', 'A'), remove(payload, 'i30')]);
  assert.deepEqual(carryOnEdits(doomed, sent, sentBases(payload, sent), fresh).vanished, []);
  assert.deepEqual(carryOnEdits(now, sent, sentBases(payload, sent), payload).vanished, []);
});

test('carryOnEdits: Fehlt das Ticket einer behaltenen Änderung im Stand, kann sie angekommen sein (missing) – ob sie es ist, belegt erst die Auskunft', () => {
  const payload = standard();
  const without = (...ids) => ({ ...payload, closed_excluded: true, issues: payload.issues.filter((issue) => !ids.includes(issue.id)) });
  const closing = (key) => [field(payload, key, 'status_id', 5), field(payload, key, 'subject', 'Fertig')];
  const sent = run(payload, [...closing('i30'), ...closing('i12'), field(payload, 'i10', 'subject', 'A')]);
  const missingOf = (now, fresh) => carryOnEdits(now, sent, sentBases(payload, sent), fresh).missing;

  // „Gespeichert“ nennt carryOnEdits selbst nichts: Das sagt der Aufrufer erst mit dem Beleg der Auskunft.
  assert.deepEqual(carryOnEdits(sent, sent, sentBases(payload, sent), without(30, 12)).outside, []);
  // Über der Ladegrenze lädt die Karte Erledigtes nicht: 30 und 12 können fehlen, weil meine Änderung sie erledigt hat.
  assert.deepEqual(missingOf(sent, without(30, 12)), ['i30', 'i12']);
  // 10 fehlt auch – meine Änderung hat es nicht erledigt, kann aber trotzdem angekommen sein (jemand anderes hat es erledigt).
  assert.deepEqual(missingOf(sent, without(30, 10)), ['i30', 'i10']);
  // Zurückgenommen (vanished) oder zum Löschen vorgemerkt ist nicht behalten; weitergeändert schon.
  const undone = run(payload, [...closing('i12'), field(payload, 'i10', 'subject', 'A')]);
  assert.deepEqual([missingOf(undone, without(30, 12)), carryOnEdits(undone, sent, sentBases(payload, sent), without(30, 12)).vanished], [['i12'], ['i30']]);
  const further = run(payload, [...closing('i30'), field(payload, 'i30', 'subject', 'Noch anders')]);
  assert.deepEqual(missingOf(further, without(30)), ['i30']);
  const doomed = run(payload, [...closing('i30'), remove(payload, 'i30')]);
  assert.deepEqual(missingOf(doomed, without(30)), []);
  // Steht das Ticket noch da, gibt es nichts zu melden.
  assert.deepEqual(missingOf(sent, { ...payload, closed_excluded: true }), []);
});

test('carryOnEdits: Bleibt die Auskunft zu einem Ticket aus, gilt eine zurückgenommene Änderung an seinen Detail-Feldern als ungeklärt', () => {
  const payload = standard();
  const loaded = { i10: 'Alt', i30: 'Alt', i12: 'Alt' };
  const sent = run(payload, Object.keys(loaded).map((key) => (overlay) => setField(overlay, payload, key, 'description', 'Neu', loaded[key])));
  const was = sentBases(payload, sent);
  const now = run(payload, [(overlay) => setField(overlay, payload, 'i12', 'description', 'Neu', 'Alt')]); // 10 und 30 zurückgenommen
  // null: nachgesehen, ohne Auskunft. Kein Eintrag: (noch) nicht nachgesehen – dann bleibt alles, wie es ist.
  const carried = carryOnEdits(now, sent, was, payload, { i10: null, i12: null, i30: { description: 'Neu' } });
  assert.deepEqual(carried.unknown, ['i10']);
  assert.deepEqual(carried.overlay.edits, { i12: { description: 'Neu' }, i30: { description: 'Alt' } });
  assert.deepEqual(carryOnEdits(now, sent, was, payload, {}).unknown, []);
  assert.deepEqual(carryOnEdits(now, sent, was, payload).unknown, []);
});
