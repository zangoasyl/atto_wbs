// Löschen: Worüber die Person entschieden hat, und in welchem Stand sie es vor sich hatte (overlay.doomed). Prüfsatz: Was
// die Karte bei der Entscheidung nicht als gelöscht zeigte, wird nie gelöscht – und was dort steht, nur in dem Stand, in dem
// die Person es sah. Wer seither etwas geändert hat, entscheidet der Server (lib/atto_wbs/seen_check.rb, hier deleterule.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyOverlay, createIssue, moveNode, deleteNode, restoreNode, discardChange, resolveMine, resolveTheirs, setField, toRequest, rebase,
  snapshotBases, reviveDraft, holdUnseen, pendingChanges, SEEN_FIELDS,
} from '../src/model/overlay.js';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { saveDraft, loadDraft } from '../src/state/draft.js';
import { describeHeld } from '../src/model/describe.js';
import { initI18n, t } from '../src/i18n.js';
import { readLocale } from './locale.js';
import { I, standard, treeOf } from './fixtures.js';
import { createLedger } from './deleterule.js';

const T0 = '2026-12-21T10:00:00Z'; // der Stempel aller Tickets in den Testdaten
const T1 = '2026-12-21T13:00:00Z';
const marked = (payload, mark) => ({ ...payload, journal_mark: mark });
// Ein Stand, der je Ticket auch Fassung und Verlaufsmarke nennt (seit 1.1.3, siehe lib/atto_wbs/tree_builder.rb).
const versioned = (payload, mark) => ({ ...marked(payload, mark), issues: payload.issues.map((issue) => ({ lock_version: 1, journal: [0, 0], ...issue })) });
const withIssue = (payload, id, attrs) => ({ ...payload, issues: payload.issues.map((issue) => (issue.id === id ? { ...issue, ...attrs } : issue)) });
const without = (payload, ...ids) => ({ ...payload, issues: payload.issues.filter((issue) => !ids.includes(issue.id)) });
const plus = (payload, ...issues) => ({ ...payload, issues: [...payload.issues, ...issues.map((issue) => ({ lock_version: 1, journal: [0, 0], ...issue }))] });
// Jemand ändert ein Ticket: neuer Stempel, neue Fassung, ein Eintrag im Verlauf.
const touched = (payload, id, attrs, mark) => marked(withIssue(payload, id, { updated_on: T1, lock_version: 2, journal: [mark, 1], ...attrs }), mark);
const doSteps = (payload, overlay, steps) => steps.reduce((now, step) => step(now, treeOf(payload, now)), overlay);
const run = (payload, steps) => doSteps(payload, emptyOverlay(), steps);
const move = (payload, key, target) => (overlay, tree) => moveNode(overlay, tree, payload, key, target);
const remove = (payload, key) => (overlay, tree) => deleteNode(overlay, tree, key, payload);
const request = (payload, overlay, seen) => toRequest(payload, overlay, treeOf(payload, overlay), seen).changes;
const orders = (changes) => changes.filter((change) => change.op === 'delete');
const orderFor = (changes, id) => orders(changes).find((change) => change.id === id);
const FIELDS = [...SEEN_FIELDS, 'mark'];
const rowOf = (payload, id) => [...SEEN_FIELDS.map((field) => payload.issues.find((issue) => issue.id === id)[field] ?? null), payload.journal_mark];
const seenOf = (payload, ...ids) => ({ fields: FIELDS, rows: Object.fromEntries(ids.map((id) => [id, rowOf(payload, id)])) });
const removedIn = (payload, overlay) => [...treeOf(payload, overlay).nodes.values()].filter((node) => node.removed && node.id != null).map((node) => node.id).sort((a, b) => a - b);
// Der Entwurf geht durch den Speicher des Browsers und kommt auf einem anderen Stand zurück.
function throughStorage(overlay, bases = {}) {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key) };
  saveDraft(storage, 'x', { overlay, bases, stamp: 1 });
  return loadDraft(storage, 'x');
}
const comesBack = (overlay, before, after) => {
  const stored = throughStorage(overlay, snapshotBases(before, overlay));
  return reviveDraft(after, stored.overlay, stored.bases);
};
// #20 (mit der Unteraufgabe #21) unter #30 gezogen, #30 gelöscht: #20 bekommt einen eigenen Löschauftrag.
const draggedIn = (payload) => run(payload, [move(payload, 'i20', 'i30'), remove(payload, 'i30')]);

// --- Der Auftrag nennt den Stand der Entscheidung ---

test('Löschauftrag: nennt je Ticket den Stand, den die Person bei der Entscheidung vor sich hatte – auch wenn der geladene ihm vorausgeeilt ist', () => {
  const payload = versioned(withIssue(standard(), 21, { due_date: '2026-12-24', journal: [38, 2], lock_version: 4 }), 40);
  const overlay = run(payload, [remove(payload, 'i20')]);
  const base = { updated_on: T0, descendants: [21], stamps: { 21: T0 }, mark: 40, project_id: 2, seen: seenOf(payload, 20, 21) };
  assert.deepEqual(request(payload, overlay), [{ op: 'delete', id: 20, base }]);
  assert.deepEqual(base.seen.rows[21].slice(-7), [null, '2026-12-24', null, null, 4, [38, 2], 40]);
  // Eine frühere Portion, ein Nachsehen, ein Neuladen bringen einen neuen Stand; jemand hat #21 geändert.
  const loaded = touched(payload, 21, { subject: 'Fremd' }, 46);
  for (const next of [rebase(overlay, loaded, []), comesBack(overlay, payload, loaded), overlay]) assert.deepEqual(request(loaded, next)[0].base, base);
  // Auch wenn weder Stempel noch Marke davon erzählen (eine stille Verschiebung in derselben Sekunde).
  const silent = withIssue(payload, 21, { due_date: '2026-12-31', lock_version: 5 });
  assert.deepEqual(request(silent, comesBack(overlay, payload, silent))[0].base, base);
});

test('Löschauftrag: Was ein älterer Server nicht nennt, fehlt im Auftrag', () => {
  const plain = { updated_on: T0, descendants: [21], stamps: { 21: T0 } };
  for (const mark of [undefined, null, '40', 1.5, -1]) {
    const payload = marked(standard(), mark);
    assert.deepEqual(request(payload, run(payload, [remove(payload, 'i20')]))[0].base, plain, String(mark));
  }
  // Eine Marke für den ganzen Stand, aber keine Zeile je Ticket (1.1.2): Mehr als sie weiß die Karte nicht. Auch die Marke 0 ist eine.
  const older = marked(standard(), 0);
  assert.deepEqual(request(older, run(older, [remove(older, 'i20')]))[0].base, { ...plain, mark: 0, project_id: 2, seen: { fields: FIELDS, rows: { 20: 0, 21: 0 } } });
});

test('Löschauftrag (L-2): Wird später das Oberticket gelöscht, behält jede Unteraufgabe darunter ihren älteren Stand, und es gilt die kleinste Marke', () => {
  const seen = versioned(standard(), 40);
  const loaded = touched(seen, 21, { subject: 'FREMD: bitte nicht löschen' }, 46);
  // #21 ist vorgemerkt, als #20 dazukommt – oder #21 hing unter dem gelöschten #30 und wurde nie selbst angeklickt.
  for (const steps of [[remove(seen, 'i21')], [move(seen, 'i21', 'i30'), remove(seen, 'i30')]]) {
    for (const before of [rebase(run(seen, steps), loaded, []), comesBack(run(seen, steps), seen, loaded)]) {
      const later = doSteps(loaded, before, [remove(loaded, 'i20')]);
      const { base } = orderFor(request(loaded, later), 20);
      assert.deepEqual([base.mark, base.stamps, base.updated_on], [40, { 21: T0 }, T0]);
      assert.deepEqual(base.seen.rows, { 20: rowOf(loaded, 20), 21: rowOf(seen, 21) });
    }
  }
});

test('Löschauftrag: Wer wiederherstellt und neu löscht, löscht mit dem Stand, den er jetzt vor sich hat – was noch mit einem anderen ginge, behält seinen', () => {
  const seen = versioned(standard(), 40);
  const loaded = touched(seen, 21, { subject: 'Fremd' }, 46);
  const overlay = comesBack(run(seen, [remove(seen, 'i20')]), seen, loaded);
  const again = doSteps(loaded, restoreNode(overlay, 'i20', loaded), [remove(loaded, 'i20')]);
  assert.deepEqual(orderFor(request(loaded, again), 20).base.seen, seenOf(loaded, 20, 21));
  // #21 wurde unter #12 gezogen; #10 und #20 sind gelöscht. Wird #20 wiederhergestellt, bekommt #21 einen eigenen Auftrag –
  // mit dem Stand der Entscheidung, nicht mit dem fremd geänderten von jetzt.
  const both = comesBack(run(seen, [move(seen, 'i21', 'i12'), remove(seen, 'i10'), remove(seen, 'i20')]), seen, loaded);
  for (const next of [restoreNode(both, 'i20', loaded), discardChange(both, treeOf(loaded, both), loaded, { kind: 'delete', key: 'i20' })]) {
    assert.deepEqual(orderFor(request(loaded, next), 21).base, { updated_on: T0, descendants: [], stamps: {}, mark: 40, project_id: 2, seen: seenOf(seen, 21) });
    assert.equal(next.doomed.i20, undefined);
  }
  // Mehrere auf einmal.
  assert.equal(restoreNode(both, ['i10', 'i20'], loaded).doomed, undefined);
});

