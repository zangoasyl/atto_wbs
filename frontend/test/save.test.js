// Speichern: der Ablauf im Controller gegen einen nachgebauten Server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { saveDraft, loadDraft } from '../src/state/draft.js';
import { I, standard, treeOf } from './fixtures.js';
import { emptyOverlay, moveNode } from '../src/model/overlay.js';

// Nachgebauter Server: wendet Änderungen auf seinen Datenstand an.
function fakeServer(payload, { verdicts = {} } = {}) {
  const server = {
    data: structuredClone(payload), calls: [], tokens: [], layouts: [], loads: 0, nextId: 101,
    failWith: null, failLoad: null, applyThenFail: null, failLayout: null, layoutVerdict: null, layoutRejects: {},
    asks: [],      // womit geladen wurde: { settle: true } beim Nachsehen, sonst null
    working: null, // Redmine arbeitet noch an einem Speichern: der Stand, den ein Laden ohne settle bis dahin zeigt
  };
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const apply = (changes) => {
    const ids = {};
    return changes.map((change) => {
      const key = change.op === 'create' ? change.key : `i${change.id}`;
      if (verdicts[key]) return { key, ...verdicts[key] };
      if (change.op === 'create') {
        const parentId = typeof change.attrs.parent_id === 'string' ? ids[change.attrs.parent_id] : change.attrs.parent_id;
        if (parentId === undefined) return { key, status: 'skipped', reason: 'parent_failed' };
        const id = server.nextId++;
        ids[key] = id;
        if (parentId && !find(parentId)) return { key, status: 'rejected', errors: ['Oberticket ist ungültig'] };
        const project = parentId ? find(parentId).project_id : change.attrs.project_id;
        server.data.issues.push(I(id, { ...change.attrs, parent_id: parentId ?? null, project_id: project }));
        return { key, status: 'created', id };
      }
      const issue = find(change.id);
      if (!issue) return { key, status: 'gone' };
      if (change.op === 'delete') {
        const doomed = new Set([change.id, ...change.base.descendants]);
        server.data.issues = server.data.issues.filter((item) => !doomed.has(item.id));
        return { key, status: 'deleted' };
      }
      // Wie der echte Server: Ein Umzug unter ein neues Ticket derselben Anfrage nennt dessen Schlüssel.
      const attrs = { ...change.attrs };
      if (typeof attrs.parent_id === 'string') attrs.parent_id = ids[attrs.parent_id] ?? -1;
      if (attrs.parent_id && !find(attrs.parent_id)) return { key, status: 'rejected', errors: ['Oberticket ist ungültig'] };
      Object.assign(issue, attrs, { updated_on: '2026-12-21T11:00:00Z' });
      return { key, status: 'updated' };
    });
  };
  server.io = {
    async apply(body, token) {
      server.calls.push(structuredClone(body.changes));
      server.tokens.push(token);
      if (server.failWith) throw server.failWith;
      const results = apply(body.changes);
      if (server.applyThenFail) throw server.applyThenFail; // gespeichert, aber die Antwort kommt nicht an
      if (!body.layout) return { results, data: structuredClone(server.data) };

      server.layouts.push(structuredClone(body.layout.nodes));
      if (server.failLayout) throw server.failLayout;
      let layout = server.layoutVerdict;
      if (!layout) {
        const stored = server.data.layout.nodes;
        for (const [key, entry] of Object.entries(body.layout.nodes)) {
          if (server.layoutRejects[key]) continue;
          if (entry === null) {
            delete stored[key];
            continue;
          }
          // wie der echte Server: je Feld zusammenführen, solange der Elternknoten derselbe ist
          const base = stored[key]?.parent === entry.parent ? stored[key] : { pos: null, side: null, rank: null };
          const merged = { ...base, ...entry };
          if (merged.pos == null && merged.side == null && merged.rank == null) delete stored[key];
          else stored[key] = merged;
        }
        // abgelehnt wird nur, was in dieser Anfrage steht
        const rejected = Object.fromEntries(Object.entries(server.layoutRejects).filter(([key]) => key in body.layout.nodes));
        layout = { status: 'saved', saved: Object.keys(body.layout.nodes).length, rejected };
      }
      return { results, layout, data: structuredClone(server.data) };
    },
    async load(options) {
      server.loads += 1;
      server.asks.push(options ?? null);
      if (server.failLoad) throw server.failLoad;
      // Arbeitet Redmine noch an einem Speichern derselben Person, bekommt das Nachsehen keinen Stand.
      if (server.working && options?.settle) return { busy: true };
      return structuredClone(server.working ?? server.data);
    },
  };
  return server;
}

// Zwischen zwei Nachfragen wartet die Karte (state/outcome.js); hier vergeht dabei keine Zeit.
const atOnce = async () => {};

function setup(options = {}) {
  const payload = standard();
  const server = fakeServer(payload, options);
  const changes = [];
  const controller = createController({ payload, io: server.io, chunkSize: options.chunkSize, onChange: (reason) => changes.push(reason), pause: atOnce });
  return { controller, server, changes };
}

// Was onLost meldet: alle Listen, leer bis auf die genannten.
const LOST = (extra = {}) => ({ moves: [], created: [], reasons: {}, deleted: [], stuck: [], dropped: [], hidden: [], appeared: [], vanished: [], unknown: [], ...extra });

const add = (controller, parent, subject) => {
  controller.beginCreate(parent);
  return controller.commitCreate(subject);
};

test('ohne Änderungen geht nichts an den Server', async () => {
  const { controller, server } = setup();
  assert.deepEqual(await controller.save(), { status: 'nothing', saved: 0, failed: 0, gone: 0 });
  assert.equal(server.calls.length, 0);
});

test('Speichern übernimmt den neuen Stand und leert Auflage und Verlauf', async () => {
  const { controller, server } = setup();
  const key = add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Umbenannt');
  controller.remove('i20');
  controller.select(key);

  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 3, failed: 0, gone: 0 });
  assert.equal(server.calls.length, 1);
  assert.deepEqual(server.calls[0].map((change) => change.op), ['create', 'update', 'delete']);
  assert.equal(controller.dirty, false);
  assert.equal(controller.can.undo().ok, false);
  assert.equal(controller.tree.nodes.get('i101').data.subject, 'Neu');
  assert.equal(controller.tree.nodes.get('i30').data.subject, 'Umbenannt');
  assert.equal(controller.tree.nodes.has('i20'), false);
  assert.equal(controller.selection, 'i101'); // die Auswahl wandert zur Ticketnummer
  assert.deepEqual(controller.pending(), []);
});

test('zugeklappte neue Tickets bleiben nach dem Speichern zugeklappt', async () => {
  const { controller } = setup();
  const key = add(controller, 'i10', 'Neu');
  add(controller, key, 'Darunter');
  controller.toggle(key);
  await controller.save();
  assert.equal(controller.collapsed.has('i101'), true);
  assert.equal(controller.collapsed.has(key), false);
});

test('neue Tickets melden nach dem Speichern ihren Schlüsselwechsel (onRename), bevor neu gezeichnet wird', async () => {
  const payload = standard();
  const server = fakeServer(payload);
  const seen = [];
  const controller = createController({
    payload, io: server.io,
    onRename: (renamed) => seen.push({ renamed, known: controller.tree.nodes.has('i101') }),
    onChange: () => {},
  });
  const key = add(controller, 'i10', 'Neu');
  const below = add(controller, key, 'Darunter');
  controller.rename('i30', 'Umbenannt'); // kein neues Ticket: steht nicht in der Meldung
  await controller.save();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].renamed, { [key]: 'i101', [below]: 'i102' });
  assert.equal(seen[0].known, true); // der neue Stand gilt schon
});

test('ohne neue Tickets meldet das Speichern keinen Schlüsselwechsel', async () => {
  const payload = standard();
  const server = fakeServer(payload);
  const seen = [];
  const controller = createController({ payload, io: server.io, onRename: (renamed) => seen.push(renamed) });
  controller.rename('i30', 'Umbenannt');
  await controller.save();
  assert.deepEqual(seen, []);
});

test('große Stapel gehen in Portionen; spätere Portionen kennen die neuen Ticketnummern', async () => {
  const { controller, server } = setup({ chunkSize: 2 });
  const a = add(controller, 'i10', 'A');
  const b = add(controller, a, 'B');
  add(controller, b, 'C');
  controller.rename('i30', 'X');
  controller.rename('i21', 'Y');

  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 5, failed: 0, gone: 0 });
  assert.deepEqual(server.calls.map((call) => call.length), [2, 2, 1]);
  assert.equal(server.calls[0][1].attrs.parent_id, 'n1');
  assert.equal(server.calls[1][0].attrs.parent_id, 102); // C hängt unter dem inzwischen angelegten B
  assert.equal(controller.dirty, false);
});

test('Konflikt und Ablehnung bleiben stehen; der Rest ist gespeichert', async () => {
  const conflict = { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T10:30:00Z' } } };
  const { controller, server } = setup({ verdicts: { i10: conflict, i20: { status: 'rejected', errors: ['Gebuchte Zeit'] } } });
  controller.rename('i10', 'Meins');
  controller.rename('i30', 'Geht durch');
  controller.remove('i20');

  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 1, failed: 2, gone: 0 });
  assert.equal(server.calls.length, 1);
  assert.equal(controller.dirty, true);
  assert.equal(controller.tree.nodes.get('i10').held.status, 'conflict');
  assert.equal(controller.tree.nodes.get('i20').held.status, 'rejected');
  assert.deepEqual(controller.pending().map((change) => change.key), ['i10', 'i20']);
  assert.equal(controller.can.undo().ok, false); // der Verlauf beginnt neu
});

test('Abgelehntes wird im selben Speichern nicht noch einmal versucht', async () => {
  const { controller, server } = setup({ chunkSize: 1, verdicts: { i10: { status: 'rejected', errors: ['Nein'] } } });
  controller.rename('i10', 'A');
  controller.rename('i30', 'B');
  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(server.calls.length, 2);
});

test('„Meinen Wert durchsetzen“ schickt die Änderung mit dem fremden Wert als Grundlage', async () => {
  const conflict = { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } };
  const { controller, server } = setup({ verdicts: { i10: conflict } });
  controller.rename('i10', 'Meins');
  server.data.issues.find((issue) => issue.id === 10).subject = 'Fremd';
  await controller.save();
  assert.equal(controller.tree.nodes.get('i10').data.subject, 'Meins');

  // noch strittig: ein weiteres Speichern schickt nichts
  assert.equal((await controller.save()).status, 'nothing');
  controller.resolveMine('i10');
  assert.equal(controller.tree.nodes.get('i10').held, null);
  const again = fakeServer(server.data);
  server.io.apply = again.io.apply;
  assert.equal((await controller.save()).saved, 1);
  assert.deepEqual(again.calls[0][0].base, { subject: 'Fremd' });
});

test('„Fremden Stand behalten“ verwirft meine Änderung', async () => {
  const conflict = { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } };
  const { controller, server } = setup({ verdicts: { i10: conflict } });
  controller.rename('i10', 'Meins');
  server.data.issues.find((issue) => issue.id === 10).subject = 'Fremd';
  await controller.save();
  controller.resolveTheirs('i10');
  assert.equal(controller.dirty, false);
  assert.equal(controller.tree.nodes.get('i10').data.subject, 'Fremd');
});

test('sichere Ablehnung der Anfrage: alles bleibt, wie es war', async () => {
  const { controller, server } = setup();
  controller.rename('i10', 'A');
  add(controller, 'i10', 'Neu');
  server.failWith = new ApiError('invalid', 'Zu viele Änderungen');

  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'invalid');
  assert.equal(server.loads, 0);
  assert.equal(controller.busy, false);
  assert.equal(controller.pending().length, 2);
  assert.equal(controller.can.undo().ok, true); // der Verlauf bleibt

  server.failWith = null;
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
});

test('Verbindung reißt ab, nachdem gespeichert wurde: nichts wird doppelt angelegt', async () => {
  const { controller, server } = setup();
  add(controller, 'i10', 'Neu');
  controller.rename('i30', 'Umbenannt');
  server.applyThenFail = new ApiError('network', 'offline');

  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'network');
  assert.equal(server.loads, 1); // die Karte hat nachgesehen, was angekommen ist
  assert.equal(controller.dirty, false);
  assert.equal(controller.tree.nodes.get('i101').data.subject, 'Neu');

  server.applyThenFail = null;
  assert.equal((await controller.save()).status, 'nothing');
  assert.equal(server.data.issues.filter((issue) => issue.subject === 'Neu').length, 1);
});

test('Verbindung ganz weg: Änderungen bleiben; das nächste Speichern sieht zuerst nach', async () => {
  const { controller, server } = setup();
  add(controller, 'i10', 'Neu');
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');

  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.pending().length, 1);
  assert.equal(controller.busy, false);

  server.applyThenFail = null;
  server.failLoad = null;
  const summary = await controller.save();
  assert.equal(summary.status, 'settled'); // war schon angelegt – erkannt, nicht noch einmal gesendet
  assert.equal(server.calls.length, 1);
  assert.equal(server.data.issues.filter((issue) => issue.subject === 'Neu').length, 1);
  assert.equal(controller.dirty, false);
});

// Der Ausgang bleibt offen (auch das Nachsehen scheitert), und die Person arbeitet weiter.
async function leftOpen(prepare) {
  const { controller, server } = setup();
  const keys = prepare(controller);
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.unsettled, true);
  server.applyThenFail = null;
  server.failLoad = null;
  return { controller, server, keys };
}
const madeBy = (server) => server.data.issues.filter((issue) => issue.id > 100)
  .map((issue) => [issue.id, issue.subject, issue.parent_id]);

test('Offener Ausgang, dann weitergearbeitet: das angelegte Ticket entsteht nicht doppelt, die Weiterarbeit bleibt', async () => {
  const { controller, server, keys } = await leftOpen((ctrl) => [add(ctrl, 'i10', 'Neu')]);
  // Weiterarbeit am neuen Ticket: umbenennen und ein Kind darunter.
  assert.equal(controller.rename(keys[0], 'Neu, besser'), true);
  add(controller, keys[0], 'Kind');

  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.deepEqual(madeBy(server), [[101, 'Neu, besser', 10], [102, 'Kind', 101]]);
  // Beim zweiten Mal geht nur die Weiterarbeit hinaus: die Umbenennung von #101 und das Kind.
  assert.deepEqual(server.calls[1].map((change) => [change.op, change.op === 'create' ? change.attrs.subject : change.id]).sort(),
    [['create', 'Kind'], ['update', 101]]);
  assert.equal(controller.dirty, false);
  assert.equal(controller.tree.nodes.get('i101').data.subject, 'Neu, besser');
});

test('Offener Ausgang, weitergearbeitet, aber das Ticket kam nie an: Es geht mit dem neuen Betreff hinaus', async () => {
  const { controller, server } = setup();
  const key = add(controller, 'i10', 'Neu');
  server.failWith = new ApiError('network', 'offline'); // nichts kam an
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  controller.rename(key, 'Neu, besser');
  server.failWith = null;
  server.failLoad = null;

  assert.equal((await controller.save()).status, 'saved');
  assert.deepEqual(madeBy(server), [[101, 'Neu, besser', 10]]);
});

// --- Offener Ausgang übersteht das Neuladen: Der Entwurf im Browser weiß, was hinausging ---
// Die Seite lädt neu: ein neuer Controller auf dem Stand des Servers, der den Entwurf aus der Ablage zurückholt.
function reloaded(server, draft) {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...draft, stamp: 1 });
  const controller = createController({ payload: structuredClone(server.data), io: server.io, onChange() {} });
  return { controller, restored: controller.restoreDraft(loadDraft(storage, '7:alpha')) };
}

