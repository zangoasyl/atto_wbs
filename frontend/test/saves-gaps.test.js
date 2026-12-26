// Nachfragen und Wiederherstellen an den Rändern: was eine unabhängige Prüfung noch fand (M-4 bis M-11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/api.js';
import { ledgerServer } from './ledger.js';
import { add, heldOf, leftOpen, offline, openly, start } from './pages.js';
import { add as addIn, browser, crashed, settled } from './tabs.js';

// --- M-4: Was dieses Speichern schon gespeichert hatte ---

test('M-4: Neu geladen, die Tickets sind gespeichert, nur die Anordnung kam nie an: Die Meldung sagt beides – nicht „nichts davon ist gespeichert“', async () => {
  const { server, tab } = await crashed(ledgerServer(), (page) => {
    addIn(page, 'i10', 'Neu');
    page.controller.addFrame({ kind: 'nodes', nodes: ['i12'], label: 'Rahmen' });
  }, ['ok', 'never']);
  await tab.press('draft', 'restore');
  assert.equal(server.named('Neu').length, 1);
  assert.equal(tab.text('draft-stale'), 'Vom letzten Speichern vor dem Neuladen: 1 Änderung gespeichert. Der Rest ist nicht in Redmine angekommen.');
  await tab.saving.save();
  assert.deepEqual([server.data.layout.frames.length, server.doubled()], [1, []]);
});

test('M-4: Neu geladen, die zweite von drei Portionen kam an: Die Meldung zählt auch die erste', async () => {
  const change = (page) => { for (let at = 1; at <= 60; at += 1) addIn(page, 'i10', `Neu ${at}`); };
  const lost = await crashed(ledgerServer(), change, ['ok', 'lost']);
  await lost.tab.press('draft', 'restore');
  assert.equal(lost.tab.text('draft-stale'), 'Vom letzten Speichern vor dem Neuladen: 60 Änderungen gespeichert. Vom Entwurf ist nichts mehr zu speichern.');
  const never = await crashed(ledgerServer(), change, ['ok', 'never']);
  await never.tab.press('draft', 'restore');
  assert.equal(never.tab.text('draft-stale'), 'Vom letzten Speichern vor dem Neuladen: 50 Änderungen gespeichert. Der Rest ist nicht in Redmine angekommen.');
  assert.equal(never.tab.controller.pending().length, 10);
});

test('M-4: Ohne Neuladen – der offene Rest kam nie an und ist zurückgenommen: Die Karte sagt nicht, das Speichern habe nichts geändert', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  addIn(tab, 'i10', 'Neu');
  tab.controller.addFrame({ kind: 'nodes', nodes: ['i12'], label: 'Rahmen' });
  server.mode = ['ok', 'never'];
  server.onApply = (body) => { if (body.layout) server.down = offline(); };
  await tab.saving.save();
  server.down = null;
  tab.controller.removeFrame('x1');
  await tab.saving.save();
  assert.equal(tab.text('save'), 'Nachgesehen: Was beim letzten Speichern offen blieb, ist nicht gespeichert, und es ist nichts mehr zu speichern.');
});

// --- M-5: Mitgelöschtes ---

test('M-5: Ein unter ein gelöschtes gezogenes Ticket ging mit eigenem Auftrag, und beides ist zurückgenommen: Die Karte sagt, dass es gelöscht ist', async () => {
  for (const verdict of [null, { status: 'rejected', errors: ['Zeiten gebucht'] }]) {
    const { server, controller, lost, said } = await leftOpen((ctrl, backend) => {
      ctrl.move('i20', 'i12');
      ctrl.remove('i11');
      if (verdict) backend.verdicts = { i11: verdict };
    });
    controller.undo();
    controller.undo();
    await controller.save();
    assert.equal(server.issue(20), undefined);
    assert.deepEqual(lost.flatMap((item) => item.deleted).sort(), verdict ? ['i20'] : ['i11', 'i20']);
    assert.match(said.join(' '), /#20 „T20“/);
    assert.equal(controller.dirty, false);
  }
});

// --- M-6: Ein angekommenes neues Ticket ist schon wieder weg ---

test('M-6: Das neue Ticket kam an und ist inzwischen gelöscht; darunter Angelegtes und Umgehängtes verliert sein Ziel – und die Karte sagt es', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => add(ctrl, 'i10', 'Neu'));
  const below = add(controller, 'n1', 'Darunter');
  controller.move('i30', 'n1');
  server.remove(101);
  await controller.save();
  assert.deepEqual([lost[0].created, lost[0].moves], [[below], ['i30']]);
  assert.equal(server.issue(30).parent_id, null);
});

