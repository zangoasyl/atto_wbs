// Seitenleiste: Details des gewählten Tickets ansehen und ändern, Kommentar sofort speichern.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue, deleteIssue } from './helpers.js';

let errors;
let project;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
];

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
const side = (page) => page.locator('aside.wbs-sidebar');
const field = (page, name) => side(page).locator(`.wbs-field[data-field="${name}"]`);
const control = (page, name) => side(page).locator(`[name="${name}"]`);
// Ein benutzerdefiniertes Feld über seine Beschriftung.
const custom = (page, label) => side(page).locator('.wbs-field', { has: page.locator('.wbs-field-label', { hasText: label }) });
const savedIssue = async (request, subject) => (await issuesOf(request, project.id)).find((issue) => issue.subject === subject);
const apiHeaders = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };

test('Die Seitenleiste zeigt das gewählte Ticket, ein Projekt oder die Mehrfachauswahl', async ({ page }) => {
  await open(page);
  await expect(side(page)).toBeVisible();
  await expect(button(page, 'details')).toHaveAttribute('aria-pressed', 'true');
  await expect(side(page)).toContainText('Wähle ein Ticket');

  await node(page, 'Betrieb').click();
  const link = side(page).locator('a.wbs-sidebar-link');
  await expect(link).toHaveText(`#${project.ids.Betrieb}`);
  await expect(link).toHaveAttribute('href', new RegExp(`/issues/${project.ids.Betrieb}$`));
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(control(page, 'subject')).toHaveValue('Betrieb');
  await expect(control(page, 'status_id').locator('option:checked')).toHaveText('Neu');
  await expect(control(page, 'priority_id').locator('option:checked')).toHaveText('Normal');
  await expect(control(page, 'assigned_to_id')).toHaveValue('');
  await expect(control(page, 'assigned_to_id').locator('option', { hasText: 'Bob Brandt' })).toHaveCount(1);
  await expect(control(page, 'done_ratio').locator('option:checked')).toHaveText('0 %');
  await expect(side(page).locator('.wbs-description')).toContainText('Keine Beschreibung');
  await expect(side(page).locator('.wbs-journals')).toContainText('Noch keine Einträge');
  // Pflichtfelder sind markiert.
  await expect(field(page, 'subject')).toHaveClass(/wbs-field-required/);
  await expect(field(page, 'assigned_to_id')).not.toHaveClass(/wbs-field-required/);

  // Projektknoten
  await page.locator('g.wbs-root').click();
  await expect(side(page).locator('a.wbs-sidebar-link')).toHaveAttribute('href', new RegExp(`/projects/${project.identifier}$`));
  await expect(side(page)).toContainText('Haupt');
  await expect(side(page)).toContainText('4 Tickets');
  await expect(control(page, 'subject')).toHaveCount(0);

  // Mehrfachauswahl: nur die gemeinsamen Auswahlfelder
  await node(page, 'Betrieb').click();
  await node(page, 'Abnahme').click({ modifiers: ['ControlOrMeta'] });
  await expect(side(page).locator('.wbs-sidebar-title')).toHaveText('2 Tickets');
  await expect(control(page, 'status_id')).toBeVisible();
  await expect(control(page, 'subject')).toHaveCount(0);
  await expect(side(page).locator('[name="comment"]')).toHaveCount(0);
});

