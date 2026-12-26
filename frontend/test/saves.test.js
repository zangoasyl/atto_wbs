// Geht die Antwort auf ein Speichern verloren, fragt die Karte unter der Kennung der Anfrage nach, was daraus wurde
// (Vertrag K3), statt es am Stand zu erraten. Der Ablauf im Controller gegen den nachgebauten Server (ledger.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDraft, saveDraft } from '../src/state/draft.js';
import { browserStorage, ledgerServer } from './ledger.js';
import { add, heldOf, leave, leftOpen, offline, openly, pageOn, reload, start } from './pages.js';

const ids = (server) => server.bodies.map((body) => body.save);

test('Jede Anfrage zum Speichern trägt eine neue Kennung: 16 bis 64 Zeichen aus A–Z, a–z, 0–9 und Bindestrich', async () => {
  const { server, controller } = start({ chunkSize: 1 });
  controller.rename('i30', 'A');
  controller.rename('i10', 'B');
  controller.setColor(['i10'], 'red');
  assert.equal((await controller.save()).status, 'saved');
  assert.equal(server.bodies.length, 3); // zwei Portionen, die Anordnung
  assert.equal(new Set(ids(server)).size, 3);
  for (const id of ids(server)) assert.match(id, /^[A-Za-z0-9-]{16,64}$/);
});

// --- Die Antwort ging verloren, und nichts ist inzwischen geschehen: Das Speichern geht weiter ---

test('Antwort verloren: Die Karte holt sie ab, zählt und meldet wie sonst und macht mit der nächsten Portion weiter', async () => {
  const { server, controller, lost } = start({ chunkSize: 2 });
  add(controller, 'i10', 'Neu');
  controller.rename('i10', 'Abgelehnt'); // lehnt der Server ab
  controller.rename('i30', 'Meins');
  server.foreign(30, { subject: 'Fremd' }); // ein Konflikt
  controller.rename('i20', 'Letztes');
  server.mode = ['lost', 'lost'];
  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 2, failed: 2, gone: 0 });
  assert.equal(server.bodies.length, 2);
  assert.equal(server.named('Neu').length, 1);
  assert.equal(server.issue(20).subject, 'Letztes');
  assert.deepEqual(heldOf(controller), [['i10', 'rejected'], ['i30', 'conflict']]);
  // Der Konflikt nennt, wer und wann – das steht nur in der Antwort.
  assert.equal(controller.pending().find((change) => change.key === 'i30').held.fields.subject.by, 'Bob');
  assert.deepEqual([controller.outcomeOpen, controller.tree.nodes.has('i101'), lost.length], [false, true, 0]);
});

test('Die Anfrage kam nie an: Der Server nimmt sie nicht mehr an, und sie geht sofort noch einmal hinaus – unter neuer Kennung', async () => {
  const { server, controller } = start();
  add(controller, 'i10', 'Neu');
  server.mode = ['never'];
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(server.named('Neu').length, 1);
  assert.equal(new Set(ids(server)).size, 2);
  assert.equal(controller.dirty, false);
});

test('Die Anfrage steckte noch in der Warteschlange und trifft nach dem Nachfragen ein: Der Server lehnt sie ab, nichts entsteht doppelt', async () => {
  const { server, controller } = start();
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Meins');
  server.mode = ['queued'];
  assert.equal((await controller.save()).saved, 2);
  server.foreign(30, { subject: 'Fremd' });
  assert.deepEqual(server.arrive(), ['superseded']);
  assert.equal(server.named('Neu').length, 1);
  assert.equal(server.issue(30).subject, 'Fremd'); // und die verspätete Anfrage überschreibt nichts
});

test('Auch der zweite Anlauf kommt nicht an: Die Karte sendet nicht endlos, sagt, dass nichts gespeichert ist, und bietet alles weiter an', async () => {
  const { server, controller } = start({ chunkSize: 1 });
  controller.rename('i10', 'Erstes');
  controller.rename('i30', 'Zweites');
  server.mode = ['ok', 'never', 'never'];
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.error.kind, summary.saved], ['failed', 'void', 1]);
  assert.equal(server.bodies.length, 3);
  // Der Ausgang ist nicht offen: Es steht fest, dass davon nichts gespeichert ist.
  assert.deepEqual([controller.outcomeOpen, controller.pending().map((change) => change.key)], [false, ['i30']]);
  assert.equal((await controller.save()).saved, 1);
  assert.equal(server.issue(30).subject, 'Zweites');
});

test('„Lag schon vor“ (409 duplicate, ein Proxy hat die Anfrage wiederholt): Die Karte holt die Antwort der ersten ab', async () => {
  const { server, controller } = start();
  add(controller, 'i10', 'Neu');
  server.mode = ['twice'];
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(server.named('Neu').length, 1);
  assert.equal(server.bodies.length, 1);
});

test('„Nicht mehr angenommen“ (409 superseded): Ein anderer Tab hat nachgefragt, bevor die Anfrage ankam – nichts ist gespeichert, und die Karte sendet nicht von selbst noch einmal', async () => {
  const { server, controller, storage } = start();
  add(controller, 'i10', 'Neu');
  let other;
  // Während die Anfrage unterwegs ist, stellt ein zweiter Tab den Entwurf wieder her.
  const { apply } = server.io;
  server.io.apply = async (body, token) => {
    server.io.apply = apply;
    other = await reload(server, storage);
    return apply(body, token);
  };
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.error.kind, summary.saved], ['failed', 'superseded', 0]);
  assert.deepEqual([controller.outcomeOpen, controller.pending().length], [false, 1]);
  assert.equal(server.named('Neu').length, 0);
  assert.equal((await other.controller.save()).saved, 1); // der andere Tab speichert
  assert.equal(server.named('Neu').length, 1);
});

test('Hat jemand anderes nach dem Speichern überschrieben, was ankam, bevor die Antwort abgeholt ist, gilt dessen Stand – ohne Konflikt und ohne dass meine Änderung noch einmal hinausgeht', async () => {
  const { server, controller } = start();
  controller.rename('i30', 'Meins');
  controller.setColor(['i10'], 'red');
  server.mode = ['lost', 'lost'];
  let asked = 0;
  server.onSettle = () => {
    asked += 1;
    if (asked === 1) server.foreign(30, { subject: 'Danach' });
    if (asked === 2) server.data.layout.nodes.i10.color = 'blue';
  };
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0, layout: 'saved', layoutRejected: 0, layoutInvalid: 0 });
  assert.deepEqual([controller.pending(), controller.dirty], [[], false]);
  assert.equal(controller.tree.nodes.get('i30').data.subject, 'Danach');
  assert.equal(controller.decorOf('i10').color, 'blue');
});

