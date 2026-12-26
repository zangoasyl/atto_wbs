import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory } from '../src/state/history.js';

test('Anfangsstand: nichts rückgängig zu machen', () => {
  const history = createHistory('a');
  assert.equal(history.current, 'a');
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.undo(), 'a');
  assert.equal(history.redo(), 'a');
});

test('Rückgängig und Wiederholen wandern durch die Stände', () => {
  const history = createHistory('a');
  history.push('b');
  history.push('c');
  assert.equal(history.current, 'c');
  assert.equal(history.undo(), 'b');
  assert.equal(history.undo(), 'a');
  assert.equal(history.canUndo(), false);
  assert.equal(history.redo(), 'b');
  assert.equal(history.current, 'b');
  assert.equal(history.canRedo(), true);
});

test('ein neuer Stand nach Rückgängig verwirft den Wiederholen-Zweig', () => {
  const history = createHistory('a');
  history.push('b');
  history.undo();
  history.push('c');
  assert.equal(history.canRedo(), false);
  assert.equal(history.undo(), 'a');
  assert.equal(history.redo(), 'c');
});

test('derselbe Stand wird nicht doppelt abgelegt', () => {
  const history = createHistory('a');
  history.push('a');
  assert.equal(history.canUndo(), false);
});

test('höchstens 200 Schritte', () => {
  const history = createHistory(0);
  for (let i = 1; i <= 250; i++) history.push(i);
  let steps = 0;
  while (history.canUndo()) { history.undo(); steps++; }
  assert.equal(steps, 200);
  assert.equal(history.current, 50);
});

test('reset setzt einen neuen Anfang ohne Verlauf', () => {
  const history = createHistory('a');
  history.push('b');
  history.reset('x');
  assert.equal(history.current, 'x');
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
});

test('replace tauscht den aktuellen Stand, der Verlauf bleibt', () => {
  const history = createHistory('a');
  history.push('b');
  history.replace('b2');
  assert.equal(history.current, 'b2');
  assert.equal(history.undo(), 'a');
});
