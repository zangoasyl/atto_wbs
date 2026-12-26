import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue } from './helpers.js';

const STATUS = { neu: 1, inArbeit: 2 };

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Planung', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regalbau' }] });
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
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const submenu = (page) => page.locator('.wbs-menu.wbs-submenu');
const item = (page, name) => menu(page).locator(`[data-name="${name}"]`);
const choice = (page, label) => submenu(page).getByRole('menuitemradio', { name: label, exact: true });
const focused = (page) => page.evaluate(() => document.activeElement?.dataset?.name ?? document.activeElement?.tagName);
const rightClick = (page, subject) => node(page, subject).click({ button: 'right' });

test('Status über das Menü setzen: in der Karte, in der Änderungsliste und nach dem Speichern in Redmine', async ({ page, request }) => {
  await open(page);
  await rightClick(page, 'Betrieb');
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAttribute('role', 'menu');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/); // Rechtsklick wählt den Knoten
  await expect(menu(page).locator('.wbs-menu-title')).toContainText('Betrieb');

  await item(page, 'status_id').hover(); // das Untermenü öffnet beim Zeigen
  await expect(submenu(page)).toBeVisible();
  await expect(submenu(page).locator('[aria-checked="true"]')).toHaveText('Neu');
  await choice(page, 'In Bearbeitung').click();

  await expect(page.locator('.wbs-menu')).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Status: Neu → In Bearbeitung');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Betrieb');
  expect(saved.status.id).toBe(STATUS.inArbeit);
});

test('Im Untermenü stehen nur die Status, die der Arbeitsablauf erlaubt', async ({ page }) => {
  await open(page, 'bob'); // Entwickler dürfen von „Neu“ nicht nach „Abgewiesen“
  await rightClick(page, 'Betrieb');
  await item(page, 'status_id').click();
  await expect(submenu(page).getByRole('menuitemradio')).toHaveText(['Neu', 'In Bearbeitung', 'Gelöst', 'Feedback', 'Erledigt']);
});

test('% erledigt und Zuständige: Zehnerschritte und „ohne“', async ({ page }) => {
  await open(page);
  await rightClick(page, 'Betrieb');
  await item(page, 'done_ratio').click();
  await expect(submenu(page).getByRole('menuitemradio')).toHaveCount(11);
  await choice(page, '50 %').click();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  await rightClick(page, 'Betrieb');
  await item(page, 'assigned_to_id').click();
  await expect(submenu(page).locator('[aria-checked="true"]')).toHaveText('ohne');
  await submenu(page).getByRole('menuitemradio').nth(1).click(); // die erste Person
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('% erledigt: 0 → 50');
  await expect(page.locator('.wbs-pending')).toContainText('Zugewiesen an: (leer) →');
});

test('Wer nicht bearbeiten darf, sieht die Einträge gesperrt und erfährt den Grund', async ({ page }) => {
  await open(page, 'carol');
  await rightClick(page, 'Betrieb');
  for (const name of ['rename', 'status_id', 'priority_id', 'assigned_to_id', 'remove']) {
    await expect(item(page, name)).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(item(page, 'status_id')).toHaveAttribute('title', 'Du darfst dieses Ticket nicht bearbeiten.');
  await item(page, 'status_id').click({ force: true }); // Playwright klickt Gesperrtes sonst nicht
  await expect(submenu(page)).toHaveCount(0);
  await expect(menu(page)).toBeVisible(); // ein gesperrter Eintrag schließt nichts
  await expect(item(page, 'open')).not.toHaveAttribute('aria-disabled', 'true');
});

test('Mehrfachauswahl: Der Wert gilt für alle, und ein Strg+Z nimmt alle zurück', async ({ page }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await node(page, 'Abnahme').click({ modifiers: ['ControlOrMeta'] });
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);

  await rightClick(page, 'Abnahme'); // gehört zur Auswahl: Das Menü gilt für beide
  await expect(menu(page).locator('.wbs-menu-title')).toHaveText('2 Tickets');
  await expect(item(page, 'rename')).toHaveCount(0);
  await item(page, 'status_id').click();
  await choice(page, 'In Bearbeitung').click();
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-changed/);
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-changed/);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(button(page, 'save')).toBeDisabled();
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-changed/);
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-changed/);

  // Rechtsklick auf ein Ticket außerhalb der Auswahl gilt nur diesem.
  await rightClick(page, 'Betrieb');
  await expect(menu(page).locator('.wbs-menu-title')).toContainText('Betrieb');
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-selected/);
});

