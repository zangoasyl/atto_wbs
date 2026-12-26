// Umgruppieren (Etappe 5): dieselben Tickets statt nach Hierarchie nach einem
// Feld geordnet; Ziehen in eine andere Gruppe setzt das Feld.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, issuesOf, updateIssue } from './helpers.js';

const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };

let project;
let errors;

const STATUS = { neu: 1, inArbeit: 2 };
const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf' }, { subject: 'Abnahme' }] },
  { subject: 'Betrieb' },
  { subject: 'Lager' },
  { subject: 'Altlast', closed: true },
];
const GROUPED = 'In der Ansicht nach Gruppen lassen sich Hierarchie und Anordnung nicht ändern. Schalte dafür auf „Hierarchie“ zurück.';

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  await updateIssue(request, project.ids.Entwurf, { status_id: STATUS.inArbeit });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const key = (subject) => `i${project.ids[subject]}`;
const nodes = (page) => page.locator('g.wbs-node');
const groups = (page) => page.locator('g.wbs-node.wbs-groupnode');
const group = (page, name) => groups(page).filter({ has: page.locator('text.wbs-name', { hasText: new RegExp(`^${name}$`) }) });
const countOf = (page, name) => group(page, name).locator('text.wbs-group-count');
const groupBy = (page) => page.locator('.wbs-toolbar select[name="group-by"]');
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const tip = (page) => page.locator('.wbs-drag-tip');
const editor = (page) => page.locator('.wbs-app input.wbs-editor');
const linkTo = (page, subject) => page.locator(`path.wbs-link[data-to="${key(subject)}"]`);
const menuItem = (page, name) => page.locator(`.wbs-app .wbs-menu:not(.wbs-submenu) [data-name="${name}"]`);

