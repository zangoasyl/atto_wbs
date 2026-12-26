import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { P, I, PERMS, payloadOf, standard } from './fixtures.js';

const make = (payload = standard(), options = {}) => {
  const changes = [];
  const controller = createController({ payload, onChange: (reason) => changes.push(reason), ...options });
  return { controller, changes };
};

test('Anfang: nichts gewählt, nichts zu speichern', () => {
  const { controller } = make();
  assert.equal(controller.selection, null);
  assert.equal(controller.dirty, false);
  assert.equal(controller.canEdit, true);
  assert.equal(controller.tree.nodes.size, 12);
  assert.deepEqual(controller.pending(), []);
  assert.equal(controller.can.undo().ok, false);
});

test('Auswählen und Aufheben', () => {
  const { controller, changes } = make();
  controller.select('i10');
  assert.equal(controller.selection, 'i10');
  controller.select('gibt-es-nicht');
  assert.equal(controller.selection, 'i10');
  controller.select(null);
  assert.equal(controller.selection, null);
  assert.equal(changes.length, 2);
});

test('Unteraufgabe anlegen: erst nach dem Benennen ein Schritt im Verlauf', () => {
  const { controller } = make(standard(), { collapsed: ['i10'] });
  const key = controller.beginCreate('i10');
  assert.equal(key, 'n1');
  assert.equal(controller.creating, 'n1');
  assert.equal(controller.selection, 'n1');
  assert.equal(controller.tree.nodes.get('n1').parent, 'i10');
  assert.equal(controller.collapsed.has('i10'), false); // Elternknoten klappt auf
  assert.equal(controller.can.undo().ok, false);
  assert.equal(controller.dirty, false);

  assert.equal(controller.commitCreate('  Konzept  '), 'n1');
  assert.equal(controller.creating, null);
  assert.equal(controller.tree.nodes.get('n1').data.subject, 'Konzept');
  assert.equal(controller.dirty, true);
  assert.equal(controller.can.undo().ok, true);
  controller.undo();
  assert.equal(controller.tree.nodes.has('n1'), false);
  assert.equal(controller.selection, null);
  controller.redo();
  assert.equal(controller.tree.nodes.get('n1').data.subject, 'Konzept');
});

test('Anlegen ohne Betreff oder mit Abbruch hinterlässt nichts', () => {
  const { controller } = make();
  controller.select('i10');
  controller.beginCreate('i10');
  assert.equal(controller.commitCreate('   '), null);
  assert.equal(controller.tree.nodes.has('n1'), false);
  assert.equal(controller.selection, 'i10');
  assert.equal(controller.dirty, false);

  controller.beginCreate('i10');
  controller.cancelCreate();
  assert.equal(controller.creating, null);
  assert.equal(controller.selection, 'i10');
  assert.equal(controller.can.undo().ok, false);
});

test('Geschwister anlegen hängt unter denselben Elternknoten', () => {
  const { controller } = make();
  // Erst anlegen, dann nachsehen: der Baum wird bei jeder Änderung neu gebaut.
  const first = controller.beginSibling('i11');
  assert.equal(controller.tree.nodes.get(first).parent, 'i10');
  controller.cancelCreate();
  const second = controller.beginSibling('i30');
  assert.equal(controller.tree.nodes.get(second).parent, 'p1');
  controller.cancelCreate();
  assert.equal(controller.beginSibling('p1'), null);
  assert.equal(controller.can.sibling('p1').ok, false);
  assert.equal(controller.can.sibling('p2').reason, 'rules.is_project');
});

test('Anlegen ohne Recht geht nicht und nennt den Grund', () => {
  const payload = payloadOf([P(1, null, { perms: { ...PERMS, add: false } })], [I(1)]);
  const { controller } = make(payload);
  assert.equal(controller.beginCreate('i1'), null);
  assert.equal(controller.can.child('i1').reason, 'rules.no_add');
  assert.equal(controller.creating, null);
});