test('Tastatur: Umschalt+F10 öffnet, Pfeile und Buchstaben wandern, Enter wählt, Esc gibt den Fokus an die Karte zurück', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  expect(await focused(page)).toBe('child');
  await page.keyboard.press('ArrowDown');
  expect(await focused(page)).toBe('sibling');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp'); // von oben weiter nach unten
  expect(await focused(page)).toBe('remove');
  await page.keyboard.press('Home');
  expect(await focused(page)).toBe('child');

  await page.keyboard.press('s'); // Buchstaben-Sprung
  expect(await focused(page)).toBe('status_id');
  await page.keyboard.press('ArrowRight');
  await expect(submenu(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Neu'); // der aktuelle Wert
  await page.keyboard.press('Escape'); // schließt nur das Untermenü
  await expect(submenu(page)).toHaveCount(0);
  await expect(menu(page)).toBeVisible();
  expect(await focused(page)).toBe('status_id');

  await page.keyboard.press('Enter');
  await expect(submenu(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('Neu');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wbs-menu')).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  expect(await page.evaluate(() => document.activeElement?.classList.contains('wbs-svg'))).toBe(true);

  await page.keyboard.press('ContextMenu');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.wbs-menu')).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.classList.contains('wbs-svg'))).toBe(true);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-selected/); // Esc hat nur das Menü geschlossen
});

test('Am Rand bleibt das Menü samt Untermenü im Fenster', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await open(page);
  const stage = await page.locator('.wbs-stage').boundingBox();
  const view = page.viewportSize();
  // Ganz unten rechts im sichtbaren Teil der Fläche ins Leere klicken.
  await page.mouse.click(Math.min(stage.x + stage.width, view.width) - 6, Math.min(stage.y + stage.height, view.height) - 6, { button: 'right' });
  await expect(menu(page)).toBeVisible();
  const inside = async (locator) => {
    const box = await locator.boundingBox();
    return box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height;
  };
  expect(await inside(menu(page))).toBe(true);
  await page.keyboard.press('Escape');

  await rightClick(page, 'Betrieb');
  await expect(menu(page)).toBeVisible();
  expect(await inside(menu(page))).toBe(true);
  await item(page, 'done_ratio').click();
  await expect(submenu(page)).toBeVisible();
  expect(await inside(submenu(page))).toBe(true);
});

test('Rechtsklick ins Leere: neues Ticket im Projekt, Einpassen, Neu anordnen', async ({ page }) => {
  await open(page);
  const stage = await page.locator('.wbs-stage').boundingBox();
  await page.mouse.click(stage.x + 30, stage.y + stage.height - 30, { button: 'right' }); // unten links: rechts liegt das Übersichtsfenster
  await expect(menu(page).getByRole('menuitem')).toHaveText(['Neues Ticket im Projekt', 'Einpassen', 'Neu anordnen']);
  await item(page, 'reset-layout').hover();
  await expect(item(page, 'reset-layout')).toHaveAttribute('aria-disabled', 'true'); // nichts ist frei angeordnet
  await item(page, 'child').click();
  await expect(page.locator('.wbs-editor')).toBeVisible();
  await page.keyboard.type('Neu im Projekt');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Neu im Projekt')).toBeVisible();

  // Ein Klick daneben schließt das Menü, ohne etwas zu tun.
  await page.mouse.click(stage.x + 30, stage.y + stage.height - 30, { button: 'right' }); // unten links: rechts liegt das Übersichtsfenster
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(stage.x + stage.width / 2, stage.y + 8);
  await expect(page.locator('.wbs-menu')).toHaveCount(0);
});

test('„Von Oberticket lösen“ gibt es nur bei einem Oberticket außerhalb der Karte', async ({ page, request }) => {
  // Regalbau (Lager) hängt unter Betrieb (Haupt); in der Karte von Lager liegt Betrieb außerhalb.
  await updateIssue(request, sub.ids.Regalbau, { parent_issue_id: project.ids.Betrieb });
  await open(page, 'alice', sub);
  await expect(node(page, 'Regalbau').locator('.wbs-ext')).toHaveText(`↗ #${project.ids.Betrieb}`);
  await rightClick(page, 'Regalbau');
  await item(page, 'detach').click();
  await expect(node(page, 'Regalbau').locator('.wbs-ext')).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText(`vom Oberticket #${project.ids.Betrieb} gelöst`);
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = (await issuesOf(request, sub.id)).find((issue) => issue.subject === 'Regalbau');
  expect(saved.parent).toBeUndefined();

  // Danach – und bei jedem Ticket ohne Oberticket außerhalb – fehlt der Eintrag.
  await rightClick(page, 'Regalbau');
  await expect(menu(page)).toBeVisible();
  await expect(item(page, 'detach')).toHaveCount(0);
});

test('„In Redmine öffnen“ zeigt das Ticket in einem neuen Tab', async ({ page }) => {
  await open(page);
  await rightClick(page, 'Betrieb');
  const [popup] = await Promise.all([page.waitForEvent('popup'), item(page, 'open').click()]);
  await popup.waitForLoadState('domcontentloaded');
  expect(popup.url()).toContain(`/issues/${project.ids.Betrieb}`);
  await popup.close();
});

test('Löschen und Wiederherstellen über das Menü; Projektknoten bieten nur, was für sie gilt', async ({ page }) => {
  await open(page);
  await rightClick(page, 'Betrieb');
  await item(page, 'remove').click();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-removed/);
  await rightClick(page, 'Betrieb');
  await expect(item(page, 'remove')).toHaveText(/Wiederherstellen/);
  await item(page, 'remove').click();
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-removed/);

  await node(page, 'Lager').click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expect(item(page, 'child')).toBeVisible();
  await expect(item(page, 'open')).toBeVisible();
  await expect(item(page, 'status_id')).toHaveCount(0);
  await expect(item(page, 'remove')).toHaveCount(0);
});

