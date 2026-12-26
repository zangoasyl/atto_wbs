// Speichern (app/saving.js und app/drafts.js), wie eine Person es erlebt: welcher Hinweis nach dem Speichern über der Karte
// steht – sein Satz, ob er als Fehler erscheint, ob er von selbst verschwindet oder ein × zum Schließen trägt –,
// wann die Änderungsliste aufgeht, was die Karte ins Bild holt und was aus dem Entwurf im Browser wird.
// Die echten Module laufen gegen nachgestellte Nachbarn (Aufbau wie saving.test.js); die Sätze kommen aus der
// deutschen Sprachdatei. Geprüft wird, was dasteht – nicht, über welchen Schlüssel der Satz entsteht.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initI18n } from '../src/i18n.js';
import { readLocale } from './locale.js';

// drafts.js meldet beim Erzeugen Listener am Fenster an.
globalThis.window = { addEventListener() {} };
const { createSaving } = await import('../src/app/saving.js');
const { createDrafts } = await import('../src/app/drafts.js');
const { ApiError } = await import('../src/api.js');
initI18n(readLocale('de'));

const VIEW_ID = 'u:p';
// Ein ungespeicherter Stand, wie ihn die Steuerung für den Entwurf herausgibt: ein geänderter Betreff.
const DRAFT = {
  overlay: { edits: { i7: { subject: 'Neu' } }, created: {}, deleted: [], held: {}, layout: {}, decor: {}, frames: {}, frameSeq: 0, detailBase: {}, seq: 0 },
  bases: { i7: { subject: 'Alt' } },
};
// Derselbe Stand, nachdem beim Speichern die Antwort verloren ging: Was hinausging, ist vermerkt.
const DRAFT_IN_DOUBT = { ...DRAFT, inDoubt: { created: {}, known: [], edits: { i7: { description: 'neu' } }, was: { i7: { description: 'alt' } } } };

// Die Karte: ein Projekt mit einem Ticket – genug, damit die Änderungsliste ihre Zeilen schreiben kann.
const TREE = {
  nodes: new Map([
    ['p1', { key: 'p1', kind: 'project', id: 1, parent: null, data: { name: 'Haupt' } }],
    ['i7', { key: 'i7', kind: 'issue', id: 7, parent: 'p1', data: { subject: 'Alt' } }],
  ]),
};
const PAYLOAD = { issues: [{ id: 7, subject: 'Alt' }], projects: [{ id: 1, name: 'Haupt' }] }; // der Stand aus Redmine
// Eine Änderung, die noch ungespeichert in der Liste steht – und dieselbe, nachdem Redmine sie abgelehnt hat:
// Dann steht der Grund dabei.
const OPEN = { key: 'i7', kind: 'edit', fields: [{ field: 'subject', from: 'Alt', to: 'Neu' }] };
const HELD = { ...OPEN, held: { status: 'rejected', errors: ['Betreff ist zu lang'] } };

// Der Speicher des Browsers.
function fakeStorage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: (at) => [...items.keys()][at] ?? null,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: (key) => { items.delete(key); },
    get size() { return [...items.keys()].filter((key) => !key.endsWith('!')).length; }, // Entwürfe (mit „!“: wer einen übernahm)
  };
}

