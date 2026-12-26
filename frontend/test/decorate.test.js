// Gestalten im Controller: Astfarbe, Symbole und Rahmen laufen durch Verlauf,
// Änderungsliste, Entwurf und das Speichern der Anordnung – gegen einen nachgebauten Server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { saveDraft, loadDraft } from '../src/state/draft.js';
import { I, standard } from './fixtures.js';

const D = (extra = {}) => ({ parent: null, pos: null, side: null, rank: null, ...extra });
const E = (parent, extra = {}) => ({ parent, pos: null, side: null, rank: null, ...extra });
const FRAME = (extra = {}) => ({ label: '', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'], ...extra });

// Standard-Karte: 10 ─ 11 ─ 12 …, 30, 20 ─ 21 (siehe fixtures.js).
function setup({ nodes = {}, frames = [], can_save = true, now = undefined, layoutChunk = undefined } = {}) {
  const payload = { ...standard(), ...(now ? { now } : {}), layout: { can_save, nodes, frames } };
  // createRejects: { [Schlüssel eines neuen Tickets]: Ausgang } – dieses Anlegen lehnt der Server ab.
  const server = { data: structuredClone(payload), bodies: [], loads: [], nextId: 101, nextFrame: 1, rejects: {}, frameRejects: {}, createRejects: {}, verdict: null, stamp: {} };
  const io = {
    async token() { return 'tok'; },
    async load(options) {
      server.loads.push(options ?? null);
      if (server.loadFails) throw new ApiError('network', 'nicht erreichbar');
      // Wer nachsieht (settle), bekommt keinen Stand, solange das letzte Speichern noch läuft.
      if (server.busy && options?.settle) return { busy: true };
      return structuredClone(server.data);
    },
    async apply(body) {
      server.bodies.push(structuredClone(body));
      if (body.layout && server.failNext) { // die Anfrage kommt nicht an
        server.failNext = false;
        throw new ApiError('network', 'Verbindung abgebrochen');
      }
      const results = body.changes.map((change) => {
        if (server.createRejects[change.key]) return { key: change.key, ...server.createRejects[change.key] };
        if (change.op === 'update') { // Umhängen: Oberticket und Projekt wie gesendet
          Object.assign(server.data.issues.find((issue) => issue.id === change.id), change.attrs, { updated_on: '2026-12-21T11:00:00Z' });
          return { key: `i${change.id}`, status: 'updated' };
        }
        const id = server.nextId++;
        server.data.issues.push(I(id, { subject: change.attrs.subject, parent_id: change.attrs.parent_id ?? null }));
        return { key: change.key, status: 'created', id };
      });
      if (!body.layout) return { results, data: structuredClone(server.data) };
      if (server.verdict) return { results, layout: server.verdict, data: structuredClone(server.data) };

      const stored = server.data.layout.nodes;
      for (const [key, entry] of Object.entries(body.layout.nodes)) {
        if (server.rejects[key]) continue;
        const row = { ...(stored[key] ?? D()) };
        if (entry === null) Object.assign(row, D());
        else {
          const { color, icons, ...place } = entry;
          if ('color' in entry) row.color = color;
          if ('icons' in entry) row.icons = icons;
          if (Object.keys(place).length > 1) Object.assign(row, row.parent === place.parent ? {} : D(), place);
        }
        if (row.pos == null && row.side == null && row.rank == null) row.parent = null;
        if (row.color == null) delete row.color;
        if (!row.icons?.length) delete row.icons;
        if (row.parent == null && !('color' in row) && !('icons' in row)) delete stored[key];
        else stored[key] = row;
      }
      const layout = { status: 'saved', saved: Object.keys(body.layout.nodes).length - Object.keys(server.rejects).length, rejected: { ...server.rejects } };
      if (body.layout.frames) {
        const created = {};
        const rejected = { ...server.frameRejects };
        for (const [key, frame] of Object.entries(body.layout.frames)) {
          if (server.frameRejects[key]) continue;
          if (key[0] === 'x') {
            const id = server.nextFrame++;
            server.data.layout.frames.push({ id, ...frame, ...server.stamp }); // stamp: { by, at }, wie ein neuerer Server sie nennt
            created[key] = `f${id}`;
          } else {
            const index = server.data.layout.frames.findIndex((item) => `f${item.id}` === key);
            if (index < 0) rejected[key] = 'unknown'; // wie der echte Server: Diesen Rahmen gibt es (für die Person) nicht
            else if (frame === null) server.data.layout.frames.splice(index, 1);
            else server.data.layout.frames[index] = { id: server.data.layout.frames[index].id, ...frame, ...server.stamp };
          }
        }
        layout.frames = { saved: Object.keys(body.layout.frames).length - Object.keys(rejected).length, rejected, created };
      }
      if (server.loseNext) { // der Server hat gespeichert, die Antwort kommt nicht an
        server.loseNext = false;
        throw new ApiError('network', 'Verbindung abgebrochen');
      }
      return { results, layout, data: structuredClone(server.data) };
    },
  };
  const changes = [];
  const controller = createController({ payload, io, onChange: (reason) => changes.push(reason), pause: async () => {}, ...(layoutChunk ? { layoutChunk } : {}) });
  return { controller, server, changes, io };
}
const layoutLine = (controller) => controller.pending().find((change) => change.kind === 'layout') ?? null;
const sent = (server) => server.bodies.filter((body) => body.layout).map((body) => body.layout);

test('Astfarbe setzen ist ein Schritt im Verlauf, zählt als Anordnung und lässt sich zurücknehmen', () => {
  const { controller, changes } = setup();
  assert.deepEqual(controller.decorOf('i10'), { color: null, icons: [] });
  assert.equal(controller.setColor(['i10', 'i11'], 'red'), true);
  assert.deepEqual(controller.decorOf('i11'), { color: 'red', icons: [] });
  assert.equal(controller.branchColorOf('i12'), 'red'); // vererbt
  assert.equal(controller.branchColorOf('i30'), null);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 2, ready: 2, frames: 0 });
  assert.equal(controller.dirty, true);
  assert.deepEqual(changes, ['edit']);
  assert.equal(controller.setColor(['i10'], 'red'), false); // nichts Neues
  controller.undo();
  assert.deepEqual(controller.decorOf('i10'), { color: null, icons: [] });
  assert.equal(layoutLine(controller), null);
  controller.redo();
  assert.equal(controller.decorOf('i10').color, 'red');
});

test('Symbole umschalten und leeren; das vierte Symbol ist gesperrt und nennt den Grund', () => {
  const { controller } = setup({ nodes: { i10: D({ icons: ['flag', 'star', 'pin'] }) } });
  assert.deepEqual(controller.can.icon(['i10'], 'check'), { ok: false, reason: 'rules.icons_full' });
  assert.equal(controller.toggleIcon(['i10'], 'check'), false);
  assert.deepEqual(controller.can.icon(['i10'], 'flag'), { ok: true }); // abwählen geht
  assert.deepEqual(controller.can.icon(['i10', 'i11'], 'check'), { ok: true });
  assert.equal(controller.toggleIcon(['i10', 'i11'], 'check'), true);
  assert.deepEqual([controller.decorOf('i10').icons, controller.decorOf('i11').icons], [['flag', 'star', 'pin'], ['check']]);
  assert.equal(controller.clearIcons(['i10', 'i11']), true);
  assert.deepEqual([controller.decorOf('i10').icons, controller.decorOf('i11').icons], [[], []]);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 1, ready: 1, frames: 0 }); // i11 steht wieder wie geladen
});