test('Umbenennen', () => {
  const { controller } = make();
  assert.equal(controller.rename('i10', ' Neuer Name '), true);
  assert.equal(controller.tree.nodes.get('i10').data.subject, 'Neuer Name');
  assert.equal(controller.tree.nodes.get('i10').state, 'changed');
  assert.equal(controller.rename('i10', 'Neuer Name'), false); // unverändert
  assert.equal(controller.rename('i10', '   '), false);        // leer: bleibt
  assert.equal(controller.rename('p2', 'X'), false);
  controller.undo();
  assert.equal(controller.tree.nodes.get('i10').data.subject, 'T10');
  assert.equal(controller.dirty, false);
});

test('Löschen und Wiederherstellen', () => {
  const { controller } = make();
  controller.select('i11');
  assert.equal(controller.remove('i11'), true);
  assert.equal(controller.tree.nodes.get('i12').removed, true);
  assert.equal(controller.selection, 'i11');
  assert.equal(controller.can.remove('i12').ok, false);
  assert.equal(controller.can.restore('i11').ok, true);
  assert.equal(controller.can.restore('i12').ok, false);
  assert.equal(controller.restore('i11'), true);
  assert.equal(controller.tree.nodes.get('i11').removed, false);
  assert.equal(controller.dirty, false);
});

test('Löschen eines neuen Tickets wählt dessen Elternknoten', () => {
  const { controller } = make();
  controller.beginCreate('i10');
  controller.commitCreate('Neu');
  assert.equal(controller.remove('n1'), true);
  assert.equal(controller.tree.nodes.has('n1'), false);
  assert.equal(controller.selection, 'i10');
});

test('Umhängen prüft die Regeln', () => {
  const { controller } = make();
  assert.equal(controller.move('i10', 'i12'), false);
  assert.equal(controller.can.move('i10', 'i12').reason, 'rules.own_descendant');
  assert.equal(controller.move('i30', 'i10'), true);
  assert.equal(controller.tree.nodes.get('i30').parent, 'i10');
});

test('Umhängen klappt das Ziel auf', () => {
  const { controller } = make(standard(), { collapsed: ['i10'] });
  controller.move('i30', 'i10');
  assert.equal(controller.collapsed.has('i10'), false);
});

test('Klappen und „Erledigte zeigen“', () => {
  const payload = payloadOf([P(1)], [I(1), I(2, { parent_id: 1, closed: true, status_id: 5 })]);
  const { controller } = make(payload);
  assert.deepEqual(controller.childrenOf('i1'), []);
  controller.setShowClosed(true);
  assert.deepEqual(controller.childrenOf('i1'), ['i2']);
  controller.toggle('i1');
  assert.equal(controller.collapsed.has('i1'), true);
  controller.toggle('i1');
  assert.equal(controller.collapsed.has('i1'), false);
});

test('gemerkte Klappzustände für unbekannte Knoten fallen weg', () => {
  const { controller } = make(standard(), { collapsed: ['i10', 'i999'] });
  assert.deepEqual([...controller.collapsed], ['i10']);
});

test('ohne Schreibrechte ist die Karte reine Ansicht', () => {
  const none = { add: false, edit: false, edit_own: false, delete: false, subtasks: false, notes: false };
  const { controller } = make(payloadOf([P(1, null, { perms: none })], [I(1)]));
  assert.equal(controller.canEdit, false);
  assert.equal(controller.beginCreate('p1'), null);
  assert.equal(controller.rename('i1', 'X'), false);
  assert.equal(controller.remove('i1'), false);
});

test('jede Änderung meldet sich einmal', () => {
  const { controller, changes } = make();
  controller.rename('i10', 'X');
  controller.remove('i30');
  controller.undo();
  assert.equal(changes.length, 3);
});

test('Umhängen wählt das umgehängte Ticket aus', () => {
  const { controller } = make();
  controller.select('i10');
  controller.move('i30', 'i10');
  assert.equal(controller.selection, 'i30');
});

test('Projektwechsel beim Umhängen: wer wechselt wohin', () => {
  const { controller } = make();
  // 11 (P1) hat 12 (P1) unter sich; 13 und 14 liegen in anderen Projekten und bleiben dort
  assert.deepEqual(controller.projectSwitch('i11', 'i20'), { from: 1, to: 2, issues: ['i11', 'i12'], existing: 2 });
  assert.equal(controller.projectSwitch('i30', 'i10'), null);
  assert.equal(controller.projectSwitch('i30', 'p1'), null);
});

