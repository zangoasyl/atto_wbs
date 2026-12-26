// Die Hinweise über der Karte bei verschiedenen Breiten: lesbar, bedienbar und nichts verdeckend.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { issues: [{ subject: 'Haupt', children: [{ subject: 'Konzept' }, { subject: 'Betrieb' }] }] });
});
test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const item = (page, text) => page.locator('.wbs-notice-item', { hasText: text });
const legendToggle = (page) => page.locator('.wbs-legend-toggle');

// Stellt das Fenster so, dass die Karte (ohne Seitenleiste) genau so breit ist.
async function stageWidth(page, width) {
  await expect(async () => {
    const [outer, inner] = await page.evaluate(() => [window.innerWidth, document.querySelector('.wbs-stage').clientWidth]);
    if (inner !== width) await page.setViewportSize({ width: outer + width - inner, height: 900 });
    expect(await page.evaluate(() => document.querySelector('.wbs-stage').clientWidth)).toBe(width);
  }).toPass();
}
async function openLegend(page, open) {
  if ((await legendToggle(page).getAttribute('aria-expanded') === 'true') !== open) await legendToggle(page).click();
  await expect(legendToggle(page)).toHaveAttribute('aria-expanded', String(open));
}
// Die Rechtecke, bezogen auf die Fläche der Karte; null, was nicht dasteht.
const boxes = (page) => page.evaluate(() => {
  const stage = document.querySelector('.wbs-stage').getBoundingClientRect();
  const boxOf = (selector) => {
    const { left, top, right, bottom, width, height } = document.querySelector(selector).getBoundingClientRect();
    return width ? { left: left - stage.left, top: top - stage.top, right: right - stage.left, bottom: bottom - stage.top, width, height } : null;
  };
  return {
    stage: { width: stage.width, height: stage.height }, notice: boxOf('.wbs-notice'), legend: boxOf('.wbs-legend'),
    minimap: boxOf('.wbs-minimap'), pending: boxOf('.wbs-pending'),
  };
});
const apart = (a, b) => !a || !b || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

async function change(page, from, to) {
  await node(page, from).click();
  await page.keyboard.press('F2');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(to);
  await page.keyboard.press('Enter');
}