test('Ein gesperrter Eintrag zeigt seinen Grund sichtbar im Menü, sobald er angesteuert wird – mit Maus wie mit Tastatur', async ({ page }) => {
  await open(page, 'carol');
  await rightClick(page, 'Betrieb');
  const reason = menu(page).locator('.wbs-menu-reason');
  // Das Menü öffnet mit dem Fokus auf seinem ersten Eintrag – auch der ist für Carol gesperrt und sagt gleich, warum.
  await expect(item(page, 'child')).toBeFocused();
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText(await item(page, 'child').getAttribute('title'));
  await item(page, 'open').hover();
  await expect(reason).toBeHidden();
  // Für Hilfstechnik gehört der Grund als Beschreibung zum Eintrag.
  expect(await item(page, 'status_id').evaluate((row) => document.getElementById(row.getAttribute('aria-describedby'))?.textContent))
    .toBe('Du darfst dieses Ticket nicht bearbeiten.');
  await expect(item(page, 'open')).not.toHaveAttribute('aria-describedby', /.+/);
  await expect(item(page, 'status_id')).toHaveText('Status'); // der Name des Eintrags bleibt, wie er ist

  await item(page, 'status_id').hover();
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText('Du darfst dieses Ticket nicht bearbeiten.');
  await item(page, 'open').hover();
  await expect(reason).toBeHidden();

  // Mit der Tastatur: Der Fokus auf einem gesperrten Eintrag zeigt den Grund.
  await item(page, 'open').focus();
  await expect(reason).toBeHidden();
  await item(page, 'rename').focus();
  await expect(reason).toHaveText('Du darfst dieses Ticket nicht bearbeiten.');
  // Das Menü bleibt dabei ganz im Fenster.
  const box = await menu(page).boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
});

// --- Abschlussprüfung nach Etappe 9 ---

// Wo die Zeilen des Menüs im Fenster liegen (auf Zehntel genau).
const rowTops = (page, box = menu(page)) => box.locator('.wbs-menu-item').evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top * 10) / 10));
// Ist der Grund am Fuß ganz zu lesen – im Fenster und nicht abgeschnitten?
async function expectReadable(page, reason) {
  const foot = await reason.boundingBox();
  expect(foot.y + foot.height, 'der Grund liegt im Fenster').toBeLessThanOrEqual(page.viewportSize().height);
  expect(await reason.evaluate((element) => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth), 'der Grund ist nicht abgeschnitten').toBe(true);
}

