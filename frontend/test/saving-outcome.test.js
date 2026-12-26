// Speichern, wie eine Person es erlebt, wenn die Verbindung abreißt oder die Seite neu lädt: die echten Module gegen den
// nachgebauten Server (tabs.js). Geprüft wird, was dasteht – die deutschen Sätze – und was in Redmine und im Entwurf liegt.
// Mehrere Tabs: siehe tabs.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/api.js';
import { saveDraft } from '../src/state/draft.js';
import { ledgerServer } from './ledger.js';
import { VIEW, add, browser, crashed as crashedOn, settled } from './tabs.js';

const offline = () => new ApiError('network', 'offline');
const crashed = (change, mode, options) => crashedOn(ledgerServer(options), change, mode);

// --- Während die Karte wartet ---

test('Redmine arbeitet noch: Ein Hinweis sagt, dass die Karte wartet, und lässt es abbrechen; danach steht da, wie es weitergeht', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  add(tab, 'i10', 'Neu');
  server.mode = ['running'];
  const never = new Promise(() => {});
  let during;
  tab.onPause = () => {
    during = [tab.text('save-wait'), tab.buttons('save-wait')];
    return tab.waits.length === 2 ? never : undefined;
  };
  const saving = tab.saving.save();
  for (let turn = 0; turn < 12; turn += 1) await settled();
  assert.deepEqual(during, ['Redmine arbeitet noch am letzten Speichern. Die Karte wartet und fragt von selbst wieder nach, höchstens zwei Minuten lang.', ['Nicht länger warten']]);
  tab.press('save-wait', 'stop-waiting');
  await saving;
  assert.equal(tab.text('save-wait'), null);
  assert.match(tab.text('save'), /^Beim Speichern ist die Verbindung zum Server abgebrochen, Redmine arbeitet aber noch daran\. .* du kannst weiterarbeiten\./);
  assert.equal(tab.controller.rename('i30', 'Weiter'), true);
  // Ein späterer Klick nimmt die Antwort und sendet den Rest.
  server.finish();
  tab.onPause = null;
  await tab.saving.save();
  assert.equal(tab.text('save'), '2 Änderungen gespeichert.');
  assert.equal(server.named('Neu').length, 1);
});

test('Wird Redmine währenddessen fertig, steht am Ende da, was jede Antwort sagte – kein Fehler', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  add(tab, 'i10', 'Neu');
  tab.controller.rename('i30', 'Abgelehnt');
  server.mode = ['half'];
  tab.onPause = () => server.finish();
  await tab.saving.save();
  assert.deepEqual([tab.text('save'), tab.text('save-wait'), tab.list.open], ['1 gespeichert, 1 nicht gespeichert. Die Änderungsliste nennt die Gründe.', null, true]);
});

// --- Die Meldungen nach dem Speichern ---

test('Die Verbindung bricht wiederholt ab: Die Meldung nennt, was gespeichert ist, und dass vom Rest nichts ankam', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  tab.controller.rename('i30', 'Meins');
  server.mode = ['never', 'never'];
  await tab.saving.save();
  assert.equal(tab.text('save'), 'Speichern fehlgeschlagen – auch der zweite Versuch kam nicht in Redmine an. Was in der Änderungsliste steht, ist nicht gespeichert; speichere es noch einmal.');
});

test('Nachgefragt, nichts kam je an, und alles ist zurückgenommen: Die Karte sagt nicht „alles stand schon in Redmine“', async () => {
  const server = ledgerServer();
  const tab = browser(server).openTab();
  tab.controller.rename('i30', 'Meins');
  server.mode = ['never'];
  server.down = offline();
  await tab.saving.save();
  server.down = null;
  tab.controller.undo();
  await tab.saving.save();
  assert.equal(tab.text('save'), 'Nachgesehen: Was beim letzten Speichern offen blieb, ist nicht gespeichert, und es ist nichts mehr zu speichern.');
});

test('Am Stand gemessen: Auf die Änderungsliste verweist die Meldung nur, wenn dort noch etwas steht', async () => {
  for (const [mode, text] of [['lost', /es ist nichts mehr zu speichern\.$/], ['never', /was noch nicht gespeichert ist, steht in der Änderungsliste\.$/]]) {
    const server = ledgerServer({ old: true });
    const tab = browser(server).openTab({ bundle: null });
    tab.controller.rename('i30', 'Meins');
    server.mode = [mode];
    await tab.saving.save();
    assert.match(tab.text('save'), text);
  }
});

// --- Neu geladen ---

const both = (tab) => {
  add(tab, 'i10', 'Neu');
  tab.controller.rename('i30', 'Meins');
};

