// Ladegrenze (Etappe 8): Über der Grenze sagt die Karte, was fehlt – und kennzeichnet Tickets,
// deren Oberticket nur deshalb nicht in der Karte steht.
import { test, expect } from '@playwright/test';
import { LOOKUPS, login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, issuesOf, ROOT } from './helpers.js';

let errors;
let project;

test.beforeEach(({ page }) => { errors = watchErrors(page); });

// Die Ladegrenze ist eine Einstellung des ganzen Systems: Jeder Test stellt sie zurück.
async function setLimit(page, value) {
  await page.goto(`${ROOT}/settings/plugin/atto_wbs`);
  await page.locator('#settings_max_issues').fill(String(value));
  await page.locator('#settings_max_issues').press('Enter');
  await expect(page.locator('#flash_notice')).toBeVisible();
  await expect(page.locator('#settings_max_issues')).toHaveValue(String(value));
}

test.afterEach(async ({ page, request }) => {
  await setLimit(page, 2000);
  if (project) await deleteProject(request, project.id);
  project = null;
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const notice = (page) => page.locator('.wbs-app .wbs-notice');
const showClosed = (page) => page.locator('.wbs-toolbar input[name="show-closed"]');

test('Über der Ladegrenze: Der Hinweis sagt, dass erledigte Tickets fehlen und in den Summen nicht mitzählen; „Erledigte zeigen“ ruht', async ({ page, request }) => {
  project = await createProject(request, {
    name: 'Groß', issues: [{ subject: 'Offen 1' }, { subject: 'Offen 2' }, { subject: 'Zu 1', closed: true }, { subject: 'Zu 2', closed: true }, { subject: 'Zu 3', closed: true }],
  });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);

  await expect(notice(page)).toContainText('Geladen sind nur die offenen Tickets');
  await expect(notice(page)).toContainText('Erledigte fehlen und zählen in den Summen nicht mit');
  await expect(page.locator('g.wbs-issue')).toHaveCount(2);
  await expect(showClosed(page)).toBeDisabled();
  await expect(showClosed(page).locator('xpath=ancestor::label')).toHaveAttribute('title', 'Erledigte Tickets sind in dieser Karte nicht geladen.');

  // Wer hier nach erledigten filtert, liest einen Hinweis – nicht zwei, die sich widersprechen –, und der
  // gesperrte Schalter bleibt aus.
  await page.locator('.wbs-toolbar button[name="filter"]').click();
  await page.locator('.wbs-toolbar div.wbs-filter select[name="filter-status"]').selectOption('closed');
  await page.keyboard.press('Escape');
  await expect(notice(page)).toContainText('Der Filter sucht erledigte Tickets. Diese Karte hat sie nicht geladen, weil sie zu groß ist.');
  await expect(notice(page)).not.toContainText('Erledigte Tickets werden jetzt gezeigt.');
  await expect(showClosed(page)).not.toBeChecked();

  // Unter der Grenze ist alles wie gewohnt.
  await setLimit(page, 2000);
  await openMap(page, project.identifier);
  await expect(notice(page)).not.toContainText('Geladen sind nur');
  await expect(showClosed(page)).toBeEnabled();
  await showClosed(page).check();
  await expect(page.locator('g.wbs-issue')).toHaveCount(5);
});

test('Abgeschnitten: Ein Ticket, dessen Oberticket nicht mehr geladen wurde, trägt ⋯ #ID statt ↗ #ID und sagt, warum', async ({ page, request }) => {
  // Das Oberticket hat die höchste Nummer und fällt deshalb dem Abschneiden zum Opfer.
  project = await createProject(request, { name: 'Zu groß', issues: [{ subject: 'Kind' }, { subject: 'Zweites' }, { subject: 'Drittes' }, { subject: 'Ober' }] });
  await updateIssue(request, project.ids.Kind, { parent_issue_id: project.ids.Ober });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);

  await expect(notice(page)).toContainText('Geladen sind nur die ersten 3 offenen Tickets');
  await expect(notice(page)).toContainText('zählt in den Summen nicht mit');
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await expect(node(page, 'Ober')).toHaveCount(0);
  await expect(node(page, 'Kind').locator('text.wbs-ext')).toHaveText(`⋯ #${project.ids.Ober}`);
  await expect(node(page, 'Kind')).toHaveAttribute('aria-label', new RegExp(`Oberticket #${project.ids.Ober} ist nicht geladen`));
  await expect(node(page, 'Zweites').locator('text.wbs-ext')).toHaveCount(0);

  // Der Tooltip nennt den Grund.
  const card = await node(page, 'Kind').locator('rect.wbs-card').first().boundingBox();
  await page.mouse.move(card.x + 20, card.y + card.height / 2);
  await page.mouse.move(card.x + 24, card.y + card.height / 2);
  await expect(page.locator('.wbs-tip .wbs-tip-note')).toHaveText(`Oberticket #${project.ids.Ober} ist nicht geladen: Die Karte ist zu groß.`);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Überschreitet die Karte die Ladegrenze erst durch ein Speichern, erscheinen Hinweis und Sperre sofort – nicht erst nach dem Neuladen', async ({ page, request }) => {
  project = await createProject(request, { name: 'Wächst', issues: [{ subject: 'Offen 1' }, { subject: 'Offen 2' }, { subject: 'Zu 1', closed: true }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(notice(page)).not.toContainText('Geladen sind nur');
  await expect(showClosed(page)).toBeEnabled();

  await node(page, 'Offen 1').click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Offen 3');
  await page.keyboard.press('Enter');
  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).toContainText('Geladen sind nur die offenen Tickets');
  await expect(showClosed(page)).toBeDisabled();
});

test('Abgeschnitten: Ein gespeicherter Umzug gilt nicht als entfallen, wenn sein Ziel danach nicht mehr geladen ist', async ({ page, request }) => {
  // „Früh“ hat die kleinste Nummer und ist erledigt: Geladen sind die drei offenen Tickets.
  project = await createProject(request, { name: 'Rutscht', issues: [{ subject: 'Früh', closed: true }, { subject: 'Kind' }, { subject: 'Zweites' }, { subject: 'Ziel' }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await node(page, 'Kind').click();
  await page.keyboard.press('Control+x');
  await node(page, 'Ziel').click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toHaveText('Speichern (1)');

  // Jemand öffnet „Früh“ wieder: Jetzt sind vier Tickets offen, und „Ziel“ mit der höchsten Nummer wird abgeschnitten.
  await updateIssue(request, project.ids['Früh'], { status_id: 1 });
  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(node(page, 'Ziel')).toHaveCount(0);
  await expect(node(page, 'Kind').locator('text.wbs-ext')).toHaveText(`⋯ #${project.ids.Ziel}`);
  // Der Umzug steht in Redmine – die Karte darf nicht sagen, er sei entfallen.
  await expect(notice(page)).not.toContainText('entfällt');
  const kind = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Kind');
  expect(kind.parent?.id).toBe(project.ids.Ziel);
});

test('Über der Ladegrenze: Lehnt Redmine den Umzug unter ein inzwischen erledigtes Ticket ab, nennt die Karte Redmines Grund', async ({ page, request }) => {
  // „Alt“ ist erledigt: Geladen sind die drei offenen Tickets.
  project = await createProject(request, { name: 'Zu', issues: [{ subject: 'Alt', closed: true }, { subject: 'Kind' }, { subject: 'Zweites' }, { subject: 'Ziel' }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await node(page, 'Kind').click();
  await page.keyboard.press('Control+x');
  await node(page, 'Ziel').click();
  await page.keyboard.press('Control+v');
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toHaveText('Speichern (1)');

  // Jemand erledigt „Ziel“: Es gibt das Ticket noch, über der Ladegrenze steht es aber nicht mehr in der Karte.
  await updateIssue(request, project.ids.Ziel, { status_id: 5 });
  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(notice(page)).toContainText(`Der Umzug von #${project.ids.Kind} „Kind“ entfällt – Redmine hat ihn abgelehnt: Ein offenes Ticket kann nicht an ein geschlossenes übergeordnetes Ticket angehängt werden.`);
  await expect(notice(page)).not.toContainText('gibt es in Redmine nicht mehr');
  await expect(node(page, 'Ziel')).toHaveCount(0);
  const kind = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Kind');
  expect(kind.parent).toBeUndefined();
});

test('Über der Ladegrenze: Ein Ticket erledigt, die Antwort geht verloren, die Änderung zurückgenommen – die Karte sagt, dass sie angekommen sein kann', async ({ page, request }) => {
  // „Alt“ ist erledigt: Geladen sind die drei offenen Tickets. Wird eines erledigt, lädt die Karte es danach nicht mehr.
  project = await createProject(request, { name: 'Erledigt', issues: [{ subject: 'Alt', closed: true }, { subject: 'Eins' }, { subject: 'Zwei' }, { subject: 'Drei' }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await node(page, 'Drei').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'Erledigt', exact: true }).click();
  const save = page.locator('.wbs-toolbar button[name="save"]');
  await expect(save).toHaveText('Speichern (1)');

  // Die Änderung kommt an, die Antwort nicht – und auch das Nachsehen scheitert.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await save.click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  await page.locator('.wbs-toolbar button[name="undo"]').click();
  await expect(save).toBeEnabled(); // es gibt etwas zu tun: nachsehen
  await save.click();
  // Die abgeholte Antwort sagt es genau: Sie war gespeichert – nicht nur „kann angekommen sein“.
  await expect(notice(page)).toContainText(`Was du an #${project.ids.Drei} „Drei“ zurückgenommen hast, war schon in Redmine gespeichert. Das Ticket steht nicht mehr in der Karte`);
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).not.toContainText('Alles stand schon in Redmine');
  await expect(node(page, 'Drei')).toHaveCount(0);
  const drei = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Drei');
  expect(drei.status.name).toBe('Erledigt');
});

// Ein Ticket über der Ladegrenze erledigen; die Änderung kommt an, die Antwort nicht – und auch das Nachsehen scheitert.
async function closeWithLostAnswer(page, request) {
  // „Alt“ ist erledigt: Geladen sind die drei offenen Tickets. Wird eines erledigt, lädt die Karte es danach nicht mehr.
  project = await createProject(request, { name: 'Erledigt', issues: [{ subject: 'Alt', closed: true }, { subject: 'Eins' }, { subject: 'Zwei' }, { subject: 'Drei' }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await node(page, 'Drei').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'Erledigt', exact: true }).click();
  const save = page.locator('.wbs-toolbar button[name="save"]');
  await expect(save).toHaveText('Speichern (1)');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await save.click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
  return save;
}

test('Über der Ladegrenze: Ein Ticket erledigt, die Antwort geht verloren, die Änderung behalten – die Karte sagt, dass sie gespeichert ist und das Ticket nicht mehr gezeigt wird', async ({ page, request }) => {
  const save = await closeWithLostAnswer(page, request);
  await save.click(); // sieht nach
  await expect(notice(page)).toContainText(`Die Änderungen an #${project.ids.Drei} „Drei“ sind gespeichert. Das Ticket ist jetzt erledigt und steht deshalb nicht mehr in der Karte`);
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).not.toContainText('entfallen');
  await expect(node(page, 'Drei')).toHaveCount(0);
  await expect(save).toBeDisabled();
  const drei = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Drei');
  expect(drei.status.name).toBe('Erledigt');
});

test('Über der Ladegrenze: Ein Ticket erledigt, die Antwort geht verloren, Seite neu geladen – auch beim Wiederherstellen des Entwurfs gilt die Änderung als gespeichert, nicht als entfallen', async ({ page, request }) => {
  await closeWithLostAnswer(page, request);
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(page.locator('g.wbs-issue')).toHaveCount(2);
  await page.locator('.wbs-notice-item button[name="restore"]').click();
  // Der neu geladene Stand kennt das Ticket nicht mehr: Die abgeholte Antwort belegt, dass die Änderung angekommen ist,
  // und den Betreff nennt der Entwurf.
  await expect(notice(page)).toContainText(`Die Änderungen an #${project.ids.Drei} „Drei“ sind gespeichert. Das Ticket ist jetzt erledigt und steht deshalb nicht mehr in der Karte`);
  await expect(notice(page)).toContainText('Vom letzten Speichern vor dem Neuladen: 1 Änderung gespeichert. Vom Entwurf ist nichts mehr zu speichern.');
  await expect(notice(page)).not.toContainText('entfallen');
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toBeDisabled();
});

test('Über der Ladegrenze: Jemand anderes erledigt das Ticket mit einem anderen Status, die eigene Änderung endet im Konflikt, die Antwort geht verloren – die Karte sagt „nicht gespeichert“ und warum', async ({ page, request }) => {
  // „Alt“ ist erledigt: Geladen sind die drei offenen Tickets. Wird eines erledigt, lädt die Karte es danach nicht mehr.
  project = await createProject(request, { name: 'Fremd erledigt', issues: [{ subject: 'Alt', closed: true }, { subject: 'Eins' }, { subject: 'Zwei' }, { subject: 'Drei' }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);

  // „Drei“ umbenennen und erledigen.
  await node(page, 'Drei').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Fertig');
  await page.keyboard.press('Enter');
  await node(page, 'Fertig').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'Erledigt', exact: true }).click();
  const save = page.locator('.wbs-toolbar button[name="save"]');
  await expect(save).toHaveText('Speichern (1)');

  // Inzwischen weist jemand anderes das Ticket ab: auch ein erledigter Status, aber nicht der eigene.
  const { issue_statuses: statuses } = await (await page.request.get(`${ROOT}/issue_statuses.json`)).json();
  const rejected = statuses.find((status) => status.is_closed && status.name !== 'Erledigt');
  await updateIssue(request, project.ids.Drei, { status_id: rejected.id }, 'alice');

  // Redmine meldet den Konflikt und speichert nichts von der eigenen Änderung – die Antwort geht verloren, die Karte sieht nach.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await save.click();
  await expect(notice(page)).toContainText(`sind nicht gespeichert und entfallen: #${project.ids.Drei} „Drei“ (jemand anders hat das Ticket inzwischen geändert).`);
  await expect(notice(page)).not.toContainText('sind gespeichert');
  await expect(notice(page)).not.toContainText('Alles stand schon in Redmine');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await expect(page.locator('g.wbs-issue')).toHaveCount(2);
  await expect(save).toBeDisabled();

  // In Redmine steht der fremde Stand: der alte Betreff, der fremde Status.
  const drei = (await issuesOf(request, project.id)).find((issue) => issue.id === project.ids.Drei);
  expect([drei.subject, drei.status.name]).toEqual(['Drei', rejected.name]);
});

test('Ein neues Ticket kam an, die Antwort nicht; bis zum Nachsehen ist es erledigt, und eine andere Person ist angemeldet: Es entsteht nicht noch einmal', async ({ page, context, request }) => {
  project = await createProject(request, { name: 'Erledigt', issues: [{ subject: 'Offen' }, { subject: 'Zu 1', closed: true }, { subject: 'Zu 2', closed: true }, { subject: 'Zu 3', closed: true }] });
  await login(page, 'admin');
  await setLimit(page, 3);
  await openMap(page, project.identifier);
  await node(page, 'Offen').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route('**/atto_wbs/settle', (route) => route.abort('connectionreset'));
  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0; // der Browser meldet die Abbrüche selbst
  const made = (await issuesOf(request, project.id)).find((issue) => issue.subject === 'Nur einmal');
  await updateIssue(request, made.id, { status_id: 5 });
  // Wessen Antwort es ist, weiß der Server – sie bekommt nur, wer gesendet hat. Den anderen nennt er, was angelegt wurde.
  await context.clearCookies();
  const other = await context.newPage();
  await login(other, 'alice');
  await page.unroute('**/atto_wbs/apply');
  await page.unroute('**/atto_wbs/settle');
  const [answer] = await Promise.all([page.waitForResponse('**/atto_wbs/settle'), page.locator('.wbs-toolbar button[name="save"]').click()]);
  const reply = await answer.json();
  expect([reply.state, reply.made.map((issue) => issue.id), reply.data.issues.some((issue) => issue.id === made.id)]).toEqual(['unknown', [made.id], false]);
  await expect(notice(page)).toContainText(`Die Änderungen an #${made.id} „Nur einmal“ sind gespeichert. Das Ticket steht aber nicht mehr in der Karte.`);
  await expect(page.locator('.wbs-toolbar button[name="save"]')).toBeDisabled();
  expect((await issuesOf(request, project.id)).filter((issue) => issue.subject === 'Nur einmal')).toHaveLength(1);
  // Die Ladegrenze stellt wieder admin zurück.
  await context.clearCookies();
  await login(page, 'admin');
});

test('Über der Ladegrenze: Hängt unter dem gelöschten Ticket ein nicht geladenes und darunter ein geladenes, nennt der Konflikt beide – mit einer Antwort ist er entschieden', async ({ page, request }) => {
  project = await createProject(request, { name: 'Groß', issues: [{ subject: 'Ast' }, { subject: 'Wichtig' }, { subject: 'Sonstiges' }, { subject: 'Zwischen' }] });
  const { ids } = project;
  await updateIssue(request, ids.Zwischen, { parent_issue_id: ids.Ast });
  await updateIssue(request, ids.Wichtig, { parent_issue_id: ids.Zwischen });
  await login(page, 'admin');
  await setLimit(page, 3); // geladen werden die niedrigsten Nummern: ohne „Zwischen“
  await openMap(page, project.identifier);
  await expect(page.locator('g.wbs-issue')).toHaveCount(3);
  await node(page, 'Ast').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Wichtig')).not.toHaveClass(/wbs-removed/);

  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(notice(page).filter({ hasText: 'nicht gespeichert' })).toBeVisible();
  const entry = page.locator('.wbs-app .wbs-pending .wbs-change-delete');
  await expect(entry).toContainText(`Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #${ids.Wichtig} „Wichtig“.`);
  await expect(entry).toContainText(`Darunter hängen auch Tickets, die diese Karte nicht lädt (etwa erledigte, wenn sie sonst zu groß wäre): #${ids.Zwischen} „Zwischen“.`);
  await entry.locator('button[name="mine"]').click();
  await expect(entry).toContainText('und 2 Unteraufgaben');
  await page.locator('.wbs-toolbar button[name="save"]').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert');
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject)).toEqual(['Sonstiges']);
});
