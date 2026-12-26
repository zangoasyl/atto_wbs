import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue } from './helpers.js';

// Stammdaten des Entwicklungssystems.
const STATUS = { neu: 1, inArbeit: 2, erledigt: 5, abgewiesen: 6 };
const TRACKER = { fehler: 1, feature: 2 };
const PRIORITY = { normal: 2, hoch: 3 };

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Planung', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Altlast', closed: true },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regalbau', children: [{ subject: 'Fach A' }] }, { subject: 'Inventur' }] });
  await updateIssue(request, project.ids.Entwurf, { status_id: STATUS.inArbeit });
  await updateIssue(request, project.ids.Betrieb, { tracker_id: TRACKER.feature });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, sub.id);
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const colorBy = (page) => page.locator('.wbs-toolbar select[name="color-by"]');
const barOf = (page, subject) => node(page, subject).locator('.wbs-bar').getAttribute('fill');
const legend = (page) => page.locator('.wbs-legend');
const entry = (page, label) => legend(page).locator('.wbs-legend-entry').filter({ has: page.locator('.wbs-legend-label', { hasText: new RegExp(`^${label}$`) }) });
const countOf = (page, label) => entry(page, label).locator('.wbs-legend-count');
const tip = (page) => page.locator('.wbs-drag-tip');

async function centre(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Zieht von einem Element zum anderen und lässt die Maus dort gedrückt stehen.
async function dragTo(page, from, to) {
  const start = await centre(from);
  const end = await centre(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
  await page.mouse.move(end.x, end.y, { steps: 8 });
}

test('Umschalten färbt die Karte um und bleibt nach dem Neuladen', async ({ page }) => {
  await open(page);
  await expect(colorBy(page)).toHaveValue('status_id');
  // Nach Status: Entwurf ist in Bearbeitung, Planung und Betrieb sind neu.
  expect(await barOf(page, 'Planung')).toBe(await barOf(page, 'Betrieb'));
  expect(await barOf(page, 'Entwurf')).not.toBe(await barOf(page, 'Planung'));

  await colorBy(page).selectOption('tracker_id');
  // Nach Tracker: Betrieb ist ein Feature, die übrigen sind Fehler.
  await expect.poll(() => barOf(page, 'Entwurf')).toBe(await barOf(page, 'Planung'));
  expect(await barOf(page, 'Betrieb')).not.toBe(await barOf(page, 'Planung'));
  await expect(entry(page, 'Feature')).toBeVisible();
  await expect(entry(page, 'Neu')).toHaveCount(0);

  const feature = await barOf(page, 'Betrieb');
  await page.reload();
  await expect(node(page, 'Betrieb')).toBeVisible();
  await expect(colorBy(page)).toHaveValue('tracker_id');
  expect(await barOf(page, 'Betrieb')).toBe(feature);
});

test('Die Karte eines Tickets ist in seiner Farbe getönt, der Text bleibt dunkel', async ({ page }) => {
  await open(page);
  const look = await node(page, 'Entwurf').evaluate((g) => ({
    card: getComputedStyle(g.querySelector('.wbs-card')).fill,
    bar: getComputedStyle(g.querySelector('.wbs-bar')).fill,
    text: getComputedStyle(g.querySelector('.wbs-subject')).fill,
  }));
  const channels = (css) => css.match(/\d+/g).slice(0, 3).map(Number);
  const brightness = (css) => channels(css).reduce((sum, value) => sum + value, 0) / 3;
  expect(look.card).not.toBe('rgb(255, 255, 255)');
  expect(brightness(look.card)).toBeGreaterThan(220);            // hell
  expect(brightness(look.card)).toBeGreaterThan(brightness(look.bar));
  expect(brightness(look.text)).toBeLessThan(80);                 // dunkel
  // Projektknoten bleiben neutral.
  expect(await node(page, 'Lager').locator('.wbs-bar').count()).toBe(0);
});

test('Die Legende zählt die gezeigten Tickets je Wert und lässt sich einklappen', async ({ page }) => {
  await open(page);
  await expect(legend(page)).toBeVisible();
  await expect(countOf(page, 'Neu')).toHaveText('6');            // Planung, Abnahme, Betrieb, Regalbau, Fach A, Inventur
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('1'); // Entwurf
  await expect(countOf(page, 'Erledigt')).toHaveText('0');       // Erledigte sind ausgeblendet

  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await expect(countOf(page, 'Erledigt')).toHaveText('1');

  const toggle = legend(page).locator('button[name="legend-toggle"]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(legend(page).locator('.wbs-legend-entry')).toHaveCount(0);
  await page.reload();
  await expect(node(page, 'Betrieb')).toBeVisible();
  await expect(legend(page).locator('button[name="legend-toggle"]')).toHaveAttribute('aria-expanded', 'false');
  await legend(page).locator('button[name="legend-toggle"]').click();
  await expect(countOf(page, 'Erledigt')).toHaveText('1');
});

test('Klick auf einen Eintrag hebt dessen Tickets hervor; erneuter Klick oder Esc hebt das auf', async ({ page }) => {
  await open(page);
  await entry(page, 'In Bearbeitung').click();
  await expect(entry(page, 'In Bearbeitung')).toHaveAttribute('aria-pressed', 'true');
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  await expect(node(page, 'Planung')).toHaveClass(/wbs-dim/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-dim/);
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-dim/); // Projekte bleiben, wie sie sind

  await entry(page, 'In Bearbeitung').click();
  await expect(entry(page, 'In Bearbeitung')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);

  await entry(page, 'Neu').click();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-dim/);
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
  await expect(entry(page, 'Neu')).toHaveAttribute('aria-pressed', 'false');

  // Beim Umschalten der Einfärbung gilt die alte Hervorhebung nicht weiter.
  await entry(page, 'Neu').click();
  await colorBy(page).selectOption('tracker_id');
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
});

test('Einen Eintrag auf ein Ticket ziehen setzt dessen Status', async ({ page, request }) => {
  await open(page);
  await dragTo(page, entry(page, 'In Bearbeitung'), node(page, 'Betrieb'));
  await expect(tip(page)).toHaveText('Setzt Status auf „In Bearbeitung“');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-drop-ok/);
  await page.mouse.up();

  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  expect(await barOf(page, 'Betrieb')).toBe(await barOf(page, 'Entwurf'));
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('2');
  await expect(countOf(page, 'Neu')).toHaveText('5');
  await expect(entry(page, 'In Bearbeitung')).toHaveAttribute('aria-pressed', 'false'); // Ziehen ist kein Klick
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Status: Neu → In Bearbeitung');

  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Betrieb');
  expect(saved.status.id).toBe(STATUS.inArbeit);
});

