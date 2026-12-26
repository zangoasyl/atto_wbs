// Gestalten (Etappe 6): beschriftete Rahmen um einen Ast oder eine Auswahl – an ihre Knoten gebunden.
import { test, expect } from '@playwright/test';
import { LOOKUPS, login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, deleteIssue } from './helpers.js';

const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };

let project;
let sub;
let errors;

// Rechts stehen Vorlauf, Konzept (mit seinem Ast) und Abschluss untereinander, links der Rest.
const TREE = [
  { subject: 'Vorlauf' },
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Abschluss' },
  { subject: 'Betrieb', children: [{ subject: 'Wartung' }, { subject: 'Pflege' }] },
  { subject: 'Lager' },
  { subject: 'Einkauf' },
];
const SUB_TREE = [{ subject: 'Regal', children: [{ subject: 'Fach A' }, { subject: 'Fach B' }] }];
const BLUE = '#3b7dd8';
const GREEN = '#3a9a5c';

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Halle', parent: project.id, issues: SUB_TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, sub.id);
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice', target = project) => {
  await login(page, user);
  await openMap(page, target.identifier);
};
const key = (subject) => `i${project.ids[subject] ?? sub.ids[subject]}`;
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const submenu = (page) => page.locator('.wbs-menu.wbs-submenu');
const frames = (page) => page.locator('g.wbs-frame');
const label = (page, text) => page.locator('g.wbs-frame-label', { hasText: text });
const frameOf = (page, text) => frames(page).filter({ has: page.locator('g.wbs-frame-label', { hasText: text }) });
const editor = (page) => page.locator('input.wbs-editor');
const card = (page, subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();

const hit = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const holds = (outer, inner) => inner.x >= outer.x - 0.5 && inner.y >= outer.y - 0.5
  && inner.x + inner.width <= outer.x + outer.width + 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5;
async function expectAround(page, frame, inside, outside = []) {
  await expect(async () => {
    const box = await frame.boundingBox();
    for (const subject of inside) expect(holds(box, await card(page, subject)), `${subject} liegt im Rahmen`).toBe(true);
    for (const subject of outside) expect(hit(box, await card(page, subject)), `${subject} bleibt frei`).toBe(false);
  }).toPass({ timeout: 5000 });
}

// Legt über das Kontextmenü eines Knotens einen Rahmen an und beschriftet ihn.
async function addFrame(page, subject, text) {
  await node(page, subject).click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await submenu(page).locator('[data-name="frame-new"]').click();
  await expect(editor(page)).toBeFocused();
  if (text) await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(editor(page)).toHaveCount(0);
}
async function save(page, text) {
  await button(page, 'save').click();
  await expect(notice(page)).toContainText(text);
}
async function dragOnto(page, subject, targetSubject) {
  const from = await card(page, subject);
  const to = await card(page, targetSubject);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 2 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('Rahmen um einen Ast: umschließt Knoten und Unteraufgaben, lässt die Nachbarn frei und zählt zur Anordnung', async ({ page }) => {
  await open(page);
  await expect(frames(page)).toHaveCount(0);
  await node(page, 'Konzept').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await expect(submenu(page).locator('[data-name="frame-new"]')).toHaveText('Rahmen um diesen Ast');
  await submenu(page).locator('[data-name="frame-new"]').click();
  await expect(frames(page)).toHaveCount(1);
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveAttribute('maxlength', '60');
  await page.keyboard.type('Phase 1');
  await page.keyboard.press('Enter');

  const frame = frameOf(page, 'Phase 1');
  await expect(frame).toHaveCount(1);
  await expect(frame.locator('rect.wbs-frame-box')).toHaveAttribute('stroke', BLUE);
  await expectAround(page, frame, ['Konzept', 'Entwurf', 'Skizze', 'Abnahme'], ['Vorlauf', 'Abschluss', 'Betrieb', 'Haupt']);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending .wbs-change-line')).toHaveText('Anordnung: 1 Rahmen geändert');
});

test('Der Rahmen folgt seinem Ast: Zuklappen lässt ihn schrumpfen, Umhängen nimmt Knoten auf und gibt sie ab', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  const frame = frameOf(page, 'Phase 1');
  const before = await frame.boundingBox();

  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await expectAround(page, frame, ['Konzept'], ['Vorlauf', 'Abschluss']);
  const small = await frame.boundingBox();
  expect(small.width).toBeLessThan(before.width - 50);
  expect(small.height).toBeLessThan(before.height - 10);
  // der Klappknopf mit der Zahl liegt mit im Rahmen
  expect(holds(small, await node(page, 'Konzept').locator('.wbs-toggle').boundingBox())).toBe(true);
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(1);

  await dragOnto(page, 'Vorlauf', 'Konzept');
  await expect(page.locator(`path.wbs-link[data-to="${key('Vorlauf')}"]`)).toHaveAttribute('data-from', key('Konzept'));
  await expectAround(page, frame, ['Konzept', 'Entwurf', 'Skizze', 'Abnahme', 'Vorlauf'], ['Abschluss']);

  await dragOnto(page, 'Abnahme', 'Abschluss');
  await expect(page.locator(`path.wbs-link[data-to="${key('Abnahme')}"]`)).toHaveAttribute('data-from', key('Abschluss'));
  await expectAround(page, frame, ['Konzept', 'Entwurf', 'Vorlauf'], ['Abschluss', 'Abnahme']);
});

test('Rahmen um eine Auswahl: umschließt genau die gewählten Tickets', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Einkauf').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await expect(submenu(page).locator('[data-name="frame-new"]')).toHaveText('Rahmen um die Auswahl');
  await submenu(page).locator('[data-name="frame-new"]').click();
  await page.keyboard.type('Beschaffung');
  await page.keyboard.press('Enter');
  const frame = frameOf(page, 'Beschaffung');
  await expectAround(page, frame, ['Lager', 'Einkauf'], ['Betrieb', 'Pflege', 'Wartung', 'Haupt']);
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(2); // die Auswahl bleibt

  // Ein Ticket der Auswahl hängt um: Der Rahmen gehört zu den Tickets, nicht zu ihrem Platz.
  await page.keyboard.press('Escape');
  await dragOnto(page, 'Einkauf', 'Abschluss');
  await expect(page.locator(`path.wbs-link[data-to="${key('Einkauf')}"]`)).toHaveAttribute('data-from', key('Abschluss'));
  await expectAround(page, frame, ['Lager', 'Einkauf']);
});

