// Eine Seite mit der Karte für die Tests zum Speichern: die echte Steuerung gegen den nachgebauten Server (ledger.js), mit
// Entwurf und Neuladen. Was app/saving.js daraus macht, prüfen die Tests mit tabs.js.
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError } from '../src/api.js';
import { describeLost } from '../src/model/describe.js';
import { saveDraft, loadDraft } from '../src/state/draft.js';
import { initI18n, t } from '../src/i18n.js';
import { browserStorage, ledgerServer } from './ledger.js';
import { readLocale } from './locale.js';

initI18n(readLocale('de'));
export const offline = () => new ApiError('network', 'offline');

// Eine Seite mit der Karte. waits: wie lange sie zwischen zwei Nachfragen wartete (ms); onPause(ms): währenddessen.
// storage: der Speicher des Browsers – vor jeder Anfrage und nach jeder Änderung liegt dort der Entwurf, wie in app/saving.js.
export function pageOn(server, { storage = browserStorage(), ...options } = {}) {
  const page = { lost: [], said: [], waits: [], storage, onPause: null, dead: false, stored: () => loadDraft(storage, 'x') };
  const keep = () => {
    const { controller } = page;
    if (!controller || page.dead) return;
    if (controller.dirty) saveDraft(storage, 'x', { ...controller.draft(), stamp: 1 });
    else storage.removeItem('attoWbsDraft:x');
  };
  page.controller = createController({
    payload: server.view(), io: server.io,
    onChange: (reason) => { if (reason === 'edit') keep(); },
    onSend: () => {
      keep();
      return page.onSend?.();
    },
    pause: async (ms) => {
      page.waits.push(ms);
      await page.onPause?.(ms);
    },
    onLost: (what) => {
      page.lost.push(what);
      page.said.push(describeLost(what, { tree: page.controller.tree, payload: page.controller.payload, t }).join(' '));
    },
    ...options,
  });
  return page;
}
export const start = (options = {}, server = ledgerServer(options.server)) => Object.assign(pageOn(server, options), { server });
export const add = (controller, parent, subject) => {
  controller.beginCreate(parent);
  return controller.commitCreate(subject);
};
// Die Seite ist weg (neu geladen, abgestürzt), während eine Anfrage unterwegs ist: Was sie danach noch täte, geschieht nicht.
export const leave = (page) => {
  page.controller.setAway(true);
  page.dead = true;
};
// Die Seite lädt neu – die alte ist tot –, und die Person holt den Entwurf zurück.
export async function reload(server, storage, how = 'restoreDraftSettled') {
  const page = pageOn(server, { storage });
  const draft = page.stored();
  page.controller.hold('rules.draft_pending');
  page.restored = await page.controller[how](draft);
  return page;
}
export const heldOf = (controller) => controller.pending().filter((change) => change.held).map((change) => [change.key, change.held.status]);

// Die Antwort geht verloren, und gleich danach ist der Server nicht zu erreichen: Der Ausgang bleibt offen.
export async function leftOpen(change, { mode = 'lost', ...options } = {}) {
  const page = start(options);
  const { server, controller } = page;
  await controller.ensureDetails(['i30', 'i12']);
  change(controller, server);
  server.mode = [mode];
  server.down = offline();
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.outcomeOpen, true);
  server.down = null;
  server.details = 0;
  return page;
}

// Neu geladen, während Redmine arbeitet; die Person wartet nicht, sondern arbeitet mit dem ungeklärten Entwurf weiter.
export async function openly(change, mode = 'half') {
  const first = start();
  const { server, storage } = first;
  await first.controller.ensureDetails(['i30']);
  change(first.controller);
  server.mode = [mode];
  server.onApply = () => leave(first);
  first.controller.save();
  await new Promise((resolve) => { setImmediate(resolve); });
  server.onApply = null;
  const page = await reload(server, storage);
  assert.equal(page.restored, null);
  assert.equal(page.controller.locked, 'rules.draft_pending');
  page.controller.restoreDraftOpen(page.stored());
  assert.deepEqual([page.controller.locked, page.controller.outcomeOpen, page.controller.dirty], [null, true, true]);
  assert.equal(page.stored().inDoubt.save, server.bodies[0].save); // auch der neue Entwurf kennt die Anfrage
  return Object.assign(page, { server });
}