test('Ein Status, den der Arbeitsablauf nicht erlaubt, ist gesperrt und nennt den Grund', async ({ page }) => {
  await open(page, 'bob'); // Entwickler dürfen von „Neu“ nicht nach „Abgewiesen“
  await dragTo(page, entry(page, 'Abgewiesen'), node(page, 'Betrieb'));
  await expect(tip(page)).toHaveText('Dieser Wert ist für dieses Ticket nicht erlaubt.');
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(button(page, 'save')).toHaveText('Speichern');
  await expect(button(page, 'save')).toBeDisabled();

  // Ein Projektknoten nimmt keinen Wert an.
  await dragTo(page, entry(page, 'In Bearbeitung'), node(page, 'Lager'));
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await page.mouse.up();
  await expect(button(page, 'save')).toBeDisabled();
});

test('Wer Tickets nicht bearbeiten darf, kann keinen Wert setzen', async ({ page }) => {
  await open(page, 'carol');
  await dragTo(page, entry(page, 'In Bearbeitung'), node(page, 'Betrieb'));
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await expect(tip(page)).toContainText('nicht');
  await page.mouse.up();
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-changed/);
});

test('Ein Ticket auf einen Eintrag ziehen setzt den Wert – hier die Priorität', async ({ page, request }) => {
  await open(page);
  await colorBy(page).selectOption('priority_id');
  await expect(countOf(page, 'Normal')).toHaveText('7');
  await dragTo(page, node(page, 'Betrieb'), entry(page, 'Hoch'));
  await expect(tip(page)).toHaveText('Setzt Priorität auf „Hoch“');
  await expect(entry(page, 'Hoch')).toHaveClass(/wbs-legend-drop-ok/);
  await page.mouse.up();

  await expect(entry(page, 'Hoch')).not.toHaveClass(/wbs-legend-drop-ok/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await expect(countOf(page, 'Hoch')).toHaveText('1');
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-free/); // nicht frei abgelegt
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Priorität: Normal → Hoch');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Betrieb');
  expect(saved.priority.id).toBe(PRIORITY.hoch);
});

