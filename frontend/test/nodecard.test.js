import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardContent, statusColor, MAX_SUBJECT_WIDTH, MAX_LABEL_WIDTH, createCardCache } from '../src/view/nodecard.js';
import { colorScale, tint } from '../src/view/coloring.js';
import { ICON_SIZE, ICON_GAP, ICON_SHAPES, BRANCH_COLORS, inkOn } from '../src/view/decor.js';
import { COLORS, ICONS } from '../src/model/decor.js';

// Ersatz für die Textmessung im Browser: 7 px je Zeichen.
const measure = (text) => [...text].length * 7;

const lookups = {
  statuses: { 1: { name: 'Neu', closed: false, position: 1 }, 2: { name: 'In Arbeit', closed: false, position: 2 }, 5: { name: 'Erledigt', closed: true, position: 5 } },
};
const issueNode = (data = {}, extra = {}) => ({
  key: 'i34', kind: 'issue', id: 34, parent: 'p1', children: [], extParent: null,
  data: { id: 34, subject: 'API entwerfen', status_id: 1, closed: false, ...data }, ...extra,
});
const projectNode = (extra = {}) => ({ key: 'p2', kind: 'project', id: 2, parent: 'p1', children: [], extParent: null, data: { id: 2, name: 'Alpha Backend' }, ...extra });
const line = (card, cls) => card.lines.find((l) => l.cls.split(' ').includes(cls));

test('Ticket: zeigt #ID und Betreff', () => {
  const card = cardContent(issueNode(), lookups, measure);
  assert.equal(line(card, 'wbs-id').text, '#34');
  assert.equal(line(card, 'wbs-subject').text, 'API entwerfen');
  assert.equal(card.title, '#34 API entwerfen');
});

test('Betreff steht rechts neben der Nummer', () => {
  const card = cardContent(issueNode(), lookups, measure);
  assert.ok(line(card, 'wbs-subject').x >= line(card, 'wbs-id').x + measure('#34'));
});

test('die Karte ist so breit wie ihr Inhalt plus Rand', () => {
  const card = cardContent(issueNode(), lookups, measure);
  const subject = line(card, 'wbs-subject');
  assert.ok(card.w >= subject.x + measure(subject.text));
  assert.ok(card.w <= subject.x + measure(subject.text) + 20);
  assert.ok(card.h >= 24);
});

test('langer Betreff wird gekürzt und endet auf …', () => {
  const card = cardContent(issueNode({ subject: 'Wort '.repeat(40) }), lookups, measure);
  const text = line(card, 'wbs-subject').text;
  assert.ok(text.endsWith('…'));
  assert.ok(measure(text) <= MAX_SUBJECT_WIDTH);
  assert.ok(measure(text) > MAX_SUBJECT_WIDTH - 20, 'nutzt die verfügbare Breite aus');
  assert.equal(card.title, `#34 ${'Wort '.repeat(40)}`.trimEnd());
});

test('Kürzen zerschneidet kein Emoji', () => {
  const text = line(cardContent(issueNode({ subject: '🚀'.repeat(80) }), lookups, measure), 'wbs-subject').text;
  assert.ok(text.endsWith('…'));
  assert.equal([...text.slice(0, -1)].every((ch) => ch === '🚀'), true);
});

test('Betreff mit HTML bleibt zeichengenau Text', () => {
  const subject = '<b>x</b> & "y"';
  assert.equal(line(cardContent(issueNode({ subject }), lookups, measure), 'wbs-subject').text, subject);
});

test('leerer Betreff ergibt eine gültige Karte', () => {
  const card = cardContent(issueNode({ subject: '' }), lookups, measure);
  assert.equal(line(card, 'wbs-subject').text, '');
  assert.ok(card.w > 0);
});

test('Farbstreifen folgt dem Status, erledigte sind grau', () => {
  assert.equal(cardContent(issueNode({ status_id: 1 }), lookups, measure).barColor, statusColor(lookups.statuses, 1));
  assert.notEqual(statusColor(lookups.statuses, 1), statusColor(lookups.statuses, 2));
  assert.equal(statusColor(lookups.statuses, 5), '#9aa0a6');
  assert.equal(statusColor(lookups.statuses, 999), '#9aa0a6');
});

