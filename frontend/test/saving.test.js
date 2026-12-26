// Speichern (app/saving.js): Gelingt es, ist der Server wieder erreichbar. Was Seitenleiste und Legende vorher
// nicht laden konnten, wird dann vergessen und neu versucht – und nur dann. Dazu die Rückfrage beim Verlassen
// der Seite (app/drafts.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

// drafts.js meldet beim Erzeugen Listener am Fenster an.
const listeners = {};
globalThis.window = { addEventListener: (type, listener) => { listeners[type] = listener; } };
const { createSaving } = await import('../src/app/saving.js');
const { createDrafts } = await import('../src/app/drafts.js');
const { saveDraft } = await import('../src/state/draft.js');

// failed: was als „nicht zu laden“ vermerkt ist. → calls: was das Speichern der Reihe nach gerufen hat;
// texts: was es gemeldet hat (ohne Wörterbuch stehen dort die Schlüssel der Texte)
function setup({ failed = {}, summary = { status: 'saved', saved: 1 }, dirty = {}, outcomeOpen = false } = {}) {
  const calls = [];
  const texts = [];
  const noted = { details: false, values: false, ...failed };
  const forget = (which) => () => {
    calls.push(`forget:${which}`);
    const had = noted[which];
    noted[which] = false;
    return had;
  };
  const controller = {
    busy: false,
    dirty: Boolean(dirty.controller),
    outcomeOpen,
    lastLook: {},
    can: { save: () => ({ ok: true }) },
    save: async () => summary,
    pending: () => [],
  };
  const state = { controller, editor: dirty.editor ? { dirty: true, commit() {} } : null, lastLayout: null, focusKey: null };
  const sidebar = { flush: () => calls.push('flush'), dirty: Boolean(dirty.sidebar) };
  createDrafts({ state, sidebar, notice: {}, viewId: 'u:p', safeStorage: () => undefined, focusMap() {}, openPending() {}, revealShown() {} });
  const saving = createSaving({
    state,
    sidebar,
    pending: { open: false, setOpen() {}, render() {} },
    scene: {},
    viewport: {},
    notice: { show: (name, text) => { calls.push(`notice:${name}`); texts.push(text); }, hide() {} },
    locale: undefined,
    focusMap: () => calls.push('focus'),
    covered: () => ({}),
    revealNode() {},
    showNode() {},
    withinBranch: () => true,
    setFocus() {},
    refreshToolbar() {},
    refreshSidebar: () => calls.push('sidebar'),
    forgetDetailFailure: forget('details'),
    forgetValueFailure: forget('values'),
  });
  return { saving, calls, noted, texts };
}

for (const failed of [{ details: true }, { values: true }, { details: true, values: true }]) {
  test(`Nach gelungenem Speichern ist vergessen, was nicht zu laden war, und die Seitenleiste versucht es neu (${Object.keys(failed).join(' und ')})`, async () => {
    const { saving, calls, noted } = setup({ failed });
    await saving.save();
    assert.deepEqual(noted, { details: false, values: false });
    // beide Vermerke sind gelöscht, bevor die Seitenleiste neu zeichnet – auch wenn schon der erste einen hatte
    assert.deepEqual(calls, ['flush', 'forget:details', 'forget:values', 'sidebar', 'notice:save', 'focus']);
  });
}

test('War nichts vermerkt, zeichnet das Speichern die Seitenleiste nicht eigens neu', async () => {
  const { saving, calls } = setup();
  await saving.save();
  assert.deepEqual(calls, ['flush', 'forget:details', 'forget:values', 'notice:save', 'focus']);
});

test('Scheitert das Speichern, bleibt vermerkt, was nicht zu laden war', async () => {
  const { saving, calls, noted } = setup({ failed: { details: true, values: true }, summary: { status: 'failed', error: new Error('offline') } });
  await saving.save();
  assert.deepEqual(noted, { details: true, values: true });
  assert.deepEqual(calls, ['flush', 'notice:save', 'focus']);
});

test('Beim Verlassen der Seite fragt der Browser nach, wenn etwas ungespeichert oder halb getippt ist – sonst nicht', () => {
  const asked = (dirty) => {
    setup({ dirty }); // der zuletzt angemeldete Listener gehört zu dieser Karte
    const event = { prevented: false, preventDefault() { this.prevented = true; } };
    listeners.beforeunload(event);
    return event.prevented;
  };
  assert.equal(asked({}), false);
  assert.equal(asked({ controller: true }), true);
  assert.equal(asked({ editor: true }), true);
  assert.equal(asked({ sidebar: true }), true);
});

