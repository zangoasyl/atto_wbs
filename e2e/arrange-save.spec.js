// Anordnung speichern: gemeinsam, überall gleich, je Knoten zusammengeführt.
import { test, expect } from '@playwright/test';
import { LOOKUPS, login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue } from './helpers.js';

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }, { subject: 'Freigabe' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
];
const SUB_TREE = [{ subject: 'Regal', children: [{ subject: 'Fach A' }, { subject: 'Fach B' }] }];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Lager', parent: project.id, issues: SUB_TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, sub.id);
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice', target = project) => {
  await login(page, user);
  await openMap(page, target.identifier);
};
const key = (subject) => `i${project.ids[subject] ?? sub.ids[subject]}`;
const parentOf = (page, subject) => page.locator(`path.wbs-link[data-to="${key(subject)}"]`);
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const panel = (page) => page.locator('.wbs-app .wbs-pending');
const card = (page, subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const zoomOf = async (page) => Number((await page.locator('.wbs-zoom-value').textContent()).replace(/[^\d]/g, '')) / 100;

// Zieht einen Knoten an seiner Mitte um (dx, dy) Bildschirmpunkte.
async function dragBy(page, subject, dx, dy) {
  const from = middle(await card(page, subject));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, subject)).toHaveClass(/wbs-free/);
}

// Abstand eines Knotens zu seinem Elternknoten, in Punkten der Karte:
// along in Wuchsrichtung (Außenkante zu naher Kante), dy von Mitte zu Mitte,
// dir +1 rechts vom Elternknoten, −1 links.
async function offset(page, subject, parentSubject) {
  const zoom = await zoomOf(page);
  const child = await card(page, subject);
  const parent = await card(page, parentSubject);
  const dir = middle(child).x >= middle(parent).x ? 1 : -1;
  const along = dir > 0 ? child.x - (parent.x + parent.width) : parent.x - (child.x + child.width);
  return { along: along / zoom, dy: (middle(child).y - middle(parent).y) / zoom, dir };
}
const near = (actual, expected) => {
  expect(Math.abs(actual.along - expected.along), `along ${actual.along} ≈ ${expected.along}`).toBeLessThanOrEqual(3);
  expect(Math.abs(actual.dy - expected.dy), `dy ${actual.dy} ≈ ${expected.dy}`).toBeLessThanOrEqual(3);
};

async function save(page, text) {
  await button(page, 'save').click();
  await expect(notice(page)).toContainText(text);
}

test('Frei ablegen und speichern: nach dem Neuladen liegt der Knoten dort, für alle', async ({ page, browser }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  const placed = await offset(page, 'Entwurf', 'Konzept');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');
  await expect(button(page, 'save')).toBeDisabled();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);

  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  expect(dialogs).toEqual([]);
  near(await offset(page, 'Entwurf', 'Konzept'), placed);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);

  // eine zweite Person ohne das Recht sieht dieselbe Anordnung
  const other = await browser.newContext();
  const bob = await other.newPage();
  await open(bob, 'bob');
  await expect(node(bob, 'Entwurf')).toHaveClass(/wbs-free/);
  near(await offset(bob, 'Entwurf', 'Konzept'), placed);
  await expect(notice(bob)).not.toContainText('nicht speichern');
  await other.close();
});

