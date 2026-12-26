// Umhängen ohne Maus (Etappe 8): Ausschneiden und Einfügen per Tastatur und Kontextmenü.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, setRole } from './helpers.js';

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
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const cut = (page) => page.locator('g.wbs-node.wbs-cut');
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const item = (page, name) => menu(page).locator(`[data-name="${name}"]`);

test('Strg+X und Strg+V hängen ein Ticket ohne Maus um – dieselbe Änderung wie beim Ziehen', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-cut/);
  await expect(cut(page)).toHaveCount(1);
  await expect(notice(page)).toContainText(/„#\d+ Betrieb“ ist zum Umhängen vorgemerkt/);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0); // noch ist nichts geändert

  // Mit den Pfeiltasten zum Ziel (über die Mitte auf die andere Seite) und einfügen.
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'Haupt')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('Control+v');
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-changed/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await expect(cut(page)).toHaveCount(0);
  await expect(notice(page)).not.toContainText('vorgemerkt');
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toHaveText('Speichern (1)');

  await page.keyboard.press('Control+s');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toBeDisabled();
  const saved = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Betrieb');
  expect(saved.parent?.id).toBe(project.ids.Konzept);
});

test('Unzulässiges Ziel nennt den Grund und ändert nichts; Esc hebt das Vormerken auf', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Control+x');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-cut/);

  // In den eigenen Ast geht es nicht.
  await node(page, 'Skizze').click();
  await page.keyboard.press('Control+v');
  await expect(notice(page)).toContainText('Ein Ticket kann nicht unter einer eigenen Unteraufgabe hängen.');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-cut/); // bleibt vorgemerkt: ein anderes Ziel wählen

  // Einfügen ohne Ziel: ein Hinweis, mehr nicht.
  await page.locator('svg.wbs-svg').click({ position: { x: 6, y: 6 } });
  await page.keyboard.press('Control+v');
  await expect(notice(page)).toContainText('Wähle das Ticket oder Projekt, unter das eingefügt werden soll.');

  // Esc hebt zuerst das Vormerken auf; die Auswahl bleibt bis zum nächsten Esc.
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Escape');
  await expect(cut(page)).toHaveCount(0);
  await expect(notice(page)).not.toContainText('vorgemerkt');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await page.keyboard.press('Control+v'); // nichts vorgemerkt: nichts geschieht
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toBeDisabled();
});