test('Ticket mit Oberticket außerhalb trägt die Marke ↗ #ID', () => {
  const card = cardContent(issueNode({}, { extParent: 99 }), lookups, measure);
  assert.equal(line(card, 'wbs-ext').text, '↗ #99');
  assert.ok(card.w >= line(card, 'wbs-ext').x + measure('↗ #99'));
  assert.equal(line(cardContent(issueNode(), lookups, measure), 'wbs-ext'), undefined);
});

test('Projektknoten: Name, keine Nummer, kein Farbstreifen', () => {
  const card = cardContent(projectNode(), lookups, measure);
  assert.equal(card.kind, 'project');
  assert.equal(line(card, 'wbs-id'), undefined);
  assert.equal(line(card, 'wbs-name').text, 'Alpha Backend');
  assert.equal(card.barColor, null);
});

test('die Wurzel ist als solche gekennzeichnet und größer', () => {
  const root = cardContent(projectNode({ parent: null }), lookups, measure);
  const sub = cardContent(projectNode(), lookups, measure);
  assert.equal(root.kind, 'root');
  assert.ok(root.h > sub.h);
});

// --- Etappe 2: Zustände ---

test('neues Ticket: Pluszeichen statt Nummer, Zustand an der Karte', () => {
  const node = issueNode({ id: null, subject: 'Konzept' }, { key: 'n1', id: null, state: 'new', removed: false, held: null });
  const card = cardContent(node, lookups, measure);
  assert.equal(line(card, 'wbs-id').text, '+');
  assert.equal(card.title, 'Konzept');
  assert.equal(card.state, 'new');
  assert.equal(card.removed, false);
  assert.equal(card.held, false);
});

test('neues Ticket ohne Betreff behält eine Mindestbreite für die Eingabe', () => {
  const node = issueNode({ id: null, subject: '' }, { key: 'n1', id: null, state: 'new' });
  assert.ok(cardContent(node, lookups, measure).w >= 120);
});

test('geändertes, gelöschtes und zurückgehaltenes Ticket', () => {
  const changed = cardContent(issueNode({}, { state: 'changed', removed: false, held: null }), lookups, measure);
  assert.equal(changed.state, 'changed');
  const removed = cardContent(issueNode({}, { state: null, removed: true, held: null }), lookups, measure);
  assert.equal(removed.removed, true);
  const held = cardContent(issueNode({}, { state: 'changed', removed: false, held: { status: 'conflict' } }), lookups, measure);
  assert.equal(held.held, true);
});

test('unverändertes Ticket und Projekt: kein Zustand', () => {
  const card = cardContent(issueNode(), lookups, measure);
  assert.equal(card.state, null);
  assert.equal(card.removed, false);
  assert.equal(card.held, false);
  assert.equal(cardContent(projectNode(), lookups, measure).state, null);
});

test('Karte ist breit genug für die Marke geänderter Tickets', () => {
  const plain = cardContent(issueNode(), lookups, measure);
  const changed = cardContent(issueNode({}, { state: 'changed' }), lookups, measure);
  assert.equal(changed.w, plain.w); // die Marke sitzt auf der Ecke und braucht keinen Platz
});

// --- Karteninhalte zwischen zwei Zeichnungen wiederverwenden (Etappe 3) ---

function counting() {
  const calls = { count: 0 };
  const measureCounted = (text, style) => {
    calls.count += 1;
    return String(text).length * (style?.size ?? 10) * 0.6;
  };
  return { calls, measureCounted };
}
const CACHE_LOOKUPS = { statuses: { 1: { name: 'Neu', closed: false, position: 1 }, 5: { name: 'Erledigt', closed: true, position: 2 } } };
const cached = (id, extra = {}, flags = {}) => ({
  key: `i${id}`, kind: 'issue', parent: 'p1', state: null,
  data: { id, subject: `Ticket ${id}`, status_id: 1, closed: false, ...extra }, ...flags,
});

test('Kartenspeicher: unveränderte Knoten werden nicht neu gemessen', () => {
  const { calls, measureCounted } = counting();
  const cache = createCardCache(measureCounted);
  cache.begin(CACHE_LOOKUPS);
  const first = cache.get(cached(1), CACHE_LOOKUPS);
  const measured = calls.count;
  assert.ok(measured > 0);
  assert.equal(first.closed, false);

  cache.begin(CACHE_LOOKUPS);
  assert.equal(cache.get(cached(1), CACHE_LOOKUPS), first); // derselbe Inhalt, neues Knotenobjekt
  assert.equal(calls.count, measured);
});

