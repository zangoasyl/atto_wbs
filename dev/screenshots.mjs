#!/usr/bin/env node
// Bildschirmfotos für docs/bedienung.md und docs/user-guide.md. Legt im Entwicklungssystem ein kleines
// Beispielprojekt an, nimmt die Bilder nach docs/bilder/ (englisch: docs/images/) auf und löscht das Projekt wieder.
//   node dev/screenshots.mjs        (Redmine läuft: dev/up, dev/seed)
//   node dev/screenshots.mjs en     englische Fassung; braucht die Person „erin“ (legt e2e/english.spec.js an)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, request as newRequest } from '@playwright/test';
import { createProject, deleteProject, updateIssue, logTime, PASSWORD, ROOT } from '../e2e/helpers.js';

const BASE = process.env.ATTO_WBS_URL || 'http://127.0.0.1:3777';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', process.argv[2] === 'en' ? 'images' : 'bilder');
const EN = process.argv[2] === 'en';
const API = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };

// Die englische Fassung: Betreffe des Beispiels und die Namen, die Redmine mit deutschen Vorgaben angelegt hat.
const SUBJECTS = {
  'Website-Relaunch': 'Website relaunch', Konzept: 'Concept', 'Zielgruppen festlegen': 'Define target groups',
  'Seitenstruktur entwerfen': 'Draft page structure', 'Inhalte sichten': 'Review content', Gestaltung: 'Design',
  'Farben und Schrift': 'Colours and fonts', 'Startseite gestalten': 'Design home page', 'Vorlagen für Unterseiten': 'Subpage templates',
  Umsetzung: 'Implementation', 'Vorlagen bauen': 'Build templates', 'Suche einbauen': 'Add search', Formulare: 'Forms',
  Kontaktformular: 'Contact form', 'Newsletter-Anmeldung': 'Newsletter sign-up', Inhalte: 'Content',
  'Texte überarbeiten': 'Revise texts', 'Bilder auswählen': 'Select images', 'Abnahme und Start': 'Approval and launch',
  'Test auf Geräten': 'Test on devices', 'Abnahme mit dem Fachbereich': 'Approval by the department', Umschalten: 'Go live',
  'Rechtstexte prüfen': 'Check legal texts',
};
const NAMES = {
  Neu: 'New', 'In Bearbeitung': 'In Progress', Gelöst: 'Resolved', Erledigt: 'Closed', Abgewiesen: 'Rejected',
  Fehler: 'Bug', Unterstützung: 'Support', Auftrag: 'Order', Niedrig: 'Low', Hoch: 'High', Dringend: 'Urgent', Sofort: 'Immediate',
  Kunde: 'Customer', Kostenstelle: 'Cost centre',
};
const t = (text) => (EN ? SUBJECTS[text] ?? text : text);
const translated = (nodes) => nodes.map((node) => ({ subject: t(node.subject), ...(node.children && { children: translated(node.children) }) }));

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

// Betreff → Felder. s: Status (Name), wer: Anmeldename, h: geschätzte Stunden, bis: Tage ab heute, pct: Fortschritt
const FIELDS = {
  'Zielgruppen festlegen': { s: 'Gelöst', wer: 'alice', h: 6, pct: 100 },
  'Seitenstruktur entwerfen': { s: 'In Bearbeitung', wer: 'bob', h: 12, bis: 5, pct: 60 },
  'Inhalte sichten': { s: 'Neu', wer: 'carol', h: 8, bis: 9 },
  'Farben und Schrift': { s: 'Gelöst', wer: 'carol', h: 10, pct: 100 },
  'Startseite gestalten': { s: 'In Bearbeitung', wer: 'carol', h: 16, bis: -3, pct: 40 },
  'Vorlagen für Unterseiten': { s: 'Neu', wer: 'carol', h: 14, bis: 14 },
  'Vorlagen bauen': { s: 'In Bearbeitung', wer: 'bob', h: 24, bis: 12, pct: 20 },
  'Suche einbauen': { s: 'Neu', wer: 'bob', h: 10, bis: 20 },
  Kontaktformular: { s: 'Feedback', wer: 'bob', h: 6, bis: 8, pct: 80 },
  'Newsletter-Anmeldung': { s: 'Neu', h: 5 },
  'Texte überarbeiten': { s: 'In Bearbeitung', wer: 'alice', h: 20, bis: 15, pct: 30 },
  'Bilder auswählen': { s: 'Neu', wer: 'alice', bis: 18 },
  'Test auf Geräten': { s: 'Neu', wer: 'bob', h: 8, bis: 26 },
  'Abnahme mit dem Fachbereich': { s: 'Neu', wer: 'alice', h: 4, bis: 28 },
  Umschalten: { s: 'Neu', h: 3, bis: 30 },
};

const TREE = [
  { subject: 'Konzept', children: [{ subject: 'Zielgruppen festlegen' }, { subject: 'Seitenstruktur entwerfen' }, { subject: 'Inhalte sichten' }] },
  { subject: 'Gestaltung', children: [{ subject: 'Farben und Schrift' }, { subject: 'Startseite gestalten' }, { subject: 'Vorlagen für Unterseiten' }] },
  { subject: 'Umsetzung', children: [
    { subject: 'Vorlagen bauen' }, { subject: 'Suche einbauen' },
    { subject: 'Formulare', children: [{ subject: 'Kontaktformular' }, { subject: 'Newsletter-Anmeldung' }] },
  ] },
  { subject: 'Inhalte', children: [{ subject: 'Texte überarbeiten' }, { subject: 'Bilder auswählen' }] },
  { subject: 'Abnahme und Start', children: [{ subject: 'Test auf Geräten' }, { subject: 'Abnahme mit dem Fachbereich' }, { subject: 'Umschalten' }] },
];

