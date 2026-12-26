import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, nodeCount, createProject, deleteProject, issuesOf } from './helpers.js';

let errors;
let project;

// Ein Hauptast mit zwei Unteraufgaben; eine davon hat selbst eine.
const TREE = [
  { subject: 'Planung', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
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
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const map = (page) => page.locator('svg.wbs-svg');
const selected = (page) => page.locator('g.wbs-node.wbs-selected');
const zoomOf = async (page) => Number((await page.locator('.wbs-zoom-value').textContent()).replace(/[^\d]/g, ''));
// Die Pfeiltaste, die vom Elternknoten weg nach außen führt (der Ast kann links oder rechts liegen).
async function outward(page, parent, child) {
  const from = await node(page, parent).boundingBox();
  const to = await node(page, child).boundingBox();
  return to.x > from.x ? 'ArrowRight' : 'ArrowLeft';
}
const inward = (key) => (key === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight');

test('Die Karte lässt sich allein mit der Tastatur bedienen: wählen, klappen, anlegen, umbenennen, löschen, speichern', async ({ page, request }) => {
  await open(page);
  const out = await outward(page, 'Haupt', 'Planung');
  await map(page).focus();
  await page.keyboard.press(out); // ohne Auswahl: die Wurzel
  await expect(selected(page)).toHaveClass(/wbs-root/);
  await page.keyboard.press(out);
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Planung');
  await page.keyboard.press(out); // nach außen: die Unteraufgabe, die am nächsten liegt
  await expect(selected(page).locator('.wbs-subject')).toHaveText(/^(Entwurf|Abnahme)$/);
  await page.keyboard.press('ArrowUp');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Entwurf');
  await page.keyboard.press('ArrowDown');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Abnahme');
  await page.keyboard.press('ArrowDown'); // darunter ist nichts: Die Auswahl bleibt
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Abnahme');
  await page.keyboard.press(inward(out));
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Planung');

  // Klappen mit der Leertaste
  await page.keyboard.press('Space');
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await page.keyboard.press(out); // zugeklappt: nach außen geht es nicht
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Planung');
  await page.keyboard.press('Space');
  await expect(node(page, 'Entwurf')).toBeVisible();

  // Anlegen, umbenennen, löschen
  await page.keyboard.press('Tab');
  await page.keyboard.type('Prüfung');
  await page.keyboard.press('Enter');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Prüfung');
  await page.keyboard.press('F2');
  await page.keyboard.type('Prüfung neu');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Prüfung neu')).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Abnahme');
  await page.keyboard.press('Delete');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-removed/);

  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('.wbs-notice')).toContainText('2 Änderungen gespeichert.');
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject).sort();
  expect(subjects).toEqual(['Entwurf', 'Planung', 'Prüfung neu', 'Skizze']);
});

test('Beim Navigieren bleibt der gewählte Knoten im Bild', async ({ page }) => {
  await open(page);
  const out = await outward(page, 'Haupt', 'Planung');
  await map(page).focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press('+'); // stark vergrößert: Die Äste liegen außerhalb
  for (const key of [out, out, out, out]) await page.keyboard.press(key); // Wurzel → Planung → Entwurf/Abnahme → Skizze oder bleibt
  const area = await map(page).boundingBox();
  const box = await selected(page).locator('rect.wbs-card').boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(area.x);
  expect(box.y).toBeGreaterThanOrEqual(area.y);
  expect(box.x + Math.min(box.width, area.width)).toBeLessThanOrEqual(area.x + area.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height + 1);
});

test('Plus, Minus und Null: vergrößern, verkleinern, einpassen', async ({ page }) => {
  await open(page);
  await map(page).focus();
  const start = await zoomOf(page);
  await page.keyboard.press('+');
  expect(await zoomOf(page)).toBeGreaterThan(start);
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  expect(await zoomOf(page)).toBeLessThan(start);
  await page.keyboard.press('0');
  expect(await zoomOf(page)).toBe(start);
});

test('Umschalt+Pfeil erweitert die Auswahl, Strg+A wählt alle gezeigten Tickets', async ({ page }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(selected(page)).toHaveCount(2);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('ArrowUp'); // ohne Umschalt wieder nur einer
  await expect(selected(page)).toHaveCount(1);

  await page.keyboard.press('ControlOrMeta+a');
  await expect(selected(page)).toHaveCount(4); // alle Tickets, nicht das Projekt
  await expect(page.locator('g.wbs-root')).not.toHaveClass(/wbs-selected/);
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
});

test('Fragezeichen öffnet die Hilfe, Esc schließt sie und gibt den Fokus an die Karte zurück', async ({ page }) => {
  await open(page);
  await map(page).focus();
  await page.keyboard.press('?');
  const help = page.locator('dialog.wbs-help');
  await expect(help).toBeVisible();
  await expect(help).toContainText('Tastatur');
  await expect(help).toContainText('F2');
  await expect(help).toContainText('Maus');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.classList.contains('wbs-svg'))).toBe(true);

  // Tasten im Dialog gehören dem Dialog: Tab legt dahinter kein Ticket an.
  await node(page, 'Abnahme').click();
  await button(page, 'help').click();
  await expect(help).toBeVisible();
  const before = await nodeCount(page);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Delete');
  expect(await nodeCount(page)).toBe(before);
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-removed/);
  await help.locator('button[name="close"]').click();
  await expect(help).toHaveCount(0);
});

