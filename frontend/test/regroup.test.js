// Umgruppieren: dieselben Tickets statt nach Hierarchie nach einem Feld geordnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GROUP_MODES, groupView, isGroupKey, gridRows } from '../src/model/regroup.js';
import { sumOwn } from '../src/model/rollup.js';
import { createController } from '../src/app/controller.js';
import { cardContent } from '../src/view/nodecard.js';
import { colorScale } from '../src/view/coloring.js';
import { loadViewState, saveViewState } from '../src/state/viewstate.js';
import { buildView } from '../src/model/viewtree.js';
import { visibleChildren } from '../src/model/tree.js';
import { emptyOverlay, setField } from '../src/model/overlay.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

const t = (key) => (key === 'legend_none' ? 'ohne' : key);

// Projekt 1 mit Unterprojekt 2; Hierarchie: 10 ─ 11 ─ 12, 20 (Projekt 2), 30.
function payload() {
  const data = payloadOf([P(1), P(2, 1)], [
    I(10, { status_id: 2, assigned_to_id: 8, fixed_version_id: 3, priority_id: 5, tracker_id: 2, estimated_hours: 10, spent_hours: 1, done_ratio: 0 }),
    I(11, { parent_id: 10, status_id: 1, assigned_to_id: 7, priority_id: 4, estimated_hours: 4, spent_hours: 3, done_ratio: 50, start_date: '2026-12-01', due_date: '2026-12-10' }),
    I(12, { parent_id: 11, status_id: 1, priority_id: 4, estimated_hours: 6, spent_hours: 0, done_ratio: 0, due_date: '2026-12-24' }),
    I(20, { project_id: 2, status_id: 2, assigned_to_id: 7, fixed_version_id: 3, priority_id: 4 }),
    I(30, { status_id: 5, closed: true, priority_id: 6, tracker_id: 2 }),
  ]);
  data.statuses = {
    1: { name: 'Neu', closed: false, position: 1 }, 2: { name: 'In Arbeit', closed: false, position: 2 },
    4: { name: 'Feedback', closed: false, position: 3 }, 5: { name: 'Erledigt', closed: true, position: 4 },
  };
  data.users = { 7: { name: 'Zoe' }, 8: { name: 'Alf' } };
  data.versions = { 3: { name: 'V1' }, 4: { name: 'V2' } };
  data.trackers = { 1: { name: 'Fehler' }, 2: { name: 'Feature' } };
  data.priorities = { 4: { name: 'Normal', position: 2 }, 5: { name: 'Hoch', position: 3 }, 6: { name: 'Niedrig', position: 1 } };
  return data;
}

const issuesOf = (tree) => [...tree.nodes.values()].filter((node) => node.kind === 'issue').map((node) => node.key);
const grouped = (field, data = payload(), options = {}) => {
  const tree = options.tree ?? treeOf(data);
  return { tree, view: groupView({ tree, issues: options.issues ?? issuesOf(tree), field, payload: data, t, rootKey: options.rootKey ?? tree.rootKey }) };
};
const groupsOf = (view) => view.kidsOf(view.rootKey).map((key) => {
  const { data } = view.node(key);
  return [key, data.name, data.count, view.kidsOf(key)];
});

test('GROUP_MODES nennt die Felder, nach denen sich umgruppieren lässt', () => {
  assert.deepEqual(GROUP_MODES, ['fixed_version_id', 'assigned_to_id', 'status_id', 'tracker_id', 'priority_id']);
});

test('Nach Status: jeder Status der Karte ist eine Gruppe (auch leer), in Reihenfolge der Positionen; Tickets nach Nummer', () => {
  const { tree, view } = grouped('status_id');
  assert.equal(view.rootKey, 'p1');
  assert.deepEqual(groupsOf(view), [
    ['g:status_id:1', 'Neu', 2, ['i11', 'i12']],
    ['g:status_id:2', 'In Arbeit', 2, ['i10', 'i20']],
    ['g:status_id:4', 'Feedback', 0, []],
    ['g:status_id:5', 'Erledigt', 1, ['i30']],
  ]);
  // Die Gruppen sind künstliche Knoten der Sicht, die Tickets die des Baums.
  const group = view.node('g:status_id:1');
  assert.equal(group.kind, 'group');
  assert.deepEqual(group.data, { field: 'status_id', value: 1, name: 'Neu', count: 2 });
  assert.equal(group.parent, 'p1');
  assert.deepEqual(group.children, ['i11', 'i12']);
  assert.equal(view.node('i11'), tree.nodes.get('i11'));
  assert.equal(view.parentOf('i11'), 'g:status_id:1');
  assert.equal(view.parentOf('g:status_id:1'), 'p1');
  assert.equal(view.parentOf('p1'), null);
  // Die Hierarchie spielt keine Rolle: Tickets haben in dieser Sicht keine Kinder, Projekte kommen nicht vor.
  assert.deepEqual(view.kidsOf('i10'), []);
  assert.equal(view.has('p2'), false);
  assert.equal(view.has('g:status_id:4'), true);
  assert.deepEqual(view.keys(), ['p1', 'g:status_id:1', 'i11', 'i12', 'g:status_id:2', 'i10', 'i20', 'g:status_id:4', 'g:status_id:5', 'i30']);
});