test('Offener Ausgang, Seite neu geladen, Entwurf wiederhergestellt: Was ankam, entsteht nicht doppelt', async () => {
  const { controller, server } = await leftOpen((ctrl) => [add(ctrl, 'i10', 'Neu'), add(ctrl, 'i10', 'Zweites')]);
  const again = reloaded(server, controller.draft());
  // Beides ist angekommen: Vom Entwurf gilt nichts mehr.
  assert.equal(again.restored, false);
  assert.equal(again.controller.dirty, false);
  assert.equal((await again.controller.save()).status, 'nothing');
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10], [102, 'Zweites', 10]]);
});

test('Offener Ausgang, weitergearbeitet, neu geladen, wiederhergestellt: Die Weiterarbeit wird zur Änderung am angekommenen Ticket', async () => {
  const { controller, server, keys } = await leftOpen((ctrl) => [add(ctrl, 'i10', 'Neu')]);
  controller.rename(keys[0], 'Neu, besser');
  add(controller, keys[0], 'Kind');
  const again = reloaded(server, controller.draft());
  assert.equal(again.restored, true);
  assert.equal(again.controller.tree.nodes.get('i101').data.subject, 'Neu, besser');
  assert.equal((await again.controller.save()).status, 'saved');
  assert.deepEqual(madeBy(server), [[101, 'Neu, besser', 10], [102, 'Kind', 101]]);
});

test('Offener Ausgang, neu geladen, aber nichts kam an: Der wiederhergestellte Entwurf legt das Ticket an', async () => {
  const { controller, server } = setup();
  add(controller, 'i10', 'Neu');
  server.failWith = new ApiError('network', 'offline'); // nichts kam an
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  server.failWith = null;
  server.failLoad = null;
  const again = reloaded(server, controller.draft());
  assert.equal(again.restored, true);
  assert.equal((await again.controller.save()).status, 'saved');
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10]]);
});

test('Ohne offenen Ausgang gilt ein gleichnamiges eigenes Ticket nicht als das aus dem Entwurf', async () => {
  const { controller, server } = setup();
  add(controller, 'i10', 'Neu');
  const draft = controller.draft();
  assert.equal(draft.inDoubt, undefined);
  // In einem anderen Fenster legt dieselbe Person ein Ticket mit demselben Betreff an.
  server.data.issues.push(I(101, { subject: 'Neu', parent_id: 10, project_id: server.data.issues.find((issue) => issue.id === 10).project_id }));
  server.nextId = 102;
  const again = reloaded(server, draft);
  assert.equal(again.restored, true);
  assert.equal((await again.controller.save()).status, 'saved');
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10], [102, 'Neu', 10]]);
});

test('Offener Ausgang, weitergearbeitet: umgehängt, anderer Tracker, zwei gleichnamige Geschwister', async () => {
  const { controller, server, keys } = await leftOpen((ctrl) => [add(ctrl, 'i10', 'Gleich'), add(ctrl, 'i10', 'Gleich')]);
  // Das erste wandert unter ein anderes Ticket, das zweite bekommt einen neuen Betreff.
  assert.equal(controller.move(keys[0], 'i30'), true);
  assert.equal(controller.rename(keys[1], 'Anders'), true);

  assert.equal((await controller.save()).status, 'saved');
  assert.deepEqual(madeBy(server).sort((a, b) => a[0] - b[0]), [[101, 'Gleich', 30], [102, 'Anders', 10]]);
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang, das neue Ticket danach wieder entfernt: Es steht in der Karte, weil Redmine es angelegt hat', async () => {
  const { controller, server, keys } = await leftOpen((ctrl) => [add(ctrl, 'i10', 'Neu')]);
  controller.remove(keys[0]);
  assert.equal(controller.pending().length, 0);

  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10]]);
  assert.equal(controller.tree.nodes.get('i101').data.subject, 'Neu'); // sichtbar – wer es nicht will, löscht es
  assert.equal(server.calls.length, 1);
});

// --- Offener Ausgang und neue Tickets, die hinausgingen (Prüfbericht G4 a) ---

// Ein neues Ticket unter 10 und der Umzug von 30 darunter gehen hinaus; die Antwort geht verloren.
const movedUnderNew = (onLost) => leftOpenWith(onLost, (ctrl) => {
  const key = add(ctrl, 'i10', 'Neu');
  assert.equal(ctrl.move('i30', key), true);
  return [key];
});
async function leftOpenWith(onLost, prepare) {
  const payload = standard();
  const server = fakeServer(payload);
  const controller = createController({ payload, io: server.io, onChange() {}, onLost });
  const keys = prepare(controller);
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.unsettled, true);
  server.applyThenFail = null;
  server.failLoad = null;
  return { controller, server, keys };
}
const parentOf = (server, id) => server.data.issues.find((issue) => issue.id === id).parent_id;

test('Offener Ausgang, Umzug unter ein neues Ticket danach zurückgenommen: Das Speichern stellt den Umzug zurück', async () => {
  const { controller, server } = await movedUnderNew();
  assert.deepEqual([madeBy(server), parentOf(server, 30)], [[[101, 'Neu', 10]], 101]); // beides ist angekommen
  controller.undo(); // der Umzug ist zurückgenommen, das neue Ticket bleibt
  assert.deepEqual(controller.pending().map((change) => change.kind), ['create']);

  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.equal(parentOf(server, 30), null); // wieder oberstes Ticket, wie die Karte es zeigt
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10]]);
  assert.equal(controller.tree.nodes.get('i30').parent, 'p1');
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang, Umzug unter ein neues Ticket, danach weiter umgehängt: Der eigene angekommene Wert ist kein Konflikt', async () => {
  const { controller, server } = await movedUnderNew();
  assert.equal(controller.move('i30', 'i11'), true);

  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.deepEqual(controller.pending(), []); // kein Konflikt „dein Wert … in Redmine #101“
  assert.equal(parentOf(server, 30), 11);
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang, Umzug und neues Ticket beide zurückgenommen: Der Umzug wird zurückgestellt, das angelegte Ticket gemeldet und gewählt', async () => {
  const lost = [];
  const { controller, server } = await movedUnderNew((what) => lost.push(what));
  controller.undo();
  controller.undo();
  assert.equal(controller.pending().length, 0);

  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.equal(summary.saved, 1); // die Rückstellung des Umzugs
  assert.equal(parentOf(server, 30), null);
  // Das Ticket steht in Redmine und jetzt auch in der Karte: sagen und zeigen.
  assert.deepEqual(lost.map((item) => item.appeared), [[{ key: 'i101', subject: 'Neu' }]]);
  assert.equal(controller.tree.nodes.get('i101').data.subject, 'Neu');
  assert.equal(controller.selection, 'i101');
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang, das neue Ticket wieder entfernt, es wurde aber angelegt: Die Oberfläche erfährt es, und das Ticket ist gewählt und aufgeklappt', async () => {
  const lost = [];
  const { controller, keys } = await leftOpenWith((what) => lost.push(what), (ctrl) => [add(ctrl, 'i12', 'Neu')]);
  controller.remove(keys[0]);
  controller.toggle('i11'); // der Ast ist zugeklappt
  controller.select('i30');

  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost, [LOST({ appeared: [{ key: 'i101', subject: 'Neu' }] })]);
  assert.equal(controller.selection, 'i101');
  assert.equal(controller.lastLook.shown, 'i101'); // die Oberfläche holt es ins Bild
  assert.equal(controller.collapsed.has('i11'), false);
  // Kam es nicht an, gibt es nichts zu melden.
  const none = [];
  const other = setup();
  const quiet = createController({ payload: standard(), io: other.server.io, onChange() {}, onLost: (what) => none.push(what) });
  const key = add(quiet, 'i12', 'Neu');
  other.server.failWith = new ApiError('network', 'offline');
  other.server.failLoad = new ApiError('network', 'offline');
  await quiet.save();
  other.server.failWith = null;
  other.server.failLoad = null;
  quiet.remove(key);
  assert.equal((await quiet.save()).status, 'settled');
  assert.deepEqual([none, quiet.lastLook.shown], [[], null]);
});

test('Offener Ausgang an einem Umzug unter ein neues Ticket, beides zurückgenommen, neu geladen, Entwurf wiederhergestellt: Rückstellung und Meldung gelten auch dort', async () => {
  const { controller, server } = await movedUnderNew();
  controller.undo();
  controller.undo();
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...controller.draft(), stamp: 1 });
  const lost = [];
  const again = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  assert.equal(again.restoreDraft(loadDraft(storage, '7:alpha')), true);
  // Die Rücknahme des Umzugs ist jetzt eine Änderung zurück – ohne Konflikt mit dem eigenen Wert.
  assert.deepEqual(again.pending().map((change) => [change.key, change.held, change.fields.map((item) => [item.field, item.from, item.to])]),
    [['i30', null, [['parent', 'i101', 'p1']]]]);
  assert.deepEqual(lost.map((item) => item.appeared), [[{ key: 'i101', subject: 'Neu' }]]);
  assert.deepEqual([again.selection, again.lastLook.shown], ['i101', 'i101']);
  assert.equal((await again.save()).status, 'saved');
  assert.equal(parentOf(server, 30), null);
});

test('unbrauchbare Antwort gilt als offener Ausgang', async () => {
  const { controller, server } = setup();
  controller.rename('i10', 'A');
  server.io.apply = async () => ({ results: 'kaputt' });
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'server');
  assert.equal(server.loads, 1);
  assert.equal(controller.pending().length, 1);
});

test('während des Speicherns ist die Karte gesperrt', async () => {
  const { controller, server, changes } = setup();
  controller.rename('i10', 'A');
  let release;
  const original = server.io.apply;
  server.io.apply = (body) => new Promise((resolve) => { release = () => resolve(original(body)); });

  const running = controller.save();
  assert.equal(controller.busy, true);
  assert.equal(controller.rename('i30', 'B'), false);
  assert.equal(controller.remove('i30'), false);
  assert.equal(controller.beginCreate('i30'), null);
  assert.equal(controller.undo(), false);
  assert.equal(controller.move('i30', 'i10'), false);
  assert.deepEqual(await controller.save(), { status: 'busy', saved: 0, failed: 0, gone: 0 });
  release();
  await running;
  assert.equal(controller.busy, false);
  assert.equal(controller.rename('i30', 'B'), true);
  assert.ok(changes.includes('busy'));
});

test('Ticket, das es nicht mehr gibt, wird gemeldet und fällt weg', async () => {
  const { controller, server } = setup();
  controller.rename('i30', 'A');
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 30);
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 0, failed: 0, gone: 1 });
  assert.equal(controller.dirty, false);
});

test('Eintrag der Änderungsliste verwerfen', () => {
  const { controller } = setup();
  controller.rename('i10', 'A');
  controller.remove('i30');
  const [update, removal] = controller.pending();
  assert.equal(controller.discard(update), true);
  assert.equal(controller.tree.nodes.get('i10').data.subject, 'T10');
  assert.equal(controller.discard(removal), true);
  assert.equal(controller.dirty, false);
  controller.undo();
  assert.equal(controller.tree.nodes.get('i30').removed, true); // Verwerfen ist ein Schritt im Verlauf
});

test('Entwurf: hergeben und wiederherstellen', () => {
  const first = setup().controller;
  first.rename('i10', 'Entwurf');
  const draft = first.draft();
  assert.deepEqual(draft.bases, { i10: { subject: 'T10' } });

  const second = setup().controller;
  assert.equal(second.restoreDraft(draft), true);
  assert.equal(second.tree.nodes.get('i10').data.subject, 'Entwurf');
  assert.equal(second.dirty, true);
  second.undo();
  assert.equal(second.dirty, false);
  assert.equal(setup().controller.restoreDraft({ overlay: { edits: {}, created: {}, deleted: [], held: {}, seq: 0 }, bases: {} }), false);
});

// --- Befunde der Prüfung von Etappe 2 ---

const subjectConflict = { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } } };
const conflictSetup = async () => {
  const context = setup({ verdicts: { i30: subjectConflict } });
  context.server.data.issues.find((issue) => issue.id === 30).subject = 'Fremd';
  context.controller.rename('i30', 'Meins');
  await context.controller.save();
  return context;
};
const heldOf = (controller, key) => controller.pending().find((change) => change.key === key)?.held;

test('ein offener Konflikt übersteht einen Netzfehler beim nächsten Speichern', async () => {
  const { controller, server } = await conflictSetup();
  assert.equal(heldOf(controller, 'i30').status, 'conflict');

  controller.rename('i10', 'Anders');
  server.applyThenFail = new ApiError('network');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(heldOf(controller, 'i30')?.status, 'conflict');

  server.applyThenFail = null;
  server.calls.length = 0;
  await controller.save();
  assert.deepEqual(server.calls.flat().filter((change) => change.id === 30), []);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).subject, 'Fremd');
});

test('ein offener Konflikt übersteht Neuladen und Wiederherstellen des Entwurfs', async () => {
  const { controller, server } = await conflictSetup();
  const stored = JSON.parse(JSON.stringify(controller.draft()));
  assert.equal(stored.overlay.held.i30.status, 'conflict');

  const revived = createController({ payload: structuredClone(server.data), io: server.io });
  assert.equal(revived.restoreDraft(stored), true);
  assert.equal(heldOf(revived, 'i30')?.status, 'conflict');
  server.calls.length = 0;
  await revived.save();
  assert.deepEqual(server.calls, []);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).subject, 'Fremd');
});

test('vor dem Speichern holt die Karte ein frisches Token und schickt es mit', async () => {
  const { controller, server } = setup();
  let asked = 0;
  server.io.token = async () => { asked += 1; return `frisch-${asked}`; };
  controller.rename('i30', 'A');
  await controller.save();
  controller.rename('i30', 'B');
  await controller.save();
  assert.deepEqual(server.tokens, ['frisch-1', 'frisch-2']);
});

test('nicht angemeldet: schon das Token scheitert, nichts wird gesendet, nichts ist offen', async () => {
  const { controller, server } = setup();
  server.io.token = async () => { throw new ApiError('auth'); };
  controller.rename('i30', 'A');
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'auth');
  assert.deepEqual(server.calls, []);
  assert.equal(server.loads, 0);
  assert.equal(controller.unsettled, false);
  assert.equal(controller.dirty, true);
  assert.equal(controller.busy, false);
});

test('Server nicht erreichbar, bevor etwas gesendet wurde: klarer Fehler ohne Nachsehen', async () => {
  const { controller, server } = setup();
  server.io.token = async () => { throw new ApiError('network'); };
  controller.rename('i30', 'A');
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'offline');
  assert.equal(summary.error.definite, true);
  assert.deepEqual(server.calls, []);
  assert.equal(server.loads, 0);
  assert.equal(controller.unsettled, false);
});

// --- Anordnung speichern (Etappe 3) ---

const E = (parent, extra = {}) => ({ parent, pos: null, side: null, rank: null, ...extra });
function arrangedSetup({ can_save = true, nodes = {}, ...options } = {}) {
  const payload = { ...standard(), layout: { can_save, nodes } };
  const server = fakeServer(payload, options);
  server.io.token = async () => 'frisch';
  const controller = createController({ payload, io: server.io, chunkSize: options.chunkSize, layoutChunk: options.layoutChunk });
  return { controller, server };
}

