// Suche und Filter (Etappe 5): Treffer hervorheben und anspringen, Tickets
// nach Kriterien und gespeicherter Abfrage zurücktreten lassen oder ausblenden.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, createQuery } from './helpers.js';

let project;
let errors;

const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb', children: [{ subject: 'Wartung planen' }] },
  { subject: 'Lager' },
];

// Entwurf und „Wartung planen“ gehören Alice, Lager gehört Bob.
test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  const idOf = (name) => users.find((user) => user.login === name).id;
  await updateIssue(request, project.ids.Entwurf, { assigned_to_id: idOf('alice') });
  await updateIssue(request, project.ids['Wartung planen'], { assigned_to_id: idOf('alice') });
  await updateIssue(request, project.ids.Lager, { assigned_to_id: idOf('bob') });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const find = (page) => page.locator('.wbs-toolbar input[name="find"]');
const count = (page) => page.locator('.wbs-toolbar .wbs-find-count');
const filterButton = (page) => page.locator('.wbs-toolbar button[name="filter"]');
const panel = (page) => page.locator('.wbs-toolbar div.wbs-filter');
const choice = (page, name) => panel(page).locator(`select[name="filter-${name}"]`);
const info = (page) => page.locator('.wbs-toolbar .wbs-filter-info');
const dimmed = (page) => page.locator('g.wbs-node.wbs-dim');
const side = (page) => page.locator('aside.wbs-sidebar');
const svg = (page) => page.locator('svg.wbs-svg');

test('Suche nach dem Betreff: Treffer sind markiert, der Rest tritt zurück, der Zähler zählt', async ({ page }) => {
  await open(page);
  await expect(count(page)).toBeHidden();
  await find(page).fill('en');
  // Entwurf und „Wartung planen“ enthalten „en“ (Groß/Klein egal)
  await expect(page.locator('g.wbs-node.wbs-hit')).toHaveCount(2);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-hit/);
  await expect(node(page, 'Wartung planen')).toHaveClass(/wbs-hit/);
  await expect(node(page, 'Lager')).toHaveClass(/wbs-dim/);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  await expect(node(page, 'Haupt')).not.toHaveClass(/wbs-dim/); // Projekte bleiben, wie sie sind
  await expect(count(page)).toHaveText('0 / 2');

  await find(page).press('Enter');
  await expect(count(page)).toHaveText('1 / 2');
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-hit-current/);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await find(page).press('Enter');
  await expect(count(page)).toHaveText('2 / 2');
  await expect(node(page, 'Wartung planen')).toHaveClass(/wbs-hit-current/);
  await find(page).press('Enter'); // am Ende geht es vorn weiter
  await expect(count(page)).toHaveText('1 / 2');
  await find(page).press('Shift+Enter');
  await expect(count(page)).toHaveText('2 / 2');
  await page.locator('.wbs-toolbar button[name="find-prev"]').click();
  await expect(count(page)).toHaveText('1 / 2');

  await find(page).fill('gibtesnicht');
  await expect(count(page)).toHaveText('0 / 0');
  await expect(page.locator('g.wbs-node.wbs-hit')).toHaveCount(0);
  await expect(page.locator('.wbs-toolbar button[name="find-next"]')).toBeDisabled();
});

test('Suche nach der Nummer, mit und ohne #; der Sprung klappt einen zugeklappten Ast auf', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await find(page).fill(`#${project.ids.Abnahme}`);
  await expect(count(page)).toHaveText('0 / 1');
  await find(page).press('ArrowDown');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-hit-current/);
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Abnahme')).toBeInViewport();
  await find(page).fill(String(project.ids.Lager));
  await expect(node(page, 'Lager')).toHaveClass(/wbs-hit/);
  await expect(count(page)).toHaveText('0 / 1');
});

