// Einpassen des Ausschnitts: reine Rechnung, ohne Bildschirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitView, freeCenter, zoomAround, MIN_ZOOM, revealShift, viewSwitch } from '../src/view/viewport.js';

const stage = { w: 1000, h: 600 };
// Wo die Karte nach dem Einpassen auf der Fläche liegt.
const placed = (bounds, view) => ({
  left: view.panX + bounds.x * view.zoom, right: view.panX + (bounds.x + bounds.w) * view.zoom,
  top: view.panY + bounds.y * view.zoom, bottom: view.panY + (bounds.y + bounds.h) * view.zoom,
});

test('Einpassen zeigt die Karte ganz und mittig, vergrößert aber nie über 100 %', () => {
  const big = { x: -500, y: -200, w: 2300, h: 800 };
  const view = fitView(big, stage);
  assert.equal(view.zoom, 0.4); // (1000 − 80) / 2300
  const at = placed(big, view);
  assert.ok(Math.abs((at.left + at.right) / 2 - 500) < 1e-6);
  assert.ok(Math.abs((at.top + at.bottom) / 2 - 300) < 1e-6);
  assert.equal(fitView({ x: 0, y: 0, w: 200, h: 100 }, stage).zoom, 1);
});

test('Die Legende links belegt Breite: Die Karte steht mittig im Rest', () => {
  const bounds = { x: 0, y: 0, w: 400, h: 200 };
  const view = fitView(bounds, stage, null, { left: 240 });
  const at = placed(bounds, view);
  assert.ok(Math.abs((at.left + at.right) / 2 - (240 + 380)) < 1e-6);
});

test('Das Übersichtsfenster unten rechts: Nur wenn die Karte darunter stünde, rückt sie darüber', () => {
  const corner = { w: 200, h: 140 };
  // Kleine Karte in der Mitte: liegt nicht unter dem Fenster, nichts ändert sich.
  const small = { x: 0, y: 0, w: 400, h: 200 };
  assert.deepEqual(fitView(small, stage, null, { corner }), fitView(small, stage));
  // Breite, niedrige Karte: reicht nach rechts, aber nicht bis hinunter – nichts ändert sich.
  const wide = { x: 0, y: 0, w: 3000, h: 300 };
  assert.deepEqual(fitView(wide, stage, null, { corner }), fitView(wide, stage));
  // Karte, die die Fläche füllt: stünde unter dem Fenster und rückt deshalb darüber.
  const full = { x: 0, y: 0, w: 1840, h: 1040 };
  const plain = placed(full, fitView(full, stage));
  assert.ok(plain.right > stage.w - corner.w && plain.bottom > stage.h - corner.h, 'Ausgangslage: läge darunter');
  const view = fitView(full, stage, null, { corner });
  const at = placed(full, view);
  assert.ok(at.bottom <= stage.h - corner.h + 1e-6, `unterer Rand ${at.bottom}`);
  assert.ok(at.top >= 0 && at.left >= 0 && at.right <= stage.w, 'bleibt im Bild');
});

test('Eine Karte mit 2.000 aufgeklappten Tickets passt noch ganz ins Bild', () => {
  // Gemessen am Projekt last-2000 (alles aufgeklappt): 2735 × 26532 px auf einer Fläche von 1078 × 669 px.
  const big = { x: -1300, y: -13000, w: 2735, h: 26532 };
  const area = { w: 1078, h: 669 };
  const root = { x: -60, y: -20, w: 120, h: 40 };
  const view = fitView(big, area, root);
  const at = placed(big, view);
  assert.ok(view.zoom > MIN_ZOOM, `Zoom ${view.zoom} liegt über der Grenze`);
  assert.ok(at.left >= 0 && at.top >= 0 && at.right <= area.w && at.bottom <= area.h, `ganz im Bild: ${JSON.stringify(at)}`);
});

test('Zu große Karte: Statt der Karte steht die Wurzel in der Mitte', () => {
  const huge = { x: -40000, y: -40000, w: 90000, h: 90000 };
  const root = { x: -60, y: -20, w: 120, h: 40 };
  const view = fitView(huge, stage, root);
  assert.equal(view.zoom, MIN_ZOOM);
  assert.ok(Math.abs(view.panX - 500) < 1e-6 && Math.abs(view.panY - 300) < 1e-6);
});