test('Der Fuß mit dem Sperrgrund bewegt das Menü nicht und ändert seine Breite nicht – auch am unteren Fensterrand', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  const target = await node(page, 'Betrieb').boundingBox();
  await rightClick(page, 'Betrieb');
  await expect(menu(page)).toBeVisible();
  const reason = menu(page).locator('.wbs-menu-reason');
  await expect(reason).toBeHidden(); // der erste Eintrag ist für Alice frei
  const view = page.viewportSize();
  const before = await menu(page).boundingBox();
  const tops = await rowTops(page);
  // Unter dem Klickpunkt war nicht genug Platz: Das Menü ist nach oben gerückt.
  expect(before.y).toBeLessThan(target.y + target.height / 2 - 1);

  // „Einfügen“ und „Position zurücksetzen“ sind gesperrt und liegen auf dem Weg zu den Einträgen darunter.
  for (const name of ['paste', 'open', 'reset-position', 'remove']) {
    await item(page, name).hover();
    await expect(item(page, name)).toBeFocused();
    const locked = (await item(page, name).getAttribute('aria-disabled')) === 'true';
    if (locked) await expect(reason).toHaveText(await item(page, name).getAttribute('title'));
    else await expect(reason).toBeHidden();
    const box = await menu(page).boundingBox();
    expect({ x: box.x, y: box.y, width: box.width }, `Lage und Breite mit dem Zeiger auf „${name}“`).toEqual({ x: before.x, y: before.y, width: before.width });
    expect(await rowTops(page), `Lage der Zeilen mit dem Zeiger auf „${name}“`).toEqual(tops);
    expect(box.y + box.height, 'das Menü bleibt ganz im Fenster').toBeLessThanOrEqual(view.height);
    if (locked) await expectReadable(page, reason);
  }
  expect((await item(page, 'paste').getAttribute('aria-disabled')) && (await item(page, 'reset-position').getAttribute('aria-disabled'))).toBe('true');
});

test('Bringt ein Häkchen im Untermenü „Symbole“ einen neuen Sperrgrund, bleibt es stehen, und der Grund ist ganz zu lesen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  await rightClick(page, 'Betrieb');
  await item(page, 'icons').click();
  await expect(submenu(page)).toBeVisible();
  const view = page.viewportSize();
  const symbol = (name) => submenu(page).locator(`[data-name="s-${name}"]`);
  const reason = submenu(page).locator('.wbs-menu-reason');
  const before = await submenu(page).boundingBox();
  const tops = await rowTops(page, submenu(page));
  // Drei Symbole trägt ein Knoten höchstens: Danach sind die übrigen gesperrt – mit einem Grund, den das
  // Untermenü beim Öffnen noch nicht kannte.
  for (const name of ['flag', 'star', 'question']) {
    await symbol(name).click();
    await expect(symbol(name)).toHaveAttribute('aria-checked', 'true');
  }
  for (const name of ['pin', 'star', 'clock']) {
    await symbol(name).hover();
    await expect(symbol(name)).toBeFocused();
    if (name === 'star') await expect(reason).toBeHidden();
    else await expect(reason).toHaveText('Mehr als drei Symbole trägt ein Knoten nicht.');
    const box = await submenu(page).boundingBox();
    expect({ x: box.x, y: box.y, width: box.width }, `Lage und Breite mit dem Zeiger auf „${name}“`).toEqual({ x: before.x, y: before.y, width: before.width });
    expect(await rowTops(page, submenu(page)), `Lage der Zeilen mit dem Zeiger auf „${name}“`).toEqual(tops);
    expect(box.y + box.height, 'das Untermenü bleibt ganz im Fenster').toBeLessThanOrEqual(view.height);
    if (name !== 'star') await expectReadable(page, reason);
  }
});

// Carols Menü in einem niedrigen Fenster: Es rollt, und fast alles ist gesperrt – auch die unterste Zeile.
async function openRolling(page) {
  await page.setViewportSize({ width: 1280, height: 460 });
  await open(page, 'carol');
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  expect(await menu(page).evaluate((box) => box.scrollHeight > box.clientHeight), 'das Menü rollt').toBe(true);
  await expect(menu(page).locator('.wbs-menu-reason')).toBeVisible(); // schon der erste Eintrag ist gesperrt
}

