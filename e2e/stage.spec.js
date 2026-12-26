// Die Zeichnung (svg) trägt die Größe der Fläche in festen Pixeln. Mit „100 %“ ordnet der Browser bei jeder
// Änderung außerhalb der Zeichnung (Zoomanzeige, Übersichtsfenster, Hinweis am Zeiger) alle Knoten neu an –
// bei 2.000 Tickets kostet das je Schritt über 100 ms (docs/geschwindigkeit.md).
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors } from './helpers.js';

const sizes = (page) => page.evaluate(() => {
  const stage = document.querySelector('.wbs-stage');
  const svg = stage.querySelector('svg.wbs-svg');
  const round = (rect) => [rect.left, rect.top, rect.width, rect.height].map((value) => Math.round(value * 10) / 10);
  return {
    stage: round(stage.getBoundingClientRect()),
    svg: round(svg.getBoundingClientRect()),
    style: [svg.style.width, svg.style.height],
    wanted: [`${stage.clientWidth}px`, `${stage.clientHeight}px`],
  };
});

async function expectInStep(page) {
  await expect.poll(async () => {
    const now = await sizes(page);
    return JSON.stringify([now.svg, now.style]) === JSON.stringify([now.stage, now.wanted]);
  }, { message: 'die Zeichnung deckt die Fläche und trägt ihre Größe in Pixeln' }).toBe(true);
  return sizes(page);
}

const outside = (page) => page.evaluate(() => {
  const stage = document.querySelector('.wbs-stage').getBoundingClientRect();
  return [...document.querySelectorAll('g.wbs-node > rect.wbs-card')].filter((card) => {
    const box = card.getBoundingClientRect();
    return box.left < stage.left - 1 || box.top < stage.top - 1 || box.right > stage.right + 1 || box.bottom > stage.bottom + 1;
  }).length;
});

test('Die Zeichnung trägt die Größe der Fläche in festen Pixeln und folgt ihr bei Fenster und Seitenleiste', async ({ page }) => {
  const errors = watchErrors(page);
  await login(page, 'alice');
  await openMap(page, 'alpha');

  const first = await expectInStep(page);
  expect(first.style[0]).toMatch(/^\d+px$/);
  expect(first.style[1]).toMatch(/^\d+px$/);

  // Kleineres Fenster: Die Zeichnung schrumpft mit, „Einpassen“ rechnet mit der neuen Größe.
  await page.setViewportSize({ width: 1100, height: 700 });
  const small = await expectInStep(page);
  expect(small.stage[2]).toBeLessThan(first.stage[2]);
  expect(small.stage[3]).toBeLessThan(first.stage[3]);
  await page.locator('.wbs-toolbar button[name="fit"]').click();
  expect(await outside(page), 'nach „Einpassen“ liegt jede Karte in der Fläche').toBe(0);

  // Seitenleiste zu: Die Fläche wird breiter, die Zeichnung auch.
  const details = page.locator('.wbs-toolbar button[name="details"]');
  const wasOpen = await page.locator('aside.wbs-sidebar').isVisible();
  await details.click();
  const toggled = await expectInStep(page);
  if (wasOpen) expect(toggled.stage[2]).toBeGreaterThan(small.stage[2]);
  else expect(toggled.stage[2]).toBeLessThan(small.stage[2]);
  await page.locator('.wbs-toolbar button[name="fit"]').click();
  expect(await outside(page)).toBe(0);

  // Größeres Fenster: wieder mit.
  await page.setViewportSize({ width: 1440, height: 900 });
  const large = await expectInStep(page);
  expect(large.stage[3]).toBeGreaterThan(small.stage[3]);
  expect(errors).toEqual([]);
});

test('Die Schaltflächen + und − zoomen um die Mitte der freien Fläche: Nach „Einpassen“ bleibt die Karte, wo sie ist', async ({ page }) => {
  await login(page, 'alice');
  await openMap(page, 'alpha');
  await expect(page.locator('.wbs-legend')).toBeVisible(); // die Legende nimmt links Platz weg
  // Ohne Übersichtsfenster: Läge die Karte darunter, rückte „Einpassen“ sie nach oben – aus der Mitte.
  if (await page.locator('.wbs-minimap').isVisible()) await page.locator('.wbs-toolbar button[name="minimap"]').click();
  await expect(page.locator('.wbs-minimap')).toBeHidden();
  await page.locator('.wbs-toolbar button[name="fit"]').click();
  const middle = () => page.evaluate(() => {
    const box = document.querySelector('g.wbs-nodes').getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  const before = await middle();
  const zoomValue = page.locator('.wbs-zoom-value');
  const zoomBefore = Number.parseInt(await zoomValue.textContent(), 10);
  for (let i = 0; i < 4; i += 1) await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  expect(Number.parseInt(await zoomValue.textContent(), 10)).toBeGreaterThan(zoomBefore);
  const after = await middle();
  expect(Math.abs(after.x - before.x), `Mitte waagerecht: ${before.x} → ${after.x}`).toBeLessThan(2);
  expect(Math.abs(after.y - before.y), `Mitte senkrecht: ${before.y} → ${after.y}`).toBeLessThan(2);
  // Mit der Tastatur genauso.
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  const keyed = await middle();
  expect(Math.abs(keyed.x - before.x)).toBeLessThan(2);
  expect(Math.abs(keyed.y - before.y)).toBeLessThan(2);
});