test('Präsentation: Mit „max“ darf ein kleiner Ast größer als 100 % werden – nie über die Grenze, und er bleibt ganz im Bild', () => {
  const small = { x: 100, y: 50, w: 200, h: 100 };
  assert.equal(fitView(small, stage).zoom, 1);
  const view = fitView(small, stage, null, { max: 2 });
  assert.equal(view.zoom, 2);
  const box = placed(small, view);
  assert.ok(box.left >= 0 && box.right <= stage.w && box.top >= 0 && box.bottom <= stage.h);
  assert.equal(Math.round((box.left + box.right) / 2), 500);
  // Was die Fläche begrenzt, begrenzt auch hier.
  const wide = { x: 0, y: 0, w: 800, h: 100 };
  const fitted = fitView(wide, stage, null, { max: 2 });
  assert.ok(fitted.zoom > 1 && fitted.zoom < 2);
  assert.ok(placed(wide, fitted).right <= stage.w);
  // Unsinn zählt als 100 %, und mehr als der größte Zoom geht nicht.
  assert.equal(fitView(small, stage, null, { max: 'x' }).zoom, 1);
  assert.equal(fitView({ x: 0, y: 0, w: 10, h: 10 }, stage, null, { max: 99 }).zoom, 3);
});

test('Präsentation: Eine Leiste unten belegt Höhe – die Karte steht mittig im Rest darüber', () => {
  const bounds = { x: 0, y: 0, w: 400, h: 600 };
  const view = fitView(bounds, stage, null, { bottom: 100 });
  const box = placed(bounds, view);
  assert.ok(box.bottom <= stage.h - 100, 'nichts liegt unter der Leiste');
  assert.ok(box.top >= 0);
  assert.equal(Math.round((box.top + box.bottom) / 2), 250); // Mitte der freien Höhe
  assert.ok(view.zoom < fitView(bounds, stage).zoom); // weniger Platz, kleinerer Zoom
  // Mit dem Übersichtsfenster zusammen gilt das Größere von beiden.
  const both = fitView({ x: 0, y: 0, w: 2000, h: 1200 }, stage, null, { bottom: 60, corner: { w: 200, h: 150 } });
  assert.ok(placed({ x: 0, y: 0, w: 2000, h: 1200 }, both).bottom <= stage.h - 150 + 0.01);
});

test('Zoomen um die Mitte der freien Fläche: Nach dem Einpassen bleibt die Kartenmitte an ihrem Platz – auch neben der Legende', () => {
  const area = { w: 1078, h: 669 };
  const tall = { x: -1300, y: -13000, w: 2735, h: 26532 };
  for (const left of [0, 190]) {
    const view = fitView(tall, area, null, { left });
    const middle = (at) => ({ x: at.panX + (tall.x + tall.w / 2) * at.zoom, y: at.panY + (tall.y + tall.h / 2) * at.zoom });
    const before = middle(view);
    const center = freeCenter(area, { left });
    let zoomed = view;
    for (let i = 0; i < 14; i += 1) zoomed = zoomAround(zoomed, 1.25, center.x, center.y);
    const after = middle(zoomed);
    assert.ok(zoomed.zoom > 0.4, `hineingezoomt: ${zoomed.zoom}`);
    assert.ok(Math.abs(after.x - before.x) < 1e-6 && Math.abs(after.y - before.y) < 1e-6, `Legende ${left}: ${JSON.stringify([before, after])}`);
  }
  // Die Legende nimmt nie mehr als die halbe Breite (wie beim Einpassen).
  assert.deepEqual(freeCenter({ w: 400, h: 300 }, { left: 900 }), { x: 300, y: 150 });
  assert.deepEqual(freeCenter({ w: 400, h: 300 }), { x: 200, y: 150 });
});