// --- Redmine arbeitet noch (P9) ---

test('Redmine arbeitet noch: Die Karte fragt von selbst wieder, in wachsenden Abständen, und nimmt dann die Antwort', async () => {
  const page = start({ chunkSize: 1 });
  const { server, controller } = page;
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Danach');
  server.mode = ['half'];
  const shown = [];
  page.onPause = () => {
    shown.push(controller.waiting);
    if (page.waits.length === 4) server.finish();
  };
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.deepEqual(page.waits, [1000, 2000, 4000, 8000]);
  assert.deepEqual([shown, controller.waiting], [['busy', 'busy', 'busy', 'busy'], null]);
  assert.deepEqual([server.named('Neu').length, server.issue(30).subject], [1, 'Danach']);
});

test('Hört Redmine nicht auf zu arbeiten, wartet die Karte höchstens zwei Minuten; der Ausgang bleibt offen, und das nächste Speichern fragt weiter', async () => {
  const page = start();
  const { server, controller } = page;
  add(controller, 'i10', 'Neu');
  server.mode = ['running'];
  const summary = await controller.save();
  assert.deepEqual([summary.status, controller.lookError.kind, controller.outcomeOpen], ['failed', 'busy', true]);
  assert.equal(page.waits.reduce((sum, ms) => sum + ms, 0), 120_000);
  assert.ok(page.waits.every((ms, at) => ms >= (page.waits[at - 1] ?? 0)), 'die Abstände wachsen');
  const again = await controller.save();
  assert.deepEqual([again.status, again.error.kind, server.bodies.length], ['failed', 'busy', 1]);
  server.finish();
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual([server.named('Neu').length, server.bodies.length], [1, 1]);
});

test('Das Warten lässt sich jederzeit abbrechen – auch mitten in einer Nachfrage; danach kann die Person weiterarbeiten', async () => {
  for (const during of ['pause', 'ask']) {
    const page = start();
    const { server, controller } = page;
    add(controller, 'i10', 'Neu');
    server.mode = ['running'];
    const never = new Promise(() => {});
    const { settle } = server.io;
    if (during === 'pause') {
      page.onPause = () => {
        setImmediate(() => controller.stopWaiting());
        return never;
      };
    } else {
      server.io.settle = (body) => {
        if (page.waits.length < 2) return settle(body);
        setImmediate(() => controller.stopWaiting());
        return never;
      };
    }
    const summary = await controller.save();
    assert.deepEqual([summary.status, controller.busy, controller.waiting, controller.outcomeOpen], ['failed', false, null, true], during);
    assert.equal(controller.rename('i30', 'Weiter'), true);
    server.finish();
    page.onPause = null;
    server.io.settle = settle;
    assert.equal((await controller.save()).saved, 2);
    assert.equal(server.named('Neu').length, 1);
  }
});

test('Wer die Seite verlässt, für den fragt sie nicht weiter – auch nicht, wenn erst dabei die Verbindung abbricht', async () => {
  const page = start();
  const { server, controller } = page;
  add(controller, 'i10', 'Neu');
  server.mode = ['lost'];
  server.onApply = () => controller.setAway(true);
  assert.equal((await controller.save()).status, 'failed');
  assert.deepEqual([server.asked.length, server.loads, page.waits.length], [0, 0, 0]);
  assert.equal(page.stored().inDoubt.save, ids(server)[0]); // der Entwurf weiß, was offen ist
  // Die Person kommt zurück (der Browser hatte die Seite aufgehoben): Speichern fragt nach.
  controller.setAway(false);
  assert.equal((await controller.save()).saved, 1);
  assert.equal(server.named('Neu').length, 1);
});

// --- Erst später nachgefragt: Die Person hat weitergearbeitet ---

test('Weitergearbeitet, dann nachgefragt: Was ankam und zurückgenommen ist, geht zurück; Weiterarbeit baut auf dem Angekommenen auf – ohne eine Frage an die Auskunft', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => {
    ctrl.rename('i10', 'Zurück');
    ctrl.setField('i30', 'description', 'Neu');
    ctrl.rename('i12', 'Eins');
    add(ctrl, 'i10', 'Ticket');
  });
  controller.rename('i10', 'T10');
  controller.setField('i30', 'description', 'Alt');
  controller.rename('i12', 'Zwei');
  const key = [...controller.tree.nodes.keys()].find((item) => item[0] === 'n');
  controller.rename(key, 'Ticket 2');
  const summary = await controller.save();
  // Vier kamen an, vier gingen danach hinaus.
  assert.deepEqual(summary, { status: 'saved', saved: 8, failed: 0, gone: 0 });
  assert.deepEqual([server.issue(10).subject, server.texts[30], server.issue(12).subject, server.issue(101).subject], ['T10', 'Alt', 'Zwei', 'Ticket 2']);
  assert.deepEqual([server.details, lost, controller.dirty], [0, [], false]);
});

test('Nur nachgefragt: Das Ergebnis zählt, als wäre die Antwort jetzt angekommen – Abgelehntes steht mit seinem Grund da und geht nicht gleich noch einmal hinaus', async () => {
  const { server, controller } = await leftOpen((ctrl, backend) => {
    ctrl.rename('i10', 'Abgelehnt');
    ctrl.rename('i30', 'Meins');
    ctrl.rename('i12', 'Gut');
    backend.foreign(30, { subject: 'Fremd' });
  });
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 2, gone: 0 });
  assert.equal(server.bodies.length, 1);
  assert.deepEqual(heldOf(controller), [['i10', 'rejected'], ['i30', 'conflict']]);
  const strife = controller.pending().find((change) => change.key === 'i30').held.fields.subject;
  assert.deepEqual([strife.mine, strife.theirs, strife.by], ['Meins', 'Fremd', 'Bob']); // wer es war, weiß nur der Server
  // Wer das Abgelehnte ändert, hat es damit erledigt: Es geht wieder hinaus.
  controller.rename('i10', 'Erlaubt');
  assert.equal((await controller.save()).saved, 1);
});

