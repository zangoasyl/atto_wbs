// Prüflauf gegen ein installiertes Paket (dev/prod-check): Redmine im Produktionsmodus unter einem
// Unterpfad, das Plugin aus dem Paket. Läuft nur, wenn dev/prod-check die Phase nennt.
// Die Phase „install“ sorgt auch für alles, was nach der Deinstallation in Redmines Tabellen bleibt
// (Modul im Projekt, Rechte der Rollen, gespeicherte Einstellungen, attoWBS als Modul für neue
// Projekte); die Phase „reinstall“ prüft, dass es wieder gilt. Was genau bleibt, hält
// dev/prod-leftovers.rb fest.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, createQuery, ROOT } from './helpers.js';

const PHASE = process.env.ATTO_WBS_PHASE;
const STATE = process.env.ATTO_WBS_STATE;
// Der feste Schlüssel aus dev/seed.rb, wie in helpers.js.
const API_HEADERS = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
// Die Einstellung, die vor der Deinstallation gespeichert wird (Vorgabe: 30 Tage).
const STALE_DAYS = 45;
// Administration › Einstellungen › Projekte: attoWBS unter den Modulen für neue Projekte.
const presetBox = (page) => page.locator('#tab-content-projects input[name="settings[default_projects_modules][]"][value="atto_wbs"]');
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
];

test.skip(!PHASE, 'läuft nur über dev/prod-check');
test.describe.configure({ mode: 'serial' });

const readState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');
const submenu = (page) => page.locator('.wbs-menu.wbs-submenu');
const side = (page) => page.locator('aside.wbs-sidebar');
const saveButton = (page) => page.locator('.wbs-toolbar button[name="save"]');

// Merkt sich jede Antwort: Unter einem Unterpfad darf keine Adresse an ihm vorbeigehen.
function watchResponses(page) {
  const seen = [];
  page.on('response', (response) => {
    const { origin, pathname } = new URL(response.url());
    if (origin === new URL(process.env.ATTO_WBS_URL).origin) seen.push({ status: response.status(), path: pathname });
  });
  return seen;
}

