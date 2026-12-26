// Felder eines Tickets: was sich setzen lässt, welche Werte erlaubt sind, wie Eingaben gelesen werden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELDS, isDetailField, customId, fieldKind, fieldState, choicesOf, commonChoices, detailValue, parseInput, sameValue,
  isRequired,
} from '../src/model/fields.js';

const CF = (id, extra = {}) => ({ id, name: `Feld ${id}`, format: 'string', multiple: false, value: null, text: '', choices: null, editable: true, ...extra });
const DETAIL = (extra = {}) => ({
  updated_on: '2026-12-21T10:00:00Z', editable: true, can_comment: true, description: 'Alt', description_html: '<p>Alt</p>',
  choices: { tracker_id: [1, 2], status_id: [1, 2, 5], priority_id: [4, 5], assigned_to_id: [7, 8], fixed_version_id: [3] },
  readonly: [], required: [], derived: [], hidden: [], custom_fields: [], ...extra,
});

test('Kernfelder in fester Reihenfolge, jedes mit seiner Art', () => {
  assert.deepEqual(FIELDS.map((field) => field.name), [
    'subject', 'tracker_id', 'status_id', 'priority_id', 'assigned_to_id', 'fixed_version_id',
    'start_date', 'due_date', 'estimated_hours', 'done_ratio', 'description',
  ]);
  assert.equal(fieldKind('status_id'), 'choice');
  assert.equal(fieldKind('start_date'), 'date');
  assert.equal(fieldKind('estimated_hours'), 'hours');
  assert.equal(fieldKind('done_ratio'), 'percent');
  assert.equal(fieldKind('subject'), 'text');
  assert.equal(fieldKind('description'), 'longtext');
});

test('Art eines benutzerdefinierten Feldes folgt seinem Format', () => {
  const detail = DETAIL({ custom_fields: [
    CF(1, { format: 'list', choices: [{ value: 'a', label: 'A' }] }), CF(2), CF(3, { format: 'text' }), CF(4, { format: 'int' }),
    CF(5, { format: 'float' }), CF(6, { format: 'date' }), CF(7, { format: 'bool' }),
    CF(8, { format: 'user', multiple: true, choices: [{ value: '7', label: 'Ich' }] }), CF(9, { format: 'link' }),
  ] });
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => fieldKind(`cf_${id}`, detail)),
    ['choice', 'text', 'longtext', 'int', 'float', 'date', 'bool', 'choices', 'readonly']);
  assert.equal(fieldKind('cf_99', detail), 'readonly');
});

test('Detail-Felder sind Beschreibung und benutzerdefinierte Felder', () => {
  assert.equal(isDetailField('description'), true);
  assert.equal(isDetailField('cf_12'), true);
  assert.equal(customId('cf_12'), 12);
  for (const field of ['subject', 'status_id', 'cf_', 'cf_x', 'parent']) assert.equal(isDetailField(field), false, field);
});

test('Feldzustand: ohne Auskunft, nicht bearbeitbar, gesperrt, berechnet, abgeschaltet', () => {
  assert.deepEqual(fieldState(null, 'status_id'), { ok: false, reason: 'rules.details_pending' });
  assert.deepEqual(fieldState(DETAIL({ editable: false }), 'status_id'), { ok: false, reason: 'rules.no_edit' });
  assert.deepEqual(fieldState(DETAIL({ readonly: ['due_date'] }), 'due_date'), { ok: false, reason: 'rules.field_readonly' });
  assert.deepEqual(fieldState(DETAIL({ derived: ['start_date'] }), 'start_date'), { ok: false, reason: 'rules.field_derived' });
  assert.deepEqual(fieldState(DETAIL({ hidden: ['fixed_version_id'] }), 'fixed_version_id'), { ok: false, reason: 'rules.field_hidden' });
  assert.deepEqual(fieldState(DETAIL(), 'status_id'), { ok: true });
});