test('zoomAround hält den Punkt unter dem Zeiger fest und bleibt in den Grenzen', () => {
  const view = { zoom: 0.5, panX: 100, panY: 40 };
  const next = zoomAround(view, 2, 300, 200);
  assert.equal(next.zoom, 1);
  // Der Kartenpunkt unter (300, 200) ist derselbe wie vorher.
  assert.ok(Math.abs((300 - next.panX) / next.zoom - (300 - view.panX) / view.zoom) < 1e-9);
  assert.ok(Math.abs((200 - next.panY) / next.zoom - (200 - view.panY) / view.zoom) < 1e-9);
  assert.equal(zoomAround(view, 0.0001, 0, 0).zoom, MIN_ZOOM);
  assert.equal(zoomAround(view, 1000, 0, 0).zoom, 3);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Heranholen: so wenig wie nötig, bis das Rechteck mit Rand in der Fläche liegt', () => {
  const area = { left: 100, top: 50, right: 1100, bottom: 650 };
  const inside = { left: 400, right: 500, top: 300, bottom: 330 };
  assert.deepEqual(revealShift(inside, area, 40), { dx: 0, dy: 0 });
  assert.deepEqual(revealShift({ left: 1150, right: 1250, top: 300, bottom: 330 }, area, 40), { dx: -190, dy: 0 });
  assert.deepEqual(revealShift({ left: 20, right: 120, top: 10, bottom: 40 }, area, 40), { dx: 120, dy: 80 });
  // Breiter als die Fläche: Der Anfang zählt.
  assert.deepEqual(revealShift({ left: 0, right: 2000, top: 300, bottom: 330 }, area, 40), { dx: 140, dy: 0 });
});

test('Heranholen mit offener Legende oben links: Nur was unter ihr läge, rückt auf dem kürzeren Weg heraus', () => {
  const area = { left: 100, top: 50, right: 1100, bottom: 650 };
  const topLeft = { w: 220, h: 300 }; // belegt x < 320, y < 350
  assert.deepEqual(revealShift({ left: 150, right: 250, top: 300, bottom: 330 }, area, 40, { topLeft }), { dx: 0, dy: 58 });
  assert.deepEqual(revealShift({ left: 300, right: 400, top: 100, bottom: 130 }, area, 40, { topLeft }), { dx: 28, dy: 0 });
  // Von oben links außerhalb: erst in die Fläche, dann neben oder unter die Legende.
  const far = revealShift({ left: 0, right: 100, top: 0, bottom: 30 }, area, 40, { topLeft });
  assert.ok(far.dx + 0 >= 328 || far.dy + 0 >= 358, JSON.stringify(far));
  // Unter der Legende ist die Fläche frei: nichts zu tun.
  assert.deepEqual(revealShift({ left: 150, right: 250, top: 400, bottom: 430 }, area, 40, { topLeft }), { dx: 0, dy: 0 });
  assert.deepEqual(revealShift({ left: 400, right: 500, top: 100, bottom: 130 }, area, 40, { topLeft }), { dx: 0, dy: 0 });
});

test('Heranholen mit Übersichtsfenster: Was unten rechts darunter läge, rückt auf dem kürzeren Weg heraus', () => {
  const area = { left: 100, top: 50, right: 1100, bottom: 650 };
  const corner = { w: 220, h: 160 }; // belegt x > 880, y > 490
  // Knapp unter der Oberkante des Fensters: nach oben ist kürzer.
  assert.deepEqual(revealShift({ left: 900, right: 1000, top: 480, bottom: 510 }, area, 40, { corner }), { dx: 0, dy: -28 });
  // Knapp hinter der linken Kante des Fensters: nach links ist kürzer.
  assert.deepEqual(revealShift({ left: 790, right: 890, top: 560, bottom: 590 }, area, 40, { corner }), { dx: -18, dy: 0 });
  // Von unten rechts außerhalb: erst in die Fläche, dann aus dem Fenster heraus.
  const far = revealShift({ left: 1200, right: 1300, top: 700, bottom: 730 }, area, 40, { corner });
  const moved = { left: 1200 + far.dx, right: 1300 + far.dx, top: 700 + far.dy, bottom: 730 + far.dy };
  assert.ok(moved.right <= 1100 && moved.bottom <= 650);
  assert.ok(moved.right <= 880 || moved.bottom <= 490, 'liegt noch unter dem Fenster');
  // Daneben oder darüber: nichts zu tun.
  assert.deepEqual(revealShift({ left: 700, right: 800, top: 560, bottom: 590 }, area, 40, { corner }), { dx: 0, dy: 0 });
  assert.deepEqual(revealShift({ left: 900, right: 1000, top: 300, bottom: 330 }, area, 40, { corner }), { dx: 0, dy: 0 });
  // Ohne offenes Fenster wie gehabt.
  assert.deepEqual(revealShift({ left: 900, right: 1000, top: 560, bottom: 590 }, area, 40, { corner: null }), { dx: 0, dy: 0 });
});

