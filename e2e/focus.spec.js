// Fokus auf einen Ast (Etappe 5): Die Karte zeigt nur einen Knoten mit allem
// darunter. Der Fokus steht in der Adresse und lässt sich verlinken.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf } from './helpers.js';

let project;
let errors;

// Haupt ─ Konzept ─ Entwurf ─ Skizze, Reinzeichnung
//                 └ Abnahme
//       ─ Betrieb ─ Wartung, Altlast (erledigt) ─ Rest (erledigt)
//       ─ Lager
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }, { subject: 'Reinzeichnung' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb', children: [{ subject: 'Wartung' }, { subject: 'Altlast', closed: true, children: [{ subject: 'Rest', closed: true }] }] },
  { subject: 'Lager' },
];
const ALL = 9;      // Projekt und acht offene Tickets
const KONZEPT = 5;  // Konzept, Entwurf, Skizze, Reinzeichnung, Abnahme

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const key = (subject) => `i${project.ids[subject]}`;
const nodes = (page) => page.locator('g.wbs-node');
const path = (page) => page.locator('.wbs-app nav.wbs-path');
const steps = (page) => path(page).locator('.wbs-path-step, .wbs-path-current');
const editor = (page) => page.locator('.wbs-app input.wbs-editor');
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const svg = (page) => page.locator('svg.wbs-svg');
const legend = (page) => page.locator('aside.wbs-legend');
const menuItem = (page, name) => page.locator(`.wbs-app .wbs-menu [data-name="${name}"]`);
const card = (page, subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const GONE_ALL = 'Der gewählte Ast ist nicht (mehr) sichtbar. Die Karte zeigt wieder alles.';
const GONE_UP = 'Der gewählte Ast ist nicht (mehr) sichtbar. Die Karte zeigt den nächsten Ast darüber.';

// Alle gezeichneten Knoten liegen ganz in der Kartenfläche.
async function allInside(page) {
  const area = await svg(page).boundingBox();
  for (const box of await nodes(page).locator('rect.wbs-card').evaluateAll((list) => list.map((item) => {
    const rect = item.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  }))) {
    expect(box.left).toBeGreaterThanOrEqual(area.x - 1);
    expect(box.right).toBeLessThanOrEqual(area.x + area.width + 1);
    expect(box.top).toBeGreaterThanOrEqual(area.y - 1);
    expect(box.bottom).toBeLessThanOrEqual(area.y + area.height + 1);
  }
}

test('Doppelklick auf einen Knoten mit Unterknoten zeigt nur seinen Ast; die Pfadleiste führt zurück', async ({ page }) => {
  await open(page);
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(path(page)).toBeHidden();
  await expect(legend(page).locator('.wbs-legend-warning[data-key="warn:unassigned"] .wbs-legend-count')).toHaveText('8');

  await node(page, 'Konzept').dblclick();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  await expect(node(page, 'Betrieb')).toHaveCount(0);
  await expect(node(page, 'Haupt')).toHaveCount(0);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-center/);
  await expect(node(page, 'Konzept')).toHaveAttribute('aria-level', '1');
  await expect(node(page, 'Skizze')).toHaveAttribute('aria-level', '3');
  await expect(editor(page)).toHaveCount(0); // der Doppelklick benennt nicht um
  await expect(page).toHaveURL(new RegExp(`#focus=${key('Konzept')}$`));
  await allInside(page);

  // Die Pfadleiste nennt den Weg; der letzte Schritt ist der gezeigte Ast.
  await expect(path(page)).toBeVisible();
  await expect(steps(page)).toHaveText(['Haupt', `#${project.ids.Konzept} Konzept`]);
  await expect(path(page).locator('.wbs-path-current')).toHaveAttribute('aria-current', 'location');
  // Legende und Warnungen zählen, was die Karte zeigt.
  await expect(legend(page).locator('.wbs-legend-warning[data-key="warn:unassigned"] .wbs-legend-count')).toHaveText('5');

  // Die Kinder des Asts verteilen sich wie in der Hauptkarte auf beide Seiten.
  const root = middle(await card(page, 'Konzept'));
  expect(middle(await card(page, 'Entwurf')).x).toBeGreaterThan(root.x);
  expect(middle(await card(page, 'Abnahme')).x).toBeLessThan(root.x);

  await path(page).locator('.wbs-path-step', { hasText: 'Haupt' }).click();
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(path(page)).toBeHidden();
  await expect(page).not.toHaveURL(/#focus/);
  await allInside(page);
});

test('Der Fokus steht in der Adresse: Neuladen bleibt im Ast, „Zurück“ führt hinaus, der Link öffnet anderen denselben Ast', async ({ page, browser }) => {
  await open(page);
  await node(page, 'Konzept').dblclick();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  await node(page, 'Entwurf').dblclick();
  await expect(nodes(page)).toHaveCount(3);
  await expect(steps(page)).toHaveText(['Haupt', `#${project.ids.Konzept} Konzept`, `#${project.ids.Entwurf} Entwurf`]);
  const link = page.url();
  expect(link).toContain(`#focus=${key('Entwurf')}`);

  await page.reload();
  await expect(node(page, 'Skizze')).toBeVisible();
  await expect(nodes(page)).toHaveCount(3);
  await allInside(page);

  await page.goBack();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  await expect(steps(page)).toHaveCount(2);
  await page.goBack();
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(path(page)).toBeHidden();
  await page.goForward();
  await expect(nodes(page)).toHaveCount(KONZEPT);

  // Der mittlere Schritt der Pfadleiste führt eine Ebene hinauf.
  await page.goForward();
  await expect(nodes(page)).toHaveCount(3);
  await path(page).locator('.wbs-path-step', { hasText: 'Konzept' }).click();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  await expect(page).toHaveURL(new RegExp(`#focus=${key('Konzept')}$`));

  // dave darf nur lesen – der Link zeigt ihm denselben Ast.
  const other = await browser.newContext();
  const second = await other.newPage();
  const otherErrors = watchErrors(second);
  await login(second, 'dave');
  await second.goto(link);
  await expect(node(second, 'Skizze')).toBeVisible();
  await expect(second.locator('g.wbs-node')).toHaveCount(3);
  expect(otherErrors).toEqual([]);
  await other.close();
});

test('Unsinn in der Adresse und ein Ticket, das es nicht gibt, zeigen die ganze Karte mit Hinweis; die Adresse wird berichtigt', async ({ page }) => {
  await login(page, 'alice');
  await page.goto(`/projects/${project.identifier}/atto_wbs#focus=quatsch`);
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(notice(page)).toContainText(GONE_ALL);
  await expect(page).not.toHaveURL(/#focus/);
  await expect(path(page)).toBeHidden();
  await notice(page).locator('button[name="dismiss"]').click();
  await expect(notice(page)).not.toContainText(GONE_ALL);

  // Dasselbe, wenn die Adresse bei offener Karte geändert wird.
  await page.evaluate(() => { window.location.hash = '#focus=i99999999'; });
  await expect(notice(page)).toContainText(GONE_ALL);
  await expect(page).not.toHaveURL(/#focus/);
  await expect(nodes(page)).toHaveCount(ALL);
});

test('Ist der Ast ausgeblendet (erledigt), zeigt die Karte den nächsten sichtbaren darüber und sagt es', async ({ page }) => {
  await login(page, 'alice');
  await page.goto(`/projects/${project.identifier}/atto_wbs#focus=${key('Rest')}`);
  // Rest und Altlast sind erledigt und ausgeblendet; darüber liegt Betrieb.
  await expect(nodes(page)).toHaveCount(2);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-center/);
  await expect(notice(page)).toContainText(GONE_UP);
  await expect(page).toHaveURL(new RegExp(`#focus=${key('Betrieb')}$`));

  // Mit „Erledigte zeigen“ lässt sich der erledigte Ast selbst zeigen.
  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await expect(nodes(page)).toHaveCount(4);
  await node(page, 'Altlast').dblclick();
  await expect(nodes(page)).toHaveCount(2);
  await expect(page).toHaveURL(new RegExp(`#focus=${key('Altlast')}$`));
  // Wieder ausgeblendet, rückt die Karte zum nächsten sichtbaren Ast hinauf.
  await page.locator('.wbs-toolbar input[name="show-closed"]').uncheck();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-center/);
  await expect(notice(page)).toContainText(GONE_UP);
  await expect(page).toHaveURL(new RegExp(`#focus=${key('Betrieb')}$`));
});

test('Ein Doppelklick benennt nie um; auf ein Blatt tut er nichts, auf die Mitte führt er hinaus; der einfache Klick benennt weiter um', async ({ page }) => {
  await open(page);
  // Blatt: nichts geschieht.
  await node(page, 'Lager').dblclick();
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(path(page)).toBeHidden();
  await expect(editor(page)).toHaveCount(0);

  // Ein schon länger gewähltes Ticket: Der erste Klick des Doppelklicks trifft den Betreff – und benennt trotzdem nicht um.
  await node(page, 'Konzept').click();
  await page.waitForTimeout(600);
  await node(page, 'Konzept').locator('text.wbs-subject').dblclick();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  await page.waitForTimeout(500); // auch nachträglich öffnet sich keine Eingabe
  await expect(editor(page)).toHaveCount(0);

  // Im Fokus: Der einfache Klick auf den Betreff des gewählten Tickets benennt wie gewohnt um.
  await node(page, 'Abnahme').click();
  await page.waitForTimeout(600);
  await node(page, 'Abnahme').locator('text.wbs-subject').click();
  await expect(editor(page)).toHaveValue('Abnahme');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);

  // Doppelklick auf die Mitte führt hinaus.
  await node(page, 'Konzept').dblclick();
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(page).not.toHaveURL(/#focus/);
  await expect(editor(page)).toHaveCount(0);
});

test('F setzt den Fokus auf den gewählten Knoten, Umschalt+F führt hinaus; das Menü bietet beides', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('f');
  await expect(nodes(page)).toHaveCount(2);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('Shift+F');
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/); // die Auswahl bleibt

  // F wirkt auch auf ein Blatt: ein Ast, der erst entstehen soll.
  await node(page, 'Lager').click();
  await page.keyboard.press('f');
  await expect(nodes(page)).toHaveCount(1);
  await expect(notice(page)).not.toContainText('erledigt'); // kein Hinweis auf ausgeblendete Tickets
  await page.keyboard.press('Shift+F');
  await expect(nodes(page)).toHaveCount(ALL);

  await node(page, 'Konzept').click({ button: 'right' });
  await expect(menuItem(page, 'focus')).toHaveText(/Nur diesen Ast zeigen/);
  await menuItem(page, 'focus').click();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  // An der Mitte bietet das Menü den Weg zurück, im Leeren ebenso.
  await node(page, 'Konzept').click({ button: 'right' });
  await expect(menuItem(page, 'focus')).toHaveCount(0);
  await menuItem(page, 'unfocus').click();
  await expect(nodes(page)).toHaveCount(ALL);
  // Ohne Fokus gibt es den Eintrag „Ganze Karte zeigen“ nicht.
  await node(page, 'Konzept').click({ button: 'right' });
  await expect(menuItem(page, 'focus')).toHaveCount(1);
  await expect(menuItem(page, 'unfocus')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Auf die Wurzel der ganzen Karte lässt sich kein Fokus setzen.
  await node(page, 'Haupt').click();
  await page.keyboard.press('f');
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(path(page)).toBeHidden();
});