// summary: was das Speichern ergibt. pending: die Änderungsliste danach. look: was das letzte Nachsehen
// ergab (controller.lastLook). drawn: die Knoten, die gerade gezeichnet sind. focusKey: der gezeigte Ast.
// branch: die Knoten dieses Asts. lookUp: ob das Nachsehen nach dem Wiederherstellen gelingt; lookError: woran es scheitert.
function setup({
  summary = { status: 'saved', saved: 1 }, pending = [], look = {}, outcomeOpen = false, dirty = false, drawn = [],
  focusKey = null, branch = [], lookUp = true, lookError = null, storage = fakeStorage(),
} = {}) {
  const notes = new Map(); // die Hinweise über der Karte: Kennung → { text, kind, closable, stays, actions }
  const seen = { revealed: [], shown: [], focus: [], viewport: [], restored: [], toolbar: 0, mapFocus: 0, held: null };
  const controller = {
    busy: false,
    dirty,
    outcomeOpen,
    lastLook: look,
    lookError,
    tree: TREE,
    payload: PAYLOAD,
    can: { save: () => ({ ok: true }), discard: () => ({ ok: true }), resolveTheirs: () => ({ ok: true }) },
    save: async () => summary,
    pending: () => pending,
    detailOf: () => null,
    draft: () => DRAFT,
    restoreDraftSettled: async (stored) => { seen.restored.push(stored); },
    lookUp: async () => lookUp,
    hold: (reason) => { seen.held = reason; },
    release: () => { seen.held = null; },
  };
  const list = { open: false, rendered: null, setOpen(open) { this.open = open; }, render(items) { this.rendered = items; } };
  const state = { controller, editor: null, lastLayout: { boxes: new Map(drawn.map((key) => [key, {}])) }, focusKey };
  const sidebar = { flush() {}, dirty: false };
  const notice = {
    show(id, text, kind = 'info', { actions = [], timeout = 0, closable = false } = {}) {
      notes.set(id, { text, kind, closable, stays: timeout <= 0, actions });
    },
    hide: (id) => { notes.delete(id); },
  };
  const focusMap = () => { seen.mapFocus += 1; };
  const parts = createSaving({
    state,
    sidebar,
    pending: list,
    scene: { rectOf: (key) => (drawn.includes(key) ? { left: 0, top: 0, right: 10, bottom: 10 } : null) },
    viewport: { reveal: (rect, margin) => seen.viewport.push(margin) },
    notice,
    locale: 'de',
    focusMap,
    covered: () => ({}),
    revealNode: (key) => seen.revealed.push(key),
    showNode: (key) => seen.shown.push(key),
    withinBranch: (key) => branch.includes(key),
    setFocus: (key) => seen.focus.push(key),
    refreshToolbar: () => { seen.toolbar += 1; },
    refreshSidebar() {},
    forgetDetailFailure: () => false,
    forgetValueFailure: () => false,
  });
  const { openPending, revealShown } = parts;
  globalThis.window.setTimeout = (done) => { setImmediate(done); }; // der Augenblick, den ein Tab auf die anderen wartet
  const drafts = createDrafts({ state, sidebar, notice, locale: 'de', viewId: VIEW_ID, safeStorage: () => storage, focusMap, openPending, revealShown });
  const saving = { ...parts, ...drafts };
  // Was eine Person von einem Hinweis sieht – ohne die Handlungen hinter seinen Schaltflächen.
  const note = (id) => {
    const item = notes.get(id);
    return item && { text: item.text, kind: item.kind, closable: item.closable, stays: item.stays, buttons: item.actions.map((action) => action.label) };
  };
  const press = (id, name) => notes.get(id).actions.find((action) => action.name === name).onClick();
  return { saving, controller, state, storage, list, seen, notes, note, press };
}

// Ein Hinweis, der einen Erfolg meldet: als Auskunft, ohne ×, und er verschwindet von selbst.
const passing = (text) => ({ text, kind: 'info', closable: false, stays: false, buttons: [] });
// Ein Hinweis, den die Person lesen muss: Er bleibt stehen, bis sie ihn mit × schließt.
const staying = (text, kind) => ({ text, kind, closable: true, stays: true, buttons: [] });

// --- Was nach dem Speichern dasteht ---

test('Alles gespeichert: Die Meldung ist eine Auskunft ohne ×, die von selbst verschwindet; die Änderungsliste bleibt zu', async () => {
  for (const [saved, text] of [[1, '1 Änderung gespeichert.'], [3, '3 Änderungen gespeichert.']]) {
    const { saving, note, list, seen } = setup({ summary: { status: 'saved', saved } });
    await saving.save();
    assert.deepEqual(note('save'), passing(text));
    assert.equal(list.open, false);
    assert.equal(seen.mapFocus, 1); // die Tastatur gehört wieder der Karte
  }
});

test('Nur die Anordnung gespeichert: ebenfalls eine Auskunft, die von selbst verschwindet', async () => {
  const { saving, note } = setup({ summary: { status: 'saved', saved: 0, layout: 'saved' } });
  await saving.save();
  assert.deepEqual(note('save'), passing('Anordnung gespeichert.'));
});

test('Gab es nichts zu melden, erscheint kein Hinweis', async () => {
  const { saving, notes } = setup({ summary: { status: 'saved', saved: 0 } });
  await saving.save();
  assert.deepEqual([...notes.keys()], []);
});

