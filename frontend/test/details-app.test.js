// Die Seitenleiste (app/details.js) vermerkt, für welche Auswahl die Auskunft nicht zu laden war: Sie sagt es
// dann, statt endlos zu fragen. Ist der Server wieder erreichbar – nach gelungenem Speichern ruft app/saving.js
// dafür forgetDetailFailure –, ist der Vermerk weg, und die Leiste lädt von selbst wieder.
// Das echte Modul läuft gegen nachgestellte Nachbarn; was die Leiste zeigt, steht in dem Modell, das sie zum
// Zeichnen bekommt (ui/sidebar.js schreibt zu „failed“ den Satz „… ließen sich nicht laden“ und „Erneut versuchen“).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../src/api.js';
import { createDetails } from '../src/app/details.js';
import { initI18n } from '../src/i18n.js';
import { readLocale } from './locale.js';

initI18n(readLocale('de'));

// Eine Karte mit Tickets, deren Auskunft noch fehlt; gewählt ist das erste.
// answer(keys, known): was der Server auf die Frage nach der Auskunft antwortet – wirft er (oder scheitert sein
//   Versprechen), war sie nicht zu laden. In known trägt er ein, was die Karte danach über ein Ticket weiß
//   ('gone': Das Ticket gibt es nicht mehr); sonst fehlt die Auskunft weiter.
// comment(): was der Server auf einen Kommentar antwortet.
function setup({ answer = () => { throw new ApiError('network'); }, tickets = ['i7'], comment = () => {} } = {}) {
  const asked = [];  // die Anfragen an den Server
  const drawn = [];  // was die Seitenleiste der Reihe nach zu zeichnen bekam
  const known = {};
  const seen = { set: [], comments: [] }; // was aus Eingaben wurde: Änderungen der Karte, Kommentare an Redmine
  const rules = { setField: { ok: true } }; // ob die Karte eine Eingabe annimmt
  const node = (key) => ({ key, kind: 'issue', id: Number(key.slice(1)), parent: 'p1', data: { subject: 'Konzept' }, removed: false, changed: [] });
  const controller = {
    tree: { nodes: new Map(tickets.map((key) => [key, node(key)])) },
    selection: tickets[0],
    selected: [tickets[0]],
    payload: {},
    busy: false,
    dayOf: null,
    detailState: (key) => known[key] ?? 'missing',
    rollupOf: () => null,
    warnings: () => ({ byNode: new Map() }),
    ensureDetails: async (keys) => {
      asked.push(keys.join(','));
      await answer(keys, known);
    },
    can: { setField: () => rules.setField },
    setField: (...args) => { seen.set.push(args); },
    comment: async (key, text) => {
      seen.comments.push([key, text]);
      await comment();
    },
  };
  const state = { controller, lastLayout: null, detailsChosen: null };
  const details = createDetails({
    state,
    open: true,
    sidebar: { render: (model) => drawn.push(model), setOpen() {} },
    toolbar: { setDetails() {} },
    scene: { rectOf: () => null },
    viewport: { reveal() {} },
    notice: { show() {}, hide() {} },
    locale: 'de',
    covered: () => ({}),
    persist() {},
    pick() {},
    revealNode() {},
    focusMap() {},
  });
  // Was die Leiste gerade zeigt: 'loading' (lädt), 'failed' (nicht zu laden; reason sagt, woran es lag), 'gone'.
  const shows = () => ({ state: drawn.at(-1).state, ...(drawn.at(-1).reason ? { reason: drawn.at(-1).reason } : {}) });
  // Ein anderes Ticket wählen: Die Karte zeichnet danach auch die Leiste.
  const select = (key) => {
    controller.selection = key;
    controller.selected = [key];
    details.refreshSidebar();
  };
  return { details, controller, state, asked, drawn, shows, select, seen, rules };
}

// Was angestoßen ist, zu Ende laufen lassen (Antworten des Servers, die schon da sind).
const settle = async () => {
  for (let round = 0; round < 5; round++) await new Promise((resolve) => { setImmediate(resolve); });
};
// Die Leiste fragt kurz verzögert (120 ms), damit schnelles Durchwählen nicht je Knoten eine Anfrage auslöst.
async function wait(context) {
  context.mock.timers.tick(120);
  await settle();
}

