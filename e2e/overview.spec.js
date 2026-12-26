// Überblick (Etappe 5): Summen je Ast, Kartendichte, Warnhinweise, Tooltip.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, logTime } from './helpers.js';

let project;
let errors;

const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Lager' },
];

// Konzept ─ Entwurf (4 h geschätzt, 50 %, 3 h gebucht), Abnahme (6 h)
// Betrieb: Bob, 2 h, seit 2020 überfällig; blockiert Lager (Bob, 1 h).
test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  const bob = users.find((user) => user.login === 'bob').id;
  await updateIssue(request, project.ids.Entwurf, { estimated_hours: 4, done_ratio: 50 });
  await updateIssue(request, project.ids.Abnahme, { estimated_hours: 6 });
  await updateIssue(request, project.ids.Betrieb, { assigned_to_id: bob, estimated_hours: 2, start_date: '2020-01-01', due_date: '2020-01-10' });
  await updateIssue(request, project.ids.Lager, { assigned_to_id: bob, estimated_hours: 1 });
  await logTime(request, project.ids.Entwurf, 3);
  const relation = await request.post(`/issues/${project.ids.Betrieb}/relations.json`, {
    headers: API, data: { relation: { issue_to_id: project.ids.Lager, relation_type: 'blocks' } },
  });
  expect(relation.ok(), `Beziehung anlegen → ${relation.status()}`).toBe(true);
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const side = (page) => page.locator('aside.wbs-sidebar');
const control = (page, name) => side(page).locator(`[name="${name}"]`);
const density = (page) => page.locator('.wbs-toolbar select[name="density"]');
const legend = (page) => page.locator('aside.wbs-legend');
const warnRow = (page, rule) => legend(page).locator(`.wbs-legend-warning[data-key="warn:${rule}"]`);
const tip = (page) => page.locator('.wbs-tip');
// Die zweite Zeile einer Karte als ein Text.
const sumOf = async (page, subject) => (await node(page, subject).locator('text.wbs-sum').allTextContents()).join(' ');
const expectSum = (page, subject, text) => expect.poll(() => sumOf(page, subject)).toBe(text);
const middle = async (page, subject) => {
  const box = await node(page, subject).locator('rect.wbs-card').boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test('Oberticket und Projektknoten nennen die Summen ihres Asts; Blätter bleiben einzeilig', async ({ page }) => {
  await open(page);
  await expectSum(page, 'Konzept', 'Σ 3 / 10 h · 20 %');
  await expectSum(page, 'Haupt', 'Σ 3 / 13 h · 15 %');
  await expect(node(page, 'Entwurf').locator('text.wbs-sum')).toHaveCount(0);
  await expect(node(page, 'Konzept').locator('.wbs-progress-value')).toBeVisible();
  await expect(density(page)).toHaveValue('standard');
});

test('Eine geänderte Schätzung ändert die Summen sofort, vor dem Speichern', async ({ page }) => {
  await open(page);
  await node(page, 'Abnahme').click();
  await control(page, 'estimated_hours').fill('16');
  await page.keyboard.press('Enter');
  await expectSum(page, 'Konzept', 'Σ 3 / 20 h · 10 %');
  await expectSum(page, 'Haupt', 'Σ 3 / 23 h · 9 %');
  await page.locator('.wbs-toolbar button[name="undo"]').click();
  await expectSum(page, 'Konzept', 'Σ 3 / 10 h · 20 %');
});

test('Umhängen ändert die Summen des alten und des neuen Asts', async ({ page }) => {
  await open(page);
  const from = await middle(page, 'Abnahme');
  const to = await middle(page, 'Betrieb');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-changed/);
  await expectSum(page, 'Konzept', 'Σ 3 / 4 h · 50 %');
  await expectSum(page, 'Betrieb', 'Σ 0 / 8 h · 0 %');
  // Der Fortschritt wiegt die Blätter: Betrieb ist jetzt Oberticket, seine eigenen 2 h zählen dafür nicht mehr.
  await expectSum(page, 'Haupt', 'Σ 3 / 13 h · 18 %');
});

