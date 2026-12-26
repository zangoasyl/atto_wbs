import test from 'node:test';
import assert from 'node:assert/strict';
import { createDetails } from '../src/state/details.js';

// Nachgestellter Server: merkt sich die Anfragen und antwortet für jede Nummer.
function server({ missing = [], fail = false } = {}) {
  const calls = [];
  const load = async ({ ids, fresh, history }) => {
    calls.push({ ids: [...ids], fresh: fresh.map((pair) => [...pair]), history });
    if (fail) throw new Error('Netz weg');
    const issues = {};
    for (const id of ids) {
      if (missing.includes(id)) continue;
      issues[id] = { updated_on: `stand-${id}`, editable: true, description: `Text ${id}`, ...(history ? { journals: [{ id: 1 }] } : {}) };
    }
    return {
      issues,
      new: Object.fromEntries(fresh.map(([project, tracker]) => [`${project}:${tracker}`, { editable: true, updated_on: null }])),
      users: { 7: { name: 'Zoe' } },
      versions: { 2: { name: '1.0', project_id: 1, status: 'open' } },
    };
  };
  return { calls, load };
}

const wanted = (...ids) => ids.map((id) => ({ id, stamp: `karte-${id}` }));

test('Lädt fehlende Details in einer Anfrage und hält sie bereit', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  assert.equal(details.peek(1, 'karte-1'), null);
  await details.ensure({ issues: wanted(1, 2, 3) });
  assert.deepEqual(calls, [{ ids: [1, 2, 3], fresh: [], history: false }]);
  assert.equal(details.peek(2, 'karte-2').description, 'Text 2');
});

test('Was schon da ist, wird nicht noch einmal geladen', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1, 2) });
  await details.ensure({ issues: wanted(2, 3) });
  assert.deepEqual(calls.map((call) => call.ids), [[1, 2], [3]]);
  await details.ensure({ issues: wanted(1, 2, 3) });
  assert.equal(calls.length, 2);
});

test('Ohne Bedarf geht keine Anfrage raus', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({});
  await details.ensure({ issues: [], fresh: [] });
  assert.equal(calls.length, 0);
});

test('Hat die Karte einen neueren Stand des Tickets, gelten die alten Details nicht mehr', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1) });
  assert.equal(details.peek(1, 'nach-dem-speichern'), null);
  await details.ensure({ issues: [{ id: 1, stamp: 'nach-dem-speichern' }] });
  assert.equal(calls.length, 2);
  assert.ok(details.peek(1, 'nach-dem-speichern'));
  assert.equal(details.peek(1, 'karte-1'), null);
});

test('Der Verlauf wird nur auf Wunsch geladen und bleibt dann da', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1) });
  assert.equal(details.peek(1, 'karte-1').journals, undefined);
  assert.equal(details.hasHistory(1, 'karte-1'), false);
  await details.ensure({ issues: wanted(1), history: true });
  assert.deepEqual(calls.map((call) => call.history), [false, true]);
  assert.equal(details.hasHistory(1, 'karte-1'), true);
  await details.ensure({ issues: wanted(1) });
  await details.ensure({ issues: wanted(1), history: true });
  assert.equal(calls.length, 2);
  assert.ok(details.peek(1, 'karte-1').journals);
});

test('Mehr als 100 Tickets gehen in mehreren Anfragen', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  const ids = Array.from({ length: 230 }, (_, i) => i + 1);
  await details.ensure({ issues: wanted(...ids) });
  assert.deepEqual(calls.map((call) => call.ids.length), [100, 100, 30]);
  assert.ok(details.peek(230, 'karte-230'));
});

test('Auskunft für neue Tickets je Projekt und Tracker, einmal geladen', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  assert.equal(details.peekFresh(1, 2), null);
  await details.ensure({ fresh: [[1, 2], [1, 2], [3, 1]] });
  assert.deepEqual(calls, [{ ids: [], fresh: [[1, 2], [3, 1]], history: false }]);
  assert.equal(details.peekFresh(1, 2).editable, true);
  await details.ensure({ fresh: [[1, 2]] });
  assert.equal(calls.length, 1);
});

test('Liefert der Server ein Ticket nicht, gilt es als nicht verfügbar und wird nicht dauernd neu gefragt', async () => {
  const { calls, load } = server({ missing: [2] });
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1, 2) });
  assert.equal(details.peek(2, 'karte-2'), null);
  assert.equal(details.unavailable(2, 'karte-2'), true);
  assert.equal(details.unavailable(1, 'karte-1'), false);
  assert.equal(details.unavailable(3, 'karte-3'), false); // noch gar nicht gefragt
  await details.ensure({ issues: wanted(2) });
  assert.equal(calls.length, 1);
});

