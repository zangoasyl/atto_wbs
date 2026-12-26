import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, getJson } from '../src/api.js';

const reply = (status, body, type = 'application/json') => async () =>
  new Response(body, { status, headers: { 'Content-Type': type } });

async function kindOf(fetchImpl) {
  try {
    await getJson('/x', fetchImpl);
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error.kind;
  }
  return 'kein Fehler';
}

test('liefert das JSON der Antwort', async () => {
  assert.deepEqual(await getJson('/x', reply(200, '{"root":"p1"}')), { root: 'p1' });
});

test('fragt mit Sitzungs-Cookie und als XHR an', async () => {
  let seen;
  await getJson('/daten', async (url, init) => { seen = { url, init }; return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); });
  assert.equal(seen.url, '/daten');
  assert.equal(seen.init.credentials, 'same-origin');
  assert.equal(seen.init.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.equal(seen.init.headers.Accept, 'application/json');
});

test('401 → auth', async () => assert.equal(await kindOf(reply(401, '')), 'auth'));
test('403 → forbidden', async () => assert.equal(await kindOf(reply(403, '')), 'forbidden'));
test('500 → server', async () => assert.equal(await kindOf(reply(500, 'kaputt', 'text/html')), 'server'));
test('404 → server', async () => assert.equal(await kindOf(reply(404, '')), 'server'));
test('Anmeldeseite statt JSON → auth', async () => assert.equal(await kindOf(reply(200, '<html>Login</html>', 'text/html')), 'auth'));
test('kaputtes JSON → server', async () => assert.equal(await kindOf(reply(200, '{oops')), 'server'));
test('Netzwerkfehler → network', async () => {
  assert.equal(await kindOf(async () => { throw new TypeError('fetch failed'); }), 'network');
});

// --- postJson ---
import { postJson } from '../src/api.js';

const postKind = async (fetchImpl) => {
  try {
    await postJson('/x', {}, fetchImpl, 'tok');
  } catch (error) {
    assert.ok(error instanceof ApiError);
    return error;
  }
  return null;
};

test('postJson schickt den Körper als JSON mit CSRF-Token', async () => {
  let seen;
  const result = await postJson('/apply', { changes: [1] }, async (url, init) => {
    seen = { url, init };
    return new Response('{"results":[]}', { headers: { 'Content-Type': 'application/json' } });
  }, 'geheim');
  assert.deepEqual(result, { results: [] });
  assert.equal(seen.url, '/apply');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.credentials, 'same-origin');
  assert.equal(seen.init.headers['X-CSRF-Token'], 'geheim');
  assert.equal(seen.init.headers['Content-Type'], 'application/json');
  assert.equal(seen.init.headers.Accept, 'application/json');
  assert.equal(seen.init.body, '{"changes":[1]}');
});

test('postJson: 422 ist eine ungültige Anfrage und trägt die Meldung des Servers', async () => {
  const error = await postKind(reply(422, '{"error":"Zu viele Änderungen"}'));
  assert.equal(error.kind, 'invalid');
  assert.equal(error.message, 'Zu viele Änderungen');
  assert.equal((await postKind(reply(422, 'kein json', 'text/html'))).kind, 'invalid');
});

test('postJson: Anmeldung, Recht, Server, Netz', async () => {
  assert.equal((await postKind(reply(401, ''))).kind, 'auth');
  assert.equal((await postKind(reply(403, ''))).kind, 'forbidden');
  assert.equal((await postKind(reply(500, 'kaputt', 'text/html'))).kind, 'server');
  assert.equal((await postKind(reply(504, ''))).kind, 'server');
  assert.equal((await postKind(async () => { throw new TypeError('offline'); })).kind, 'network');
  assert.equal((await postKind(reply(200, '<html>Anmelden</html>', 'text/html'))).kind, 'auth');
  assert.equal((await postKind(reply(200, '{kaputt', 'application/json'))).kind, 'server');
});

test('ApiError.definite: nur bei sicherer Ablehnung ist nichts gespeichert', async () => {
  assert.equal((await postKind(reply(422, '{}'))).definite, true);
  assert.equal((await postKind(reply(401, ''))).definite, true);
  assert.equal((await postKind(reply(403, ''))).definite, true);
  assert.equal((await postKind(reply(500, ''))).definite, false);
  assert.equal((await postKind(async () => { throw new TypeError('offline'); })).definite, false);
});

import { fetchToken } from '../src/api.js';

test('fetchToken liefert das Token der Sitzung', async () => {
  assert.equal(await fetchToken('/t', reply(200, '{"token":"abc123"}')), 'abc123');
});