test('Der Server hat abgelehnt, und jemand anderes hat zufällig denselben Wert gesetzt: Die zurückgenommene Änderung war nie meine – der fremde Wert bleibt', async () => {
  const { server, controller } = await leftOpen((ctrl, backend) => {
    ctrl.rename('i30', 'Gleich');
    ctrl.setField('i30', 'due_date', '2026-12-30');
    backend.foreign(30, { due_date: '2026-12-24' }); // Konflikt: Von der ganzen Änderung wird nichts gespeichert
  });
  server.foreign(30, { subject: 'Gleich' });
  controller.undo();
  controller.undo();
  await controller.save();
  assert.deepEqual([server.issue(30).subject, server.bodies.length, controller.dirty], ['Gleich', 1, false]);
});

test('Nie angekommen, inzwischen zurückgenommen: Es gibt nichts zu tun, und die Karte sagt nicht „alles stand schon da“', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Meins'), { mode: 'never' });
  controller.undo();
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(controller.lastLook.answer, { saved: 0, failed: 0, gone: 0, lost: true });
  assert.deepEqual([server.issue(30).subject, server.bodies.length, controller.dirty], ['T30', 1, false]);
});

test('Nie angekommen, und inzwischen hat jemand anderes dasselbe Feld geändert: ein Konflikt, kein stilles Überschreiben', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Meins'), { mode: 'never' });
  server.foreign(30, { subject: 'Fremd' });
  assert.equal((await controller.save()).status, 'looked');
  assert.deepEqual([server.issue(30).subject, heldOf(controller)], ['Fremd', [['i30', 'conflict']]]);
});

test('Weitergeändert, und jemand anderes hat das Angekommene überschrieben: ein Konflikt mit dem fremden Wert', async () => {
  const { server, controller } = await leftOpen((ctrl) => {
    ctrl.rename('i30', 'Eins');
    add(ctrl, 'i10', 'Neu');
  });
  controller.rename('i30', 'Zwei');
  const key = [...controller.tree.nodes.keys()].find((item) => item[0] === 'n');
  controller.rename(key, 'Neu 2');
  server.foreign(30, { subject: 'Fremd' });
  server.foreign(101, { subject: 'Fremd 2' });
  assert.equal((await controller.save()).saved, 2); // was mit der offenen Anfrage ankam
  assert.deepEqual(heldOf(controller), [['i101', 'conflict'], ['i30', 'conflict']]);
  assert.deepEqual([server.issue(30).subject, server.issue(101).subject], ['Fremd', 'Fremd 2']);
});

test('Offener Ausgang an der Anordnung: Mit der Antwort steht fest, was ankam – auch ein gelöschter Rahmen und ein neuer, den jemand inzwischen umbenannt hat', async () => {
  const frames = [{ id: 4, label: 'Weg', color: 'red', kind: 'nodes', nodes: ['i10'], by: 7, at: '2026-12-23T07:00:00Z' }];
  const server = ledgerServer();
  server.data.layout.frames = structuredClone(frames);
  server.nextFrame = 5;
  const page = pageOn(server);
  const { controller } = page;
  controller.removeFrame('f4');
  controller.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' });
  controller.setColor(['i12'], 'red');
  server.mode = ['lost'];
  server.down = offline();
  assert.equal((await controller.save()).layout, 'failed');
  server.down = null;
  server.data.layout.frames[0].label = 'Fremd umbenannt'; // der neue Rahmen, seit er ankam
  // Kein „1 Rahmen wurde nicht gespeichert“, kein zweiter Rahmen, und der fremde Name bleibt.
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 0, failed: 0, gone: 0, layout: 'saved', layoutRejected: 0, layoutInvalid: 0 });
  assert.deepEqual(server.data.layout.frames.map((frame) => [frame.id, frame.label]), [[5, 'Fremd umbenannt']]);
  assert.deepEqual([server.bodies.length, controller.dirty], [1, false]);
});

test('Hat jemand anderes den Rahmen gelöscht, bevor meine Löschung ankam, sagt die abgeholte Antwort es – sonst nicht (P12)', async () => {
  const server = ledgerServer();
  server.data.layout.frames = [{ id: 4, label: 'Weg', color: 'red', kind: 'nodes', nodes: ['i10'], by: 9, at: '2026-12-23T07:00:00Z' }];
  const { controller } = pageOn(server);
  controller.removeFrame('f4');
  server.data.layout.frames = [];
  server.mode = ['lost'];
  const summary = await controller.save();
  assert.deepEqual([summary.layout, summary.layoutRejected, summary.framesRejected], ['saved', 1, 1]);
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang an der Anordnung, danach zurückgenommen: Nur was der Server übernommen hat, geht zurück', async () => {
  const { server, controller } = await leftOpen((ctrl) => {
    ctrl.setColor(['i12'], 'red');
    ctrl.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' });
  });
  controller.undo();
  controller.undo();
  await controller.save();
  assert.deepEqual([server.data.layout.nodes, server.data.layout.frames], [{}, []]);
  assert.equal(controller.dirty, false);
});

// --- Neuladen (P3) ---

test('Vor dem Absenden jeder Portion liegt der Entwurf mit dem Vermerk und der Kennung im Browser', async () => {
  const page = start({ chunkSize: 1 });
  const { server, controller } = page;
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Meins');
  controller.setColor(['i10'], 'red');
  const seen = [];
  server.onApply = (body) => {
    const { inDoubt } = page.stored();
    seen.push([inDoubt.save === body.save, Object.keys(inDoubt.created), Object.keys(inDoubt.edits), Boolean(inDoubt.frames)]);
  };
  await controller.save();
  assert.deepEqual(seen, [[true, ['n1'], [], false], [true, [], ['i30'], false], [true, [], [], true]]);
  assert.equal(page.stored(), null); // alles gespeichert: kein Entwurf mehr
});