test('Rahmen ändern: Farbe, Beschriftung (Doppelklick, Esc bricht ab), entfernen – und alles lässt sich zurücknehmen', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Betrieb', 'Dauer');
  const box = page.locator('g.wbs-frame rect.wbs-frame-box');

  // Rechtsklick auf die Beschriftung öffnet das Menü des Rahmens.
  await label(page, 'Dauer').click({ button: 'right' });
  await expect(menu(page).locator('[data-name]')).toHaveText(['Beschriften', 'Farbe', 'Rahmen entfernen']);
  await menu(page).locator('[data-name="frame-color"]').click();
  await expect(submenu(page).locator('[data-name="c-blue"]')).toHaveAttribute('aria-checked', 'true');
  await submenu(page).locator('[data-name="c-green"]').click();
  await expect(box).toHaveAttribute('stroke', GREEN);

  await label(page, 'Dauer').dblclick();
  await expect(editor(page)).toHaveValue('Dauer');
  await editor(page).fill('Verworfen');
  await page.keyboard.press('Escape');
  await expect(label(page, 'Dauer')).toHaveCount(1);
  await expect(page).not.toHaveURL(/#focus/); // der Doppelklick galt dem Rahmen, nicht einem Ast

  await label(page, 'Dauer').dblclick();
  await editor(page).fill('Dauerbetrieb');
  await page.keyboard.press('Enter');
  await expect(label(page, 'Dauerbetrieb')).toHaveCount(1);

  // Am Knoten des Rahmens steht er im Untermenü „Rahmen“.
  await node(page, 'Betrieb').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await expect(submenu(page).locator('[data-name^="frame-f"], [data-name^="frame-x"]')).toHaveText('Dauerbetrieb');
  await submenu(page).locator('[data-name^="frame-x"]').click();
  await page.locator('.wbs-menu.wbs-submenu [data-name="frame-remove"]').click();
  await expect(frames(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled(); // angelegt und wieder entfernt: nichts zu speichern

  await button(page, 'undo').click();
  await expect(label(page, 'Dauerbetrieb')).toHaveCount(1);
  await expect(box).toHaveAttribute('stroke', GREEN);
  await button(page, 'undo').click();
  await expect(label(page, 'Dauer')).toHaveCount(1);
  await button(page, 'undo').click();
  await expect(box).toHaveAttribute('stroke', BLUE);
});

test('Ein Rahmen ohne Beschriftung trägt einen Griff, über den er sich beschriften lässt', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Lager', '');
  await expect(frames(page)).toHaveCount(1);
  const handle = page.locator('g.wbs-frame-label');
  await expect(handle).toHaveCount(1);
  expect((await handle.boundingBox()).width).toBeGreaterThan(10);
  await handle.dblclick();
  await editor(page).fill('Vorrat');
  await page.keyboard.press('Enter');
  await expect(label(page, 'Vorrat')).toHaveCount(1);
});

test('Gespeicherte Rahmen gelten für alle und stehen in der Karte des Unterprojekts genauso', async ({ page, browser }) => {
  await open(page);
  await addFrame(page, 'Regal', 'Bestand');
  await addFrame(page, 'Konzept', 'Phase 1');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');
  await expect(button(page, 'save')).toBeDisabled();

  await page.reload();
  await expect(frames(page)).toHaveCount(2);
  await expectAround(page, frameOf(page, 'Bestand'), ['Regal', 'Fach A', 'Fach B'], ['Halle']);
  await expect(button(page, 'save')).toBeDisabled();

  const other = await browser.newContext();
  const bob = await other.newPage();
  await open(bob, 'bob');
  await expect(label(bob, 'Bestand')).toHaveCount(1);
  await expect(label(bob, 'Phase 1')).toHaveCount(1);
  // Ohne das Recht gilt ein neuer Rahmen nur bis zum Neuladen.
  await addFrame(bob, 'Lager', 'Nur für mich');
  await expect(notice(bob)).toContainText('Du darfst die Anordnung nicht speichern.');
  await expect(button(bob, 'save')).toBeDisabled();
  await bob.reload();
  await expect(label(bob, 'Bestand')).toHaveCount(1);
  await expect(label(bob, 'Nur für mich')).toHaveCount(0);
  await other.close();

  await openMap(page, sub.identifier);
  await expect(frames(page)).toHaveCount(1);
  await expectAround(page, frameOf(page, 'Bestand'), ['Regal', 'Fach A', 'Fach B']);

  // Dort entfernt, ist er auch in der Hauptkarte weg.
  await label(page, 'Bestand').click({ button: 'right' });
  await menu(page).locator('[data-name="frame-remove"]').click();
  await save(page, 'Anordnung gespeichert.');
  await openMap(page, project.identifier);
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(label(page, 'Bestand')).toHaveCount(0);
});

test('Fokus zeigt nur Rahmen, deren Knoten zu sehen sind; eine Gruppen-Sicht zeigt keine und sagt, warum', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await addFrame(page, 'Betrieb', 'Dauer');
  await expect(frames(page)).toHaveCount(2);

  await node(page, 'Konzept').dblclick();
  await expect(page).toHaveURL(/#focus/);
  await expect(frames(page)).toHaveCount(1);
  await expectAround(page, frameOf(page, 'Phase 1'), ['Konzept', 'Entwurf', 'Abnahme']);
  await node(page, 'Entwurf').dblclick(); // mitten im Rahmen: sein Knoten ist nicht mehr zu sehen
  await expect(node(page, 'Konzept')).toHaveCount(0);
  await expect(frames(page)).toHaveCount(0);
  await page.keyboard.press('Shift+F');
  await expect(frames(page)).toHaveCount(2);

  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('status_id');
  await expect(node(page, 'Konzept')).toBeVisible();
  await expect(frames(page)).toHaveCount(0);
  await node(page, 'Konzept').click({ button: 'right' });
  await expect(menu(page).locator('[data-name="frame"]')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu(page).locator('[data-name="frame"]')).toHaveAttribute('title', /In der Ansicht nach Gruppen/);
  await page.keyboard.press('Escape');
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('');
  await expect(frames(page)).toHaveCount(2);
});

test('„Nur Treffer“ zeichnet Rahmen nur um das, was gezeigt wird', async ({ page, request }) => {
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  const alice = users.find((user) => user.login === 'alice').id;
  await updateIssue(request, project.ids.Skizze, { assigned_to_id: alice });
  await updateIssue(request, project.ids.Lager, { assigned_to_id: alice });
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await addFrame(page, 'Betrieb', 'Dauer');
  await node(page, 'Lager').click();
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] });
  await addFrame(page, 'Einkauf', 'Beschaffung');
  await page.keyboard.press('Escape');
  const full = await frameOf(page, 'Phase 1').boundingBox();

  await button(page, 'filter').click();
  const panel = page.locator('.wbs-toolbar div.wbs-filter');
  await panel.locator('select[name="filter-assignee"]').selectOption('me');
  await panel.locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  // Gezeigt sind Skizze und Lager mit ihren Vorfahren: Abnahme, Betrieb und Einkauf fehlen.
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  await expect(node(page, 'Betrieb')).toHaveCount(0);
  await expect(frames(page)).toHaveCount(2); // der Rahmen um Betrieb hat nichts mehr zu zeigen
  await expectAround(page, frameOf(page, 'Phase 1'), ['Konzept', 'Entwurf', 'Skizze']);
  await expectAround(page, frameOf(page, 'Beschaffung'), ['Lager']);
  expect((await frameOf(page, 'Phase 1').boundingBox()).height).toBeLessThan(full.height - 10);
});

