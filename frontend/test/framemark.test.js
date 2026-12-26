// Rahmen-Marke (Vertrag K4): Lässt sich die Antwort nicht abholen, erkennt die Karte ihren eben gesendeten neuen Rahmen
// daran, dass die Person ihn gespeichert hat (by) und seine Nummer über der Marke des Stands beim Senden liegt – nicht
// mehr an Uhrzeiten. Nannte jener Stand keine Marke, gilt weiter der Vergleich der Zeiten.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCreatedFrames } from '../src/model/frames.js';
import { loadDraft, saveDraft } from '../src/state/draft.js';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { browserStorage, ledgerServer } from './ledger.js';

const frame = (extra = {}) => ({ label: 'Neu', color: 'blue', kind: 'nodes', nodes: ['i30'], ...extra });

test('Mein neuer Rahmen: by = ich und Nummer über der Marke – die Uhrzeit spielt keine Rolle', () => {
  const found = (extra) => matchCreatedFrames({ x1: frame() }, new Set(), {
    user: { id: 7 }, issues: [{ id: 30 }], projects: [], layout: { frames: [frame({ id: 17, by: 7, at: '2026-12-23T08:00:00Z', ...extra })] },
  }, '2026-12-23T08:00:00Z', 16);
  assert.deepEqual(found({}), { x1: 'f17' });
  // Ende der Sommerzeit oder eine falsch gehende Uhr: Der Zeitpunkt liegt eine Stunde vor dem Senden – es ist trotzdem meiner.
  assert.deepEqual(found({ at: '2026-12-23T07:00:00Z' }), { x1: 'f17' });
  assert.deepEqual(found({ at: null }), { x1: 'f17' });
  // Ein eigener von davor, der erst jetzt sichtbar ist, trägt eine Nummer bis zur Marke – auch wenn er eben gespeichert wurde.
  assert.deepEqual(found({ id: 16, at: '2026-12-23T09:00:00Z' }), {});
  assert.deepEqual(found({ by: 9 }), {});
  assert.deepEqual(found({ by: null }), {});
});

test('Ohne Marke gilt weiter der Vergleich der Zeiten', () => {
  const found = (at) => matchCreatedFrames({ x1: frame() }, new Set(), {
    user: { id: 7 }, issues: [{ id: 30 }], projects: [], layout: { frames: [frame({ id: 17, by: 7, at })] },
  }, '2026-12-23T08:00:00Z');
  assert.deepEqual(found('2026-12-23T07:59:56Z'), { x1: 'f17' });
  assert.deepEqual(found('2026-12-23T07:00:00Z'), {});
});

test('Der Entwurf trägt die Marke; Unbrauchbares fällt weg', () => {
  const marked = (mark) => {
    const storage = browserStorage();
    const frames = { sent: { x1: frame() }, known: [], mark };
    saveDraft(storage, 'x', { overlay: { edits: {}, created: {}, deleted: [], seq: 0 }, inDoubt: { created: {}, known: [], frames } });
    return loadDraft(storage, 'x').inDoubt.frames.mark;
  };
  assert.deepEqual([16, 0, -1, 1.5, '16', undefined].map(marked), [16, 0, undefined, undefined, undefined, undefined]);
});

test('Antwort nicht abzuholen: Der eigene Rahmen entsteht nicht doppelt, auch wenn sein Zeitpunkt eine Stunde danebenliegt – auch nach dem Neuladen', async () => {
  for (const reload of [false, true]) {
    const server = ledgerServer();
    delete server.io.settle; // nur der bisherige Weg
    const open = () => createController({ payload: server.view(), io: server.io });
    let controller = open();
    controller.addFrame({ kind: 'nodes', nodes: ['i30'], label: 'Neu' });
    server.mode = ['lost'];
    server.down = new ApiError('network', 'offline');
    await controller.save();
    server.down = null;
    server.data.layout.frames[0].at = '2026-12-23T06:00:00Z';
    if (reload) {
      const storage = browserStorage();
      saveDraft(storage, 'x', controller.draft());
      controller = open();
      await controller.restoreDraftSettled(loadDraft(storage, 'x'));
    }
    await controller.save();
    assert.equal(server.data.layout.frames.length, 1, `neu geladen: ${reload}`);
    assert.equal(controller.dirty, false);
  }
});