test('Reihenfolge und Seite der Hauptäste werden gespeichert', async ({ page }) => {
  await open(page);
  const entwurf = await card(page, 'Entwurf');
  const from = middle(await card(page, 'Freigabe'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(entwurf.x + entwurf.width / 2, entwurf.y + 2, { steps: 8 });
  await page.mouse.up();
  const root = await page.locator('g.wbs-root rect.wbs-card').boundingBox();
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  const konzept = middle(await card(page, 'Konzept'));
  // Konzept auf die andere Seite der Mitte, nach unten ins Leere
  const toLeft = konzept.x > root.x;
  await dragBy(page, 'Konzept', (toLeft ? stage.x + 240 : stage.x + stage.width - 240) - konzept.x, stage.y + stage.height - 80 - konzept.y);
  await save(page, 'Anordnung gespeichert.');

  await page.reload();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-free/);
  const after = await card(page, 'Konzept');
  const rootAfter = await page.locator('g.wbs-root rect.wbs-card').boundingBox();
  expect(after.x < rootAfter.x).toBe(toLeft);
  const y = async (subject) => (await card(page, subject)).y;
  expect(await y('Freigabe')).toBeLessThan(await y('Entwurf'));
  expect(await y('Entwurf')).toBeLessThan(await y('Abnahme'));
});

test('Derselbe Ast liegt in der Karte des Unterprojekts genauso', async ({ page }) => {
  await open(page);
  await dragBy(page, 'Fach A', 70, -120);
  const inMain = await offset(page, 'Fach A', 'Regal');
  await save(page, 'Anordnung gespeichert.');

  await openMap(page, sub.identifier);
  await expect(node(page, 'Fach A')).toHaveClass(/wbs-free/);
  const inSub = await offset(page, 'Fach A', 'Regal');
  near(inSub, inMain);
  expect(inSub.dir).toBe(1); // in der eigenen Karte wächst der Ast nach rechts
});

test('Wächst der Ast in einer anderen Karte zur anderen Seite, erscheint er gespiegelt', async ({ page }) => {
  await open(page);
  // Der Ast wandert gleich nach oben links; dort läge er unter der offenen Legende.
  await page.locator('.wbs-legend button[name="legend-toggle"]').click();
  // das Unterprojekt in der Hauptkarte nach links legen
  const root = await page.locator('g.wbs-root rect.wbs-card').boundingBox();
  const stage = await page.locator('svg.wbs-svg').boundingBox();
  const lager = middle(await card(page, 'Lager'));
  await dragBy(page, 'Lager', stage.x + 420 - lager.x, stage.y + 90 - lager.y);
  expect((await card(page, 'Lager')).x).toBeLessThan(root.x);
  expect((await card(page, 'Regal')).x).toBeLessThan((await card(page, 'Lager')).x);

  await dragBy(page, 'Fach A', -60, 110);
  const inMain = await offset(page, 'Fach A', 'Regal');
  expect(inMain.dir).toBe(-1);
  await save(page, 'Anordnung gespeichert.');

  await openMap(page, sub.identifier);
  await expect(node(page, 'Fach A')).toHaveClass(/wbs-free/);
  const inSub = await offset(page, 'Fach A', 'Regal');
  expect(inSub.dir).toBe(1);
  near(inSub, inMain); // gleicher Abstand nach außen und nach unten, nur zur anderen Seite
});

test('Zwei Personen speichern nacheinander verschiedene Knoten: beide Positionen bleiben', async ({ page, browser }) => {
  test.slow(); // zwei Anmeldungen und zwei Karten
  const other = await browser.newContext();
  const second = await other.newPage();
  await open(second, 'admin'); // hat die Karte schon offen, bevor alice speichert
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  const entwurf = await offset(page, 'Entwurf', 'Konzept');
  await save(page, 'Anordnung gespeichert.');

  await dragBy(second, 'Abnahme', 90, 230);
  const abnahme = await offset(second, 'Abnahme', 'Konzept');
  await save(second, 'Anordnung gespeichert.');
  // mit der Antwort kam die Anordnung von alice
  await expect(node(second, 'Entwurf')).toHaveClass(/wbs-free/);
  await other.close();

  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Entwurf', 'Konzept'), entwurf);
  near(await offset(page, 'Abnahme', 'Konzept'), abnahme);
});

test('Zwei Personen speichern nacheinander denselben Knoten: die spätere Speicherung gilt', async ({ page, browser }) => {
  test.slow();
  const other = await browser.newContext();
  const second = await other.newPage();
  await open(second, 'admin');
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  await save(page, 'Anordnung gespeichert.');

  await dragBy(second, 'Entwurf', 30, -200); // admin sieht noch den alten Stand
  const later = await offset(second, 'Entwurf', 'Konzept');
  await save(second, 'Anordnung gespeichert.');
  await other.close();

  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Entwurf', 'Konzept'), later);
});

test('Wird ein Ticket in Redmine umgehängt, wirkt seine alte Position dort nicht', async ({ page, request }) => {
  await open(page);
  await dragBy(page, 'Abnahme', 60, 170);
  await save(page, 'Anordnung gespeichert.');

  await updateIssue(request, project.ids.Abnahme, { parent_issue_id: project.ids.Betrieb }, 'bob');
  await page.reload();
  await expect(parentOf(page, 'Abnahme')).toHaveAttribute('data-from', key('Betrieb'));
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-free/);

  // zurück unter dem alten Oberticket gilt sie wieder
  await updateIssue(request, project.ids.Abnahme, { parent_issue_id: project.ids.Konzept }, 'bob');
  await page.reload();
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-free/);
});