test('Neu geladen mitten im Speichern, die Anfrage kam an: Ein neues Ticket entsteht genau einmal, der Rest steht weiter zum Speichern da', async () => {
  for (const mode of ['lost', 'half', 'queued', 'never']) {
    const first = start({ chunkSize: 2 });
    add(first.controller, 'i10', 'Neu');
    first.controller.rename('i10', 'Abgelehnt');
    first.controller.rename('i30', 'Zweite Portion');
    const { server, storage } = first;
    server.mode = [mode];
    // Die Seite lädt neu, sobald die Anfrage unterwegs ist: Was die alte danach noch täte, geschieht nicht mehr.
    server.onApply = () => leave(first);
    first.controller.save();
    await new Promise((resolve) => { setImmediate(resolve); });
    server.onApply = null;
    const page = pageOn(server, { storage });
    page.onPause = () => server.finish(); // Redmine wird fertig, während die Karte wartet
    const draft = page.stored();
    assert.deepEqual(Object.keys(draft.inDoubt.created), ['n1'], mode);
    page.controller.hold('rules.draft_pending');
    assert.equal(await page.controller.restoreDraftSettled(draft), true, mode);
    const arrived = mode === 'lost' || mode === 'half';
    assert.deepEqual(page.controller.lastLook.answer, arrived ? { saved: 1, failed: 1, gone: 0 } : { saved: 0, failed: 0, gone: 0, lost: true }, mode);
    assert.deepEqual(page.controller.pending().map((change) => [change.kind, change.key, change.held?.status ?? null]), arrived
      ? [['update', 'i10', 'rejected'], ['update', 'i30', null]]
      : [['create', 'n1', null], ['update', 'i10', null], ['update', 'i30', null]], mode);
    await page.controller.save();
    server.arrive();
    assert.equal(server.named('Neu').length, 1, mode);
    assert.equal(server.issue(30).subject, 'Zweite Portion', mode);
  }
});

test('Neu geladen, während eine spätere Portion unterwegs ist: Der Entwurf kennt die früheren als gespeichert – und eine fremde Änderung von unterwegs bleibt ein Konflikt', async () => {
  const first = start({ chunkSize: 1 });
  const { server, controller, storage } = first;
  add(controller, 'i10', 'Neu');
  controller.rename('i10', 'Unterwegs');
  controller.rename('i30', 'Meins'); // die dritte Portion
  server.mode = ['ok', 'lost'];
  server.onApply = (body) => {
    if (body.changes[0].op !== 'update') server.foreign(30, { subject: 'Fremd' }); // sichtbar mit der Antwort auf die erste
    else leave(first);
  };
  controller.save();
  await new Promise((resolve) => { setImmediate(resolve); });
  server.onApply = null;
  const page = await reload(server, storage);
  assert.equal(page.restored, true);
  assert.deepEqual(page.controller.pending().map((change) => [change.key, change.held?.status ?? null]), [['i30', 'conflict']]);
  assert.deepEqual([server.named('Neu').length, server.issue(10).subject, server.issue(30).subject], [1, 'Unterwegs', 'Fremd']);
});

test('Neu geladen, während die Anordnung unterwegs ist: Ein neuer Rahmen entsteht genau einmal', async () => {
  const first = start();
  const { server, controller, storage } = first;
  controller.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' });
  server.mode = ['lost'];
  server.onApply = () => leave(first);
  controller.save();
  await new Promise((resolve) => { setImmediate(resolve); });
  const page = await reload(server, storage);
  assert.equal(page.restored, false);
  assert.deepEqual(page.controller.lastLook.answer, { saved: 0, failed: 0, gone: 0, layout: 'saved', layoutRejected: 0, layoutInvalid: 0 });
  assert.deepEqual([server.data.layout.frames.length, page.controller.dirty], [1, false]);
});

test('Weitergearbeitet, dann neu geladen: Rücknahme und Weiterarbeit gelten nach dem Wiederherstellen wie ohne Neuladen', async () => {
  const first = await leftOpen((ctrl) => {
    ctrl.rename('i30', 'Zurück');
    ctrl.rename('i12', 'Eins');
    add(ctrl, 'i10', 'Weg');
  });
  const { server, controller, storage } = first;
  const key = [...controller.tree.nodes.keys()].find((item) => item[0] === 'n');
  controller.rename('i30', 'T30');
  controller.rename('i12', 'Zwei');
  controller.remove(key);
  const page = await reload(server, storage);
  assert.deepEqual(page.controller.pending().map((change) => [change.key, change.fields[0].from, change.fields[0].to]), [['i12', 'Eins', 'Zwei'], ['i30', 'Zurück', 'T30']]);
  assert.deepEqual(page.lost.at(-1).appeared, [{ key: 'i101', subject: 'Weg' }]);
  assert.equal(page.controller.selection, 'i101');
});

test('Ein alter Entwurf ohne Kennung wird am Stand gemessen, wie bisher', async () => {
  const first = await leftOpen((ctrl) => add(ctrl, 'i10', 'Neu'));
  const { server, storage } = first;
  const page = pageOn(server, { storage });
  const { inDoubt: { save, erased, names, now, ...old }, ...draft } = page.stored();
  assert.ok(save && erased && names && now);
  assert.equal(await page.controller.restoreDraftSettled({ ...draft, inDoubt: old }), false);
  assert.deepEqual([server.asked.length, page.controller.dirty, server.named('Neu').length], [1, false, 1]); // die eine Frage kam von der ersten Seite
});

// --- void gilt nur, solange der Server sich sicher erinnert ---

test('„Nie begonnen“ gilt nur bis 14 Tage nach dem Senden – danach kann der Server die Zeile weggeräumt haben, und die Karte misst am Stand', async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const cases = [
    ['genau 14 Tage', (at) => new Date(Date.parse(at) - 14 * DAY).toISOString(), false],
    ['eine Sekunde mehr', (at) => new Date(Date.parse(at) - 14 * DAY - 1000).toISOString(), true],
    ['beim Senden keine Zeit', () => undefined, true],
    ['beim Senden unlesbar', () => 'gestern', true],
  ];
  // Das Ticket kam an, die Zeile dazu ist aber weg: settle antwortet „nie begonnen“. fresh: die Zeit des frischen Stands.
  // Gemessen erkennt die Karte das Ticket; „nie begonnen“ geglaubt, stünde es noch einmal zum Speichern da.
  const pendingAfter = async (then, fresh) => {
    const { server, storage } = await leftOpen((ctrl) => add(ctrl, 'i10', 'Neu'));
    server.saves.clear();
    const page = pageOn(server, { storage });
    const draft = page.stored();
    const { now, ...stand } = server.view();
    assert.ok(now);
    server.view = () => structuredClone({ ...stand, ...(fresh ? { now: fresh } : {}) });
    await page.controller.restoreDraftSettled({ ...draft, inDoubt: { ...draft.inDoubt, now: then } });
    return page.controller.pending().length;
  };
  const AT = '2026-12-31T12:00:00Z';
  for (const [name, then, measured] of cases) assert.equal(await pendingAfter(then(AT), AT), measured ? 0 : 1, name);
  assert.equal(await pendingAfter('2026-12-31T11:00:00Z', undefined), 0, 'der frische Stand nennt keine Zeit');
});