test('Jede endgültige Absage beim Speichern hat ihren Text in beiden Sprachen', async () => {
  const { ApiError } = await import('../src/api.js');
  const { readFileSync } = await import('node:fs');
  const kinds = ['auth', 'forbidden', 'invalid', 'server', 'network', 'offline', 'gone'].filter((kind) => new ApiError(kind).definite);
  assert.ok(kinds.includes('gone') && kinds.includes('auth'), 'die Liste folgt api.js');
  for (const language of ['de', 'en']) {
    const texts = readFileSync(new URL(`../../config/locales/${language}.yml`, import.meta.url), 'utf8');
    // saveErrorText bildet den Schlüssel aus der Art der Absage – ohne Text stünde der Schlüssel selbst im Hinweis.
    for (const kind of kinds) assert.match(texts, new RegExp(`^\\s+save_error_${kind}: \\S`, 'm'), `save_error_${kind} fehlt in ${language}.yml`);
  }
});

test('Tickets gespeichert, die Antwort auf die Anordnung fehlt: Solange offen ist, was ankam, behauptet die Meldung nicht, die Anordnung sei nicht gespeichert', async () => {
  const { ApiError } = await import('../src/api.js');
  const { readFileSync } = await import('node:fs');
  const summary = { status: 'failed', layout: 'failed', saved: 1, failed: 0, gone: 0, error: new ApiError('network') };
  // Auch das Nachsehen scheiterte: Der Ausgang ist offen, das nächste Speichern sieht zuerst nach.
  const open = setup({ summary, outcomeOpen: true });
  await open.saving.save();
  assert.deepEqual(open.texts, ['saved_one save_layout_unsettled']);
  // Nachgesehen: Ein Teil kann angekommen sein – was fehlt, steht weiter zum Speichern da. „Nicht gespeichert“ wäre zu viel gesagt.
  const looked = setup({ summary });
  await looked.saving.save();
  assert.deepEqual(looked.texts, ['saved_one save_layout_settled']);
  // Hat der Server sicher abgelehnt (hier: nicht mehr angemeldet), ist nichts gespeichert – das sagt die Meldung.
  const refused = setup({ summary: { ...summary, error: new ApiError('auth') } });
  await refused.saving.save();
  assert.deepEqual(refused.texts, ['saved_one save_layout_failed']);
  for (const language of ['de', 'en']) {
    const texts = readFileSync(new URL(`../../config/locales/${language}.yml`, import.meta.url), 'utf8');
    for (const key of ['save_layout_unsettled', 'save_layout_settled']) assert.match(texts, new RegExp(`^\\s+${key}: \\S`, 'm'), `${key} fehlt in ${language}.yml`);
  }
});

// --- Nachsehen, während Redmine noch am letzten Speichern arbeitet ---

// Ein Speichern mit diesem Ergebnis (und diesem Zustand der Steuerung) → der Text des Hinweises (hier: sein Schlüssel).
async function noticeAfterSave(summary, controllerState = {}) {
  const shown = [];
  const controller = {
    busy: false, dirty: true, outcomeOpen: false, lookError: null, lastLook: {},
    can: { save: () => ({ ok: true }) }, save: async () => summary, pending: () => [], ...controllerState,
  };
  const saving = createSaving({
    state: { controller, editor: null, lastLayout: null, focusKey: null },
    sidebar: { flush() {}, dirty: false }, pending: { open: false, setOpen() {}, render() {} }, scene: {}, viewport: {},
    notice: { show: (name, text) => shown.push([name, text]), hide() {} },
    locale: undefined, focusMap() {}, covered: () => ({}), revealNode() {}, showNode() {},
    withinBranch: () => true, setFocus() {}, refreshToolbar() {}, refreshSidebar() {}, forgetDetailFailure: () => false, forgetValueFailure: () => false,
  });
  await saving.save();
  return shown;
}

test('Arbeitet Redmine beim Nachsehen noch am letzten Speichern, sagt der Hinweis genau das – nicht „Verbindung abgebrochen“', async () => {
  const { ApiError } = await import('../src/api.js');
  // „Speichern“ wollte zuerst nachsehen.
  assert.deepEqual(await noticeAfterSave({ status: 'failed', error: new ApiError('busy') }, { outcomeOpen: true }), [['save', 'save_error_busy']]);
  // Die Antwort ging eben verloren, und das Nachsehen gleich danach traf Redmine noch bei der Arbeit.
  assert.deepEqual(
    await noticeAfterSave({ status: 'failed', error: new ApiError('network') }, { outcomeOpen: true, lookError: new ApiError('busy') }),
    [['save', 'save_error_unsettled_busy']],
  );
  // Sonst bleibt es bei den bisherigen Texten.
  assert.deepEqual(await noticeAfterSave({ status: 'failed', error: new ApiError('network') }, { outcomeOpen: true }), [['save', 'save_error_unsettled']]);
  // Nachgesehen ist, und in der Änderungsliste steht noch etwas – nur dann verweist die Meldung darauf.
  assert.deepEqual(await noticeAfterSave({ status: 'failed', error: new ApiError('network') }, { pending: () => [{ kind: 'update' }] }), [['save', 'save_error_settled']]);
  assert.deepEqual(await noticeAfterSave({ status: 'failed', error: new ApiError('network') }), [['save', 'save_error_settled_none']]);
});

