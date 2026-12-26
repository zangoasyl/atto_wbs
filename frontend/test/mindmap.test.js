import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutMindmap, posFor, freePos, H_GAP, V_GAP, MAX_OFFSET, COLUMN_GAP, BLOCK_PAD } from '../src/layout/mindmap.js';

// Baut die Eingaben aus einer einfachen Beschreibung { key: [kinder] }.
function setup(children, { sizes = {}, entries = {} } = {}) {
  return {
    rootKey: 'r',
    childrenOf: (key) => children[key] || [],
    sizeOf: (key) => sizes[key] || { w: 100, h: 30 },
    entryOf: (key) => entries[key],
  };
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const centerY = (box) => box.y + box.h / 2;

test('Abstände sind festgelegt', () => {
  assert.equal(H_GAP, 48);
  assert.equal(V_GAP, 10);
});

test('nur die Wurzel: mittig um den Ursprung', () => {
  const { boxes, links, bounds } = layoutMindmap(setup({}));
  assert.deepEqual(boxes.get('r'), { x: -50, y: -15, w: 100, h: 30, dir: 0 });
  assert.deepEqual(links, []);
  assert.deepEqual(bounds, { x: -50, y: -15, w: 100, h: 30 });
});

test('ein Kind steht rechts, einen Abstand hinter der Wurzel', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a'] }));
  assert.deepEqual(boxes.get('a'), { x: 50 + 48, y: -15, w: 100, h: 30, dir: 1 });
});

test('zwei Kinder: eines rechts, eines links', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b'] }));
  assert.equal(boxes.get('a').dir, 1);
  assert.equal(boxes.get('b').dir, -1);
  assert.equal(boxes.get('b').x + boxes.get('b').w, -50 - 48);
  assert.equal(centerY(boxes.get('b')), 0);
});

test('Enkel erben die Richtung und wachsen nach außen', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b'], a: ['a1'], b: ['b1'] }));
  assert.equal(boxes.get('a1').dir, 1);
  assert.equal(boxes.get('a1').x, boxes.get('a').x + 100 + 48);
  assert.equal(boxes.get('b1').dir, -1);
  assert.equal(boxes.get('b1').x + 100, boxes.get('b').x - 48);
});

test('Geschwister stehen in Reihenfolge untereinander mit Abstand', () => {
  const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b', 'c', 'd'] }));
  const ys = ['a', 'b', 'c', 'd'].map((k) => boxes.get(k).y);
  for (let i = 1; i < ys.length; i++) assert.equal(ys[i] - (ys[i - 1] + 30), 10);
});

test('Eltern stehen mittig zu ihren Kindern', () => {
  const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b', 'c'] }));
  const middle = (boxes.get('a').y + boxes.get('c').y + 30) / 2;
  assert.equal(centerY(boxes.get('x')), middle);
});

test('ein hoher Elternknoten bekommt so viel Platz, wie er braucht', () => {
  const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b'], a: [], b: ['b1'] }, { sizes: { b: { w: 100, h: 200 } } }));
  assert.ok(!overlaps(boxes.get('a'), boxes.get('b')));
  assert.equal(centerY(boxes.get('b1')), centerY(boxes.get('b')));
});

test('side wird befolgt', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b', 'c'] }, { entries: { a: { side: 'L' }, b: { side: 'L' }, c: { side: 'L' } } }));
  for (const key of ['a', 'b', 'c']) assert.equal(boxes.get(key).dir, -1);
});

test('Kinder ohne side werden nach Höhe auf beide Seiten verteilt', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b', 'c', 'd'] }));
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => boxes.get(k).dir), [1, 1, -1, -1]);
});

test('Kinder ohne side: geteilt wird dort, wo beide Seiten möglichst gleich hoch sind', () => {
  const sizes = { a: { w: 100, h: 10 }, b: { w: 100, h: 10 }, c: { w: 100, h: 100 } };
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b', 'c'] }, { sizes }));
  assert.deepEqual(['a', 'b', 'c'].map((k) => boxes.get(k).dir), [1, 1, -1]);
  const big = layoutMindmap(setup({ r: ['c', 'a', 'b'] }, { sizes }));
  assert.deepEqual(['c', 'a', 'b'].map((k) => big.boxes.get(k).dir), [1, -1, -1]);
});

