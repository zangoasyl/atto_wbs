// Seitenleiste: was sie für die Auswahl zeigt, als Daten (ohne Oberfläche).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { panelModel, lockNotes, PANEL_FIELDS, PANEL_FIELDS_MANY } from '../src/view/panel.js';
import { I, P, payloadOf } from './fixtures.js';

const t = (key, vars) => (vars ? `${key}${JSON.stringify(vars)}` : key);
const CF = (id, extra = {}) => ({ id, name: `Feld ${id}`, format: 'string', multiple: false, value: null, text: '', choices: null, editable: true, ...extra });
const DETAIL = (extra = {}) => ({
  updated_on: '2026-12-21T10:00:00Z', editable: true, can_comment: true, description: 'Alt', description_html: '<p>Alt</p>',
  choices: { tracker_id: [1, 2], status_id: [1, 5], priority_id: [4, 5], assigned_to_id: [7, 8], fixed_version_id: [3] },
  readonly: [], required: [], derived: [], hidden: [], custom_fields: [],
  ...extra,
});

function setup({ details = {}, fail = null } = {}) {
  const payload = {
    ...payloadOf([P(1), P(2, 1)], [
      I(10, { priority_id: 4, assigned_to_id: 7, done_ratio: 30, estimated_hours: 2.5, start_date: '2027-01-11' }),
      I(11, { parent_id: 10, priority_id: 5 }),
      I(20, { project_id: 2, priority_id: 4 }),
    ]),
    trackers: { 1: { name: 'Fehler' }, 2: { name: 'Feature' } },
    priorities: { 4: { name: 'Normal' }, 5: { name: 'Hoch' } },
    users: { 7: { name: 'Ich' } },
    versions: {},
  };
  const state = { fail, calls: [] };
  const io = {
    async details(request) {
      state.calls.push(request);
      if (state.fail) throw state.fail;
      const history = request.history ? { journals: [{ id: 1, user: 'Bea', at: '2026-12-20T09:00:00Z', notes_html: '<p>Hallo</p>', details: ['Status geändert'] }], journals_more: 2 } : {};
      return {
        issues: Object.fromEntries(request.ids.filter((id) => details[id] !== null).map((id) => [id, { ...(details[id] ?? DETAIL()), ...history }])),
        new: Object.fromEntries(request.fresh.map(([project, tracker]) => [`${project}:${tracker}`,
          details[`${project}:${tracker}`] ?? DETAIL({ updated_on: null, description: '', description_html: '', can_comment: false })])),
        users: { 8: { name: 'Bea' } },
        versions: { 3: { name: 'v1', project_id: 1, status: 'open' } },
      };
    },
    async load() { return structuredClone(payload); },
    async token() { return 'tok'; },
  };
  const controller = createController({ payload, io, onChange: () => {} });
  return { controller, state };
}
const fieldOf = (model, name) => model.fields.find((field) => field.name === name);

// --- Etappe 5: Summen des Asts und Warnungen ---

test('Summen: Ein Ticket mit Unterknoten und ein Projekt zeigen die Summen ihres Asts, ein Blatt nicht', async () => {
  const { controller } = setup();
  controller.select('i10');
  await controller.ensureDetails(['i10'], { history: true });
  const branch = panelModel(controller, { t, locale: 'de' });
  assert.equal(branch.summary.find((line) => line.label === 'sum.estimated').value, '2,5 h');
  assert.equal(branch.summary.at(-1).label, 'sum.tickets');
  controller.select('i11');
  await controller.ensureDetails(['i11'], { history: true });
  assert.equal(panelModel(controller, { t, locale: 'de' }).summary, null);
  controller.select('p1');
  const project = panelModel(controller, { t, locale: 'de' });
  assert.equal(project.kind, 'project');
  assert.equal(project.summary.at(-1).value, 'sum.open_of{"open":3,"total":3}');
  assert.deepEqual(project.warnings, []);
});

test('Warnungen des gewählten Tickets stehen im Klartext da, auch solange die Auskunft noch lädt', () => {
  const { controller } = setup();
  controller.payload.warnings = { rules: { unassigned: true, unestimated: true }, stale_days: 30 };
  controller.select('i11');
  assert.deepEqual(panelModel(controller, { t, locale: 'de' }).warnings, ['warn.unassigned', 'warn.unestimated']);
  controller.select('i10');
  assert.deepEqual(panelModel(controller, { t, locale: 'de' }).warnings, []);
});

test('Nichts gewählt: nur der Hinweis', () => {
  const { controller } = setup();
  assert.deepEqual(panelModel(controller, { t }), { kind: 'none' });
});

