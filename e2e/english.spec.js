// Englische Oberfläche: Eine Person mit der Sprache Englisch sieht nirgends deutsche Texte,
// „translation missing“ oder einen nackten Schlüssel.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { login, openMap, watchErrors, node, createProject, deleteProject, updateIssue, ROOT, PASSWORD } from './helpers.js';

// Die Version des Plugins, wie sie im Quelltext steht – der Test soll nicht bei jeder neuen Version brechen.
const VERSION = fs.readFileSync(new URL('../lib/atto_wbs.rb', import.meta.url), 'utf8').match(/VERSION = '([^']+)'/)[1];

const API_HEADERS = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
const TREE = [
  { subject: 'Concept', children: [{ subject: 'Draft' }, { subject: 'Approval' }] },
  { subject: 'Operations' },
  { subject: 'Purchasing', closed: true },
];

// Deutsche Wörter, die in englischen Texten nicht vorkommen. Die Stammdaten des Testsystems sind
// deutsch (Status „Neu“, Tracker „Fehler“ …); deren Wörter stehen deshalb nicht in der Liste.
const GERMAN = [
  'und', 'oder', 'nicht', 'der', 'das', 'ein', 'eine', 'einen', 'für', 'mit', 'von', 'zu', 'auf', 'ist', 'sind', 'wird', 'werden',
  'wurde', 'kein', 'keine', 'alle', 'alles', 'noch', 'nur', 'auch', 'hier', 'bitte', 'bei', 'nach', 'über', 'unter', 'aus', 'dem', 'den',
  'Speichern', 'gespeichert', 'Änderung', 'Änderungen', 'Abbrechen', 'Schließen', 'Hilfe', 'Suche', 'Suchen', 'Karte', 'Ticket', 'Tickets',
  'Rahmen', 'Anordnung', 'Ansicht', 'Zuständig', 'Betreff', 'Beschreibung', 'Stunden', 'Tage', 'überfällig', 'Rückgängig', 'Wiederholen',
  'Löschen', 'Umbenennen', 'Einpassen', 'Übersicht', 'Farbe', 'Dichte', 'Legende', 'Hinweis', 'Fortschritt', 'Beginn', 'Abgabe', 'Projekt',
  'Unteraufgabe', 'Kommentar', 'Verlauf', 'Fenster', 'Tastatur', 'Strg', 'Entf', 'Umschalt', 'Leertaste', 'Pfeiltasten', 'Datei', 'Drucken',
  'Vollbild', 'Weiter', 'Zurück', 'Ebene', 'Ast', 'Knoten', 'Größe', 'Breite', 'Datum', 'Titel', 'geschätzt', 'gebucht', 'geändert',
  'deinen', 'dein', 'Wert', 'fremd', 'behalten', 'durchsetzen', 'Einstellungen', 'Ladegrenze', 'Warnhinweise', 'unverändert',
];
const GERMAN_WORD = new RegExp(`(?<![\\p{L}\\p{N}_])(${GERMAN.join('|')})(?![\\p{L}\\p{N}_])`, 'iu');
// Ein Schlüssel statt eines Texts: t() gibt bei einer Lücke den Schlüssel zurück.
const BARE_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

let errors;
let project;