async function centre(locator) {
  const box = await locator.locator('rect.wbs-card').first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

// Zieht einen Knoten auf einen anderen und lässt die Maus dort gedrückt stehen.
async function dragOnto(page, from, to) {
  const start = await centre(from);
  const end = await centre(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 6, { steps: 2 });
  await page.mouse.move(end.x, end.y, { steps: 8 });
}

test('„nach Status“ zeigt die Tickets in Gruppen mit Anzahl; die Ansicht übersteht das Neuladen; zurück steht die Hierarchie', async ({ page }) => {
  await open(page);
  await expect(groupBy(page).locator('option')).toHaveText(['Hierarchie', 'nach Version', 'nach Zuständigen', 'nach Status', 'nach Tracker', 'nach Priorität']);
  await expect(nodes(page)).toHaveCount(6);

  await groupBy(page).selectOption('status_id');
  // Jeder Status der Karte ist eine Gruppe, auch die leeren – dorthin lässt sich ziehen.
  await expect(groups(page)).toHaveCount(6);
  // (verteilt auf beide Seiten der Mitte – im Dokument stehen sie in der Reihenfolge der Zeichnung)
  expect((await groups(page).locator('text.wbs-name').allTextContents()).sort())
    .toEqual(['Abgewiesen', 'Erledigt', 'Feedback', 'Gelöst', 'In Bearbeitung', 'Neu']);
  await expect(countOf(page, 'Neu')).toHaveText('4');
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('1');
  await expect(countOf(page, 'Gelöst')).toHaveText('0');
  await expect(nodes(page)).toHaveCount(1 + 6 + 5);
  await expect(node(page, 'Haupt')).toHaveCount(1); // die Mitte bleibt das Projekt
  await expect(linkTo(page, 'Entwurf')).toHaveAttribute('data-from', 'g:status_id:2');
  await expect(linkTo(page, 'Konzept')).toHaveAttribute('data-from', 'g:status_id:1');
  await expect(group(page, 'Neu')).toHaveAttribute('aria-label', 'Neu (4)');
  await expect(group(page, 'Neu')).toHaveAttribute('aria-level', '2');
  await expect(node(page, 'Entwurf')).toHaveAttribute('aria-level', '3');
  // Eingefärbt wird nach Status: Die Gruppen tragen die Farbe ihres Eintrags.
  await expect(group(page, 'In Bearbeitung')).toHaveAttribute('style', /--wbs-tint/);

  await page.reload();
  await expect(nodes(page).first()).toBeVisible();
  await expect(groupBy(page)).toHaveValue('status_id');
  await expect(groups(page)).toHaveCount(6);

  // Nach Zuständigen: nur Werte, die an einem Ticket stehen – hier niemand.
  await groupBy(page).selectOption('assigned_to_id');
  await expect(groups(page).locator('text.wbs-name')).toHaveText(['ohne']);
  await expect(countOf(page, 'ohne')).toHaveText('5');
  await expect(group(page, 'ohne')).not.toHaveAttribute('style', /--wbs-tint/); // anderes Feld als die Farben

  await groupBy(page).selectOption('');
  await expect(groups(page)).toHaveCount(0);
  await expect(nodes(page)).toHaveCount(6);
  await expect(linkTo(page, 'Entwurf')).toHaveAttribute('data-from', key('Konzept'));
});

test('Ziehen in eine andere Statusgruppe setzt den Status – auf die Gruppe oder auf eines ihrer Tickets', async ({ page, request }) => {
  await open(page);
  await groupBy(page).selectOption('status_id');
  await dragOnto(page, node(page, 'Betrieb'), group(page, 'In Bearbeitung'));
  await expect(tip(page)).toHaveText('Setzt Status auf „In Bearbeitung“');
  await expect(group(page, 'In Bearbeitung')).toHaveClass(/wbs-drop-ok/);
  await page.mouse.up();
  await expect(linkTo(page, 'Betrieb')).toHaveAttribute('data-from', 'g:status_id:2');
  await expect(countOf(page, 'Neu')).toHaveText('3');
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('2');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  // Auf ein Ticket der Gruppe: derselbe Wert – das Ticket wird nicht dessen Unteraufgabe.
  await dragOnto(page, node(page, 'Lager'), node(page, 'Entwurf'));
  await expect(tip(page)).toHaveText('Setzt Status auf „In Bearbeitung“');
  await page.mouse.up();
  await expect(linkTo(page, 'Lager')).toHaveAttribute('data-from', 'g:status_id:2');
  await expect(button(page, 'save')).toHaveText('Speichern (2)');

  // In die eigene Gruppe ziehen ändert nichts.
  await dragOnto(page, node(page, 'Konzept'), group(page, 'Neu'));
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await page.mouse.up();
  await expect(button(page, 'save')).toHaveText('Speichern (2)');

  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending')).toContainText('Status: Neu → In Bearbeitung');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
  await expect(notice(page)).not.toContainText('Anordnung');
  const saved = await issuesOf(request, project.id);
  const of = (subject) => saved.find((issue) => issue.subject === subject);
  expect(of('Betrieb').status.id).toBe(STATUS.inArbeit);
  expect(of('Lager').status.id).toBe(STATUS.inArbeit);
  expect(of('Lager').parent).toBeUndefined();
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('3'); // die Gruppen-Sicht bleibt nach dem Speichern
});

test('In eine erledigte Gruppe gezogen bleibt das Ticket dort stehen, auch wenn Erledigte ausgeblendet sind – bis gespeichert ist', async ({ page }) => {
  await open(page);
  await groupBy(page).selectOption('status_id');
  await expect(countOf(page, 'Erledigt')).toHaveText('0'); // „Altlast“ ist erledigt und ausgeblendet
  await dragOnto(page, node(page, 'Betrieb'), group(page, 'Erledigt'));
  await expect(tip(page)).toHaveText('Setzt Status auf „Erledigt“');
  await page.mouse.up();
  await expect(linkTo(page, 'Betrieb')).toHaveAttribute('data-from', 'g:status_id:5');
  await expect(countOf(page, 'Erledigt')).toHaveText('1');
  await expect(countOf(page, 'Neu')).toHaveText('3');
  await expect(button(page, 'save')).toHaveText('Speichern (1)');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(node(page, 'Betrieb')).toHaveCount(0); // gespeichert und erledigt: jetzt ausgeblendet wie „Altlast“
  await expect(countOf(page, 'Erledigt')).toHaveText('0');
});

test('Ein Status, den der Arbeitsablauf nicht erlaubt, ist gesperrt und nennt den Grund; bei mehreren Tickets gilt alle oder keines', async ({ page }) => {
  await open(page, 'bob'); // Entwickler dürfen nicht nach „Abgewiesen“ und holen Erledigtes nicht zurück
  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await groupBy(page).selectOption('status_id');
  await expect(countOf(page, 'Erledigt')).toHaveText('1');
  await dragOnto(page, node(page, 'Betrieb'), group(page, 'Abgewiesen'));
  await expect(tip(page)).toHaveText('Dieser Wert ist für dieses Ticket nicht erlaubt.');
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await expect(group(page, 'Abgewiesen')).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(button(page, 'save')).toBeDisabled();

  // Betrieb dürfte nach „In Bearbeitung“, das erledigte Altlast nicht: Zusammen geht keines.
  await node(page, 'Betrieb').click();
  await node(page, 'Altlast').click({ modifiers: ['Control'] });
  await dragOnto(page, node(page, 'Betrieb'), group(page, 'In Bearbeitung'));
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await page.mouse.up();
  await expect(button(page, 'save')).toBeDisabled();
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('1');

  // Zwei, die beide dürfen: beide wechseln.
  await node(page, 'Betrieb').click();
  await node(page, 'Lager').click({ modifiers: ['Control'] });
  await dragOnto(page, node(page, 'Betrieb'), group(page, 'In Bearbeitung'));
  await expect(tip(page)).toHaveText('Setzt Status bei 2 Tickets auf „In Bearbeitung“');
  await page.mouse.up();
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('3');
  await expect(button(page, 'save')).toHaveText('Speichern (2)');
});

test('Hierarchie und Anordnung sind in der Gruppen-Sicht gesperrt und nennen den Grund; die gespeicherte Anordnung bleibt unberührt', async ({ page }) => {
  await open(page);
  // In der Hierarchie liegt „Lager“ frei, gespeichert.
  const lager = await centre(node(page, 'Lager'));
  await page.mouse.move(lager.x, lager.y);
  await page.mouse.down();
  await page.mouse.move(lager.x + 8, lager.y + 4, { steps: 2 });
  await page.mouse.move(lager.x + 60, lager.y + 170, { steps: 8 });
  await page.mouse.up();
  await expect(node(page, 'Lager')).toHaveClass(/wbs-free/);
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Anordnung gespeichert.');

  await groupBy(page).selectOption('tracker_id');
  await expect(groups(page).first()).toBeVisible();
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-free/); // die Gruppen-Sicht ordnet selbst an
  await expect(button(page, 'add-child')).toBeDisabled();
  await expect(button(page, 'add-child')).toHaveAttribute('title', GROUPED);
  await expect(button(page, 'reset-layout')).toBeDisabled();
  await expect(button(page, 'reset-layout')).toHaveAttribute('title', GROUPED);

  await node(page, 'Lager').click();
  await expect(button(page, 'add-sibling')).toBeDisabled();
  await expect(button(page, 'reset-position')).toHaveAttribute('title', GROUPED);
  await expect(button(page, 'rename')).toBeEnabled();
  await expect(button(page, 'remove')).toBeEnabled();
  // Enter und Tab legen hier nichts an – und sagen, warum. Der Fokus bleibt in der Karte.
  await page.keyboard.press('Enter');
  await expect(editor(page)).toHaveCount(0);
  await expect(notice(page)).toContainText(GROUPED);
  await notice(page).locator('button[name="dismiss"]').click();
  await expect(notice(page)).not.toContainText(GROUPED);
  await node(page, 'Lager').click();
  await page.keyboard.press('Tab');
  await expect(editor(page)).toHaveCount(0);
  await expect(notice(page)).toContainText(GROUPED);
  await expect(page.locator('svg.wbs-svg')).toBeFocused();
  // Der Hinweis verschwindet sonst erst nach sechs Sekunden von selbst – weiter unten soll er nicht mehr dastehen.
  await notice(page).locator('button[name="dismiss"]').click();
  await expect(notice(page)).not.toContainText(GROUPED);
  await node(page, 'Lager').click({ button: 'right' });
  await expect(menuItem(page, 'child')).toHaveAttribute('aria-disabled', 'true');
  await expect(menuItem(page, 'child')).toHaveAttribute('title', GROUPED);
  await expect(menuItem(page, 'rename')).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  // Ins Leere ziehen legt nichts frei ab.
  const at = await centre(node(page, 'Lager'));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 8, at.y + 4, { steps: 2 });
  await page.mouse.move(at.x + 40, at.y + 160, { steps: 8 });
  await expect(tip(page)).toHaveText(GROUPED);
  await page.mouse.up();
  await expect(node(page, 'Lager')).not.toHaveClass(/wbs-free/);
  await expect(button(page, 'save')).toBeDisabled();

  // Umbenennen geht – und das Speichern meldet keine Anordnung.
  await node(page, 'Lager').click();
  await page.keyboard.press('F2');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('Lager neu');
  await page.keyboard.press('Enter');
  await button(page, 'save').click();
  await expect(notice(page)).toContainText('1 Änderung gespeichert.');
  await expect(notice(page)).not.toContainText('Anordnung');

  await groupBy(page).selectOption('');
  await expect(groups(page)).toHaveCount(0);
  await expect(node(page, 'Lager neu')).toHaveClass(/wbs-free/); // die Anordnung der Hierarchie steht unverändert da
  await expect(button(page, 'add-child')).toBeEnabled();
});

