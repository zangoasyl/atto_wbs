// Mehrere Tabs derselben Karte: Bei beliebig vielen geht kein Auftrag zweimal hinaus, ohne dass die Person ausdrücklich
// gewarnt wurde – und keiner räumt den Entwurf eines anderen weg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/api.js';
import { ledgerServer } from './ledger.js';
import { add, browser, settled } from './tabs.js';

const turns = async (count = 12) => { for (let turn = 0; turn < count; turn += 1) await settled(); };
const many = (count) => Array.from({ length: count }, (_, at) => `Neu ${at + 1}`);
const pending = (tab) => tab.controller.pending().length;

// --- Der Reihe nach wiederherstellen und speichern ---

test('M-1: Ein zweiter Tab stellt den Entwurf wieder her, während der erste seine erste Portion speichert: Jedes neue Ticket entsteht genau einmal', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  for (const subject of many(55)) add(first, 'i10', subject);
  server.mode = ['slow'];
  const saving = first.saving.save();
  await turns();
  const second = openTab();
  await second.offered;
  let done = false;
  second.onPause = async () => {
    if (done) return;
    done = true;
    server.finish(); // die Antwort auf die erste Portion kommt beim ersten Tab an, bevor der zweite wieder fragt
    await saving;
  };
  await second.press('draft', 'restore');
  await saving;
  if (pending(second)) await second.saving.save();
  await turns();
  assert.deepEqual([server.doubled(), server.data.issues.length], [[], 9 + 55]);
  assert.match(first.text('save'), /^50 Änderungen gespeichert\. Nicht gesendet – ein anderer Tab hat/);
});

test('M-1 im Kleinen: ein neues Ticket und ein neuer Rahmen, zwei Anfragen', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Ticket');
  first.controller.addFrame({ kind: 'nodes', nodes: ['i12'], label: 'Rahmen' });
  server.mode = ['slow'];
  const saving = first.saving.save();
  await turns();
  const second = openTab();
  await second.offered;
  let done = false;
  second.onPause = async () => {
    if (done) return;
    done = true;
    server.finish();
    await saving;
  };
  await second.press('draft', 'restore');
  await saving;
  if (pending(second)) await second.saving.save();
  assert.deepEqual([server.doubled(), server.named('Ticket').length, server.data.layout.frames.length], [[], 1, 1]);
});

test('M-2: Zwei Tabs zeigen dasselbe alte Angebot; der eine speichert es und arbeitet weiter – der andere holt es nicht noch einmal zurück', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.leave();
  const [second, third] = [openTab(), openTab()];
  await second.press('draft', 'restore');
  await second.saving.save();
  second.controller.rename('i12', 'Weiter');
  await third.press('draft', 'restore');
  if (third.controller.can.save().ok) await third.saving.save();
  assert.deepEqual(server.doubled(), []);
  assert.match(third.text('draft-stale'), /^Den Entwurf gibt es nicht mehr: /);
  // Der Entwurf des zweiten liegt noch da: Er lebt, und ihm gehört er.
  assert.deepEqual([pending(second), pending(third)], [1, 0]);
  await second.saving.save();
  assert.equal(server.issue(12).subject, 'Weiter');
});

test('M-2 als Kette: Ein vierter Tab übernimmt vom zweiten, ein dritter hält noch das erste Angebot', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.leave();
  const [second, third] = [openTab(), openTab()];
  await second.press('draft', 'restore');
  add(second, 'i10', 'Zweites');
  const fourth = openTab();
  await fourth.offered;
  await fourth.press('draft', 'restore');
  await fourth.saving.save();
  await third.press('draft', 'restore');
  for (const tab of [second, third]) if (tab.controller.can.save().ok) await tab.saving.save();
  assert.deepEqual([server.doubled(), server.named('Neu').length, server.named('Zweites').length], [[], 1, 1]);
});