test('Felder ändern: als geändert markiert, in der Änderungsliste, nach dem Speichern in Redmine und im Verlauf', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await control(page, 'status_id').selectOption({ label: 'In Bearbeitung' });
  await expect(field(page, 'status_id')).toHaveClass(/wbs-field-changed/);
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-changed/);
  await control(page, 'assigned_to_id').selectOption({ label: 'Bob Brandt' });
  await control(page, 'start_date').fill('2027-01-11');
  await control(page, 'due_date').fill('2027-01-15');
  await control(page, 'estimated_hours').fill('1,5');
  await control(page, 'estimated_hours').press('Enter');
  await control(page, 'done_ratio').selectOption({ label: '30 %' });
  await custom(page, 'Kunde').locator('input').fill('ACME');
  await custom(page, 'Kunde').locator('input').press('Enter');
  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Erste Zeile\n\n**fett** geschrieben');
  await side(page).locator('button[name="apply-description"]').click();
  await expect(control(page, 'description')).toHaveCount(0);
  await expect(side(page).locator('.wbs-description')).toContainText('Erste Zeile');
  for (const name of ['assigned_to_id', 'start_date', 'due_date', 'estimated_hours', 'done_ratio', 'description']) {
    await expect(field(page, name), name).toHaveClass(/wbs-field-changed/);
  }
  await expect(field(page, 'priority_id')).not.toHaveClass(/wbs-field-changed/);

  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'changes').click();
  const list = page.locator('.wbs-pending');
  await expect(list).toContainText('Status: Neu → In Bearbeitung');
  await expect(list).toContainText('Zugewiesen an: (leer) → Bob Brandt');
  await expect(list).toContainText('Geschätzter Aufwand: (leer) → 1.5');
  await expect(list).toContainText('Kunde: (leer) → „ACME“');
  await list.locator('button[name="close"]').click();

  // Ein Schritt je Eingabe: Strg+Z nimmt die letzte zurück.
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field(page, 'description')).not.toHaveClass(/wbs-field-changed/);
  await page.keyboard.press('ControlOrMeta+y');
  await expect(field(page, 'description')).toHaveClass(/wbs-field-changed/);

  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = await savedIssue(request, 'Betrieb');
  expect(saved.status.name).toBe('In Bearbeitung');
  expect(saved.assigned_to.name).toBe('Bob Brandt');
  expect(saved.start_date).toBe('2027-01-11');
  expect(saved.due_date).toBe('2027-01-15');
  expect(saved.estimated_hours).toBe(1.5);
  expect(saved.done_ratio).toBe(30);
  expect(saved.description.replace(/\r\n/g, '\n')).toBe('Erste Zeile\n\n**fett** geschrieben'); // Redmine speichert Zeilenenden wie sein Formular
  expect(saved.custom_fields.find((item) => item.name === 'Kunde').value).toBe('ACME');

  // Nach dem Speichern: nichts mehr als geändert markiert, Beschreibung von Redmine gerendert, Verlauf zeigt die Änderung.
  await expect(side(page).locator('.wbs-field-changed')).toHaveCount(0);
  await expect(control(page, 'estimated_hours')).toHaveValue('1.5');
  const description = side(page).locator('.wbs-description');
  await expect(description).toContainText('fett geschrieben');
  await expect(description).not.toContainText('**');
  const first = side(page).locator('.wbs-journal').first();
  await expect(first).toContainText('Alice Ahrens');
  await expect(first).toContainText('In Bearbeitung');
  await expect(first.locator('time')).toHaveText(/^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/); // in der Sprache der Seite: „22.12.2026, 14:03“
});

test('Ungültige Eingaben bleiben im Feld, nennen den Fehler und ändern nichts', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await control(page, 'estimated_hours').fill('viel');
  await control(page, 'estimated_hours').press('Enter');
  await expect(field(page, 'estimated_hours').locator('.wbs-field-error')).toHaveText('Bitte Stunden als Zahl eingeben, zum Beispiel 2,5 oder 1:30.');
  await expect(control(page, 'estimated_hours')).toHaveValue('viel');
  await expect(control(page, 'estimated_hours')).toHaveAttribute('aria-invalid', 'true');

  await control(page, 'subject').fill('');
  await control(page, 'subject').press('Enter');
  await expect(field(page, 'subject').locator('.wbs-field-error')).toHaveText('Dieses Feld darf nicht leer sein.');
  await expect(node(page, 'Betrieb')).toBeVisible();

  // Ein halb getipptes Datum ist keines.
  await control(page, 'start_date').focus();
  await page.keyboard.type('3');
  await control(page, 'due_date').focus();
  await expect(field(page, 'start_date').locator('.wbs-field-error')).toHaveText('Bitte ein Datum in der Form JJJJ-MM-TT eingeben.');

  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();

  // Eine gültige Eingabe räumt den Fehler weg.
  await control(page, 'estimated_hours').fill('1:30');
  await control(page, 'estimated_hours').press('Enter');
  await expect(field(page, 'estimated_hours').locator('.wbs-field-error')).toBeHidden();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
});