test('Feldzustand benutzerdefinierter Felder', () => {
  const detail = DETAIL({ custom_fields: [CF(1), CF(2, { editable: false })], readonly: ['cf_1'] });
  assert.deepEqual(fieldState(detail, 'cf_2'), { ok: false, reason: 'rules.field_readonly' });
  assert.deepEqual(fieldState(detail, 'cf_1'), { ok: false, reason: 'rules.field_readonly' });
  assert.deepEqual(fieldState(detail, 'cf_3'), { ok: false, reason: 'rules.field_missing' });
  assert.deepEqual(fieldState(DETAIL({ custom_fields: [CF(1)] }), 'cf_1'), { ok: true });
});

test('Pflichtfelder', () => {
  const detail = DETAIL({ required: ['assigned_to_id', 'cf_2'] });
  assert.equal(isRequired(detail, 'assigned_to_id'), true);
  assert.equal(isRequired(detail, 'cf_2'), true);
  assert.equal(isRequired(detail, 'due_date'), false);
  // Tracker, Status und Priorität hat jedes Ticket
  for (const field of ['tracker_id', 'status_id', 'priority_id', 'subject']) assert.equal(isRequired(DETAIL(), field), true, field);
});

test('Auswahlwerte eines Feldes', () => {
  const detail = DETAIL({ custom_fields: [CF(1, { format: 'list', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }), CF(2)] });
  assert.deepEqual(choicesOf(detail, 'status_id'), [1, 2, 5]);
  assert.deepEqual(choicesOf(detail, 'cf_1'), ['a', 'b']);
  assert.equal(choicesOf(detail, 'cf_2'), null);
  assert.equal(choicesOf(detail, 'due_date'), null);
});

test('Gemeinsame Auswahl mehrerer Tickets: nur was für alle gilt, in der Reihenfolge des ersten', () => {
  const a = DETAIL();
  const b = DETAIL({ choices: { ...DETAIL().choices, status_id: [5, 1] } });
  assert.deepEqual(commonChoices([a, b], 'status_id'), [1, 5]);
  assert.deepEqual(commonChoices([a], 'status_id'), [1, 2, 5]);
  assert.deepEqual(commonChoices([a, DETAIL({ choices: { ...DETAIL().choices, status_id: [] } })], 'status_id'), []);
  assert.equal(commonChoices([a, b], 'due_date'), null);
  assert.equal(commonChoices([], 'status_id'), null);
});

test('Geladener Wert eines Detail-Feldes', () => {
  const detail = DETAIL({ custom_fields: [CF(2, { value: 'abc' }), CF(3, { multiple: true, value: ['b', 'a'] })] });
  assert.equal(detailValue(detail, 'description'), 'Alt');
  assert.equal(detailValue(detail, 'cf_2'), 'abc');
  assert.deepEqual(detailValue(detail, 'cf_3'), ['b', 'a']);
  assert.equal(detailValue(detail, 'cf_9'), null);
  assert.equal(detailValue(DETAIL({ description: '' }), 'description'), null);
});

