// Rahmen in der Auflage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyOverlay } from '../src/model/overlay.js';
import {
  MAX_LABEL, framesFor, addFrame, updateFrame, removeFrame, framesOf, frameChangedKeys, frameChanges,
  discardFrames, dropFrameKeys, adoptFrames, rebaseFrames, settleSentFrames, matchCreatedFrames, carryOnFrames,
} from '../src/model/frames.js';
import { P, I, payloadOf } from './fixtures.js';

const F = (id, extra = {}) => ({ id, label: `Rahmen ${id}`, color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'], ...extra });
const data = (frames = []) => ({
  ...payloadOf([P(1)], [I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 11 }), I(30)]),
  layout: { can_save: true, nodes: {}, frames },
});
const all = () => true;
const body = ({ label, color, kind, nodes }) => ({ label, color, kind, nodes });

test('framesFor: die geladenen Rahmen unter f<Nummer>, überlagert von der Auflage; neue hinten', () => {
  const payload = data([F(4), F(7, { kind: 'branch', nodes: ['i30'] })]);
  assert.deepEqual(framesFor(payload, emptyOverlay()).map((frame) => frame.key), ['f4', 'f7']);
  assert.deepEqual(framesFor(payload, emptyOverlay())[0], { key: 'f4', label: 'Rahmen 4', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] });
  let { overlay, key } = addFrame(emptyOverlay(), { kind: 'branch', nodes: ['i12'] });
  assert.equal(key, 'x1');
  overlay = updateFrame(overlay, payload, 'f4', { label: 'Neu' });
  overlay = removeFrame(overlay, payload, 'f7');
  assert.deepEqual(framesFor(payload, overlay), [
    { key: 'f4', label: 'Neu', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] },
    { key: 'x1', label: '', color: 'blue', kind: 'branch', nodes: ['i12'] },
  ]);
  assert.deepEqual(framesFor(payloadOf([P(1)], []), emptyOverlay()), []); // Kartendaten ohne Rahmen
});

test('addFrame: zählt die Schlüssel weiter, ohne doppelte Mitglieder; ohne Mitglieder entsteht nichts', () => {
  const first = addFrame(emptyOverlay(), { kind: 'nodes', nodes: ['i10', 'i30', 'i10'], color: 'red', label: 'A' });
  assert.deepEqual(first.overlay.frames, { x1: { label: 'A', color: 'red', kind: 'nodes', nodes: ['i10', 'i30'] } });
  const second = addFrame(first.overlay, { kind: 'branch', nodes: ['i11'] });
  assert.equal(second.key, 'x2');
  assert.equal(second.overlay.frameSeq, 2);
  const empty = emptyOverlay();
  assert.deepEqual(addFrame(empty, { kind: 'nodes', nodes: [] }), { overlay: empty, key: null });
  assert.deepEqual(addFrame(empty, { kind: 'branch', nodes: ['i10', 'i11'] }), { overlay: empty, key: null });
  assert.deepEqual(addFrame(empty, { kind: 'kreis', nodes: ['i10'] }), { overlay: empty, key: null });
});

test('updateFrame: Beschriftung (gekürzt auf 60 Zeichen, ohne Rand) und Farbe; zurück auf den geladenen Stand ist keine Änderung', () => {
  const payload = data([F(4)]);
  const changed = updateFrame(emptyOverlay(), payload, 'f4', { label: `  ${'a'.repeat(70)}  `, color: 'green' });
  assert.equal(changed.frames.f4.label, 'a'.repeat(MAX_LABEL));
  assert.equal(changed.frames.f4.color, 'green');
  assert.deepEqual(updateFrame(changed, payload, 'f4', { label: 'Rahmen 4', color: 'blue' }).frames, {});
  const overlay = emptyOverlay();
  assert.equal(updateFrame(overlay, payload, 'f4', { label: 'Rahmen 4' }), overlay);
  assert.equal(updateFrame(overlay, payload, 'f4', { color: 'magenta' }), overlay);
  assert.equal(updateFrame(overlay, payload, 'f99', { label: 'X' }), overlay);
});