test('Neu geladen mitten im Speichern: Das Angebot sagt, dass offen ist, was ankam; „Wiederherstellen“ sagt es genau – und nichts entsteht doppelt', async () => {
  const cases = {
    lost: ['Vom letzten Speichern vor dem Neuladen: 2 Änderungen gespeichert. Vom Entwurf ist nichts mehr zu speichern.', 0],
    never: ['Das letzte Speichern vor dem Neuladen ist nicht in Redmine angekommen: Nichts davon ist gespeichert.', 2],
    queued: ['Das letzte Speichern vor dem Neuladen ist nicht in Redmine angekommen: Nichts davon ist gespeichert.', 2],
  };
  for (const [mode, [text, left]] of Object.entries(cases)) {
    const { server, tab, stored } = await crashed(both, mode);
    assert.match(tab.text('draft'), /es ist offen, was davon in Redmine angekommen ist/);
    assert.deepEqual(tab.buttons('draft'), ['Wiederherstellen', 'Verwerfen']);
    await tab.press('draft', 'restore');
    assert.deepEqual([tab.text('draft'), tab.text('draft-stale'), tab.controller.pending().length], [null, text, left], mode);
    server.arrive();
    if (left) await tab.saving.save();
    assert.deepEqual([server.named('Neu').length, server.issue(30).subject, stored()], [1, 'Meins', null], mode);
  }
});

test('Neu geladen, und Redmine hat einen Teil abgelehnt: Die Meldung nennt es, und die Änderungsliste zeigt den Grund', async () => {
  const { tab } = await crashed((page) => {
    page.controller.rename('i30', 'Abgelehnt');
    page.controller.rename('i10', 'Gut');
  }, 'lost');
  await tab.press('draft', 'restore');
  assert.equal(tab.text('draft-stale'), 'Vom letzten Speichern vor dem Neuladen: 1 gespeichert, 1 nicht gespeichert. Die Änderungsliste nennt die Gründe.');
  assert.deepEqual([tab.list.open, tab.controller.pending()[0].held.errors], [true, ['Betreff ist nicht erlaubt']]);
  // Das nächste Speichern hat sein eigenes Ergebnis: Das alte steht nicht daneben.
  tab.controller.rename('i30', 'Erlaubt');
  await tab.saving.save();
  assert.deepEqual([tab.text('draft-stale'), tab.text('save')], [null, '1 Änderung gespeichert.']);
});

test('Neu geladen, während Redmine noch arbeitet: „Wiederherstellen“ wartet von selbst; „Verwerfen“ bricht das Warten ab und verwirft', async () => {
  const waiting = await crashed(both, 'half');
  waiting.tab.onPause = () => { if (waiting.tab.waits.length === 3) waiting.server.finish(); };
  await waiting.tab.press('draft', 'restore');
  assert.deepEqual([waiting.tab.waits, waiting.tab.controller.pending(), waiting.tab.text('save-wait')], [[1000, 2000, 4000], [], null]);

  const { tab, stored } = await crashed(both, 'half');
  tab.onPause = () => new Promise(() => {});
  const restoring = tab.press('draft', 'restore');
  for (let turn = 0; turn < 12; turn += 1) await settled();
  assert.match(tab.text('save-wait'), /^Redmine arbeitet noch/);
  tab.press('draft', 'discard-draft');
  await restoring;
  assert.deepEqual([tab.notes.size, stored(), tab.controller.locked, tab.controller.dirty], [0, null, null, false]);
});

test('Redmine hört nicht auf zu arbeiten: Das Angebot bleibt und nennt einen Ausweg außer „Verwerfen“ – weiterarbeiten, nur das Speichern wartet', async () => {
  const { server, tab, stored, openTab } = await crashed(both, 'half');
  await tab.press('draft', 'restore');
  assert.deepEqual(tab.buttons('draft'), ['Wiederherstellen', 'Trotzdem weiterarbeiten', 'Verwerfen']);
  assert.match(tab.text('draft'), /^Redmine arbeitet noch am letzten Speichern\. .* arbeite trotzdem weiter: Dann wartet nur „Speichern“/);
  tab.press('draft', 'restore-open');
  assert.equal(tab.text('draft'), null);
  assert.match(tab.text('draft-doubt'), /^Der Entwurf ist wieder da\. .* kann ein neues Ticket doppelt in der Karte stehen\./);
  assert.equal(tab.controller.rename('i12', 'Weiter'), true);
  assert.ok(stored().inDoubt.save); // der offene Ausgang bleibt im Entwurf
  await tab.saving.save();
  assert.match(tab.text('save'), /^Redmine arbeitet noch am letzten Speichern\. Es wurde nichts gesendet/);
  // Noch einmal neu geladen: Es gilt weiter dasselbe.
  tab.leave();
  const again = openTab();
  server.finish();
  await again.press('draft', 'restore');
  await again.saving.save();
  assert.deepEqual([server.named('Neu').length, server.issue(30).subject, server.issue(12).subject, stored()], [1, 'Meins', 'Weiter', null]);
});

test('Lässt sich gar nicht nachsehen (Server weg, nicht mehr angemeldet), gibt es denselben Ausweg', async () => {
  for (const [kind, text] of [['network', /Nachsehen in Redmine ist gescheitert\./], ['auth', /nicht mehr angemeldet\./]]) {
    const { server, tab } = await crashed(both, 'lost');
    server.down = new ApiError(kind, 'weg');
    await tab.press('draft', 'restore');
    assert.match(tab.text('draft'), text);
    tab.press('draft', 'restore-open');
    server.down = null;
    await tab.saving.save();
    assert.equal(tab.text('save'), '2 Änderungen gespeichert.');
    assert.equal(server.named('Neu').length, 1);
  }
});

