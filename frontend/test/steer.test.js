// Steuern: Mehrfachauswahl, Felder setzen, Detail-Felder und Kommentar im Controller,
// gegen einen nachgebauten Server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { saveDraft, loadDraft } from '../src/state/draft.js';
import { I, P, payloadOf, standard } from './fixtures.js';

const LATER = '2026-12-21T12:00:00Z';
const CF = (id, extra = {}) => ({ id, name: `Feld ${id}`, format: 'string', multiple: false, value: null, text: '', choices: null, editable: true, ...extra });
const DETAIL = (extra = {}) => ({
  updated_on: '2026-12-21T10:00:00Z', editable: true, can_comment: true, description: 'Alt', description_html: '<p>Alt</p>',
  choices: { tracker_id: [1, 2], status_id: [1, 5], priority_id: [4, 5], assigned_to_id: [7, 8], fixed_version_id: [3] },
  readonly: [], required: [], derived: [], hidden: [], custom_fields: [CF(2, { value: 'abc' }), CF(3, { format: 'list', multiple: true, value: ['b', 'a'], choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }] })],
  ...extra,
});
const isDetail = (field) => field === 'description' || /^cf_\d+$/.test(field);
const coreOf = (attrs) => Object.fromEntries(Object.entries(attrs).filter(([field]) => !isDetail(field)));

function setup(payload = standard(), { details = {} } = {}) {
  const server = {
    data: structuredClone(payload), detailCalls: [], applyCalls: [], comments: [], verdicts: {}, nextId: 101,
    failComment: null, failDetails: null, details,
  };
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const io = {
    async details(request) {
      server.detailCalls.push(structuredClone(request));
      if (server.failDetails) throw server.failDetails;
      const history = request.history ? { journals: [], journals_more: 0 } : {};
      const detailFor = (id) => {
        const detail = server.details[id] === undefined ? DETAIL({ updated_on: find(id)?.updated_on }) : server.details[id];
        return detail && { ...detail, ...history };
      };
      return {
        issues: Object.fromEntries(request.ids.map((id) => [id, detailFor(id)]).filter(([, detail]) => detail)),
        new: Object.fromEntries(request.fresh.map(([project, tracker]) => [`${project}:${tracker}`,
          server.details[`${project}:${tracker}`] ?? DETAIL({ updated_on: null, description: '', can_comment: false })])),
        users: { 8: { name: 'Bea' } },
        versions: { 3: { name: 'v1', project_id: 1, status: 'open' } },
      };
    },
    async apply(body) {
      server.applyCalls.push(structuredClone(body.changes));
      const results = body.changes.map((change) => {
        const key = change.op === 'create' ? change.key : `i${change.id}`;
        if (server.verdicts[key]) return { key, ...server.verdicts[key] };
        if (change.op === 'create') {
          const id = server.nextId++;
          server.data.issues.push(I(id, { ...coreOf(change.attrs), parent_id: change.attrs.parent_id ?? null }));
          return { key, status: 'created', id };
        }
        if (change.op === 'delete') {
          const doomed = new Set([change.id, ...change.base.descendants]);
          server.data.issues = server.data.issues.filter((item) => !doomed.has(item.id));
          return { key, status: 'deleted' };
        }
        const issue = Object.assign(find(change.id), coreOf(change.attrs), { updated_on: LATER });
        issue.closed = server.data.statuses[issue.status_id]?.closed ?? false; // wie der Server: aus dem Status
        return { key, status: 'updated' };
      });
      return { results, data: structuredClone(server.data) };
    },
    async load() { return structuredClone(server.data); },
    async token() { return 'tok'; },
    async comment(body, token) {
      server.comments.push([structuredClone(body), token]);
      if (server.failComment) throw server.failComment;
      const before = find(body.id).updated_on;
      find(body.id).updated_on = LATER;
      return { issue: { id: body.id, updated_on: LATER, previous_on: before }, journal: { id: 900, user: 'Ich', at: LATER, notes_html: `<p>${body.notes}</p>`, details: [] } };
    },
  };
  const changes = [];
  const controller = createController({ payload, io, onChange: (reason) => changes.push(reason) });
  return { controller, server, changes, io };
}

// --- Mehrfachauswahl ---

test('Auswahl: hinzufügen und umschalten; selected steht in Baumreihenfolge, selection ist der zuletzt gewählte', () => {
  const { controller, changes } = setup();
  assert.deepEqual(controller.selected, []);
  controller.select('i30');
  assert.deepEqual(controller.selected, ['i30']);
  controller.select('i10', { add: true });
  assert.deepEqual(controller.selected, ['i10', 'i30']);
  assert.equal(controller.selection, 'i10');
  assert.equal(controller.isSelected('i30'), true);
  controller.select('i10', { toggle: true });
  assert.deepEqual(controller.selected, ['i30']);
  assert.equal(controller.selection, 'i30');
  controller.select('i12', { toggle: true });
  assert.deepEqual(controller.selected, ['i12', 'i30']);
  controller.select('i12');
  assert.deepEqual(controller.selected, ['i12']);
  controller.select(null);
  assert.deepEqual(controller.selected, []);
  assert.equal(controller.selection, null);
  assert.ok(changes.every((reason) => reason === 'select'));
});