test('Nur die Anordnung geändert: genau eine Anfrage ohne Ticket-Änderungen', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 0, failed: 0, gone: 0, layout: 'saved', layoutRejected: 0, layoutInvalid: 0 });
  assert.deepEqual(server.calls, [[]]);
  assert.deepEqual(server.layouts, [{ i11: { parent: 'i10', pos: [80, 20] } }]);
  assert.deepEqual(server.tokens, ['frisch']);
  assert.equal(controller.dirty, false);
  assert.deepEqual(controller.overlay.layout, {});
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20] })); // jetzt aus dem gespeicherten Stand
  assert.equal(controller.can.undo().ok, false);
});

test('Ohne das Recht geht keine Anordnung an den Server', async () => {
  const { controller, server } = arrangedSetup({ can_save: false });
  controller.place('i11', { pos: [80, 20] });
  assert.deepEqual(await controller.save(), { status: 'nothing', saved: 0, failed: 0, gone: 0 });
  assert.equal(server.calls.length, 0);
  controller.rename('i30', 'X');
  await controller.save();
  assert.deepEqual(server.layouts, []);
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20] })); // bleibt für die Sitzung
});

test('Erst die Tickets, dann die Anordnung; ein neues Ticket behält seinen Platz', async () => {
  const { controller, server } = arrangedSetup();
  const key = add(controller, 'i10', 'Neu');
  controller.place(key, { pos: [120, -30] });
  controller.rename('i30', 'X');
  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.equal(summary.saved, 2);
  assert.equal(summary.layout, 'saved');
  assert.deepEqual(server.calls.map((changes) => changes.length), [2, 0]);
  assert.deepEqual(server.layouts, [{ i101: { parent: 'i10', pos: [120, -30] } }]);
  assert.deepEqual(controller.layoutEntry('i101'), E('i10', { pos: [120, -30] }));
  assert.equal(controller.dirty, false);
});

test('Umhängen und unter dem neuen Elternknoten einreihen in einem Speichern', async () => {
  const { controller, server } = arrangedSetup();
  controller.insert('i30', 'i11', 'i12');
  await controller.save();
  assert.equal(server.data.issues.find((issue) => issue.id === 30).parent_id, 11);
  assert.deepEqual(server.layouts[0].i30, { parent: 'i11', rank: 0 });
  assert.deepEqual(controller.childrenOf('i11'), ['i30', 'i12', 'i13', 'i14']);
  assert.equal(controller.dirty, false);
});

test('Scheitert das Umhängen, wartet die Anordnung dieses Knotens', async () => {
  const { controller, server } = arrangedSetup({ verdicts: { i30: { status: 'rejected', errors: ['Nein'] } } });
  controller.move('i30', 'i10');
  controller.place('i30', { pos: [80, 20] });
  controller.place('i12', { pos: [5, 5] });
  const summary = await controller.save();
  assert.equal(summary.failed, 1);
  assert.equal(summary.layout, 'saved');
  assert.deepEqual(server.layouts, [{ i12: { parent: 'i11', pos: [5, 5] } }]);
  assert.deepEqual(controller.overlay.layout, { i30: { parent: 'i10', pos: [80, 20] } });
});

test('Lehnt der Server die Anordnung ab, bleibt sie in der Karte und der Grund kommt mit', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  controller.rename('i30', 'X');
  server.layoutVerdict = { status: 'rejected', error: 'Keine Berechtigung' };
  server.data.layout.can_save = false; // das Recht wurde inzwischen entzogen
  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.equal(summary.saved, 1);
  assert.equal(summary.layout, 'rejected');
  assert.equal(summary.layoutError, 'Keine Berechtigung');
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20] }));
  assert.equal(controller.canSaveLayout, false);
  assert.equal(controller.dirty, false);
});

test('Netzfehler beim Speichern der Anordnung: Die Karte sieht nach; kam nichts an, bleibt die Anordnung zum Speichern stehen', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  server.failLayout = new ApiError('network');
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'network');
  assert.equal(server.loads, 1); // ob die Anfrage ankam, weiß die Karte erst nach dem Nachsehen
  assert.deepEqual([controller.unsettled, controller.outcomeOpen], [false, false]);
  assert.equal(controller.dirty, true);
  server.failLayout = null;
  assert.equal((await controller.save()).layout, 'saved');
  assert.equal(controller.dirty, false);

  // Lehnt der Server sicher ab (keine Berechtigung), kam nichts an: Es gibt nichts nachzusehen.
  const refused = arrangedSetup();
  refused.controller.place('i11', { pos: [80, 20] });
  refused.server.failLayout = new ApiError('forbidden');
  assert.equal((await refused.controller.save()).error.kind, 'forbidden');
  assert.deepEqual([refused.server.loads, refused.controller.outcomeOpen, refused.controller.dirty], [0, false, true]);
});

test('Einzelne abgelehnte Knoten fallen aus der Anordnung und werden gezählt', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  controller.place('i12', { pos: [5, 5] });
  server.layoutRejects = { i12: 'unknown' };
  const summary = await controller.save();
  assert.equal(summary.layout, 'saved');
  assert.equal(summary.layoutRejected, 1);
  assert.deepEqual(controller.overlay.layout, {});
  assert.equal(controller.layoutEntry('i12'), null);
  assert.equal(controller.dirty, false);
});

test('Unbrauchbare Antwort auf die Anordnung gilt als Fehler', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  server.layoutVerdict = { status: 'seltsam' };
  const summary = await controller.save();
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error.kind, 'server');
  assert.equal(controller.dirty, true);
});

// --- Befunde der Prüfung von Etappe 3 ---

test('Gesendet werden je Knoten nur die geänderten Felder', async () => {
  const { controller, server } = arrangedSetup({ nodes: { i11: E('i10', { pos: [80, 20] }) } });
  controller.insert('i12', 'i10', 'i11'); // i12 vor i11 einreihen
  await controller.save();
  assert.deepEqual(server.layouts, [{ i12: { parent: 'i10', rank: 0 }, i11: { parent: 'i10', rank: 1 } }]);
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20], rank: 1 }));
  assert.deepEqual(controller.overlay.layout, {});
});

test('Umsortieren auf altem Stand lässt die Position stehen, die jemand anderes inzwischen gespeichert hat', async () => {
  const { controller, server } = arrangedSetup();
  // Eine zweite Person hat i11 frei platziert, nachdem diese Karte geladen wurde.
  server.data.layout.nodes.i11 = E('i10', { pos: [60, 170] });
  controller.insert('i12', 'i10', 'i11');
  const summary = await controller.save();
  assert.equal(summary.layout, 'saved');
  assert.deepEqual(server.data.layout.nodes.i11, E('i10', { pos: [60, 170], rank: 1 }));
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [60, 170], rank: 1 }));
  assert.deepEqual(controller.overlay.layout, {});
  assert.equal(controller.dirty, false);
});

test('Abgelehnte Knoten werden nach Grund getrennt gezählt', async () => {
  const { controller, server } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  controller.place('i12', { pos: [5, 5] });
  controller.place('i30', { pos: [9, 9] });
  server.layoutRejects = { i12: 'unknown', i30: 'invalid' };
  const summary = await controller.save();
  assert.equal(summary.layoutRejected, 2);
  assert.equal(summary.layoutInvalid, 1);
  assert.deepEqual(controller.overlay.layout, {});
});

test('Ohne abgelehnte Knoten ist die Zahl der ungültigen 0', async () => {
  const { controller } = arrangedSetup();
  controller.place('i11', { pos: [80, 20] });
  assert.equal((await controller.save()).layoutInvalid, 0);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Scheitert ein neues Oberticket, gehen seine Unteraufgaben in späteren Portionen nicht hinaus – mit dem richtigen Grund', async () => {
  const payload = standard();
  const server = fakeServer(payload, { verdicts: { n1: { status: 'rejected', errors: ['Betreff ist ungültig'] } } });
  const controller = createController({ payload, io: server.io, chunkSize: 1, onChange() {} });
  const parent = add(controller, 'i10', 'Eltern');
  const child = add(controller, parent, 'Kind');
  const grandchild = add(controller, child, 'Enkel');
  controller.rename('i30', 'Anders');
  assert.equal(parent, 'n1');

  const summary = await controller.save();
  assert.equal(summary.saved, 1);  // die Umbenennung
  assert.equal(summary.failed, 3); // Eltern abgelehnt, Kind und Enkel zurückgehalten
  const sent = server.calls.flat().filter((change) => change.op === 'create').map((change) => change.key);
  assert.deepEqual(sent, [parent]);
  const held = Object.fromEntries(controller.pending().map((change) => [change.key, change.held]));
  assert.equal(held[parent].status, 'rejected');
  assert.deepEqual(held[child], { status: 'skipped', reason: 'parent_failed' });
  assert.deepEqual(held[grandchild], { status: 'skipped', reason: 'parent_failed' });
});

test('Gibt es das Ziel eines Umzugs oder das Oberticket eines neuen Tickets nicht mehr, erfährt die Oberfläche davon', async () => {
  const payload = standard();
  const server = fakeServer(payload);
  const lost = [];
  const controller = createController({ payload, io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  assert.equal(controller.move('i30', 'i21'), true);
  const fresh = add(controller, 'i21', 'Neu unter 21');
  controller.rename('i12', 'Bleibt');
  // Jemand anderes löscht 21, bevor gespeichert wird.
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 21);

  await controller.save();
  assert.equal(lost.length >= 1, true);
  assert.deepEqual(lost[0].moves, ['i30']);
  assert.deepEqual(lost[0].reasons, { i30: ['Oberticket ist ungültig'] }); // der Grund, den der Server nennt
  assert.deepEqual(lost[0].created, [fresh]);
  // Der Umzug ist entfallen, das neue Ticket hängt an der Mitte und wartet aufs nächste Speichern.
  assert.equal(controller.pending().some((change) => change.key === 'i30'), false);
  assert.equal(controller.tree.nodes.get(fresh).parent, 'p1');

  // Dasselbe beim Zurückholen eines Entwurfs, dessen Ziel inzwischen fehlt.
  const again = [];
  const other = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => again.push(what) });
  const stale = { ...moveNode(emptyOverlay(), treeOf(standard()), standard(), 'i30', 'i21') };
  other.restoreDraft({ overlay: stale, bases: {} });
  assert.deepEqual(again, [LOST({ moves: ['i30'] })]);
});

test('Ein gespeicherter Umzug wird nicht als entfallen gemeldet, wenn sein Ziel im neuen Stand nur nicht geladen ist', async () => {
  // Über der Ladegrenze: Erledigte Tickets kommen nicht mit, es gibt sie aber noch.
  const open = (data) => ({ ...data, issues: data.issues.filter((issue) => !issue.closed) });
  const scene = () => {
    const payload = standard();
    const backend = fakeServer(payload);
    const { apply, load } = backend.io;
    backend.io.apply = async (...args) => {
      const reply = await apply(...args);
      return { ...reply, data: open(reply.data) };
    };
    backend.io.load = async () => open(await load());
    const losses = [];
    const ctrl = createController({ payload, io: backend.io, onChange() {}, onLost: (what) => losses.push(what) });
    assert.equal(ctrl.move('i30', 'i21'), true);
    // Jemand schließt das Ziel, bevor gespeichert wird.
    Object.assign(backend.data.issues.find((issue) => issue.id === 21), { status_id: 5, closed: true });
    return { controller: ctrl, server: backend, lost: losses };
  };

  const { controller, server, lost } = scene();
  const summary = await controller.save();
  assert.equal(summary.saved, 1);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).parent_id, 21);
  assert.deepEqual(lost, []);
  assert.equal(controller.dirty, false);

  // Dasselbe, wenn die Antwort verloren geht und die Karte nur nachsieht.
  const again = scene();
  again.server.applyThenFail = new ApiError('network', 'offline');
  assert.equal((await again.controller.save()).status, 'failed');
  assert.equal(again.server.data.issues.find((issue) => issue.id === 30).parent_id, 21);
  assert.deepEqual(again.lost, []);
  assert.equal(again.controller.dirty, false);
});

test('Fehlt ein geändertes Ticket im neuen Stand, erfährt die Oberfläche, dass seine Änderungen entfallen', async () => {
  // Zwei Umbenennungen in zwei Portionen; jemand löscht das Ticket der zweiten, bevor sie hinausgeht.
  const payload = standard();
  const server = fakeServer(payload);
  const lost = [];
  const controller = createController({ payload, io: server.io, chunkSize: 1, onChange() {}, onLost: (what) => lost.push(what) });
  controller.rename('i10', 'Zehn');
  controller.rename('i30', 'Dreißig');
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 30);
  const summary = await controller.save();
  assert.deepEqual([summary.saved, summary.failed, summary.gone], [1, 0, 0]);
  assert.deepEqual(server.calls.map((changes) => changes.map((change) => change.id)), [[10]]); // die zweite ging nie hinaus
  assert.deepEqual(lost.map((item) => item.dropped), [['i30']]);
  assert.equal(controller.dirty, false);

  // Dasselbe beim Zurückholen eines Entwurfs: Der Rest kommt zurück, das Fehlende wird genannt.
  const first = createController({ payload: standard(), onChange() {} });
  first.rename('i10', 'Zehn');
  first.rename('i30', 'Dreißig');
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...first.draft(), stamp: 1 });
  const fresh = { ...standard(), issues: standard().issues.filter((issue) => issue.id !== 30) };
  const again = [];
  const other = createController({ payload: fresh, onChange() {}, onLost: (what) => again.push(what) });
  assert.equal(other.restoreDraft(loadDraft(storage, '7:alpha')), true);
  assert.deepEqual(other.pending().map((change) => change.key), ['i10']);
  assert.deepEqual(again.map((item) => item.dropped), [['i30']]);
});

test('Eine gespeicherte Änderung gilt nicht als entfallen, wenn ihr Ticket im neuen Stand nur nicht geladen ist', async () => {
  // Über der Ladegrenze kommen erledigte Tickets nicht mit; jemand schließt 30, bevor meine Umbenennung hinausgeht.
  const payload = standard();
  const server = fakeServer(payload);
  const { apply } = server.io;
  server.io.apply = async (...args) => {
    const reply = await apply(...args);
    return { ...reply, data: { ...reply.data, issues: reply.data.issues.filter((issue) => !issue.closed) } };
  };
  const lost = [];
  const controller = createController({ payload, io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  controller.rename('i30', 'Dreißig');
  Object.assign(server.data.issues.find((issue) => issue.id === 30), { status_id: 5, closed: true });
  const summary = await controller.save();
  assert.equal(summary.saved, 1);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).subject, 'Dreißig');
  assert.deepEqual(lost, []);
});

test('Eigenes Löschen ist kein Verlust: Änderungen an gelöschten Tickets und darunter werden nicht als entfallen gemeldet', async () => {
  const scene = (chunkSize) => {
    const payload = standard();
    const backend = fakeServer(payload);
    const losses = [];
    const ctrl = createController({ payload, io: backend.io, chunkSize, onChange() {}, onLost: (what) => losses.push(what) });
    ctrl.rename('i21', 'Kind');
    ctrl.rename('i20', 'Eltern');
    ctrl.remove('i20');
    ctrl.rename('i10', 'Zehn');
    return { controller: ctrl, server: backend, lost: losses };
  };
  const { controller, server, lost } = scene(1); // jede Änderung in einer eigenen Portion
  const summary = await controller.save();
  assert.deepEqual([summary.saved, summary.failed, summary.gone], [2, 0, 0]);
  assert.equal(server.data.issues.some((issue) => issue.id === 20 || issue.id === 21), false);
  assert.deepEqual(lost, []);

  // Auch wenn die Antwort auf das Löschen verloren geht und die Karte nur nachsieht.
  const again = scene(undefined);
  again.server.applyThenFail = new ApiError('network', 'offline');
  assert.equal((await again.controller.save()).status, 'failed');
  assert.equal(again.server.data.issues.some((issue) => issue.id === 20), false);
  assert.deepEqual(again.lost, []);

  // … und wenn danach die Seite neu geladen und der Entwurf zurückgeholt wird.
  const third = scene(undefined);
  third.server.applyThenFail = new ApiError('network', 'offline');
  third.server.failLoad = new ApiError('network', 'offline');
  await third.controller.save();
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...third.controller.draft(), stamp: 1 });
  const restored = [];
  const other = createController({ payload: structuredClone(third.server.data), onChange() {}, onLost: (what) => restored.push(what) });
  other.restoreDraft(loadDraft(storage, '7:alpha'));
  assert.deepEqual(restored, []);
});