test('Löschaufträge (P15): Ein hineingezogenes Ticket geht vor dem gelöschten Ziel hinaus, auch mit höherer Nummer', () => {
  const payload = versioned(standard(), 40);
  const overlay = run(payload, [move(payload, 'i30', 'i20'), move(payload, 'i14', 'i30'), remove(payload, 'i20')]);
  // #14 (mit #15) unter #30 unter #20: das Tiefste zuerst. Fällt die Portionsgrenze dazwischen, hat jedes sein Ziel noch.
  assert.deepEqual(orders(request(payload, overlay)).map((change) => change.id), [14, 30, 20]);
  assert.deepEqual(orderFor(request(payload, overlay), 14).base.descendants, [15]);
});

test('Löschauftrag: Was vorher wegzieht, steht nicht in descendants, sondern in leaving – nur das, was die Person wirklich herauszieht', () => {
  const payload = versioned(standard(), 40);
  const overlay = run(payload, [move(payload, 'i14', 'p1'), remove(payload, 'i11')]);
  const { base } = orderFor(request(payload, overlay), 11);
  assert.deepEqual([base.descendants, base.leaving, Object.keys(base.seen.rows)], [[12, 13], [14], ['11', '12', '13']]);
  assert.equal('leaving' in request(payload, run(payload, [remove(payload, 'i11')]))[0].base, false);
});

// --- L-1: Was die Karte nicht als gelöscht zeigte ---

// Je Weg: wie sich der Stand ändert, während #21 aus dem gelöschten #20 nach #30 ziehen soll, und was dann mitginge.
const LAPSED = [
  ['jemand löscht das Ziel des Umzugs', (payload) => without(payload, 30), 'i20', [21]],
  ['das Ziel ist für mich nicht mehr zu sehen', (payload) => without(payload, 30), 'i20', [21]],
  ['jemand hängt das Ziel unter ein anderes gelöschtes Ticket', (payload) => touched(payload, 30, { parent_id: 14 }, 46), 'i14', [21, 30]],
];
for (const [name, change, where, more] of LAPSED) {
  test(`Entfallener Umzug (L-1): ${name} – das Löschen wird zum Konflikt, und nichts geht hinaus, bis die Person entscheidet`, () => {
    const seen = versioned(standard(), 40);
    const overlay = run(seen, [move(seen, 'i21', 'i30'), remove(seen, 'i20'), remove(seen, 'i14')]);
    assert.equal(removedIn(seen, overlay).includes(21), false);
    const loaded = change(seen);
    const ways = [
      rebase(overlay, loaded, []),
      rebase(overlay, loaded, [{ key: 'i21', status: 'rejected', errors: ['Weg'] }], [{ op: 'update', id: 21 }]),
      rebase(overlay, loaded, [{ key: 'i20', status: 'skipped', reason: 'child_stays', ids: [21] }], [{ op: 'delete', id: 20 }]),
      comesBack(overlay, seen, loaded),
    ];
    for (const next of ways) {
      assert.equal(removedIn(loaded, next).includes(21), true); // die Karte zeigt es jetzt als gelöscht …
      assert.deepEqual(next.held[where], { status: 'conflict', reason: 'more', more }); // … und fragt
      assert.equal(orders(request(loaded, next)).some((change2) => [change2.id, ...change2.base.descendants].includes(21)), false);
      // Auch ein weiterer Stand ändert daran nichts, und auch nicht das Löschen eines Obertickets.
      assert.deepEqual(rebase(next, loaded, []).held[where], next.held[where]);
      // Trotzdem löschen: jetzt mit allem, was die Karte zeigt, in dem Stand von jetzt.
      const mine = resolveMine(next, where, loaded);
      assert.equal(mine.held[where], undefined);
      const all = orders(request(loaded, mine));
      assert.deepEqual([...new Set(all.flatMap((order) => [order.id, ...order.base.descendants]))].sort((a, b) => a - b), removedIn(loaded, mine));
      // Ticket behalten: Nichts davon wird gelöscht.
      const theirs = resolveTheirs(next, treeOf(loaded, next), loaded, where);
      assert.equal(removedIn(loaded, theirs).includes(21), false);
      assert.equal(orders(request(loaded, theirs)).some((order) => [order.id, ...order.base.descendants].includes(21)), false);
    }
  });
}

test('Entfallener Umzug: Löscht die Person danach das Oberticket, bleibt die Frage offen', () => {
  const seen = versioned(standard(), 40);
  const loaded = without(seen, 30);
  const next = rebase(run(seen, [move(seen, 'i15', 'i30'), remove(seen, 'i14')]), loaded, []);
  assert.deepEqual(next.held.i14, { status: 'conflict', reason: 'more', more: [15] });
  const above = doSteps(loaded, next, [remove(loaded, 'i11')]);
  assert.deepEqual([above.deleted, above.held], [['i11'], { i11: { status: 'conflict', reason: 'more', more: [15] } }]);
  assert.deepEqual(request(loaded, above), []);
  assert.deepEqual(orderFor(request(loaded, resolveMine(above, 'i11', loaded)), 11).base.descendants, [12, 13, 14, 15]);
});

test('Nimmt die Person selbst den Umzug aus einem gelöschten Ast zurück, geht das Ticket wieder mit – die Karte zeigt es, ohne noch einmal zu fragen', () => {
  const payload = versioned(standard(), 40);
  const overlay = run(payload, [move(payload, 'i21', 'i30'), remove(payload, 'i20')]);
  const back = discardChange(overlay, treeOf(payload, overlay), payload, { kind: 'update', key: 'i21' });
  assert.deepEqual([back.held, orderFor(request(payload, back), 20).base.descendants], [{}, [21]]);
});

test('Eine neue Unteraufgabe unter dem gelöschten Ticket: Konflikt, der sie nennt; auch neben einer Ablehnung', () => {
  const seen = versioned(standard(), 40);
  const overlay = run(seen, [remove(seen, 'i20')]);
  const loaded = plus(touched(seen, 20, {}, 46), I(500, { parent_id: 20, project_id: 2 }));
  assert.deepEqual(comesBack(overlay, seen, loaded).held.i20, { status: 'conflict', reason: 'more', more: [500] });
  const both = rebase(overlay, loaded, [{ key: 'i20', status: 'conflict', reason: 'changed' }], [{ op: 'delete', id: 20 }]);
  assert.deepEqual(both.held.i20, { status: 'conflict', reason: 'changed', more: [500] });
  const refused = rebase(overlay, loaded, [{ key: 'i20', status: 'rejected', errors: ['Zeit gebucht'] }], [{ op: 'delete', id: 20 }]);
  assert.deepEqual(refused.held.i20, { status: 'conflict', reason: 'more', errors: ['Zeit gebucht'], more: [500] });
  // Verschwindet sie wieder, bleibt, was der Server sonst sagte.
  assert.deepEqual(rebase(both, without(loaded, 500), []).held.i20, { status: 'conflict', reason: 'changed' });
  assert.deepEqual(rebase(refused, without(loaded, 500), []).held, { i20: { status: 'rejected', errors: ['Zeit gebucht'] } });
});

// --- L-5: Tickets darunter, die die Karte nicht lädt ---

test('Tickets, die die Karte nicht lädt: Die Meldung nennt sie, und erst mit der Entscheidung der Person gehen sie mit', () => {
  // #21 ist erledigt, und über der Ladegrenze lädt die Karte es nicht.
  const full = versioned(withIssue(standard(), 21, { status_id: 5, closed: true, subject: 'Erledigt' }), 40);
  const payload = without(full, 21);
  const overlay = run(payload, [remove(payload, 'i20')]);
  assert.deepEqual(orderFor(request(payload, overlay), 20).base.descendants, []);
  const unloaded = full.issues.find((issue) => issue.id === 21);
  const answer = { key: 'i20', status: 'conflict', reason: 'descendants', itself: false, unseen: [21], changed: [], issues: [unloaded], mark: 41 };
  const held = rebase(overlay, payload, [answer], [{ op: 'delete', id: 20 }]);
  const { key, ...stands } = answer;
  assert.deepEqual(held.held, { [key]: stands });
  assert.deepEqual(request(payload, held), []);
  // Auch durch den Entwurf hindurch.
  const mine = resolveMine(comesBack(held, payload, payload), 'i20', payload);
  const { base } = orderFor(request(payload, mine), 20);
  assert.deepEqual([base.descendants, base.stamps, base.mark, base.seen.rows[21]], [[21], { 21: T0 }, 40, rowOf(marked(full, 41), 21)]); // im Stand des Konflikts
  assert.equal(pendingChanges(payload, mine, treeOf(payload, mine))[0].below, 1); // „Löscht #20 und 1 Unteraufgabe“
  assert.deepEqual(rebase(mine, payload, []).doomed, mine.doomed);
  // Bleibt das Ticket, ist alles vergessen.
  assert.equal(restoreNode(mine, 'i20', payload).doomed, undefined);
});

