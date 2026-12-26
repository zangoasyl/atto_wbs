// Gestalten (Etappe 6): Astfarben und Symbole – Teil der gemeinsamen Anordnung.
import { test, expect } from '@playwright/test';
import { LOOKUPS, login, openMap, watchErrors, node, createProject, deleteProject, issuesOf } from './helpers.js';

let project;
let errors;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Lager' },
];
const RED = '#d64545';
const BLUE = '#3b7dd8';
const GREEN = '#3a9a5c';
const TEAL = '#2b9c9c';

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
const linkTo = (page, subject) => page.locator(`path.wbs-link[data-to="${key(subject)}"]`);
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const submenu = (page) => page.locator('.wbs-menu.wbs-submenu');
const icons = (page, subject) => node(page, subject).locator('g.wbs-icon');
const root = (page) => page.locator('g.wbs-node.wbs-root');
const cardWidth = async (page, subject) => (await node(page, subject).locator('rect.wbs-card').first().boundingBox()).width;

// Öffnet das Kontextmenü eines Knotens und darin ein Untermenü.
async function openSub(page, target, name) {
  await target.click({ button: 'right' });
  await menu(page).locator(`[data-name="${name}"]`).click();
  await expect(submenu(page)).toBeVisible();
}
const setColor = async (page, target, color) => {
  await openSub(page, target, 'color');
  await submenu(page).locator(`[data-name="c-${color}"]`).click();
  await expect(menu(page)).toHaveCount(0);
};
// Ein Symbol an- oder abwählen: Das Menü bleibt dabei offen (für das nächste Symbol) und wird mit Esc geschlossen.
const toggleIcon = async (page, target, icon) => {
  await openSub(page, target, 'icons');
  const entry = submenu(page).locator(`[data-name="s-${icon}"]`);
  const before = await entry.getAttribute('aria-checked');
  await entry.click();
  await expect(entry).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
};
async function save(page, text) {
  await button(page, 'save').click();
  await expect(notice(page)).toContainText(text);
}

test('Astfarbe färbt die Linien eines Asts; ein Unterticket mit eigener Farbe färbt ab dort anders; „keine“ nimmt sie zurück', async ({ page }) => {
  await open(page);
  await expect(linkTo(page, 'Konzept')).not.toHaveAttribute('stroke');
  await openSub(page, node(page, 'Konzept'), 'color');
  await expect(submenu(page).locator('[data-name]')).toHaveText(['keine', 'Rot', 'Orange', 'Gelb', 'Grün', 'Türkis', 'Blau', 'Violett', 'Rosa', 'Grau']);
  await expect(submenu(page).locator('[data-name="c-none"]')).toHaveAttribute('aria-checked', 'true');
  await submenu(page).locator('[data-name="c-red"]').click();
  for (const subject of ['Konzept', 'Entwurf', 'Skizze', 'Abnahme']) await expect(linkTo(page, subject)).toHaveAttribute('stroke', RED);
  await expect(linkTo(page, 'Konzept')).toHaveClass(/wbs-link-colored/);
  await expect(linkTo(page, 'Betrieb')).not.toHaveAttribute('stroke');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  await setColor(page, node(page, 'Entwurf'), 'blue');
  await expect(linkTo(page, 'Entwurf')).toHaveAttribute('stroke', BLUE);
  await expect(linkTo(page, 'Skizze')).toHaveAttribute('stroke', BLUE);
  await expect(linkTo(page, 'Abnahme')).toHaveAttribute('stroke', RED);
  await openSub(page, node(page, 'Entwurf'), 'color');
  await expect(submenu(page).locator('[data-name="c-blue"]')).toHaveAttribute('aria-checked', 'true');
  await submenu(page).locator('[data-name="c-none"]').click();
  await expect(linkTo(page, 'Skizze')).toHaveAttribute('stroke', RED); // wieder die Farbe des Asts darüber

  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Anordnung: 1 Knoten geändert');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(linkTo(page, 'Konzept')).not.toHaveAttribute('stroke');
  await expect(button(page, 'save')).toBeDisabled();
});

