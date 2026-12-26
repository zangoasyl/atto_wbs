// Bearbeiten in der Karte: auswählen, anlegen, umbenennen, löschen, rückgängig.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, nodeCount, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { issues: TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const editor = (page) => page.locator('.wbs-app input.wbs-editor');
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);

test('Klick wählt einen Knoten aus, Klick ins Leere hebt die Auswahl auf', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);
  await node(page, 'Betrieb').click();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await expect(page.locator('g.wbs-selected')).toHaveCount(1);
  await page.locator('svg.wbs-svg').click({ position: { x: 8, y: 8 } });
  await expect(page.locator('g.wbs-selected')).toHaveCount(0);
});

test('Verschieben der Karte hebt die Auswahl nicht auf', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  const box = await page.locator('svg.wbs-svg').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 90, { steps: 5 });
  await page.mouse.up();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);
});

test('Tab legt eine Unteraufgabe an und öffnet die Eingabe für den Betreff', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Überwachung');
  await page.keyboard.press('Enter');
  await expect(editor(page)).toHaveCount(0);
  const created = node(page, 'Überwachung');
  await expect(created).toHaveClass(/wbs-new/);
  await expect(created).toHaveClass(/wbs-selected/);
  await expect(created.locator('text.wbs-id')).toHaveText('+');
  expect(await nodeCount(page)).toBe(7);
  await page.screenshot({ path: 'test-results/bearbeiten-neu.png' });
});

test('Enter legt ein Geschwister an; die Tastatur bleibt in der Karte', async ({ page }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Prüfung');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Prüfung')).toHaveClass(/wbs-new/);
  // gleich weiter: noch ein Geschwister und darunter ein Kind
  await page.keyboard.press('Enter');
  await page.keyboard.type('Freigabe');
  await page.keyboard.press('Tab');
  await expect(node(page, 'Freigabe')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Unterschrift');
  await page.keyboard.press('Enter');
  await expect(page.locator('g.wbs-new')).toHaveCount(3);
});

test('F2 benennt um und markiert das Ticket als geändert', async ({ page }) => {
  await open(page);
  await node(page, 'Abnahme').click();
  await page.keyboard.press('F2');
  await expect(editor(page)).toHaveValue('Abnahme');
  await page.keyboard.type('Abnahme durch den Kunden');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Abnahme durch den Kunden')).toHaveClass(/wbs-changed/);
  await expect(node(page, 'Abnahme')).toHaveCount(0);
});

test('Klick auf den Betreff eines gewählten Tickets benennt um', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.waitForTimeout(500); // kein Doppelklick
  await node(page, 'Betrieb').locator('text.wbs-subject').click();
  await expect(editor(page)).toHaveValue('Betrieb');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-changed/);
});

test('Esc verwirft die Eingabe; ein neues Ticket ohne Betreff verschwindet', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Doch nicht');
  await page.keyboard.press('Escape');
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); // leerer Betreff
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  expect(await nodeCount(page)).toBe(6);
  await expect(button(page, 'undo')).toBeDisabled();
});

test('Entf markiert ein Ticket samt Unteraufgaben zum Löschen', async ({ page }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-removed/);
  await expect(node(page, 'Skizze')).toHaveClass(/wbs-removed/);
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-removed/);
  await expect(button(page, 'remove')).toHaveText('Wiederherstellen');
  await page.screenshot({ path: 'test-results/bearbeiten-geloescht.png' });
  await button(page, 'remove').click();
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
});

test('Entf entfernt ein neues Ticket sofort', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Kurzlebig');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Kurzlebig')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(node(page, 'Kurzlebig')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
});

test('Strg+Z nimmt Schritt für Schritt zurück, Strg+Y stellt wieder her', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await node(page, 'Abnahme').click();
  await page.keyboard.press('Delete');
  await expect(page.locator('g.wbs-changed')).toHaveCount(1);
  await expect(page.locator('g.wbs-removed')).toHaveCount(1);

  await page.keyboard.press('Control+z');
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  await expect(page.locator('g.wbs-changed')).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveCount(1);
  await expect(button(page, 'undo')).toBeDisabled();

  await page.keyboard.press('Control+y');
  await expect(node(page, 'Betrieb neu')).toHaveClass(/wbs-changed/);
  await page.keyboard.press('Control+Shift+z');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-removed/);
  await expect(button(page, 'redo')).toBeDisabled();
});

