// Summen je Ast: Schätzung, gebuchte Zeit, Fortschritt, Zeitraum, Anzahl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rollups, sumOwn, formatHours } from '../src/model/rollup.js';
import { emptyOverlay, deleteNode } from '../src/model/overlay.js';
import { buildTree } from '../src/model/tree.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

const TODAY = '2026-12-21';
const of = (issues, projects = [P(1)], overlay = emptyOverlay()) => rollups(treeOf(payloadOf(projects, issues), overlay), { today: TODAY });

test('Ein einzelnes Ticket: eigene Werte, kein Ast', () => {
  const sums = of([I(10, { estimated_hours: 8, spent_hours: 3, done_ratio: 25, start_date: '2026-12-01', due_date: '2026-12-31' })]);
  assert.deepEqual(sums.get('i10'), {
    estimated: 8, spent: 3, done: 25, start: '2026-12-01', due: '2026-12-31', open: 1, total: 1,
    overdue: false, late: false, overbooked: false, own: true,
  });
});

test('Ein Ticket ohne Angaben: Schätzung 0, nichts gebucht, 0 %', () => {
  const sum = of([I(10, { spent_hours: 0 })]).get('i10');
  assert.deepEqual([sum.estimated, sum.spent, sum.done, sum.start, sum.due], [0, 0, 0, null, null]);
});

test('Ein Ast über drei Ebenen summiert sich selbst und alles darunter', () => {
  const sums = of([
    I(10, { estimated_hours: 2, spent_hours: 1, start_date: '2026-12-10', due_date: '2026-12-12' }),
    I(11, { parent_id: 10, estimated_hours: 4, spent_hours: 0.5, start_date: '2026-12-05' }),
    I(12, { parent_id: 11, estimated_hours: 1.25, spent_hours: 0.25, due_date: '2027-01-15', closed: true, status_id: 5 }),
    I(13, { parent_id: 10, spent_hours: 0 }),
  ]);
  const top = sums.get('i10');
  assert.equal(top.estimated, 7.25);
  assert.equal(top.spent, 1.75);
  assert.equal(top.start, '2026-12-05');
  assert.equal(top.due, '2027-01-15');
  assert.deepEqual([top.open, top.total, top.own], [3, 4, false]);
  assert.deepEqual([sums.get('i11').estimated, sums.get('i11').total, sums.get('i11').own], [5.25, 2, false]);
  assert.equal(sums.get('i12').own, true);
});

test('Projektknoten summieren ihre Tickets und die der Unterprojekte', () => {
  const sums = of([
    I(10, { estimated_hours: 3, spent_hours: 1 }),
    I(20, { project_id: 2, estimated_hours: 5, spent_hours: 2 }),
    I(21, { project_id: 2, parent_id: 20, estimated_hours: 1, spent_hours: 0 }),
  ], [P(1), P(2, 1)]);
  assert.deepEqual([sums.get('p2').estimated, sums.get('p2').spent, sums.get('p2').total], [6, 2, 2]);
  assert.deepEqual([sums.get('p1').estimated, sums.get('p1').spent, sums.get('p1').total, sums.get('p1').own], [9, 3, 3, false]);
  assert.equal(sums.get('p1').overdue, false);
});

test('Ein leeres Projekt hat Summen ohne Fortschritt', () => {
  const sum = of([], [P(1), P(2, 1)]).get('p2');
  assert.deepEqual(sum, { estimated: 0, spent: 0, done: null, start: null, due: null, open: 0, total: 0, overdue: false, late: false, overbooked: false, own: false });
});

test('Erledigte Tickets zählen mit, auch wenn die Karte sie ausblendet', () => {
  const sums = of([
    I(10, { estimated_hours: 1, spent_hours: 0 }),
    I(11, { parent_id: 10, estimated_hours: 4, spent_hours: 6, closed: true, status_id: 5, done_ratio: 100 }),
  ]);
  assert.deepEqual([sums.get('i10').estimated, sums.get('i10').spent, sums.get('i10').open, sums.get('i10').total], [5, 6, 1, 2]);
});

