// Übersichtsfenster (Etappe 5): die Karte in klein, mit dem Rahmen des Ausschnitts.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let project;
let errors;

// Rechts von der Mitte steht Konzept (drei Blätter), links Betrieb und Lager.
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }, { subject: 'Reinzeichnung' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb', children: [{ subject: 'Wartung' }] },
  { subject: 'Lager' },
];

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
const mini = (page) => page.locator('.wbs-app .wbs-minimap');
const frame = (page) => mini(page).locator('.wbs-minimap-view');
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const svg = (page) => page.locator('svg.wbs-svg');
const zoomIn = async (page, times) => {
  for (let i = 0; i < times; i += 1) await button(page, 'zoom-in').click();
};
// Zahl der bemalten Bildpunkte der Miniatur.
const painted = (page) => mini(page).locator('canvas').evaluate((canvas) => {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count += 1;
  return count;
});

test('Das Übersichtsfenster zeigt die Karte in klein; der Rahmen des Ausschnitts folgt Zoom und Verschieben', async ({ page }) => {
  await open(page);
  await expect(mini(page)).toBeVisible();
  await expect(mini(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(button(page, 'minimap')).toHaveAttribute('aria-pressed', 'true');
  expect(await painted(page)).toBeGreaterThan(40);

  // Steht unten rechts in der Fläche.
  const area = await svg(page).boundingBox();
  const box = await mini(page).boundingBox();
  expect(area.x + area.width - (box.x + box.width)).toBeLessThan(16);
  expect(area.y + area.height - (box.y + box.height)).toBeLessThan(16);

  // Eingepasst ist die ganze Karte im Bild: Der Rahmen umfasst die Miniatur.
  const whole = await frame(page).boundingBox();
  expect(whole.width).toBeGreaterThan(170);
  await zoomIn(page, 3);
  const zoomed = await frame(page).boundingBox();
  expect(zoomed.width).toBeLessThan(whole.width - 30);
  expect(zoomed.height).toBeLessThan(whole.height - 10);

  // Die Karte nach links schieben: Der Rahmen wandert nach rechts.
  await page.mouse.move(area.x + area.width / 2, area.y + area.height - 60);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2 - 200, area.y + area.height - 60, { steps: 5 });
  await page.mouse.up();
  const moved = await frame(page).boundingBox();
  expect(moved.x).toBeGreaterThan(zoomed.x + 5);
});

test('Klick in das Fenster holt die Stelle in die Mitte, Ziehen verschiebt den Ausschnitt – die Auswahl bleibt', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await zoomIn(page, 5);
  await expect(node(page, 'Wartung')).not.toBeInViewport();
  const box = await mini(page).boundingBox();

  // Linker Rand der Miniatur: dort steht Wartung.
  await page.mouse.click(box.x + 10, box.y + box.height / 2);
  await expect(node(page, 'Wartung')).toBeInViewport();
  await expect(node(page, 'Skizze')).not.toBeInViewport();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/); // der Klick wählt nichts ab

  // Von links nach rechts ziehen: Der Ausschnitt folgt bis zum rechten Rand.
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width - 14, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(node(page, 'Wartung')).not.toBeInViewport();
  const area = await svg(page).boundingBox();
  const right = await Promise.all(['Skizze', 'Reinzeichnung', 'Abnahme'].map((subject) => node(page, subject).boundingBox()));
  // Mindestens eines der Blätter rechts liegt jetzt waagerecht in der Fläche.
  expect(right.some((item) => item.x >= area.x && item.x + item.width <= area.x + area.width)).toBe(true);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);
  // Danach gelten die Tasten der Karte, auch wenn der Fokus vorher auf einer Schaltfläche lag.
  await page.keyboard.press('0');
  await expect(node(page, 'Wartung')).toBeInViewport();
  await expect(node(page, 'Skizze')).toBeInViewport();
});

test('Schaltfläche und Taste M blenden das Fenster aus und ein; das bleibt nach dem Neuladen', async ({ page }) => {
  await open(page);
  await button(page, 'minimap').click();
  await expect(mini(page)).toBeHidden();
  await expect(button(page, 'minimap')).toHaveAttribute('aria-pressed', 'false');
  // Das Merken läuft sofort; nach dem Neuladen bleibt es ausgeblendet.
  await page.reload();
  await expect(page.locator('g.wbs-node').first()).toBeVisible();
  await expect(mini(page)).toBeHidden();
  await expect(button(page, 'minimap')).toHaveAttribute('aria-pressed', 'false');

  await node(page, 'Lager').click();
  await page.keyboard.press('m');
  await expect(mini(page)).toBeVisible();
  await expect(button(page, 'minimap')).toHaveAttribute('aria-pressed', 'true');
  expect(await painted(page)).toBeGreaterThan(40);
  await page.keyboard.press('m');
  await expect(mini(page)).toBeHidden();
});

test('Im Fokus auf einen Ast zeigt das Fenster nur diesen Ast', async ({ page }) => {
  await open(page);
  await zoomIn(page, 5);
  const before = await frame(page).boundingBox();
  await node(page, 'Konzept').dblclick();
  await expect(page.locator('g.wbs-node')).toHaveCount(5);
  // Der Ast ist eingepasst: Der Rahmen umfasst wieder die ganze Miniatur.
  await expect.poll(async () => (await frame(page).boundingBox()).width).toBeGreaterThan(170);
  expect(before.width).toBeLessThan(120);
  expect(await painted(page)).toBeGreaterThan(40);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Ein angesprungener Knoten kommt nicht unter dem Übersichtsfenster zu liegen', async ({ page }) => {
  await open(page);
  await expect(mini(page)).toBeVisible();
  // Um einen Punkt oben links vergrößern: „Abnahme“ (rechts unter der Mitte) wandert unten rechts aus dem Bild.
  const area = await svg(page).boundingBox();
  await page.mouse.move(area.x + area.width * 0.4, area.y + 3);
  await page.mouse.wheel(0, -520);
  await expect(node(page, 'Abnahme')).not.toBeInViewport();
  const before = await node(page, 'Abnahme').locator('rect.wbs-card').boundingBox();
  expect(before.x + before.width).toBeGreaterThan(area.x + area.width);
  expect(before.y + before.height).toBeGreaterThan(area.y + area.height);

  const find = page.locator('.wbs-toolbar input[name="find"]');
  await find.fill('Abnahme');
  await find.press('ArrowDown');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Abnahme')).toBeInViewport({ ratio: 1 });
  const card = await node(page, 'Abnahme').locator('rect.wbs-card').boundingBox();
  const over = await mini(page).boundingBox();
  const overlaps = card.x < over.x + over.width && card.x + card.width > over.x && card.y < over.y + over.height && card.y + card.height > over.y;
  expect(overlaps, `Knoten ${JSON.stringify(card)} unter dem Fenster ${JSON.stringify(over)}`).toBe(false);
});