// --- M-7: Wer ist „ich“? ---

test('M-7: Gesendet hat, wer im Browser angemeldet war – das kann auch die jetzige Person sein, obwohl die Seite einer anderen gehört', async () => {
  for (const change of [(ctrl) => add(ctrl, 'i10', 'Neu'), (ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' })]) {
    const { server, controller } = await leftOpen(change);
    server.login = 9;
    for (const issue of server.named('Neu')) issue.author_id = 9; // schon beim Senden war 9 angemeldet
    for (const frame of server.data.layout.frames) frame.by = 9;
    await controller.save();
    assert.deepEqual([server.named('Neu').length + server.data.layout.frames.length, server.bodies.length, controller.dirty], [1, 1, false]);
  }
});

// --- M-8: Abgelehnt, danach gelöscht ---

test('M-8: Das Umbenennen war abgelehnt, inzwischen soll das Ticket weg: Das Löschen geht mit demselben Klick hinaus', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Abgelehnt'));
  controller.remove('i30');
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual([server.issue(30), controller.dirty], [undefined, false]);
});

test('M-8: … und wird auch das Löschen abgelehnt, steht dessen Grund da', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Abgelehnt'));
  controller.remove('i30');
  server.verdicts.i30 = { status: 'rejected', errors: ['Zeiten gebucht'] };
  await controller.save();
  assert.deepEqual(controller.pending().map((change) => [change.kind, change.held?.errors]), [['delete', ['Zeiten gebucht']]]);
});

// --- M-9: Detail-Felder im ungeklärten Entwurf ---

test('M-9: Beschreibung angekommen, ungeklärt zurückgeholt, „Rückgängig“: Zeigt die Karte keine Änderung, schreibt sie auch keine', async () => {
  for (const loaded of [false, true]) {
    const { server, controller } = await openly((ctrl) => ctrl.setField('i30', 'description', 'Mein Text'));
    server.finish(); // angekommen
    if (loaded) await controller.ensureDetails(['i30']);
    controller.undo();
    assert.equal(controller.pending().length, 0);
    await controller.save();
    assert.deepEqual([server.texts[30], server.bodies.length, controller.dirty], ['Mein Text', 1, false], `Auskunft geladen: ${loaded}`);
  }
});

test('M-9: Im ungeklärten Entwurf zurück auf den alten Text geschrieben: Die Karte zeigt es, und so steht es danach in Redmine', async () => {
  const { server, controller } = await openly((ctrl) => ctrl.setField('i30', 'description', 'Mein Text'));
  server.finish();
  await controller.ensureDetails(['i30']);
  assert.equal(controller.setField('i30', 'description', 'Alt'), 1);
  assert.equal(controller.valueOf('i30', 'description'), 'Alt');
  await controller.save();
  assert.deepEqual([server.texts[30], controller.dirty], ['Alt', false]);
});

test('M-9: Der Text war noch nicht angekommen, als die Person ihn zurücknahm – und die Karte zeigte den alten: Er wird zurückgestellt', async () => {
  const { server, controller } = await openly((ctrl) => ctrl.setField('i30', 'description', 'Mein Text'), 'running');
  await controller.ensureDetails(['i30']); // zeigt „Alt“
  controller.undo();
  server.finish();
  await controller.save();
  assert.deepEqual([server.texts[30], controller.dirty], ['Alt', false]);
});

// --- M-10, M-11: Jederzeit abbrechen ---

test('M-10: „Verwerfen“ wirkt auch, während die Karte die Auskunft zu Tickets fragt, die der Stand nicht mehr führt', async () => {
  const { server, tab, slots } = await crashed(ledgerServer(), (page) => {
    page.controller.rename('i30', 'Meins');
    addIn(page, 'i10', 'Neu');
  }, 'died');
  server.data.issues = server.data.issues.filter((issue) => issue.subject !== 'Neu');
  server.foreign(30, { status_id: 5 });
  server.limit = true;
  const { details } = server.io;
  let clicked = 0;
  server.io.details = async (query) => {
    clicked += 1;
    void tab.press('draft', 'discard-draft');
    return details(query);
  };
  await tab.press('draft', 'restore');
  for (let turn = 0; turn < 6; turn += 1) await settled();
  assert.deepEqual([clicked, tab.text('draft'), tab.controller.pending(), tab.controller.locked, slots()], [1, null, [], null, []]);
});