test('Auswahl: Projektknoten gehören nie zu einer Mehrfachauswahl', () => {
  const { controller } = setup();
  controller.select('p1');
  assert.deepEqual(controller.selected, ['p1']);
  controller.select('i10', { add: true });
  assert.deepEqual(controller.selected, ['i10']);
  controller.select('p2', { add: true });
  assert.deepEqual(controller.selected, ['i10']);
  controller.select('p2', { toggle: true });
  assert.deepEqual(controller.selected, ['i10']);
});

test('Auswahl: mehrere auf einmal; Unbekanntes und Projekte fallen weg', () => {
  const { controller } = setup();
  controller.selectMany(['i30', 'p1', 'i12', 'i999', 'i10']);
  assert.deepEqual(controller.selected, ['i10', 'i12', 'i30']);
  assert.equal(controller.selection, 'i10');
  controller.selectMany([]);
  assert.deepEqual(controller.selected, []);
});

test('Auswahl: mehrere auf einmal mit führendem Knoten; ist er nicht dabei, führt der erste', () => {
  const { controller, changes } = setup();
  controller.selectMany(['i10', 'i12', 'i30'], 'i12');
  assert.deepEqual([controller.selected, controller.selection], [['i10', 'i12', 'i30'], 'i12']);
  controller.selectMany(['i10', 'i30'], 'i12');
  assert.deepEqual([controller.selected, controller.selection], [['i10', 'i30'], 'i10']);
  assert.deepEqual(changes, ['select', 'select']);
});

test('Auswahl: was es nicht mehr gibt, fällt heraus', () => {
  const { controller } = setup();
  const key = controller.beginCreate('i10');
  controller.commitCreate('Neu');
  controller.select('i30', { add: true });
  assert.deepEqual(controller.selected, [key, 'i30']);
  controller.undo();
  assert.deepEqual(controller.selected, ['i30']);
  assert.equal(controller.selection, 'i30');
});

// --- Details ---

test('Details: für alle gewählten Tickets in einer Anfrage, danach aus dem Speicher', async () => {
  const { controller, server, changes } = setup();
  assert.equal(controller.detailOf('i10'), null);
  await controller.ensureDetails(['i10', 'i11', 'p1']);
  assert.deepEqual(server.detailCalls, [{ ids: [10, 11], fresh: [], history: false }]);
  assert.equal(controller.detailOf('i10').description, 'Alt');
  assert.ok(changes.includes('details'));
  await controller.ensureDetails(['i10']);
  assert.equal(server.detailCalls.length, 1);
});

test('Details: Namen aus der Auskunft ergänzen die Listen der Karte und überstehen ein Speichern', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  assert.equal(controller.payload.users[8].name, 'Bea');
  assert.equal(controller.payload.versions[3].name, 'v1');
  controller.setField(['i10'], 'assigned_to_id', 8);
  await controller.save();
  assert.equal(controller.payload.users[8].name, 'Bea');
});

test('Details: Nachgeladene Namen sind als solche gekennzeichnet – sie zählen nicht für die Farben', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  assert.equal(controller.payload.users[8].extra, true);
  assert.equal(controller.payload.versions[3].extra, true);
});

test('Details: neue Tickets fragen nach Projekt und Tracker', async () => {
  const { controller, server } = setup();
  const key = controller.beginCreate('i20'); // Projekt 2
  controller.commitCreate('Neu');
  await controller.ensureDetails([key, 'i10']);
  assert.deepEqual(server.detailCalls, [{ ids: [10], fresh: [[2, 1]], history: false }]);
  assert.deepEqual(controller.choicesFor([key], 'status_id'), { ok: true, values: [1, 5], current: null, required: true });
});

test('Details: schlägt das Laden fehl, bleibt die Auskunft offen und der Fehler kommt beim Aufrufer an', async () => {
  const { controller, server } = setup();
  server.failDetails = new ApiError('network');
  await assert.rejects(controller.ensureDetails(['i10']), ApiError);
  assert.deepEqual(controller.can.setField(['i10'], 'status_id'), { ok: false, reason: 'rules.details_pending' });
});

test('Details: Liefert der Server zu einem Ticket nichts, nennt das Setzen eines Feldes diesen Grund – nicht „wird noch geladen“', async () => {
  const { controller, server } = setup();
  server.details[10] = null;
  await controller.ensureDetails(['i10', 'i30']);
  assert.deepEqual(controller.can.setField(['i10'], 'status_id'), { ok: false, reason: 'rules.details_gone' });
  assert.deepEqual(controller.can.setField(['i30', 'i10'], 'status_id', 5), { ok: false, reason: 'rules.details_gone' });
  assert.deepEqual(controller.can.setField(['i30'], 'status_id'), { ok: true });
});

// --- Felder setzen ---

test('Feld setzen braucht die Auskunft; danach für alle Gewählten in einem Schritt', async () => {
  const { controller } = setup();
  assert.deepEqual(controller.can.setField(['i10', 'i30'], 'status_id'), { ok: false, reason: 'rules.details_pending' });
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 0);
  await controller.ensureDetails(['i10', 'i30']);
  assert.deepEqual(controller.can.setField(['i10', 'i30'], 'status_id'), { ok: true });
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 2);
  assert.equal(controller.tree.nodes.get('i10').data.status_id, 5);
  assert.equal(controller.tree.nodes.get('i30').data.closed, true);
  assert.deepEqual(controller.pending().map((change) => [change.key, change.fields]), [
    ['i10', [{ field: 'status_id', from: 1, to: 5 }]], ['i30', [{ field: 'status_id', from: 1, to: 5 }]],
  ]);
  controller.undo();
  assert.deepEqual(controller.pending(), []);
});

