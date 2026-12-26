// Wem ein Entwurf gehört (state/draftbox.js): Zwei Tabs an einem Speicher, in der ungünstigsten Reihenfolge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftBox } from '../src/state/draftbox.js';
import { browserStorage } from './ledger.js';

const DRAFT = { overlay: { edits: { i30: { subject: 'Neu' } }, created: {}, deleted: [], held: {}, seq: 0 }, bases: {}, stamp: 1 };
const named = (subject, stamp) => ({ ...DRAFT, overlay: { ...DRAFT.overlay, edits: { i30: { subject } } }, stamp });
// Ein Tab. storage: was er vom Speicher sieht; between(): läuft, während er auf die anderen wartet
const tabOn = (storage, between = () => {}) => {
  const tab = { told: 0 };
  tab.box = createDraftBox({ store: () => storage, viewId: 'x', pause: async () => { await between(); }, onTaken: () => { tab.told += 1; } });
  return tab;
};
const claims = (storage) => storage.keys().filter((key) => key.endsWith('!'));

test('Der Besitzer schreibt genau zwischen dem Lesen und dem Räumen des neuen Tabs: Er findet den Anspruch noch und sendet nicht', async () => {
  const storage = browserStorage();
  let intrude = null;
  const seen = { ...storage, key: storage.key, setItem: (key, value) => {
    intrude?.();
    storage.setItem(key, value);
  } };
  Object.defineProperty(seen, 'length', { get: () => storage.length });
  const owner = tabOn(seen);
  assert.equal(owner.box.keep(named('Alt', 1)), 'kept');
  const other = tabOn(storage);
  const [{ id }] = other.box.others();
  // Der Besitzer hat eben nachgesehen – noch beansprucht ihn niemand –, da ist der andere schon fertig.
  let taken = null;
  const finished = new Promise((resolve) => { setImmediate(resolve); });
  const claiming = other.box.claim(id).then((draft) => { taken = draft; });
  await claiming;
  await finished;
  assert.equal(taken.overlay.edits.i30.subject, 'Alt');
  const slot = `attoWbsDraft:x#${id}`;
  storage.setItem(slot, JSON.stringify(named('Alt', 1))); // so sieht es der Besitzer im Augenblick des Nachsehens …
  const claim = storage.getItem(`${slot}!`);
  storage.removeItem(`${slot}!`);
  intrude = () => {
    intrude = null;
    storage.setItem(`${slot}!`, claim); // … und so ist es wirklich
  };
  assert.equal(owner.box.keep(named('Mit der nächsten Portion', 2)), 'taken');
  assert.equal(owner.told, 1);
});

test('Ein Anspruch bleibt nach dem Übernehmen stehen; nach einem Tag räumt ihn der nächste weg', async () => {
  const storage = browserStorage();
  tabOn(storage).box.keep(DRAFT);
  const second = tabOn(storage);
  await second.box.claim(second.box.others()[0].id);
  const [key] = claims(storage);
  assert.equal(claims(storage).length, 1);
  const third = tabOn(storage);
  await third.box.claim(third.box.others()[0].id);
  assert.equal(claims(storage).length, 2);
  storage.setItem(key, `${Date.now() - 25 * 60 * 60 * 1000} alt`);
  storage.setItem('attoWbsDraft:x#kaputt!', 'unlesbar');
  third.box.others();
  assert.equal(claims(storage).length, 1);
  assert.equal(claims(storage).includes(key), false);
});

test('Nimmt der Speicher nichts mehr an, lässt sich ein Entwurf trotzdem übernehmen: Der frühere Platz ist danach leer', async () => {
  const storage = browserStorage();
  const owner = tabOn(storage);
  owner.box.keep(DRAFT);
  const other = tabOn(storage);
  const [{ id }] = other.box.others();
  storage.full = true;
  assert.deepEqual((await other.box.claim(id)).overlay.edits, DRAFT.overlay.edits);
  assert.equal(owner.box.check(), true);
  assert.equal(other.box.keep(DRAFT), 'failed');
});

