import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeChange, describeHeld, describeLost, describeLayoutOutcome } from '../src/model/describe.js';
import { createController } from '../src/app/controller.js';
import { standard } from './fixtures.js';

// Übersetzung für die Tests: Schlüssel mit eingesetzten Werten.
const TEXTS = {
  change_new_under: 'Neu: %{subject} unter %{target}',
  change_new_project: 'Neu: %{subject} im Projekt %{project}',
  change_field: '%{ref} %{field}: %{from} → %{to}',
  change_parent: '%{ref} jetzt unter %{target}',
  change_top: '%{ref} jetzt oberstes Ticket in %{project}',
  change_detach: '%{ref} wird vom Oberticket %{parent} gelöst und oberstes Ticket in %{project}',
  change_project: '%{ref} wechselt ins Projekt %{project}',
  change_project_one: '%{ref} wechselt mit 1 Unteraufgabe ins Projekt %{project}',
  change_project_many: '%{ref} wechselt mit %{count} Unteraufgaben ins Projekt %{project}',
  change_delete: 'Löscht %{ref}',
  change_delete_one: 'Löscht %{ref} und 1 Unteraufgabe',
  change_delete_many: 'Löscht %{ref} und %{count} Unteraufgaben',
  value_empty: '(leer)',
  quoted: '„%{text}“',
  new_mark: '%{text} (neu)',
  'fields.subject': 'Betreff', 'fields.status_id': 'Status', 'fields.parent_id': 'Oberticket', 'fields.project_id': 'Projekt',
  'fields.estimated_hours': 'Aufwand', 'fields.assigned_to_id': 'Zugewiesen an',
  change_layout_one: 'Anordnung: 1 Knoten geändert',
  change_layout_many: 'Anordnung: %{count} Knoten geändert',
  change_frames_one: 'Anordnung: 1 Rahmen geändert',
  change_frames_many: 'Anordnung: %{count} Rahmen geändert',
  lost_move_one: 'Umzug von %{ref} entfällt',
  lost_move_many: '%{count} Umzüge entfallen: %{refs}',
  lost_refused_one: 'Umzug von %{ref} entfällt, abgelehnt: %{reason}',
  lost_refused_many: '%{count} Umzüge abgelehnt: %{refs}',
  lost_refused_ref: '%{ref} (%{reason})',
  lost_created_one: 'Neues Ticket %{ref} hängt jetzt an der Mitte',
  lost_created_many: '%{count} neue Tickets hängen jetzt an der Mitte: %{refs}',
  lost_deleted_one: 'Löschen von %{ref} war schon geschehen',
  lost_stuck_one: 'Umzug von %{ref} bleibt',
  lost_stuck_many: '%{count} Umzüge bleiben: %{refs}',
  lost_stuck_ref: '%{ref} (vorher unter %{parent})',
  lost_vanished_one: 'Änderung an %{ref} kann angekommen sein, Ticket nicht mehr in der Karte',
  lost_vanished_many: 'Änderungen an %{count} Tickets können angekommen sein: %{refs}',
  lost_unknown_one: 'Zu %{ref} ließ sich nicht nachsehen',
  lost_unknown_many: 'Zu %{count} Tickets ließ sich nicht nachsehen: %{refs}',
  lost_appeared_one: 'Neues Ticket %{ref} war schon angelegt',
  lost_appeared_many: '%{count} neue Tickets waren schon angelegt: %{refs}',
  lost_dropped_one: 'Änderungen an %{ref} entfallen',
  lost_hidden_one: 'Änderungen an %{ref} gespeichert, nicht mehr gezeigt',
  lost_hidden_many: 'Änderungen an %{count} Tickets gespeichert, nicht mehr gezeigt: %{refs}',
  lost_dropped_many: 'Änderungen an %{count} Tickets entfallen: %{refs}',
  list_more: '%{list} und %{count} weitere',
  held_conflict: 'Inzwischen in Redmine geändert',
  held_conflict_field: '%{field} – dein Wert: %{mine} · in Redmine: %{theirs}',
  held_conflict_field_by: '%{field} – dein Wert: %{mine} · in Redmine: %{theirs} (%{by}, %{at})',
  held_changed: 'Das Ticket wurde seit dem Laden geändert.',
  held_descendants: 'Das Ticket hat inzwischen weitere Unteraufgaben.',
  held_descendant_changed: 'Inzwischen geändert: %{refs}.',
  held_rejected: 'Von Redmine abgelehnt',
  held_skipped: 'Zurückgehalten',
  held_parent_failed: 'Das Oberticket konnte nicht gespeichert werden.',
  value_yes: 'Ja', value_no: 'Nein',
};
const t = (key, vars = {}) => (TEXTS[key] ?? key).replace(/%\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));

