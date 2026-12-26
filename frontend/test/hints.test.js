// Der Hinweis über einer Karte, in der nur die Mitte steht.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyHint, closedFilterHint, limitHint, createKeyVerdict, showsClosedForFilter } from '../src/model/hints.js';

const base = { total: 7, shown: 1, canEdit: true, focused: false, rootCollapsed: false, grouped: false, onlyHits: false, queryState: 'idle' };
const hint = (extra = {}) => emptyHint({ ...base, ...extra });

test('Ohne Tickets: der Hinweis nennt den ersten Schritt, wenn die Person anlegen darf', () => {
  assert.equal(hint({ total: 1 }), 'empty_editable');
  assert.equal(hint({ total: 1, canEdit: false }), 'empty');
  assert.equal(hint({ total: 1, onlyHits: true }), 'empty_editable');
});

test('Nur die Mitte ist zu sehen, weil alle Tickets erledigt sind', () => {
  assert.equal(hint(), 'all_closed');
  assert.equal(hint({ grouped: true, rootCollapsed: true }), 'all_closed'); // die Gruppen-Sicht kennt das Zuklappen der Mitte nicht
});

test('Kein Hinweis, solange Tickets zu sehen sind, die Mitte zugeklappt ist oder ein Ast im Fokus steht', () => {
  assert.equal(hint({ shown: 2 }), null);
  assert.equal(hint({ rootCollapsed: true }), null);
  assert.equal(hint({ focused: true }), null);
});

test('Unter „nur Treffer“ ohne Treffer nennt der Hinweis den Filter – nicht die erledigten Tickets', () => {
  assert.equal(hint({ onlyHits: true }), 'filter_empty');
  assert.equal(hint({ onlyHits: true, grouped: true }), 'filter_empty');
  assert.equal(hint({ onlyHits: true, shown: 3 }), null);
});

test('Solange die Abfrage lädt oder scheitert, schweigt der Hinweis – der Filter sagt es selbst', () => {
  for (const queryState of ['loading', 'failed', 'gone']) assert.equal(hint({ onlyHits: true, queryState }), null);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Filter „erledigt“ bei ausgeblendeten Erledigten: Der Hinweis sagt, warum nichts passt', () => {
  const of = (extra) => closedFilterHint({ status: 'closed', showClosed: false, closedLoaded: true, ...extra });
  assert.equal(of(), 'filter.closed_hidden');
  assert.equal(of({ showClosed: true }), null);
  assert.equal(of({ status: 'open' }), null);
  assert.equal(of({ status: null }), null);
  // Über der Ladegrenze sind die Erledigten gar nicht geladen: Einschalten hilft dann nicht.
  assert.equal(of({ closedLoaded: false }), 'filter.closed_unloaded');
  assert.equal(of({ closedLoaded: false, showClosed: true }), 'filter.closed_unloaded');
});

test('Sagt der Filter selbst, warum nichts passt, schweigt der allgemeine Hinweis', () => {
  assert.equal(hint({ onlyHits: true, filterSays: true }), null);
  assert.equal(hint({ onlyHits: true, filterSays: false }), 'filter_empty');
  assert.equal(hint({ total: 1, filterSays: true }), 'empty_editable'); // eine leere Karte bleibt eine leere Karte
});

test('Ladegrenze: abgeschnitten nennt die Zahl, sonst fehlen nur die Erledigten; darunter kein Hinweis', () => {
  assert.equal(limitHint({ issues: [1, 2, 3] }), null);
  assert.deepEqual(limitHint({ issues: [1, 2, 3], closed_excluded: true }), { key: 'closed_excluded', vars: {} });
  assert.deepEqual(limitHint({ issues: [1, 2, 3], closed_excluded: true, truncated: true }), { key: 'truncated', vars: { count: 3 } });
});

// --- Tab und Enter legen an – oder sagen, warum nicht ---

const no = (reason) => ({ ok: false, reason });
const keyVerdict = (extra = {}) => createKeyVerdict({
  sibling: false, selected: true, many: false, grouped: false, busy: false, mayCreate: true, atFocusRoot: false, verdict: { ok: true }, ...extra,
});

test('Tab und Enter ohne Auswahl gehören dem Browser', () => {
  assert.equal(keyVerdict({ selected: false }), null);
  assert.equal(keyVerdict({ selected: false, sibling: true, grouped: true }), null);
});

test('Wer in der Karte nirgends anlegen darf, behält Tab – die Karte hält ihn nicht fest; Enter nennt den Grund', () => {
  assert.equal(keyVerdict({ mayCreate: false, verdict: no('rules.no_add') }), null);
  assert.equal(keyVerdict({ mayCreate: false, grouped: true, verdict: no('rules.grouped') }), null);
  assert.deepEqual(keyVerdict({ sibling: true, mayCreate: false, verdict: no('rules.no_add') }), no('rules.no_add'));
});

test('Mehrere gewählt: Tab und Enter nennen den Grund, statt zu schweigen', () => {
  assert.deepEqual(keyVerdict({ many: true }), no('rules.many_selected'));
  assert.deepEqual(keyVerdict({ many: true, sibling: true }), no('rules.many_selected'));
});

test('Gruppen-Sicht: der Grund – auch auf einem Gruppenknoten, den die Regeln des Baums nicht kennen', () => {
  assert.deepEqual(keyVerdict({ grouped: true, verdict: null }), no('rules.grouped'));
  assert.deepEqual(keyVerdict({ grouped: true, sibling: true, verdict: null }), no('rules.grouped'));
});

test('Während des Speicherns: der Grund, statt Tab aus der Karte wandern zu lassen', () => {
  assert.deepEqual(keyVerdict({ busy: true }), no('rules.busy'));
});

test('Geschwister der Fokus-Wurzel lägen außerhalb des gezeigten Asts; eine Unteraufgabe geht', () => {
  assert.deepEqual(keyVerdict({ sibling: true, atFocusRoot: true }), no('rules.focus_root'));
  assert.deepEqual(keyVerdict({ atFocusRoot: true }), { ok: true });
});

test('Sonst entscheidet die Regel des Knotens', () => {
  assert.deepEqual(keyVerdict(), { ok: true });
  assert.deepEqual(keyVerdict({ verdict: no('rules.no_subtasks') }), no('rules.no_subtasks'));
  assert.deepEqual(keyVerdict({ sibling: true, verdict: no('rules.is_root') }), no('rules.is_root'));
});

// --- Der Filter „erledigt“ schaltet „Erledigte zeigen“ selbst ein ---

test('Filter „erledigt“ neu gewählt: Erledigte werden gezeigt – außer die Karte hat sie nicht geladen', () => {
  const of = (extra = {}) => showsClosedForFilter({ status: 'closed', before: 'open', showClosed: false, closedLoaded: true, ...extra });
  assert.equal(of(), true);
  assert.equal(of({ showClosed: true }), false); // stehen schon da
  assert.equal(of({ before: 'closed' }), false); // nur beim Wechsel auf „erledigt“
  assert.equal(of({ status: 'open' }), false);
  // Über der Ladegrenze gäbe es nichts zu zeigen: Der Schalter bleibt aus, sonst widersprächen sich zwei Hinweise.
  assert.equal(of({ closedLoaded: false }), false);
});
