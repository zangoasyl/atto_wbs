// Astfarbe und Symbole in der Auflage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyOverlay } from '../src/model/overlay.js';
import {
  COLORS, ICONS, MAX_ICONS, decorFor, setColor, toggleIcon, clearIcons, canAddIcon, branchColors,
  decorChangedKeys, decorChanges, discardDecor, dropDecorKeys, rebaseDecor, carryOnDecor,
} from '../src/model/decor.js';
import { P, I, payloadOf, treeOf } from './fixtures.js';

//   10 ─ 11 ─ 12      30
const data = (nodes = {}) => ({
  ...payloadOf([P(1), P(2, 1)], [I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 11 }), I(30), I(20, { project_id: 2 })]),
  layout: { can_save: true, nodes, frames: [] },
});
const D = (extra = {}) => ({ parent: null, pos: null, side: null, rank: null, ...extra });
const all = () => true;

test('Palette und Symbole: dieselben Namen wie am Server', () => {
  assert.deepEqual(COLORS, ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'violet', 'pink', 'grey']);
  assert.deepEqual(ICONS, ['flag', 'star', 'question', 'attention', 'check', 'clock', 'idea', 'risk', 'lock', 'pin']);
  assert.equal(MAX_ICONS, 3);
});

test('decorFor: der geladene Stand, überlagert von der Auflage; ohne Eintrag keine Farbe und keine Symbole', () => {
  const payload = data({ i10: D({ color: 'red', icons: ['flag'] }), i11: { parent: 'i10', pos: [80, 20], side: null, rank: null } });
  assert.deepEqual(decorFor(payload, emptyOverlay(), 'i10'), { color: 'red', icons: ['flag'] });
  assert.deepEqual(decorFor(payload, emptyOverlay(), 'i11'), { color: null, icons: [] });
  assert.deepEqual(decorFor(payload, emptyOverlay(), 'i999'), { color: null, icons: [] });
  const overlay = { ...emptyOverlay(), decor: { i10: { color: null }, i11: { icons: ['star', 'pin'] } } };
  assert.deepEqual(decorFor(payload, overlay, 'i10'), { color: null, icons: ['flag'] });
  assert.deepEqual(decorFor(payload, overlay, 'i11'), { color: null, icons: ['star', 'pin'] });
  // Kartendaten ohne Anordnung (ältere Fassung) stören nicht.
  assert.deepEqual(decorFor(payloadOf([P(1)], [I(10)]), emptyOverlay(), 'i10'), { color: null, icons: [] });
});

test('setColor: für alle genannten Knoten; gemerkt wird nur, was vom geladenen Stand abweicht', () => {
  const payload = data({ i10: D({ color: 'red' }) });
  const colored = setColor(emptyOverlay(), payload, ['i10', 'i11', 'p1'], 'blue');
  assert.deepEqual(colored.decor, { i10: { color: 'blue' }, i11: { color: 'blue' }, p1: { color: 'blue' } });
  const back = setColor(colored, payload, ['i10', 'i11'], 'red');
  assert.deepEqual(back.decor, { i11: { color: 'red' }, p1: { color: 'blue' } }); // i10 steht wieder wie geladen
  assert.deepEqual(setColor(back, payload, ['i11', 'p1'], null).decor, {});
});

test('setColor: ändert sich nichts, bleibt die Auflage dieselbe; unbekannte Farben gibt es nicht', () => {
  const payload = data({ i10: D({ color: 'red' }) });
  const overlay = emptyOverlay();
  assert.equal(setColor(overlay, payload, ['i10'], 'red'), overlay);
  assert.equal(setColor(overlay, payload, ['i11'], null), overlay);
  assert.equal(setColor(overlay, payload, ['i11'], 'magenta'), overlay);
  assert.equal(setColor(overlay, payload, [], 'blue'), overlay);
});

