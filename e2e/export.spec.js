// Export (Etappe 7): die Karte als SVG- oder PNG-Datei, wahlweise mit Titel, Datum und Legende.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, ROOT, PASSWORD } from './helpers.js';
import { startFirefox } from './firefoxprint.js';

const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
const SPECIAL = '<b>fett</b> & "so" 🚀';
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb', children: [{ subject: 'Wartung' }, { subject: 'Pflege' }] },
  { subject: 'Lager' },
  { subject: SPECIAL },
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

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const dialog = (page) => page.locator('dialog.wbs-export');
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const submenu = (page) => page.locator('.wbs-menu.wbs-submenu');

// Öffnet den Dialog, stellt ein, was options nennt, und lädt die Datei. → { name, buffer }
async function exportFile(page, options = {}) {
  await button(page, 'export').click();
  const box = dialog(page);
  await expect(box).toBeVisible();
  if (options.format) await box.locator(`input[name="format"][value="${options.format}"]`).check();
  if (options.area) await box.locator(`input[name="area"][value="${options.area}"]`).check();
  if (options.scale) await box.locator('select[name="scale"]').selectOption(String(options.scale));
  for (const [key, name] of [['legend', 'with-legend'], ['title', 'with-title'], ['date', 'with-date']]) {
    if (options[key] !== undefined) await box.locator(`input[name="${name}"]`).setChecked(options[key]);
  }
  const [download] = await Promise.all([page.waitForEvent('download'), box.locator('button[name="confirm"]').click()]);
  await expect(box).toHaveCount(0);
  return { name: download.suggestedFilename(), buffer: fs.readFileSync(await download.path()) };
}

// Liest eine SVG-Datei im Browser als XML und fasst zusammen, was darin steht.
const readSvg = (page, source) => page.evaluate((text) => {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const all = [...doc.querySelectorAll('*')];
  const root = doc.documentElement;
  return {
    broken: doc.querySelector('parsererror') != null,
    root: root.localName,
    width: Number(root.getAttribute('width')),
    height: Number(root.getAttribute('height')),
    texts: [...doc.querySelectorAll('text')].map((item) => item.textContent),
    withClass: doc.querySelectorAll('[class]').length,
    withData: all.filter((item) => [...item.attributes].some((attr) => /^(data-|aria-)|^(id|role|tabindex)$/.test(attr.name) && item.localName !== 'clipPath')).length,
    focusRings: doc.querySelectorAll('rect[x="-3"][y="-3"]').length,
    bigCircles: doc.querySelectorAll('circle[r="7"]').length,
    unstyledShapes: [...doc.querySelectorAll('rect, path, circle')].filter((item) => !item.closest('clipPath') && !item.hasAttribute('fill')).length,
    unstyledTexts: [...doc.querySelectorAll('text')].filter((item) => !item.hasAttribute('fill') || !item.hasAttribute('font-size')).length,
    strokes: [...new Set(all.map((item) => item.getAttribute('stroke')).filter(Boolean))],
    struck: [...doc.querySelectorAll('text[text-decoration="line-through"]')].map((item) => item.textContent),
    faded: [...doc.querySelectorAll('g[opacity]')].filter((item) => Number(item.getAttribute('opacity')) < 1)
      .flatMap((item) => [...item.querySelectorAll('text')].map((line) => line.textContent)),
    fontFamily: root.getAttribute('font-family'),
    scripts: doc.querySelectorAll('script').length,
  };
}, source.toString('utf8'));

const pngSize = (buffer) => {
  expect([...buffer.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
};
// Zählt im Browser die Bildpunkte eines PNG, die nicht weiß sind.
const inkOf = (page, buffer) => page.evaluate(async (base64) => {
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) ink += 1;
  return ink;
}, buffer.toString('base64'));

test('SVG-Datei: eigenständig, ohne Bedienelemente, mit Titel, Datum und Legende', async ({ page, request }) => {
  await updateIssue(request, project.ids.Lager, { start_date: '2020-01-01', due_date: '2020-01-31' }); // überfällig: eine Warnung für die Legende
  await updateIssue(request, project.ids.Abnahme, { status_id: 5 }); // erledigt: durchgestrichen
  await open(page);
  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-closed/);
  await node(page, 'Betrieb').locator('.wbs-toggle').click(); // zugeklappt: Wartung und Pflege fehlen
  await node(page, 'Konzept').click(); // die Auswahl gehört nicht ins Abbild
  await expect(page.locator('rect.wbs-focus')).toHaveCount(1);
  await expect(page.locator('.wbs-toggle circle').first()).toBeVisible();
  const accent = await page.locator('g.wbs-selected > rect.wbs-card').evaluate((card) => getComputedStyle(card).stroke);

  const file = await exportFile(page, { format: 'svg' });
  expect(file.name).toMatch(new RegExp(`^attowbs-${project.identifier}-\\d{4}-\\d{2}-\\d{2}\\.svg$`));
  expect(file.buffer.toString('utf8')).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  const svg = await readSvg(page, file.buffer);
  expect(svg.broken).toBe(false);
  expect(svg.root).toBe('svg');
  for (const text of ['Konzept', 'Entwurf', 'Abnahme', 'Betrieb', 'Lager', SPECIAL]) expect(svg.texts).toContain(text);
  expect(svg.texts).not.toContain('Wartung');
  expect(svg.texts.filter((text) => text === 'Haupt')).toHaveLength(2); // die Mitte der Karte und der Titel
  expect(svg.texts.some((text) => /^\d{2}\.\d{2}\.\d{4}$/.test(text))).toBe(true); // das Datum
  for (const text of ['Status', 'Neu', 'Erledigt', 'Warnungen', 'Überfällig']) expect(svg.texts).toContain(text); // die Legende
  expect(svg.texts).toContain('2'); // am zugeklappten Ast steht, wie viele Knoten er verbirgt
  expect(svg.struck).toEqual(['Abnahme']); // erledigt ist auch im Abbild durchgestrichen
  expect(svg.strokes).not.toContain(accent); // kein Knoten ist als gewählt gezeichnet
  expect(svg.withClass).toBe(0);
  expect(svg.withData).toBe(0);
  expect(svg.focusRings).toBe(0);
  expect(svg.bigCircles).toBe(0); // kein Klappknopf eines aufgeklappten Asts
  expect(svg.unstyledShapes).toBe(0);
  expect(svg.unstyledTexts).toBe(0);
  expect(svg.fontFamily).toBeTruthy();

  // Ohne die drei Zugaben ist nur die Karte drin, und das Blatt ist kleiner.
  const bare = await readSvg(page, (await exportFile(page, { format: 'svg', legend: false, title: false, date: false })).buffer);
  expect(bare.broken).toBe(false);
  expect(bare.texts.filter((text) => text === 'Haupt')).toHaveLength(1);
  expect(bare.texts.some((text) => /^\d{2}\.\d{2}\.\d{4}$/.test(text))).toBe(false);
  expect(bare.texts).not.toContain('Status');
  expect(bare.width).toBeLessThan(svg.width);
  expect(bare.height).toBeLessThan(svg.height);
});