test('Tasten der Karte wirken nicht, während der Fokus in der Seitenleiste liegt', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await control(page, 'subject').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  await page.keyboard.type('i?');
  await expect(side(page)).toBeVisible();
  await expect(page.locator('dialog.wbs-help')).toHaveCount(0);
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
  await expect(page.locator('.wbs-editor')).toHaveCount(0);
  await control(page, 'status_id').focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('g.wbs-removed')).toHaveCount(0);
});

test('Wer nicht bearbeiten darf, sieht die Felder gesperrt mit Grund; ohne Recht fehlt das Kommentarfeld', async ({ page }) => {
  await open(page, 'carol'); // darf kommentieren, aber nicht bearbeiten
  await node(page, 'Betrieb').click();
  await expect(control(page, 'status_id')).toBeDisabled();
  await expect(control(page, 'subject')).toBeDisabled();
  await expect(field(page, 'status_id')).toHaveAttribute('title', 'Du darfst dieses Ticket nicht bearbeiten.');
  // Der Grund steht auch sichtbar da – einmal, nicht nur als Tooltip – und gehört für Hilfstechnik zum Feld.
  const locks = side(page).locator('.wbs-field-locks > p');
  await expect(locks).toHaveText(['Du darfst dieses Ticket nicht bearbeiten.']);
  expect(await control(page, 'status_id').evaluate((input) => document.getElementById(input.getAttribute('aria-describedby'))?.textContent))
    .toBe('Du darfst dieses Ticket nicht bearbeiten.');
  await expect(side(page).locator('button[name="edit-description"]')).toHaveCount(0);
  await expect(control(page, 'comment')).toBeVisible();

  await page.context().clearCookies();
  await open(page, 'dave'); // darf nur ansehen
  await node(page, 'Betrieb').click();
  await expect(control(page, 'status_id')).toBeDisabled();
  await expect(side(page).locator('.wbs-journals')).toBeVisible();
  await expect(control(page, 'comment')).toHaveCount(0);
});

test('Neues Ticket in einem Tracker mit Pflichtfeld: Das Feld erscheint, ist markiert und geht beim Anlegen mit', async ({ page, request }) => {
  await open(page);
  await page.locator('g.wbs-root').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Bestellung');
  await page.keyboard.press('Enter');
  await expect(side(page).locator('.wbs-sidebar-title')).toContainText('Neues Ticket');
  await expect(control(page, 'comment')).toHaveCount(0); // erst nach dem Speichern
  await expect(custom(page, 'Kostenstelle')).toHaveCount(0);
  await control(page, 'tracker_id').selectOption({ label: 'Auftrag' });
  await expect(custom(page, 'Kostenstelle')).toHaveClass(/wbs-field-required/);

  // Ohne das Pflichtfeld lehnt Redmine ab – mit seiner eigenen Meldung.
  await button(page, 'save').click();
  await expect(page.locator('.wbs-pending')).toContainText('Kostenstelle');
  errors.length = 0;

  await node(page, 'Bestellung').click();
  await custom(page, 'Kostenstelle').locator('input').fill('K-100');
  await custom(page, 'Kostenstelle').locator('input').press('Enter');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = await savedIssue(request, 'Bestellung');
  expect(saved.tracker.name).toBe('Auftrag');
  expect(saved.custom_fields.find((item) => item.name === 'Kostenstelle').value).toBe('K-100');
});

