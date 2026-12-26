import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveDraft, loadDraft, clearDraft } from '../src/state/draft.js';

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    data,
  };
}
const overlay = { edits: { i1: { subject: 'Neu' } }, created: {}, deleted: [], held: {}, layout: {}, decor: {}, frames: {}, frameSeq: 0, detailBase: {}, seq: 2 };

test('speichern, laden, löschen', () => {
  const storage = memory();
  saveDraft(storage, '7:alpha', { overlay, bases: { i1: { subject: 'Alt' } }, stamp: 1234 });
  assert.deepEqual([...storage.data.keys()], ['attoWbsDraft:7:alpha']);
  assert.deepEqual(loadDraft(storage, '7:alpha'), { overlay, bases: { i1: { subject: 'Alt' } }, stamp: 1234 });
  assert.equal(loadDraft(storage, '7:beta'), null);
  clearDraft(storage, '7:alpha');
  assert.equal(loadDraft(storage, '7:alpha'), null);
});

test('offene Konflikte gehören zum Entwurf, andere Ergebnisse des letzten Speicherns nicht', () => {
  const storage = memory();
  const held = {
    i1: { status: 'conflict', fields: { subject: { mine: 'Neu', theirs: 'Fremd', by: 'Bob', at: '2026-12-21T11:00:00Z' } } },
    i2: { status: 'conflict', reason: 'changed' },
    i3: { status: 'rejected', errors: ['nein'] },
    i4: { status: 'skipped', reason: 'parent_failed' },
  };
  saveDraft(storage, 'x', { overlay: { ...overlay, held }, bases: {}, stamp: 1 });
  assert.deepEqual(loadDraft(storage, 'x').overlay.held, { i1: held.i1, i2: held.i2 });
});

test('unbrauchbare Konflikte im gespeicherten Entwurf fallen weg', () => {
  const stored = { overlay: { ...overlay, held: { i1: 'x', i2: { status: 'conflict', fields: 'kaputt' }, i3: { status: 'conflict', reason: 'changed' }, i4: null } }, bases: {}, stamp: 1 };
  const storage = memory({ 'attoWbsDraft:x': JSON.stringify(stored) });
  assert.deepEqual(loadDraft(storage, 'x').overlay.held, { i3: { status: 'conflict', reason: 'changed' } });
  const none = memory({ 'attoWbsDraft:x': JSON.stringify({ overlay: { ...overlay, held: [1] }, bases: {}, stamp: 1 }) });
  assert.deepEqual(loadDraft(none, 'x').overlay.held, {});
});

test('kaputter oder fremder Inhalt ergibt null', () => {
  const broken = ['{kaputt', 'null', '5', '{"overlay":null}', '{"overlay":{"edits":[],"created":{},"deleted":[],"seq":1}}',
    '{"overlay":{"edits":{},"created":{},"deleted":"x","seq":1}}', '{"overlay":{"edits":{},"created":{},"deleted":[]}}'];
  for (const raw of broken) {
    assert.equal(loadDraft(memory({ 'attoWbsDraft:x': raw }), 'x'), null, raw);
  }
});

test('fehlende Nebenangaben bekommen Vorgaben', () => {
  const raw = JSON.stringify({ overlay: { edits: {}, created: { n1: { parent: 'p1', subject: 'A', tracker_id: 1 } }, deleted: [], seq: 1 } });
  assert.deepEqual(loadDraft(memory({ 'attoWbsDraft:x': raw }), 'x'), {
    overlay: { edits: {}, created: { n1: { parent: 'p1', subject: 'A', tracker_id: 1 } }, deleted: [], held: {}, layout: {}, decor: {}, frames: {}, frameSeq: 0, detailBase: {}, seq: 1 },
    bases: {}, stamp: null,
  });
});

test('gesperrter oder fehlender Speicher wirft nicht', () => {
  const locked = { getItem() { throw new Error('gesperrt'); }, setItem() { throw new Error('voll'); }, removeItem() { throw new Error('gesperrt'); } };
  assert.doesNotThrow(() => saveDraft(locked, 'x', { overlay, bases: {}, stamp: 1 }));
  assert.equal(loadDraft(locked, 'x'), null);
  assert.doesNotThrow(() => clearDraft(locked, 'x'));
  assert.doesNotThrow(() => saveDraft(undefined, 'x', { overlay, bases: {}, stamp: 1 }));
  assert.equal(loadDraft(undefined, 'x'), null);
  assert.doesNotThrow(() => clearDraft(undefined, 'x'));
});

test('die Anordnung gehört zum Entwurf', () => {
  const storage = memory();
  const layout = { i1: { parent: 'p1', pos: [80, -20], side: 'L', rank: 3 }, i2: null, n1: { parent: 'i1', pos: null, side: null, rank: 0 } };
  saveDraft(storage, '7:alpha', { overlay: { ...overlay, layout } });
  assert.deepEqual(loadDraft(storage, '7:alpha').overlay.layout, layout);
});