test('Erledigen bei ausgeblendeten Erledigten: das Ticket bleibt stehen, bis es gespeichert ist', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i30', 'i21']);
  assert.equal(controller.setField(['i30', 'i21'], 'status_id', 5), 2);
  assert.equal(controller.tree.nodes.get('i30').data.closed, true);
  assert.equal(controller.childrenOf('p1').includes('i30'), true);
  assert.deepEqual(controller.childrenOf('i20'), ['i21']);
  await controller.save();
  assert.equal(controller.childrenOf('p1').includes('i30'), false);
  assert.deepEqual(controller.childrenOf('i20'), []);
});

test('Feld setzen: ein einzelner Schlüssel geht auch ohne Liste', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  assert.equal(controller.setField('i10', 'status_id', 5), 1);
});

test('Feld setzen: Tickets, die den Wert schon haben, zählen nicht; ändert sich nichts, entsteht kein Schritt', async () => {
  const payload = standard();
  payload.issues.find((issue) => issue.id === 30).status_id = 5;
  const { controller } = setup(payload);
  await controller.ensureDetails(['i10', 'i30']);
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 1);
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 0);
  controller.undo();
  assert.equal(controller.can.undo().ok, false);
});

test('Gemischte Auswahl: angeboten wird nur, was für alle gilt; sonst geschieht nichts', async () => {
  const { controller } = setup(standard(), { details: { 30: DETAIL({ choices: { ...DETAIL().choices, status_id: [1] } }) } });
  await controller.ensureDetails(['i10', 'i30']);
  assert.deepEqual(controller.choicesFor(['i10', 'i30'], 'status_id'), { ok: true, values: [1], current: 1, required: true });
  assert.deepEqual(controller.can.setField(['i10', 'i30'], 'status_id', 5), { ok: false, reason: 'rules.value_not_allowed' });
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 0);
  assert.deepEqual(controller.pending(), []);
  assert.equal(controller.setField(['i10'], 'status_id', 5), 1);
});

test('Auswahlwerte: gemeinsamer aktueller Wert oder keiner; freiwillige Felder dürfen leer sein', async () => {
  const payload = standard();
  payload.issues.find((issue) => issue.id === 30).assigned_to_id = 7;
  const { controller } = setup(payload);
  await controller.ensureDetails(['i10', 'i30']);
  assert.deepEqual(controller.choicesFor(['i10', 'i30'], 'assigned_to_id'), { ok: true, values: [7, 8], current: undefined, required: false });
  assert.deepEqual(controller.choicesFor(['i30'], 'assigned_to_id'), { ok: true, values: [7, 8], current: 7, required: false });
  assert.equal(controller.setField(['i30'], 'assigned_to_id', null), 1);
  assert.deepEqual(controller.can.setField(['i30'], 'status_id', null), { ok: false, reason: 'rules.field_required' });
});

test('Nicht bearbeitbares Ticket in der Auswahl sperrt das Setzen für alle, mit Grund', async () => {
  const { controller } = setup(standard(), { details: { 30: DETAIL({ editable: false }) } });
  await controller.ensureDetails(['i10', 'i30']);
  assert.deepEqual(controller.can.setField(['i10', 'i30'], 'status_id'), { ok: false, reason: 'rules.no_edit' });
  assert.deepEqual(controller.choicesFor(['i10', 'i30'], 'status_id'), { ok: false, reason: 'rules.no_edit' });
  assert.equal(controller.setField(['i10', 'i30'], 'status_id', 5), 0);
});

test('Gesperrte, berechnete und Pflichtfelder', async () => {
  const { controller } = setup(standard(), { details: { 10: DETAIL({ readonly: ['due_date'], derived: ['start_date'], required: ['assigned_to_id'] }) } });
  await controller.ensureDetails(['i10']);
  assert.deepEqual(controller.can.setField(['i10'], 'due_date'), { ok: false, reason: 'rules.field_readonly' });
  assert.deepEqual(controller.can.setField(['i10'], 'start_date'), { ok: false, reason: 'rules.field_derived' });
  assert.deepEqual(controller.can.setField(['i10'], 'assigned_to_id', null), { ok: false, reason: 'rules.field_required' });
  assert.deepEqual(controller.choicesFor(['i10'], 'assigned_to_id'), { ok: true, values: [7, 8], current: null, required: true });
});

test('Projektknoten, gelöschte Tickets und leere Auswahl lassen sich nicht setzen', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  assert.deepEqual(controller.can.setField([], 'status_id'), { ok: false, reason: 'rules.nothing_selected' });
  assert.deepEqual(controller.can.setField(['p1'], 'status_id'), { ok: false, reason: 'rules.is_project' });
  controller.remove('i10');
  assert.deepEqual(controller.can.setField(['i10'], 'status_id'), { ok: false, reason: 'rules.removed' });
});

test('Datum und Schätzung gehen als Wert in die Auflage und in die Anfrage', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'due_date', '2026-12-24');
  controller.setField(['i10'], 'estimated_hours', 2.5);
  await controller.save();
  assert.deepEqual(server.applyCalls[0], [{ op: 'update', id: 10, base: { due_date: null, estimated_hours: null }, attrs: { due_date: '2026-12-24', estimated_hours: 2.5 } }]);
  assert.equal(controller.dirty, false);
});

