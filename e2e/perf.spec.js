// Geschwindigkeit (Etappe 8): Laden, Zeichnen, Ziehen, Zoomen und Speichern bei 500 und 2.000 Tickets.
// Läuft nur mit ATTO_WBS_PERF=1 gegen die Projekte last-500 und last-2000 (dev/seed 500, dev/seed 2000).
import { test, expect } from '@playwright/test';
import { login, ROOT } from './helpers.js';

test.skip(!process.env.ATTO_WBS_PERF, 'läuft nur mit ATTO_WBS_PERF=1');

// Schwellen in Millisekunden.
const CASES = [
  { project: 'last-500', drawn: 2500, redraw: 100, frame: 34, saveLayout: 3000 },
  { project: 'last-2000', drawn: 8000, redraw: 400, frame: 100, saveLayout: 10000 },
];

const round = (value) => Math.round(value * 10) / 10;
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);

// Zeichnet die Dauer jedes Bilds auf, solange action läuft. → { mean, worst, frames }
async function frameTimes(page, action) {
  await page.evaluate(() => {
    window.wbsFrames = [];
    let last = performance.now();
    const tick = (now) => {
      window.wbsFrames.push(now - last);
      last = now;
      window.wbsFrameTimer = requestAnimationFrame(tick);
    };
    window.wbsFrameTimer = requestAnimationFrame(tick);
  });
  await action();
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.wbsFrameTimer);
    return window.wbsFrames.slice(1);
  });
  const sum = frames.reduce((a, b) => a + b, 0);
  return { mean: round(sum / Math.max(1, frames.length)), worst: round(Math.max(0, ...frames)), frames: frames.length };
}

// Eine Bedienung, die neu zeichnet: Dauer bis das nächste Bild steht.
const redrawTime = (page, selector) => page.evaluate(async (target) => {
  const element = document.querySelector(target);
  const start = performance.now();
  element.click();
  const sync = performance.now() - start;
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  return { sync, painted: performance.now() - start };
}, selector);

