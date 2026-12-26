// Speichern, Änderungsliste, Konflikte, Schutz vor Verlust.
import { test, expect } from '@playwright/test';
import {
  LOOKUPS, login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue, deleteIssue, logTime, precede, ROOT,
} from './helpers.js';

let errors;
let project;
const extra = [];

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
});

test.afterEach(async ({ request }) => {
  for (const id of extra.splice(0)) await deleteProject(request, id);
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const panel = (page) => page.locator('.wbs-app .wbs-pending');
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const marks = (page) => page.locator('g.wbs-new, g.wbs-changed, g.wbs-removed, g.wbs-held');
const bySubject = async (request) => Object.fromEntries((await issuesOf(request, project.id)).map((issue) => [issue.subject, issue]));

async function rename(page, from, to) {
  await node(page, from).click();
  await page.keyboard.press('F2');
  await page.keyboard.type(to);
  await page.keyboard.press('Enter');
  await expect(node(page, to)).toHaveCount(1);
}

async function dragOnto(page, from, to) {
  const a = await node(page, from).locator('rect.wbs-card').boundingBox();
  const b = await node(page, to).locator('rect.wbs-card').boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + 8, { steps: 2 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('Ein langer Eintrag der Änderungsliste bricht um und bleibt in seinem Feld', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Ein sehr langer Betreff, der in der Änderungsliste ganz sicher nicht in eine einzige Zeile passt');
  await page.keyboard.press('Enter');
  await expect(button(page, 'save')).toHaveText('Speichern (1)'); // Die Karte kürzt den Betreff am Knoten
  await button(page, 'changes').click();
  const line = panel(page).locator('button.wbs-change-line');
  await expect(line).toHaveCount(1);
  const size = await line.evaluate((item) => ({ inner: item.scrollHeight, outer: item.clientHeight, line: parseFloat(getComputedStyle(item).fontSize) }));
  expect(size.inner).toBeGreaterThan(size.line * 2);
  expect(size.outer).toBeGreaterThanOrEqual(size.inner);
  const next = await panel(page).locator('.wbs-change-buttons').boundingBox();
  const box = await line.boundingBox();
  expect(next.y).toBeGreaterThanOrEqual(box.y + box.height);
});

test('Anlegen, Umbenennen, Umhängen und Löschen stehen nach dem Speichern in Redmine', async ({ page, request }) => {
  await open(page);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(button(page, 'save')).toHaveText('Speichern');

  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Überwachung');
  await page.keyboard.press('Enter');
  await rename(page, 'Einkauf', 'Beschaffung');
  await dragOnto(page, 'Abnahme', 'Betrieb');
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'save')).toHaveText('Speichern (4)');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('4 Änderungen gespeichert.');
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(button(page, 'undo')).toBeDisabled();
  await expect(node(page, 'Überwachung').locator('text.wbs-id')).toHaveText(/^#\d+$/);

  const issues = await bySubject(request);
  expect(Object.keys(issues).sort()).toEqual(['Abnahme', 'Beschaffung', 'Betrieb', 'Konzept', 'Überwachung']);
  expect(issues['Überwachung'].parent.id).toBe(issues.Betrieb.id);
  expect(issues.Abnahme.parent.id).toBe(issues.Betrieb.id);
  expect(issues['Überwachung'].author.name).toBe('Alice Ahrens');

  // Nach dem Neuladen: derselbe Stand, kein Entwurf, keine Warnung beim Verlassen
  await page.reload();
  await expect(node(page, 'Beschaffung')).toHaveCount(1);
  await expect(node(page, 'Entwurf')).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  await expect(notice(page)).toBeHidden();
});

test('Änderungsliste nennt jede Änderung im Klartext; „Verwerfen“ nimmt eine zurück', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Betrieb neu');
  await dragOnto(page, 'Einkauf', 'Konzept');
  await node(page, 'Abnahme').click();
  await page.keyboard.press('Delete');
  await node(page, 'Konzept').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Zusatz');
  await page.keyboard.press('Enter');

  await expect(panel(page)).toBeHidden();
  await button(page, 'changes').click();
  await expect(panel(page)).toBeVisible();
  const id = (subject) => project.ids[subject];
  await expect(panel(page).locator('.wbs-change-line')).toHaveText([
    `Neu: „Zusatz“ unter #${id('Konzept')} „Konzept“`,
    `#${id('Einkauf')} „Einkauf“ jetzt unter #${id('Konzept')} „Konzept“`,
    `#${id('Betrieb')} Betreff: „Betrieb“ → „Betrieb neu“`,
    `Löscht #${id('Abnahme')} „Abnahme“`,
  ]);
  await page.screenshot({ path: 'test-results/aenderungsliste.png' });

  await panel(page).locator('.wbs-change', { hasText: 'Betreff' }).locator('button[name="discard"]').click();
  await expect(panel(page).locator('.wbs-change')).toHaveCount(3);
  await expect(node(page, 'Betrieb')).toHaveCount(1);
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (3)');

  // Klick auf einen Eintrag wählt das Ticket in der Karte
  await panel(page).locator('.wbs-change', { hasText: 'Löscht' }).locator('.wbs-change-line').click();
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await panel(page).locator('button[name="close"]').click();
  await expect(panel(page)).toBeHidden();
});

test('Konflikt: fremde Änderung am selben Feld wird nicht überschrieben; „Meinen Wert durchsetzen“', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Meins');
  await rename(page, 'Einkauf', 'Unstrittig');
  await updateIssue(request, project.ids.Betrieb, { subject: 'Fremd' }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 gespeichert, 1 nicht gespeichert.');
  await expect(node(page, 'Meins')).toHaveClass(/wbs-held/);
  await expect(node(page, 'Unstrittig')).not.toHaveClass(/wbs-changed/);
  await expect(panel(page)).toBeVisible(); // öffnet sich von selbst
  const entry = panel(page).locator('.wbs-change-held');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Inzwischen in Redmine geändert');
  await expect(entry).toContainText(/Betreff – dein Wert: „Meins“ · in Redmine: „Fremd“ \(Bob Brandt, .+\)/);
  await page.screenshot({ path: 'test-results/konflikt.png' });
  expect((await bySubject(request)).Fremd.id).toBe(project.ids.Betrieb);

  // solange nicht entschieden ist, schickt Speichern die strittige Änderung nicht
  await expect(button(page, 'save')).toBeDisabled();
  await entry.locator('button[name="mine"]').click();
  await expect(node(page, 'Meins')).not.toHaveClass(/wbs-held/);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await bySubject(request)).Meins.id).toBe(project.ids.Betrieb);
});

test('Konflikt: „Fremden Stand behalten“ zeigt den Wert aus Redmine', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Meins');
  await updateIssue(request, project.ids.Betrieb, { subject: 'Fremd' }, 'bob');
  await button(page, 'save').click();
  await panel(page).locator('button[name="theirs"]').click();
  await expect(node(page, 'Fremd')).toHaveCount(1);
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(panel(page).locator('.wbs-change')).toHaveCount(0);
});

test('Fremde Änderung an einem anderen Feld ist kein Konflikt', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Meins');
  await updateIssue(request, project.ids.Betrieb, { description: 'Von Bob ergänzt', notes: 'Kommentar von Bob' }, 'bob');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  const issue = (await bySubject(request)).Meins;
  expect(issue.id).toBe(project.ids.Betrieb);
  expect(issue.description).toBe('Von Bob ergänzt');
});

test('Ablehnung zeigt Redmines Grund; der Rest wird gespeichert', async ({ page, request }) => {
  await logTime(request, project.ids.Einkauf, 2);
  await open(page);
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Delete');
  await rename(page, 'Betrieb', 'Geht durch');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 gespeichert, 1 nicht gespeichert. Die Änderungsliste nennt die Gründe.');
  const entry = panel(page).locator('.wbs-change-held');
  await expect(entry).toContainText('Von Redmine abgelehnt');
  await expect(entry).toContainText('gebucht');
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-held/);
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-removed/);
  expect(Object.keys(await bySubject(request))).toContain('Einkauf');
  // Verwerfen räumt auf
  await entry.locator('button[name="discard"]').click();
  await expect(marks(page)).toHaveCount(0);
});

test('Scheitert die Anfrage auch beim zweiten Versuch, bleiben die Änderungen; erneutes Speichern gelingt ohne Doppelte', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  await rename(page, 'Einkauf', 'Beschaffung');

  let failures = 0;
  await page.route('**/atto_wbs/apply', (route) => {
    failures += 1;
    return failures <= 2 ? route.fulfill({ status: 500, body: 'kaputt' }) : route.continue();
  });
  await button(page, 'save').click();
  // Redmine hatte keine der beiden Anfragen begonnen: Es steht fest, dass nichts gespeichert ist.
  await expect(page.locator('.wbs-notice-error')).toContainText('auch der zweite Versuch kam nicht in Redmine an');
  expect(failures).toBe(2);
  await expect(marks(page)).toHaveCount(2);
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  errors.length = 0; // der Browser meldet die 500-Antwort selbst

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject);
  expect(subjects.filter((subject) => subject === 'Nur einmal')).toHaveLength(1);
  expect(subjects).toContain('Beschaffung');
});