// Legende oben links und Übersichtsfenster unten rechts zugleich – die Lage in schmalen Flächen (offene Seitenleiste).
const LEGEND = { w: 230, h: 410 };
const MINIMAP = { w: 202, h: 142 };
const GAP = 8; // der Abstand, den revealShift zu beidem hält

function movedBy(rect, shift) {
  return { left: rect.left + shift.dx, right: rect.right + shift.dx, top: rect.top + shift.dy, bottom: rect.bottom + shift.dy };
}
function coveredBy(rect, area, { topLeft, corner }) {
  const under = (left, top, right, bottom) => Math.max(0, Math.min(rect.right, right) - Math.max(rect.left, left))
    * Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
  return (topLeft ? under(area.left, area.top, area.left + topLeft.w + GAP, area.top + topLeft.h + GAP) : 0)
    + (corner ? under(area.right - corner.w - GAP, area.bottom - corner.h - GAP, area.right, area.bottom) : 0);
}
function insideArea(rect, area, margin) {
  return rect.left >= area.left + margin && rect.right <= area.right - margin && rect.top >= area.top + margin && rect.bottom <= area.bottom - margin;
}
// Unabhängig von revealShift: Gibt es in der Fläche irgendeine Lage, an der das Rechteck frei liegt?
function freeSpotExists(width, height, area, margin, covers) {
  for (let left = area.left + margin; left + width <= area.right - margin; left += 2) {
    for (let top = area.top + margin; top + height <= area.bottom - margin; top += 2) {
      if (coveredBy({ left, top, right: left + width, bottom: top + height }, area, covers) === 0) return true;
    }
  }
  return false;
}

test('Heranholen mit Legende und Übersichtsfenster: Schiebt die Legende den Knoten nach rechts, landet er nicht unter dem Fenster', () => {
  const area = { left: 0, top: 0, right: 600, bottom: 420 };
  const covers = { topLeft: LEGEND, corner: MINIMAP };
  const rect = { left: -400, right: -100, top: 285, bottom: 345 };
  const at = movedBy(rect, revealShift(rect, area, 24, covers));
  assert.ok(insideArea(at, area, 24), JSON.stringify(at));
  assert.equal(coveredBy(at, area, covers), 0, `liegt unter Legende oder Fenster: ${JSON.stringify(at)}`);
});

test('Heranholen mit Legende und Übersichtsfenster: Gibt es eine freie Lage, liegt der Knoten danach frei – von überall her', () => {
  const covers = { topLeft: LEGEND, corner: MINIMAP };
  const margin = 24;
  for (const [areaWidth, areaHeight] of [[600, 420], [580, 500], [640, 460], [1000, 600]]) {
    const area = { left: 0, top: 0, right: areaWidth, bottom: areaHeight };
    for (const [width, height] of [[300, 60], [200, 40], [120, 30]]) {
      if (!freeSpotExists(width, height, area, margin, covers)) continue;
      for (let left = -400; left <= areaWidth + 400; left += 45) {
        for (let top = -300; top <= areaHeight + 300; top += 35) {
          const rect = { left, top, right: left + width, bottom: top + height };
          const at = movedBy(rect, revealShift(rect, area, margin, covers));
          const where = `Fläche ${areaWidth}×${areaHeight}, Knoten ${width}×${height} von ${left}/${top} nach ${JSON.stringify(at)}`;
          assert.ok(insideArea(at, area, margin), `außerhalb: ${where}`);
          assert.equal(coveredBy(at, area, covers), 0, `verdeckt: ${where}`);
        }
      }
    }
  }
});