test('Auch ein rollendes Menü ändert zwischen gesperrten und freien Einträgen weder Lage noch Größe, und keine Zeile verrutscht', async ({ page }) => {
  await openRolling(page);
  const reason = menu(page).locator('.wbs-menu-reason');
  const before = await menu(page).boundingBox();
  let tops = await rowTops(page);
  const expectStill = async (name) => {
    await item(page, name).hover();
    await expect(item(page, name)).toBeFocused();
    await expect(reason).toHaveText((await item(page, name).getAttribute('title')) ?? ''); // ein freier Eintrag nennt keinen Grund
    expect(await menu(page).boundingBox(), `Lage und Größe mit dem Zeiger auf „${name}“`).toEqual(before);
    expect(await rowTops(page), `Lage der Zeilen mit dem Zeiger auf „${name}“`).toEqual(tops);
  };
  await expectStill('rename');
  // Ans Ende gerollt (dort stehen freie und gesperrte Einträge beieinander): Der Fuß, der kommt und geht,
  // darf die Zeilen nicht unter dem Zeiger verschieben.
  await page.mouse.wheel(0, 3000);
  await expect.poll(() => menu(page).evaluate((box) => box.scrollHeight - box.clientHeight - box.scrollTop)).toBeLessThan(1);
  tops = await rowTops(page);
  for (const name of ['paste', 'open', 'remove', 'focus']) await expectStill(name);
  await expectReadable(page, reason);
});

// Die angesteuerte Zeile steht ganz im Menü und über dem Fuß, der in einem rollenden Menü am unteren Rand klebt.
async function expectRowSeen(page) {
  const seen = await page.evaluate(() => {
    const row = document.activeElement.getBoundingClientRect();
    const box = document.querySelector('.wbs-menu:not(.wbs-submenu)');
    const foot = box.querySelector('.wbs-menu-reason');
    const frame = box.getBoundingClientRect();
    return { name: document.activeElement.dataset.name, top: row.top, bottom: row.bottom, frameTop: frame.top, limit: foot.hidden ? frame.bottom : foot.getBoundingClientRect().top };
  });
  expect(seen.top, `„${seen.name}“ beginnt im Menü`).toBeGreaterThanOrEqual(seen.frameTop - 0.5);
  expect(seen.bottom, `„${seen.name}“ endet über dem Fuß`).toBeLessThanOrEqual(seen.limit + 0.5);
}

test('In einem rollenden Menü verdeckt der Fuß mit dem Sperrgrund die angesteuerte Zeile nicht', async ({ page }) => {
  await openRolling(page);
  // Einmal rückwärts zur untersten Zeile, dann vorwärts durch alle.
  const count = await menu(page).locator('.wbs-menu-item').count();
  for (const key of ['ArrowUp', ...Array(count).fill('ArrowDown')]) {
    await page.keyboard.press(key);
    await expectRowSeen(page);
  }
});

test('In einem rollenden Menü bringen auch Ende, Pos1 und der Buchstaben-Sprung die angesteuerte Zeile ins Sichtbare', async ({ page }) => {
  await openRolling(page);
  // „Löschen“ ist die unterste Zeile, „Unteraufgabe“ die oberste.
  for (const [key, name] of [['End', 'remove'], ['Home', 'child'], ['l', 'remove'], ['u', 'child']]) {
    await page.keyboard.press(key);
    expect(await focused(page)).toBe(name);
    await expectRowSeen(page);
  }
});

// --- Offene Punkte nach der Nacharbeit ---

// Jede Zeile eines Menüs steht ganz in ihm und über seinem Fuß: Es rollt nicht, und nichts ist verdeckt.
async function expectAllRowsSeen(box) {
  const seen = await box.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const foot = element.querySelector('.wbs-menu-reason');
    return {
      rolls: element.scrollHeight > element.clientHeight,
      top: frame.top,
      limit: foot.hidden ? frame.bottom : foot.getBoundingClientRect().top,
      rows: [...element.querySelectorAll('.wbs-menu-item')].map((row) => ({ name: row.dataset.name, top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom })),
    };
  });
  for (const row of seen.rows) {
    expect(row.top, `„${row.name}“ beginnt im Menü`).toBeGreaterThanOrEqual(seen.top - 0.5);
    expect(row.bottom, `„${row.name}“ endet über dem Fuß`).toBeLessThanOrEqual(seen.limit + 0.5);
  }
  expect(seen.rolls, 'das Menü rollt').toBe(false);
}