test('Anordnung und Ticket-Änderung in einem Speichern; die Liste nennt beides', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await dragBy(page, 'Entwurf', 60, 170);
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
  await button(page, 'changes').click();
  await expect(panel(page).locator('.wbs-change-line')).toHaveText([
    `#${project.ids.Betrieb} Betreff: „Betrieb“ → „Betrieb neu“`,
    'Anordnung: 1 Knoten geändert',
  ]);

  await save(page, '1 Änderung gespeichert. Anordnung gespeichert.');
  await expect(panel(page).locator('.wbs-change')).toHaveCount(0);
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject)).toContain('Betrieb neu');
  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
});

test('„Verwerfen“ in der Änderungsliste nimmt die ungespeicherte Anordnung zurück', async ({ page }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  await dragBy(page, 'Abnahme', 90, 210);
  await button(page, 'changes').click();
  const entry = panel(page).locator('.wbs-change-layout');
  await expect(entry.locator('.wbs-change-line')).toHaveText('Anordnung: 2 Knoten geändert');
  await entry.locator('button[name="discard"]').click();
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
});

test('Ein neues Ticket behält nach dem Speichern den Platz, an den es gelegt wurde', async ({ page, request }) => {
  await open(page);
  await node(page, 'Konzept').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Nachtrag');
  await page.keyboard.press('Enter');
  await expect(node(page, 'Nachtrag')).toHaveClass(/wbs-new/);
  await dragBy(page, 'Nachtrag', 80, 190);
  const placed = await offset(page, 'Nachtrag', 'Konzept');

  await save(page, '1 Änderung gespeichert. Anordnung gespeichert.');
  await expect(node(page, 'Nachtrag')).not.toHaveClass(/wbs-new/);
  await expect(node(page, 'Nachtrag')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Nachtrag', 'Konzept'), placed);
  expect((await issuesOf(request, project.id)).find((issue) => issue.subject === 'Nachtrag').parent.id).toBe(project.ids.Konzept);

  await page.reload();
  await expect(node(page, 'Nachtrag')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Nachtrag', 'Konzept'), placed);
});

test('„Neu anordnen“ und speichern löscht die gemeinsame Anordnung', async ({ page }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  await save(page, 'Anordnung gespeichert.');
  await button(page, 'reset-layout').click();
  await page.locator('dialog.wbs-dialog button[name="confirm"]').click();
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await save(page, 'Anordnung gespeichert.');
  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveCount(1);
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await expect(button(page, 'reset-layout')).toBeDisabled();
});

test('Lehnt der Server die Anordnung ab, steht das als Fehler da und sie bleibt in der Karte', async ({ page, request }) => {
  await open(page);
  // Der Server bekommt nur die Ticket-Änderungen und antwortet, als sei das Recht inzwischen entzogen.
  await page.route('**/atto_wbs/apply', async (route) => {
    const sent = route.request().postDataJSON();
    if (!sent.layout) return route.continue();
    const response = await route.fetch({ postData: JSON.stringify({ save: sent.save, changes: sent.changes }) });
    const body = await response.json();
    body.layout = { status: 'rejected', error: 'Keine Berechtigung, die Anordnung dieser Karte zu speichern.' };
    body.data.layout.can_save = false;
    return route.fulfill({ response, json: body });
  });
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await dragBy(page, 'Entwurf', 60, 170);

  await button(page, 'save').click();
  const error = page.locator('.wbs-notice-error');
  await expect(error).toContainText('1 Änderung gespeichert.');
  await expect(error).toContainText('Die Anordnung wurde nicht gespeichert: Keine Berechtigung, die Anordnung dieser Karte zu speichern.');
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toBeDisabled();
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject)).toContain('Betrieb neu');
});