test('Sonderzeichen in Betreff und Rahmen ergeben eine gültige Datei mit genau diesem Text', async ({ page }) => {
  await open(page);
  await node(page, 'Lager').click({ button: 'right' });
  await menu(page).locator('[data-name="frame"]').click();
  await submenu(page).locator('[data-name="frame-new"]').click();
  await page.keyboard.type('<i>A & B</i>');
  await page.keyboard.press('Enter');
  await expect(page.locator('g.wbs-frame-label')).toHaveCount(1);

  const svg = await readSvg(page, (await exportFile(page, { format: 'svg' })).buffer);
  expect(svg.broken).toBe(false);
  expect(svg.texts).toContain(SPECIAL);
  expect(svg.texts).toContain('<i>A & B</i>');
});

test('PNG-Datei: Auflösung nach Wahl, die ganze Karte oder der Ausschnitt', async ({ page }) => {
  await open(page);
  const single = await exportFile(page, { format: 'png', scale: 1, area: 'all' });
  expect(single.name).toMatch(new RegExp(`^attowbs-${project.identifier}-\\d{4}-\\d{2}-\\d{2}\\.png$`));
  const one = pngSize(single.buffer);
  const two = pngSize((await exportFile(page, { format: 'png', scale: 2 })).buffer);
  expect(two.width).toBe(one.width * 2);
  expect(two.height).toBe(one.height * 2);
  expect(await inkOf(page, single.buffer)).toBeGreaterThan(2000); // es ist etwas gezeichnet

  // Der Ausschnitt hat das Seitenverhältnis der Fläche (ohne Kopfzeile und Legende gemessen).
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  const view = pngSize((await exportFile(page, { format: 'png', scale: 1, area: 'view', legend: false, title: false, date: false })).buffer);
  expect(Math.abs(view.width / view.height - stage.width / stage.height)).toBeLessThan(0.02);
  await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  await page.locator('.wbs-toolbar button[name="zoom-in"]').click();
  const closer = pngSize((await exportFile(page, { format: 'png' })).buffer);
  expect(closer.width).toBeLessThan(view.width); // näher heran: weniger Karte, kleineres Bild
});

test('Das Abbild zeigt die Karte, wie sie gerade ist: Gruppen-Sicht, „nur Treffer“, ungespeicherte Änderung', async ({ page, request }) => {
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  await updateIssue(request, project.ids.Entwurf, { assigned_to_id: users.find((user) => user.login === 'alice').id });
  await open(page);
  const options = { format: 'svg', legend: false, title: false, date: false };

  await node(page, 'Lager').click();
  await page.keyboard.press('F2');
  await page.locator('input.wbs-editor').fill('Lager Nord');
  await page.keyboard.press('Enter');
  let svg = await readSvg(page, (await exportFile(page, options)).buffer);
  expect(svg.texts).toContain('Lager Nord');
  expect(svg.texts).not.toContain('Lager');

  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('status_id');
  await expect(page.locator('g.wbs-groupnode').first()).toBeVisible();
  svg = await readSvg(page, (await exportFile(page, options)).buffer);
  for (const text of ['Neu', 'In Bearbeitung', 'Lager Nord']) expect(svg.texts).toContain(text); // Gruppenknoten und Tickets
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('');

  await button(page, 'filter').click();
  const panel = page.locator('.wbs-toolbar div.wbs-filter');
  await panel.locator('select[name="filter-assignee"]').selectOption('me');
  await panel.locator('input[name="filter-mode"][value="only"]').check();
  await page.keyboard.press('Escape');
  await expect(node(page, 'Abnahme')).toHaveCount(0);
  svg = await readSvg(page, (await exportFile(page, options)).buffer);
  expect(svg.texts).toContain('Entwurf');
  expect(svg.texts).toContain('Konzept');
  expect(svg.texts).not.toContain('Abnahme');
  expect(svg.texts).not.toContain('Lager Nord');
});

test('Fokus auf einen Ast und zurücktretende Tickets erscheinen im Abbild wie auf dem Bildschirm', async ({ page, request }) => {
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  await updateIssue(request, project.ids.Entwurf, { assigned_to_id: users.find((user) => user.login === 'alice').id });
  await open(page);
  const options = { format: 'svg', legend: false, title: false, date: false };

  // Filter „hervorheben“: Was nicht passt, tritt zurück – auch im Abbild.
  await button(page, 'filter').click();
  await page.locator('.wbs-toolbar div.wbs-filter select[name="filter-assignee"]').selectOption('me');
  await page.keyboard.press('Escape');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-dim/);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  let svg = await readSvg(page, (await exportFile(page, options)).buffer);
  for (const text of ['Abnahme', 'Lager', 'Wartung']) expect(svg.faded).toContain(text);
  expect(svg.faded).not.toContain('Entwurf');
  expect(svg.texts).toContain('Entwurf');

  // Fokus auf einen Ast: Im Abbild steht nur er.
  await node(page, 'Betrieb').dblclick();
  await expect(page).toHaveURL(/#focus=/);
  await expect(node(page, 'Konzept')).toHaveCount(0);
  svg = await readSvg(page, (await exportFile(page, options)).buffer);
  for (const text of ['Betrieb', 'Wartung', 'Pflege']) expect(svg.texts).toContain(text);
  for (const text of ['Konzept', 'Entwurf', 'Lager']) expect(svg.texts).not.toContain(text);
});

