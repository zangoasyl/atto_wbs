// Anordnen per Ziehen: frei ablegen, einreihen, Seite wechseln, zurücksetzen.
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject } from './helpers.js';

let errors;
let project;
let sub;

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Entwurf', children: [{ subject: 'Skizze' }] }, { subject: 'Abnahme' }, { subject: 'Freigabe' }] },
  { subject: 'Betrieb' },
  { subject: 'Einkauf' },
];

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  project = await createProject(request, { name: 'Haupt', issues: TREE });
  sub = await createProject(request, { name: 'Lager', parent: project.id, issues: [{ subject: 'Regal' }] });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, sub.id);
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const open = async (page, user = 'alice') => {
  await login(page, user);
  await openMap(page, project.identifier);
};
const key = (subject) => `i${project.ids[subject] ?? sub.ids[subject]}`;
const parentOf = (page, subject) => page.locator(`path.wbs-link[data-to="${key(subject)}"]`);
const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const notice = (page) => page.locator('.wbs-app .wbs-notice');
const tip = (page) => page.locator('.wbs-drag-tip');
const card = (page, subject) => node(page, subject).locator('rect.wbs-card').first().boundingBox();
const middle = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const stageBox = (page) => page.locator('svg.wbs-svg').boundingBox();

// Zieht einen Knoten an seiner Mitte zu einem Punkt des Bildschirms.
async function dragTo(page, subject, point, { drop = true } = {}) {
  const from = middle(await card(page, subject));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(point.x, point.y, { steps: 8 });
  if (drop) await page.mouse.up();
}

// Ein freier Fleck: unten rechts in der Fläche, mit Abstand zum Rand.
async function emptySpot(page, { dx = 160, dy = 90 } = {}) {
  const stage = await stageBox(page);
  return { x: stage.x + stage.width - dx, y: stage.y + stage.height - dy };
}

test('Ins Leere ziehen legt den Knoten dort ab; sein Ast wandert mit, die Geschwister rücken zusammen', async ({ page }) => {
  await open(page);
  const before = { abnahme: middle(await card(page, 'Abnahme')), freigabe: middle(await card(page, 'Freigabe')) };
  const spot = await emptySpot(page);
  await dragTo(page, 'Entwurf', spot, { drop: false });
  await expect(tip(page)).toHaveText('Frei ablegen');
  await expect(page.locator('.wbs-insert')).toHaveCount(0);
  await page.mouse.up();

  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  const entwurf = await card(page, 'Entwurf');
  expect(Math.abs(middle(entwurf).x - spot.x)).toBeLessThanOrEqual(3);
  expect(Math.abs(middle(entwurf).y - spot.y)).toBeLessThanOrEqual(3);
  await expect(node(page, 'Entwurf').locator('.wbs-free-mark title')).toHaveText('Frei platziert', { useInnerText: false });

  // die Hierarchie bleibt, das Ticket selbst ist nicht geändert
  await expect(parentOf(page, 'Entwurf')).toHaveAttribute('data-from', key('Konzept'));
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);

  // der Ast darunter hängt weiter rechts daneben
  const skizze = await card(page, 'Skizze');
  expect(skizze.x).toBeGreaterThan(entwurf.x + entwurf.width);
  expect(Math.abs(middle(skizze).y - middle(entwurf).y)).toBeLessThanOrEqual(2);

  // die Geschwister schließen die Lücke: Abnahme und Freigabe stehen jetzt mittig um Konzept
  const konzept = middle(await card(page, 'Konzept'));
  const abnahme = middle(await card(page, 'Abnahme'));
  const freigabe = middle(await card(page, 'Freigabe'));
  expect(Math.abs((abnahme.y + freigabe.y) / 2 - konzept.y)).toBeLessThanOrEqual(2);
  expect(freigabe.y - abnahme.y).toBeCloseTo(before.freigabe.y - before.abnahme.y, 0);
  await page.screenshot({ path: 'test-results/frei-platziert.png' });
});

