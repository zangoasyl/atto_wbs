// Werkzeugleiste (Etappe 8): Bei 1440, 1280 und 1024 px Breite liegt alles in der Leiste, nichts
// überlappt, und Gruppen brechen als Ganzes um.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Leiste', issues: [{ subject: 'Konzept', children: [{ subject: 'Entwurf' }] }, { subject: 'Betrieb' }] });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// Misst die Leiste: ihre Gruppen und alles Bedienbare darin.
const measure = (page) => page.evaluate(() => {
  const bar = document.querySelector('.wbs-toolbar');
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const rect = (element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  };
  const name = (element) => element.getAttribute('name') || element.className || element.localName;
  const controls = [...bar.querySelectorAll('button, select, input, a')].filter(visible).filter((element) => !element.closest('[hidden]'));
  // Die innersten Gruppen sind die Einheiten, die beisammen bleiben.
  const groups = [...bar.querySelectorAll('.wbs-group')].filter((group) => visible(group) && !group.querySelector('.wbs-group'));
  return {
    bar: rect(bar), barScroll: [bar.scrollWidth, bar.clientWidth],
    page: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    controls: controls.map((element) => ({ name: name(element), ...rect(element) })),
    groups: groups.map((group) => {
      const inside = [...group.querySelectorAll('button, select, input')].filter(visible);
      return { name: name(group), ...rect(group), rows: [...new Set(inside.map((element) => Math.round(element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2)))] };
    }),
  };
});

