// Der Weg von den Kartendaten zum Filter-Treffer: Wer die Person ist und welchen Gruppen sie angehört, steht
// im Payload (user.id, user.group_ids). Daraus entsteht der Zusammenhang, an dem „mir zugewiesen“ misst – wie
// in Redmine: die Person selbst oder eine ihrer Gruppen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { createFindFilter } from '../src/app/findfilter.js';
import { EMPTY_FILTER, matchContext, matches, nextKeep } from '../src/model/filter.js';
import { buildView } from '../src/model/viewtree.js';
import { I, P, payloadOf } from './fixtures.js';

const payloadFor = (user) => ({
  ...payloadOf([P(1)], [
    I(10, { assigned_to_id: 7 }),  // der Person selbst zugewiesen
    I(11, { assigned_to_id: 40 }), // einer Gruppe
    I(12, { assigned_to_id: 99 }), // einer anderen Gruppe
    I(13, { assigned_to_id: 8 }),  // jemand anderem
    I(14),                         // niemandem
  ]),
  user,
});
const MINE = { ...EMPTY_FILTER, assignee: 'me' };
const controllerFor = (user) => createController({ payload: payloadFor(user), onChange: () => {} });
const hitsIn = (controller, filter, context) => [...controller.tree.nodes.values()]
  .filter((node) => matches(node, filter, context)).map((node) => node.key).sort();

// Kartendaten und Warnungen kommen aus der Steuerung – wie in der Karte.
const mineFor = (user) => {
  const controller = controllerFor(user);
  return hitsIn(controller, MINE, matchContext({ payload: controller.payload, warnings: controller.warnings() }));
};

test('„Mir zugewiesen“ trifft auch das Ticket, das einer Gruppe der Person zugewiesen ist', () => {
  assert.deepEqual(mineFor({ id: 7, name: 'Ich', group_ids: [40, 41] }), ['i10', 'i11']);
  assert.deepEqual(mineFor({ id: 7, name: 'Ich', group_ids: [99] }), ['i10', 'i12']);
});

test('Ohne die Gruppe ist das Ticket der Gruppe kein Treffer', () => {
  assert.deepEqual(mineFor({ id: 7, name: 'Ich', group_ids: [41] }), ['i10']);
  assert.deepEqual(mineFor({ id: 7, name: 'Ich', group_ids: [] }), ['i10']);
  assert.deepEqual(mineFor({ id: 7, name: 'Ich' }), ['i10']); // eine Antwort ohne das Feld
});

test('Ohne angemeldete Person trifft „mir zugewiesen“ nichts – auch kein Ticket ohne Zuständigen', () => {
  assert.deepEqual(mineFor(undefined), []);
  assert.deepEqual(mineFor(null), []);
});

test('matchContext: Person und Gruppen aus dem Payload, Warnungen je Knoten, Treffer der Abfrage durchgereicht', () => {
  const warnings = { byNode: new Map([['i10', ['overdue']]]) };
  const queryIds = new Set([10]);
  const context = matchContext({ payload: { user: { id: 7, group_ids: [40, 41] } }, warnings, queryIds });
  assert.equal(context.userId, 7);
  assert.deepEqual(context.groupIds, [40, 41]);
  assert.deepEqual(context.warningsOf('i10'), ['overdue']);
  assert.deepEqual(context.warningsOf('i11'), []);
  assert.equal(context.queryIds, queryIds);
  assert.equal(matchContext({ payload: {}, warnings }).queryIds, null);
});

test('„Nur Treffer“ zeigt mit der Gruppe auch deren Ticket', () => {
  const controller = controllerFor({ id: 7, name: 'Ich', group_ids: [40] });
  const { tree } = controller;
  const context = matchContext({ payload: controller.payload, warnings: controller.warnings() });
  const base = buildView({ tree, childrenOf: controller.childrenOf });
  const keep = nextKeep(null, { filter: { ...MINE, mode: 'only' }, base, nodes: tree.nodes, context });
  assert.deepEqual([...keep.set].sort(), ['i10', 'i11']);
});

test('Die Karte baut den Zusammenhang aus den Kartendaten der Steuerung (app/findfilter.js)', () => {
  const controller = controllerFor({ id: 7, name: 'Ich', group_ids: [40, 41] });
  const queryIds = new Set([11]);
  const { matchContext: ofMap } = createFindFilter({ state: { controller }, queryHits: { ids: queryIds } });
  const context = ofMap();
  assert.deepEqual(hitsIn(controller, MINE, context), ['i10', 'i11']);
  assert.equal(context.queryIds, queryIds);
});
