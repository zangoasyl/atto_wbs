// Summen eines Asts als Text: Zeilen für Tooltip und Seitenleiste, Kurzform für den Knoten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryLines, shortSummary, shortParts, formatDay, warningLines, tipModel } from '../src/view/summary.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';
import { emptyOverlay } from '../src/model/overlay.js';

const TEXTS = {
  'sum.estimated': 'Geschätzt', 'sum.spent': 'Gebucht', 'sum.done': 'Fortschritt', 'sum.period': 'Zeitraum', 'sum.tickets': 'Tickets',
  'sum.open_of': '%{open} von %{total} offen', 'sum.from': 'ab %{date}', 'sum.until': 'bis %{date}', 'sum.range': '%{from} – %{to}',
};
const t = (key, vars = {}) => (TEXTS[key] ?? key).replace(/%\{(\w+)\}/g, (match, name) => String(vars[name]));
const opts = { t, locale: 'de' };
const R = (extra = {}) => ({
  estimated: 24, spent: 10, done: 40, start: '2026-12-01', due: '2027-01-15', open: 3, total: 5, overdue: false, overbooked: false, own: false, ...extra,
});

test('Zeilen: Schätzung, Gebucht, Fortschritt, Zeitraum, Tickets', () => {
  assert.deepEqual(summaryLines(R(), opts), [
    { label: 'Geschätzt', value: '24 h', flag: null },
    { label: 'Gebucht', value: '10 h', flag: null },
    { label: 'Fortschritt', value: '40 %', flag: null },
    { label: 'Zeitraum', value: '01.12.2026 – 15.01.2027', flag: null },
    { label: 'Tickets', value: '3 von 5 offen', flag: null },
  ]);
});

test('Gebuchte Zeit fehlt ganz, wenn sie nicht sichtbar ist; überbucht ist markiert', () => {
  assert.deepEqual(summaryLines(R({ spent: null }), opts).map((line) => line.label), ['Geschätzt', 'Fortschritt', 'Zeitraum', 'Tickets']);
  const spent = summaryLines(R({ spent: 30, overbooked: true }), opts).find((line) => line.label === 'Gebucht');
  assert.deepEqual(spent, { label: 'Gebucht', value: '30 h', flag: 'overbooked' });
});

test('Zeitraum: nur Beginn, nur Fälligkeit, keines; überfällig ist markiert', () => {
  const period = (extra) => summaryLines(R(extra), opts).find((line) => line.label === 'Zeitraum');
  assert.equal(period({ due: null }).value, 'ab 01.12.2026');
  assert.equal(period({ start: null }).value, 'bis 15.01.2027');
  assert.equal(period({ start: null, due: null }), undefined);
  assert.equal(period({ late: true }).flag, 'overdue');
  // Das Ticket selbst ist überfällig, das gezeigte Ende des Asts liegt aber in der Zukunft: nicht rot.
  assert.equal(period({ overdue: true, late: false }).flag, null);
});

test('Ohne Schätzung und ohne Fortschritt entfallen die Zeilen', () => {
  const labels = summaryLines(R({ estimated: 0, spent: 0, done: null, start: null, due: null, open: 0, total: 0 }), opts).map((line) => line.label);
  assert.deepEqual(labels, ['Gebucht', 'Tickets']);
});

test('Englisch: Zahlen und Daten in der Sprache der Person', () => {
  const lines = summaryLines(R({ estimated: 1.5 }), { t, locale: 'en' });
  assert.equal(lines[0].value, '1.5 h');
  assert.equal(lines[3].value, 'Dec 1, 2026 – Jan 15, 2027');
});

test('Kurzform am Knoten: gebucht / geschätzt und Fortschritt', () => {
  assert.equal(shortSummary(R(), opts), 'Σ 10 / 24 h · 40 %');
  assert.equal(shortSummary(R({ spent: null }), opts), 'Σ 24 h · 40 %');
  assert.equal(shortSummary(R({ estimated: 0, spent: 2.5 }), opts), 'Σ 2,5 / – h · 40 %');
  assert.equal(shortSummary(R({ estimated: 0, spent: 0 }), opts), 'Σ 40 %');
  assert.equal(shortSummary(R({ estimated: 0, spent: null, done: null }), opts), '');
  assert.equal(shortSummary(R({ estimated: 8, spent: 0, done: 0 }), opts), 'Σ 0 / 8 h · 0 %');
});

test('formatDay: Datum ohne Zeitzonen-Verschiebung; Unsinn bleibt, wie er ist', () => {
  assert.equal(formatDay('2026-12-31', 'de'), '31.12.2026');
  assert.equal(formatDay('2026-01-01', 'de'), '01.01.2026');
  assert.equal(formatDay('kaputt', 'de'), 'kaputt');
  assert.equal(formatDay(null, 'de'), '');
  assert.equal(formatDay('2026-12-31', 'xx-unsinn').length > 0, true);
});

// --- Etappe 5, Anzeige ---

test('Ein einzelnes Ticket nennt keine Ticketzahl', () => {
  const lines = summaryLines(R({ own: true, open: 1, total: 1 }), opts);
  assert.equal(lines.some((line) => line.label === 'Tickets'), false);
  assert.equal(lines[0].value, '24 h');
});

test('Kurzform in Teilen: überbuchte Zeit ist markiert', () => {
  assert.deepEqual(shortParts(R(), opts), [{ text: '10 / 24 h', flag: null }, { text: '40 %', flag: null }]);
  assert.deepEqual(shortParts(R({ spent: 30, overbooked: true }), opts)[0], { text: '30 / 24 h', flag: 'overbooked' });
  assert.deepEqual(shortParts(R({ estimated: 0, spent: null, done: null }), opts), []);
});

