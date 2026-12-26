// Präsentation (Etappe 7): die Karte im Vollbild Schritt für Schritt.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, createQuery } from './helpers.js';

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb', children: [{ subject: 'Wartung' }] },
  { subject: 'Lager' },
];

let project;
let errors;

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice', target = project) => {
  await login(page, user);
  await openMap(page, target.identifier);
};
const app = (page) => page.locator('.wbs-app');
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const dialog = (page) => page.locator('dialog.wbs-present-dialog');
const present = (page) => page.locator('.wbs-present');
const position = (page) => page.locator('.wbs-present-position');
const title = (page) => page.locator('.wbs-present-title');
const zoomText = (page) => page.locator('.wbs-zoom-value').textContent();

async function start(page, depth = null) {
  await button(page, 'present').click();
  await expect(dialog(page)).toBeVisible();
  if (depth) await dialog(page).locator(`input[name="depth"][value="${depth}"]`).check();
  await dialog(page).locator('button[name="confirm"]').click();
  await expect(app(page)).toHaveClass(/wbs-presenting/);
}
// Liegen alle diese Knoten ganz in der Fläche – über der Leiste der Präsentation?
async function expectInView(page, subjects) {
  await expect(async () => {
    const stage = await page.locator('.wbs-stage').boundingBox();
    const bar = await page.locator('.wbs-present-bar').boundingBox();
    for (const subject of subjects) {
      const box = await node(page, subject).locator('rect.wbs-card').first().boundingBox();
      expect(box.x >= stage.x && box.y >= stage.y && box.x + box.width <= stage.x + stage.width && box.y + box.height <= bar.y, `${subject} ist ganz zu sehen`).toBe(true);
    }
  }).toPass({ timeout: 5000 });
}

test('Die Präsentation geht die Karte Schritt für Schritt durch: Gesamtbild, dann jeder Hauptast für sich', async ({ page }) => {
  await open(page);
  await start(page);
  // Bedienelemente sind weg, die Tafel nennt das Gesamtbild.
  for (const selector of ['.wbs-toolbar', '.wbs-legend', '.wbs-minimap', 'aside.wbs-sidebar']) await expect(page.locator(selector).first()).toBeHidden();
  await expect(present(page)).toBeVisible();
  // Klappknöpfe aufgeklappter Äste sind Bedienelemente: In der Präsentation fehlen sie.
  await expect(node(page, 'Konzept').locator('.wbs-toggle')).toBeHidden();
  // Die Karte füllt das Fenster.
  const stage = await page.locator('.wbs-stage').boundingBox();
  // Gemessen am Fenster, wie es jetzt ist: Im Vollbild ist es so groß wie der Bildschirm – und der ist
  // nicht in jedem Browser so groß wie das Fenster davor (Firefox ohne Fenster: 1366 × 768).
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  expect(stage.x).toBeLessThan(2);
  expect(stage.y).toBeLessThan(2);
  expect(stage.width).toBeGreaterThan(viewport.width - 4);
  expect(stage.height).toBeGreaterThan(viewport.height - 4);
  await expect(title(page)).toHaveText('Haupt');
  await expect(position(page)).toHaveText('1 / 4');
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
  await expectInView(page, ['Haupt', 'Konzept', 'Skizze', 'Betrieb', 'Lager']);
  await expect(page.locator('button[name="present-prev"]')).toBeDisabled();

  // Der erste Hauptast: eingepasst, der Rest blass, die Tafel mit seinen Summen.
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('2 / 4');
  await expect(title(page)).toContainText('Konzept');
  await expect(page.locator('.wbs-present-lines')).toContainText(/\d von \d offen/);
  for (const subject of ['Konzept', 'Entwurf', 'Skizze', 'Abnahme']) await expect(node(page, subject)).not.toHaveClass(/wbs-dim/);
  for (const subject of ['Betrieb', 'Wartung', 'Lager']) await expect(node(page, subject)).toHaveClass(/wbs-dim/);
  await expectInView(page, ['Konzept', 'Entwurf', 'Skizze', 'Abnahme']);

  await page.keyboard.press('Space');
  await expect(title(page)).toContainText('Betrieb');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-dim/);
  await page.keyboard.press('ArrowLeft');
  await expect(title(page)).toContainText('Konzept');
  await page.keyboard.press('End');
  await expect(position(page)).toHaveText('4 / 4');
  await expect(title(page)).toContainText('Lager');
  await expect(page.locator('button[name="present-next"]')).toBeDisabled();
  await page.keyboard.press('ArrowRight'); // am Ende bleibt es stehen
  await expect(position(page)).toHaveText('4 / 4');
  await page.keyboard.press('Home');
  await expect(position(page)).toHaveText('1 / 4');

  // Auch mit der Maus: Klick auf die Karte blättert weiter, die Schaltflächen vor und zurück.
  await page.locator('.wbs-stage').click({ position: { x: 300, y: 40 } });
  await expect(position(page)).toHaveText('2 / 4');
  await page.locator('button[name="present-next"]').click();
  await expect(position(page)).toHaveText('3 / 4');
  await page.locator('button[name="present-prev"]').click();
  await expect(position(page)).toHaveText('2 / 4');
});