test('Nach Priorität und Tracker: alle Werte der Karte, Priorität nach Position', () => {
  assert.deepEqual(groupsOf(grouped('priority_id').view).map(([, name, count]) => [name, count]), [['Niedrig', 1], ['Normal', 3], ['Hoch', 1]]);
  assert.deepEqual(groupsOf(grouped('tracker_id').view).map(([key, name, count]) => [key, name, count]),
    [['g:tracker_id:1', 'Fehler', 3], ['g:tracker_id:2', 'Feature', 2]]);
});

test('Nach Zuständigen und Version: nur Werte, die an einem Ticket stehen, nach Namen; „ohne“ zuletzt', () => {
  assert.deepEqual(groupsOf(grouped('assigned_to_id').view), [
    ['g:assigned_to_id:8', 'Alf', 1, ['i10']],
    ['g:assigned_to_id:7', 'Zoe', 2, ['i11', 'i20']],
    ['g:assigned_to_id:none', 'ohne', 2, ['i12', 'i30']],
  ]);
  const version = groupsOf(grouped('fixed_version_id').view);
  assert.deepEqual(version.map(([key, name, count]) => [key, name, count]), [['g:fixed_version_id:3', 'V1', 2], ['g:fixed_version_id:none', 'ohne', 3]]);
  assert.equal(grouped('fixed_version_id').view.node('g:fixed_version_id:none').data.value, null);
});

test('Was zu keinem Eintrag gehört (neues Ticket ohne Status, unbekannter Wert), steht in „ohne“; neue Tickets stehen zuletzt', () => {
  const data = payload();
  data.issues.push(I(40, { status_id: 99 }));
  const tree = treeOf(data);
  // ein neues, ungespeichertes Ticket: kein Status, keine Nummer
  tree.nodes.set('n1', { key: 'n1', kind: 'issue', id: null, parent: 'p1', children: [], data: { id: null, subject: 'Neu', project_id: 1, status_id: null, tracker_id: 1 }, state: 'new' });
  tree.nodes.set('n2', { key: 'n2', kind: 'issue', id: null, parent: 'p1', children: [], data: { id: null, subject: 'Neu 2', project_id: 1, status_id: null, tracker_id: 1 }, state: 'new' });
  const { view } = grouped('status_id', data, { tree, issues: ['n2', 'n1', ...issuesOf(tree).filter((key) => key.startsWith('i'))] });
  const last = groupsOf(view).at(-1);
  assert.deepEqual(last, ['g:status_id:none', 'ohne', 3, ['i40', 'n1', 'n2']]);
  // Tracker kennt beide neuen: in der Gruppe stehen sie hinter den Nummern.
  const byTracker = groupView({ tree, issues: ['n2', 'i12', 'n1', 'i11'], field: 'tracker_id', payload: data, t, rootKey: 'p1' });
  assert.deepEqual(byTracker.kidsOf('g:tracker_id:1'), ['i11', 'i12', 'n1', 'n2']);
});