test('Teils gespeichert, und die Änderungsliste nennt einen Grund: Fehlermeldung mit ×, die bleibt und auf die Liste verweist – die Liste geht auf', async () => {
  const { saving, note, list, seen } = setup({ summary: { status: 'saved', saved: 2, failed: 1 }, pending: [HELD] });
  await saving.save();
  assert.deepEqual(note('save'), staying('2 gespeichert, 1 nicht gespeichert. Die Änderungsliste nennt die Gründe.', 'error'));
  assert.equal(list.open, true);
  // … und zeigt die Änderung mit dem Grund, aus dem Redmine sie nicht nahm.
  assert.equal(list.rendered.length, 1);
  assert.deepEqual(list.rendered[0].held.lines, ['Betreff ist zu lang']);
  assert.ok(seen.toolbar >= 1); // die Schaltfläche „Änderungen“ zeigt, dass die Liste offen ist
});

test('Teils gespeichert, aber in der Änderungsliste steht kein Grund: Die Meldung verweist nicht auf sie', async () => {
  const { saving, note, list } = setup({ summary: { status: 'saved', saved: 2, failed: 1 }, pending: [OPEN] });
  await saving.save();
  assert.deepEqual(note('save'), staying('2 gespeichert, 1 nicht gespeichert.', 'error'));
  assert.equal(list.open, true); // es gibt noch etwas zu entscheiden

  // Ist nichts mehr offen, bleibt die Liste zu.
  const none = setup({ summary: { status: 'saved', saved: 2, failed: 1 }, pending: [] });
  await none.saving.save();
  assert.deepEqual(none.note('save'), staying('2 gespeichert, 1 nicht gespeichert.', 'error'));
  assert.equal(none.list.open, false);
});

test('Gab es ein Ticket nicht mehr, bleibt die Meldung als Fehler stehen', async () => {
  const one = setup({ summary: { status: 'saved', saved: 1, gone: 1 } });
  await one.saving.save();
  assert.deepEqual(one.note('save'), staying('1 Änderung gespeichert. 1 Ticket gab es nicht mehr.', 'error'));
  const many = setup({ summary: { status: 'saved', saved: 0, gone: 2 } });
  await many.saving.save();
  assert.deepEqual(many.note('save'), staying('2 Tickets gab es nicht mehr.', 'error'));
});

test('Nahm der Server einen Teil der Anordnung nicht an oder lehnte er sie ab, bleibt die Meldung als Fehler stehen', async () => {
  const partly = setup({ summary: { status: 'saved', saved: 1, layout: 'saved', layoutRejected: 1 } });
  await partly.saving.save();
  assert.equal(partly.note('save').text, '1 Änderung gespeichert. Anordnung gespeichert, bis auf 1 Knoten: Es gibt ihn nicht mehr, oder du siehst ihn nicht mehr.');
  assert.deepEqual({ ...partly.note('save'), text: '' }, staying('', 'error'));

  // Ein Rahmen, der mit der Änderung zu voll würde: Der Satz nennt die Grenze, nicht „gibt es nicht mehr“.
  const full = setup({ summary: { status: 'saved', saved: 0, layout: 'saved', layoutRejected: 1, layoutInvalid: 0, framesRejected: 1, framesInvalid: 0, framesFull: 1 } });
  await full.saving.save();
  assert.deepEqual(full.note('save'), staying('1 Rahmen wurde nicht gespeichert: Ein Rahmen fasst höchstens 500 Knoten.', 'error'));

  // Das Recht wurde entzogen, und die Antwort darauf ging verloren: Nach dem Nachsehen nennt die Meldung das Recht.
  const denied = setup({ summary: { status: 'saved', saved: 0, layout: 'rejected', layoutError: null, layoutDenied: true } });
  await denied.saving.save();
  assert.deepEqual(denied.note('save'), staying('Die Anordnung wurde nicht gespeichert: Du darfst die Anordnung nicht speichern. Was du verschiebst oder gestaltest, gilt nur bis zum Neuladen.', 'error'));

  const rejected = setup({ summary: { status: 'saved', saved: 1, layout: 'rejected', layoutError: 'zu viele Knoten' } });
  await rejected.saving.save();
  assert.deepEqual(rejected.note('save'), staying('1 Änderung gespeichert. Die Anordnung wurde nicht gespeichert: zu viele Knoten', 'error'));
});