test('Ein Entwurf nur mit Gestaltung – Rahmen, Farbe, Symbol – wird nach dem Neuladen angeboten und kommt ganz zurück', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await node(page, 'Lager').click({ button: 'right' });
  await menu(page).locator('[data-name="color"]').click();
  await submenu(page).locator('[data-name="c-green"]').click();
  await node(page, 'Einkauf').click({ button: 'right' });
  await menu(page).locator('[data-name="icons"]').click();
  await submenu(page).locator('[data-name="s-flag"]').click();
  await page.keyboard.press('Escape'); // das Symbol-Untermenü bleibt nach einem Häkchen offen
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  page.on('dialog', (dialog) => dialog.accept()); // die Rückfrage des Browsers beim Verlassen
  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await expect(frames(page)).toHaveCount(0); // Redmines Stand
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(page.locator(`path.wbs-link[data-to="${key('Lager')}"]`)).toHaveAttribute('stroke', GREEN);
  await expect(node(page, 'Einkauf').locator('g.wbs-icon[data-icon="flag"]')).toHaveCount(1);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');

  // Gespeichert ist gespeichert: Danach gibt es nichts mehr wiederherzustellen.
  await page.reload();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Löscht jemand ein Ticket der Auswahl, bevor gespeichert wird, entsteht der Rahmen mit den übrigen', async ({ page, request }) => {
  await open(page);
  await node(page, 'Lager').click();
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Vorlauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Einkauf').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await submenu(page).locator('[data-name="frame-new"]').click();
  await page.keyboard.type('Beschaffung');
  await page.keyboard.press('Enter');
  await deleteIssue(request, project.ids.Vorlauf);

  await save(page, 'Anordnung gespeichert.');
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  await expect(node(page, 'Vorlauf')).toHaveCount(0);
  await expectAround(page, frameOf(page, 'Beschaffung'), ['Lager', 'Einkauf']);
  await page.reload();
  await expect(frames(page)).toHaveCount(1);
  await expectAround(page, frameOf(page, 'Beschaffung'), ['Lager', 'Einkauf']);
});