test('Entwurf mit offenem Ausgang: Auch dann werden Umzüge und neue Tickets gemeldet, deren Ziel es nicht mehr gibt', async () => {
  const { controller, server } = await leftOpen((ctrl) => ctrl.rename('i10', 'B'));
  // Weitergearbeitet, solange der Ausgang offen ist.
  assert.equal(controller.move('i30', 'i21'), true);
  const fresh = add(controller, 'i21', 'Neu unter 21');
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...controller.draft(), stamp: 1 });
  // Jemand löscht 21; danach wird die Seite neu geladen und der Entwurf zurückgeholt.
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 21);
  const lost = [];
  const again = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  assert.equal(again.restoreDraft(loadDraft(storage, '7:alpha')), true);
  assert.deepEqual(lost.map((item) => [item.moves, item.created]), [[['i30'], [fresh]]]);
  assert.equal(again.tree.nodes.get(fresh).parent, 'p1');
  assert.equal(again.pending().some((change) => change.key === 'i30'), false);
});

test('Offener Ausgang an bestehenden Tickets: Die zurückgenommene Änderung wird nach dem Nachsehen zur Änderung zurück', async () => {
  const { controller, server } = await leftOpen((ctrl) => {
    ctrl.rename('i10', 'B');
    ctrl.move('i30', 'i10');
  });
  controller.undo();
  controller.undo();
  assert.equal(controller.pending().length, 0);
  // Auch ohne offene Änderung lässt sich nachsehen.
  assert.equal(controller.can.save().ok, true);
  const summary = await controller.save();
  assert.equal(summary.status, 'saved');
  assert.equal(controller.unsettled, false);
  assert.equal(controller.can.save().ok, false);
  const issue = (id) => server.data.issues.find((item) => item.id === id);
  assert.equal(issue(10).subject, 'T10');
  assert.equal(issue(30).parent_id, null);
});

test('Offener Ausgang, alles zurückgenommen: Die Karte gilt weiter als ungespeichert, und der Entwurf holt die Rücknahme zurück', async () => {
  const { controller, server } = await leftOpen((ctrl) => ctrl.rename('i10', 'B'));
  controller.undo();
  assert.equal(controller.pending().length, 0);
  // Redmine führt „B“, die Karte zeigt „T10“: Wer jetzt geht, braucht die Warnung und den Entwurf.
  assert.equal(server.data.issues.find((item) => item.id === 10).subject, 'B');
  assert.equal(controller.dirty, true);

  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...controller.draft(), stamp: 1 });
  const again = createController({ payload: structuredClone(server.data), io: server.io, onChange() {} });
  assert.equal(again.restoreDraft(loadDraft(storage, '7:alpha')), true);
  assert.deepEqual(again.pending().map((change) => change.fields.map((item) => [item.field, item.from, item.to])), [[['subject', 'B', 'T10']]]);

  // Nach dem Nachsehen und Zurückstellen ist nichts mehr offen.
  assert.equal((await controller.save()).status, 'saved');
  assert.equal(controller.dirty, false);
  assert.equal(server.data.issues.find((item) => item.id === 10).subject, 'T10');
});

test('Offener Ausgang: Die Rücknahme eines Umzugs weg von einem Oberticket außerhalb der Karte schreibt nichts Falsches, sondern wird gemeldet', async () => {
  const payload = standard();
  payload.issues.find((issue) => issue.id === 30).parent_id = 99; // Oberticket außerhalb der Karte
  const server = fakeServer(payload);
  const lost = [];
  const controller = createController({ payload, io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  assert.equal(controller.move('i30', 'i10'), true);
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  await controller.save();
  server.applyThenFail = null;
  server.failLoad = null;
  controller.undo();

  // Seite neu geladen und Entwurf zurückgeholt: Es gibt nichts wiederherzustellen, aber etwas zu sagen.
  const again = [];
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...controller.draft(), stamp: 1 });
  const other = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => again.push(what) });
  assert.equal(other.restoreDraft(loadDraft(storage, '7:alpha')), false);
  assert.deepEqual(again.map((item) => item.stuck), [[{ key: 'i30', parent: 99 }]]);

  // Ohne Neuladen: „Speichern“ sieht nach. Zurück unter #99 kann die Karte nicht schreiben; „oberstes Ticket“ wäre falsch.
  const calls = server.calls.length;
  const summary = await controller.save();
  assert.equal(server.calls.length, calls);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).parent_id, 10);
  assert.equal(summary.status, 'settled');
  assert.deepEqual(lost.map((item) => item.stuck), [[{ key: 'i30', parent: 99 }]]);
  assert.equal(controller.dirty, false);
  // Nichts mehr zu speichern – aber nicht „alles stand schon da“: Das Nachsehen hat etwas gemeldet.
  assert.equal(controller.lastLook.noted, true);
  assert.equal(other.lastLook.noted, true); // ebenso beim Zurückholen des Entwurfs
});

test('Offener Ausgang, Umzug zurückgenommen, das frühere Oberticket gibt es inzwischen nicht mehr: Die Karte sagt es, statt „alles stand schon da“ zu melden', async () => {
  const lost = [];
  const { controller, server } = await leftOpenWith((what) => lost.push(what), (ctrl) => ctrl.move('i21', 'i10'));
  assert.equal(parentOf(server, 21), 10); // der Umzug weg von 20 ist angekommen
  controller.undo();
  const draft = controller.draft();
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 20); // jemand löscht das frühere Oberticket

  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.equal(parentOf(server, 21), 10); // zurück unter 20 geht nicht mehr
  assert.deepEqual(lost, [LOST({ stuck: [{ key: 'i21', parent: 20 }] })]);
  assert.equal(controller.lastLook.noted, true);

  // Ebenso nach dem Neuladen beim Zurückholen des Entwurfs.
  const again = [];
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...draft, stamp: 1 });
  const other = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => again.push(what) });
  assert.equal(other.restoreDraft(loadDraft(storage, '7:alpha')), false);
  assert.deepEqual(again, [LOST({ stuck: [{ key: 'i21', parent: 20 }] })]);
  assert.equal(other.lastLook.noted, true);
});

test('Offener Ausgang, nichts mehr offen und alles angekommen: „Speichern“ sieht nach und meldet das', async () => {
  const { controller, server } = await leftOpen((ctrl) => ctrl.rename('i10', 'B'));
  server.data.issues.find((item) => item.id === 10).subject = 'B'; // steht schon so da
  const calls = server.calls.length;
  // Die Person hat nichts weiter getan; die Auflage zeigt noch die gesendete Änderung.
  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.equal(server.calls.length, calls); // nichts ging mehr hinaus
  assert.equal(controller.pending().length, 0);
  assert.equal(controller.can.save().ok, false);
  assert.equal(controller.lastLook.noted, false); // nichts zu melden: „Alles stand schon in Redmine“ stimmt
});

test('Was ein früheres Nachsehen meldete, gilt für das nächste Speichern nicht mehr', async () => {
  const lost = [];
  const { controller } = await leftOpenWith((what) => lost.push(what), (ctrl) => [add(ctrl, 'i12', 'Neu')]);
  controller.undo();
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual([lost.length, controller.lastLook.noted], [1, true]);
  controller.rename('i30', 'Dreißig');
  assert.equal((await controller.save()).status, 'saved');
  assert.deepEqual([lost.length, controller.lastLook.noted, controller.lastLook.shown], [1, false, null]);
});

test('Offener Ausgang, nachgesehen, und es bleibt nur ein Konflikt: „Speichern“ meldet das, statt nichts zu sagen', async () => {
  const { controller, server } = setup();
  controller.rename('i10', 'B');
  // Nichts kommt an, und auch das Nachsehen scheitert.
  server.failWith = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  server.failWith = null;
  server.failLoad = null;
  // Inzwischen ändert jemand anderes dasselbe Feld.
  Object.assign(server.data.issues.find((item) => item.id === 10), { subject: 'Fremd', updated_on: '2026-12-21T12:00:00Z' });
  const calls = server.calls.length;
  const summary = await controller.save();
  assert.equal(summary.status, 'looked'); // nachgesehen, aber es bleibt etwas zu entscheiden
  assert.equal(server.calls.length, calls);
  assert.deepEqual(controller.pending().map((change) => change.held?.status), ['conflict']);
  assert.equal(controller.unsettled, false);
});

test('Offener Ausgang an einem Detail-Feld, alles angekommen: „Speichern“ sieht nur nach und sendet die Beschreibung nicht noch einmal', async () => {
  const { controller, server } = setup();
  // Die Auskunft je Ticket führt die Beschreibung, wie der nachgebaute Server sie gespeichert hat.
  const detail = (id) => ({
    updated_on: '2026-12-21T10:00:00Z', editable: true, description: server.data.issues.find((issue) => issue.id === id).description ?? 'Alt',
    required: [], readonly: [], hidden: [], derived: [], allowed: {}, custom_fields: [],
  });
  server.io.details = async ({ ids }) => ({ issues: Object.fromEntries(ids.map((id) => [id, detail(id)])) });
  await controller.ensureDetails(['i10']);
  assert.equal(controller.setField('i10', 'description', 'Neu'), 1);
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  server.applyThenFail = null;
  server.failLoad = null;
  const calls = server.calls.length;
  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.equal(server.calls.length, calls);
  assert.equal(controller.pending().length, 0);
});

// --- Offener Ausgang an Detail-Feldern, danach neu geladen (Prüfbericht G4 c) ---

// Die Auskunft je Ticket führt die Beschreibung, wie der nachgebaute Server sie gespeichert hat – und auf Wunsch
// (state) den Stand des Tickets, wie die Karte ihn führt.
function withDetails(server) {
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const detail = (id, state) => ({
    updated_on: '2026-12-21T10:00:00Z', editable: true, description: find(id)?.description ?? 'Alt',
    required: [], readonly: [], hidden: [], derived: [], allowed: {}, custom_fields: [], choices: { status_id: [1, 5] },
    ...(state && find(id) ? { state: structuredClone(find(id)) } : {}),
  });
  server.asked = [];
  server.failDetails = null;
  server.io.details = async ({ ids, state }) => {
    server.asked.push(ids);
    if (server.failDetails) throw server.failDetails;
    return { issues: Object.fromEntries(ids.map((id) => [id, detail(id, state)])) };
  };
  return server;
}
// Die Beschreibung von 10 geht hinaus („Alt“ → „Neu“); die Antwort geht verloren, das Nachsehen scheitert.
async function descriptionLeftOpen({ arrives = true } = {}) {
  const { controller, server } = setup();
  withDetails(server);
  await controller.ensureDetails(['i10']);
  assert.equal(controller.setField('i10', 'description', 'Neu'), 1);
  server[arrives ? 'applyThenFail' : 'failWith'] = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  Object.assign(server, { applyThenFail: null, failWith: null, failLoad: null });
  assert.equal(server.data.issues.find((issue) => issue.id === 10).description, arrives ? 'Neu' : undefined);
  return { controller, server };
}
const fieldsOf = (controller) => controller.pending().map((change) => change.fields.map((item) => [item.field, item.from, item.to]));

test('Offener Ausgang an einem Detail-Feld, zurückgenommen, neu geladen, Entwurf wiederhergestellt: Die Karte sieht nach und stellt den angekommenen Wert zurück', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft());
  // Sofort gibt es nichts zurückzuholen. Solange nicht nachgesehen ist, gilt die Karte aber als ungespeichert,
  // und der Entwurf trägt den Vermerk weiter.
  assert.equal(again.restored, false);
  assert.deepEqual([again.controller.dirty, again.controller.outcomeOpen, again.controller.can.save().ok], [true, true, true]);
  assert.deepEqual(again.controller.draft().inDoubt.edits, { i10: { description: 'Neu' } });
  assert.deepEqual(again.controller.draft().inDoubt.was, { i10: { description: 'Alt' } });

  assert.equal(await again.controller.lookUp(), true);
  assert.deepEqual(server.asked.at(-1), [10]);
  assert.deepEqual(fieldsOf(again.controller), [[['description', 'Neu', 'Alt']]]);
  assert.equal(again.controller.outcomeOpen, false);
  assert.equal(again.controller.draft().inDoubt, undefined);
  const calls = server.calls.length;
  assert.equal((await again.controller.save()).status, 'saved');
  assert.deepEqual(server.calls[calls], [{ op: 'update', id: 10, base: { description: 'Neu' }, attrs: { description: 'Alt' } }]);
  assert.equal(again.controller.dirty, false);
});

test('Offener Ausgang an einem Detail-Feld nach dem Neuladen: Auch „Speichern“ sieht zuerst nach und stellt dann zurück', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft());
  const summary = await again.controller.save();
  assert.deepEqual([summary.status, summary.saved], ['saved', 1]);
  assert.equal(server.data.issues.find((issue) => issue.id === 10).description, 'Alt');
  assert.deepEqual([again.controller.dirty, again.controller.outcomeOpen], [false, false]);
});

test('Offener Ausgang an einem Detail-Feld nach dem Neuladen, die Auskunft ist nicht zu erreichen: Die Karte bleibt ungespeichert und sendet nichts', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft());
  server.failDetails = new ApiError('network', 'offline');
  assert.equal(await again.controller.lookUp(), false);
  assert.deepEqual([again.controller.dirty, again.controller.outcomeOpen], [true, true]);
  assert.deepEqual(again.controller.draft().inDoubt.edits, { i10: { description: 'Neu' } }); // übersteht ein weiteres Neuladen
  const calls = server.calls.length;
  const failed = await again.controller.save();
  assert.deepEqual([failed.status, failed.error.kind, server.calls.length], ['failed', 'network', calls]);
  // Wieder erreichbar: nachsehen, zurückstellen.
  server.failDetails = null;
  assert.equal((await again.controller.save()).status, 'saved');
  assert.equal(server.data.issues.find((issue) => issue.id === 10).description, 'Alt');
  assert.equal(again.controller.dirty, false);
});

test('Offener Ausgang an einem Detail-Feld nach dem Neuladen: Wer nicht mehr angemeldet ist, hat nichts erfahren – der Ausgang bleibt offen', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft()).controller;
  server.failDetails = new ApiError('auth');
  assert.equal(await again.lookUp(), false);
  assert.deepEqual([again.dirty, again.outcomeOpen], [true, true]);
  // Nach neuer Anmeldung sieht das Speichern nach und stellt zurück.
  server.failDetails = null;
  assert.equal((await again.save()).status, 'saved');
  assert.equal(server.data.issues.find((issue) => issue.id === 10).description, 'Alt');

  // Eine klare Absage zu den Tickets selbst (nicht mehr sichtbar) heißt dagegen: unbekannt – daran hängt das Speichern nicht fest.
  const other = await descriptionLeftOpen();
  other.controller.undo();
  const blind = reloaded(other.server, other.controller.draft()).controller;
  other.server.failDetails = new ApiError('forbidden');
  assert.equal(await blind.lookUp(), true);
  assert.deepEqual([blind.dirty, blind.outcomeOpen], [false, false]);
});