test('Strg+F und / führen ins Suchfeld, Esc leert es und gibt den Fokus an die Karte zurück', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await page.keyboard.press('Control+f');
  await expect(find(page)).toBeFocused();
  await page.keyboard.type('Lag');
  await expect(node(page, 'Lager')).toHaveClass(/wbs-hit/);
  await page.keyboard.press('Escape');
  await expect(find(page)).toHaveValue('');
  await expect(svg(page)).toBeFocused();
  await expect(page.locator('g.wbs-node.wbs-hit')).toHaveCount(0);
  await expect(dimmed(page)).toHaveCount(0);
  await expect(node(page, 'Lager')).toHaveClass(/wbs-selected/); // die Auswahl bleibt

  await page.keyboard.press('/');
  await expect(find(page)).toBeFocused();
  await page.keyboard.type('Kon');
  await svg(page).focus();
  await page.keyboard.press('Escape'); // auf der Karte: Esc beendet zuerst die Suche
  await expect(find(page)).toHaveValue('');
  await expect(node(page, 'Lager')).toHaveClass(/wbs-selected/);
});

test('Filter „zugewiesen an: ich“ lässt alles andere zurücktreten und nennt die Zahl', async ({ page }) => {
  await open(page);
  await expect(filterButton(page)).toHaveText('Filter');
  await expect(info(page)).toBeHidden();
  await filterButton(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(choice(page, 'assignee').locator('option')).toHaveText(['alle', 'ich', 'niemand', 'Alice Ahrens', 'Bob Brandt']);
  await choice(page, 'assignee').selectOption('me');
  await expect(filterButton(page)).toHaveText('Filter (1)');
  await expect(info(page)).toHaveText('2 von 6 Tickets');
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  await expect(node(page, 'Wartung planen')).not.toHaveClass(/wbs-dim/);
  await expect(dimmed(page)).toHaveCount(4);
  await expect(page.locator('g.wbs-node')).toHaveCount(7); // nichts ist ausgeblendet

  // ein zweites Kriterium engt weiter ein
  await choice(page, 'status').selectOption('open');
  await expect(filterButton(page)).toHaveText('Filter (2)');
  await expect(info(page)).toHaveText('2 von 6 Tickets');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(filterButton(page)).toBeFocused();
});

test('„Nur Treffer“ zeigt die Treffer mit ihren Vorfahren; der Filter übersteht das Neuladen; Zurücksetzen zeigt wieder alles', async ({ page }) => {
  await open(page);
  await filterButton(page).click();
  await choice(page, 'assignee').selectOption('me');
  await panel(page).locator('input[name="filter-mode"][value="only"]').check();
  await expect(page.locator('g.wbs-node')).toHaveCount(5); // Haupt, Konzept, Entwurf, Betrieb, Wartung planen
  await expect(node(page, 'Lager')).toHaveCount(0);
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-dim/); // Vorfahre als Zusammenhang, selbst kein Treffer
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  await expect(info(page)).toHaveText('2 von 6 Tickets');

  await page.reload();
  await expect(node(page, 'Entwurf')).toBeVisible();
  await expect(page.locator('g.wbs-node')).toHaveCount(5);
  await expect(filterButton(page)).toHaveText('Filter (1)');
  await filterButton(page).click();
  await expect(choice(page, 'assignee')).toHaveValue('me');
  await expect(panel(page).locator('input[name="filter-mode"][value="only"]')).toBeChecked();

  await panel(page).locator('button[name="filter-reset"]').click();
  await expect(page.locator('g.wbs-node')).toHaveCount(7);
  await expect(dimmed(page)).toHaveCount(0);
  await expect(filterButton(page)).toHaveText('Filter');
});