test('Gestalten geht an der Mitte und an Projektknoten, nicht an Gelöschtem oder Unbekanntem; auch in einer Gruppen-Sicht', () => {
  const { controller } = setup();
  assert.deepEqual(controller.can.decorate(['p1', 'p2', 'i10']), { ok: true });
  assert.deepEqual(controller.can.decorate([]), { ok: false, reason: 'rules.nothing_selected' });
  assert.deepEqual(controller.can.decorate(['i999']), { ok: false, reason: 'rules.removed' });
  controller.remove('i30');
  assert.deepEqual(controller.can.decorate(['i10', 'i30']), { ok: false, reason: 'rules.removed' });
  assert.equal(controller.setColor(['i10', 'i30'], 'red'), false);
  controller.setGrouped(true);
  assert.deepEqual(controller.can.decorate(['i10']), { ok: true });
  assert.deepEqual(controller.can.frame(['i10']), { ok: false, reason: 'rules.grouped' });
  assert.equal(controller.addFrame({ kind: 'branch', nodes: ['i10'] }), null);
});

test('Speichern schickt Farben und Symbole mit der Anordnung; ein Knoten mit beidem zählt einmal', async () => {
  const { controller, server } = setup({ nodes: { i11: E('i10', { pos: [80, 20] }) } });
  controller.setColor(['i11', 'p1'], 'teal');
  controller.toggleIcon(['i11'], 'flag');
  controller.place('i11', { pos: [90, 10] });
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 2, ready: 2, frames: 0 });
  const summary = await controller.save();
  assert.deepEqual(summary, { status: 'saved', saved: 0, failed: 0, gone: 0, layout: 'saved', layoutRejected: 0, layoutInvalid: 0 });
  assert.deepEqual(sent(server), [{ nodes: { i11: { parent: 'i10', pos: [90, 10], color: 'teal', icons: ['flag'] }, p1: { color: 'teal' } } }]);
  assert.deepEqual([controller.overlay.decor, controller.overlay.layout], [{}, {}]);
  assert.deepEqual(controller.decorOf('i11'), { color: 'teal', icons: ['flag'] }); // jetzt aus dem gespeicherten Stand
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [90, 10] }));
  assert.equal(controller.dirty, false);
});

test('Ein neues Ticket nimmt Farbe, Symbol und Rahmen mit: erst das Ticket, dann die Anordnung unter seiner Nummer', async () => {
  const { controller, server } = setup();
  const key = controller.beginCreate('i10');
  controller.commitCreate('Neu');
  controller.setColor([key], 'pink');
  const frame = controller.addFrame({ kind: 'nodes', nodes: [key, 'i30'] });
  assert.equal(frame, 'x1');
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 2, ready: 0, frames: 1 }); // wartet auf die Nummer
  const summary = await controller.save();
  assert.equal(summary.layout, 'saved');
  assert.deepEqual(sent(server), [{ nodes: { i101: { color: 'pink' } }, frames: { x1: FRAME({ nodes: ['i101', 'i30'] }) } }]);
  assert.deepEqual(controller.decorOf('i101'), { color: 'pink', icons: [] });
  assert.deepEqual(controller.frames(), [{ key: 'f1', ...FRAME({ nodes: ['i101', 'i30'] }) }]);
  assert.deepEqual([controller.overlay.decor, controller.overlay.frames], [{}, {}]);
  assert.equal(controller.dirty, false);
});

test('„Neu anordnen“ lässt Farben und Symbole stehen; zusammen mit einer neuen Farbe geht ein Eintrag hinaus', async () => {
  const { controller, server } = setup({ nodes: { i11: E('i10', { pos: [80, 20], color: 'red' }), i30: D({ icons: ['pin'] }), i12: E('i11', { rank: 0 }) } });
  assert.equal(controller.resetLayout(), true);
  assert.equal(controller.decorOf('i11').color, 'red');
  assert.deepEqual(controller.decorOf('i30').icons, ['pin']);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 2, ready: 2, frames: 0 }); // i11 und i12; i30 hat keinen Platz
  controller.setColor(['i11'], 'green');
  await controller.save();
  assert.deepEqual(sent(server), [{ nodes: { i11: { parent: 'i10', pos: null, side: null, rank: null, color: 'green' }, i12: null } }]);
  assert.equal(controller.layoutEntry('i11'), null);
  assert.deepEqual(controller.decorOf('i11'), { color: 'green', icons: [] });
  assert.equal(controller.dirty, false);
  assert.deepEqual(controller.can.resetLayout(), { ok: false, reason: 'rules.nothing_arranged' });
});

test('Rahmen anlegen, beschriften, umfärben und entfernen – jeder Schritt lässt sich zurücknehmen', async () => {
  const { controller, server } = setup({ frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f4']);
  const key = controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  assert.equal(controller.updateFrame(key, { label: 'Phase 1', color: 'green' }), true);
  assert.equal(controller.updateFrame('f4', { label: 'Neu' }), true);
  assert.equal(controller.updateFrame('f4', { label: 'Neu' }), false);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 2, ready: 2, frames: 2 });
  controller.undo();
  assert.equal(controller.frames()[0].label, 'Alt');
  controller.redo();
  await controller.save();
  assert.deepEqual(sent(server), [{ nodes: {}, frames: { x1: { label: 'Phase 1', color: 'green', kind: 'branch', nodes: ['i11'] }, f4: FRAME({ label: 'Neu' }) } }]);
  assert.deepEqual(controller.frames().map((frame) => [frame.key, frame.label]), [['f4', 'Neu'], ['f1', 'Phase 1']]);
  assert.equal(controller.dirty, false);

  assert.equal(controller.removeFrame('f4'), true);
  assert.equal(controller.removeFrame('f404'), false);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f1']);
  await controller.save();
  assert.deepEqual(sent(server)[1], { nodes: {}, frames: { f4: null } });
  assert.deepEqual(server.data.layout.frames.map((frame) => frame.id), [1]);
});

test('Ein Rahmen, der zu voll würde, wird eigens gezählt – weder „gibt es nicht mehr“ noch „unbrauchbar“', async () => {
  const { controller, server } = setup({ frames: [{ id: 4, ...FRAME() }] });
  controller.updateFrame('f4', { label: 'X' });
  controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  server.frameRejects = { f4: 'full', x1: 'unknown' };
  const summary = await controller.save();
  assert.deepEqual([summary.layout, summary.layoutRejected, summary.layoutInvalid], ['saved', 2, 0]);
  assert.deepEqual([summary.framesRejected, summary.framesInvalid, summary.framesFull], [2, 0, 1]);
  assert.deepEqual(controller.overlay.frames, {});
  assert.equal(controller.dirty, false);
});

test('Was der Server nicht annimmt, fällt aus der Auflage und wird gezählt', async () => {
  const { controller, server } = setup({ frames: [{ id: 4, ...FRAME() }] });
  controller.setColor(['i10', 'i30'], 'red');
  controller.updateFrame('f4', { label: 'X' });
  controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  server.rejects = { i30: 'unknown' };
  server.frameRejects = { f4: 'unknown', x1: 'invalid' };
  const summary = await controller.save();
  assert.deepEqual([summary.layout, summary.layoutRejected, summary.layoutInvalid], ['saved', 3, 1]);
  assert.deepEqual([summary.framesRejected, summary.framesInvalid], [2, 1]); // davon Rahmen
  assert.deepEqual([controller.overlay.decor, controller.overlay.frames], [{}, {}]);
  assert.equal(controller.decorOf('i10').color, 'red');
  assert.equal(controller.decorOf('i30').color, null);
  assert.deepEqual(controller.frames().map((frame) => [frame.key, frame.label]), [['f4', '']]);
});

test('Antwortet der Server ohne Angaben zu den Rahmen, bleibt deren Änderung stehen', async () => {
  const { controller, server } = setup();
  controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  server.verdict = { status: 'saved', saved: 0, rejected: {} };
  assert.equal((await controller.save()).layout, 'saved');
  assert.deepEqual(Object.keys(controller.overlay.frames), ['x1']);
  assert.equal(controller.dirty, true);
});

