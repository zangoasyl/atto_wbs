// Vertrag K3 mit dem echten Server: Jedes Speichern trägt eine Kennung; geht seine Antwort verloren oder lädt die Seite
// mittendrin neu, fragt die Karte unter ihr nach, was daraus wurde. Dazu die Fassung (K5) und mehrere Tabs mit einem Entwurf.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf } from './helpers.js';

const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const inNotice = (page, name) => page.locator(`.wbs-notice button[name="${name}"]`);

let project = null;
test.afterEach(async ({ request }) => {
  if (project) await deleteProject(request, project.id);
  project = null;
});

// Ein Projekt mit so vielen Tickets („Ticket 01“ …), offen in der Karte.
async function openWith(page, request, count) {
  const subjects = Array.from({ length: count }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  project = await createProject(request, { name: 'Viele', issues: subjects.map((subject) => ({ subject })) });
  await login(page, 'alice');
  await openMap(page, project.identifier);
}
async function addBelow(page, parent, subject) {
  await node(page, parent).click();
  await page.keyboard.press('Tab');
  await page.keyboard.type(subject);
  await page.keyboard.press('Enter');
  await expect(node(page, subject)).toHaveCount(1);
}
// Setzt alle Tickets auf „In Bearbeitung“.
async function startAll(page, count) {
  await node(page, 'Ticket 01').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(count);
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
}
// Die Anfragen zum Speichern und die Nachfragen dieser Seite: { applies: [{ body, headers }], settles: [Antwort-Zustand] }
function traffic(page) {
  const seen = { applies: [], settles: [] };
  page.on('request', (item) => { if (item.url().endsWith('/atto_wbs/apply')) seen.applies.push({ url: item.url(), body: item.postData(), headers: item.headers() }); });
  page.on('response', async (item) => { if (item.url().endsWith('/atto_wbs/settle')) seen.settles.push((await item.json().catch(() => ({}))).state); });
  return seen;
}
const named = async (request, subject) => (await issuesOf(request, project.id)).filter((issue) => issue.subject === subject);

test('Seite neu geladen mitten im laufenden Speichern: Das neue Ticket entsteht genau einmal, und der Entwurf weiß, was ankam', async ({ page, request }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  await openWith(page, request, 40);
  await startAll(page, 40); // eine Portion, an der Redmine einige Sekunden arbeitet
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  const seen = traffic(page);
  page.on('dialog', (dialog) => dialog.accept());
  const sent = page.waitForRequest('**/atto_wbs/apply');
  await button(page, 'save').click();
  await sent;
  await page.waitForTimeout(700); // Redmine hat sicher begonnen
  await page.reload();
  const offer = page.locator('.wbs-notice-item').filter({ has: page.locator('button[name="restore"]') });
  await expect(offer).toContainText('es ist offen, was davon in Redmine angekommen ist', { timeout: 60_000 });
  errors.length = 0; // was das Neuladen abbrach, melden manche Browser
  await offer.locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText('Vom letzten Speichern vor dem Neuladen: 41 Änderungen gespeichert. Vom Entwurf ist nichts mehr zu speichern.', { timeout: 120_000 });
  expect(seen.applies).toHaveLength(1);
  expect(seen.settles.at(-1)).toBe('done');
  expect(new Set(seen.settles.slice(0, -1))).toEqual(new Set(seen.settles.length > 1 ? ['busy'] : []));
  await expect(button(page, 'save')).toBeDisabled();
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(node(page, 'Nur einmal').locator('text.wbs-id')).toHaveText(/^#\d+$/);
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
  await page.reload();
  await expect(node(page, 'Nur einmal')).toHaveCount(1);
  await expect(inNotice(page, 'restore')).toHaveCount(0); // kein Entwurf mehr
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Die Antwort auf die erste Portion geht verloren: Die Karte holt sie ab und speichert mit der nächsten weiter', async ({ page, request }) => {
  test.setTimeout(240_000);
  await openWith(page, request, 55);
  await startAll(page, 55);
  await addBelow(page, 'Ticket 01', 'Nur einmal'); // neue Tickets gehen zuerst hinaus
  await expect(button(page, 'save')).toHaveText('Speichern (56)');
  const seen = traffic(page);
  let lost = 0;
  await page.route('**/atto_wbs/apply', async (route) => {
    if (lost) return route.continue();
    lost += 1;
    await route.fetch();
    return route.abort('connectionreset');
  });
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('56 Änderungen gespeichert.', { timeout: 120_000 });
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  expect(seen.applies.map((item) => JSON.parse(item.body).changes.length)).toEqual([50, 6]);
  expect(seen.settles).toEqual(['done']);
  await expect(button(page, 'save')).toBeDisabled();
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
});

test('Das Speichern trifft erst NACH dem Nachsehen beim Server ein: Er lehnt es ab (409), nichts entsteht doppelt', async ({ page, request }) => {
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  const seen = traffic(page);
  let held = null;
  await page.route('**/atto_wbs/apply', (route) => {
    if (held) return route.continue();
    held = route.request();
    return route.abort('connectionreset'); // für die Karte ist die Verbindung weg; unterwegs ist die Anfrage noch
  });
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(seen.settles).toEqual(['void']);
  expect(seen.applies).toHaveLength(2);
  const [first, second] = seen.applies.map((item) => JSON.parse(item.body));
  expect(first.save).not.toBe(second.save);
  // Jetzt trifft die erste ein.
  const late = await page.request.post(held.url(), {
    data: held.postData(), headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': seen.applies[0].headers['x-csrf-token'] },
  });
  expect(late.status()).toBe(409);
  expect((await late.json()).reason).toBe('superseded');
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
});

test('Redmine arbeitet noch, die Karte wartet: Der Hinweis über dem Schleier bricht das Warten ab, und die Person arbeitet weiter', async ({ page, request }) => {
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route('**/atto_wbs/settle', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"busy"}' }));
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Redmine arbeitet noch am letzten Speichern. Die Karte wartet und fragt von selbst wieder nach');
  await expect(page.locator('.wbs-busy-veil')).toBeVisible();
  await inNotice(page, 'stop-waiting').click(); // liegt über dem Schleier
  await expect(page.locator('.wbs-busy-veil')).toBeHidden();
  await expect(page.locator('.wbs-notice-error')).toContainText('Redmine arbeitet aber noch daran. Deine Änderungen bleiben hier erhalten, und du kannst weiterarbeiten.');
  await page.unroute('**/atto_wbs/apply');
  await page.unroute('**/atto_wbs/settle');
  await addBelow(page, 'Ticket 02', 'Danach');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
  expect(await named(request, 'Danach')).toHaveLength(1);
});

test('Neu geladen, Redmine hört nicht auf zu arbeiten: „Trotzdem weiterarbeiten“ holt den Entwurf zurück, nur das Speichern wartet', async ({ page, request }) => {
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  page.on('dialog', (dialog) => dialog.accept());
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await page.reload(); // die Seite ist weg, bevor die Antwort kommt
    await route.abort().catch(() => {});
  });
  await page.route('**/atto_wbs/settle', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"busy"}' }));
  await button(page, 'save').click();
  await expect(inNotice(page, 'restore')).toHaveCount(1);
  await expect(inNotice(page, 'restore-open')).toHaveCount(0);
  await inNotice(page, 'restore').click();
  await expect(notice(page)).toContainText('Redmine arbeitet noch am letzten Speichern. Die Karte wartet'); // die erste Antwort ist da
  await inNotice(page, 'stop-waiting').click();
  await expect(notice(page)).toContainText('Deshalb steht noch nicht fest, was vom Entwurf angekommen ist.');
  await inNotice(page, 'restore-open').click();
  await expect(notice(page)).toContainText('kann ein neues Ticket doppelt in der Karte stehen');
  await expect(node(page, 'Nur einmal')).toHaveCount(2);
  await page.unroute('**/atto_wbs/apply');
  await addBelow(page, 'Ticket 02', 'Danach');
  await page.unroute('**/atto_wbs/settle');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  await expect(node(page, 'Nur einmal')).toHaveCount(1);
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
  expect(await named(request, 'Danach')).toHaveLength(1);
});