test('Die Beschriftung eines Rahmens ist auf jeder Farbe gut lesbar: dunkle Schrift auf hellen Farben, helle auf dunklen', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Betrieb', 'Dauer');
  const ink = page.locator('g.wbs-frame .wbs-frame-label text');
  for (const [color, fill] of [['yellow', '#000000'], ['orange', '#000000'], ['violet', '#ffffff'], ['green', '#000000']]) {
    await label(page, 'Dauer').click({ button: 'right' });
    await menu(page).locator('[data-name="frame-color"]').click();
    await submenu(page).locator(`[data-name="c-${color}"]`).click();
    await expect(ink).toHaveAttribute('fill', fill);
  }
});

// --- Offener Ausgang beim Speichern eines neuen Rahmens ---

// Der Server speichert den neuen Rahmen, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
async function saveWithLostAnswer(page) {
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
}

test('Antwort auf das Speichern eines neuen Rahmens verloren, Rahmen wieder entfernt, neu geladen: Der Entwurf wird angeboten, und das Speichern entfernt den angekommenen Rahmen', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await saveWithLostAnswer(page);
  await button(page, 'undo').click(); // die Beschriftung
  await button(page, 'undo').click(); // der Rahmen
  await expect(frames(page)).toHaveCount(0);

  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']);
  await expect(label(page, 'Phase 1')).toHaveCount(1); // er steht in Redmine
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  // Die Person wollte ihn nicht mehr: Er ist zum Entfernen vorgemerkt und geht mit dem nächsten Speichern.
  await expect(frames(page)).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');
  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await expect(frames(page)).toHaveCount(0);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Antwort auf das Speichern eines neuen Rahmens verloren, neu geladen, Entwurf wiederhergestellt: Der Rahmen entsteht nicht doppelt', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await saveWithLostAnswer(page);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(page.locator('.wbs-notice-item', { hasText: 'Vom letzten Speichern vor dem Neuladen: Anordnung gespeichert. Vom Entwurf ist nichts mehr zu speichern.' })).toHaveCount(1);
  await expect(frames(page)).toHaveCount(1);
  await expect(button(page, 'save')).toBeDisabled();
});