const request = await newRequest.newContext({ baseURL: BASE });
const json = async (url) => (await request.get(`${ROOT}${url}`, { headers: API })).json();
const statuses = Object.fromEntries((await json('/issue_statuses.json')).issue_statuses.map((status) => [status.name, status.id]));
const users = Object.fromEntries((await json('/users.json?limit=100')).users.map((user) => [user.login, user.id]));
const trackers = (await json('/trackers.json')).trackers;
const tracker = (trackers.find((item) => item.name === 'Feature') ?? trackers[0]).id;

const project = await createProject(request, { name: t('Website-Relaunch'), issues: translated(TREE) });
// Der volle Browser (nicht die abgespeckte Fassung ohne Fenster) kennt Deutsch auch in den Datumsfeldern.
const browser = await chromium.launch({ channel: 'chromium', args: [`--lang=${EN ? 'en-GB' : 'de-DE'}`] });
try {
  for (const [subject, id] of Object.entries(project.ids)) {
    const source = Object.keys(FIELDS).find((name) => t(name) === subject);
    const fields = FIELDS[source] ?? {};
    await updateIssue(request, id, {
      tracker_id: tracker, status_id: fields.s ? statuses[fields.s] : undefined, assigned_to_id: fields.wer ? users[fields.wer] : undefined,
      estimated_hours: fields.h, due_date: fields.bis == null ? undefined : day(fields.bis), start_date: source ? day(-20) : undefined, done_ratio: fields.pct,
    });
  }
  await logTime(request, project.ids[t('Seitenstruktur entwerfen')], 7);
  await logTime(request, project.ids[t('Startseite gestalten')], 9);

  const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, locale: EN ? 'en-GB' : 'de-DE', deviceScaleFactor: 1.25 });
  const page = await context.newPage();
  if (EN) {
    await page.route('**/atto_wbs{,/**,?*}', async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      for (const [de, en] of Object.entries(NAMES)) {
        body = body.replaceAll(`"${de}"`, `"${en}"`).replaceAll(`&quot;${de}&quot;`, `&quot;${en}&quot;`);
      }
      await route.fulfill({ response, body });
    });
  }
  await page.goto(`${BASE}${ROOT}/login`);
  await page.fill('#username', EN ? 'erin' : 'alice');
  await page.fill('#password', PASSWORD);
  await page.click('#login-submit');
  await page.waitForSelector('a.logout', { state: 'attached' });
  await page.goto(`${BASE}${ROOT}/projects/${project.identifier}/atto_wbs`);
  await page.waitForSelector('g.wbs-node');

  const app = page.locator('.wbs-app');
  const tool = (name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
  const nodeOf = (subject) => page.locator('g.wbs-node').filter({ has: page.locator('text.wbs-subject', { hasText: new RegExp(`^${t(subject)}$`) }) });
  const middle = async (subject) => {
    const box = await nodeOf(subject).locator('rect.wbs-card').boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const settle = () => page.waitForTimeout(400);
  const shot = async (name) => {
    await settle();
    await app.screenshot({ path: path.join(OUT, name) });
    console.log(path.join(OUT, name));
  };

  // 1. Die Karte im Überblick: ein Ticket gewählt, rechts seine Details.
  await nodeOf('Seitenstruktur entwerfen').click();
  await page.waitForSelector('aside.wbs-sidebar .wbs-journal, aside.wbs-sidebar form', { timeout: 5000 }).catch(() => {});
  await tool('fit').click();
  await shot(EN ? 'map.png' : 'karte.png');

  // 2. Dieselben Tickets, nach Zuständigen geordnet und eingefärbt.
  await page.keyboard.press('Escape');
  await page.locator('.wbs-toolbar select[name="density"]').selectOption('detailed');
  await page.locator('.wbs-toolbar select[name="color-by"]').selectOption('assigned_to_id');
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('assigned_to_id');
  await tool('fit').click();
  await shot(EN ? 'view-by-assignee.png' : 'ansicht-nach-person.png');
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('');
  await page.locator('.wbs-toolbar select[name="color-by"]').selectOption('status_id');
  await page.locator('.wbs-toolbar select[name="density"]').selectOption('standard');
  await tool('fit').click();
  await settle();

  // 3. Änderungen sammeln: ein Ticket umhängen, eines anlegen – die Liste zeigt, was beim Speichern geschieht.
  const from = await middle('Suche einbauen');
  const to = await middle('Abnahme und Start');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  await nodeOf('Inhalte').click();
  await tool('add-child').click();
  await page.locator('input.wbs-editor').fill(t('Rechtstexte prüfen'));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await tool('details').click(); // ohne Seitenleiste: mehr Platz für Karte und Liste
  await page.locator('.wbs-legend .wbs-legend-toggle').click(); // Legende zugeklappt: Sie verdeckt nichts
  await tool('fit').click();
  await tool('changes').click();
  await page.waitForSelector('.wbs-app .wbs-pending:not([hidden])');
  // Die Liste liegt rechts über der Karte: die Karte ein Stück nach links schieben. Der Mauszeiger steht
  // danach im Leeren – sonst hinge ein Tooltip im Bild.
  const stage = await page.locator('.wbs-stage').boundingBox();
  await page.mouse.move(stage.x + 320, stage.y + stage.height - 30);
  await page.mouse.down();
  await page.mouse.move(stage.x + 215, stage.y + stage.height - 30, { steps: 6 });
  await page.mouse.up();
  await shot(EN ? 'changes.png' : 'aenderungen.png');
} finally {
  await browser.close();
  await deleteProject(request, project.id);
  await request.dispose();
}