// Das Angebot eines Entwurfs mit offenem Ausgang; restore(): was die Steuerung beim Zurückholen antwortet.
function offeredDraft(restore, lookError = null) {
  const data = new Map();
  const storage = { get length() { return data.size; }, key: (at) => [...data.keys()][at], getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) };
  saveDraft(storage, 'u:p#x', {
    overlay: { edits: {}, created: {}, deleted: [], held: {}, seq: 1 }, stamp: 1,
    inDoubt: { created: { n1: { parent: 'i10', subject: 'Neu', tracker_id: 1 } }, known: [10], edits: {}, was: {}, deleted: [] },
  });
  const shown = new Map();
  const calls = [];
  const controller = {
    busy: false, dirty: false, outcomeOpen: false, lookError, lastLook: {}, pending: () => [],
    hold: (reason) => calls.push(`hold:${reason}`), release: () => calls.push('release'),
    restoreDraftSettled: async (stored) => { calls.push('restore'); return restore(stored, controller); },
    lookUp: async () => true,
  };
  globalThis.window.setTimeout = (done) => { setImmediate(done); }; // der Augenblick, den ein Tab auf die anderen wartet
  createDrafts({
    state: { controller, editor: null }, sidebar: { flush() {}, dirty: false },
    notice: { show: (name, text, kind, options) => shown.set(name, { text, actions: options?.actions ?? [] }), hide: (name) => shown.delete(name) },
    locale: undefined, viewId: 'u:p', safeStorage: () => storage, focusMap() {}, openPending() {}, revealShown() {},
  }).offerDraft();
  const click = () => shown.get('draft').actions.find((action) => action.name === 'restore').onClick();
  return { shown, calls, click, controller, stored: () => [...data.keys()].filter((key) => !key.endsWith('!')).length }; // mit „!“: wer einen Entwurf übernahm
}

test('Entwurf mit offenem Ausgang wiederherstellen, während Redmine noch arbeitet: Das Angebot bleibt stehen und sagt, dass es gleich noch einmal geht', async () => {
  const { ApiError } = await import('../src/api.js');
  let answer = null;
  const offer = offeredDraft((stored, controller) => {
    controller.lookError = answer === null ? new ApiError('busy') : null;
    return answer;
  });
  assert.equal(offer.shown.get('draft').text, 'draft_offer_in_doubt');
  await offer.click();
  assert.equal(offer.shown.get('draft').text, 'draft_restore_busy'); // das Angebot steht noch da und nennt den Grund
  assert.equal(offer.stored(), 1); // und der Entwurf liegt noch im Browser
  assert.deepEqual(offer.calls, ['hold:rules.draft_pending', 'restore']);

  // Redmine ist fertig: Der zweite Versuch gelingt, das Angebot verschwindet.
  answer = false;
  await offer.click();
  assert.equal(offer.shown.has('draft'), false);
  assert.equal(offer.shown.get('draft-stale').text, 'draft_stale');
  assert.equal(offer.stored(), 0);
});

test('Entwurf mit offenem Ausgang wiederherstellen, und es lässt sich nicht nachsehen: Das Angebot bleibt und nennt den Grund', async () => {
  const { ApiError } = await import('../src/api.js');
  for (const [kind, text] of [['network', 'draft_restore_failed'], ['auth', 'draft_restore_auth'], ['server', 'draft_restore_failed']]) {
    const offer = offeredDraft((stored, controller) => { controller.lookError = new ApiError(kind); return null; });
    await offer.click();
    assert.equal(offer.shown.get('draft').text, text);
  }
});

test('Die Texte zum Nachsehen und zu mehreren Tabs stehen in beiden Sprachen', async () => {
  const { readFileSync } = await import('node:fs');
  for (const language of ['de', 'en']) {
    const texts = readFileSync(new URL(`../../config/locales/${language}.yml`, import.meta.url), 'utf8');
    for (const key of ['save_asking', 'save_waiting', 'save_error_busy', 'save_error_stopped', 'save_error_unsettled_busy', 'draft_restore_busy', 'draft_restore_failed', 'draft_restore_auth', 'draft_restore_stopped', 'draft_answered_partly', 'draft_taken', 'draft_drop_here', 'draft_keep_here', 'draft_elsewhere', 'draft_gone', 'save_settled_void', 'lost_hidden_one', 'lost_hidden_many']) {
      assert.match(texts, new RegExp(`^\\s+${key}: \\S`, 'm'), `${key} fehlt in ${language}.yml`);
    }
  }
});