test('M-2 als Kette, mitten im Nachfragen: Ein dritter Tab nimmt dem zweiten den Entwurf ab, während der noch fragt, was ankam', async () => {
  for (const then of ['done', 'open', 'again', 'discard']) {
    const server = ledgerServer();
    const { openTab } = browser(server);
    const first = openTab();
    add(first, 'i10', 'Neu');
    first.controller.rename('i30', 'Meins');
    server.mode = ['half'];
    server.onApply = () => first.leave();
    void first.saving.save();
    await turns();
    server.onApply = null;
    const second = openTab();
    let third = null;
    second.onPause = async () => {
      if (third) return;
      third = openTab();
      third.onPause = () => server.finish();
      await third.press('draft', 'restore');
      if (then !== 'done') second.controller.stopWaiting();
    };
    await second.press('draft', 'restore');
    if (then === 'open') await second.press('draft', 'restore-open');
    if (then === 'again') await second.press('draft', 'restore');
    if (then === 'discard') await second.press('draft', 'discard-draft');
    third.controller.rename('i12', 'Weiter');
    for (const tab of [second, third]) if (tab.controller.can.save().ok) await tab.saving.save();
    assert.deepEqual([server.doubled(), server.named('Neu').length, server.issue(30).subject, server.issue(12).subject], [[], 1, 'Meins', 'Weiter'], then);
    if (['open', 'again'].includes(then)) assert.match(second.text('draft-stale'), /^Den Entwurf gibt es nicht mehr/, then);
    assert.deepEqual([pending(second), pending(third)], [0, 0], then);
  }
});

// --- Der übernommene Tab ---

// Der zweite Tab hat dem ersten den Entwurf abgenommen (sie wissen nichts voneinander) und alles gespeichert.
async function takenOver() {
  const server = ledgerServer();
  const world = browser(server);
  const first = world.openTab();
  add(first, 'i10', 'Neu');
  const second = world.openTab();
  await second.press('draft', 'restore');
  return { server, ...world, first, second };
}

test('M-3: Der übernommene Tab schreibt seinen alten Entwurf nicht wieder hin – auch nicht über „Speichern“ oder „Seite neu laden“', async () => {
  for (const act of [(tab) => tab.saving.save(), (tab) => tab.saving.reloadPage(), (tab) => tab.controller.rename('i12', 'Noch etwas')]) {
    const { server, openTab, slots, first, second } = await takenOver();
    await second.saving.save();
    assert.deepEqual(slots(), []);
    await act(first);
    assert.deepEqual(slots(), []);
    first.leave();
    const again = openTab();
    await again.offered;
    assert.equal(again.text('draft'), null);
    assert.equal(server.named('Neu').length, 1);
  }
});

test('M-3: Wird der erste Tab fertig, während der zweite mit dem übernommenen Entwurf weiterarbeitet, bleibt dessen Entwurf liegen', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  server.mode = ['slow'];
  const saving = first.saving.save();
  await turns();
  const second = openTab();
  await second.offered;
  second.onPause = () => second.controller.stopWaiting();
  await second.press('draft', 'restore');
  second.press('draft', 'restore-open');
  second.controller.rename('i12', 'Weitere Arbeit');
  server.finish();
  await saving;
  await turns();
  assert.equal(slots().length, 1);
  assert.deepEqual(slots()[0].overlay.edits, { i12: { subject: 'Weitere Arbeit' } });
  second.onPause = null;
  await second.saving.save();
  assert.deepEqual([server.doubled(), server.issue(12).subject, slots()], [[], 'Weitere Arbeit', []]);
});

test('Der übernommene Tab ist gesperrt, bis die Person entscheidet: hier verwerfen – oder ausdrücklich trotzdem behalten, mit der Warnung vor Doppelten', async () => {
  const { server, slots, first, second } = await takenOver();
  assert.match(first.text('draft-taken'), /^Ein anderer Tab hat die ungespeicherten Änderungen von hier übernommen.* legt neue Tickets doppelt an\./);
  assert.deepEqual(first.buttons('draft-taken'), ['Hier verwerfen', 'Trotzdem hier behalten']);
  assert.deepEqual([first.controller.locked, first.controller.can.save().ok], ['rules.draft_taken', false]);
  first.press('draft-taken', 'drop-here');
  assert.equal(first.reloads, 1);
  let asked = 0;
  first.hear('beforeunload', { preventDefault: () => { asked += 1; } });
  assert.equal(asked, 0); // nichts geht verloren: Es steht im anderen Tab

  first.press('draft-taken', 'keep-here');
  assert.deepEqual([first.text('draft-taken'), first.controller.locked], [null, null]);
  assert.equal(slots().length, 2); // beide haben wieder ihren eigenen Entwurf
  await second.saving.save();
  await first.saving.save();
  assert.equal(server.named('Neu').length, 2); // sie wollte es so, und war gewarnt
});