test('Geht die Antwort verloren, nachdem gespeichert wurde, holt die Karte sie ab und legt nichts doppelt an', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  await rename(page, 'Einkauf', 'Beschaffung');

  // Der Server speichert, aber die Antwort kommt nie an.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(node(page, 'Nur einmal').locator('text.wbs-id')).toHaveText(/^#\d+$/);
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject);
  expect(subjects.filter((subject) => subject === 'Nur einmal')).toHaveLength(1);
});

test('Antwort verloren, Seite neu geladen, Entwurf wiederhergestellt: Es entsteht nichts doppelt, die Weiterarbeit bleibt', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Auch nur einmal');
  await page.keyboard.press('Enter');

  // Der Server speichert, aber weder die Antwort noch das Nachsehen kommen an.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  await expect(button(page, 'save')).toHaveText('Speichern (2)'); // der Ausgang ist offen
  // Weiterarbeit, solange der Ausgang offen ist.
  await rename(page, 'Auch nur einmal', 'Einmal, umbenannt');
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  page.on('dialog', (dialog) => dialog.accept()); // die Rückfrage des Browsers beim Verlassen
  await page.reload();
  errors.length = 0; // der Browser meldet die Abbrüche selbst
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  // Beide Tickets sind angekommen und stehen einmal da; vom Entwurf bleibt nur die Umbenennung.
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(node(page, 'Nur einmal')).toHaveCount(1);
  await expect(node(page, 'Einmal, umbenannt')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject).filter((subject) => /inmal/.test(subject)).sort();
  expect(subjects).toEqual(['Einmal, umbenannt', 'Nur einmal']);
});

test('Abgelaufene Sitzung beim Speichern: Meldung, Änderungen bleiben', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Später');
  await page.route('**/atto_wbs/apply', (route) => route.fulfill({ status: 401, body: '' }));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('nicht mehr angemeldet');
  errors.length = 0;
  await expect(node(page, 'Später')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
});

test('Gibt es das Projekt beim Speichern nicht mehr, sagt die Meldung das; die Änderungen bleiben', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Später');
  await page.route('**/atto_wbs/apply', (route) => route.fulfill({ status: 404, body: '' }));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toHaveText(/Speichern nicht möglich – das Projekt dieser Karte gibt es in Redmine nicht mehr\. Es wurde nichts gespeichert\./);
  errors.length = 0;
  await expect(node(page, 'Später')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
});

test('Strg+S speichert; während des Speicherns ist die Karte gesperrt', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Per Tastatur');
  await page.route('**/atto_wbs/apply', async (route) => {
    await new Promise((resolve) => { setTimeout(resolve, 900); });
    await route.continue();
  });
  await page.keyboard.press('Control+s');
  await expect(page.locator('.wbs-app.wbs-busy')).toHaveCount(1);
  await expect(page.locator('.wbs-busy-veil')).toContainText('Speichern');
  await expect(button(page, 'save')).toBeDisabled();
  await page.keyboard.press('Delete'); // wirkt nicht
  await page.keyboard.press('Control+z');
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(page.locator('.wbs-app.wbs-busy')).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  expect(Object.keys(await bySubject(request))).toContain('Per Tastatur');
});

test('Strg+S aus der Betreff-Eingabe übernimmt die Eingabe und speichert', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Direkt gespeichert');
  await page.keyboard.press('Control+s');
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(Object.keys(await bySubject(request))).toContain('Direkt gespeichert');
});

test('Verlassen mit ungespeicherten Änderungen warnt; danach bietet die Karte den Entwurf an', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Entwurfsstand');
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Delete');

  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']);

  await expect(node(page, 'Betrieb')).toHaveCount(1); // Redmines Stand
  await expect(marks(page)).toHaveCount(0);
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await expect(offer).toContainText(/Es gibt ungespeicherte Änderungen vom .+\. Wiederherstellen\?/);
  await expect(offer).not.toContainText('Antwort verloren'); // nichts ging hinaus: Es ist nichts offen
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  await expect(node(page, 'Entwurfsstand')).toHaveClass(/wbs-changed/);
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-removed/);
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  // Wiederherstellen ist ein Schritt, der sich zurücknehmen lässt
  await page.keyboard.press('Control+z');
  await expect(marks(page)).toHaveCount(0);
});

test('Entwurf verwerfen: nichts kommt zurück, und das Angebot erscheint nicht wieder', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Entwurfsstand');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="discard-draft"]').click();
  await expect(offer).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  await page.reload();
  await expect(node(page, 'Betrieb')).toHaveCount(1);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Entwurf trifft auf inzwischen geänderten Stand: Konflikt statt stillem Überschreiben', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Mein Entwurf');
  page.on('dialog', (dialog) => dialog.accept());
  await updateIssue(request, project.ids.Betrieb, { subject: 'Fremd' }, 'bob');
  await page.reload();
  await page.locator('.wbs-notice-item button[name="restore"]').click();
  await expect(node(page, 'Mein Entwurf')).toHaveClass(/wbs-held/);
  await expect(panel(page).locator('.wbs-change-held')).toContainText('dein Wert: „Mein Entwurf“ · in Redmine: „Fremd“');
  await expect(button(page, 'save')).toBeDisabled();
});

test('Entwurf trifft auf einen Stand ohne eines seiner Tickets: Die Karte sagt, wessen Änderungen entfallen', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Bleibt');
  await rename(page, 'Einkauf', 'Verschwindet');
  page.on('dialog', (dialog) => dialog.accept());
  await deleteIssue(request, project.ids.Einkauf); // jemand anderes löscht das Ticket
  await page.reload();
  await page.locator('.wbs-notice-item button[name="restore"]').click();
  await expect(node(page, 'Bleibt')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await expect(notice(page)).toContainText(`Die Änderungen an #${project.ids.Einkauf} entfallen und stehen auch nicht in Redmine: Das Ticket steht nicht mehr in der Karte.`);
});

test('Entwurf mit einem neuen Ticket, dessen Oberticket es nicht mehr gibt: Der Hinweis nennt das Ticket beim Betreff', async ({ page, request }) => {
  await open(page);
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Angebot einholen');
  await page.keyboard.press('Enter');
  page.on('dialog', (dialog) => dialog.accept());
  await deleteIssue(request, project.ids.Einkauf);
  await page.reload();
  await page.locator('.wbs-notice-item button[name="restore"]').click();
  await expect(node(page, 'Angebot einholen')).toHaveClass(/wbs-new/);
  await expect(notice(page)).toContainText('Das Oberticket des neuen Tickets „Angebot einholen“ steht nicht mehr in der Karte. Das Ticket hängt jetzt an der Kartenmitte.');
});

test('Reporter legt ein Ticket an und speichert es mit den eigenen Rechten', async ({ page, request }) => {
  await open(page, 'carol');
  await button(page, 'add-child').click();
  await page.keyboard.type('Meldung von Carol');
  await page.keyboard.press('Enter');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  const issue = (await bySubject(request))['Meldung von Carol'];
  expect(issue.author.name).toBe('Carol Clausen');
  expect(issue.parent).toBeUndefined();
});

test('Projektwechsel wird gespeichert; Unteraufgaben wechseln mit', async ({ page, request }) => {
  const sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }] });
  extra.push(sub.id);
  await open(page);
  await dragOnto(page, 'Konzept', 'Regal');
  await page.locator('dialog.wbs-dialog button[name="confirm"]').click();
  await button(page, 'changes').click();
  await expect(panel(page).locator('.wbs-change-line')).toHaveText([
    `#${project.ids.Konzept} „Konzept“ jetzt unter #${sub.ids.Regal} „Regal“`,
    `#${project.ids.Konzept} „Konzept“ wechselt mit 2 Unteraufgaben ins Projekt „Lager“`,
  ]);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(marks(page)).toHaveCount(0);
  const moved = await issuesOf(request, sub.id);
  expect(moved.map((issue) => issue.subject).sort()).toEqual(['Abnahme', 'Entwurf', 'Konzept', 'Regal']);
  expect(moved.find((issue) => issue.subject === 'Konzept').parent.id).toBe(sub.ids.Regal);
});

// --- Befunde der Prüfung von Etappe 2 ---