function scene() {
  const payload = standard();
  payload.statuses = { 1: { name: 'Neu', closed: false }, 2: { name: 'In Arbeit', closed: false } };
  payload.users = { 7: { name: 'Ich Selbst' } };
  const controller = createController({ payload });
  const ctx = () => ({ tree: controller.tree, payload: controller.payload, t, formatTime: (iso) => `am ${iso.slice(0, 10)}` });
  const lines = () => controller.pending().map((change) => describeChange(change, ctx()));
  return { controller, ctx, lines };
}

test('neues Ticket: unter einem Ticket, im Projekt, unter einem neuen Ticket', () => {
  const { controller, lines } = scene();
  controller.beginCreate('i10');
  const first = controller.commitCreate('Konzept');
  controller.beginCreate('p2');
  controller.commitCreate('Oben');
  controller.beginCreate(first);
  controller.commitCreate('Tiefer');
  assert.deepEqual(lines().flat(), [
    'Neu: „Oben“ im Projekt „P2“',
    'Neu: „Konzept“ unter #10 „T10“',
    'Neu: „Tiefer“ unter „Konzept“ (neu)',
  ]);
});

test('umbenennen nennt alten und neuen Betreff', () => {
  const { controller, lines } = scene();
  controller.rename('i10', 'Neuer Name');
  assert.deepEqual(lines(), [['#10 Betreff: „T10“ → „Neuer Name“']]);
});

test('umhängen: unter ein Ticket, an die Spitze eines Projekts', () => {
  const { controller, lines } = scene();
  controller.move('i30', 'i10');
  controller.move('i12', 'p1');
  // in der Reihenfolge des Baums
  assert.deepEqual(lines(), [['#30 „T30“ jetzt unter #10 „T10“'], ['#12 „T12“ jetzt oberstes Ticket in „P1“']]);
});

test('Projektwechsel steht in einer eigenen Zeile, mit der Zahl der mitwechselnden Unteraufgaben', () => {
  const { controller, lines } = scene();
  controller.move('i11', 'i20'); // 12 wechselt mit; 13 und 14 gehören anderen Projekten
  controller.move('i30', 'p3');
  assert.deepEqual(lines(), [
    ['#11 „T11“ jetzt unter #20 „T20“', '#11 „T11“ wechselt mit 1 Unteraufgabe ins Projekt „P2“'],
    ['#30 „T30“ jetzt oberstes Ticket in „P3“', '#30 „T30“ wechselt ins Projekt „P3“'],
  ]);
});

test('löschen nennt die Zahl der Unteraufgaben', () => {
  const { controller, lines } = scene();
  controller.remove('i30');
  controller.remove('i20');
  controller.remove('i11');
  assert.deepEqual(lines(), [['Löscht #20 „T20“ und 1 Unteraufgabe'], ['Löscht #11 „T11“ und 4 Unteraufgaben'], ['Löscht #30 „T30“']]);
});

test('andere Felder: Namen statt Nummern, leere Werte benannt', () => {
  const { ctx } = scene();
  const change = { kind: 'update', key: 'i10', below: 0, carried: 0, held: null, fields: [
    { field: 'status_id', from: 1, to: 2 },
    { field: 'assigned_to_id', from: null, to: 7 },
    { field: 'estimated_hours', from: 4, to: null },
  ] };
  assert.deepEqual(describeChange(change, ctx()), [
    '#10 „T10“ Status: Neu → In Arbeit',
    '#10 „T10“ Zugewiesen an: (leer) → Ich Selbst',
    '#10 „T10“ Aufwand: 4 → (leer)',
  ]);
});

test('lange Betreffs werden gekürzt', () => {
  const { controller, lines } = scene();
  controller.rename('i10', 'x'.repeat(200));
  const [[line]] = lines();
  assert.ok(line.length < 120, line);
  assert.ok(line.endsWith('…“'));
});

