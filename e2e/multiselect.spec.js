// Mehrfachauswahl mit der Maus: Strg/Umschalt+Klick, Rahmen, gemeinsam umhängen, einreihen, löschen.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
  { subject: 'Versand' },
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
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const selected = (page) => page.locator('g.wbs-node.wbs-selected');
const count = (page) => page.locator('.wbs-toolbar .wbs-selection-count');
const tip = (page) => page.locator('.wbs-drag-tip');
const card = (page, subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const stageBox = (page) => page.locator('svg.wbs-svg').boundingBox();
const pick = async (page, subjects) => {
  await node(page, subjects[0]).click();
  for (const subject of subjects.slice(1)) await node(page, subject).click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(subjects.length);
};
// Zieht einen Knoten an seiner Mitte zu einem Punkt des Bildschirms.
async function dragTo(page, subject, point, { drop = true } = {}) {
  const from = middle(await card(page, subject));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(point.x, point.y, { steps: 8 });
  if (drop) await page.mouse.up();
}
// Spannt mit gedrückter Umschalttaste einen Rahmen auf.
async function frame(page, from, to, { drop = true } = {}) {
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  if (drop) {
    await page.mouse.up();
    await page.keyboard.up('Shift');
  }
}

test('Strg+Klick schaltet um, Umschalt+Klick nimmt hinzu, ein einfacher Klick wählt wieder eines; die Leiste nennt die Anzahl', async ({ page }) => {
  await open(page);
  await expect(count(page)).toBeHidden();
  await node(page, 'Betrieb').click();
  await expect(count(page)).toBeHidden(); // ein einzelnes Ticket braucht keine Zahl
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Versand').click({ modifiers: ['Shift'] });
  await expect(selected(page)).toHaveCount(3);
  await expect(count(page)).toHaveText('3 gewählt');
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] }); // wieder heraus
  await expect(selected(page)).toHaveCount(2);
  await expect(node(page, 'Einkauf')).not.toHaveClass(/wbs-selected/);
  await expect(count(page)).toHaveText('2 gewählt');
  // Was nur für ein Ticket gilt, ist bei mehreren gesperrt und sagt warum.
  await expect(button(page, 'rename')).toBeDisabled();
  await expect(button(page, 'rename')).toHaveAttribute('title', 'Das geht nur mit einem einzelnen Ticket.');
  await expect(button(page, 'add-sibling')).toBeDisabled();
  await node(page, 'Versand').click();
  await expect(selected(page)).toHaveCount(1);
  await expect(count(page)).toBeHidden();
  await expect(button(page, 'rename')).toBeEnabled();
});

test('Mit Umschalt im Leeren ziehen spannt einen Rahmen auf: Er wählt die Tickets, die er berührt – nie den Projektknoten', async ({ page }) => {
  await open(page);
  const stage = await stageBox(page);
  // einmal über alles: von unten links nach oben rechts
  await frame(page, { x: stage.x + 12, y: stage.y + stage.height - 12 }, { x: stage.x + stage.width - 12, y: stage.y + 12 }, { drop: false });
  await expect(page.locator('.wbs-lasso')).toBeVisible();
  await expect(page.locator('g.wbs-node.wbs-lasso-hit')).toHaveCount(8); // schon beim Ziehen zu sehen
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.locator('.wbs-lasso')).toHaveCount(0);
  await expect(page.locator('g.wbs-node.wbs-lasso-hit')).toHaveCount(0);
  await expect(selected(page)).toHaveCount(8); // sieben im Projekt, eines im Unterprojekt
  await expect(page.locator('g.wbs-node.wbs-project.wbs-selected')).toHaveCount(0);
  await expect(count(page)).toHaveText('8 gewählt');

  // Ein Klick ins Leere hebt die Auswahl auf.
  await page.mouse.click(stage.x + 30, stage.y + stage.height - 30); // unten links: rechts liegt das Übersichtsfenster
  await expect(selected(page)).toHaveCount(0);

  // Ein kleiner Rahmen um einen Knoten wählt nur ihn; ein zweiter nimmt hinzu.
  const around = async (subject) => {
    const box = await card(page, subject);
    await frame(page, { x: box.x - 7, y: box.y - 3 }, { x: box.x + box.width + 7, y: box.y + box.height + 3 });
  };
  await around('Betrieb');
  await expect(selected(page)).toHaveCount(1);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
  await around('Versand');
  await expect(selected(page)).toHaveCount(2);
  await expect(node(page, 'Versand')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);
});