// --- Detail-Felder: Beschreibung und benutzerdefinierte Felder ---

test('Beschreibung ändern: der geladene Wert wird Grundlage und geht mit in die Anfrage', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  assert.equal(controller.setField(['i10'], 'description', 'Neu'), 1);
  assert.deepEqual(controller.overlay.detailBase, { i10: { description: 'Alt' } });
  assert.deepEqual(controller.pending()[0].fields, [{ field: 'description', from: 'Alt', to: 'Neu' }]);
  assert.deepEqual(controller.tree.nodes.get('i10').changed, ['description']);
  await controller.save();
  assert.deepEqual(server.applyCalls[0], [{ op: 'update', id: 10, base: { description: 'Alt' }, attrs: { description: 'Neu' } }]);
  assert.equal(controller.dirty, false);
  assert.deepEqual(controller.overlay.detailBase, {});
});

test('Zurück auf den geladenen Wert: die Änderung verschwindet samt Grundlage', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'description', 'Neu');
  controller.setField(['i10'], 'description', 'Alt');
  assert.equal(controller.dirty, false);
  assert.deepEqual(controller.overlay.detailBase, {});
});

test('Beschreibung leeren ist eine Änderung und bleibt es bis zum Speichern', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'description', null);
  assert.equal(controller.dirty, true);
  await controller.save();
  assert.deepEqual(server.applyCalls[0][0].attrs, { description: null });
  assert.equal(controller.dirty, false);
});

test('Benutzerdefinierte Felder: Text und Mehrfachauswahl; gleiche Liste in anderer Reihenfolge ist keine Änderung', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  assert.equal(controller.setField(['i10'], 'cf_3', ['a', 'b']), 0);
  assert.equal(controller.setField(['i10'], 'cf_3', ['c']), 1);
  assert.equal(controller.setField(['i10'], 'cf_2', 'xyz'), 1);
  assert.deepEqual(controller.can.setField(['i10'], 'cf_3', ['z']), { ok: false, reason: 'rules.value_not_allowed_one' }); // ein einzelnes Ticket
  assert.deepEqual(controller.pending()[0].fields, [
    { field: 'cf_2', from: 'abc', to: 'xyz' }, { field: 'cf_3', from: ['b', 'a'], to: ['c'] },
  ]);
  await controller.save();
  assert.deepEqual(server.applyCalls[0], [{ op: 'update', id: 10, base: { cf_2: 'abc', cf_3: ['b', 'a'] }, attrs: { cf_2: 'xyz', cf_3: ['c'] } }]);
});

test('Kern- und Detail-Feld zusammen: nach dem Speichern ist beides erledigt', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'status_id', 5);
  controller.setField(['i10'], 'description', 'Neu');
  await controller.save();
  assert.deepEqual(server.applyCalls[0][0].base, { description: 'Alt', status_id: 1 });
  assert.equal(controller.dirty, false);
});

test('Konflikt an der Beschreibung: beide Werte stehen da; „Meinen Wert durchsetzen“ sendet den fremden als Grundlage', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'description', 'Meins');
  server.verdicts.i10 = { status: 'conflict', fields: { description: { mine: 'Meins', theirs: 'Fremd', by: 'Bea', at: LATER } } };
  const summary = await controller.save();
  assert.equal(summary.failed, 1);
  const [change] = controller.pending();
  assert.deepEqual(change.fields, [{ field: 'description', from: 'Alt', to: 'Meins' }]);
  assert.deepEqual(change.held.fields.description, { mine: 'Meins', theirs: 'Fremd', by: 'Bea', at: LATER });

  controller.resolveMine('i10');
  assert.deepEqual(controller.overlay.detailBase, { i10: { description: 'Fremd' } });
  delete server.verdicts.i10;
  await controller.save();
  assert.deepEqual(server.applyCalls.at(-1), [{ op: 'update', id: 10, base: { description: 'Fremd' }, attrs: { description: 'Meins' } }]);
  assert.equal(controller.dirty, false);
});

test('Konflikt an der Beschreibung: „Stand aus Redmine behalten“ verwirft die Änderung samt Grundlage', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'description', 'Meins');
  controller.setField(['i10'], 'status_id', 5);
  server.verdicts.i10 = { status: 'conflict', fields: { description: { mine: 'Meins', theirs: 'Fremd' } } };
  await controller.save();
  controller.resolveTheirs('i10');
  assert.deepEqual(controller.overlay.detailBase, {});
  assert.deepEqual(controller.pending()[0].fields, [{ field: 'status_id', from: 1, to: 5 }]);
});

test('Abgelehnte Detail-Änderung bleibt mit Grundlage stehen und wird wieder gesendet', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'cf_2', 'xyz');
  server.verdicts.i10 = { status: 'rejected', errors: ['Feld 2 ist ungültig'] };
  await controller.save();
  assert.equal(controller.dirty, true);
  assert.deepEqual(controller.overlay.detailBase, { i10: { cf_2: 'abc' } });
  delete server.verdicts.i10;
  await controller.save();
  assert.deepEqual(server.applyCalls.at(-1)[0].base, { cf_2: 'abc' });
});