test('removeFrame: ein neuer Rahmen verschwindet einfach, ein gespeicherter wird zum Löschen vorgemerkt', () => {
  const payload = data([F(4)]);
  const { overlay } = addFrame(emptyOverlay(), { kind: 'nodes', nodes: ['i10'] });
  assert.deepEqual(removeFrame(overlay, payload, 'x1').frames, {});
  assert.deepEqual(removeFrame(overlay, payload, 'f4').frames.f4, null);
  assert.equal(removeFrame(overlay, payload, 'f99'), overlay);
});

test('framesOf: die Rahmen, zu denen ein Knoten unmittelbar gehört', () => {
  const frames = framesFor(data([F(4), F(7, { nodes: ['i30'] })]), emptyOverlay());
  assert.deepEqual(framesOf(frames, 'i10').map((frame) => frame.key), ['f4']);
  assert.deepEqual(framesOf(frames, 'i12'), []);
});

test('frameChanges: was an den Server geht – Rahmen mit neuen Tickets warten, verschwundene Mitglieder fallen heraus', () => {
  const payload = data([F(4), F(7), F(9, { nodes: ['i999'] })]); // das einzige Mitglied von f9 gibt es nicht mehr
  let overlay = emptyOverlay();
  overlay = addFrame(overlay, { kind: 'nodes', nodes: ['i10', 'n1'] }).overlay; // x1 wartet auf n1
  overlay = addFrame(overlay, { kind: 'nodes', nodes: ['i10', 'i999'], label: 'B' }).overlay; // x2: i999 gibt es nicht mehr
  overlay = addFrame(overlay, { kind: 'branch', nodes: ['i999'] }).overlay; // x3: nichts mehr drin
  overlay = updateFrame(overlay, payload, 'f4', { color: 'red' });
  overlay = removeFrame(overlay, payload, 'f7');
  overlay = { ...overlay, frames: { ...overlay.frames, f9: { label: 'Leer', color: 'blue', kind: 'nodes', nodes: ['i999'] } } };
  const exists = (key) => key !== 'i999';
  assert.deepEqual(frameChanges(payload, overlay, exists), {
    x2: { label: 'B', color: 'blue', kind: 'nodes', nodes: ['i10'] },
    f4: body(F(4, { color: 'red' })),
    f7: null,
    f9: null, // ohne Mitglieder gibt es den Rahmen nicht mehr
  });
  assert.deepEqual(frameChangedKeys(payload, overlay, exists), ['x1', 'x2', 'f4', 'f7', 'f9']);
  assert.deepEqual(frameChanges(payload, emptyOverlay(), all), {});
});

test('discardFrames und dropFrameKeys', () => {
  const payload = data([F(4)]);
  let { overlay } = addFrame(emptyOverlay(), { kind: 'nodes', nodes: ['i10'] });
  overlay = removeFrame(overlay, payload, 'f4');
  assert.deepEqual(Object.keys(dropFrameKeys(overlay, ['f4', 'x9']).frames), ['x1']);
  assert.deepEqual(discardFrames(overlay).frames, {});
  const empty = emptyOverlay();
  assert.equal(discardFrames(empty), empty);
});

test('adoptFrames: vom Server angelegte Rahmen tragen danach ihre Nummer', () => {
  const { overlay } = addFrame(emptyOverlay(), { kind: 'nodes', nodes: ['i10'] });
  const adopted = adoptFrames(overlay, { x1: 'f17' });
  assert.deepEqual(Object.keys(adopted.frames), ['f17']);
  assert.equal(adoptFrames(overlay, {}), overlay);
  assert.equal(adoptFrames(overlay, undefined), overlay);
});

test('rebaseFrames: neue Tickets bekommen ihre Nummer; was jetzt so gespeichert ist oder nicht mehr existiert, fällt weg', () => {
  const payload = data([F(4), F(17, { label: '', nodes: ['i10', 'i101'] })]);
  const frames = {
    f17: { label: '', color: 'blue', kind: 'nodes', nodes: ['i10', 'n1'] }, // gleicht jetzt dem gespeicherten Stand
    f4: { label: 'Anders', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] },
    f5: { label: 'Weg', color: 'blue', kind: 'nodes', nodes: ['i10'] }, // den gespeicherten Rahmen gibt es nicht mehr
    f6: null,
    x2: { label: 'Neu', color: 'red', kind: 'nodes', nodes: ['n1', 'i999'] },
    x3: { label: 'Leer', color: 'red', kind: 'branch', nodes: ['i999'] },
  };
  const renamed = (key) => (key === 'n1' ? 'i101' : key);
  assert.deepEqual(rebaseFrames(frames, payload, renamed, (key) => key !== 'i999'), {
    f4: { label: 'Anders', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] },
    x2: { label: 'Neu', color: 'red', kind: 'nodes', nodes: ['i101'] },
  });
  assert.deepEqual(rebaseFrames(undefined, payload), {});
});