// Das Angebot eines Entwurfs – auch, wenn es inzwischen den Grund nennt, aus dem das Wiederherstellen noch nicht ging.
const offerOf = (page) => page.locator('.wbs-notice-item').filter({ has: page.locator('button[name="restore"]') });

test('Ein offener Konflikt übersteht Neuladen und Wiederherstellen; der fremde Wert bleibt', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Meins');
  await updateIssue(request, project.ids.Betrieb, { subject: 'Fremd' }, 'bob');
  await button(page, 'save').click();
  await expect(node(page, 'Meins')).toHaveClass(/wbs-held/);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Meins')).toHaveClass(/wbs-held/);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(panel(page).locator('.wbs-change-held')).toContainText('dein Wert: „Meins“ · in Redmine: „Fremd“');
  expect((await bySubject(request)).Fremd.id).toBe(project.ids.Betrieb);

  // erst die Entscheidung gibt das Speichern frei
  await panel(page).locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await bySubject(request)).Meins.id).toBe(project.ids.Betrieb);
});

test('Nach neuer Anmeldung im zweiten Tab gelingt das Speichern aus der offenen Karte', async ({ page, context, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Später gespeichert');
  // Die Seitenleiste fragt zum gewählten Ticket nach; das soll nicht in die Lücke ohne Sitzung fallen.
  await expect(page.locator('aside.wbs-sidebar [name="status_id"]')).toBeVisible();
  await context.clearCookies();
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('melde dich in einem zweiten Tab an und speichere dann hier erneut');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  errors.length = 0; // die Ablehnung steht als Fehler in der Konsole

  const second = await context.newPage();
  await login(second, 'alice');
  await second.close();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await bySubject(request))['Später gespeichert'].id).toBe(project.ids.Betrieb);

  // die neue Sitzung ist nicht wieder abgemeldet worden
  await page.reload();
  await expect(page.locator('a.logout')).toHaveCount(1);
  await expect(node(page, 'Später gespeichert')).toHaveCount(1);
});

test('Sitzung unbemerkt erneuert: Speichern gelingt auf Anhieb und meldet niemanden ab', async ({ page, context, request }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Gleich gespeichert');
  // Die Seitenleiste fragt zum gewählten Ticket nach; das soll nicht in die Lücke ohne Sitzung fallen.
  await expect(page.locator('aside.wbs-sidebar [name="status_id"]')).toBeVisible();
  await context.clearCookies();
  const second = await context.newPage();
  await login(second, 'alice');
  await second.close();

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await bySubject(request))['Gleich gespeichert'].id).toBe(project.ids.Betrieb);
  await page.reload();
  await expect(page.locator('a.logout')).toHaveCount(1);
});

test('Löschen hält an, wenn jemand eine mitgelöschte Unteraufgabe inzwischen geändert hat', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await updateIssue(request, project.ids.Entwurf, { description: 'Von Bob ergänzt' }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  const entry = panel(page).locator('.wbs-change-held');
  await expect(entry).toContainText(`Unteraufgaben wurden seit dem Laden geändert: #${project.ids.Entwurf} „Entwurf“.`);
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Einkauf', 'Entwurf', 'Konzept']);

  await entry.locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Betrieb', 'Einkauf']);
});

test('Solange über den Entwurf nicht entschieden ist, ist das Bearbeiten gesperrt und der Entwurf bleibt', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Entwurfsstand');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(offerOf(page)).toContainText('Bis du entschieden hast, ist das Bearbeiten gesperrt.');

  await node(page, 'Einkauf').click();
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  await expect(marks(page)).toHaveCount(0);
  await expect(page.locator('.wbs-editor')).toHaveCount(0);
  await expect(button(page, 'remove')).toBeDisabled();
  await expect(button(page, 'remove')).toHaveAttribute('title', /Entscheide zuerst oben/);
  await dragOnto(page, 'Einkauf', 'Konzept');
  await expect(marks(page)).toHaveCount(0);

  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Entwurfsstand')).toHaveClass(/wbs-changed/);
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-removed/);
});

test('Entwurf verwerfen gibt das Bearbeiten wieder frei', async ({ page }) => {
  await open(page);
  await rename(page, 'Betrieb', 'Entwurfsstand');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="discard-draft"]').click();
  await node(page, 'Einkauf').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-removed/);
});

test('Unteraufgabe bleibt im Projekt, wenn ihr altes Oberticket im selben Speichern das Projekt wechselt', async ({ page, request }) => {
  const sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [] });
  extra.push(sub.id);
  await open(page);
  await dragOnto(page, 'Entwurf', 'Betrieb');
  await dragOnto(page, 'Konzept', 'Lager');
  await page.locator('dialog.wbs-dialog button[name="confirm"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  await expect(marks(page)).toHaveCount(0);

  const here = Object.fromEntries((await issuesOf(request, project.id)).map((issue) => [issue.subject, issue]));
  expect(here.Entwurf.project.id).toBe(project.id);
  expect(here.Entwurf.parent.id).toBe(project.ids.Betrieb);
  expect(here.Konzept.project.id).toBe(sub.id);
  expect(here.Abnahme.project.id).toBe(sub.id);
});

test('Gegenläufiges Umhängen durch jemand anderen: nichts verschwindet, die Karte bleibt bedienbar', async ({ page, request }) => {
  await open(page);
  await dragOnto(page, 'Betrieb', 'Einkauf');
  await updateIssue(request, project.ids.Einkauf, { parent_issue_id: project.ids.Betrieb }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  errors.length = 0;
  for (const subject of ['Konzept', 'Entwurf', 'Abnahme', 'Betrieb', 'Einkauf']) await expect(node(page, subject)).toHaveCount(1);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-held/);
  const entry = panel(page).locator('.wbs-change');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Von Redmine abgelehnt');

  // die Karte reagiert weiter, und Verwerfen führt zum Stand aus Redmine
  await node(page, 'Konzept').click();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-selected/);
  await entry.locator('button[name="discard"]').click();
  await expect(marks(page)).toHaveCount(0);
  await expect(page.locator(`path.wbs-link[data-from="i${project.ids.Betrieb}"][data-to="i${project.ids.Einkauf}"]`)).toHaveCount(1);
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Gibt es das Ziel eines Umzugs in Redmine nicht mehr, sagt die Karte, dass der Umzug entfällt', async ({ page, request }) => {
  await open(page);
  await dragOnto(page, 'Betrieb', 'Einkauf');
  await rename(page, 'Konzept', 'Plan');
  await deleteIssue(request, project.ids.Einkauf);

  await button(page, 'save').click();
  // Der Hinweis nennt den Grund, den der Server nennt.
  await expect(notice(page)).toContainText(`Der Umzug von #${project.ids.Betrieb} „Betrieb“ entfällt – Redmine hat ihn abgelehnt: Das Oberticket gibt es nicht mehr, oder es ist in dieser Karte nicht sichtbar.`);
  // Die Änderungsliste ist leer; auf sie verweist die Meldung dann nicht.
  await expect(notice(page)).toContainText('1 gespeichert, 1 nicht gespeichert.');
  await expect(notice(page)).not.toContainText('Die Änderungsliste nennt die Gründe');
  await expect(node(page, 'Einkauf')).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  await expect(panel(page)).toBeHidden(); // es gibt nichts mehr zu entscheiden
  const after = await bySubject(request);
  expect(after.Betrieb.parent).toBeUndefined();
  expect(after.Plan).toBeTruthy();
});

test('„Fremden Stand behalten“ ist gesperrt und nennt den Grund, solange der Umzug sich nicht zurücknehmen lässt', async ({ page, request }) => {
  await open(page);
  await dragOnto(page, 'Entwurf', 'Einkauf');
  await updateIssue(request, project.ids.Entwurf, { parent_issue_id: project.ids.Betrieb }, 'bob');
  await button(page, 'save').click();
  const held = panel(page).locator('.wbs-change-held');
  await expect(held).toContainText('Inzwischen in Redmine geändert');
  errors.length = 0;
  await expect(held.locator('button[name="theirs"]')).toBeEnabled();

  // Jetzt hängt Betrieb – in Redmine das Oberticket von Entwurf – unter Entwurf: Der fremde Stand ginge nicht mehr auf.
  await dragOnto(page, 'Betrieb', 'Entwurf');
  const theirs = panel(page).locator('.wbs-change-held button[name="theirs"]');
  await expect(theirs).toBeDisabled();
  await expect(theirs).toHaveAttribute('title', /unter einer eigenen Unteraufgabe/);
  await expect(panel(page).locator('.wbs-change-held button[name="mine"]')).toBeEnabled();
});