const WARN_TEXTS = {
  ...TEXTS, 'sum.group_title': 'Summen der Gruppe', 'warn.overdue': 'Überfällig seit %{date}', 'warn.blocked': 'Blockiert durch %{ids}', 'warn.unassigned': 'Niemandem zugewiesen',
  'warn.unestimated': 'Ohne Schätzung', 'warn.stale': 'Seit %{days} Tagen unverändert', 'sum.title': 'Summen des Asts',
};
const wt = (key, vars = {}) => (WARN_TEXTS[key] ?? (key.startsWith('ext_parent.') ? `${key}:%{id}` : key)).replace(/%\{(\w+)\}/g, (match, name) => String(vars[name]));

function warnTree() {
  const payload = payloadOf([P(1)], [
    I(10, { due_date: '2026-12-01', updated_on: '2026-10-01T08:00:00Z', blocked_by: [11, 12, 99] }),
    I(11, {}),
    I(12, { status_id: 5, closed: true }),
  ]);
  return treeOf(payload, emptyOverlay());
}

test('Warnungen im Klartext: Datum, Nummern der noch offenen Blockierer, Tage', () => {
  const tree = warnTree();
  const ctx = { t: wt, locale: 'de', today: '2026-12-21', tree };
  assert.deepEqual(warningLines(tree.nodes.get('i10'), ['overdue', 'blocked', 'unassigned', 'unestimated', 'stale'], ctx), [
    'Überfällig seit 01.12.2026',
    'Blockiert durch #11, #99', // #12 ist erledigt; #99 liegt außerhalb der Karte
    'Niemandem zugewiesen',
    'Ohne Schätzung',
    'Seit 81 Tagen unverändert',
  ]);
  assert.deepEqual(warningLines(tree.nodes.get('i10'), [], ctx), []);
});

test('Tooltip: Titel, Zeilen und Warnungen; ein Ast trägt die Überschrift „Summen des Asts“', () => {
  const tree = warnTree();
  const ctx = { t: wt, locale: 'de', today: '2026-12-21', tree };
  const leaf = tipModel(tree.nodes.get('i10'), { rollup: R({ own: true }), warnings: ['unassigned'], ...ctx });
  assert.equal(leaf.title, '#10 T10');
  assert.equal(leaf.caption, null);
  assert.deepEqual(leaf.warnings, ['Niemandem zugewiesen']);
  assert.equal(leaf.lines[0].label, 'Geschätzt');
  const branch = tipModel(tree.nodes.get('p1'), { rollup: R(), warnings: [], ...ctx });
  assert.equal(branch.title, 'P1');
  assert.equal(branch.caption, 'Summen des Asts');
  assert.equal(branch.lines.at(-1).value, '3 von 5 offen');
  // Ohne Summen (leeres Projekt) bleibt nur der Titel.
  assert.deepEqual(tipModel(tree.nodes.get('p1'), { rollup: null, warnings: [], ...ctx }).lines, []);
  // Wo das Oberticket ist, wenn es nicht in der Karte steht.
  assert.equal(leaf.note, null);
  const note = (extra) => tipModel({ ...tree.nodes.get('i10'), ...extra }, { rollup: null, warnings: [], ...ctx }).note;
  assert.equal(note({ extParent: 99 }), 'ext_parent.outside:99');
  assert.equal(note({ extParent: 99, extOmitted: 'closed' }), 'ext_parent.omitted_closed:99');
  assert.equal(note({ extParent: 99, extOmitted: 'cut' }), 'ext_parent.omitted_cut:99');
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Tooltip einer Gruppe: ihr Name und die Summen ihrer Tickets unter „Summen der Gruppe“', () => {
  const tree = warnTree();
  const ctx = { t: wt, locale: 'de', today: '2026-12-21', tree };
  const group = { key: 'g:status_id:1', kind: 'group', id: null, parent: 'p1', children: ['i10'], data: { field: 'status_id', value: 1, name: 'Neu', count: 1 } };
  const tip = tipModel(group, { rollup: R(), warnings: [], ...ctx });
  assert.equal(tip.title, 'Neu');
  assert.equal(tip.caption, 'Summen der Gruppe');
  assert.equal(tip.lines.at(-1).value, '3 von 5 offen');
  assert.deepEqual(tip.warnings, []);
  assert.equal(tip.note, null);
  // Eine Gruppe aus einem Ticket nennt ihre Summen trotzdem beim Namen.
  assert.equal(tipModel(group, { rollup: R({ own: true, total: 1, open: 1 }), warnings: [], ...ctx }).caption, 'Summen der Gruppe');
});

test('„Seit n Tagen unverändert“ zählt in der Zeitzone der Person', () => {
  const tree = treeOf(payloadOf([P(1)], [I(10, { updated_on: '2026-11-20T23:30:00Z' })]), emptyOverlay());
  const ctx = { t: wt, locale: 'de', today: '2026-12-21', tree };
  assert.deepEqual(warningLines(tree.nodes.get('i10'), ['stale'], ctx), ['Seit 31 Tagen unverändert']);
  const berlin = (iso) => (iso === '2026-11-20T23:30:00Z' ? '2026-11-21' : null);
  assert.deepEqual(warningLines(tree.nodes.get('i10'), ['stale'], { ...ctx, dayOf: berlin }), ['Seit 30 Tagen unverändert']);
  assert.deepEqual(tipModel(tree.nodes.get('i10'), { rollup: null, warnings: ['stale'], ...ctx, dayOf: berlin }).warnings, ['Seit 30 Tagen unverändert']);
});