test('Ein Ticket, das der neue Stand nicht mehr lädt, gehört weiter zum Löschen – mit dem gesehenen Stand; was damit ist, sagt der Server', () => {
  const seen = versioned(standard(), 40);
  const overlay = run(seen, [remove(seen, 'i11')]);
  const loaded = without(seen, 14, 15); // beide erledigt oder nicht mehr sichtbar
  const next = comesBack(overlay, seen, loaded);
  assert.deepEqual(next.held, {});
  assert.deepEqual(orderFor(request(loaded, next), 11).base.descendants, [12, 13, 14, 15]);
  assert.deepEqual(orderFor(request(loaded, next), 11).base.seen.rows[15], rowOf(seen, 15));
  // Zieht jemand den Ast darüber weg, geht es nicht mit einem anderen.
  const apart = comesBack(run(seen, [remove(seen, 'i14')]), seen, without(seen, 14));
  assert.equal(apart.doomed, undefined);
});

// --- Ein Konflikt um geänderte Felder überlebt das Löschen ---

test('Strittiges Ticket zum Löschen vorgemerkt und wiederhergestellt: Der Konflikt um seinen Betreff ist noch da', () => {
  const seen = versioned(standard(), 40);
  const mine = setField(emptyOverlay(), seen, 'i20', 'subject', 'Meiner');
  const loaded = touched(seen, 20, { subject: 'Fremd' }, 46);
  const held = reviveDraft(loaded, mine, snapshotBases(seen, mine));
  const clash = { i20: { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: 'Fremd' } } } };
  assert.deepEqual(held.held, clash);
  const gone = doSteps(loaded, held, [remove(loaded, 'i20')]);
  assert.deepEqual(gone.held, {}); // das Löschen selbst ist nicht strittig
  assert.deepEqual(orders(request(loaded, gone)).map((order) => order.id), [20]);
  const last = withIssue(loaded, 20, { subject: 'Noch fremder' });
  const theirs = (subject) => ({ i20: { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: subject } } } });
  // … nach Wiederherstellen, Verwerfen, durch den Entwurf und neue Stände hindurch, und wenn das Löschen selbst strittig war.
  assert.deepEqual(restoreNode(gone, 'i20', loaded).held, clash);
  assert.deepEqual(discardChange(gone, treeOf(loaded, gone), loaded, { kind: 'delete', key: 'i20' }).held, clash);
  assert.deepEqual(restoreNode(comesBack(gone, loaded, last), 'i20', last).held, theirs('Noch fremder'));
  const disputed = rebase(gone, loaded, [{ key: 'i20', status: 'conflict', reason: 'changed' }], [{ op: 'delete', id: 20 }]);
  assert.deepEqual(disputed.held.i20, { status: 'conflict', reason: 'changed' });
  assert.deepEqual(restoreNode(resolveMine(disputed, 'i20', loaded), 'i20', loaded).held, clash);
  assert.deepEqual(request(loaded, restoreNode(gone, 'i20', loaded)), []); // nichts überschreibt den fremden Wert still
  // Wird erst das Oberticket gelöscht, gilt dasselbe.
  const below = doSteps(loaded, gone, [move(loaded, 'i30', 'i10')]);
  assert.deepEqual(below.shelved, clash);
});

test('Ändert jemand das Feld eines Tickets, das ich geändert und zum Löschen vorgemerkt habe, ist es nach dem Wiederherstellen strittig', () => {
  const seen = versioned(standard(), 40);
  const overlay = doSteps(seen, setField(emptyOverlay(), seen, 'i20', 'subject', 'Meiner'), [remove(seen, 'i20')]);
  const loaded = touched(seen, 20, { subject: 'Fremd' }, 46);
  const clash = { i20: { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: 'Fremd' } } } };
  for (const next of [comesBack(overlay, seen, loaded), holdUnseen(rebase(overlay, loaded, []), loaded, snapshotBases(seen, overlay))]) {
    assert.deepEqual([next.held, next.shelved], [{}, clash]);
    assert.equal(orders(request(loaded, next)).length, 1); // das Löschen geht hinaus; ob Fremdes im Spiel ist, sagt der Server
    assert.deepEqual(restoreNode(next, 'i20', loaded).held, clash);
  }
});

// --- P10: ein veralteter Eintrag der Änderungsliste ---

test('Verwerfen: Ein Eintrag, den es nicht mehr gibt, ändert nichts und wirft nicht', () => {
  const payload = standard();
  const first = createIssue(emptyOverlay(), treeOf(payload), payload, 'i10', 'Oben');
  const second = createIssue(first.overlay, treeOf(payload, first.overlay), payload, first.key, 'Darunter');
  const stale = { kind: 'create', key: second.key };
  const gone = discardChange(second.overlay, treeOf(payload, second.overlay), payload, { kind: 'create', key: first.key });
  assert.deepEqual(gone.created, {});
  assert.equal(discardChange(gone, treeOf(payload, gone), payload, stale), gone);
  for (const change of [{ kind: 'delete', key: 'i30' }, { kind: 'update', key: 'i30' }, { kind: 'update', key: 'i999' }, { kind: 'delete', key: 'i999' }]) {
    assert.equal(discardChange(gone, treeOf(payload, gone), payload, change), gone, JSON.stringify(change));
  }
  // Ebenso an der Karte: Der zweite Klick auf eine Liste, die noch nicht neu gezeichnet ist, tut nichts.
  const controller = createController({ payload, onChange() {} });
  controller.beginCreate('i10');
  const top = controller.commitCreate('Oben');
  controller.beginCreate(top);
  controller.commitCreate('Darunter');
  const [outer, inner] = controller.pending();
  assert.equal(controller.discard(outer), true);
  assert.equal(controller.discard(inner), false);
  assert.equal(controller.dirty, false);
});

// --- Das hineingezogene Ticket ---

test('Hineingezogenes Ticket: Auch über sein Löschen ist entschieden – in dem Stand, in dem die Person es sah', () => {
  const payload = versioned(standard(), 40);
  const overlay = draggedIn(payload);
  assert.deepEqual([overlay.deleted, Object.keys(overlay.doomed).sort()], [['i30'], ['i20', 'i21', 'i30']]);
  for (const id of [20, 21]) {
    const fresh = touched(payload, id, { subject: 'Fremd geändert' }, 46);
    const next = comesBack(overlay, payload, fresh);
    assert.deepEqual(orders(request(fresh, next)).map((order) => order.id), [20, 30]);
    assert.deepEqual(orderFor(request(fresh, next), 20).base, { updated_on: T0, descendants: [21], stamps: { 21: T0 }, mark: 40, project_id: 2, seen: seenOf(payload, 20, 21) });
  }
});

test('Hineingezogenes Ticket: Hat es inzwischen eine Unteraufgabe bekommen, fragt der Konflikt am gelöschten Ziel – es geht kein Auftrag hinaus', () => {
  const payload = versioned(standard(), 40);
  const grown = plus(touched(payload, 20, {}, 46), I(500, { parent_id: 20, project_id: 2 }));
  const next = comesBack(draggedIn(payload), payload, grown);
  assert.deepEqual([next.deleted, next.held], [['i30'], { i30: { status: 'conflict', reason: 'more', more: [500] } }]);
  assert.deepEqual(request(grown, next), []);
});

test('Hineingezogenes Ticket: Nach einem Konflikt des Servers steht es selbst als zu löschen da; durchsetzen gilt für den Stand von jetzt, behalten löst es aus dem Ast', () => {
  const payload = versioned(standard(), 40);
  const fresh = touched(payload, 20, { subject: 'Fremd' }, 46);
  const held = rebase(draggedIn(payload), fresh, [{ key: 'i20', status: 'conflict', reason: 'changed' }], [{ op: 'delete', id: 20 }]);
  assert.deepEqual([held.deleted, held.held], [['i30', 'i20'], { i20: { status: 'conflict', reason: 'changed' } }]);
  assert.deepEqual(orders(request(fresh, held)).map((order) => order.id), [30]);
  assert.deepEqual(orderFor(request(fresh, resolveMine(held, 'i20', fresh)), 20).base.seen.rows, { 20: rowOf(fresh, 20), 21: rowOf(payload, 21) }); // über #21 sagte der Konflikt nichts
  const theirs = resolveTheirs(held, treeOf(fresh, held), fresh, 'i20');
  assert.deepEqual([theirs.deleted, theirs.edits, Object.keys(theirs.doomed)], [['i30'], {}, ['i30']]);
});

test('Direkt gelöschtes Ticket, das im geladenen Stand unter einem anderen gelöschten hängt: Wird es zur eigenen Wurzel, trägt sein Auftrag den Stand der Entscheidung', () => {
  // #15 hängt unter #14. Die Person zieht #15 heraus, löscht #14 und dann auch #15: Im geladenen Stand bekommt #15
  // keinen eigenen Auftrag (es geht mit #14) – sobald sein Umzug angekommen ist, aber schon.
  const payload = versioned(standard(), 40);
  const overlay = run(payload, [move(payload, 'i15', 'p2'), remove(payload, 'i14'), remove(payload, 'i15')]);
  assert.deepEqual(orders(request(payload, overlay)).map((order) => [order.id, order.base.descendants]), [[14, [15]]]);
  const fresh = touched(payload, 15, { parent_id: null, project_id: 2 }, 46);
  const next = comesBack(overlay, payload, fresh);
  assert.deepEqual(orderFor(request(fresh, next), 15).base, { updated_on: T0, descendants: [], stamps: {}, mark: 40, project_id: 1, seen: seenOf(payload, 15) });
});