test('Enter auf „Verwerfen“ in der Änderungsliste verwirft – und legt kein Ticket an', async ({ page }) => {
  await open(page);
  await node(page, 'Abnahme').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Abnahme neu');
  await page.keyboard.press('Enter');
  await button(page, 'changes').click();
  const before = await nodeCount(page);
  await page.locator('.wbs-pending button[name="discard"]').focus();
  await page.keyboard.press('Enter');
  await expect(node(page, 'Abnahme')).toBeVisible();
  await expect(page.locator('.wbs-editor')).toHaveCount(0);
  expect(await nodeCount(page)).toBe(before);
  await expect(button(page, 'save')).toBeDisabled();
});

test('Die Einträge der Änderungsliste sind mit Tab erreichbar und mit Enter bedienbar', async ({ page }) => {
  await open(page);
  await node(page, 'Skizze').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Skizze neu');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape'); // nichts gewählt
  await expect(selected(page)).toHaveCount(0);
  await button(page, 'changes').click();
  const line = page.locator('.wbs-pending .wbs-change-line').first();
  await line.focus();
  expect(await line.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Skizze neu');
});

test('Der Fokus in der Änderungsliste bleibt, wenn im Hintergrund die Auskunft zu einem Ticket eintrifft', async ({ page }) => {
  // Die Auskunft kommt erst, wenn die Liste schon offen ist und der Fokus in ihr steht.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/atto_wbs/details*', async (route) => {
    await held;
    await route.continue();
  });
  await open(page);
  await node(page, 'Skizze').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Skizze neu');
  await page.keyboard.press('Enter');
  await button(page, 'changes').click();
  const line = page.locator('.wbs-pending .wbs-change-line').first();
  await line.focus();
  const answered = page.waitForResponse((response) => response.url().includes('atto_wbs/details'));
  release();
  await answered;
  await expect(page.locator('aside.wbs-sidebar [name="status_id"]')).toBeVisible(); // die Auskunft ist verarbeitet
  expect(await page.evaluate(() => document.activeElement?.className)).toContain('wbs-change-line');
  await page.keyboard.press('Enter');
  await expect(selected(page).locator('.wbs-subject')).toHaveText('Skizze neu');
});

test('Die Karte nennt Hilfstechnik den gewählten Knoten: Baum, Ebene, gewählt, auf- oder zugeklappt', async ({ page }) => {
  await open(page);
  await expect(map(page)).toHaveAttribute('role', 'tree');
  await node(page, 'Planung').click();
  const planung = node(page, 'Planung');
  await expect(planung).toHaveAttribute('role', 'treeitem');
  await expect(planung).toHaveAttribute('aria-selected', 'true');
  await expect(planung).toHaveAttribute('aria-level', '2');
  await expect(planung).toHaveAttribute('aria-expanded', 'true');
  await expect(node(page, 'Entwurf')).toHaveAttribute('aria-level', '3');
  await expect(node(page, 'Entwurf')).toHaveAttribute('aria-selected', 'false');
  await expect(node(page, 'Abnahme')).not.toHaveAttribute('aria-expanded', /.*/); // ein Blatt klappt nicht
  const id = await planung.getAttribute('id');
  expect(id).toBeTruthy();
  await expect(map(page)).toHaveAttribute('aria-activedescendant', id);
  await page.keyboard.press('Space');
  await expect(planung).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await expect(map(page)).not.toHaveAttribute('aria-activedescendant', /.+/);
});

test('Zwei Finger spreizen vergrößert die Karte', async ({ page }) => {
  await open(page);
  const start = await zoomOf(page);
  await map(page).evaluate((svg) => {
    const rect = svg.getBoundingClientRect();
    const x = rect.left + rect.width - 220;
    const y = rect.top + rect.height - 160;
    const fire = (type, id, clientX, clientY) => svg.dispatchEvent(new PointerEvent(type, {
      pointerId: id, pointerType: 'touch', isPrimary: id === 31, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX, clientY, bubbles: true, cancelable: true,
    }));
    fire('pointerdown', 31, x - 30, y);
    fire('pointerdown', 32, x + 30, y);
    for (let step = 1; step <= 6; step++) fire('pointermove', 32, x + 30 + step * 15, y);
    fire('pointerup', 32, x + 120, y);
    fire('pointerup', 31, x - 30, y);
  });
  expect(await zoomOf(page)).toBeGreaterThan(start * 1.5);
  // Danach verschiebt ein Finger wieder nur den Ausschnitt.
  const before = await zoomOf(page);
  await map(page).evaluate((svg) => {
    const rect = svg.getBoundingClientRect();
    const fire = (type, x, y) => svg.dispatchEvent(new PointerEvent(type, { pointerId: 41, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    fire('pointerdown', rect.left + rect.width - 200, rect.top + rect.height - 100);
    fire('pointermove', rect.left + rect.width - 150, rect.top + rect.height - 80);
    fire('pointerup', rect.left + rect.width - 150, rect.top + rect.height - 80);
  });
  expect(await zoomOf(page)).toBe(before);
});

test('Beim Verlassen warnt die Karte auch, wenn in einer offenen Betreff-Eingabe Text steht', async ({ page }) => {
  await open(page);
  const warns = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(await warns()).toBe(false);
  await node(page, 'Abnahme').click();
  await page.keyboard.press('Tab'); // neue Unteraufgabe, Eingabe offen
  await expect(page.locator('.wbs-editor')).toBeVisible();
  expect(await warns()).toBe(false); // noch nichts getippt
  await page.keyboard.type('Halb getippt');
  expect(await warns()).toBe(true);
  await page.keyboard.press('Escape');
  expect(await warns()).toBe(false);
});