test('Detail-Änderung verwerfen nimmt auch die Grundlage weg', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  controller.setField(['i10'], 'description', 'Neu');
  controller.discard(controller.pending()[0]);
  assert.deepEqual(controller.overlay.detailBase, {});
  assert.equal(controller.dirty, false);
});

test('Entwurf mit Detail-Feld übersteht Ablegen und Laden; die Grundlage geht weiter mit', async () => {
  const first = setup();
  await first.controller.ensureDetails(['i10']);
  first.controller.setField(['i10'], 'description', 'Neu');
  first.controller.setField(['i10'], 'cf_3', ['c']);
  const store = new Map();
  const storage = { setItem: (key, value) => store.set(key, value), getItem: (key) => store.get(key) ?? null, removeItem: (key) => store.delete(key) };
  saveDraft(storage, '7:p1', first.controller.draft());

  const second = setup();
  assert.equal(second.controller.restoreDraft(loadDraft(storage, '7:p1')), true);
  assert.deepEqual(second.controller.pending()[0].fields, [
    { field: 'description', from: 'Alt', to: 'Neu' }, { field: 'cf_3', from: ['b', 'a'], to: ['c'] },
  ]);
  await second.controller.save();
  assert.deepEqual(second.server.applyCalls[0][0].base, { description: 'Alt', cf_3: ['b', 'a'] });
});

test('Entwurf: unbrauchbare Grundlagen fallen weg, ohne den Rest zu verlieren', () => {
  const store = new Map();
  const storage = { setItem: (key, value) => store.set(key, value), getItem: (key) => store.get(key) ?? null };
  const overlay = { edits: { i10: { subject: 'X' } }, created: {}, deleted: [], held: {}, layout: {}, seq: 0 };
  store.set('attoWbsDraft:7:p1', JSON.stringify({ overlay: { ...overlay, detailBase: { i10: 'kaputt', i11: { description: 'ok' } } }, bases: {} }));
  assert.deepEqual(loadDraft(storage, '7:p1').overlay.detailBase, { i11: { description: 'ok' } });
  store.set('attoWbsDraft:7:p1', JSON.stringify({ overlay, bases: {} }));
  assert.deepEqual(loadDraft(storage, '7:p1').overlay.detailBase, {});
});

test('Neues Ticket: Felder landen im Ticket selbst und gehen beim Anlegen mit', async () => {
  const { controller, server } = setup();
  const key = controller.beginCreate('p1');
  controller.commitCreate('Neu');
  await controller.ensureDetails([key]);
  assert.equal(controller.setField([key], 'status_id', 5), 1);
  assert.equal(controller.setField([key], 'description', 'Text'), 1);
  assert.equal(controller.setField([key], 'cf_2', 'abc'), 0, 'der Vorgabewert steht schon da');
  assert.equal(controller.setField([key], 'cf_2', 'xyz'), 1);
  assert.deepEqual(controller.overlay.detailBase, {});
  await controller.save();
  assert.deepEqual(server.applyCalls[0][0].attrs, { project_id: 1, parent_id: null, subject: 'Neu', tracker_id: 1, status_id: 5, description: 'Text', cf_2: 'xyz' });
});

// --- Mehrere löschen und umhängen ---

test('Mehrere löschen: nur die obersten der Auswahl werden vorgemerkt, in einem Schritt', () => {
  const { controller } = setup();
  assert.equal(controller.removeMany(['i10', 'i11', 'i30']), 2);
  assert.deepEqual(controller.overlay.deleted, ['i10', 'i30']);
  controller.undo();
  assert.deepEqual(controller.overlay.deleted, []);
});

test('Mehrere löschen: darf eines nicht gelöscht werden, geschieht nichts', () => {
  const payload = payloadOf([P(1), P(2, 1, { perms: { add: true, edit: true, edit_own: false, delete: false, subtasks: true, notes: true } })],
    [I(10), I(20, { project_id: 2 })]);
  const { controller } = setup(payload);
  assert.deepEqual(controller.can.removeMany(['i10', 'i20']), { ok: false, reason: 'rules.no_delete' });
  assert.equal(controller.removeMany(['i10', 'i20']), 0);
  assert.deepEqual(controller.overlay.deleted, []);
});

test('Mehrere umhängen: nur die obersten wandern, Unteraufgaben folgen; ein Rückgängig für alle', () => {
  const { controller } = setup();
  assert.equal(controller.moveMany(['i11', 'i12', 'i30'], 'i20'), 2);
  assert.equal(controller.tree.nodes.get('i11').parent, 'i20');
  assert.equal(controller.tree.nodes.get('i12').parent, 'i11');
  assert.equal(controller.tree.nodes.get('i30').parent, 'i20');
  assert.deepEqual(controller.selected, ['i11', 'i12', 'i30']);
  controller.undo();
  assert.equal(controller.tree.nodes.get('i11').parent, 'i10');
  assert.equal(controller.tree.nodes.get('i30').parent, 'p1');
});

test('Mehrere umhängen: was schon dort hängt, bleibt; ist das Ziel für eines verboten, geschieht nichts', () => {
  const { controller } = setup();
  assert.deepEqual(controller.can.moveMany(['i11', 'i30'], 'i10'), { ok: true });
  assert.equal(controller.moveMany(['i11', 'i30'], 'i10'), 1);
  controller.undo();
  assert.deepEqual(controller.can.moveMany(['i10', 'i30'], 'i12'), { ok: false, reason: 'rules.own_descendant' });
  assert.equal(controller.moveMany(['i10', 'i30'], 'i12'), 0);
  assert.equal(controller.dirty, false);
  assert.deepEqual(controller.can.moveMany(['i11'], 'i10'), { ok: false, reason: 'rules.same_parent' });
  assert.deepEqual(controller.can.moveMany(['i30', 'i10'], 'i30'), { ok: false, reason: 'rules.self' });
});