test.describe('Installiert', () => {
  test.skip(PHASE !== 'install');
  let errors;
  test.beforeEach(({ page }) => { errors = watchErrors(page); });
  test.afterEach(() => expect(errors, 'Konsolenfehler').toEqual([]));

  test('Unter dem Unterpfad lädt die Karte; Skript, Stil und Daten kommen von dort', async ({ page, request }) => {
    expect(ROOT, 'der Prüflauf läuft unter einem Unterpfad').toBe('/redmine');
    const project = await createProject(request, { name: 'Paket', issues: TREE });
    fs.writeFileSync(STATE, JSON.stringify(project));
    const seen = watchResponses(page);
    await login(page, 'alice');
    await openMap(page, project.identifier);

    await expect(page.locator('g.wbs-node')).toHaveCount(6);
    expect(seen.filter((item) => !item.path.startsWith(`${ROOT}/`)), 'Adressen ohne den Unterpfad').toEqual([]);
    expect(seen.filter((item) => item.status >= 400), 'fehlgeschlagene Anfragen').toEqual([]);
    const paths = seen.map((item) => item.path);
    expect(paths.some((path) => /\/assets\/.*atto_wbs.*\.js$/.test(path)), 'das Skript der Karte').toBe(true);
    expect(paths.some((path) => /\/assets\/.*atto_wbs.*\.css$/.test(path)), 'das Stylesheet der Karte').toBe(true);
    expect(paths).toContain(`${ROOT}/projects/${project.identifier}/atto_wbs/data`);
  });

  test('Der Filter wertet eine gespeicherte Abfrage aus – auch diese Anfrage geht über den Unterpfad', async ({ page }) => {
    const project = readState();
    await login(page, 'alice');
    const queryId = await createQuery(page, project.identifier, 'Nur Betrieb', 'subject', '~', ['Betrieb']);
    const seen = watchResponses(page);
    await openMap(page, project.identifier);
    await page.locator('.wbs-toolbar button[name="filter"]').click();
    await page.locator('.wbs-toolbar div.wbs-filter select[name="filter-query"]').selectOption(String(queryId));
    await expect(page.locator('.wbs-toolbar .wbs-filter-info')).toHaveText('1 von 5 Tickets');
    await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-dim/);
    await expect(node(page, 'Einkauf')).toHaveClass(/wbs-dim/);
    expect(seen.map((item) => item.path)).toContain(`${ROOT}/projects/${project.identifier}/atto_wbs/query`);
    expect(seen.filter((item) => !item.path.startsWith(`${ROOT}/`)), 'Adressen ohne den Unterpfad').toEqual([]);
    expect(seen.filter((item) => item.status >= 400), 'fehlgeschlagene Anfragen').toEqual([]);
  });

  test('Anlegen, Umhängen, frei Platzieren und ein Rahmen werden gespeichert und sind nach dem Neuladen da', async ({ page, request }) => {
    const project = readState();
    const seen = watchResponses(page);
    await login(page, 'alice');
    await openMap(page, project.identifier);

    await node(page, 'Betrieb').click();
    await page.keyboard.press('Tab');
    await page.keyboard.type('Neu im Paket');
    await page.keyboard.press('Enter');
    await expect(node(page, 'Neu im Paket')).toHaveClass(/wbs-new/);

    // Umhängen ohne Maus.
    await node(page, 'Einkauf').click();
    await page.keyboard.press('Control+x');
    await node(page, 'Konzept').click();
    await page.keyboard.press('Control+v');
    await expect(node(page, 'Einkauf')).toHaveClass(/wbs-changed/);

    // Frei platzieren: mit Alt ins Leere ziehen.
    const stage = await page.locator('.wbs-stage').boundingBox();
    const from = await node(page, 'Abnahme').locator('rect.wbs-card').first().boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + 30, { steps: 3 });
    await page.mouse.move(stage.x + stage.width * 0.45, stage.y + stage.height - 70, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect(node(page, 'Abnahme')).toHaveClass(/wbs-free/);

    // Ein Rahmen um einen Ast.
    await node(page, 'Konzept').click({ button: 'right' });
    await menu(page).locator('[data-name="frame"]').click();
    await submenu(page).locator('[data-name="frame-new"]').click();
    await page.keyboard.type('Phase 1');
    await page.keyboard.press('Enter');
    await expect(page.locator('g.wbs-frame')).toHaveCount(1);

    await page.keyboard.press('Control+s');
    await expect(saveButton(page)).toBeDisabled();
    await expect(page.locator('g.wbs-new, g.wbs-changed')).toHaveCount(0);
    expect(seen.filter((item) => item.status >= 400 || !item.path.startsWith(`${ROOT}/`))).toEqual([]);

    await page.reload();
    await expect(page.locator('g.wbs-node').first()).toBeVisible();
    await expect(node(page, 'Abnahme')).toHaveClass(/wbs-free/);
    await expect(page.locator('g.wbs-frame')).toHaveCount(1);
    await expect(page.locator('g.wbs-frame')).toContainText('Phase 1');
    const issues = await issuesOf(request, project.id);
    const by = (subject) => issues.find((issue) => issue.subject === subject);
    expect(by('Neu im Paket').parent?.id).toBe(project.ids.Betrieb);
    expect(by('Einkauf').parent?.id).toBe(project.ids.Konzept);
  });

  test('Seitenleiste lädt die Details, ein Kommentar wird gespeichert, „In Redmine öffnen“ führt zum Ticket', async ({ page }) => {
    const project = readState();
    const seen = watchResponses(page);
    await login(page, 'alice');
    await openMap(page, project.identifier);
    await node(page, 'Betrieb').click();
    await expect(side(page).locator('[name="status_id"]')).toBeVisible();
    await side(page).locator('[name="comment"]').fill('Kommentar aus dem Paket');
    await side(page).locator('button[name="comment-save"]').click();
    await expect(side(page).locator('.wbs-journal').filter({ hasText: 'Kommentar aus dem Paket' })).toHaveCount(1);

    await node(page, 'Betrieb').click({ button: 'right' });
    const [popup] = await Promise.all([page.waitForEvent('popup'), menu(page).locator('[data-name="open"]').click()]);
    await popup.waitForLoadState('domcontentloaded');
    expect(new URL(popup.url()).pathname).toBe(`${ROOT}/issues/${project.ids.Betrieb}`);
    await expect(popup.locator('#content')).toContainText('Kommentar aus dem Paket');
    await popup.close();
    expect(seen.filter((item) => item.status >= 400 || !item.path.startsWith(`${ROOT}/`))).toEqual([]);
  });

  test('Export als SVG-Datei und die Einstellungen des Plugins', async ({ page }) => {
    const project = readState();
    await login(page, 'admin');
    await openMap(page, project.identifier);
    await page.locator('.wbs-toolbar button[name="export"]').click();
    const box = page.locator('dialog.wbs-export');
    await box.locator('input[name="format"][value="svg"]').check();
    const [download] = await Promise.all([page.waitForEvent('download'), box.locator('button[name="confirm"]').click()]);
    expect(download.suggestedFilename()).toMatch(/^attowbs-.*\.svg$/);
    expect(fs.readFileSync(await download.path(), 'utf8')).toContain('Konzept');

    await page.goto(`${ROOT}/settings/plugin/atto_wbs`);
    await expect(page.locator('#settings_max_issues')).toHaveValue('2000');
    await page.locator('#settings_stale_days').fill(String(STALE_DAYS));
    await page.locator('#settings form input[type="submit"], form[action*="settings/plugin/atto_wbs"] input[type="submit"]').first().click();
    await expect(page.locator('#flash_notice')).toBeVisible();
    await expect(page.locator('#settings_stale_days')).toHaveValue(String(STALE_DAYS));
  });

  test('attoWBS wird Modul für neue Projekte – auch das führt Redmine in seinen eigenen Tabellen', async ({ page }) => {
    await login(page, 'admin');
    await page.goto(`${ROOT}/settings?tab=projects`);
    await presetBox(page).check();
    await page.locator('#tab-content-projects input[type="submit"]').click();
    await expect(page.locator('#flash_notice')).toBeVisible();
    await expect(presetBox(page)).toBeChecked();
  });
});