test('Einfügemarke zwischen Geschwistern ändert die Reihenfolge', async ({ page }) => {
  await open(page);
  const entwurf = await card(page, 'Entwurf');
  await dragTo(page, 'Freigabe', { x: entwurf.x + entwurf.width / 2, y: entwurf.y + 2 }, { drop: false });
  await expect(page.locator('.wbs-insert')).toHaveCount(1);
  await expect(tip(page)).toHaveText('Hier einreihen');
  await expect(page.locator('.wbs-drop-ok, .wbs-drop-no')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.wbs-insert')).toHaveCount(0);

  const order = async () => {
    const tops = await Promise.all(['Entwurf', 'Abnahme', 'Freigabe'].map(async (subject) => [subject, (await card(page, subject)).y]));
    return tops.sort((a, b) => a[1] - b[1]).map(([subject]) => subject);
  };
  expect(await order()).toEqual(['Freigabe', 'Entwurf', 'Abnahme']);
  await expect(node(page, 'Freigabe')).not.toHaveClass(/wbs-free/);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);

  // ans Ende: unter die letzte Karte
  const abnahme = await card(page, 'Abnahme');
  await dragTo(page, 'Freigabe', { x: abnahme.x + abnahme.width / 2, y: abnahme.y + abnahme.height - 2 });
  expect(await order()).toEqual(['Entwurf', 'Abnahme', 'Freigabe']);
});