test('M-11: Hängt schon die erste Nachfrage, steht sofort da, dass die Karte nachfragt, und es lässt sich abbrechen – beim Speichern wie beim Wiederherstellen', async () => {
  const never = () => new Promise(() => {});
  const server = ledgerServer();
  const world = browser(server);
  const tab = world.openTab();
  addIn(tab, 'i10', 'Neu');
  const { settle } = server.io;
  server.io.settle = never;
  server.mode = ['lost'];
  const saving = tab.saving.save();
  for (let turn = 0; turn < 6; turn += 1) await settled();
  assert.equal(tab.text('save-wait'), 'Die Karte fragt in Redmine nach, was vom letzten Speichern angekommen ist.');
  tab.press('save-wait', 'stop-waiting');
  await saving;
  assert.deepEqual([tab.text('save-wait'), tab.controller.busy, tab.controller.outcomeOpen], [null, false, true]);
  // Ein weiterer Klick fragt wieder – und sagt beim Abbrechen, dass nichts gesendet ist.
  const again = tab.saving.save();
  await settled();
  tab.press('save-wait', 'stop-waiting');
  await again;
  assert.match(tab.text('save'), /^Das Nachfragen ist abgebrochen\. Es wurde nichts gesendet/);

  tab.leave();
  const next = world.openTab();
  const restoring = next.press('draft', 'restore');
  for (let turn = 0; turn < 12; turn += 1) await settled();
  next.press('save-wait', 'stop-waiting');
  await restoring;
  assert.match(next.text('draft'), /^Das Nachfragen ist abgebrochen: /);
  assert.deepEqual(next.buttons('draft'), ['Wiederherstellen', 'Trotzdem weiterarbeiten', 'Verwerfen']);
  server.io.settle = settle;
  await next.press('draft', 'restore');
  assert.equal(server.named('Neu').length, 1);
});

test('M-11: Antwortet Redmine auf Nachfragen nur schleppend, bleibt es insgesamt bei zwei Minuten', async () => {
  const server = ledgerServer();
  let clock = 0;
  const page = start({ clock: () => clock }, server);
  add(page.controller, 'i10', 'Neu');
  server.mode = ['running'];
  server.onSettle = () => { clock += 50_000; }; // jede Nachfrage dauert 50 s
  await page.controller.save();
  assert.equal(page.controller.lookError.kind, 'busy');
  assert.ok(server.asked.length <= 4, `${server.asked.length} Nachfragen`);
});

test('Wer die Seite verlassen hatte und zurückkommt (pageshow), kann wieder nachfragen', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  addIn(tab, 'i10', 'Neu');
  server.mode = ['lost'];
  server.onApply = () => tab.hear('pagehide');
  await tab.saving.save();
  assert.equal(server.asked.length, 0);
  server.onApply = null;
  tab.hear('pageshow');
  await tab.saving.save();
  assert.deepEqual([tab.text('save'), server.named('Neu').length], ['1 Änderung gespeichert.', 1]);
});

test('Abgebrochen heißt nicht gescheitert: Der Ausgang bleibt offen, und strittig wird nichts', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.rename('i30', 'Meins'));
  server.io.settle = () => new Promise(() => {});
  const saving = controller.save();
  await settled();
  controller.stopWaiting();
  const summary = await saving;
  assert.deepEqual([summary.status, summary.error.kind, summary.error instanceof ApiError, controller.outcomeOpen, heldOf(controller)], ['failed', 'stopped', true, true, []]);
});

// --- K6: Ein neues Ticket kam an, der Server starb darüber, und die Karte lädt es nicht mehr ---

// „Neu“ ist angelegt, dann starb der Prozess; bevor die Karte nachsieht, geschieht noch etwas (then). Über der Ladegrenze
// führt der Stand das erledigte Ticket nicht.
async function diedOver(change, then, options = {}) {
  const page = await leftOpen(change, { mode: 'died', server: { limit: true }, ...options });
  page.server.foreign(101, { status_id: 5 });
  then?.(page);
  return page;
}