test('Esc bricht den Rahmen ab; ohne Umschalt verschiebt Ziehen im Leeren weiter den Ausschnitt', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  const stage = await stageBox(page);
  await frame(page, { x: stage.x + 12, y: stage.y + stage.height - 12 }, { x: stage.x + stage.width - 12, y: stage.y + 12 }, { drop: false });
  await expect(page.locator('.wbs-lasso')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.wbs-lasso')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(selected(page)).toHaveCount(1); // die Auswahl von vorher bleibt
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/);

  const before = await card(page, 'Betrieb');
  await page.mouse.move(stage.x + 160, stage.y + stage.height - 60); // unten links: rechts liegt das Übersichtsfenster
  await page.mouse.down();
  await page.mouse.move(stage.x + 60, stage.y + stage.height - 110, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.wbs-lasso')).toHaveCount(0);
  const after = await card(page, 'Betrieb');
  expect(Math.round(after.x - before.x)).toBe(-100);
  expect(Math.round(after.y - before.y)).toBe(-50);
});

test('Ein gewähltes Ticket ziehen hängt alle gewählten um; ein Strg+Z nimmt alles zurück', async ({ page }) => {
  await open(page);
  await pick(page, ['Betrieb', 'Einkauf', 'Versand']);
  await dragTo(page, 'Einkauf', middle(await card(page, 'Abnahme')), { drop: false });
  await expect(page.locator('.wbs-ghost .wbs-ghost-count')).toHaveText('3');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-drop-ok/);
  await expect(page.locator('g.wbs-drag-source')).toHaveCount(3);
  await expect(tip(page)).toHaveText(`3 Tickets werden Unteraufgaben von „#${project.ids.Abnahme} Abnahme“`);
  await page.mouse.up();
  for (const subject of ['Betrieb', 'Einkauf', 'Versand']) {
    await expect(parentOf(page, subject)).toHaveAttribute('data-from', key('Abnahme'));
    await expect(node(page, subject)).toHaveClass(/wbs-changed/);
    await expect(node(page, subject)).toHaveClass(/wbs-selected/); // die Auswahl bleibt
  }
  await expect(button(page, 'save')).toHaveText('Speichern (3)');
  await page.keyboard.press('ControlOrMeta+z');
  for (const subject of ['Betrieb', 'Einkauf', 'Versand']) {
    await expect(parentOf(page, subject)).toHaveAttribute('data-from', `p${project.id}`);
  }
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Ein nicht gewähltes Ticket ziehen hängt nur dieses um', async ({ page }) => {
  await open(page);
  await pick(page, ['Betrieb', 'Einkauf']);
  await dragTo(page, 'Versand', middle(await card(page, 'Abnahme')));
  await expect(parentOf(page, 'Versand')).toHaveAttribute('data-from', key('Abnahme'));
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(parentOf(page, 'Einkauf')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(selected(page)).toHaveCount(1);
  await expect(node(page, 'Versand')).toHaveClass(/wbs-selected/);
});

test('Ist das Ziel für eines der gewählten nicht erlaubt, ist es gesperrt und nennt den Grund', async ({ page }) => {
  await open(page);
  await pick(page, ['Konzept', 'Betrieb']);
  // Konzept kann nicht unter seiner eigenen Unteraufgabe hängen – also keines.
  await dragTo(page, 'Betrieb', middle(await card(page, 'Entwurf')), { drop: false });
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-drop-no/);
  await expect(tip(page)).toHaveText('Ein Ticket kann nicht unter einer eigenen Unteraufgabe hängen.');
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  // Auf eines der gewählten selbst: auch nicht.
  await dragTo(page, 'Betrieb', middle(await card(page, 'Konzept')), { drop: false });
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Sind Ober- und Unteraufgabe gewählt, zieht die Unteraufgabe einfach mit', async ({ page }) => {
  await open(page);
  await pick(page, ['Konzept', 'Skizze', 'Betrieb']);
  await dragTo(page, 'Betrieb', middle(await card(page, 'Versand')), { drop: false });
  await expect(tip(page)).toHaveText(`2 Tickets werden Unteraufgaben von „#${project.ids.Versand} Versand“`);
  await page.mouse.up();
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', key('Versand'));
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Versand'));
  await expect(parentOf(page, 'Skizze')).toHaveAttribute('data-from', key('Entwurf')); // bleibt, wo sie hing
  await expect(page.locator('g.wbs-changed')).toHaveCount(2);
});