test('Kommentar: sofort gespeichert, oben im Verlauf, Feld danach leer – und kein Löschkonflikt danach', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  const save = side(page).locator('button[name="comment-save"]');
  await expect(save).toBeDisabled(); // ohne Text nichts zu senden
  await control(page, 'comment').fill('Bitte bis **Freitag** erledigen.');
  await save.click();
  const first = side(page).locator('.wbs-journal').first();
  await expect(first).toContainText('Bitte bis Freitag erledigen.');
  await expect(first).toContainText('Alice Ahrens');
  await expect(control(page, 'comment')).toHaveValue('');
  await expect(button(page, 'save')).toBeDisabled(); // nichts wartet auf „Speichern“
  const response = await request.get(`/issues/${project.ids.Betrieb}.json?include=journals`, { headers: apiHeaders });
  expect((await response.json()).issue.journals.map((journal) => journal.notes)).toEqual(['Bitte bis **Freitag** erledigen.']);

  // Die Karte kennt den neuen Stand: Löschen geht ohne Konflikt durch.
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('Delete');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-removed/);
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  expect(await savedIssue(request, 'Betrieb')).toBeUndefined();
});

test('Kommentar: scheitert das Senden, bleibt der Text stehen und der Grund steht darunter', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.route('**/atto_wbs/comment', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await control(page, 'comment').fill('Geht verloren?');
  await side(page).locator('button[name="comment-save"]').click();
  await expect(side(page).locator('.wbs-comment-error')).toBeVisible();
  await expect(side(page).locator('.wbs-comment-error')).not.toBeEmpty();
  await expect(control(page, 'comment')).toHaveValue('Geht verloren?');
  await expect(side(page).locator('.wbs-journal')).toHaveCount(0);
  errors.length = 0; // der Browser meldet die 500 selbst

  await page.unroute('**/atto_wbs/comment');
  await side(page).locator('button[name="comment-save"]').click();
  await expect(side(page).locator('.wbs-journal').first()).toContainText('Geht verloren?');
  await expect(side(page).locator('.wbs-comment-error')).toBeHidden();
});

test('Hat jemand inzwischen die Beschreibung geändert, zeigt das Speichern den Konflikt statt zu überschreiben', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Meine Fassung');
  await side(page).locator('button[name="apply-description"]').click();
  await updateIssue(request, project.ids.Betrieb, { description: 'Fremde Fassung' }, 'bob');

  await button(page, 'save').click();
  const list = page.locator('.wbs-pending');
  await expect(list).toBeVisible();
  await expect(list).toContainText('Fremde Fassung');
  await expect(list).toContainText('Meine Fassung');
  expect((await savedIssue(request, 'Betrieb')).description).toBe('Fremde Fassung');
  await list.locator('button[name="mine"]').click();
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  expect((await savedIssue(request, 'Betrieb')).description).toBe('Meine Fassung');
});

test('Beschreibung bearbeiten lässt sich abbrechen; eine ungespeicherte Fassung steht als Rohtext da', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Verworfen');
  await side(page).locator('button[name="cancel-description"]').click();
  await expect(control(page, 'description')).toHaveCount(0);
  await expect(side(page).locator('.wbs-description')).toContainText('Keine Beschreibung');
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);

  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Noch *nicht* gespeichert');
  await side(page).locator('button[name="apply-description"]').click();
  await expect(side(page).locator('.wbs-description')).toHaveText('Noch *nicht* gespeichert'); // roh, bis Redmine sie rendert
  await expect(side(page).locator('.wbs-description-note')).toContainText('nach dem Speichern');
});

test('Mehrfachauswahl: Ein gemeinsames Feld gilt für alle; verschiedene Werte sind als solche zu sehen', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await control(page, 'priority_id').selectOption({ label: 'Dringend' });
  await node(page, 'Abnahme').click({ modifiers: ['ControlOrMeta'] });
  await expect(side(page).locator('.wbs-sidebar-title')).toHaveText('2 Tickets');
  await expect(side(page)).toContainText('Was du hier wählst, gilt für alle gewählten Tickets.');
  await expect(control(page, 'priority_id').locator('option:checked')).toHaveText('(verschieden)');
  await control(page, 'priority_id').selectOption({ label: 'Hoch' });
  await expect(control(page, 'priority_id').locator('option:checked')).toHaveText('Hoch');
  await expect(control(page, 'priority_id').locator('option', { hasText: '(verschieden)' })).toHaveCount(0);
  await expect(page.locator('g.wbs-changed')).toHaveCount(2);
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
});