test('Der Dialog merkt sich die Wahl; Esc und „Abbrechen“ schließen ohne Datei', async ({ page }) => {
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await open(page);
  await button(page, 'export').click();
  const box = dialog(page);
  // Vorgaben
  await expect(box.locator('input[name="format"][value="png"]')).toBeChecked();
  await expect(box.locator('input[name="area"][value="all"]')).toBeChecked();
  await expect(box.locator('select[name="scale"]')).toHaveValue('2');
  await expect(box.locator('input[name="with-legend"]')).toBeChecked();
  // Was zum Format nicht gehört, ist nicht bedienbar.
  await expect(box.locator('select[name="paper"]')).toBeDisabled();
  await box.locator('input[name="format"][value="svg"]').check();
  await expect(box.locator('select[name="scale"]')).toBeDisabled();
  await box.locator('input[name="format"][value="pdf"]').check();
  await expect(box.locator('select[name="paper"]')).toBeEnabled();
  await expect(box.locator('input[name="orientation"][value="portrait"]')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(button(page, 'export')).toBeFocused();

  await button(page, 'export').click();
  await expect(box.locator('input[name="format"][value="png"]')).toBeChecked(); // abgebrochen: nichts gemerkt
  await box.locator('button[name="cancel"]').click();
  await expect(box).toHaveCount(0);
  expect(downloads).toBe(0);

  await exportFile(page, { format: 'svg', area: 'view', legend: false });
  await page.reload();
  await expect(node(page, 'Konzept')).toBeVisible();
  await button(page, 'export').click();
  await expect(box.locator('input[name="format"][value="svg"]')).toBeChecked();
  await expect(box.locator('input[name="area"][value="view"]')).toBeChecked();
  await expect(box.locator('input[name="with-legend"]')).not.toBeChecked();
  await expect(box.locator('input[name="with-title"]')).toBeChecked();
});

test('Ein sehr großes Bild: das PNG bekommt weniger Auflösung, und die Karte sagt das', async ({ page }) => {
  await open(page);
  // Ganz herausgezoomt zeigt der Ausschnitt so viel Fläche, dass ein Bild in dreifacher Auflösung zu groß würde.
  for (let i = 0; i < 14; i += 1) await button(page, 'zoom-out').click();
  const file = await exportFile(page, { format: 'png', scale: 3, area: 'view', legend: false, title: false, date: false });
  const size = pngSize(file.buffer);
  expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(16384);
  expect(size.width * size.height).toBeLessThanOrEqual(64e6);
  expect(size.width * size.height).toBeGreaterThan(55e6); // so groß, wie es geht
  await expect(notice(page)).toContainText('geringerer Auflösung');
  await expect(notice(page)).toContainText(/\(\d+ % statt 300 %\)/); // nie dieselbe Zahl wie gewünscht
  // Der Hinweis nennt seinen Export: was es war und wann er gestartet wurde.
  await expect(notice(page)).toContainText(/PNG von \d{2}:\d{2}:\d{2} \(Aktueller Ausschnitt, dreifach\) – Die Karte ist sehr groß/);
  await expect(notice(page)).toContainText('SVG und PDF bleiben in jeder Größe scharf'); // kleiner als auf dem Bildschirm
  expect(await inkOf(page, file.buffer)).toBeGreaterThan(200); // die Karte ist darauf, wenn auch klein

  // Passt das Bild, verschwindet der Hinweis mit dem nächsten Export.
  await button(page, 'fit').click();
  await exportFile(page, { scale: 1 });
  await expect(notice(page)).not.toContainText('geringerer Auflösung');
});

test('Schafft der Browser ein so großes Bild nicht, entsteht es in einem zweiten Anlauf kleiner – statt gar nicht', async ({ page }) => {
  // Ein Browser, der nur Bilder bis 20 Millionen Bildpunkte erzeugt.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function toBlob(callback, ...rest) {
      if (this.width * this.height > 20e6) callback(null);
      else original.call(this, callback, ...rest);
    };
  });
  await open(page);
  for (let i = 0; i < 14; i += 1) await button(page, 'zoom-out').click();
  const file = await exportFile(page, { format: 'png', scale: 3, area: 'view', legend: false, title: false, date: false });
  const size = pngSize(file.buffer);
  expect(size.width * size.height).toBeLessThanOrEqual(16e6);
  expect(size.width * size.height).toBeGreaterThan(12e6);
  await expect(notice(page)).toContainText('geringerer Auflösung');
});

// --- Drucken und PDF ---

// Öffnet den Dialog, wählt PDF mit Papier und Ausrichtung und bestätigt. window.print ist eine Attrappe.
async function startPrint(page, paper, orientation) {
  await button(page, 'export').click();
  const box = dialog(page);
  await box.locator('input[name="format"][value="pdf"]').check();
  await box.locator('select[name="paper"]').selectOption(paper);
  await box.locator(`input[name="orientation"][value="${orientation}"]`).check();
  await expect(box.locator('button[name="confirm"]')).toHaveText('Drucken …');
  await box.locator('button[name="confirm"]').click();
  await expect(box).toHaveCount(0);
}
// Zahl der Seiten und Größe der ersten Seite (mm) aus einer PDF-Datei.
function pdfInfo(buffer) {
  const text = buffer.toString('latin1');
  const pages = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  const box = text.match(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/);
  const mm = (points) => (Number(points) / 72) * 25.4;
  return { pages, width: box ? mm(box[3]) - mm(box[1]) : null, height: box ? mm(box[4]) - mm(box[2]) : null };
}

// page.pdf() – das, was der Druckdialog als PDF speichern würde – kann Playwright nur in Chromium erzeugen.
const PDF_ONLY = 'ein PDF der Druckansicht erzeugt Playwright nur in Chromium';