test('Der Vorgang ist beim Server abgebrochen (unknown): Die Karte misst an seinem Stand', async () => {
  const { server, controller } = start();
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Meins');
  server.mode = ['died'];
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.deepEqual([server.named('Neu').length, server.loads], [1, 0]); // der Stand kam mit der Nachfrage
  assert.deepEqual([controller.outcomeOpen, controller.pending().map((change) => change.key)], [false, ['i30']]);
  assert.equal((await controller.save()).saved, 1);
  assert.equal(server.named('Neu').length, 1);
});

test('Ein älterer Server kennt die Nachfrage nicht (404), oder die Seite nennt keine Adresse dafür: der bisherige Weg', async () => {
  for (const without of [false, true]) {
    const server = ledgerServer({ old: true });
    if (without) delete server.io.settle;
    const { controller } = pageOn(server);
    add(controller, 'i10', 'Neu');
    server.mode = ['lost'];
    assert.equal((await controller.save()).status, 'failed');
    assert.deepEqual([server.loads, controller.dirty, server.named('Neu').length], [1, false, 1]);
  }
});

// --- Ungeklärt weiterarbeiten (P9 b) ---

test('Ungeklärt weitergearbeitet: Das Speichern wartet, bis Redmine fertig ist; nichts entsteht doppelt, nichts geht verloren', async () => {
  const { server, controller } = await openly((ctrl) => {
    add(ctrl, 'i10', 'Neu');
    ctrl.rename('i30', 'Meins');
  });
  assert.deepEqual([controller.tree.nodes.has('i101'), controller.tree.nodes.has('n1')], [true, true]); // steht so lange doppelt da
  controller.rename('n1', 'Neu, anders');
  add(controller, 'n1', 'Darunter');
  controller.rename('i12', 'Noch eins');
  const blocked = await controller.save();
  assert.deepEqual([blocked.status, blocked.error.kind, server.bodies.length], ['failed', 'busy', 1]);
  server.finish();
  assert.equal((await controller.save()).failed, 0);
  assert.deepEqual([server.named('Neu').length, server.named('Neu, anders').length, server.issue(30).subject, server.issue(12).subject], [0, 1, 'Meins', 'Noch eins']);
  assert.equal(server.named('Darunter')[0].parent_id, 101);
  assert.equal(controller.dirty, false);
});

test('Ungeklärt weitergearbeitet: Was der geladene Stand schon so zeigt, gilt nicht als zurückgenommen – auch nicht nach noch einem Neuladen', async () => {
  const { server, controller, storage } = await openly((ctrl) => {
    ctrl.rename('i30', 'Meins');
    ctrl.setField('i30', 'due_date', '2026-12-30');
    ctrl.rename('i12', 'Zweites');
  });
  // #12 steht schon so im Stand (es ging zuerst hinaus): Die Änderungsliste nennt es nicht.
  const listed = controller.pending().map((change) => change.key);
  assert.equal(listed.length, 1);
  const shown = listed[0] === 'i30' ? 'i12' : 'i30';
  // Umbenannt und wieder zurück auf das, was schon dasteht.
  const subject = controller.tree.nodes.get(shown).data.subject;
  controller.rename(shown, 'Kurz anders');
  controller.rename(shown, subject);
  server.finish();
  const page = await reload(server, storage);
  assert.deepEqual([page.restored, page.controller.dirty], [false, false]);
  assert.deepEqual([server.issue(30).subject, server.issue(30).due_date, server.issue(12).subject], ['Meins', '2026-12-30', 'Zweites']);
  // Ebenso ohne das Neuladen.
  assert.equal((await controller.save()).saved, 2);
  assert.deepEqual([server.bodies.length, controller.dirty], [1, false]);
});

test('Ungeklärt weitergearbeitet, und das doppelt Gezeigte wird an einer Stelle gelöscht: Das Ticket bleibt', async () => {
  const { server, controller } = await openly((ctrl) => add(ctrl, 'i10', 'Neu'));
  controller.remove('i101'); // „da ist es ja doppelt“
  server.finish();
  await controller.save();
  assert.equal(server.named('Neu').length, 1);
  assert.equal(controller.dirty, false);
});

test('Ungeklärt weitergearbeitet an der Anordnung: Farbe und Rahmen kommen einmal an, eine Rücknahme gilt', async () => {
  const { server, controller } = await openly((ctrl) => {
    ctrl.setColor(['i30'], 'red');
    ctrl.toggleIcon(['i12'], 'flag');
    ctrl.addFrame({ kind: 'nodes', nodes: ['i10'], label: 'Neu' });
  }, 'running');
  controller.setColor(['i30'], null);
  server.finish();
  await controller.save();
  assert.deepEqual(Object.keys(server.data.layout.nodes), ['i12']);
  assert.equal(server.data.layout.frames.length, 1);
  assert.equal(controller.dirty, false);
});

// --- Was in Redmine steht (P13) ---

test('Steht das Ticket nicht mehr in der Karte, sagt die Meldung je Ticket, was daraus wurde: gespeichert, abgelehnt mit Grund, Konflikt', async () => {
  const change = (ctrl, backend) => {
    ctrl.rename('i10', 'Abgelehnt');
    ctrl.rename('i30', 'Meins');
    ctrl.rename('i12', 'Umbenannt');
    ctrl.rename('i21', 'Weitergeändert');
    backend.foreign(30, { subject: 'Fremd' });
  };
  const { server, controller, said, storage } = await leftOpen(change, { server: { limit: true } });
  controller.rename('i21', 'Noch anders');
  // Jemand anderes erledigt sie alle: Über der Ladegrenze führt der Stand sie nicht mehr.
  for (const id of [10, 12, 21, 30]) server.foreign(id, { status_id: 5 });
  const page = await reload(server, storage);
  await controller.save();
  const wanted = [
    'Die Änderungen an #12 „T12“ sind gespeichert. Das Ticket steht aber nicht mehr in der Karte.',
    'sind nur zum Teil in Redmine: #21 „T21“ (Betreff).',
    'Die Änderungen an 2 Tickets, die nicht mehr in der Karte stehen, sind nicht gespeichert und entfallen: '
      + '#10 „T10“ (von Redmine abgelehnt: Betreff ist nicht erlaubt), #30 „T30“ (jemand anders hat das Ticket inzwischen geändert).',
  ];
  for (const text of [said.join(' '), page.said.join(' ')]) for (const part of wanted) assert.ok(text.includes(part), `${part}\nfehlt in\n${text}`);
  assert.equal(server.details, 0); // die Antwort sagt es, niemand muss fragen
});

