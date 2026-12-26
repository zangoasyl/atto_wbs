// Filter und Suche: welche Tickets passen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_FILTER, isActive, activeCount, matches, normalizeFilter, searchHits, nextKeep } from '../src/model/filter.js';
import { buildView } from '../src/model/viewtree.js';
import { visibleChildren, buildTree } from '../src/model/tree.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

const F = (extra) => ({ ...EMPTY_FILTER, ...extra });
const tree = treeOf(payloadOf([P(1)], [
  I(10, { subject: 'Konzept schreiben', assigned_to_id: 7, tracker_id: 1, priority_id: 4, fixed_version_id: 3 }),
  I(11, { parent_id: 10, subject: 'Entwurf', assigned_to_id: 8, tracker_id: 2, priority_id: 5, closed: true, status_id: 5 }),
  I(12, { parent_id: 10, subject: 'konzept prüfen', assigned_to_id: null, tracker_id: 1, priority_id: 4, fixed_version_id: null }),
  I(120, { subject: 'Abnahme' }),
]));
const N = (key) => tree.nodes.get(key);
const ctx = { userId: 7, warningsOf: (key) => (key === 'i12' ? ['unassigned'] : []), queryIds: null };
const hits = (filter, context = ctx) => ['i10', 'i11', 'i12', 'i120'].filter((key) => matches(N(key), F(filter), context));

test('Der leere Filter ist nicht aktiv; jedes gesetzte Kriterium zählt', () => {
  assert.equal(isActive(EMPTY_FILTER), false);
  assert.equal(isActive(F({ mode: 'only' })), false);
  assert.equal(isActive(F({ problems: true })), true);
  assert.equal(activeCount(F({ status: 'open', assignee: 'me', query: 4 })), 3);
  assert.equal(activeCount(EMPTY_FILTER), 0);
});

test('Status offen/erledigt', () => {
  assert.deepEqual(hits({ status: 'open' }), ['i10', 'i12', 'i120']);
  assert.deepEqual(hits({ status: 'closed' }), ['i11']);
});

test('Zuständige: eine Person, „ich“, „ohne“', () => {
  assert.deepEqual(hits({ assignee: 8 }), ['i11']);
  assert.deepEqual(hits({ assignee: 'me' }), ['i10']);
  assert.deepEqual(hits({ assignee: 'none' }), ['i12', 'i120']);
});

test('Tracker, Priorität, Version (auch „ohne“)', () => {
  assert.deepEqual(hits({ tracker: 2 }), ['i11']);
  assert.deepEqual(hits({ priority: 4 }), ['i10', 'i12']);
  assert.deepEqual(hits({ version: 3 }), ['i10']);
  assert.deepEqual(hits({ version: 'none' }), ['i11', 'i12', 'i120']);
});

test('Nur Probleme: Tickets mit mindestens einer Warnung', () => {
  assert.deepEqual(hits({ problems: true }), ['i12']);
  assert.deepEqual(hits({ problems: true }, { userId: 7, queryIds: null }), []);
});

test('Gespeicherte Abfrage: nur geladene Treffer; solange sie lädt, passt nichts; neue Tickets nie', () => {
  assert.deepEqual(hits({ query: 4 }, { ...ctx, queryIds: new Set([11, 120]) }), ['i11', 'i120']);
  assert.deepEqual(hits({ query: 4 }), []);
  const fresh = buildTree(payloadOf([P(1)], [{ key: 'n1', project_id: 1, subject: 'Neu', tracker_id: 1, status_id: 1 }]));
  assert.equal(matches(fresh.nodes.get('n1'), F({ query: 4 }), { ...ctx, queryIds: new Set([1]) }), false);
});

test('Mehrere Kriterien müssen alle passen; Projekte passen nie', () => {
  assert.deepEqual(hits({ status: 'open', tracker: 1, assignee: 'none' }), ['i12', 'i120']);
  assert.deepEqual(hits({ status: 'open', tracker: 1, assignee: 'none', priority: 4 }), ['i12']);
  assert.equal(matches(N('p1'), F({ status: 'open' }), ctx), false);
  assert.equal(matches(N('i10'), EMPTY_FILTER, ctx), true);
});

