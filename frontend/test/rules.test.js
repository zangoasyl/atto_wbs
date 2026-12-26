import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canEditAnything, canCreateAnything, canCreateUnder, canRename, canDelete, canMove, canDrag, canDetach, defaultTracker, movesProject,
} from '../src/model/rules.js';
import { emptyOverlay, createIssue, deleteNode, moveNode } from '../src/model/overlay.js';
import { P, I, PERMS, payloadOf, standard, treeOf } from './fixtures.js';

const NONE = { add: false, edit: false, edit_own: false, delete: false, subtasks: false, notes: false };
const withPerms = (perms, extra = {}) => P(1, null, { perms: { ...PERMS, ...perms }, ...extra });

test('canEditAnything: irgendein Projekt mit Schreibrecht', () => {
  assert.equal(canEditAnything(standard()), true);
  assert.equal(canEditAnything(payloadOf([P(1, null, { perms: NONE })], [])), false);
  assert.equal(canEditAnything(payloadOf([P(1, null, { perms: NONE }), P(2, 1)], [])), true);
  assert.equal(canEditAnything(payloadOf([P(1, null, { perms: { ...NONE, notes: true } })], [])), false);
});

test('canCreateAnything: irgendein offenes Projekt, in dem die Person anlegen darf und das einen Tracker hat', () => {
  assert.equal(canCreateAnything(standard()), true);
  assert.equal(canCreateAnything(payloadOf([withPerms({ add: false })], [])), false);
  assert.equal(canCreateAnything(payloadOf([withPerms({ add: false }), P(2, 1)], [])), true);
  assert.equal(canCreateAnything(payloadOf([P(1, null, { trackers: [] })], [])), false);
  assert.equal(canCreateAnything(payloadOf([P(1, null, { closed: true })], [])), false);
});

test('canMove: erlaubt im Normalfall', () => {
  const payload = standard();
  assert.deepEqual(canMove(treeOf(payload), payload, 'i30', 'i10'), { ok: true });
  assert.deepEqual(canMove(treeOf(payload), payload, 'i10', 'i20'), { ok: true });
  assert.deepEqual(canMove(treeOf(payload), payload, 'i11', 'p2'), { ok: true });
});

test('canMove: nicht auf sich selbst, einen Nachfahren oder den jetzigen Platz', () => {
  const payload = standard();
  const tree = treeOf(payload);
  assert.equal(canMove(tree, payload, 'i10', 'i10').reason, 'rules.self');
  assert.equal(canMove(tree, payload, 'i10', 'i12').reason, 'rules.own_descendant');
  assert.equal(canMove(tree, payload, 'i11', 'i10').reason, 'rules.same_parent');
  assert.equal(canMove(tree, payload, 'i30', 'p1').reason, 'rules.same_parent');
  assert.equal(canMove(tree, payload, 'i10', 'i10').ok, false);
});

test('canMove: Projektknoten und die Wurzel lassen sich nicht umhängen', () => {
  const payload = standard();
  assert.equal(canMove(treeOf(payload), payload, 'p2', 'i10').reason, 'rules.is_project');
  assert.equal(canMove(treeOf(payload), payload, 'p1', 'p2').reason, 'rules.is_project');
});

test('canMove: ohne Bearbeiten-Recht am Ticket nicht', () => {
  const payload = payloadOf([withPerms({ edit: false })], [I(1), I(2)]);
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'i2').reason, 'rules.no_edit');
});

test('canMove: eigenes Ticket mit dem Recht für eigene Tickets', () => {
  const payload = payloadOf([withPerms({ edit: false, edit_own: true })], [I(1), I(2, { author_id: 99 }), I(3)]);
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'i3').ok, true);
  assert.equal(canMove(treeOf(payload), payload, 'i2', 'i3').reason, 'rules.no_edit');
});

test('canMove: Recht nur für bestimmte Tracker', () => {
  const payload = payloadOf([P(1, null, { limits: { edit: [2] } })], [I(1, { tracker_id: 2 }), I(2, { tracker_id: 1 }), I(3)]);
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'i3').ok, true);
  assert.equal(canMove(treeOf(payload), payload, 'i2', 'i3').reason, 'rules.no_edit');
});

test('canMove: Unteraufgaben verwalten wird im Zielprojekt gebraucht', () => {
  const payload = payloadOf(
    [P(1, null, { perms: { ...PERMS, subtasks: false } }), P(2, 1)],
    [I(1), I(2), I(3, { parent_id: 2 }), I(20, { project_id: 2 })],
  );
  const tree = treeOf(payload);
  assert.equal(canMove(tree, payload, 'i1', 'i2').reason, 'rules.no_subtasks');   // unter ein Ticket in Projekt 1
  assert.equal(canMove(tree, payload, 'i3', 'p1').reason, 'rules.no_subtasks');   // vom Oberticket lösen in Projekt 1
  assert.equal(canMove(tree, payload, 'i1', 'i20').ok, true);                     // Ziel in Projekt 2: dort erlaubt
  assert.equal(canMove(tree, payload, 'i1', 'p2').ok, true);                      // oberstes Ticket bleibt oberstes
});

