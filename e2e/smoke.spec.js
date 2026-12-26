import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, nodeCount } from './helpers.js';

let errors;

test.beforeEach(async ({ page }) => {
  errors = watchErrors(page);
  await login(page);
});

test.afterEach(() => {
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Karte zeigt Projekt, Unterprojekte und Tickets', async ({ page }) => {
  await openMap(page, 'alpha');
  expect(await nodeCount(page)).toBeGreaterThanOrEqual(30);
  await expect(page.locator('g.wbs-node[data-key^="p"]')).toHaveCount(3);
  await expect(page.locator('g.wbs-node.wbs-root text.wbs-name')).toHaveText('Alpha');
  await page.screenshot({ path: 'test-results/karte-alpha.png' });
});

test('Klappen blendet einen Ast aus und bleibt nach dem Neuladen', async ({ page }) => {
  await openMap(page, 'alpha');
  const before = await nodeCount(page);
  const toggle = page.locator('g.wbs-node[data-key^="i"] .wbs-toggle').first();
  const key = await toggle.locator('xpath=ancestor::*[contains(@class,"wbs-node")][1]').getAttribute('data-key');
  await toggle.click();
  await expect.poll(() => nodeCount(page)).toBeLessThan(before);
  const collapsed = await nodeCount(page);
  await expect(page.locator(`g.wbs-node[data-key="${key}"]`)).toHaveClass(/wbs-collapsed/);

  await page.reload();
  await expect(page.locator('g.wbs-node').first()).toBeVisible();
  expect(await nodeCount(page)).toBe(collapsed);

  await page.locator(`g.wbs-node[data-key="${key}"] .wbs-toggle`).click();
  await expect.poll(() => nodeCount(page)).toBe(before);
});

test('Erledigte zeigen erhöht die Knotenzahl', async ({ page }) => {
  await openMap(page, 'alpha');
  const before = await nodeCount(page);
  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await expect.poll(() => nodeCount(page)).toBeGreaterThan(before);
  await page.locator('.wbs-toolbar input[name="show-closed"]').uncheck();
  await expect.poll(() => nodeCount(page)).toBe(before);
});

test('Betreff mit HTML erscheint als Text und wird nicht ausgeführt', async ({ page }) => {
  let dialogs = 0;
  page.on('dialog', (dialog) => { dialogs += 1; dialog.dismiss(); });
  await openMap(page, 'alpha');
  await expect(page.locator('text.wbs-subject', { hasText: '<img src=x' })).toHaveCount(1);
  await expect(page.locator('#atto-wbs img')).toHaveCount(0);
  expect(dialogs).toBe(0);
});

test('Leeres Projekt zeigt nur die Wurzel und einen Hinweis', async ({ page }) => {
  await openMap(page, 'leer');
  expect(await nodeCount(page)).toBe(1);
  await expect(page.locator('.wbs-notice')).toBeVisible();
  await expect(page.locator('.wbs-notice')).toContainText('keine Tickets');
});

test('Ticket mit fremdem Oberticket hängt am Projekt und ist markiert', async ({ page }) => {
  await openMap(page, 'alpha');
  const node = page.locator('g.wbs-node', { hasText: 'Zuarbeit zum Rahmenvertrag' });
  await expect(node).toHaveCount(1);
  await expect(node.locator('text.wbs-ext')).toContainText('↗');
});

test('Abgelaufene Sitzung zeigt eine Meldung statt einer leeren Fläche', async ({ page, context }) => {
  // Die Sitzung endet, nachdem die Seite geladen ist und bevor die Daten kommen.
  await page.route('**/atto_wbs/data', async (route) => {
    await context.clearCookies();
    await route.continue();
  });
  await page.goto('/projects/alpha/atto_wbs');
  await expect(page.locator('.wbs-notice')).toBeVisible();
  await expect(page.locator('.wbs-notice')).toContainText('angemeldet');
  expect(await nodeCount(page)).toBe(0);
  errors.length = 0; // der Browser meldet die 401-Antwort selbst als Konsolenfehler
});

test('Fehlendes Recht zeigt eine eigene Meldung', async ({ page }) => {
  await page.route('**/atto_wbs/data', (route) => route.fulfill({ status: 403, body: '' }));
  await page.goto('/projects/alpha/atto_wbs');
  await expect(page.locator('.wbs-notice')).toContainText('darfst');
  errors.length = 0;
});

test('Zoom und Einpassen', async ({ page }) => {
  await openMap(page, 'alpha');
  const zoomLabel = page.locator('.wbs-toolbar .wbs-zoom-value');
  const initial = await zoomLabel.textContent();
  const stage = page.locator('.wbs-stage');
  const box = await stage.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await expect(zoomLabel).not.toHaveText(initial);

  await page.locator('.wbs-toolbar button[name="fit"]').click();
  await expect(zoomLabel).toHaveText(initial);
  // Nach dem Einpassen liegen alle Knoten innerhalb der Kartenfläche.
  const outside = await page.evaluate(() => {
    const frame = document.querySelector('.wbs-stage').getBoundingClientRect();
    return [...document.querySelectorAll('g.wbs-node')].filter((node) => {
      const r = node.getBoundingClientRect();
      return r.left < frame.left - 1 || r.right > frame.right + 1 || r.top < frame.top - 1 || r.bottom > frame.bottom + 1;
    }).length;
  });
  expect(outside).toBe(0);
});

