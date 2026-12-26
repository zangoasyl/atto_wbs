// Kennung und Nachfrage (Vertrag K3) an den Rändern: was über die Leitung geht (api.js) und was im Entwurf liegt (state/draft.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, newSaveId, postJson, settleSave } from '../src/api.js';
import { loadDraft, saveDraft } from '../src/state/draft.js';
import { stillKnown } from '../src/state/outcome.js';
import { browserStorage } from './ledger.js';

const answer = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const kindOf = async (status, body) => {
  const error = await postJson('/apply', {}, answer(status, body), 'tok').catch((reason) => reason);
  assert.ok(error instanceof ApiError);
  return [error.kind, error.definite];
};

test('Eine Kennung ist jedes Mal neu und passt zum Vertrag', () => {
  const made = Array.from({ length: 200 }, newSaveId);
  assert.equal(new Set(made).size, 200);
  for (const id of made) assert.match(id, /^[A-Za-z0-9-]{16,64}$/);
});

test('409 auf ein Speichern: „superseded“ heißt sicher nicht gespeichert, „duplicate“ lässt den Ausgang offen – ebenso ein 409 ohne bekannten Grund', async () => {
  assert.deepEqual(await kindOf(409, { error: 'x', reason: 'superseded' }), ['superseded', true]);
  assert.deepEqual(await kindOf(409, { error: 'x', reason: 'duplicate' }), ['duplicate', false]);
  // Im Lauf aufgegeben: Ein Teil kann gespeichert sein. Ebenso offen bleibt jeder Grund, den die Karte nicht kennt.
  assert.deepEqual(await kindOf(409, { error: 'x', reason: 'given_up' }), ['server', false]);
  assert.deepEqual(await kindOf(409, { error: 'x', reason: 'etwas' }), ['server', false]);
  assert.deepEqual(await kindOf(409, null), ['server', false]);
  assert.deepEqual(await kindOf(404, { error: 'weg' }), ['gone', true]);
  assert.deepEqual(await kindOf(422, { error: 'falsch', reason: 'superseded' }), ['invalid', true]);
});

test('Die Nachfrage schickt nur die Kennung, mit dem Token der Sitzung', async () => {
  const calls = [];
  const reply = await settleSave('/settle', { save: 'abc' }, 'tok', async (url, options) => {
    calls.push([url, options.method, options.headers['X-CSRF-Token'], options.body]);
    return new Response('{"state":"busy"}', { headers: { 'Content-Type': 'application/json' } });
  });
  assert.deepEqual([reply, calls], [{ state: 'busy' }, [['/settle', 'POST', 'tok', '{"save":"abc"}']]]);
});

test('14 Tage nach dem Senden gilt „nie begonnen“ noch, danach nicht mehr – und nie, wenn eine der beiden Zeiten fehlt', () => {
  assert.equal(stillKnown('2026-12-01T10:00:00Z', '2026-12-15T10:00:00Z'), true);
  assert.equal(stillKnown('2026-12-01T10:00:00Z', '2026-12-15T10:00:01Z'), false);
  assert.equal(stillKnown('2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z'), true);
  for (const [then, now] of [[undefined, '2026-12-15T10:00:00Z'], ['2026-12-01T10:00:00Z', undefined], ['gestern', '2026-12-15T10:00:00Z'], ['2026-12-01T10:00:00Z', null]]) {
    assert.equal(stillKnown(then, now), false);
  }
});

const DRAFT = { overlay: { edits: {}, created: {}, deleted: [], seq: 0 } };
const kept = (inDoubt) => {
  const storage = browserStorage();
  saveDraft(storage, 'x', { ...DRAFT, inDoubt: { created: {}, known: [10], ...inDoubt } });
  return loadDraft(storage, 'x').inDoubt;
};

test('Der Entwurf trägt die Kennung, die Serverzeit, die Löschaufträge und die Betreffe; Unbrauchbares fällt weg, der Rest bleibt', () => {
  const whole = { save: 'abcdef0123456789', now: '2026-12-23T08:00:00Z', erased: { i5: [6, 7] }, names: { i5: 'T5' } };
  assert.deepEqual(kept(whole), { created: {}, known: [10], ...whole });
  assert.deepEqual(kept({ ...whole, save: 'zu kurz', now: 'gestern', names: { i5: 5 } }), { created: {}, known: [10], erased: { i5: [6, 7] } });
  // Ohne lesbare Löschaufträge ließe sich eine Antwort nicht zuordnen: Dann wird am Stand gemessen.
  assert.deepEqual(kept({ save: whole.save, erased: { i5: 'alles' } }), { created: {}, known: [10] });
  assert.deepEqual(kept({}), { created: {}, known: [10] });
  // Was dasselbe Speichern vorher schon erreicht hatte: nur Zahlen, die etwas sagen.
  const before = { saved: 50, failed: 0, gone: 1, layout: 'saved', layoutRejected: 2 };
  assert.deepEqual(kept({ before }).before, { saved: 50, gone: 1, layout: 'saved', layoutRejected: 2 });
  assert.deepEqual(kept({ before: { saved: '50', gone: -1, layout: 'egal', fremd: 3 } }), { created: {}, known: [10] });
  assert.deepEqual(kept({ before: 'viel' }), { created: {}, known: [10] });
});

test('Das Ablegen sagt, ob der Entwurf jetzt im Browser liegt', () => {
  const storage = browserStorage();
  assert.equal(saveDraft(storage, 'x', DRAFT), true);
  storage.full = true;
  assert.equal(saveDraft(storage, 'x', DRAFT), false);
  assert.equal(loadDraft(storage, 'x'), null); // der vorige ist weg: Er wüsste nichts von dem, was seither hinausging
  assert.equal(saveDraft(undefined, 'x', DRAFT), false);
});

test('Ist nur für beide Entwürfe zugleich kein Platz, macht der vorige dem neuen Platz', () => {
  const items = new Map();
  const small = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      if (items.has(key)) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key) => { items.delete(key); },
  };
  saveDraft(small, 'x', { ...DRAFT, stamp: 1 });
  assert.equal(saveDraft(small, 'x', { ...DRAFT, stamp: 2 }), true);
  assert.equal(loadDraft(small, 'x').stamp, 2);
});