test('Kartendichte: kompakt ohne zweite Zeile, ausführlich mit den Angaben jedes Tickets; die Wahl bleibt nach dem Neuladen', async ({ page }) => {
  await open(page);
  const single = (await node(page, 'Konzept').locator('rect.wbs-card').boundingBox()).height;
  await density(page).selectOption('compact');
  await expect(page.locator('text.wbs-sum')).toHaveCount(0);
  const compact = (await node(page, 'Konzept').locator('rect.wbs-card').boundingBox()).height;
  expect(compact).toBeLessThan(single);
  await expect(node(page, 'Betrieb').locator('g.wbs-warn')).toBeVisible(); // die Marke bleibt

  await density(page).selectOption('detailed');
  await expectSum(page, 'Betrieb', 'Bob Brandt · 10.01.2020 · 2 h · 0 %');
  await expect(node(page, 'Betrieb').locator('text.wbs-flag')).toHaveText('10.01.2020');
  await expectSum(page, 'Entwurf', '4 h · 50 %');
  await expectSum(page, 'Konzept', 'Σ 3 / 10 h · 20 %');

  await page.reload();
  await expect(node(page, 'Betrieb')).toBeVisible();
  await expect(density(page)).toHaveValue('detailed');
  await expectSum(page, 'Entwurf', '4 h · 50 %');
});

test('Warnmarken am Ticket; ein zugeklappter Ast nennt, wie viele Tickets darunter eine Warnung tragen', async ({ page }) => {
  await open(page);
  await expect(node(page, 'Betrieb').locator('g.wbs-warn')).toHaveAttribute('data-count', '1'); // überfällig
  await expect(node(page, 'Lager').locator('g.wbs-warn')).toHaveAttribute('data-count', '1');   // blockiert
  await expect(node(page, 'Konzept').locator('g.wbs-warn')).toHaveAttribute('data-count', '1'); // ohne Zuständige
  await expect(node(page, 'Haupt').locator('g.wbs-warn')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveAttribute('aria-label', /Betrieb – 1 Warnung$/);
  await expect(node(page, 'Konzept').locator('.wbs-toggle-warn')).toHaveCount(0);
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await expect(node(page, 'Konzept').locator('.wbs-toggle-warn')).toHaveText('2');
});

test('Legende „Warnungen“ zählt je Regel und hebt deren Tickets hervor', async ({ page }) => {
  await open(page);
  await expect(legend(page).locator('.wbs-legend-warnings')).toContainText('Warnungen');
  await expect(warnRow(page, 'overdue')).toContainText('Überfällig');
  await expect(warnRow(page, 'overdue').locator('.wbs-legend-count')).toHaveText('1');
  await expect(warnRow(page, 'blocked').locator('.wbs-legend-count')).toHaveText('1');
  await expect(warnRow(page, 'unassigned').locator('.wbs-legend-count')).toHaveText('3');
  await expect(warnRow(page, 'stale')).toHaveCount(0); // keine Treffer, keine Zeile
  await expect(legend(page).locator('.wbs-legend-heading .wbs-legend-count')).toHaveText('5');

  await warnRow(page, 'overdue').click();
  await expect(warnRow(page, 'overdue')).toHaveAttribute('aria-pressed', 'true');
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-dim/);
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(4);
  await warnRow(page, 'overdue').click();
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
});

test('Warnungen folgen ungespeicherten Änderungen: Der erledigte Blockierer blockiert nicht mehr', async ({ page }) => {
  await open(page);
  await expect(warnRow(page, 'blocked')).toBeVisible();
  await warnRow(page, 'blocked').click();
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-dim/);
  await node(page, 'Betrieb').click();
  await control(page, 'status_id').selectOption({ label: 'Erledigt' });
  await expect(node(page, 'Lager').locator('g.wbs-warn')).toHaveCount(0);
  await expect(warnRow(page, 'blocked')).toHaveCount(0);
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0); // die Hervorhebung ist mit der letzten Warnung weg
  await page.locator('.wbs-toolbar button[name="undo"]').click();
  await expect(node(page, 'Lager').locator('g.wbs-warn')).toHaveCount(1);
});