test('Währenddessen lässt sich nichts ändern, und danach ist die Karte wie vorher', async ({ page }) => {
  await open(page);
  await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  await node(page, 'Lager').click();
  const zoom = await zoomText(page);
  const before = await node(page, 'Lager').locator('rect.wbs-card').first().boundingBox();

  await start(page);
  await page.keyboard.press('ArrowRight');
  for (const key of ['Delete', 'Tab', 'F2', 'f', 'i', 'm', 'Control+a']) await page.keyboard.press(key);
  await expect(page.locator('input.wbs-editor')).toHaveCount(0);
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(page).not.toHaveURL(/#focus/);
  await page.locator('.wbs-stage').click({ button: 'right', position: { x: 300, y: 300 } });
  await expect(page.locator('.wbs-menu')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(present(page)).toBeHidden();
  await expect(page.locator('.wbs-toolbar')).toBeVisible();
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
  expect(await zoomText(page)).toBe(zoom);
  const after = await node(page, 'Lager').locator('rect.wbs-card').first().boundingBox();
  expect(Math.abs(after.x - before.x)).toBeLessThan(1.5);
  expect(Math.abs(after.y - before.y)).toBeLessThan(1.5);
  await expect(node(page, 'Lager')).toHaveClass(/wbs-selected/); // die Auswahl ist geblieben
  await expect(button(page, 'save')).toBeDisabled();
  await expect(page.locator('svg.wbs-svg')).toBeFocused();

  // Auch die Schaltfläche beendet.
  await start(page);
  await page.locator('button[name="present-close"]').click();
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
});

test('Verlässt der Browser das Vollbild, endet die Präsentation, und der Ausschnitt ist wie vorher', async ({ page }) => {
  await open(page);
  await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  const zoom = await zoomText(page);
  const before = await node(page, 'Lager').locator('rect.wbs-card').first().boundingBox();

  await start(page);
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('wbs-app') ?? false)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(node(page, 'Lager')).toHaveClass(/wbs-dim/);
  // Was der Browser bei Esc im Vollbild tut.
  await page.evaluate(() => document.exitFullscreen());

  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(page.locator('.wbs-toolbar')).toBeVisible();
  await expect(page.locator('g.wbs-node.wbs-dim')).toHaveCount(0);
  await expect.poll(() => zoomText(page)).toBe(zoom);
  await expect(async () => {
    const after = await node(page, 'Lager').locator('rect.wbs-card').first().boundingBox();
    expect(Math.abs(after.x - before.x)).toBeLessThan(1.5);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1.5);
  }).toPass({ timeout: 5000 });
});

test('„Bis Ebene 2“ nimmt die Äste darunter dazu; die Wahl ist beim nächsten Mal vorgewählt', async ({ page }) => {
  await open(page);
  await button(page, 'present').click();
  await expect(dialog(page).locator('input[name="depth"][value="1"]')).toBeChecked();
  await page.keyboard.press('Escape'); // abgebrochen: keine Präsentation
  await expect(dialog(page)).toHaveCount(0);
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);

  await start(page, 2);
  await expect(position(page)).toHaveText('1 / 5'); // Haupt, Konzept, Entwurf, Betrieb, Lager
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toContainText('Entwurf');
  for (const subject of ['Entwurf', 'Skizze']) await expect(node(page, subject)).not.toHaveClass(/wbs-dim/);
  for (const subject of ['Konzept', 'Abnahme', 'Lager']) await expect(node(page, subject)).toHaveClass(/wbs-dim/);
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await button(page, 'present').click();
  await expect(dialog(page).locator('input[name="depth"][value="2"]')).toBeChecked();
});