test('PDF über den Druckdialog: die Karte allein auf einer Seite im gewählten Format; danach ist die Seite wie vorher', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', PDF_ONLY);
  await page.addInitScript(() => {
    window.wbsPrints = 0;
    window.print = () => { window.wbsPrints += 1; };
  });
  await open(page);

  await startPrint(page, 'a3', 'landscape');
  expect(await page.evaluate(() => window.wbsPrints)).toBe(1);
  await expect(page.locator('body > div.wbs-print svg')).toHaveCount(1);
  await expect(page.locator('html')).toHaveClass(/wbs-printing/);
  await expect(page.locator('div.wbs-print')).toBeHidden(); // auf dem Bildschirm ist davon nichts zu sehen
  await expect(page.locator('.wbs-toolbar')).toBeVisible();

  // Im Druckbild steht nur die Karte, nichts von Redmine.
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('div.wbs-print svg')).toBeVisible();
  await expect(page.locator('#header')).toBeHidden();
  await expect(page.locator('#main-menu')).toBeHidden();
  await expect(page.locator('.wbs-app')).toBeHidden();
  const sheet = await page.locator('div.wbs-print svg').evaluate((svg) => ({
    texts: [...svg.querySelectorAll('text')].map((item) => item.textContent), width: svg.getAttribute('width'), height: svg.getAttribute('height'),
  }));
  expect(sheet.texts).toContain('Konzept');
  expect(sheet.texts).toContain('Status'); // mit Legende
  expect(sheet.width).toBe('400mm');
  await page.emulateMedia({ media: 'screen' });

  // Das Blatt: eine Seite A3 quer. (Der Browser meldet danach „gedruckt“.)
  let pdf = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
  expect(pdf.pages).toBe(1);
  expect(Math.abs(pdf.width - 420)).toBeLessThan(1);
  expect(Math.abs(pdf.height - 297)).toBeLessThan(1);

  // Nach dem Drucken – oder Abbrechen – räumt die Karte auf.
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('div.wbs-print')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveClass(/wbs-printing/);
  expect(await page.evaluate(() => [...document.querySelectorAll('style')].filter((style) => style.textContent.includes('@page { size')).length)).toBe(0);

  // Ein zweiter Druck, anderes Papier – auch ohne dass der erste sich abgemeldet hätte.
  await startPrint(page, 'a4', 'portrait');
  await startPrint(page, 'a4', 'portrait');
  expect(await page.evaluate(() => window.wbsPrints)).toBe(3);
  await expect(page.locator('div.wbs-print')).toHaveCount(1);
  pdf = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
  expect(pdf.pages).toBe(1);
  expect(Math.abs(pdf.width - 210)).toBeLessThan(1);
  expect(Math.abs(pdf.height - 297)).toBeLessThan(1);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('div.wbs-print')).toHaveCount(0);

  // Ohne laufenden Kartendruck druckt die Seite wie bisher (die Karte bleibt sichtbar).
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.wbs-app svg.wbs-svg')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
});

test('Jedes Papier in beiden Ausrichtungen ergibt genau eine Seite im richtigen Maß', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', PDF_ONLY);
  await page.addInitScript(() => { window.print = () => {}; });
  await open(page);
  const papers = { a4: [210, 297], a3: [297, 420], letter: [215.9, 279.4] };
  for (const [paper, [short, long]] of Object.entries(papers)) {
    for (const orientation of ['landscape', 'portrait']) {
      await startPrint(page, paper, orientation);
      const pdf = pdfInfo(await page.pdf({ preferCSSPageSize: true }));
      const [width, height] = orientation === 'landscape' ? [long, short] : [short, long];
      expect(pdf.pages, `${paper} ${orientation}: Seiten`).toBe(1);
      expect(Math.abs(pdf.width - width), `${paper} ${orientation}: Breite ${pdf.width}`).toBeLessThan(1);
      expect(Math.abs(pdf.height - height), `${paper} ${orientation}: Höhe ${pdf.height}`).toBeLessThan(1);
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await expect(page.locator('div.wbs-print')).toHaveCount(0);
    }
  }
});

// --- Das Blatt außerhalb von Chromium, und ein Blatt, das nicht das gewählte ist ---

const PAPERS = { a4: [210, 297], a3: [297, 420], letter: [215.9, 279.4] }; // mm, hochkant
const sheetOf = (paper, orientation) => (orientation === 'landscape' ? [PAPERS[paper][1], PAPERS[paper][0]] : PAPERS[paper]);

test('Die Druckansicht in jedem Browser: Er versteht das Seitenformat, und die Karte passt auch auf ein kleineres Blatt als gewählt', async ({ page }) => {
  await page.addInitScript(() => { window.print = () => {}; });
  await open(page);
  await startPrint(page, 'a3', 'portrait');
  // Die Regel mit dem Format hat der Browser übernommen (Safari kennt „size“ erst ab 18.2; ohne sie bliebe
  // es beim Papier des Druckers).
  const rules = await page.evaluate(() => [...document.styleSheets].flatMap((sheet) => {
    try { return [...sheet.cssRules]; } catch { return []; }
  }).filter((rule) => rule instanceof CSSPageRule).map((rule) => rule.cssText));
  expect(rules.join(' ')).toMatch(/size:\s*297mm 420mm/);

  // Die Seite in der Druckansicht; das Fenster ist die bedruckbare Fläche des Blatts.
  await page.emulateMedia({ media: 'print' });
  const px = (mm) => Math.round((mm * 96) / 25.4);
  const sheets = [['A3 hochkant, wie gewählt', 277, 400], ['A4 hochkant', 190, 277], ['A4 quer', 277, 190], ['Letter hochkant', 195.9, 259.4]];
  for (const [name, width, height] of sheets) {
    await page.setViewportSize({ width: px(width), height: px(height) });
    const fit = await page.locator('div.wbs-print svg').evaluate((svg) => {
      const box = svg.getBoundingClientRect();
      const root = document.documentElement;
      return { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: root.clientWidth, height: root.clientHeight, long: root.scrollHeight, wide: root.scrollWidth };
    });
    expect(fit.left, `${name}: linker Rand`).toBeGreaterThanOrEqual(-0.5);
    expect(fit.top, `${name}: oberer Rand`).toBeGreaterThanOrEqual(-0.5);
    expect(fit.right, `${name}: rechter Rand ${fit.right} im Blatt ${fit.width}`).toBeLessThanOrEqual(fit.width + 0.5);
    expect(fit.bottom, `${name}: unterer Rand ${fit.bottom} im Blatt ${fit.height}`).toBeLessThanOrEqual(fit.height + 0.5);
    expect(fit.long, `${name}: keine zweite Seite`).toBeLessThanOrEqual(fit.height);
    expect(fit.wide, `${name}: nichts ragt seitlich hinaus`).toBeLessThanOrEqual(fit.width);
    // Die Karte nutzt das Blatt: Sie reicht in einer Richtung bis an den Rand.
    const used = Math.max((fit.right - fit.left) / fit.width, (fit.bottom - fit.top) / fit.height);
    expect(used, `${name}: genutzter Anteil`).toBeGreaterThan(0.98);
  }
  await page.emulateMedia({ media: 'screen' });
});

// Nimmt der Regel der Druckansicht ihr Format – so, als kennte der Browser „size“ nicht oder als hielte
// sich der Drucker nicht daran. Läuft in der Seite. → ob es die Regel gab
const DROP_PAGE_SIZE = `(() => {
  const style = [...document.head.querySelectorAll('style')].find((item) => /@page\\s*\\{\\s*size:/.test(item.textContent));
  if (!style) return false;
  style.textContent = style.textContent.replace(/size:[^;]*;/, '');
  return true;
})()`;

