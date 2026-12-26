// Wie Knoten und Projekte heißen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectName, titleOf } from '../src/model/names.js';
import { I, P, payloadOf, treeOf } from './fixtures.js';

test('titleOf: ein Projekt heißt wie sein Name, ein Ticket trägt Nummer und Betreff', () => {
  const tree = treeOf(payloadOf([P(1)], [I(10, { subject: 'Konzept' })]));
  assert.equal(titleOf(tree.nodes.get('p1')), tree.nodes.get('p1').data.name);
  assert.equal(titleOf(tree.nodes.get('i10')), '#10 Konzept');
});

test('titleOf: ein neues Ticket hat noch keine Nummer; ohne Betreff bleibt die Nummer mit ihrem Leerzeichen', () => {
  assert.equal(titleOf({ kind: 'issue', data: { id: null, subject: 'Neu' } }), 'Neu');
  assert.equal(titleOf({ kind: 'issue', data: { subject: 'Neu' } }), 'Neu');
  assert.equal(titleOf({ kind: 'issue', data: { id: 7, subject: '' } }), '#7 ');
  assert.equal(titleOf({ kind: 'issue', data: { id: null } }), '');
});

test('projectName: der Name aus den Kartendaten – leer, wenn es das Projekt dort nicht gibt', () => {
  const payload = payloadOf([P(1), P(2, 1)], []);
  assert.equal(projectName(payload, 2), payload.projects.find((project) => project.id === 2).name);
  assert.equal(projectName(payload, 99), '');
  assert.equal(projectName(payload, null), '');
});