test('Ein gespeicherter Rahmen behält seine geladenen Mitglieder: Eine Änderung aus einem älteren Stand kennt nur einen Teil davon', () => {
  // Die Änderung entstand, als die Karte nur i10 geladen hatte (Ladegrenze); jetzt nennt der Server auch i11.
  const payload = data([F(4)]);
  const overlay = { ...emptyOverlay(), frames: { f4: { label: 'Neu', color: 'blue', kind: 'nodes', nodes: ['i10'] } } };
  assert.deepEqual(framesFor(payload, overlay), [{ key: 'f4', label: 'Neu', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] }]);
  assert.deepEqual(frameChanges(payload, overlay, all), { f4: { label: 'Neu', color: 'blue', kind: 'nodes', nodes: ['i10', 'i11'] } });
  // Nach dem Speichern meldet der Server die neue Beschriftung mit allen Mitgliedern: Die Änderung ist erledigt.
  assert.deepEqual(rebaseFrames(overlay.frames, data([F(4, { label: 'Neu' })])), {});
  // Auch eine Farbänderung darauf bleibt bei den geladenen Mitgliedern.
  const recolored = updateFrame(overlay, payload, 'f4', { color: 'red' });
  assert.deepEqual(recolored.frames.f4.nodes, ['i10', 'i11']);
});

test('settleSentFrames: Angekommene Rahmen tragen ihre Nummer; ein inzwischen entfernter wird zum Löschen vorgemerkt', () => {
  const frame = { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] };
  const other = { label: '', color: 'red', kind: 'branch', nodes: ['i11'] };
  const sent = { x1: frame, x2: other };
  // x1 steht noch in der Auflage (umbeschriftet), x2 hat die Person wieder entfernt; beide sind angekommen.
  const overlay = { frames: { x1: { ...frame, label: 'Phase 2' }, f4: null }, frameSeq: 2 };
  const settled = settleSentFrames(overlay, sent, { x1: 'f17', x2: 'f18' });
  assert.deepEqual(settled.frames, { f17: { ...frame, label: 'Phase 2' }, f4: null, f18: null });
  // Was nicht ankam, bleibt, wie es ist.
  assert.equal(settleSentFrames(overlay, sent, {}), overlay);
  assert.deepEqual(settleSentFrames(overlay, sent, { x2: 'f18' }).frames, { x1: { ...frame, label: 'Phase 2' }, f4: null, f18: null });
});

test('settleSentFrames: Trägt ein anderer neuer Rahmen inzwischen denselben Schlüssel, wird er nicht für den gesendeten gehalten', () => {
  // Nach „Rückgängig“ zählt die Auflage neue Rahmen wieder von vorn: x1 ist jetzt ein anderer Rahmen.
  const sent = { x1: { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] } };
  const mine = { label: 'Anders', color: 'green', kind: 'nodes', nodes: ['i20', 'i21'] };
  const settled = settleSentFrames({ frames: { x1: mine }, frameSeq: 1 }, sent, { x1: 'f17' });
  assert.deepEqual(settled.frames, { x1: mine, f17: null });
});