test('Ein Tab, den der Browser eingefroren oder aufgehoben hatte (pageshow), merkt beim Zurückkommen, dass sein Entwurf übernommen ist', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server, { talk: true });
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.freeze();
  first.hear('pagehide');
  const second = openTab();
  await second.offered; // der erste antwortet nicht: Sein Entwurf wird angeboten
  await second.press('draft', 'restore');
  await second.saving.save();
  first.frozen = false; // ohne nachgereichte Ereignisse
  first.hear('pageshow');
  assert.equal(first.controller.locked, 'rules.draft_taken');
  assert.equal(server.named('Neu').length, 1);
});

test('Merkt der übernommene Tab es nicht rechtzeitig, hält ihn die Prüfung vor dem Senden auf', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.freeze(); // hört nichts, sendet aber
  const second = openTab();
  await second.press('draft', 'restore');
  await first.saving.save();
  assert.deepEqual([server.bodies.length, first.text('save')], [0, 'Nicht gesendet – ein anderer Tab hat diese Änderungen übernommen. Arbeite dort weiter.']);
  await second.saving.save();
  assert.equal(server.named('Neu').length, 1);
});

// --- Tabs, die nichts miteinander zu tun haben ---

test('Jeder Tab hat seinen eigenen Entwurf: Keiner überschreibt oder räumt den eines anderen weg', async () => {
  for (const talk of [false, true]) {
    const server = ledgerServer();
    const { openTab, slots } = browser(server, { talk });
    const [first, second] = [openTab(), openTab()];
    first.controller.rename('i30', 'von A');
    second.controller.rename('i12', 'von B');
    assert.equal(slots().length, 2);
    await second.saving.save();
    assert.deepEqual(slots().map((draft) => Object.keys(draft.overlay.edits)), [['i30']]);
    // A stürzt ab: Seine Arbeit ist noch da.
    first.leave();
    const third = openTab();
    await third.offered;
    await third.press('draft', 'restore');
    await third.saving.save();
    assert.deepEqual([server.issue(30).subject, server.issue(12).subject, slots()], ['von A', 'von B', []]);
  }
});

test('Können die Tabs miteinander reden, wird der Entwurf eines offenen Tabs nicht angeboten – nur gesagt, dass es ihn gibt; der eines geschlossenen schon', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server, { talk: true });
  const first = openTab();
  for (const subject of many(55)) add(first, 'i10', subject);
  server.mode = ['slow'];
  const saving = first.saving.save();
  await turns();
  const second = openTab();
  assert.equal(second.controller.locked, 'rules.draft_pending'); // für den Augenblick, den die Antwort braucht
  await second.offered;
  assert.deepEqual([second.text('draft'), second.controller.locked], [null, null]);
  assert.match(second.text('draft-elsewhere'), /^In einem anderen Tab dieser Karte stehen ungespeicherte Änderungen vom /);
  server.finish();
  await saving;
  assert.deepEqual([server.doubled(), server.data.issues.length, first.text('save')], [[], 9 + 55, '55 Änderungen gespeichert.']);

  add(first, 'i10', 'Später');
  first.leave();
  const third = openTab();
  await third.offered;
  assert.match(third.text('draft'), /Wiederherstellen\?/);
  assert.equal(slots().length, 1);
});

test('Liegen mehrere Entwürfe da, kommt einer nach dem anderen: der jüngste zuerst', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const tabs = [openTab(), openTab()];
  tabs[0].controller.rename('i30', 'Erster');
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  tabs[1].controller.rename('i12', 'Zweiter');
  for (const tab of tabs) tab.leave();
  const third = openTab();
  await third.press('draft', 'discard-draft');
  await turns();
  assert.deepEqual(slots().map((draft) => draft.overlay.edits), [{ i30: { subject: 'Erster' } }]);
  await third.press('draft', 'restore');
  await third.saving.save();
  assert.deepEqual([server.issue(30).subject, server.issue(12).subject, slots()], ['Erster', 'T12', []]);
});

test('Ein Entwurf aus einer älteren Fassung (ein Platz für alle Tabs) wird angeboten und gehört danach diesem Tab', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server);
  const overlay = { edits: { i30: { subject: 'Alt' } }, created: {}, deleted: [], held: {}, seq: 0 };
  storage.setItem('attoWbsDraft:7:p1', JSON.stringify({ overlay, bases: { i30: { subject: 'T30' } }, stamp: 1 }));
  const [first, second] = [openTab(), openTab()];
  await first.press('draft', 'restore');
  assert.equal(storage.getItem('attoWbsDraft:7:p1'), null);
  assert.equal(slots().length, 1);
  await second.press('draft', 'restore');
  assert.match(second.text('draft-stale'), /^Den Entwurf gibt es nicht mehr/);
  await first.saving.save();
  assert.deepEqual([server.issue(30).subject, slots()], ['Alt', []]);
});