test('toggleIcon: setzt das Symbol bei allen, die es nicht tragen – tragen es alle, nimmt es das Symbol weg', () => {
  const payload = data({ i10: D({ icons: ['flag'] }) });
  const added = toggleIcon(emptyOverlay(), payload, ['i10', 'i11'], 'flag');
  assert.deepEqual(added.decor, { i11: { icons: ['flag'] } });
  const removed = toggleIcon(added, payload, ['i10', 'i11'], 'flag');
  assert.deepEqual(removed.decor, { i10: { icons: [] } });
  const more = toggleIcon(emptyOverlay(), payload, ['i10'], 'star');
  assert.deepEqual(decorFor(payload, more, 'i10').icons, ['flag', 'star']); // in der Reihenfolge des Vergebens
});

test('toggleIcon: höchstens drei Symbole – volle Knoten bleiben, wie sie sind', () => {
  const payload = data({ i10: D({ icons: ['flag', 'star', 'pin'] }), i11: D({ icons: ['flag'] }) });
  const overlay = toggleIcon(emptyOverlay(), payload, ['i10', 'i11'], 'check');
  assert.deepEqual(overlay.decor, { i11: { icons: ['flag', 'check'] } });
  assert.equal(toggleIcon(emptyOverlay(), payload, ['i10'], 'check').decor.i10, undefined);
  assert.equal(canAddIcon(payload, emptyOverlay(), ['i10'], 'check'), false);
  assert.equal(canAddIcon(payload, emptyOverlay(), ['i10', 'i11'], 'check'), true);
  assert.equal(canAddIcon(payload, emptyOverlay(), ['i10'], 'flag'), true); // abwählen geht immer
  const overlayUnknown = emptyOverlay();
  assert.equal(toggleIcon(overlayUnknown, payload, ['i11'], 'skull'), overlayUnknown);
});

test('clearIcons nimmt alle Symbole weg', () => {
  const payload = data({ i10: D({ icons: ['flag', 'star'] }) });
  const overlay = toggleIcon(emptyOverlay(), payload, ['i11'], 'pin');
  assert.deepEqual(clearIcons(overlay, payload, ['i10', 'i11', 'i12']).decor, { i10: { icons: [] } });
  const empty = emptyOverlay();
  assert.equal(clearIcons(empty, payload, ['i12']), empty);
});

test('branchColors: die Farbe vererbt sich nach unten bis zum nächsten Knoten mit eigener Farbe', () => {
  const payload = data({ i10: D({ color: 'red' }), i12: D({ color: 'blue' }) });
  const tree = treeOf(payload);
  const colors = branchColors(tree, (key) => decorFor(payload, emptyOverlay(), key).color);
  assert.equal(colors.get('i10'), 'red');
  assert.equal(colors.get('i11'), 'red');
  assert.equal(colors.get('i12'), 'blue');
  assert.equal(colors.has('i30'), false);
  assert.equal(colors.has('p1'), false);
  // Eine Farbe an der Mitte gilt für die ganze Karte.
  const rooted = branchColors(tree, (key) => (key === 'p1' ? 'green' : null));
  assert.deepEqual([rooted.get('p1'), rooted.get('i30'), rooted.get('i20'), rooted.get('p2')], ['green', 'green', 'green', 'green']);
});

test('branchColors: sehr tiefe Ketten ohne Rekursion', () => {
  const issues = [];
  for (let id = 1; id <= 3000; id++) issues.push(I(id, { parent_id: id > 1 ? id - 1 : null }));
  const tree = treeOf(payloadOf([P(1)], issues));
  assert.equal(branchColors(tree, (key) => (key === 'i1' ? 'teal' : null)).get('i3000'), 'teal');
});

test('decorChanges: was an den Server geht – nur Abweichendes, neue Tickets warten, Verschwundenes fällt weg', () => {
  const payload = data({ i10: D({ color: 'red', icons: ['flag'] }) });
  const overlay = { ...emptyOverlay(), decor: {
    i10: { color: null, icons: ['flag'] }, i11: { icons: ['star'] }, n1: { color: 'blue' }, i999: { color: 'blue' }, i12: { color: null },
  } };
  const exists = (key) => key !== 'i999';
  assert.deepEqual(decorChanges(payload, overlay, exists), { i10: { color: null }, i11: { icons: ['star'] } });
  assert.deepEqual(decorChangedKeys(payload, overlay, exists), ['i10', 'i11', 'n1']);
  assert.deepEqual(decorChanges(payload, emptyOverlay(), all), {});
});