test('Gruppiert wird nur, was die Sicht zeigt: Tickets eines Fokus-Asts um dessen Mitte, ausgeblendete fehlen', () => {
  const data = payload();
  const tree = treeOf(data);
  // Fokus auf 10: Die Mitte ist das Ticket selbst, gruppiert werden die Tickets darunter.
  const focus = buildView({ tree, childrenOf: (key) => visibleChildren(tree, key, { showClosed: false }), focusKey: 'i10' });
  const members = focus.keys().filter((key) => key !== focus.rootKey && focus.node(key).kind === 'issue');
  const view = groupView({ tree, issues: members, field: 'assigned_to_id', payload: data, t, rootKey: focus.rootKey });
  assert.equal(view.rootKey, 'i10');
  assert.equal(view.node('i10'), tree.nodes.get('i10'));
  assert.deepEqual(groupsOf(view), [['g:assigned_to_id:7', 'Zoe', 1, ['i11']], ['g:assigned_to_id:none', 'ohne', 1, ['i12']]]);
  assert.equal(view.has('i20'), false);
  // Die Mitte gehört zu keiner Gruppe, auch wenn sie mit in der Liste steht.
  const again = groupView({ tree, issues: ['i10', ...members], field: 'status_id', payload: data, t, rootKey: 'i10' });
  assert.equal(again.kidsOf('g:status_id:2').includes('i10'), false);
  assert.equal(again.parentOf('i10'), null);
  // Unbekannte Schlüssel stören nicht.
  assert.deepEqual(groupView({ tree, issues: ['i999', 'i11'], field: 'status_id', payload: data, t, rootKey: 'p1' }).kidsOf('g:status_id:1'), ['i11']);
});

test('Mit einer ungespeicherten Änderung wechselt das Ticket sofort die Gruppe', () => {
  const data = payload();
  const overlay = setField(emptyOverlay(), data, 'i12', 'status_id', 4);
  const { view } = grouped('status_id', data, { tree: treeOf(data, overlay) });
  assert.deepEqual(view.kidsOf('g:status_id:1'), ['i11']);
  assert.deepEqual(view.kidsOf('g:status_id:4'), ['i12']);
  assert.equal(view.node('g:status_id:4').data.count, 1);
});

test('isGroupKey erkennt die künstlichen Knoten', () => {
  assert.equal(isGroupKey('g:status_id:1'), true);
  assert.equal(isGroupKey('g:assigned_to_id:none'), true);
  for (const key of ['i12', 'p1', 'n3', '', null, undefined, 12]) assert.equal(isGroupKey(key), false, String(key));
});

test('sumOwn: jedes Ticket zählt genau einmal mit seinen eigenen Werten – keine Äste, keine doppelte Zählung', () => {
  const tree = treeOf(payload());
  const nodes = (keys) => keys.map((key) => tree.nodes.get(key));
  // 10 (10 h, 1 h gebucht, 0 %) und 11 (4 h, 3 h, 50 %) – obwohl 11 unter 10 hängt, zählt jedes für sich.
  const sum = sumOwn(nodes(['i10', 'i11']), { today: '2026-12-21' });
  assert.equal(sum.estimated, 14);
  assert.equal(sum.spent, 4);
  assert.equal(sum.done, Math.round((10 * 0 + 4 * 50) / 14));
  assert.equal(sum.total, 2);
  assert.equal(sum.open, 2);
  assert.equal(sum.start, '2026-12-01');
  assert.equal(sum.due, '2026-12-10');
  assert.equal(sum.own, false);
  assert.equal(sum.overbooked, false);
  // Ein einzelnes Ticket: seine eigenen Werte, „own“ – auch wenn es in der Hierarchie Unteraufgaben hat.
  const own = sumOwn(nodes(['i11']), { today: '2026-12-21' });
  assert.deepEqual([own.estimated, own.spent, own.done, own.total, own.own, own.overdue], [4, 3, 50, 1, true, true]);
  // Erledigte zählen 100 %, ungeschätzte mit dem Durchschnitt der geschätzten; nicht sichtbare Buchungen machen die Summe unbekannt.
  const mixed = sumOwn(nodes(['i11', 'i30']), {});
  assert.equal(mixed.done, 75);
  assert.equal(mixed.open, 1);
  tree.nodes.get('i12').data.spent_hours = null;
  assert.equal(sumOwn(nodes(['i11', 'i12']), {}).spent, null);
  // Vorgemerkt Gelöschtes zählt nicht; ohne Tickets gibt es nichts zu melden.
  tree.nodes.get('i11').removed = true;
  assert.equal(sumOwn(nodes(['i10', 'i11']), {}).total, 1);
  const none = sumOwn([], {});
  assert.deepEqual([none.estimated, none.spent, none.done, none.total, none.own], [0, 0, null, 0, false]);
});