test('Ohne das Recht bleibt Gestalten für die Sitzung: nichts zählt als Änderung, nichts wird gesendet, nichts geht in den Entwurf', async () => {
  const { controller, server } = setup({ can_save: false });
  assert.equal(controller.setColor(['i10'], 'red'), true);
  assert.equal(controller.addFrame({ kind: 'branch', nodes: ['i10'] }), 'x1');
  assert.equal(controller.decorOf('i10').color, 'red');
  assert.equal(controller.frames().length, 1);
  assert.equal(layoutLine(controller), null);
  assert.equal(controller.dirty, false);
  assert.equal((await controller.save()).status, 'nothing');
  assert.deepEqual(server.bodies, []);
  const { overlay } = controller.draft();
  assert.deepEqual([overlay.decor, overlay.frames], [{}, {}]);
});

test('Die Zeile „Anordnung“ verwerfen nimmt auch Farben, Symbole und Rahmen zurück', () => {
  const { controller } = setup({ frames: [{ id: 4, ...FRAME() }] });
  controller.setColor(['i10'], 'red');
  controller.removeFrame('f4');
  controller.place('i11', { pos: [80, 20] });
  assert.equal(layoutLine(controller).count, 3);
  assert.equal(controller.discard(layoutLine(controller)), true);
  assert.equal(layoutLine(controller), null);
  assert.equal(controller.decorOf('i10').color, null);
  assert.equal(controller.frames().length, 1);
  assert.equal(controller.layoutEntry('i11'), null);
});

test('Der Entwurf bringt Farben und Rahmen zurück; ein Entwurf nur mit Gestaltung zählt', () => {
  const first = setup();
  first.controller.setColor(['i10'], 'red');
  first.controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  const saved = structuredClone(first.controller.draft());
  const second = setup();
  assert.equal(second.controller.restoreDraft(saved), true);
  assert.equal(second.controller.decorOf('i10').color, 'red');
  assert.deepEqual(second.controller.frames().map((frame) => frame.key), ['x1']);
  assert.equal(second.controller.addFrame({ kind: 'branch', nodes: ['i12'] }), 'x2'); // zählt weiter
});

test('Ein gelöschtes Ticket verschwindet aus seinen Rahmen, ein Rahmen ohne Mitglieder verschwindet', async () => {
  const { controller, server } = setup();
  const key = controller.beginCreate('i10');
  controller.commitCreate('Neu');
  controller.addFrame({ kind: 'branch', nodes: [key] });
  controller.addFrame({ kind: 'nodes', nodes: [key, 'i30'] });
  controller.undo(); controller.undo(); controller.undo(); // das neue Ticket gibt es nicht mehr …
  controller.redo(); // … und wieder
  controller.addFrame({ kind: 'branch', nodes: [key] });
  controller.addFrame({ kind: 'nodes', nodes: [key, 'i30'] });
  controller.remove(key); // ein neues Ticket verschwindet beim Löschen ganz
  assert.deepEqual(controller.frames().map((frame) => frame.nodes), [['i30']]);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 1, ready: 1, frames: 1 });
  await controller.save();
  assert.deepEqual(sent(server), [{ nodes: {}, frames: { x2: FRAME({ nodes: ['i30'] }) } }]);
});

// --- Offener Ausgang: Die Antwort auf das Speichern der Anordnung geht verloren ---

test('Geht die Antwort auf das Speichern verloren, sieht die Karte nach: Ein angekommener neuer Rahmen entsteht nicht doppelt', async () => {
  const { controller, server } = setup();
  controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  controller.setColor(['i10'], 'red');
  server.loseNext = true;
  const first = await controller.save();
  // Alles ist angekommen – also gilt das Speichern als gelungen.
  assert.deepEqual([first.status, first.layout], ['saved', 'saved']);
  assert.deepEqual(controller.frames().map((frame) => [frame.key, frame.label]), [['f1', 'Phase 1']]);
  assert.equal(controller.decorOf('i10').color, 'red');
  assert.equal(controller.dirty, false);
  const bodies = server.bodies.length;
  assert.equal((await controller.save()).status, 'nothing');
  assert.equal(server.bodies.length, bodies);
  assert.equal(server.data.layout.frames.length, 1);
});

test('Ist der Server danach nicht zu erreichen, wird vor dem nächsten Senden nachgesehen', async () => {
  const { controller, server } = setup();
  controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  server.loseNext = true;
  server.loadFails = true;
  const first = await controller.save();
  assert.deepEqual([first.status, first.layout], ['failed', 'failed']);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['x1']); // steht weiter als ungespeichert da
  // Die Person beschriftet inzwischen um. Solange nicht nachgesehen werden kann, wird nichts gesendet.
  controller.updateFrame('x1', { label: 'Phase 2' });
  const bodies = server.bodies.length;
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(server.bodies.length, bodies);
  // Wieder erreichbar: Der angekommene Rahmen wird erkannt, nur die neue Beschriftung geht noch hinaus.
  server.loadFails = false;
  const third = await controller.save();
  assert.deepEqual([third.status, third.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1).frames, { f1: FRAME({ label: 'Phase 2' }) });
  assert.deepEqual(server.data.layout.frames.map((frame) => [frame.id, frame.label]), [[1, 'Phase 2']]);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f1']);
  assert.equal(controller.dirty, false);
});

test('Offener Ausgang bei einem neuen Rahmen, danach zurückgenommen: Die Karte gilt weiter als ungespeichert', async () => {
  const { controller, server } = setup();
  controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  server.loseNext = true;
  server.loadFails = true;
  await controller.save();
  controller.undo();
  assert.deepEqual(controller.frames(), []);
  assert.equal(controller.outcomeOpen, true);
  assert.equal(controller.dirty, true); // der Rahmen steht vielleicht schon in Redmine
});

// Ein neuer Rahmen geht hinaus; die Antwort geht verloren, und auch das Nachsehen scheitert.
async function frameLeftOpen({ arrives = true } = {}) {
  const context = setup();
  context.controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  context.server[arrives ? 'loseNext' : 'failNext'] = true;
  context.server.loadFails = true;
  const first = await context.controller.save();
  assert.deepEqual([first.status, first.layout], ['failed', 'failed']);
  assert.equal(context.server.data.layout.frames.length, arrives ? 1 : 0);
  context.server.loadFails = false;
  return context;
}
// Die Seite lädt neu: ein neuer Controller auf dem Stand des Servers, der den Entwurf aus der Ablage zurückholt.
function reloadedWith(server, io, draft) {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)) };
  saveDraft(storage, '7:alpha', { ...draft, stamp: 1 });
  const controller = createController({ payload: structuredClone(server.data), io, onChange() {} });
  return { controller, restored: controller.restoreDraft(loadDraft(storage, '7:alpha')) };
}

test('Offener Ausgang bei einem neuen Rahmen, danach wieder entfernt: Das nächste Speichern entfernt den angekommenen Rahmen aus Redmine', async () => {
  const { controller, server } = await frameLeftOpen();
  controller.undo();
  assert.deepEqual(controller.frames(), []);
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1).frames, { f1: null });
  assert.deepEqual(server.data.layout.frames, []);
  assert.deepEqual([controller.frames(), controller.dirty, controller.outcomeOpen], [[], false, false]);
});

test('Offener Ausgang bei einem neuen Rahmen: Der Entwurf trägt den Vermerk, auch wenn der Rahmen wieder entfernt ist', async () => {
  const { controller } = await frameLeftOpen();
  assert.deepEqual(controller.draft().inDoubt.frames, { sent: { x1: FRAME({ label: 'Phase 1' }) }, known: [] });
  controller.undo();
  assert.deepEqual(controller.draft().inDoubt.frames, { sent: { x1: FRAME({ label: 'Phase 1' }) }, known: [] });
  assert.deepEqual(controller.draft().overlay.frames, {});
});