test('Mehrfachauswahl: Gibt es eines der gewählten Tickets nicht mehr, sagt die Leiste das – und nicht zugleich „gilt für alle gewählten“', async ({ page, request }) => {
  await open(page);
  await deleteIssue(request, project.ids.Abnahme); // jemand anderes löscht das Ticket; die Karte zeigt es noch
  await node(page, 'Betrieb').click();
  await node(page, 'Abnahme').click({ modifiers: ['ControlOrMeta'] });
  await expect(side(page).locator('.wbs-sidebar-title')).toHaveText('2 Tickets');
  await expect(side(page).locator('.wbs-sidebar-error')).toHaveText(
    '1 der gewählten Tickets gibt es in Redmine nicht mehr, oder du darfst es nicht sehen. Die Felder gelten für die übrigen.',
  );
  // Der allgemeine Satz widerspräche dem: Die Felder gelten eben nicht für alle gewählten.
  await expect(side(page)).not.toContainText('Was du hier wählst, gilt für alle gewählten Tickets.');
  // Und so ist es: Die Felder lassen sich für das übrige Ticket setzen.
  await control(page, 'priority_id').selectOption({ label: 'Hoch' });
  await expect(control(page, 'priority_id').locator('option:checked')).toHaveText('Hoch');
});

test('Die Auswahllisten der Seitenleiste enthalten nur ihre Einträge – keinen losen Text', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await expect(control(page, 'status_id').locator('option:checked')).toHaveText('Neu');
  const looseText = () => side(page).locator('select').evaluateAll((selects) => selects.flatMap((select) => (
    [...select.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => `${select.name}: „${child.textContent}“`)
  )));
  expect(await looseText()).toEqual([]);
  // Auch bei verschiedenen Werten: Dort steht „(verschieden)“ als Eintrag davor, sonst nichts.
  await control(page, 'priority_id').selectOption({ label: 'Dringend' });
  await node(page, 'Abnahme').click({ modifiers: ['ControlOrMeta'] });
  await expect(control(page, 'priority_id').locator('option:checked')).toHaveText('(verschieden)');
  expect(await looseText()).toEqual([]);
});

test('Details ein- und ausblenden: Schaltfläche und Taste i; gemerkt über das Neuladen; die Karte nutzt die freie Breite', async ({ page }) => {
  await open(page);
  const width = async () => (await page.locator('svg.wbs-svg').boundingBox()).width;
  const withSide = await width();
  await button(page, 'details').click();
  await expect(side(page)).toBeHidden();
  await expect(button(page, 'details')).toHaveAttribute('aria-pressed', 'false');
  expect(await width()).toBeGreaterThan(withSide + 250);

  await page.reload();
  await expect(page.locator('g.wbs-node').first()).toBeVisible();
  await expect(side(page)).toBeHidden();
  await page.locator('svg.wbs-svg').focus();
  await page.keyboard.press('i');
  await expect(side(page)).toBeVisible();
  expect(Math.round(await width())).toBe(Math.round(withSide));

  // Einpassen rechnet mit der sichtbaren Fläche: Die ganze Karte liegt links der Seitenleiste.
  await button(page, 'fit').click();
  const area = await page.locator('svg.wbs-svg').boundingBox();
  for (const subject of ['Konzept', 'Entwurf', 'Abnahme', 'Betrieb']) {
    const box = await node(page, subject).locator('rect.wbs-card').boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(area.x);
    expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
  }
});

// --- Befunde der Prüfung Etappe 4 ---