test('Werkzeugleiste: Schaltflächen legen an, benennen um und löschen', async ({ page }) => {
  await open(page);
  await expect(button(page, 'add-sibling')).toBeDisabled();
  await expect(button(page, 'rename')).toBeDisabled();
  await expect(button(page, 'remove')).toBeDisabled();
  await expect(button(page, 'rename')).toHaveAttribute('title', 'Wähle zuerst ein Ticket aus.');

  await node(page, 'Betrieb').click();
  await button(page, 'add-child').click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Sicherung');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Sicherung')).toHaveClass(/wbs-new/);

  await button(page, 'add-sibling').click();
  await page.keyboard.type('Wiederanlauf');
  await page.keyboard.press('Enter');
  await button(page, 'rename').click();
  await expect(editor(page)).toHaveValue('Wiederanlauf');
  await page.keyboard.type('Notfallplan');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Notfallplan')).toHaveClass(/wbs-new/);
  await button(page, 'remove').click();
  await expect(node(page, 'Notfallplan')).toHaveCount(0);
  await button(page, 'undo').click();
  await expect(node(page, 'Notfallplan')).toHaveCount(1);
});

test('Projektknoten: Unteraufgabe ja, Umbenennen und Löschen nein – mit Grund im Tooltip', async ({ page }) => {
  await open(page);
  await page.locator('g.wbs-root').click();
  await expect(button(page, 'add-child')).toBeEnabled();
  await expect(button(page, 'rename')).toBeDisabled();
  await expect(button(page, 'rename')).toHaveAttribute('title', 'Projekte lassen sich in der Karte nicht bearbeiten.');
  await expect(button(page, 'remove')).toBeDisabled();
  await page.keyboard.press('F2');
  await expect(editor(page)).toHaveCount(0);
});

test('Ohne Auswahl legt „Unteraufgabe“ ein Ticket direkt im Projekt an', async ({ page }) => {
  await open(page);
  await button(page, 'add-child').click();
  await page.keyboard.type('Ganz oben');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Ganz oben')).toHaveClass(/wbs-new/);
});

test('Reporter: darf anlegen, aber nicht umbenennen, löschen oder Unteraufgaben bilden', async ({ page }) => {
  await open(page, 'carol');
  await node(page, 'Betrieb').click();
  await expect(button(page, 'add-child')).toBeDisabled();
  await expect(button(page, 'add-child')).toHaveAttribute('title', 'Du darfst in diesem Projekt keine Unteraufgaben verwalten.');
  await expect(button(page, 'rename')).toBeDisabled();
  await expect(button(page, 'remove')).toBeDisabled();
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  await page.keyboard.press('Tab'); // zuletzt: ohne Wirkung trägt Tab den Fokus weiter
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);

  await page.locator('g.wbs-root').click();
  await button(page, 'add-child').click();
  await page.keyboard.type('Meldung von Carol');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Meldung von Carol')).toHaveClass(/wbs-new/);
});

test('Wer nur lesen darf, sieht keine Bearbeiten-Schaltflächen und kann nichts ändern', async ({ page }) => {
  await open(page, 'dave');
  await expect(button(page, 'fit')).toBeVisible();
  await expect(button(page, 'add-child')).toBeHidden();
  await expect(button(page, 'undo')).toBeHidden();
  await node(page, 'Betrieb').click();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/); // Auswählen geht
  await page.keyboard.press('Enter');
  await page.keyboard.press('F2');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Tab'); // zuletzt: ohne Wirkung trägt Tab den Fokus weiter
  await expect(editor(page)).toHaveCount(0);
  expect(await nodeCount(page)).toBe(6);
  await expect(page.locator('g.wbs-removed, g.wbs-new, g.wbs-changed')).toHaveCount(0);
});

test('Tippen in Redmines Suchfeld löst keine Kürzel der Karte aus', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.locator('#q').click();
  await page.keyboard.type('abc');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('F2');
  await expect(page.locator('#q')).toHaveValue('ab');
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
});

test('Betreff mit Markup bleibt Text', async ({ page }) => {
  await open(page);
  const text = '<script>window.gehackt = 1</script><b>fett</b>';
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  const created = page.locator('g.wbs-new');
  await expect(created).toBeVisible();
  expect(await created.getAttribute('aria-label')).toContain(text); // der volle Betreff, für Hilfstechnik
  await expect(created.locator('script, b')).toHaveCount(0);
  expect(await page.evaluate(() => window.gehackt)).toBeUndefined();
});

test('Die Eingabe steht über dem Knoten und holt ihn ins Bild', async ({ page }) => {
  await open(page);
  // Karte weit nach rechts schieben, sodass „Betrieb“ außerhalb liegt
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  await node(page, 'Betrieb').click();
  await page.mouse.move(stage.x + 10, stage.y + 10);
  await page.mouse.down();
  await page.mouse.move(stage.x + 1400, stage.y + 10, { steps: 4 });
  await page.mouse.up();
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('F2');
  const input = await editor(page).boundingBox();
  expect(input.x).toBeGreaterThanOrEqual(stage.x);
  expect(input.x + input.width).toBeLessThanOrEqual(stage.x + stage.width);
  const card = await node(page, 'Betrieb').locator('rect.wbs-card').boundingBox();
  expect(Math.abs(input.y + input.height / 2 - (card.y + card.height / 2))).toBeLessThan(3);
  await page.keyboard.press('Escape');
});