test('Offener Ausgang bei einem neuen Rahmen, wieder entfernt, neu geladen, Entwurf wiederhergestellt: Der angekommene Rahmen wird beim Speichern entfernt', async () => {
  const { controller, server, io } = await frameLeftOpen();
  controller.undo();
  const again = reloadedWith(server, io, controller.draft());
  assert.equal(again.restored, true);
  // Der Rahmen steht in Redmine, die Person wollte ihn nicht mehr: Er ist zum Entfernen vorgemerkt.
  assert.deepEqual(again.controller.frames(), []);
  assert.deepEqual(layoutLine(again.controller), { kind: 'layout', count: 1, ready: 1, frames: 1 });
  const summary = await again.controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(server.data.layout.frames, []);
  assert.equal(again.controller.dirty, false);
});

test('Offener Ausgang bei einem neuen Rahmen, behalten, neu geladen, Entwurf wiederhergestellt: Der angekommene Rahmen entsteht nicht doppelt', async () => {
  const { controller, server, io } = await frameLeftOpen();
  const again = reloadedWith(server, io, controller.draft());
  assert.equal(again.restored, false); // alles steht schon da
  assert.deepEqual(again.controller.frames().map((frame) => [frame.key, frame.label]), [['f1', 'Phase 1']]);
  assert.equal((await again.controller.save()).status, 'nothing');
  assert.equal(server.data.layout.frames.length, 1);

  // Kam er nicht an und wurde entfernt, gibt es nichts zu tun; kam er nicht an und blieb, geht er wieder hinaus.
  const never = await frameLeftOpen({ arrives: false });
  never.controller.undo();
  const none = reloadedWith(never.server, never.io, never.controller.draft());
  assert.deepEqual([none.restored, none.controller.dirty, none.controller.frames()], [false, false, []]);
  const pending = await frameLeftOpen({ arrives: false });
  const still = reloadedWith(pending.server, pending.io, pending.controller.draft());
  assert.deepEqual([still.restored, still.controller.frames().map((frame) => frame.key)], [true, ['x1']]);
});

test('Offener Ausgang bei einem neuen Rahmen, und eines seiner Tickets ist danach nicht mehr geladen: Der angekommene Rahmen entsteht nicht doppelt', async () => {
  // Der Server nennt zu einem Rahmen nur die Mitglieder, die er lädt: Ticket 30 ist inzwischen gelöscht
  // (oder nicht mehr sichtbar, oder über der Ladegrenze erledigt).
  const without30 = (target) => {
    target.data.issues = target.data.issues.filter((issue) => issue.id !== 30);
    for (const frame of target.data.layout.frames) frame.nodes = frame.nodes.filter((key) => key !== 'i30');
  };
  const { controller, server } = await frameLeftOpen();
  without30(server);
  const summary = await controller.save();
  assert.equal(summary.status, 'settled'); // nur nachgesehen: Der Rahmen stand schon da
  assert.deepEqual(sent(server).length, 1); // nichts ging ein zweites Mal hinaus
  assert.deepEqual(server.data.layout.frames.map((frame) => [frame.id, frame.nodes]), [[1, ['i10']]]);
  assert.deepEqual([controller.frames().map((frame) => frame.key), controller.dirty, controller.outcomeOpen], [['f1'], false, false]);

  // Ebenso nach dem Neuladen beim Zurückholen des Entwurfs.
  const other = await frameLeftOpen();
  const draft = other.controller.draft();
  without30(other.server);
  const again = reloadedWith(other.server, other.io, draft);
  assert.deepEqual([again.restored, again.controller.frames().map((frame) => frame.key), again.controller.dirty], [false, ['f1'], false]);

  // Und wer ihn inzwischen wieder entfernt hat, wird ihn auch dann los.
  const undone = await frameLeftOpen();
  undone.controller.undo();
  without30(undone.server);
  const removed = await undone.controller.save();
  assert.deepEqual([removed.status, removed.layout], ['saved', 'saved']);
  assert.deepEqual(undone.server.data.layout.frames, []);
});

test('Kam der neue Rahmen nicht an, geht er beim zweiten Versuch hinaus; ein gleicher älterer wird nicht für ihn gehalten', async () => {
  const { controller, server } = setup({ frames: [{ id: 4, ...FRAME({ label: 'Phase 1' }) }] });
  server.nextFrame = 5;
  controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' }); // gleicht f4
  server.failNext = true;
  const first = await controller.save();
  assert.deepEqual([first.status, first.layout], ['failed', 'failed']);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f4', 'x1']);
  const second = await controller.save();
  assert.deepEqual([second.status, second.layout], ['saved', 'saved']);
  assert.deepEqual(server.data.layout.frames.map((frame) => frame.id), [4, 5]);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f4', 'f5']);
});

test('Zwei gleiche neue Rahmen in einer Anfrage werden beide wiedererkannt', async () => {
  const { controller, server } = setup();
  controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  controller.addFrame({ kind: 'branch', nodes: ['i11'] });
  server.loseNext = true;
  const first = await controller.save();
  assert.deepEqual([first.status, first.layout], ['saved', 'saved']);
  assert.deepEqual(controller.frames().map((frame) => frame.key), ['f1', 'f2']);
  assert.equal(server.data.layout.frames.length, 2);
});

// --- Offener Ausgang für Plätze, Farben, Symbole und bestehende Rahmen ---

// Die Anordnung geht hinaus; die Antwort geht verloren (oder die Anfrage kommt nicht an), und auch das Nachsehen scheitert.
async function arrangedLeftOpen(change, { arrives = true, ...options } = {}) {
  const context = setup(options);
  change(context.controller);
  context.server[arrives ? 'loseNext' : 'failNext'] = true;
  context.server.loadFails = true;
  const first = await context.controller.save();
  assert.deepEqual([first.status, first.layout], ['failed', 'failed']);
  context.server.loadFails = false;
  return context;
}
const arrange = (controller) => {
  controller.place('i11', { pos: [80, 20] });
  controller.setColor(['i10'], 'red');
  controller.toggleIcon(['i30'], 'flag');
};
const shown = (controller) => [controller.layoutEntry('i11')?.pos ?? null, controller.decorOf('i10').color, controller.decorOf('i30').icons];

test('Antwort auf das Speichern der Anordnung verloren, dann „Rückgängig“: Die Karte hält sich nicht für gespeichert, und das Speichern stellt her, was sie zeigt', async () => {
  const { controller, server } = await arrangedLeftOpen(arrange);
  // Redmine führt den neuen Stand …
  assert.deepEqual(server.data.layout.nodes, { i11: E('i10', { pos: [80, 20] }), i10: D({ color: 'red' }), i30: D({ icons: ['flag'] }) });
  assert.equal(controller.outcomeOpen, true);
  controller.undo(); controller.undo(); controller.undo();
  // … die Karte zeigt den alten und nichts als geändert. Gespeichert ist sie damit nicht: „Speichern“ bleibt möglich.
  assert.deepEqual(shown(controller), [null, null, []]);
  assert.equal(layoutLine(controller), null);
  assert.deepEqual([controller.dirty, controller.can.save().ok], [true, true]);
  const summary = await controller.save();
  // Nachgesehen: Alles war angekommen. Die Rücknahme geht als Änderung zurück hinaus.
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1), { nodes: { i11: { parent: 'i10', pos: null }, i10: { color: null }, i30: { icons: [] } } });
  assert.deepEqual(server.data.layout.nodes, {});
  assert.deepEqual(shown(controller), [null, null, []]);
  assert.deepEqual([controller.dirty, controller.outcomeOpen], [false, false]);
});