test('normalizeFilter: Unbekanntes und Unbrauchbares fällt weg', () => {
  const payload = {
    users: { 7: { name: 'Ich' }, 8: { name: 'Bea' } }, trackers: { 1: {}, 2: {} }, versions: { 3: {} }, priorities: { 4: {}, 5: {} },
    queries: [{ id: 4, name: 'Offen' }],
  };
  assert.deepEqual(normalizeFilter(undefined, payload), EMPTY_FILTER);
  assert.deepEqual(normalizeFilter('kaputt', payload), EMPTY_FILTER);
  assert.deepEqual(normalizeFilter({ status: 'open', assignee: 8, tracker: 2, version: 3, priority: 5, problems: true, query: 4, mode: 'only' }, payload),
    { status: 'open', assignee: 8, tracker: 2, version: 3, priority: 5, problems: true, query: 4, mode: 'only' });
  assert.deepEqual(normalizeFilter({ assignee: 'me', version: 'none' }, payload), F({ assignee: 'me', version: 'none' }));
  assert.deepEqual(normalizeFilter({ status: 'weg', assignee: 99, tracker: '2', version: 9, priority: null, problems: 'ja', query: 5, mode: 'x', fremd: 1 }, payload), EMPTY_FILTER);
  assert.deepEqual(normalizeFilter({ query: 4 }, { ...payload, queries: undefined }), EMPTY_FILTER);
});

const view = buildView({ tree, childrenOf: (key) => visibleChildren(tree, key, { showClosed: true }) });

test('Suche im Betreff: ohne Groß- und Kleinschreibung, in Lesereihenfolge', () => {
  assert.deepEqual(searchHits(view, 'konzept'), ['i10', 'i12']);
  assert.deepEqual(searchHits(view, '  ENTW '), ['i11']);
  assert.deepEqual(searchHits(view, 'gibtsnicht'), []);
});

test('Suche: leerer Text findet nichts', () => {
  assert.deepEqual(searchHits(view, ''), []);
  assert.deepEqual(searchHits(view, '   '), []);
  assert.deepEqual(searchHits(view, null), []);
});

test('Suche nach der Nummer: mit oder ohne #, die genaue Nummer zuerst, dann die damit beginnenden', () => {
  assert.deepEqual(searchHits(view, '#12'), ['i12', 'i120']);
  assert.deepEqual(searchHits(view, '12'), ['i12', 'i120']);
  assert.deepEqual(searchHits(view, '120'), ['i120']);
  assert.deepEqual(searchHits(view, '#1'), ['i10', 'i11', 'i12', 'i120']);
  assert.deepEqual(searchHits(view, '#'), []);
});

test('Suche: Ziffern im Betreff zählen auch; Projekte werden nicht gefunden', () => {
  const other = treeOf(payloadOf([P(1)], [I(5, { subject: 'Release 12' }), I(12, { subject: 'P1 vorbereiten' })]));
  const otherView = buildView({ tree: other, childrenOf: (key) => visibleChildren(other, key, { showClosed: true }) });
  assert.deepEqual(searchHits(otherView, '12'), ['i12', 'i5']);
  assert.deepEqual(searchHits(otherView, 'P1'), ['i12']);
});

test('Suche findet neue Tickets über den Betreff und nur, was zur Sicht gehört', () => {
  const fresh = buildTree(payloadOf([P(1)], [I(10, { subject: 'Alt' }), { key: 'n1', parent_key: 'i10', project_id: 1, subject: 'Neu angelegt', tracker_id: 1, status_id: 1 },
    I(11, { subject: 'Neu, aber erledigt', closed: true, status_id: 5 })]));
  const freshView = buildView({ tree: fresh, childrenOf: (key) => visibleChildren(fresh, key, { showClosed: false }) });
  assert.deepEqual(searchHits(freshView, 'neu'), ['n1']);
  assert.deepEqual(searchHits(freshView, '1'), ['i10']);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Zuständige „ich“ trifft wie in Redmine auch, was einer Gruppe der Person zugewiesen ist', () => {
  assert.deepEqual(hits({ assignee: 'me' }, { ...ctx, groupIds: [8, 99] }), ['i10', 'i11']);
  assert.deepEqual(hits({ assignee: 'me' }, { ...ctx, groupIds: [] }), ['i10']);
  // Die Gruppe ausdrücklich gewählt, trifft nur die Gruppe.
  assert.deepEqual(hits({ assignee: 8 }, { ...ctx, groupIds: [8] }), ['i11']);
  // Ohne angemeldete Person trifft „ich“ nichts – auch kein Ticket ohne Zuständige.
  assert.deepEqual(hits({ assignee: 'me' }, { userId: null, groupIds: [] }), []);
});