test('Kinder ohne side: bei gleichem Unterschied stehen mehr rechts', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b', 'c'] }));
  assert.deepEqual(['a', 'b', 'c'].map((k) => boxes.get(k).dir), [1, 1, -1]);
});

test('Kinder mit side belasten ihre Seite; die übrigen gleichen aus', () => {
  // x liegt rechts fest und ist so hoch wie drei andere: a und b gehen nach links
  const sizes = { x: { w: 100, h: 110 } };
  const { boxes } = layoutMindmap(setup({ r: ['x', 'a', 'b'] }, { sizes, entries: { x: { side: 'R' } } }));
  assert.deepEqual(['x', 'a', 'b'].map((k) => boxes.get(k).dir), [1, -1, -1]);
  // liegt x links fest, bleiben beide rechts
  const left = layoutMindmap(setup({ r: ['x', 'a', 'b'] }, { sizes, entries: { x: { side: 'L' } } }));
  assert.deepEqual(['x', 'a', 'b'].map((k) => left.boxes.get(k).dir), [-1, 1, 1]);
});

test('Kinder mit side bleiben in der Reihenfolge ihrer Spalte', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'b', 'x', 'c', 'd'] }, { entries: { x: { side: 'R' } } }));
  assert.equal(boxes.get('x').dir, 1);
  assert.ok(boxes.get('x').y > boxes.get('a').y, 'x steht in Reihenfolge nach a');
});

test('weightOf bestimmt die Teilung, nicht die gezeichnete Höhe', () => {
  // a ist zugeklappt gezeichnet und so hoch wie die anderen, wiegt aber wie fünf
  const weights = { a: 5, b: 1, c: 1, d: 1 };
  const input = setup({ r: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => layoutMindmap(input).boxes.get(k).dir), [1, 1, -1, -1]);
  const weighted = layoutMindmap({ ...input, weightOf: (key) => weights[key] });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => weighted.boxes.get(k).dir), [1, -1, -1, -1]);
});

test('pos: der Knoten steht im gespeicherten Abstand zum Elternknoten', () => {
  const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b'] }, { entries: { b: { pos: [120, 80] } } }));
  const x = boxes.get('x');
  const b = boxes.get('b');
  assert.equal(b.x, x.x + x.w + 120);
  assert.equal(centerY(b), centerY(x) + 80);
  assert.equal(b.free, true);
  assert.equal(b.dir, 1);
  assert.equal(boxes.get('a').free, undefined);
});

test('pos: wächst der Ast nach links, erscheint die Position gespiegelt', () => {
  const entries = { x: { side: 'L' }, b: { pos: [120, 80] } };
  const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b'] }, { entries }));
  const x = boxes.get('x');
  const b = boxes.get('b');
  assert.equal(b.x + b.w, x.x - 120);
  assert.equal(centerY(b), centerY(x) + 80);
  assert.equal(b.dir, -1);
});

test('pos: die Geschwister schließen die Lücke', () => {
  const without = layoutMindmap(setup({ r: ['x'], x: ['a', 'c'] }));
  const withFree = layoutMindmap(setup({ r: ['x'], x: ['a', 'b', 'c'] }, { entries: { b: { pos: [300, -200] } } }));
  assert.deepEqual(withFree.boxes.get('a'), without.boxes.get('a'));
  assert.deepEqual(withFree.boxes.get('c'), without.boxes.get('c'));
  assert.deepEqual(withFree.boxes.get('x'), without.boxes.get('x'));
});

test('pos: der Teilbaum darunter ordnet sich selbst an und wandert mit', () => {
  const tree = { r: ['x'], x: ['a'], a: ['a1', 'a2'] };
  const near = layoutMindmap(setup(tree, { entries: { a: { pos: [60, 0] } } }));
  const far = layoutMindmap(setup(tree, { entries: { a: { pos: [260, 150] } } }));
  for (const key of ['a', 'a1', 'a2']) {
    assert.equal(far.boxes.get(key).x - near.boxes.get(key).x, 200);
    assert.equal(far.boxes.get(key).y - near.boxes.get(key).y, 150);
  }
  assert.equal(near.boxes.get('a1').x, near.boxes.get('a').x + 100 + 48);
  assert.equal(centerY(near.boxes.get('a')), (centerY(near.boxes.get('a1')) + centerY(near.boxes.get('a2'))) / 2);
});