test('Offener Ausgang an einem Detail-Feld nach dem Neuladen: Behaltenes ist erledigt, Weiterarbeit baut auf dem angekommenen Wert auf', async () => {
  // Behalten: Die Änderung steht im Entwurf und in Redmine – nach dem Nachsehen ist nichts mehr offen.
  const kept = await descriptionLeftOpen();
  const same = reloaded(kept.server, kept.controller.draft());
  assert.equal(same.restored, true);
  assert.equal(await same.controller.lookUp(), true);
  assert.deepEqual([fieldsOf(same.controller), same.controller.dirty], [[], false]);

  // Weitergearbeitet: Der angekommene Wert ist mein eigener und wird zur Grundlage, nicht zum Konflikt.
  const onward = await descriptionLeftOpen();
  assert.equal(onward.controller.setField('i10', 'description', 'Neuer'), 1);
  const next = reloaded(onward.server, onward.controller.draft());
  assert.equal(await next.controller.lookUp(), true);
  assert.deepEqual(fieldsOf(next.controller), [[['description', 'Neu', 'Neuer']]]);

  // Nicht angekommen und zurückgenommen: nichts zu tun.
  const never = await descriptionLeftOpen({ arrives: false });
  never.controller.undo();
  const none = reloaded(never.server, never.controller.draft());
  assert.equal(await none.controller.lookUp(), true);
  assert.deepEqual([fieldsOf(none.controller), none.controller.dirty], [[], false]);
});

test('Offener Ausgang an einem Detail-Feld nach dem Neuladen: Wer währenddessen ein Ticket anlegt, behält es – und die Rückstellung auch', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft()).controller;
  const looking = again.lookUp();
  assert.equal(again.rename('i30', 'Dreißig'), true); // gearbeitet, während die Auskunft unterwegs ist
  const key = again.beginCreate('i10');               // … und gerade beim Tippen
  assert.equal(await looking, true);
  assert.equal(again.creating, key);
  assert.equal(again.commitCreate('Kind'), key);
  assert.deepEqual(again.pending().map((change) => [change.kind, change.key]).sort(), [['create', key], ['update', 'i10'], ['update', 'i30']]);
  // Ohne offenen Ausgang gibt es nichts nachzusehen.
  const plain = setup();
  withDetails(plain.server);
  assert.equal(await plain.controller.lookUp(), true);
  assert.deepEqual(plain.server.asked, []);
});

test('Offener Ausgang: Ein zurückgenommenes Löschen, das schon geschehen ist, wird gemeldet', async () => {
  const payload = standard();
  const server = fakeServer(payload);
  const lost = [];
  const controller = createController({ payload, io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  controller.remove('i30');
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  await controller.save();
  server.applyThenFail = null;
  server.failLoad = null;
  controller.undo();
  await controller.save();
  assert.deepEqual(lost, [LOST({ deleted: ['i30'] })]);
  assert.equal(controller.tree.nodes.has('i30'), false);
});

test('Offener Ausgang an bestehenden Tickets, Seite neu geladen, Entwurf wiederhergestellt: Rücknahme und Weiterarbeit gelten weiter', async () => {
  const { controller, server } = await leftOpen((ctrl) => {
    ctrl.rename('i10', 'B');
    ctrl.rename('i12', 'Zwölf');
    ctrl.remove('i30');
  });
  controller.undo();              // das Löschen von 30 zurückgenommen – es ist aber schon geschehen
  controller.undo();              // die Umbenennung von 12 zurückgenommen
  controller.rename('i10', 'C');  // an 10 weitergearbeitet
  controller.rename('i11', 'Elf');

  const lost = [];
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...controller.draft(), stamp: 1 });
  const again = createController({ payload: structuredClone(server.data), io: server.io, onChange() {}, onLost: (what) => lost.push(what) });
  assert.equal(again.restoreDraft(loadDraft(storage, '7:alpha')), true);

  const pending = Object.fromEntries(again.pending().map((change) => [change.key, change]));
  assert.deepEqual(Object.keys(pending).sort(), ['i10', 'i11', 'i12']);
  assert.equal(pending.i10.held, null);   // „B“ war mein eigener Wert, kein fremder Konflikt
  assert.deepEqual(pending.i12.fields.map((item) => [item.field, item.from, item.to]), [['subject', 'Zwölf', 'T12']]);
  assert.deepEqual(lost, [LOST({ deleted: ['i30'] })]);
});

test('Eine große Anordnung geht in Portionen; was der Server nicht annimmt, zählt über alle Portionen', async () => {
  const { controller, server } = arrangedSetup({ layoutChunk: 2 });
  for (const [key, x] of [['i11', 10], ['i12', 20], ['i13', 30], ['i21', 40], ['i30', 50]]) controller.place(key, { pos: [x, 5] });
  server.layoutRejects = { i12: 'unknown', i30: 'invalid' };
  const summary = await controller.save();
  assert.deepEqual(server.layouts.map((nodes) => Object.keys(nodes).length), [2, 2, 1]);
  assert.deepEqual(server.layouts.flatMap((nodes) => Object.keys(nodes)).sort(), ['i11', 'i12', 'i13', 'i21', 'i30']);
  assert.deepEqual(summary, { status: 'saved', saved: 0, failed: 0, gone: 0, layout: 'saved', layoutRejected: 2, layoutInvalid: 1 });
  assert.equal(controller.dirty, false);

  // Geht es genau auf, folgt keine leere Anfrage, und nichts zählt doppelt.
  const even = arrangedSetup({ layoutChunk: 2 });
  for (const [key, x] of [['i11', 10], ['i12', 20], ['i13', 30], ['i21', 40]]) even.controller.place(key, { pos: [x, 5] });
  even.server.layoutRejects = { i21: 'invalid' };
  const evenly = await even.controller.save();
  assert.deepEqual(even.server.layouts.map((nodes) => Object.keys(nodes).length), [2, 2]);
  assert.deepEqual([evenly.layout, evenly.layoutRejected, evenly.layoutInvalid], ['saved', 1, 1]);
});

// --- Speichern in Portionen: Grundlage bleibt der Stand, den die Person vor sich hatte ---

// Nachgebauter Server, der prüft wie lib/atto_wbs/change_applier.rb: je Feld gewünschter Wert, Stand jetzt und Stand
// beim Laden (gleich → nichts zu tun, Stand wie geladen → setzen, sonst Konflikt); ein Löschauftrag gilt für den Stand
// vor seiner Anfrage. Wie Redmine berührt ein Umzug das alte und das neue Oberticket, und ein Projektwechsel nimmt
// die Unteraufgaben im selben Projekt mit. Jeder Stand nennt seine Verlaufsmarke (journal_mark): die Zahl der
// Verlaufseinträge bis dahin.
//   foreign(id, attrs)  jemand anderes ändert ein Ticket, während die Karte offen ist
//   failOn / loseOn     { [n]: Fehler }: Die n-te Anfrage kommt nicht an / ihre Antwort geht verloren
function checkingServer(payload) {
  const server = {
    data: structuredClone({ ...payload, layout: payload.layout ?? { can_save: true, nodes: {}, frames: [] } }),
    calls: [], loads: 0, nextId: 101, nextFrame: 1, clock: 0, failOn: {}, loseOn: {}, failLoad: null, loseLayout: false, failToken: null,
    journals: [], // der Verlauf: [{ id, by: 'ich' | 'andere', at: Stempel, project?: neues Projekt }] – die Nummer ist der Platz
  };
  server.data.journal_mark = 0;
  const log = (entry) => { server.data.journal_mark = server.journals.push(entry); };
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const stamp = () => `2026-12-21T11:${String(server.clock++).padStart(2, '0')}:00Z`;
  // Wie Redmine: Wer eine Unteraufgabe anlegt, löscht, herauszieht oder hineinhängt, steht im Verlauf des Obertickets (by);
  // Hochgerechnetes bewegt den Stempel ohne Eintrag.
  const touch = (id, by = null) => {
    if (id == null || !find(id)) return;
    find(id).updated_on = stamp();
    if (by) log({ id, by, at: find(id).updated_on });
  };
  const edit = (issue, attrs, by) => {
    Object.assign(issue, attrs, { updated_on: stamp() });
    log({ id: issue.id, by, at: issue.updated_on, ...('project_id' in attrs ? { project: attrs.project_id } : {}) });
  };
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const below = (id) => server.data.issues.filter((issue) => issue.parent_id === id).flatMap((issue) => [issue.id, ...below(issue.id)]);
  const carry = (id, from, to) => {
    for (const child of server.data.issues.filter((issue) => issue.parent_id === id && issue.project_id === from)) {
      Object.assign(child, { project_id: to, updated_on: stamp() });
      carry(child.id, from, to);
    }
  };
  server.foreign = (id, attrs) => edit(find(id), attrs, 'andere');
  // Dieselbe Person ändert das Ticket woanders (ein zweiter Tab).
  server.elsewhere = (id, attrs) => edit(find(id), attrs, 'ich');
  // Wie ChangeApplier#seen_or_own?: Steht über der Verlaufsmarke des gesehenen Stands (base.mark) jemand anderes im
  // Verlauf des Tickets, ist es fremd geändert. Sonst gilt der gesehene Stempel (und das gesehene Projekt) – oder die
  // Bewegung lässt sich mit einem eigenen Eintrag über der Marke belegen (auch: an einer Unteraufgabe, oder mit einem
  // Projektwechsel an einem Oberticket). Ohne Marke gilt nur der gleiche Stempel.
  const seenOrOwn = (id, seen, before, base, taken = false) => {
    const unmoved = before.get(id) === seen && !taken;
    if (!Number.isInteger(base.mark) || base.mark < 0) return unmoved;
    const issue = find(id);
    const since = server.journals.slice(base.mark);
    if (since.some((entry) => entry.id === id && entry.by === 'andere')) return false;
    if (unmoved) return true;
    const above = [];
    for (let up = find(issue.parent_id); up; up = find(up.parent_id)) above.push(up.id);
    const moves = since.filter((entry) => above.includes(entry.id) && 'project' in entry);
    if (moves.some((entry) => entry.by === 'andere')) return false;
    if (moves.some((entry) => entry.by === 'ich' && entry.project === issue.project_id)) return true;
    if (taken) return since.some((entry) => entry.id === id && entry.by === 'ich' && entry.project === issue.project_id);
    const branch = new Set([id, ...below(id)]);
    return since.some((entry) => branch.has(entry.id) && entry.by === 'ich');
  };
  const apply = (changes) => {
    const ids = {};
    const before = new Map(server.data.issues.map((issue) => [issue.id, issue.updated_on])); // der Stand vor dem Stapel
    return changes.map((change) => {
      const key = change.op === 'create' ? change.key : `i${change.id}`;
      if (change.op === 'create') {
        const parentId = typeof change.attrs.parent_id === 'string' ? ids[change.attrs.parent_id] : change.attrs.parent_id;
        if (parentId === undefined) return { key, status: 'skipped', reason: 'parent_failed' };
        const id = server.nextId++;
        ids[key] = id;
        server.data.issues.push(I(id, { ...change.attrs, parent_id: parentId ?? null, project_id: parentId ? find(parentId).project_id : change.attrs.project_id, updated_on: stamp() }));
        touch(parentId, 'ich');
        return { key, status: 'created', id };
      }
      const issue = find(change.id);
      if (!issue) return { key, status: 'gone' };
      if (change.op === 'delete') {
        const taken = 'project_id' in change.base && change.base.project_id !== issue.project_id;
        if (!seenOrOwn(issue.id, change.base.updated_on, before, change.base, taken)) return { key, status: 'conflict', reason: 'changed' };
        const under = below(issue.id);
        if (under.some((id) => !change.base.descendants.includes(id))) return { key, status: 'conflict', reason: 'descendants' };
        const changed = under.filter((id) => !seenOrOwn(id, change.base.stamps[id], before, change.base));
        if (changed.length) return { key, status: 'conflict', reason: 'descendant_changed', ids: changed };
        const doomed = new Set([issue.id, ...under]);
        server.data.issues = server.data.issues.filter((item) => !doomed.has(item.id));
        touch(issue.parent_id, 'ich');
        return { key, status: 'deleted' };
      }
      const attrs = { ...change.attrs };
      if (typeof attrs.parent_id === 'string') {
        if (!(attrs.parent_id in ids)) return { key, status: 'rejected', errors: ['Die Änderung ist fehlerhaft.'] }; // der Schlüssel gilt nur in seiner Anfrage
        attrs.parent_id = ids[attrs.parent_id];
      }
      const todo = {};
      const conflicts = {};
      for (const [field, value] of Object.entries(attrs)) {
        const current = issue[field] ?? null;
        if (same(current, value)) continue;
        if (same(current, change.base[field])) todo[field] = value;
        else conflicts[field] = { mine: value, theirs: current, by: 'Bob', at: issue.updated_on };
      }
      if (Object.keys(conflicts).length) return { key, status: 'conflict', fields: conflicts };
      if (!Object.keys(todo).length) return { key, status: 'unchanged' };
      if ('parent_id' in todo) { touch(issue.parent_id, 'ich'); touch(todo.parent_id, 'ich'); }
      const from = issue.project_id;
      edit(issue, todo, 'ich');
      if ('project_id' in todo) carry(issue.id, from, todo.project_id);
      return { key, status: 'updated' };
    });
  };
  server.io = {
    async token() {
      if (server.failToken) throw server.failToken;
      return 'frisch';
    },
    async apply(body) {
      server.calls.push(structuredClone(body.changes));
      const n = server.calls.length;
      if (server.failOn[n]) throw server.failOn[n];
      const results = apply(body.changes);
      if (server.loseOn[n]) throw server.loseOn[n];
      if (!body.layout) return { results, data: structuredClone(server.data) };
      const created = {};
      for (const [key, frame] of Object.entries(body.layout.frames ?? {})) {
        if (key[0] !== 'x') continue;
        const id = server.nextFrame++;
        server.data.layout.frames.push({ id, ...frame });
        created[key] = `f${id}`;
      }
      if (server.loseLayout) throw new ApiError('network', 'Antwort verloren');
      const frames = { saved: Object.keys(created).length, rejected: {}, created };
      return { results, layout: { status: 'saved', saved: 0, rejected: {}, frames }, data: structuredClone(server.data) };
    },
    async load() {
      server.loads += 1;
      if (server.failLoad) throw server.failLoad;
      return structuredClone(server.data);
    },
  };
  return server;
}

function checkingSetup({ chunkSize, change = (given) => given } = {}) {
  const payload = change({ ...standard(), layout: { can_save: true, nodes: {}, frames: [] } });
  const server = checkingServer(payload);
  const lost = [];
  const controller = createController({ payload: structuredClone(server.data), io: server.io, chunkSize, onChange() {}, onLost: (what) => lost.push(what) });
  return { controller, server, lost, issue: (id) => server.data.issues.find((item) => item.id === id) };
}
const heldAll = (controller) => Object.fromEntries(controller.pending().map((change) => [change.key, change.held]));