test('Mehrere umhängen: Projektwechsel nennt alle wechselnden Tickets', () => {
  const { controller } = setup();
  // 11 und 12 liegen im Projekt ihres Obertickets und wechseln mit; 13 und 14 gehören schon anderen Projekten
  assert.deepEqual(controller.projectSwitchMany(['i10', 'i11', 'i30'], 'i20'), { to: 2, issues: ['i10', 'i11', 'i12', 'i30'], existing: 4 });
  assert.equal(controller.projectSwitchMany(['i30'], 'i10'), null);
});

// --- Mehrere einreihen und wiederherstellen ---

test('Die obersten einer Auswahl, in der Reihenfolge der Karte', () => {
  const { controller } = setup();
  assert.deepEqual(controller.topmost(['i30', 'i12', 'i11', 'p1', 'i99']), ['i11', 'i30']);
  assert.deepEqual(controller.topmost('i12'), ['i12']);
});

test('Mehrere einreihen: alle hängen danach unter dem Ziel, vor der Einfügestelle und in der Reihenfolge der Karte; ein Rückgängig für alles', () => {
  const { controller } = setup();
  assert.equal(controller.insertMany(['i30', 'i10'], 'i20', 'i21'), 2);
  assert.equal(controller.tree.nodes.get('i10').parent, 'i20');
  assert.equal(controller.tree.nodes.get('i30').parent, 'i20');
  assert.deepEqual(controller.childrenOf('i20'), ['i10', 'i30', 'i21']);
  assert.deepEqual(controller.selected, ['i10', 'i30']);
  controller.undo();
  assert.equal(controller.tree.nodes.get('i10').parent, 'p1');
  assert.equal(controller.tree.nodes.get('i30').parent, 'p1');
  assert.equal(controller.dirty, false);
});

test('Mehrere einreihen: ohne Einfügestelle ans Ende; was schon dort hängt, wird nur umsortiert', () => {
  const { controller } = setup();
  // 12, 13, 14 hängen unter 11: 12 ans Ende, 30 kommt dazu
  assert.equal(controller.insertMany(['i12', 'i30'], 'i11', null), 2);
  assert.deepEqual(controller.childrenOf('i11'), ['i13', 'i14', 'i12', 'i30']);
  assert.equal(controller.tree.nodes.get('i30').parent, 'i11');
  assert.deepEqual(controller.pending().filter((change) => change.kind !== 'layout').map((change) => change.key), ['i30']);
});

test('Mehrere einreihen: ist das Ziel für eines verboten, geschieht nichts', () => {
  const { controller } = setup();
  assert.equal(controller.insertMany(['i10', 'i30'], 'i11', 'i12'), 0); // 10 unter die eigene Unteraufgabe
  assert.equal(controller.tree.nodes.get('i30').parent, 'p1');
  assert.equal(controller.dirty, false);
  assert.equal(controller.insertMany([], 'i11', null), 0);
});

test('Mehrere wiederherstellen: alle Vorgemerkten der Auswahl in einem Schritt', () => {
  const { controller } = setup();
  controller.removeMany(['i10', 'i30']);
  assert.deepEqual(controller.can.restoreMany(['i10', 'i30']), { ok: true });
  assert.deepEqual(controller.can.restoreMany(['i10', 'i20']), { ok: false, reason: 'rules.not_deleted' });
  assert.equal(controller.restoreMany(['i10', 'i30']), 2);
  assert.deepEqual(controller.overlay.deleted, []);
  controller.undo();
  assert.deepEqual(controller.overlay.deleted, ['i10', 'i30']);
  assert.equal(controller.restoreMany(['i20']), 0);
});

test('Zustand der Auskunft je Ticket: fehlt, geladen (mit oder ohne Verlauf), nicht vorhanden', async () => {
  const { controller } = setup(standard(), { details: { 30: null } });
  assert.equal(controller.detailState('i10'), 'missing');
  assert.equal(controller.detailState('p1'), 'none');
  await controller.ensureDetails(['i10', 'i30']);
  assert.equal(controller.detailState('i10'), 'ready');
  assert.equal(controller.hasHistory('i10'), false);
  assert.equal(controller.detailState('i30'), 'gone');
  await controller.ensureDetails(['i10'], { history: true });
  assert.equal(controller.hasHistory('i10'), true);
});

// --- Kommentar ---

test('Kommentar geht sofort an den Server; die Karte kennt danach den neuen Stand des Tickets', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i10'], { history: true });
  controller.rename('i30', 'Umbenannt');
  const journal = await controller.comment('i10', 'Sieht gut aus');
  assert.deepEqual(server.comments, [[{ id: 10, notes: 'Sieht gut aus' }, 'tok']]);
  assert.equal(journal.id, 900);
  assert.equal(controller.payload.issues.find((issue) => issue.id === 10).updated_on, LATER);
  assert.equal(controller.detailOf('i10').journals[0].id, 900);
  assert.equal(server.detailCalls.length, 1, 'keine zweite Anfrage nach den Details');
  // die ungespeicherten Änderungen und ihr Verlauf bleiben
  assert.equal(controller.pending().length, 1);
  assert.equal(controller.can.undo().ok, true);
});