test('„Verwerfen“ nach dem Neuladen mitten im Speichern: Das Angebot hat gesagt, dass etwas angekommen sein kann, und die Karte ist frei', async () => {
  const { tab, stored } = await crashed(both, 'lost');
  assert.match(tab.text('draft'), /ging die Antwort verloren – es ist offen, was davon in Redmine angekommen ist/);
  tab.press('draft', 'discard-draft');
  assert.deepEqual([stored(), tab.controller.locked, tab.controller.dirty], [null, null, false]);
});

test('Der Entwurf passt nicht mehr in den Speicher des Browsers: Der vorige bleibt dort nicht liegen – er wüsste nichts von dem, was hinausging', async () => {
  const server = ledgerServer();
  const { storage, openTab, stored } = browser(server);
  const tab = openTab();
  add(tab, 'i10', 'Neu');
  assert.ok(stored());
  storage.full = true;
  server.mode = ['lost'];
  server.onApply = () => tab.leave();
  tab.saving.save();
  for (let turn = 0; turn < 12; turn += 1) await settled();
  assert.equal(stored(), null);
  assert.equal(server.named('Neu').length, 1);
});

// --- Die Fassung (K5) ---

test('Nennt Redmine eine andere Fassung als die Seite, bittet ein bleibender, schließbarer Hinweis einmal um das Neuladen', async () => {
  const server = ledgerServer();
  const { openTab, stored } = browser(server);
  const tab = openTab();
  assert.equal(tab.text('version'), null);
  tab.controller.rename('i30', 'Meins');
  server.version = '10.0.0'; // aktualisiert, während die Seite offen ist
  await tab.saving.save();
  assert.equal(tab.text('version'), 'Redmine nutzt inzwischen eine andere Fassung von attoWBS (10.0.0) als diese Seite (9.9.9). Lade die Seite neu; ungespeicherte Änderungen bleiben als Entwurf erhalten.');
  assert.deepEqual([tab.notes.get('version').closable, tab.notes.get('version').stays, tab.buttons('version')], [true, true, ['Seite neu laden']]);
  // Geschlossen bleibt geschlossen.
  tab.notes.delete('version');
  tab.controller.rename('i30', 'Noch etwas');
  assert.equal(tab.text('version'), null);

  // „Seite neu laden“: Der Entwurf liegt bereit, und der Browser fragt nicht nach.
  tab.leave();
  const other = openTab();
  other.press('draft', 'discard-draft');
  other.controller.rename('i12', 'Ungespeichert');
  globalThis.window = other.window;
  other.press('version', 'reload');
  let asked = 0;
  other.hear('beforeunload', { preventDefault: () => { asked += 1; } });
  assert.deepEqual([other.reloads, asked, stored().overlay.edits], [1, 0, { i12: { subject: 'Ungespeichert' } }]);
});

test('Neu laden über den Hinweis: Liegt der Entwurf nicht im Browser oder ist noch etwas halb getippt, fragt der Browser wie sonst', () => {
  for (const spoil of [(tab, storage) => { storage.full = true; }, (tab) => { tab.sidebar.dirty = true; }]) {
    const server = ledgerServer();
    server.version = '10.0.0';
    const { storage, openTab } = browser(server);
    const tab = openTab();
    tab.controller.rename('i12', 'Ungespeichert');
    spoil(tab, storage);
    tab.press('version', 'reload');
    let asked = 0;
    tab.hear('beforeunload', { preventDefault: () => { asked += 1; } });
    assert.equal(asked, 1);
  }
});

test('Solange über einen Entwurf nicht entschieden ist, kommt der Hinweis auf die neue Fassung noch nicht – danach schon; und wer dabei neu lädt, behält den Entwurf', async () => {
  const server = ledgerServer();
  const { storage, openTab, stored } = browser(server);
  saveDraft(storage, VIEW, { overlay: { edits: { i30: { subject: 'Entwurf' } }, created: {}, deleted: [], held: {}, seq: 0 }, bases: {}, stamp: 1 });
  server.version = '10.0.0';
  const tab = openTab();
  await tab.offered;
  assert.deepEqual([tab.text('version'), Boolean(tab.text('draft'))], [null, true]);
  tab.saving.reloadPage();
  assert.equal(stored().overlay.edits.i30.subject, 'Entwurf');
  await tab.press('draft', 'restore');
  assert.match(tab.text('version'), /10\.0\.0/);
});

test('Ein älterer Server nennt keine Fassung: Auch dann der Hinweis; ohne Bündel (in den Tests) nie', () => {
  const server = ledgerServer({ old: true });
  assert.match(browser(server).openTab().text('version'), /^Redmine nutzt eine ältere Fassung von attoWBS als diese Seite \(9\.9\.9\)\./);
  assert.equal(browser(server).openTab({ bundle: null }).text('version'), null);
  assert.equal(browser(ledgerServer()).openTab().text('version'), null);
});