test('Antwort auf das Speichern eines neuen Rahmens verloren, und eines seiner Tickets wird danach gelöscht: Der Rahmen entsteht nicht doppelt', async ({ page, request }) => {
  await open(page);
  await node(page, 'Lager').click();
  await node(page, 'Einkauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Vorlauf').click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Einkauf').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await submenu(page).locator('[data-name="frame-new"]').click();
  await page.keyboard.type('Beschaffung');
  await page.keyboard.press('Enter');
  await saveWithLostAnswer(page);

  // Der Rahmen steht in Redmine. Jetzt fällt eines seiner Tickets weg: Redmine nennt es als Mitglied nicht mehr.
  await deleteIssue(request, project.ids.Vorlauf);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Anordnung gespeichert.');
  await expect(button(page, 'save')).toBeDisabled();
  await expect(frames(page)).toHaveCount(1);
  await page.reload();
  await expect(node(page, 'Lager')).toBeVisible();
  await expect(frames(page)).toHaveCount(1); // nicht zwei: Er ging kein zweites Mal hinaus
  await expectAround(page, frameOf(page, 'Beschaffung'), ['Lager', 'Einkauf']);
});

// --- Offener Ausgang beim Ändern oder Löschen eines gespeicherten Rahmens ---

// Entfernt den Rahmen über das Menü an seiner Beschriftung.
test('Das Speichern eines neuen Rahmens kam nie an, jemand anderes legt inzwischen einen gleich aussehenden an, der eigene wird wieder entfernt: Das nächste Speichern lässt den fremden Rahmen stehen', async ({ page, browser }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  // Die Anfrage erreicht Redmine nicht, und nachsehen lässt sich auch nicht.
  await page.route('**/atto_wbs/apply', (route) => route.abort('connectionreset'));
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  // Eine andere Person legt denselben Rahmen an: gleicher Ast, gleiche Beschriftung, gleiche Farbe.
  const other = await browser.newContext();
  const admin = await other.newPage();
  await open(admin, 'admin');
  await addFrame(admin, 'Konzept', 'Phase 1');
  await save(admin, 'Anordnung gespeichert.');
  await other.close();

  await button(page, 'undo').click(); // die Beschriftung
  await button(page, 'undo').click(); // der Rahmen
  await expect(frames(page)).toHaveCount(0);
  const sent = framesSent(page);
  await button(page, 'save').click();
  // Nachgesehen: Der Rahmen in Redmine ist nicht der eigene – er wird gezeigt und nicht gelöscht.
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(button(page, 'save')).toBeDisabled();
  expect(sent.filter((sentFrames) => sentFrames && Object.values(sentFrames).includes(null)), 'kein Löschauftrag für den fremden Rahmen').toEqual([]);
  await page.reload();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

async function removeFrame(page, text) {
  await label(page, text).click({ button: 'right' });
  await menu(page).locator('[data-name="frame-remove"]').click();
  await expect(label(page, text)).toHaveCount(0);
}
// Was die Karte seit dem Aufruf an Rahmen sendet.
function framesSent(page) {
  const sent = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/apply')) sent.push(request.postDataJSON().layout?.frames ?? null);
  });
  return sent;
}