// --- Entwürfe früherer Fassungen ---

test('Entwurf aus 1.1.2 (Stempel und Marke) oder 1.1.1 (nur Stempel): Der Auftrag trägt genau das – nie etwas von einem neueren Stand', () => {
  const payload = versioned(standard(), 46);
  const overlay = { ...draggedIn(standard()) };
  delete overlay.doomed;
  const marks = { mark: 40, seen_project: 2 };
  const base = { updated_on: T0, descendants: [21], stamps: { 21: T0 } };
  const bases = (more, project) => ({ i20: { parent_id: null, project_id: 2, updated_on: T0, below: { 21: T0 }, ...more }, i30: { updated_on: T0, below: {}, ...more, ...(project ? { seen_project: project } : null) } });
  const only = (known) => ({ fields: FIELDS, rows: { 20: known, 21: known } });
  const fresh = touched(payload, 20, {}, 47);
  for (const [stored, expected] of [[bases(marks, 1), { ...base, mark: 40, project_id: 2, seen: only(40) }], [bases({}), { ...base, mark: null, seen: only(null) }]]) {
    const { overlay: loaded, bases: kept } = throughStorage(overlay, stored);
    assert.deepEqual(orderFor(request(fresh, reviveDraft(fresh, loaded, kept)), 20).base, expected);
  }
});

test('Entwurf einer älteren Fassung, der den Stand eines hineingezogenen Tickets nicht kennt: Es wird nicht still gelöscht, sondern gefragt', () => {
  const payload = versioned(standard(), 46);
  const overlay = { ...draggedIn(standard()) };
  delete overlay.doomed;
  // So schrieb ihn 1.1.1: zum hineingezogenen Ticket nur die Grundlage des Umzugs.
  const { overlay: loaded, bases } = throughStorage(overlay, { i20: { parent_id: null, project_id: 2 }, i30: { updated_on: T0, below: {} } });
  const next = reviveDraft(payload, loaded, bases);
  assert.deepEqual(next.held, { i30: { status: 'conflict', reason: 'more', more: [20, 21] } });
  assert.deepEqual(request(payload, next), []);
  assert.deepEqual(orders(request(payload, resolveMine(next, 'i30', payload))).map((order) => order.id), [20, 30]);
  // Kennt er gar keinen Stand, gilt das für das gelöschte Ticket selbst.
  const bare = reviveDraft(payload, { ...emptyOverlay(), deleted: ['i30'] }, {});
  assert.deepEqual(bare.held, { i30: { status: 'conflict', reason: 'changed', itself: true } });
});

test('Entwurf aus 1.1.2: Was die Person aus dem gelöschten Ast gezogen hatte, gilt nicht als entschieden', () => {
  const payload = standard();
  const overlay = run(payload, [move(payload, 'i21', 'i30'), remove(payload, 'i20')]);
  delete overlay.doomed;
  const { overlay: loaded, bases } = throughStorage(overlay, { i20: { updated_on: T0, below: { 21: T0 }, mark: 40, seen_project: 2 }, i21: { parent_id: 20, project_id: 2 } });
  const fresh = without(versioned(payload, 46), 30);
  assert.deepEqual(reviveDraft(fresh, loaded, bases).held.i20, { status: 'conflict', reason: 'more', more: [21] });
});

test('Entwurf aus 1.1.2 oder 1.1.1: Auch was unter dem herausgezogenen Ticket hängt, nennt der Konflikt, und erst dann löscht „Trotzdem löschen“ es', () => {
  // i20 ist gelöscht, i21 herausgezogen; darunter hängen i22 und darunter i23. i24 hing direkt unter i20.
  const payload = standard();
  payload.issues.push(...[[22, 21], [23, 22], [24, 20]].map(([id, parent]) => ({ ...payload.issues.find((issue) => issue.id === 21), id, parent_id: parent, subject: `T${id}` })));
  const overlay = run(payload, [move(payload, 'i21', 'i30'), remove(payload, 'i20')]);
  delete overlay.doomed;
  const below = { 21: T0, 22: T0, 23: T0, 24: T0 };
  const fresh = without(versioned(payload, 46), 30);
  for (const marks of [{ mark: 40, seen_project: 2 }, {}]) {
    const { overlay: loaded, bases } = throughStorage(overlay, { i20: { updated_on: T0, below, ...marks }, i21: { parent_id: 20, project_id: 2 } });
    const next = reviveDraft(fresh, loaded, bases);
    assert.deepEqual(next.held.i20, { status: 'conflict', reason: 'more', more: [21, 22, 23] });
    assert.deepEqual(request(fresh, next), []);
    // Entschieden ist danach alles, was er nannte.
    assert.deepEqual(orderFor(request(fresh, resolveMine(next, 'i20', fresh)), 20).base.descendants.sort(), [21, 22, 23, 24]);
    // Gibt es das Ziel noch, geht i21 mit allem darunter dorthin, und strittig ist nichts.
    const still = versioned(payload, 46);
    assert.equal(reviveDraft(still, loaded, bases).held.i20, undefined);
    // Führt der Stand eine Unteraufgabe nicht (über der Ladegrenze), kann sie unter dem herausgezogenen hängen: Der Auftrag nennt sie nicht, der Server fragt.
    const less = without(fresh, 24);
    const asked = resolveMine(reviveDraft(less, loaded, bases), 'i20', less);
    assert.deepEqual(orderFor(request(less, asked), 20).base.descendants.sort(), [21, 22, 23]);
  }
});

test('Entwurf aus 1.1.2, übernommen und vor dem Wiederherstellen noch einmal abgelegt: Er weiß weiter, dass er ein alter ist', () => {
  const payload = standard();
  payload.issues.push({ ...payload.issues.find((issue) => issue.id === 21), id: 22, parent_id: 21, subject: 'T22' });
  const overlay = run(payload, [move(payload, 'i21', 'i30'), remove(payload, 'i20')]);
  delete overlay.doomed;
  const once = throughStorage(overlay, { i20: { updated_on: T0, below: { 21: T0, 22: T0 }, mark: 40, seen_project: 2 }, i21: { parent_id: 20, project_id: 2 } });
  const twice = throughStorage(once.overlay, once.bases);
  const fresh = without(versioned(payload, 46), 30);
  const next = reviveDraft(fresh, twice.overlay, twice.bases);
  assert.deepEqual(next.held.i20.more, [21, 22]);
  // Einmal zurückgeholt, ist er einer von heute.
  assert.equal(throughStorage(next, {}).overlay.doomed_old, undefined);
});

test('Entwurf: Führt eine andere Fassung andere Werte, kommt jeder an seinen Platz; was fehlt, ist leer', () => {
  const payload = versioned(standard(), 40);
  const overlay = run(payload, [remove(payload, 'i30')]);
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key) };
  saveDraft(storage, 'x', { overlay, bases: {}, stamp: 1 });
  const [[name, text]] = items;
  const stored = JSON.parse(text);
  const plainRow = rowOf(payload, 30).slice(0, -1);
  stored.overlay.doomed_fields = ['neu', ...SEEN_FIELDS.filter((field) => field !== 'subject')];
  stored.overlay.doomed.i30.row = ['?', ...plainRow.filter((_, at) => SEEN_FIELDS[at] !== 'subject')];
  items.set(name, JSON.stringify(stored));
  assert.deepEqual(loadDraft(storage, 'x').overlay.doomed.i30.row, plainRow.map((value, at) => (SEEN_FIELDS[at] === 'subject' ? null : value)));
});

// --- Die Wege durch die Karte, gegen einen nachgebauten Server mit Verlauf ---