test('canMove: in ein anderes Projekt nur mit dem Recht, dort Tickets anzulegen', () => {
  const payload = payloadOf([P(1), P(2, 1, { perms: { ...PERMS, add: false } })], [I(1), I(20, { project_id: 2 })]);
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'i20').reason, 'rules.no_add_target');
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'p2').reason, 'rules.no_add_target');
});

test('canMove: geschlossenes Zielprojekt', () => {
  const payload = payloadOf([P(1), P(2, 1, { closed: true, perms: NONE })], [I(1), I(20, { project_id: 2 })]);
  assert.equal(canMove(treeOf(payload), payload, 'i1', 'i20').reason, 'rules.closed');
});

test('canMove: nichts auf oder aus gelöschten Ästen', () => {
  const payload = standard();
  const overlay = deleteNode(emptyOverlay(), treeOf(payload), 'i10');
  const tree = treeOf(payload, overlay);
  assert.equal(canMove(tree, payload, 'i30', 'i11').reason, 'rules.removed');
  assert.equal(canMove(tree, payload, 'i12', 'i30').reason, 'rules.removed');
});

test('canMove: neues Ticket braucht kein Bearbeiten-Recht', () => {
  const payload = payloadOf([withPerms({ edit: false })], [I(1), I(2)]);
  const { overlay } = createIssue(emptyOverlay(), treeOf(payload), payload, 'i1', 'Neu');
  assert.equal(canMove(treeOf(payload, overlay), payload, 'n1', 'i2').ok, true);
});

test('canCreateUnder', () => {
  const payload = standard();
  assert.deepEqual(canCreateUnder(treeOf(payload), payload, 'i10'), { ok: true });
  assert.deepEqual(canCreateUnder(treeOf(payload), payload, 'p2'), { ok: true });

  const noAdd = payloadOf([withPerms({ add: false })], [I(1)]);
  assert.equal(canCreateUnder(treeOf(noAdd), noAdd, 'i1').reason, 'rules.no_add');
  assert.equal(canCreateUnder(treeOf(noAdd), noAdd, 'p1').reason, 'rules.no_add');

  const noTracker = payloadOf([P(1, null, { trackers: [] })], [I(1)]);
  assert.equal(canCreateUnder(treeOf(noTracker), noTracker, 'p1').reason, 'rules.no_add');

  const noSubtasks = payloadOf([withPerms({ subtasks: false })], [I(1)]);
  assert.equal(canCreateUnder(treeOf(noSubtasks), noSubtasks, 'i1').reason, 'rules.no_subtasks');
  assert.equal(canCreateUnder(treeOf(noSubtasks), noSubtasks, 'p1').ok, true);

  const closed = payloadOf([P(1, null, { closed: true, perms: NONE })], [I(1)]);
  assert.equal(canCreateUnder(treeOf(closed), closed, 'p1').reason, 'rules.closed');

  const removed = treeOf(payload, deleteNode(emptyOverlay(), treeOf(payload), 'i10'));
  assert.equal(canCreateUnder(removed, payload, 'i11').reason, 'rules.removed');
});

test('canRename', () => {
  const payload = standard();
  assert.deepEqual(canRename(treeOf(payload), payload, 'i10'), { ok: true });
  assert.equal(canRename(treeOf(payload), payload, 'p2').reason, 'rules.is_project');
  const readOnly = payloadOf([withPerms({ edit: false })], [I(1)]);
  assert.equal(canRename(treeOf(readOnly), readOnly, 'i1').reason, 'rules.no_edit');
  const { overlay } = createIssue(emptyOverlay(), treeOf(readOnly), readOnly, 'p1', 'Neu');
  assert.equal(canRename(treeOf(readOnly, overlay), readOnly, 'n1').ok, true);
  const removed = treeOf(payload, deleteNode(emptyOverlay(), treeOf(payload), 'i10'));
  assert.equal(canRename(removed, payload, 'i11').reason, 'rules.removed');
});

test('canDelete', () => {
  const payload = standard();
  assert.deepEqual(canDelete(treeOf(payload), payload, 'i30'), { ok: true });
  assert.equal(canDelete(treeOf(payload), payload, 'p2').reason, 'rules.is_project');

  const noDelete = payloadOf([withPerms({ delete: false })], [I(1)]);
  assert.equal(canDelete(treeOf(noDelete), noDelete, 'i1').reason, 'rules.no_delete');
  const { overlay } = createIssue(emptyOverlay(), treeOf(noDelete), noDelete, 'p1', 'Neu');
  assert.equal(canDelete(treeOf(noDelete, overlay), noDelete, 'n1').ok, true);

  // Unteraufgabe in einem Projekt ohne Löschrecht
  const below = payloadOf([P(1), P(2, 1, { perms: { ...PERMS, delete: false } })], [I(1), I(2, { parent_id: 1, project_id: 2 })]);
  assert.equal(canDelete(treeOf(below), below, 'i1').reason, 'rules.no_delete_below');

  const limited = payloadOf([P(1, null, { limits: { delete: [2] } })], [I(1, { tracker_id: 1 }), I(2, { tracker_id: 2 })]);
  assert.equal(canDelete(treeOf(limited), limited, 'i1').reason, 'rules.no_delete');
  assert.equal(canDelete(treeOf(limited), limited, 'i2').ok, true);

  const removed = treeOf(payload, deleteNode(emptyOverlay(), treeOf(payload), 'i10'));
  assert.equal(canDelete(removed, payload, 'i11').reason, 'rules.removed');
});