test('Nimmt der Drucker ein kleineres Blatt als gewählt, bleibt es bei einer Seite', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', PDF_ONLY);
  await page.addInitScript(() => { window.print = () => {}; });
  await open(page);
  for (const [paper, orientation, landscape] of [['a3', 'portrait', false], ['a4', 'portrait', true], ['a3', 'landscape', false]]) {
    await startPrint(page, paper, orientation);
    // Der Drucker hält sich nicht an das Format der Seite: Er hat A4.
    expect(await page.evaluate(DROP_PAGE_SIZE), 'die Regel mit dem Format').toBe(true);
    const pdf = pdfInfo(await page.pdf({ format: 'A4', landscape }));
    const [width, height] = landscape ? [297, 210] : [210, 297];
    expect(pdf.pages, `${paper} ${orientation} auf A4${landscape ? ' quer' : ''}: Seiten`).toBe(1);
    expect(Math.abs(pdf.width - width)).toBeLessThan(1);
    expect(Math.abs(pdf.height - height)).toBeLessThan(1);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.locator('div.wbs-print')).toHaveCount(0);
  }
});

// Stellt im zweiten Firefox dasselbe ein wie startPrint und wartet auf die Druckansicht.
async function startPrintInFirefox(firefox, paper, orientation) {
  await firefox.run(`
    const [paper, orientation] = arguments;
    window.print = () => {};
    document.querySelector('.wbs-toolbar button[name="export"]').click();
    const box = document.querySelector('dialog.wbs-export');
    box.querySelector('input[name="format"][value="pdf"]').click();
    const select = box.querySelector('select[name="paper"]');
    select.value = paper;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    box.querySelector('input[name="orientation"][value="' + orientation + '"]').click();
    box.querySelector('button[name="confirm"]').click();
  `, paper, orientation);
  await firefox.until("return !!document.querySelector('body > div.wbs-print svg');");
}
const endPrintInFirefox = async (firefox) => {
  await firefox.run("window.dispatchEvent(new Event('afterprint'));");
  await firefox.until("return !document.querySelector('div.wbs-print');");
};

test('Firefox: Der Druckweg des Browsers ergibt für jedes Papier genau eine Seite im richtigen Maß – auch auf einem kleineren Blatt', async ({ page, browserName, playwright, baseURL }) => {
  test.skip(browserName !== 'firefox', 'der Druckweg von Firefox (Marionette); Chromium prüft dasselbe mit page.pdf()');
  test.setTimeout(180_000);
  await open(page); // nur damit der Rahmen des Tests (Konsolenfehler) eine Seite hat
  const address = (target) => new URL(`${ROOT}${target}`, baseURL).href;
  const firefox = await startFirefox(playwright.firefox.executablePath());
  try {
    await firefox.goto(address('/login'));
    await firefox.run(`
      document.querySelector('#username').value = arguments[0];
      document.querySelector('#password').value = arguments[1];
      document.querySelector('#login-submit').click();
    `, 'alice', PASSWORD);
    await firefox.until("return !!document.querySelector('a.logout');");
    await firefox.goto(address(`/projects/${project.identifier}/atto_wbs`));
    await firefox.until("return !!document.querySelector('g.wbs-node');");

    for (const paper of Object.keys(PAPERS)) {
      for (const orientation of ['landscape', 'portrait']) {
        await startPrintInFirefox(firefox, paper, orientation);
        const pdf = pdfInfo(await firefox.print());
        const [width, height] = sheetOf(paper, orientation);
        expect(pdf.pages, `${paper} ${orientation}: Seiten`).toBe(1);
        expect(Math.abs(pdf.width - width), `${paper} ${orientation}: Breite ${pdf.width}`).toBeLessThan(1);
        expect(Math.abs(pdf.height - height), `${paper} ${orientation}: Höhe ${pdf.height}`).toBeLessThan(1);
        await endPrintInFirefox(firefox);
      }
    }

    // Ein Drucker, der sich nicht an das Format der Seite hält: Die Regel verliert ihr Format, das Blatt
    // ist A4 – und Firefox verkleinert nichts von sich aus.
    for (const [paper, orientation] of [['a3', 'portrait'], ['a3', 'landscape']]) {
      await startPrintInFirefox(firefox, paper, orientation);
      expect(await firefox.run(`return ${DROP_PAGE_SIZE};`), 'die Regel mit dem Format').toBe(true);
      const pdf = pdfInfo(await firefox.print({ page: { width: 21, height: 29.7 }, shrinkToFit: false }));
      expect(pdf.pages, `${paper} ${orientation} auf A4: Seiten`).toBe(1);
      expect(Math.abs(pdf.width - 210), `Breite ${pdf.width}`).toBeLessThan(1);
      expect(Math.abs(pdf.height - 297), `Höhe ${pdf.height}`).toBeLessThan(1);
      await endPrintInFirefox(firefox);
    }
  } finally {
    await firefox.close();
  }
});

// --- Befunde der Abschlussprüfung ---

test('Unsichtbare Steuerzeichen im Betreff machen weder die SVG-Datei ungültig noch das PNG unmöglich', async ({ page, request }) => {
  // Redmine speichert solche Zeichen; in XML dürfen sie nicht stehen.
  await updateIssue(request, project.ids.Lager, { subject: 'Lager\u000bhalle\u0001 \u000c1\ufffe' });
  await open(page);
  const svgFile = await exportFile(page, { format: 'svg' });
  const svg = await readSvg(page, svgFile.buffer);
  expect(svg.broken).toBe(false);
  expect(svg.texts).toContain('Lagerhalle 1');
  expect(svg.texts).toContain('Konzept');
  // eslint-disable-next-line no-control-regex
  expect(svgFile.buffer.toString('utf8')).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/);

  const png = await exportFile(page, { format: 'png', scale: 1 });
  expect(await inkOf(page, png.buffer)).toBeGreaterThan(2000);
  await expect(notice(page)).not.toContainText('nicht gelungen');
});

