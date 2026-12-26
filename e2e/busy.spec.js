// Nachsehen, während Redmine WIRKLICH noch am Speichern arbeitet – ohne Attrappe: Die Sperre des Servers
// (AttoWbs::ApplyLock) und die Nachfrage der Karte (settle) zusammen. Die Tests mit Attrappe stehen in save.spec.js.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf } from './helpers.js';

const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');

test('Echter Server: Die Antwort geht verloren, während Redmine noch speichert – die Karte fragt von selbst weiter, bis sie da ist, und nichts entsteht doppelt', async ({ page, request }) => {
  test.setTimeout(240_000);
  const errors = watchErrors(page);
  const subjects = Array.from({ length: 45 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  const many = await createProject(request, { name: 'Viele', issues: subjects.map((subject) => ({ subject })) });
  try {
    await login(page, 'alice');
    await openMap(page, many.identifier);
    // 45 Änderungen des Status und ein neues Ticket: eine Portion, an der Redmine einige Sekunden arbeitet.
    await node(page, 'Ticket 01').click();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(45);
    await node(page, 'Ticket 01').click({ button: 'right' });
    await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
    await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
    await node(page, 'Ticket 01').click();
    await page.keyboard.press('Tab');
    await page.keyboard.type('Nur einmal');
    await page.keyboard.press('Enter');
    await expect(button(page, 'save')).toHaveText('Speichern (46)');

    const answers = []; // was der Server dem Nachsehen geantwortet hat
    page.on('response', async (response) => {
      if (response.url().endsWith('/atto_wbs/settle')) answers.push((await response.json().catch(() => ({}))).state);
    });
    let finished = null;
    let took = 0;
    await page.route('**/atto_wbs/apply', async (route) => {
      const start = Date.now();
      finished = route.fetch().then(() => { took = Date.now() - start; return true; }, () => false); // Redmine arbeitet …
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // … und hat sicher begonnen,
      await route.abort('connectionreset'); // als die Verbindung abbricht
    });
    await button(page, 'save').click();
    await expect(notice(page)).toContainText('Redmine arbeitet noch am letzten Speichern. Die Karte wartet', { timeout: 60_000 });
    // Kein weiterer Klick: Ist Redmine fertig, steht das Ergebnis da, als wäre nichts gewesen.
    await expect(notice(page)).toContainText('46 Änderungen gespeichert.', { timeout: 120_000 });
    await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
    errors.length = 0; // der Browser meldet den Abbruch selbst
    await page.unroute('**/atto_wbs/apply');
    expect(await finished).toBe(true); // Redmine ist fertig
    expect(took, 'Redmine hat lange genug gearbeitet, dass das Nachsehen es dabei antraf').toBeGreaterThan(500);
    // Die Antworten liest der Lauscher oben nebenher: abwarten, bis er sie notiert hat.
    await expect.poll(() => answers.at(-1)).toBe('done');
    expect(new Set(answers.slice(0, -1))).toEqual(new Set(['busy']));
    await expect(page.locator('g.wbs-new')).toHaveCount(0);
    const issues = await issuesOf(request, many.id);
    expect(issues.filter((issue) => issue.subject === 'Nur einmal')).toHaveLength(1);
    expect(issues.filter((issue) => issue.status.name === 'In Bearbeitung')).toHaveLength(45);
    expect(errors, 'Konsolenfehler').toEqual([]);
  } finally {
    await deleteProject(request, many.id);
  }
});