test('Antwort auf das Speichern der Anordnung verloren, nichts zurückgenommen: Das nächste Speichern sieht nur nach und sendet nichts zweimal', async () => {
  const { controller, server } = await arrangedLeftOpen(arrange);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 3, ready: 3, frames: 0 }); // steht weiter als ungespeichert da
  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.equal(sent(server).length, 1);
  assert.deepEqual(shown(controller), [[80, 20], 'red', ['flag']]);
  assert.deepEqual([controller.dirty, controller.outcomeOpen, layoutLine(controller)], [false, false, null]);
});

test('Antwort auf das Speichern der Anordnung verloren, der Server ist gleich wieder zu erreichen: Die Karte sieht sofort nach – war alles angekommen, ist gespeichert', async () => {
  const { controller, server } = setup();
  arrange(controller);
  server.loseNext = true;
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual([controller.dirty, controller.outcomeOpen, layoutLine(controller)], [false, false, null]);
  assert.equal(controller.can.undo().ok, false); // „Rückgängig“ führt nicht hinter den gespeicherten Stand
  assert.deepEqual(shown(controller), [[80, 20], 'red', ['flag']]);
  assert.equal(sent(server).length, 1);
});

test('Antwort auf das Speichern der Anordnung verloren, und Redmine arbeitet noch daran: Die Karte übernimmt nichts und sendet nichts noch einmal, bis Redmine fertig ist', async () => {
  const { controller, server } = setup();
  arrange(controller);
  server.loseNext = true;
  server.busy = true;
  const first = await controller.save();
  assert.deepEqual([first.status, first.layout], ['failed', 'failed']);
  assert.deepEqual(server.loads.at(-1), { settle: true }); // nachgesehen wird mit der Frage, ob Redmine noch arbeitet
  assert.deepEqual([controller.dirty, controller.outcomeOpen, controller.lookError?.kind], [true, true, 'busy']);
  const second = await controller.save(); // Redmine arbeitet immer noch
  assert.deepEqual([second.status, second.error?.kind], ['failed', 'busy']);
  assert.equal(sent(server).length, 1);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 3, ready: 3, frames: 0 });
  server.busy = false;
  const third = await controller.save();
  assert.equal(third.status, 'settled');
  assert.equal(sent(server).length, 1);
  assert.deepEqual([controller.dirty, controller.outcomeOpen, controller.lookError, layoutLine(controller)], [false, false, null, null]);
});

test('Die Anfrage mit der Anordnung kam nie an: Nach dem Nachsehen steht sie weiter zum Speichern da – oder es bleibt nichts, wenn sie zurückgenommen ist', async () => {
  const kept = await arrangedLeftOpen(arrange, { arrives: false });
  assert.equal(kept.controller.outcomeOpen, true); // ob sie ankam, weiß die Karte nicht
  const again = await kept.controller.save();
  assert.deepEqual([again.status, again.layout], ['saved', 'saved']);
  assert.deepEqual(Object.keys(kept.server.data.layout.nodes).sort(), ['i10', 'i11', 'i30']);
  assert.equal(kept.controller.dirty, false);

  const undone = await arrangedLeftOpen(arrange, { arrives: false });
  undone.controller.undo(); undone.controller.undo(); undone.controller.undo();
  assert.equal(undone.controller.dirty, true);
  const bodies = undone.server.bodies.length;
  assert.equal((await undone.controller.save()).status, 'settled'); // nachgesehen: In Redmine steht, was die Karte zeigt
  assert.equal(undone.server.bodies.length, bodies);
  assert.deepEqual([undone.server.data.layout.nodes, undone.controller.dirty], [{}, false]);
});

test('Antwort auf das Speichern der Anordnung verloren, danach weitergearbeitet: Hinaus geht nur, was sich seither geändert hat', async () => {
  const { controller, server } = await arrangedLeftOpen(arrange, { nodes: { i10: D({ color: 'blue' }), i12: E('i11', { pos: [5, 5], rank: 2 }) } });
  controller.undo(); // das Symbol an i30 ist zurückgenommen
  controller.setColor(['i10'], 'green'); // die Farbe noch einmal geändert
  controller.setColor(['i13'], 'pink'); // und etwas Neues
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1), { nodes: { i10: { color: 'green' }, i30: { icons: [] }, i13: { color: 'pink' } } });
  assert.deepEqual(server.data.layout.nodes, {
    i10: D({ color: 'green' }), i11: E('i10', { pos: [80, 20] }), i12: E('i11', { pos: [5, 5], rank: 2 }), i13: D({ color: 'pink' }),
  });
  assert.equal(controller.dirty, false);
});

test('Antwort auf „Neu anordnen“ verloren, dann „Rückgängig“: Das Speichern bringt die gespeicherte Anordnung zurück', async () => {
  const nodes = { i11: E('i10', { pos: [80, 20], rank: 1, color: 'red' }), i12: E('i11', { rank: 0 }) };
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.resetLayout(), { nodes });
  assert.deepEqual(server.data.layout.nodes, { i11: D({ color: 'red' }) }); // die Plätze sind weg, die Farbe bleibt
  controller.undo();
  assert.deepEqual(controller.layoutEntry('i11'), E('i10', { pos: [80, 20], rank: 1 }));
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(server.data.layout.nodes, nodes);
  assert.deepEqual([controller.layoutEntry('i11'), controller.layoutEntry('i12')], [E('i10', { pos: [80, 20], rank: 1 }), E('i11', { rank: 0 })]);
  assert.equal(controller.dirty, false);
});

test('Hat inzwischen jemand anderes denselben Knoten anders gestaltet, gilt nach dem Nachsehen dessen Stand – die Rücknahme überschreibt ihn nicht', async () => {
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.setColor(['i10'], 'red'));
  server.data.layout.nodes.i10 = D({ color: 'teal' }); // jemand anderes, nach mir
  controller.undo();
  assert.equal((await controller.save()).status, 'settled');
  assert.equal(sent(server).length, 1);
  assert.deepEqual([controller.decorOf('i10').color, server.data.layout.nodes.i10.color, controller.dirty], ['teal', 'teal', false]);
});

test('Offener Ausgang der Anordnung, „Rückgängig“, neu geladen, Entwurf wiederhergestellt: Die Rücknahme steht als ungespeicherte Änderung da und geht mit dem nächsten Speichern hinaus', async () => {
  const { controller, server, io } = await arrangedLeftOpen(arrange);
  controller.undo(); controller.undo(); controller.undo();
  const again = reloadedWith(server, io, controller.draft());
  // Die neu geladene Karte zeigt zunächst, was Redmine führt; der Entwurf bringt zurück, was die Person vor sich hatte.
  assert.equal(again.restored, true);
  assert.deepEqual(shown(again.controller), [null, null, []]);
  assert.deepEqual(layoutLine(again.controller), { kind: 'layout', count: 3, ready: 3, frames: 0 });
  assert.equal(again.controller.outcomeOpen, false); // nachgesehen ist mit dem geladenen Stand
  const summary = await again.controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual([server.data.layout.nodes, again.controller.dirty], [{}, false]);

  // Nichts zurückgenommen: Vom Entwurf gilt nichts mehr – alles steht schon so in Redmine.
  const kept = await arrangedLeftOpen(arrange);
  const same = reloadedWith(kept.server, kept.io, kept.controller.draft());
  assert.deepEqual([same.restored, same.controller.dirty, shown(same.controller)], [false, false, [[80, 20], 'red', ['flag']]]);
});

