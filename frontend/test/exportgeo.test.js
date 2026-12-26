import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  MARGIN, MAX_SIDE, MAX_PIXELS, PAPERS, PAGE_MARGIN,
  mapArea, viewArea, pngScale, reducedHint, pageBox, fileName, legendBlock, composePage, normalizeExportOptions,
} from '../src/export/geometry.js';

// Ersatz für die Textmessung: 6 px je Zeichen.
const measure = (text) => [...String(text)].length * 6;

test('Festgelegte Maße', () => {
  assert.equal(MARGIN, 24);
  assert.equal(MAX_SIDE, 16384);
  assert.equal(MAX_PIXELS, 64e6);
  assert.equal(PAGE_MARGIN, 10);
  assert.deepEqual(PAPERS, { a4: [210, 297], a3: [297, 420], letter: [215.9, 279.4] });
});

test('mapArea: die ganze Karte mit Rand; ohne Ausdehnung eine kleine leere Fläche', () => {
  assert.deepEqual(mapArea({ x: -100, y: -50, w: 400, h: 300 }), { x: -124, y: -74, w: 448, h: 348 });
  const empty = mapArea(null);
  assert.ok(empty.w > 0 && empty.h > 0);
  assert.ok(Number.isFinite(mapArea({ x: Infinity, y: 0, w: NaN, h: 3 }).w));
});

test('viewArea: der Ausschnitt der Fläche in Koordinaten der Karte', () => {
  assert.deepEqual(viewArea({ zoom: 2, panX: 100, panY: -40 }, { width: 800, height: 600 }), { x: -50, y: 20, w: 400, h: 300 });
  assert.deepEqual(viewArea({ zoom: 1, panX: 0, panY: 0 }, { width: 800, height: 600 }), { x: 0, y: 0, w: 800, h: 600 });
  // Unbrauchbare Werte ergeben trotzdem eine Fläche.
  const odd = viewArea({ zoom: 0, panX: NaN, panY: 0 }, { width: 0, height: 0 });
  assert.ok(odd.w > 0 && odd.h > 0 && Number.isFinite(odd.x));
});

test('pngScale: gewünschte Auflösung, solange das Bild in die Grenzen passt', () => {
  assert.deepEqual(pngScale(1000, 500, 3), { scale: 3, reduced: false });
  assert.deepEqual(pngScale(1000, 500, 1), { scale: 1, reduced: false });
  assert.deepEqual(pngScale(1000, 500, 'x'), { scale: 1, reduced: false });
  assert.deepEqual(pngScale(1000, 500, 9), { scale: 3, reduced: false }); // mehr als dreifach gibt es nicht
});

test('pngScale: zu große Bilder bekommen weniger Auflösung – keine Seite über der Grenze, nicht zu viele Pixel', () => {
  const wide = pngScale(10000, 500, 3);
  assert.equal(wide.reduced, true);
  assert.ok(wide.scale < 3 && wide.scale > 1);
  assert.ok(Math.ceil(10000 * wide.scale) <= MAX_SIDE);
  const big = pngScale(9000, 9000, 2);
  assert.equal(big.reduced, true);
  assert.ok(Math.ceil(9000 * big.scale) * Math.ceil(9000 * big.scale) <= MAX_PIXELS);
  // Selbst einfach ist zu groß: Es wird verkleinert statt abgebrochen.
  const huge = pngScale(40000, 30000, 1);
  assert.ok(huge.scale < 1 && huge.scale > 0);
  assert.ok(Math.ceil(40000 * huge.scale) <= MAX_SIDE);
  assert.ok(Math.ceil(40000 * huge.scale) * Math.ceil(30000 * huge.scale) <= MAX_PIXELS);
});

test('pageBox: Blatt und bedruckbare Fläche in Millimetern', () => {
  assert.deepEqual(pageBox('a3', 'landscape'), { width: 420, height: 297, innerWidth: 400, innerHeight: 277 });
  assert.deepEqual(pageBox('a4', 'portrait'), { width: 210, height: 297, innerWidth: 190, innerHeight: 277 });
  assert.deepEqual(pageBox('letter', 'landscape'), { width: 279.4, height: 215.9, innerWidth: 259.4, innerHeight: 195.9 });
  assert.deepEqual(pageBox('quatsch', 'schief'), pageBox('a4', 'landscape'));
});

test('fileName: Kennung, Tag und Endung; Fremdes fällt aus der Kennung', () => {
  assert.equal(fileName('alpha-backend', '2026-12-22', 'png'), 'attowbs-alpha-backend-2026-12-22.png');
  assert.equal(fileName('../x y', '2026-12-22', 'svg'), 'attowbs-xy-2026-12-22.svg');
  assert.equal(fileName('', '2026-12-22', 'svg'), 'attowbs-karte-2026-12-22.svg');
  assert.equal(fileName('alpha', 'heute', 'png'), 'attowbs-alpha.png');
});