test('Speichern in Portionen: Eine fremde Änderung an einem Ticket einer späteren Portion wird zum Konflikt wie in der ersten – nichts wird überschrieben', async () => {
  const outcome = {};
  for (const chunkSize of [50, 1]) {
    const { controller, server, issue } = checkingSetup({ chunkSize });
    controller.rename('i10', 'A');
    controller.rename('i30', 'Meins');
    server.foreign(30, { subject: 'Fremd' }); // nach dem Laden der Karte
    const summary = await controller.save();
    assert.deepEqual(server.calls.map((call) => call.length), chunkSize === 1 ? [1, 1] : [2]);
    assert.equal(issue(30).subject, 'Fremd');
    assert.equal(issue(10).subject, 'A'); // der Rest ist gespeichert
    outcome[chunkSize] = { summary, held: heldAll(controller), shown: controller.tree.nodes.get('i30').data.subject };
  }
  assert.deepEqual(outcome[1].summary, { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(outcome[1].held.i30.status, 'conflict');
  assert.deepEqual([outcome[1].held.i30.fields.subject.mine, outcome[1].held.i30.fields.subject.theirs, outcome[1].held.i30.fields.subject.by], ['Meins', 'Fremd', 'Bob']);
  // Genau wie in einer Anfrage: dieselbe Auskunft des Servers, derselbe Stand der Karte.
  assert.deepEqual(outcome[1], outcome[50]);
});

test('Speichern in Portionen: Ein fremder Umzug eines Tickets einer späteren Portion wird zum Konflikt', async () => {
  const { controller, server, issue } = checkingSetup({ chunkSize: 1 });
  controller.rename('i10', 'A');
  controller.move('i30', 'i10');
  server.foreign(30, { parent_id: 20, project_id: 2 });
  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.deepEqual([issue(30).parent_id, issue(30).project_id], [20, 2]);
  assert.equal(heldAll(controller).i30.status, 'conflict');
  assert.deepEqual(Object.keys(heldAll(controller).i30.fields).sort(), ['parent_id', 'project_id']);
});

test('Speichern in Portionen: Was ich in einer früheren Portion selbst gespeichert habe, ist in einer späteren kein Konflikt', async () => {
  // Ein neues Ticket aus der ersten Portion ist in der zweiten das Oberticket.
  const fresh = checkingSetup({ chunkSize: 1 });
  const key = add(fresh.controller, 'i10', 'Neu');
  fresh.controller.move('i30', key);
  assert.deepEqual(await fresh.controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.equal(fresh.issue(30).parent_id, 101);
  assert.equal(fresh.controller.dirty, false);

  // Ein Ast wechselt in der ersten Portion das Projekt und nimmt seine Unteraufgabe mit; die hängt in der zweiten um.
  const carried = checkingSetup({ chunkSize: 1 });
  carried.controller.move('i11', 'i20');
  carried.controller.move('i12', 'i13');
  assert.deepEqual(await carried.controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.deepEqual(carried.server.calls.map((call) => call[0].id), [11, 12]);
  assert.deepEqual([carried.issue(12).parent_id, carried.issue(12).project_id], [13, 2]);
  assert.equal(carried.controller.dirty, false);

  // Eine Unteraufgabe verlässt in der ersten Portion ihr Oberticket; das wird in der zweiten gelöscht. Redmine hat
  // dessen Stand dabei berührt – durch mich.
  const pulled = checkingSetup({ chunkSize: 1 });
  pulled.controller.move('i21', 'i10');
  pulled.controller.remove('i20');
  assert.deepEqual(await pulled.controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.equal(pulled.issue(20), undefined);
  assert.equal(pulled.issue(21).parent_id, 10);
  assert.equal(pulled.controller.dirty, false);
});

test('Speichern in Portionen: Ein Ticket, das jemand seit dem Laden geändert hat, wird in einer späteren Portion nicht gelöscht', async () => {
  // Fremd geändert: das Ticket selbst.
  const changed = checkingSetup({ chunkSize: 1 });
  changed.controller.move('i21', 'i10');
  changed.controller.remove('i20');
  changed.server.foreign(20, { subject: 'Fremd' });
  assert.deepEqual(await changed.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(changed.issue(20).subject, 'Fremd');
  assert.deepEqual(heldAll(changed.controller).i20, { status: 'conflict', reason: 'changed' });

  // Fremd geändert: eine Unteraufgabe, die mitgelöscht würde.
  const under = checkingSetup({ chunkSize: 1 });
  under.controller.rename('i30', 'A');
  under.controller.remove('i10');
  under.server.foreign(12, { subject: 'Fremd' });
  assert.deepEqual(await under.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(under.issue(12).subject, 'Fremd');
  assert.deepEqual(heldAll(under.controller).i10, { status: 'conflict', reason: 'descendant_changed', ids: [12] });

  // Fremd hinzugekommen: eine Unteraufgabe, die die Person nie gesehen hat.
  const grown = checkingSetup({ chunkSize: 1 });
  grown.controller.rename('i10', 'A');
  grown.controller.remove('i30');
  grown.server.data.issues.push(I(31, { parent_id: 30, subject: 'Fremdes Kind', author_id: 8 }));
  assert.deepEqual(await grown.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(grown.issue(31).subject, 'Fremdes Kind');
  assert.deepEqual(heldAll(grown.controller).i30, { status: 'conflict', reason: 'more', more: [31] });
});

// --- Löschen und der Stand, den die Person vor sich hatte: Wer seither geändert hat, entscheidet der Server am Verlauf ---

// Jemand anderes ändert etwas, während die erste Portion unterwegs ist: nach allem, was die Karte vorher laden könnte.
function duringFirstPortion(context, change) {
  const apply = context.server.io.apply;
  context.server.io.apply = async (...args) => {
    if (context.server.calls.length === 0) change();
    return apply(...args);
  };
  return context;
}

test('Speichern in Portionen: Ändert jemand ein zu löschendes Ticket, während die Portionen laufen, wird es nicht gelöscht', async () => {
  // Das Ticket selbst.
  const changed = checkingSetup({ chunkSize: 1 });
  changed.controller.rename('i10', 'A');
  changed.controller.remove('i30');
  duringFirstPortion(changed, () => changed.server.foreign(30, { subject: 'Fremd' }));
  assert.deepEqual(await changed.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(changed.issue(30).subject, 'Fremd');
  assert.deepEqual(heldAll(changed.controller).i30, { status: 'conflict', reason: 'changed' });

  // Eine Unteraufgabe, die mitgelöscht würde.
  const under = checkingSetup({ chunkSize: 1 });
  under.controller.rename('i30', 'A');
  under.controller.remove('i10');
  duringFirstPortion(under, () => under.server.foreign(12, { subject: 'Fremd' }));
  assert.deepEqual(await under.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(under.issue(12).subject, 'Fremd');
  assert.deepEqual(heldAll(under.controller).i10, { status: 'conflict', reason: 'descendant_changed', ids: [12] });

  // Auch dann, wenn eine eigene Portion dasselbe Ticket berührt hat (eine Unteraufgabe zieht vorher heraus).
  const both = checkingSetup({ chunkSize: 1 });
  both.controller.move('i21', 'i10');
  both.controller.remove('i20');
  duringFirstPortion(both, () => both.server.foreign(20, { subject: 'Fremd' }));
  assert.deepEqual(await both.controller.save(), { status: 'saved', saved: 1, failed: 1, gone: 0 });
  assert.equal(both.issue(20).subject, 'Fremd');
  assert.deepEqual(heldAll(both.controller).i20, { status: 'conflict', reason: 'changed' });
});

test('Speichern in Portionen: Vor einem späten Löschauftrag lädt die Karte nichts mehr vorab – sie schickt den gesehenen Stempel', async () => {
  const { controller, server, issue } = checkingSetup({ chunkSize: 1 });
  controller.move('i21', 'i10');
  controller.remove('i20');
  const seen = issue(20).updated_on;
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 2, failed: 0, gone: 0 });
  assert.equal(server.loads, 0);
  // … mit der Verlaufsmarke des gesehenen Stands: Der Umzug der ersten Portion liegt darüber.
  const [{ base: { seen: { rows }, ...base }, ...order }, ...rest] = server.calls[1];
  assert.deepEqual([order, base, rows, rest], [{ op: 'delete', id: 20 }, { updated_on: seen, descendants: [], stamps: {}, mark: 0, project_id: 2 }, { 20: 0 }, []]);
  assert.equal(issue(20), undefined);
});

test('Antwort verloren, nachdem eine eigene Portion ein zu löschendes Ticket berührt hat: Das Löschen wird kein Konflikt mit dem eigenen Stand', async () => {
  const scene = () => {
    const context = checkingSetup({ chunkSize: 1 });
    context.controller.move('i21', 'i10');
    context.controller.remove('i20');
    context.seen = context.issue(20).updated_on;
    context.server.loseOn[1] = new ApiError('network', 'offline');
    return context;
  };
  // Der Umzug kam an und hat das Oberticket berührt; die Karte hat nachgesehen.
  const cut = scene();
  assert.equal((await cut.controller.save()).status, 'failed');
  assert.equal(cut.issue(21).parent_id, 10);
  assert.notEqual(cut.issue(20).updated_on, cut.seen);
  assert.deepEqual(heldAll(cut.controller), { i20: null });
  // Das nächste Speichern schickt den Stempel, den die Person vor sich hatte; der Server erkennt die eigene Änderung.
  assert.deepEqual(await cut.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(cut.server.calls.at(-1)[0].base.updated_on, cut.seen);
  assert.equal(cut.issue(20), undefined);

  // Hat inzwischen auch jemand anderes das Ticket geändert, bleibt es stehen.
  const other = scene();
  assert.equal((await other.controller.save()).status, 'failed');
  other.server.foreign(20, { subject: 'Fremd' });
  assert.deepEqual(await other.controller.save(), { status: 'saved', saved: 0, failed: 1, gone: 0 });
  assert.deepEqual(heldAll(other.controller), { i20: { status: 'conflict', reason: 'changed' } });
  assert.equal(other.issue(20).subject, 'Fremd');
  // „Meinen Wert durchsetzen“ löscht dann doch: mit dem Stand, den die Person jetzt vor sich hat.
  other.controller.resolveMine('i20');
  assert.deepEqual(await other.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(other.issue(20), undefined);

  // Ebenso über das Neuladen hinweg: Der Entwurf trägt den gesehenen Stand.
  const dark = scene();
  dark.server.failLoad = new ApiError('network', 'offline');
  assert.equal((await dark.controller.save()).status, 'failed');
  dark.server.failLoad = null;
  const again = reloaded(dark.server, dark.controller.draft());
  assert.equal(again.restored, true);
  assert.deepEqual(heldAll(again.controller), { i20: null });
  assert.deepEqual(await again.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(dark.issue(20), undefined);
});

test('Speichern in Portionen bricht ab, bevor der Löschauftrag hinausging: Er behält den gesehenen Stand, und eine fremde Änderung von unterwegs wird zum Konflikt', async () => {
  const scene = (during = () => {}) => {
    const context = checkingSetup({ chunkSize: 1 });
    context.controller.move('i21', 'i10');
    context.controller.remove('i20');
    context.server.failOn[2] = new ApiError('invalid', 'Zu viele Änderungen');
    return duringFirstPortion(context, () => during(context));
  };
  const own = scene();
  assert.equal((await own.controller.save()).status, 'failed');
  assert.deepEqual(heldAll(own.controller), { i20: null }); // die eigene Portion hat das Ticket berührt: kein Konflikt
  delete own.server.failOn[2];
  assert.deepEqual(await own.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(own.issue(20), undefined);

  const foreign = scene((context) => context.server.foreign(20, { subject: 'Fremd' }));
  assert.equal((await foreign.controller.save()).status, 'failed');
  delete foreign.server.failOn[2];
  assert.deepEqual(await foreign.controller.save(), { status: 'saved', saved: 0, failed: 1, gone: 0 });
  assert.deepEqual(heldAll(foreign.controller), { i20: { status: 'conflict', reason: 'changed' } });
  assert.equal(foreign.issue(20).subject, 'Fremd');
});

test('Entwurf mit einem Löschen, dessen Ticket inzwischen geändert wurde: Ob von mir oder von jemand anderem, entscheidet der Server beim Speichern', async () => {
  const scene = (change) => {
    const context = checkingSetup();
    context.controller.remove('i10');
    const draft = context.controller.draft();
    change(context.server);
    return { ...context, ...reloaded(context.server, draft) };
  };
  // Ich selbst, in einem zweiten Tab: am Ticket und an einer Unteraufgabe.
  const mine = scene((server) => {
    server.elsewhere(10, { subject: 'Von mir' });
    server.elsewhere(12, { subject: 'Auch von mir' });
  });
  assert.equal(mine.restored, true);
  assert.deepEqual(heldAll(mine.controller), { i10: null });
  assert.deepEqual(await mine.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.equal(mine.issue(10), undefined);

  // Jemand anderes: Der Entwurf kommt zurück, und das Speichern hält an.
  const theirs = scene((server) => server.foreign(12, { subject: 'Fremd' }));
  assert.equal(theirs.restored, true);
  assert.deepEqual(await theirs.controller.save(), { status: 'saved', saved: 0, failed: 1, gone: 0 });
  assert.deepEqual(heldAll(theirs.controller), { i10: { status: 'conflict', reason: 'descendant_changed', ids: [12] } });
  assert.equal(theirs.issue(12).subject, 'Fremd');
});

test('Speichern in Portionen: Bricht es mittendrin ab, wird die fremde Änderung an einem noch nicht gesendeten Ticket trotzdem zum Konflikt', async () => {
  // Drei Portionen: #10, #11, #12 (nach Tiefe). Jemand anderes hat #12 seit dem Laden umbenannt.
  const scene = () => {
    const context = checkingSetup({ chunkSize: 1 });
    context.controller.rename('i10', 'A');
    context.controller.rename('i11', 'B');
    context.controller.rename('i12', 'Meins');
    context.server.foreign(12, { subject: 'Fremd' });
    return context;
  };
  const FOREIGN = { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } };

  // Die zweite Anfrage lehnt der Server ab; die dritte Änderung ging nie hinaus.
  const refused = scene();
  refused.server.failOn[2] = new ApiError('invalid', 'Zu viele Änderungen');
  assert.equal((await refused.controller.save()).status, 'failed');
  assert.deepEqual(refused.server.calls.map((call) => call[0].id), [10, 11]);
  assert.deepEqual(heldAll(refused.controller), { i11: null, i12: FOREIGN }); // an #11 hat niemand etwas geändert
  // Das nächste Speichern schickt den Rest und lässt das strittige Ticket stehen.
  delete refused.server.failOn[2];
  assert.deepEqual(await refused.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual([refused.issue(11).subject, refused.issue(12).subject], ['B', 'Fremd']);

  // Die Antwort auf die zweite Anfrage geht verloren; die Karte sieht nach.
  const cut = scene();
  cut.server.loseOn[2] = new ApiError('network', 'offline');
  assert.equal((await cut.controller.save()).status, 'failed');
  assert.equal(cut.issue(11).subject, 'B'); // angekommen
  assert.deepEqual(heldAll(cut.controller), { i12: FOREIGN });
  assert.equal((await cut.controller.save()).status, 'nothing');
  assert.equal(cut.issue(12).subject, 'Fremd');

  // Ebenso, wenn auch das Nachsehen scheitert und erst das nächste Speichern nachsieht.
  const dark = scene();
  dark.server.loseOn[2] = new ApiError('network', 'offline');
  dark.server.failLoad = new ApiError('network', 'offline');
  assert.equal((await dark.controller.save()).status, 'failed');
  assert.equal(dark.controller.unsettled, true);
  dark.server.failLoad = null;
  assert.equal((await dark.controller.save()).status, 'looked');
  assert.deepEqual(heldAll(dark.controller), { i12: FOREIGN });
  assert.equal(dark.issue(12).subject, 'Fremd');
});

test('Speichern in Portionen bricht ab: Ein noch nicht gesendeter Umzug, dessen Ticket jemand inzwischen in ein anderes Projekt genommen hat, wird zum Konflikt – auch bei gleichem Oberticket', async () => {
  // Drei Portionen: #10, #11, dann der Umzug von #12 unter #30 (Projekt 1). Jemand anderes hat #12 in Projekt 2 genommen.
  const scene = () => {
    const context = checkingSetup({ chunkSize: 1 });
    context.controller.rename('i10', 'A');
    context.controller.rename('i11', 'B');
    context.controller.move('i12', 'i30');
    context.server.foreign(12, { project_id: 2 });
    return context;
  };
  const FOREIGN = { status: 'conflict', fields: { project_id: { mine: 1, theirs: 2 } } };
  const placeOf = (context) => [context.issue(12).parent_id, context.issue(12).project_id];

  // Geht alles hinaus, meldet der Server den Konflikt.
  const direct = scene();
  assert.deepEqual(await direct.controller.save(), { status: 'saved', saved: 2, failed: 1, gone: 0 });
  assert.deepEqual(Object.keys(heldAll(direct.controller).i12.fields), ['project_id']);

  // Die zweite Anfrage lehnt der Server ab; der Umzug ging nie hinaus. Die Karte hält ihn genauso zurück.
  const refused = scene();
  refused.server.failOn[2] = new ApiError('invalid', 'Zu viele Änderungen');
  assert.equal((await refused.controller.save()).status, 'failed');
  assert.deepEqual(heldAll(refused.controller), { i11: null, i12: FOREIGN });
  delete refused.server.failOn[2];
  assert.deepEqual(await refused.controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual(placeOf(refused), [11, 2]); // nichts überschrieben

  // Ebenso, wenn die Antwort verloren geht und die Karte nachsieht.
  const cut = scene();
  cut.server.loseOn[2] = new ApiError('network', 'offline');
  assert.equal((await cut.controller.save()).status, 'failed');
  assert.deepEqual(heldAll(cut.controller), { i12: FOREIGN });
  assert.deepEqual(placeOf(cut), [11, 2]);

  // Und über das Neuladen hinweg.
  const again = reloaded(refused.server, scene().controller.draft());
  assert.deepEqual(heldAll(again.controller).i12, FOREIGN);
});

test('Offener Ausgang an einem Umzug in ein anderes Projekt, danach weiter umgehängt: Das eigene angekommene Projekt ist kein Konflikt', async () => {
  const { controller, server, issue } = checkingSetup();
  controller.move('i12', 'i20'); // nach Projekt 2
  server.loseOn[1] = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.deepEqual([issue(12).parent_id, issue(12).project_id], [20, 2]); // angekommen
  controller.move('i12', 'i14'); // weiter nach Projekt 3
  server.failLoad = null;
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual([issue(12).parent_id, issue(12).project_id], [14, 3]);
  assert.equal(controller.dirty, false);
});

test('Speichern in Portionen, die Antwort einer Portion geht verloren: Offen ist nur, was mit ihr hinausging – nicht, was danach gekommen wäre', async () => {
  const without = (backend, ...ids) => { backend.data.issues = backend.data.issues.filter((issue) => !ids.includes(issue.id)); };
  // Vier Portionen: #10 (kommt an), #11 (Antwort verloren), #12 und das Löschen von #30 (gingen nie hinaus).
  const { controller, server, lost } = checkingSetup({ chunkSize: 1 });
  controller.rename('i10', 'A');
  controller.rename('i11', 'B');
  controller.rename('i12', 'C');
  controller.remove('i30');
  server.loseOn[2] = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(server.calls.length, 2);
  assert.equal(controller.unsettled, true);
  const { inDoubt } = controller.draft();
  assert.deepEqual([Object.keys(inDoubt.edits), inDoubt.deleted], [['i11'], []]);

  // Wer zurücknimmt, was nie hinausging, hört dazu nichts mehr – auch wenn jemand anderes die Tickets inzwischen gelöscht hat.
  for (const key of ['i12', 'i30']) controller.discard(controller.pending().find((change) => change.key === key));
  without(server, 12, 30);
  server.failLoad = null;
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost, []); // weder „kann angekommen sein“ noch „ist schon gelöscht“
  assert.deepEqual([controller.lastLook.noted, controller.dirty], [false, false]);
});

test('Speichern in Portionen, die Antwort einer Portion geht verloren: Nachgesehen wird nur zu Detail-Feldern, die hinausgingen', async () => {
  const { controller, server, lost } = checkingSetup({ chunkSize: 1 });
  withDetails(server);
  await controller.ensureDetails(['i11', 'i12']);
  controller.rename('i10', 'A');
  controller.setField('i11', 'description', 'Neu 11');
  controller.setField('i12', 'description', 'Neu 12');
  server.loseOn[2] = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.deepEqual(server.calls.map((call) => call[0].id), [10, 11]);
  assert.deepEqual(Object.keys(controller.draft().inDoubt.edits), ['i11']);

  // Die Beschreibung von #12 ging nie hinaus: Wer sie zurücknimmt, hört nichts von „unbekannt“, und niemand fragt nach #12.
  controller.discard(controller.pending().find((change) => change.key === 'i12'));
  server.failLoad = null;
  server.asked = [];
  server.failDetails = new ApiError('forbidden', 'Nein');
  assert.equal((await controller.save()).status, 'saved'); // zu #11 blieb die Auskunft aus: Es geht noch einmal hinaus
  assert.deepEqual(server.asked, [[11]]);
  assert.deepEqual(lost, []);
});

test('Speichern in Portionen, die Antwort einer Portion geht verloren: Ein neues Ticket, das nie hinausging, gilt nicht als angelegt, nur weil ein gleichnamiges eigenes inzwischen da ist', async () => {
  const { controller, server } = checkingSetup({ chunkSize: 1 });
  add(controller, 'i10', 'Eins');
  add(controller, 'i10', 'Zwei');
  server.loseOn[1] = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(server.calls.length, 1);
  assert.deepEqual(Object.values(controller.draft().inDoubt.created).map((created) => created.subject), ['Eins']);
  // In einem anderen Fenster legt dieselbe Person ein Ticket „Zwei“ an.
  server.data.issues.push(I(server.nextId++, { subject: 'Zwei', parent_id: 10 }));
  server.failLoad = null;
  assert.deepEqual(await controller.save(), { status: 'saved', saved: 1, failed: 0, gone: 0 });
  assert.deepEqual(madeBy(server).map(([, subject]) => subject), ['Eins', 'Zwei', 'Zwei']);
});

test('Offener Ausgang bei einem neuen Rahmen: Das Nachsehen davor macht eine fremde Änderung nicht zur Grundlage der eigenen', async () => {
  const open = async () => {
    const context = checkingSetup();
    context.controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
    context.server.loseLayout = true;
    context.server.failLoad = new ApiError('network', 'offline');
    assert.equal((await context.controller.save()).status, 'failed');
    assert.equal(context.controller.outcomeOpen, true);
    Object.assign(context.server, { loseLayout: false, failLoad: null });
    context.controller.rename('i30', 'Meins');
    context.server.foreign(30, { subject: 'Fremd' });
    return context;
  };
  // Das Speichern sieht zuerst nach den Rahmen und übernimmt dabei den neuen Stand; die Umbenennung beruht auf dem alten.
  const { controller, issue } = await open();
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.saved, summary.failed], ['saved', 0, 1]);
  assert.equal(issue(30).subject, 'Fremd');
  assert.equal(heldAll(controller).i30.status, 'conflict');
  assert.deepEqual([heldAll(controller).i30.fields.subject.theirs, heldAll(controller).i30.fields.subject.by], ['Fremd', 'Bob']);
  assert.equal(controller.outcomeOpen, false);

  // Scheitert das Speichern gleich danach (keine Anmeldung mehr), bleibt die Änderung trotzdem nicht auf dem fremden Stand stehen.
  const later = await open();
  later.server.failToken = new ApiError('auth');
  assert.equal((await later.controller.save()).status, 'failed');
  assert.deepEqual(heldAll(later.controller).i30, { status: 'conflict', fields: { subject: { mine: 'Meins', theirs: 'Fremd' } } });
  later.server.failToken = null;
  await later.controller.save();
  assert.equal(later.issue(30).subject, 'Fremd');
});

// --- Das Nachsehen scheitert: Der Grund kommt beim Speichern an ---

test('Scheitert das Nachsehen, weil die Anmeldung abgelaufen ist, nennt das Speichern diesen Grund – nicht „Verbindung abgebrochen“', async () => {
  // Beschreibung nach dem Neuladen: Die Auskunft je Ticket verlangt die Anmeldung.
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft()).controller;
  server.failDetails = new ApiError('auth');
  assert.equal(await again.lookUp(), false);
  assert.equal(again.lookError?.kind, 'auth');
  const calls = server.calls.length;
  const failed = await again.save();
  assert.deepEqual([failed.status, failed.error.kind, server.calls.length, again.outcomeOpen], ['failed', 'auth', calls, true]);
  // Ist nur die Verbindung weg, bleibt es bei diesem Grund.
  server.failDetails = new ApiError('network', 'offline');
  assert.equal((await again.save()).error.kind, 'network');
  assert.equal(again.lookError.kind, 'network');
  server.failDetails = null;
  assert.equal(await again.lookUp(), true);
  assert.equal(again.lookError, null);

  // Tickets: Der neue Stand ist ohne Anmeldung nicht zu laden.
  const open = await leftOpen((ctrl) => ctrl.rename('i10', 'B'));
  open.server.failLoad = new ApiError('auth');
  const second = await open.controller.save();
  assert.deepEqual([second.status, second.error.kind, open.controller.unsettled], ['failed', 'auth', true]);
  open.server.failLoad = null;
  assert.equal((await open.controller.save()).status, 'settled');

  // Rahmen: ebenso.
  const framed = checkingSetup();
  framed.controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  framed.server.loseLayout = true;
  framed.server.failLoad = new ApiError('network', 'offline');
  assert.equal((await framed.controller.save()).status, 'failed');
  framed.server.loseLayout = false;
  framed.server.failLoad = new ApiError('auth');
  const third = await framed.controller.save();
  assert.deepEqual([third.status, third.error.kind, framed.controller.outcomeOpen], ['failed', 'auth', true]);
  framed.server.failLoad = null;
  assert.equal((await framed.controller.save()).status, 'settled');
  assert.equal(framed.server.data.layout.frames.length, 1);
});

// --- Nachgesehen, aber nichts erfahren: Die Karte sagt das, statt „alles stand schon in Redmine“ zu melden ---

// Wie reloaded(), mit dem, was die Karte dabei meldet.
function reloadedTelling(server, draft, onChange = () => {}) {
  const lost = [];
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...draft, stamp: 1 });
  const controller = createController({ payload: structuredClone(server.data), io: server.io, onChange: (reason) => onChange(reason), onLost: (what) => lost.push(what) });
  return { controller, lost, restored: controller.restoreDraft(loadDraft(storage, '7:alpha')) };
}

test('Offener Ausgang an einem Detail-Feld, zurückgenommen, neu geladen: Gibt die Auskunft zum Ticket nichts her, meldet die Karte das – nicht „alles steht schon in Redmine“', async () => {
  // Die Auskunft lehnt ab (403) – oder führt das Ticket nicht.
  for (const refuse of [
    (backend) => { backend.failDetails = new ApiError('forbidden'); },
    (backend) => { backend.failDetails = new ApiError('invalid', 'Zu viele Tickets'); },
    (backend) => { backend.io.details = async () => ({ issues: {} }); },
  ]) {
    const { controller: ctrl, server: backend } = await descriptionLeftOpen();
    ctrl.undo();
    const again = reloadedTelling(backend, ctrl.draft());
    refuse(backend);
    assert.equal(await again.controller.lookUp(), true); // daran hängt nichts fest
    assert.equal(backend.data.issues.find((issue) => issue.id === 10).description, 'Neu'); // Redmine behält, was ankam
    assert.deepEqual(again.lost, [LOST({ unknown: ['i10'] })]);
    assert.deepEqual([again.controller.lastLook.noted, again.controller.lastLook.unsure], [true, true]);
    assert.deepEqual([again.controller.dirty, again.controller.outcomeOpen], [false, false]);
  }

  // Ebenso, wenn erst „Speichern“ nachsieht.
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const saving = reloadedTelling(server, controller.draft());
  server.failDetails = new ApiError('forbidden');
  assert.equal((await saving.controller.save()).status, 'settled');
  assert.deepEqual(saving.lost, [LOST({ unknown: ['i10'] })]);
  assert.deepEqual([saving.controller.lastLook.noted, saving.controller.lastLook.unsure], [true, true]);

  // Und ohne Neuladen: Der neue Stand ist da, die Auskunft zum Ticket bleibt aus.
  const lost = [];
  const direct = setup();
  withDetails(direct.server);
  const session = createController({ payload: structuredClone(direct.server.data), io: direct.server.io, onChange() {}, onLost: (what) => lost.push(what) });
  await session.ensureDetails(['i10']);
  session.setField('i10', 'description', 'Neu');
  Object.assign(direct.server, { applyThenFail: new ApiError('network', 'offline'), failLoad: new ApiError('network', 'offline') });
  await session.save();
  Object.assign(direct.server, { applyThenFail: null, failLoad: null, failDetails: new ApiError('forbidden') });
  session.undo();
  assert.equal((await session.save()).status, 'settled');
  assert.deepEqual(lost, [LOST({ unknown: ['i10'] })]);
  assert.deepEqual([session.lastLook.noted, session.lastLook.unsure], [true, true]);
});

test('Offener Ausgang an einem Detail-Feld, behalten: Bleibt die Auskunft aus, gibt es nichts zu melden – die Änderung geht einfach noch einmal hinaus', async () => {
  const { controller, server } = await descriptionLeftOpen();
  const again = reloadedTelling(server, controller.draft());
  server.failDetails = new ApiError('forbidden');
  assert.equal(await again.controller.lookUp(), true);
  assert.deepEqual(again.lost, []);
  assert.equal(again.controller.lastLook.noted, false);
  assert.deepEqual(fieldsOf(again.controller), [[['description', 'Alt', 'Neu']]]);
});

test('Offener Ausgang, Änderung zurückgenommen, und der neue Stand führt das Ticket nicht mehr: Die Karte sagt, dass die Änderung angekommen sein kann', async () => {
  const without = (backend, id) => { backend.data.issues = backend.data.issues.filter((issue) => issue.id !== id); };
  // Etwa: auf „erledigt“ gesetzt, und über der Ladegrenze lädt die Karte Erledigtes nicht mehr.
  const lost = [];
  const { controller, server } = await leftOpenWith((what) => lost.push(what), (ctrl) => ctrl.rename('i30', 'Umbenannt'));
  controller.undo();
  const draft = controller.draft();
  without(server, 30);
  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.deepEqual(lost, [LOST({ vanished: ['i30'] })]);
  // Ob sie ankam, weiß die Karte nicht: weder „alles stand schon da“ noch „nicht alles steht so da“ wäre gedeckt.
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [true, true]);
  assert.equal(controller.dirty, false);

  // Ebenso nach dem Neuladen beim Zurückholen des Entwurfs.
  const again = reloadedTelling(server, draft);
  assert.equal(again.restored, false);
  assert.deepEqual(again.lost, [LOST({ vanished: ['i30'], subjects: { i30: 'T30' } })]);
  assert.deepEqual([again.controller.lastLook.noted, again.controller.lastLook.unsure], [true, true]);

  // Wer die Änderung behalten hat, erfährt wie bisher, dass sie entfällt – und nichts doppelt.
  const kept = [];
  const other = await leftOpenWith((what) => kept.push(what), (ctrl) => ctrl.rename('i30', 'Umbenannt'));
  without(other.server, 30);
  assert.equal((await other.controller.save()).status, 'settled');
  assert.deepEqual(kept, [LOST({ lapsed: ['i30'] })]); // ob sie vorher ankam, ließ sich nicht klären
  assert.deepEqual([other.controller.lastLook.noted, other.controller.lastLook.unsure], [true, true]);
});

// Über der Ladegrenze lädt die Karte erledigte Tickets nicht: Der Server liefert sie nicht mehr.
function overLimit(server) {
  const { load } = server.io;
  server.io.load = async () => {
    const data = await load();
    const closed = (issue) => Boolean(data.statuses[issue.status_id]?.closed);
    return { ...data, closed_excluded: true, issues: data.issues.filter((issue) => !closed(issue)) };
  };
  return server;
}

// #30 wird erledigt und umbenannt; die Änderung kommt an, die Antwort geht verloren, das Nachsehen scheitert.
// Danach gilt die Ladegrenze: Der Server liefert das jetzt erledigte Ticket nicht mehr.
async function closedAndLeftOpen(onLost = () => {}) {
  const payload = standard();
  const server = withDetails(fakeServer(payload));
  const controller = createController({ payload, io: server.io, onChange() {}, onLost });
  await controller.ensureDetails(['i30']);
  assert.equal(controller.setField('i30', 'status_id', 5), 1);
  controller.rename('i30', 'Fertig');
  server.applyThenFail = new ApiError('network', 'offline');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.unsettled, true);
  assert.equal(server.data.issues.find((issue) => issue.id === 30).status_id, 5); // angekommen
  Object.assign(server, { applyThenFail: null, failLoad: null, asked: [] });
  return { controller, server: overLimit(server) };
}

test('Offener Ausgang, die behaltene Änderung hat das Ticket erledigt, und über der Ladegrenze lädt die Karte es nicht mehr: gespeichert, nicht entfallen', async () => {
  const lost = [];
  const { controller, server } = await closedAndLeftOpen((what) => lost.push(what));
  const draft = controller.draft();
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost, [LOST({ hidden: ['i30'] })]);
  // Es ist alles gespeichert: „Alles stand schon in Redmine“ bleibt wahr.
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [false, false]);
  assert.equal(controller.dirty, false);
  assert.deepEqual(server.asked, [[30]]); // die Karte hat nachgefragt, wie Redmine das Ticket jetzt führt

  // Ebenso nach dem Neuladen beim Zurückholen des Entwurfs: Auch dort fragt die Karte erst (restoreDraftSettled);
  // den Betreff des Tickets, das der geladene Stand nicht kennt, nennt die Auskunft.
  const again = [];
  const other = createController({ payload: await server.io.load(), io: server.io, onChange() {}, onLost: (what) => again.push(what) });
  assert.equal(await other.restoreDraftSettled(JSON.parse(JSON.stringify(draft))), false);
  assert.deepEqual(again, [LOST({ hidden: ['i30'], subjects: { i30: 'Fertig' } })]);
  assert.deepEqual([other.lastLook.noted, other.lastLook.unsure], [false, false]);
  // Ohne Nachfrage gilt nichts als gespeichert: Das Zurückholen allein (es wartet auf nichts) sagt „ungeklärt“.
  const unasked = [];
  const plain = createController({ payload: await server.io.load(), io: server.io, onChange() {}, onLost: (what) => unasked.push(what) });
  assert.equal(plain.restoreDraft(JSON.parse(JSON.stringify(draft))), false);
  assert.deepEqual(unasked, [LOST({ lapsed: ['i30'], subjects: { i30: 'T30' } })]);

  // Gibt es das Ticket in Redmine nicht mehr (jemand hat es inzwischen gelöscht), bleibt offen, ob die Änderung noch ankam.
  const gone = [];
  const deleted = await closedAndLeftOpen((what) => gone.push(what));
  deleted.server.io.details = async () => ({ issues: {} });
  assert.equal((await deleted.controller.save()).status, 'settled');
  assert.deepEqual(gone, [LOST({ lapsed: ['i30'] })]);
  assert.deepEqual([deleted.controller.lastLook.noted, deleted.controller.lastLook.unsure], [true, true]);

  // Ist die Auskunft nicht zu erreichen, bleibt der Ausgang offen: Die Karte behauptet nichts.
  const dark = await closedAndLeftOpen();
  dark.server.failDetails = new ApiError('network', 'offline');
  assert.equal((await dark.controller.save()).status, 'failed');
  assert.equal(dark.controller.unsettled, true);
  // Sagt sie klar ab, ist nichts belegt.
  const refused = [];
  const denied = await closedAndLeftOpen((what) => refused.push(what));
  denied.server.failDetails = new ApiError('forbidden', 'Nein');
  assert.equal((await denied.controller.save()).status, 'settled');
  assert.deepEqual(refused, [LOST({ lapsed: ['i30'] })]);
});

test('Offener Ausgang: Was mit einem eigenen Löschen verschwand oder gar nicht hinausging, gilt nicht als „kann angekommen sein“', async () => {
  // #21 umbenannt und #20 samt #21 gelöscht: Die Umbenennung ging nicht hinaus (siehe toRequest), das Löschen kam an.
  const lost = [];
  const { controller } = await leftOpenWith((what) => lost.push(what), (ctrl) => {
    ctrl.rename('i21', 'Kind');
    ctrl.remove('i20');
  });
  controller.undo();
  controller.undo();
  const draft = controller.draft();
  assert.deepEqual(draft.inDoubt.edits, {}); // auch der Entwurf merkt sich nur, was hinausging
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost, [LOST({ deleted: ['i20'] })]);
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [true, false]);
});

test('Entwurf wiederhergestellt, dann nachgesehen: Was beide zu melden haben, steht in einer Meldung – die Oberfläche zeigt nur die letzte', async () => {
  const { controller, server } = setup();
  withDetails(server);
  await controller.ensureDetails(['i10']);
  controller.setField('i10', 'description', 'Neu');
  controller.move('i21', 'i10');
  Object.assign(server, { applyThenFail: new ApiError('network', 'offline'), failLoad: new ApiError('network', 'offline') });
  assert.equal((await controller.save()).status, 'failed');
  Object.assign(server, { applyThenFail: null, failLoad: null });
  controller.undo();
  controller.undo();
  const draft = controller.draft();
  server.data.issues = server.data.issues.filter((issue) => issue.id !== 20); // das frühere Oberticket von 21 ist inzwischen gelöscht

  const again = reloadedTelling(server, draft);
  assert.deepEqual(again.lost, [LOST({ stuck: [{ key: 'i21', parent: 20 }] })]);
  server.failDetails = new ApiError('forbidden');
  assert.equal(await again.controller.lookUp(), true);
  assert.deepEqual(again.lost.at(-1), LOST({ stuck: [{ key: 'i21', parent: 20 }], unknown: ['i10'] }));
  // Etwas steht sicher anders da (der Umzug): Das ist mehr als „ungeklärt“.
  assert.deepEqual([again.controller.lastLook.noted, again.controller.lastLook.unsure], [true, false]);
});

// --- Nachsehen nach dem Wiederherstellen: Die Rückstellung bleibt, und die Oberfläche erfährt davon ---

test('Nachsehen nach dem Wiederherstellen: „Rückgängig“ nimmt die Rückstellung des angekommenen Werts nicht wieder weg', async () => {
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  const again = reloaded(server, controller.draft());
  assert.equal(await again.controller.lookUp(), true);
  const reset = [[['description', 'Neu', 'Alt']]];
  assert.deepEqual(fieldsOf(again.controller), reset);
  // Der Verlauf beginnt mit der Rückstellung neu: Es gibt keinen Schritt davor, zu dem „Rückgängig“ zurückginge –
  // sonst stünde wieder „nichts zu speichern“ da, und der angekommene Wert bliebe still in Redmine.
  assert.equal(again.controller.can.undo().ok, false);
  again.controller.undo();
  assert.deepEqual(fieldsOf(again.controller), reset);
  assert.equal(again.controller.dirty, true);

  // Ebenso, wenn die Änderung behalten wurde und schon angekommen ist: „Rückgängig“ holt sie nicht als offene zurück.
  const kept = await descriptionLeftOpen();
  kept.controller.rename('i30', 'Umbenannt');
  const other = reloaded(kept.server, kept.controller.draft());
  assert.equal(other.restored, true);
  assert.equal(await other.controller.lookUp(), true);
  assert.deepEqual(fieldsOf(other.controller), [[['subject', 'T30', 'Umbenannt']]]);
  assert.equal(other.controller.can.undo().ok, false);
  other.controller.undo();
  assert.deepEqual(fieldsOf(other.controller), [[['subject', 'T30', 'Umbenannt']]]);
});

test('Nachsehen nach dem Wiederherstellen: Am Ende erfährt die Oberfläche davon – ob es gelang oder nicht', async () => {
  // Gelungen: Die Meldung kommt, wenn die Rückstellung schon in der Änderungsliste steht und nichts mehr offen ist.
  const { controller, server } = await descriptionLeftOpen();
  controller.undo();
  let watch = null; // erst ab dem Nachsehen: Das Wiederherstellen meldet sich selbst
  const again = reloadedTelling(server, controller.draft(), (reason) => watch?.(reason));
  const seen = [];
  watch = (reason) => { if (reason !== 'busy') seen.push([reason, fieldsOf(again.controller), again.controller.outcomeOpen]); }; // 'busy': es läuft
  assert.equal(await again.controller.lookUp(), true);
  assert.deepEqual(seen, [['edit', [[['description', 'Neu', 'Alt']]], false]]);

  // Gescheitert: Auch dann – die Schaltflächen hängen daran, ob gerade nachgesehen wird.
  const failing = await descriptionLeftOpen();
  failing.controller.undo();
  watch = null;
  const offline = reloadedTelling(failing.server, failing.controller.draft(), (reason) => watch?.(reason));
  const reasons = [];
  watch = (reason) => { if (reason !== 'busy') reasons.push([reason, offline.controller.outcomeOpen]); };
  failing.server.failDetails = new ApiError('network', 'offline');
  assert.equal(await offline.controller.lookUp(), false);
  assert.deepEqual(reasons, [['edit', true]]);
});

// --- Nachsehen, während Redmine noch am Speichern arbeitet ---

test('Nachsehen, während Redmine noch am letzten Speichern arbeitet: Nichts wird übernommen, der Ausgang bleibt offen, und das Speichern nennt den Grund', async () => {
  const { controller, server } = setup();
  const before = structuredClone(server.data);
  add(controller, 'i10', 'Neu');
  // Die Antwort geht verloren (etwa: Zeitüberschreitung auf dem Weg), Redmine arbeitet aber weiter. Wer jetzt ohne
  // settle lädt, sähe den Stand von vorher – das neue Ticket gälte als nicht angekommen und ginge noch einmal hinaus.
  server.applyThenFail = new ApiError('network', 'Zeitüberschreitung');
  server.working = before;
  const cut = await controller.save();
  assert.equal(cut.status, 'failed');
  // Nachgesehen wird mit settle=1 – und solange Redmine arbeitet, von selbst wieder, aber nicht endlos.
  assert.deepEqual(server.asks, Array.from({ length: 12 }, () => ({ settle: true })));
  assert.equal(controller.unsettled, true);
  assert.equal(controller.lookError.kind, 'busy');
  assert.equal(controller.payload.issues.length, before.issues.length); // nichts übernommen
  assert.deepEqual(controller.pending().map((change) => change.kind), ['create']);
  server.applyThenFail = null;

  // „Speichern“ sieht zuerst nach – solange Redmine arbeitet, geht nichts hinaus.
  const again = await controller.save();
  assert.deepEqual([again.status, again.error.kind], ['failed', 'busy']);
  assert.equal(server.calls.length, 1);
  assert.equal(controller.unsettled, true);
  assert.deepEqual(controller.pending().map((change) => change.kind), ['create']);

  // Redmine ist fertig: Jetzt findet das Nachsehen das Ticket, und nichts entsteht doppelt.
  server.working = null;
  assert.equal((await controller.save()).status, 'settled');
  assert.equal(controller.lookError, null);
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10]]);
  assert.equal(controller.dirty, false);
});