// Vollständiges Durchprobieren, unabhängig von revealShift: jede Lage in der Fläche im Raster von 1 px, dazu die
// Zeile und die Spalte, in der das Rechteck selbst liegt (in die Fläche geholt), und die Lagen am rechten und
// unteren Rand – bei Bruchteilen von Pixeln liegen sie nicht im Raster.
// → { least, shortest(limit) }: die kleinste verdeckte Fläche; der kürzeste Weg zu einer Lage, an der höchstens
//   limit verdeckt ist.
const SAME = 1e-6; // px² bzw. px: Was sich um weniger unterscheidet, ist für das Auge und für den Test gleich
function everySpot(rect, area, margin, covers) {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  const line = (own, size, min, max) => {
    const values = new Set([Math.max(min, Math.min(own, max - size)), max - size]);
    for (let value = min; value + size <= max; value++) values.add(value);
    return [...values];
  };
  const spots = [];
  for (const left of line(rect.left, width, area.left + margin, area.right - margin)) {
    for (const top of line(rect.top, height, area.top + margin, area.bottom - margin)) {
      spots.push({
        covered: coveredBy({ left, top, right: left + width, bottom: top + height }, area, covers),
        way: Math.abs(left - rect.left) + Math.abs(top - rect.top),
      });
    }
  }
  const smallest = (values) => values.reduce((least, value) => Math.min(least, value), Infinity);
  return {
    least: smallest(spots.map((spot) => spot.covered)),
    shortest: (limit) => smallest(spots.filter((spot) => spot.covered <= limit).map((spot) => spot.way)),
  };
}
// Liegt das Rechteck nach revealShift in der Fläche, so wenig verdeckt wie an irgendeiner Lage – und ist es
// dorthin nicht weiter gewandert als zu einer anderen Lage, an der ebenso wenig verdeckt ist?
function assertBestSpot(rect, area, margin, covers) {
  const shift = revealShift(rect, area, margin, covers);
  const at = movedBy(rect, shift);
  const where = `von ${JSON.stringify(rect)} um ${JSON.stringify(shift)}`;
  assert.ok(insideArea(at, area, margin - SAME), `außerhalb: ${where}`);
  const all = everySpot(rect, area, margin, covers);
  const covered = coveredBy(at, area, covers);
  assert.ok(covered <= all.least + SAME, `mehr verdeckt als nötig (${covered} statt ${all.least}): ${where}`);
  const way = Math.abs(shift.dx) + Math.abs(shift.dy);
  const shortest = all.shortest(covered + SAME);
  assert.ok(way <= shortest + SAME, `längerer Weg als nötig (${way} statt ${shortest}): ${where}`);
  return all;
}
// Zufall, der sich wiederholen lässt (mulberry32) – die Lagen unten sind bei jedem Lauf dieselben.
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
// Ein Rechteck irgendwo in und um die Fläche, Lage und Größe in Sechzigstel-Pixeln – so fein rechnen Browser.
function sixtieths(random, area, [narrowest, widest]) {
  const pick = (low, high) => Math.round((low + random() * (high - low)) * 60) / 60;
  const left = pick(area.left - 300, area.right + 300);
  const top = pick(area.top - 200, area.bottom + 200);
  return { left, top, right: left + pick(narrowest, widest), bottom: top + pick(20, 60) };
}

test('Heranholen: Ist nirgends Platz neben Legende und Fenster, bleibt der Knoten in der Fläche und so wenig verdeckt wie möglich', () => {
  const area = { left: 0, top: 0, right: 360, bottom: 420 };
  const covers = { topLeft: LEGEND, corner: MINIMAP };
  assert.equal(freeSpotExists(120, 30, area, 24, covers), false, 'die Probe braucht eine Fläche ohne freie Lage');
  for (const rect of [{ left: -300, right: -180, top: 100, bottom: 130 }, { left: 500, right: 620, top: 380, bottom: 410 }, { left: 100, right: 220, top: 200, bottom: 230 }]) {
    // Nicht mehr verdeckt als an irgendeiner Lage in der Fläche (alle durchprobiert), und nicht weiter gewandert.
    const all = assertBestSpot(rect, area, 24, covers);
    assert.ok(all.least > 0, 'die Probe braucht eine Fläche ohne freie Lage');
  }
});