test('Unter „nur Treffer“ bleibt sichtbar, was nach einer Änderung nicht mehr passt – bis der Filter neu angewendet wird', async ({ page }) => {
  await open(page);
  await filterButton(page).click();
  await choice(page, 'assignee').selectOption('me');
  await panel(page).locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  await node(page, 'Entwurf').click();
  await side(page).locator('[name="assigned_to_id"]').selectOption({ label: 'Bob Brandt' });
  await expect(node(page, 'Entwurf')).toBeVisible();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-dim/);
  await expect(info(page)).toHaveText('1 von 6 Tickets');

  // auch ein neu angelegtes Ticket bleibt stehen
  await node(page, 'Wartung planen').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Ganz neu');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Ganz neu')).toBeVisible();

  // und ein Ticket, das gerade erledigt wird, verschwindet nicht unter der Hand (Erledigte sind ausgeblendet)
  await node(page, 'Entwurf').click();
  await side(page).locator('[name="status_id"]').selectOption({ label: 'Erledigt' });
  await expect(node(page, 'Entwurf')).toBeVisible();

  await filterButton(page).click();
  await expect(panel(page).locator('.wbs-filter-status')).toContainText('passen nicht (mehr) zum Filter');
  await panel(page).locator('button[name="filter-reapply"]').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await expect(node(page, 'Ganz neu')).toHaveCount(0);
  await expect(node(page, 'Wartung planen')).toBeVisible();
});

test('Aus der Mehrfachauswahl fällt heraus, was „nur Treffer“ ausblendet: Löschen trifft nur, was dasteht', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await node(page, 'Entwurf').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('.wbs-toolbar .wbs-selection-count')).toHaveText('2 gewählt');
  await filterButton(page).click();
  await choice(page, 'assignee').selectOption('me');
  await panel(page).locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  await expect(node(page, 'Lager')).toHaveCount(0);
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(1);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await expect(page.locator('.wbs-toolbar .wbs-selection-count')).toBeHidden();

  await page.locator('.wbs-toolbar button[name="remove"]').click();
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toHaveText('Speichern (1)');
  await filterButton(page).click();
  await panel(page).locator('button[name="filter-reset"]').click();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-removed/);
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-removed/);
});

test('„Nur Treffer“ ohne Treffer sagt, dass nichts zum Filter passt – nicht, dass alles erledigt sei', async ({ page }) => {
  await open(page, 'carol'); // Carol ist kein Ticket zugewiesen
  await filterButton(page).click();
  await choice(page, 'assignee').selectOption('me');
  await panel(page).locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  await expect(page.locator('g.wbs-node')).toHaveCount(1);
  await expect(page.locator('.wbs-app .wbs-notice')).toContainText('Zum Filter passt gerade kein Ticket.');
  await expect(page.locator('.wbs-app .wbs-notice')).not.toContainText('erledigt');

  await filterButton(page).click();
  await panel(page).locator('button[name="filter-reset"]').click();
  await expect(page.locator('g.wbs-node')).toHaveCount(7);
  await expect(page.locator('.wbs-app .wbs-notice')).not.toContainText('Filter passt');
});

test('„Nur Tickets mit Warnung“ und Status „erledigt“ (schaltet „Erledigte zeigen“ ein und sagt das)', async ({ page, request }) => {
  await updateIssue(request, project.ids.Lager, { estimated_hours: 3 }); // Lager: zugewiesen und geschätzt – keine Warnung
  await updateIssue(request, project.ids.Abnahme, { status_id: 5 });
  await open(page);
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await filterButton(page).click();
  await panel(page).locator('input[name="filter-problems"]').check();
  await expect(node(page, 'Lager')).toHaveClass(/wbs-dim/);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/); // ohne Schätzung
  await expect(info(page)).toHaveText('4 von 5 Tickets');
  await panel(page).locator('input[name="filter-problems"]').uncheck();

  await choice(page, 'status').selectOption('closed');
  await expect(page.locator('.wbs-notice')).toContainText('Erledigte Tickets werden jetzt gezeigt.');
  await expect(page.locator('.wbs-toolbar input[name="show-closed"]')).toBeChecked();
  await expect(node(page, 'Abnahme')).toBeVisible();
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-dim/);
  await expect(info(page)).toHaveText('1 von 6 Tickets');
});