test('War die Auskunft nicht zu laden, sagt die Seitenleiste das und fragt nicht von selbst weiter', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, asked, shows } = setup();
  details.refreshSidebar();
  assert.deepEqual(shows(), { state: 'loading' });
  await wait(context);
  assert.deepEqual(shows(), { state: 'failed', reason: 'network' });
  assert.deepEqual(asked, ['i7']);
  // Jede weitere Zeichnung der Karte zeichnet auch die Leiste: Es bleibt bei dem Satz, ohne neue Anfrage.
  details.refreshSidebar();
  await wait(context);
  assert.deepEqual(shows(), { state: 'failed', reason: 'network' });
  assert.deepEqual(asked, ['i7']);
});

test('Lag es an der abgelaufenen Anmeldung, nennt die Seitenleiste das', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, shows } = setup({ answer: () => { throw new ApiError('auth'); } });
  details.refreshSidebar();
  await wait(context);
  assert.deepEqual(shows(), { state: 'failed', reason: 'auth' });
});

test('forgetDetailFailure: Der Vermerk ist weg – die Seitenleiste lädt wieder – und es meldet, dass einer da war', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, asked, shows } = setup();
  details.refreshSidebar();
  await wait(context);
  assert.deepEqual(shows(), { state: 'failed', reason: 'network' });

  assert.equal(details.forgetDetailFailure(), true); // es war etwas vermerkt: Wer ruft, zeichnet die Leiste neu
  details.refreshSidebar();
  assert.deepEqual(shows(), { state: 'loading' }); // nicht mehr „nicht zu laden“
  await wait(context);
  assert.deepEqual(asked, ['i7', 'i7']); // und die Frage geht wieder hinaus
});

test('forgetDetailFailure meldet nur dann einen Vermerk, wenn einer da ist', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details } = setup();
  assert.equal(details.forgetDetailFailure(), false); // nichts ist gescheitert
  details.refreshSidebar();
  await wait(context);
  assert.equal(details.forgetDetailFailure(), true);
  assert.equal(details.forgetDetailFailure(), false); // schon vergessen
});

test('„Erneut versuchen“ nimmt den Vermerk ebenfalls weg: Danach gibt es nichts mehr zu vergessen', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, asked, shows } = setup();
  details.refreshSidebar();
  await wait(context);
  details.retryDetails();
  assert.deepEqual(shows(), { state: 'loading' });
  assert.equal(details.forgetDetailFailure(), false);
  await wait(context);
  assert.deepEqual(asked, ['i7', 'i7']);
});

test('Antwortet der Server, ohne dass die Auskunft danach da ist, fragt die Leiste dreimal – dann sagt sie „nicht zu laden“, statt endlos zu fragen', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, asked, shows } = setup({ answer: () => {} }); // die Antwort kommt, hilft aber nicht
  details.refreshSidebar();
  await wait(context);
  assert.deepEqual([asked.length, shows()], [1, { state: 'loading' }]);
  await wait(context);
  assert.deepEqual([asked.length, shows()], [2, { state: 'loading' }]);
  await wait(context);
  assert.deepEqual([asked.length, shows()], [3, { state: 'failed', reason: 'network' }]);
  await wait(context);
  assert.equal(asked.length, 3); // dabei bleibt es
  // „Erneut versuchen“ zählt wieder von vorn: drei neue Versuche, nicht sofort wieder „nicht zu laden“.
  details.retryDetails();
  assert.deepEqual(shows(), { state: 'loading' });
  await wait(context);
  await wait(context);
  assert.deepEqual([asked.length, shows()], [5, { state: 'loading' }]);
  await wait(context);
  assert.deepEqual([asked.length, shows()], [6, { state: 'failed', reason: 'network' }]);
});

test('Gelingt danach die Auskunft zu einer anderen Auswahl, ist der Server wieder erreichbar: Der Vermerk ist weg, und die Leiste lädt auch die erste von selbst wieder', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { details, asked, shows, select } = setup({
    tickets: ['i7', 'i8'],
    // Die Frage nach i7 scheitert; auf die nach i8 antwortet der Server: Das Ticket gibt es nicht mehr.
    answer: (keys, known) => {
      if (keys.includes('i7')) throw new ApiError('network');
      known.i8 = 'gone';
    },
  });
  details.refreshSidebar();
  await wait(context);
  assert.deepEqual(shows(), { state: 'failed', reason: 'network' });
  select('i8');
  await wait(context);
  assert.deepEqual(shows(), { state: 'gone' });
  select('i7'); // zurück beim ersten Ticket
  assert.deepEqual(shows(), { state: 'loading' }); // nicht mehr „nicht zu laden“
  await wait(context);
  assert.deepEqual(asked, ['i7', 'i8', 'i7']); // und die Frage geht von selbst wieder hinaus
});