test('matchCreatedFrames: Der Server nennt nur die geladenen Mitglieder – ein angekommener Rahmen wird auch erkannt, wenn eines seiner Tickets nicht mehr geladen ist', () => {
  const sent = { x1: { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] } };
  const none = new Set();
  // Alle Mitglieder geladen: wie gesendet.
  assert.deepEqual(matchCreatedFrames(sent, none, data([F(17, { label: 'Phase 1', nodes: ['i10', 'i30'] })])), { x1: 'f17' });
  // Ticket 30 ist inzwischen gelöscht, nicht mehr sichtbar oder über der Ladegrenze erledigt: Der Server nennt nur noch 10.
  const without = (payload) => ({ ...payload, issues: payload.issues.filter((issue) => issue.id !== 30) });
  assert.deepEqual(matchCreatedFrames(sent, none, without(data([F(17, { label: 'Phase 1', nodes: ['i10'] })]))), { x1: 'f17' });
  // Solange 30 geladen ist, ist ein Rahmen nur um 10 ein anderer.
  assert.deepEqual(matchCreatedFrames(sent, none, data([F(17, { label: 'Phase 1', nodes: ['i10'] })])), {});
  // Auch mit weniger geladenen Mitgliedern bleibt es dabei: Ein Rahmen um andere Tickets ist es nicht, ein damals schon geladener auch nicht.
  assert.deepEqual(matchCreatedFrames(sent, none, without(data([F(17, { label: 'Phase 1', nodes: ['i11'] })]))), {});
  assert.deepEqual(matchCreatedFrames(sent, new Set(['f17']), without(data([F(17, { label: 'Phase 1', nodes: ['i10'] })]))), {});
  // Ist keines seiner Tickets mehr geladen, gibt es nichts wiederzuerkennen.
  const empty = { ...data([F(17, { label: 'Phase 1', nodes: [] })]), issues: [I(11), I(12)] };
  assert.deepEqual(matchCreatedFrames(sent, none, empty), {});
});

test('settleSentFrames: Hat die Auflage ein nicht mehr geladenes Mitglied schon abgelegt, bleibt es derselbe Rahmen – ein anderer um weniger Tickets nicht', () => {
  const sent = { x1: { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] } };
  const pruned = { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10'] };
  const without = { ...data(), issues: data().issues.filter((issue) => issue.id !== 30) };
  assert.deepEqual(settleSentFrames({ frames: { x1: pruned }, frameSeq: 1 }, sent, { x1: 'f17' }, without).frames, { f17: pruned });
  // Solange 30 geladen ist, ist ein Rahmen nur um 10 ein anderer: Der angekommene wird zum Löschen vorgemerkt.
  assert.deepEqual(settleSentFrames({ frames: { x1: pruned }, frameSeq: 1 }, sent, { x1: 'f17' }, data()).frames, { x1: pruned, f17: null });
});

test('matchCreatedFrames: Nennt der Server, wer einen Rahmen zuletzt gespeichert hat und wann (by, at), ist „meiner“ nur einer von mir aus der Zeit seit dem Stand beim Senden', () => {
  const sent = { x1: { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] } };
  const none = new Set();
  const SINCE = '2026-12-22T17:00:00Z'; // now des Stands, den die Karte beim Senden hatte
  const like = (id, extra) => F(id, { label: 'Phase 1', nodes: ['i10', 'i30'], ...extra });
  const found = (extra, since = SINCE) => matchCreatedFrames(sent, none, data([like(17, extra)]), since);
  // Die Person ist Nummer 7 (payload.user.id).
  assert.deepEqual(found({ by: 7, at: '2026-12-22T17:03:11Z' }), { x1: 'f17' });
  assert.deepEqual(found({ by: 7, at: SINCE }), { x1: 'f17' }); // in derselben Sekunde gespeichert
  assert.deepEqual(found({ by: 8, at: '2026-12-22T17:03:11Z' }), {}); // jemand anderes
  assert.deepEqual(found({ by: null, at: '2026-12-22T17:03:11Z' }), {}); // niemand, den der Server nennen kann
  assert.deepEqual(found({ by: 7, at: '2026-12-22T16:59:57Z' }), { x1: 'f17' }); // die Uhren zweier Server gehen um Sekunden auseinander
  assert.deepEqual(found({ by: 7, at: '2026-12-22T16:59:54Z' }), {}); // von mir, aber von früher
  assert.deepEqual(found({ by: 7, at: 'gestern' }), {}); // unlesbar: im Zweifel nicht meiner
  // Fehlen die Angaben (älterer Server), entscheidet der Vergleich allein – wie bisher.
  assert.deepEqual(found({}), { x1: 'f17' });
  assert.deepEqual(found({}, null), { x1: 'f17' });
  // Kennt die Karte die Serverzeit ihres Stands nicht (Entwurf einer älteren Fassung), entscheidet by.
  assert.deepEqual(found({ by: 7, at: '2026-12-22T16:00:00Z' }, null), { x1: 'f17' });
  assert.deepEqual(found({ by: 8, at: '2026-12-22T17:03:11Z' }, null), {});
  // Steht ein fremder gleicher vor meinem, wird meiner erkannt.
  const both = data([like(17, { by: 8, at: '2026-12-22T17:01:00Z' }), like(18, { by: 7, at: '2026-12-22T17:02:00Z' })]);
  assert.deepEqual(matchCreatedFrames(sent, none, both, SINCE), { x1: 'f18' });
});

