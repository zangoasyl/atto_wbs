import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_PAD, FRAME_LABEL_H, frameRects, framePads } from '../src/view/frames.js';

const box = (x, y, w = 100, h = 30, dir = 1) => ({ x, y, w, h, dir });
// a ─ a1, a2 ; b (Blatt)
const BOXES = new Map([
  ['a', box(0, 20)], ['a1', box(150, 0)], ['a2', box(150, 40, 120)], ['b', box(0, 100)],
]);
const KIDS = { a: ['a1', 'a2'] };
const descendantsOf = (key) => {
  const out = [];
  const todo = [...(KIDS[key] ?? [])];
  while (todo.length) {
    const next = todo.shift();
    out.push(next);
    todo.push(...(KIDS[next] ?? []));
  }
  return out;
};
const frame = (key, kind, nodes, extra = {}) => ({ key, kind, nodes, label: '', color: 'blue', ...extra });
const rects = (frames, boxes = BOXES, extra = {}) => frameRects(frames, { boxes, descendantsOf, ...extra });
const TOP = FRAME_PAD + FRAME_LABEL_H / 2; // die Kante liegt eine halbe Beschriftung über dem Rand um den Inhalt

test('Maße sind festgelegt', () => {
  assert.equal(FRAME_PAD, 6);
  assert.equal(FRAME_LABEL_H, 14);
});

test('Rahmen um einen Ast: umschließt den Knoten und alles Gezeichnete darunter', () => {
  const [rect] = rects([frame('f1', 'branch', ['a'], { label: 'Phase 1', color: 'red' })]);
  assert.deepEqual(rect, { key: 'f1', label: 'Phase 1', color: 'red', x: -6, y: -TOP, w: 270 + 12, h: 70 + TOP + 6 });
});

test('Rahmen um eine Auswahl: nur die genannten Knoten, nicht ihre Unterknoten', () => {
  const [rect] = rects([frame('f1', 'nodes', ['a', 'b'])]);
  assert.deepEqual({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }, { x: -6, y: 20 - TOP, w: 112, h: 110 + TOP + 6 });
});

test('zugeklappter Ast: nur der Knoten ist gezeichnet, der Rahmen schrumpft auf ihn', () => {
  const boxes = new Map([['a', box(0, 20)], ['b', box(0, 100)]]);
  const [rect] = rects([frame('f1', 'branch', ['a'])], boxes);
  assert.deepEqual({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }, { x: -6, y: 20 - TOP, w: 112, h: 30 + TOP + 6 });
});

test('was über die Karte hinausragt (Klappknopf), liegt mit im Rahmen – auf der Seite, zu der der Knoten wächst', () => {
  const right = rects([frame('f1', 'nodes', ['b'])], BOXES, { reachOf: () => 24 })[0];
  assert.equal(right.x, -6);
  assert.equal(right.w, 100 + 24 + 12);
  const boxes = new Map([['b', box(-300, 100, 100, 30, -1)]]);
  const left = rects([frame('f1', 'nodes', ['b'])], boxes, { reachOf: () => 24 })[0];
  assert.equal(left.x, -300 - 24 - 6);
  assert.equal(left.w, 100 + 24 + 12);
});

test('ohne gezeichnetes Mitglied gibt es kein Rechteck; ein Ast-Rahmen braucht seinen Knoten', () => {
  assert.deepEqual(rects([frame('f1', 'nodes', ['zz'])]), []);
  const boxes = new Map([['a1', box(150, 0)], ['a2', box(150, 40)]]); // etwa im Fokus auf einen Unterknoten
  assert.deepEqual(rects([frame('f1', 'branch', ['a'])], boxes), []);
  assert.equal(rects([frame('f1', 'nodes', ['a', 'a1'])], boxes).length, 1); // eine Auswahl zeigt, was von ihr zu sehen ist
});