test('Projektwechsel: neue Tickets zählen nicht als bestehende', () => {
  const { controller } = make();
  controller.beginCreate('i30');
  const key = controller.commitCreate('Neu');
  assert.deepEqual(controller.projectSwitch(key, 'p2'), { from: 1, to: 2, issues: [key], existing: 0 });
  assert.equal(controller.projectSwitch('i30', 'p2').existing, 1);
  assert.deepEqual(controller.projectSwitch('i30', 'p2').issues, ['i30', key]);
});

test('can.drag', () => {
  const { controller } = make();
  assert.equal(controller.can.drag('i10').ok, true);
  assert.equal(controller.can.drag('p2').ok, false);
});

test('show: wählt aus und klappt die Vorfahren auf', () => {
  const { controller } = make(standard(), { collapsed: ['i10', 'i11', 'i30'] });
  controller.show('i12');
  assert.equal(controller.selection, 'i12');
  assert.deepEqual([...controller.collapsed], ['i30']);
  controller.show('gibt-es-nicht');
  assert.equal(controller.selection, 'i12');
});

test('gesperrt, solange über einen Entwurf nicht entschieden ist: kein Befehl ändert etwas', () => {
  const { controller } = make();
  controller.select('i30');
  controller.hold('rules.draft_pending');
  const blocked = { ok: false, reason: 'rules.draft_pending' };
  assert.deepEqual(controller.can.rename('i30'), blocked);
  assert.deepEqual(controller.can.child('i30'), blocked);
  assert.deepEqual(controller.can.remove('i30'), blocked);
  assert.deepEqual(controller.can.drag('i30'), blocked);
  assert.deepEqual(controller.can.move('i30', 'i10'), blocked);
  assert.equal(controller.rename('i30', 'X'), false);
  assert.equal(controller.remove('i30'), false);
  assert.equal(controller.move('i30', 'i10'), false);
  assert.equal(controller.beginCreate('i30'), null);
  assert.equal(controller.dirty, false);
  controller.release();
  assert.equal(controller.rename('i30', 'X'), true);
});

test('einen Entwurf wiederherstellen hebt die Sperre auf', () => {
  const { controller } = make();
  controller.hold('rules.draft_pending');
  const saved = { overlay: { edits: { i30: { subject: 'Aus dem Entwurf' } }, created: {}, deleted: [], held: {}, seq: 0 }, bases: {} };
  assert.equal(controller.restoreDraft(saved), true);
  assert.equal(controller.tree.nodes.get('i30').data.subject, 'Aus dem Entwurf');
  assert.equal(controller.rename('i10', 'Weiter'), true);
});

// --- Anordnung (Etappe 3) ---

const arranged = (nodes = {}, can_save = true) => ({ ...standard(), layout: { can_save, nodes } });
const E = (parent, extra = {}) => ({ parent, pos: null, side: null, rank: null, ...extra });

test('Frei platzieren ist ein Schritt im Verlauf und lässt sich zurücknehmen', () => {
  const { controller, changes } = make(arranged());
  assert.equal(controller.canSaveLayout, true);
  assert.equal(controller.layoutEntry('i11'), null);
  assert.equal(controller.place('i11', { pos: [80, 20] }), true);
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20] }));
  assert.equal(controller.dirty, true);
  assert.deepEqual(changes, ['edit']);
  assert.equal(controller.place('i11', { pos: [80, 20] }), false); // nichts Neues
  controller.undo();
  assert.equal(controller.layoutEntry('i11'), null);
  assert.equal(controller.dirty, false);
});

test('Anordnen dürfen alle; nur Wurzel und zum Löschen vorgemerkte Knoten nicht', () => {
  const payload = arranged({}, false);
  for (const project of payload.projects) project.perms = { ...PERMS, add: false, edit: false, delete: false, subtasks: false };
  const { controller } = make(payload);
  assert.equal(controller.canEdit, false);
  assert.equal(controller.can.arrange('i11').ok, true);
  assert.equal(controller.can.arrange('p2').ok, true); // Unterprojekt
  assert.deepEqual(controller.can.arrange('p1'), { ok: false, reason: 'rules.is_root' });
  assert.equal(controller.can.arrange('gibt-es-nicht').ok, false);
  assert.equal(controller.place('p1', { pos: [1, 1] }), false);

  const { controller: editor } = make(arranged());
  editor.remove('i30');
  assert.deepEqual(editor.can.arrange('i30'), { ok: false, reason: 'rules.removed' });
});