test('Einfügemarke bei einem anderen Elternknoten hängt um und reiht ein', async ({ page }) => {
  await open(page);
  const abnahme = await card(page, 'Abnahme');
  await dragTo(page, 'Betrieb', { x: abnahme.x + abnahme.width / 2, y: abnahme.y + 2 }, { drop: false });
  await expect(page.locator('.wbs-insert')).toHaveCount(1);
  await expect(tip(page)).toHaveText(`Wird Unteraufgabe von „#${project.ids.Konzept} Konzept“, hier eingereiht`);
  await page.mouse.up();

  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', key('Konzept'));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-changed/);
  const y = async (subject) => (await card(page, subject)).y;
  expect(await y('Entwurf')).toBeLessThan(await y('Betrieb'));
  expect(await y('Betrieb')).toBeLessThan(await y('Abnahme'));

  // ein Schritt: Strg+Z nimmt Umhängen und Einreihen zusammen zurück
  await page.keyboard.press('Control+z');
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Mit Alt wird immer frei abgelegt, auch über einem Ticket', async ({ page }) => {
  await open(page);
  const target = middle(await card(page, 'Abnahme'));
  await page.keyboard.down('Alt');
  await dragTo(page, 'Betrieb', target, { drop: false });
  await expect(tip(page)).toHaveText('Frei ablegen');
  await expect(page.locator('.wbs-drop-ok, .wbs-drop-no, .wbs-insert')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('Alt');

  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await expect(parentOf(page, 'Betrieb')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);
});

test('Ein Hauptast, links der Mitte abgelegt, wächst nach links', async ({ page }) => {
  await open(page);
  const root = await page.locator('g.wbs-root rect.wbs-card').boundingBox();
  const konzept = await card(page, 'Konzept');
  expect(konzept.x).toBeGreaterThan(root.x + root.width); // steht anfangs rechts
  const others = ['Betrieb', 'Einkauf', 'Lager'];
  const sideOf = async (subject) => ((await card(page, subject)).x > root.x ? 'rechts' : 'links');
  const before = await Promise.all(others.map(sideOf));
  const stage = await stageBox(page);
  await dragTo(page, 'Konzept', { x: stage.x + 260, y: stage.y + stage.height - 90 });

  await expect(node(page, 'Konzept')).toHaveClass(/wbs-free/);
  const moved = await card(page, 'Konzept');
  expect(moved.x + moved.width).toBeLessThan(root.x);
  const entwurf = await card(page, 'Entwurf');
  expect(entwurf.x + entwurf.width).toBeLessThan(moved.x); // die Unteraufgaben stehen links davon
  // die übrigen Hauptäste bleiben auf ihrer Seite, obwohl die Karte jetzt einseitig ist
  expect(await Promise.all(others.map(sideOf))).toEqual(before);
  await page.screenshot({ path: 'test-results/hauptast-links.png' });
});

test('„Position zurücksetzen“ reiht einen frei abgelegten Knoten wieder ein', async ({ page }) => {
  await open(page);
  await node(page, 'Entwurf').click();
  await expect(button(page, 'reset-position')).toBeDisabled();
  await expect(button(page, 'reset-position')).toHaveAttribute('title', 'Der Knoten ist nicht frei platziert.');

  const home = await card(page, 'Entwurf');
  await dragTo(page, 'Entwurf', await emptySpot(page));
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-free/);
  await expect(node(page, 'Entwurf')).toHaveClass(/wbs-selected/);
  await button(page, 'reset-position').click();
  await expect(node(page, 'Entwurf')).not.toHaveClass(/wbs-free/);
  const back = await card(page, 'Entwurf');
  expect(Math.abs(back.x - home.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(back.y - home.y)).toBeLessThanOrEqual(1);
});

test('„Neu anordnen“ fragt nach und setzt die ganze Karte zurück', async ({ page }) => {
  await open(page);
  await expect(button(page, 'reset-layout')).toBeDisabled();
  await dragTo(page, 'Entwurf', await emptySpot(page));
  await dragTo(page, 'Betrieb', await emptySpot(page, { dx: 420, dy: 60 }));
  await expect(page.locator('g.wbs-free')).toHaveCount(2);

  await button(page, 'reset-layout').click();
  const dialog = page.locator('dialog.wbs-dialog');
  await expect(dialog).toContainText('Alle Knoten kehren an ihren selbsttätig berechneten Platz zurück');
  await expect(dialog).toContainText('Nach dem Speichern gilt das für alle');
  await dialog.locator('button[name="cancel"]').click();
  await expect(page.locator('g.wbs-free')).toHaveCount(2);

  await button(page, 'reset-layout').click();
  await dialog.locator('button[name="confirm"]').click();
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(page.locator('g.wbs-free')).toHaveCount(2);
});

test('Strg+Z nimmt das freie Ablegen zurück', async ({ page }) => {
  await open(page);
  const home = await card(page, 'Betrieb');
  await dragTo(page, 'Betrieb', await emptySpot(page));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await page.keyboard.press('Control+z');
  await expect(node(page, 'Betrieb')).not.toHaveClass(/wbs-free/);
  expect((await card(page, 'Betrieb')).y).toBeCloseTo(home.y, 0);
});

test('Projektknoten lassen sich frei ablegen, aber nicht umhängen', async ({ page }) => {
  await open(page);
  await dragTo(page, 'Lager', middle(await card(page, 'Betrieb')), { drop: false });
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-drop-no/);
  await expect(tip(page)).toHaveText('Projekte lassen sich anordnen, aber nicht umhängen.');
  await page.mouse.up();
  await expect(parentOf(page, 'Regal')).toHaveAttribute('data-from', `p${sub.id}`);
  await expect(page.locator('g.wbs-free')).toHaveCount(0);

  await dragTo(page, 'Lager', await emptySpot(page));
  await expect(node(page, 'Lager')).toHaveClass(/wbs-free/);
  const lager = await card(page, 'Lager');
  const regal = await card(page, 'Regal');
  expect(Math.abs(middle(regal).y - middle(lager).y)).toBeLessThanOrEqual(2); // sein Ast wandert mit
});

test('Wer die Anordnung speichern darf, hat nach dem Anordnen etwas zu speichern', async ({ page }) => {
  await open(page);
  await expect(button(page, 'save')).toBeDisabled();
  await dragTo(page, 'Entwurf', await emptySpot(page));
  await expect(button(page, 'save')).toBeEnabled();
  await expect(button(page, 'save')).toHaveText('Speichern (1)');
  await expect(notice(page)).not.toContainText('nicht speichern');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-pending .wbs-change-line')).toHaveText(['Anordnung: 1 Knoten geändert']);
});