test('Zugeklappte Äste bleiben zugeklappt; eine Karte ohne Tickets hat nur das Gesamtbild', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').locator('.wbs-toggle').click();
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await start(page, 3);
  await expect(position(page)).toHaveText('1 / 4'); // unter dem zugeklappten Konzept gibt es keine Schritte
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toContainText('Konzept');
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const empty = await createProject(request, { name: 'Leer' });
  try {
    await openMap(page, empty.identifier);
    await start(page);
    await expect(position(page)).toHaveText('1 / 1');
    await expect(title(page)).toHaveText('Leer');
    await page.keyboard.press('ArrowRight');
    await expect(position(page)).toHaveText('1 / 1');
    await page.keyboard.press('Escape');
    await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  } finally {
    await deleteProject(request, empty.id);
  }
});

// --- Befunde der Abschlussprüfung ---

test('Auch über die Kontextmenü-Taste und Umschalt+F10 öffnet sich in der Präsentation kein Menü', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await start(page);
  for (const key of ['ContextMenu', 'Shift+F10']) {
    await page.keyboard.press(key);
    await expect(page.locator('.wbs-menu')).toHaveCount(0);
  }
  // Was die Taste auslöst, wenn der Browser sie nicht abfängt: ein contextmenu-Ereignis am fokussierten Element.
  await page.evaluate(() => document.querySelector('svg.wbs-svg').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })));
  await page.evaluate(() => document.querySelector('g.wbs-node').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 })));
  await expect(page.locator('.wbs-menu')).toHaveCount(0);
  await expect(page.locator('input.wbs-editor')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(page.locator('.wbs-menu')).toHaveCount(0); // auch danach steht keines da
  await expect(button(page, 'save')).toBeDisabled();
  // Außerhalb der Präsentation öffnet die Taste das Menü wie bisher.
  await page.keyboard.press('ContextMenu');
  await expect(page.locator('.wbs-menu')).toHaveCount(1);
});

test('Strg+Z und Strg+Y lassen eine offene Änderung während der Präsentation in Ruhe', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click();
  await page.keyboard.press('F2');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Halle');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Halle')).toHaveClass(/wbs-changed/);

  await start(page);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(node(page, 'Halle')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
});

test('Nach der Präsentation im Vollbild ist die Karte so hoch wie vorher', async ({ page }) => {
  await open(page);
  const height = () => app(page).evaluate((element) => element.getBoundingClientRect().height);
  const before = await height();

  for (const end of ['esc', 'button']) {
    await start(page);
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('wbs-app') ?? false)).toBe(true);
    // Beim Verlassen des Vollbilds meldet der Browser erst die neue Fenstergröße, dann das Ende des Vollbilds.
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    if (end === 'esc') await page.evaluate(() => document.exitFullscreen());
    else await page.locator('button[name="present-close"]').click();
    await expect(app(page)).not.toHaveClass(/wbs-presenting/);
    await expect.poll(() => page.evaluate(() => document.fullscreenElement == null)).toBe(true);
    await expect.poll(height, { message: `Höhe nach dem Ende (${end})` }).toBe(before);
  }
  // Die Unterkante der Karte liegt im Fenster.
  const box = await app(page).boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
});

test('Endet die Präsentation, bevor das Vollbild steht, bleibt die Karte nicht im Vollbild zurück', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click(); // eine Bedienung: Der Browser erlaubt danach das Vollbild
  // Das Vollbild kommt an, ohne dass (noch) präsentiert wird.
  await page.evaluate(() => document.querySelector('.wbs-app').requestFullscreen());
  await expect.poll(() => page.evaluate(() => document.fullscreenElement == null)).toBe(true);
  await expect(page.locator('.wbs-toolbar')).toBeVisible();
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('„Zurück“ des Browsers während der Präsentation beendet sie; die andere Sicht steht danach eingepasst da', async ({ page }) => {
  await open(page);
  // Fokus auf einen Ast: Die Adresse merkt ihn sich, „Zurück“ führt zur ganzen Karte.
  await node(page, 'Konzept').dblclick();
  await expect(node(page, 'Betrieb')).toHaveCount(0);
  await start(page);
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('2 / 3');

  await page.goBack();
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(present(page)).toBeHidden();
  // Die ganze Karte steht da, und alles ist zu sehen – nicht der Ausschnitt des Asts von vorhin.
  for (const subject of ['Konzept', 'Skizze', 'Betrieb', 'Wartung', 'Lager']) {
    await expect(node(page, subject)).toBeInViewport({ ratio: 1 });
  }
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-dim/);
});

