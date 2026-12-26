// Der Zustand, wie ihn die Module unter app/ sehen: lebende Zugriffe statt Kopien.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLive } from '../src/app/live.js';

function setup() {
  const vars = { controller: null, menu: null, renders: 0 };
  const live = createLive({
    controller: [() => vars.controller],
    menu: [() => vars.menu, (value) => { vars.menu = value; }],
    renders: [() => vars.renders, (value) => { vars.renders = value; }],
  });
  return { vars, live };
}

test('Lesen trifft die Variable, wie sie jetzt ist – nicht, wie sie beim Verdrahten war', () => {
  const { vars, live } = setup();
  const state = live(['controller', 'renders']);
  assert.equal(state.controller, null);
  vars.controller = { busy: false };
  vars.renders = 3;
  assert.equal(state.controller, vars.controller);
  assert.equal(state.renders, 3);
});

test('Schreiben trifft die Variable selbst; ein zweites Modul sieht es sofort', () => {
  const { vars, live } = setup();
  const writer = live(['controller'], ['menu', 'renders']);
  const reader = live(['menu', 'renders']);
  const opened = { close() {} };
  writer.menu = opened;
  writer.renders += 1;
  assert.equal(vars.menu, opened);
  assert.equal(reader.menu, opened);
  assert.equal(reader.renders, 1);
});

test('Was ein Modul nur lesen darf, kann es nicht schreiben', () => {
  const { vars, live } = setup();
  const state = live(['menu']);
  assert.throws(() => { state.menu = {}; }, TypeError);
  assert.equal(vars.menu, null);
});

test('Was einem Modul nicht gereicht wurde, liefert einen Fehler statt undefined', () => {
  const { live } = setup();
  const state = live(['controller'], ['menu']);
  assert.throws(() => state.renders, /renders.*nicht gereicht/);
  assert.throws(() => { state.renders = 1; }, /renders.*nicht gereicht/);
  assert.deepEqual(Object.keys(state), ['controller', 'menu']);
});

test('Beim Verdrahten fällt auf, was es nicht gibt oder was sich nicht schreiben lässt', () => {
  const { live } = setup();
  assert.throws(() => live(['kontroller']), /kontroller.*gibt es nicht/);
  assert.throws(() => live(['toString']), /toString.*gibt es nicht/);
  assert.throws(() => live([], ['controller']), /controller.*nicht schreiben/);
});
