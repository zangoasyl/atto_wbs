// Fokus in der Adresse: #focus=<Knotenschlüssel>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFocus, focusHash, focusAsked } from '../src/state/location.js';

test('parseFocus liest den Schlüssel eines Tickets oder Projekts', () => {
  assert.equal(parseFocus('#focus=i12'), 'i12');
  assert.equal(parseFocus('#focus=p3'), 'p3');
  assert.equal(parseFocus('focus=i7'), 'i7'); // auch ohne führendes #
  assert.equal(parseFocus('#a=1&focus=i12&b=2'), 'i12');
});

test('parseFocus: alles andere ist kein Fokus', () => {
  for (const hash of ['', '#', '#focus=', '#focus=n1', '#focus=i', '#focus=i12x', '#focus=x12', '#focus=i-1', '#focus=i1.5',
    '#focus=%3Cscript%3E', '#fokus=i12', '#focus=I12', '#focus=i012345678901234567890', null, undefined, 12]) {
    assert.equal(parseFocus(hash), null, String(hash));
  }
});

test('focusHash schreibt, was parseFocus liest; neue Tickets und kein Fokus stehen nicht in der Adresse', () => {
  assert.equal(focusHash('i12'), '#focus=i12');
  assert.equal(focusHash('p3'), '#focus=p3');
  assert.equal(focusHash(null), '');
  assert.equal(focusHash('n1'), '');
  assert.equal(parseFocus(focusHash('i12')), 'i12');
});

test('focusAsked: ob die Adresse überhaupt einen Fokus nennt – auch einen unbrauchbaren', () => {
  assert.equal(focusAsked('#focus=i12'), true);
  assert.equal(focusAsked('#focus=quatsch'), true);
  assert.equal(focusAsked('#focus='), true);
  assert.equal(focusAsked('#a=1&focus=n3'), true);
  for (const hash of ['', '#', '#fokus=i12', '#note-3', null, undefined, 7]) assert.equal(focusAsked(hash), false, String(hash));
});
