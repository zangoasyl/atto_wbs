// Über der Ladegrenze fehlt ein geändertes Ticket im neuen Stand: „Gespeichert“ sagt die Karte nur, wenn Redmine es
// belegt – wenn die Auskunft jedes gesendete Feld so führt, wie es hinausging. Sonst entfallen die Änderungen, oder
// der Ausgang bleibt offen (Prüfbefund J-W2). Der Ablauf im Controller gegen einen nachgebauten Server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/app/controller.js';
import { ApiError, getDetails } from '../src/api.js';
import { describeLost } from '../src/model/describe.js';
import { otherwiseUnseen } from '../src/model/overlay.js';
import { initI18n, t } from '../src/i18n.js';
import { I, standard } from './fixtures.js';
import { readLocale } from './locale.js';

const LOST = (extra = {}) => ({ moves: [], created: [], reasons: {}, deleted: [], stuck: [], dropped: [], hidden: [], appeared: [], vanished: [], unknown: [], ...extra });
const offline = () => new ApiError('network', 'Verbindung abgebrochen');

// Nachgebauter Server einer Karte über der Ladegrenze: Der Stand führt nur die offenen Tickets (closed_excluded).
// Status 5 und 6 sind beide „erledigt“.
//   foreign(id, attrs)  jemand anderes ändert das Ticket
//   remove(id)          jemand anderes löscht es
//   fail / lose         die nächste Anfrage kommt nicht an / wird angewandt, aber ihre Antwort geht verloren
//   failLoad / failDetails  der Stand / die Auskunft ist nicht zu bekommen
//   old                 ein älterer Server: Seine Auskunft kennt den Stand eines Tickets (state) nicht
//   asked               womit die Auskunft gefragt wurde
function limitServer({ old = false } = {}) {
  const data = standard();
  data.statuses[6] = { name: 'Abgewiesen', closed: true };
  const server = { data, texts: {}, calls: [], asked: [], fail: null, lose: null, failLoad: null, failDetails: null, old };
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const closed = (issue) => Boolean(server.data.statuses[issue.status_id]?.closed);
  const stand = () => structuredClone({ ...server.data, closed_excluded: true, truncated: false, issues: server.data.issues.filter((issue) => !closed(issue)) });
  const heldIn = (issue, field) => (field === 'description' ? server.texts[issue.id] ?? 'Alt' : issue[field]) ?? null;
  server.issue = find;
  server.foreign = (id, attrs) => Object.assign(find(id), attrs, { updated_on: '2026-12-21T12:00:00Z' });
  server.remove = (id) => { server.data.issues = server.data.issues.filter((issue) => issue.id !== id); };
  server.io = {
    async apply({ changes }) {
      server.calls.push(structuredClone(changes));
      if (server.fail) throw server.fail;
      const results = changes.map((change) => {
        const key = `i${change.id}`;
        const issue = find(change.id);
        if (!issue) return { key, status: 'gone' };
        // Wie Redmine: Führt es ein Feld anders als die Grundlage und anders als gewünscht, ist das ein Konflikt –
        // und von der Änderung an diesem Ticket wird nichts gespeichert.
        const strife = Object.entries(change.attrs).filter(([field, value]) => !same(heldIn(issue, field), value) && !same(heldIn(issue, field), change.base[field]));
        if (strife.length) {
          return { key, status: 'conflict', fields: Object.fromEntries(strife.map(([field, value]) => [field, { mine: value, theirs: heldIn(issue, field) }])) };
        }
        const { description, ...attrs } = change.attrs;
        if (description !== undefined) server.texts[issue.id] = description;
        Object.assign(issue, attrs, { updated_on: '2026-12-21T11:00:00Z' });
        return { key, status: 'updated' };
      });
      if (server.lose) throw server.lose;
      return { results, data: stand() };
    },
    async load() {
      if (server.failLoad) throw server.failLoad;
      return stand();
    },
    async details(request) {
      server.asked.push(structuredClone(request));
      if (server.failDetails) throw server.failDetails;
      const detail = (issue) => ({
        updated_on: issue.updated_on, editable: true, description: heldIn(issue, 'description'),
        required: [], readonly: [], hidden: [], derived: [], custom_fields: [], choices: { status_id: [1, 5, 6] },
        ...(request.state && !server.old ? { state: structuredClone(issue) } : {}),
      });
      return { issues: Object.fromEntries(request.ids.filter((id) => find(id)).map((id) => [id, detail(find(id))])), new: {}, users: {}, versions: {} };
    },
  };
  return server;
}