// Der längste Hinweis, der im Alltag vorkommt: Ein Speichern blieb offen, die Seite ist neu geladen.
async function longNotice(page) {
  await login(page, 'alice');
  await openMap(page, project.identifier);
  await change(page, 'Betrieb', 'Wartung');
  await page.route('**/atto_wbs/apply', (route) => route.abort('connectionreset'));
  await page.route('**/atto_wbs/data*', (route) => route.abort('connectionreset'));
  await page.route('**/atto_wbs/settle', (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  await page.unroute('**/atto_wbs/data*');
  page.on('dialog', (dialog) => dialog.accept()); // die Rückfrage des Browsers beim Verlassen
  await page.reload();
  await expect(item(page, 'Wiederherstellen?')).toContainText('Antwort verloren');
  errors.length = 0; // der Browser meldet die Abbrüche selbst
  if (await page.locator('.wbs-sidebar').isVisible()) await button(page, 'details').click();
}

test('Ein langer Hinweis ist auf jeder Breite der Karte lesbar und verdeckt weder Legende noch Übersichtsfenster', async ({ page }) => {
  await longNotice(page);
  for (const width of [1400, 900, 600, 400]) {
    await stageWidth(page, width);
    for (const open of [true, false]) {
      await openLegend(page, open);
      const where = `Karte ${width} px, Legende ${open ? 'offen' : 'eingeklappt'}`;
      await expect(async () => {
        const { stage, notice, legend, minimap } = await boxes(page);
        // Neben der Legende bleibt nur der übliche Abstand frei. Wie breit sie ist, hängt von den Schriften des Browsers ab.
        const free = open && width > 480 ? width - legend.right - 24 : 280;
        expect(notice.width, `${where}: Breite`).toBeGreaterThanOrEqual(Math.min(640, free) - 1);
        expect(notice.left >= 0 && notice.right <= stage.width && notice.bottom <= stage.height, `${where}: in der Fläche`).toBe(true);
        expect(apart(notice, legend), `${where}: neben der Legende`).toBe(true);
        expect(apart(notice, minimap), `${where}: neben dem Übersichtsfenster`).toBe(true);
        expect(legend.bottom <= stage.height, `${where}: die Legende bleibt in der Fläche`).toBe(true);
      }).toPass({ timeout: 5000 });
      // Bedienbar: Nichts liegt über den Schaltflächen.
      for (const name of ['restore', 'discard-draft']) await item(page, 'Wiederherstellen?').locator(`button[name="${name}"]`).click({ trial: true });
    }
  }
  // Ist der Hinweis weg, steht die Legende wieder oben.
  await openLegend(page, true);
  await item(page, 'Wiederherstellen?').locator('button[name="discard-draft"]').click();
  await expect(page.locator('.wbs-notice')).toBeHidden();
  await expect.poll(async () => (await boxes(page)).legend.top).toBe(10);
});

// Was unter dem Mauszeiger läge, zeigte er auf die Mitte der Schaltfläche.
const reachable = (page, name) => page.evaluate((wanted) => {
  const { left, top, width, height } = document.querySelector(`.wbs-notice button[name="${wanted}"]`).getBoundingClientRect();
  return document.elementFromPoint(left + width / 2, top + height / 2)?.getAttribute('name') === wanted;
}, name);

test('Ist die Karte auch niedrig, geht der Hinweis vor: Seine Schaltflächen bleiben ohne Rollen erreichbar, der Text rollt', async ({ page }) => {
  await longNotice(page);
  await stageWidth(page, 400);
  await openLegend(page, true);
  // Platz für den Hinweis, aber nicht auch noch für das Übersichtsfenster
  await page.setViewportSize({ width: page.viewportSize().width, height: 600 });
  await expect.poll(async () => { const { notice, minimap } = await boxes(page); return apart(notice, minimap); }).toBe(false);
  for (const name of ['restore', 'discard-draft']) await expect.poll(() => reachable(page, name), name).toBe(true);
  // … und nicht einmal für den Hinweis
  await page.setViewportSize({ width: page.viewportSize().width, height: 480 });
  await expect.poll(async () => { const { notice, stage } = await boxes(page); return notice.bottom <= stage.height; }).toBe(true);
  await expect.poll(() => page.locator('.wbs-notice').evaluate((box) => box.scrollHeight > box.clientHeight)).toBe(true); // die Karte passt ihn im nächsten Bild an
  for (const name of ['restore', 'discard-draft']) await expect.poll(() => reachable(page, name), name).toBe(true);
  await page.locator('.wbs-notice').hover({ position: { x: 100, y: 30 } });
  await page.mouse.wheel(0, 400);
  for (const name of ['restore', 'discard-draft']) await expect.poll(() => reachable(page, name), name).toBe(true);
});

test('M-12: Auf dem Handy stehen Angebot und Warten übereinander: Was sofort zu tun ist, steht oben, und keine Beschriftung ragt aus ihrer Schaltfläche', async ({ page }) => {
  await longNotice(page);
  await page.unroute('**/atto_wbs/settle');
  await page.route('**/atto_wbs/settle', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"busy"}' }));
  await page.setViewportSize({ width: 390, height: 700 });
  if (!await page.locator('.wbs-sidebar').isVisible()) await button(page, 'details').click(); // so bleibt für die Karte die halbe Breite
  // Jede Schaltfläche liegt in ihrem Hinweis, und ihr Text in ihr.
  const cramped = () => page.evaluate(() => [...document.querySelectorAll('.wbs-notice button')].filter((control) => {
    const range = document.createRange();
    range.selectNodeContents(control);
    const [text, box, around] = [range, control, control.closest('.wbs-notice-item')].map((what) => what.getBoundingClientRect());
    return text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom || box.left < around.left || box.right > around.right;
  }).map((control) => control.name));
  await page.locator('.wbs-notice button[name="restore"]').click();
  await expect(item(page, 'Redmine arbeitet noch')).toHaveCount(1);
  expect(await page.locator('.wbs-notice-item').first().innerText()).toContain('Redmine arbeitet noch');
  await expect.poll(() => reachable(page, 'stop-waiting')).toBe(true);
  expect(await cramped()).toEqual([]);
  await page.locator('.wbs-notice button[name="stop-waiting"]').click();
  await expect(page.locator('.wbs-notice button[name="restore-open"]')).toHaveText('Trotzdem weiterarbeiten');
  expect(await cramped()).toEqual([]);
  for (const name of ['restore', 'restore-open', 'discard-draft']) await expect.poll(() => reachable(page, name), name).toBe(true);
});

test('Ein kurzer Hinweis steht auch auf einer schmalen Karte neben der offenen Legende: Sie bleibt, wo sie ist', async ({ page }) => {
  await login(page, 'alice');
  await openMap(page, project.identifier);
  if (await page.locator('.wbs-sidebar').isVisible()) await button(page, 'details').click();
  await stageWidth(page, 400);
  await openLegend(page, true);
  await button(page, 'fit').click();
  await change(page, 'Betrieb', 'Wartung');
  await button(page, 'save').click();
  await expect(item(page, '1 Änderung gespeichert.')).toBeVisible();
  const { notice, legend } = await boxes(page);
  expect(legend.top).toBe(10);
  expect(apart(notice, legend)).toBe(true);
});

test('Ist die Änderungsliste offen, bleibt ein langer Hinweis daneben ganz sichtbar', async ({ page }) => {
  await login(page, 'alice');
  await openMap(page, project.identifier);
  if (await page.locator('.wbs-sidebar').isVisible()) await button(page, 'details').click();
  await stageWidth(page, 900);
  await openLegend(page, true);
  await change(page, 'Betrieb', 'Wartung');
  await page.route('**/atto_wbs/apply', (route) => route.abort('connectionreset'));
  await page.route('**/atto_wbs/data*', (route) => route.abort('connectionreset'));
  await page.route('**/atto_wbs/settle', (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0; // der Browser meldet die Abbrüche selbst
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toBeVisible();
  await expect(async () => {
    const { notice, legend, pending } = await boxes(page);
    expect(apart(notice, pending), 'neben der Änderungsliste').toBe(true);
    expect(apart(notice, legend), 'neben der Legende').toBe(true);
    expect(notice.width).toBeGreaterThanOrEqual(280);
  }).toPass({ timeout: 5000 });
});
