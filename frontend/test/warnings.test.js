// Warnregeln: überfällig, blockiert, ohne Zuständige, ohne Schätzung, lange unverändert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WARNING_RULES, warningsOf, warningSummary, warningsBelow, zoneDay, idleDays } from '../src/model/warnings.js';
import { buildView } from '../src/model/viewtree.js';
import { emptyOverlay, deleteNode } from '../src/model/overlay.js';
import { buildTree } from '../src/model/tree.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

const TODAY = '2026-12-21';
const ALL = { overdue: true, blocked: true, unassigned: true, unestimated: true, stale: true };
// Ein Ticket, an dem nichts auszusetzen ist.
const OK = (id, extra = {}) => I(id, { assigned_to_id: 7, estimated_hours: 2, updated_on: '2026-12-20T09:00:00Z', ...extra });
const ctxOf = (tree, extra = {}) => ({ tree, rules: ALL, staleDays: 30, today: TODAY, ...extra });
function one(issue, others = [], extra = {}) {
  const tree = treeOf(payloadOf([P(1)], [issue, ...others]));
  return warningsOf(tree.nodes.get(`i${issue.id}`), ctxOf(tree, extra));
}

test('Die Regeln in der Reihenfolge ihrer Anzeige', () => {
  assert.deepEqual(WARNING_RULES, ['overdue', 'blocked', 'unassigned', 'unestimated', 'stale']);
});

test('Ein Ticket ohne Mängel hat keine Warnung', () => {
  assert.deepEqual(one(OK(10, { due_date: '2026-12-21' })), []);
});

test('Überfällig: fällig vor heute – fällig heute noch nicht', () => {
  assert.deepEqual(one(OK(10, { due_date: '2026-12-20' })), ['overdue']);
  assert.deepEqual(one(OK(10, { due_date: '2026-12-21' })), []);
  assert.deepEqual(one(OK(10, { due_date: null })), []);
});

test('Ohne Zuständige', () => {
  assert.deepEqual(one(OK(10, { assigned_to_id: null })), ['unassigned']);
});

test('Ohne Schätzung: nur Tickets ohne Unteraufgaben; 0 Stunden ist eine Schätzung', () => {
  assert.deepEqual(one(OK(10, { estimated_hours: null })), ['unestimated']);
  assert.deepEqual(one(OK(10, { estimated_hours: undefined })), ['unestimated']);
  assert.deepEqual(one(OK(10, { estimated_hours: 0 })), []);
  assert.deepEqual(one(OK(10, { estimated_hours: null }), [OK(11, { parent_id: 10 })]), []);
});

test('Ohne Schätzung: Eine zum Löschen vorgemerkte Unteraufgabe zählt nicht als Unteraufgabe', () => {
  const payload = payloadOf([P(1)], [OK(10, { estimated_hours: null }), OK(11, { parent_id: 10 })]);
  const tree = treeOf(payload, deleteNode(emptyOverlay(), treeOf(payload), 'i11'));
  assert.deepEqual(warningsOf(tree.nodes.get('i10'), ctxOf(tree)), ['unestimated']);
  assert.deepEqual(warningsOf(tree.nodes.get('i11'), ctxOf(tree)), []); // vorgemerkt gelöscht: keine Warnung mehr
});

test('Blockiert: durch ein offenes Ticket der Karte oder eines außerhalb', () => {
  assert.deepEqual(one(OK(10, { blocked_by: [11] }), [OK(11)]), ['blocked']);
  assert.deepEqual(one(OK(10, { blocked_by: [999] })), ['blocked']); // außerhalb der Karte: der Server nennt nur offene
  assert.deepEqual(one(OK(10, { blocked_by: [] })), []);
  assert.deepEqual(one(OK(10)), []);
});

test('Blockiert: nicht mehr, wenn das blockierende Ticket der Karte (ungespeichert) erledigt oder zum Löschen vorgemerkt ist', () => {
  assert.deepEqual(one(OK(10, { blocked_by: [11] }), [OK(11, { closed: true, status_id: 5 })]), []);
  assert.deepEqual(one(OK(10, { blocked_by: [11, 12] }), [OK(11, { closed: true, status_id: 5 }), OK(12)]), ['blocked']);
  const payload = payloadOf([P(1)], [OK(10, { blocked_by: [11] }), OK(11)]);
  const tree = treeOf(payload, deleteNode(emptyOverlay(), treeOf(payload), 'i11'));
  assert.deepEqual(warningsOf(tree.nodes.get('i10'), ctxOf(tree)), []);
});