test('carryOnFrames: Eine angekommene Änderung an einem bestehenden Rahmen, die inzwischen zurückgenommen ist, wird zur Änderung zurück', () => {
  const before = body(F(4, { label: 'Alt' }));
  const was = { f4: before };
  const sent = { f4: { ...before, label: 'Neu', color: 'green' } };
  const arrived = data([F(4, { label: 'Neu', color: 'green' })]);
  // Zurückgenommen: Die Auflage führt den Rahmen nicht mehr – in Redmine steht aber der gesendete.
  assert.deepEqual(carryOnFrames(emptyOverlay(), sent, was, arrived).frames, { f4: before });
  // Kam nur die Beschriftung an (die Farbe hat inzwischen jemand anderes gesetzt), geht nur sie zurück.
  assert.deepEqual(carryOnFrames(emptyOverlay(), sent, was, data([F(4, { label: 'Neu', color: 'red' })])).frames, { f4: { ...before, color: 'red' } });
  // Behalten oder weitergeändert: Die Auflage sagt schon, was gelten soll.
  for (const local of [sent.f4, { ...before, label: 'Drittes' }, null]) {
    const overlay = { ...emptyOverlay(), frames: { f4: local } };
    assert.equal(carryOnFrames(overlay, sent, was, arrived), overlay);
  }
  // Nicht angekommen, oder den Rahmen gibt es nicht mehr: nichts zu tun.
  assert.equal(carryOnFrames(emptyOverlay(), sent, was, data([F(4, { label: 'Alt' })])).frames.f4, undefined);
  assert.deepEqual(carryOnFrames(emptyOverlay(), sent, was, data()).frames, {});
  // Ohne Vermerk bleibt alles, wie es ist.
  const untouched = emptyOverlay();
  assert.equal(carryOnFrames(untouched, undefined, undefined, arrived), untouched);
});

test('carryOnFrames: Ein Rahmen, dessen Löschung ankam und den die Karte wieder zeigt, entsteht neu – mit dem, was seither an ihm geändert wurde', () => {
  const before = body(F(4, { label: 'Alt', color: 'green' }));
  const was = { f4: before };
  const sent = { f4: null };
  const gone = data();
  // Das Löschen ist zurückgenommen: Den Rahmen gibt es in Redmine nicht mehr, also ein neuer mit denselben Angaben.
  const again = carryOnFrames({ ...emptyOverlay(), frameSeq: 2 }, sent, was, gone);
  assert.deepEqual([again.frames, again.frameSeq], [{ x3: before }, 3]);
  // Zurückgenommen und umbeschriftet: Die Änderung am alten Rahmen wird zum neuen.
  assert.deepEqual(carryOnFrames({ ...emptyOverlay(), frames: { f4: { ...before, label: 'Doch' } } }, sent, was, gone).frames, { x1: { ...before, label: 'Doch' } });
  // Weiter zum Löschen vorgemerkt: Dabei bleibt es (rebaseFrames lässt den Vermerk fallen).
  const doomed = { ...emptyOverlay(), frames: { f4: null } };
  assert.equal(carryOnFrames(doomed, sent, was, gone), doomed);
  // Die Löschung kam nicht an: Der Rahmen steht noch da, es gibt nichts zurückzuholen.
  const kept = emptyOverlay();
  assert.equal(carryOnFrames(kept, sent, was, data([F(4, { label: 'Alt', color: 'green' })])), kept);
  // Ein Mitglied, das der Stand nicht mehr führt, fällt heraus; führt er keines mehr, entsteht nichts.
  const without10 = { ...gone, issues: gone.issues.filter((issue) => issue.id !== 10) };
  assert.deepEqual(carryOnFrames(emptyOverlay(), sent, was, without10).frames, { x1: { ...before, nodes: ['i11'] } });
  const withoutBoth = { ...gone, issues: gone.issues.filter((issue) => ![10, 11].includes(issue.id)) };
  assert.equal(carryOnFrames(kept, sent, was, withoutBoth), kept);
});