test('Nur nachgesehen, alles stand schon in Redmine: eine Auskunft, die von selbst verschwindet – und sagt, wenn dabei etwas zu melden oder offen blieb', async () => {
  const cases = [
    [{}, 'Nachgesehen: Alles stand schon in Redmine.'],
    [{ noted: true }, /^Nachgesehen: Es ist nichts mehr zu speichern – aber nicht alles steht in Redmine so, wie die Karte es zuletzt zeigte/],
    [{ unsure: true }, /^Nachgesehen: Es ist nichts mehr zu speichern – ob alles in Redmine so steht, .* ließ sich aber nicht für jedes Ticket klären/],
    [{ unsure: true, noted: true }, /ließ sich aber nicht für jedes Ticket klären/], // offen Gebliebenes geht vor
  ];
  for (const [look, text] of cases) {
    const { saving, note, list } = setup({ summary: { status: 'settled' }, look });
    await saving.save();
    const shown = note('save');
    if (typeof text === 'string') assert.equal(shown.text, text);
    else assert.match(shown.text, text);
    assert.deepEqual({ ...shown, text: '' }, passing(''));
    assert.equal(list.open, false);
  }
});

test('Nachgesehen, und es bleibt etwas zu entscheiden: Die Meldung bleibt mit × stehen, und die Änderungsliste geht auf', async () => {
  const { saving, note, list } = setup({ summary: { status: 'looked' }, pending: [HELD] });
  await saving.save();
  assert.deepEqual(note('save'), staying('Nachgesehen: Nicht alles steht in Redmine. Die Änderungsliste zeigt, was noch offen ist.', 'info'));
  assert.equal(list.open, true);
});

test('Tickets gespeichert, aber die Anordnung kam nicht an: Fehlermeldung mit ×, die beides nennt – samt dem Grund', async () => {
  const reasons = [
    [new ApiError('offline'), 'der Server war nicht erreichbar'],
    [new ApiError('auth'), 'du bist nicht mehr angemeldet'],
    [new ApiError('forbidden'), 'keine Berechtigung'],
    [new ApiError('invalid', 'Position ungültig'), 'Position ungültig'],
  ];
  for (const [error, reason] of reasons) {
    const { saving, note, list } = setup({ summary: { status: 'failed', layout: 'failed', saved: 2, error } });
    await saving.save();
    assert.deepEqual(note('save'), staying(`2 Änderungen gespeichert. Die Anordnung wurde nicht gespeichert (${reason}). Sie bleibt hier erhalten; speichere später noch einmal.`, 'error'));
    assert.equal(list.open, false);
  }
  // Riss die Verbindung ab und hat die Karte schon nachgesehen, behauptet die Meldung nicht „nicht gespeichert“:
  // Ein Teil kann angekommen sein – was fehlt, steht weiter zum Speichern da.
  for (const error of [new ApiError('network'), new ApiError('server'), new Error('irgendetwas')]) {
    const { saving, note } = setup({ summary: { status: 'failed', layout: 'failed', saved: 2, error }, outcomeOpen: false });
    await saving.save();
    assert.deepEqual(note('save'), staying('2 Änderungen gespeichert. Bei der Anordnung ist die Verbindung zum Server abgebrochen. Die Karte hat nachgesehen: Was davon noch nicht in Redmine steht, bleibt hier erhalten – speichere noch einmal.', 'error'));
  }
  // Blieb dabei auch ein Ticket offen, geht die Änderungsliste auf.
  const partly = setup({ summary: { status: 'failed', layout: 'failed', saved: 1, failed: 1, error: new ApiError('offline') }, pending: [HELD] });
  await partly.saving.save();
  assert.match(partly.note('save').text, /^1 gespeichert, 1 nicht gespeichert\. Die Änderungsliste nennt die Gründe\. Die Anordnung wurde nicht gespeichert/);
  assert.equal(partly.list.open, true);
});