test('Klicken zwei Tabs gleichzeitig auf „Wiederherstellen“, bekommt ihn genau einer', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.leave();
  const tabs = [openTab(), openTab(), openTab()];
  await Promise.all(tabs.map((tab) => tab.press('draft', 'restore')));
  assert.deepEqual(tabs.map(pending).sort(), [0, 0, 1]);
  for (const tab of tabs) if (tab.controller.can.save().ok) await tab.saving.save();
  assert.equal(server.named('Neu').length, 1);
});

// --- Der Speicher ist nicht in allen Tabs im selben Augenblick neu ---

test('Übernimmt der zweite Tab genau, während der erste die nächste Portion hinausschickt, geht nichts doppelt hinaus – wie immer die beiden sich verfehlen', async () => {
  // stuck: Gleich nach dem Klick steckt der Hauptfaden des zweiten, bis seine Wartezeit um ist.
  for (const stuck of [false, true]) for (let late = -8; late < 24; late += 1) {
    const server = ledgerServer();
    const { openTab } = browser(server, { lag: 4 });
    const first = openTab({ chunkSize: 2 });
    for (const subject of many(5)) add(first, 'i10', subject);
    server.mode = ['slow', 'slow', 'slow'];
    const saving = first.saving.save();
    await turns(8);
    const second = openTab();
    second.onPause = () => server.finish();
    if (late < 0) server.finish(); // Portion 1 ist beantwortet; ob Portion 2 noch hinausgeht, hängt am Augenblick
    await turns(Math.max(0, -late));
    const restoring = second.press('draft', 'restore');
    if (stuck) second.block();
    await turns(Math.max(0, late));
    server.finish();
    await restoring;
    for (let turn = 0; turn < 40; turn += 1) {
      server.finish();
      await settled();
    }
    await saving;
    server.mode = [];
    if (pending(second)) await second.saving.save();
    await turns();
    assert.deepEqual([server.doubled(), server.data.issues.length], [[], 9 + 5], `${late} Augenblicke später, Hauptfaden steckt: ${stuck}`);
  }
});

test('Drei Tabs klicken im selben Augenblick auf „Wiederherstellen“ und sehen einander noch nicht: Einer bekommt den Entwurf', async () => {
  for (const apart of [0, 1, 3, 5]) {
    const server = ledgerServer();
    const { openTab } = browser(server, { lag: 4 });
    const first = openTab();
    add(first, 'i10', 'Neu');
    await turns(8);
    first.leave();
    const tabs = [openTab(), openTab(), openTab()];
    const clicks = [];
    for (const tab of tabs) {
      clicks.push(tab.press('draft', 'restore'));
      await turns(apart);
    }
    await Promise.all(clicks);
    await turns(20);
    assert.deepEqual(tabs.map(pending).sort(), [0, 0, 1], `${apart} Augenblicke auseinander`);
  }
});

test('Ein altes Angebot verwerfen, nachdem ein anderer Tab den Entwurf übernommen hat: Der frühere Besitzer hält seine Änderungen nicht wieder für seine', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const [first, second, third] = [openTab(), openTab(), openTab()];
  first.freeze();
  add(first, 'i10', 'Neu');
  await second.saving.offerDraft();
  await third.saving.offerDraft();
  await second.press('draft', 'restore');
  await third.press('draft', 'discard-draft');
  await first.saving.save();
  assert.equal(server.bodies.length, 0);
  await second.saving.save();
  assert.equal(server.named('Neu').length, 1);
});

test('Verwirft ein anderer Tab den Entwurf eines Tabs, der doch noch lebt, macht der einfach weiter: Niemand sonst hat seine Änderungen', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  const second = openTab();
  await second.press('draft', 'discard-draft');
  // Er liegt gleich wieder da, wird hier aber nicht noch einmal angeboten.
  assert.deepEqual([slots().length, second.text('draft'), second.controller.locked], [1, null, null]);
  assert.deepEqual([first.text('draft-taken'), first.controller.locked, pending(first)], [null, null, 1]);
  first.controller.rename('i12', 'Weiter');
  assert.equal(slots().length, 1);
  await first.saving.save();
  assert.deepEqual([server.named('Neu').length, server.issue(12).subject, slots()], [1, 'Weiter', []]);
});

