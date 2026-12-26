// Werte setzen durch Ziehen (app/values.js): Was erlaubt ist, steht in der Auskunft je Ticket. War sie nicht zu
// laden, sagt der Hinweis am Zeiger das, statt bei „wird noch geladen“ stehen zu bleiben. Ist der Server wieder
// erreichbar – nach gelungenem Speichern ruft app/saving.js dafür forgetValueFailure –, ist der Vermerk weg.
// Das echte Modul läuft gegen nachgestellte Nachbarn; die Sätze kommen aus der deutschen Sprachdatei.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createValues } from '../src/app/values.js';
import { initI18n } from '../src/i18n.js';
import { readLocale } from './locale.js';

initI18n(readLocale('de'));

const LOADING = 'Die Angaben zu diesem Ticket werden noch geladen.';
const FAILED = 'Die Angaben zu dieser Auswahl ließen sich nicht laden.';

// Eine Karte, nach dem Status gefärbt, mit einem Ticket, dessen Auskunft noch fehlt.
// server.down: Die Frage nach der Auskunft scheitert.
function setup() {
  const server = { down: true, asked: 0 };
  const seen = { redrawn: 0 }; // so oft hat ein laufendes Ziehen seine Stelle neu bewertet
  const controller = {
    tree: { nodes: new Map([['i7', { key: 'i7', kind: 'issue', id: 7, data: { subject: 'Konzept' } }]]) },
    busy: false,
    ensureDetails: () => {
      server.asked += 1;
      return server.down ? Promise.reject(new Error('Netz weg')) : Promise.resolve();
    },
    detailState: () => 'missing',
    can: { setField: () => ({ ok: false, reason: 'rules.details_pending' }) },
    valueOf: () => null,
    isSelected: () => true,
    setField() {},
  };
  const values = createValues({
    state: { controller, lastScale: { mode: 'status_id', entries: [{ key: 's2', value: 2, label: 'In Bearbeitung' }] } },
    scene: { markDrop() {} },
    pick() {},
    focusMap() {},
    refreshDrag: () => { seen.redrawn += 1; },
    dragKeys: (key) => [key],
  });
  // Was der Hinweis am Zeiger sagt, wenn der Eintrag „In Bearbeitung“ der Legende über dem Ticket steht.
  const hint = () => values.describeValue('s2', 'i7').text;
  return { values, server, seen, hint };
}

const settle = async () => {
  for (let round = 0; round < 5; round++) await new Promise((resolve) => { setImmediate(resolve); });
};

test('War die Auskunft beim Ziehen nicht zu laden, sagt der Hinweis das – und das Ziehen bewertet seine Stelle neu', async () => {
  const { server, seen, hint } = setup();
  assert.equal(hint(), LOADING);
  await settle();
  assert.equal(seen.redrawn, 1);
  assert.equal(hint(), FAILED);
  await settle();
  assert.equal(seen.redrawn, 1); // derselbe Fehler noch einmal: kein neues Zeichnen, keine Schleife
  assert.equal(server.asked, 2);
});

test('forgetValueFailure: Der Vermerk ist weg – der Hinweis sagt wieder „wird noch geladen“ – und es meldet, dass einer da war', async () => {
  const { values, server, hint } = setup();
  hint();
  await settle();
  assert.equal(hint(), FAILED);
  await settle();

  server.down = false; // der Server ist wieder erreichbar
  assert.equal(values.forgetValueFailure(), true);
  assert.equal(hint(), LOADING);
  await settle();
  assert.equal(hint(), LOADING); // die Auskunft kam: kein Vermerk mehr
});

test('forgetValueFailure meldet nur dann einen Vermerk, wenn einer da ist', async () => {
  const { values, hint } = setup();
  assert.equal(values.forgetValueFailure(), false); // nichts ist gescheitert
  hint();
  await settle();
  assert.equal(values.forgetValueFailure(), true);
  assert.equal(values.forgetValueFailure(), false); // schon vergessen
});

test('Gelingt die Auskunft später von selbst, ist der Vermerk ebenfalls weg', async () => {
  const { values, server, hint } = setup();
  hint();
  await settle();
  assert.equal(hint(), FAILED);
  await settle();
  server.down = false;
  hint(); // jedes Bewerten fragt erneut – diesmal mit Erfolg
  await settle();
  assert.equal(values.forgetValueFailure(), false);
});

// --- Was Loslassen bedeutete, und was es tut ---