test('Entwurf mit offenem Ausgang, während Redmine noch arbeitet: Er kommt erst zurück, wenn Redmine fertig ist – gemessen am frischen Stand', async () => {
  const { controller, server } = setup();
  const before = structuredClone(server.data);
  add(controller, 'i10', 'Neu');
  server.applyThenFail = new ApiError('network', 'Zeitüberschreitung');
  server.failLoad = new ApiError('network', 'offline');
  assert.equal((await controller.save()).status, 'failed');
  const draft = JSON.parse(JSON.stringify(controller.draft()));
  Object.assign(server, { applyThenFail: null, failLoad: null, asks: [] });

  // Die Seite lädt neu, während Redmine noch arbeitet: Sie zeigt den Stand von vorher.
  server.working = before;
  const changes = [];
  const page = createController({ payload: await server.io.load(), io: server.io, onChange: (reason) => changes.push(reason), pause: atOnce });
  page.hold('rules.draft_pending');
  assert.equal(await page.restoreDraftSettled(draft), null);
  assert.equal(page.lookError.kind, 'busy');
  assert.deepEqual(page.pending(), []); // nichts zurückgeholt
  assert.equal(page.locked, 'rules.draft_pending'); // über den Entwurf ist noch nicht entschieden
  assert.deepEqual(server.asks.at(-1), { settle: true });

  // Ebenso, wenn sich gerade nicht nachsehen lässt.
  server.failLoad = new ApiError('network', 'offline');
  assert.equal(await page.restoreDraftSettled(draft), null);
  assert.equal(page.lookError.kind, 'network');
  assert.equal(page.locked, 'rules.draft_pending');
  server.failLoad = null;

  // Redmine ist fertig: Der Entwurf wird am frischen Stand gemessen – das Ticket steht schon da, nichts bleibt zu tun.
  server.working = null;
  assert.equal(await page.restoreDraftSettled(draft), false);
  assert.equal(page.lookError, null);
  assert.equal(page.locked, null);
  assert.ok(page.payload.issues.some((issue) => issue.id === 101)); // die Karte zeigt den frischen Stand
  assert.equal(page.tree.nodes.has('i101'), true);
  assert.equal(page.dirty, false);
  assert.deepEqual(madeBy(server), [[101, 'Neu', 10]]);

  // Zum Vergleich, warum das nötig ist: Am Stand von vorher gemessen, gälte das Ticket als nicht angekommen.
  const naive = createController({ payload: structuredClone(before), io: server.io, onChange() {} });
  assert.equal(naive.restoreDraft(draft), true);
  assert.deepEqual(naive.pending().map((change) => change.kind), ['create']);

  // Ein Entwurf ohne offenen Ausgang braucht kein Nachsehen.
  const plain = createController({ payload: standard(), io: server.io, onChange() {} });
  plain.rename('i30', 'Anders');
  const simple = JSON.parse(JSON.stringify(plain.draft()));
  const asked = server.asks.length;
  const other = createController({ payload: standard(), io: server.io, onChange() {} });
  assert.equal(await other.restoreDraftSettled(simple), true);
  assert.equal(server.asks.length, asked);
});