test('Kartenspeicher: jede sichtbare Änderung ergibt einen neuen Inhalt', () => {
  const { measureCounted } = counting();
  const cache = createCardCache(measureCounted);
  cache.begin(CACHE_LOOKUPS);
  const first = cache.get(cached(1), CACHE_LOOKUPS);
  const variants = [
    cached(1, { subject: 'Anders' }), cached(1, { status_id: 5 }), cached(1, { closed: true }),
    cached(1, {}, { state: 'changed' }), cached(1, {}, { removed: true }), cached(1, {}, { held: { status: 'conflict' } }),
    cached(1, {}, { extParent: 99 }),
  ];
  for (const variant of variants) {
    cache.begin(CACHE_LOOKUPS);
    const card = cache.get(variant, CACHE_LOOKUPS);
    assert.notEqual(card, first);
    assert.deepEqual({ ...card, closed: undefined }, { ...cardContent(variant, CACHE_LOOKUPS, measureCounted), closed: undefined });
    cache.begin(CACHE_LOOKUPS);
    cache.get(cached(1), CACHE_LOOKUPS);
  }
  cache.begin(CACHE_LOOKUPS);
  assert.equal(cache.get(cached(1, { closed: true }), CACHE_LOOKUPS).closed, true);
});

test('Kartenspeicher: was eine Zeichnung lang nicht gebraucht wurde, fällt weg; neue Stammdaten leeren ihn', () => {
  const { calls, measureCounted } = counting();
  const cache = createCardCache(measureCounted);
  cache.begin(CACHE_LOOKUPS);
  const first = cache.get(cached(1), CACHE_LOOKUPS);
  cache.begin(CACHE_LOOKUPS);
  cache.get(cached(2), CACHE_LOOKUPS);
  cache.begin(CACHE_LOOKUPS);
  const before = calls.count;
  assert.notEqual(cache.get(cached(1), CACHE_LOOKUPS), first);
  assert.ok(calls.count > before);

  const fresh = { statuses: { ...CACHE_LOOKUPS.statuses } }; // nach dem Speichern kommt ein neuer Datenstand
  cache.begin(fresh);
  const again = calls.count;
  cache.get(cached(1), fresh);
  assert.ok(calls.count > again);
});

test('Kartenspeicher: Projektknoten', () => {
  const { measureCounted } = counting();
  const cache = createCardCache(measureCounted);
  const cachedProject = (name, parent = 'p1') => ({ key: 'p2', kind: 'project', parent, state: null, data: { id: 2, name } });
  cache.begin(CACHE_LOOKUPS);
  const first = cache.get(cachedProject('Lager'), CACHE_LOOKUPS);
  cache.begin(CACHE_LOOKUPS);
  assert.equal(cache.get(cachedProject('Lager'), CACHE_LOOKUPS), first);
  cache.begin(CACHE_LOOKUPS);
  assert.notEqual(cache.get(cachedProject('Halle'), CACHE_LOOKUPS), first);
  cache.begin(CACHE_LOOKUPS);
  assert.equal(cache.get(cachedProject('Halle', null), CACHE_LOOKUPS).kind, 'root');
});

// --- Einfärben und Projekt-Etikett ---

const COLOR_PAYLOAD = {
  statuses: lookups.statuses,
  trackers: { 1: { name: 'Fehler' }, 2: { name: 'Feature' } },
};