test('Speichern gescheitert: Fehlermeldung mit ×, die bleibt – und sagt, woran es lag und was mit den Änderungen ist', async () => {
  const cases = [
    [new ApiError('auth'), {}, /^Speichern nicht möglich – du bist nicht mehr angemeldet\./],
    [new ApiError('forbidden'), {}, /^Speichern nicht möglich – du darfst in dieser Karte nichts ändern\./],
    [new ApiError('offline'), {}, /^Speichern nicht möglich – der Server ist gerade nicht erreichbar\. Es wurde nichts gesendet/],
    [new ApiError('gone'), {}, /^Speichern nicht möglich – das Projekt dieser Karte gibt es in Redmine nicht mehr\./],
    [new ApiError('invalid', 'Tracker fehlt'), {}, /^Speichern nicht möglich – Redmine hat die Anfrage abgelehnt: Tracker fehlt$/],
    // Ausgang offen, die Karte sieht beim nächsten Speichern nach …
    [new ApiError('network'), { outcomeOpen: true }, /die Verbindung zum Server ist abgebrochen\. .* beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist\.$/],
    [new ApiError('server'), { outcomeOpen: true }, /beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist\.$/],
    // … oder sie hat schon nachgesehen. Auf die Änderungsliste verweist die Meldung nur, wenn dort noch etwas steht.
    [new ApiError('network'), { outcomeOpen: false }, /Die Karte hat nachgesehen und zeigt jetzt den Stand aus Redmine; es ist nichts mehr zu speichern\.$/],
    [new ApiError('network'), { outcomeOpen: false, pending: [OPEN] }, /Die Karte zeigt jetzt den Stand aus Redmine; was noch nicht gespeichert ist, steht in der Änderungsliste\.$/],
    // Ein Fehler, den niemand vorhergesehen hat, verspricht nichts.
    [new Error('unerwartet'), {}, /beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist\.$/],
  ];
  for (const [error, options, text] of cases) {
    const { saving, note, list } = setup({ summary: { status: 'failed', error }, ...options });
    await saving.save();
    const shown = note('save');
    assert.match(shown.text, text, `${error.kind ?? error.message}`);
    assert.deepEqual({ ...shown, text: '' }, staying('', 'error'));
    assert.equal(list.open, false);
  }
});

test('Ist nach dem Speichern nachgesehen, verschwindet der Hinweis, dass sich nicht nachsehen ließ – sonst bleibt er', async () => {
  for (const outcomeOpen of [false, true]) {
    const { saving, notes } = setup({ summary: { status: 'saved', saved: 1 }, outcomeOpen });
    notes.set('draft-doubt', { text: 'ließ sich gerade nicht nachsehen', kind: 'info', closable: true, stays: true, actions: [] });
    await saving.save();
    assert.equal(notes.has('draft-doubt'), outcomeOpen);
  }
});

test('Brachte das Nachsehen ein Ticket ungefragt in die Karte, holt das Speichern es ins Bild – wenn es gezeichnet ist', async () => {
  const drawn = setup({ summary: { status: 'settled' }, look: { shown: 'i9', noted: true }, drawn: ['i9'] });
  await drawn.saving.save();
  assert.deepEqual(drawn.seen.revealed, ['i9']);
  // Nicht gezeichnet (zugeklappt, außerhalb des gezeigten Asts): nichts zu holen.
  const hidden = setup({ summary: { status: 'settled' }, look: { shown: 'i9', noted: true }, drawn: ['i1'] });
  await hidden.saving.save();
  assert.deepEqual(hidden.seen.revealed, []);
  // Nichts hereingebracht: Der Ausschnitt bleibt, wo er ist.
  const none = setup({ summary: { status: 'saved', saved: 1 }, drawn: ['i9'] });
  await none.saving.save();
  assert.deepEqual(none.seen.revealed, []);
});

// --- Die Änderungsliste ---

test('Ein Eintrag der Änderungsliste zeigt seinen Knoten; liegt er außerhalb des gezeigten Asts, zeigt die Karte wieder alles', () => {
  // Der Knoten liegt außerhalb des Asts, auf den die Karte gerade beschränkt ist: Die Beschränkung fällt.
  const outside = setup({ focusKey: 'i1', branch: ['i1', 'i2'], drawn: ['i7'] });
  outside.saving.showChange('i7');
  assert.deepEqual(outside.seen.focus, [null]);
  assert.deepEqual(outside.seen.shown, ['i7']);
  assert.equal(outside.seen.viewport.length, 1); // und er rückt ins Bild

  // Er liegt im gezeigten Ast: Der Ast bleibt.
  const inside = setup({ focusKey: 'i1', branch: ['i1', 'i2'], drawn: ['i2'] });
  inside.saving.showChange('i2');
  assert.deepEqual(inside.seen.focus, []);
  assert.deepEqual(inside.seen.shown, ['i2']);

  // Die Karte zeigt ohnehin alles: nichts aufzuheben.
  const whole = setup({ focusKey: null, drawn: ['i7'] });
  whole.saving.showChange('i7');
  assert.deepEqual(whole.seen.focus, []);
  assert.deepEqual(whole.seen.shown, ['i7']);
});