test('Zum Löschen vorgemerkte Äste zählen nicht und haben selbst keine Summe', () => {
  const payload = payloadOf([P(1)], [
    I(10, { estimated_hours: 1, spent_hours: 0 }),
    I(11, { parent_id: 10, estimated_hours: 4, spent_hours: 1 }),
    I(12, { parent_id: 11, estimated_hours: 8, spent_hours: 2 }),
  ]);
  const overlay = deleteNode(emptyOverlay(), treeOf(payload), 'i11');
  const sums = rollups(treeOf(payload, overlay), { today: TODAY });
  assert.deepEqual([sums.get('i10').estimated, sums.get('i10').spent, sums.get('i10').total, sums.get('i10').own], [1, 0, 1, true]);
  assert.equal(sums.has('i11'), false);
  assert.equal(sums.has('i12'), false);
  assert.equal(sums.get('p1').total, 1);
});

test('Gebuchte Zeit: Ist sie für ein Ticket nicht sichtbar, fehlt sie im ganzen Ast darüber – nicht im Nachbarast', () => {
  const sums = of([
    I(10, { spent_hours: 1 }),
    I(11, { parent_id: 10, project_id: 2, spent_hours: null }),
    I(30, { spent_hours: 2 }),
    I(31, { parent_id: 30, spent_hours: 0.5 }),
  ], [P(1), P(2, 1)]);
  assert.equal(sums.get('i11').spent, null);
  assert.equal(sums.get('i10').spent, null);
  assert.equal(sums.get('p1').spent, null);
  assert.equal(sums.get('i30').spent, 2.5);
  assert.equal(sums.get('i10').overbooked, false);
});

test('Neue Tickets haben noch keine gebuchte Zeit: Sie zählen als 0', () => {
  const payload = payloadOf([P(1)], [I(10, { spent_hours: 1 }), { key: 'n1', parent_key: 'i10', project_id: 1, subject: 'Neu', tracker_id: 1, status_id: 1, estimated_hours: 2 }]);
  const sums = rollups(buildTree(payload), { today: TODAY });
  assert.deepEqual([sums.get('i10').spent, sums.get('i10').estimated, sums.get('i10').total], [1, 2, 2]);
  assert.equal(sums.get('n1').spent, 0);
});

test('Fortschritt: über die Blätter, gewichtet mit der Schätzung; ohne Schätzung gilt der Durchschnitt; Erledigte zählen 100', () => {
  const sums = of([
    I(10, { done_ratio: 90, estimated_hours: 100 }), // das Oberticket selbst zählt nicht
    I(11, { parent_id: 10, estimated_hours: 10, done_ratio: 50 }),
    I(12, { parent_id: 10, estimated_hours: 30, done_ratio: 0 }),
    I(13, { parent_id: 10, done_ratio: 20, closed: true, status_id: 5 }),
  ]);
  // (10·50 + 30·0 + 20·100) / (10 + 30 + 20) = 41,67
  assert.equal(sums.get('i10').done, 42);
  assert.equal(sums.get('i11').done, 50);
  assert.equal(sums.get('i13').done, 100);
});

test('Fortschritt ohne jede Schätzung: einfacher Durchschnitt der Blätter', () => {
  const sums = of([
    I(10), I(11, { parent_id: 10, done_ratio: 30 }), I(12, { parent_id: 10, done_ratio: 60 }), I(13, { parent_id: 12, done_ratio: 90 }),
  ]);
  assert.equal(sums.get('i10').done, 60); // Blätter 11 (30) und 13 (90)
  assert.equal(sums.get('i12').done, 90);
});

test('Überfällig ist nur das offene Ticket selbst mit Fälligkeit vor heute', () => {
  const sums = of([
    I(10, { due_date: '2026-12-20' }),
    I(11, { due_date: '2026-12-21' }),
    I(12, { due_date: '2026-12-01', closed: true, status_id: 5 }),
    I(13), I(14, { parent_id: 13, due_date: '2026-11-01' }),
  ]);
  assert.deepEqual(['i10', 'i11', 'i12', 'i13', 'i14'].map((key) => sums.get(key).overdue), [true, false, false, false, true]);
});