test('Tab und Enter auf einem Gruppenknoten und bei mehreren gewählten nennen den Grund; der Fokus bleibt in der Karte', async ({ page }) => {
  await open(page);
  const svg = page.locator('svg.wbs-svg');
  const refused = page.locator('.wbs-notice-item', { hasText: GROUPED });
  await groupBy(page).selectOption('status_id');
  await group(page, 'Neu').click();
  await page.keyboard.press('Tab');
  await expect(refused).toContainText('Mit Esc und dann Tab verlässt du die Karte.');
  await expect(svg).toBeFocused();
  await expect(editor(page)).toHaveCount(0);
  await refused.locator('button[name="dismiss"]').click();
  await svg.focus();
  await page.keyboard.press('Enter');
  await expect(refused).toBeVisible();
  await expect(refused).not.toContainText('Mit Esc'); // Enter hält niemanden fest
  await expect(svg).toBeFocused();
  await refused.locator('button[name="dismiss"]').click();

  // Zurück in der Hierarchie, zwei gewählt: Die Tasten gelten einem einzelnen Ticket – und sagen das.
  await groupBy(page).selectOption('');
  await node(page, 'Betrieb').click();
  await node(page, 'Lager').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('Tab');
  const many = page.locator('.wbs-notice-item', { hasText: 'Das geht nur mit einem einzelnen Ticket.' });
  await expect(many).toBeVisible();
  await expect(svg).toBeFocused();
  await expect(editor(page)).toHaveCount(0);

  // Esc hebt die Auswahl auf, dann führt Tab weiter.
  await many.locator('button[name="dismiss"]').click();
  await svg.focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(svg).not.toBeFocused();
});