test('Antwort verloren, Änderung danach zurückgenommen: „Speichern“ bleibt möglich und stellt den gewünschten Stand her', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Einkauf', 'Beschaffung');
  // Der Server speichert, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0;
  expect((await bySubject(request)).Beschaffung).toBeTruthy();
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  await button(page, 'undo').click();
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.'); // die Umbenennung, die ankam, und ihre Rücknahme
  await expect(button(page, 'save')).toBeDisabled();
  const after = await bySubject(request);
  expect(after.Einkauf).toBeTruthy();
  expect(after.Beschaffung).toBeUndefined();
});

test('Antwort verloren, Änderung zurückgenommen, Seite verlassen: Die Karte warnt und bietet danach den Entwurf mit der Rücknahme an', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Einkauf', 'Beschaffung');
  // Der Server speichert, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0;
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  await button(page, 'undo').click();
  await expect(marks(page)).toHaveCount(0); // die Karte zeigt nichts Ungespeichertes mehr …
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']); // … aber Redmine führt „Beschaffung“

  await expect(node(page, 'Beschaffung')).toHaveCount(1);
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  // Die Rücknahme ist jetzt eine Änderung zurück und geht mit dem nächsten Speichern hinaus.
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-changed/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  const after = await bySubject(request);
  expect(after.Einkauf).toBeTruthy();
  expect(after.Beschaffung).toBeUndefined();
});

test('Antwort verloren, Umzug weg von einem Oberticket außerhalb der Karte zurückgenommen: Die Karte schreibt nichts Falsches und sagt es', async ({ page, request }) => {
  // Regal (Lager) hängt unter Betrieb (Haupt); in der Karte von Lager liegt Betrieb außerhalb.
  const sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }, { subject: 'Fach' }] });
  extra.push(sub.id);
  await updateIssue(request, sub.ids.Regal, { parent_issue_id: project.ids.Betrieb });
  await login(page, 'alice');
  await openMap(page, sub.identifier);
  await dragOnto(page, 'Regal', 'Fach');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  // Der Server speichert, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0;
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  await button(page, 'undo').click();
  await expect(marks(page)).toHaveCount(0);
  await expect(node(page, 'Regal').locator('.wbs-ext')).toHaveText(`↗ #${project.ids.Betrieb}`);
  await button(page, 'save').click();
  // Zurück unter Betrieb kann die Karte nicht schreiben; „oberstes Ticket“ wäre ein falscher Stand.
  await expect(notice(page)).toContainText(`(vorher unter #${project.ids.Betrieb}) war schon in Redmine angekommen`);
  await expect(notice(page)).toContainText('in Redmine zurück, sofern es das frühere Oberticket noch gibt');
  // Daneben steht, was die abgeholte Antwort sagt: Der Umzug ist gespeichert.
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).not.toContainText('Alles stand schon in Redmine');
  await expect(page.locator(`path.wbs-link[data-from="i${sub.ids.Fach}"][data-to="i${sub.ids.Regal}"]`)).toHaveCount(1);
  await expect(button(page, 'save')).toBeDisabled();
  const regal = (await issuesOf(request, sub.id)).find((issue) => issue.subject === 'Regal');
  expect(regal.parent?.id).toBe(sub.ids.Fach);
});

test('Antwort verloren, nichts weiter getan: „Speichern“ holt sie ab und sagt, was sie sagte', async ({ page }) => {
  await open(page);
  await rename(page, 'Einkauf', 'Beschaffung');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0;
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
});

test('Verbindung abgebrochen, nichts kam an, inzwischen fremd geändert: „Speichern“ sieht nach, sagt es und zeigt den Konflikt', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Einkauf', 'Beschaffung');
  // Weder die Anfrage noch das Nachsehen kommen durch.
  await page.route('**/atto_wbs/apply', (route) => route.abort('connectionreset'));
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0;
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
  await updateIssue(request, project.ids.Einkauf, { subject: 'Fremd' }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Nachgesehen: Nicht alles steht in Redmine. Die Änderungsliste zeigt, was noch offen ist.');
  await expect(page.locator('.wbs-notice-error')).toHaveCount(0);
  await expect(panel(page).locator('.wbs-change-held')).toContainText('dein Wert: „Beschaffung“ · in Redmine: „Fremd“');
  await expect(button(page, 'save')).toBeDisabled();
});

// --- Offener Ausgang und neue Tickets, die hinausgingen ---

// Der Server speichert, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
async function saveWithLostAnswer(page) {
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
}

test('Antwort verloren, Umzug unter ein neues Ticket zurückgenommen: „Speichern“ stellt den Umzug zurück', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Paket');
  await page.keyboard.press('Enter');
  await dragOnto(page, 'Betrieb', 'Paket');
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  await saveWithLostAnswer(page);
  const arrived = await bySubject(request);
  expect(arrived.Betrieb.parent?.id).toBe(arrived.Paket.id); // beides steht in Redmine

  await button(page, 'undo').click(); // der Umzug ist zurückgenommen, das neue Ticket bleibt
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('3 Änderungen gespeichert.'); // zwei mit der abgeholten Antwort, dazu der Umzug zurück
  await expect(marks(page)).toHaveCount(0);
  await expect(panel(page)).toBeHidden(); // kein Konflikt mit dem eigenen Wert
  const after = await bySubject(request);
  expect(after.Betrieb.parent).toBeUndefined();
  expect((await issuesOf(request, project.id)).filter((issue) => issue.subject === 'Paket')).toHaveLength(1);
});

test('Antwort verloren, das neue Ticket danach wieder entfernt: Die Karte sagt, dass es schon angelegt war, und zeigt es', async ({ page, request }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Paket');
  await page.keyboard.press('Enter');
  await saveWithLostAnswer(page);

  await button(page, 'undo').click();
  await expect(node(page, 'Paket')).toHaveCount(0);
  await node(page, 'Einkauf').click();
  await button(page, 'save').click();
  const paket = (await bySubject(request)).Paket;
  await expect(notice(page)).toContainText(`Das neue Ticket #${paket.id} „Paket“ war schon in Redmine angelegt`);
  await expect(notice(page)).toContainText('lösche es dort, sofern du es darfst'); // nicht jede darf löschen
  await expect(notice(page)).not.toContainText('Alles stand schon in Redmine');
  await expect(node(page, 'Paket')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Paket').locator('text.wbs-id')).toHaveText(`#${paket.id}`);
  await expect(button(page, 'save')).toBeDisabled();
});

// --- Offener Ausgang an Feldern der Seitenleiste, danach neu geladen ---

const side = (page) => page.locator('aside.wbs-sidebar');
// Die Beschreibung von „Einkauf“ geht hinaus, die Antwort geht verloren; danach nimmt die Person sie zurück und lädt neu.
async function descriptionLostUndoneReloaded(page, request) {
  await updateIssue(request, project.ids.Einkauf, { description: 'Alte Fassung' });
  await open(page);
  await node(page, 'Einkauf').click();
  await side(page).locator('button[name="edit-description"]').click();
  await side(page).locator('[name="description"]').fill('Neue Fassung');
  await side(page).locator('button[name="apply-description"]').click();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await saveWithLostAnswer(page);
  expect((await bySubject(request)).Einkauf.description).toBe('Neue Fassung');

  await button(page, 'undo').click();
  await expect(marks(page)).toHaveCount(0);
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']);
  return page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
}

// Ein älterer Server kennt die Nachfrage unter der Kennung nicht: Dann misst die Karte am Stand, und was in den
// Detail-Feldern steht, sagt ihr nur die Auskunft.
const olderServer = (page) => page.route('**/atto_wbs/settle', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));

test('Antwort verloren, Beschreibung zurückgenommen, neu geladen, Entwurf wiederhergestellt: Die Karte sieht nach und stellt die Beschreibung zurück', async ({ page, request }) => {
  const offer = await descriptionLostUndoneReloaded(page, request);
  // Das Angebot sagt dazu, was auf dem Spiel steht: Wer verwirft, lässt vielleicht etwas in Redmine stehen.
  await expect(offer).toContainText('Beim letzten Speichern ging die Antwort verloren – es ist offen, was davon in Redmine angekommen ist');
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  // Die Karte hat die Antwort geholt: Die Rücknahme ist jetzt eine Änderung zurück und geht mit dem nächsten Speichern hinaus.
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-changed/);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await bySubject(request)).Einkauf.description).toBe('Alte Fassung');
});

test('… und bei einem älteren Server, dessen Auskunft dabei nicht zu erreichen ist, sagt die Karte es, bleibt ungespeichert und sieht beim Speichern nach', async ({ page, request }) => {
  const offer = await descriptionLostUndoneReloaded(page, request);
  await olderServer(page);
  await page.route('**/atto_wbs/details**', (route) => route.abort('connectionreset'));
  await offer.locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText('ließ sich gerade nicht nachsehen');
  await expect(page.locator('.wbs-notice-item', { hasText: 'Vom Entwurf gilt nichts mehr' })).toHaveCount(0);
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await expect(marks(page)).toHaveCount(0);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen
  await page.unroute('**/atto_wbs/details**');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).not.toContainText('ließ sich gerade nicht nachsehen');
  expect((await bySubject(request)).Einkauf.description).toBe('Alte Fassung');
});