test('fetchToken: ohne Anmeldung auth, ohne brauchbares Token server', async () => {
  const kind = async (fetchImpl) => fetchToken('/t', fetchImpl).then(() => null, (error) => error.kind);
  assert.equal(await kind(reply(401, '')), 'auth');
  assert.equal(await kind(reply(200, '{}')), 'server');
  assert.equal(await kind(reply(200, '{"token":""}')), 'server');
  assert.equal(await kind(reply(200, '{"token":7}')), 'server');
});

test('ApiError: offline heißt sicher nichts gespeichert', () => {
  assert.equal(new ApiError('offline').definite, true);
});

// --- Details und Kommentar (Etappe 4) ---

test('getDetails: Nummern, neue Tickets und Verlauf in der Adresse', async () => {
  const { getDetails } = await import('../src/api.js');
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url); return new Response('{"issues":{}}', { headers: { 'Content-Type': 'application/json' } }); };
  assert.deepEqual(await getDetails('/p/atto_wbs/details', { ids: [12, 13], fresh: [[1, 2], [3, 4]], history: true }, fetchImpl), { issues: {} });
  await getDetails('/p/atto_wbs/details', { ids: [5] }, fetchImpl);
  await getDetails('/p/atto_wbs/details?x=1', { ids: [], fresh: [[1, 2]] }, fetchImpl);
  assert.deepEqual(seen, [
    '/p/atto_wbs/details?ids=12%2C13&new=1%3A2%2C3%3A4&history=1',
    '/p/atto_wbs/details?ids=5',
    '/p/atto_wbs/details?x=1&new=1%3A2',
  ]);
});

test('postComment: schickt Nummer und Text mit dem Token', async () => {
  const { postComment } = await import('../src/api.js');
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return new Response('{"issue":{"id":5}}', { headers: { 'Content-Type': 'application/json' } }); };
  assert.deepEqual(await postComment('/p/atto_wbs/comment', { id: 5, notes: 'Hallo' }, 'tok', fetchImpl), { issue: { id: 5 } });
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers['X-CSRF-Token'], 'tok');
  assert.deepEqual(JSON.parse(seen.init.body), { id: 5, notes: 'Hallo' });
});

test('postComment: die Meldung des Servers kommt mit – bei 422, 403 und 404', async () => {
  const { postComment } = await import('../src/api.js');
  const failing = (status) => async () => new Response('{"error":"Grund vom Server"}', { status, headers: { 'Content-Type': 'application/json' } });
  for (const [status, kind] of [[422, 'invalid'], [403, 'forbidden'], [404, 'gone']]) {
    await assert.rejects(postComment('/c', { id: 5, notes: 'x' }, 'tok', failing(status)),
      (error) => error instanceof ApiError && error.kind === kind && error.message === 'Grund vom Server' && error.definite, String(status));
  }
  await assert.rejects(postComment('/c', { id: 5, notes: 'x' }, 'tok', async () => new Response('<html>', { status: 403 })),
    (error) => error.kind === 'forbidden' && error.message === 'HTTP 403');
});

test('getQuery: Eine Abfrage, die es nicht mehr gibt (404), ist „gone“ – nicht „Server nicht erreichbar“', async () => {
  const { getQuery, ApiError: LoadedApiError } = await import('../src/api.js');
  await assert.rejects(getQuery('/p/atto_wbs/query', 7, reply(404, { error: 'weg' })), (error) => error instanceof LoadedApiError && error.kind === 'gone');
  await assert.rejects(getQuery('/p/atto_wbs/query', 7, reply(500, {})), (error) => error instanceof LoadedApiError && error.kind === 'server');
  await assert.rejects(getQuery('/p/atto_wbs/query', 7, reply(422, { error: 'kaputt' })), (error) => error instanceof LoadedApiError && error.kind === 'invalid');
});

test('getData: Zum Nachsehen fragt die Karte mit settle=1 – sonst ohne', async () => {
  const { getData } = await import('../src/api.js');
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return new Response('{"issues":[]}', { headers: { 'Content-Type': 'application/json' } }); };
  assert.deepEqual(await getData('/p/atto_wbs/data', undefined, fetchImpl), { issues: [] });
  await getData('/p/atto_wbs/data', { settle: true }, fetchImpl);
  await getData('/p/atto_wbs/data?x=1', { settle: true }, fetchImpl);
  assert.deepEqual(asked, ['/p/atto_wbs/data', '/p/atto_wbs/data?settle=1', '/p/atto_wbs/data?x=1&settle=1']);
  // Arbeitet Redmine noch, kommt das so beim Aufrufer an – und ein älterer Server liefert einfach den Stand.
  const busy = async () => new Response('{"busy":true}', { headers: { 'Content-Type': 'application/json' } });
  assert.deepEqual(await getData('/p/atto_wbs/data', { settle: true }, busy), { busy: true });
});

test('ApiError: „busy“ ist keine sichere Absage – der Ausgang bleibt offen', () => {
  assert.equal(new ApiError('busy').definite, false);
});