// Eine Seite mit der Karte: die Steuerung, was sie über onLost gemeldet hat (lost) und die Sätze, die die Person
// dazu liest (said) – beschrieben wie in der Oberfläche, solange der alte Baum noch gilt.
function pageOn(server, payload) {
  initI18n(readLocale('de'));
  const page = { lost: [], said: [] };
  page.controller = createController({
    payload, io: server.io, onChange() {},
    onLost: (what) => {
      page.lost.push(what);
      page.said.push(describeLost(what, { tree: page.controller.tree, payload: page.controller.payload, t }).join(' '));
    },
  });
  return page;
}

// Die Person setzt #30 auf „Erledigt“ (Status 5) und nennt es „Fertig“ – noch nicht gespeichert.
async function closing(options) {
  const server = limitServer(options);
  const page = pageOn(server, await server.io.load());
  await page.controller.ensureDetails(['i30']);
  assert.equal(page.controller.setField('i30', 'status_id', 5), 1);
  assert.equal(page.controller.rename('i30', 'Fertig'), true);
  server.asked.length = 0;
  return { server, ...page };
}

// … und speichert; die Antwort geht verloren, und auch das Nachsehen scheitert: Der Ausgang ist offen.
//   arrives: Die Änderung kommt in Redmine an (sonst erreicht schon die Anfrage den Server nicht).
async function leftOpen({ arrives = true, ...options } = {}) {
  const context = await closing(options);
  const { server, controller } = context;
  server[arrives ? 'lose' : 'fail'] = offline();
  server.failLoad = offline();
  assert.equal((await controller.save()).status, 'failed');
  assert.equal(controller.unsettled, true);
  Object.assign(server, { lose: null, fail: null, failLoad: null });
  assert.deepEqual([server.issue(30).subject, server.issue(30).status_id], arrives ? ['Fertig', 5] : ['T30', 1]);
  return { ...context, draft: JSON.parse(JSON.stringify(controller.draft())) };
}

// Die Seite wird neu geladen; das Angebot „Entwurf wiederherstellen“ steht, die Karte ist bis zur Entscheidung gesperrt.
async function reloaded(server) {
  const page = pageOn(server, await server.io.load());
  page.controller.hold('rules.draft_pending');
  return page;
}

const SAVED = 'Die Änderungen an #30 „T30“ sind gespeichert. Das Ticket ist jetzt erledigt und steht deshalb nicht mehr in der Karte: Sie ist so groß, dass sie erledigte Tickets nicht lädt.';
const DROPPED = 'Die Änderungen an #30 „T30“ entfallen und stehen auch nicht in Redmine: Das Ticket steht nicht mehr in der Karte.';
const LAPSED = 'Die Änderungen an #30 „T30“ entfallen: Das Ticket steht nicht mehr in der Karte. Ob sie vorher noch in Redmine angekommen sind, ließ sich nicht klären – prüfe es bitte dort.';

test('H1 – Nachsehen: Jemand anderes hat das Ticket mit einem anderen Status erledigt, die eigene Änderung endete im Konflikt, die Antwort ging verloren – „entfallen“, nicht „gespeichert“', async () => {
  const { server, controller, lost, said } = await closing();
  server.foreign(30, { status_id: 6 }); // nach dem Laden der Karte weist jemand das Ticket ab
  server.lose = offline();
  const summary = await controller.save(); // Redmine antwortet mit einem Konflikt, die Antwort geht verloren; die Karte sieht gleich nach
  assert.equal(summary.status, 'failed');
  assert.equal(controller.unsettled, false);
  // In Redmine steht der fremde Stand – von der eigenen Änderung nichts.
  assert.deepEqual([server.issue(30).subject, server.issue(30).status_id], ['T30', 6]);
  assert.deepEqual(lost, [LOST({ dropped: ['i30'] })]);
  assert.deepEqual(said, [DROPPED]);
  // „Alles stand schon in Redmine“ wäre falsch: Das Nachsehen hatte etwas zu melden.
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [true, false]);
  assert.equal(controller.pending().length, 0);
});