test('Antwort auf das Ändern eines bestehenden Rahmens verloren, dann „Rückgängig“: Das Speichern stellt Beschriftung und Farbe zurück', async () => {
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.updateFrame('f4', { label: 'Neu', color: 'green' }), { frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  assert.deepEqual(server.data.layout.frames.map((frame) => [frame.label, frame.color]), [['Neu', 'green']]);
  controller.undo();
  assert.deepEqual([controller.frames().map((frame) => frame.label), layoutLine(controller), controller.dirty], [['Alt'], null, true]);
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1).frames, { f4: FRAME({ label: 'Alt' }) });
  assert.deepEqual(server.data.layout.frames.map((frame) => [frame.id, frame.label, frame.color]), [[4, 'Alt', 'blue']]);
  assert.equal(controller.dirty, false);
});

test('Antwort auf das Löschen eines Rahmens verloren: Das nächste Speichern erkennt die angekommene Löschung und meldet keinen Fehler', async () => {
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  assert.deepEqual(server.data.layout.frames, []); // die Löschung ist angekommen
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layoutRejected, summary.framesRejected], ['settled', undefined, undefined]);
  assert.equal(sent(server).length, 1); // sie ging kein zweites Mal hinaus
  assert.deepEqual([controller.frames(), controller.dirty, controller.outcomeOpen], [[], false, false]);

  // Ist der Server gleich wieder zu erreichen, gilt schon das erste Speichern als gelungen.
  const direct = setup({ frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  direct.controller.removeFrame('f4');
  direct.server.loseNext = true;
  const first = await direct.controller.save();
  assert.deepEqual([first.status, first.layout, first.framesRejected], ['saved', 'saved', undefined]);
  assert.deepEqual([direct.controller.frames(), direct.controller.dirty], [[], false]);

  // Ebenso nach dem Neuladen: Vom Entwurf gilt nichts mehr.
  const other = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  const again = reloadedWith(other.server, other.io, other.controller.draft());
  assert.deepEqual([again.restored, again.controller.dirty, again.controller.frames()], [false, false, []]);
});

test('Antwort auf das Löschen eines Rahmens verloren, dann „Rückgängig“: Der Rahmen, den die Karte wieder zeigt, entsteht beim Speichern neu', async () => {
  const frames = [{ id: 4, ...FRAME({ label: 'Alt', color: 'green' }) }];
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames });
  server.nextFrame = 5;
  controller.undo();
  assert.deepEqual([controller.frames().map((frame) => frame.label), layoutLine(controller), controller.dirty], [['Alt'], null, true]);
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(sent(server).at(-1).frames, { x1: FRAME({ label: 'Alt', color: 'green' }) });
  assert.deepEqual(server.data.layout.frames, [{ id: 5, ...FRAME({ label: 'Alt', color: 'green' }) }]);
  assert.deepEqual(controller.frames(), [{ key: 'f5', ...FRAME({ label: 'Alt', color: 'green' }) }]);
  assert.equal(controller.dirty, false);

  // Ebenso nach dem Neuladen – und mit dem, was die Person seither an ihm geändert hat.
  const other = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames });
  other.server.nextFrame = 5;
  other.controller.undo();
  other.controller.updateFrame('f4', { label: 'Doch' });
  const again = reloadedWith(other.server, other.io, other.controller.draft());
  assert.deepEqual([again.restored, again.controller.frames().map((frame) => frame.label)], [true, ['Doch']]);
  await again.controller.save();
  assert.deepEqual(other.server.data.layout.frames, [{ id: 5, ...FRAME({ label: 'Doch', color: 'green' }) }]);
});

test('Antwort auf das Löschen eines Rahmens verloren, „Rückgängig“, weitergearbeitet (umbenannt, ein weiterer Rahmen dazu): Beide stehen nach dem Speichern in Redmine', async () => {
  const frames = [{ id: 4, ...FRAME({ label: 'Alt', color: 'green' }) }];
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames });
  server.nextFrame = 5;
  controller.undo();
  controller.addFrame({ kind: 'branch', nodes: ['i20'], label: 'Verworfen' });
  controller.undo();
  controller.updateFrame('f4', { label: 'Doch' });
  controller.addFrame({ kind: 'branch', nodes: ['i20'], label: 'Dazu' });
  assert.deepEqual(controller.frames().map((frame) => frame.label).sort(), ['Dazu', 'Doch']);
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(server.data.layout.frames.map((frame) => frame.label).sort(), ['Dazu', 'Doch']);
  assert.deepEqual(controller.frames().map((frame) => frame.label).sort(), ['Dazu', 'Doch']);
  assert.equal(controller.dirty, false);
});

test('Die Löschung eines Rahmens kam nie an und ist zurückgenommen: Der Rahmen bleibt, wie er ist', async () => {
  const frames = [{ id: 4, ...FRAME({ label: 'Alt' }) }];
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.removeFrame('f4'), { frames, arrives: false });
  controller.undo();
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual([server.data.layout.frames, sent(server).length, controller.frames().map((frame) => frame.key)], [frames, 1, ['f4']]);
});

test('Der Entwurf trägt den Vermerk zum offenen Ausgang der Anordnung: was hinausging und was davor galt', async () => {
  const { controller } = await arrangedLeftOpen((ctrl) => {
    arrange(ctrl);
    ctrl.removeFrame('f4');
  }, { nodes: { i10: D({ color: 'blue' }) }, frames: [{ id: 4, ...FRAME({ label: 'Alt' }) }] });
  controller.undo(); controller.undo(); controller.undo(); controller.undo();
  const { overlay, inDoubt } = controller.draft();
  assert.deepEqual([overlay.layout, overlay.decor, overlay.frames], [{}, {}, {}]);
  assert.deepEqual(inDoubt.frames, {
    sent: {}, known: ['f4'],
    went: { nodes: { i11: { parent: 'i10', pos: [80, 20] }, i10: { color: 'red' }, i30: { icons: ['flag'] } }, frames: { f4: null } },
    was: { nodes: { i10: D({ color: 'blue' }) }, frames: { f4: FRAME({ label: 'Alt' }) } },
  });
});

// --- Ein neuer Rahmen ist nur dann „meiner“, wenn der Server ihn mir zuschreibt (by, at) ---