test('Am unteren Fensterrand verdeckt der Fuß mit einem neuen Sperrgrund keine Zeile des Untermenüs „Symbole“', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  const view = page.viewportSize();
  const symbol = (name) => submenu(page).locator(`[data-name="s-${name}"]`);
  const reason = submenu(page).locator('.wbs-menu-reason');
  const FULL = 'Mehr als drei Symbole trägt ein Knoten nicht.';
  // Setzt die Häkchen, bis der Knoten drei Symbole trägt, und steuert dann ein gesperrtes an.
  const fillUp = async (names) => {
    await rightClick(page, 'Betrieb');
    await item(page, 'icons').click();
    await expect(submenu(page)).toBeVisible();
    const before = await submenu(page).boundingBox();
    const tops = await rowTops(page, submenu(page));
    for (const name of names) {
      await symbol(name).click();
      await expect(symbol(name)).toHaveAttribute('aria-checked', 'true');
    }
    for (const name of ['pin', 'attention']) {
      await symbol(name).hover();
      await expect(symbol(name)).toBeFocused();
      await expect(reason).toHaveText(FULL);
      const box = await submenu(page).boundingBox();
      // Das Untermenü stößt unten an: Mehr Platz, als es sich freigehalten hat, gibt es nicht.
      expect(view.height - (box.y + box.height), 'Abstand zum unteren Fensterrand').toBeLessThanOrEqual(4.5);
      expect(box.y + box.height, 'das Untermenü bleibt ganz im Fenster').toBeLessThanOrEqual(view.height);
      await expectAllRowsSeen(submenu(page));
      await expectReadable(page, reason);
      expect({ x: box.x, y: box.y, width: box.width }, `Lage und Breite mit dem Zeiger auf „${name}“`).toEqual({ x: before.x, y: before.y, width: before.width });
      expect(await rowTops(page, submenu(page)), `Lage der Zeilen mit dem Zeiger auf „${name}“`).toEqual(tops);
    }
  };

  // Ohne Symbol geöffnet: Das Untermenü kennt nur den Grund von „Alle Symbole entfernen“ – der neue ist länger.
  await fillUp(['flag', 'star', 'question']);
  // Mit einem Symbol geöffnet: Beim Öffnen ist gar nichts gesperrt.
  for (const name of ['star', 'question']) {
    await symbol(name).click();
    await expect(symbol(name)).toHaveAttribute('aria-checked', 'false');
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.wbs-menu')).toHaveCount(0);
  await fillUp(['star', 'question']);
  // Auch der Weg zurück bringt einen Grund, den es beim Öffnen nicht gab: „Alle Symbole entfernen“ ohne Symbol.
  for (const name of ['flag', 'star', 'question']) {
    await symbol(name).click();
    await expect(symbol(name)).toHaveAttribute('aria-checked', 'false');
  }
  await submenu(page).locator('[data-name="icons-clear"]').hover();
  await expect(reason).toHaveText('Hier ist kein Symbol vergeben.');
  await expectAllRowsSeen(submenu(page));
  await expectReadable(page, reason);
});

test('Öffnet die Tastatur ein rollendes Untermenü, rollt der markierte Wert ins Sichtbare', async ({ page, request }) => {
  await updateIssue(request, project.ids.Betrieb, { done_ratio: 100 }); // der markierte Wert ist der letzte der Liste
  await page.setViewportSize({ width: 1280, height: 260 });
  await open(page);
  await node(page, 'Betrieb').click();
  await page.mouse.move(2, 2); // der Zeiger liegt nicht über dem Menü
  await page.keyboard.press('Shift+F10');
  await expect(menu(page)).toBeVisible();
  await item(page, 'done_ratio').focus();
  await page.keyboard.press('ArrowRight');
  const checked = submenu(page).locator('[aria-checked="true"]');
  await expect(checked).toHaveText('100 %');
  await expect(checked).toBeFocused();
  expect(await submenu(page).evaluate((box) => box.scrollHeight > box.clientHeight), 'das Untermenü rollt').toBe(true);
  const seen = async () => {
    const [row, frame] = [await checked.boundingBox(), await submenu(page).boundingBox()];
    return { above: frame.y - row.y, below: row.y + row.height - (frame.y + frame.height) };
  };
  expect((await seen()).below, '„100 %“ endet im Untermenü').toBeLessThanOrEqual(0.5);
  expect((await seen()).above, '„100 %“ beginnt im Untermenü').toBeLessThanOrEqual(0.5);

  // Zurück und noch einmal mit Enter: Auch das schon geladene Untermenü zeigt den markierten Wert.
  await page.keyboard.press('ArrowLeft');
  await expect(submenu(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(checked).toBeFocused();
  expect((await seen()).below, '„100 %“ endet im Untermenü').toBeLessThanOrEqual(0.5);
});