test('H2 – Entwurf mit offenem Ausgang, das Ticket ist inzwischen gelöscht und die Änderung kam nie an: „entfallen“, nicht „gespeichert“', async () => {
  const { server, draft } = await leftOpen({ arrives: false });
  server.remove(30);
  const page = await reloaded(server);
  assert.equal(await page.controller.restoreDraftSettled(draft), false);
  // Redmine führt das Ticket nicht mehr: Ob die Änderung vorher noch ankam, sagt niemand. Den Betreff kennt der Entwurf.
  assert.deepEqual(page.lost, [LOST({ lapsed: ['i30'], subjects: { i30: 'T30' } })]);
  assert.deepEqual(page.said, [LAPSED]);
  assert.deepEqual([page.controller.lastLook.noted, page.controller.lastLook.unsure], [true, true]);
  assert.equal(page.controller.dirty, false);
});

test('H3 – Entwurf mit offenem Ausgang, jemand anderes hat das Ticket erledigt und die eigene Änderung kam nie an: „entfallen“, nicht „gespeichert“', async () => {
  const { server, draft } = await leftOpen({ arrives: false });
  server.foreign(30, { status_id: 6 });
  const page = await reloaded(server);
  assert.equal(await page.controller.restoreDraftSettled(draft), false);
  assert.deepEqual([server.issue(30).subject, server.issue(30).status_id], ['T30', 6]);
  assert.deepEqual(page.lost.map((item) => [item.dropped, item.hidden]), [[['i30'], []]]);
  // Den Betreff kennt die Meldung aus der Auskunft – der neu geladene Stand führt das Ticket nicht.
  assert.deepEqual(page.said, [DROPPED]);
  assert.deepEqual([page.controller.lastLook.noted, page.controller.lastLook.unsure], [true, false]);
});

test('Die Änderung kam an und hat das Ticket erledigt: Die Auskunft belegt es, und die Karte sagt weiter „gespeichert“ – beim Nachsehen wie beim Wiederherstellen', async () => {
  const { server, controller, lost, said, draft } = await leftOpen();
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost, [LOST({ hidden: ['i30'] })]);
  assert.deepEqual(said, [SAVED]);
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [false, false]); // „Alles stand schon in Redmine“ bleibt wahr
  assert.equal(controller.dirty, false);
  // Gefragt wurde nach dem Stand des Tickets, nicht nur danach, ob es das Ticket gibt.
  assert.deepEqual(server.asked, [{ ids: [30], fresh: [], history: false, state: true }]);

  server.asked.length = 0;
  const page = await reloaded(server);
  assert.equal(await page.controller.restoreDraftSettled(draft), false);
  assert.deepEqual(page.lost.map((item) => [item.dropped, item.hidden]), [[[], ['i30']]]);
  // Der neu geladene Stand führt das Ticket nicht: Den Betreff nennt die Meldung, wie Redmine ihn jetzt führt.
  assert.deepEqual(page.said, [SAVED.replace('„T30“', '„Fertig“')]);
  assert.deepEqual([page.controller.lastLook.noted, page.controller.lastLook.unsure], [false, false]);
  assert.equal(page.controller.locked, null);
  assert.deepEqual(server.asked, [{ ids: [30], fresh: [], history: false, state: true }]);
});

test('Die Auskunft ist nicht zu erreichen: Beim Nachsehen bleibt der Ausgang offen, beim Wiederherstellen bleibt das Angebot stehen – die Karte behauptet nichts', async () => {
  for (const error of [offline(), new ApiError('server', 'HTTP 500'), new ApiError('auth', 'HTTP 401')]) {
    const { server, controller, lost, draft } = await leftOpen();
    server.failDetails = error;
    const summary = await controller.save();
    assert.deepEqual([summary.status, summary.error.kind], ['failed', error.kind]);
    assert.equal(controller.unsettled, true);
    assert.deepEqual(lost, []);
    assert.equal(controller.pending().length, 1); // nichts ist übernommen: Die Änderung steht noch da

    const page = await reloaded(server);
    const before = page.controller.payload;
    assert.equal(await page.controller.restoreDraftSettled(draft), null);
    assert.equal(page.controller.lookError.kind, error.kind);
    assert.equal(page.controller.locked, 'rules.draft_pending');
    assert.deepEqual(page.lost, []);
    assert.equal(page.controller.payload, before); // nichts ist geschehen
    assert.equal(page.controller.dirty, false);

    // Ist die Auskunft wieder zu erreichen, gelingt beides.
    server.failDetails = null;
    assert.equal((await controller.save()).status, 'settled');
    assert.deepEqual(lost, [LOST({ hidden: ['i30'] })]);
    assert.equal(await page.controller.restoreDraftSettled(draft), false);
    assert.deepEqual(page.lost.map((item) => item.hidden), [['i30']]);
    assert.equal(page.controller.lookError, null);
  }
});