// --- „Nur Treffer“: was gezeigt bleibt (nextKeep) ---

const wholeOf = (given) => buildView({ tree: given, childrenOf: (key) => visibleChildren(given, key, { showClosed: true }) });

test('nextKeep: ohne aktiven Filter oder ohne „nur Treffer“ bleibt nichts gemerkt', () => {
  const base = wholeOf(tree);
  assert.equal(nextKeep(null, { filter: EMPTY_FILTER, base, nodes: tree.nodes, context: ctx }), null);
  assert.equal(nextKeep(null, { filter: F({ mode: 'only' }), base, nodes: tree.nodes, context: ctx }), null); // kein Kriterium
  assert.equal(nextKeep(null, { filter: F({ status: 'open', mode: 'dim' }), base, nodes: tree.nodes, context: ctx }), null);
  // Ein gemerkter Stand verfällt, sobald der Filter nicht mehr „nur Treffer“ zeigt.
  const kept = nextKeep(null, { filter: F({ status: 'open', mode: 'only' }), base, nodes: tree.nodes, context: ctx });
  assert.equal(nextKeep(kept, { filter: F({ status: 'open', mode: 'dim' }), base, nodes: tree.nodes, context: ctx }), null);
});

test('nextKeep: beim Anwenden zählen die Treffer; alle Knoten von jetzt sind bekannt', () => {
  const kept = nextKeep(null, { filter: F({ status: 'closed', mode: 'only' }), base: wholeOf(tree), nodes: tree.nodes, context: ctx });
  assert.deepEqual([...kept.set], ['i11']);
  assert.deepEqual([...kept.known].sort(), [...tree.nodes.keys()].sort());
});

test('nextKeep: danach wird nur erweitert – was nicht mehr passt, bleibt; was neu passt oder neu angelegt ist, kommt dazu', () => {
  const filter = F({ assignee: 7, mode: 'only' });
  const first = nextKeep(null, { filter, base: wholeOf(tree), nodes: tree.nodes, context: ctx });
  assert.deepEqual([...first.set], ['i10']);

  // i10 passt nicht mehr (andere Person), i12 passt jetzt, i900 ist neu angelegt und passt nicht.
  const later = treeOf(payloadOf([P(1)], [
    I(10, { subject: 'Konzept schreiben', assigned_to_id: 8 }),
    I(11, { parent_id: 10, subject: 'Entwurf', assigned_to_id: 8 }),
    I(12, { parent_id: 10, subject: 'konzept prüfen', assigned_to_id: 7 }),
    I(120, { subject: 'Abnahme' }),
    I(900, { subject: 'Neu', assigned_to_id: null }),
  ]));
  const second = nextKeep(first, { filter, base: wholeOf(later), nodes: later.nodes, context: ctx });
  assert.deepEqual([...second.set].sort(), ['i10', 'i12', 'i900']);
  assert.ok(second.known.has('i900'));
  // Der Stand von vorher ist unberührt: Die Funktion ändert nichts, was man ihr gibt.
  assert.deepEqual([...first.set], ['i10']);
  assert.equal(first.known.has('i900'), false);

  // Beim nächsten Mal ist i900 bekannt und zählt wie jedes andere: Es bleibt, kommt aber nicht ein zweites Mal „neu“ dazu.
  const third = nextKeep(second, { filter, base: wholeOf(later), nodes: later.nodes, context: ctx });
  assert.deepEqual([...third.set].sort(), ['i10', 'i12', 'i900']);
});

test('nextKeep: neue Knoten, die keine Tickets sind (ein neues Unterprojekt), kommen nicht als Treffer dazu', () => {
  const filter = F({ status: 'closed', mode: 'only' });
  const first = nextKeep(null, { filter, base: wholeOf(tree), nodes: tree.nodes, context: ctx });
  const later = treeOf(payloadOf([P(1), P(2, { parent_id: 1 })], [I(11, { closed: true, status_id: 5 }), I(20, { project_id: 2 })]));
  const second = nextKeep(first, { filter, base: wholeOf(later), nodes: later.nodes, context: ctx });
  assert.equal(second.set.has('p2'), false);
  assert.equal(second.set.has('i20'), true); // ein neues Ticket bleibt stehen, bis der Filter neu angewendet wird
  assert.equal(second.known.has('p2'), true);
});