// Neues Ticket „Neu 1“ …, zwei je Anfrage; die erste Anfrage ist unterwegs, und Redmine arbeitet daran.
async function savingInParts(server, tab, count) {
  for (const subject of many(count)) add(tab, 'i10', subject);
  server.mode = ['slow'];
  const saving = tab.saving.save();
  await turns();
  return saving;
}

test('N-1: Der Hauptfaden des ersten Tabs steckt, während der zweite den Entwurf übernimmt: Er kommt vor der nächsten Portion zur Ruhe, sieht es und sendet nicht', async () => {
  // Ganz vorbei, oder der zweite hat eben erst den Anspruch angemeldet.
  for (const finished of [true, false]) {
    const server = ledgerServer();
    const { openTab, slots } = browser(server);
    const first = openTab({ chunkSize: 2 });
    let saved = false;
    const saving = (async () => { await savingInParts(server, first, 5); })().then(() => { saved = true; });
    await turns(20);
    assert.equal(saved, false);
    const second = openTab();
    await second.offered;
    first.block();
    second.onPause = async () => {
      server.finish();
      if (!finished) await turns();
    };
    if (!finished) second.onBeat = () => server.finish(); // Portion 1 ist beantwortet, während der zweite noch wartet
    await second.press('draft', 'restore');
    await saving;
    await turns();
    assert.deepEqual([server.bodies.length, first.controller.locked], [1, 'rules.draft_taken'], `fertig: ${finished}`);
    if (pending(second)) await second.saving.save();
    await turns();
    assert.deepEqual([server.doubled(), server.data.issues.length], [[], 9 + 5]);
    // Und es bleibt nichts liegen, was später noch einmal angeboten würde.
    first.leave();
    second.leave();
    const third = openTab();
    await third.offered;
    assert.deepEqual([third.text('draft'), slots()], [null, []]);
  }
});

test('N-2: Stürzt der Tab in dem Augenblick nach dem Klick auf „Wiederherstellen“ ab, lässt sich der Entwurf danach noch verwerfen oder holen', async () => {
  for (const how of ['discard-draft', 'restore']) {
    const server = ledgerServer();
    const { openTab, slots, storage } = browser(server, { talk: true });
    const first = openTab();
    add(first, 'i10', 'Neu');
    first.leave();
    const second = openTab();
    await second.offered;
    second.onBeat = () => {
      second.leave();
      return new Promise(() => {});
    };
    void second.press('draft', 'restore');
    await turns();
    // Etwas später: Der Anspruch steht noch da, der Entwurf auch.
    const claim = storage.keys().find((key) => key.endsWith('!'));
    storage.setItem(claim, storage.getItem(claim).replace(/^\d+/, String(Date.now() - 60_000)));
    const third = openTab();
    await third.offered;
    await third.press('draft', how);
    assert.deepEqual([third.text('draft'), third.controller.locked, slots().length, pending(third)], how === 'restore' ? [null, null, 1, 1] : [null, null, 0, 0], how);
  }
});

test('N-2: … und lebt der erste Tab noch und behält die Änderungen „trotzdem“, bleibt sein alter Platz nicht liegen', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server, { talk: true });
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.freeze();
  const second = openTab();
  await second.offered;
  second.onBeat = () => {
    second.leave();
    return new Promise(() => {});
  };
  void second.press('draft', 'restore');
  await turns();
  first.thaw();
  await first.press('draft-taken', 'keep-here');
  assert.equal(slots().length, 1);
  await first.saving.save();
  first.leave();
  const third = openTab();
  await third.offered;
  assert.deepEqual([third.text('draft'), slots(), server.named('Neu').length], [null, [], 1]);
});

test('N-2, N-6: Ein offener Tab mit der Fassung 1.1.2 legt am alten Platz wieder ab: Das Angebot warnt vor den anderen Tabs, und „Verwerfen“ wirkt', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server, { talk: true });
  const overlay = { edits: { i30: { subject: 'Alt' } }, created: {}, deleted: [], held: {}, seq: 0 };
  const old = JSON.stringify({ overlay, bases: { i30: { subject: 'T30' } }, stamp: 1 });
  storage.setItem('attoWbsDraft:7:p1', old);
  const first = openTab();
  await first.offered;
  assert.match(first.text('draft'), /Wiederherstellen\?.* früheren Fassung.* lade sie dort neu/);
  await first.press('draft', 'restore');
  await first.saving.save();
  first.leave();
  const other = JSON.stringify({ overlay: { ...overlay, edits: { i30: { subject: 'Anders' } } }, bases: { i30: { subject: 'Alt' } }, stamp: 2 });
  storage.setItem('attoWbsDraft:7:p1', other);
  for (let again = 0; again < 2; again += 1) {
    const second = openTab();
    await second.offered;
    await second.press('draft', 'discard-draft');
    assert.deepEqual([second.text('draft'), second.controller.locked, slots()], [null, null, []]);
    storage.setItem('attoWbsDraft:7:p1', other);
  }
  // Ein Entwurf von heute braucht den Satz nicht.
  storage.removeItem('attoWbsDraft:7:p1');
  const third = openTab();
  add(third, 'i10', 'Neu');
  third.leave();
  const fourth = openTab();
  await fourth.offered;
  assert.doesNotMatch(fourth.text('draft'), /früheren Fassung/);
});