test('Symbole an- und abwählen: höchstens drei, das vierte ist gesperrt und nennt den Grund', async ({ page }) => {
  await open(page);
  const before = await cardWidth(page, 'Betrieb');
  await openSub(page, node(page, 'Betrieb'), 'icons');
  await expect(submenu(page).locator('[data-name^="s-"]')).toHaveText(
    ['Flagge', 'Stern', 'Frage', 'Achtung', 'Haken', 'Uhr', 'Idee', 'Risiko', 'Schloss', 'Stecknadel']);
  await expect(submenu(page).locator('[data-name="s-flag"] svg')).toHaveCount(1); // das Symbol steht am Eintrag
  await submenu(page).locator('[data-name="s-flag"]').click();
  await expect(icons(page, 'Betrieb')).toHaveCount(1);
  await expect(node(page, 'Betrieb').locator('g.wbs-icon[data-icon="flag"] path').first()).toHaveAttribute('fill', /^#/);
  expect(await cardWidth(page, 'Betrieb')).toBeGreaterThan(before + 12);

  // Das Untermenü bleibt offen und zeigt den neuen Stand: Mehrere Symbole brauchen nicht jedes Mal den Weg hierher.
  await expect(submenu(page)).toBeVisible();
  await expect(submenu(page).locator('[data-name="s-flag"]')).toHaveAttribute('aria-checked', 'true');
  await expect(submenu(page).locator('[data-name="s-flag"]')).toBeFocused();
  await submenu(page).locator('[data-name="s-star"]').click();
  await page.keyboard.press('ArrowDown'); // von „Stern“ über „Frage“ und „Achtung“ zu „Haken“ – mit der Tastatur
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(submenu(page).locator('[data-name="s-check"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(icons(page, 'Betrieb')).toHaveCount(3);
  expect(await icons(page, 'Betrieb').evaluateAll((list) => list.map((item) => item.dataset.icon))).toEqual(['flag', 'star', 'check']);

  // Mit dem dritten Symbol sind die übrigen gesperrt – gleich im offenen Menü.
  await expect(submenu(page).locator('[data-name="s-check"]')).toBeFocused();
  await expect(submenu(page).locator('[data-name="s-flag"]')).toHaveAttribute('aria-checked', 'true');
  await expect(submenu(page).locator('[data-name="s-clock"]')).toHaveAttribute('aria-disabled', 'true');
  await expect(submenu(page).locator('[data-name="s-clock"]')).toHaveAttribute('title', 'Mehr als drei Symbole trägt ein Knoten nicht.');
  await submenu(page).locator('[data-name="s-clock"]').click({ force: true });
  await expect(icons(page, 'Betrieb')).toHaveCount(3);
  await submenu(page).locator('[data-name="s-star"]').click(); // abwählen geht
  await expect(icons(page, 'Betrieb')).toHaveCount(2);
  await expect(submenu(page).locator('[data-name="s-clock"]')).not.toHaveAttribute('aria-disabled', 'true');

  // „Alle Symbole entfernen“ ist kein Häkchen: Danach ist das Menü zu.
  await submenu(page).locator('[data-name="icons-clear"]').click();
  await expect(menu(page)).toHaveCount(0);
  await expect(icons(page, 'Betrieb')).toHaveCount(0);
  expect(await cardWidth(page, 'Betrieb')).toBeCloseTo(before, 0);
});

test('Farbe und Symbole werden mit der Anordnung gespeichert und gelten für alle; Umhängen und „Neu anordnen“ lassen sie stehen', async ({ page, browser }) => {
  await open(page);
  await setColor(page, node(page, 'Lager'), 'green');
  await toggleIcon(page, node(page, 'Lager'), 'pin');
  await toggleIcon(page, root(page), 'idea');
  await expect(button(page, 'save')).toHaveText('Speichern (1)'); // die Anordnung ist ein Eintrag
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending .wbs-change-line')).toHaveText('Anordnung: 2 Knoten geändert');
  await save(page, 'Anordnung gespeichert.');
  await expect(button(page, 'save')).toBeDisabled();

  await page.reload();
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN);
  await expect(icons(page, 'Lager')).toHaveCount(1);
  await expect(root(page).locator('g.wbs-icon[data-icon="idea"]')).toHaveCount(1);

  const other = await browser.newContext();
  const bob = await other.newPage();
  await open(bob, 'bob');
  await expect(linkTo(bob, 'Lager')).toHaveAttribute('stroke', GREEN);
  await expect(icons(bob, 'Lager')).toHaveCount(1);
  await other.close();

  // Umhängen: Die Farbe gehört zum Ticket, nicht zu seinem Platz.
  await node(page, 'Lager').click();
  const from = await node(page, 'Lager').locator('rect.wbs-card').first().boundingBox();
  const to = await node(page, 'Betrieb').locator('rect.wbs-card').first().boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 2 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(linkTo(page, 'Lager')).toHaveAttribute('data-from', key('Betrieb'));
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN);
  await save(page, '1 Änderung gespeichert.');
  await page.reload();
  await expect(linkTo(page, 'Lager')).toHaveAttribute('data-from', key('Betrieb'));
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN);
  await expect(icons(page, 'Lager')).toHaveCount(1);

  // „Neu anordnen“ nimmt Plätze zurück, keine Farben und Symbole – und sagt das.
  await page.keyboard.press('Escape');
  await node(page, 'Konzept').click();
  const card = await node(page, 'Konzept').locator('rect.wbs-card').first().boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.mouse.move(card.x + card.width / 2 + 30, card.y + card.height / 2 + 150, { steps: 8 });
  await page.mouse.up();
  await button(page, 'reset-layout').click();
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toContainText('Astfarben, Symbole und Rahmen bleiben.');
  await dialog.locator('button[name="confirm"]').click();
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN);
  await expect(icons(page, 'Lager')).toHaveCount(1);
});