test('Die Schaltfläche „Änderungen“ öffnet und schließt die Liste; ihr × schließt sie und gibt der Karte die Tastatur zurück', () => {
  const { saving, list, seen } = setup();
  saving.togglePending();
  assert.equal(list.open, true);
  assert.deepEqual(list.rendered, []);
  assert.equal(seen.toolbar, 1);
  saving.togglePending();
  assert.equal(list.open, false);
  saving.togglePending();
  saving.closePending();
  assert.equal(list.open, false);
  assert.equal(seen.mapFocus, 1);
});

// --- Der Entwurf im Browser ---

test('Ungespeichertes liegt im Browser und wird nach dem Neuladen angeboten; ist alles gespeichert, ist der Entwurf weg', () => {
  const first = setup({ dirty: true });
  first.saving.keepDraft();
  assert.equal(first.storage.size, 1);
  // Neu geladen: dieselbe Person, derselbe Browser.
  const reloaded = setup({ storage: first.storage });
  reloaded.saving.offerDraft();
  assert.match(reloaded.note('draft').text, /^Es gibt ungespeicherte Änderungen vom .+\. Wiederherstellen\?/);

  // Inzwischen ist gespeichert: Es bleibt nichts liegen, und nach dem Neuladen wird nichts angeboten.
  first.controller.dirty = false;
  first.saving.keepDraft();
  assert.equal(first.storage.size, 0);
  const later = setup({ storage: first.storage });
  later.saving.offerDraft();
  assert.equal(later.note('draft'), undefined);
  assert.equal(later.seen.held, null); // und nichts ist gesperrt
});

test('Das Angebot des Entwurfs: eine Auskunft mit „Wiederherstellen“ und „Verwerfen“, ohne × – bis zur Entscheidung ist das Bearbeiten gesperrt', () => {
  const first = setup({ dirty: true });
  first.saving.keepDraft();
  const { saving, note, seen } = setup({ storage: first.storage });
  saving.offerDraft();
  const offer = note('draft');
  assert.match(offer.text, /^Es gibt ungespeicherte Änderungen vom \d{2}\.\d{2}\.\d{2}, \d{2}:\d{2}\. Wiederherstellen\? Bis du entschieden hast, ist das Bearbeiten gesperrt\.$/);
  assert.deepEqual({ ...offer, text: '' }, { text: '', kind: 'info', closable: false, stays: true, buttons: ['Wiederherstellen', 'Verwerfen'] });
  assert.equal(seen.held, 'rules.draft_pending');
});

test('Trägt der Entwurf einen offenen Ausgang, sagt das Angebot es dazu', () => {
  const first = setup({ dirty: true });
  first.controller.draft = () => DRAFT_IN_DOUBT;
  first.saving.keepDraft();
  const { saving, note } = setup({ storage: first.storage });
  saving.offerDraft();
  assert.match(note('draft').text, /Beim letzten Speichern ging die Antwort verloren – es ist offen, was davon in Redmine angekommen ist/);
});

test('„Verwerfen“: Der Entwurf ist weg, das Angebot auch, und die Karte lässt sich wieder bearbeiten', () => {
  const first = setup({ dirty: true });
  first.saving.keepDraft();
  const { saving, note, press, seen, storage } = setup({ storage: first.storage });
  saving.offerDraft();
  press('draft', 'discard-draft');
  assert.equal(note('draft'), undefined);
  assert.equal(storage.size, 0);
  assert.equal(seen.held, null);
  assert.deepEqual(seen.restored, []);
});

// Legt einen Entwurf ab, lädt neu und drückt „Wiederherstellen“.
async function restore(options, draft = DRAFT) {
  const first = setup({ dirty: true });
  first.controller.draft = () => draft;
  first.saving.keepDraft();
  const after = setup({ ...options, storage: first.storage });
  after.saving.offerDraft();
  await after.press('draft', 'restore');
  return after;
}