async function ensureEnglishAdmin(request) {
  const found = await (await request.get(`${ROOT}/users.json?name=erin`, { headers: API_HEADERS })).json();
  const existing = found.users.find((user) => user.login === 'erin');
  if (existing) return existing.id;
  const response = await request.post(`${ROOT}/users.json`, {
    headers: API_HEADERS,
    data: { user: { login: 'erin', firstname: 'Erin', lastname: 'English', mail: 'erin@example.net', password: PASSWORD, language: 'en', admin: true } },
  });
  expect(response.ok(), `Person anlegen → ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()).user.id;
}

test.beforeEach(async ({ page, request }) => {
  errors = watchErrors(page);
  await ensureEnglishAdmin(request);
  project = await createProject(request, { name: 'English', issues: TREE });
});

test.afterEach(async ({ request }) => {
  await deleteProject(request, project.id);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// Alle Texte, die jemand lesen oder vorgelesen bekommen kann: Textknoten und beschreibende
// Attribute im Inhaltsbereich, in Dialogen und Menüs.
const texts = (page) => page.evaluate(() => {
  const found = [];
  const roots = [...document.querySelectorAll('#content, dialog, .wbs-menu')].filter((root, index, all) => !all.some((other) => other !== root && other.contains(root)));
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let item = walker.nextNode(); item; item = walker.nextNode()) {
      // Namen gespeicherter Abfragen sind Daten des Testsystems, keine Texte der Oberfläche.
      if (item.parentElement.closest('script, style, select[name="filter-query"]')) continue;
      const text = item.nodeValue.trim();
      if (text) found.push(text);
    }
    for (const element of root.querySelectorAll('[title], [aria-label], [placeholder], [alt], input[type="submit"], input[type="button"]')) {
      for (const name of ['title', 'aria-label', 'placeholder', 'alt']) {
        const value = element.getAttribute(name)?.trim();
        if (value) found.push(value);
      }
      if (element.matches('input[type="submit"], input[type="button"]') && element.value) found.push(element.value);
    }
  }
  return found;
});

async function expectEnglish(page, where) {
  const all = await texts(page);
  expect(all.length, `${where}: Texte gefunden`).toBeGreaterThan(3);
  expect(all.filter((text) => GERMAN_WORD.test(text)), `${where}: deutsche Texte`).toEqual([]);
  expect(all.filter((text) => BARE_KEY.test(text)), `${where}: Schlüssel statt Text`).toEqual([]);
  expect(all.filter((text) => /translation[ _]missing/i.test(text)), `${where}: fehlende Übersetzung`).toEqual([]);
  await expect(page.locator('.translation_missing')).toHaveCount(0);
}

const button = (page, name) => page.locator(`.wbs-toolbar button[name="${name}"]`);
const menu = (page) => page.locator('.wbs-menu:not(.wbs-submenu)');

test('Englisch: Karte, Werkzeugleiste, Legende, Kontextmenüs, Hilfe, Filter, Export und Präsentation', async ({ page }) => {
  await login(page, 'erin');
  await openMap(page, project.identifier);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(button(page, 'save')).toHaveText('Save');
  await page.locator('.wbs-toolbar input[name="show-closed"]').check();
  await page.locator('.wbs-toolbar select[name="color-by"]').selectOption('status_id');
  await expectEnglish(page, 'Karte');

  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('assigned_to_id');
  await expectEnglish(page, 'Ansicht nach Person');
  await page.locator('.wbs-toolbar select[name="group-by"]').selectOption('');

  await node(page, 'Concept').click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  await expectEnglish(page, 'Kontextmenü Ticket');
  await menu(page).locator('[data-name="frame"]').click();
  await expectEnglish(page, 'Untermenü Rahmen');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await node(page, 'English').click({ button: 'right' });
  await expectEnglish(page, 'Kontextmenü Projekt');
  await page.keyboard.press('Escape');

  await button(page, 'help').click();
  await expect(page.locator('dialog.wbs-help')).toBeVisible();
  await expect(page.locator('dialog.wbs-help')).toContainText('Ctrl');
  await expectEnglish(page, 'Hilfe');
  await page.keyboard.press('Escape');

  await button(page, 'filter').click();
  await expect(page.locator('.wbs-toolbar div.wbs-filter')).toBeVisible();
  await expectEnglish(page, 'Filter');
  await button(page, 'filter').click();

  await button(page, 'export').click();
  await expect(page.locator('dialog.wbs-export')).toBeVisible();
  await expectEnglish(page, 'Export');
  await page.keyboard.press('Escape');

  await button(page, 'present').click();
  await expect(page.locator('dialog.wbs-present-dialog')).toBeVisible();
  await expectEnglish(page, 'Präsentation');
  await page.keyboard.press('Escape');

  await button(page, 'minimap').click();
  await expectEnglish(page, 'Übersichtsfenster');
});

test('Englisch: Ein gescheiterter Export nennt sich auf Englisch – Format, Uhrzeit in englischer Schreibweise, Bereich', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => { throw new Error('printing is blocked'); };
  });
  await login(page, 'erin');
  await openMap(page, project.identifier);
  await button(page, 'export').click();
  const box = page.locator('dialog.wbs-export');
  await box.locator('input[name="format"][value="pdf"]').check();
  await box.locator('button[name="confirm"]').click();
  // Zwischen Uhrzeit und „PM“ setzt der Browser ein schmales oder ein gewöhnliches Leerzeichen.
  await expect(page.locator('.wbs-app .wbs-notice .wbs-notice-item > span'))
    .toHaveText(/^PDF from \d{1,2}:\d{2}:\d{2}\s[AP]M \(Whole map\) – The export did not succeed\.$/);
  await expectEnglish(page, 'Hinweis nach gescheitertem Export');
});

test('Englisch: Seitenleiste, Änderungsliste, Meldungen und ein Konflikt', async ({ page, request }) => {
  await login(page, 'erin');
  await openMap(page, project.identifier);

  await node(page, 'Operations').click();
  await expect(page.locator('aside.wbs-sidebar [name="status_id"]')).toBeVisible();
  await expectEnglish(page, 'Seitenleiste');

  // Mehrfachauswahl
  await node(page, 'Draft').click({ modifiers: ['Control'] });
  await expectEnglish(page, 'Seitenleiste bei Mehrfachauswahl');
  await page.keyboard.press('Escape');

  // Änderungen sammeln: neu, umbenannt, umgehängt, ausgeschnitten
  await node(page, 'Operations').click();
  await page.keyboard.press('F2');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Mine');
  await page.keyboard.press('Enter');
  await node(page, 'Concept').click();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Brand new');
  await page.keyboard.press('Enter');
  await node(page, 'Approval').click();
  await page.keyboard.press('Control+x');
  await expect(page.locator('.wbs-app .wbs-notice')).toBeVisible();
  await expectEnglish(page, 'Ausgeschnitten');
  await node(page, 'Mine').click();
  await page.keyboard.press('Control+v');
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-app .wbs-pending')).toBeVisible();
  await expectEnglish(page, 'Änderungsliste');

  await updateIssue(request, project.ids.Operations, { subject: 'Theirs' }, 'bob');
  await button(page, 'save').click();
  await expect(page.locator('.wbs-app .wbs-pending .wbs-change-held')).toHaveCount(1);
  await expect(page.locator('.wbs-app .wbs-notice')).toContainText('not saved');
  await expectEnglish(page, 'Konflikt');

  // Löschen
  await button(page, 'changes').click();
  await expect(page.locator('.wbs-app .wbs-pending')).toBeHidden();
  await node(page, 'Draft').click();
  await page.keyboard.press('Delete');
  await expectEnglish(page, 'nach dem Löschen');
});

test('Englisch: Der Verlauf in der Seitenleiste nennt Datum und Uhrzeit in englischer Schreibweise', async ({ page, request }) => {
  await updateIssue(request, project.ids.Operations, { notes: 'A note' }, 'bob');
  await login(page, 'erin');
  await openMap(page, project.identifier);
  await node(page, 'Operations').click();
  // Der Browser des Tests steht auf Deutsch: Es zählt die Sprache der Seite. „Dec 22, 2026, 2:03 PM“
  await expect(page.locator('aside.wbs-sidebar .wbs-journal time').first()).toHaveText(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M$/);
});

test('Englisch: Einstellungen des Plugins, Rechte und Modulname', async ({ page }) => {
  await login(page, 'erin');
  await page.goto(`${ROOT}/settings/plugin/atto_wbs`);
  await expect(page.locator('#settings_max_issues')).toBeVisible();
  await expectEnglish(page, 'Einstellungen');
  await expect(page.locator('#content')).toContainText('Load limit');

  await page.goto(`${ROOT}/roles/permissions`);
  await expect(page.locator('#content')).toContainText('View attoWBS');
  await expect(page.locator('#content')).toContainText('Save arrangement');

  await page.goto(`${ROOT}/projects/${project.identifier}/settings`);
  await expect(page.locator('#content')).toContainText('attoWBS');

  // Redmines Plugin-Liste: Auch die Beschreibung folgt der Sprache.
  await page.goto(`${ROOT}/admin/plugins`);
  const row = page.locator('#plugin-atto_wbs');
  await expect(row).toContainText('Mind map of the issue hierarchy');
  await expect(row).toContainText(VERSION);
  expect(GERMAN_WORD.test(await row.innerText()), `Plugin-Liste: ${await row.innerText()}`).toBe(false);
  expect(/Mindmap der|Autoren/.test(await row.innerText())).toBe(false);
});