test('Offener Ausgang bei einem neuen Rahmen: Ein gleich aussehender Rahmen einer anderen Person gilt nicht als der eigene und wird nicht gelöscht', async () => {
  const NOW = '2026-12-22T17:00:00Z';
  // Mein Rahmen kam nie an; inzwischen hat jemand anderes einen gleichen angelegt, und ich habe meinen wieder entfernt.
  const { controller, server } = await arrangedLeftOpen((ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' }), { arrives: false, now: NOW });
  server.data.layout.frames.push({ id: 9, ...FRAME({ label: 'Phase 1' }), by: 8, at: '2026-12-22T17:03:11Z' });
  controller.undo();
  const summary = await controller.save();
  assert.equal(summary.status, 'settled');
  assert.equal(sent(server).length, 1); // kein Löschauftrag für den fremden Rahmen
  assert.deepEqual(server.data.layout.frames.map((frame) => frame.id), [9]);
  assert.deepEqual([controller.frames().map((frame) => frame.key), controller.dirty], [['f9'], false]);

  // Behalte ich meinen, geht er hinaus – neben dem fremden.
  const kept = await arrangedLeftOpen((ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' }), { arrives: false, now: NOW });
  kept.server.data.layout.frames.push({ id: 9, ...FRAME({ label: 'Phase 1' }), by: 8, at: '2026-12-22T17:03:11Z' });
  kept.server.nextFrame = 10;
  kept.server.stamp = { by: 7, at: '2026-12-22T17:05:00Z' };
  await kept.controller.save();
  assert.deepEqual(kept.server.data.layout.frames.map((frame) => [frame.id, frame.by]), [[9, 8], [10, 7]]);
});

test('Offener Ausgang bei einem neuen Rahmen: Den eigenen erkennt die Karte an by und at – auch nach dem Neuladen; ein eigener von früher ist es nicht', async () => {
  const NOW = '2026-12-22T17:00:00Z';
  const open = async () => {
    const context = setup({ now: NOW });
    context.controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
    Object.assign(context.server, { loseNext: true, loadFails: true, stamp: { by: 7, at: '2026-12-22T17:03:11Z' } });
    await context.controller.save();
    context.server.loadFails = false;
    return context;
  };
  // Angekommen, wieder entfernt: Der eigene wird gelöscht.
  const mine = await open();
  mine.controller.undo();
  await mine.controller.save();
  assert.deepEqual(sent(mine.server).at(-1).frames, { f1: null });
  assert.deepEqual(mine.server.data.layout.frames, []);

  // Dasselbe nach dem Neuladen: Der Entwurf trägt die Serverzeit des Stands, den die Karte beim Senden hatte.
  const reloaded = await open();
  reloaded.controller.undo();
  assert.equal(reloaded.controller.draft().inDoubt.frames.since, NOW);
  const again = reloadedWith(reloaded.server, reloaded.io, reloaded.controller.draft());
  assert.deepEqual([again.restored, again.controller.frames(), layoutLine(again.controller)?.frames], [true, [], 1]);

  // Ein gleicher Rahmen, den ich selbst VOR dem Stand der Karte gespeichert habe (damals nicht geladen), ist nicht der gesendete.
  const older = await arrangedLeftOpen((ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' }), { arrives: false, now: NOW });
  older.server.data.layout.frames.push({ id: 9, ...FRAME({ label: 'Phase 1' }), by: 7, at: '2026-12-22T16:58:00Z' });
  older.controller.undo();
  assert.equal((await older.controller.save()).status, 'settled');
  assert.deepEqual(older.server.data.layout.frames.map((frame) => frame.id), [9]);
});

test('Offener Ausgang bei einem neuen Rahmen: Gehen die Uhren zweier Server um Sekunden auseinander, erkennt die Karte den eigenen trotzdem', async () => {
  const NOW = '2026-12-22T17:00:00Z';
  const context = setup({ now: NOW });
  context.controller.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' });
  // Gespeichert hat ihn ein Server, dessen Uhr drei Sekunden nachgeht.
  Object.assign(context.server, { loseNext: true, loadFails: true, stamp: { by: 7, at: '2026-12-22T16:59:57Z' } });
  await context.controller.save();
  context.server.loadFails = false;
  assert.equal((await context.controller.save()).status, 'settled'); // angekommen und wiedererkannt – nichts geht doppelt hinaus
  assert.deepEqual([sent(context.server).length, context.server.data.layout.frames.length, context.controller.dirty], [1, 1, false]);
});

test('Offener Ausgang bei einem neuen Rahmen, neu geladen: Auch nach dem Wiederherstellen des Entwurfs ist ein eigener Rahmen von früher nicht der gesendete', async () => {
  const NOW = '2026-12-22T17:00:00Z';
  const open = await arrangedLeftOpen((ctrl) => ctrl.addFrame({ kind: 'nodes', nodes: ['i10', 'i30'], label: 'Phase 1' }), { arrives: false, now: NOW });
  open.controller.undo();
  // Erst jetzt sichtbar: ein gleicher Rahmen, den ich lange vor dem Stand der Karte gespeichert habe.
  open.server.data.layout.frames.push({ id: 9, ...FRAME({ label: 'Phase 1' }), by: 7, at: '2026-12-22T16:00:00Z' });
  const again = reloadedWith(open.server, open.io, open.controller.draft());
  // Er bleibt stehen und ist nicht zum Entfernen vorgemerkt.
  assert.deepEqual([again.controller.frames().map((frame) => frame.key), layoutLine(again.controller)], [['f9'], null]);
});

// --- Nach verlorener Antwort und gelungenem Nachsehen sagt das Ergebnis die Wahrheit ---

test('Antwort auf die Anordnung verloren, alles kam an, aber die Farbe eines abgelehnten neuen Tickets wartet noch: Die Anordnung gilt als gespeichert', async () => {
  const { controller, server } = setup();
  const refused = controller.beginCreate('i10');
  controller.commitCreate('Abgelehnt');
  controller.setColor([refused], 'pink'); // wartet auf die Nummer des Tickets
  controller.setColor(['i30'], 'red');
  server.createRejects = { [refused]: { status: 'rejected', errors: ['Betreff ist ungültig'] } };
  server.loseNext = true; // die Anordnung kommt an, die Antwort nicht; nachsehen gelingt
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout, summary.failed], ['saved', 'saved', 1]);
  assert.deepEqual([server.data.layout.nodes.i30?.color, controller.outcomeOpen], ['red', false]);
  assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 1, ready: 0, frames: 0 });
});

test('Anordnung in Portionen, die Antwort auf die erste geht verloren, sie kam aber an: Das Speichern sieht nach und sendet den Rest', async () => {
  const { controller, server } = setup({ layoutChunk: 1 });
  arrange(controller);
  server.loseNext = true;
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout], ['saved', 'saved']);
  assert.deepEqual(Object.keys(server.data.layout.nodes).sort(), ['i10', 'i11', 'i30']);
  assert.deepEqual([sent(server).length, controller.dirty, controller.outcomeOpen], [3, false, false]);
});

test('Anordnung in Portionen, die erste kommt nie an: Nach dem Nachsehen bleibt sie zum Speichern stehen, und das Ergebnis heißt gescheitert', async () => {
  const { controller, server } = setup({ layoutChunk: 1 });
  arrange(controller);
  server.failNext = true;
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout, controller.outcomeOpen], ['failed', 'failed', false]);
  assert.deepEqual([server.data.layout.nodes, layoutLine(controller)?.count], [{}, 3]);
});

test('Das Recht wurde entzogen, und die Antwort darauf ging verloren: Nach dem Nachsehen heißt es nicht „gespeichert“', async () => {
  // Die Anfrage kam nicht an (oder wurde abgelehnt); nachsehen gelingt und zeigt: kein Recht mehr.
  const { controller, server } = setup();
  controller.setColor(['i30'], 'red');
  server.failNext = true;
  server.data.layout.can_save = false;
  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.layout, summary.layoutDenied], ['saved', 'rejected', true]);
  assert.deepEqual([server.data.layout.nodes, controller.decorOf('i30').color], [{}, 'red']); // gilt weiter für die Sitzung

  // Scheitert zuerst auch das Nachsehen, sagt es das nächste Speichern – nicht „Alles stand schon in Redmine“.
  const later = await arrangedLeftOpen((ctrl) => ctrl.setColor(['i30'], 'red'), { arrives: false });
  later.server.data.layout.can_save = false;
  const again = await later.controller.save();
  assert.deepEqual([again.status, again.layout, again.layoutDenied], ['saved', 'rejected', true]);

  // War die Anordnung vor dem Entzug doch angekommen, stimmt „nachgesehen, alles stand schon da“.
  const arrived = await arrangedLeftOpen((ctrl) => ctrl.setColor(['i30'], 'red'), { arrives: true });
  arrived.server.data.layout.can_save = false;
  assert.equal((await arrived.controller.save()).status, 'settled');
});

// --- Das Anlegen scheitert: Die Gestaltung des neuen Tickets bleibt stehen ---