test('Die Schaltflächen der Leiste sind mit Tab erreichbar und mit der Tastatur bedienbar; der Stand gehört zur Ansage', async ({ page }) => {
  await open(page);
  await start(page);
  // Die Ansage (role=status) nennt Ast und Stand.
  await expect(page.locator('.wbs-present-panel[role="status"]')).toContainText('Schritt 1 von 4');
  await expect(position(page)).toHaveAttribute('aria-hidden', 'true'); // „1 / 4“ ist nur fürs Auge

  // Tab wandert durch die Leiste und bleibt in der Präsentation. „Zurück“ ruht im ersten Schritt.
  await page.keyboard.press('Tab');
  await expect(page.locator('button[name="present-next"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(position(page)).toHaveText('2 / 4');
  await expect(page.locator('button[name="present-next"]')).toBeFocused(); // die Schaltfläche behält den Fokus
  await expect(page.locator('.wbs-present-panel[role="status"]')).toContainText('Schritt 2 von 4');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('button[name="present-prev"]')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(position(page)).toHaveText('1 / 4');
  // Die Pfeiltasten blättern weiter, wo auch immer der Fokus steht.
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('2 / 4');
  // Von der letzten Schaltfläche führt Tab zurück zur Karte, nicht hinaus.
  await page.locator('button[name="present-close"]').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('svg.wbs-svg')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('button[name="present-close"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
});

// --- Abschlussprüfung nach Etappe 9 ---

test('Sperrt ein Tastenkürzel die Schaltfläche, die den Fokus hat, geht der Fokus zur Karte, und die Tasten wirken weiter', async ({ page }) => {
  await open(page);
  await start(page);
  const next = page.locator('button[name="present-next"]');
  const prev = page.locator('button[name="present-prev"]');
  const map = page.locator('svg.wbs-svg');

  // Fokus auf „Weiter“, dann Ende: Im letzten Schritt ruht „Weiter“ – der Fokus stünde sonst nirgends.
  await page.keyboard.press('Tab');
  await expect(next).toBeFocused();
  await page.keyboard.press('End');
  await expect(position(page)).toHaveText('4 / 4');
  await expect(next).toBeDisabled();
  await expect(map).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('3 / 4');

  // Fokus auf „Zurück“: Solange die Schaltfläche bedienbar bleibt, behält sie ihn auch beim Blättern per Kürzel.
  await page.keyboard.press('Tab');
  await expect(prev).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(position(page)).toHaveText('2 / 4');
  await expect(prev).toBeFocused();
  // Pos1: Im ersten Schritt ruht „Zurück“. Die Leertaste gehört danach wieder der Karte und blättert weiter.
  await page.keyboard.press('Home');
  await expect(position(page)).toHaveText('1 / 4');
  await expect(prev).toBeDisabled();
  await expect(map).toBeFocused();
  await page.keyboard.press('Space');
  await expect(position(page)).toHaveText('2 / 4');

  // Ebenso Schritt für Schritt mit dem Pfeil – und mit der Schaltfläche selbst (Enter).
  await page.keyboard.press('Shift+Tab'); // Karte → Schließen
  await page.keyboard.press('Shift+Tab');
  await expect(next).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('3 / 4');
  await expect(next).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(position(page)).toHaveText('4 / 4');
  await expect(map).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(prev).toBeFocused();
  for (const step of ['3 / 4', '2 / 4', '1 / 4']) {
    await page.keyboard.press('Enter');
    await expect(position(page)).toHaveText(step);
  }
  await expect(map).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
});

// Startet die Präsentation, während die Treffer einer gespeicherten Abfrage noch laden („nur Treffer“):
// Gezeigt wird solange nur ein neu angelegtes Ticket. → answer(): Die Treffer kommen – „Ganz neu“ gehört
// nicht dazu, sein Schritt steht nicht mehr da.
async function startWhileQueryLoads(page) {
  await login(page, 'alice');
  const queryId = await createQuery(page, project.identifier, 'Nur Lager', 'subject', '~', ['Lager']);
  await openMap(page, project.identifier);
  // Die Antwort der Abfrage lässt auf sich warten.
  let answer;
  const asked = new Promise((resolve) => { answer = resolve; });
  await page.route('**/atto_wbs/query*', async (route) => {
    await asked;
    await route.continue();
  });
  await page.locator('.wbs-toolbar button[name="filter"]').click();
  const panel = page.locator('.wbs-toolbar div.wbs-filter');
  await panel.locator('input[name="filter-mode"][value="only"]').check();
  await panel.locator('select[name="filter-query"]').selectOption(String(queryId));
  await page.keyboard.press('Escape');
  // Solange die Treffer fehlen, zeigt „nur Treffer“ kein Ticket – ein neu angelegtes bleibt aber stehen.
  await expect(node(page, 'Lager')).toHaveCount(0);
  await node(page, 'Haupt').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Ganz neu');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Ganz neu')).toBeVisible();

  await start(page);
  await expect(position(page)).toHaveText('1 / 2');
  return answer;
}

test('Endet die Präsentation, weil ein Schritt nicht mehr dasteht, gehört der Fokus wieder der Karte', async ({ page }) => {
  const answer = await startWhileQueryLoads(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('button[name="present-next"]')).toBeFocused();
  // Die Treffer kommen: Die Präsentation endet.
  answer();
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(node(page, 'Lager')).toBeVisible();
  await expect(node(page, 'Ganz neu')).toHaveCount(0);
  await expect(page.locator('svg.wbs-svg')).toBeFocused();
});

// --- Offene Punkte nach der Nacharbeit ---

const notice = (page) => page.locator('.wbs-app .wbs-notice');
const GONE = 'Die Präsentation wurde beendet: Die Karte zeigt nicht mehr alles, was vorgeführt werden sollte.';

test('Endet die Präsentation, weil ein Schritt nicht mehr dasteht, sagt die Karte, warum – bis zur nächsten Präsentation', async ({ page }) => {
  const answer = await startWhileQueryLoads(page);
  await expect(notice(page)).not.toContainText('Die Präsentation');
  answer();
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  const told = notice(page).locator('.wbs-notice-item', { hasText: GONE });
  await expect(told).toBeVisible();
  await expect(told.locator('button[name="dismiss"]')).toBeVisible(); // lässt sich schließen

  // Die nächste Präsentation räumt den Hinweis weg; wer sie selbst beendet, braucht keinen.
  await start(page);
  await expect(notice(page)).not.toContainText('Die Präsentation');
  await page.keyboard.press('Escape');
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect(notice(page)).not.toContainText('Die Präsentation');
});

test('Endet die Präsentation ohne Vollbild von selbst, passt die Karte danach wieder ins Fenster', async ({ page }) => {
  // Der Browser gewährt kein Vollbild: Die Präsentation läuft in der Seite.
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('Vollbild verweigert'));
  });
  const answer = await startWhileQueryLoads(page);
  // Währenddessen wird das Fenster niedriger; das Anpassen an die Fensterhöhe ruht solange.
  const size = page.viewportSize();
  await page.setViewportSize({ width: size.width, height: size.height - 200 });
  answer();
  await expect(app(page)).not.toHaveClass(/wbs-presenting/);
  await expect.poll(async () => {
    const box = await app(page).boundingBox();
    return box.y + box.height <= page.viewportSize().height;
  }, { message: 'Die Unterkante der Karte liegt im Fenster' }).toBe(true);
});

test('Steht der Fokus außerhalb der Runde, führt Umschalt+Tab zur letzten Schaltfläche und Tab zur Karte', async ({ page }) => {
  await open(page);
  await start(page);
  await page.keyboard.press('ArrowRight'); // im zweiten Schritt sind alle drei Schaltflächen bedienbar
  const nowhere = () => page.evaluate(() => document.activeElement === document.body);
  // Ein Klick in den Text der Leiste blättert nicht – und nimmt der Karte den Fokus.
  await title(page).click();
  await expect(position(page)).toHaveText('2 / 4');
  expect(await nowhere()).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('button[name="present-close"]')).toBeFocused();

  await title(page).click();
  expect(await nowhere()).toBe(true);
  await page.keyboard.press('Tab');
  await expect(page.locator('svg.wbs-svg')).toBeFocused();
});