test('„Wiederherstellen“: Die Karte bekommt den Entwurf zurück, das Angebot verschwindet; bleibt etwas ungespeichert, bleibt auch der Entwurf liegen', async () => {
  const { note, notes, seen, storage, list } = await restore({ dirty: true });
  assert.equal(seen.restored.length, 1);
  assert.deepEqual(seen.restored[0].overlay.edits, DRAFT.overlay.edits);
  assert.equal(note('draft'), undefined);
  assert.deepEqual([...notes.keys()], []); // nachgesehen ist, nichts weiter zu sagen
  assert.equal(storage.size, 1);
  assert.equal(list.open, false);
});

test('„Wiederherstellen“, und die Änderungsliste hat danach etwas zu entscheiden: Sie geht auf', async () => {
  const { list } = await restore({ dirty: true, pending: [HELD] });
  assert.equal(list.open, true);
});

test('„Wiederherstellen“, aber alles steht schon so in Redmine: Der Entwurf wird weggeräumt, und eine Auskunft sagt es', async () => {
  const cases = [
    [{}, 'Vom Entwurf gilt nichts mehr – alles steht schon so in Redmine.'],
    [{ noted: true }, /^Vom Entwurf ist nichts wiederherzustellen – aber nicht alles steht in Redmine so, wie der Entwurf es wollte/],
    [{ unsure: true }, /^Vom Entwurf ist nichts wiederherzustellen – ob alles in Redmine so steht, .* ließ sich aber nicht für jedes Ticket klären/],
  ];
  for (const [look, text] of cases) {
    const { note, storage } = await restore({ dirty: false, look });
    const shown = note('draft-stale');
    if (typeof text === 'string') assert.equal(shown.text, text);
    else assert.match(shown.text, text);
    assert.deepEqual({ ...shown, text: '' }, passing(''));
    assert.equal(storage.size, 0);
  }
});

test('„Wiederherstellen“, aber nachsehen ließ sich nicht: Ein Hinweis mit × bleibt stehen – und nennt die abgelaufene Anmeldung, wenn es daran lag', async () => {
  const offline = await restore({ dirty: true, lookUp: false, lookError: new ApiError('network') }, DRAFT_IN_DOUBT);
  const plain = offline.note('draft-doubt');
  assert.match(plain.text, /ließ sich gerade nicht nachsehen\. Die Karte gilt so lange als ungespeichert; „Speichern“ sieht zuerst nach\.$/);
  assert.doesNotMatch(plain.text, /angemeldet/);
  assert.deepEqual({ ...plain, text: '' }, staying('', 'info'));

  const loggedOut = await restore({ dirty: true, lookUp: false, lookError: new ApiError('auth') }, DRAFT_IN_DOUBT);
  const auth = loggedOut.note('draft-doubt');
  assert.match(auth.text, /ließ sich nicht nachsehen: Du bist nicht mehr angemeldet\./);
  assert.match(auth.text, /melde dich in einem zweiten Tab an/);
  assert.deepEqual({ ...auth, text: '' }, staying('', 'info'));

  // Gelang das Nachsehen, steht kein solcher Hinweis da.
  const fine = await restore({ dirty: true, lookUp: true }, DRAFT_IN_DOUBT);
  assert.equal(fine.note('draft-doubt'), undefined);
});

test('„Wiederherstellen“ holt ins Bild, was dabei ungefragt in die Karte kam', async () => {
  const { seen } = await restore({ dirty: true, look: { shown: 'i9' }, drawn: ['i9'] });
  assert.deepEqual(seen.revealed, ['i9']);
});

test('Ein Entwurf, der nur Plätze, Farben oder Rahmen enthält, wird angeboten; ein leerer nicht', () => {
  const overlay = (extra) => ({ ...DRAFT, overlay: { ...DRAFT.overlay, edits: {}, ...extra } });
  for (const extra of [{ layout: { i7: { parent: 'p1', pos: [10, 20] } } }, { decor: { i7: { color: null } } }]) {
    const before = setup({ dirty: true });
    before.controller.draft = () => overlay(extra);
    before.saving.keepDraft();
    const { saving: later, note: shown } = setup({ storage: before.storage });
    later.offerDraft();
    assert.ok(shown('draft'), `nicht angeboten: ${JSON.stringify(extra)}`);
  }
  const first = setup({ dirty: true });
  first.controller.draft = () => overlay({});
  first.saving.keepDraft();
  const { saving, note, seen } = setup({ storage: first.storage });
  saving.offerDraft();
  assert.equal(note('draft'), undefined);
  assert.equal(seen.held, null);
});