test('verschachtelte Rahmen: der äußere umschließt den inneren samt dessen Beschriftung; größere stehen zuerst', () => {
  const list = rects([frame('in', 'branch', ['a1']), frame('out', 'branch', ['a'])]);
  assert.deepEqual(list.map((rect) => rect.key), ['out', 'in']);
  const [outer, inner] = list;
  assert.deepEqual({ x: inner.x, y: inner.y, w: inner.w, h: inner.h }, { x: 144, y: -TOP, w: 112, h: 30 + TOP + 6 });
  const innerTop = inner.y - FRAME_LABEL_H / 2; // so weit reicht die Beschriftung nach oben
  assert.equal(outer.y, innerTop - TOP);
  assert.equal(outer.x, -6);
  assert.equal(outer.x + outer.w, 270 + 6); // rechts reicht a2 weiter als der innere Rahmen
  assert.ok(outer.y + outer.h >= inner.y + inner.h + FRAME_PAD);
});

test('zwei Rahmen um dieselben Knoten liegen ineinander statt aufeinander', () => {
  const [first, second] = rects([frame('f1', 'nodes', ['b']), frame('f2', 'nodes', ['b'])]);
  assert.notDeepEqual({ x: first.x, y: first.y }, { x: second.x, y: second.y });
  assert.ok(first.w > second.w && first.h > second.h);
});

test('Rahmen nebeneinander bleiben unabhängig', () => {
  const list = rects([frame('f1', 'branch', ['a']), frame('f2', 'nodes', ['b'])]);
  const b = list.find((rect) => rect.key === 'f2');
  assert.deepEqual({ x: b.x, y: b.y, w: b.w, h: b.h }, { x: -6, y: 100 - TOP, w: 112, h: 30 + TOP + 6 });
});

test('framePads: ein Ast-Rahmen braucht Platz über und unter seinem Ast; mehrere Rahmen addieren sich', () => {
  const pads = framePads([frame('f1', 'branch', ['a']), frame('f2', 'branch', ['a']), frame('f3', 'branch', ['b'])], { parentOf: () => 'r', childrenOf: () => ['a', 'b'] });
  assert.deepEqual(pads.get('b'), { top: FRAME_LABEL_H + FRAME_PAD, bottom: FRAME_PAD });
  assert.deepEqual(pads.get('a'), { top: 2 * (FRAME_LABEL_H + FRAME_PAD), bottom: 2 * FRAME_PAD });
  assert.equal(pads.get('a1'), undefined);
});

test('framePads: ein Rahmen um eine Auswahl braucht Platz über dem ersten und unter dem letzten Geschwister', () => {
  const parentOf = (key) => ({ a: 'r', b: 'r', c: 'r', a1: 'a', a2: 'a' }[key] ?? null);
  const childrenOf = (key) => ({ r: ['a', 'b', 'c'], a: ['a1', 'a2'] }[key] ?? []);
  const pads = framePads([frame('f1', 'nodes', ['c', 'a', 'a2'])], { parentOf, childrenOf });
  assert.deepEqual(pads.get('a'), { top: FRAME_LABEL_H + FRAME_PAD, bottom: 0 });
  assert.deepEqual(pads.get('c'), { top: 0, bottom: FRAME_PAD });
  assert.deepEqual(pads.get('a2'), { top: FRAME_LABEL_H + FRAME_PAD, bottom: FRAME_PAD }); // allein unter seinem Elternknoten
  assert.equal(pads.get('b'), undefined);
  // Mitglieder, die gerade nicht gezeichnet sind, zählen nicht.
  const hidden = framePads([frame('f1', 'nodes', ['a', 'zz'])], { parentOf, childrenOf });
  assert.deepEqual([...hidden.keys()], ['a']);
});

test('frameLabel: die Beschriftung wird auf die Breite des Rahmens gekürzt; ohne Beschriftung bleibt ein Griff', async () => {
  const { frameLabel } = await import('../src/view/frames.js');
  const measure = (text) => [...text].length * 6;
  assert.deepEqual(frameLabel({ label: 'Phase 1', w: 300 }, measure), { text: 'Phase 1', labelW: 7 * 6 + 12 });
  const short = frameLabel({ label: 'Eine sehr lange Beschriftung für einen schmalen Rahmen', w: 112 }, measure);
  assert.ok(short.text.endsWith('…'));
  assert.ok(short.labelW <= 112 - 20);
  const none = frameLabel({ label: '', w: 300 }, measure);
  assert.equal(none.text, '');
  assert.ok(none.labelW >= 16);
});