// Prüft Löschaufträge wie der Server (deleterule.js). Stempel sind sekundengenau: Ein Kommentar oder eine Änderung in
// derselben Sekunde bewegt keinen (quiet).
//   foreign*   jemand anderes;  elsewhere  dieselbe Person in einem zweiten Tab
//   failOn / loseOn  { [n]: true }: Die n-te Anfrage kommt nicht an / ihre Antwort geht verloren;  failLoad: auch das Laden scheitert
//   refuse     { [nummer]: Ergebnis }: was der Server zu einem Ticket sagt, statt es anzuwenden
//   limit      true: über der Ladegrenze, erledigte Tickets fehlen im Stand;  hidden: Tickets, die die Person nicht sehen darf
//   projects   die Projekte der Karte: Was in einem anderen liegt, lädt sie nicht
function markServer() {
  const server = { data: structuredClone(standard()), calls: [], clock: 0, failOn: {}, loseOn: {}, failLoad: false, refuse: {}, limit: false, hidden: new Set(), projects: null };
  const ledger = createLedger(server.data, () => `2026-12-21T11:00:${String(server.clock++).padStart(2, '0')}Z`);
  const { find, change } = ledger;
  server.find = find;
  server.foreign = (id, attrs, options) => change(id, 'andere', attrs, options);
  server.elsewhere = (id, attrs, options) => change(id, 'ich', attrs, options);
  server.foreignRemove = (id) => ledger.remove(id, 'andere');
  server.foreignAdd = (parent, id) => ledger.add(I(id, { subject: 'Fremd neu', parent_id: parent, project_id: find(parent).project_id, author_id: 99 }), 'andere');
  server.view = () => {
    const view = structuredClone(server.data);
    view.issues = view.issues.filter((issue) => !server.hidden.has(issue.id) && !(server.limit && issue.closed) && (server.projects?.includes(issue.project_id) ?? true));
    return view;
  };
  const answer = (changes) => {
    const before = new Map(server.data.issues.map((issue) => [issue.id, issue.updated_on]));
    return changes.map((item) => {
      const key = `i${item.id}`;
      if (!find(item.id)) return { key, status: 'gone' };
      if (server.refuse[item.id]) return { key, ...server.refuse[item.id] };
      if (item.op === 'update') {
        change(item.id, 'ich', item.attrs);
        return { key, status: 'updated' };
      }
      if (!item.base.stamps || typeof item.base.stamps !== 'object') return { key, status: 'rejected', errors: ['Die Änderung ist fehlerhaft.'] };
      const refusal = ledger.refusal(item, before, (id) => server.hidden.has(id));
      if (refusal) return { key, ...refusal };
      ledger.remove(item.id, 'ich');
      return { key, status: 'deleted' };
    });
  };
  server.io = {
    async token() { return 'frisch'; },
    async apply(body) {
      const n = server.calls.length + 1;
      if (server.failOn[n]) {
        server.calls.push(null);
        throw new ApiError('network', 'offline');
      }
      server.calls.push(structuredClone(body.changes));
      const results = answer(body.changes);
      if (server.loseOn[n]) throw new ApiError('network', 'Antwort verloren');
      return { results, data: server.view() };
    },
    async load() {
      if (server.failLoad) throw new ApiError('network', 'offline');
      return server.view();
    },
    async details({ ids }) {
      const detail = (id) => ({ updated_on: find(id).updated_on, editable: true, description: '', required: [], readonly: [], hidden: [], derived: [], allowed: {}, custom_fields: [], choices: {} });
      return { issues: Object.fromEntries(ids.filter(find).map((id) => [id, detail(id)])) };
    },
  };
  return server;
}

const page = (server, options = {}) => createController({ payload: server.view(), io: server.io, onChange() {}, onLost() {}, ...options });
// Was in der Änderungsliste an Ergebnissen steht – ohne die Zeilen, die ein Konflikt mitbringt, und ohne leere Angaben.
const brief = ({ issues, mark, itself, ...held }) => Object.fromEntries(Object.entries(held).filter(([, value]) => !Array.isArray(value) || value.length));
const heldAll = (controller) => Object.fromEntries(controller.pending().filter((change) => change.held).map((change) => [change.key, brief(change.held)]));
const alive = (server, ...ids) => ids.map((id) => Boolean(server.find(id)));
// Die Seite lädt neu, und die Person holt ihren Entwurf zurück.
function reload(server, controller) {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, 'x', { ...controller.draft(), stamp: 1 });
  const next = page(server);
  assert.equal(next.restoreDraft(loadDraft(storage, 'x')), true);
  return next;
}

test('Löschen (J-W1): Was jemand anderes gleich nach dem Laden geändert hat, wird auch nach einer eigenen Änderung nicht gelöscht', async () => {
  // In derselben Sekunde wie der gesehene Stand – der Stempel bewegt sich nicht.
  for (const foreign of [
    (server) => server.foreign(20, { subject: 'Fremd, gleich nach dem Laden' }, { quiet: true }),
    (server) => server.foreign(21, { subject: 'Fremd, gleich nach dem Laden' }, { quiet: true }),
    (server) => server.foreign(20, {}, { quiet: true }), // nur ein Kommentar
    (server) => server.foreign(20, { subject: 'Fremd, eine Sekunde später' }),
  ]) {
    const server = markServer();
    const controller = page(server);
    foreign(server);
    controller.remove('i20');
    server.elsewhere(21, { description: 'Von mir, im zweiten Tab' });
    const summary = await controller.save();
    assert.deepEqual([summary.saved, summary.failed], [0, 1]);
    assert.deepEqual(alive(server, 20, 21), [true, true]);
    assert.equal(heldAll(controller).i20.status, 'conflict');
    assert.equal(server.calls[0][0].base.mark, 0); // die Marke des Stands, den die Karte geladen hat
  }
});

