// Umhängen per Drag & Drop.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }] });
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
const key = (subject) => `i${project.ids[subject] ?? sub.ids[subject]}`;
const parentOf = (page, subject) => page.locator(`path.wbs-link[data-to="${key(subject)}"]`);
const center = async (locator) => {
  const box = await locator.locator('rect.wbs-card').first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

// Zieht von einem Knoten zu einem anderen; lässt die Maus unten, wenn drop false ist.
async function drag(page, from, to, { drop = true } = {}) {
  const a = await center(from);
  const b = await center(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 10, a.y + 6, { steps: 2 });
  await page.mouse.move(b.x, b.y, { steps: 8 });
  if (drop) await page.mouse.up();
}

test('Ticket auf ein anderes ziehen hängt es darunter', async ({ page }) => {
  await open(page);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  await drag(page, node(page, 'Betrieb'), node(page, 'Konzept'));
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-changed/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await expect(page.locator('g.wbs-changed')).toHaveCount(1);
  await expect(page.locator('.wbs-ghost')).toHaveCount(0);
});

test('Während des Ziehens folgt ein Abbild, und das Ziel zeigt, was Loslassen bedeutet', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Betrieb'), node(page, 'Konzept'), { drop: false });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-drop-ok/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-drag-source/);
  await expect(page.locator('.wbs-drag-tip')).toHaveText(/Wird Unteraufgabe von „#\d+ Konzept“/);
  await page.screenshot({ path: 'test-results/ziehen.png' });
  await page.mouse.up();
  await expect(page.locator('.wbs-ghost')).toHaveCount(0);
  await expect(page.locator('.wbs-drop-ok, .wbs-drop-no, .wbs-drag-source')).toHaveCount(0);
  await expect(page.locator('.wbs-drag-tip')).toBeHidden();
});

// Unter einer eigenen Unteraufgabe kann ein Ticket nie hängen. Loslassen über
// dem eigenen Ast legt es deshalb frei ab, statt es abzuweisen (so schiebt
// man einen Knoten ein Stück in Wuchsrichtung).
test('Auf eine eigene Unteraufgabe: kein Umhängen, die Hierarchie bleibt', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Konzept'), node(page, 'Skizze'), { drop: false });
  await expect(page.locator('.wbs-drop-ok, .wbs-drop-no')).toHaveCount(0);
  await expect(page.locator('.wbs-drag-tip')).toHaveText('Frei ablegen');
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(parentOf(page, 'Skizze')).toHaveAttribute('data-from', `i${project.ids.Entwurf}`);
});

test('Loslassen im Leeren ändert die Hierarchie nicht', async ({ page }) => {
  await open(page);
  const from = await center(node(page, 'Betrieb'));
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(stage.x + 200, stage.y + 60, { steps: 6 });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('.wbs-ghost')).toHaveCount(0);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
});

test('Auf den Projektknoten: wird oberstes Ticket', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Skizze'), page.locator('g.wbs-root'));
  await expect(parentOf(page, 'Skizze')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(node(page, 'Skizze')).toHaveClass(/wbs-changed/);
});

test('In ein Unterprojekt: Rückfrage nennt Projekt und Anzahl; Abbrechen lässt alles', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Konzept'), node(page, 'Lager'), { drop: false });
  await expect(page.locator('.wbs-drag-tip')).toHaveText('Wird oberstes Ticket in „Lager“ – wechselt ins Projekt „Lager“');
  await page.mouse.up();
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('h3')).toHaveText('Projekt wechseln?');
  await expect(dialog).toContainText('„Konzept“ und 3 Unteraufgaben wechseln aus dem Projekt „Haupt“ in das Projekt „Lager“.');
  await expect(dialog).toContainText('Gebuchte Zeiten wandern ins neue Projekt.');
  await page.screenshot({ path: 'test-results/projektwechsel.png' });
  await dialog.locator('button[name="cancel"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', `p${project.id}`);
});

test('In ein Unterprojekt: „Verschieben“ hängt um, Unteraufgaben wechseln mit', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Konzept'), node(page, 'Regal'));
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toContainText('in das Projekt „Lager“');
  await dialog.locator('button[name="confirm"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', key('Regal'));
  await expect(page.locator('g.wbs-changed')).toHaveCount(4); // Konzept, Entwurf, Skizze, Abnahme
  // Esc im Dialog bricht ebenfalls ab
  await drag(page, node(page, 'Betrieb'), node(page, 'Lager'));
  await expect(dialog).toContainText('„Betrieb“ wechselt aus dem Projekt „Haupt“ in das Projekt „Lager“.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-changed/);
});

test('Neues Ticket wechselt das Projekt ohne Rückfrage', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Frisch');
  await page.keyboard.press('Enter');
  await drag(page, node(page, 'Frisch'), node(page, 'Lager'));
  await expect(page.locator('dialog.wbs-dialog')).toHaveCount(0);
  await expect(page.locator('path.wbs-link[data-to^="n"]')).toHaveAttribute('data-from', `p${sub.id}`);
});

test('Esc bricht das Ziehen ab', async ({ page }) => {
  await open(page);
  await node(page, 'Einkauf').click();
  await drag(page, node(page, 'Betrieb'), node(page, 'Konzept'), { drop: false });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.wbs-ghost')).toHaveCount(0);
  await expect(page.locator('.wbs-drop-ok')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-selected/); // die Auswahl bleibt, wie sie war
});

test('Strg+Z macht das Umhängen rückgängig', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Betrieb'), node(page, 'Abnahme'));
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Abnahme'));
  await page.keyboard.press('Control+z');
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Eingeklapptes Ziel klappt nach dem Ablegen aus', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await drag(page, node(page, 'Betrieb'), node(page, 'Konzept'));
  await expect(node(page, 'Entwurf')).toHaveCount(1);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
});

test('Projektknoten lassen sich nicht umhängen', async ({ page }) => {
  await open(page);
  await drag(page, node(page, 'Lager'), node(page, 'Konzept'), { drop: false });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(page.locator(`path.wbs-link[data-to="p${sub.id}"]`)).toHaveAttribute('data-from', `p${project.id}`);
});

test('Wer Tickets nicht bearbeiten darf, kann nicht umhängen; das Ziel nennt den Grund', async ({ page }) => {
  await open(page, 'carol');
  await drag(page, node(page, 'Betrieb'), node(page, 'Konzept'), { drop: false });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-drop-no/);
  await expect(page.locator('.wbs-drag-tip')).toHaveText('Du darfst dieses Ticket nicht bearbeiten.');
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
});

test('Kleines Wackeln beim Klicken zählt nicht als Ziehen', async ({ page }) => {
  await open(page);
  const at = await center(node(page, 'Betrieb'));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 2, at.y + 2);
  await expect(page.locator('.wbs-ghost')).toHaveCount(0);
  await page.mouse.up();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
});

test('Am Rand der Fläche wandert der Ausschnitt mit', async ({ page }) => {
  await open(page);
  const root = page.locator('g.wbs-root');
  const before = await root.boundingBox();
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  const from = await center(node(page, 'Betrieb'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(stage.x + 6, stage.y + stage.height / 2, { steps: 6 });
  await expect.poll(async () => (await root.boundingBox()).x - before.x).toBeGreaterThan(60);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});