test('Wer nirgends anlegen darf, kommt mit Tab aus der Karte, auch wenn ein Knoten gewählt ist', async ({ page }) => {
  await open(page, 'dave');
  const svg = page.locator('svg.wbs-svg');
  await node(page, 'Betrieb').click();
  await expect(svg).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(svg).not.toBeFocused();
  await expect(page.locator('.wbs-notice-item')).toHaveCount(0);
});

test('Gruppen lassen sich zuklappen und mit der Tastatur erreichen; Suche und Fokus arbeiten in der Gruppen-Sicht weiter', async ({ page }) => {
  await open(page);
  await groupBy(page).selectOption('status_id');
  await expect(nodes(page)).toHaveCount(12);

  // Zuklappen blendet die Tickets der Gruppe aus und nennt ihre Zahl.
  await group(page, 'Neu').locator('.wbs-toggle').click();
  await expect(nodes(page)).toHaveCount(8);
  await expect(group(page, 'Neu')).toHaveAttribute('aria-expanded', 'false');
  // Die Suche springt in die zugeklappte Gruppe und klappt sie auf.
  await page.locator('.wbs-toolbar input[name="find"]').fill('Abnahme');
  await page.locator('.wbs-toolbar input[name="find"]').press('Enter');
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-selected/);
  await expect(nodes(page)).toHaveCount(12);
  await page.locator('.wbs-toolbar input[name="find"]').press('Escape');

  // Ein Klick wählt die Gruppe (ohne Details), die Leertaste klappt sie zu und auf.
  await group(page, 'Neu').locator('text.wbs-name').click();
  await expect(group(page, 'Neu')).toHaveClass(/wbs-selected/);
  await expect(node(page, 'Abnahme')).not.toHaveClass(/wbs-selected/);
  await expect(page.locator('aside.wbs-sidebar')).toContainText('Wähle ein Ticket');
  await page.keyboard.press('Space');
  await expect(nodes(page)).toHaveCount(8);
  await page.keyboard.press('Space');
  await expect(nodes(page)).toHaveCount(12);
  // Von der Gruppe führen die Pfeile zu ihren Tickets und zurück zur Mitte.
  const side = (await centre(group(page, 'Neu'))).x > (await centre(node(page, 'Haupt'))).x ? ['ArrowRight', 'ArrowLeft'] : ['ArrowLeft', 'ArrowRight'];
  await page.keyboard.press(side[0]);
  await expect(page.locator('g.wbs-issue.wbs-selected')).toHaveCount(1);
  await expect(group(page, 'Neu')).not.toHaveClass(/wbs-selected/);
  await page.keyboard.press(side[1]);
  await expect(group(page, 'Neu')).toHaveClass(/wbs-selected/);
  await page.keyboard.press(side[1]);
  await expect(node(page, 'Haupt')).toHaveClass(/wbs-selected/);
  // Doppelklick auf eine Gruppe tut nichts (sie ist kein Ast der Karte).
  await group(page, 'Neu').locator('text.wbs-name').dblclick();
  await expect(nodes(page)).toHaveCount(12);
  await expect(page.locator('.wbs-app nav.wbs-path')).toBeHidden();

  // Fokus: Gruppiert werden die Tickets des Asts, um dessen Mitte.
  await node(page, 'Konzept').click();
  await page.keyboard.press('f');
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-center/);
  await expect(countOf(page, 'Neu')).toHaveText('1');
  await expect(countOf(page, 'In Bearbeitung')).toHaveText('1');
  await expect(nodes(page)).toHaveCount(1 + 6 + 2);
  await expect(linkTo(page, 'Abnahme')).toHaveAttribute('data-from', 'g:status_id:1');
  await page.keyboard.press('Shift+F');
  await expect(nodes(page)).toHaveCount(12);
});