test('Wer nichts mehr offen hat, räumt nur den eigenen Platz, nie den des neuen Besitzers', async () => {
  const storage = browserStorage();
  const [owner, uninvolved, taker] = [tabOn(storage), tabOn(storage), tabOn(storage)];
  owner.box.keep(DRAFT);
  uninvolved.box.drop();
  assert.equal(taker.box.others().length, 1);
  await taker.box.claim(taker.box.others()[0].id);
  owner.box.drop();
  assert.equal(uninvolved.box.others().length, 1);
  taker.box.drop();
  assert.equal(uninvolved.box.others().length, 0);
});

test('Gesperrter Speicher: Nichts scheitert laut', async () => {
  const box = createDraftBox({ store: () => { throw new Error('gesperrt'); }, viewId: 'x', pause: async () => {} });
  assert.deepEqual([box.check(), box.living()], [false, null]);
});

test('Verwerfen, während ein anderer Tab den Entwurf gerade übernimmt, stört ihn nicht', async () => {
  const storage = browserStorage();
  const [owner, late] = [tabOn(storage), tabOn(storage)];
  owner.box.keep(DRAFT);
  const [{ id }] = late.box.others();
  const taker = tabOn(storage, () => { void late.box.discard(id); }); // in dem Augenblick, den er wartet
  assert.deepEqual((await taker.box.claim(id))?.overlay.edits, DRAFT.overlay.edits);
  assert.equal(owner.box.check(), true);
});

test('Ist nur für einen der beiden Plätze Raum, liegt der Entwurf nach dem Übernehmen trotzdem da', async () => {
  const items = new Map();
  const room = 700;
  const small = {
    get length() { return items.size; },
    key: (at) => [...items.keys()][at] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      const used = [...items].reduce((sum, [name, text]) => sum + (name === key ? 0 : name.length + text.length), 0);
      if (used + key.length + value.length > room) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key) => { items.delete(key); },
  };
  const big = named('x'.repeat(200), 1);
  assert.equal(tabOn(small).box.keep(big), 'kept');
  const taker = tabOn(small);
  const [{ id }] = taker.box.others();
  assert.ok(await taker.box.claim(id));
  const later = tabOn(small);
  assert.deepEqual(later.box.others().map(({ draft }) => draft.overlay.edits), [big.overlay.edits]);
  assert.equal(taker.box.keep(named('kurz', 2)), 'kept');
  assert.equal(later.box.others().length, 1);
});

test('Hat der frühere Besitzer nach dem Übernehmen noch einmal abgelegt, gilt das nicht als Entwurf – auch wenn er danach abstürzt', async () => {
  const storage = browserStorage();
  const owner = tabOn(storage);
  owner.box.keep(DRAFT);
  const taker = tabOn(storage);
  const [{ id }] = taker.box.others();
  await taker.box.claim(id);
  storage.setItem(`attoWbsDraft:x#${id}`, JSON.stringify(named('zu spät', 3))); // er steckte und sah den Anspruch noch nicht
  const next = tabOn(storage);
  assert.deepEqual(next.box.others().map(({ draft }) => draft.overlay.edits.i30.subject), ['Neu']);
  assert.equal(storage.getItem(`attoWbsDraft:x#${id}`), null);
});

test('Kommt der übernehmende Tab erst nach langer Zeit wieder dran, meldet er sich neu an, statt auf den alten Anspruch zu bauen', async () => {
  const storage = browserStorage();
  const owner = tabOn(storage);
  owner.box.keep(DRAFT);
  const real = Date.now;
  let slept = false;
  const seen = [];
  const taker = tabOn(storage, () => {
    seen.push(claims(storage).map((key) => storage.getItem(key))[0]);
    if (slept) return;
    slept = true;
    Date.now = () => real() + 60_000; // eingefroren, gleich nach dem Klick
  });
  try {
    const [{ id }] = taker.box.others();
    assert.ok(await taker.box.claim(id));
  } finally {
    Date.now = real;
  }
  assert.ok(new Set(seen).size > 1, String(seen));
});