test('Über das Kontextmenü: mehrere Tickets ausschneiden und gemeinsam einfügen', async ({ page }) => {
  await open(page);
  // Ohne Vorgemerktes ist „Hier einfügen“ gesperrt.
  await node(page, 'Konzept').click({ button: 'right' });
  await expect(item(page, 'paste')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'cut')).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  await node(page, 'Betrieb').click();
  await node(page, 'Einkauf').click({ modifiers: ['Control'] });
  await node(page, 'Einkauf').click({ button: 'right' });
  await item(page, 'cut').click();
  await expect(cut(page)).toHaveCount(2);
  await expect(notice(page)).toContainText('2 Tickets sind zum Umhängen vorgemerkt');

  await node(page, 'Abnahme').click({ button: 'right' });
  await item(page, 'paste').click();
  for (const subject of ['Betrieb', 'Einkauf']) {
    await expect(parentOf(page, subject)).toHaveAttribute('data-from', key('Abnahme'));
    await expect(node(page, subject)).toHaveClass(/wbs-changed/);
  }
  await expect(cut(page)).toHaveCount(0);
  // Ein Schritt im Verlauf: einmal Rückgängig nimmt beide zurück.
  await page.keyboard.press('Control+z');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Einfügen in ein Unterprojekt fragt wie beim Ziehen nach dem Projektwechsel', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await node(page, 'Lager').click();
  await page.keyboard.press('Control+v');
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toContainText('„Betrieb“ wechselt aus dem Projekt „Haupt“ in das Projekt „Lager“.');
  await dialog.locator('button[name="cancel"]').click();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-cut/); // abgebrochen: bleibt vorgemerkt

  await page.keyboard.press('Control+v');
  await dialog.locator('button[name="confirm"]').click();
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${sub.id}`);
  await expect(cut(page)).toHaveCount(0);
});

test('Wer nicht umhängen darf, kann nicht ausschneiden – mit Grund', async ({ page }) => {
  await open(page, 'carol');
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await expect(cut(page)).toHaveCount(0);
  await expect(notice(page)).toContainText('Du darfst dieses Ticket nicht bearbeiten.');
  await node(page, 'Betrieb').click({ button: 'right' });
  await expect(item(page, 'cut')).toHaveAttribute('aria-disabled', 'true');
});

test('Einfügen auf ein Ziel ohne Recht wird mit Grund abgelehnt – am Ticket wie am Projektknoten, per Taste wie im Menü', async ({ page, request }) => {
  // bob darf im Hauptprojekt bearbeiten, im Unterprojekt „Lager“ aber nur lesen.
  await setRole(request, sub.id, 'bob', 'Leser');
  await open(page, 'bob');
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-cut/);

  for (const target of ['Regal', 'Lager']) {
    await node(page, target).click();
    await page.keyboard.press('Control+v');
    await expect(notice(page), `Einfügen auf „${target}“`).toContainText('Du darfst im Zielprojekt keine Tickets anlegen.');
    await expect(page.locator('g.wbs-changed')).toHaveCount(0);
    await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
    await expect(node(page, 'Betrieb')).toHaveClass(/wbs-cut/); // das Vorgemerkte bleibt für ein anderes Ziel
    await node(page, target).click({ button: 'right' });
    await expect(item(page, 'paste')).toHaveAttribute('aria-disabled', 'true');
    await expect(item(page, 'paste')).toHaveAttribute('title', 'Du darfst im Zielprojekt keine Tickets anlegen.');
    await page.keyboard.press('Escape');
  }
  // Ein erlaubtes Ziel nimmt es danach an.
  await node(page, 'Konzept').click();
  await page.keyboard.press('Control+v');
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
});

test('Projektknoten lassen sich nicht ausschneiden; in der Gruppen-Sicht ruht das Umhängen', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await page.keyboard.press('Control+x');
  await expect(cut(page)).toHaveCount(0);
  await expect(notice(page)).toContainText('Projekte lassen sich in der Karte nicht bearbeiten.');

  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await expect(cut(page)).toHaveCount(1);
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('status_id');
  await expect(cut(page)).toHaveCount(0); // die Sicht wechselt: das Vormerken endet
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Control+x');
  await expect(cut(page)).toHaveCount(0);
  await expect(notice(page)).toContainText('In der Ansicht nach Gruppen lassen sich Hierarchie und Anordnung nicht ändern.');
});

test('Die Hilfe nennt Ausschneiden und Einfügen', async ({ page }) => {
  await open(page);
  await page.locator('.wbs-toolbar button[name="help"]').click();
  const help = page.locator('dialog.wbs-help');
  await expect(help).toContainText('Zum Umhängen vormerken');
  await expect(help).toContainText('Vorgemerkte Tickets unter den gewählten Knoten hängen');
  await expect(help.locator('dt', { hasText: 'X' }).locator('kbd').first()).toHaveText('Strg');
});

test('Auf dem Mac nennen Hilfe, Menü und Hinweis die Taste ⌘; sie wirkt wie Strg', async ({ page }) => {
  // Chromium nennt das System in userAgentData, Safari und Firefox in platform.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: 'macOS' }) });
  });
  await open(page);
  await page.locator('.wbs-toolbar button[name="help"]').click();
  const help = page.locator('dialog.wbs-help');
  const combo = (letter) => help.locator('dt').filter({ has: page.locator('kbd', { hasText: new RegExp(`^${letter}$`) }) }).first().locator('kbd').first();
  await expect(combo('X')).toHaveText('⌘');
  await expect(combo('S')).toHaveText('⌘');
  await help.locator('button[name="close"]').click();

  await node(page, 'Betrieb').click();
  await page.keyboard.press('Meta+x');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-cut/);
  await expect(notice(page)).toContainText('drücke ⌘+V');
  await node(page, 'Konzept').click({ button: 'right' });
  await expect(item(page, 'paste')).toHaveAttribute('data-hint', '⌘+V'); // das Kürzel steht rechts im Eintrag
  await page.keyboard.press('Escape');
  await node(page, 'Konzept').click();
  await page.keyboard.press('Meta+v');
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
});