test('Angekommen, aber nicht mehr alles so, wie es hinausging: Jemand hat das erledigte Ticket danach umbenannt – die Karte sagt nicht „gespeichert“', async () => {
  const { server, controller, lost, said, draft } = await leftOpen();
  server.foreign(30, { subject: 'Fremd' }); // der eigene Status steht, der eigene Betreff nicht mehr
  assert.equal((await controller.save()).status, 'settled');
  // Ein Teil steht so in Redmine: Die Meldung nennt, was nicht.
  assert.deepEqual(lost, [LOST({ partly: [{ key: 'i30', fields: ['subject'] }] })]);
  const partly = 'Die Änderungen an einem Ticket, das nicht mehr in der Karte steht, sind nur zum Teil in Redmine: #30 „T30“ (Betreff). Was in Klammern steht, ist dort anders und entfällt.';
  assert.deepEqual(said, [partly]);
  assert.deepEqual([controller.lastLook.noted, controller.lastLook.unsure], [true, false]);

  const page = await reloaded(server);
  assert.equal(await page.controller.restoreDraftSettled(draft), false);
  assert.deepEqual(page.lost, [LOST({ partly: [{ key: 'i30', fields: ['subject'] }], subjects: { i30: 'Fremd' } })]);
  assert.deepEqual(page.said, [partly.replace('„T30“', '„Fremd“')]);
});

test('Ging auch die Beschreibung hinaus, zählt sie mit: Nur wenn die Auskunft auch sie so führt, heißt es „gespeichert“', async () => {
  const sending = async () => {
    const context = await closing();
    assert.equal(context.controller.setField('i30', 'description', 'Neu'), 1);
    Object.assign(context.server, { lose: offline(), failLoad: offline() });
    assert.equal((await context.controller.save()).status, 'failed');
    Object.assign(context.server, { lose: null, failLoad: null });
    assert.equal(context.server.texts[30], 'Neu');
    return { ...context, draft: JSON.parse(JSON.stringify(context.controller.draft())) };
  };
  const arrived = await sending();
  assert.equal((await arrived.controller.save()).status, 'settled');
  assert.deepEqual(arrived.lost, [LOST({ hidden: ['i30'] })]);
  const page = await reloaded(arrived.server);
  assert.equal(await page.controller.restoreDraftSettled(arrived.draft), false);
  assert.deepEqual(page.lost.map((item) => [item.dropped, item.hidden]), [[[], ['i30']]]);

  // Jemand hat die Beschreibung danach überschrieben: Status und Betreff stehen, sie nicht.
  const changed = await sending();
  changed.server.texts[30] = 'Fremd';
  assert.equal((await changed.controller.save()).status, 'settled');
  assert.deepEqual(changed.lost, [LOST({ partly: [{ key: 'i30', fields: ['description'] }] })]);
  const other = await reloaded(changed.server);
  assert.equal(await other.controller.restoreDraftSettled(changed.draft), false);
  assert.deepEqual(other.lost.map((item) => [item.partly, item.hidden]), [[[{ key: 'i30', fields: ['description'] }], []]]);
});