test.describe('Nach Deinstallation und erneuter Installation', () => {
  test.skip(PHASE !== 'reinstall');

  test('Modul, Rechte und Einstellungen hat Redmine behalten: Sie gelten wieder, ohne dass jemand etwas einschaltet', async ({ page }) => {
    const project = readState();
    const errors = watchErrors(page);
    // Modul im Projekt und Recht „attoWBS ansehen“: Sonst käme alice nicht auf die Karte.
    await login(page, 'alice');
    await openMap(page, project.identifier);
    const data = await (await page.request.get(`${ROOT}/projects/${project.identifier}/atto_wbs/data`)).json();
    expect(data.layout.can_save, 'Recht „Anordnung speichern“ der Rolle Manager').toBe(true);
    expect(data.warnings.stale_days, 'die gespeicherte Einstellung').toBe(STALE_DAYS);
    expect(errors).toEqual([]);
  });

  test('attoWBS ist weiter Modul für neue Projekte: Ein Projekt ohne Angabe von Modulen hat die Karte', async ({ page, request }) => {
    const identifier = `vorgabe-${Date.now().toString(36)}`;
    const created = await request.post(`${ROOT}/projects.json`, { headers: API_HEADERS, data: { project: { name: 'Vorgabe', identifier } } });
    expect(created.ok(), `Projekt anlegen → ${created.status()}`).toBe(true);
    await login(page, 'admin');
    await page.goto(`${ROOT}/settings?tab=projects`);
    await expect(presetBox(page)).toBeChecked();
    await openMap(page, identifier);
    await expect(node(page, 'Vorgabe')).toBeVisible();
    await deleteProject(request, (await created.json()).project.id);
  });

  test('Die Tickets sind unberührt, die gespeicherte Anordnung ist weg', async ({ page, request }) => {
    const project = readState();
    const errors = watchErrors(page);
    await login(page, 'alice');
    await openMap(page, project.identifier);
    await expect(node(page, 'Neu im Paket')).toBeVisible();
    await expect(page.locator('g.wbs-free')).toHaveCount(0);
    await expect(page.locator('g.wbs-frame')).toHaveCount(0);
    const issues = await issuesOf(request, project.id);
    expect(issues.find((issue) => issue.subject === 'Einkauf').parent?.id).toBe(project.ids.Konzept);
    expect(errors).toEqual([]);
    await deleteProject(request, project.id);
  });
});