test('Ohne das Recht zählt die Anordnung nicht als ungespeicherte Änderung', () => {
  const { controller } = make(arranged({}, false));
  assert.equal(controller.canSaveLayout, false);
  assert.equal(controller.place('i11', { pos: [80, 20] }), true);
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20] }));
  assert.equal(controller.dirty, false);
  assert.equal(controller.can.save().ok, false);
  assert.deepEqual(controller.pending(), []);
  assert.deepEqual(controller.draft().overlay.layout, {});
  assert.equal(controller.can.undo().ok, true); // zurücknehmen geht trotzdem
});

test('Position zurücksetzen reiht den Knoten wieder ein', () => {
  const { controller } = make(arranged({ i11: E('i10', { pos: [80, 20], rank: 1 }) }));
  assert.equal(controller.can.resetPosition('i11').ok, true);
  assert.deepEqual(controller.can.resetPosition('i12'), { ok: false, reason: 'rules.not_free' });
  assert.equal(controller.resetPosition('i11'), true);
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { rank: 1 }));
  assert.equal(controller.resetPosition('i11'), false);
});

test('Einreihen sortiert die Geschwister; childrenOf folgt dem Rang', () => {
  const { controller } = make(arranged());
  assert.deepEqual(controller.childrenOf('i11'), ['i12', 'i13', 'i14']);
  assert.equal(controller.insert('i14', 'i11', 'i12'), true);
  assert.deepEqual(controller.childrenOf('i11'), ['i14', 'i12', 'i13']);
  assert.equal(controller.insert('i14', 'i11', 'i12'), false); // steht schon dort
  assert.equal(controller.insert('i12', 'i11', null), true);  // ans Ende
  assert.deepEqual(controller.childrenOf('i11'), ['i14', 'i13', 'i12']);
});

test('childrenOf folgt dem gespeicherten Rang, solange der Elternknoten stimmt', () => {
  const { controller } = make(arranged({ i14: E('i11', { rank: 0 }), i12: E('i99', { rank: 0 }) }));
  assert.deepEqual(controller.childrenOf('i11'), ['i14', 'i12', 'i13']);
});

test('Einreihen bei einem anderen Elternknoten hängt zugleich um – ein Schritt', () => {
  const { controller } = make(arranged());
  assert.equal(controller.insert('i30', 'i11', 'i13'), true);
  assert.equal(controller.tree.nodes.get('i30').parent, 'i11');
  assert.deepEqual(controller.childrenOf('i11'), ['i12', 'i30', 'i13', 'i14']);
  assert.equal(controller.selection, 'i30');
  controller.undo();
  assert.equal(controller.tree.nodes.get('i30').parent, 'p1');
  assert.deepEqual(controller.childrenOf('i11'), ['i12', 'i13', 'i14']);
  assert.equal(controller.can.undo().ok, false);
});

test('Einreihen woanders geht nur, wenn das Umhängen erlaubt ist', () => {
  const { controller } = make(arranged());
  assert.equal(controller.insert('i10', 'i11', null), false); // unter die eigene Unteraufgabe
  assert.equal(controller.insert('p2', 'i10', null), false);  // Projekte hängen nicht um
  assert.equal(controller.dirty, false);
});

test('Nach dem Umhängen gilt die alte Anordnung nicht mehr, nach dem Zurückhängen wieder', () => {
  const { controller } = make(arranged({ i12: E('i11', { pos: [80, 20] }) }));
  controller.move('i12', 'i30');
  assert.equal(controller.layoutEntry('i12'), null);
  controller.undo();
  assert.deepEqual(controller.layoutEntry('i12'), E('i11', { pos: [80, 20] }));
});