test('Überbucht: gebucht über geschätzt, am Ast gemessen; ohne Schätzung nie', () => {
  const sums = of([
    I(10, { estimated_hours: 2, spent_hours: 1 }),
    I(11, { parent_id: 10, estimated_hours: 2, spent_hours: 4 }),
    I(30, { spent_hours: 9 }),
    I(40, { estimated_hours: 4, spent_hours: 4 }),
  ]);
  assert.deepEqual(['i10', 'i11', 'i30', 'i40'].map((key) => sums.get(key).overbooked), [true, true, false, false]);
});

test('Kommazahlen summieren sich ohne Rundungsreste', () => {
  const sums = of([I(10, { estimated_hours: 0.1, spent_hours: 0.1 }), I(11, { parent_id: 10, estimated_hours: 0.2, spent_hours: 0.2 })]);
  assert.deepEqual([sums.get('i10').estimated, sums.get('i10').spent], [0.3, 0.3]);
});

test('Tiefe Bäume: 3000 Ebenen ohne Stapelüberlauf', () => {
  const issues = [];
  for (let id = 1; id <= 3000; id += 1) issues.push(I(id, { parent_id: id > 1 ? id - 1 : null, estimated_hours: 1, spent_hours: 0 }));
  assert.equal(of(issues).get('i1').estimated, 3000);
});

test('formatHours: Stunden in der Sprache der Person, höchstens zwei Nachkommastellen', () => {
  assert.equal(formatHours(12, 'de'), '12 h');
  assert.equal(formatHours(1.5, 'de'), '1,5 h');
  assert.equal(formatHours(1.5, 'en'), '1.5 h');
  assert.equal(formatHours(0.333, 'en'), '0.33 h');
  assert.equal(formatHours(1234.5, 'en'), '1,234.5 h');
  assert.equal(formatHours(0, 'de'), '0 h');
  assert.equal(formatHours(2, 'xx-unsinn'), '2 h');
  assert.equal(formatHours(2, ''), '2 h');
});

// --- Nacharbeit (zurückgestellte Punkte) ---

// late gehört zum gezeigten Ende des Zeitraums: rot nur, wenn dieses Ende vorbei ist und im Ast
// etwas Offenes überfällig ist.
test('Zeitraum verspätet: das gezeigte Ende liegt vor heute, und im Ast ist ein offenes Ticket überfällig', () => {
  const sums = of([
    // selbst überfällig, aber ein Unterticket endet erst im neuen Jahr: Das gezeigte Ende ist nicht vorbei.
    I(10, { due_date: '2026-12-01' }), I(11, { parent_id: 10, due_date: '2027-02-01' }),
    // alles im Ast endet vor heute, eines davon ist offen
    I(20), I(21, { parent_id: 20, due_date: '2026-12-10' }), I(22, { parent_id: 20, due_date: '2026-11-01', closed: true, status_id: 5 }),
    // das Ende ist vorbei, aber was fällig war, ist erledigt
    I(30), I(31, { parent_id: 30, due_date: '2026-12-10', closed: true, status_id: 5 }),
    // ein einzelnes Ticket: wie überfällig
    I(40, { due_date: '2026-12-20' }), I(41, { due_date: '2026-12-21' }),
  ]);
  const late = (key) => sums.get(key).late;
  assert.equal(sums.get('i10').overdue, true);
  assert.deepEqual(['i10', 'i11', 'i20', 'i21', 'i22', 'i30', 'i31', 'i40', 'i41'].map(late), [false, false, true, true, false, false, false, true, false]);
  assert.equal(late('p1'), false); // der Ast des Projekts endet im Februar
});

test('Summe einer Gruppe: verspätet, wenn ihr Ende vorbei und eines ihrer offenen Tickets überfällig ist', () => {
  const tree = treeOf(payloadOf([P(1)], [
    I(10, { due_date: '2026-12-01' }), I(11, { due_date: '2026-12-10', closed: true, status_id: 5 }), I(12, { due_date: '2027-02-01' }),
  ]));
  const sum = (...keys) => sumOwn(keys.map((key) => tree.nodes.get(key)), { today: TODAY });
  assert.equal(sum('i10', 'i11').late, true);
  assert.equal(sum('i10', 'i12').late, false);
  assert.equal(sum('i11').late, false);
});