test('Heranholen ohne freien Platz, Lage und Größe in Bruchteilen von Pixeln: Gleich wenig Verdecktes zählt als gleich – der Knoten nimmt den kürzeren Weg', () => {
  const area = { left: 0, top: 0, right: 360, bottom: 420 };
  const covers = { topLeft: LEGEND, corner: MINIMAP };
  // Zwei Lagen, an denen die verdeckte Fläche rechnerisch um 10⁻¹³ px² auseinanderliegt: Von links außerhalb
  // kommend genügt der Weg nach rechts; der Umweg an den oberen Rand verdeckt genauso viel.
  const beside = { left: -87.71666666666667, top: 61.583333333333336, right: 82.38333333333333, bottom: 112.80000000000001 };
  assertBestSpot(beside, area, 24, covers);
  const shift = revealShift(beside, area, 24, covers);
  assert.ok(Math.abs(shift.dy) <= SAME, `wandert ohne Gewinn auch senkrecht: ${JSON.stringify(shift)}`);
  assertBestSpot({ left: 85.2, top: 65.95, right: 199.56666666666666, bottom: 90.65 }, area, 24, covers);
  // Neben der Legende sind 98 px frei (238 bis 336): Breitere Knoten finden keine freie Lage.
  const random = seeded(20261222);
  for (let round = 0; round < 80; round++) {
    const all = assertBestSpot(sixtieths(random, area, [100, 200]), area, 24, covers);
    assert.ok(all.least > 0, 'die Probe braucht eine Fläche ohne freie Lage');
  }
});

// Die Kehrseite: Als gleich gilt nur, was sich um Rundungsfehler unterscheidet. Eine Lage, die messbar weniger
// verdeckt, gewinnt – auch um wenig, auch auf dem längeren Weg.
test('Heranholen ohne freien Platz: Die Lage, die messbar weniger verdeckt, gewinnt gegen die nähere – schon bei Bruchteilen eines Quadratpixels', () => {
  const area = { left: 0, top: 0, right: 400, bottom: 300 };
  // Ein Knoten, so breit wie die Fläche und zu hoch, um unter die Legende zu passen: Er kann nur senkrecht rücken.
  const rect = { left: 24, top: 90, right: 376, bottom: 270 };
  // Die Legende ragt um „over“ Pixel in seine Breite und reicht samt Abstand bis y = 108: Wo er liegt, verdeckt
  // sie 18 · over px²; am unteren Rand, 6 px tiefer, nur noch 12 · over px². Weiter hinunter geht es nicht.
  for (const over of [1, 0.01, 0.0001]) {
    const covers = { topLeft: { w: 16 + over, h: 100 } };
    assert.deepEqual(revealShift(rect, area, 24, covers), { dx: 0, dy: 6 }, `Überstand ${over} px: bleibt liegen, obwohl es tiefer ${6 * over} px² weniger verdeckt`);
    assertBestSpot(rect, area, 24, covers);
  }
});

// Unter der Ecke der Legende, gleich weit von beiden Kanten: nach rechts und nach unten ist es derselbe Weg. Mit
// ganzen Pixeln geht es dann nach unten; aus Sechzigsteln gerechnet weichen die Wege um 10⁻¹⁴ px ab.
test('Heranholen, zwei gleich lange Wege: Es geht senkrecht – auch bei Bruchteilen von Pixeln', () => {
  const area = { left: 0, top: 0, right: 1000, bottom: 1000 };
  const covers = { topLeft: LEGEND };
  const away = (px) => ({ left: LEGEND.w + GAP - px, right: LEGEND.w + GAP - px + 100, top: LEGEND.h + GAP - px, bottom: LEGEND.h + GAP - px + 30 });
  for (let sixtieth = 60; sixtieth <= 60 * 60; sixtieth += 1) {
    const { dx, dy } = revealShift(away(sixtieth / 60), area, 24, covers);
    assert.ok(Math.abs(dx) <= SAME && Math.abs(dy - sixtieth / 60) <= SAME, `${sixtieth}/60 px: rückt um ${dx}/${dy}`);
  }
  // Als gleich gilt nur, was sich um Rundungsfehler unterscheidet: Ein messbar kürzerer Weg zur Seite gewinnt.
  const nearer = { ...away(20), left: away(20).left + 0.001, right: away(20).right + 0.001 };
  assert.ok(revealShift(nearer, area, 24, covers).dx > 19, JSON.stringify(revealShift(nearer, area, 24, covers)));
});