test('pos: negativer Abstand und Kind der Wurzel mit Seite', () => {
  const entries = { a: { pos: [-30, 60] }, b: { pos: [40, -70], side: 'L' } };
  const { boxes, links } = layoutMindmap(setup({ r: ['a', 'b'] }, { entries }));
  assert.equal(boxes.get('a').x, 50 - 30);
  assert.equal(boxes.get('a').dir, 1);
  assert.equal(boxes.get('b').x + 100, -50 - 40);
  assert.equal(boxes.get('b').dir, -1);
  assert.equal(centerY(boxes.get('b')), -70);
  assert.equal(links.length, 2);
});

test('pos: frei platzierte Kinder der Wurzel zählen bei der Teilung nicht mit', () => {
  const { boxes } = layoutMindmap(setup({ r: ['a', 'f', 'b'] }, { entries: { f: { pos: [500, 0] } } }));
  assert.deepEqual(['a', 'b'].map((k) => boxes.get(k).dir), [1, -1]);
});

test('pos: bounds umschließt auch weit entfernte Knoten', () => {
  const { bounds } = layoutMindmap(setup({ r: ['a'] }, { entries: { a: { pos: [5000, -3000] } } }));
  assert.equal(bounds.x + bounds.w, 50 + 5000 + 100);
  assert.equal(bounds.y, -3000 - 15);
});

test('pos: unbrauchbare Werte gelten als nicht gesetzt', () => {
  const plain = layoutMindmap(setup({ r: ['a'] }));
  for (const pos of [[1], [1, 2, 3], ['1', 2], [NaN, 0], [Infinity, 0], null, 'x', {}]) {
    const { boxes } = layoutMindmap(setup({ r: ['a'] }, { entries: { a: { pos } } }));
    assert.deepEqual(boxes.get('a'), plain.boxes.get('a'), JSON.stringify(pos));
  }
});

test('posFor ist die Umkehrung der Platzierung', () => {
  for (const side of ['R', 'L']) {
    const entries = { x: { side }, b: { pos: [137, -64] } };
    const { boxes } = layoutMindmap(setup({ r: ['x'], x: ['a', 'b'] }, { entries }));
    assert.deepEqual(posFor(boxes.get('x'), boxes.get('b'), boxes.get('b').dir), [137, -64]);
  }
});

// Zufallsgenerator mit festem Startwert, damit der Test wiederholbar ist.
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomTree(count, seed) {
  const random = mulberry32(seed);
  const children = { r: [] };
  const sizes = {};
  const keys = ['r'];
  for (let i = 1; i < count; i++) {
    const key = `k${i}`;
    const parent = keys[Math.floor(random() * keys.length)];
    (children[parent] ||= []).push(key);
    sizes[key] = { w: 60 + Math.floor(random() * 200), h: 24 + Math.floor(random() * 50) };
    keys.push(key);
  }
  return { children, sizes, keys };
}

test('keine zwei Knoten überlappen (300 zufällige Knoten)', () => {
  const { children, sizes, keys } = randomTree(300, 12345);
  const { boxes } = layoutMindmap(setup(children, { sizes }));
  assert.equal(boxes.size, 300);
  const list = keys.map((key) => boxes.get(key));
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      assert.ok(!overlaps(list[i], list[j]), `${keys[i]} überlappt ${keys[j]}`);
    }
  }
});

test('bounds umschließt alle Knoten', () => {
  const { children, sizes } = randomTree(120, 7);
  const { boxes, bounds } = layoutMindmap(setup(children, { sizes }));
  let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity;
  for (const box of boxes.values()) {
    left = Math.min(left, box.x); top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.w); bottom = Math.max(bottom, box.y + box.h);
  }
  assert.deepEqual(bounds, { x: left, y: top, w: right - left, h: bottom - top });
});

test('links: genau eine Kante je Nicht-Wurzel-Knoten', () => {
  const { children, sizes, keys } = randomTree(80, 99);
  const { links } = layoutMindmap(setup(children, { sizes }));
  assert.equal(links.length, keys.length - 1);
  assert.deepEqual(links.map((l) => l.to).sort(), keys.filter((k) => k !== 'r').sort());
  for (const link of links) assert.ok((children[link.from] || []).includes(link.to));
});