// Ein Tab bis 1.1.2 (old) bleibt beim Aktualisieren offen und legt seinen Entwurf immer wieder am alten Platz ab.
const oldDraft = (created, stamp = 1) => JSON.stringify({ overlay: { edits: {}, created, deleted: [], held: {}, seq: 2 }, bases: {}, stamp });
const fresh112 = (subject) => ({ parent: 'i10', subject, tracker_id: 1 });

test('Ein Tab bis 1.1.2 legt ab, was ein neuer Tab schon übernommen hat: Es wird nicht noch einmal angeboten, und das neue Ticket entsteht nur einmal', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server, { talk: true });
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu') }));
  const first = openTab();
  await first.offered;
  await first.press('draft', 'restore');
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu') }, 2)); // der alte Tab, nach seinem abgelehnten Speichern
  await first.saving.save();
  const second = openTab(); // … und neu geladen
  await second.offered;
  assert.deepEqual([second.text('draft'), second.controller.locked, slots()], [null, null, []]);
  assert.match(second.text('draft-known'), /hat schon ein anderer Tab/);
  assert.equal(server.named('Neu').length, 1);
  const third = openTab();
  await third.offered;
  assert.equal(third.text('draft-known'), null); // einmal gesagt genügt
});

test('Hat der alte Tab seither noch etwas dazugetan, wird es angeboten – und was der andere schon gespeichert hat, entsteht nicht noch einmal', async () => {
  const server = ledgerServer();
  const { openTab, storage } = browser(server, { talk: true });
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu') }));
  const first = openTab();
  await first.offered;
  await first.press('draft', 'restore');
  await first.saving.save();
  first.leave();
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu'), n2: fresh112('Dazu') }, 2));
  const second = openTab();
  await second.offered;
  assert.match(second.text('draft'), /Einen Teil davon hat schon ein anderer Tab/);
  await second.press('draft', 'restore');
  await second.saving.save();
  assert.deepEqual([server.named('Neu').length, server.named('Dazu').length, second.controller.dirty], [1, 1, false]);
});

test('Wird ein übernommener Entwurf verworfen, weil er sich nicht zurückholen lässt, gilt er nicht als anderswo vorhanden: Der alte Tab bekommt ihn wieder angeboten', async () => {
  const server = ledgerServer();
  const { openTab, storage } = browser(server, { talk: true });
  const text = JSON.stringify({ ...JSON.parse(oldDraft({ n1: fresh112('Neu') })), inDoubt: { created: { n1: fresh112('Neu') }, known: [10, 20, 30] } });
  storage.setItem('attoWbsDraft:7:p1', text);
  const first = openTab();
  await first.offered;
  first.controller.restoreDraftSettled = async () => null; // Redmine arbeitet noch
  await first.press('draft', 'restore');
  await first.press('draft', 'discard-draft');
  first.leave();
  storage.setItem('attoWbsDraft:7:p1', text);
  const second = openTab();
  await second.offered;
  assert.equal(second.text('draft-known'), null);
  assert.match(second.text('draft'), /früheren Fassung/);
});

test('Ist noch ungespeichert, was der andere Tab übernommen hatte, kommt dessen Entwurf zuerst dran', async () => {
  const server = ledgerServer();
  const { openTab, storage } = browser(server, { talk: true });
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu') }));
  const first = openTab();
  await first.offered;
  await first.press('draft', 'restore');
  first.leave();
  storage.setItem('attoWbsDraft:7:p1', oldDraft({ n1: fresh112('Neu'), n2: fresh112('Dazu') }, Date.now() + 1000));
  const second = openTab();
  await second.offered;
  assert.doesNotMatch(second.text('draft'), /anderer Tab/);
  await second.press('draft', 'restore');
  await second.saving.save();
  await turns();
  assert.match(second.text('draft'), /Einen Teil davon/);
  await second.press('draft', 'restore');
  await second.saving.save();
  assert.deepEqual([server.named('Neu').length, server.named('Dazu').length], [1, 1]);
});