for (const limits of CASES) {
  test(`Geschwindigkeit: ${limits.project}`, async ({ page }) => {
    test.setTimeout(600000);
    const result = { project: limits.project };
    // Gemessen wird der schwerste Fall: alles aufgeklappt, auch die erledigten Tickets gezeigt.
    // (Große Karten beginnen sonst bis Ebene 2 aufgeklappt.)
    await page.addInitScript(() => {
      const original = Storage.prototype.getItem;
      Storage.prototype.getItem = function getItem(key) {
        if (String(key).startsWith('attoWbs:')) return JSON.stringify({ collapsed: [], showClosed: true });
        return original.call(this, key);
      };
    });
    await login(page, 'alice');
    const mapUrl = `${ROOT}/projects/${limits.project}/atto_wbs`;

    // 1. Der Datenendpunkt allein (dreimal, der beste Wert).
    const times = [];
    for (let i = 0; i < 3; i += 1) {
      const askedAt = Date.now();
      const response = await page.request.get(`${mapUrl}/data`);
      expect(response.ok()).toBe(true);
      const data = await response.json();
      times.push(Date.now() - askedAt);
      result.issues = data.issues.length;
      result.bytes = (await response.body()).length;
    }
    result.dataMs = Math.min(...times);

    // 2. Vom Aufruf bis zur gezeichneten Karte.
    let start = Date.now();
    await page.goto(mapUrl);
    await expect(page.locator('g.wbs-node').first()).toBeVisible();
    result.drawnMs = Date.now() - start;

    await expect(page.locator('.wbs-toolbar input[name="show-closed"]')).toBeChecked();
    await button(page, 'fit').click();
    result.nodes = await page.locator('g.wbs-node').count();
    expect(result.nodes, 'alle Tickets sind gezeichnet').toBeGreaterThan(result.issues);
    result.zoomAfterFit = await page.locator('.wbs-zoom-value').textContent();

    // „Einpassen“ zeigt die ganze Karte: Jede Karte liegt in der Fläche.
    result.outside = await page.evaluate(() => {
      const area = document.querySelector('.wbs-stage').getBoundingClientRect();
      return [...document.querySelectorAll('g.wbs-node > rect.wbs-card')].filter((item) => {
        const box = item.getBoundingClientRect();
        return box.left < area.left - 1 || box.top < area.top - 1 || box.right > area.right + 1 || box.bottom > area.bottom + 1;
      }).length;
    });

    // 3. Neuzeichnen der ganzen Karte (Erledigte aus und wieder an).
    const off = await redrawTime(page, '.wbs-toolbar input[name="show-closed"]');
    const on = await redrawTime(page, '.wbs-toolbar input[name="show-closed"]');
    result.redrawMs = round(Math.max(off.painted, on.painted));
    result.redrawSyncMs = round(Math.max(off.sync, on.sync));

    // 4. Zoomen mit dem Mausrad.
    const stage = await page.locator('.wbs-stage').boundingBox();
    const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    await page.mouse.move(middle.x, middle.y);
    result.zoom = await frameTimes(page, async () => {
      for (let i = 0; i < 30; i += 1) await page.mouse.wheel(0, -120);
      for (let i = 0; i < 30; i += 1) await page.mouse.wheel(0, 120);
    });

    // 5. Verschieben des Ausschnitts.
    result.pan = await frameTimes(page, async () => {
      await page.mouse.move(stage.x + 8, stage.y + stage.height - 8);
      await page.mouse.down();
      await page.mouse.move(stage.x + 300, stage.y + stage.height - 200, { steps: 60 });
      await page.mouse.up();
    });
    await button(page, 'fit').click();

    // 6. Einen Hauptast ziehen (mit seinem ganzen Ast) – bei lesbarer Größe.
    for (let i = 0; i < 40 && Number.parseInt(await page.locator('.wbs-zoom-value').textContent(), 10) < 50; i += 1) await button(page, 'zoom-in').click();
    const card = page.locator('g.wbs-issue > rect.wbs-card').first();
    await card.scrollIntoViewIfNeeded().catch(() => {});
    const visible = await page.evaluate(() => {
      const area = document.querySelector('.wbs-stage').getBoundingClientRect();
      const cards = [...document.querySelectorAll('g.wbs-issue > rect.wbs-card')].map((item) => item.getBoundingClientRect())
        .filter((rect) => rect.left > area.left + 40 && rect.right < area.right - 40 && rect.top > area.top + 40 && rect.bottom < area.bottom - 40);
      const box = cards[Math.floor(cards.length / 2)];
      return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
    });
    expect(visible, 'ein Ticket liegt im Ausschnitt').not.toBeNull();
    result.drag = await frameTimes(page, async () => {
      await page.mouse.move(visible.x, visible.y);
      await page.mouse.down();
      await page.mouse.move(visible.x + 20, visible.y + 10, { steps: 4 });
      await page.mouse.move(visible.x + 260, visible.y + 140, { steps: 60 });
      await page.keyboard.press('Escape'); // abbrechen: nichts ändert sich
      await page.mouse.up();
    });

    // 7. Anordnung speichern: ein Platz für jedes geladene Ticket in einer Anfrage (über die Schnittstelle der Karte).
    result.saveLayout = await page.evaluate(async () => {
      const app = document.querySelector('.wbs-app');
      const json = async (url, options) => (await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' }, ...options })).json();
      const data = await json(app.dataset.dataUrl);
      const nodes = {};
      for (const issue of data.issues) {
        nodes[`i${issue.id}`] = { parent: issue.parent_id ? `i${issue.parent_id}` : `p${issue.project_id}`, rank: issue.id % 50 };
      }
      const { token } = await json(app.dataset.tokenUrl);
      const post = async (body) => {
        const sentAt = performance.now();
        const response = await fetch(app.dataset.applyUrl, {
          method: 'POST', credentials: 'same-origin',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify(body),
        });
        const reply = await response.json();
        return { ms: Math.round(performance.now() - sentAt), status: response.status, layout: reply.layout?.status ?? null, saved: reply.layout?.saved ?? null };
      };
      const all = await post({ save: window.crypto.randomUUID(), changes: [], layout: { nodes } });
      // Aufräumen: die Plätze wieder löschen.
      const clear = await post({ save: window.crypto.randomUUID(), changes: [], layout: { nodes: Object.fromEntries(Object.keys(nodes).map((key) => [key, null])) } });
      return { count: Object.keys(nodes).length, all, clear };
    });

    console.log(`PERF ${JSON.stringify(result)}`);

    expect.soft(result.drawnMs, 'Karte gezeichnet').toBeLessThanOrEqual(limits.drawn);
    expect.soft(result.redrawMs, 'Neuzeichnung').toBeLessThanOrEqual(limits.redraw);
    expect.soft(result.zoom.mean, 'Zoomen, Mittel je Bild').toBeLessThanOrEqual(limits.frame);
    expect.soft(result.pan.mean, 'Verschieben, Mittel je Bild').toBeLessThanOrEqual(limits.frame);
    expect.soft(result.drag.mean, 'Ziehen, Mittel je Bild').toBeLessThanOrEqual(limits.frame);
    expect.soft(result.saveLayout.all.status, 'Anordnung speichern').toBe(200);
    expect.soft(result.saveLayout.all.ms, 'Anordnung speichern').toBeLessThanOrEqual(limits.saveLayout);
    expect.soft(result.outside, 'Karten außerhalb der Fläche nach „Einpassen“').toBe(0);
  });
}