test('Gemeinsam in ein Unterprojekt: Die Rückfrage nennt die Gesamtzahl', async ({ page }) => {
  await open(page);
  await pick(page, ['Konzept', 'Betrieb']);
  await dragTo(page, 'Betrieb', middle(await card(page, 'Regal')), { drop: false });
  await expect(tip(page)).toHaveText(`2 Tickets werden Unteraufgaben von „#${sub.ids.Regal} Regal“ – wechseln ins Projekt „Lager“`);
  await page.mouse.up();
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('h3')).toHaveText('Projekt wechseln?');
  await expect(dialog).toContainText('5 Tickets wechseln in das Projekt „Lager“.'); // Konzept mit drei Unteraufgaben und Betrieb
  await dialog.locator('button[name="cancel"]').click();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(selected(page)).toHaveCount(2);

  await dragTo(page, 'Betrieb', middle(await card(page, 'Regal')));
  await page.locator('dialog.wbs-dialog button[name="confirm"]').click();
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', key('Regal'));
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Regal'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('gespeichert');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Wechselt von mehreren gewählten nur eines das Projekt, steht die Rückfrage in der Einzahl', async ({ page }) => {
  await open(page);
  await pick(page, ['Betrieb', 'Regal']); // Regal liegt im Unterprojekt, Betrieb schon im Hauptprojekt
  await dragTo(page, 'Betrieb', middle(await card(page, 'Versand')));
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1 Ticket wechselt in das Projekt „Haupt“.');
  await dialog.locator('button[name="cancel"]').click();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('An einer Einfügestelle reihen sich alle gewählten ein, in ihrer Reihenfolge', async ({ page }) => {
  await open(page);
  await pick(page, ['Versand', 'Betrieb']); // gewählt in anderer Reihenfolge als in der Karte
  const abnahme = await card(page, 'Abnahme');
  await dragTo(page, 'Betrieb', { x: abnahme.x + abnahme.width / 2, y: abnahme.y + 2 }, { drop: false });
  await expect(page.locator('.wbs-insert')).toHaveCount(1);
  await expect(tip(page)).toHaveText(`2 Tickets werden Unteraufgaben von „#${project.ids.Konzept} Konzept“, hier eingereiht`);
  await page.mouse.up();
  for (const subject of ['Betrieb', 'Versand']) await expect(parentOf(page, subject)).toHaveAttribute('data-from', key('Konzept'));
  const tops = await Promise.all(['Entwurf', 'Betrieb', 'Versand', 'Abnahme'].map(async (subject) => [subject, (await card(page, subject)).y]));
  expect(tops.sort((a, b) => a[1] - b[1]).map(([subject]) => subject)).toEqual(['Entwurf', 'Betrieb', 'Versand', 'Abnahme']);
  await page.keyboard.press('ControlOrMeta+z'); // ein Schritt für alles
  for (const subject of ['Betrieb', 'Versand']) await expect(parentOf(page, subject)).toHaveAttribute('data-from', `p${project.id}`);
});

test('Frei ablegen verschiebt nur den gezogenen Knoten; die Auswahl bleibt', async ({ page }) => {
  await open(page);
  await pick(page, ['Entwurf', 'Abnahme']);
  const stage = await stageBox(page);
  await dragTo(page, 'Abnahme', { x: stage.x + stage.width - 160, y: stage.y + stage.height - 90 }, { drop: false });
  await expect(page.locator('.wbs-ghost .wbs-ghost-count')).toHaveCount(0); // frei geht nur einer
  await expect(tip(page)).toHaveText('Frei ablegen');
  await page.mouse.up();
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-free/);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await expect(selected(page)).toHaveCount(2);
});

test('Entf merkt alle gewählten vor, die Schaltfläche „Löschen“ ebenso; ein Strg+Z nimmt alle zurück', async ({ page }) => {
  await open(page);
  await pick(page, ['Betrieb', 'Einkauf']);
  await page.keyboard.press('Delete');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-removed/);
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-removed/);
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  await expect(button(page, 'remove')).toHaveText('Wiederherstellen'); // alle gewählten sind vorgemerkt
  await button(page, 'remove').click();
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  await expect(selected(page)).toHaveCount(2);

  await button(page, 'remove').click();
  await expect(page.locator('g.wbs-removed')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
});

test('Legende und Mehrfachauswahl: Der Wert gilt für alle gewählten – in beide Richtungen gezogen', async ({ page }) => {
  await open(page);
  await pick(page, ['Betrieb', 'Einkauf']);
  const entry = page.locator('.wbs-legend-entry', { hasText: 'In Bearbeitung' });
  const target = await entry.boundingBox();
  await dragTo(page, 'Einkauf', middle(target), { drop: false });
  await expect(tip(page)).toHaveText('Setzt Status bei 2 Tickets auf „In Bearbeitung“');
  await page.mouse.up();
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  await expect(entry.locator('.wbs-legend-count')).toHaveText('2');

  // Umgekehrt: den Eintrag auf eines der gewählten ziehen.
  const solved = page.locator('.wbs-legend-entry', { hasText: 'Gelöst' });
  const from = middle(await solved.boundingBox());
  const to = middle(await card(page, 'Betrieb'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(solved.locator('.wbs-legend-count')).toHaveText('2');
  await expect(entry.locator('.wbs-legend-count')).toHaveText('0');
});