// --- Befunde der Prüfung von Etappe 3 ---

// Zieht einen Knoten an seiner Mitte zu einem Punkt des Bildschirms.
async function dragTo(page, subject, point) {
  const from = middle(await card(page, subject));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(point.x, point.y, { steps: 8 });
  await page.mouse.up();
}

test('Wer auf altem Stand Geschwister umsortiert, lässt die Position stehen, die jemand inzwischen gespeichert hat', async ({ page, browser }) => {
  test.slow(); // zwei Anmeldungen und zwei Karten
  const other = await browser.newContext();
  const second = await other.newPage();
  await open(second, 'admin'); // hat die Karte schon offen, bevor alice speichert
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  const entwurf = await offset(page, 'Entwurf', 'Konzept');
  await save(page, 'Anordnung gespeichert.');

  // admin sieht „Entwurf“ noch im Stapel und reiht „Freigabe“ vor „Abnahme“ ein
  const sent = [];
  second.on('request', (request) => {
    if (request.url().endsWith('/apply')) sent.push(request.postDataJSON().layout?.nodes);
  });
  const abnahme = await card(second, 'Abnahme');
  await dragTo(second, 'Freigabe', { x: abnahme.x + abnahme.width / 2, y: abnahme.y + 2 });
  await save(second, 'Anordnung gespeichert.');
  // gesendet wurde je Knoten nur der Rang
  expect(Object.values(sent.at(-1)).every((entry) => !('pos' in entry) && !('side' in entry) && 'rank' in entry)).toBe(true);
  // mit der Antwort kam die Position von alice
  await expect(node(second, 'Entwurf')).toHaveClass(/wbs-free/);
  await other.close();

  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Entwurf', 'Konzept'), entwurf);
  const y = async (subject) => (await card(page, subject)).y;
  expect(await y('Freigabe')).toBeLessThan(await y('Abnahme')); // und die Reihenfolge von admin gilt
});