test('Sonderzeichen im Projektnamen und in der Legende stehen als Text in der Datei', async ({ page, request }) => {
  const name = '<b>P</b> & "Q" 🚀 <script>alert(1)</script>';
  const special = await createProject(request, { name, issues: [{ subject: 'Eins' }, { subject: 'Zwei' }] });
  try {
    const version = await (await request.post(`${ROOT}/projects/${special.id}/versions.json`, {
      headers: API, data: { version: { name: '<i>V</i> & "1.0"' } },
    })).json();
    await updateIssue(request, special.ids.Eins, { fixed_version_id: version.version.id });
    await login(page, 'alice');
    await openMap(page, special.identifier);
    await page.locator('.wbs-toolbar select[name="color-by"]').selectOption('fixed_version_id');
    const svg = await readSvg(page, (await exportFile(page, { format: 'svg', title: true, legend: true })).buffer);
    expect(svg.broken).toBe(false);
    expect(svg.texts).toContain(name); // Kopfzeile und Knoten der Mitte
    expect(svg.texts).toContain('<i>V</i> & "1.0"'); // Legende
    expect(svg.scripts).toBe(0);
  } finally {
    await deleteProject(request, special.id);
  }
});

test('Die SVG-Datei „Aktueller Ausschnitt“ enthält nur, was im Ausschnitt liegt', async ({ page }) => {
  await open(page);
  for (let i = 0; i < 7; i += 1) await button(page, 'zoom-in').click();
  // Was liegt ganz außerhalb der Fläche, was ganz darin?
  const seen = await page.evaluate(() => {
    const stage = document.querySelector('svg.wbs-svg').getBoundingClientRect();
    const result = { inside: [], outside: [] };
    for (const item of document.querySelectorAll('g.wbs-node')) {
      const box = item.querySelector('rect.wbs-card').getBoundingClientRect();
      const text = item.querySelector('text.wbs-subject, text.wbs-name').textContent;
      if (box.right < stage.left || box.left > stage.right || box.bottom < stage.top || box.top > stage.bottom) result.outside.push(text);
      else if (box.left >= stage.left && box.right <= stage.right && box.top >= stage.top && box.bottom <= stage.bottom) result.inside.push(text);
    }
    return result;
  });
  expect(seen.outside.length, 'mindestens ein Ticket liegt außerhalb').toBeGreaterThan(0);
  expect(seen.inside.length, 'mindestens ein Knoten liegt im Ausschnitt').toBeGreaterThan(0);

  const file = await exportFile(page, { format: 'svg', area: 'view', legend: false, title: false, date: false });
  const svg = await readSvg(page, file.buffer);
  expect(svg.broken).toBe(false);
  for (const subject of seen.inside) expect(svg.texts, `„${subject}“ ist zu sehen`).toContain(subject);
  for (const subject of seen.outside) expect(svg.texts, `„${subject}“ liegt außerhalb`).not.toContain(subject);
  // Die ganze Karte enthält weiterhin alles.
  const all = await readSvg(page, (await exportFile(page, { format: 'svg', area: 'all' })).buffer);
  for (const subject of [...seen.inside, ...seen.outside]) expect(all.texts).toContain(subject);
});

test('Die SVG-Datei kommt ohne rgba() aus und hält die Textbreiten fest; fremde Schriften sind nicht eingebettet', async ({ page, request }) => {
  await updateIssue(request, project.ids.Entwurf, { done_ratio: 30 }); // der Fortschrittsbalken hat eine durchscheinende Spur
  await open(page);
  await page.locator('.wbs-toolbar select[name="density"]').selectOption('detailed');
  await expect(node(page, 'Entwurf').locator('.wbs-progress-track')).toHaveCount(1);
  const onScreen = await page.evaluate(() => {
    const track = getComputedStyle(document.querySelector('g.wbs-issue .wbs-progress-track')).fill;
    const subject = [...document.querySelectorAll('text.wbs-subject')].find((item) => item.textContent === 'Konzept');
    return { track, length: subject.getComputedTextLength() };
  });
  expect(onScreen.track).toMatch(/^rgba\(/); // sonst prüft der Test nichts

  const text = (await exportFile(page, { format: 'svg' })).buffer.toString('utf8');
  expect(text).not.toContain('rgba(');
  expect(text).not.toContain('@font-face');
  const found = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    const tracks = [...doc.querySelectorAll('rect[fill-opacity]')].map((rect) => [rect.getAttribute('fill'), Number(rect.getAttribute('fill-opacity'))]);
    const texts = [...doc.querySelectorAll('text')].filter((item) => item.textContent.trim().length > 1);
    const subject = texts.find((item) => item.textContent === 'Konzept');
    return {
      tracks, texts: texts.length, withLength: texts.filter((item) => Number(item.getAttribute('textLength')) > 0).length,
      length: Number(subject.getAttribute('textLength')),
    };
  }, text);
  expect(found.tracks.some(([fill, opacity]) => /^rgb\(31, 41, 51\)$/.test(fill) && Math.abs(opacity - 0.12) < 0.001), JSON.stringify(found.tracks)).toBe(true);
  // Jeder Text nennt seine Breite: Mit einer Ersatzschrift läuft nichts ineinander.
  expect(found.withLength).toBe(found.texts);
  expect(Math.abs(found.length - onScreen.length)).toBeLessThan(0.05);
});