test('Ohne das Recht gilt die Anordnung nur für die Sitzung; die Karte sagt das', async ({ page }) => {
  await open(page, 'carol');
  await dragTo(page, 'Betrieb', await emptySpot(page));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await expect(notice(page)).toContainText('Du darfst die Anordnung nicht speichern. Was du verschiebst oder gestaltest, gilt nur bis zum Neuladen.');
  await expect(button(page, 'save')).toBeDisabled();
  await expect(button(page, 'save')).toHaveText('Speichern');

  // Umhängen bleibt ihr verwehrt, mit Grund
  await dragTo(page, 'Einkauf', middle(await card(page, 'Abnahme')), { drop: false });
  await expect(node(page, 'Abnahme')).toHaveClass(/wbs-drop-no/);
  await page.mouse.up();
  await expect(page.locator('g.wbs-changed')).toHaveCount(0);

  // kein „ungespeichert“ beim Verlassen, und nach dem Neuladen ist es weg
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    dialog.accept();
  });
  await page.reload();
  await expect(node(page, 'Betrieb')).toHaveCount(1);
  expect(dialogs).toEqual([]);
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await expect(page.locator('.wbs-notice-item', { hasText: 'Wiederherstellen?' })).toHaveCount(0);
});

test('Wer nur lesen darf, kann für sich anordnen', async ({ page }) => {
  await open(page, 'dave');
  await dragTo(page, 'Betrieb', await emptySpot(page));
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await expect(notice(page)).toContainText('Du darfst die Anordnung nicht speichern.');
  await expect(button(page, 'reset-layout')).toBeEnabled();
});

test('Weit draußen abgelegt: „Einpassen“ zeigt wieder alles', async ({ page }) => {
  await open(page);
  const stage = await stageBox(page);
  // am Rand halten: der Ausschnitt wandert, der Knoten landet weit weg
  await dragTo(page, 'Betrieb', { x: stage.x + stage.width - 6, y: stage.y + stage.height - 6 }, { drop: false });
  await page.waitForTimeout(1200);
  await page.mouse.up();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);

  await button(page, 'fit').click();
  for (const subject of ['Haupt', 'Konzept', 'Skizze', 'Betrieb', 'Einkauf', 'Regal']) {
    const box = await card(page, subject);
    expect(box.x, subject).toBeGreaterThanOrEqual(stage.x);
    expect(box.y, subject).toBeGreaterThanOrEqual(stage.y);
    expect(box.x + box.width, subject).toBeLessThanOrEqual(stage.x + stage.width);
    expect(box.y + box.height, subject).toBeLessThanOrEqual(stage.y + stage.height);
  }
});