// --- Mehrere Tabs ---

const offered = (page) => page.locator('.wbs-notice-item').filter({ has: page.locator('button[name="discard-draft"]') });
// Legt viele neue Tickets unter diesem an.
async function addMany(page, parent, subjects) {
  await addBelow(page, parent, subjects[0]);
  for (const subject of subjects.slice(1)) {
    await page.keyboard.press('Enter');
    await page.locator('.wbs-app input:focus, .wbs-app textarea:focus').first().waitFor();
    await page.keyboard.type(subject);
    await page.keyboard.press('Enter');
  }
  await expect(button(page, 'save')).toHaveText(`Speichern (${subjects.length})`);
}
const doubled = async (request) => {
  const seen = (await issuesOf(request, project.id)).map((issue) => issue.subject);
  return seen.filter((subject, at) => seen.indexOf(subject) !== at);
};
// Die Tabs dieses Browsers wissen nichts voneinander: So steht es, wenn ein Tab eingefroren ist oder zu lange nicht antwortet.
const strangers = (context) => context.addInitScript(() => { delete window.BroadcastChannel; });

test('M-1: Der erste Tab speichert in zwei Portionen, ein zweiter stellt währenddessen wieder her: Jedes neue Ticket entsteht genau einmal', async ({ page, context, request }) => {
  test.setTimeout(240_000);
  await strangers(context);
  await openWith(page, request, 1);
  await addMany(page, 'Ticket 01', Array.from({ length: 55 }, (_, at) => `Neu ${at + 1}`));
  const seen = traffic(page);
  const sent = page.waitForRequest('**/atto_wbs/apply');
  await button(page, 'save').click();
  await sent;
  const second = await context.newPage();
  await openMap(second, project.identifier);
  await offered(second).locator('button[name="restore"]').click();
  await expect(notice(second)).toContainText('Vom letzten Speichern vor dem Neuladen: 50 Änderungen gespeichert.', { timeout: 120_000 });
  // Der erste hat die zweite Portion nicht mehr gesendet und fragt, was aus dem Rest werden soll.
  await expect(notice(page)).toContainText('50 Änderungen gespeichert. Nicht gesendet – ein anderer Tab hat diese Änderungen übernommen.', { timeout: 60_000 });
  await expect(inNotice(page, 'drop-here')).toBeVisible();
  expect(seen.applies).toHaveLength(1);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(button(second, 'save')).toHaveText('Speichern (5)');
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('5 Änderungen gespeichert.');
  expect(await doubled(request)).toEqual([]);
  expect((await issuesOf(request, project.id)).length).toBe(56);
});