test('Werte vergleichen: leer ist leer, Listen ohne Reihenfolge', () => {
  assert.equal(sameValue(null, ''), true);
  assert.equal(sameValue(undefined, null), true);
  assert.equal(sameValue([], null), true);
  assert.equal(sameValue(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameValue(['a'], ['a', 'b']), false);
  assert.equal(sameValue('a', ['a']), false);
  assert.equal(sameValue(1, 1), true);
  assert.equal(sameValue(1, '1'), false);
  assert.equal(sameValue(0, null), false);
});

test('Eingaben lesen: Datum', () => {
  assert.deepEqual(parseInput('date', '2026-12-24'), { ok: true, value: '2026-12-24' });
  assert.deepEqual(parseInput('date', '  '), { ok: true, value: null });
  for (const bad of ['24.12.2026', '2026-02-30', '2026-13-01', 'morgen', '2026-1-1']) {
    assert.deepEqual(parseInput('date', bad), { ok: false, reason: 'rules.bad_date' }, bad);
  }
});

test('Eingaben lesen: Stunden mit Punkt, Komma oder als Stunden:Minuten', () => {
  assert.deepEqual(parseInput('hours', '2'), { ok: true, value: 2 });
  assert.deepEqual(parseInput('hours', '2,5'), { ok: true, value: 2.5 });
  assert.deepEqual(parseInput('hours', '0.25'), { ok: true, value: 0.25 });
  assert.deepEqual(parseInput('hours', '1:30'), { ok: true, value: 1.5 });
  assert.deepEqual(parseInput('hours', ''), { ok: true, value: null });
  for (const bad of ['-1', 'zwei', '1:', ':30', '1.2.3', '1e3', '5.h']) {
    assert.deepEqual(parseInput('hours', bad), { ok: false, reason: 'rules.bad_hours' }, bad);
  }
});

// Dieselben Schreibweisen, die Redmines eigenes Formular annimmt.
test('Eingaben lesen: Stunden – was Redmines Formular annimmt, nimmt auch die Karte: „1:75“, „1:5“, „5.“', () => {
  // Redmine rechnet die Zahl hinter dem Doppelpunkt als Minuten, wie viele es auch sind.
  for (const [text, value] of Object.entries({ '1:75': 2.25, '1:5': 1.08, '0:90': 1.5, '2:00': 2, '5.': 5, '5,': 5 })) {
    assert.deepEqual(parseInput('hours', text), { ok: true, value }, text);
  }
});

test('Eingaben lesen: Stunden wie in Redmine – „1h30“, „90m“, „.5“, „1h 30m“', () => {
  const cases = {
    '1h30': 1.5, '1h30m': 1.5, '1h 30m': 1.5, '1h 30min': 1.5, '2h': 2, '2 h': 2, '2H': 2, '90m': 1.5, '90min': 1.5, '45 min': 0.75,
    '.5': 0.5, ',5': 0.5, '1.5h': 1.5, '1,5 h': 1.5, '2 hours': 2, '1 hour': 1, '0:45': 0.75,
  };
  for (const [text, value] of Object.entries(cases)) {
    assert.deepEqual(parseInput('hours', text), { ok: true, value }, text);
  }
  for (const bad of ['h', 'm', '1h30h', '30m1h', '1h-30', '.', '1.5h30', '1x']) {
    assert.deepEqual(parseInput('hours', bad), { ok: false, reason: 'rules.bad_hours' }, bad);
  }
});

test('Eingaben lesen: Prozent, ganze Zahlen, Kommazahlen', () => {
  assert.deepEqual(parseInput('percent', '40'), { ok: true, value: 40 });
  assert.deepEqual(parseInput('percent', ''), { ok: true, value: 0 });
  for (const bad of ['101', '-1', '12.5', 'halb']) assert.deepEqual(parseInput('percent', bad), { ok: false, reason: 'rules.bad_percent' }, bad);
  assert.deepEqual(parseInput('int', ' -12 '), { ok: true, value: '-12' });
  assert.deepEqual(parseInput('int', ''), { ok: true, value: null });
  assert.deepEqual(parseInput('int', '1.5'), { ok: false, reason: 'rules.bad_int' });
  assert.deepEqual(parseInput('float', '1,5'), { ok: true, value: '1.5' });
  assert.deepEqual(parseInput('float', 'x'), { ok: false, reason: 'rules.bad_float' });
});

test('Eingaben lesen: Text bleibt, wie er ist; leer wird zu nichts', () => {
  assert.deepEqual(parseInput('text', ' a b '), { ok: true, value: ' a b ' });
  assert.deepEqual(parseInput('text', ''), { ok: true, value: null });
  assert.deepEqual(parseInput('longtext', 'a\r\nb'), { ok: true, value: 'a\nb' });
  assert.deepEqual(parseInput('bool', '1'), { ok: true, value: '1' });
  assert.deepEqual(parseInput('bool', ''), { ok: true, value: null });
  assert.deepEqual(parseInput('bool', 'ja'), { ok: false, reason: 'rules.bad_value' });
});

test('Stunden werden auf zwei Nachkommastellen gerundet – so kommen sie aus jeder Datenbank gleich zurück', () => {
  assert.deepEqual(parseInput('hours', '1:20'), { ok: true, value: 1.33 });
  assert.deepEqual(parseInput('hours', '0:10'), { ok: true, value: 0.17 });
  assert.deepEqual(parseInput('hours', '1,3333'), { ok: true, value: 1.33 });
  assert.deepEqual(parseInput('hours', '2.005'), { ok: true, value: 2.01 });
  assert.deepEqual(parseInput('hours', '1:30'), { ok: true, value: 1.5 });
  assert.deepEqual(parseInput('hours', '8'), { ok: true, value: 8 });
});