test('Zurückgenommen, aber gespeichert, und das Ticket steht nicht mehr in der Karte: Die Meldung sagt genau das – war es abgelehnt, sagt sie nichts', async () => {
  const { server, controller, said } = await leftOpen((ctrl) => {
    ctrl.rename('i12', 'Umbenannt');
    ctrl.rename('i10', 'Abgelehnt');
  }, { server: { limit: true } });
  controller.undo();
  controller.undo();
  for (const id of [10, 12]) server.foreign(id, { status_id: 5 });
  await controller.save();
  assert.deepEqual(said, ['Was du an #12 „T12“ zurückgenommen hast, war schon in Redmine gespeichert. Das Ticket steht nicht mehr in der Karte – nimm es bei Bedarf dort zurück.']);
});

test('Auch nach einer Antwort, die gleich ankam: Abgelehntes an einem Ticket, das die Karte nicht mehr führt, nennt den Grund', async () => {
  const { server, controller, said } = start({ server: { limit: true } });
  controller.rename('i30', 'Meins');
  server.foreign(30, { subject: 'Fremd', status_id: 5 });
  const summary = await controller.save();
  assert.deepEqual([summary.saved, summary.failed], [0, 1]);
  assert.deepEqual(said, ['Die Änderungen an einem Ticket, das nicht mehr in der Karte steht, sind nicht gespeichert und entfallen: #30 „T30“ (jemand anders hat das Ticket inzwischen geändert).']);
});

test('Ein neues Ticket kam an, steht aber nicht in der Karte: Die Meldung nennt es mit Nummer und Betreff', async () => {
  const { server, controller, said } = await leftOpen((ctrl) => add(ctrl, 'i10', 'Neu'), { server: { limit: true } });
  server.foreign(101, { status_id: 5 });
  assert.equal((await controller.save()).saved, 1);
  assert.deepEqual(said, ['Die Änderungen an #101 „Neu“ sind gespeichert. Das Ticket steht aber nicht mehr in der Karte.']);
  assert.equal(controller.dirty, false);
});

test('Am Stand gemessen (älterer Server): Auch eine nur umbenannte Änderung an einem Ticket, das jemand anderes erledigt hat, heißt „gespeichert“, wenn sie in Redmine steht', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => {
    ctrl.rename('i12', 'Umbenannt');
    ctrl.rename('i30', 'Fertig');
    ctrl.setField('i30', 'due_date', '2026-12-30');
  }, { server: { limit: true } });
  const { settle } = server.io;
  server.io.settle = async (body) => {
    const reply = await settle(body);
    return { state: 'unknown', data: reply.data };
  };
  for (const id of [12, 30]) server.foreign(id, { status_id: 5 });
  server.foreign(30, { due_date: '2026-12-24' });
  await controller.save();
  const { hidden, partly, dropped, lapsed } = lost.at(-1);
  assert.deepEqual([hidden, partly, dropped, lapsed], [['i12'], [{ key: 'i30', fields: ['due_date'] }], [], undefined]);
});

// --- Zwei Tabs ---

test('Hat ein anderer Tab den Entwurf übernommen, während hier noch gespeichert wird, geht nichts mehr hinaus – die Karte sagt es', async () => {
  const page = start({ chunkSize: 1 });
  const { server, controller } = page;
  add(controller, 'i10', 'Erstes');
  add(controller, 'i30', 'Zweites');
  page.onSend = () => server.bodies.length < 1; // die erste Portion ging hinaus, dann kam der andere Tab
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.error.kind, summary.saved], ['failed', 'taken', 1]);
  assert.deepEqual([server.bodies.length, controller.outcomeOpen, controller.pending().length], [1, false, 1]);
});

// --- Aus Zufallsläufen ---

test('Offener Ausgang, das neue Ticket zurückgenommen und ein anderes angelegt: Das andere gilt nicht als jenes – beide stehen da, und die Karte sagt es', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => add(ctrl, 'i10', 'Erstes'));
  controller.undo();
  const key = add(controller, 'i30', 'Zweites');
  assert.equal(key, 'n2');
  await controller.save();
  assert.deepEqual([server.named('Erstes').map((issue) => issue.parent_id), server.named('Zweites').map((issue) => issue.parent_id)], [[10], [30]]);
  assert.deepEqual(lost.flatMap((item) => item.appeared), [{ key: 'i101', subject: 'Erstes' }]);
});

test('Ungeklärt weitergearbeitet, das neue Ticket zurückgenommen und unter dem angekommenen ein anderes angelegt: Keines hängt unter sich selbst', async () => {
  const { server, controller } = await openly((ctrl) => add(ctrl, 'i10', 'Neu'));
  controller.undo();
  add(controller, 'i101', 'Darunter');
  server.finish();
  await controller.save();
  assert.equal(server.named('Darunter')[0].parent_id, 101);
  assert.equal(controller.dirty, false);
});

test('Das Löschen eines Rahmens war unterwegs, neu geladen, ungeklärt weitergearbeitet: Der Rahmen entsteht nicht wieder', async () => {
  const server = ledgerServer();
  server.data.layout.frames = [{ id: 1, label: 'Weg', color: 'red', kind: 'nodes', nodes: ['i10'], by: 7, at: '2026-12-23T07:00:00Z' }];
  server.nextFrame = 2;
  const first = pageOn(server);
  first.controller.removeFrame('f1');
  server.mode = ['lost'];
  server.onApply = () => leave(first);
  first.controller.save();
  await new Promise((resolve) => { setImmediate(resolve); });
  server.onApply = null;
  const page = pageOn(server, { storage: first.storage });
  page.controller.restoreDraftOpen(page.stored());
  await page.controller.save();
  assert.deepEqual([server.data.layout.frames, page.controller.dirty], [[], false]);
});

test('Ungeklärt weitergearbeitet, und beide Doppel sind geändert: Beides gilt am einen Ticket', async () => {
  const { server, controller } = await openly((ctrl) => add(ctrl, 'i10', 'Neu'));
  controller.rename('n1', 'Neu, anders');
  await controller.ensureDetails(['i101']);
  controller.setField('i101', 'due_date', '2026-12-30');
  server.finish();
  await controller.save();
  assert.deepEqual([server.issue(101).subject, server.issue(101).due_date, server.data.issues.length], ['Neu, anders', '2026-12-30', 10]);
});