test('normalizeExportOptions: Vorgaben, und nur bekannte Werte bleiben', () => {
  const defaults = { format: 'png', area: 'all', scale: 2, paper: 'a4', orientation: 'landscape', legend: true, title: true, date: true };
  assert.deepEqual(normalizeExportOptions(null), defaults);
  assert.deepEqual(normalizeExportOptions({ format: 'exe', area: 7, scale: 99, paper: 'b5', orientation: 'x', legend: 'ja', title: 0, date: null }), defaults);
  assert.deepEqual(
    normalizeExportOptions({ format: 'pdf', area: 'view', scale: 3, paper: 'a3', orientation: 'portrait', legend: false, title: false, date: false, mehr: 1 }),
    { format: 'pdf', area: 'view', scale: 3, paper: 'a3', orientation: 'portrait', legend: false, title: false, date: false },
  );
});

const LEGEND = {
  title: 'Status',
  entries: [{ key: '1', label: 'Neu', color: '#3b7dd8', count: 12 }, { key: '2', label: 'In Bearbeitung', color: '#e0802b', count: 3 }],
  warningsTitle: 'Warnungen',
  warnings: [{ key: 'warn:unassigned', label: 'Ohne Zuständige', count: 4 }],
};

test('legendBlock: Überschrift, Einträge mit Farbe und Zahl, darunter die Warnungen – untereinander, nichts überlappt', () => {
  const block = legendBlock(LEGEND, measure);
  assert.deepEqual(block.items.map((item) => item.kind), ['title', 'entry', 'entry', 'title', 'warning']);
  assert.deepEqual(block.items.map((item) => item.text), ['Status', 'Neu', 'In Bearbeitung', 'Warnungen', 'Ohne Zuständige']);
  assert.equal(block.items[1].color, '#3b7dd8');
  assert.equal(block.items[2].count, 3);
  for (let i = 1; i < block.items.length; i += 1) assert.ok(block.items[i].y > block.items[i - 1].y);
  assert.ok(block.h >= block.items.at(-1).y);
  const widest = measure('In Bearbeitung') + measure('3');
  assert.ok(block.w >= widest, 'breit genug für den längsten Eintrag mit seiner Zahl');
  assert.ok(block.items.every((item) => item.x >= 0 && item.x < block.w));
});

test('legendBlock: ohne Warnungen kein zweiter Block; ohne Einträge und Warnungen keine Legende', () => {
  const block = legendBlock({ ...LEGEND, warnings: [] }, measure);
  assert.deepEqual(block.items.map((item) => item.kind), ['title', 'entry', 'entry']);
  assert.equal(legendBlock({ title: 'Status', entries: [], warnings: [] }, measure), null);
  assert.equal(legendBlock(null, measure), null);
});

const AREA = { x: -200, y: -100, w: 600, h: 400 };

test('composePage: ohne Kopf und Legende ist die Seite die Fläche', () => {
  const page = composePage({ area: AREA }, measure);
  assert.deepEqual(page, { width: 600, height: 400, map: { x: 0, y: 0 }, header: null, legend: null });
});

test('composePage: die Kopfzeile steht über der Karte; Titel links, Datum rechts', () => {
  const page = composePage({ area: AREA, title: 'Haupt', date: '22.12.2026' }, measure);
  assert.equal(page.header.title, 'Haupt');
  assert.equal(page.header.date, '22.12.2026');
  assert.ok(page.map.y > page.header.y, 'die Karte beginnt unter der Kopfzeile');
  assert.equal(page.height, 400 + page.map.y);
  assert.equal(page.width, 600);
  assert.equal(page.map.x, 0);
  // Nur eines von beiden geht auch.
  assert.equal(composePage({ area: AREA, date: '22.12.2026' }, measure).header.title, '');
  assert.equal(composePage({ area: AREA, title: 'Haupt' }, measure).header.date, '');
});

test('composePage: die Legende steht links unter der Kopfzeile, die Karte rückt daneben', () => {
  const block = legendBlock(LEGEND, measure);
  const page = composePage({ area: AREA, title: 'Haupt', date: '22.12.2026', legend: block }, measure);
  assert.equal(page.legend.block, block);
  assert.ok(page.legend.y > page.header.y);
  assert.ok(page.map.x >= page.legend.x + block.w, 'die Karte beginnt rechts der Legende');
  assert.equal(page.width, page.map.x + 600);
  assert.ok(page.height >= page.legend.y + block.h, 'eine hohe Legende verlängert die Seite');
  const tall = composePage({ area: { ...AREA, h: 20 }, legend: block }, measure);
  assert.ok(tall.height >= tall.legend.y + block.h);
});

test('composePage: eine schmale Karte wird für einen langen Titel breiter', () => {
  const title = 'Ein sehr langer Projektname, der breiter ist als die Karte';
  const page = composePage({ area: { ...AREA, w: 100 }, title, date: '22.12.2026' }, measure);
  assert.ok(page.width > 100);
});