test('Konflikt je Feld: mein Wert, fremder Wert, wer und wann', () => {
  const { ctx } = scene();
  const held = { status: 'conflict', fields: {
    subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob Brandt', at: '2026-12-21T10:30:00Z' },
    parent_id: { mine: 30, theirs: null },
    status_id: { mine: 2, theirs: 1, by: null, at: null },
  } };
  assert.deepEqual(describeHeld(held, ctx()), {
    kind: 'conflict',
    title: 'Inzwischen in Redmine geändert',
    lines: [
      'Betreff – dein Wert: „Meins“ · in Redmine: „Fremd“ (Bob Brandt, am 2026-12-21)',
      'Oberticket – dein Wert: #30 „T30“ · in Redmine: (leer)',
      'Status – dein Wert: In Arbeit · in Redmine: Neu',
    ],
  });
});

test('Konflikt beim Löschen, Ablehnung, zurückgehalten', () => {
  const { ctx } = scene();
  assert.deepEqual(describeHeld({ status: 'conflict', reason: 'changed' }, { ...ctx(), key: 'i10' }),
    { kind: 'conflict', title: 'Inzwischen in Redmine geändert', lines: ['Das Ticket wurde seit dem Laden geändert.'] });
  assert.deepEqual(describeHeld({ status: 'conflict', reason: 'descendants' }, { ...ctx(), key: 'i10' }).lines, ['Das Ticket hat inzwischen weitere Unteraufgaben.']);
  assert.deepEqual(describeHeld({ status: 'rejected', errors: ['Betreff darf nicht leer sein', 'Thema fehlt'] }, ctx()),
    { kind: 'rejected', title: 'Von Redmine abgelehnt', lines: ['Betreff darf nicht leer sein', 'Thema fehlt'] });
  assert.deepEqual(describeHeld({ status: 'skipped', reason: 'parent_failed' }, ctx()),
    { kind: 'skipped', title: 'Zurückgehalten', lines: ['Das Oberticket konnte nicht gespeichert werden.'] });
  assert.equal(describeHeld(null, ctx()), null);
});