test('Löschen: Eigene frühere Änderungen sind auch nach der Verlaufsmarke kein Konflikt – eine frühere Portion, ein zweiter Tab', async () => {
  // Eine Unteraufgabe verlässt in der ersten Portion ihr Oberticket; das wird in der zweiten gelöscht.
  const pulled = markServer();
  const first = page(pulled, { chunkSize: 1 });
  first.move('i21', 'i10');
  first.remove('i20');
  assert.deepEqual(await first.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.deepEqual(alive(pulled, 20, 21), [false, true]);
  const { seen, ...base } = pulled.calls[1][0].base;
  assert.deepEqual(base, { updated_on: T0, descendants: [], stamps: {}, mark: 0, project_id: 2 });
  assert.deepEqual(Object.keys(seen.rows), ['20']); // #21 hat den Ast in der ersten Portion verlassen

  const tab = markServer();
  const second = page(tab);
  second.remove('i20');
  tab.elsewhere(21, { description: 'Von mir, im zweiten Tab' });
  assert.deepEqual(await second.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual(alive(tab, 20, 21), [false, false]);
});

const FOREIGN = [
  ['eine neue Unteraufgabe darunter', (server) => server.foreignAdd(20, 500)],
  ['eine Änderung am Ticket', (server) => server.foreign(20, { subject: 'Fremd geändert' })],
  ['eine Änderung an seiner Unteraufgabe', (server) => server.foreign(21, { subject: 'Fremd geändert' })],
  ['ein Kommentar in derselben Sekunde', (server) => server.foreign(21, {}, { quiet: true })],
];
// Wie die fremde Änderung in den geladenen Stand kommt, bevor der Auftrag für #20 hinausgeht.
const WAYS = [
  ['die Seite lädt neu, der Entwurf kommt zurück', async (server, controller) => reload(server, controller)],
  ['eine frühere Portion kommt an, die nächste scheitert', async (server, controller) => {
    server.failOn = { 2: true };
    const summary = await controller.save();
    assert.equal(summary.status === 'failed' || summary.failed === 1, true); // geht die zweite gar nicht erst hinaus, ist sie auch nicht gespeichert
    server.failOn = {};
    return controller;
  }],
  ['die Antwort auf die erste Portion geht verloren, die Karte sieht nach', async (server, controller) => {
    server.loseOn = { 1: true };
    assert.equal((await controller.save()).status, 'failed');
    server.loseOn = {};
    return controller;
  }],
];

for (const [way, advance] of WAYS) {
  test(`Hineingezogenes Ticket (J-W3): Was jemand inzwischen daran geändert hat, wird nicht still mitgelöscht – ${way}`, async () => {
    for (const [name, foreign] of FOREIGN) {
      const server = markServer();
      const first = page(server, { chunkSize: 1 });
      first.rename('i10', 'Mein Titel');
      first.move('i20', 'i30');
      first.remove('i30');
      foreign(server);
      const controller = await advance(server, first);
      await controller.save();
      assert.deepEqual(alive(server, 20, 21), [true, true], name);
      if (server.find(500) === undefined && name.includes('neue')) assert.fail(`${name}: #500 wurde gelöscht`);
      // Eine neue Unteraufgabe geht mit dem gelöschten Ziel: Dort fragt der Konflikt. Sonst am Ticket selbst.
      assert.equal(heldAll(controller)[name.includes('neue') ? 'i30' : 'i20']?.status, 'conflict', name);
      assert.equal(server.find(10).subject, 'Mein Titel', name); // der Rest ist gespeichert
    }
  });

  test(`Hineingezogenes Ticket: Ohne fremde Änderung wird es mitgelöscht – ${way}`, async () => {
    const server = markServer();
    const first = page(server, { chunkSize: 1 });
    first.rename('i10', 'Mein Titel');
    first.move('i20', 'i30');
    first.remove('i30');
    const controller = await advance(server, first);
    await controller.save();
    assert.deepEqual(alive(server, 20, 21, 30), [false, false, false]);
    assert.deepEqual(heldAll(controller), {});
    assert.equal(controller.dirty, false);
  });
}

test('Direkt gelöschtes Ticket, dessen eigener Umzug mit offenem Ausgang hinausging: Was jemand inzwischen daran geändert hat, wird nicht still gelöscht', async () => {
  for (const [name, foreign] of [
    ['eine fremde Änderung', (server) => server.foreign(15, { subject: 'Fremd geändert' })],
    ['ein fremder Kommentar in derselben Sekunde', (server) => server.foreign(15, {}, { quiet: true })],
    ['nichts Fremdes', () => {}],
  ]) {
    const server = markServer();
    const controller = page(server, { chunkSize: 1 });
    controller.move('i15', 'p2');
    controller.remove('i14');
    // Der Umzug kommt an, die Antwort geht verloren, und auch das Nachsehen scheitert: Die Karte zeigt weiter den alten Stand.
    server.loseOn = { 1: true };
    server.failLoad = true;
    assert.equal((await controller.save()).status, 'failed');
    server.loseOn = {};
    server.failLoad = false;
    controller.remove('i15'); // entschieden am alten Stand
    foreign(server);
    await controller.save();
    const order = server.calls.flat().find((change) => change?.op === 'delete' && change.id === 15);
    if (name === 'nichts Fremdes') {
      assert.deepEqual(alive(server, 14, 15), [false, false], name);
      assert.equal(controller.dirty, false, name);
    } else {
      assert.deepEqual(alive(server, 15), [true], name);
      assert.equal(heldAll(controller).i15?.status, 'conflict', name);
    }
    // Der Auftrag für #15 trägt den Stand, den die Person beim Löschen vor sich hatte: vor dem eigenen Umzug.
    assert.deepEqual([order.base.updated_on, order.base.mark, order.base.project_id], [T0, 0, 1], name);
  }
});

test('Speichern in Portionen: Hängt jemand das Ziel meines Umzugs inzwischen unter ein Ticket, das ich lösche, wird das umgezogene Ticket nicht gelöscht', async () => {
  const server = markServer();
  const controller = page(server, { chunkSize: 1 });
  controller.rename('i10', 'Mein Titel'); // geht als Erstes hinaus
  controller.remove('i30');
  controller.move('i20', 'i10');
  // Während die erste Portion unterwegs ist, hängt jemand #10 unter #30.
  const apply = server.io.apply;
  server.io.apply = async (...args) => {
    if (server.calls.length === 0) server.foreign(10, { parent_id: 30 });
    return apply(...args);
  };
  await controller.save();
  assert.deepEqual(alive(server, 20, 21, 30, 10), [true, true, true, true]);
  assert.equal(server.calls.flat().some((change) => change.op === 'delete' && change.id === 20), false);
  // Ein Konflikt: Mit #30 ginge jetzt #10 mit allem darunter – auch #20, das die Person dorthin hängen wollte.
  assert.deepEqual(heldAll(controller), { i30: { status: 'conflict', reason: 'more', more: [10, 11, 12, 13, 14, 15, 20, 21] } });
  assert.equal(server.find(20).parent_id, null); // und auch nicht umgehängt
  controller.resolveTheirs('i30');
  await controller.save();
  assert.deepEqual([server.find(20).parent_id, alive(server, 30), controller.dirty], [10, [true], false]);
});

test('Löschen (P8): Hat jemand anderes einen Wert geändert, ohne dass es am Ticket steht, verdeckt ihn kein eigener Eintrag', async () => {
  const server = markServer();
  const controller = page(server);
  controller.remove('i10');
  // Jemand verschiebt #15 still (über einen Vorgänger); selbst habe ich dort nur den Betreff geändert.
  server.foreign(15, { due_date: '2026-12-30' }, { silent: true });
  server.elsewhere(15, { subject: 'Von mir' });
  assert.deepEqual([(await controller.save()).failed, alive(server, 10, 15)], [1, [true, true]]);
  // Der Konflikt nennt das Ticket, an dem es geschah – nicht die Obertickets, die nur hochrechnen.
  assert.deepEqual(heldAll(controller).i10, { status: 'conflict', reason: 'descendant_changed', changed: [15] });

  // Selbst verschoben: Das erklärt, was Redmine hochrechnet – ohne Konflikt.
  const mine = markServer();
  const own = page(mine);
  own.remove('i10');
  mine.elsewhere(15, { due_date: '2026-12-30' });
  assert.equal((await own.save()).saved, 1);
  assert.deepEqual(alive(mine, 10, 15), [false, false]);
});

test('Hineingezogenes Ticket (P15): Hat es eine höhere Nummer als sein gelöschtes Ziel und fällt die Portionsgrenze dazwischen, wird es trotzdem gelöscht', async () => {
  for (const chunkSize of [1, 2, 50]) {
    const server = markServer();
    const lost = [];
    const controller = page(server, { chunkSize, onLost: (what) => lost.push(what) });
    controller.move('i30', 'i20');
    controller.remove('i20');
    const summary = await controller.save();
    assert.deepEqual([summary.saved, summary.failed, alive(server, 20, 21, 30), lost], [2, 0, [false, false, false], []], `Portion ${chunkSize}`);
    assert.equal(controller.dirty, false);
  }
});

test('Zurückgehaltenes Löschen: Die Änderungsliste nennt, was erst wegziehen muss', () => {
  initI18n(readLocale('de'));
  const payload = standard();
  const ctx = { tree: treeOf(payload), payload, t, formatTime: String };
  assert.deepEqual(describeHeld({ status: 'skipped', reason: 'child_stays', ids: [13, 77] }, ctx), {
    kind: 'skipped', title: 'Zurückgehalten',
    lines: ['Vorher muss noch wegziehen, was darunter hängt: #13 „T13“, #77. Solange dieser Umzug offen ist, wird nicht gelöscht.'],
  });
});

test('Löschen (P16): Ist der Umzug einer Unteraufgabe strittig, wartet das Löschen darüber – EIN Konflikt, am richtigen Ticket', async () => {
  for (const chunkSize of [1, 50]) {
    const server = markServer();
    const controller = page(server, { chunkSize });
    controller.rename('i13', 'Meiner');
    controller.move('i13', 'p2');
    controller.remove('i10');
    server.refuse = { 13: { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: 'Fremd' } } } };
    server.foreign(13, { subject: 'Fremd' });
    await controller.save();
    assert.deepEqual(alive(server, 10, 11, 13), [true, true, true]);
    assert.deepEqual(heldAll(controller).i10, { status: 'skipped', reason: 'child_stays', ids: [13] });
    assert.deepEqual([heldAll(controller).i13.status, controller.pending().length], ['conflict', 2]);
    // Entscheidet die Person den Umzug, geht beides mit dem nächsten Speichern.
    server.refuse = {};
    controller.resolveMine('i13');
    await controller.save();
    assert.deepEqual([alive(server, 10, 11, 13), controller.dirty], [[false, false, true], false], `Portion ${chunkSize}`);
  }
});

test('Löschen: Lehnt der Server ab oder hält er zurück, bleibt der gesehene Stand die Grundlage – eine fremde Änderung geht nicht unter', async () => {
  for (const answer of [{ status: 'rejected', errors: ['Keine Berechtigung.'] }, { status: 'skipped', reason: 'child_stays', ids: [21] }]) {
    const server = markServer();
    const controller = page(server);
    controller.remove('i20');
    server.foreign(20, { subject: 'Fremd' });
    server.foreignAdd(20, 500);
    server.refuse = { 20: answer };
    await controller.save();
    // Die Absage bleibt stehen – neben der Frage, was mit der Unteraufgabe geschehen soll, die inzwischen dazukam.
    assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'more', ...(answer.errors ? { errors: answer.errors } : {}), more: [500] });
    server.refuse = {};
    await controller.save();
    server.foreignRemove(500);
    server.elsewhere(10, { subject: 'Damit es etwas zu holen gibt' });
    controller.rename('i10', 'Anders');
    await controller.save();
    // Das Recht ist jetzt da: Jetzt kommt die Frage nach der fremden Änderung – statt mit dem Stand von jetzt zu löschen.
    await controller.save();
    assert.deepEqual(alive(server, 20, 21), [true, true]);
    assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'changed' });
  }
});

test('Entfallener Umzug (L-1): Löscht jemand das Ziel, während die Karte offen ist, wird das herausgezogene Ticket nie mitgelöscht – im ersten Speichern nicht und im nächsten auch nicht', async () => {
  for (const chunkSize of [1, 50]) {
    const server = markServer();
    const controller = page(server, { chunkSize });
    controller.move('i21', 'i30');
    controller.remove('i20');
    server.foreignRemove(30);
    server.refuse = { 21: { status: 'rejected', errors: ['Das Oberticket gibt es nicht.'] } };
    const summary = await controller.save();
    assert.deepEqual([summary.saved, summary.failed], [0, 2], `Portion ${chunkSize}`); // auch das Löschen ist nicht gespeichert
    assert.deepEqual(heldAll(controller), { i20: { status: 'conflict', reason: 'more', more: [21] } });
    for (let n = 0; n < 3; n += 1) await controller.save();
    assert.deepEqual(alive(server, 20, 21), [true, true]);
    // Die Person entscheidet: erst jetzt.
    controller.resolveMine('i20');
    server.refuse = {};
    await controller.save();
    assert.deepEqual([alive(server, 20, 21), controller.dirty], [[false, false], false]);
  }
});