test('Wer auf altem Stand einen Hauptast bewegt, lässt die Position eines anderen Hauptasts stehen', async ({ page, browser }) => {
  test.slow();
  const other = await browser.newContext();
  const second = await other.newPage();
  await open(second, 'admin');
  await open(page);
  await dragBy(page, 'Betrieb', 40, 150);
  const betrieb = await offset(page, 'Betrieb', 'Haupt');
  await save(page, 'Anordnung gespeichert.');

  // admin bewegt einen anderen Hauptast; dabei werden alle Hauptäste auf ihrer Seite festgehalten
  await dragBy(second, 'Einkauf', 70, 210);
  await save(second, 'Anordnung gespeichert.');
  await other.close();

  await page.reload();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await expect(node(page, 'Einkauf')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Betrieb', 'Haupt'), betrieb);
});

test('Wartet die Anordnung nur noch auf einen Konflikt, ist „Speichern“ gesperrt und sagt warum', async ({ page, request }) => {
  await open(page);
  // Inzwischen hängt jemand „Freigabe“ in Redmine unter „Betrieb“.
  await updateIssue(request, project.ids.Freigabe, { parent_issue_id: project.ids.Betrieb }, 'admin');
  // alice zieht „Freigabe“ an die Einfügestelle über „Skizze“: umhängen und einreihen
  const skizze = await card(page, 'Skizze');
  await dragTo(page, 'Freigabe', { x: skizze.x + skizze.width / 2, y: skizze.y + 2 });
  await expect(parentOf(page, 'Freigabe')).toHaveAttribute('data-from', key('Entwurf'));
  await button(page, 'save').click();
  await expect(panel(page)).toContainText('Freigabe');

  // Übrig sind der Konflikt und die Anordnung, die auf ihn wartet: nichts zu senden.
  const saveButton = button(page, 'save');
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute('title', /Entscheide zuerst die Konflikte/);
});

test('Nimmt der Server die Position eines Knotens nicht an, nennt die Meldung den richtigen Grund', async ({ page }) => {
  await open(page);
  await page.route('**/atto_wbs/apply', async (route) => {
    const sent = route.request().postDataJSON();
    if (!sent.layout) return route.continue();
    // Der Server bekommt die Anordnung ohne „Entwurf“ und meldet dessen Position als unbrauchbar.
    const { [key('Entwurf')]: dropped, ...rest } = sent.layout.nodes;
    const response = await route.fetch({ postData: JSON.stringify({ save: sent.save, changes: sent.changes, layout: { nodes: rest } }) });
    const body = await response.json();
    body.layout.rejected = { [key('Entwurf')]: 'invalid' };
    return route.fulfill({ response, json: body });
  });
  await dragBy(page, 'Entwurf', 60, 170);
  await dragBy(page, 'Betrieb', 40, 150);
  await button(page, 'save').click();
  const error = page.locator('.wbs-notice-error');
  await expect(error).toContainText('Anordnung gespeichert, bis auf 1 Knoten: Seine Position liegt zu weit weg, oder seine Angaben sind ungültig.');
  await expect(error).not.toContainText('Es gibt ihn nicht mehr');
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
});

test('Scheitert nur die Anordnung, nennt die Meldung die gespeicherten Tickets und sagt, dass die Anordnung wartet', async ({ page, request }) => {
  await open(page);
  // Die Tickets gehen durch; die Anfrage mit der Anordnung weist der Server ab.
  await page.route('**/atto_wbs/apply', async (route) => {
    if (!route.request().postDataJSON().layout) return route.continue();
    return route.fulfill({ status: 403, contentType: 'application/json', body: '{}' });
  });
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await dragBy(page, 'Entwurf', 60, 170);

  await button(page, 'save').click();
  const error = page.locator('.wbs-notice-error');
  await expect(error).toContainText('1 Änderung gespeichert.');
  await expect(error).toContainText('Die Anordnung wurde nicht gespeichert (keine Berechtigung)');
  await expect(error).not.toContainText('Speichern nicht möglich');
  errors.length = 0; // der Browser meldet die 403-Antwort selbst
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)'); // die Anordnung wartet weiter
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject)).toContain('Betrieb neu');
});

// --- Offener Ausgang beim Speichern der Anordnung ---

// Der Server speichert die Anordnung, die Antwort kommt nicht an, und auch das Nachsehen scheitert.
// → die Anordnungen, die dabei an den Server gingen
async function saveWithLostAnswer(page) {
  const sent = [];
  await page.route('**/atto_wbs/apply', async (route) => {
    sent.push(route.request().postDataJSON().layout?.nodes);
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  await expect(page.locator('.wbs-notice-error')).toContainText('beim nächsten Speichern prüft die Karte zuerst, was schon angekommen ist');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
  return sent;
}
// Was die Karte seit dem Aufruf an Anordnung sendet.
function layoutsSent(page) {
  const sent = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/apply')) sent.push(request.postDataJSON().layout?.nodes ?? null);
  });
  return sent;
}