test('Filter in der Gruppen-Sicht: „hervorheben“ lässt die übrigen zurücktreten, „nur Treffer“ gruppiert nur die Treffer', async ({ page, request }) => {
  const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
  await updateIssue(request, project.ids.Entwurf, { assigned_to_id: users.find((user) => user.login === 'alice').id });
  await open(page);
  await groupBy(page).selectOption('tracker_id');
  await expect(nodes(page).filter({ has: page.locator('rect.wbs-card') })).not.toHaveCount(0);
  const before = await page.locator('g.wbs-issue').count();
  expect(before).toBe(5);
  const panel = page.locator('.wbs-toolbar div.wbs-filter');
  await page.locator('.wbs-toolbar button[name="filter"]').click();
  await panel.locator('select[name="filter-assignee"]').selectOption('me');
  // hervorheben: alle Tickets stehen da, die nicht passenden blass
  await expect(page.locator('g.wbs-issue')).toHaveCount(5);
  await expect(page.locator('g.wbs-issue.wbs-dim')).toHaveCount(4);
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-dim/);
  // nur Treffer: Das Oberticket „Konzept“ zeigte in der Hierarchie den Weg – in Gruppen steht nur der Treffer
  await panel.locator('input[name="filter-mode"][value="only"]').check();
  await expect(page.locator('g.wbs-issue')).toHaveCount(1);
  await expect(node(page, 'Entwurf')).toBeVisible();
  await expect(node(page, 'Konzept')).toHaveCount(0);
  expect((await groups(page).locator('text.wbs-group-count').allTextContents()).map(Number).reduce((sum, count) => sum + count, 0)).toBe(1);
  await panel.locator('button[name="filter-reset"]').click();
  await expect(page.locator('g.wbs-issue')).toHaveCount(5);
});