test('N-1: Der Hauptfaden des ersten Tabs steckt zwischen zwei Portionen, und in dieser Zeit übernimmt der zweite: Trotzdem geht nichts zweimal hinaus', async ({ page, context, request }) => {
  test.setTimeout(240_000);
  await strangers(context);
  await openWith(page, request, 1);
  await addMany(page, 'Ticket 01', Array.from({ length: 53 }, (_, at) => `Neu ${at + 1}`));
  // Die Antwort auf die erste Portion kommt erst, wenn der zweite Tab bereitsteht. Dann rechnet der erste zwei Sekunden lang.
  await page.evaluate(() => {
    const { json } = window.Response.prototype;
    let first = true;
    window.Response.prototype.json = async function read() {
      const reply = await json.call(this);
      if (first && this.url.endsWith('/atto_wbs/apply')) {
        first = false;
        const until = performance.now() + 2000;
        while (performance.now() < until);
      }
      return reply;
    };
  });
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  let applies = 0;
  let done;
  const applied = new Promise((resolve) => { done = resolve; });
  await page.route('**/atto_wbs/apply', async (route) => {
    applies += 1;
    if (applies > 1) return route.continue();
    const response = await route.fetch();
    done();
    await ready;
    return route.fulfill({ response });
  });
  await button(page, 'save').click();
  const second = await context.newPage();
  await openMap(second, project.identifier);
  await expect(offered(second)).toHaveCount(1);
  await applied;
  release();
  await second.waitForTimeout(150);
  await offered(second).locator('button[name="restore"]').click();
  await expect(notice(second)).toContainText('Vom letzten Speichern vor dem Neuladen: 50 Änderungen gespeichert.', { timeout: 60_000 });
  await expect(notice(page)).toContainText('Nicht gesendet – ein anderer Tab hat diese Änderungen übernommen.', { timeout: 60_000 });
  expect(applies).toBe(1);
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('3 Änderungen gespeichert.');
  expect(await doubled(request)).toEqual([]);
  expect((await issuesOf(request, project.id)).length).toBe(54);
  // Der erste hat noch einmal abgelegt, bevor er es sah: Das wird nicht mehr angeboten.
  await inNotice(page, 'drop-here').click();
  await expect(node(page, 'Neu 53').locator('text.wbs-id')).toHaveText(/^#\d+$/);
  await expect(offered(page)).toHaveCount(0);
});

test('Können die Tabs miteinander reden, bekommt ein zweiter den Entwurf des ersten gar nicht erst angeboten – nur gesagt, dass es ihn gibt', async ({ page, context, request }) => {
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  const second = await context.newPage();
  await openMap(second, project.identifier);
  await expect(notice(second)).toContainText('In einem anderen Tab dieser Karte stehen ungespeicherte Änderungen vom');
  await expect(offered(second)).toHaveCount(0);
  // Beide arbeiten nebeneinander; keiner räumt den Entwurf des anderen weg.
  await addBelow(second, 'Ticket 02', 'Vom zweiten');
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('1 Änderung gespeichert.');
  await page.close({ runBeforeUnload: false });
  await second.reload();
  await offered(second).locator('button[name="restore"]').click();
  await expect(node(second, 'Nur einmal')).toHaveCount(1);
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('1 Änderung gespeichert.');
  expect(await doubled(request)).toEqual([]);
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
});

test('M-2: Zwei Tabs zeigen dasselbe alte Angebot; der eine speichert es und arbeitet weiter – der andere holt es nicht noch einmal zurück', async ({ page, context, request }) => {
  await strangers(context);
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  await page.close({ runBeforeUnload: false });
  const [second, third] = [await context.newPage(), await context.newPage()];
  for (const tab of [second, third]) {
    await openMap(tab, project.identifier);
    await expect(offered(tab)).toHaveCount(1);
  }
  await offered(second).locator('button[name="restore"]').click();
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('1 Änderung gespeichert.');
  await addBelow(second, 'Ticket 02', 'Danach');
  await offered(third).locator('button[name="restore"]').click();
  await expect(notice(third)).toContainText('Den Entwurf gibt es nicht mehr: Ein anderer Tab hat ihn inzwischen übernommen, gespeichert oder verworfen.');
  await expect(button(third, 'save')).toBeDisabled();
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('1 Änderung gespeichert.');
  expect(await doubled(request)).toEqual([]);
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject).sort()).toEqual(['Danach', 'Nur einmal', 'Ticket 01', 'Ticket 02']);
});