test('Ungeklärt weitergearbeitet, und das Ticket wird unter sein eigenes Doppel gehängt: Es ist dasselbe – der Umzug entfällt', async () => {
  for (const [key, target, parent] of [['i101', 'n2', 101], ['n1', 'i101', 101]]) {
    const { server, controller } = await openly((ctrl) => add(ctrl, 'i10', 'Neu'));
    add(controller, 'n1', 'Darunter');
    assert.equal(controller.move(key, target), true);
    server.finish();
    await controller.save();
    assert.deepEqual([server.named('Neu').map((issue) => issue.parent_id), server.named('Darunter').map((issue) => issue.parent_id)], [[10], [parent]]);
    assert.equal(controller.dirty, false);
  }
});

test('Abgelehnt, und danach hat jemand anderes dasselbe Feld geändert, bevor die Antwort abgeholt ist: ein Konflikt – die nächste Sendung überschriebe es sonst still', async () => {
  for (const later of [false, true]) {
    const { server, controller } = start();
    controller.rename('i30', 'Abgelehnt');
    server.mode = ['lost'];
    if (later) server.down = offline();
    else server.onSettle = () => server.foreign(30, { subject: 'Fremd' });
    await controller.save();
    server.onSettle = null;
    if (later) {
      server.down = null;
      server.foreign(30, { subject: 'Fremd' });
      assert.equal((await controller.save()).failed, 1);
    }
    assert.deepEqual(heldOf(controller), [['i30', 'conflict']], `später: ${later}`);
  }
});

// --- Mit der Antwort als Beleg statt des Vergleichs ---

test('Der Wert stand schon da, bevor meine Änderung kam (unchanged): Nehme ich sie zurück, bleibt er – ich habe nichts gespeichert', async () => {
  const { server, controller } = await leftOpen((ctrl, backend) => {
    ctrl.rename('i30', 'Gleich');
    backend.foreign(30, { subject: 'Gleich' });
  });
  controller.undo();
  await controller.save();
  assert.deepEqual([server.issue(30).subject, server.bodies.length, controller.dirty], ['Gleich', 1, false]);
});

test('Weitergeändert, und jemand hat das Angekommene auf den Wert von davor zurückgestellt: Auch das ist eine fremde Änderung – ein Konflikt', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Eins'));
  controller.rename('i30', 'Zwei');
  server.foreign(30, { subject: 'T30' });
  await controller.save();
  assert.deepEqual([server.issue(30).subject, heldOf(controller)], ['T30', [['i30', 'conflict']]]);
});

test('Das Löschen lehnte der Server ab, ich nahm es zurück, und jemand anderes hat das Ticket gelöscht: Die Karte schreibt es nicht mir zu', async () => {
  const { server, controller, lost } = await leftOpen((ctrl, backend) => {
    ctrl.remove('i30');
    backend.data.issues.push({ ...structuredClone(backend.issue(30)), id: 31, subject: 'Neu darunter', parent_id: 30 }); // Konflikt
  });
  controller.undo();
  server.remove(31);
  server.remove(30);
  await controller.save();
  assert.deepEqual([lost, controller.dirty], [[], false]);
});

test('Den Rahmen hatte schon jemand anderes gelöscht, und ich habe mein Löschen zurückgenommen: Er entsteht nicht als meiner neu', async () => {
  const server = ledgerServer();
  server.data.layout.frames = [{ id: 1, label: 'Weg', color: 'red', kind: 'nodes', nodes: ['i10'], by: 9, at: '2026-12-23T07:00:00Z' }];
  const { controller } = pageOn(server);
  controller.removeFrame('f1');
  server.data.layout.frames = [];
  server.mode = ['lost'];
  server.down = offline();
  await controller.save();
  server.down = null;
  controller.undo();
  await controller.save();
  assert.deepEqual([server.data.layout.frames, controller.dirty], [[], false]);
});

test('Ungeklärt weitergearbeitet, und der geladene Stand führte das gefärbte Ticket gerade nicht: Seine Farbe gilt nicht als zurückgenommen', async () => {
  const first = start({ server: { limit: true } });
  const { server, storage } = first;
  first.controller.setColor(['i30'], 'red');
  server.mode = ['lost'];
  server.onApply = () => leave(first);
  first.controller.save();
  await new Promise((resolve) => { setImmediate(resolve); });
  server.onApply = null;
  server.foreign(30, { status_id: 5 });
  const page = pageOn(server, { storage });
  page.controller.restoreDraftOpen(page.stored());
  server.foreign(30, { status_id: 1 });
  await page.controller.save();
  assert.deepEqual([server.data.layout.nodes.i30.color, page.controller.dirty], ['red', false]);
});

test('Am Stand gemessen, das Ticket ist nicht mehr in der Karte, und ich hatte nur einen Teil zurückgenommen: Die Meldung nennt auch, was davon trotzdem in Redmine steht', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => {
    ctrl.rename('i30', 'Fertig');
    ctrl.setField('i30', 'due_date', '2026-12-30');
  }, { server: { limit: true } });
  controller.undo(); // das Datum
  delete server.io.settle;
  server.foreign(30, { status_id: 5 });
  await controller.save();
  assert.deepEqual(lost.at(-1).partly, [{ key: 'i30', fields: ['due_date'] }]);
});