test('Eine große Gruppe steht als Block aus Spalten neben ihrem Knoten; die Pfeiltasten wechseln die Spalte', async ({ page, request }) => {
  // 14 Tickets im Status „Neu“: zehn in der ersten Spalte, vier in der zweiten.
  const many = await createProject(request, { name: 'Viele', issues: Array.from({ length: 14 }, (_, index) => ({ subject: `Ticket ${String(index + 1).padStart(2, '0')}` })) });
  try {
    await login(page, 'alice');
    await openMap(page, many.identifier);
    await groupBy(page).selectOption('status_id');
    await expect(countOf(page, 'Neu')).toHaveText('14');
    const box = async (subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
    const first = await box('Ticket 01');
    const tenth = await box('Ticket 10');
    const eleventh = await box('Ticket 11');
    const last = await box('Ticket 14');
    const home = await group(page, 'Neu').locator('rect.wbs-card').first().boundingBox();
    const outward = first.x > home.x ? 1 : -1; // auf welcher Seite der Mitte die Gruppe steht
    expect(Math.abs(tenth.x - first.x)).toBeLessThan(first.width); // dieselbe Spalte
    expect(tenth.y).toBeGreaterThan(first.y);
    expect(Math.abs(eleventh.y - first.y)).toBeLessThan(2);         // die zweite Spalte beginnt oben
    expect(outward * (eleventh.x - first.x)).toBeGreaterThan(first.width * 0.9); // … außen daneben
    expect(last.y).toBeLessThan(tenth.y);
    // Linien führen nur zur ersten Spalte.
    await expect(page.locator(`path.wbs-link[data-to="i${many.ids['Ticket 10']}"]`)).toHaveCount(1);
    await expect(page.locator(`path.wbs-link[data-to="i${many.ids['Ticket 11']}"]`)).toHaveCount(0);

    // Tastatur: nach außen in die Nachbarspalte, nach innen zurück und dann zur Gruppe.
    const out = outward > 0 ? 'ArrowRight' : 'ArrowLeft';
    const back = outward > 0 ? 'ArrowLeft' : 'ArrowRight';
    await node(page, 'Ticket 02').click();
    await page.keyboard.press(out);
    await expect(node(page, 'Ticket 12')).toHaveClass(/wbs-selected/);
    await page.keyboard.press('ArrowDown');
    await expect(node(page, 'Ticket 13')).toHaveClass(/wbs-selected/);
    await page.keyboard.press(back);
    await expect(node(page, 'Ticket 03')).toHaveClass(/wbs-selected/);
    await page.keyboard.press(back);
    await expect(group(page, 'Neu')).toHaveClass(/wbs-selected/);

    // Ziehen aus der zweiten Spalte in eine andere Gruppe.
    await dragOnto(page, node(page, 'Ticket 12'), group(page, 'Gelöst'));
    await expect(tip(page)).toHaveText('Setzt Status auf „Gelöst“');
    await page.mouse.up();
    await expect(countOf(page, 'Neu')).toHaveText('13');
    await expect(countOf(page, 'Gelöst')).toHaveText('1');
  } finally {
    await deleteProject(request, many.id);
  }
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Der Tooltip einer Gruppe nennt die Summen ihrer Tickets – auch in der Dichte „kompakt“', async ({ page, request }) => {
  await updateIssue(request, project.ids.Betrieb, { estimated_hours: 2 });
  await updateIssue(request, project.ids.Lager, { estimated_hours: 3 });
  await open(page);
  await page.locator('.wbs-toolbar select[name="density"]').selectOption('compact');
  await groupBy(page).selectOption('status_id');
  await expect(group(page, 'Neu')).toBeVisible();
  const at = await centre(group(page, 'Neu'));
  await page.mouse.move(at.x - 3, at.y);
  await page.mouse.move(at.x, at.y);
  const hover = page.locator('.wbs-tip[role="tooltip"]');
  await expect(hover).toBeVisible();
  await expect(hover.locator('.wbs-tip-title')).toHaveText('Neu');
  await expect(hover).toContainText('Summen der Gruppe');
  await expect(hover).toContainText('5 h');
  await expect(hover).toContainText('4 von 4 offen');
});

// --- Ziehen in eine Gruppe, deren Wert für das Ticket nicht gilt ---

const NOT_ALLOWED = 'Dieser Wert ist für dieses Ticket nicht erlaubt.';

// Lässt die Maus über der Gruppe stehen und prüft, dass sie das Ticket abweist und den Grund nennt;
// nach dem Loslassen hat sich nichts geändert.
async function expectRefused(page, subject, groupName, count) {
  await dragOnto(page, node(page, subject), group(page, groupName));
  await expect(tip(page)).toHaveText(NOT_ALLOWED);
  await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
  await expect(group(page, groupName)).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(tip(page)).toBeHidden();
  await expect(button(page, 'save')).toBeDisabled();
  await expect(countOf(page, groupName)).toHaveText(String(count));
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
}

test('Zuständige: Die Gruppe einer Person, die im Projekt des Tickets kein Mitglied ist, weist das Ticket ab und nennt den Grund', async ({ page, request }) => {
  // Bob ist nur im Hauptprojekt Mitglied, nicht im Unterprojekt „Halle“ mit dem Ticket „Regal“.
  const sub = await createProject(request, { name: 'Halle', parent: project.id, issues: [{ subject: 'Regal' }] });
  try {
    const users = (await (await request.get('/users.json?limit=100', { headers: API })).json()).users;
    const bob = users.find((user) => user.login === 'bob').id;
    const { memberships } = await (await request.get(`/projects/${sub.id}/memberships.json?limit=100`, { headers: API })).json();
    const gone = await request.delete(`/memberships/${memberships.find((item) => item.user?.id === bob).id}.json`, { headers: API });
    expect(gone.ok(), `Bob aus „Halle“ nehmen → ${gone.status()}`).toBe(true);
    await updateIssue(request, project.ids.Betrieb, { assigned_to_id: bob }); // damit es Bobs Gruppe gibt

    await open(page);
    await groupBy(page).selectOption('assigned_to_id');
    await expect(countOf(page, 'Bob Brandt')).toHaveText('1');
    await expect(linkTo(page, 'Betrieb')).toHaveAttribute('data-from', `g:assigned_to_id:${bob}`);
    const regal = page.locator(`path.wbs-link[data-to="i${sub.ids.Regal}"]`);
    await expect(regal).toHaveAttribute('data-from', 'g:assigned_to_id:none');

    await expectRefused(page, 'Regal', 'Bob Brandt', 1);
    await expect(regal).toHaveAttribute('data-from', 'g:assigned_to_id:none');

    // Gegenprobe: Ein Ticket des Hauptprojekts nimmt dieselbe Gruppe an – gesperrt ist nicht die Gruppe, sondern dieses Ticket.
    await dragOnto(page, node(page, 'Lager'), group(page, 'Bob Brandt'));
    await expect(tip(page)).toHaveText('Setzt Zugewiesen an auf „Bob Brandt“');
    await expect(group(page, 'Bob Brandt')).toHaveClass(/wbs-drop-ok/);
    await page.mouse.up();
    await expect(countOf(page, 'Bob Brandt')).toHaveText('2');
    await expect(button(page, 'save')).toHaveText('Speichern (1)');

    // Mit dem Ticket aus „Halle“ zusammen geht keines: alle oder keines, mit dem Grund für mehrere.
    await node(page, 'Konzept').click();
    await node(page, 'Regal').click({ modifiers: ['Control'] });
    await dragOnto(page, node(page, 'Regal'), group(page, 'Bob Brandt'));
    await expect(tip(page)).toHaveText('Dieser Wert ist nicht für alle gewählten Tickets erlaubt.');
    await expect(tip(page)).toHaveClass(/wbs-drag-tip-no/);
    await page.mouse.up();
    await expect(countOf(page, 'Bob Brandt')).toHaveText('2');
    await expect(button(page, 'save')).toHaveText('Speichern (1)');

    await button(page, 'save').click();
    await expect(notice(page)).toContainText('1 Änderung gespeichert.');
    expect((await issuesOf(request, sub.id)).find((issue) => issue.subject === 'Regal').assigned_to).toBeUndefined();
    const main = await issuesOf(request, project.id);
    expect(main.find((issue) => issue.subject === 'Lager').assigned_to?.id).toBe(bob);
    expect(main.find((issue) => issue.subject === 'Konzept').assigned_to).toBeUndefined();
  } finally {
    await deleteProject(request, sub.id);
  }
});

test('Zielversion: Die Gruppe einer Version, die für das Projekt des Tickets nicht gilt, weist das Ticket ab und nennt den Grund', async ({ page, request }) => {
  test.slow(); // zwei Projekte, zwei Versionen, vier Züge – jeder wartet auf die Auskunft zum Ticket
  // Je eine Version im Hauptprojekt und im Unterprojekt „Halle“, beide nicht geteilt: Jede gilt nur im eigenen Projekt.
  const sub = await createProject(request, { name: 'Halle', parent: project.id, issues: [{ subject: 'Regal' }, { subject: 'Rampe' }] });
  try {
    const versionIn = async (projectId, name) => {
      const response = await request.post(`/projects/${projectId}/versions.json`, { headers: API, data: { version: { name, sharing: 'none' } } });
      expect(response.ok(), `Version „${name}“ anlegen → ${response.status()}`).toBe(true);
      return (await response.json()).version.id;
    };
    const ofMain = await versionIn(project.id, 'Stufe Haupt');
    const ofSub = await versionIn(sub.id, 'Stufe Halle');
    await updateIssue(request, project.ids.Betrieb, { fixed_version_id: ofMain });
    await updateIssue(request, sub.ids.Rampe, { fixed_version_id: ofSub });

    await open(page);
    await groupBy(page).selectOption('fixed_version_id');
    await expect(countOf(page, 'Stufe Haupt')).toHaveText('1');
    await expect(countOf(page, 'Stufe Halle')).toHaveText('1');
    await expect(linkTo(page, 'Betrieb')).toHaveAttribute('data-from', `g:fixed_version_id:${ofMain}`);
    const linkOfSub = (subject) => page.locator(`path.wbs-link[data-to="i${sub.ids[subject]}"]`);
    await expect(linkOfSub('Rampe')).toHaveAttribute('data-from', `g:fixed_version_id:${ofSub}`);
    await expect(linkOfSub('Regal')).toHaveAttribute('data-from', 'g:fixed_version_id:none');

    // Ticket des Unterprojekts auf die Version des Hauptprojekts – und umgekehrt.
    await expectRefused(page, 'Regal', 'Stufe Haupt', 1);
    await expect(linkOfSub('Regal')).toHaveAttribute('data-from', 'g:fixed_version_id:none');
    await expectRefused(page, 'Lager', 'Stufe Halle', 1);
    await expect(linkTo(page, 'Lager')).toHaveAttribute('data-from', 'g:fixed_version_id:none');

    // Gegenprobe: Im eigenen Projekt nimmt jede Gruppe ihr Ticket an.
    await dragOnto(page, node(page, 'Lager'), group(page, 'Stufe Haupt'));
    await expect(tip(page)).toHaveText('Setzt Zielversion auf „Stufe Haupt“');
    await page.mouse.up();
    await expect(countOf(page, 'Stufe Haupt')).toHaveText('2');
    await dragOnto(page, node(page, 'Regal'), group(page, 'Stufe Halle'));
    await expect(tip(page)).toHaveText('Setzt Zielversion auf „Stufe Halle“');
    await page.mouse.up();
    await expect(countOf(page, 'Stufe Halle')).toHaveText('2');
    await expect(button(page, 'save')).toHaveText('Speichern (2)');

    await button(page, 'save').click();
    await expect(notice(page)).toContainText('2 Änderungen gespeichert.');
    const versionOf = async (projectId, subject) => (await issuesOf(request, projectId)).find((issue) => issue.subject === subject).fixed_version?.id;
    expect(await versionOf(project.id, 'Lager')).toBe(ofMain);
    expect(await versionOf(sub.id, 'Regal')).toBe(ofSub);
  } finally {
    await deleteProject(request, sub.id);
  }
});