test('Gemerkter Stand (L-2): Ändert jemand ein vorgemerktes Ticket und wird danach sein Oberticket gelöscht, geht die fremde Änderung nicht unter', async () => {
  const ways = {
    'abgelehnt, dann das Oberticket': async (server, controller) => {
      server.refuse = { 21: { status: 'rejected', errors: ['Zeit gebucht'] } };
      await controller.save();
      server.refuse = {};
      return controller;
    },
    'der Entwurf kommt zurück': async (server, controller) => reload(server, controller),
    'die Antwort geht verloren': async (server, controller) => {
      server.failOn = { 1: true };
      await controller.save();
      server.failOn = {};
      return controller;
    },
  };
  for (const [name, advance] of Object.entries(ways)) {
    for (const foreign of [{ subject: 'FREMD: bitte nicht löschen' }, {}]) {
      const server = markServer();
      const first = page(server);
      first.remove('i21');
      server.foreign(21, foreign);
      const controller = await advance(server, first);
      controller.remove('i20');
      await controller.save();
      assert.deepEqual(alive(server, 20, 21), [true, true], name);
      assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'descendant_changed', changed: [21] }, name);
    }
  }
});

test('Über der Ladegrenze (L-5): Wird eine gesehene Unteraufgabe erledigt und nicht mehr geladen, nennt der Konflikt sie – und „Trotzdem löschen“ löscht', async () => {
  for (const [name, chunkSize] of [['vor dem Speichern', 50], ['in einer früheren Portion', 1]]) {
    const server = markServer();
    server.limit = true;
    const controller = page(server, { chunkSize });
    if (chunkSize === 1) controller.rename('i10', 'neu');
    controller.remove('i20');
    server.foreign(21, { status_id: 5, closed: true });
    await controller.save();
    assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'descendant_changed', changed: [21] }, name);
    controller.resolveMine('i20');
    await controller.save();
    assert.deepEqual([alive(server, 20, 21), controller.dirty], [[false, false], false], name);
  }
});

test('Über der Ladegrenze (L-5): War eine erledigte Unteraufgabe von Anfang an nicht geladen, sagt der Konflikt das; mit „Trotzdem löschen“ geht sie mit', async () => {
  initI18n(readLocale('de'));
  const server = markServer();
  server.limit = true;
  server.foreign(21, { status_id: 5, closed: true, subject: 'Altes' });
  const controller = page(server);
  controller.remove('i20');
  await controller.save();
  const ctx = { tree: controller.tree, payload: controller.payload, t, formatTime: String };
  assert.deepEqual(describeHeld(controller.pending()[0].held, ctx).lines,
    ['Darunter hängen auch Tickets, die diese Karte nicht lädt (etwa erledigte, wenn sie sonst zu groß wäre): #21 „Altes“. „Trotzdem löschen“ löscht sie mit.']);
  controller.resolveMine('i20');
  await controller.save();
  assert.deepEqual([alive(server, 20, 21), controller.dirty], [[false, false], false]);
});

test('Darunter hängt, was ich nicht (mehr) sehen darf: Das Löschen wird abgelehnt, nicht zurückgehalten', async () => {
  const server = markServer();
  const controller = page(server);
  controller.remove('i20');
  server.foreign(21, {});
  server.hidden.add(21);
  await controller.save();
  assert.equal(heldAll(controller).i20.status, 'rejected');
  assert.deepEqual(alive(server, 20, 21), [true, true]);
});

test('Entfallener Umzug (L-1): Hängt jemand das Ziel unter ein anderes gelöschtes Ticket, wartet auch das Löschen des alten Asts – und das Speichern sagt es', async () => {
  const server = markServer();
  const controller = page(server, { chunkSize: 1 });
  controller.rename('i10', 'Meiner');
  controller.move('i21', 'i30');
  controller.remove('i20');
  controller.remove('i14');
  const { apply } = server.io;
  server.io.apply = async (...args) => {
    if (server.calls.length === 0) server.foreign(30, { parent_id: 14, project_id: 3 });
    return apply(...args);
  };
  const first = await controller.save();
  // In der Liste steht auch am anderen, worauf es wartet.
  assert.deepEqual([first.saved, first.failed, heldAll(controller)],
    [1, 2, { i14: { status: 'conflict', reason: 'more', more: [21, 30] }, i20: { status: 'skipped', reason: 'child_stays', ids: [21] } }]);
  const again = await controller.save();
  assert.deepEqual([again.status, again.failed, alive(server, 14, 20, 21, 30)], ['saved', 1, [true, true, true, true]]);
  // „Ticket behalten“: #21 zieht um, #20 geht, #14 bleibt mit #30.
  controller.resolveTheirs('i14');
  await controller.save();
  assert.deepEqual([alive(server, 14, 20, 21, 30), server.find(21).parent_id, controller.dirty], [[true, false, true, true], 30, false]);
});

test('„Trotzdem löschen“ gilt nur für das, was der Konflikt genannt hat: Was jemand anderes sonst noch geändert hat, fragt das nächste Speichern', async () => {
  // Der Server nennt auf einmal, was er findet: das Ticket selbst und jede geänderte Unteraufgabe.
  const all = markServer();
  const first = page(all);
  first.remove('i10');
  for (const id of [10, 12, 15]) all.foreign(id, { subject: `Fremd ${id}` });
  await first.save();
  assert.deepEqual(heldAll(first).i10, { status: 'conflict', reason: 'changed', changed: [12, 15] });
  // Während die Person liest, ändert jemand #13; ein anderes Speichern bringt den neuen Stand.
  all.foreign(13, {});
  first.rename('i30', 'Anders');
  await first.save();
  first.resolveMine('i10');
  await first.save();
  assert.deepEqual(heldAll(first).i10, { status: 'conflict', reason: 'descendant_changed', changed: [13] });
  first.resolveMine('i10');
  await first.save();
  assert.deepEqual([alive(all, 10, 13), first.dirty], [[false, false], false]);

  // Auch wenn die Karte selbst fragt (eine neue Unteraufgabe), bleibt der Stand der anderen, wie die Person ihn sah.
  const server = markServer();
  let controller = page(server);
  controller.remove('i20');
  server.foreign(21, {}); // nur ein Kommentar: in der Karte nicht zu sehen
  server.foreignAdd(21, 500);
  controller = reload(server, controller);
  assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'more', more: [500] });
  controller.resolveMine('i20');
  await controller.save();
  assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'descendant_changed', changed: [21] });
  assert.deepEqual(alive(server, 20, 21, 500), [true, true, true]);
});

test('Ein geändertes und dann gelöschtes Ticket: Ist das Löschen strittig und wird es zurückgenommen, ist auch das fremd geänderte Feld strittig', async () => {
  const server = markServer();
  const controller = page(server);
  controller.rename('i30', 'Meiner');
  controller.remove('i30');
  server.foreign(30, { subject: 'Fremd' });
  await controller.save();
  assert.deepEqual(heldAll(controller).i30, { status: 'conflict', reason: 'changed' });
  controller.resolveMine('i30');
  controller.restore('i30');
  assert.deepEqual(heldAll(controller).i30, { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: 'Fremd' } } });
  await controller.save();
  assert.equal(server.find(30).subject, 'Fremd');
});

test('Über der Ladegrenze: Hängt ein offenes Ticket unter einem erledigten, steht es in der Karte woanders – entschieden wird es über den Konflikt, und wer es herauszieht, behält es', async () => {
  for (const pulls of [false, true]) {
    const server = markServer();
    server.limit = true;
    server.foreign(21, { status_id: 5, closed: true });
    server.foreignAdd(21, 500); // offen, unter dem erledigten #21
    const controller = page(server);
    assert.equal(controller.tree.nodes.get('i500').parent, 'p2');
    controller.remove('i20');
    await controller.save();
    assert.deepEqual(heldAll(controller).i20, { status: 'conflict', reason: 'descendants', unseen: [21, 500] });
    controller.resolveMine('i20');
    assert.equal(controller.tree.nodes.get('i500').removed, false);
    if (pulls) controller.move('i500', 'i10');
    await controller.save();
    assert.deepEqual([alive(server, 20, 21, 500), controller.dirty], [[false, false, pulls], false]);
  }
});

test('Ist das Oberticket einer mitgelöschten Unteraufgabe nicht mehr zu sehen, steht sie wieder als normales Ticket da – und wird nur gelöscht, wenn die Person es noch einmal sagt', async () => {
  const server = markServer();
  const controller = page(server);
  controller.remove('i11'); // samt #14 und #15 darunter
  server.hidden.add(14);
  controller.rename('i10', 'Bringt den neuen Stand');
  await controller.save();
  assert.equal(heldAll(controller).i11.status, 'rejected'); // darunter hängt, was ich nicht sehen darf
  assert.equal(controller.tree.nodes.get('i15').removed, false);
  controller.rename('i15', 'Daran arbeite ich weiter');
  server.hidden.delete(14);
  await controller.save();
  assert.deepEqual([alive(server, 11, 14, 15), server.find(15).subject], [[true, true, true], 'Daran arbeite ich weiter']);
  assert.deepEqual(heldAll(controller).i11.more, [15]); // jetzt steht es wieder darunter: gefragt wird noch einmal
});

test('Über den Konflikt entschieden, dann doch daran weitergearbeitet: Ein Ticket, das in der Karte woanders steht, geht nicht mehr mit', async () => {
  const server = markServer();
  server.limit = true;
  server.foreign(21, { status_id: 5, closed: true });
  server.foreignAdd(21, 500);
  const controller = page(server);
  controller.remove('i20');
  await controller.save();
  controller.resolveMine('i20');
  controller.rename('i500', 'Doch behalten');
  await controller.save();
  assert.deepEqual([alive(server, 20, 500), heldAll(controller).i20.unseen], [[true, true], [500]]);
});