test('Ziehen auf der leeren Fläche verschiebt den Ausschnitt', async ({ page }) => {
  await openMap(page, 'leer');
  const root = page.locator('g.wbs-node.wbs-root');
  const before = await root.boundingBox();
  const stage = await page.locator('.wbs-stage').boundingBox();
  // rechts unten: Oben links liegt die Legende über der Fläche
  await page.mouse.move(stage.x + stage.width - 200, stage.y + stage.height - 120);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width - 100, stage.y + stage.height - 70, { steps: 5 });
  await page.mouse.up();
  const after = await root.boundingBox();
  expect(Math.round(after.x - before.x)).toBe(100);
  expect(Math.round(after.y - before.y)).toBe(50);
});

test('Redmines Projektmenü bleibt unversehrt', async ({ page }) => {
  await page.goto('/projects/alpha/issues');
  const normal = await page.locator('#main-menu').boundingBox();
  await openMap(page, 'alpha');
  const onMap = await page.locator('#main-menu').boundingBox();
  expect(onMap.height).toBe(normal.height);
  expect(onMap.y).toBe(normal.y);
  await expect(page.locator('#main-menu a.atto-wbs')).toHaveText('attoWBS');
});

// --- Nachträge aus der Prüfung von Etappe 1 ---

test('Zeichnung enthält keine Fremdtexte', async ({ page }) => {
  await openMap(page, 'alpha');
  // Der Wurzelknoten trägt genau den Projektnamen – kein „null“ oder „false“ aus leeren Bausteinen.
  await expect(page.locator('g.wbs-root > text.wbs-name')).toHaveText(['Alpha']);
  const texts = await page.locator('g.wbs-node text').allTextContents();
  expect(texts.filter((text) => /^(null|false|undefined|NaN)?$/.test(text.trim()))).toEqual([]);
  const stray = await page.locator('g.wbs-node').evaluateAll((nodes) => nodes.flatMap((node) => [...node.childNodes]
    .filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.textContent)));
  expect(stray).toEqual([]);
});

test('Antwort in unerwarteter Form endet in einer Fehlermeldung, nicht im ewigen Laden', async ({ page }) => {
  await page.route('**/atto_wbs/data', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.goto('/projects/alpha/atto_wbs');
  await expect(page.locator('.wbs-notice-error')).toHaveText('Die Karte konnte nicht geladen werden. Bitte lade die Seite neu.');
  await expect(page.locator('.wbs-notice')).not.toContainText('Karte wird geladen');
});

test('Nach einem Ladefehler werfen Schalter und Schaltflächen nichts', async ({ page }) => {
  await page.route('**/atto_wbs/data', (route) => route.fulfill({ status: 500, body: 'kaputt' }));
  await page.goto('/projects/alpha/atto_wbs');
  await expect(page.locator('.wbs-notice-error')).toBeVisible();
  errors.length = 0; // der Browser meldet die 500-Antwort selbst; ab hier darf nichts mehr kommen
  await page.locator('.wbs-toolbar input[name="show-closed"]').click();
  await page.locator('.wbs-toolbar button[name="fit"]').click();
  await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  await page.locator('svg.wbs-svg').click({ position: { x: 50, y: 50 } });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Control+z');
});

test('Text bleibt bei jeder Zoomstufe innerhalb der Karte', async ({ page }) => {
  await openMap(page, 'alpha-backend');
  const paddings = () => page.evaluate(() => {
    const zoom = document.querySelector('.wbs-viewport').getCTM().a;
    // Abstand zwischen dem rechten Ende des Inhalts (Texte, Etikett, Warnmarke) und dem rechten Kartenrand,
    // in Einheiten der Karte
    return [...document.querySelectorAll('g.wbs-issue')].map((node) => {
      const card = node.querySelector(':scope > .wbs-card').getBoundingClientRect();
      const parts = [...node.querySelectorAll(':scope > text, :scope > .wbs-label, :scope > .wbs-warn > path.wbs-warn-sign, :scope > .wbs-warn > text')];
      return (card.right - Math.max(...parts.map((part) => part.getBoundingClientRect().right))) / zoom;
    });
  });
  const check = async (label) => {
    const values = await paddings();
    expect(values.length).toBeGreaterThan(20);
    expect(Math.min(...values), `kleinster Abstand ${label}`).toBeGreaterThan(7);
    // Am weitesten vom Rand steht die Zahl neben dem Warnzeichen (geschätzt breiter, als sie ist): je nach
    // Browser 12,2 bis 13,2 – WebKit misst sie auf Bruchteile eines Pixels, Chromium rundet auf.
    expect(Math.max(...values), `größter Abstand ${label}`).toBeLessThan(14);
  };
  await check('eingepasst');
  for (const name of ['zoom-in', 'zoom-in', 'zoom-out', 'zoom-out', 'zoom-out', 'zoom-out']) {
    await page.locator(`.wbs-toolbar button[name="${name}"]`).click();
    await check(`nach ${name} (${await page.locator('.wbs-zoom-value').textContent()})`);
  }
});