test('Löschkonflikt wegen geänderter Unteraufgaben nennt sie', () => {
  const { ctx } = scene();
  const held = { status: 'conflict', reason: 'descendant_changed', ids: [11, 999] };
  const text = describeHeld(held, { ...ctx(), key: 'i10' }).lines[0];
  assert.match(text, /^Inzwischen geändert: #11 /);
  assert.match(text, /#999\.$/);
});

test('Anordnung: eine Zeile mit der Zahl der Knoten', () => {
  const { ctx } = scene();
  assert.deepEqual(describeChange({ kind: 'layout', count: 1 }, ctx()), ['Anordnung: 1 Knoten geändert']);
  assert.deepEqual(describeChange({ kind: 'layout', count: 12 }, ctx()), ['Anordnung: 12 Knoten geändert']);
  // Rahmen zählen mit und stehen in einer eigenen Zeile.
  assert.deepEqual(describeChange({ kind: 'layout', count: 3, frames: 1 }, ctx()), ['Anordnung: 2 Knoten geändert', 'Anordnung: 1 Rahmen geändert']);
  assert.deepEqual(describeChange({ kind: 'layout', count: 2, frames: 2 }, ctx()), ['Anordnung: 2 Rahmen geändert']);
});

// --- Detail-Felder (Etappe 4) ---

const detailScene = () => {
  const { ctx } = scene();
  const base = ctx();
  const payload = {
    ...base.payload,
    versions: { 3: { name: 'v1' } },
    custom_fields: {
      2: { name: 'Kunde', format: 'string' }, 3: { name: 'Systeme', format: 'list' }, 4: { name: 'Prüfer', format: 'user' },
      5: { name: 'Abgenommen', format: 'bool' }, 6: { name: 'Zielversion', format: 'version' }, 7: { name: 'Stufe', format: 'enumeration' },
    },
  };
  return { ...base, payload };
};
const update = (...fields) => ({ kind: 'update', key: 'i10', below: 0, carried: 0, held: null, fields });

test('benutzerdefinierte Felder heißen wie in Redmine; Text in Anführungszeichen, Listen aufgezählt', () => {
  assert.deepEqual(describeChange(update(
    { field: 'cf_2', from: null, to: 'Meier & Söhne' },
    { field: 'cf_3', from: ['b', 'a'], to: [] },
    { field: 'cf_3', from: null, to: 'c' },
  ), detailScene()), [
    '#10 „T10“ Kunde: (leer) → „Meier & Söhne“',
    '#10 „T10“ Systeme: b, a → (leer)',
    '#10 „T10“ Systeme: (leer) → c',
  ]);
});

test('benutzerdefinierte Felder: Personen und Versionen mit Namen, Ja/Nein, Beschriftungen aus der Auskunft', () => {
  const ctx = { ...detailScene(), choiceLabel: (key, field, value) => (field === 'cf_7' && value === '12' ? 'Hoch' : null) };
  assert.deepEqual(describeChange(update(
    { field: 'cf_4', from: '7', to: '99' },
    { field: 'cf_5', from: '0', to: '1' },
    { field: 'cf_6', from: null, to: '3' },
    { field: 'cf_7', from: '11', to: '12' },
  ), ctx), [
    '#10 „T10“ Prüfer: Ich Selbst → #99',
    '#10 „T10“ Abgenommen: Nein → Ja',
    '#10 „T10“ Zielversion: (leer) → v1',
    '#10 „T10“ Stufe: 11 → Hoch',
  ]);
});

test('Beschreibung: gekürzt und in einer Zeile', () => {
  const [line] = describeChange(update({ field: 'description', from: null, to: `Erste Zeile\n\nzweite ${'x'.repeat(100)}` }), detailScene());
  assert.ok(line.startsWith('#10 „T10“ fields.description: (leer) → „Erste Zeile zweite xxx'), line);
  assert.ok(line.endsWith('…“'), line);
  assert.ok(!line.includes('\n'));
});

test('unbekanntes benutzerdefiniertes Feld: der Name aus der Konfliktmeldung, sonst die Nummer', () => {
  const ctx = detailScene();
  assert.deepEqual(describeChange(update({ field: 'cf_77', from: null, to: 'x' }), ctx), ['#10 „T10“ #77: (leer) → „x“']);
  const held = { status: 'conflict', fields: { cf_77: { mine: 'x', theirs: 'y', label: 'Geheimfeld' }, cf_2: { mine: 'a', theirs: null, by: 'Bea', at: '2026-12-21T10:30:00Z' } } };
  assert.deepEqual(describeHeld(held, ctx).lines, [
    'Geheimfeld – dein Wert: „x“ · in Redmine: „y“',
    'Kunde – dein Wert: „a“ · in Redmine: (leer) (Bea, am 2026-12-21)',
  ]);
});

test('Lösen vom Oberticket außerhalb der Karte nennt dessen Nummer', () => {
  const payload = standard();
  payload.issues.find((issue) => issue.id === 30).parent_id = 99;
  const controller = createController({ payload, io: {}, onChange() {} });
  assert.equal(controller.detach('i30'), true);
  const [change] = controller.pending();
  const lines = describeChange(change, { tree: controller.tree, payload: controller.payload, t, formatTime: (value) => value });
  assert.deepEqual(lines, ['#30 „T30“ wird vom Oberticket #99 gelöst und oberstes Ticket in „P1“']);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('describeLost: sagt, welche Umzüge entfallen und welche neuen Tickets ihr Oberticket verloren haben', () => {
  const controller = createController({ payload: standard(), onChange() {} });
  controller.beginCreate('i21');
  const fresh = controller.commitCreate('Neu unter 21');
  controller.move('i30', 'i21');
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: ['i30'], created: [fresh] }, ctx), [
    'Umzug von #30 „T30“ entfällt',
    'Neues Ticket „Neu unter 21“ hängt jetzt an der Mitte',
  ]);
  assert.deepEqual(describeLost({ moves: ['i30', 'i12'], created: [] }, ctx), ['2 Umzüge entfallen: #30 „T30“, #12 „T12“']);
  // Lange Listen werden gekürzt.
  const many = ['i10', 'i11', 'i12', 'i13', 'i14', 'i15'];
  assert.deepEqual(describeLost({ moves: many, created: [] }, ctx), ['6 Umzüge entfallen: #10 „T10“, #11 „T11“, #12 „T12“ und 3 weitere']);
  assert.deepEqual(describeLost({ moves: [], created: [], deleted: ['i30'] }, ctx), ['Löschen von #30 „T30“ war schon geschehen']);
  assert.deepEqual(describeLost({ moves: [], created: [] }, ctx), []);
});

test('describeLost: Was gespeichert ist und nur nicht mehr gezeigt wird, steht als eigener Satz da – nicht als Verlust', () => {
  const controller = createController({ payload: standard(), onChange() {} });
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: [], created: [], hidden: ['i30'] }, ctx), ['Änderungen an #30 „T30“ gespeichert, nicht mehr gezeigt']);
  assert.deepEqual(describeLost({ moves: [], created: [], dropped: ['i12'], hidden: ['i30', 'i10'] }, ctx), [
    'Änderungen an #12 „T12“ entfallen', 'Änderungen an 2 Tickets gespeichert, nicht mehr gezeigt: #30 „T30“, #10 „T10“',
  ]);
});