test('Das PNG bringt die Schrift der Karte mit, statt sich auf den Rechner zu verlassen', async ({ page }) => {
  // Was ins Bild geht, bevor es gerastert wird.
  await page.addInitScript(() => {
    window.wbsImages = [];
    const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      get() { return original.get.call(this); },
      set(value) {
        if (String(value).startsWith('data:image/svg+xml')) window.wbsImages.push(String(value));
        original.set.call(this, value);
      },
    });
  });
  await open(page);
  const family = await page.evaluate(() => getComputedStyle(document.querySelector('svg.wbs-svg')).fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, ''));
  const webFont = await page.evaluate((name) => [...document.fonts].some((face) => face.family.replace(/^["']|["']$/g, '') === name), family);
  expect(webFont, `„${family}“ ist eine Web-Schrift der Seite`).toBe(true);

  const png = await exportFile(page, { format: 'png', scale: 1 });
  expect(await inkOf(page, png.buffer)).toBeGreaterThan(2000);
  const source = await page.evaluate(() => {
    const last = window.wbsImages.at(-1);
    return decodeURIComponent(last.slice(last.indexOf(',') + 1));
  });
  const faces = source.match(/@font-face\{[^}]*\}/g) ?? [];
  expect(faces.length, 'eingebettete Schriftschnitte').toBeGreaterThan(0);
  expect(faces.length).toBeLessThanOrEqual(3); // nur die benutzten Schnitte, nicht alle vier
  for (const face of faces) {
    expect(face).toContain(`font-family:"${family}"`);
    expect(face).toMatch(/src:url\("data:[^"]{1000,}"\)/); // die Datei selbst, keine Adresse
    expect(face).not.toMatch(/url\("?(https?:|\/)/);
  }
  // Das Bild selbst lädt nichts nach: Es steht für sich.
  expect(source).not.toMatch(/(href|src)="https?:/);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Scheitert der Druckdialog, bleibt keine Druckansicht in der Seite zurück', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => { throw new Error('Drucken ist gesperrt'); };
  });
  await open(page);
  await startPrint(page, 'a4', 'landscape');
  await expect(notice(page)).toContainText('Der Export ist nicht gelungen.');
  await expect(notice(page)).toContainText(/PDF von \d{2}:\d{2}:\d{2} \(Ganze Karte\) – Der Export ist nicht gelungen\./);
  await expect(page.locator('div.wbs-print')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveClass(/wbs-printing/);
});

test('Während ein PNG entsteht, sagt die Karte das; danach gibt sie die Zeichenfläche frei', async ({ page }) => {
  // Das Bild entsteht erst, wenn der Test es freigibt: So lange steht der Hinweis da, gleich, wie lange der
  // Test zum Hinsehen braucht. Die benutzten Zeichenflächen werden gemerkt.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    window.wbsCanvases = [];
    window.wbsHeld = [];
    HTMLCanvasElement.prototype.toBlob = function toBlob(callback, ...rest) {
      window.wbsCanvases.push(this);
      window.wbsHeld.push(() => original.call(this, callback, ...rest));
    };
  });
  await open(page);
  await button(page, 'export').click();
  const box = dialog(page);
  await box.locator('input[name="format"][value="png"]').check();
  const downloading = page.waitForEvent('download');
  await box.locator('button[name="confirm"]').click();
  // Die Karte wartet auf das Bild – und sagt es.
  await expect.poll(() => page.evaluate(() => window.wbsHeld.length)).toBe(1);
  await expect(notice(page)).toContainText('Das Bild wird erzeugt');
  await page.evaluate(() => window.wbsHeld.shift()());
  await downloading;
  await expect(notice(page)).not.toContainText('Das Bild wird erzeugt');
  expect(await page.evaluate(() => window.wbsCanvases.map((canvas) => canvas.width * canvas.height))).toEqual([0]);
});

test('Scheitert das Zeichnen eines PNG, gibt die Karte die Zeichenfläche trotzdem frei', async ({ page }) => {
  // Ein Browser, dessen Zeichenfläche das Bild nicht annimmt; die Zeichenflächen, auf denen es versucht wurde, werden gemerkt.
  await page.addInitScript(() => {
    window.wbsCanvases = [];
    CanvasRenderingContext2D.prototype.drawImage = function drawImage() {
      window.wbsCanvases.push(this.canvas);
      throw new Error('Zeichnen ist gesperrt');
    };
  });
  await open(page);
  await button(page, 'export').click();
  const box = dialog(page);
  await box.locator('input[name="format"][value="png"]').check();
  await box.locator('button[name="confirm"]').click();
  await expect(notice(page)).toContainText('Der Export ist nicht gelungen.');
  // Sonst hielte sie ihren Speicher, bis der Browser aufräumt – gerade vor einem zweiten Anlauf.
  expect(await page.evaluate(() => window.wbsCanvases.map((canvas) => canvas.width * canvas.height))).toEqual([0]);
});

// Wo die Knoten in einer SVG-Datei stehen (linke obere Ecke ihrer Karte, in Punkten der Karte) – und was
// von der Marke „frei platziert“ darin stünde. Klassen trägt das Abbild nicht: Zu erkennen wäre sie an
// ihrer Raute und an ihrem Hinweistext.
const readPlaces = (page, source) => page.evaluate((text) => {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const places = {};
  for (const label of doc.querySelectorAll('g[transform] > text')) {
    const at = /^translate\((-?[\d.]+)[ ,]+(-?[\d.]+)\)$/.exec(label.parentNode.getAttribute('transform'));
    if (at) places[label.textContent] = { x: Number(at[1]), y: Number(at[2]) };
  }
  return {
    places,
    diamonds: [...doc.querySelectorAll('path')].filter((path) => /^M0,-4\.5 L4\.5,0 /.test(path.getAttribute('d') ?? '')).length,
    titles: [...doc.querySelectorAll('title')].map((title) => title.textContent),
  };
}, source.toString('utf8'));

// Die Marke „frei platziert“ ist ein Bedienelement (ein Klick setzt die Position zurück): Im Abbild
// steht der Knoten an seinem Platz, die Marke fehlt mit Absicht.
test('Ein frei platzierter Knoten steht im Abbild, wo er auf der Karte liegt, ohne die Marke „frei platziert“', async ({ page }) => {
  await open(page);
  const cardOf = (subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
  const start = await cardOf('Lager');
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 8, start.y + start.height / 2 + 4, { steps: 2 });
  await page.mouse.move(start.x + start.width / 2 + 40, start.y + start.height / 2 + 150, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, 'Lager')).toHaveClass(/wbs-free/);
  // So sieht die Marke auf der Karte aus – genau danach sucht der Test unten im Abbild.
  const mark = node(page, 'Lager').locator('.wbs-free-mark');
  await expect(mark).toHaveCount(1);
  await expect(mark.locator('path')).toHaveAttribute('d', /^M0,-4\.5 L4\.5,0 /);
  expect(await mark.locator('title').textContent()).toBe('Frei platziert');

  const file = await exportFile(page, { format: 'svg', legend: false, title: false, date: false });
  const svg = await readPlaces(page, file.buffer);
  expect(svg.diamonds, 'Rauten der Marke im Abbild').toBe(0);
  expect(svg.titles).not.toContain('Frei platziert');

  // Der Platz: „Lager“ liegt im Abbild zur Mitte der Karte wie auf dem Bildschirm – dort, wohin es gezogen
  // wurde. Der Maßstab des Bildschirms ergibt sich aus zwei Knoten, die nicht bewegt wurden.
  const [haupt, konzept, lager] = [await cardOf('Haupt'), await cardOf('Konzept'), await cardOf('Lager')];
  expect(lager.y - start.y, '„Lager“ liegt auf der Karte nicht mehr im Stapel').toBeGreaterThan(100);
  const { Haupt, Konzept, Lager } = svg.places;
  for (const place of [Haupt, Konzept, Lager]) expect(place).toBeTruthy();
  expect(Math.abs(Konzept.x - Haupt.x)).toBeGreaterThan(50);
  const zoom = (konzept.x - haupt.x) / (Konzept.x - Haupt.x);
  expect(zoom).toBeGreaterThan(0);
  expect(Math.abs((Lager.x - Haupt.x) - (lager.x - haupt.x) / zoom), 'waagrechter Abstand zur Mitte').toBeLessThan(1);
  expect(Math.abs((Lager.y - Haupt.y) - (lager.y - haupt.y) / zoom), 'senkrechter Abstand zur Mitte').toBeLessThan(1);
});

// --- Offene Punkte nach der Nacharbeit ---

// Jedes PNG wartet, bis der Test es freigibt (finish) oder scheitern lässt (fail): So laufen mehrere Exporte
// nachweislich zugleich, in der Reihenfolge, die der Test bestimmt.
const holdPngs = (page) => page.addInitScript(() => {
  const original = HTMLCanvasElement.prototype.toBlob;
  window.wbsHeld = [];
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback, ...rest) {
    window.wbsHeld.push({ finish: () => original.call(this, callback, ...rest), fail: () => callback(null) });
  };
});
// Startet einen PNG-Export und wartet, bis er als der count-te am Bild rechnet.
// options: { area: 'all' | 'view', scale: 1 | 2 | 3 } – ohne Angabe bleibt, was der Dialog vorschlägt
async function startPng(page, count, options = {}) {
  await button(page, 'export').click();
  const box = dialog(page);
  await box.locator('input[name="format"][value="png"]').check();
  if (options.area) await box.locator(`input[name="area"][value="${options.area}"]`).check();
  if (options.scale) await box.locator('select[name="scale"]').selectOption(String(options.scale));
  await box.locator('button[name="confirm"]').click();
  await expect(box).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.wbsHeld.length)).toBe(count);
}
const WORKING = 'Das Bild wird erzeugt';
const FAILED = 'Der Export ist nicht gelungen.';