test('Lange unverändert: älter als die Grenze in vollen Tagen', () => {
  assert.deepEqual(one(OK(10, { updated_on: '2026-11-21T23:59:00Z' })), []);          // 30 Tage
  assert.deepEqual(one(OK(10, { updated_on: '2026-11-20T00:00:00Z' })), ['stale']);   // 31 Tage
  assert.deepEqual(one(OK(10, { updated_on: '2026-12-06T12:00:00Z' }), [], { staleDays: 14 }), ['stale']); // 15 Tage
  assert.deepEqual(one(OK(10, { updated_on: '2026-12-07T12:00:00Z' }), [], { staleDays: 14 }), []);
  assert.deepEqual(one(OK(10, { updated_on: null })), []);
  assert.deepEqual(one(OK(10, { updated_on: 'kaputt' })), []);
});

test('Lange unverändert gilt nicht für neue Tickets und nicht für solche mit ungespeicherten Änderungen', () => {
  const payload = payloadOf([P(1)], [
    OK(10, { updated_on: '2026-01-01T00:00:00Z', state: 'changed', changed: ['subject'] }),
    { key: 'n1', project_id: 1, subject: 'Neu', tracker_id: 1, status_id: 1, assigned_to_id: 7, estimated_hours: 1, state: 'new' },
  ]);
  const tree = buildTree(payload);
  assert.deepEqual(warningsOf(tree.nodes.get('i10'), ctxOf(tree)), []);
  assert.deepEqual(warningsOf(tree.nodes.get('n1'), ctxOf(tree)), []);
});

test('Erledigte Tickets und Projekte haben keine Warnungen', () => {
  assert.deepEqual(one(I(10, { closed: true, status_id: 5, due_date: '2020-01-01', updated_on: '2020-01-01T00:00:00Z' })), []);
  const tree = treeOf(payloadOf([P(1)], [OK(10)]));
  assert.deepEqual(warningsOf(tree.nodes.get('p1'), ctxOf(tree)), []);
});

test('Mehrere Warnungen stehen in der Reihenfolge der Regeln; abgeschaltete Regeln melden nie', () => {
  const bad = I(10, { due_date: '2026-01-01', blocked_by: [999], updated_on: '2026-01-01T00:00:00Z' });
  assert.deepEqual(one(bad), ['overdue', 'blocked', 'unassigned', 'unestimated', 'stale']);
  assert.deepEqual(one(bad, [], { rules: { ...ALL, blocked: false, stale: false } }), ['overdue', 'unassigned', 'unestimated']);
  assert.deepEqual(one(bad, [], { rules: {} }), []);
});

test('Zusammenfassung: Warnungen je Knoten und Tickets je Regel', () => {
  const tree = treeOf(payloadOf([P(1), P(2, 1)], [
    OK(10),
    OK(11, { parent_id: 10, assigned_to_id: null }),
    OK(12, { parent_id: 11, assigned_to_id: null, due_date: '2026-12-01' }),
    OK(13, { parent_id: 10 }),
    OK(20, { project_id: 2, due_date: '2026-12-01' }),
    I(21, { project_id: 2, closed: true, status_id: 5, due_date: '2020-01-01' }),
  ]));
  const summary = warningSummary(tree, ctxOf(tree));
  assert.deepEqual(Object.fromEntries(summary.byNode), { i11: ['unassigned'], i12: ['overdue', 'unassigned'], i20: ['overdue'] });
  // Wie viele Tickets mit Warnung unter einem Knoten liegen, zählt warningsBelow für die gezeigte Sicht –
  // hier steht keine zweite Zählung daneben.
  assert.deepEqual(Object.keys(summary).sort(), ['byNode', 'count', 'totals']);
  assert.deepEqual(summary.totals, { overdue: 2, blocked: 0, unassigned: 2, unestimated: 0, stale: 0 });
  assert.equal(summary.count, 3);
});