test('ein älterer Entwurf ohne Anordnung bekommt eine leere', () => {
  const { layout, ...old } = overlay;
  const storage = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay: old }) });
  assert.deepEqual(loadDraft(storage, '7:alpha').overlay.layout, {});
});

test('unbrauchbare Einträge der Anordnung fallen weg', () => {
  const good = { parent: 'p1', pos: [1, 2], side: null, rank: null };
  const layout = {
    i1: good, i2: null, i3: 'x', i4: { parent: 5, pos: [1, 2] }, i5: { parent: 'p1', pos: [1, 'a'] },
    i6: { parent: 'p1', pos: [1, 2, 3] }, i7: { parent: 'p1', pos: null, side: 'X', rank: null },
    i8: { parent: 'p1', pos: null, side: null, rank: 1.5 }, i9: [1],
  };
  const storage = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay: { ...overlay, layout } }) });
  assert.deepEqual(loadDraft(storage, '7:alpha').overlay.layout, { i1: good, i2: null });
  const broken = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay: { ...overlay, layout: [1, 2] } }) });
  assert.deepEqual(loadDraft(broken, '7:alpha').overlay.layout, {});
});

// --- Gestaltung (Etappe 6) ---

test('Farben, Symbole und Rahmen gehören zum Entwurf', () => {
  const storage = memory();
  const decor = { i1: { color: 'red' }, i2: { icons: ['flag', 'pin'] }, n1: { color: null, icons: [] } };
  const frames = { f4: null, f5: { label: 'A', color: 'blue', kind: 'nodes', nodes: ['i1', 'n1'] }, x2: { label: '', color: 'red', kind: 'branch', nodes: ['i2'] } };
  saveDraft(storage, '7:alpha', { overlay: { ...overlay, decor, frames, frameSeq: 2 } });
  const loaded = loadDraft(storage, '7:alpha').overlay;
  assert.deepEqual([loaded.decor, loaded.frames, loaded.frameSeq], [decor, frames, 2]);
});

test('ein älterer Entwurf ohne Gestaltung bekommt eine leere', () => {
  const { decor, frames, frameSeq, ...old } = overlay;
  const storage = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay: old }) });
  const loaded = loadDraft(storage, '7:alpha').overlay;
  assert.deepEqual([loaded.decor, loaded.frames, loaded.frameSeq], [{}, {}, 0]);
});

test('unbrauchbare Farben, Symbole und Rahmen fallen weg, ohne den Rest zu verlieren', () => {
  const decor = {
    i1: { color: 'red', icons: ['flag'] }, i2: { color: 'magenta' }, i3: { icons: ['flag', 'flag'] }, i4: { icons: ['a', 'b', 'c', 'd'] },
    i5: { icons: 'flag' }, i6: 'rot', i7: { color: 'blue', fremd: 1 }, i8: {},
  };
  const frames = {
    f4: null, x1: { label: 'A', color: 'blue', kind: 'nodes', nodes: ['i1'] }, x2: { label: 5, color: 'blue', kind: 'nodes', nodes: ['i1'] },
    x3: { label: 'A', color: 'magenta', kind: 'nodes', nodes: ['i1'] }, x4: { label: 'A', color: 'blue', kind: 'kreis', nodes: ['i1'] },
    x5: { label: 'A', color: 'blue', kind: 'nodes', nodes: [] }, x6: { label: 'A', color: 'blue', kind: 'branch', nodes: ['i1', 'i2'] },
    x7: { label: 'A', color: 'blue', kind: 'nodes', nodes: [1] }, q1: { label: 'A', color: 'blue', kind: 'nodes', nodes: ['i1'] }, x8: 'Rahmen',
    x9: { label: 'a'.repeat(61), color: 'blue', kind: 'nodes', nodes: ['i1'] },
  };
  const storage = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay: { ...overlay, decor, frames, frameSeq: 'neun' } }) });
  const loaded = loadDraft(storage, '7:alpha').overlay;
  assert.deepEqual(loaded.decor, { i1: { color: 'red', icons: ['flag'] }, i7: { color: 'blue' } });
  assert.deepEqual(loaded.frames, { f4: null, x1: { label: 'A', color: 'blue', kind: 'nodes', nodes: ['i1'] } });
  assert.equal(loaded.frameSeq, 1); // mindestens so hoch wie der höchste neue Schlüssel
  assert.deepEqual(loaded.edits, overlay.edits);
});


test('offener Ausgang gehört zum Entwurf: was an neuen Tickets hinausging und welche Tickets es da gab', () => {
  const storage = memory();
  const inDoubt = { created: { n1: { subject: 'Neu', parent: 'i10', tracker_id: 1 } }, known: [10, 11, 12] };
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt });
  assert.deepEqual(loadDraft(storage, '7:alpha'), { overlay, bases: {}, stamp: 5, inDoubt });
  // Ohne offenen Ausgang steht davon nichts im Entwurf.
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 6 });
  assert.equal('inDoubt' in loadDraft(storage, '7:alpha'), false);
});