test('ohne Skala folgt die Farbe dem Status; die Karte nennt Streifen, Tönung, Rahmen und Eintrag', () => {
  const card = cardContent(issueNode({ status_id: 2 }), lookups, measure);
  assert.equal(card.barColor, statusColor(lookups.statuses, 2));
  assert.equal(card.tint, tint(card.barColor));
  assert.match(card.edge, /^#[0-9a-f]{6}$/);
  assert.notEqual(card.edge, card.tint);
  assert.equal(card.colorKey, '2');
});

test('mit Skala folgt die Farbe dem gewählten Feld', () => {
  const scale = colorScale('tracker_id', COLOR_PAYLOAD);
  const first = cardContent(issueNode({ tracker_id: 1 }), { ...lookups, scale }, measure);
  const other = cardContent(issueNode({ tracker_id: 2 }), { ...lookups, scale }, measure);
  assert.equal(first.barColor, scale.colorOf({ tracker_id: 1 }));
  assert.notEqual(first.barColor, other.barColor);
  assert.equal(other.tint, tint(other.barColor));
  assert.equal(other.colorKey, '2');
});

test('neues Ticket ohne Status: eigene Farbe, gehört zu keinem Eintrag', () => {
  const card = cardContent(issueNode({ id: null, status_id: null }, { key: 'n1', state: 'new' }), lookups, measure);
  assert.equal(card.barColor, '#c5ced8');
  assert.equal(card.colorKey, null);
});

test('Projektknoten bleiben neutral', () => {
  const scale = colorScale('tracker_id', COLOR_PAYLOAD);
  const card = cardContent(projectNode(), { ...lookups, scale }, measure);
  assert.equal(card.barColor, null);
  assert.equal(card.tint ?? null, null);
  assert.equal(card.colorKey ?? null, null);
});

test('Projekt-Etikett: steht hinter dem Betreff und macht die Karte breiter', () => {
  const plain = cardContent(issueNode(), lookups, measure);
  const card = cardContent(issueNode(), { ...lookups, labelOf: () => 'Lager' }, measure);
  assert.equal(plain.label, null);
  assert.equal(card.label.text, 'Lager');
  const subject = line(card, 'wbs-subject');
  assert.ok(card.label.x >= subject.x + measure(subject.text));
  assert.ok(card.label.w >= measure('Lager'));
  assert.ok(card.w >= card.label.x + card.label.w);
  assert.ok(card.w > plain.w);
  assert.ok(card.label.y >= 0 && card.label.y + card.label.h <= card.h);
});

test('Projekt-Etikett: steht hinter der Marke für ein Oberticket außerhalb', () => {
  const card = cardContent(issueNode({}, { extParent: 99 }), { ...lookups, labelOf: () => 'Lager' }, measure);
  const ext = line(card, 'wbs-ext');
  assert.ok(card.label.x >= ext.x + measure(ext.text));
});

test('Projekt-Etikett: Ein langer Name wird gekürzt', () => {
  const card = cardContent(issueNode(), { ...lookups, labelOf: () => 'Lager und Logistik Nordrhein-Westfalen' }, measure);
  assert.ok(card.label.text.endsWith('…'));
  assert.ok(measure(card.label.text) <= MAX_LABEL_WIDTH);
  assert.ok(card.title.includes('Lager und Logistik Nordrhein-Westfalen')); // der Tooltip nennt den ganzen Namen
});

test('Projekt-Etikett: Projektknoten tragen keines', () => {
  assert.equal(cardContent(projectNode(), { ...lookups, labelOf: () => 'Lager' }, measure).label ?? null, null);
});

test('Kartenspeicher: andere Farbe oder anderes Etikett ergibt einen neuen Inhalt', () => {
  const { calls, measureCounted } = counting();
  const cache = createCardCache(measureCounted);
  const byStatus = { ...COLOR_PAYLOAD, scale: colorScale('status_id', COLOR_PAYLOAD) };
  const byTracker = { ...COLOR_PAYLOAD, scale: colorScale('tracker_id', COLOR_PAYLOAD) };
  const node = () => cached(1, { tracker_id: 2 });

  cache.begin(byStatus);
  const first = cache.get(node(), byStatus);
  const measured = calls.count;
  const same = { ...COLOR_PAYLOAD, scale: colorScale('status_id', COLOR_PAYLOAD) }; // neue Skala, gleiche Farben
  cache.begin(same);
  assert.equal(cache.get(node(), same), first);
  assert.equal(calls.count, measured);

  cache.begin(byTracker);
  const recolored = cache.get(node(), byTracker);
  assert.notEqual(recolored, first);
  assert.equal(recolored.barColor, byTracker.scale.colorOf({ tracker_id: 2 }));

  const labelled = { ...byTracker, labelOf: () => 'Lager' };
  cache.begin(labelled);
  const withLabel = cache.get(node(), labelled);
  assert.notEqual(withLabel, recolored);
  assert.equal(withLabel.label.text, 'Lager');
});

// --- Etappe 5: Kartendichte, Summenzeile, Warnmarke ---

const ROLL = (extra = {}) => ({
  estimated: 24, spent: 10, done: 40, start: null, due: null, open: 3, total: 5, overdue: false, overbooked: false, own: false, ...extra,
});
const dense = (density, extra = {}) => ({
  ...lookups, density, locale: 'de', users: { 7: { name: 'Bob Brandt' } },
  rollupOf: () => ROLL(), warningsOf: () => [], ...extra,
});
const second = (card) => card.lines.filter((l) => l.cls.split(' ').includes('wbs-sum'));
const secondText = (card) => second(card).map((l) => l.text).join(' ');

test('Standard: Ein Ticket mit Unterknoten bekommt eine Summenzeile und einen Fortschrittsbalken', () => {
  const plain = cardContent(issueNode(), lookups, measure);
  const card = cardContent(issueNode(), dense('standard'), measure);
  assert.equal(secondText(card), 'Σ 10 / 24 h · 40 %');
  assert.ok(card.h > plain.h);
  assert.ok(second(card).every((l) => l.y > line(card, 'wbs-subject').y && l.y < card.h));
  assert.equal(card.progress.value, 40);
  assert.ok(card.progress.x >= 0 && card.progress.x + card.progress.w <= card.w && card.progress.y < card.h);
  // die Zeilen stehen nebeneinander, ohne sich zu überdecken
  const xs = second(card).map((l) => l.x);
  assert.deepEqual([...xs].sort((a, b) => a - b), xs);
  assert.equal(new Set(xs).size, xs.length);
});

test('Standard: Blätter bleiben einzeilig, ebenso alles ohne Angaben', () => {
  const plain = cardContent(issueNode(), lookups, measure);
  const leaf = cardContent(issueNode(), dense('standard', { rollupOf: () => ROLL({ own: true }) }), measure);
  assert.equal(leaf.h, plain.h);
  assert.equal(second(leaf).length, 0);
  assert.equal(leaf.progress, null);
  const empty = cardContent(issueNode(), dense('standard', { rollupOf: () => ROLL({ estimated: 0, spent: null, done: null }) }), measure);
  assert.equal(empty.h, plain.h);
  assert.equal(cardContent(issueNode(), dense('standard', { rollupOf: () => null }), measure).h, plain.h);
});

test('Kompakt: nie eine zweite Zeile', () => {
  const plain = cardContent(issueNode(), lookups, measure);
  const card = cardContent(issueNode(), dense('compact'), measure);
  assert.equal(card.h, plain.h);
  assert.equal(second(card).length, 0);
});

test('Die Karte ist so breit wie ihre längste Zeile', () => {
  const card = cardContent(issueNode({ subject: 'A' }), dense('standard'), measure);
  const last = second(card).at(-1);
  assert.ok(card.w >= last.x + measure(last.text));
});

test('Überbuchte Zeit ist in der Summenzeile markiert', () => {
  const card = cardContent(issueNode(), dense('standard', { rollupOf: () => ROLL({ spent: 30, overbooked: true }) }), measure);
  const flagged = second(card).filter((l) => l.cls.split(' ').includes('wbs-flag'));
  assert.deepEqual(flagged.map((l) => l.text), ['30 / 24 h']);
});

test('Ausführlich: Ein Blatt zeigt Zuständige, Fälligkeit, Schätzung und Fortschritt', () => {
  const data = { assigned_to_id: 7, due_date: '2026-12-31', estimated_hours: 8, done_ratio: 40 };
  const card = cardContent(issueNode(data), dense('detailed', { rollupOf: () => ROLL({ own: true, overdue: false }) }), measure);
  assert.equal(secondText(card), 'Bob Brandt · 31.12.2026 · 8 h · 40 %');
  assert.equal(card.progress.value, 40);
  const bare = cardContent(issueNode({ done_ratio: 0 }), dense('detailed', { rollupOf: () => ROLL({ own: true }) }), measure);
  assert.equal(secondText(bare), '0 %');
});

test('Ausführlich: Überfällige Fälligkeit ist markiert, ein langer Name gekürzt, Erledigtes steht auf 100 %', () => {
  const data = { assigned_to_id: 7, due_date: '2026-12-01', done_ratio: 20 };
  const look = dense('detailed', { rollupOf: () => ROLL({ own: true, overdue: true }), users: { 7: { name: 'Maximiliane von Hohenlohe-Langenburg' } } });
  const card = cardContent(issueNode(data), look, measure);
  assert.deepEqual(second(card).filter((l) => l.cls.split(' ').includes('wbs-flag')).map((l) => l.text), ['01.12.2026']);
  assert.ok(second(card)[0].text.endsWith('…'));
  const closed = cardContent(issueNode({ closed: true, status_id: 5, done_ratio: 20 }), dense('detailed', { rollupOf: () => ROLL({ own: true }) }), measure);
  assert.equal(secondText(closed), '100 %');
  assert.equal(closed.progress.value, 100);
});

test('Ausführlich: Ein Ticket mit Unterknoten zeigt die Summen des Asts', () => {
  const card = cardContent(issueNode({ assigned_to_id: 7 }), dense('detailed'), measure);
  assert.equal(secondText(card), 'Σ 10 / 24 h · 40 %');
});

test('Projektknoten tragen die Summe ihres Projekts, leere Projekte nichts', () => {
  const plain = cardContent(projectNode(), lookups, measure);
  const card = cardContent(projectNode(), dense('standard'), measure);
  assert.equal(secondText(card), 'Σ 10 / 24 h · 40 %');
  assert.ok(card.h > plain.h);
  assert.equal(line(card, 'wbs-name').text, 'Alpha Backend');
  const empty = cardContent(projectNode(), dense('standard', { rollupOf: () => ROLL({ estimated: 0, spent: null, done: null, total: 0, open: 0 }) }), measure);
  assert.equal(empty.h, plain.h);
});

test('Warnmarke: Zahl und Regeln der Warnungen am Ticket selbst, in jeder Dichte', () => {
  const plain = cardContent(issueNode(), dense('compact'), measure);
  assert.equal(plain.badge, null);
  for (const density of ['compact', 'standard', 'detailed']) {
    const card = cardContent(issueNode(), dense(density, { warningsOf: () => ['overdue', 'unassigned'] }), measure);
    assert.equal(card.badge.count, 2);
    assert.deepEqual(card.badge.rules, ['overdue', 'unassigned']);
    assert.ok(card.badge.x > line(card, 'wbs-subject').x);
    assert.ok(card.w >= card.badge.x + card.badge.w);
  }
  const wide = cardContent(issueNode(), dense('compact', { warningsOf: () => ['overdue'] }), measure);
  assert.ok(wide.w > plain.w);
  assert.equal(cardContent(projectNode(), dense('compact', { warningsOf: () => ['overdue'] }), measure).badge, null);
});

test('Zwischenspeicher: Dichte, Summen und Warnungen gehören zur Signatur', () => {
  const cache = createCardCache(measure);
  const node = issueNode();
  let look = dense('standard');
  cache.begin(look);
  const first = cache.get(node, look);
  cache.begin(look);
  assert.equal(cache.get(node, look), first);
  look = { ...look, rollupOf: () => ROLL({ done: 50 }) };
  cache.begin(look);
  const second2 = cache.get(node, look);
  assert.notEqual(second2, first);
  look = { ...look, warningsOf: () => ['stale'] };
  cache.begin(look);
  const third = cache.get(node, look);
  assert.notEqual(third, second2);
  look = { ...look, density: 'compact' };
  cache.begin(look);
  assert.notEqual(cache.get(node, look), third);
});

// --- Symbole (Etappe 6) ---

test('Symbole stehen hinter dem Betreff und vor der Warnmarke; die Karte wird je Symbol um Größe und Abstand breiter', () => {
  const warned = { ...lookups, warningsOf: () => ['overdue'] };
  const plain = cardContent(issueNode(), warned, measure);
  const card = cardContent(issueNode(), { ...warned, iconsOf: () => ['flag', 'star'] }, measure);
  assert.deepEqual(plain.icons, []);
  assert.equal(card.w, plain.w + 2 * (ICON_SIZE + ICON_GAP));
  assert.deepEqual(card.icons.map((icon) => icon.name), ['flag', 'star']);
  const subject = line(card, 'wbs-subject');
  assert.ok(card.icons[0].x >= subject.x + measure(subject.text));
  assert.equal(card.icons[1].x, card.icons[0].x + ICON_SIZE + ICON_GAP);
  assert.ok(card.badge.x >= card.icons[1].x + ICON_SIZE, 'die Warnmarke steht hinter den Symbolen');
  assert.ok(card.icons.every((icon) => icon.y >= 0 && icon.y + ICON_SIZE <= card.h));
});

test('Symbole: Projektknoten tragen sie hinter dem Namen, Gruppenknoten keine; Unbekanntes wird nicht gezeichnet', () => {
  const iconsOf = () => ['pin', 'skull', 'check'];
  const plain = cardContent(projectNode(), lookups, measure);
  const project = cardContent(projectNode(), { ...lookups, iconsOf }, measure);
  assert.deepEqual(project.icons.map((icon) => icon.name), ['pin', 'check']);
  assert.equal(project.w, plain.w + 2 * (ICON_SIZE + ICON_GAP));
  const name = line(project, 'wbs-name');
  assert.ok(project.icons[0].x >= name.x + measure(name.text));
  const group = { key: 'g:status_id:1', kind: 'group', id: null, parent: 'p1', children: [], data: { field: 'status_id', value: 1, name: 'Neu', count: 3 } };
  assert.deepEqual(cardContent(group, { ...lookups, iconsOf }, measure).icons, []);
});

test('Kartenspeicher: geänderte Symbole ergeben einen neuen Inhalt', () => {
  const cache = createCardCache(measure);
  const first = { ...lookups, iconsOf: () => ['flag'] };
  cache.begin(first);
  const before = cache.get(issueNode(), first);
  const same = { ...first, iconsOf: () => ['flag'] };
  cache.begin(same);
  assert.equal(cache.get(issueNode(), same), before);
  const twoIcons = { ...first, iconsOf: () => ['flag', 'pin'] };
  cache.begin(twoIcons);
  const after = cache.get(issueNode(), twoIcons);
  assert.notEqual(after, before);
  assert.equal(after.icons.length, 2);
});

test('Zu jeder Astfarbe und jedem Symbol des Modells gibt es einen Farbwert und eine Zeichnung', () => {
  assert.deepEqual(Object.keys(BRANCH_COLORS), COLORS);
  assert.deepEqual(Object.keys(ICON_SHAPES), ICONS);
  for (const color of Object.values(BRANCH_COLORS)) assert.match(color, /^#[0-9a-f]{6}$/);
  for (const parts of Object.values(ICON_SHAPES)) {
    assert.ok(parts.length > 0);
    for (const part of parts) {
      assert.equal(typeof part.d, 'string');
      assert.ok(part.fill || part.stroke, 'jeder Teil trägt seine Farbe im Element');
    }
  }
});

test('Fehlt das Oberticket wegen der Ladegrenze, trägt das Ticket ⋯ #ID statt ↗ #ID', () => {
  const outside = cardContent(issueNode({}, { extParent: 99 }), lookups, measure);
  const omitted = cardContent(issueNode({}, { extParent: 99, extOmitted: 'closed' }), lookups, measure);
  assert.equal(line(omitted, 'wbs-ext').text, '⋯ #99');
  assert.deepEqual(outside.ext, { id: 99, omitted: null });
  assert.deepEqual(omitted.ext, { id: 99, omitted: 'closed' });
  assert.equal(cardContent(issueNode(), lookups, measure).ext, null);
  // Der Zwischenspeicher hält beide auseinander.
  const cache = createCardCache(measure);
  cache.begin(lookups);
  const first = cache.get(issueNode({}, { extParent: 99 }), lookups);
  cache.begin(lookups);
  assert.equal(line(cache.get(issueNode({}, { extParent: 99, extOmitted: 'cut' }), lookups), 'wbs-ext').text, '⋯ #99');
  assert.equal(line(first, 'wbs-ext').text, '↗ #99');
});

// Kontrast nach WCAG zwischen zwei Farben (#rrggbb).
const contrast = (a, b) => {
  const light = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('inkOn: die Schrift auf einer Astfarbe ist auf jeder gut lesbar (Kontrast mindestens 4,5:1)', () => {
  for (const [name, color] of Object.entries(BRANCH_COLORS)) {
    const ink = inkOn(color);
    assert.match(ink, /^#(ffffff|000000)$/);
    assert.ok(contrast(ink, color) >= 4.5, `${name}: ${contrast(ink, color).toFixed(2)}`);
  }
  assert.equal(inkOn('#c9a227'), '#000000'); // Gelb: dunkle Schrift
  assert.equal(inkOn('#8259c9'), '#ffffff'); // Violett: helle
  assert.equal(inkOn('#000000'), '#ffffff');
  assert.equal(inkOn('#ffffff'), '#000000');
  assert.equal(inkOn('unsinn'), '#ffffff'); // Unbekanntes: wie bisher
});