test('Antwort auf das Löschen eines Rahmens verloren: Das nächste Speichern erkennt die angekommene Löschung und meldet keinen Fehler', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await save(page, 'Anordnung gespeichert.');
  await removeFrame(page, 'Phase 1');
  await saveWithLostAnswer(page);

  const sent = framesSent(page);
  await save(page, 'Anordnung gespeichert.');
  expect(sent).toEqual([]); // die Löschung ging kein zweites Mal hinaus
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  await expect(notice(page)).not.toContainText('Rahmen wurde nicht gespeichert');
  await expect(frames(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await expect(frames(page)).toHaveCount(0);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Antwort auf das Löschen eines Rahmens verloren, dann „Rückgängig“: Der Rahmen, den die Karte wieder zeigt, steht nach dem Speichern auch in Redmine', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await save(page, 'Anordnung gespeichert.');
  await removeFrame(page, 'Phase 1');
  await saveWithLostAnswer(page);

  await button(page, 'undo').click();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen
  // Die Löschung war angekommen: Der Rahmen entsteht neu.
  await save(page, 'Anordnung gespeichert.');
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  await page.reload();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(frames(page)).toHaveCount(1);
  await expectAround(page, frameOf(page, 'Phase 1'), ['Konzept', 'Entwurf', 'Skizze', 'Abnahme']);
});

test('Antwort auf das Umbeschriften eines Rahmens verloren, „Rückgängig“, neu geladen, Entwurf wiederhergestellt: Die alte Beschriftung geht mit dem nächsten Speichern zurück nach Redmine', async ({ page }) => {
  await open(page);
  await addFrame(page, 'Konzept', 'Phase 1');
  await save(page, 'Anordnung gespeichert.');
  await label(page, 'Phase 1').dblclick();
  await editor(page).fill('Phase 2');
  await page.keyboard.press('Enter');
  await saveWithLostAnswer(page);
  await button(page, 'undo').click();
  await expect(label(page, 'Phase 1')).toHaveCount(1);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(label(page, 'Phase 2')).toHaveCount(1); // das steht in Redmine
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');
  await page.reload();
  await expect(label(page, 'Phase 1')).toHaveCount(1);
  await expect(label(page, 'Phase 2')).toHaveCount(0);
});