test('Liefert der Server eine Auskunft für neue Tickets nicht, wird auch die nicht dauernd neu gefragt', async () => {
  const calls = [];
  const details = createDetails({ load: async (request) => { calls.push(request); return { issues: {}, new: {}, users: {}, versions: {} }; } });
  await details.ensure({ fresh: [[9, 9]] });
  await details.ensure({ fresh: [[9, 9]] });
  assert.equal(calls.length, 1);
  assert.equal(details.peekFresh(9, 9), null);
});

test('Zwei gleichzeitige Wünsche nach demselben Ticket ergeben eine Anfrage', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await Promise.all([details.ensure({ issues: wanted(1, 2) }), details.ensure({ issues: wanted(2, 3) })]);
  assert.deepEqual(calls.map((call) => call.ids), [[1, 2], [3]]);
  assert.ok(details.peek(2, 'karte-2'));
});

test('Scheitert das Laden, schlägt der Wunsch fehl, und der nächste versucht es wieder', async () => {
  const broken = server({ fail: true });
  let load = broken.load;
  const details = createDetails({ load: (request) => load(request) });
  await assert.rejects(details.ensure({ issues: wanted(1) }), /Netz weg/);
  assert.equal(details.peek(1, 'karte-1'), null);
  assert.equal(details.unavailable(1, 'karte-1'), false);
  const working = server();
  load = working.load;
  await details.ensure({ issues: wanted(1) });
  assert.ok(details.peek(1, 'karte-1'));
});

test('Meldet neue Namen von Personen und Versionen', async () => {
  const { load } = server();
  const details = createDetails({ load });
  const seen = [];
  details.onChange((lookups) => seen.push(lookups));
  await details.ensure({ issues: wanted(1) });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].users, { 7: { name: 'Zoe' } });
  assert.deepEqual(seen[0].versions, { 2: { name: '1.0', project_id: 1, status: 'open' } });
  await details.ensure({ issues: wanted(1) });
  assert.equal(seen.length, 1); // nichts geladen, nichts zu melden
});

test('Ein Abmelden vom Melden wirkt', async () => {
  const { load } = server();
  const details = createDetails({ load });
  let count = 0;
  const off = details.onChange(() => { count += 1; });
  off();
  await details.ensure({ issues: wanted(1) });
  assert.equal(count, 0);
});

test('Nach einem Kommentar: neuer Stand und neuer Verlaufseintrag, ohne neu zu laden', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1), history: true });
  details.touch(1, 'nach-kommentar', (detail) => ({ ...detail, journals: [{ id: 2 }, ...detail.journals] }));
  assert.deepEqual(details.peek(1, 'nach-kommentar').journals.map((j) => j.id), [2, 1]);
  assert.equal(details.hasHistory(1, 'nach-kommentar'), true);
  await details.ensure({ issues: [{ id: 1, stamp: 'nach-kommentar' }], history: true });
  assert.equal(calls.length, 1);
});

test('Ein Stand für ein Ticket ohne geladene Details tut nichts', () => {
  const details = createDetails({ load: async () => ({}) });
  details.touch(5, 'egal', (detail) => detail);
  assert.equal(details.peek(5, 'egal'), null);
});

test('Vergessen leert alles oder einzelne Tickets', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  await details.ensure({ issues: wanted(1, 2), fresh: [[1, 1]] });
  details.forget([1]);
  assert.equal(details.peek(1, 'karte-1'), null);
  assert.ok(details.peek(2, 'karte-2'));
  details.forget();
  assert.equal(details.peek(2, 'karte-2'), null);
  assert.equal(details.peekFresh(1, 1), null);
  await details.ensure({ issues: wanted(2) });
  assert.equal(calls.length, 2);
});

test('Eine Antwort, die nach dem Vergessen eintrifft, wird nicht mehr eingetragen', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const details = createDetails({
    load: async ({ ids }) => {
      await gate;
      return { issues: Object.fromEntries(ids.map((id) => [id, { updated_on: 'x' }])), new: {}, users: {}, versions: {} };
    },
  });
  const pending = details.ensure({ issues: wanted(1) });
  details.forget();
  release();
  await pending;
  assert.equal(details.peek(1, 'karte-1'), null);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Mehr als 20 Paare aus Projekt und Tracker gehen in mehreren Anfragen', async () => {
  const { calls, load } = server();
  const details = createDetails({ load });
  const pairs = Array.from({ length: 45 }, (_, index) => [index + 1, 1]);
  await details.ensure({ issues: wanted(1, 2), fresh: pairs });
  assert.deepEqual(calls.map((call) => [call.ids.length, call.fresh.length]), [[2, 20], [0, 20], [0, 5]]);
  assert.deepEqual(calls.flatMap((call) => call.fresh), pairs);
  assert.ok(details.peekFresh(45, 1));
  await details.ensure({ fresh: pairs });
  assert.equal(calls.length, 3); // alles ist da
});