test('2000 Knoten in unter 50 ms', () => {
  const { children, sizes } = randomTree(2000, 1);
  const input = setup(children, { sizes });
  layoutMindmap(input); // Warmlauf
  // Der schnellste von fünf Läufen: Gemessen wird die Rechnung, nicht die Last des Rechners.
  let elapsed = Infinity;
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now();
    layoutMindmap(input);
    elapsed = Math.min(elapsed, performance.now() - start);
  }
  assert.ok(elapsed < 50, `dauerte ${elapsed.toFixed(1)} ms`);
});

test('sehr tiefe Kette (2000 Ebenen) wirft keinen Fehler', () => {
  const children = { r: ['k1'] };
  for (let i = 1; i < 2000; i++) children[`k${i}`] = [`k${i + 1}`];
  const { boxes } = layoutMindmap(setup(children));
  assert.equal(boxes.size, 2001);
});

// --- Weit entfernte Positionen (Befund der Prüfung von Etappe 3) ---

test('freePos begrenzt den Abstand, damit ein Knoten nie unerreichbar weit weg liegt', () => {
  assert.deepEqual(freePos({ pos: [99999, -99999] }), [MAX_OFFSET, -MAX_OFFSET]);
  assert.deepEqual(freePos({ pos: [120, -30] }), [120, -30]);
  assert.deepEqual(freePos({ pos: [-MAX_OFFSET, MAX_OFFSET] }), [-MAX_OFFSET, MAX_OFFSET]);
  assert.equal(freePos({ pos: [Infinity, 0] }), null);
});

test('Eine weit entfernt gespeicherte Position zeichnet den Knoten höchstens MAX_OFFSET vom Elternknoten', () => {
  const kids = { r: ['a'], a: [] };
  const { boxes, bounds } = layoutMindmap({
    rootKey: 'r',
    childrenOf: (key) => kids[key],
    sizeOf: () => ({ w: 100, h: 30 }),
    entryOf: (key) => (key === 'a' ? { side: 'R', pos: [99999, 99999] } : null),
  });
  const root = boxes.get('r');
  const a = boxes.get('a');
  assert.equal(a.x - (root.x + root.w), MAX_OFFSET);
  assert.equal((a.y + a.h / 2) - (root.y + root.h / 2), MAX_OFFSET);
  assert.ok(bounds.w <= MAX_OFFSET + 200);
});

// --- Mehrspaltige Blöcke (Gruppen-Sicht): wrapOf(key) → Zeilen je Spalte ---