test('N-3: Nimmt der Speicher des Browsers nichts mehr an, sagt die Karte es – einmal, bis es wieder geht', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server);
  const tab = openTab();
  add(tab, 'i10', 'Eins');
  assert.equal(tab.text('draft-unkept'), null);
  storage.full = true;
  add(tab, 'i10', 'Zwei');
  assert.match(tab.text('draft-unkept'), /^Der Browser kann die ungespeicherten Änderungen gerade nicht als Entwurf ablegen/);
  assert.equal(tab.notes.get('draft-unkept').closable, true);
  // Geschlossen bleibt geschlossen …
  tab.notes.delete('draft-unkept');
  add(tab, 'i10', 'Drei');
  assert.equal(tab.text('draft-unkept'), null);
  // … und geht es wieder, ist der Entwurf da und der Hinweis weg; beim nächsten Mal sagt sie es neu.
  storage.full = false;
  add(tab, 'i10', 'Vier');
  assert.equal(Object.keys(slots()[0].overlay.created).length, 4);
  storage.full = true;
  add(tab, 'i10', 'Fünf');
  assert.ok(tab.text('draft-unkept'));
  await tab.saving.save();
  assert.deepEqual([tab.text('draft-unkept'), tab.controller.dirty], [null, false]); // nichts mehr abzulegen
});

test('N-3: … auch, wenn der Speicher beim Übernehmen voll ist', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.leave();
  const second = openTab();
  storage.full = true;
  await second.press('draft', 'restore');
  assert.deepEqual([pending(second), slots().length], [1, 0]);
  assert.ok(second.text('draft-unkept'));
});

test('N-3: … und das Nachfragen scheitert dann auch noch: Der Entwurf steht nur noch auf dieser Seite, und die Karte sagt es', async () => {
  const server = ledgerServer();
  const { openTab, storage, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  server.mode = ['lost'];
  server.onApply = () => first.leave();
  void first.saving.save();
  await turns();
  const second = openTab();
  storage.full = true;
  server.down = new ApiError('network', 'weg');
  await second.press('draft', 'restore');
  assert.deepEqual([slots().length, second.buttons('draft')], [0, ['Wiederherstellen', 'Trotzdem weiterarbeiten', 'Verwerfen']]);
  assert.ok(second.text('draft-unkept'));
  server.down = null;
  await second.press('draft', 'restore');
  assert.deepEqual([second.text('draft-unkept'), pending(second), server.named('Neu').length], [null, 0, 1]);
});

test('N-4: Anderswo verworfen, hier noch offen: Der Entwurf liegt sofort wieder da, nicht erst nach der nächsten Änderung', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  const second = openTab();
  await second.press('draft', 'discard-draft');
  assert.equal(slots().length, 1);
  first.leave(); // stürzt ab, ohne dass noch etwas geschah
  const third = openTab();
  await third.press('draft', 'restore');
  assert.equal(pending(third), 1);
});

test('Anderswo verworfen, während das Angebot hier noch steht: Auch hier gibt es ihn nicht mehr', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.leave();
  const second = openTab();
  server.down = new ApiError('network', 'weg');
  second.controller.restoreDraftSettled = async () => null; // das Nachfragen scheiterte: Der Entwurf gehört schon diesem Tab
  await second.press('draft', 'restore');
  const third = openTab();
  await third.press('draft', 'discard-draft');
  await second.press('draft', 'restore');
  assert.match(second.text('draft-stale'), /^Den Entwurf gibt es nicht mehr/);
  assert.deepEqual([slots(), second.controller.locked], [[], null]);
});

test('N-5: Der zweite liegengebliebene Entwurf kommt, sobald der erste gespeichert ist – ohne Neuladen', async () => {
  for (const talk of [false, true]) {
    const server = ledgerServer();
    const { openTab, slots } = browser(server, { talk });
    const tabs = [openTab(), openTab(), openTab()];
    ['i30', 'i12', 'i11'].forEach((key, at) => tabs[at].controller.rename(key, `Neu ${key}`));
    for (const tab of tabs) tab.leave();
    const last = openTab();
    await last.offered;
    for (const left of [2, 1, 0]) {
      assert.equal(last.controller.locked, 'rules.draft_pending');
      await last.press('draft', 'restore');
      assert.equal(last.text('draft'), null);
      await last.saving.save();
      await turns();
      assert.equal(slots().length, left);
    }
    assert.deepEqual([last.text('draft'), last.controller.locked], [null, null]);
    assert.deepEqual(['i30', 'i12', 'i11'].map((key) => server.issue(Number(key.slice(1))).subject), ['Neu i30', 'Neu i12', 'Neu i11']);
  }
});