test('defaultTracker', () => {
  const payload = payloadOf([P(1, null, { trackers: [2, 3] }), P(2, 1, { trackers: [] })], [I(1, { tracker_id: 3 }), I(2, { tracker_id: 1 })]);
  const tree = treeOf(payload);
  assert.equal(defaultTracker(tree, payload, 'i1'), 3);
  assert.equal(defaultTracker(tree, payload, 'i2'), 2);
  assert.equal(defaultTracker(tree, payload, 'p1'), 2);
  assert.equal(defaultTracker(tree, payload, 'p2'), null);
});

test('movesProject: wer wechselt mit', () => {
  const payload = standard();
  const tree = treeOf(payload);
  assert.equal(movesProject(tree, 'i30', 'i10'), null);
  assert.deepEqual(movesProject(tree, 'i10', 'i20'), { from: 1, to: 2, issues: ['i10', 'i11', 'i12'] });
  assert.deepEqual(movesProject(tree, 'i13', 'p3'), { from: 2, to: 3, issues: ['i13'] });
});

test('movesProject berücksichtigt schon umgehängte Tickets', () => {
  const payload = standard();
  const overlay = moveNode(emptyOverlay(), treeOf(payload), payload, 'i10', 'i20');
  assert.equal(movesProject(treeOf(payload, overlay), 'i30', 'i10').to, 2);
});

test('canDrag: Tickets ja, Projektknoten nein', () => {
  const payload = standard();
  const tree = treeOf(payload);
  assert.deepEqual(canDrag(tree, payload, 'i11'), { ok: true });
  assert.equal(canDrag(tree, payload, 'p1').reason, 'rules.is_project');
  assert.equal(canDrag(tree, payload, 'p2').reason, 'rules.is_project');
  assert.equal(canDrag(tree, payload, 'gibt-es-nicht').ok, false);
});

test('canDrag: ohne Bearbeiten-Recht und aus gelöschten Ästen nicht', () => {
  const readOnly = payloadOf([withPerms({ edit: false, edit_own: false })], [I(1)]);
  assert.equal(canDrag(treeOf(readOnly), readOnly, 'i1').reason, 'rules.no_edit');

  const payload = standard();
  const overlay = deleteNode(emptyOverlay(), treeOf(payload), 'i11');
  assert.equal(canDrag(treeOf(payload, overlay), payload, 'i12').reason, 'rules.removed');
});

test('canDrag: neues Ticket lässt sich immer ziehen', () => {
  const payload = payloadOf([withPerms({ edit: false, edit_own: false })], [I(1)]);
  const { overlay, key } = createIssue(emptyOverlay(), treeOf(payload), payload, 'p1', 'Neu');
  assert.deepEqual(canDrag(treeOf(payload, overlay), payload, key), { ok: true });
});

// --- Von einem Oberticket außerhalb der Karte lösen ---

test('canDetach: nur für Tickets mit Oberticket außerhalb der Karte', () => {
  const payload = payloadOf([P(1)], [I(1, { parent_id: 99 }), I(2), I(3, { parent_id: 2 })]);
  const tree = treeOf(payload);
  assert.deepEqual(canDetach(tree, payload, 'i1'), { ok: true });
  assert.deepEqual(canDetach(tree, payload, 'i2'), { ok: false, reason: 'rules.no_outside_parent' });
  assert.deepEqual(canDetach(tree, payload, 'i3'), { ok: false, reason: 'rules.no_outside_parent' });
  assert.deepEqual(canDetach(tree, payload, 'p1'), { ok: false, reason: 'rules.is_project' });
});

test('canDetach: verlangt Bearbeiten und „Unteraufgaben verwalten“, nicht in geschlossenen Projekten', () => {
  const issues = [I(1, { parent_id: 99 })];
  const check = (project) => {
    const payload = payloadOf([project], issues);
    return canDetach(treeOf(payload), payload, 'i1');
  };
  assert.deepEqual(check(P(1, null, { perms: { ...PERMS, edit: false } })), { ok: false, reason: 'rules.no_edit' });
  assert.deepEqual(check(P(1, null, { perms: { ...PERMS, subtasks: false } })), { ok: false, reason: 'rules.no_subtasks' });
  assert.deepEqual(check(P(1, null, { closed: true })), { ok: false, reason: 'rules.closed' });
});

test('canDetach: ein zum Löschen vorgemerktes Ticket lässt sich nicht lösen', () => {
  const payload = payloadOf([P(1)], [I(1, { parent_id: 99 })]);
  const overlay = deleteNode(emptyOverlay(), treeOf(payload), 'i1');
  assert.deepEqual(canDetach(treeOf(payload, overlay), payload, 'i1'), { ok: false, reason: 'rules.removed' });
});
