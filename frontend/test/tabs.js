// Ein Browser mit mehreren Tabs derselben Karte für die Tests zum Speichern: app/saving.js und app/drafts.js mit der echten Steuerung gegen den
// nachgebauten Server (ledger.js). Jeder Tab hat sein eigenes Fenster; der Speicher ist für alle derselbe, und schreibt einer,
// hören es die anderen („storage“).
//   browser(server, { talk, lag })
//     talk: Die Tabs können miteinander reden (BroadcastChannel); sonst wissen sie nichts voneinander
//     lag: So viele Augenblicke dauert es, bis ein Tab sieht, was ein anderer in den Speicher schrieb. Jeder Tab läuft in einem
//     eigenen Prozess und hat eine eigene Abschrift: Was er schreibt, steht dort sofort, bei den anderen erst später. 0: sofort
//     → { storage, openTab(), slots(): die Entwürfe, die im Speicher liegen, stored(): der jüngste }
//   openTab({ bundle, … }) → der Tab. bundle: die Fassung des Skripts; der Rest geht an createController
//     offered    Promise, erfüllt, sobald das Angebot steht
//     text(id), buttons(id), press(id, name)   die Hinweise über der Karte und ihre Schaltflächen
//     leave()    die Seite ist weg: Was sie noch täte, geschieht nicht mehr
//     freeze()   der Browser hat sie eingefroren: Sie hört nichts und antwortet nicht; thaw() taut sie wieder auf
//     block()    sein Hauptfaden steckt in einer langen Aufgabe: Was andere in den Speicher schreiben, sieht er erst, wenn er das
//                nächste Mal zur Ruhe kommt (setTimeout) – der Browser reicht es ihm nicht mitten in der Aufgabe;
//     calm()     die Aufgabe ist vorbei
//     onPause()  läuft zwischen zwei Nachfragen, onBeat() in jeder kurzen Pause, die ein Tab auf die anderen wartet
import { AsyncLocalStorage } from 'node:async_hooks';
import { initI18n } from '../src/i18n.js';
import { browserStorage } from './ledger.js';
import { readLocale } from './locale.js';

// Welches Fenster „window“ ist, hängt daran, welcher Tab gerade läuft – auch nach einem await.
const here = new AsyncLocalStorage();
let outside = { addEventListener() {} };
Object.defineProperty(globalThis, 'window', { configurable: true, get: () => here.getStore() ?? outside, set: (window) => { outside = window; } });
const { createSaving } = await import('../src/app/saving.js');
const { createDrafts } = await import('../src/app/drafts.js');
const { createController } = await import('../src/app/controller.js');
const { createVersionCheck } = await import('../src/app/version.js');
const { loadDraft } = await import('../src/state/draft.js');
initI18n(readLocale('de'));

export const VIEW = '7:p1';
export const settled = () => new Promise((resolve) => { setImmediate(resolve); });