test('… und ist dabei die Anmeldung abgelaufen, sagt die Karte das – beim Wiederherstellen wie bei jedem „Speichern“', async ({ page, request }) => {
  const offer = await descriptionLostUndoneReloaded(page, request);
  await olderServer(page);
  await page.route('**/atto_wbs/details**', (route) => route.fulfill({ status: 401, body: '' }));
  await offer.locator('button[name="restore"]').click();
  const doubt = page.locator('.wbs-notice-item', { hasText: 'Vor dem Neuladen blieb der Ausgang eines Speicherns offen' });
  await expect(doubt).toContainText('Du bist nicht mehr angemeldet');
  await expect(page.locator('.wbs-notice-item', { hasText: 'Vom Entwurf gilt nichts mehr' })).toHaveCount(0);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen

  await button(page, 'save').click();
  const failed = page.locator('.wbs-notice-error');
  await expect(failed).toContainText('Speichern nicht möglich – du bist nicht mehr angemeldet');
  await expect(failed).not.toContainText('Verbindung');
  errors.length = 0; // der Browser meldet die 401 selbst
  expect((await bySubject(request)).Einkauf.description).toBe('Neue Fassung'); // nichts ging hinaus
  await page.unroute('**/atto_wbs/details**');

  // Nach neuer Anmeldung sieht „Speichern“ nach und stellt zurück.
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(doubt).toHaveCount(0);
  expect((await bySubject(request)).Einkauf.description).toBe('Alte Fassung');
});

test('… und gibt die Auskunft zum Ticket nichts her, sagt die Karte, dass sie es nicht nachsehen konnte – nicht „alles steht schon so in Redmine“', async ({ page, request }) => {
  const offer = await descriptionLostUndoneReloaded(page, request);
  await olderServer(page);
  await page.route('**/atto_wbs/details**', (route) => route.fulfill({ status: 403, contentType: 'application/json', body: '{}' }));
  await offer.locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText(`Für #${project.ids.Einkauf} „Einkauf“ ließ sich nicht nachsehen, ob die zurückgenommene Änderung an Beschreibung oder weiteren Feldern in Redmine angekommen ist.`);
  await expect(notice(page)).toContainText('Vom Entwurf ist nichts wiederherzustellen – ob alles in Redmine so steht, wie der Entwurf es wollte, ließ sich aber nicht für jedes Ticket klären');
  await expect(notice(page)).not.toContainText('alles steht schon so in Redmine');
  errors.length = 0; // der Browser meldet die 403 selbst
  await expect(button(page, 'save')).toBeDisabled();
  expect((await bySubject(request)).Einkauf.description).toBe('Neue Fassung'); // Redmine behält, was ankam
});

test('Antwort verloren, Umzug weg von einem Oberticket außerhalb der Karte zurückgenommen, neu geladen: Auch beim Wiederherstellen behauptet die Karte nicht, alles stehe schon so in Redmine', async ({ page, request }) => {
  // Regal (Lager) hängt unter Betrieb (Haupt); in der Karte von Lager liegt Betrieb außerhalb.
  const sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }, { subject: 'Fach' }] });
  extra.push(sub.id);
  await updateIssue(request, sub.ids.Regal, { parent_issue_id: project.ids.Betrieb });
  await login(page, 'alice');
  await openMap(page, sub.identifier);
  await dragOnto(page, 'Regal', 'Fach');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await saveWithLostAnswer(page);
  await button(page, 'undo').click();
  await expect(marks(page)).toHaveCount(0);

  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await offer.locator('button[name="restore"]').click();
  await expect(notice(page)).toContainText(`(vorher unter #${project.ids.Betrieb}) war schon in Redmine angekommen`);
  await expect(notice(page)).toContainText('Vom letzten Speichern vor dem Neuladen: 1 Änderung gespeichert. Vom Entwurf ist nichts mehr zu speichern.');
  await expect(notice(page)).not.toContainText('alles steht schon so in Redmine');
  await expect(button(page, 'save')).toBeDisabled();
});

test('Mehr als 50 Änderungen in einem Speichern: Die fremde Änderung an einem Ticket der zweiten Portion wird zum Konflikt, nicht überschrieben', async ({ page, request }) => {
  test.setTimeout(90_000); // 52 Tickets anlegen dauert
  // 52 Tickets bekommen auf einmal einen neuen Status: Das Speichern geht in zwei Portionen hinaus (50 + 2).
  const subjects = Array.from({ length: 52 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  const many = await createProject(request, { name: 'Viele', issues: subjects.map((subject) => ({ subject })) });
  extra.push(many.id);
  await login(page, 'alice');
  await openMap(page, many.identifier);
  await node(page, 'Ticket 01').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(52);
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
  await expect(button(page, 'save')).toHaveText('Speichern (52)');

  // Jemand anderes setzt das Ticket mit der höchsten Nummer – es geht in der zweiten Portion hinaus – inzwischen auf „Feedback“ (4).
  await updateIssue(request, many.ids['Ticket 52'], { status_id: 4 }, 'bob');
  const sent = [];
  page.on('request', (item) => { if (item.method() === 'POST' && item.url().endsWith('/atto_wbs/apply')) sent.push(item.postDataJSON().changes.length); });

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('gespeichert', { timeout: 60_000 }); // 52 Änderungen brauchen ihre Zeit
  await expect(notice(page)).toContainText('51 gespeichert, 1 nicht gespeichert.');
  expect(sent).toEqual([50, 2]);
  await expect(node(page, 'Ticket 52')).toHaveClass(/wbs-held/);
  await expect(panel(page)).toBeVisible(); // öffnet sich von selbst, wie bei einem Konflikt in der ersten Portion
  const entry = panel(page).locator('.wbs-change-held');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Inzwischen in Redmine geändert');
  await expect(entry).toContainText(/Status – dein Wert: In Bearbeitung · in Redmine: Feedback \(Bob Brandt, .+\)/);
  // Redmine behält den fremden Wert; alle anderen sind gespeichert.
  const now = await issuesOf(request, many.id);
  expect(now.find((issue) => issue.id === many.ids['Ticket 52']).status.name).toBe('Feedback');
  expect(now.filter((issue) => issue.status.name === 'In Bearbeitung')).toHaveLength(51);

  // „Meinen Wert durchsetzen“ gilt danach wie immer.
  await entry.locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await issuesOf(request, many.id)).filter((issue) => issue.status.name === 'In Bearbeitung')).toHaveLength(52);
});

// --- Löschen: Wer das Ticket seit dem gesehenen Stand geändert hat, entscheidet Redmine am Verlauf ---
// Die Tests warten nirgends auf die nächste Sekunde: Redmine führt den Änderungsstand nur sekundengenau, aber es
// zählt die Verlaufsmarke des geladenen Stands – auch eine Änderung in derselben Sekunde liegt über ihr.

test('Löschen nach eigenen Änderungen aus einem zweiten Tab ist kein Konflikt mit dem eigenen Stand', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  // Dieselbe Person ändert woanders das Ticket und eine Unteraufgabe, die mitgelöscht wird.
  await updateIssue(request, project.ids.Konzept, { description: 'Von mir, im zweiten Tab' }, 'alice');
  await updateIssue(request, project.ids.Entwurf, { description: 'Auch von mir' }, 'alice');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(panel(page)).toBeHidden();
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Betrieb', 'Einkauf']);
});

test('Entwurf mit einem Löschen, dessen Unteraufgabe ich inzwischen selbst geändert habe: Wiederherstellen zeigt keinen Konflikt, Speichern löscht', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await updateIssue(request, project.ids.Entwurf, { description: 'Von mir, im zweiten Tab' }, 'alice');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-removed/);
  await expect(page.locator('g.wbs-held')).toHaveCount(0);
  await expect(panel(page)).toBeHidden();

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Betrieb', 'Einkauf']);
});

test('Entwurf mit einem Löschen, dessen Unteraufgabe jemand anderes inzwischen geändert hat: Das Speichern hält an und nennt die Unteraufgabe', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await updateIssue(request, project.ids.Entwurf, { description: 'Von Bob ergänzt' }, 'bob');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-removed/);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  await expect(panel(page).locator('.wbs-change-held')).toContainText(`Unteraufgaben wurden seit dem Laden geändert: #${project.ids.Entwurf} „Entwurf“.`);
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Einkauf', 'Entwurf', 'Konzept']);
});