test('Zwei PNG-Exporte zugleich: Endet der erste, steht der Hinweis weiter, bis auch der zweite fertig ist', async ({ page }) => {
  await holdPngs(page);
  await open(page);
  await startPng(page, 1);
  await expect(notice(page)).toContainText(WORKING);
  await startPng(page, 2);
  await expect(notice(page)).toContainText(WORKING);

  const first = page.waitForEvent('download');
  await page.evaluate(() => window.wbsHeld[0].finish());
  await first;
  await expect(notice(page).locator('.wbs-notice-item')).toHaveText([/Das Bild wird erzeugt/]); // der zweite rechnet noch
  const second = page.waitForEvent('download');
  await page.evaluate(() => window.wbsHeld[1].finish());
  await second;
  await expect(notice(page)).not.toContainText(WORKING);
});

test('Zwei PNG-Exporte zugleich: Scheitert der eine, wird das gemeldet und bleibt stehen, auch wenn der andere gelingt', async ({ page }) => {
  await holdPngs(page);
  await open(page);
  await startPng(page, 1);
  await startPng(page, 2);

  // Der erste scheitert: Die Karte sagt es – und der zweite läuft sichtbar weiter.
  await page.evaluate(() => window.wbsHeld[0].fail());
  await expect(notice(page)).toContainText(FAILED);
  await expect(notice(page)).toContainText(WORKING);
  // Der zweite gelingt: Seine Datei kommt, „… wird erzeugt“ geht – die Meldung über den ersten bleibt.
  const second = page.waitForEvent('download');
  await page.evaluate(() => window.wbsHeld[1].finish());
  await second;
  await expect(notice(page)).not.toContainText(WORKING);
  await expect(notice(page)).toContainText(FAILED);

  // Der nächste Export räumt die alte Meldung weg.
  await startPng(page, 3);
  await expect(notice(page)).not.toContainText(FAILED);
  await expect(notice(page)).toContainText(WORKING);
  const third = page.waitForEvent('download');
  await page.evaluate(() => window.wbsHeld[2].finish());
  await third;
  await expect(notice(page)).not.toContainText(WORKING);
});

test('Zwei PNG-Exporte scheitern zugleich: zwei Hinweise, und jeder sagt, zu welchem Export er gehört', async ({ page }) => {
  await holdPngs(page);
  await open(page);
  await startPng(page, 1, { area: 'all', scale: 3 });
  await startPng(page, 2, { area: 'view', scale: 1 });
  // Der zweite scheitert zuerst, dann der erste: Die Hinweise stehen in dieser Reihenfolge – und sagen, wer wer ist.
  await page.evaluate(() => window.wbsHeld[1].fail());
  await page.evaluate(() => window.wbsHeld[0].fail());
  const texts = notice(page).locator('.wbs-notice-item > span').filter({ hasText: FAILED });
  await expect(texts).toHaveText([
    /^PNG von \d{2}:\d{2}:\d{2} \(Aktueller Ausschnitt, einfach\) – Der Export ist nicht gelungen\.$/,
    /^PNG von \d{2}:\d{2}:\d{2} \(Ganze Karte, dreifach\) – Der Export ist nicht gelungen\.$/,
  ]);
  await expect(notice(page)).not.toContainText(WORKING);

  // Zweimal dieselbe Wahl, beide scheitern: Die Uhrzeit des Starts hält die Hinweise auseinander.
  await startPng(page, 3, { area: 'all', scale: 2 });
  await expect(texts).toHaveCount(0); // der nächste Export hat die alten Meldungen weggeräumt
  await page.waitForTimeout(1100); // die Uhrzeit nennt Sekunden
  await startPng(page, 4);
  await page.evaluate(() => { window.wbsHeld[2].fail(); window.wbsHeld[3].fail(); });
  await expect(texts).toHaveText([/\(Ganze Karte, doppelt\) – Der Export ist nicht gelungen\.$/, /\(Ganze Karte, doppelt\) – Der Export ist nicht gelungen\.$/]);
  const [first, second] = await texts.allTextContents();
  expect(first).not.toBe(second);
});

test('Ein Export, der hängt, hält keinen anderen auf: Der nächste entsteht, und die Karte sagt weiter, dass einer läuft', async ({ page }) => {
  await holdPngs(page);
  await open(page);
  await startPng(page, 1); // dieser endet nie
  for (const count of [2, 3]) {
    await startPng(page, count);
    const file = page.waitForEvent('download');
    await page.evaluate((index) => window.wbsHeld[index].finish(), count - 1);
    expect((await file).suggestedFilename()).toMatch(/\.png$/);
    await expect(notice(page)).toContainText(WORKING); // der hängende läuft noch
  }
});