export function browser(server, { talk = false, lag = 0 } = {}) {
  const storage = browserStorage();
  const tabs = [];
  const channels = [];
  const moments = async (count) => { for (let turn = 0; turn < count; turn += 1) await settled(); };
  const slots = () => storage.keys().filter((key) => key.startsWith(`attoWbsDraft:${VIEW}`) && !key.endsWith('!'))
    .map((key) => loadDraft({ getItem: () => storage.getItem(key) }, VIEW)).sort((a, b) => b.stamp - a.stamp);

  function openTab({ bundle = '9.9.9', ...options } = {}) {
    const listeners = {};
    const notes = new Map();
    const missed = []; // was ein eingefrorener Tab nicht gehört hat
    const tab = { notes, waits: [], reloads: 0, dead: false, frozen: false, onPause: null, onBeat: null };
    const hear = (type, event = {}) => {
      if (tab.dead) return;
      if (tab.frozen) missed.push([type, event]);
      else here.run(window, () => { for (const listener of listeners[type] ?? []) listener(event); });
    };
    // Die Tabs reden miteinander: Eine Nachricht kommt bei allen anderen an, einen Augenblick später.
    class Channel {
      constructor(name) {
        Object.assign(this, { name, onmessage: null });
        channels.push(this);
      }

      close() { channels.splice(channels.indexOf(this), 1); }

      postMessage(data) {
        for (const other of channels) {
          if (other === this || other.name !== this.name) continue;
          setImmediate(() => { if (channels.includes(other) && !other.tab.dead && !other.tab.frozen) other.onmessage?.({ data: structuredClone(data) }); });
        }
      }
    }
    let pile = null; // was andere in den Speicher schrieben, während der Hauptfaden steckte (siehe block)
    const window = {
      addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); },
      location: { reload: () => { tab.reloads += 1; } },
      setTimeout: (done, ms) => {
        const stuck = pile !== null;
        const beat = async () => {
          await moments(ms ? 3 + 2 * lag : 1);
          if (ms) await tab.onBeat?.(ms);
          // Wer den Zeitgeber erst aus der langen Aufgabe heraus stellt, kommt nach dem dran, was inzwischen wartet. War er
          // schon vorher gestellt, steht das nicht fest: Hier kommt er zuerst.
          if (stuck) catchUp();
          done();
          await settled();
          catchUp();
        };
        void beat();
      },
      ...(talk ? { BroadcastChannel: class extends Channel { constructor(name) { super(name); this.tab = tab; } } } : {}),
    };
    // Die Abschrift des Tabs. unsent: eigene Änderungen, die noch unterwegs sind – sie gehen fremden an derselben Stelle vor.
    const copy = new Map(storage.keys().map((key) => [key, storage.getItem(key)]));
    const unsent = new Map();
    const put = (items, key, value) => (value === null ? items.delete(key) : items.set(key, value));
    const catchUp = () => {
      const late = pile ?? [];
      pile = null;
      for (const [key, value] of late) tab.see(key, value);
    };
    tab.block = () => { pile ??= []; };
    tab.calm = catchUp;
    tab.see = (key, value) => {
      if (pile) pile.push([key, value]);
      else if (!unsent.get(key)) {
        put(copy, key, value);
        tab.hear('storage', { key, newValue: value });
      }
    };
    const arrive = (key, value) => {
      const { full } = storage; // Platz hatte es beim Schreiben
      storage.full = false;
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      storage.full = full;
      for (const other of tabs) if (other !== tab) other.see(key, value);
    };
    const write = (key, value) => {
      if (tab.dead) return;
      if (value !== null && !storage.fits(value)) throw new Error('QuotaExceededError');
      put(copy, key, value);
      if (!lag) {
        arrive(key, value);
        return;
      }
      unsent.set(key, (unsent.get(key) ?? 0) + 1);
      void moments(lag).then(() => {
        unsent.set(key, unsent.get(key) - 1);
        arrive(key, value);
      });
    };
    const own = {
      get length() { return copy.size; },
      key: (at) => [...copy.keys()][at] ?? null,
      getItem: (key) => copy.get(key) ?? null,
      setItem: (key, value) => write(key, String(value)),
      removeItem: (key) => write(key, null),
    };
    const state = { controller: null, editor: null, lastLayout: null, focusKey: null };
    const notice = {
      show: (id, text, kind = 'info', { actions = [], closable = false, timeout = 0 } = {}) => notes.set(id, { text, kind, closable, stays: timeout <= 0, actions }),
      hide: (id) => notes.delete(id),
    };
    const list = { open: false, setOpen(open) { this.open = open; }, render() {} };
    Object.assign(tab, { hear, window, list, state, sidebar: { flush() {}, dirty: false } });
    // Alles, was der Tab tut, geschieht in seinem Fenster.
    const inside = (work) => (...args) => here.run(window, () => work(...args));
    const saving = createSaving({
      state, sidebar: tab.sidebar, pending: list, scene: {}, viewport: {}, notice, locale: 'de',
      focusMap() {}, covered: () => ({}), revealNode() {}, showNode() {}, withinBranch: () => true, setFocus() {}, refreshToolbar() {}, refreshSidebar() {},
      forgetDetailFailure: () => false, forgetValueFailure: () => false,
    });
    const { openPending, revealShown } = saving;
    const drafts = inside(createDrafts)({
      state, sidebar: tab.sidebar, notice, locale: 'de', viewId: VIEW, safeStorage: () => own, focusMap() {}, openPending, revealShown,
    });
    tab.saving = Object.fromEntries(Object.entries({ ...saving, ...drafts }).map(([name, work]) => [name, inside(work)]));
    const { checkVersion } = createVersionCheck({ state, notice, bundle, reloadPage: tab.saving.reloadPage });
    // Eine Seite, die es nicht mehr gibt, sendet nichts und bekommt keine Antwort.
    const never = new Promise(() => {});
    const io = Object.fromEntries(Object.keys(server.io).map((name) => [name, async (...args) => {
      if (tab.dead) return never;
      try {
        return await server.io[name](...args);
      } finally {
        if (tab.dead) await never;
      }
    }]));
    tab.controller = createController({
      ...options, payload: server.view(), io,
      onChange: inside((reason) => {
        if (tab.dead || !state.controller) return;
        tab.saving.showWaiting();
        if (reason !== 'busy') checkVersion();
        if (reason === 'edit') tab.saving.keepDraft();
      }),
      onSend: () => tab.saving.sending(),
      onLost: (lost) => tab.saving.showLost(lost, tab.controller),
      pause: async (ms) => {
        tab.waits.push(ms);
        await tab.onPause?.();
        if (tab.dead) await new Promise(() => {});
      },
    });
    state.controller = tab.controller;
    tab.text = (id) => notes.get(id)?.text ?? null;
    tab.buttons = (id) => notes.get(id).actions.map((action) => action.label);
    tab.press = (id, name) => {
      const action = notes.get(id)?.actions.find((item) => item.name === name);
      if (!action) throw new Error(`Der Hinweis „${id}“ hat keine Schaltfläche ${name}: ${tab.text(id)}`);
      return inside(action.onClick)();
    };
    tab.leave = () => {
      hear('pagehide');
      tab.dead = true;
    };
    tab.freeze = () => { tab.frozen = true; };
    tab.thaw = () => {
      tab.frozen = false;
      for (const [type, event] of missed.splice(0)) hear(type, event);
    };
    tabs.push(tab);
    tab.offered = tab.saving.offerDraft();
    checkVersion();
    return tab;
  }
  return { storage, openTab, slots, stored: () => slots()[0] ?? null };
}

export const add = ({ controller }, parent, subject) => {
  controller.beginCreate(parent);
  return controller.commitCreate(subject);
};

// Die Seite lädt neu, während ihre erste Anfrage unterwegs ist. → { server, …browser, tab: die neue Seite }
export async function crashed(server, change, mode, options) {
  const world = browser(server, options);
  const tab = world.openTab();
  change(tab);
  server.mode = [mode].flat();
  const at = server.mode.length;
  server.onApply = () => { if (server.bodies.length >= at) tab.leave(); };
  void tab.saving.save();
  for (let turn = 0; turn < 6; turn += 1) await settled();
  server.onApply = null;
  const next = world.openTab();
  await next.offered;
  return { server, ...world, tab: next };
}