test('Mehrfachauswahl färbt und markiert alle gewählten; eine Farbe an der Mitte gilt für die ganze Karte', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await node(page, 'Lager').click({ modifiers: ['ControlOrMeta'] });
  await setColor(page, node(page, 'Lager'), 'green');
  await expect(linkTo(page, 'Betrieb')).toHaveAttribute('stroke', GREEN);
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN);
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(2); // die Auswahl bleibt
  await toggleIcon(page, node(page, 'Lager'), 'flag');
  await expect(icons(page, 'Betrieb')).toHaveCount(1);
  await expect(icons(page, 'Lager')).toHaveCount(1);

  await setColor(page, root(page), 'teal');
  await expect(linkTo(page, 'Konzept')).toHaveAttribute('stroke', TEAL);
  await expect(linkTo(page, 'Skizze')).toHaveAttribute('stroke', TEAL);
  await expect(linkTo(page, 'Lager')).toHaveAttribute('stroke', GREEN); // eigene Farbe geht vor
});

test('Ohne das Recht gilt Gestalten nur bis zum Neuladen, und die Karte sagt das', async ({ page }) => {
  await open(page, 'bob');
  await setColor(page, node(page, 'Betrieb'), 'red');
  await expect(linkTo(page, 'Betrieb')).toHaveAttribute('stroke', RED);
  await expect(notice(page)).toContainText('Du darfst die Anordnung nicht speichern.');
  await expect(button(page, 'save')).toBeDisabled();
  await page.reload();
  await expect(node(page, 'Betrieb')).toBeVisible();
  await expect(linkTo(page, 'Betrieb')).not.toHaveAttribute('stroke');
});