test('describeLost beim Zurückholen eines Entwurfs: Das neue Ticket wird mit seinem Betreff genannt', () => {
  const first = createController({ payload: standard(), onChange() {} });
  first.beginCreate('i21');
  first.commitCreate('Neu unter 21');
  // Inzwischen gibt es das Oberticket 21 nicht mehr.
  const fresh = { ...standard(), issues: standard().issues.filter((issue) => issue.id !== 21) };
  const lines = [];
  const again = createController({
    payload: fresh, onChange() {},
    onLost: (lost) => lines.push(...describeLost(lost, { tree: again.tree, payload: again.payload, t })),
  });
  assert.equal(again.restoreDraft(first.draft()), true);
  assert.deepEqual(lines, ['Neues Ticket „Neu unter 21“ hängt jetzt an der Mitte']);
});

test('describeLost: nennt einen angekommenen Umzug, der sich nicht zurückstellen lässt, mit dem früheren Oberticket', () => {
  const controller = createController({ payload: standard(), onChange() {} });
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: [], created: [], stuck: [{ key: 'i30', parent: 99 }] }, ctx),
    ['Umzug von #30 „T30“ (vorher unter #99) bleibt']);
  assert.deepEqual(describeLost({ moves: [], created: [], stuck: [{ key: 'i30', parent: 99 }, { key: 'i12', parent: 98 }] }, ctx),
    ['2 Umzüge bleiben: #30 „T30“ (vorher unter #99), #12 „T12“ (vorher unter #98)']);
});

test('describeLost: nennt die Tickets, deren Änderungen entfallen, weil der neue Stand sie nicht mehr führt', () => {
  const controller = createController({ payload: standard(), onChange() {} });
  controller.rename('i30', 'Dreißig');
  // Mit dem Betreff, den Redmine führte – nicht mit meinem ungespeicherten.
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: [], created: [], dropped: ['i30'] }, ctx), ['Änderungen an #30 „T30“ entfallen']);
  assert.deepEqual(describeLost({ moves: [], created: [], dropped: ['i30', 'i12'] }, ctx), ['Änderungen an 2 Tickets entfallen: #30 „T30“, #12 „T12“']);
  // Beim Zurückholen eines Entwurfs kennt die Karte das Ticket nicht mehr: dann nur die Nummer.
  assert.deepEqual(describeLost({ moves: [], created: [], dropped: ['i77'] }, ctx), ['Änderungen an #77 entfallen']);
});

test('describeLost: nennt die Tickets, bei denen offen bleibt, ob eine zurückgenommene Änderung angekommen ist', () => {
  const controller = createController({ payload: standard() });
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: [], created: [], vanished: ['i30'] }, ctx), ['Änderung an #30 „T30“ kann angekommen sein, Ticket nicht mehr in der Karte']);
  assert.deepEqual(describeLost({ moves: [], created: [], vanished: ['i30', 'i77'] }, ctx), ['Änderungen an 2 Tickets können angekommen sein: #30 „T30“, #77']);
  assert.deepEqual(describeLost({ moves: [], created: [], unknown: ['i30'] }, ctx), ['Zu #30 „T30“ ließ sich nicht nachsehen']);
  assert.deepEqual(describeLost({ moves: [], created: [], unknown: ['i30', 'i12'] }, ctx), ['Zu 2 Tickets ließ sich nicht nachsehen: #30 „T30“, #12 „T12“']);
});

test('describeLost: Hat der Server einen Umzug mit Grund abgelehnt, steht der Grund da – statt „Ziel gibt es nicht mehr“', () => {
  const { controller } = scene();
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  const closed = ['Ein offenes Ticket kann nicht an ein geschlossenes Ticket angehängt werden.'];
  assert.deepEqual(describeLost({ moves: ['i30'], created: [], reasons: { i30: closed } }, ctx),
    ['Umzug von #30 „T30“ entfällt, abgelehnt: Ein offenes Ticket kann nicht an ein geschlossenes Ticket angehängt werden']);
  // Mit und ohne Grund nebeneinander: je ein Satz; mehrere Gründe eines Tickets stehen hintereinander.
  const lost = { moves: ['i30', 'i12', 'i11'], created: [], reasons: { i30: closed, i11: ['Erstens.', 'Zweitens'] } };
  assert.deepEqual(describeLost(lost, ctx), [
    'Umzug von #12 „T12“ entfällt',
    '2 Umzüge abgelehnt: #30 „T30“ (Ein offenes Ticket kann nicht an ein geschlossenes Ticket angehängt werden), #11 „T11“ (Erstens; Zweitens)',
  ]);
  // Ein leerer Grund ist keiner.
  assert.deepEqual(describeLost({ moves: ['i30'], created: [], reasons: { i30: ['  '] } }, ctx), ['Umzug von #30 „T30“ entfällt']);
});