test('Eine Schätzung mit mehr Nachkommastellen bleibt beim Durchtabben und bei Enter unverändert', async ({ page, request }) => {
  await updateIssue(request, project.ids.Betrieb, { estimated_hours: 1.3333 });
  await open(page);
  await node(page, 'Betrieb').click();
  await expect(control(page, 'estimated_hours')).toHaveValue('1.33');
  await control(page, 'estimated_hours').focus();
  await page.keyboard.press('Tab');
  await control(page, 'estimated_hours').focus();
  await page.keyboard.press('Enter');
  await control(page, 'subject').focus();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(button(page, 'save')).toHaveText('Speichern');
  // Eine Eingabe als Stunden:Minuten wird gespeichert und ist danach erledigt.
  await control(page, 'estimated_hours').fill('2:20');
  await page.keyboard.press('Enter');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  await expect(button(page, 'save')).toHaveText('Speichern');
  expect((await savedIssue(request, 'Betrieb')).estimated_hours).toBeCloseTo(2.33, 2);
});

test('Eine offene Beschreibung geht beim Wechsel der Auswahl nicht verloren, sondern wird zur Änderung', async ({ page }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Halb fertig getippt');
  await node(page, 'Abnahme').click();
  await expect(control(page, 'subject')).toHaveValue('Abnahme');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Beschreibung: (leer) → „Halb fertig getippt“');
});

test('Strg+S nimmt mit, was in der Seitenleiste gerade getippt ist: Feld und offene Beschreibung', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await side(page).locator('button[name="edit-description"]').click();
  await control(page, 'description').fill('Vor dem Speichern getippt');
  await control(page, 'estimated_hours').fill('3');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = await savedIssue(request, 'Betrieb');
  expect(saved.estimated_hours).toBe(3);
  expect(saved.description).toBe('Vor dem Speichern getippt');
  await expect(button(page, 'save')).toHaveText('Speichern');
});

test('Beim Verlassen warnt die Karte auch bei offener Beschreibung und bei einem begonnenen Kommentar', async ({ page }) => {
  await open(page);
  const warns = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await node(page, 'Betrieb').click();
  await expect(control(page, 'comment')).toBeVisible();
  expect(await warns()).toBe(false);
  await control(page, 'comment').fill('Noch nicht gesendet');
  expect(await warns()).toBe(true);
  await control(page, 'comment').fill('');
  expect(await warns()).toBe(false);
  await side(page).locator('button[name="edit-description"]').click();
  expect(await warns()).toBe(false); // geöffnet, aber nichts getippt
  await control(page, 'description').fill('Getippt');
  expect(await warns()).toBe(true);
  await side(page).locator('button[name="cancel-description"]').click();
  expect(await warns()).toBe(false);
});

test('Ein neues Ticket lässt sich durch alle Tracker schalten, ohne dass die Seitenleiste einen Ladefehler meldet', async ({ page }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Ganz neu');
  await page.keyboard.press('Enter');
  await expect(side(page).locator('.wbs-sidebar-new')).toBeVisible();
  for (const tracker of ['Feature', 'Unterstützung', 'Auftrag']) {
    await expect(control(page, 'tracker_id')).toBeVisible();
    await control(page, 'tracker_id').selectOption({ label: tracker });
    await expect(control(page, 'tracker_id').locator('option:checked')).toHaveText(tracker);
    await expect(control(page, 'status_id')).toBeVisible();
  }
  await expect(custom(page, 'Kostenstelle')).toBeVisible();
  await expect(side(page).locator('.wbs-sidebar-error')).toHaveCount(0);
});

test('Ist die Sitzung abgelaufen, sagt die Seitenleiste das, statt nur „nicht geladen“', async ({ page }) => {
  await open(page);
  await page.route('**/atto_wbs/details**', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }));
  await node(page, 'Betrieb').click();
  await expect(side(page).locator('.wbs-sidebar-error')).toContainText('Du bist nicht mehr angemeldet');
  await expect(side(page).locator('button[name="retry"]')).toBeVisible();
  errors.length = 0;

  // Nach dem nächsten gelungenen Speichern lädt sie von selbst nach.
  await page.unroute('**/atto_wbs/details**');
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  await expect(control(page, 'status_id')).toBeVisible();
});