// --- Was „Trotzdem löschen“ entscheidet, steht im Konflikt, und danach ist er entschieden (Nachprüfung L) ---

// Die Zeilen, die die Person am Löschen dieses Tickets liest.
function reads(controller, key) {
  initI18n(readLocale('de'));
  const held = controller.pending().find((change) => change.kind === 'delete' && change.key === key)?.held;
  return describeHeld(held, { tree: controller.tree, payload: controller.payload, t, key, formatTime: String })?.lines ?? [];
}
const belowCount = (controller, key) => controller.pending().find((change) => change.key === key).below;

test('Zieht jemand eine Unteraufgabe von einem gelöschten Ast in einen anderen, nennt der Konflikt dort sie – und am alten steht, dass sie bleibt', async () => {
  const server = markServer();
  const controller = page(server);
  controller.remove('i20');
  controller.remove('i30');
  server.foreign(21, { parent_id: 30, project_id: 1 });
  server.foreign(21, { subject: 'Angebot – nicht löschen' });
  await controller.save();
  assert.deepEqual(reads(controller, 'i30'),
    ['Das Ticket wurde seit dem Laden geändert.', 'Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #21 „Angebot – nicht löschen“.']);
  assert.deepEqual(reads(controller, 'i20'),
    ['Das Ticket wurde seit dem Laden geändert.', 'Hängt nicht mehr darunter und wird hier nicht mitgelöscht: #21 „Angebot – nicht löschen“.']);
  assert.deepEqual([belowCount(controller, 'i20'), belowCount(controller, 'i30')], [0, 1]);
  // Wer nur am alten Ast „Trotzdem löschen“ sagt, hat über #21 nicht entschieden.
  controller.resolveMine('i20');
  await controller.save();
  assert.deepEqual(alive(server, 20, 21, 30), [false, true, true]);
  controller.resolveMine('i30');
  await controller.save();
  assert.deepEqual([alive(server, 21, 30), controller.dirty], [[false, false], false]);
});

test('Über der Ladegrenze: Der Konflikt nennt auch die geladenen Tickets unter einem nicht geladenen, auch über mehrere Ebenen – und ist mit einem Schritt entschieden', async () => {
  const server = markServer();
  server.limit = true;
  server.foreign(21, { status_id: 5, closed: true, subject: 'Zwischen' });
  server.foreignAdd(21, 500);
  server.foreignAdd(500, 501);
  const controller = page(server);
  controller.remove('i20');
  await controller.save();
  assert.deepEqual(reads(controller, 'i20'), [
    'Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #500 „Fremd neu“, #501 „Fremd neu“.',
    'Darunter hängen auch Tickets, die diese Karte nicht lädt (etwa erledigte, wenn sie sonst zu groß wäre): #21 „Zwischen“. „Trotzdem löschen“ löscht sie mit.',
  ]);
  controller.resolveMine('i20');
  assert.equal(belowCount(controller, 'i20'), 3);
  await controller.save();
  assert.deepEqual([alive(server, 20, 21, 500, 501), controller.dirty], [[false, false, false, false], false]);
});

test('Hängt jemand einen ganzen Ast unter ein gelöschtes Ticket, nennt der Konflikt jedes Ticket daraus', async () => {
  const server = markServer();
  let controller = page(server);
  controller.remove('i30');
  server.foreign(14, { parent_id: 30 });
  controller = reload(server, controller); // die Karte merkt es selbst, ohne den Server zu fragen
  assert.deepEqual(reads(controller, 'i30'), ['Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #14 „T14“, #15 „T15“.']);
});

test('Zieht jemand eine Unteraufgabe aus der Karte heraus, sagt der Konflikt das; danach stimmt die Zahl, und er ist mit einem Schritt entschieden', async () => {
  const server = markServer();
  server.projects = [1, 2, 3];
  const controller = page(server);
  controller.remove('i20');
  server.foreign(21, { parent_id: null, project_id: 99, subject: 'Woanders' });
  await controller.save();
  assert.deepEqual(reads(controller, 'i20'),
    ['Das Ticket wurde seit dem Laden geändert.', 'Hängt nicht mehr darunter und wird hier nicht mitgelöscht: #21 „T21“.']); // so kannte die Person es
  assert.equal(belowCount(controller, 'i20'), 0);
  controller.resolveMine('i20');
  await controller.save();
  assert.deepEqual([alive(server, 20, 21), controller.dirty], [[false, true], false]);
});

test('Steht an zwei Ästen etwas zu entscheiden und wird das Oberticket des einen gelöscht, nennt der andere weiter, worum es geht', async () => {
  const server = markServer();
  const controller = page(server);
  controller.rename('i10', 'Bringt den neuen Stand');
  controller.remove('i21');
  controller.remove('i15');
  server.refuse = { 21: { status: 'rejected', errors: ['Zeit gebucht'] }, 15: { status: 'rejected', errors: ['Zeit gebucht'] } };
  server.foreignAdd(21, 500);
  server.foreignAdd(15, 501);
  await controller.save();
  const before = reads(controller, 'i15');
  assert.match(before.join(), /#501/);
  controller.remove('i20');
  assert.deepEqual(reads(controller, 'i15'), before);
  assert.match(reads(controller, 'i20').join(), /#500/);
});

test('Entwurf aus 1.1.2 oder 1.1.1: Auch dort nennt der Konflikt alles auf einmal und ist mit einem Schritt entschieden', async () => {
  for (const bases of [
    { i10: { updated_on: T0, mark: 0, seen_project: 1, below: { 11: T0, 12: T0, 13: T0, 14: T0, 15: T0 } } },
    { i10: { updated_on: T0, below: { 11: T0, 12: T0, 13: T0, 14: T0, 15: T0 } } },
  ]) {
    const server = markServer();
    const controller = page(server);
    controller.restoreDraft(throughStorage({ ...emptyOverlay(), deleted: ['i10'] }, bases));
    server.foreign(12, { subject: 'Fremd' });
    server.foreign(10, {});
    server.foreignAdd(13, 500);
    await controller.save();
    const { reason, changed, unseen } = heldAll(controller).i10;
    assert.deepEqual([reason, changed, unseen], ['changed', [12, 13], [500]]);
    controller.resolveMine('i10');
    await controller.save();
    assert.deepEqual([alive(server, 10, 12, 500), controller.dirty], [[false, false, false], false]);

    const calm = markServer();
    const other = page(calm);
    other.restoreDraft(throughStorage({ ...emptyOverlay(), deleted: ['i10'] }, bases));
    await other.save();
    assert.deepEqual([alive(calm, 10, 12), other.dirty], [[false, false], false]);
  }
});

test('Ein Ticket mit strittigem Betreff unter ein gelöschtes gezogen: Es wird gelöscht, wie die Karte es zeigt', async () => {
  const server = markServer();
  const lost = [];
  const controller = page(server, { onLost: (what) => lost.push(what) });
  controller.rename('i21', 'Meiner');
  server.foreign(21, { subject: 'Fremd' });
  server.refuse = { 21: { status: 'conflict', fields: { subject: { mine: 'Meiner', theirs: 'Fremd' } } } };
  await controller.save();
  server.refuse = {};
  controller.move('i21', 'i30');
  controller.remove('i30');
  assert.equal(controller.tree.nodes.get('i21').removed, true);
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.deepEqual([alive(server, 20, 21, 30), lost, controller.dirty], [[true, false, false], [], false]);
});

test('Wartet ein Löschen auf eines, das selbst wartet, steht auch das in der Liste', async () => {
  const server = markServer();
  const controller = page(server, { chunkSize: 1 });
  controller.rename('i20', 'Bringt den neuen Stand');
  controller.move('i14', 'p2');
  for (const key of ['i14', 'i10', 'i30']) controller.remove(key);
  server.foreign(10, { parent_id: 30 });
  server.foreignAdd(12, 500);
  await controller.save();
  // Alle drei hängen in Redmine jetzt in einem Ast; gefragt wird, wo die neue Unteraufgabe dazukam.
  assert.deepEqual(heldAll(controller), {
    i10: { status: 'conflict', reason: 'more', more: [500] },
    i30: { status: 'skipped', reason: 'child_stays', ids: [500] },
    i14: { status: 'skipped', reason: 'goes_with', ids: [30] },
  });
});

test('Lehnt Redmine ein Löschen ab und erledigt sich eine Frage daneben von selbst, bleibt der Grund der Absage stehen', async () => {
  const server = markServer();
  const controller = page(server, { chunkSize: 1 });
  controller.remove('i20');
  controller.remove('i30');
  server.refuse = { 20: { status: 'rejected', errors: ['Zeit gebucht'] } };
  server.foreignAdd(21, 500);
  const { apply } = server.io;
  server.io.apply = async (...args) => {
    if (server.calls.length === 1) server.foreignRemove(500);
    return apply(...args);
  };
  await controller.save();
  assert.deepEqual(heldAll(controller), { i20: { status: 'rejected', errors: ['Zeit gebucht'] } });
});