test('Umgehängt und erledigt, und auch das neue Oberticket ist erledigt und fehlt im Stand: Beide Änderungen sind belegt und heißen „gespeichert“', async () => {
  const { server, controller, lost } = await closing();
  await controller.ensureDetails(['i12']);
  assert.equal(controller.move('i30', 'i12'), true);
  assert.equal(controller.setField('i12', 'status_id', 5), 1);
  Object.assign(server, { lose: offline(), failLoad: offline() });
  assert.equal((await controller.save()).status, 'failed');
  Object.assign(server, { lose: null, failLoad: null });
  assert.deepEqual([server.issue(30).parent_id, server.issue(30).status_id, server.issue(12).status_id], [12, 5, 5]);
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(lost.map((item) => ({ ...item, hidden: [...item.hidden].sort() })), [LOST({ hidden: ['i12', 'i30'] })]);
  assert.deepEqual([controller.lastLook.noted, controller.dirty], [false, false]);
});

test('Ein älterer Server, dessen Auskunft den Stand nicht nennt, belegt nichts: nie „gespeichert“, sondern „entfallen, ließ sich nicht klären“', async () => {
  const { server, controller, lost, said, draft } = await leftOpen({ old: true });
  assert.equal((await controller.save()).status, 'settled');
  assert.deepEqual(server.asked, [{ ids: [30], fresh: [], history: false, state: true }]); // gefragt hat die Karte
  assert.deepEqual(lost, [LOST({ lapsed: ['i30'] })]);
  assert.deepEqual(said, [LAPSED]);
  assert.equal(controller.unsettled, false); // und sie bleibt nicht im offenen Ausgang hängen

  const page = await reloaded(server);
  assert.equal(await page.controller.restoreDraftSettled(draft), false);
  assert.deepEqual(page.lost, [LOST({ lapsed: ['i30'], subjects: { i30: 'T30' } })]);
  assert.equal(page.controller.locked, null);
});

test('Sagt die Auskunft klar ab oder gibt es keine, ist nichts belegt: „ließ sich nicht klären“ – beim Nachsehen wie beim Wiederherstellen', async () => {
  const refuse = (server) => { server.failDetails = new ApiError('forbidden', 'HTTP 403'); };
  const none = (server) => { delete server.io.details; };
  for (const without of [refuse, none]) {
    const { server, controller, lost, draft } = await leftOpen();
    without(server);
    assert.equal((await controller.save()).status, 'settled');
    assert.deepEqual(lost, [LOST({ lapsed: ['i30'] })]);
    const page = await reloaded(server);
    assert.equal(await page.controller.restoreDraftSettled(draft), false);
    assert.deepEqual(page.lost, [LOST({ lapsed: ['i30'], subjects: { i30: 'T30' } })]);
  }
});