test('Im Fokus hängt Ziehen um und legt frei ab wie sonst – auch auf die Mitte; gespeichert gilt es in der ganzen Karte', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').dblclick();
  await expect(nodes(page)).toHaveCount(KONZEPT);

  // Abnahme auf Entwurf: wird dessen Unteraufgabe.
  const from = middle(await card(page, 'Abnahme'));
  const onto = middle(await card(page, 'Entwurf'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(onto.x, onto.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(`path.wbs-link[data-to="${key('Abnahme')}"]`)).toHaveAttribute('data-from', key('Entwurf'));

  // Skizze auf die Mitte: wird Unteraufgabe von Konzept.
  const skizze = middle(await card(page, 'Skizze'));
  const centre = middle(await card(page, 'Konzept'));
  await page.mouse.move(skizze.x, skizze.y);
  await page.mouse.down();
  await page.mouse.move(skizze.x + 8, skizze.y + 4, { steps: 2 });
  await page.mouse.move(centre.x, centre.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(`path.wbs-link[data-to="${key('Skizze')}"]`)).toHaveAttribute('data-from', key('Konzept'));

  // Reinzeichnung frei ablegen.
  const rein = middle(await card(page, 'Reinzeichnung'));
  await page.mouse.move(rein.x, rein.y);
  await page.mouse.down();
  await page.mouse.move(rein.x + 8, rein.y + 4, { steps: 2 });
  await page.mouse.move(rein.x + 50, rein.y + 150, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, 'Reinzeichnung')).toHaveClass(/wbs-free/);

  // Die Mitte selbst lässt sich nicht wegziehen.
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 60, centre.y + 90, { steps: 6 });
  await page.mouse.up();
  await expect(node(page, 'Konzept')).not.toHaveClass(/wbs-free/);
  await expect(nodes(page)).toHaveCount(KONZEPT);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('gespeichert');
  await expect(nodes(page)).toHaveCount(KONZEPT); // der Fokus bleibt

  await page.keyboard.press('Shift+F');
  await expect(nodes(page)).toHaveCount(ALL);
  await expect(page.locator(`path.wbs-link[data-to="${key('Abnahme')}"]`)).toHaveAttribute('data-from', key('Entwurf'));
  await expect(node(page, 'Reinzeichnung')).toHaveClass(/wbs-free/);
  const saved = await issuesOf(request, project.id);
  const parentOf = (subject) => saved.find((issue) => issue.subject === subject).parent?.id;
  expect(parentOf('Abnahme')).toBe(project.ids.Entwurf);
  expect(parentOf('Skizze')).toBe(project.ids.Konzept);
});