for (const width of [1440, 1280, 1024]) {
  test(`Werkzeugleiste bei ${width} px: alles liegt in der Leiste, nichts überlappt, Gruppen bleiben beisammen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page, 'alice');
    await openMap(page, project.identifier);
    await page.locator('g.wbs-node').nth(1).click(); // mit Auswahl: Alle Schaltflächen sind bedienbar
    await page.screenshot({ path: `test-results/leiste-${width}.png` });
    const found = await measure(page);

    expect(found.page[0], 'kein waagerechter Rollbalken der Seite').toBeLessThanOrEqual(found.page[1]);
    expect(found.barScroll[0], 'kein waagerechter Rollbalken der Leiste').toBeLessThanOrEqual(found.barScroll[1]);
    expect(found.controls.length).toBeGreaterThan(20);
    for (const control of found.controls) {
      const inside = control.left >= found.bar.left - 0.5 && control.right <= found.bar.right + 0.5 && control.top >= found.bar.top - 0.5 && control.bottom <= found.bar.bottom + 0.5;
      expect(inside, `„${control.name}“ liegt ganz in der Leiste`).toBe(true);
    }
    // Nichts überlappt (ein halbes Pixel Rundung erlaubt). Ein Feld im Feld (Kästchen in seiner Beschriftung) zählt nicht.
    const overlaps = [];
    for (let i = 0; i < found.controls.length; i += 1) {
      for (let j = i + 1; j < found.controls.length; j += 1) {
        const a = found.controls[i];
        const b = found.controls[j];
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 0.5 && y > 0.5) overlaps.push(`${a.name} / ${b.name}`);
      }
    }
    expect(overlaps, 'Überlappungen').toEqual([]);
    // Jede Gruppe steht in einer Zeile.
    for (const group of found.groups) {
      const rows = group.rows.filter((row, index, all) => all.findIndex((other) => Math.abs(other - row) <= 6) === index);
      expect(rows.length, `Gruppe „${group.name}“ steht in einer Zeile`).toBeLessThanOrEqual(1);
    }
    const lines = found.groups.map((group) => Math.round((group.top + group.bottom) / 2))
      .filter((row, index, all) => all.findIndex((other) => Math.abs(other - row) <= 8) === index);
    if (width === 1440) expect(lines.length, 'Zeilen der Leiste bei 1440 px').toBeLessThanOrEqual(2);
    else expect(lines.length, `Zeilen der Leiste bei ${width} px`).toBeLessThanOrEqual(3);
  });

  test(`Filter-Feld bei ${width} px: liegt ganz in der Karte und im Fenster – auch wenn das Fenster schmaler wird`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page, 'alice');
    await openMap(page, project.identifier);
    await page.locator('.wbs-toolbar button[name="filter"]').click();
    const panel = page.locator('.wbs-toolbar div.wbs-filter');
    await expect(panel).toBeVisible();
    const placed = () => page.evaluate(() => {
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right };
      };
      const field = document.querySelector('.wbs-toolbar div.wbs-filter');
      const limit = rect(document.querySelector('.wbs-app'));
      limit.right = Math.min(limit.right, document.documentElement.clientWidth);
      const controls = [...field.querySelectorAll('select, input, button')].filter((element) => element.getClientRects().length).map(rect);
      const own = rect(field);
      return {
        inside: own.left >= limit.left - 0.5 && own.right <= limit.right + 0.5,
        controls: controls.length,
        cut: controls.filter((control) => control.left < limit.left - 0.5 || control.right > limit.right + 0.5).length,
        own, limit,
      };
    });
    const first = await placed();
    expect(first.inside, `Feld ${JSON.stringify(first.own)} in ${JSON.stringify(first.limit)}`).toBe(true);
    expect(first.controls).toBeGreaterThan(6);
    expect(first.cut, 'abgeschnittene Felder').toBe(0);

    // Das Fenster wird schmaler, während das Feld offen ist: Die Leiste bricht um, das Feld bleibt im Bild.
    await page.setViewportSize({ width: width - 180, height: 900 });
    await expect.poll(async () => (await placed()).inside, { message: 'nach dem Verkleinern im Bild' }).toBe(true);
    expect((await placed()).cut).toBe(0);
    await expect(panel).toBeVisible();
  });
}

// Zeilen der Leiste, gemessen an ihren Gruppen.
const lineCount = (found) => found.groups.map((group) => Math.round((group.top + group.bottom) / 2))
  .filter((row, index, all) => all.findIndex((other) => Math.abs(other - row) <= 8) === index).length;

test('Werkzeugleiste bei 1440 px: Mit ungespeicherten Änderungen („Speichern (12)“) bleibt es bei zwei Zeilen – die Karte springt nicht', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page, 'alice');
  await openMap(page, project.identifier);
  await page.locator('g.wbs-node').nth(1).click();
  const stageTop = () => page.evaluate(() => document.querySelector('.wbs-stage').getBoundingClientRect().top);
  const before = { lines: lineCount(await measure(page)), top: await stageTop() };
  expect(before.lines).toBeLessThanOrEqual(2);

  for (let i = 1; i <= 12; i += 1) {
    await page.locator('.wbs-toolbar button[name="add-sibling"]').click();
    await page.locator('input.wbs-editor').fill(`Neu ${i}`);
    await page.keyboard.press('Enter');
    await expect(page.locator('input.wbs-editor')).toHaveCount(0);
  }
  const save = page.locator('.wbs-toolbar button[name="save"]');
  await expect(save).toContainText('(12)');
  const found = await measure(page);
  const group = found.groups.find((item) => item.name.includes('wbs-save'));
  // Wie viel Luft bleibt in der Zeile links von „Änderungen“ und „Speichern“?
  const sameRow = found.groups.filter((item) => item !== group && Math.abs(item.top - group.top) <= 8);
  const room = sameRow.length ? Math.round(group.left - Math.max(...sameRow.map((item) => item.right))) : null;
  console.log(`LEISTE ${JSON.stringify({ luft: room, zeilen: lineCount(found) })}`);
  expect(lineCount(found), 'Zeilen der Leiste mit „Speichern (12)“').toBe(before.lines);
  expect(await stageTop(), 'die Fläche steht, wo sie stand').toBe(before.top);
});


test('Frischt die Karte auf, während die Maustaste auf „Speichern“ gedrückt ist, wirkt der Klick trotzdem', async ({ page }) => {
  // WebKit (Safari) verwirft einen Klick, wenn unter dem Zeiger beim Loslassen ein anderer Textknoten liegt als
  // beim Drücken. Die Leiste darf den Text ihrer Schaltflächen deshalb beim Auffrischen nicht ersetzen.
  await login(page, 'alice');
  await openMap(page, project.identifier);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  const save = page.locator('.wbs-toolbar button[name="save"]');
  await expect(save).toHaveText('Speichern (1)');

  // Die Auskunft zum nächsten gewählten Ticket trifft erst ein, während die Taste gedrückt ist.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/atto_wbs/details*', async (route) => {
    await gate;
    await route.continue();
  });
  await node(page, 'Konzept').click();
  const status = page.locator('aside.wbs-sidebar .wbs-field[data-field="status_id"] option:checked');
  await expect(status).toHaveCount(0);
  const box = await save.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  release();
  await expect(status).toHaveText('Neu'); // die Auskunft ist da, die Karte hat aufgefrischt
  await page.mouse.up();

  await expect(page.locator('.wbs-app .wbs-notice')).toContainText('1 Änderung gespeichert.');
  await expect(save).toHaveText('Speichern');
});

test('Frischt die Karte auf, während die Maustaste auf einem Eintrag der Legende oder auf „Filter“ gedrückt ist, wirkt der Klick trotzdem', async ({ page }) => {
  await login(page, 'alice');
  await openMap(page, project.identifier);
  const status = page.locator('aside.wbs-sidebar .wbs-field[data-field="status_id"] option:checked');
  // Drückt auf die Mitte des Elements, lässt die Auskunft zum gerade gewählten Ticket eintreffen und lässt dann los.
  const pressWhileRefreshing = async (target, subject) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/atto_wbs/details*', async (route) => {
      await gate;
      await route.continue();
    });
    await node(page, subject).click();
    await expect(status).toHaveCount(0);
    const box = await target.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    release();
    await expect(status).toHaveText('Neu');
    await page.mouse.up();
    await page.unroute('**/atto_wbs/details*');
  };

  const entry = page.locator('.wbs-legend button.wbs-legend-entry', { hasText: 'Neu' });
  await pressWhileRefreshing(entry.locator('.wbs-legend-label'), 'Konzept');
  await expect(entry).toHaveAttribute('aria-pressed', 'true');

  await pressWhileRefreshing(page.locator('.wbs-toolbar button[name="filter"]'), 'Betrieb');
  await expect(page.locator('.wbs-toolbar div.wbs-filter')).toBeVisible();
});

test('Bricht die Leiste um, weil „2 gewählt“ oder „Speichern (1)“ dazukommt, bleibt die Karte auf dem Bildschirm stehen', async ({ page }) => {
  await login(page, 'alice');
  await openMap(page, project.identifier);
  const stageTop = () => page.evaluate(() => document.querySelector('.wbs-stage').getBoundingClientRect().top);
  const place = async (subject) => (await node(page, subject).boundingBox()).y;
  const wrapped = [];
  // Bei welcher Breite die Leiste umbricht, hängt an Schrift und Sprache: Der Test sucht die Breiten selbst.
  for (let width = 1300; width <= 1460; width += 20) {
    await page.setViewportSize({ width, height: 800 });
    await page.keyboard.press('Escape');
    await node(page, 'Konzept').click();
    const before = { top: await stageTop(), y: await place('Betrieb') };
    await node(page, 'Entwurf').click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('.wbs-toolbar .wbs-selection-count')).toHaveText('2 gewählt');
    const after = { top: await stageTop(), y: await place('Betrieb') };
    if (after.top !== before.top) wrapped.push(width);
    expect(Math.abs(after.y - before.y), `„Betrieb“ bei ${width} px (Fläche ${before.top} → ${after.top})`).toBeLessThanOrEqual(1);
    // … und zurück: Ohne Mehrfachauswahl steht die Karte wieder genau wie vorher.
    await page.keyboard.press('Escape');
    await node(page, 'Konzept').click();
    expect(Math.abs(await place('Betrieb') - before.y), `zurück bei ${width} px`).toBeLessThanOrEqual(1);
  }
  expect(wrapped.length, 'bei mindestens einer Breite bricht die Leiste um').toBeGreaterThan(0);
});