test('Ein kleiner Ruck verstellt nichts', async ({ page }) => {
  await open(page);
  const from = middle(await card(page, 'Betrieb'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y + 5, { steps: 3 });
  await expect(page.locator('.wbs-ghost')).toHaveCount(1);
  await expect(tip(page)).toBeHidden();
  await page.mouse.up();
  await expect(page.locator('g.wbs-free')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled();
});

// --- Befunde der Prüfung von Etappe 3 ---

const inStage = async (page, subject) => {
  const stage = await stageBox(page);
  const box = await card(page, subject);
  return box.x >= stage.x && box.y >= stage.y && box.x + box.width <= stage.x + stage.width && box.y + box.height <= stage.y + stage.height;
};

test('Weit herausgezoomt lange am Rand gehalten: Der Knoten landet höchstens an der Grenze, und „Einpassen“ zeigt alles', async ({ page }) => {
  test.slow();
  await open(page);
  const stage = await stageBox(page);
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  // Bis 5 %: weit draußen, aber der Knoten ist noch groß genug zum Greifen. (Die kleinste Stufe, 2 %,
  // ist zum Überblicken da – dort ist eine Karte nur noch einen Strich breit.)
  for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, 400);
  await expect(page.locator('.wbs-zoom-value')).toHaveText('5 %');
  // am Rand halten: Bei kleinem Zoom wandert der Ausschnitt sehr schnell über die Karte
  await dragTo(page, 'Betrieb', { x: stage.x + stage.width - 6, y: stage.y + stage.height - 6 }, { drop: false });
  await page.waitForTimeout(4000);
  await page.mouse.up();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await expect(notice(page)).toContainText('Weiter weg lässt sich ein Knoten nicht ablegen');

  await button(page, 'save').click();
  await expect(notice(page)).toContainText('Anordnung gespeichert.');
  await page.reload();
  await expect(node(page, 'Betrieb')).toHaveClass(/wbs-free/);
  await button(page, 'fit').click();
  for (const subject of ['Haupt', 'Konzept', 'Skizze', 'Betrieb', 'Einkauf', 'Regal']) {
    expect(await inStage(page, subject), `${subject} im Bild`).toBe(true);
  }
});

test('Ist die Karte größer, als sich einpassen lässt, bleibt die Wurzel im Bild', async ({ page }) => {
  await open(page);
  // Eine Kette frei platzierter Knoten, jeder an der Grenze: zusammen größer als jede Fläche.
  const far = (parent, pos, side = null) => ({ parent, pos, side });
  const nodes = {
    [key('Konzept')]: far(`p${project.id}`, [5000, 5000], 'R'),
    [key('Entwurf')]: far(key('Konzept'), [5000, 5000]),
    [key('Skizze')]: far(key('Entwurf'), [5000, 5000]),
    [key('Betrieb')]: far(`p${project.id}`, [5000, -5000], 'L'),
  };
  const status = await page.evaluate(async ({ identifier, nodes: places }) => {
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
    const token = await (await fetch(`/projects/${identifier}/atto_wbs/token`, { headers })).json();
    const response = await fetch(`/projects/${identifier}/atto_wbs/apply`, {
      method: 'POST', headers: { ...headers, 'X-CSRF-Token': token.token }, body: JSON.stringify({ save: window.crypto.randomUUID(), changes: [], layout: { nodes: places } }),
    });
    return (await response.json()).layout;
  }, { identifier: project.identifier, nodes });
  expect(status).toEqual({ status: 'saved', saved: 4, rejected: {} });

  await page.reload();
  await expect(node(page, 'Skizze')).toHaveClass(/wbs-free/);
  await button(page, 'fit').click();
  expect(await inStage(page, 'Haupt'), 'Wurzel im Bild').toBe(true);
});

test('Über dem eigenen Ast losgelassen wird der Knoten frei abgelegt, nicht abgewiesen', async ({ page }) => {
  await open(page);
  const entwurf = await card(page, 'Entwurf');
  // „Konzept“ ein Stück in Wuchsrichtung schieben: Der Zeiger landet über der eigenen Unteraufgabe.
  await dragTo(page, 'Konzept', middle(entwurf), { drop: false });
  await expect(tip(page)).toHaveText('Frei ablegen');
  await expect(tip(page)).not.toHaveClass(/wbs-drag-tip-no/);
  await page.mouse.up();
  await expect(node(page, 'Konzept')).toHaveClass(/wbs-free/);
  await expect(parentOf(page, 'Konzept')).toHaveAttribute('data-from', `p${project.id}`);
  await expect(parentOf(page, 'Entwurf')).toHaveAttribute('data-from', key('Konzept'));
});

// --- Nacharbeit (zurückgestellte Punkte) ---

test('Ein Hauptast, an seine eigene Stelle zurückgelegt, ändert nichts an der Anordnung', async ({ page }) => {
  await open(page);
  const root = middle(await card(page, 'Haupt'));
  const mains = [];
  for (const subject of ['Konzept', 'Betrieb', 'Einkauf', 'Lager']) {
    const box = await card(page, subject);
    mains.push({ subject, box, right: middle(box).x > root.x });
  }
  // Zwei Hauptäste derselben Seite, die übereinander stehen – die mit dem kleinsten Abstand sind Nachbarn.
  const pairs = mains.flatMap((above) => mains
    .filter((below) => below.right === above.right && below.box.y > above.box.y).map((below) => [above, below]));
  expect(pairs.length).toBeGreaterThan(0);
  const [upper, lower] = pairs.sort((a, b) => (a[1].box.y - a[0].box.y) - (b[1].box.y - b[0].box.y))[0];

  // Den oberen vor den unteren einreihen: Da steht er schon.
  await dragTo(page, upper.subject, { x: lower.box.x + lower.box.width / 2, y: lower.box.y + 2 }, { drop: false });
  await expect(page.locator('.wbs-insert')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('.wbs-insert')).toHaveCount(0);
  await expect(button(page, 'save')).toBeDisabled(); // nichts zu speichern: Die Seiten der Hauptäste stehen nicht fest
  await expect(button(page, 'undo')).toBeDisabled();
});
