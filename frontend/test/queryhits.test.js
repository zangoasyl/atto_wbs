// Treffer einer gespeicherten Abfrage: wann sie geladen werden und welche Antwort noch zählt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueryHits } from '../src/state/queryhits.js';
import { ApiError } from '../src/api.js';

// Nachgestellter Server: jede Anfrage bleibt offen, bis der Test sie beantwortet.
function setup() {
  const calls = [];
  const changes = [];
  const hits = createQueryHits({
    load: (query) => new Promise((resolve, reject) => { calls.push({ query, resolve, reject }); }),
    onChange: (what) => changes.push(what),
  });
  return { hits, calls, changes };
}
const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test('Gewählte Abfrage: lädt einmal je Ticketliste; die erste Antwort meldet sich als erste', async () => {
  const { hits, calls, changes } = setup();
  const issues = [];
  hits.ensure(issues);
  assert.equal(calls.length, 0); // nichts gewählt
  hits.choose(7);
  hits.ensure(issues);
  hits.ensure(issues);
  assert.equal(calls.length, 1);
  assert.equal(hits.state, 'loading');
  assert.equal(hits.ids, null);
  calls[0].resolve({ ids: [1, 2] });
  await settle();
  assert.deepEqual([...hits.ids], [1, 2]);
  assert.equal(hits.state, 'idle');
  assert.deepEqual(changes, [{ first: true }]);

  // Neue Ticketliste: noch einmal fragen; die alten Treffer gelten, bis die Antwort da ist.
  hits.ensure([]);
  assert.equal(calls.length, 2);
  assert.equal(hits.state, 'idle');
  assert.deepEqual([...hits.ids], [1, 2]);
  calls[1].resolve({ ids: [3] });
  await settle();
  assert.deepEqual([...hits.ids], [3]);
  assert.deepEqual(changes, [{ first: true }, { first: false }]);
});

test('Wird die Abfrage abgewählt, während ihr Abruf läuft, zählt die späte Antwort nicht mehr', async () => {
  const { hits, calls, changes } = setup();
  hits.choose(7);
  hits.ensure([]);
  hits.choose(null);
  assert.equal(hits.state, 'idle');
  calls[0].resolve({ ids: [1, 2] });
  await settle();
  assert.equal(hits.ids, null);
  assert.deepEqual(changes, []);

  // Auch ein später Fehler ändert nichts mehr.
  hits.choose(8);
  hits.ensure([]);
  hits.choose(null);
  calls[1].reject(new ApiError('gone', 'weg'));
  await settle();
  assert.equal(hits.state, 'idle');
  assert.deepEqual(changes, []);
});

test('Eine andere Abfrage überholt die laufende; dieselbe noch einmal zu wählen ändert nichts', async () => {
  const { hits, calls } = setup();
  const issues = [];
  hits.choose(7);
  hits.ensure(issues);
  hits.choose(7);
  hits.ensure(issues);
  assert.equal(calls.length, 1);
  hits.choose(8);
  hits.ensure(issues);
  assert.deepEqual(calls.map((call) => call.query), [7, 8]);
  calls[0].resolve({ ids: [1] });
  await settle();
  assert.equal(hits.ids, null);
  calls[1].resolve({ ids: [2] });
  await settle();
  assert.deepEqual([...hits.ids], [2]);
});

test('Fehler: „gibt es nicht mehr“ und „nicht erreichbar“; neu auswerten fragt wieder', async () => {
  const { hits, calls, changes } = setup();
  const issues = [];
  hits.choose(7);
  hits.ensure(issues);
  calls[0].reject(new ApiError('gone', 'weg'));
  await settle();
  assert.equal(hits.state, 'gone');
  assert.equal(hits.ids, null);
  hits.ensure(issues);
  assert.equal(calls.length, 1); // dieselbe Liste: nicht dauernd neu fragen
  hits.refresh();
  hits.ensure(issues);
  assert.equal(calls.length, 2);
  calls[1].reject(new Error('Netz weg'));
  await settle();
  assert.equal(hits.state, 'failed');
  assert.deepEqual(changes, [{ first: false }, { first: false }]);
});