for (const [name, verdict] of [
  ['lehnt das Anlegen ab', { status: 'rejected', errors: ['Betreff ist ungültig'] }],
  ['meldet beim Anlegen einen Konflikt', { status: 'conflict' }],
]) {
  test(`Der Server ${name}: Farbe und Symbol des neuen Tickets bleiben im Entwurf und gehen erst unter seiner Nummer hinaus`, async () => {
    const { controller, server } = setup();
    const refused = controller.beginCreate('i10');
    controller.commitCreate('Abgelehnt');
    const accepted = controller.beginCreate('i10');
    controller.commitCreate('Angenommen');
    controller.setColor([refused], 'pink');
    controller.toggleIcon([refused], 'flag');
    controller.setColor([accepted], 'teal');
    controller.setColor(['i30'], 'red');
    assert.notEqual(refused, accepted);
    assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 3, ready: 1, frames: 0 }); // die neuen warten auf ihre Nummer

    server.createRejects = { [refused]: verdict };
    const summary = await controller.save();
    assert.deepEqual([summary.status, summary.saved, summary.failed, summary.layout], ['saved', 1, 1, 'saved']);
    // Hinaus ging die Gestaltung des bestehenden und des angelegten Tickets – nichts für das abgelehnte,
    // weder unter seinem vorläufigen Schlüssel noch unter einer Nummer, die es nicht gibt.
    assert.deepEqual(sent(server), [{ nodes: { i30: { color: 'red' }, i101: { color: 'teal' } } }]);
    assert.deepEqual(Object.keys(server.data.layout.nodes).sort(), ['i101', 'i30']);
    assert.deepEqual(controller.decorOf('i101'), { color: 'teal', icons: [] });

    // Das abgelehnte Ticket steht weiter als neu da, mit dem Ausgang – und mit Farbe und Symbol.
    assert.equal(controller.tree.nodes.get(refused)?.id, null);
    assert.deepEqual(controller.overlay.held, { [refused]: verdict });
    assert.deepEqual(controller.decorOf(refused), { color: 'pink', icons: ['flag'] });
    assert.equal(controller.branchColorOf(refused), 'pink');
    assert.deepEqual(controller.overlay.decor, { [refused]: { color: 'pink', icons: ['flag'] } });
    assert.deepEqual(layoutLine(controller), { kind: 'layout', count: 1, ready: 0, frames: 0 });
    assert.equal(controller.dirty, true);
    // Auch der Entwurf im Browser trägt beides: das neue Ticket und seine Gestaltung.
    const draft = structuredClone(controller.draft());
    assert.deepEqual(Object.keys(draft.overlay.created), [refused]);
    assert.deepEqual(draft.overlay.decor, { [refused]: { color: 'pink', icons: ['flag'] } });

    // Ein zweites Speichern, das wieder scheitert, ändert daran nichts und sendet keine Anordnung.
    const again = await controller.save();
    assert.deepEqual([again.saved, again.failed], [0, 1]);
    assert.equal(sent(server).length, 1);
    assert.deepEqual(controller.decorOf(refused), { color: 'pink', icons: ['flag'] });

    // Nimmt der Server das Ticket an, geht die Gestaltung unter seiner Nummer hinaus.
    server.createRejects = {};
    const last = await controller.save();
    assert.deepEqual([last.status, last.saved, last.failed, last.layout], ['saved', 1, 0, 'saved']);
    assert.deepEqual(sent(server).at(-1), { nodes: { i102: { color: 'pink', icons: ['flag'] } } });
    assert.deepEqual(controller.decorOf('i102'), { color: 'pink', icons: ['flag'] });
    assert.deepEqual(server.data.layout.nodes.i102, D({ color: 'pink', icons: ['flag'] }));
    assert.deepEqual(controller.overlay.decor, {});
    assert.equal(controller.dirty, false);
  });
}

test('Scheitert das Anlegen und ist sonst nichts gestaltet, wird keine Anordnung gesendet; die Gestaltung lässt sich weiter ändern und zurücknehmen', async () => {
  const { controller, server } = setup();
  const key = controller.beginCreate('i10');
  controller.commitCreate('Neu');
  controller.setColor([key], 'pink');
  controller.toggleIcon([key], 'flag');
  server.createRejects = { [key]: { status: 'rejected', errors: ['Betreff ist ungültig'] } };
  const summary = await controller.save();
  assert.deepEqual([summary.saved, summary.failed], [0, 1]);
  assert.deepEqual(sent(server), []);
  assert.deepEqual(server.data.layout.nodes, {});
  assert.deepEqual(controller.decorOf(key), { color: 'pink', icons: ['flag'] });
  // Weiter gestalten geht: Der Knoten ist da und nicht gesperrt.
  assert.deepEqual(controller.can.decorate([key]), { ok: true });
  assert.equal(controller.toggleIcon([key], 'star'), true);
  assert.deepEqual(controller.decorOf(key), { color: 'pink', icons: ['flag', 'star'] });
  controller.undo();
  assert.deepEqual(controller.decorOf(key), { color: 'pink', icons: ['flag'] });
  // Wird das abgelehnte Ticket verworfen, zählt seine Gestaltung nicht mehr als ungespeicherte Änderung.
  assert.equal(controller.remove(key), true);
  assert.equal(layoutLine(controller), null);
  assert.equal(controller.dirty, false);
});

// --- Umhängen in ein anderes Projekt: Die Gestaltung gehört zum Ticket ---

test('Ein gefärbtes Ticket mit Symbol wechselt beim Umhängen das Projekt: Gespeicherte wie ungespeicherte Gestaltung bleibt an ihm', async () => {
  // i30 (Projekt 1) trägt gespeichert Grün, eine Stecknadel und einen freien Platz; i12 (Projekt 1) bekommt Farbe und Symbol erst jetzt.
  const { controller, server } = setup({ nodes: { i30: E('p1', { pos: [80, 20], color: 'green', icons: ['pin'] }) } });
  controller.setColor(['i12'], 'blue');
  controller.toggleIcon(['i12'], 'flag');
  assert.deepEqual(controller.projectSwitch('i30', 'i20'), { from: 1, to: 2, issues: ['i30'], existing: 1 });
  assert.equal(controller.move('i30', 'i20'), true); // 20 und 21 liegen in Projekt 2
  assert.equal(controller.move('i12', 'i21'), true);
  assert.deepEqual(['i30', 'i12'].map((key) => controller.tree.nodes.get(key).data.project_id), [2, 2]);
  // Der Platz galt unter dem alten Elternknoten; Farbe und Symbol gelten weiter.
  assert.equal(controller.layoutEntry('i30'), null);
  assert.deepEqual(controller.decorOf('i30'), { color: 'green', icons: ['pin'] });
  assert.deepEqual(controller.decorOf('i12'), { color: 'blue', icons: ['flag'] });
  assert.equal(controller.branchColorOf('i30'), 'green');
  assert.equal(controller.branchColorOf('i20'), null); // das neue Oberticket färbt sich nicht mit

  const summary = await controller.save();
  assert.deepEqual([summary.status, summary.saved, summary.failed, summary.layout], ['saved', 2, 0, 'saved']);
  assert.deepEqual(server.data.issues.filter((issue) => [12, 30].includes(issue.id)).map((issue) => [issue.id, issue.parent_id, issue.project_id]),
    [[12, 21, 2], [30, 20, 2]]);
  // Hinaus geht nur die neue Gestaltung – nichts, was die gespeicherte von i30 löschen oder überschreiben würde.
  assert.deepEqual(sent(server), [{ nodes: { i12: { color: 'blue', icons: ['flag'] } } }]);
  assert.deepEqual(controller.decorOf('i30'), { color: 'green', icons: ['pin'] });
  assert.deepEqual(controller.decorOf('i12'), { color: 'blue', icons: ['flag'] });
  assert.deepEqual([server.data.layout.nodes.i30.color, server.data.layout.nodes.i30.icons], ['green', ['pin']]);
  assert.deepEqual(server.data.layout.nodes.i12, D({ color: 'blue', icons: ['flag'] }));
  assert.deepEqual([controller.overlay.decor, controller.overlay.layout], [{}, {}]);
  assert.equal(controller.dirty, false);
});