test('Im selben Browser ist inzwischen jemand anderes angemeldet: Der gibt der Server die Antwort nicht – gemessen wird, was der Absender anlegte, und nichts entsteht doppelt', async () => {
  for (const change of [(ctrl) => add(ctrl, 'i10', 'Neu'), (ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' })]) {
    const { server, controller } = await leftOpen(change);
    server.login = 9;
    await controller.save();
    assert.deepEqual([server.named('Neu').length + server.data.layout.frames.length, server.bodies.length, controller.dirty], [1, 1, false]);
  }
});

// --- Löschen: Grundlage bleibt der Stand, den die Person vor sich hatte ---

// Das Löschen von #30 ging hinaus und geschah nicht (outcome). Danach tut jemand anderes etwas am Ticket (foreign), was die
// Karte erst mit dem frischen Stand erfährt. Auf jedem Weg, auf dem sie davon hört, muss der nächste Löschauftrag den
// gesehenen Stand tragen: Der Server meldet dann den Konflikt, statt Fremdes mitzulöschen.
const OUTCOMES = {
  abgelehnt: (server) => { server.verdicts.i30 = { status: 'rejected', errors: ['Zeiten gebucht'] }; },
  zurückgehalten: (server) => { server.verdicts.i30 = { status: 'skipped', reason: 'child_stays', ids: [31] }; },
  'nie angekommen': () => 'never',
};
const FOREIGN = {
  geändert: (server) => server.foreign(30, { subject: 'Fremd' }),
  'mit neuer Unteraufgabe': (server) => {
    server.data.issues.push({ ...structuredClone(server.issue(12)), id: 31, subject: 'Fremd darunter', parent_id: 30, project_id: 1 });
  },
};
const WAYS = {
  // Die Karte holt die Antwort im selben Speichern ab.
  sofort: async (page, server, foreign) => {
    server.onSettle = () => {
      server.onSettle = null;
      foreign();
    };
    await page.controller.save();
    return page;
  },
  später: async (page, server, foreign) => {
    server.down = offline();
    await page.controller.save();
    server.down = null;
    foreign();
    // „Nie angekommen“ geht mit demselben Klick noch einmal hinaus, Abgelehntes nicht.
    await page.controller.save();
    return page;
  },
  'neu geladen': async (page, server, foreign) => {
    server.onApply = () => leave(page);
    page.controller.save();
    await new Promise((resolve) => { setImmediate(resolve); });
    server.onApply = null;
    foreign();
    return reload(server, page.storage);
  },
  'ungeklärt zurückgeholt': async (page, server, foreign) => {
    server.onApply = () => leave(page);
    page.controller.save();
    await new Promise((resolve) => { setImmediate(resolve); });
    server.onApply = null;
    foreign();
    const next = pageOn(server, { storage: page.storage });
    next.controller.restoreDraftOpen(next.stored());
    await next.controller.save();
    return next;
  },
};

for (const [way, go] of Object.entries(WAYS)) {
  test(`Ein Löschen, das nicht geschah, behält den gesehenen Stand als Grundlage: ${way}`, async () => {
    for (const [outcome, prepare] of Object.entries(OUTCOMES)) {
      for (const [what, foreign] of Object.entries(FOREIGN)) {
        const name = `${outcome}, fremd ${what}`;
        const page = start();
        const { server } = page;
        page.controller.remove('i30');
        server.mode = [prepare(server) ?? 'lost'];
        const { controller } = await go(page, server, () => foreign(server));
        server.verdicts = {};
        await controller.save(); // jetzt stünde dem Löschen nichts mehr im Weg – außer dem Fremden
        assert.ok(server.issue(30), `gelöscht: ${name}`);
        assert.deepEqual(heldOf(controller), [['i30', 'conflict']], name);
        // Erst wer entscheidet – mit dem fremden Stand vor Augen –, löscht es doch.
        controller.resolveMine('i30');
        await controller.save();
        assert.equal(server.issue(30), undefined, name);
      }
    }
  });
}

test('Ein abgelehntes Löschen aus einer abgeholten Antwort nennt weiter den Grund des Servers – neben der Frage nach einer Unteraufgabe, die inzwischen dazukam', async () => {
  const { server, controller } = await leftOpen((ctrl, backend) => {
    ctrl.remove('i30');
    OUTCOMES.abgelehnt(backend);
  });
  FOREIGN['mit neuer Unteraufgabe'](server);
  await controller.save();
  const { held } = controller.pending()[0];
  assert.deepEqual([held.status, held.reason, held.errors.length, held.more.length], ['conflict', 'more', 1, 1]);
});

test('Ein Konflikt am Löschen aus einer abgeholten Antwort geht nicht von selbst noch einmal hinaus', async () => {
  const { server, controller } = await leftOpen((ctrl, backend) => {
    ctrl.remove('i30');
    backend.foreign(30, { subject: 'Fremd' });
  });
  await controller.save();
  assert.deepEqual([heldOf(controller), server.bodies.length], [[['i30', 'conflict']], 1]);
  await controller.save();
  assert.ok(server.issue(30));
});

test('Ungeklärter Entwurf aus einer älteren Fassung: Die Marke des geladenen Stands gilt nicht für seine Stempel', async () => {
  const page = start();
  const { server, controller } = page;
  controller.remove('i30');
  const draft = controller.draft();
  const { i30: { updated_on: stamp } } = draft.overlay.doomed;
  server.foreign(30, { subject: 'Fremd' });
  const next = pageOn(server);
  const { doomed, ...overlay } = draft.overlay;
  const items = browserStorage();
  saveDraft(items, 'alt', { overlay, bases: { i30: { updated_on: stamp, below: {} } }, stamp: 1, inDoubt: { created: {}, known: [30], edits: {}, was: {}, deleted: ['i30'] } });
  next.controller.restoreDraftOpen(loadDraft(items, 'alt'));
  assert.deepEqual(next.controller.draft().overlay.doomed, { i30: { updated_on: stamp } });
});

// --- Ergänzung 2 zum Vertrag K3 ---

test('Die Nachfrage nennt die Serverzeit des Stands beim Senden – gleich, später und nach dem Neuladen; ein Entwurf ohne sie nennt keine', async () => {
  const at = async (go) => {
    const page = start();
    const { now } = page.controller.payload;
    add(page.controller, 'i10', 'Neu');
    page.server.mode = ['lost'];
    await go(page);
    assert.ok(now);
    return page.server.sent.map((sent) => (sent === now ? 'Zeit des Sendens' : sent));
  };
  assert.deepEqual(await at((page) => page.controller.save()), ['Zeit des Sendens']);
  assert.deepEqual(await at(async (page) => {
    page.server.down = offline();
    await page.controller.save();
    page.server.down = null;
    await reload(page.server, page.storage);
  }), ['Zeit des Sendens', 'Zeit des Sendens']);
  const { server, controller } = start();
  controller.rename('i30', 'Meins');
  const draft = controller.draft();
  const next = pageOn(server);
  await next.controller.restoreDraftSettled({ ...draft, inDoubt: { created: {}, known: [30], edits: {}, was: {}, deleted: [], save: 'abcdef0123456789' } });
  assert.deepEqual(server.sent, [undefined]);
});

test('Der Server hat das Speichern im Lauf aufgegeben (409 given_up): Ein Teil kann gespeichert sein – die Karte sieht nach, statt „nicht gespeichert“ zu sagen', async () => {
  const { server, controller } = start();
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Meins');
  server.mode = ['given_up'];
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(server.asked.length, 1);
  assert.deepEqual([controller.outcomeOpen, controller.pending().map((change) => change.key)], [false, ['i30']]); // das neue Ticket kam an
  await controller.save();
  assert.deepEqual([server.named('Neu').length, server.issue(30).subject], [1, 'Meins']);
});