test('Eine Antwort, die erst kommt, nachdem etwas anderes gewählt ist, wird übergangen: kein Vermerk für die frühere Auswahl, kein neues Zeichnen', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  for (const outcome of ['scheitert', 'gelingt']) {
    const open = {}; // die Anfragen, auf die der Server noch nicht geantwortet hat
    const { details, asked, drawn, shows, select } = setup({
      tickets: ['i7', 'i8'],
      answer: (keys) => new Promise((resolve, reject) => { open[keys.join(',')] = { resolve, reject }; }),
    });
    details.refreshSidebar();
    await wait(context); // die Frage nach i7 ist hinaus, die Antwort lässt auf sich warten
    assert.deepEqual(asked, ['i7']);
    select('i8'); // inzwischen ist das andere Ticket gewählt
    assert.deepEqual(shows(), { state: 'loading' });
    const before = drawn.length;
    if (outcome === 'scheitert') open.i7.reject(new ApiError('network'));
    else open.i7.resolve();
    await settle();
    assert.equal(drawn.length, before, `die späte Antwort ${outcome}: Die Leiste zeigt längst i8 und wird nicht neu gezeichnet`);
    select('i7'); // zurück beim ersten Ticket: Es gilt nicht als „nicht zu laden“
    assert.deepEqual(shows(), { state: 'loading' }, outcome);
    await wait(context);
    assert.deepEqual(asked, ['i7', 'i7'], outcome); // die Auskunft wird neu geholt
  }
});

test('Eine Eingabe der Seitenleiste wird zur Änderung der Karte – während des Speicherns und wo sie nicht erlaubt ist, nennt sie stattdessen den Grund', () => {
  const { details, controller, state, seen, rules } = setup();
  assert.deepEqual(details.setFromPanel(['i7'], 'subject', 'Neu'), { ok: true });
  assert.deepEqual(seen.set, [[['i7'], 'subject', 'Neu']]);

  // Während die Karte speichert, nimmt sie nichts an – auch nichts, was sonst erlaubt wäre.
  controller.busy = true;
  assert.deepEqual(details.setFromPanel(['i7'], 'subject', 'Anders'), { ok: false, text: 'Die Karte speichert gerade.' });
  controller.busy = false;
  // Nicht erlaubt: Die Leiste bekommt den Satz, den auch die Karte dafür sagt.
  rules.setField = { ok: false, reason: 'rules.details_pending' };
  assert.deepEqual(details.setFromPanel(['i7'], 'subject', 'Anders'), { ok: false, text: 'Die Angaben zu diesem Ticket werden noch geladen.' });
  assert.equal(seen.set.length, 1); // beide Male ist nichts geändert

  // Solange die Karte nicht geladen ist, gibt es nichts zu ändern und nichts zu sagen.
  state.controller = null;
  assert.deepEqual(details.setFromPanel(['i7'], 'subject', 'Neu'), { ok: false, text: '' });
});

test('Ein Kommentar geht nach Redmine; scheitert er, sagt die Leiste, woran es lag', async () => {
  const sent = setup();
  assert.deepEqual(await sent.details.sendComment('i7', 'Bitte prüfen'), { ok: true });
  assert.deepEqual(sent.seen.comments, [['i7', 'Bitte prüfen']]);

  const RETRY = 'Der Kommentar ließ sich nicht speichern. Bitte versuche es erneut.';
  // Fehlt nur die Antwort, kann er gespeichert sein: „Bitte noch einmal“ legte ihn dann doppelt an.
  const OPEN = 'Es steht nicht fest, ob der Kommentar gespeichert ist. Sieh im Verlauf des Tickets nach, bevor du ihn noch einmal sendest.';
  const reasons = [
    [new ApiError('auth'), 'Du bist nicht mehr angemeldet. Melde dich in einem anderen Tab an und versuche es erneut.'],
    [new ApiError('forbidden'), 'Du darfst dieses Ticket nicht kommentieren.'],
    [new ApiError('gone'), 'Das Ticket gibt es nicht mehr.'],
    [new ApiError('invalid', 'Kommentar ist zu lang'), 'Kommentar ist zu lang'], // Redmines eigener Satz
    [new ApiError('offline'), RETRY], // nichts ging hinaus
    [new ApiError('network'), OPEN],
    [new ApiError('server'), OPEN],
    [new Error('unerwartet'), OPEN],
  ];
  for (const [error, text] of reasons) {
    const { details } = setup({ comment: () => { throw error; } });
    assert.deepEqual(await details.sendComment('i7', 'Bitte prüfen'), { ok: false, text }, error.kind ?? error.message);
  }
});