test('Im Fokus entsteht ein neues Ticket ohne Auswahl unter dem Ast; ein neu angelegter Ast behält den Fokus über das Speichern', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').dblclick();
  await expect(nodes(page)).toHaveCount(KONZEPT);
  // Die Mitte bekommt hier kein Geschwister – es läge außerhalb des Gezeigten.
  await expect(button(page, 'add-sibling')).toBeDisabled();
  await expect(button(page, 'add-sibling')).toHaveAttribute('title', /Ast/);

  const area = await svg(page).boundingBox();
  await page.mouse.click(area.x + 40, area.y + area.height - 30); // ins Leere: nichts gewählt
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(0);
  await button(page, 'add-child').click();
  await page.keyboard.type('Neu im Ast');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Neu im Ast')).toBeVisible();
  await expect(page.locator(`path.wbs-link[data-to^="n"]`)).toHaveAttribute('data-from', key('Konzept'));

  await node(page, 'Neu im Ast').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Darunter');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Darunter')).toBeVisible();
  await node(page, 'Neu im Ast').click();
  await page.keyboard.press('f');
  await expect(nodes(page)).toHaveCount(2);
  await expect(steps(page)).toHaveText(['Haupt', `#${project.ids.Konzept} Konzept`, 'Neu im Ast']);
  // Ein ungespeichertes Ticket hat noch keine Adresse.
  await expect(page).not.toHaveURL(/#focus/);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('gespeichert');
  await expect(nodes(page)).toHaveCount(2);
  await expect(node(page, 'Neu im Ast')).toHaveClass(/wbs-center/);
  await expect(page).toHaveURL(/#focus=i\d+$/);
  await expect(notice(page)).not.toContainText('nicht (mehr) sichtbar');
});