test('Eine gespeicherte Abfrage filtert die Karte; scheitert das Auswerten, sagt der Filter das', async ({ page }) => {
  await login(page, 'alice');
  const queryId = await createQuery(page, project.identifier, 'Bobs Tickets', 'assigned_to_id', '=', [String((await (await page.request.get('/users.json?limit=100', { headers: API })).json()).users.find((user) => user.login === 'bob').id)]);
  await openMap(page, project.identifier);
  await filterButton(page).click();
  // zuerst „keine“, dann die Abfragen des Projekts und die für alle Projekte, die Alice sehen darf
  await expect(choice(page, 'query').locator('option').first()).toHaveText('keine');
  await expect(choice(page, 'query').locator('option', { hasText: 'Bobs Tickets' })).toHaveCount(1);
  await choice(page, 'query').selectOption(String(queryId));
  await expect(info(page)).toHaveText('1 von 6 Tickets');
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-dim/);
  await expect(dimmed(page)).toHaveCount(5);

  // Der Server antwortet nicht mehr: kein Treffer und eine Meldung am Filter.
  await choice(page, 'query').selectOption('');
  await expect(dimmed(page)).toHaveCount(0);
  await page.route('**/atto_wbs/query*', (route) => route.fulfill({ status: 500, body: 'kaputt' }));
  await choice(page, 'query').selectOption(String(queryId));
  await expect(panel(page).locator('.wbs-filter-status')).toContainText('ließ sich nicht auswerten');
  await expect(info(page)).toHaveText('0 von 6 Tickets');
  await expect(dimmed(page)).toHaveCount(6);
  errors.length = 0; // der gescheiterte Abruf steht in der Konsole

  // Erneut gewählt, wird die Abfrage wieder ausgewertet.
  await page.unroute('**/atto_wbs/query*');
  await choice(page, 'query').selectOption('');
  await choice(page, 'query').selectOption(String(queryId));
  await expect(info(page)).toHaveText('1 von 6 Tickets');

  // Jemand löscht die Abfrage, während die Karte offen ist: Die Karte sagt, dass es sie nicht mehr gibt.
  const form = await page.request.get(`/projects/${project.identifier}/queries/new`);
  const token = /name="authenticity_token" value="([^"]+)"/.exec(await form.text())[1];
  const deleted = await page.request.post(`/queries/${queryId}`, { form: { _method: 'delete', authenticity_token: token }, maxRedirects: 0 });
  expect(deleted.status(), 'Abfrage löschen').toBe(302);
  await choice(page, 'query').selectOption('');
  await choice(page, 'query').selectOption(String(queryId));
  await expect(panel(page).locator('.wbs-filter-status')).toContainText('Die Abfrage gibt es nicht mehr');
  await expect(info(page)).toHaveText('0 von 6 Tickets');
  errors.length = 0; // die 404 steht in der Konsole
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Filter „erledigt“, Erledigte wieder ausgeblendet: Die Karte sagt, warum nichts passt, und bietet den Schalter an', async ({ page, request }) => {
  await updateIssue(request, project.ids.Abnahme, { status_id: 5 });
  await open(page);
  await filterButton(page).click();
  await choice(page, 'status').selectOption('closed');
  await page.keyboard.press('Escape');
  const showClosed = page.locator('.wbs-toolbar input[name="show-closed"]');
  await expect(showClosed).toBeChecked();
  await expect(info(page)).toHaveText('1 von 6 Tickets');
  const hint = page.locator('.wbs-notice-item', { hasText: 'Der Filter sucht erledigte Tickets, sie sind aber ausgeblendet.' });
  await expect(hint).toHaveCount(0);

  await showClosed.uncheck();
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await expect(hint).toBeVisible(); // auch unter „hervorheben“, wo sonst nichts darauf hinwiese
  await hint.locator('button[name="show-closed"]').click();
  await expect(showClosed).toBeChecked();
  await expect(node(page, 'Abnahme')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await expect(info(page)).toHaveText('1 von 6 Tickets');
});