test('discardDecor und dropDecorKeys', () => {
  const payload = data();
  const overlay = setColor(emptyOverlay(), payload, ['i10', 'i11'], 'blue');
  assert.deepEqual(dropDecorKeys(overlay, ['i10', 'i404']).decor, { i11: { color: 'blue' } });
  assert.deepEqual(discardDecor(overlay).decor, {});
  const empty = emptyOverlay();
  assert.equal(discardDecor(empty), empty);
  assert.equal(dropDecorKeys(empty, ['i10']), empty);
});

test('rebaseDecor: neue Schlüssel werden zu Nummern; was jetzt so gespeichert ist oder nicht mehr existiert, fällt weg', () => {
  const payload = data({ i101: D({ color: 'blue' }), i10: D({ color: 'red' }) });
  const decor = { n1: { color: 'blue', icons: ['pin'] }, i10: { color: 'red' }, i11: { color: 'green' }, i999: { color: 'green' } };
  const renamed = (key) => (key === 'n1' ? 'i101' : key);
  assert.deepEqual(rebaseDecor(decor, payload, renamed, (key) => key !== 'i999'), { i101: { icons: ['pin'] }, i11: { color: 'green' } });
  assert.deepEqual(rebaseDecor(undefined, payload), {});
});

// --- Offener Ausgang: Was hinausging, steht vielleicht schon in Redmine ---

test('carryOnDecor: Angekommene Farbe oder Symbole, die inzwischen zurückgenommen sind, werden zur Änderung zurück auf den Wert davor', () => {
  // Gesendet, wie es an den Server geht: Farbe und Symbole stehen im Eintrag des Knotens, auch neben einem Platz.
  const was = { i10: D({ color: 'blue' }), i11: D({ icons: ['flag'] }) };
  const sent = { i10: { color: 'red' }, i11: { icons: ['flag', 'star'] }, i30: { parent: 'p1', pos: [80, 20], color: 'green', icons: ['pin'] }, i12: null };
  const arrived = data({
    i10: D({ color: 'red' }), i11: D({ icons: ['flag', 'star'] }), i30: { parent: 'p1', pos: [80, 20], side: null, rank: null, color: 'green', icons: ['pin'] },
  });
  // Alles zurückgenommen.
  assert.deepEqual(carryOnDecor(emptyOverlay(), sent, was, arrived).decor, { i10: { color: 'blue' }, i11: { icons: ['flag'] }, i30: { color: null, icons: [] } });
  // Behalten oder weitergeändert: Die Auflage sagt schon, was gelten soll.
  const kept = { ...emptyOverlay(), decor: { i10: { color: 'red' }, i11: { icons: ['flag', 'star'] }, i30: { color: 'pink', icons: ['pin'] } } };
  assert.equal(carryOnDecor(kept, sent, was, arrived), kept);
  // Je Feld: Die Farbe von i30 behalten, seine Symbole zurückgenommen.
  const half = { ...emptyOverlay(), decor: { i30: { color: 'green' } } };
  assert.deepEqual(carryOnDecor(half, { i30: sent.i30 }, was, arrived).decor, { i30: { color: 'green', icons: [] } });
  // Nicht angekommen, oder jemand anderes hat inzwischen anders gestaltet: nichts zu tun.
  const untouched = emptyOverlay();
  assert.equal(carryOnDecor(untouched, sent, was, data(was)), untouched);
  assert.equal(carryOnDecor(untouched, { i10: sent.i10 }, was, data({ i10: D({ color: 'teal' }) })), untouched);
  // Ohne Vermerk bleibt alles, wie es ist.
  assert.equal(carryOnDecor(untouched, undefined, undefined, arrived), untouched);
});