test('Heranholen mit freiem Platz, Lage und Größe in Bruchteilen von Pixeln: frei, in der Fläche und auf dem kürzesten Weg', () => {
  const area = { left: 0, top: 0, right: 600, bottom: 420 };
  const covers = { topLeft: LEGEND, corner: MINIMAP };
  const random = seeded(7);
  for (let round = 0; round < 40; round++) {
    const all = assertBestSpot(sixtieths(random, area, [60, 200]), area, 24, covers);
    assert.ok(all.least <= SAME, 'die Probe braucht eine Fläche mit freier Lage');
  }
});

// --- Wechsel der Sicht: was mit dem Ausschnitt geschieht (viewSwitch) ---

const WHOLE = { focus: null, group: null };
const HERE = { zoom: 0.8, panX: 30, panY: -12 };

test('viewSwitch: dieselbe Sicht – nichts geschieht', () => {
  assert.equal(viewSwitch(WHOLE, WHOLE, { outside: null, current: HERE }), null);
  assert.equal(viewSwitch({ focus: 'i5', group: null }, { focus: 'i5', group: null }, { outside: HERE, current: HERE }), null);
  assert.equal(viewSwitch({ focus: null, group: 'status_id' }, { focus: null, group: 'status_id' }, { outside: HERE, current: HERE }), null);
});

test('viewSwitch: aus der ganzen Karte in einen Ast oder eine Gruppen-Sicht – der Ausschnitt wird gemerkt, die neue Sicht eingepasst', () => {
  assert.deepEqual(viewSwitch(WHOLE, { focus: 'i5', group: null }, { outside: null, current: HERE }), { outside: HERE, restore: null });
  assert.deepEqual(viewSwitch(WHOLE, { focus: null, group: 'status_id' }, { outside: null, current: HERE }), { outside: HERE, restore: null });
  // Noch kein Ausschnitt bekannt (die Karte stand noch nie): Es wird nichts gemerkt.
  assert.deepEqual(viewSwitch(WHOLE, { focus: 'i5', group: null }, { outside: null, current: null }), { outside: null, restore: null });
});

test('viewSwitch: von Ast zu Ast und zwischen Ast und Gruppen-Sicht bleibt der gemerkte Ausschnitt der ganzen Karte stehen', () => {
  const there = { zoom: 2, panX: 0, panY: 0 }; // der Ausschnitt im Ast zählt nicht
  assert.deepEqual(viewSwitch({ focus: 'i5', group: null }, { focus: 'i6', group: null }, { outside: HERE, current: there }), { outside: HERE, restore: null });
  assert.deepEqual(viewSwitch({ focus: 'i5', group: null }, { focus: 'i5', group: 'status_id' }, { outside: HERE, current: there }), { outside: HERE, restore: null });
  assert.deepEqual(viewSwitch({ focus: 'i5', group: 'status_id' }, { focus: null, group: 'status_id' }, { outside: HERE, current: there }), { outside: HERE, restore: null });
});

test('viewSwitch: zurück in der ganzen Karte gilt wieder der Ausschnitt von vorher – einmal', () => {
  const there = { zoom: 2, panX: 0, panY: 0 };
  assert.deepEqual(viewSwitch({ focus: 'i5', group: null }, WHOLE, { outside: HERE, current: there }), { outside: null, restore: HERE });
  assert.deepEqual(viewSwitch({ focus: null, group: 'status_id' }, WHOLE, { outside: HERE, current: there }), { outside: null, restore: HERE });
  // Nichts gemerkt (die Seite wurde mit einem Ast geöffnet): Die ganze Karte wird eingepasst.
  assert.deepEqual(viewSwitch({ focus: 'i5', group: null }, WHOLE, { outside: null, current: there }), { outside: null, restore: null });
});