test('wrapOf ordnet die Kinder eines Knotens in Spalten an: von oben nach unten, dann die nächste Spalte nach außen', () => {
  const kids = ['a', 'b', 'c', 'd', 'e'];
  const input = setup({ r: ['g'], g: kids }, { sizes: { c: { w: 150, h: 30 } } });
  const { boxes, links, bounds } = layoutMindmap({ ...input, wrapOf: (key) => (key === 'g' ? 2 : 0) });
  const g = boxes.get('g');
  const [a, b, c, d, e] = kids.map((key) => boxes.get(key));
  // Spalte 1 steht im üblichen Abstand außen an der Gruppe, die Spalten beginnen auf gleicher Höhe.
  assert.equal(a.x, g.x + g.w + H_GAP);
  assert.equal(b.x, a.x);
  assert.equal(b.y, a.y + a.h + V_GAP);
  assert.equal(c.y, a.y);
  assert.equal(e.y, a.y);
  // Die nächste Spalte beginnt hinter der breitesten Karte der vorigen.
  assert.equal(c.x, a.x + Math.max(a.w, b.w) + COLUMN_GAP);
  assert.equal(d.x, c.x);
  assert.equal(e.x, c.x + 150 + COLUMN_GAP);
  // Der Block steht mittig zur Gruppe.
  const top = a.y;
  const bottom = b.y + b.h;
  assert.equal((top + bottom) / 2, centerY(g));
  // Karten eines Blocks kennen ihre Spalte (für die Tastatur); nichts überlappt.
  assert.deepEqual([a, b, c, d, e].map((box) => box.col), [0, 0, 1, 1, 2]);
  assert.equal(g.col, undefined);
  const all = [...boxes.values()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.equal(overlaps(all[i], all[j]), false);
  // Linien führen nur zur ersten Spalte – weitere liefen hinter den Karten durch.
  assert.deepEqual(links.filter((link) => link.from === 'g').map((link) => link.to), ['a', 'b']);
  assert.equal(bounds.x + bounds.w, e.x + e.w);
});

test('wrapOf links der Wurzel: Die Spalten wachsen nach links, die Karten stehen rechtsbündig', () => {
  const input = setup({ r: ['g'], g: ['a', 'b', 'c'] }, { entries: { g: { side: 'L' } }, sizes: { a: { w: 80, h: 30 }, b: { w: 120, h: 30 } } });
  const { boxes } = layoutMindmap({ ...input, wrapOf: (key) => (key === 'g' ? 2 : 0) });
  const g = boxes.get('g');
  const [a, b, c] = ['a', 'b', 'c'].map((key) => boxes.get(key));
  assert.equal(g.dir, -1);
  assert.equal(a.x + a.w, g.x - H_GAP);
  assert.equal(b.x + b.w, a.x + a.w);
  assert.equal(c.x + c.w, g.x - H_GAP - 120 - COLUMN_GAP);
  assert.equal(c.y, a.y);
  for (const box of [a, b, c]) assert.equal(box.dir, -1);
  assert.deepEqual([a, b, c].map((box) => box.col), [0, 0, 1]);
});

test('wrapOf: Ein Block braucht Platz – Geschwister der Gruppe rücken ab, mit etwas Luft um den Block', () => {
  const input = setup({ r: ['g', 'h'], g: ['a', 'b', 'c', 'd'], h: ['x', 'y', 'z', 'w'] }, { entries: { g: { side: 'R' }, h: { side: 'R' } } });
  const { boxes } = layoutMindmap({ ...input, wrapOf: () => 2 });
  const bottomOfG = Math.max(...['a', 'b', 'c', 'd'].map((key) => boxes.get(key).y + boxes.get(key).h));
  const topOfH = Math.min(...['x', 'y', 'z', 'w'].map((key) => boxes.get(key).y));
  assert.equal(topOfH - bottomOfG, V_GAP + 2 * BLOCK_PAD);
  // Ohne Kinder (zugeklappt oder leer) bleibt die Gruppe so hoch wie ihre Karte.
  const empty = layoutMindmap({ ...setup({ r: ['g', 'h'], g: [], h: [] }, { entries: { g: { side: 'R' }, h: { side: 'R' } } }), wrapOf: () => 2 });
  assert.equal(empty.boxes.get('h').y - (empty.boxes.get('g').y + empty.boxes.get('g').h), V_GAP);
});

test('wrapOf gilt nur für Blätter: Hat ein Kind selbst Kinder, bleibt es beim Stapel; 0 oder nichts heißt Stapel', () => {
  const tree = { r: ['g'], g: ['a', 'b', 'c'], b: ['b1'] };
  const wrapped = layoutMindmap({ ...setup(tree), wrapOf: (key) => (key === 'g' ? 2 : 0) });
  const plain = layoutMindmap(setup(tree));
  assert.deepEqual([...wrapped.boxes], [...plain.boxes]);
  const leaves = { r: ['g'], g: ['a', 'b', 'c'] };
  assert.deepEqual([...layoutMindmap({ ...setup(leaves), wrapOf: () => 0 }).boxes], [...layoutMindmap(setup(leaves)).boxes]);
  // Die Kinder der Wurzel verteilen sich weiter auf die Seiten – dort gibt es keinen Block.
  const sides = layoutMindmap({ ...setup({ r: ['a', 'b', 'c', 'd'] }), wrapOf: () => 2 });
  assert.equal([...sides.boxes.values()].some((box) => box.col != null), false);
});

// --- Zusätzlicher Platz um einen Teilbaum (padOf, für Rahmen) ---

const RIGHT = { a: { side: 'R' }, b: { side: 'R' }, c: { side: 'R' } };
const PAD = { top: 20, bottom: 6 };

test('padOf: Platz über und unter einem Teilbaum schiebt die Geschwister auseinander', () => {
  const tree = { r: ['a', 'b', 'c'] };
  const plain = layoutMindmap(setup(tree, { entries: RIGHT })).boxes;
  const { boxes } = layoutMindmap({ ...setup(tree, { entries: RIGHT }), padOf: (key) => (key === 'b' ? PAD : null) });
  assert.equal(plain.get('b').y - (plain.get('a').y + 30), V_GAP);
  assert.equal(boxes.get('b').y - (boxes.get('a').y + 30), V_GAP + 20);
  assert.equal(boxes.get('c').y - (boxes.get('b').y + 30), V_GAP + 6);
  assert.equal(boxes.get('b').h, 30); // der Knoten selbst bleibt, wie er ist
  assert.equal(boxes.get('b').x, plain.get('b').x);
});

test('padOf: verschachtelt addiert sich der Platz, und ein einziges Kind bleibt auf der Höhe seines Elternknotens', () => {
  const tree = { r: ['a', 'b', 'c'], b: ['b1'] };
  const { boxes } = layoutMindmap({ ...setup(tree, { entries: RIGHT }), padOf: (key) => (key === 'b' || key === 'b1' ? PAD : null) });
  assert.equal(boxes.get('b1').y - (boxes.get('a').y + 30), V_GAP + 40);
  assert.equal(boxes.get('c').y - (boxes.get('b1').y + 30), V_GAP + 12);
  assert.equal(centerY(boxes.get('b1')), centerY(boxes.get('b'))); // die Linie bleibt gerade
});

test('padOf: Platz am ersten und letzten Kind verschiebt den Elternknoten nicht aus der Mitte seiner Kinder', () => {
  const tree = { r: ['a'], a: ['x', 'y', 'z'] };
  const { boxes } = layoutMindmap({ ...setup(tree), padOf: (key) => (key === 'x' ? { top: 20, bottom: 0 } : key === 'z' ? { top: 0, bottom: 6 } : null) });
  assert.equal(centerY(boxes.get('a')), centerY(boxes.get('y')));
  assert.equal(boxes.get('y').y - (boxes.get('x').y + 30), V_GAP);
  assert.equal(centerY(boxes.get('a')), 0);
});

test('padOf: ein hoher Elternknoten neben einem kleinen Teilbaum mit Platz – nichts überlappt', () => {
  const tree = { r: ['a', 'b', 'c'], b: ['b1'] };
  const sizes = { b: { w: 100, h: 90 } };
  const { boxes } = layoutMindmap({ ...setup(tree, { sizes, entries: RIGHT }), padOf: (key) => (key === 'b1' ? PAD : null) });
  assert.ok(boxes.get('b').y - (boxes.get('a').y + 30) >= V_GAP);
  assert.ok(boxes.get('b1').y - 20 >= boxes.get('a').y + 30 + V_GAP - 0.001 || boxes.get('b1').x > boxes.get('a').x + 100);
  assert.ok(boxes.get('c').y - (boxes.get('b').y + 90) >= V_GAP);
});

test('padOf: an der Wurzel ohne Wirkung, und ohne Angabe bleibt alles beim Alten', () => {
  const tree = { r: ['a', 'b', 'c'], a: ['a1', 'a2'] };
  const plain = layoutMindmap(setup(tree));
  const padded = layoutMindmap({ ...setup(tree), padOf: (key) => (key === 'r' ? PAD : null) });
  assert.deepEqual([...padded.boxes], [...plain.boxes]);
  assert.deepEqual(layoutMindmap({ ...setup(tree), padOf: () => null }).bounds, plain.bounds);
});

test('padOf: frei platzierte Knoten bleiben an ihrem Platz, ihr Ast bekommt den Platz trotzdem', () => {
  const tree = { r: ['a'], a: ['x', 'y'] };
  const entries = { a: { pos: [80, 120] } };
  const plain = layoutMindmap(setup(tree, { entries })).boxes;
  const { boxes } = layoutMindmap({ ...setup(tree, { entries }), padOf: (key) => (key === 'a' || key === 'y' ? PAD : null) });
  assert.deepEqual(boxes.get('a'), plain.get('a'));
  assert.equal(boxes.get('y').y - (boxes.get('x').y + 30), V_GAP + 20);
});