test('Kommentar nach fremder Änderung: Der geladene Stand bleibt maßgeblich, ein folgendes Löschen prüft gegen ihn', async () => {
  const { controller, server } = setup();
  await controller.ensureDetails(['i30'], { history: true });
  const loaded = controller.payload.issues.find((issue) => issue.id === 30).updated_on;
  server.data.issues.find((issue) => issue.id === 30).updated_on = '2026-12-21T11:30:00Z'; // jemand anderes
  await controller.comment('i30', 'Kann weg');
  assert.equal(controller.payload.issues.find((issue) => issue.id === 30).updated_on, loaded);
  assert.equal(controller.detailOf('i30'), null); // die Auskunft wird neu geholt und zeigt dann auch die fremde Änderung
  controller.remove('i30');
  await controller.save();
  assert.equal(server.applyCalls[0][0].base.updated_on, loaded);
});

test('Nach einem Kommentar löst das Löschen des Tickets keinen Konflikt aus', async () => {
  const { controller, server } = setup();
  await controller.comment('i30', 'Kann weg');
  controller.remove('i30');
  await controller.save();
  assert.equal(server.applyCalls[0][0].base.updated_on, LATER);
});

test('Kommentar: leerer Text und neue Tickets gehen nicht an den Server', async () => {
  const { controller, server } = setup();
  await assert.rejects(controller.comment('i10', '  \n'), (error) => error instanceof ApiError && error.kind === 'invalid');
  const key = controller.beginCreate('p1');
  controller.commitCreate('Neu');
  await assert.rejects(controller.comment(key, 'x'), ApiError);
  await assert.rejects(controller.comment('p1', 'x'), ApiError);
  assert.deepEqual(server.comments, []);
});

test('Kommentar: scheitert das Senden, kommt der Fehler beim Aufrufer an und nichts ändert sich', async () => {
  const { controller, server } = setup();
  server.failComment = new ApiError('forbidden', 'Keine Berechtigung');
  await assert.rejects(controller.comment('i10', 'x'), (error) => error.message === 'Keine Berechtigung');
  assert.equal(controller.payload.issues.find((issue) => issue.id === 10).updated_on, '2026-12-21T10:00:00Z');
});

test('Kommentar: Kommt schon das Token nicht, ging nichts hinaus – das steht dann fest', async () => {
  const { controller, server, io } = setup();
  io.token = async () => { throw new ApiError('network', 'Netz weg'); };
  await assert.rejects(controller.comment('i10', 'x'), (error) => error instanceof ApiError && error.kind === 'offline');
  io.token = async () => { throw new ApiError('auth'); };
  await assert.rejects(controller.comment('i10', 'x'), (error) => error.kind === 'auth');
  assert.deepEqual(server.comments, []);
});

// --- Meldung nach gescheiterter Anordnung (zurückgestellt aus Etappe 3) ---

test('Scheitert nach gespeicherten Tickets die Anordnung, sagt das Ergebnis beides', async () => {
  const payload = { ...standard(), layout: { can_save: true, nodes: {} } };
  const { controller, server } = setup(payload);
  const apply = server.applyCalls;
  controller.rename('i30', 'Umbenannt');
  controller.place('i10', { pos: [300, 40], side: 'R', sides: { i10: 'R', i30: 'L', p2: 'R', p3: 'L' } });
  // Der nachgebaute Server kennt keine Anordnung: Die zweite Anfrage scheitert an der Form der Antwort.
  const summary = await controller.save();
  assert.equal(apply.length, 2);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.saved, 1);
  assert.equal(summary.layout, 'failed');
});

// --- Von einem Oberticket außerhalb der Karte lösen ---

test('Lösen vom Oberticket außerhalb: ein Schritt, der sich zurücknehmen lässt und beim Speichern parent_id null sendet', async () => {
  const payload = payloadOf([P(1)], [I(1, { parent_id: 99 }), I(2)]);
  const { controller, server } = setup(payload);
  assert.deepEqual(controller.can.detach('i1'), { ok: true });
  assert.deepEqual(controller.can.detach('i2'), { ok: false, reason: 'rules.no_outside_parent' });
  assert.equal(controller.detach('i2'), false);
  assert.equal(controller.detach('i1'), true);
  assert.equal(controller.tree.nodes.get('i1').extParent, null);
  assert.deepEqual(controller.can.detach('i1'), { ok: false, reason: 'rules.no_outside_parent' });

  controller.undo();
  assert.equal(controller.tree.nodes.get('i1').extParent, 99);
  controller.redo();
  const summary = await controller.save();
  assert.equal(summary.saved, 1);
  assert.deepEqual(server.applyCalls[0], [
    { op: 'update', id: 1, base: { parent_id: 99, project_id: 1 }, attrs: { parent_id: null, project_id: 1 } },
  ]);
  assert.equal(controller.tree.nodes.get('i1').extParent, null);
  assert.deepEqual(controller.pending(), []);
});

// --- Überblick (Etappe 5): Summen und Warnungen folgen den ungespeicherten Änderungen ---