test('Tooltip über einem Knoten nennt Summen und Warnungen und verschwindet beim Klick', async ({ page }) => {
  await open(page);
  const konzept = await middle(page, 'Konzept');
  await page.mouse.move(konzept.x - 3, konzept.y);
  await page.mouse.move(konzept.x, konzept.y);
  await expect(tip(page)).toBeVisible();
  await expect(tip(page).locator('.wbs-tip-title')).toHaveText(`#${project.ids.Konzept} Konzept`);
  await expect(tip(page)).toContainText('Summen des Asts');
  await expect(tip(page)).toContainText('Geschätzt');
  await expect(tip(page)).toContainText('10 h');
  await expect(tip(page)).toContainText('3 von 3 offen');
  await expect(tip(page)).toContainText('Niemandem zugewiesen');

  const lager = await middle(page, 'Lager');
  await page.mouse.move(lager.x, lager.y, { steps: 4 });
  await expect(tip(page)).toContainText(`Blockiert durch #${project.ids.Betrieb}`);
  await expect(tip(page)).not.toContainText('Summen des Asts');
  await page.mouse.down();
  await page.mouse.up();
  await expect(tip(page)).toBeHidden();
});

test('Die Seitenleiste zeigt die Summen des Asts und die Warnungen des Tickets', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  const summary = side(page).locator('.wbs-summary');
  await expect(summary).toContainText('Summen des Asts');
  await expect(summary).toContainText('10 h');
  await expect(summary).toContainText('3 h');
  await expect(summary).toContainText('20 %');
  await expect(summary).toContainText('3 von 3 offen');
  await expect(side(page).locator('.wbs-warnings')).toContainText('Niemandem zugewiesen');

  await node(page, 'Betrieb').click();
  await expect(side(page).locator('.wbs-warnings')).toContainText('Überfällig seit 10.01.2020');
  await expect(side(page).locator('.wbs-summary')).toBeHidden(); // ein einzelnes Ticket hat keinen Ast

  await node(page, 'Haupt').click();
  await expect(side(page).locator('.wbs-summary')).toContainText('13 h');
  await expect(side(page).locator('.wbs-summary')).toContainText('5 von 5 offen');
});

test('Ohne das Recht, Zeiten zu sehen, zeigt die Karte keine gebuchte Zeit', async ({ page }) => {
  await open(page, 'dave'); // Leser: sieht Tickets, aber keine Zeitbuchungen
  await expectSum(page, 'Konzept', 'Σ 10 h · 20 %');
  await expectSum(page, 'Haupt', 'Σ 13 h · 15 %');
  await node(page, 'Konzept').click();
  await expect(side(page).locator('.wbs-summary')).toContainText('Geschätzt');
  await expect(side(page).locator('.wbs-summary')).not.toContainText('Gebucht');
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Unter „nur Treffer“ zählt ein zugeklappter Ast nur die Warnungen der Tickets, die die Karte zeigt', async ({ page, request }) => {
  await updateIssue(request, project.ids.Entwurf, { tracker_id: 2 });
  await open(page);
  await page.locator('.wbs-toolbar button[name="filter"]').click();
  const panel = page.locator('.wbs-toolbar div.wbs-filter');
  await panel.locator('select[name="filter-tracker"]').selectOption({ label: 'Feature' });
  await panel.locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  await expect(node(page, 'Abnahme')).toHaveCount(0); // weggefiltert; hat wie Entwurf eine Warnung
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await expect(node(page, 'Konzept').locator('.wbs-toggle-warn')).toHaveText('1');
});