test('Neu anordnen verwirft jede Anordnung der Karte', () => {
  const { controller } = make(arranged({ i11: E('i10', { pos: [80, 20] }), i30: E('p1', { side: 'L', rank: 0 }) }));
  controller.place('i12', { pos: [5, 5] });
  assert.equal(controller.can.resetLayout().ok, true);
  assert.equal(controller.resetLayout(), true);
  for (const key of ['i11', 'i12', 'i30']) assert.equal(controller.layoutEntry(key), null);
  assert.deepEqual(controller.pending(), [{ kind: 'layout', count: 2, ready: 2, frames: 0 }]);
  assert.equal(controller.resetLayout(), false);
  assert.deepEqual(controller.can.resetLayout(), { ok: false, reason: 'rules.nothing_arranged' });
});

test('Die Änderungsliste führt die Anordnung als einen Eintrag; Verwerfen nimmt sie ganz zurück', () => {
  const { controller } = make(arranged());
  controller.rename('i30', 'Neu');
  controller.place('i11', { pos: [80, 20] });
  controller.place('i12', { pos: [10, 10] });
  const pending = controller.pending();
  assert.deepEqual(pending.map((change) => change.kind), ['update', 'layout']);
  assert.deepEqual(pending[1], { kind: 'layout', count: 2, ready: 2, frames: 0 });
  assert.equal(controller.can.discard(pending[1]).ok, true);
  assert.equal(controller.discard(pending[1]), true);
  assert.equal(controller.layoutEntry('i11'), null);
  assert.deepEqual(controller.pending().map((change) => change.kind), ['update']);
});

test('Der Entwurf enthält die Anordnung; Wiederherstellen holt sie zurück', () => {
  const { controller } = make(arranged());
  controller.place('i11', { pos: [80, 20] });
  const draft = structuredClone(controller.draft());
  assert.deepEqual(draft.overlay.layout, { i11: { parent: 'i10', pos: [80, 20] } });

  const { controller: later } = make(arranged());
  assert.equal(later.restoreDraft(draft), true);
  assert.deepEqual(later.layoutEntry('i11'), E('i10', { pos: [80, 20] }));
  assert.equal(later.dirty, true);
});

test('Solange die Karte gesperrt ist, lässt sich nichts anordnen', () => {
  const { controller } = make(arranged());
  controller.hold('rules.draft_pending');
  assert.deepEqual(controller.can.arrange('i11'), { ok: false, reason: 'rules.draft_pending' });
  assert.equal(controller.place('i11', { pos: [80, 20] }), false);
  assert.equal(controller.insert('i14', 'i11', 'i12'), false);
  assert.equal(controller.resetLayout(), false);
});

// --- Befunde der Prüfung von Etappe 3 ---

test('Die Änderungsliste sagt, wie viel der Anordnung sich jetzt senden lässt', () => {
  const { controller } = make(arranged());
  controller.place('i11', { pos: [80, 20] });
  assert.deepEqual(controller.pending(), [{ kind: 'layout', count: 1, ready: 1, frames: 0 }]);
});

test('Anordnung unter einem neuen Elternknoten wartet auf das Umhängen und ist bis dahin nicht sendbar', () => {
  const { controller } = make(arranged());
  controller.move('i30', 'i10');
  controller.place('i30', { pos: [80, 20] });
  const layout = controller.pending().find((change) => change.kind === 'layout');
  assert.equal(layout.count, 1);
  assert.equal(layout.ready, 0);
  // Geschwister, die schon dort hängen, lassen sich dagegen gleich senden.
  controller.insert('i30', 'i10', null);
  assert.ok(controller.pending().find((change) => change.kind === 'layout').ready > 0);
});

test('Gilt vom Entwurf nichts mehr, endet die Sperre – und die Oberfläche erfährt es', () => {
  const { controller, changes } = make();
  controller.hold('rules.draft_pending');
  changes.length = 0;
  const stale = { overlay: { edits: {}, created: {}, deleted: [], held: {}, layout: {}, seq: 0 }, bases: {} };
  assert.equal(controller.restoreDraft(stale), false);
  assert.equal(controller.locked, null);
  assert.deepEqual(changes, ['view']);
});