test('M-3: Der übernommene Tab schreibt seinen alten Entwurf nicht zurück, auch nicht beim Neuladen – und fragt, was hier mit den Änderungen geschieht', async ({ page, context, request }) => {
  await strangers(context);
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  const second = await context.newPage();
  await openMap(second, project.identifier);
  await offered(second).locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText('Ein anderer Tab hat die ungespeicherten Änderungen von hier übernommen');
  await expect(button(page, 'save')).toBeDisabled();
  await button(second, 'save').click();
  await expect(notice(second)).toContainText('1 Änderung gespeichert.');
  const asked = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.type());
    return dialog.accept();
  });
  await inNotice(page, 'drop-here').click();
  await expect(node(page, 'Nur einmal').locator('text.wbs-id')).toHaveText(/^#\d+$/); // der Stand aus Redmine
  await expect(notice(page)).toBeHidden(); // kein altes Angebot
  expect(asked).toEqual([]);
  expect(await named(request, 'Nur einmal')).toHaveLength(1);

  // „Trotzdem hier behalten“: ausdrücklich gewarnt, und dann gilt es.
  await addBelow(page, 'Ticket 02', 'Gewollt');
  const third = await context.newPage();
  await openMap(third, project.identifier);
  await offered(third).locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText('wer in beiden speichert, legt neue Tickets doppelt an');
  await inNotice(page, 'keep-here').click();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await expect(button(page, 'save')).toBeEnabled();
});