// --- Nachgetragen: Fälle, die oben fehlten ---

test('Ein Entwurf, der nur einen Rahmen enthält – einen neuen oder einen, der weg soll –, wird angeboten', () => {
  const frame = { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i7'] };
  for (const frames of [{ x1: frame }, { f3: null }]) {
    const first = setup({ dirty: true });
    first.controller.draft = () => ({ ...DRAFT, overlay: { ...DRAFT.overlay, edits: {}, frames, frameSeq: 1 } });
    first.saving.keepDraft();
    const { saving, note, seen } = setup({ storage: first.storage });
    saving.offerDraft();
    assert.deepEqual(note('draft')?.buttons, ['Wiederherstellen', 'Verwerfen'], `nicht angeboten: ${JSON.stringify(frames)}`);
    assert.equal(seen.held, 'rules.draft_pending');
  }
});

test('Nahm ein neuer Stand einem Umzug das Ziel, sagt ein Hinweis das: eine Auskunft mit ×, die stehen bleibt – und nichts, wenn nichts verloren ging', () => {
  const { saving, note, notes } = setup();
  // Den Stand, an dem der Verlust auffiel, bringt die Meldung mit: Beim Laden ist er noch nicht der der Karte.
  const from = {
    tree: { nodes: new Map([['i9', { key: 'i9', kind: 'issue', id: 9, parent: 'p1', data: { subject: 'Angebot' } }]]) },
    payload: { issues: [{ id: 9, subject: 'Angebot' }], projects: [{ id: 1, name: 'Haupt' }] },
  };
  saving.showLost({ moves: [], created: [] }, from);
  assert.deepEqual([...notes.keys()], []);
  saving.showLost({ moves: ['i9'], created: [] }, from);
  assert.deepEqual(note('lost'), staying('Der Umzug von #9 „Angebot“ entfällt: Das Ziel steht nicht mehr in der Karte.', 'info'));
});

test('Ging nur die Anordnung hinaus und kam nicht an, steht da die Fehlermeldung des Speicherns – nicht der Satz, der zu gespeicherten Tickets gehört', async () => {
  const cases = [
    [new ApiError('auth'), {}, 'Speichern nicht möglich – du bist nicht mehr angemeldet. Deine Änderungen bleiben hier erhalten; melde dich in einem zweiten Tab an und speichere dann hier erneut.'],
    [new ApiError('network'), { outcomeOpen: true }, 'Speichern fehlgeschlagen – die Verbindung zum Server ist abgebrochen. Deine Änderungen bleiben hier erhalten; beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist.'],
  ];
  for (const [error, options, text] of cases) {
    const { saving, note, list } = setup({ summary: { status: 'failed', layout: 'failed', saved: 0, failed: 0, gone: 0, error }, ...options });
    await saving.save();
    assert.deepEqual(note('save'), staying(text, 'error'));
    assert.equal(list.open, false);
  }
});

test('Nach der Entscheidung über den Entwurf gehört die Tastatur wieder der Karte – beim Wiederherstellen, sobald der Entwurf in der Karte ist, nicht erst, wenn danach nachgesehen ist', async () => {
  const restored = await restore({ dirty: true });
  assert.equal(restored.seen.mapFocus, 1);

  // Das Nachsehen danach kann dauern: Darauf wartet die Karte nicht.
  const first = setup({ dirty: true });
  first.saving.keepDraft();
  const slow = setup({ dirty: true, storage: first.storage });
  slow.controller.lookUp = () => new Promise(() => {}); // der Server antwortet nicht
  slow.saving.offerDraft();
  slow.press('draft', 'restore');
  for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => { setImmediate(resolve); }); // der Entwurf ist in der Karte
  assert.equal(slow.seen.restored.length, 1);
  assert.equal(slow.seen.mapFocus, 1);

  const discarded = setup({ storage: first.storage });
  discarded.saving.offerDraft();
  discarded.press('draft', 'discard-draft');
  assert.equal(discarded.seen.mapFocus, 1);
});