test('In einem schmalen Fenster ist die Seitenleiste anfangs zu und lässt sich einblenden', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 620 });
  await open(page);
  await expect(side(page)).toBeHidden();
  await expect(button(page, 'details')).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'details').click();
  await expect(side(page)).toBeVisible();
  // Sie steht neben der Karte, nicht darüber.
  const map = await page.locator('svg.wbs-svg').boundingBox();
  const panel = await side(page).boundingBox();
  expect(map.x + map.width).toBeLessThanOrEqual(panel.x + 1);
  await page.reload();
  await expect(page.locator('g.wbs-node').first()).toBeVisible();
  await expect(side(page)).toBeVisible(); // gewählt ist gewählt
});

test('Lässt sich die Auskunft nicht laden, sagt die Seitenleiste das und bietet „Erneut versuchen“', async ({ page }) => {
  await open(page);
  await page.route('**/atto_wbs/details**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await node(page, 'Betrieb').click();
  await expect(side(page).locator('.wbs-sidebar-error')).toBeVisible();
  await expect(control(page, 'status_id')).toHaveCount(0);
  errors.length = 0;
  await page.unroute('**/atto_wbs/details**');
  await side(page).locator('button[name="retry"]').click();
  await expect(control(page, 'status_id')).toBeVisible();
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Wechselt die Auswahl, während ein Kommentar unterwegs ist, bleibt das Kommentarfeld des anderen Tickets frei', async ({ page }) => {
  await open(page);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/atto_wbs/comment', async (route) => {
    await gate;
    await route.continue();
  });
  await node(page, 'Betrieb').click();
  await control(page, 'comment').fill('Erster Kommentar');
  await side(page).locator('button[name="comment-save"]').click();
  await expect(control(page, 'comment')).not.toBeEditable(); // unterwegs

  // Ein anderes Ticket: Sein Feld ist frei – jetzt und nachdem der erste Kommentar angekommen ist.
  await node(page, 'Entwurf').click();
  await expect(side(page).locator('.wbs-sidebar-subject')).toHaveText('Entwurf');
  await expect(control(page, 'comment')).toBeEditable();
  release();
  await expect.poll(async () => (await page.request.get(`/issues/${project.ids.Betrieb}.json?include=journals`, { headers: apiHeaders }).then((r) => r.json())).issue.journals.length).toBe(1);
  await expect(control(page, 'comment')).toBeEditable();
  await control(page, 'comment').fill('Zweiter Kommentar');
  await expect(side(page).locator('button[name="comment-save"]')).toBeEnabled();

  // Zurück beim ersten Ticket ist dessen Feld leer und frei.
  await node(page, 'Betrieb').click();
  await expect(side(page).locator('.wbs-sidebar-subject')).toHaveText('Betrieb');
  await expect(control(page, 'comment')).toHaveValue('');
  await expect(control(page, 'comment')).toBeEditable();
});