test('ein unbrauchbarer Vermerk zum offenen Ausgang wird fallen gelassen, der Entwurf bleibt', () => {
  for (const inDoubt of ['x', { created: [], known: [1] }, { created: {}, known: 'alle' }, { created: {}, known: [1, 'zwei'] }, { known: [1] }]) {
    const storage = memory({ 'attoWbsDraft:7:alpha': JSON.stringify({ overlay, bases: {}, stamp: 5, inDoubt }) });
    assert.deepEqual(loadDraft(storage, '7:alpha'), { overlay, bases: {}, stamp: 5 }, JSON.stringify(inDoubt));
  }
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Der Vermerk zum offenen Ausgang trägt auch, was an bestehenden Tickets hinausging; Unbrauchbares davon fällt weg', () => {
  const storage = memory();
  const base = { created: {}, known: [10, 30] };
  const full = { ...base, edits: { i10: { subject: 'B' } }, was: { i10: { subject: 'T10' } }, deleted: ['i30'] };
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: full });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, full);
  for (const broken of [{ edits: 'x', was: {} }, { edits: { i10: 'B' }, was: { i10: {} } }, { edits: { i10: {} } }, { deleted: [30] }, { deleted: 'i30' }]) {
    saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, ...broken } });
    assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, base, JSON.stringify(broken));
  }
});

test('Der Vermerk zum offenen Ausgang trägt auch neue Rahmen, die hinausgingen; Unbrauchbares davon fällt weg', () => {
  const storage = memory();
  const base = { created: {}, known: [10, 30] };
  const frame = { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] };
  const frames = { sent: { x1: frame }, known: ['f4', 'f9'] };
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, { ...base, frames });
  // Nur neue Rahmen (x…) zählen; ein kaputter fällt heraus, der Rest bleibt.
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames: { sent: { x1: frame, f4: frame, x2: { label: 7 } }, known: [] } } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, { ...base, frames: { sent: { x1: frame }, known: [] } });
  for (const broken of ['x', { sent: { x1: frame } }, { sent: { x1: frame }, known: 'alle' }, { sent: { x1: frame }, known: [4] }, { sent: {}, known: [] }, { sent: 'x1', known: [] }]) {
    saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames: broken } });
    assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, base, JSON.stringify(broken));
  }
});

test('Der Vermerk zum offenen Ausgang trägt auch, was sonst von der Anordnung hinausging, mit den Werten davor – und die Serverzeit des Stands', () => {
  const storage = memory();
  const base = { created: {}, known: [10, 30] };
  const frame = { label: 'Phase 1', color: 'blue', kind: 'nodes', nodes: ['i10', 'i30'] };
  const went = {
    nodes: { i11: { parent: 'i10', pos: [80, 20], color: 'red' }, i10: { color: null, icons: ['flag'] }, i12: null },
    frames: { f4: null, f5: { ...frame, label: 'Neu' } },
  };
  const was = { nodes: { i11: { parent: 'i10', pos: null, side: null, rank: 2 }, i10: { color: 'blue' } }, frames: { f4: frame, f5: frame } };
  const frames = { sent: {}, known: ['f4', 'f5'], since: '2026-12-22T17:00:00Z', went, was };
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt, { ...base, frames });
  // Neben neuen Rahmen ebenso; ohne sonst Gesendetes bleibt der Vermerk, wie er war.
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames: { ...frames, sent: { x1: frame } } } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt.frames, { ...frames, sent: { x1: frame } });
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames: { sent: { x1: frame }, known: [], went: { nodes: {}, frames: {} }, was: 'x' } } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt.frames, { sent: { x1: frame }, known: [] });
  // Unbrauchbares fällt heraus, der Rest bleibt: ein kaputter Eintrag, ein neuer Rahmen unter „gesendet“, eine Zeit, die keine ist.
  const broken = {
    sent: {}, known: [], since: 17,
    went: { nodes: { i11: { parent: 'i10', pos: 'oben' }, i10: { color: 'red' }, i30: { color: 'bunt' }, i12: 7 }, frames: { f4: null, x1: frame, f6: { label: 7 } } },
    was: { nodes: { i10: { color: 'blue', icons: 'viele' }, i30: 'x' }, frames: { f4: frame, f5: null } },
  };
  saveDraft(storage, '7:alpha', { overlay, bases: {}, stamp: 5, inDoubt: { ...base, frames: broken } });
  assert.deepEqual(loadDraft(storage, '7:alpha').inDoubt.frames, {
    sent: {}, known: [], went: { nodes: { i10: { color: 'red' } }, frames: { f4: null } }, was: { nodes: {}, frames: { f4: frame } },
  });
});