test('In einer Gruppen-Sicht bleiben die Symbole an den Tickets; Astfarben zeigt nur die Hierarchie', async ({ page }) => {
  await open(page);
  await setColor(page, node(page, 'Konzept'), 'red');
  await toggleIcon(page, node(page, 'Entwurf'), 'star');
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('status_id');
  await expect(icons(page, 'Entwurf')).toHaveCount(1);
  await expect(linkTo(page, 'Entwurf')).not.toHaveAttribute('stroke');
  await node(page, 'Entwurf').click({ button: 'right' });
  await expect(menu(page).locator('[data-name="color"]')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu(page).locator('[data-name="color"]')).toHaveAttribute('title', /Astfarben färben die Linien der Hierarchie/);
  await page.keyboard.press('Escape');
  await toggleIcon(page, node(page, 'Entwurf'), 'flag'); // Symbole lassen sich auch hier vergeben
  await expect(icons(page, 'Entwurf')).toHaveCount(2);
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('');
  await expect(linkTo(page, 'Entwurf')).toHaveAttribute('stroke', RED);
});

test('Hilfstechnik erfährt die Astfarbe: Der Knoten, der sie trägt, nennt sie in seiner Beschriftung', async ({ page }) => {
  await open(page);
  await expect(node(page, 'Konzept')).not.toHaveAttribute('aria-label', /Astfarbe/);
  await setColor(page, node(page, 'Konzept'), 'red');
  await expect(node(page, 'Konzept')).toHaveAttribute('aria-label', /Konzept.* – Astfarbe Rot/);
  await expect(node(page, 'Entwurf')).not.toHaveAttribute('aria-label', /Astfarbe/); // im Ast, trägt sie aber nicht selbst
  await setColor(page, node(page, 'Konzept'), 'none');
  await expect(node(page, 'Konzept')).not.toHaveAttribute('aria-label', /Astfarbe/);
});

// --- Umhängen in ein anderes Projekt ---