test('otherwiseUnseen: Angekommen ist nur, was die Auskunft in JEDEM gesendeten Feld so führt, wie es hinausging – sonst nennt sie die Felder', () => {
  const arrivedUnseen = (...given) => otherwiseUnseen(...given)?.length === 0;
  const payload = standard();
  // Der Stand jetzt lädt 30 und 12 nicht (erledigt, über der Ladegrenze).
  const fresh = { ...payload, closed_excluded: true, issues: payload.issues.filter((issue) => ![30, 12].includes(issue.id)) };
  const unseen = (extra = {}, values = {}) => ({ issue: I(30, { status_id: 5, closed: true, subject: 'Fertig', ...extra }), values });
  const closed = { status_id: 5, subject: 'Fertig' };
  assert.equal(arrivedUnseen(closed, fresh, unseen()), true);
  assert.equal(arrivedUnseen(closed, fresh, unseen({ subject: 'Fremd' })), false);
  assert.equal(arrivedUnseen(closed, fresh, unseen({ status_id: 6 })), false); // auch erledigt, aber nicht von mir
  // Ohne Beleg gilt nichts als angekommen: Die Auskunft führt das Ticket nicht, oder sie nennt seinen Stand nicht.
  assert.equal(arrivedUnseen(closed, fresh, undefined), false);
  assert.equal(arrivedUnseen(closed, fresh, { values: {} }), false);
  assert.equal(arrivedUnseen(undefined, fresh, unseen()), false);
  // Detail-Felder kommen aus der Auskunft; Listen zählen ohne Reihenfolge, leer ist leer.
  assert.equal(arrivedUnseen({ ...closed, description: 'Neu' }, fresh, unseen({}, { description: 'Neu' })), true);
  assert.equal(arrivedUnseen({ ...closed, description: 'Neu' }, fresh, unseen({}, { description: 'Alt' })), false);
  assert.equal(arrivedUnseen({ ...closed, description: 'Neu' }, fresh, unseen()), false);
  assert.equal(arrivedUnseen({ ...closed, cf_3: ['b', 'a'] }, fresh, unseen({}, { cf_3: ['a', 'b'] })), true);
  assert.equal(arrivedUnseen({ ...closed, due_date: null }, fresh, unseen()), true);
  assert.equal(arrivedUnseen({ ...closed, due_date: null }, fresh, unseen({ due_date: '2026-12-24' })), false);
  // Ein Umzug: unter ein Ticket der Karte, an die Spitze eines Projekts,
  assert.equal(arrivedUnseen({ ...closed, parent: 'i10' }, fresh, unseen({ parent_id: 10 })), true);
  assert.equal(arrivedUnseen({ ...closed, parent: 'i10' }, fresh, unseen({ parent_id: 11 })), false);
  assert.equal(arrivedUnseen({ ...closed, parent: 'i10' }, fresh, unseen()), false);
  assert.equal(arrivedUnseen({ ...closed, parent: 'p2' }, fresh, unseen({ project_id: 2 })), true);
  assert.equal(arrivedUnseen({ ...closed, parent: 'p2' }, fresh, unseen()), false);
  assert.equal(arrivedUnseen({ ...closed, parent: 'p2' }, fresh, unseen({ project_id: 2, parent_id: 20 })), false);
  // unter ein Ticket, das der Stand ebenfalls nicht lädt (die Nummer entscheidet),
  assert.equal(arrivedUnseen({ ...closed, parent: 'i12' }, fresh, unseen({ parent_id: 12 })), true);
  assert.equal(arrivedUnseen({ ...closed, parent: 'i12' }, fresh, unseen({ parent_id: 13 })), false);
  assert.equal(arrivedUnseen({ ...closed, parent: 'i12' }, fresh, unseen({ parent_id: 999 })), false);
  // und unter ein neues Ticket, das mit hinausging und jetzt seine Nummer trägt (ids).
  assert.equal(arrivedUnseen({ ...closed, parent: 'n1' }, fresh, unseen({ parent_id: 10 }), { n1: 'i10' }), true);
  assert.equal(arrivedUnseen({ ...closed, parent: 'n1' }, fresh, unseen({ parent_id: 10 })), false);
  assert.equal(arrivedUnseen({ ...closed, parent: 'n1' }, fresh, unseen({ parent_id: 12 })), false);
});

test('getDetails: Den Stand der Tickets verlangt die Adresse nur auf Wunsch (state=1)', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ issues: {} }) };
  };
  await getDetails('/p/atto_wbs/details', { ids: [30], state: true }, fetchImpl);
  await getDetails('/p/atto_wbs/details', { ids: [30], history: true }, fetchImpl);
  await getDetails('/p/atto_wbs/details', { ids: [30], state: false }, fetchImpl);
  assert.deepEqual(urls, ['/p/atto_wbs/details?ids=30&state=1', '/p/atto_wbs/details?ids=30&history=1', '/p/atto_wbs/details?ids=30']);
});

// Prüfbefund J-G5: Unter „Wiederherstellen“ landet bei diesem Satz jedes gescheiterte Nachsehen, das nicht „Redmine
// arbeitet noch“ oder „nicht mehr angemeldet“ heißt – auch eine Absage (403) oder ein Fehler des Servers (500).
test('„Der Entwurf ließ sich nicht wiederherstellen“ behauptet nicht, der Server sei nicht erreichbar – der Satz gilt für jedes gescheiterte Nachsehen', () => {
  const [de, en] = ['de', 'en'].map((language) => readLocale(language).draft_restore_failed);
  assert.doesNotMatch(de, /erreichbar|Verbindung/);
  assert.doesNotMatch(en, /reach|connect/i);
  // Was er sagt, stimmt in jedem dieser Fälle: Es ist offen, was ankam; nachsehen ließ sich nicht; ein neuer Versuch ist möglich.
  assert.match(de, /^Der Entwurf ließ sich gerade nicht wiederherstellen: .*offen.*Nachsehen.*gescheitert\. Versuche es noch einmal – oder arbeite trotzdem weiter: /);
  assert.match(en, /^The draft could not be restored just now: .*open.*check.*failed\. Please try again – or carry on working anyway: /);
});