test('Scheitert ein Kommentar, während ein anderes Ticket gewählt ist, sagt es die Karte – und zurück beim Ticket steht der Grund am Feld', async ({ page }) => {
  await open(page);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/atto_wbs/comment', async (route) => {
    await gate;
    await route.abort();
  });
  await node(page, 'Betrieb').click();
  await control(page, 'comment').fill('Kommt nicht an');
  await side(page).locator('button[name="comment-save"]').click();
  await expect(control(page, 'comment')).not.toBeEditable(); // unterwegs
  await node(page, 'Entwurf').click();
  await expect(side(page).locator('.wbs-sidebar-subject')).toHaveText('Entwurf');
  release();

  // Über der Karte steht, um welchen Kommentar es geht – mit dem Weg zurück zum Ticket. Die Antwort fehlt: Ob er
  // gespeichert ist, weiß die Karte nicht, und sagt es.
  const lost = page.locator('.wbs-notice-item', { hasText: 'Kommentar zu' });
  await expect(lost).toContainText(`Kommentar zu #${project.ids.Betrieb} Betrieb: Es steht nicht fest, ob der Kommentar gespeichert ist.`);
  await expect(side(page).locator('.wbs-comment-error')).toBeHidden(); // nicht beim falschen Ticket
  errors.length = 0; // der Browser meldet die abgebrochene Anfrage selbst
  await lost.locator('button[name="show-ticket"]').click();
  await expect(side(page).locator('.wbs-sidebar-subject')).toHaveText('Betrieb');
  await expect(control(page, 'comment')).toHaveValue('Kommt nicht an');
  await expect(side(page).locator('.wbs-comment-error')).toBeVisible();
  await expect(side(page).locator('.wbs-comment-error')).not.toBeEmpty();
  await expect(lost).toHaveCount(0);

  // Ein zweiter Versuch gelingt und räumt den Grund weg.
  await page.unroute('**/atto_wbs/comment');
  await side(page).locator('button[name="comment-save"]').click();
  await expect(side(page).locator('.wbs-journal').first()).toContainText('Kommt nicht an');
  await expect(side(page).locator('.wbs-comment-error')).toBeHidden();
});

test('Betreff ohne Leerzeichen am Rand; Stunden in Redmines Schreibweisen „1h30“ und „90m“', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await control(page, 'subject').fill('  Betrieb neu  ');
  await control(page, 'subject').press('Tab');
  await expect(node(page, 'Betrieb neu')).toBeVisible();
  await expect(control(page, 'subject')).toHaveValue('Betrieb neu'); // das Feld zeigt, was gilt

  await control(page, 'subject').fill('   ');
  await control(page, 'subject').press('Tab');
  await expect(field(page, 'subject').locator('.wbs-field-error')).toBeVisible();
  await control(page, 'subject').fill('Betrieb neu');
  await control(page, 'subject').press('Tab');
  await expect(field(page, 'subject').locator('.wbs-field-error')).toBeHidden();

  await control(page, 'estimated_hours').fill('1h30');
  await control(page, 'estimated_hours').press('Tab');
  await expect(field(page, 'estimated_hours').locator('.wbs-field-error')).toBeHidden();
  await expect(control(page, 'estimated_hours')).toHaveValue('1.5');
  await control(page, 'estimated_hours').fill('90m');
  await control(page, 'estimated_hours').press('Tab');
  await expect(control(page, 'estimated_hours')).toHaveValue('1.5');

  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice')).toContainText('1 Änderung gespeichert.');
  const saved = await savedIssue(request, 'Betrieb neu');
  expect(saved.estimated_hours).toBe(1.5);
});

test('Sind nur manche Felder gesperrt, nennt die Leiste sichtbar, welche und warum', async ({ page }) => {
  await open(page); // alice darf bearbeiten; „Konzept“ hat Unteraufgaben: Redmine berechnet einige Werte
  await node(page, 'Konzept').click();
  await expect(control(page, 'start_date')).toBeDisabled();
  await expect(control(page, 'subject')).toBeEnabled();
  const locks = side(page).locator('.wbs-field-locks > p');
  await expect(locks).toHaveCount(1);
  await expect(locks).toContainText('Redmine berechnet diesen Wert aus den Unteraufgaben oder dem Status.');
  await expect(locks).toContainText('Beginn');
  await expect(locks).not.toContainText('Betreff');
  expect(await control(page, 'start_date').evaluate((input) => document.getElementById(input.getAttribute('aria-describedby'))?.textContent))
    .toContain('Redmine berechnet diesen Wert');
  await expect(control(page, 'subject')).not.toHaveAttribute('aria-describedby', /.+/);
  // Ein Blatt ohne gesperrte Felder: kein Hinweis.
  await node(page, 'Betrieb').click();
  await expect(control(page, 'start_date')).toBeEnabled();
  await expect(side(page).locator('.wbs-field-locks')).toBeHidden();
  await expect(control(page, 'start_date')).not.toHaveAttribute('aria-describedby', /.+/);
});
