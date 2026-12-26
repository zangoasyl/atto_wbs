// Fragen an den Server haben eine Zeitgrenze (within in api.js): Hängt er, scheitert die Frage, statt die Karte festzuhalten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchToken, getData, within } from '../src/api.js';

const json = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body });
// Ein Server, der nicht antwortet; bricht der Browser ab, scheitert die Anfrage.
const hanging = (url, { signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); });

test('Antwortet der Server nicht, gibt die Frage nach der Zeitgrenze auf – der Ausgang gilt als offen, wie bei einer abgerissenen Verbindung', async () => {
  await assert.rejects(getData('/daten', { settle: true }, within(5, hanging)), (error) => error.kind === 'network' && !error.definite);
});

test('Kommt die Antwort rechtzeitig, bleibt alles wie ohne Zeitgrenze', async () => {
  let given;
  const token = await fetchToken('/token', within(60, async (url, options) => { given = [url, options]; return json({ token: 'abc' }); }));
  assert.equal(token, 'abc');
  assert.deepEqual([given[0], given[1].credentials, given[1].signal.aborted], ['/token', 'same-origin', false]);
});

test('Bleibt mitten in der Antwort alles stehen, gilt die Grenze auch', async () => {
  const stuck = (url, { signal }) => Promise.resolve({ ...json(), json: () => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); }) });
  await assert.rejects(fetchToken('/token', within(5, stuck)), (error) => !error.definite);
});

test('Kennt der Browser AbortController nicht, geht die Frage ohne Grenze hinaus', async () => {
  const kept = globalThis.AbortController;
  globalThis.AbortController = undefined;
  try {
    assert.equal(await fetchToken('/token', within(5, async (url, options) => json({ token: String(options.signal) }))), 'undefined');
  } finally {
    globalThis.AbortController = kept;
  }
});