test('pngScale: Mit einer kleineren Grenze für die Fläche (zweiter Anlauf) sinkt die Auflösung weiter', () => {
  assert.deepEqual(pngScale(1000, 500, 3, 16e6), { scale: 3, reduced: false });
  const small = pngScale(5000, 4000, 2, 16e6);
  assert.equal(small.reduced, true);
  assert.ok(Math.ceil(5000 * small.scale) * Math.ceil(4000 * small.scale) <= 16e6);
  assert.ok(small.scale > 0.85 && small.scale < pngScale(5000, 4000, 2).scale);
  // Unsinn als Grenze zählt nicht.
  assert.deepEqual(pngScale(5000, 4000, 2, 'x'), pngScale(5000, 4000, 2));
  assert.deepEqual(pngScale(5000, 4000, 2, -1), pngScale(5000, 4000, 2));
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('viewArea: ein unbrauchbarer Zoom zählt als 100 % – nie NaN', () => {
  assert.deepEqual(viewArea({ zoom: NaN, panX: 10, panY: 20 }, { width: 800, height: 600 }), { x: -10, y: -20, w: 800, h: 600 });
  assert.deepEqual(viewArea({ zoom: undefined, panX: 0, panY: 0 }, { width: 800, height: 600 }), { x: 0, y: 0, w: 800, h: 600 });
  assert.deepEqual(viewArea({ zoom: -2, panX: 0, panY: 0 }, { width: 800, height: 600 }), { x: 0, y: 0, w: 800, h: 600 });
  assert.deepEqual(viewArea({ zoom: Infinity, panX: 0, panY: 0 }, { width: 800, height: 600 }), { x: 0, y: 0, w: 800, h: 600 });
});

test('pngScale: unbrauchbare Maße enden mit einem Ergebnis statt nie', () => {
  for (const [width, height] of [[NaN, 500], [500, NaN], [0, 0], [-5, 100], [Infinity, 100], [undefined, 100]]) {
    const { scale, reduced } = pngScale(width, height, 2);
    assert.ok(Number.isFinite(scale) && scale > 0, `${width} × ${height} → ${scale}`);
    assert.equal(typeof reduced, 'boolean');
  }
  assert.deepEqual(pngScale(NaN, 500, 2), { scale: 2, reduced: false }); // ein Bild ohne Breite ist ein Pixel breit
});

test('Hinweis zur verringerten Auflösung: nie dieselbe Zahl wie gewünscht; sehr kleine Bilder verweisen auf SVG und PDF', () => {
  assert.deepEqual(reducedHint(2.4, 3), { key: 'export.reduced', vars: { percent: 240, wanted: 300 } });
  // Knapp unter dem Gewünschten: abgerundet, damit nicht „300 % statt 300 %“ dasteht.
  assert.deepEqual(reducedHint(2.999, 3), { key: 'export.reduced', vars: { percent: 299, wanted: 300 } });
  assert.deepEqual(reducedHint(1, 2), { key: 'export.reduced', vars: { percent: 100, wanted: 200 } });
  // Kleiner als auf dem Bildschirm: Das Bild wird unscharf – SVG und PDF bleiben scharf.
  assert.deepEqual(reducedHint(0.62, 1), { key: 'export.reduced_small', vars: { percent: 62, wanted: 100 } });
  assert.deepEqual(reducedHint(0.004, 3), { key: 'export.reduced_small', vars: { percent: 1, wanted: 300 } });
});

// --- Abschlussprüfung nach Etappe 9 ---

test('pngScale: eine Flächengrenze unter einem Bildpunkt zählt nicht – die Suche endete sonst nie', () => {
  // In einem eigenen Prozess mit Zeitgrenze: Ein Rückfall hielte sonst den ganzen Testlauf an.
  const source = `import { pngScale } from ${JSON.stringify(new URL('../src/export/geometry.js', import.meta.url).href)};
    console.log(JSON.stringify([pngScale(5, 5, 3, 0.5), pngScale(5000, 4000, 2, 0.999), pngScale(5, 5, 3, 1)]));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, 0, `pngScale endet nicht (${run.signal ?? run.stderr})`);
  const [tiny, below, one] = JSON.parse(run.stdout);
  assert.deepEqual(tiny, pngScale(5, 5, 3));          // wie ohne eigene Grenze
  assert.deepEqual(below, pngScale(5000, 4000, 2));
  assert.deepEqual(one, { scale: 0.2, reduced: true }); // ein Bildpunkt ist die kleinste Grenze, die gilt
});

test('Hinweis zur verringerten Auflösung: Die Prozentzahl stimmt für jede dreistellige Auflösung', () => {
  // 1,15 × 100 ergibt im Rechner 114,99999999999999 – gezeigt wird trotzdem 115 %.
  assert.equal(reducedHint(1.15, 2).vars.percent, 115);
  assert.equal(reducedHint(0.57, 1).vars.percent, 57);
  assert.equal(reducedHint(2.3, 3).vars.percent, 230);
  for (let thousandths = 1; thousandths <= 3000; thousandths += 1) {
    assert.equal(reducedHint(thousandths / 1000, 3).vars.percent, Math.max(1, Math.floor(thousandths / 10)), `Auflösung ${thousandths / 1000}`);
  }
});