function overviewPayload() {
  const payload = standard();
  const hours = { 12: 4, 15: 2, 30: 1, 21: 8 };
  for (const issue of payload.issues) {
    issue.spent_hours = 0;
    if (hours[issue.id]) issue.estimated_hours = hours[issue.id];
  }
  payload.today = '2026-12-21';
  payload.warnings = { rules: { overdue: true, blocked: true, unassigned: true, unestimated: true, stale: true }, stale_days: 30 };
  return payload;
}

test('Summen: je Ast, auch an Projektknoten; je Stand nur einmal berechnet', () => {
  const { controller } = setup(overviewPayload());
  assert.equal(controller.rollupOf('i10').estimated, 6);
  assert.equal(controller.rollupOf('i20').estimated, 8);
  assert.equal(controller.rollupOf('p1').estimated, 15);
  assert.equal(controller.rollupOf('p1').total, 9);
  assert.equal(controller.rollupOf('i10'), controller.rollupOf('i10'));
  assert.equal(controller.rollupOf('i999'), null);
});

test('Summen folgen dem Umhängen in beiden Ästen und dem Rückgängig', () => {
  const { controller } = setup(overviewPayload());
  assert.equal(controller.move('i12', 'i20'), true);
  assert.equal(controller.rollupOf('i10').estimated, 2);
  assert.equal(controller.rollupOf('i20').estimated, 12);
  assert.equal(controller.rollupOf('p1').estimated, 15);
  controller.undo();
  assert.equal(controller.rollupOf('i10').estimated, 6);
  assert.equal(controller.rollupOf('i20').estimated, 8);
});

test('Summen folgen einer geänderten Schätzung und einem zum Löschen vorgemerkten Ticket sofort', async () => {
  const { controller } = setup(overviewPayload());
  await controller.ensureDetails(['i30']);
  controller.setField(['i30'], 'estimated_hours', 5);
  assert.equal(controller.rollupOf('i30').estimated, 5);
  assert.equal(controller.rollupOf('p1').estimated, 19);
  controller.remove('i12');
  assert.equal(controller.rollupOf('i10').estimated, 2);
  assert.equal(controller.rollupOf('i12'), null);
});

test('Warnungen: „lange unverändert“ zählt in der Zeitzone, die der Server nennt (payload.zone → dayOf → Warnung)', () => {
  // 23:30 UTC am 20.11. ist in Berlin schon der 21.11.: bis zum 21.12. sind es 30 Tage, in UTC 31 – und ab 31 gilt die Warnung.
  const withZone = (zone) => {
    const payload = overviewPayload();
    payload.issues.find((issue) => issue.id === 30).updated_on = '2026-11-20T23:30:00Z';
    if (zone) payload.zone = zone;
    return setup(payload).controller;
  };
  const utc = withZone(null);
  assert.equal(utc.dayOf('2026-11-20T23:30:00Z'), '2026-11-20');
  assert.equal(utc.warnings().byNode.get('i30').includes('stale'), true);
  const berlin = withZone({ name: 'Europe/Berlin', utc_offset: 3600 });
  assert.equal(berlin.dayOf('2026-11-20T23:30:00Z'), '2026-11-21');
  assert.equal(berlin.warnings().byNode.get('i30').includes('stale'), false);
  // Ohne bekannten Namen zählt der Abstand, den der Server nennt.
  const offset = withZone({ name: 'Nirgendwo/Unbekannt', utc_offset: 3600 });
  assert.equal(offset.warnings().byNode.get('i30').includes('stale'), false);
});

test('Warnungen: nach den Regeln der Karte, je Stand einmal, und sie folgen den Änderungen', async () => {
  const { controller } = setup(overviewPayload());
  const before = controller.warnings();
  assert.deepEqual(before.byNode.get('i30'), ['unassigned']);
  assert.deepEqual(before.byNode.get('i13'), ['unassigned', 'unestimated']);
  assert.equal(controller.warnings(), before);
  await controller.ensureDetails(['i30']);
  controller.setField(['i30'], 'assigned_to_id', 8);
  assert.equal(controller.warnings().byNode.has('i30'), false);
  assert.equal(controller.warnings().totals.unassigned, before.totals.unassigned - 1);
});

test('Warnungen: Ohne Regeln in den Kartendaten gibt es keine', () => {
  const payload = overviewPayload();
  delete payload.warnings;
  const { controller } = setup(payload);
  assert.equal(controller.warnings().count, 0);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Betreff setzen: Leerzeichen am Rand fallen weg wie beim Umbenennen; nur Leerzeichen ändert nichts', async () => {
  const { controller } = setup();
  await controller.ensureDetails(['i10']);
  const before = controller.valueOf('i10', 'subject');
  assert.equal(controller.setField('i10', 'subject', '  Neuer Titel  '), 1);
  assert.equal(controller.valueOf('i10', 'subject'), 'Neuer Titel');
  // Derselbe Text mit Leerzeichen ist keine Änderung.
  assert.equal(controller.setField('i10', 'subject', ' Neuer Titel '), 0);
  // Nur Leerzeichen: ein Pflichtfeld bleibt, wie es ist.
  assert.equal(controller.can.setField(['i10'], 'subject', '   ').ok, false);
  assert.equal(controller.setField('i10', 'subject', '   '), 0);
  assert.equal(controller.valueOf('i10', 'subject'), 'Neuer Titel');
  controller.undo();
  assert.equal(controller.valueOf('i10', 'subject'), before);
});