test('Löschen: Was jemand anderes Augenblicke nach dem Laden geändert hat, wird auch nach einer eigenen Änderung nicht gelöscht', async ({ page, request }) => {
  await login(page, 'alice');
  // Bob ändert das Ticket, die Karte lädt – und gleich danach, noch in derselben oder der nächsten Sekunde, ändert Bob
  // es noch einmal. Die Karte zeigt den Stand dazwischen.
  await updateIssue(request, project.ids.Konzept, { description: 'Der Stand, den die Karte lädt' }, 'bob');
  const seen = await (await page.request.get(`${ROOT}/projects/${project.identifier}/atto_wbs/data`)).text();
  await updateIssue(request, project.ids.Konzept, { subject: 'Konzept, von Bob überarbeitet' }, 'bob');
  let first = true;
  await page.route('**/atto_wbs/data*', (route) => {
    if (!first) return route.continue();
    first = false;
    return route.fulfill({ status: 200, contentType: 'application/json', body: seen });
  });
  await openMap(page, project.identifier);
  await page.unroute('**/atto_wbs/data*');
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  // Dieselbe Person ändert woanders eine Unteraufgabe, die mitgelöscht wird: ein eigener Eintrag im Verlauf.
  await updateIssue(request, project.ids.Entwurf, { description: 'Von mir, im zweiten Tab' }, 'alice');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  await expect(panel(page).locator('.wbs-change-held')).toContainText('Das Ticket wurde seit dem Laden geändert.');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Einkauf', 'Entwurf', 'Konzept, von Bob überarbeitet']);
});

test('Löschen: Ein Ticket, das unter das gelöschte gezogen wurde und das jemand inzwischen geändert hat, wird nach dem Wiederherstellen des Entwurfs nicht still mitgelöscht', async ({ page, request }) => {
  await open(page);
  await dragOnto(page, 'Konzept', 'Betrieb');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-changed/);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-removed/);
  // In Redmine hängt „Konzept“ noch an seinem alten Platz. Bob überarbeitet es.
  await updateIssue(request, project.ids.Konzept, { subject: 'Konzept, von Bob überarbeitet' }, 'bob');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Konzept, von Bob überarbeitet')).toHaveClass(/wbs-removed/);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  // „Betrieb“ ist gelöscht; „Konzept“ und seine Unteraufgaben stehen noch da, mit Bobs Änderung.
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Einkauf', 'Entwurf', 'Konzept, von Bob überarbeitet']);
  await expect(page.locator('g.wbs-held')).toHaveCount(1);
});

test('Löschen: Hat jemand das Ticket über seinen Vorgänger verschoben, hält das Löschen an, auch neben einer eigenen Änderung – habe ich es selbst verschoben, wird es gelöscht', async ({ page, request }) => {
  // „Betrieb“ folgt auf „Konzept“, dessen Termine aus „Entwurf“ kommen. Verschiebt jemand „Entwurf“, wandert „Betrieb“
  // mit – ohne dass es in dessen Verlauf steht.
  await updateIssue(request, project.ids.Entwurf, { start_date: '2027-01-04', due_date: '2027-01-08' });
  await precede(request, project.ids.Konzept, project.ids.Betrieb);
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Delete');
  const before = (await bySubject(request)).Betrieb.start_date;
  await updateIssue(request, project.ids.Entwurf, { due_date: '2027-01-22' }, 'bob');
  await updateIssue(request, project.ids.Betrieb, { description: 'Von mir, im zweiten Tab' }, 'alice');
  expect((await bySubject(request)).Betrieb.start_date).not.toBe(before);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  await expect(panel(page).locator('.wbs-change-held')).toContainText('Das Ticket wurde seit dem Laden geändert.');
  expect(Object.keys(await bySubject(request))).toContain('Betrieb');

  // Die Karte zeigt jetzt den Stand mit Bobs Verschiebung. Die nächste kommt von mir selbst, wieder nur über den Vorgänger.
  await panel(page).locator('.wbs-change-held button[name="mine"]').click();
  await updateIssue(request, project.ids.Entwurf, { due_date: '2027-02-05' }, 'alice');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Einkauf', 'Entwurf', 'Konzept']);
});

test('Löschen: Ist der Umzug einer Unteraufgabe strittig, steht EIN Konflikt da – das Löschen darüber wartet und nennt sie', async ({ page, request }) => {
  await open(page);
  await rename(page, 'Entwurf', 'Entwurf, meiner');
  await dragOnto(page, 'Entwurf, meiner', 'Einkauf');
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Entwurf, meiner')).not.toHaveClass(/wbs-removed/);
  await updateIssue(request, project.ids.Entwurf, { subject: 'Entwurf, von Bob' }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  await expect(panel(page).locator('.wbs-held-conflict')).toHaveCount(1);
  await expect(panel(page).locator('.wbs-change-update')).toContainText('Betreff – dein Wert: „Entwurf, meiner“ · in Redmine: „Entwurf, von Bob“');
  await expect(panel(page).locator('.wbs-change-delete')).toContainText(`Vorher muss noch wegziehen, was darunter hängt: #${project.ids.Entwurf} „Entwurf, von Bob“.`);
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Einkauf', 'Entwurf, von Bob', 'Konzept']);

  // Ist der Umzug entschieden, geht beides hinaus.
  await panel(page).locator('.wbs-change-update button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  const now = await bySubject(request);
  expect(Object.keys(now).sort()).toEqual(['Betrieb', 'Einkauf', 'Entwurf, meiner']);
  expect(now['Entwurf, meiner'].parent.id).toBe(project.ids.Einkauf);
});

test('Löschen: Verschwindet das Ziel eines Umzugs aus dem gelöschten Ast, wird das herausgezogene Ticket nicht still mitgelöscht – auch beim zweiten Speichern nicht', async ({ page, request }) => {
  await open(page);
  await dragOnto(page, 'Entwurf', 'Einkauf');
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-removed/);
  await deleteIssue(request, project.ids.Einkauf); // jemand anderes löscht das Ziel

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  const entry = panel(page).locator('.wbs-change-delete');
  await expect(entry).toContainText(`Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #${project.ids.Entwurf} „Entwurf“.`);
  // Nur Strittiges übrig: Es geht nichts hinaus, bis die Person entscheidet.
  await expect(button(page, 'save')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+s');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Entwurf', 'Konzept']);

  // „Ticket behalten“: Alles bleibt, nichts ist mehr offen.
  await entry.locator('button[name="theirs"]').click();
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Entwurf', 'Konzept']);
});

test('Löschen: Hängt jemand eine Unteraufgabe von einem gelöschten Ticket unter ein anderes, nennt der Konflikt dort sie – sonst ginge sie ungefragt mit', async ({ page, request }) => {
  await open(page);
  for (const name of ['Konzept', 'Einkauf']) {
    await node(page, name).click();
    await page.keyboard.press('Delete');
  }
  await updateIssue(request, project.ids.Entwurf, { parent_issue_id: project.ids.Einkauf, notes: 'Bitte nicht löschen, der Kunde wartet' }, 'bob');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  const entry = (name) => panel(page).locator(`.wbs-change-delete[data-key="i${project.ids[name]}"]`);
  await expect(entry('Einkauf')).toContainText(`Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #${project.ids.Entwurf} „Entwurf“.`);
  await expect(entry('Konzept')).toContainText(`Hängt nicht mehr darunter und wird hier nicht mitgelöscht: #${project.ids.Entwurf} „Entwurf“.`);

  // Je Ast eine Antwort: „Konzept“ trotzdem löschen, „Einkauf“ behalten.
  await entry('Konzept').locator('button[name="mine"]').click();
  await entry('Einkauf').locator('button[name="theirs"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Betrieb', 'Einkauf', 'Entwurf']);
});

test('Löschen: Zieht jemand eine Unteraufgabe in ein Projekt außerhalb der Karte, sagt der Konflikt das und ist mit einer Antwort entschieden', async ({ page, request }) => {
  const other = await createProject(request, { name: 'Woanders', issues: [{ subject: 'Anderes' }] });
  extra.push(other.id);
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');
  await updateIssue(request, project.ids.Entwurf, { parent_issue_id: '', project_id: other.id });

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  const entry = panel(page).locator('.wbs-change-delete');
  await expect(entry).toContainText(`Hängt nicht mehr darunter und wird hier nicht mitgelöscht: #${project.ids.Entwurf} „Entwurf“.`);
  await expect(entry).toContainText(/und 1 Unteraufgabe(?!n)/); // „Abnahme“
  await entry.locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert');
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Betrieb', 'Einkauf']);
  expect((await issuesOf(request, other.id)).map((issue) => issue.subject).sort()).toEqual(['Anderes', 'Entwurf']);
});