test('N-5: Was erst später liegen blieb, stört nicht mitten in der Arbeit: Es kommt nach dem nächsten Laden', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const first = openTab();
  const second = openTab();
  second.controller.rename('i30', 'von B');
  second.leave();
  first.controller.rename('i12', 'von A');
  await first.saving.save();
  await turns();
  assert.deepEqual([first.text('draft'), first.controller.locked], [null, null]);
});

test('Bleibt vom ersten Entwurf nichts zu speichern, kommt gleich der zweite', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server);
  const [first, second] = [openTab(), openTab()];
  second.controller.rename('i12', 'Zweiter');
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  first.controller.rename('i30', 'Erster');
  for (const tab of [first, second]) tab.leave();
  server.foreign(30, { subject: 'Erster' }); // steht schon so in Redmine
  const third = openTab();
  await third.press('draft', 'restore');
  await turns();
  assert.match(third.text('draft-stale'), /^Vom Entwurf gilt nichts mehr/);
  await third.press('draft', 'restore');
  assert.deepEqual(third.controller.overlay.edits, { i12: { subject: 'Zweiter' } });
});

test('Solange über einen übernommenen Entwurf nicht entschieden ist, räumt ihn nichts weg – auch „Seite neu laden“ nicht', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  server.mode = ['lost'];
  server.onApply = () => first.leave();
  void first.saving.save();
  await turns();
  server.onApply = null;
  const second = openTab();
  server.down = new ApiError('network', 'weg');
  await second.press('draft', 'restore');
  assert.match(second.text('draft'), /gescheitert/);
  second.saving.reloadPage();
  assert.equal(slots().length, 1);
});

test('Wer die Seite verlassen hat (der Browser hebt sie auf) oder wem der Entwurf genommen ist, antwortet anderen Tabs nicht mehr', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server, { talk: true });
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.hear('pagehide');
  const second = openTab();
  await second.offered;
  assert.match(second.text('draft'), /Wiederherstellen\?/); // er ist weg: Sein Entwurf wird angeboten
  first.hear('pageshow');
  const third = openTab();
  await third.offered;
  assert.equal(third.text('draft'), null); // wieder da
});

test('N-2: Der Tab, der übernehmen wollte, ist abgestürzt: Der gesperrte Besitzer verschweigt den Entwurf nicht – ein neuer Tab bietet ihn an', async () => {
  const server = ledgerServer();
  const { openTab } = browser(server, { talk: true });
  const first = openTab();
  add(first, 'i10', 'Neu');
  first.freeze();
  const second = openTab();
  await second.offered;
  second.onBeat = () => {
    second.leave();
    return new Promise(() => {});
  };
  void second.press('draft', 'restore');
  await turns();
  first.thaw();
  assert.equal(first.controller.locked, 'rules.draft_taken');
  const third = openTab();
  await third.offered;
  await third.press('draft', 'restore');
  assert.equal(pending(third), 1);
});

test('Klickt ein Tab auf sein überholtes Angebot, während ein anderer den Entwurf gerade übernimmt, nimmt er ihn dem nicht weg', async () => {
  const server = ledgerServer();
  const { openTab, slots } = browser(server);
  const first = openTab();
  add(first, 'i10', 'Neu');
  server.mode = ['lost'];
  server.onApply = () => first.leave();
  void first.saving.save();
  await turns();
  server.onApply = null;
  const second = openTab();
  server.down = new ApiError('network', 'weg');
  await second.press('draft', 'restore'); // gehört jetzt dem zweiten; nachfragen ging nicht
  const third = openTab();
  server.down = null;
  third.onBeat = async () => {
    third.onBeat = null;
    await second.press('draft', 'restore');
  };
  await third.press('draft', 'restore');
  assert.match(second.text('draft-stale'), /^Den Entwurf gibt es nicht mehr/);
  assert.match(third.text('draft-stale'), /1 Änderung gespeichert/);
  assert.deepEqual([server.named('Neu').length, slots()], [1, []]);
});