test('Antwort auf das Speichern der Anordnung verloren, dann „Rückgängig“: „Speichern“ bleibt möglich und stellt her, was die Karte zeigt', async ({ page, browser }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  expect(await saveWithLostAnswer(page)).toHaveLength(1);

  // Redmine führt den neuen Platz; die Karte zeigt nach „Rückgängig“ den alten und nichts als geändert.
  await button(page, 'undo').click();
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await expect(button(page, 'save')).toBeEnabled(); // es gibt etwas zu tun: nachsehen

  // „Speichern“ sieht nach, findet den angekommenen Platz und nimmt ihn in Redmine wieder zurück.
  const sent = layoutsSent(page);
  await save(page, 'Anordnung gespeichert.');
  expect(sent).toEqual([{ [key('Entwurf')]: { parent: key('Konzept'), pos: null } }]);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toBeDisabled();

  // Eine zweite Person sieht dasselbe wie die Karte: Der Knoten liegt nicht frei.
  const other = await browser.newContext();
  const bob = await other.newPage();
  await open(bob, 'bob');
  await expect(node(bob, 'Entwurf')).toHaveCount(1);
  await expect(node(bob, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await other.close();
});

test('Antwort auf das Speichern der Anordnung verloren, nichts zurückgenommen: „Speichern“ sieht nach und sendet nichts ein zweites Mal', async ({ page }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  const placed = await offset(page, 'Entwurf', 'Konzept');
  await saveWithLostAnswer(page);
  await expect(button(page, 'save')).toHaveText('Speichern (1)'); // steht weiter als ungespeichert da

  const sent = layoutsSent(page);
  await save(page, 'Anordnung gespeichert.');
  expect(sent).toEqual([]);
  await expect(button(page, 'save')).toBeDisabled();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  near(await offset(page, 'Entwurf', 'Konzept'), placed);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Antwort auf das Speichern der Anordnung verloren, „Rückgängig“, Seite verlassen: Die Karte warnt und bietet danach den Entwurf mit der Rücknahme an', async ({ page }) => {
  await open(page);
  await dragBy(page, 'Entwurf', 60, 170);
  await saveWithLostAnswer(page);
  await button(page, 'undo').click();
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/); // die Karte zeigt nichts Ungespeichertes mehr …

  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual(['beforeunload']); // … aber Redmine führt den neuen Platz
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);

  const offer = page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' });
  await expect(offer).toContainText('Beim letzten Speichern ging die Antwort verloren – es ist offen, was davon in Redmine angekommen ist');
  await offer.locator('button[name="restore"]').click();
  await expect(offer).toHaveCount(0);
  // Die Rücknahme ist jetzt eine Änderung zurück und geht mit dem nächsten Speichern hinaus.
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await save(page, 'Anordnung gespeichert.');
  await page.reload();
  await expect(node(page, 'Entwurf')).toHaveCount(1);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Tickets gespeichert, die Antwort auf die Anordnung verloren: Die Meldung sagt, dass offen ist, was ankam – nicht, die Anordnung sei nicht gespeichert', async ({ page, request }) => {
  await open(page);
  await node(page, 'Betrieb').click();
  await page.keyboard.press('F2');
  await page.keyboard.type('Betrieb neu');
  await page.keyboard.press('Enter');
  await dragBy(page, 'Entwurf', 60, 170);
  // Die Tickets gehen durch; die Anordnung speichert der Server auch, aber ihre Antwort kommt nicht an, und das Nachsehen scheitert.
  await page.route('**/atto_wbs/apply', async (route) => {
    if (!route.request().postDataJSON().layout) return route.continue();
    await route.fetch();
    return route.abort('connectionreset');
  });
  await page.route(LOOKUPS, (route) => route.abort('connectionreset'));
  await button(page, 'save').click();
  const error = page.locator('.wbs-notice-error');
  await expect(error).toContainText('1 Änderung gespeichert.');
  await expect(error).toContainText('Bei der Anordnung ist die Verbindung zum Server abgebrochen. Sie bleibt hier erhalten; beim nächsten Speichern prüft die Karte zuerst, was davon schon angekommen ist.');
  await expect(error).not.toContainText('nicht gespeichert');
  errors.length = 0; // der Browser meldet den Abbruch selbst
  await page.unroute('**/atto_wbs/apply');
  await page.unroute(LOOKUPS);
  expect((await issuesOf(request, project.id)).map((issue) => issue.subject)).toContain('Betrieb neu');

  await expect(button(page, 'save')).toHaveText('Speichern (1)'); // die Anordnung steht weiter als ungespeichert da
  const sent = layoutsSent(page);
  await save(page, 'Anordnung gespeichert.');
  expect(sent).toEqual([]);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toBeDisabled();
});
