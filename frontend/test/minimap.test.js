// Übersichtsfenster: Umrechnung zwischen Karte und Miniatur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MINI, MAX_MINI_SCALE, miniGeometry, toMini, toMap, viewRect } from '../src/view/minimap.js';

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ''} ${actual} ≈ ${expected}`);

test('Die Miniatur zeigt die ganze Karte: mittig, mit Rand, Seitenverhältnis gewahrt', () => {
  const bounds = { x: -1000, y: -300, w: 3360, h: 1000 };
  const g = miniGeometry(bounds, { w: 180, h: 120 }, 6);
  near(g.scale, 0.05, 'Maßstab'); // (180 − 12) / 3360; die Höhe ließe mehr zu
  const mini = toMini(bounds, g);
  near(mini.x, 6);
  near(mini.w, 168);
  near(mini.h, 50);
  near(mini.y, (120 - 50) / 2); // senkrecht mittig
  assert.equal(g.w, 180);
  assert.equal(g.h, 120);
});

test('Hohe Karten begrenzt die Höhe', () => {
  const g = miniGeometry({ x: 0, y: 0, w: 1000, h: 5400 }, { w: 180, h: 120 }, 6);
  near(g.scale, 0.02);
  const mini = toMini({ x: 0, y: 0, w: 1000, h: 5400 }, g);
  near(mini.y, 6);
  near(mini.h, 108);
  near(mini.x, (180 - 20) / 2);
});

test('toMap kehrt toMini um', () => {
  const g = miniGeometry({ x: -420, y: 77, w: 2600, h: 940 });
  for (const point of [{ x: -420, y: 77 }, { x: 0, y: 0 }, { x: 2180, y: 1017 }, { x: 13.5, y: -8 }]) {
    const mini = toMini({ ...point, w: 0, h: 0 }, g);
    const back = toMap(mini, g);
    near(back.x, point.x, 'x');
    near(back.y, point.y, 'y');
  }
});

test('Kleine Karten werden nicht aufgeblasen; eine leere oder unbrauchbare Karte ergibt trotzdem eine brauchbare Geometrie', () => {
  const small = miniGeometry({ x: -80, y: -15, w: 160, h: 30 });
  assert.equal(small.scale, MAX_MINI_SCALE);
  const mini = toMini({ x: -80, y: -15, w: 160, h: 30 }, small);
  near(mini.x + mini.w / 2, MINI.w / 2, 'waagerecht mittig');
  near(mini.y + mini.h / 2, MINI.h / 2, 'senkrecht mittig');
  for (const bounds of [null, undefined, {}, { x: 0, y: 0, w: 0, h: 0 }, { x: NaN, y: 3, w: -5, h: Infinity }, { x: Infinity, y: -Infinity, w: 10, h: 10 }]) {
    const g = miniGeometry(bounds);
    assert.ok(Number.isFinite(g.scale) && g.scale > 0, 'Maßstab');
    assert.ok(Number.isFinite(g.dx) && Number.isFinite(g.dy), 'Versatz');
    const back = toMap({ x: 90, y: 60 }, g);
    assert.ok(Number.isFinite(back.x) && Number.isFinite(back.y));
  }
});

test('viewRect: der Ausschnitt der Fläche als Rahmen in der Miniatur', () => {
  const bounds = { x: 0, y: 0, w: 3360, h: 2160 };
  const g = miniGeometry(bounds, { w: 180, h: 120 }, 6); // Maßstab 0,05, kein Versatz außer dem Rand
  // Zoom 1, nichts verschoben: die Fläche (800 × 600) zeigt die linke obere Ecke der Karte.
  const rect = viewRect({ zoom: 1, panX: 0, panY: 0 }, { w: 800, h: 600 }, g);
  near(rect.x, 6);
  near(rect.y, 6);
  near(rect.w, 40);
  near(rect.h, 30);
  // Zoom 0,5 und um (−400, −300) Bildschirmpunkte verschoben: Der Ausschnitt beginnt bei (800, 600) der Karte und ist doppelt so groß.
  const moved = viewRect({ zoom: 0.5, panX: -400, panY: -300 }, { w: 800, h: 600 }, g);
  near(moved.x, 6 + 40);
  near(moved.y, 6 + 30);
  near(moved.w, 80);
  near(moved.h, 60);
});

test('viewRect bleibt in der Miniatur: größer als die Karte füllt sie, weit daneben bleibt ein Strich am Rand', () => {
  const g = miniGeometry({ x: 0, y: 0, w: 3360, h: 2160 }, { w: 180, h: 120 }, 6);
  const all = viewRect({ zoom: 0.05, panX: 2000, panY: 2000 }, { w: 9000, h: 9000 }, g);
  assert.deepEqual(all, { x: 0, y: 0, w: 180, h: 120 });
  const away = viewRect({ zoom: 1, panX: -90000, panY: 0 }, { w: 800, h: 600 }, g);
  assert.equal(away.x, 180);
  assert.equal(away.w, 0);
  // Unbrauchbarer Zoom wirft nicht.
  const odd = viewRect({ zoom: 0, panX: 0, panY: 0 }, { w: 800, h: 600 }, g);
  assert.ok(Number.isFinite(odd.w) && Number.isFinite(odd.h));
});