test('Projektknoten: Name, Kennung und Zahl seiner Tickets in der Karte', () => {
  const { controller } = setup();
  controller.select('p1');
  const { summary, warnings, ...rest } = panelModel(controller, { t });
  assert.deepEqual(rest, { kind: 'project', key: 'p1', name: 'P1', identifier: 'p1', count: 2 });
  assert.ok(Array.isArray(summary));
  assert.deepEqual(warnings, []);
  controller.remove('i11');
  assert.equal(panelModel(controller, { t }).count, 1); // zum Löschen Vorgemerktes zählt nicht mehr
});

test('Ticket ohne Auskunft: lädt noch; die Seitenleiste weiß, was fehlt', () => {
  const { controller } = setup();
  controller.select('i10');
  const model = panelModel(controller, { t });
  assert.equal(model.kind, 'issue');
  assert.equal(model.state, 'loading');
  assert.deepEqual(model.need, { keys: ['i10'], history: true });
  assert.deepEqual(model.fields, []);
  assert.equal(model.id, 10);
  assert.equal(model.subject, 'T10');
});

test('Ticket mit Auskunft: alle Felder der Seitenleiste mit Wert, Art und Auswahl', async () => {
  const { controller } = setup();
  controller.select('i10');
  await controller.ensureDetails(['i10'], { history: true });
  const model = panelModel(controller, { t });
  assert.equal(model.state, 'ready');
  assert.equal(model.need, null);
  assert.deepEqual(model.fields.map((field) => field.name), PANEL_FIELDS);
  assert.deepEqual(fieldOf(model, 'subject'), { name: 'subject', label: 'fields.subject', kind: 'text', value: 'T10', required: true, disabled: null, changed: false });
  assert.deepEqual(fieldOf(model, 'priority_id'), {
    name: 'priority_id', label: 'fields.priority_id', kind: 'choice', value: 4, required: true, disabled: null, changed: false,
    choices: [{ value: 4, label: 'Normal' }, { value: 5, label: 'Hoch' }],
  });
  // freiwillige Auswahl: Der leere Wert gehört dazu
  assert.deepEqual(fieldOf(model, 'assigned_to_id').choices, [{ value: null, label: 'legend_none' }, { value: 7, label: 'Ich' }, { value: 8, label: 'Bea' }]);
  assert.equal(fieldOf(model, 'assigned_to_id').required, false);
  // % erledigt als Auswahl in Zehnerschritten
  assert.equal(fieldOf(model, 'done_ratio').kind, 'choice');
  assert.equal(fieldOf(model, 'done_ratio').value, 30);
  assert.deepEqual(fieldOf(model, 'done_ratio').choices.map((choice) => choice.value), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(fieldOf(model, 'done_ratio').choices[3].label, '30 %');
  assert.equal(fieldOf(model, 'start_date').kind, 'date');
  assert.equal(fieldOf(model, 'start_date').value, '2027-01-11');
  assert.equal(fieldOf(model, 'estimated_hours').value, 2.5);
  assert.deepEqual(model.description, { raw: 'Alt', html: '<p>Alt</p>', changed: false, disabled: null });
  assert.equal(model.canComment, true);
  assert.equal(model.journals.length, 1);
  assert.equal(model.journalsMore, 2);
});

test('Ein Wert, der nicht in Zehnerschritten liegt, steht trotzdem zur Auswahl', async () => {
  const { controller } = setup({ details: { 11: DETAIL() } });
  controller.select('i11');
  await controller.ensureDetails(['i11'], { history: true });
  controller.setField('i11', 'done_ratio', 35);
  const field = fieldOf(panelModel(controller, { t }), 'done_ratio');
  assert.deepEqual(field.choices.map((choice) => choice.value), [0, 10, 20, 30, 35, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(field.changed, true);
});

test('Gesperrtes: nicht bearbeitbares Ticket, schreibgeschütztes und berechnetes Feld nennen den Grund; der Wert bleibt lesbar', async () => {
  const { controller } = setup({ details: { 10: DETAIL({ editable: false }), 11: DETAIL({ readonly: ['priority_id'], derived: ['done_ratio'] }) } });
  controller.select('i10');
  await controller.ensureDetails(['i10', 'i11'], { history: true });
  const locked = panelModel(controller, { t });
  assert.equal(fieldOf(locked, 'subject').disabled, 'rules.no_edit');
  assert.deepEqual(fieldOf(locked, 'priority_id').choices, [{ value: 4, label: 'Normal' }]);
  assert.equal(locked.description.disabled, 'rules.no_edit');
  controller.select('i11');
  const partly = panelModel(controller, { t });
  assert.equal(fieldOf(partly, 'priority_id').disabled, 'rules.field_readonly');
  assert.equal(fieldOf(partly, 'done_ratio').disabled, 'rules.field_derived');
  assert.equal(fieldOf(partly, 'subject').disabled, null);
});

test('Ausgeblendete Kernfelder fehlen; benutzerdefinierte Felder folgen: Text, Auswahl, Ja/Nein, nur lesbar', async () => {
  const custom = [
    CF(2, { value: 'abc' }),
    CF(3, { name: 'Art', format: 'list', value: 'b', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }),
    CF(4, { name: 'Wichtig', format: 'bool', value: '1' }),
    CF(5, { name: 'Link', format: 'link', value: 'http://x', text: 'http://x', editable: false }),
    CF(6, { name: 'Viele', format: 'list', multiple: true, value: ['a'], choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }),
  ];
  const { controller } = setup({ details: { 10: DETAIL({ hidden: ['fixed_version_id', 'estimated_hours'], required: ['cf_2'], custom_fields: custom }) } });
  controller.select('i10');
  await controller.ensureDetails(['i10'], { history: true });
  const model = panelModel(controller, { t });
  const names = model.fields.map((field) => field.name);
  assert.equal(names.includes('fixed_version_id'), false);
  assert.equal(names.includes('estimated_hours'), false);
  assert.deepEqual(names.slice(-5), ['cf_2', 'cf_3', 'cf_4', 'cf_5', 'cf_6']);
  assert.deepEqual(fieldOf(model, 'cf_2'), { name: 'cf_2', label: 'Feld 2', kind: 'text', value: 'abc', required: true, disabled: null, changed: false });
  assert.deepEqual(fieldOf(model, 'cf_3').choices, [{ value: null, label: 'legend_none' }, { value: 'a', label: 'A' }, { value: 'b', label: 'B' }]);
  assert.equal(fieldOf(model, 'cf_4').kind, 'choice');
  assert.deepEqual(fieldOf(model, 'cf_4').choices, [{ value: null, label: 'legend_none' }, { value: '1', label: 'value_yes' }, { value: '0', label: 'value_no' }]);
  assert.equal(fieldOf(model, 'cf_5').kind, 'readonly');
  assert.equal(fieldOf(model, 'cf_5').text, 'http://x');
  assert.equal(fieldOf(model, 'cf_6').kind, 'choices');
  assert.deepEqual(fieldOf(model, 'cf_6').value, ['a']);
  assert.deepEqual(fieldOf(model, 'cf_6').choices, [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]);
});

test('Geänderte Beschreibung: als geändert markiert, der gerenderte Text gilt nicht mehr', async () => {
  const { controller } = setup();
  controller.select('i10');
  await controller.ensureDetails(['i10'], { history: true });
  controller.setField('i10', 'description', 'Neu');
  const model = panelModel(controller, { t });
  assert.deepEqual(model.description, { raw: 'Neu', html: null, changed: true, disabled: null });
});

test('Neues Ticket: Felder aus der Auskunft für Projekt und Tracker, kein Verlauf, kein Kommentar', async () => {
  const { controller, state } = setup({ details: { '1:2': DETAIL({ updated_on: null, description: '', description_html: '', can_comment: false, required: ['cf_7'], custom_fields: [CF(7, { name: 'Kostenstelle' })] }) } });
  controller.beginCreate('p1');
  const key = controller.commitCreate('Neu');
  controller.select(key);
  let model = panelModel(controller, { t });
  assert.equal(model.isNew, true);
  assert.equal(model.id, null);
  assert.deepEqual(model.need, { keys: [key], history: false });
  await controller.ensureDetails([key]);
  model = panelModel(controller, { t });
  assert.equal(model.state, 'ready');
  assert.equal(model.fields.some((field) => field.name === 'cf_7'), false); // Tracker 1 hat das Feld nicht
  assert.equal(model.journals, null);
  assert.equal(model.canComment, false);
  controller.setField(key, 'tracker_id', 2);
  model = panelModel(controller, { t });
  assert.equal(model.state, 'loading'); // für den neuen Tracker fehlt die Auskunft noch
  await controller.ensureDetails([key]);
  model = panelModel(controller, { t });
  assert.equal(fieldOf(model, 'cf_7').required, true);
  assert.deepEqual(state.calls.map((call) => call.fresh), [[[1, 1]], [[1, 2]]]);
});

test('Ticket, zu dem der Server nichts liefert: nicht mehr vorhanden statt endlos zu laden', async () => {
  const { controller } = setup({ details: { 10: null } });
  controller.select('i10');
  await controller.ensureDetails(['i10'], { history: true });
  const model = panelModel(controller, { t });
  assert.equal(model.state, 'gone');
  assert.equal(model.need, null);
});

test('Scheitert das Laden, steht der Grund da, bis es erneut versucht wird', async () => {
  const { controller, state } = setup({ fail: new ApiError('server', 'kaputt') });
  controller.select('i10');
  await assert.rejects(controller.ensureDetails(['i10'], { history: true }));
  const failed = panelModel(controller, { t, failure: { keys: ['i10'] } });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.need, null);
  assert.equal(failed.reason, 'network');
  // Wer nicht mehr angemeldet ist, erfährt das
  assert.equal(panelModel(controller, { t, failure: { keys: ['i10'], kind: 'auth' } }).reason, 'auth');
  assert.equal(panelModel(controller, { t, failure: { keys: ['i10'], kind: 'server' } }).reason, 'network');
  // eine andere Auswahl ist davon nicht betroffen
  controller.select('i11');
  assert.equal(panelModel(controller, { t, failure: { keys: ['i10'] } }).state, 'loading');
  state.fail = null;
});

test('Mehrfachauswahl: nur die gemeinsamen Auswahlfelder; verschiedene Werte sind als solche kenntlich', async () => {
  const { controller } = setup();
  controller.selectMany(['i10', 'i11']);
  let model = panelModel(controller, { t });
  assert.equal(model.kind, 'many');
  assert.equal(model.count, 2);
  assert.equal(model.state, 'loading');
  assert.deepEqual(model.need, { keys: ['i10', 'i11'], history: false });
  await controller.ensureDetails(['i10', 'i11']);
  model = panelModel(controller, { t });
  assert.equal(model.state, 'ready');
  assert.deepEqual(model.fields.map((field) => field.name), PANEL_FIELDS_MANY);
  assert.equal(fieldOf(model, 'priority_id').value, undefined); // 4 und 5
  assert.equal(fieldOf(model, 'status_id').value, 1);
  controller.setField(['i10', 'i11'], 'priority_id', 5);
  model = panelModel(controller, { t });
  assert.equal(fieldOf(model, 'priority_id').value, 5);
  assert.equal(fieldOf(model, 'priority_id').changed, true);
});

test('Mehrfachauswahl: Was für eines gesperrt ist, ist für alle gesperrt; über 100 Tickets wird nichts geladen', async () => {
  const { controller } = setup({ details: { 11: DETAIL({ readonly: ['status_id'] }) } });
  controller.selectMany(['i10', 'i11']);
  await controller.ensureDetails(['i10', 'i11']);
  const model = panelModel(controller, { t });
  assert.equal(fieldOf(model, 'status_id').disabled, 'rules.field_readonly');
  assert.equal(fieldOf(model, 'priority_id').disabled, null);
  const big = panelModel(controller, { t, maxMany: 1 });
  assert.equal(big.state, 'too_many');
  assert.equal(big.need, null);
  assert.deepEqual(big.fields, []);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Mehrfachauswahl mit einem Ticket, das es nicht mehr gibt: Die Felder gelten für die übrigen, und die Leiste sagt es', async () => {
  const { controller } = setup({ details: { 11: null } });
  controller.select('i10');
  controller.select('i11', { add: true });
  controller.select('i20', { add: true });
  await controller.ensureDetails(['i10', 'i11', 'i20']);
  const model = panelModel(controller, { t });
  assert.equal(model.state, 'ready');
  assert.equal(model.count, 3);
  assert.equal(model.gone, 1);
  assert.deepEqual([...model.keys].sort(), ['i10', 'i20']); // was die Leiste setzt, gilt für diese
  const priority = model.fields.find((field) => field.name === 'priority_id');
  assert.equal(priority.disabled, null);
  assert.equal(priority.value, 4);

  // Gibt es keines mehr, steht das da.
  const none = setup({ details: { 10: null, 11: null } });
  none.controller.select('i10');
  none.controller.select('i11', { add: true });
  await none.controller.ensureDetails(['i10', 'i11']);
  assert.equal(panelModel(none.controller, { t }).state, 'gone');
});

test('lockNotes: jeder Grund gesperrter Felder steht einmal da – ohne Feldnamen, wenn er für alle gilt', () => {
  const F = (name, disabled = null) => ({ name, label: `L-${name}`, kind: 'text', disabled });
  assert.deepEqual(lockNotes([F('a'), F('b')]), []);
  assert.deepEqual(lockNotes([F('a', 'Kein Recht.'), F('b', 'Kein Recht.')]), [{ reason: 'Kein Recht.', labels: null, names: ['a', 'b'] }]);
  // Nur manche Felder: Der Hinweis nennt sie, in der Reihenfolge der Felder; je Grund eine Zeile.
  assert.deepEqual(lockNotes([F('a', 'Berechnet.'), F('b'), F('c', 'Vom Ablauf gesperrt.'), F('d', 'Berechnet.')]), [
    { reason: 'Berechnet.', labels: ['L-a', 'L-d'], names: ['a', 'd'] },
    { reason: 'Vom Ablauf gesperrt.', labels: ['L-c'], names: ['c'] },
  ]);
  assert.deepEqual(lockNotes([]), []);
  assert.deepEqual(lockNotes(undefined), []);
});