// --- Was dasselbe Speichern davor schon gespeichert hatte ---

test('M-4: Die erste Portion ist gespeichert, die zweite kam vor dem Neuladen nie an: Die Meldung sagt beides', async ({ page, request }) => {
  test.setTimeout(240_000);
  await openWith(page, request, 55);
  await startAll(page, 55);
  page.on('dialog', (dialog) => dialog.accept());
  let applies = 0;
  await page.route('**/atto_wbs/apply', async (route) => {
    applies += 1;
    if (applies !== 2) return route.continue();
    await page.reload(); // die Seite ist weg, bevor die zweite Portion den Server erreicht
    return route.abort().catch(() => {});
  });
  const seen = traffic(page);
  await button(page, 'save').click();
  await expect(offered(page)).toHaveCount(1, { timeout: 120_000 });
  await inNotice(page, 'restore').click();
  await expect(notice(page)).toContainText('Vom letzten Speichern vor dem Neuladen: 50 Änderungen gespeichert. Der Rest ist nicht in Redmine angekommen.');
  await expect(notice(page)).not.toContainText('Nichts davon');
  expect(new Set(seen.settles)).toEqual(new Set(['void'])); // in Firefox fragt die alte Seite im Gehen selbst noch einmal
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('5 Änderungen gespeichert.');
  expect(new Set((await issuesOf(request, project.id)).map((issue) => issue.status.name))).toEqual(new Set(['In Bearbeitung']));
});

test('M-11: Antwortet Redmine auf die erste Nachfrage gar nicht, sagt die Karte sofort, dass sie fragt – und lässt sich losmachen', async ({ page, request }) => {
  await openWith(page, request, 2);
  await addBelow(page, 'Ticket 01', 'Nur einmal');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route('**/atto_wbs/settle', () => {}); // hängt
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Die Karte fragt in Redmine nach, was vom letzten Speichern angekommen ist.');
  await inNotice(page, 'stop-waiting').click();
  await expect(page.locator('.wbs-busy-veil')).toBeHidden();
  await page.unroute('**/atto_wbs/settle');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(await named(request, 'Nur einmal')).toHaveLength(1);
});

test('Redmine wurde aktualisiert, während die Seite offen ist: Der Hinweis bittet um das Neuladen, und der Entwurf überlebt es ohne Rückfrage', async ({ page, request }) => {
  await openWith(page, request, 2);
  await expect(inNotice(page, 'reload')).toHaveCount(0); // Seite und Redmine sind gleich alt
  await node(page, 'Ticket 02').click();
  await page.route('**/atto_wbs/apply', async (route) => {
    const response = await route.fetch();
    const reply = await response.json();
    reply.data.version = '99.0.0';
    await route.fulfill({ response, json: reply });
  });
  await addBelow(page, 'Ticket 01', 'Eins');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Redmine nutzt inzwischen eine andere Fassung von attoWBS (99.0.0) als diese Seite');
  await addBelow(page, 'Ticket 02', 'Ungespeichert');
  const asked = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.type());
    return dialog.accept();
  });
  await inNotice(page, 'reload').click();
  await expect(inNotice(page, 'restore')).toHaveCount(1);
  expect(asked).toEqual([]);
  await inNotice(page, 'restore').click();
  await expect(node(page, 'Ungespeichert')).toHaveCount(1);
});