test('Lässt sich beim Ziehen die Auskunft zum Ticket nicht laden, sagt der Hinweis das, statt beim Laden stehen zu bleiben', async ({ page }) => {
  await open(page);
  await page.route('**/atto_wbs/details**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await dragTo(page, node(page, 'Betrieb'), entry(page, 'Gelöst'));
  await expect(tip(page)).toHaveText('Die Angaben zu dieser Auswahl ließen sich nicht laden.');
  await expect(entry(page, 'Gelöst')).not.toHaveClass(/wbs-legend-drop-ok/);
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  errors.length = 0; // der Browser meldet die 500 selbst
});

test('Ein Ticket über der Legende loszulassen, ohne einen Eintrag zu treffen, verstellt nichts', async ({ page }) => {
  await open(page);
  const start = await centre(node(page, 'Betrieb'));
  const head = await centre(legend(page).locator('button[name="legend-toggle"]'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
  await page.mouse.move(head.x, head.y, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toBeDisabled();
});

test('Hat das Ticket den Wert schon, sagt der Hinweis das und nichts ändert sich', async ({ page }) => {
  await open(page);
  await dragTo(page, entry(page, 'Neu'), node(page, 'Betrieb'));
  await expect(tip(page)).toHaveText('Das Ticket hat diesen Wert schon.');
  await page.mouse.up();
  await expect(button(page, 'save')).toBeDisabled();
});

test('Ein Ticket unter einem Knoten eines anderen Projekts trägt den Projektnamen als Etikett', async ({ page, request }) => {
  // Regalbau (Projekt Lager) hängt unter Betrieb (Projekt Haupt).
  await updateIssue(request, sub.ids.Regalbau, { parent_issue_id: project.ids.Betrieb });
  await open(page);
  await expect(node(page, 'Regalbau').locator('.wbs-label text')).toHaveText('Lager');
  await expect(node(page, 'Fach A').locator('.wbs-label')).toHaveCount(0);   // gleiches Projekt wie sein Oberticket
  await expect(node(page, 'Inventur').locator('.wbs-label')).toHaveCount(0); // hängt am eigenen Projektknoten
  await expect(node(page, 'Betrieb').locator('.wbs-label')).toHaveCount(0);
  // Das Etikett liegt innerhalb der Karte.
  const inside = await node(page, 'Regalbau').evaluate((g) => {
    const card = g.querySelector('.wbs-card').getBoundingClientRect();
    const label = g.querySelector('.wbs-label').getBoundingClientRect();
    return label.left >= card.left && label.right <= card.right && label.top >= card.top && label.bottom <= card.bottom;
  });
  expect(inside).toBe(true);
});

test('Einpassen lässt die Karte neben der offenen Legende stehen', async ({ page }) => {
  await open(page);
  await button(page, 'fit').click();
  const edge = (await legend(page).boundingBox());
  const right = edge.x + edge.width;
  const lefts = await page.locator('g.wbs-node rect.wbs-card').evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().left));
  expect(Math.min(...lefts)).toBeGreaterThanOrEqual(right);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Ein Legendeneintrag, zügig über mehrere Tickets gezogen, fragt nur für das Ticket nach, auf dem er stehen bleibt', async ({ page }) => {
  await open(page);
  await button(page, 'details').click(); // die Seitenleiste fragt sonst selbst nach
  const asked = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/atto_wbs/details')) asked.push(url.searchParams.get('ids'));
  });
  const start = await centre(entry(page, 'In Bearbeitung'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
  for (const name of ['Planung', 'Abnahme', 'Regalbau', 'Inventur']) {
    const at = await centre(node(page, name));
    await page.mouse.move(at.x, at.y);
  }
  const end = await centre(node(page, 'Betrieb'));
  await page.mouse.move(end.x, end.y);
  await expect(tip(page)).toHaveText('Setzt Status auf „In Bearbeitung“');
  expect(asked).toEqual([String(project.ids.Betrieb)]);
  await page.mouse.up();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
});