test('describeLost: Ein wieder entferntes neues Ticket, das doch angelegt wurde, wird mit Nummer und Betreff genannt', () => {
  const { controller } = scene();
  // Der Baum davor kennt das Ticket noch nicht: Nummer und Betreff bringt die Meldung mit.
  const ctx = { tree: controller.tree, payload: controller.payload, t };
  assert.deepEqual(describeLost({ moves: [], created: [], appeared: [{ key: 'i101', subject: 'Neu' }] }, ctx),
    ['Neues Ticket #101 „Neu“ war schon angelegt']);
  assert.deepEqual(describeLost({ moves: [], created: [], appeared: [{ key: 'i101', subject: 'Neu' }, { key: 'i102', subject: 'Kind' }] }, ctx),
    ['2 neue Tickets waren schon angelegt: #101 „Neu“, #102 „Kind“']);
});

test('describeLayoutOutcome: Knoten und Rahmen bekommen je ihren Satz, fehlend und unbrauchbar getrennt', () => {
  const plain = (key, vars = {}) => (key.endsWith('_many') ? `${key}:${vars.count}` : key);
  const outcome = (summary) => describeLayoutOutcome({ layout: 'saved', ...summary }, plain);
  assert.deepEqual(outcome({ layoutRejected: 0, layoutInvalid: 0 }), ['saved_layout']);
  assert.deepEqual(outcome({ layoutRejected: 1, layoutInvalid: 0 }), ['saved_layout_partly_one']);
  assert.deepEqual(outcome({ layoutRejected: 5, layoutInvalid: 2 }), ['saved_layout_partly_many:3', 'saved_layout_invalid_many:2']);
  // 6 abgelehnt, davon 3 Rahmen; 2 unbrauchbar, davon 1 Rahmen → Knoten: 2 fehlen, 1 unbrauchbar; Rahmen: 2 fehlen, 1 unbrauchbar
  assert.deepEqual(outcome({ layoutRejected: 6, layoutInvalid: 2, framesRejected: 3, framesInvalid: 1 }), [
    'saved_layout_partly_many:2', 'saved_layout_invalid_one', 'saved_frames_partly_many:2', 'saved_frames_invalid_one',
  ]);
  assert.deepEqual(outcome({ layoutRejected: 1, layoutInvalid: 0, framesRejected: 1, framesInvalid: 0 }), ['saved_frames_partly_one']);
  // Ein voller Rahmen (mehr als 500 Knoten) hat seinen eigenen Satz – „gibt es nicht mehr“ wäre falsch.
  assert.deepEqual(outcome({ layoutRejected: 1, layoutInvalid: 0, framesRejected: 1, framesInvalid: 0, framesFull: 1 }), ['saved_frames_full_one']);
  assert.deepEqual(outcome({ layoutRejected: 7, layoutInvalid: 1, framesRejected: 6, framesInvalid: 1, framesFull: 3 }), [
    'saved_layout_partly_one', 'saved_frames_partly_many:2', 'saved_frames_invalid_one', 'saved_frames_full_many:3',
  ]);
  assert.deepEqual(describeLayoutOutcome({ layout: 'rejected', layoutError: 'Kein Recht' }, (key, vars) => `${key}:${vars.message}`), ['save_layout_rejected:Kein Recht']);
  // Hängt es am inzwischen entzogenen Recht (der Server kam nicht mehr dazu, es zu sagen), nennt der Satz das Recht.
  assert.deepEqual(describeLayoutOutcome({ layout: 'rejected', layoutError: null, layoutDenied: true }, (key, vars) => (vars ? `${key}:${vars.message}` : key)),
    ['save_layout_rejected:layout_not_saved']);
  assert.deepEqual(describeLayoutOutcome({}, plain), []);
});