// Eine Karte, nach dem Status gefärbt, mit zwei Tickets, deren Auskunft da ist: i7 ist „Neu“ (1), i8 „In Bearbeitung“ (2).
// chosen: die Tickets, für die ein Wert gilt, wenn er auf i7 oder i8 fällt (die Auswahl). picked: was gewählt ist.
function loaded({ chosen = null, picked = [] } = {}) {
  const status = { i7: 1, i8: 2 };
  const seen = { set: [], picked: [], mapFocus: 0 };
  const issue = (key) => [key, { key, kind: 'issue', id: Number(key.slice(1)), data: { subject: 'Konzept' } }];
  const controller = {
    tree: { nodes: new Map([['p1', { key: 'p1', kind: 'project', id: 1, data: { name: 'Haupt' } }], issue('i7'), issue('i8')]) },
    busy: false,
    ensureDetails: () => Promise.resolve(),
    detailState: () => 'ready',
    can: { setField: () => ({ ok: true }) },
    valueOf: (key) => status[key],
    isSelected: (key) => picked.includes(key),
    setField: (...args) => { seen.set.push(args); },
  };
  const entries = [{ key: 's1', value: 1, label: 'Neu' }, { key: 's2', value: 2, label: 'In Bearbeitung' }, { key: 'none', value: null, label: null }];
  const values = createValues({
    state: { controller, lastScale: { mode: 'status_id', entries } },
    scene: { markDrop() {} },
    pick: (key) => { seen.picked.push(key); },
    focusMap: () => { seen.mapFocus += 1; },
    refreshDrag() {},
    dragKeys: (key) => chosen ?? [key],
  });
  return { values, controller, seen };
}

test('Der Hinweis am Zeiger sagt, was Loslassen setzte – für ein Ticket und für mehrere gewählte', () => {
  const one = loaded().values;
  assert.deepEqual(one.describeValue('s2', 'i7'), { ok: true, text: 'Setzt Status auf „In Bearbeitung“' });
  assert.deepEqual(one.describeValue('none', 'i7'), { ok: true, text: 'Leert Status' });
  const both = loaded({ chosen: ['i7', 'i8'] }).values;
  assert.deepEqual(both.describeValue('s2', 'i7'), { ok: true, text: 'Setzt Status bei 2 Tickets auf „In Bearbeitung“' }); // eines hat ihn noch nicht
  assert.deepEqual(both.describeValue('none', 'i7'), { ok: true, text: 'Leert Status bei 2 Tickets' });
});

test('Hat das Ticket den Wert schon, sagt der Hinweis das – bei mehreren gewählten nur, wenn alle ihn haben, und dann in der Mehrzahl', () => {
  const one = loaded().values;
  assert.deepEqual(one.describeValue('s1', 'i7'), { ok: false, text: 'Das Ticket hat diesen Wert schon.' });
  const both = loaded({ chosen: ['i7', 'i8'] });
  both.controller.valueOf = () => 2; // beide sind „In Bearbeitung“
  assert.deepEqual(both.values.describeValue('s2', 'i7'), { ok: false, text: 'Alle gewählten Tickets haben diesen Wert schon.' });
});

test('Wo sich kein Wert setzen lässt, nennt der Hinweis den Grund: auf einem Projekt, während des Speicherns, neben der Karte', () => {
  const { values, controller } = loaded();
  assert.deepEqual(values.describeValue('s2', 'p1'), { ok: false, text: 'Projekte lassen sich in der Karte nicht bearbeiten.' });
  assert.deepEqual(values.describeValue('s2', 'i99'), { ok: false, text: '' }); // kein Knoten der Karte
  assert.deepEqual(values.describeValue('gibt-es-nicht', 'i7'), { ok: false, text: '' }); // kein Eintrag der Legende
  controller.busy = true;
  assert.deepEqual(values.describeValue('s2', 'i7'), { ok: false, text: 'Die Karte speichert gerade.' });
});

test('Loslassen setzt den Wert für die Auswahl, wählt das Ticket, wenn es nicht schon gewählt war, und gibt der Karte die Tastatur zurück', () => {
  const fresh = loaded();
  fresh.values.applyValue('s2', 'i7');
  assert.deepEqual(fresh.seen, { set: [[['i7'], 'status_id', 2]], picked: ['i7'], mapFocus: 1 });

  // Gehört das Ticket zur Auswahl, bleibt sie, wie sie ist, und der Wert gilt für alle gewählten.
  const chosen = loaded({ chosen: ['i7', 'i8'], picked: ['i7', 'i8'] });
  chosen.values.applyValue('none', 'i8');
  assert.deepEqual(chosen.seen, { set: [[['i7', 'i8'], 'status_id', null]], picked: [], mapFocus: 1 });

  // Während die Karte speichert, geschieht nichts – auch nicht für einen Eintrag, den es nicht gibt.
  const busy = loaded();
  busy.controller.busy = true;
  busy.values.applyValue('s2', 'i7');
  busy.controller.busy = false;
  busy.values.applyValue('gibt-es-nicht', 'i7');
  assert.deepEqual(busy.seen, { set: [], picked: [], mapFocus: 0 });
});