test('Die Karte eines Gruppenknotens nennt Name und Anzahl, die Summen der Gruppe und – beim Einfärben nach demselben Feld – deren Farbe', () => {
  const data = payload();
  const { tree, view } = grouped('status_id', data);
  const measure = (text) => String(text).length * 7;
  const group = view.node('g:status_id:1');
  const members = view.kidsOf(group.key).map((key) => tree.nodes.get(key));
  const scale = colorScale('status_id', data);
  const lookups = { statuses: data.statuses, scale, density: 'standard', locale: 'de', rollupOf: (key) => (key === group.key ? sumOwn(members, {}) : null) };
  const card = cardContent(group, lookups, measure);
  assert.equal(card.kind, 'group');
  assert.equal(card.title, 'Neu (2)');
  assert.deepEqual(card.lines.filter((line) => !line.cls.startsWith('wbs-sum')).map((line) => [line.text, line.cls]), [['Neu', 'wbs-name'], ['2', 'wbs-group-count']]);
  assert.equal(card.lines.filter((line) => line.cls.startsWith('wbs-sum')).map((line) => line.text).join(' '), 'Σ 3 / 10 h · 20 %');
  assert.equal(card.progress.value, 20);
  assert.equal(card.tint != null && card.edge != null, true);
  assert.equal(card.barColor, null); // kein Farbstreifen, die Fläche trägt die Farbe
  assert.equal(card.badge, null);
  // Nach einem anderen Feld eingefärbt, bleibt die Gruppe neutral; kompakt entfällt die Summenzeile.
  const other = cardContent(group, { ...lookups, scale: colorScale('priority_id', data), density: 'compact' }, measure);
  assert.equal(other.tint, null);
  assert.equal(other.lines.length, 2);
  assert.ok(other.h < card.h);
});

test('In einer Gruppen-Sicht sperrt die Steuerung alles, was die Hierarchie oder die Anordnung ändert – mit Grund; Felder, Umbenennen und Löschen bleiben', () => {
  const controller = createController({ payload: payload() });
  const GROUPED = { ok: false, reason: 'rules.grouped' };
  assert.equal(controller.grouped, false);
  assert.equal(controller.can.child('i12').ok, true);
  controller.setGrouped(true);
  assert.equal(controller.grouped, true);
  assert.deepEqual(controller.can.child('i12'), GROUPED);
  assert.deepEqual(controller.can.sibling('i12'), GROUPED);
  assert.deepEqual(controller.can.move('i12', 'i10'), GROUPED);
  assert.deepEqual(controller.can.moveMany(['i12'], 'i10'), GROUPED);
  assert.deepEqual(controller.can.detach('i12'), GROUPED);
  assert.deepEqual(controller.can.arrange('i12'), GROUPED);
  assert.deepEqual(controller.can.resetPosition('i12'), GROUPED);
  assert.deepEqual(controller.can.resetLayout(), GROUPED);
  // Die Operationen selbst tun nichts.
  assert.equal(controller.beginCreate('i12'), null);
  assert.equal(controller.move('i12', 'i10'), false);
  assert.equal(controller.place('i12', { pos: [10, 10] }), false);
  assert.equal(controller.insert('i12', 'i10'), false);
  assert.equal(controller.dirty, false);
  // Was bleibt:
  assert.equal(controller.can.rename('i12').ok, true);
  assert.equal(controller.can.remove('i12').ok, true);
  assert.equal(controller.rename('i12', 'Anders'), true);
  assert.equal(controller.tree.nodes.get('i12').data.subject, 'Anders');
  controller.setGrouped(false);
  assert.equal(controller.can.child('i12').ok, true);
  assert.equal(controller.can.move('i12', 'i10').ok, true);
});

test('Die Ansicht merkt sich, wonach gruppiert ist; Unbekanntes fällt auf die Hierarchie zurück', () => {
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.equal(loadViewState(storage, '1:p1').groupBy, null);
  saveViewState(storage, '1:p1', { ...loadViewState(storage, '1:p1'), groupBy: 'assigned_to_id' });
  assert.equal(loadViewState(storage, '1:p1').groupBy, 'assigned_to_id');
  store.set('attoWbs:1:p1', JSON.stringify({ groupBy: 'done_ratio' }));
  assert.equal(loadViewState(storage, '1:p1').groupBy, null);
  store.set('attoWbs:1:p1', JSON.stringify({ groupBy: 7 }));
  assert.equal(loadViewState(storage, '1:p1').groupBy, null);
});

test('gridRows: Kleine Gruppen stehen in einer Spalte, große in einem Block, der breiter als hoch wächst', () => {
  for (const count of [0, 1, 5, 10]) assert.equal(gridRows(count), 10, String(count));
  assert.equal(gridRows(30), 10);  // 3 Spalten
  assert.equal(gridRows(100), 18); // 6 Spalten
  assert.equal(gridRows(500), 39); // 13 Spalten
  for (let count = 0; count < 600; count += 7) assert.ok(gridRows(count) >= gridRows(Math.max(0, count - 7)));
});