// Zieht ein Ticket auf „Regal“ im Unterprojekt „Halle“ und bestätigt die Rückfrage zum Projektwechsel.
async function moveToSub(page, sub, subject) {
  const from = await node(page, subject).locator('rect.wbs-card').first().boundingBox();
  const to = await node(page, 'Regal').locator('rect.wbs-card').first().boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 6, { steps: 2 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await expect(page.locator('.wbs-drag-tip')).toContainText('wechselt ins Projekt „Halle“');
  await page.mouse.up();
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toContainText(`„${subject}“ wechselt aus dem Projekt „Haupt“ in das Projekt „Halle“.`);
  await dialog.locator('button[name="confirm"]').click();
  await expect(dialog).toHaveCount(0);
  await expect(linkTo(page, subject)).toHaveAttribute('data-from', `i${sub.ids.Regal}`);
}
// Das Ticket hängt unter „Regal“ und trägt genau diese Astfarbe und dieses Symbol.
async function decoratedInSub(page, sub, subject, color, icon) {
  await expect(linkTo(page, subject)).toHaveAttribute('data-from', `i${sub.ids.Regal}`);
  await expect(linkTo(page, subject)).toHaveAttribute('stroke', color);
  expect(await icons(page, subject).evaluateAll((list) => list.map((item) => item.dataset.icon))).toEqual([icon]);
}
// Wo Redmine das Ticket führt, wenn es im Unterprojekt liegt: { project, parent } – sonst undefined.
async function placeInSub(request, sub, subject) {
  const issue = (await issuesOf(request, sub.id)).find((item) => item.subject === subject);
  return issue && { project: issue.project.id, parent: issue.parent?.id };
}

test('Ein Ticket mit gespeicherter Farbe und Symbol wechselt per Ziehen ins Unterprojekt: Beides bleibt am Ticket, auch nach dem Neuladen', async ({ page, request }) => {
  const sub = await createProject(request, { name: 'Halle', parent: project.id, issues: [{ subject: 'Regal' }] });
  try {
    await open(page);
    await setColor(page, node(page, 'Lager'), 'green');
    await toggleIcon(page, node(page, 'Lager'), 'pin');
    await save(page, 'Anordnung gespeichert.');
    await expect(button(page, 'save')).toBeDisabled();
    expect(await placeInSub(request, sub, 'Lager')).toBeUndefined(); // Ausgangslage: noch im Hauptprojekt

    await moveToSub(page, sub, 'Lager');
    await decoratedInSub(page, sub, 'Lager', GREEN, 'pin'); // schon vor dem Speichern
    await save(page, '1 Änderung gespeichert.');
    await expect(button(page, 'save')).toBeDisabled();
    expect(await placeInSub(request, sub, 'Lager')).toEqual({ project: sub.id, parent: sub.ids.Regal });
    await decoratedInSub(page, sub, 'Lager', GREEN, 'pin');

    await page.reload();
    await expect(node(page, 'Regal')).toBeVisible();
    await decoratedInSub(page, sub, 'Lager', GREEN, 'pin');
    // Nichts hat abgefärbt: Das neue Oberticket und die übrigen Äste sind ohne Farbe und Symbol.
    await expect(page.locator(`path.wbs-link[data-to="i${sub.ids.Regal}"]`)).not.toHaveAttribute('stroke');
    await expect(linkTo(page, 'Betrieb')).not.toHaveAttribute('stroke');
    await expect(page.locator('g.wbs-icon')).toHaveCount(1);
  } finally {
    await deleteProject(request, sub.id);
  }
});

test('Farbe, Symbol und der Wechsel ins Unterprojekt gehen in einem Speichern hinaus: Beides steht danach am Ticket, auch nach dem Neuladen', async ({ page, request }) => {
  const sub = await createProject(request, { name: 'Halle', parent: project.id, issues: [{ subject: 'Regal' }] });
  try {
    await open(page);
    await setColor(page, node(page, 'Betrieb'), 'blue');
    await toggleIcon(page, node(page, 'Betrieb'), 'flag');
    await moveToSub(page, sub, 'Betrieb');
    await decoratedInSub(page, sub, 'Betrieb', BLUE, 'flag');
    await expect(button(page, 'save')).toHaveText('Speichern (2)'); // das Umhängen und die Anordnung
    await save(page, '1 Änderung gespeichert. Anordnung gespeichert.');
    await expect(button(page, 'save')).toBeDisabled();
    expect(await placeInSub(request, sub, 'Betrieb')).toEqual({ project: sub.id, parent: sub.ids.Regal });
    await decoratedInSub(page, sub, 'Betrieb', BLUE, 'flag');

    await page.reload();
    await expect(node(page, 'Regal')).toBeVisible();
    await decoratedInSub(page, sub, 'Betrieb', BLUE, 'flag');
    await expect(page.locator(`path.wbs-link[data-to="i${sub.ids.Regal}"]`)).not.toHaveAttribute('stroke');
    await expect(page.locator('g.wbs-icon')).toHaveCount(1);
  } finally {
    await deleteProject(request, sub.id);
  }
});

// --- Offener Ausgang beim Speichern von Farbe und Symbol ---

test('Antwort auf das Speichern von Farbe und Symbol verloren, dann „Rückgängig“: „Speichern“ bleibt möglich und nimmt beides in Redmine zurück', async ({ page }) => {
  await open(page);
  await setColor(page, node(page, 'Konzept'), 'red');
  await toggleIcon(page, node(page, 'Betrieb'), 'flag');
  // Der Server speichert, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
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

  await button(page, 'undo').click();
  await button(page, 'undo').click();
  await expect(linkTo(page, 'Konzept')).not.toHaveAttribute('stroke');
  await expect(icons(page, 'Betrieb')).toHaveCount(0);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen
  await save(page, 'Anordnung gespeichert.');
  await expect(button(page, 'save')).toBeDisabled();
  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await expect(linkTo(page, 'Konzept')).not.toHaveAttribute('stroke');
  await expect(icons(page, 'Betrieb')).toHaveCount(0);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});