test('K6: Das neue Ticket ist inzwischen erledigt und steht nicht im Stand: Die Karte erkennt es trotzdem und legt es nicht noch einmal an', async () => {
  const { server, controller, lost, said } = await diedOver((ctrl) => add(ctrl, 'i10', 'Neu'));
  await controller.save();
  assert.deepEqual([server.named('Neu').length, server.bodies.length, controller.dirty], [1, 1, false]);
  assert.deepEqual([lost.at(-1).outside, server.marks], [['i101'], [30, 30]]); // die Marke vor dem Senden
  assert.match(said.at(-1), /^Die Änderungen an #101 „Neu“ sind gespeichert\. Das Ticket steht aber nicht mehr in der Karte\.$/);
});

test('K6: … ebenso aus dem Entwurf nach dem Neuladen', async () => {
  const { server, tab, slots } = await crashed(ledgerServer({ limit: true }), (page) => addIn(page, 'i10', 'Neu'), 'died');
  server.foreign(101, { status_id: 5 });
  await tab.press('draft', 'restore');
  assert.deepEqual([server.named('Neu').length, tab.controller.pending(), slots()], [1, [], []]);
  assert.match(tab.text('lost'), /^Die Änderungen an #101 „Neu“ sind gespeichert\./);
});

test('K6: Was darunter angelegt werden sollte, hängt an der Kartenmitte, wie bei jedem Oberticket, das die Karte nicht mehr lädt', async () => {
  const { server, controller, lost } = await diedOver((ctrl) => add(ctrl, 'i10', 'Neu'), ({ controller: ctrl }) => add(ctrl, 'n1', 'Darunter'));
  await controller.save();
  assert.deepEqual([server.named('Neu').length, server.named('Darunter').length], [1, 1]);
  assert.deepEqual([lost.at(-1).created.length, lost.at(-1).outside], [1, ['i101']]);
});

test('K6: Inzwischen wieder entfernt oder weitergeändert: Die Karte sagt, was gespeichert ist und was nicht', async () => {
  const removed = await diedOver((ctrl) => add(ctrl, 'i10', 'Neu'), ({ controller }) => controller.undo());
  await removed.controller.save();
  assert.deepEqual([removed.lost.at(-1).stays, removed.lost.at(-1).appeared, removed.server.named('Neu').length], [['i101'], [], 1]);

  const changed = await diedOver((ctrl) => add(ctrl, 'i10', 'Neu'), ({ controller }) => controller.rename('n1', 'Neu und mehr'));
  await changed.controller.save();
  assert.deepEqual(changed.lost.at(-1).partly, [{ key: 'i101', fields: ['subject'] }]);
  assert.deepEqual([changed.server.data.issues.length, changed.controller.dirty], [10, false]);
});

test('K6: Ein Umzug unter das neue Ticket kam auch an und ist zurückgenommen: Er wird zurückgestellt', async () => {
  const page = await leftOpen((ctrl) => {
    add(ctrl, 'i10', 'Neu');
    ctrl.move('i30', 'n1');
  }, { mode: 'died', server: { limit: true } });
  const { server, controller } = page;
  server.issue(30).parent_id = 101; // der Prozess starb erst nach dem Umzug
  server.foreign(101, { status_id: 5 });
  controller.undo();
  await controller.save();
  assert.deepEqual([server.issue(30).parent_id, server.named('Neu').length, controller.dirty], [null, 1, false]);
});

test('K6: … und ist er nicht zurückgenommen, gilt er als gespeichert, nicht als entfallen', async () => {
  const { server, controller, lost } = await leftOpen((ctrl) => {
    add(ctrl, 'i10', 'Neu');
    ctrl.move('i30', 'n1');
  }, { mode: 'died', server: { limit: true } });
  server.issue(30).parent_id = 101;
  server.foreign(101, { status_id: 5 });
  await controller.save();
  assert.deepEqual([lost.at(-1).moves, lost.at(-1).outside, server.issue(30).parent_id, server.bodies.length, controller.dirty], [[], ['i101'], 101, 1, false]);
});

test('K6: Ohne Marke (ein Entwurf von früher) oder ohne die Zeilen dazu (ein älterer Server) wird am Stand gemessen wie bisher', async () => {
  const { server, controller } = await leftOpen((ctrl) => add(ctrl, 'i10', 'Neu'), { mode: 'died' });
  const { settle } = server.io;
  server.io.settle = async (body) => {
    const { made, ...reply } = await settle(body);
    assert.equal(made.length, 1);
    return reply;
  };
  await controller.save();
  assert.deepEqual([server.named('Neu').length, server.bodies.length, controller.dirty], [1, 1, false]);

  const old = await crashed(ledgerServer(), (page) => addIn(page, 'i10', 'Neu'), 'died');
  const { tab } = old;
  const { restoreDraftSettled } = tab.controller;
  tab.controller.restoreDraftSettled = ({ inDoubt: { issue_mark: mark, ...inDoubt }, ...draft }) => {
    assert.equal(mark, 30);
    return restoreDraftSettled.call(tab.controller, { ...draft, inDoubt });
  };
  await tab.press('draft', 'restore');
  assert.deepEqual([old.server.marks, old.server.named('Neu').length, tab.controller.pending()], [[undefined], 1, []]);
});

test('K6: Zur Anordnung fragt die Karte nicht nach Tickets', async () => {
  const { server, controller } = await leftOpen((ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i12'], label: 'Rahmen' }));
  await controller.save();
  assert.deepEqual(server.marks, [undefined, undefined]);
});