test('Zusammenfassung: tiefe Bäume ohne Stapelüberlauf', () => {
  const issues = [];
  for (let id = 1; id <= 3000; id += 1) issues.push(OK(id, { parent_id: id > 1 ? id - 1 : null, assigned_to_id: id === 3000 ? null : 7 }));
  const tree = treeOf(payloadOf([P(1)], issues));
  const summary = warningSummary(tree, ctxOf(tree));
  assert.deepEqual([...summary.byNode.keys()], ['i3000']);
  assert.equal(warningsBelow(buildView({ tree, childrenOf: (key) => tree.nodes.get(key).children }), summary.byNode).get('i1'), 1);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Warnungen unter einem Knoten zählen nur, was die Karte zeigt („nur Treffer“, Fokus)', () => {
  const tree = treeOf(payloadOf([P(1), P(2, 1)], [
    OK(10),
    OK(11, { parent_id: 10, assigned_to_id: null }),
    OK(12, { parent_id: 11, assigned_to_id: null, due_date: '2026-12-01' }),
    OK(13, { parent_id: 10, assigned_to_id: null }),
    OK(20, { project_id: 2, due_date: '2026-12-01' }),
  ]));
  const { byNode } = warningSummary(tree, ctxOf(tree));
  const childrenOf = (key) => tree.nodes.get(key).children;

  // Die ganze Karte: wie die Zusammenfassung.
  const all = warningsBelow(buildView({ tree, childrenOf }), byNode);
  assert.deepEqual([all.get('i10'), all.get('i11'), all.get('p2'), all.get('p1')], [3, 1, 1, 4]);

  // „Nur Treffer“ zeigt nur Ticket 13 mit seinen Vorfahren: Was der Filter wegnimmt, zählt nicht.
  const kept = warningsBelow(buildView({ tree, childrenOf, keep: new Set(['i13']) }), byNode);
  assert.equal(kept.get('i10'), 1);
  assert.equal(kept.get('p1'), 1);
  assert.equal(kept.has('p2'), false);

  // Fokus auf einen Ast: gezählt wird ab dessen Wurzel.
  const focus = warningsBelow(buildView({ tree, childrenOf, focusKey: 'i11' }), byNode);
  assert.deepEqual([...focus], [['i11', 1]]);
});

test('„Lange unverändert“ zählt die Tage in der Zeitzone der Person, nicht in UTC', () => {
  // 23:30 UTC am 20.11. ist in Berlin schon der 21.11.: bis zum 21.12. sind es 30 Tage, nicht 31.
  const late = OK(10, { updated_on: '2026-11-20T23:30:00Z' });
  assert.deepEqual(one(late), ['stale']);
  assert.deepEqual(one(late, [], { dayOf: zoneDay({ name: 'Europe/Berlin' }) }), []);
  // Westlich von UTC umgekehrt: 01:00 UTC am 21.11. ist in New York noch der 20.11.
  const early = OK(10, { updated_on: '2026-11-21T01:00:00Z' });
  assert.deepEqual(one(early), []);
  assert.deepEqual(one(early, [], { dayOf: zoneDay({ name: 'America/New_York' }) }), ['stale']);
  const tree = treeOf(payloadOf([P(1)], [late]));
  assert.equal(idleDays(tree.nodes.get('i10'), TODAY), 31);
  assert.equal(idleDays(tree.nodes.get('i10'), TODAY, zoneDay({ name: 'Europe/Berlin' })), 30);
});

test('Der Tag eines Zeitpunkts in einer Zeitzone: nach Namen (mit Sommerzeit), sonst nach Abstand, sonst UTC', () => {
  assert.equal(zoneDay({ name: 'Europe/Berlin' })('2026-11-20T23:30:00Z'), '2026-11-21');
  assert.equal(zoneDay({ name: 'Europe/Berlin' })('2026-06-30T22:30:00Z'), '2026-07-01'); // Sommerzeit: UTC+2
  assert.equal(zoneDay({ name: 'Europe/Berlin' })('2026-06-30T21:30:00Z'), '2026-06-30');
  assert.equal(zoneDay({ name: null, utc_offset: 3600 })('2026-11-20T23:30:00Z'), '2026-11-21');
  assert.equal(zoneDay({ name: 'Nirgendwo/Nichts', utc_offset: -18000 })('2026-11-21T01:00:00Z'), '2026-11-20');
  assert.equal(zoneDay(null)('2026-11-20T23:30:00Z'), '2026-11-20');
  assert.equal(zoneDay({ name: 'Europe/Berlin' })('kein Datum'), null);
  assert.equal(zoneDay({ name: 'Europe/Berlin' })(null), null);
});