test('Mehr als 50 Änderungen, die Portionsgrenze zwischen dem Umzug aus einem gelöschten Ast und dem Löschen: Ist das Ziel weg, bleibt das herausgezogene Ticket stehen', async ({ page, request }) => {
  test.setTimeout(120_000); // 53 Tickets anlegen dauert
  // 49 neue Status und der Umzug füllen die erste Portion; das Löschen geht erst in der zweiten hinaus.
  const subjects = Array.from({ length: 49 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  const many = await createProject(request, { name: 'Viele', issues: [...subjects.map((subject) => ({ subject })), { subject: 'Weg', children: [{ subject: 'Bleibt' }] }, { subject: 'Ziel' }] });
  extra.push(many.id);
  await login(page, 'alice');
  await openMap(page, many.identifier);
  await node(page, 'Ticket 01').click();
  for (const subject of subjects.slice(1)) await node(page, subject).click({ modifiers: ['ControlOrMeta'] });
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
  await node(page, 'Bleibt').click();
  await page.keyboard.press('Control+x');
  await node(page, 'Ziel').click();
  await page.keyboard.press('Control+v');
  await node(page, 'Weg').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'save')).toHaveText('Speichern (51)');
  await deleteIssue(request, many.ids.Ziel);

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('49 gespeichert, 2 nicht gespeichert.', { timeout: 90_000 });
  await expect(panel(page).locator('.wbs-change-delete')).toContainText(`Mitgelöscht würde jetzt auch, was vorher nicht dazugehörte: #${many.ids.Bleibt} „Bleibt“.`);
  expect((await issuesOf(request, many.id)).map((issue) => issue.subject)).toEqual(expect.arrayContaining(['Weg', 'Bleibt']));
});

test('Löschen: Eine fremde Änderung an einem schon vorgemerkten Ticket geht nicht unter, wenn danach sein Oberticket gelöscht wird', async ({ page, request }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await page.keyboard.press('Delete');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await updateIssue(request, project.ids.Entwurf, { notes: 'Bitte nicht löschen' }, 'bob'); // in der Karte nicht zu sehen
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-removed/);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Delete');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('nicht gespeichert');
  await expect(panel(page).locator('.wbs-change-held')).toContainText(`Unteraufgaben wurden seit dem Laden geändert: #${project.ids.Entwurf} „Entwurf“.`);
  expect(Object.keys(await bySubject(request)).sort()).toEqual(['Abnahme', 'Betrieb', 'Einkauf', 'Entwurf', 'Konzept']);
});

test('Mehr als 50 Änderungen, die Portionsgrenze zwischen einem gelöschten Ticket und einem, das hineingezogen wurde: Beide werden gelöscht', async ({ page, request }) => {
  test.setTimeout(120_000); // 51 Tickets anlegen dauert
  const subjects = Array.from({ length: 49 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  // „Hinein“ hat die höhere Nummer: Nach Nummern sortiert ginge es nach seinem Ziel hinaus – allein, in der zweiten Portion.
  // (In der Mitte des Asts: Oben deckte der Hinweis zum Umhängen das Ziel zu.)
  const all = [...subjects.slice(0, 12), 'Ziel', 'Hinein', ...subjects.slice(12)];
  const many = await createProject(request, { name: 'Viele', issues: all.map((subject) => ({ subject })) });
  extra.push(many.id);
  await login(page, 'alice');
  await openMap(page, many.identifier);
  await node(page, 'Ticket 01').click();
  await page.keyboard.press('ControlOrMeta+a');
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
  await node(page, 'Hinein').click();
  await page.keyboard.press('Control+x');
  await node(page, 'Ziel').click();
  await page.keyboard.press('Control+v');
  await node(page, 'Ziel').click();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Hinein')).toHaveClass(/wbs-removed/);

  const sent = [];
  page.on('request', (item) => { if (item.method() === 'POST' && item.url().endsWith('/atto_wbs/apply')) sent.push(item.postDataJSON().changes); });
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('51 Änderungen gespeichert.', { timeout: 90_000 });
  expect(sent.map((part) => part.length)).toEqual([50, 1]);
  expect([sent[0].at(-1), sent[1][0]].map((change) => [change.op, change.id])).toEqual([['delete', many.ids.Hinein], ['delete', many.ids.Ziel]]);
  await expect(page.locator('.wbs-notice')).not.toContainText('entfällt');
  expect((await issuesOf(request, many.id)).map((issue) => issue.subject).sort()).toEqual(subjects);
});

test('Mehr als 50 Änderungen, Löschaufträge in der zweiten Portion: Was nur eine eigene Portion berührt hat, wird gelöscht – was jemand währenddessen ändert, nicht', async ({ page, request }) => {
  test.setTimeout(120_000); // 54 Tickets anlegen dauert
  // Zwei Tickets mit je einer Unteraufgabe und 50 weitere. Die Unteraufgaben ziehen heraus (erste Portion, sie berührt
  // die Obertickets), die Obertickets werden gelöscht (zweite Portion).
  const subjects = Array.from({ length: 50 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  const many = await createProject(request, {
    name: 'Viele',
    issues: [{ subject: 'Weg A', children: [{ subject: 'Kind A' }] }, { subject: 'Weg B', children: [{ subject: 'Kind B' }] }, ...subjects.map((subject) => ({ subject }))],
  });
  extra.push(many.id);
  await login(page, 'alice');
  await openMap(page, many.identifier);
  await node(page, 'Ticket 01').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(54);
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
  for (const child of ['Kind A', 'Kind B']) {
    await node(page, child).click();
    await page.keyboard.press('Control+x');
    await node(page, 'Viele').click();
    await page.keyboard.press('Control+v');
  }
  for (const parent of ['Weg A', 'Weg B']) {
    await node(page, parent).click();
    await page.keyboard.press('Delete');
  }
  await expect(button(page, 'save')).toHaveText('Speichern (54)'); // 52 Änderungen an Tickets, 2 Löschaufträge

  // Während die erste Portion unterwegs ist – nach allem, was die Karte vorher hätte laden können –, ergänzt jemand
  // anderes „Weg B“.
  const sent = [];
  await page.route('**/atto_wbs/apply', async (route) => {
    sent.push(route.request().postDataJSON().changes.map((change) => change.op));
    if (sent.length === 1) await updateIssue(request, many.ids['Weg B'], { description: 'Von Bob ergänzt' }, 'bob');
    await route.continue();
  });
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('gespeichert', { timeout: 90_000 });
  await expect(notice(page)).toContainText('53 gespeichert, 1 nicht gespeichert.');
  expect(sent.map((ops) => ops.length)).toEqual([50, 4]);
  expect(sent[1].slice(-2)).toEqual(['delete', 'delete']);
  await page.unroute('**/atto_wbs/apply');

  const entry = panel(page).locator('.wbs-change-held');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Das Ticket wurde seit dem Laden geändert.');
  const now = Object.fromEntries((await issuesOf(request, many.id)).map((issue) => [issue.subject, issue]));
  expect(now['Weg A']).toBeUndefined(); // nur von der eigenen ersten Portion berührt: gelöscht
  expect(now['Weg B'].description).toBe('Von Bob ergänzt');
  expect([now['Kind A'].parent, now['Kind B'].parent]).toEqual([undefined, undefined]);

  // „Meinen Wert durchsetzen“ löscht dann doch.
  await entry.locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  expect((await issuesOf(request, many.id)).map((issue) => issue.subject)).not.toContain('Weg B');
});

// --- Was ein abgebrochenes Speichern nicht bis zu Redmine gebracht hat ---

test('Mehr als 50 Änderungen, die Antwort auf die erste Portion geht verloren: Was erst danach hinausgegangen wäre, gilt nicht als gesendet', async ({ page, request }) => {
  test.setTimeout(120_000); // 52 Tickets anlegen dauert
  const subjects = Array.from({ length: 52 }, (_, index) => `Ticket ${String(index + 1).padStart(2, '0')}`);
  const many = await createProject(request, { name: 'Viele', issues: subjects.map((subject) => ({ subject })) });
  extra.push(many.id);
  await login(page, 'alice');
  await openMap(page, many.identifier);
  await node(page, 'Ticket 01').click();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('g.wbs-node.wbs-selected')).toHaveCount(52);
  await node(page, 'Ticket 01').click({ button: 'right' });
  await page.locator('.wbs-menu:not(.wbs-submenu) [data-name="status_id"]').click();
  await page.locator('.wbs-menu.wbs-submenu').getByRole('menuitemradio', { name: 'In Bearbeitung', exact: true }).click();
  await expect(button(page, 'save')).toHaveText('Speichern (52)');

  // Die erste Portion (50 Tickets) kommt an, ihre Antwort nicht – und auch das Nachsehen scheitert.
  // Die zweite Portion mit „Ticket 51“ und „Ticket 52“ geht nie hinaus.
  let sent = 0;
  await page.route('**/atto_wbs/apply', async (route) => {
    sent += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('Verbindung', { timeout: 60_000 });
  errors.length = 0; // der Browser meldet den Abbruch selbst
  expect(sent).toBe(1);
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
  expect((await issuesOf(request, many.id)).filter((issue) => issue.status.name === 'In Bearbeitung')).toHaveLength(50);

  // Die Änderung an „Ticket 52“ wird verworfen; danach löscht jemand anderes das Ticket.
  if (!(await panel(page).isVisible())) await button(page, 'changes').click();
  await panel(page).locator('.wbs-change', { hasText: `#${many.ids['Ticket 52']} ` }).locator('button[name="discard"]').click();
  await expect(button(page, 'save')).toHaveText('Speichern (51)');
  await deleteIssue(request, many.ids['Ticket 52']);

  // „Speichern“ holt die Antwort (50 sind gespeichert) und schickt, was noch fehlt: „Ticket 51“. Zu „Ticket 52“ gibt es
  // nichts zu sagen – seine Änderung war nie unterwegs.
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('51 Änderungen gespeichert.', { timeout: 30_000 });
  await expect(notice(page)).not.toContainText('angekommen sein');
  await expect(notice(page)).not.toContainText('Ticket 52');
  expect((await issuesOf(request, many.id)).filter((issue) => issue.status.name === 'In Bearbeitung')).toHaveLength(51);
});

test('Entwurf mit einem Umzug, dessen Ticket jemand inzwischen in ein anderes Projekt genommen hat: Konflikt, auch wenn das Oberticket dasselbe blieb', async ({ page, request }) => {
  const sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }] });
  extra.push(sub.id);
  await open(page);
  await dragOnto(page, 'Betrieb', 'Konzept'); // bleibt im Projekt „Haupt“
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  // Bob nimmt „Betrieb“ ins Unterprojekt; es bleibt oberstes Ticket – sein Oberticket ändert sich nicht.
  await updateIssue(request, project.ids.Betrieb, { project_id: sub.id }, 'bob');
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  await offerOf(page).locator('button[name="restore"]').click();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-held/);
  await expect(panel(page).locator('.wbs-change-held')).toContainText('Projekt – dein Wert: „Haupt“ · in Redmine: „Lager“');
  await expect(button(page, 'save')).toBeDisabled();
  // Nichts überschrieben: „Betrieb“ liegt weiter im Unterprojekt.
  expect((await issuesOf(request, sub.id)).map((issue) => issue.subject).sort()).toEqual(['Betrieb', 'Regal']);

  // „Meinen Wert durchsetzen“ holt es zurück unter „Konzept“.
  await panel(page).locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  const betrieb = (await bySubject(request)).Betrieb;
  expect(betrieb.parent.id).toBe(project.ids.Konzept);
});