test('Der Hinweis mit dem Schalter bleibt beim Neuzeichnen stehen: Er wird nicht bei jeder Zeichnung neu aufgebaut', async ({ page, request }) => {
  await updateIssue(request, project.ids.Abnahme, { status_id: 5 });
  await open(page);
  await filterButton(page).click();
  await choice(page, 'status').selectOption('closed');
  await page.keyboard.press('Escape');
  const showClosed = page.locator('.wbs-toolbar input[name="show-closed"]');
  await showClosed.uncheck();
  const button = page.locator('.wbs-notice-item button[name="show-closed"]');
  await expect(button).toBeVisible();
  // Die Schaltfläche bekommt ein Kennzeichen: Wer sie neu aufbaut, verliert es – und mit ihm Fokus und halben Klick.
  await button.evaluate((element) => { element.dataset.probe = 'dieselbe'; });
  await node(page, 'Lager').click(); // zeichnet neu
  await node(page, 'Betrieb').click();
  await expect(button).toHaveAttribute('data-probe', 'dieselbe');
  await button.click();
  await expect(showClosed).toBeChecked();
  await expect(node(page, 'Abnahme')).toBeVisible();
});

test('Unter „nur Treffer“ wandern die Pfeiltasten nur zwischen den gezeigten Knoten: Ausgeblendete werden übersprungen', async ({ page, request }) => {
  // „Prüfung“ gehört Alice wie „Entwurf“; zwischen beiden liegt „Abnahme“ – kein Treffer.
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  const made = await request.post('/issues.json', { headers: API, data: { issue: {
    project_id: project.id, parent_issue_id: project.ids.Konzept, subject: 'Prüfung', assigned_to_id: users.find((user) => user.login === 'alice').id,
  } } });
  expect(made.ok(), `Ticket „Prüfung“ anlegen → ${made.status()}`).toBe(true);
  await open(page);
  const selected = page.locator('g.wbs-node.wbs-selected');
  const selectedTitle = () => selected.locator('text.wbs-subject, text.wbs-name').first().textContent();

  // Ausgangslage: Ohne Filter liegt „Abnahme“ auf dem Weg von „Entwurf“ nach unten.
  await expect(page.locator('g.wbs-node')).toHaveCount(8);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('ArrowDown');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('ArrowDown');
  await expect(node(page, 'Prüfung')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('ArrowUp');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);

  await filterButton(page).click();
  await choice(page, 'assignee').selectOption('me');
  await panel(page).locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  const SHOWN = ['Haupt', 'Konzept', 'Entwurf', 'Prüfung', 'Betrieb', 'Wartung planen'];
  await expect(page.locator('g.wbs-node')).toHaveCount(SHOWN.length);
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await expect(node(page, 'Lager')).toHaveCount(0);
  // Gewählt war das jetzt ausgeblendete „Abnahme“: Die Auswahl steht auf einem gezeigten Knoten, dem Oberticket.
  await expect(selected).toHaveCount(1);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);

  // Hoch und runter überspringen „Abnahme“.
  await svg(page).focus();
  await node(page, 'Entwurf').click();
  await page.keyboard.press('ArrowDown');
  await expect(node(page, 'Prüfung')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('ArrowUp');
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  // Umschalt+Pfeil nimmt den nächsten gezeigten Knoten hinzu, nicht den ausgeblendeten dazwischen.
  await page.keyboard.press('Shift+ArrowDown');
  await expect(selected).toHaveCount(2);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Prüfung')).toHaveClass(/wbs-selected/);
  await expect(page.locator('.wbs-toolbar .wbs-selection-count')).toHaveText('2 gewählt');

  // Rundgang: von jedem gezeigten Knoten in jede Richtung. Gewählt ist danach immer genau ein gezeigter
  // Knoten, und jeder gezeigte Knoten wird so erreicht.
  const reached = new Set();
  for (const subject of SHOWN) {
    for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      await node(page, subject).click();
      await expect(node(page, subject)).toHaveClass(/wbs-selected/);
      await page.keyboard.press(arrow);
      await expect(selected, `${subject} ${arrow}`).toHaveCount(1);
      const title = await selectedTitle();
      expect(SHOWN, `${subject} ${arrow} → ${title}`).toContain(title);
      if (title !== subject) reached.add(title);
    }
  }
  expect([...reached].sort()).toEqual([...SHOWN].sort());
  await expect(page.locator('g.wbs-node')).toHaveCount(SHOWN.length); // der Rundgang hat nichts eingeblendet
});