// --- Nachsehen, während Redmine noch am letzten Speichern arbeitet (der Server antwortet dann mit „busy“) ---

// Redmine hat geantwortet, dass es noch arbeitet; die Person wartet nicht länger. (Der Hinweis steht schon vor der ersten
// Antwort da: Wer so früh abbricht, erfährt nur, dass das Nachfragen abgebrochen ist.)
async function stopWaiting(page) {
  const wait = page.locator('.wbs-notice-item', { hasText: 'Redmine arbeitet noch am letzten Speichern. Die Karte wartet' });
  await wait.locator('button[name="stop-waiting"]').click();
}

// Solange „Redmine noch arbeitet“: Wer nachfragt (settle), bekommt „busy“. Jedes Laden zeigt den
// Stand von vorher (stale), wenn einer genannt ist. → was gefragt wurde (true: eine Nachfrage)
async function redmineStillWorking(page, stale = null) {
  const asked = [];
  await page.route(LOOKUPS, (route) => {
    const settle = route.request().url().endsWith('/atto_wbs/settle');
    asked.push(settle);
    if (settle) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"state":"busy"}' });
    return stale ? route.fulfill({ status: 200, contentType: 'application/json', body: stale }) : route.continue();
  });
  return asked;
}

test('Antwort verloren, und Redmine arbeitet beim Nachsehen noch: Die Karte wartet von selbst; wer das abbricht, speichert später – nichts entsteht doppelt', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  const posts = [];
  page.on('request', (item) => { if (item.method() === 'POST' && item.url().endsWith('/atto_wbs/apply')) posts.push(item.url()); });

  // Redmine speichert, die Antwort kommt nie an – und beim Nachsehen gleich danach arbeitet Redmine noch.
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  const asked = await redmineStillWorking(page);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Redmine arbeitet noch am letzten Speichern. Die Karte wartet und fragt von selbst wieder nach');
  await expect.poll(() => asked.length).toBeGreaterThan(1); // ohne einen weiteren Klick
  await stopWaiting(page);
  await expect(page.locator('.wbs-notice-error')).toContainText('Beim Speichern ist die Verbindung zum Server abgebrochen, Redmine arbeitet aber noch daran.');
  await expect(page.locator('.wbs-notice-error')).toContainText('Speichere später noch einmal');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  expect(new Set(asked)).toEqual(new Set([true]));
  await page.unroute('**/atto_wbs/apply');
  // Nichts übernommen: Das neue Ticket steht weiter als ungespeichert da.
  await expect(page.locator('g.wbs-new')).toHaveCount(1);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  // „Speichern“ sieht zuerst nach. Solange Redmine arbeitet, geht nichts hinaus.
  await button(page, 'save').click();
  await stopWaiting(page);
  await expect(page.locator('.wbs-notice-error')).toContainText('Redmine arbeitet noch am letzten Speichern. Es wurde nichts gesendet');
  expect(posts).toHaveLength(1);
  await expect(page.locator('g.wbs-new')).toHaveCount(1);

  // Redmine ist fertig: Jetzt bekommt die Karte die Antwort.
  await page.unroute(LOOKUPS);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(node(page, 'Nur einmal').locator('text.wbs-id')).toHaveText(/^#\d+$/);
  expect(posts).toHaveLength(1);
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject);
  expect(subjects.filter((subject) => subject === 'Nur einmal')).toHaveLength(1);
});

test('Antwort verloren, Seite neu geladen, während Redmine noch arbeitet: Der Entwurf kommt erst zurück, wenn Redmine fertig ist – und nichts entsteht doppelt', async ({ page, request }) => {
  await open(page);
  // Der Stand von vorher: Ihn zeigt jedes Laden, solange Redmine noch arbeitet.
  const stale = await (await page.request.get(`${page.url().replace(/[?#].*$/, '')}/data`)).text();
  expect(JSON.parse(stale).issues).toHaveLength(5);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nur einmal');
  await page.keyboard.press('Enter');
  await page.route('**/atto_wbs/apply', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  const asked = await redmineStillWorking(page, stale);
  await button(page, 'save').click();
  await stopWaiting(page);
  await expect(page.locator('.wbs-notice-error')).toContainText('Redmine arbeitet aber noch daran');
  await page.unroute('**/atto_wbs/apply');

  // Die Seite lädt neu und zeigt den Stand von vorher – ohne das neue Ticket, das Redmine schon angelegt hat.
  page.on('dialog', (dialog) => dialog.accept());
  await page.reload();
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await expect(node(page, 'Nur einmal')).toHaveCount(0);
  const offer = offerOf(page);
  await offer.locator('button[name="restore"]').click();
  await stopWaiting(page);
  await expect(notice(page)).toContainText('Redmine arbeitet noch am letzten Speichern. Deshalb steht noch nicht fest, was vom Entwurf angekommen ist.');
  expect(asked.at(-1)).toBe(true);
  await expect(offer).toHaveCount(1); // das Angebot steht noch da, die Karte bleibt gesperrt
  await expect(page.locator('g.wbs-new')).toHaveCount(0);

  // Redmine ist fertig: Der zweite Versuch bekommt die Antwort – das Ticket steht schon da.
  await page.unroute(LOOKUPS);
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  await expect(notice(page)).toContainText('Vom letzten Speichern vor dem Neuladen: 1 Änderung gespeichert. Vom Entwurf ist nichts mehr zu speichern.');
  await expect(notice(page)).not.toContainText('Redmine arbeitet noch');
  await expect(node(page, 'Nur einmal').locator('text.wbs-id')).toHaveText(/^#\d+$/);
  await expect(page.locator('g.wbs-new')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
  const subjects = (await issuesOf(request, project.id)).map((issue) => issue.subject);
  expect(subjects.filter((subject) => subject === 'Nur einmal')).toHaveLength(1);
});
