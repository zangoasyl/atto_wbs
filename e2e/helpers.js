// Gemeinsame Hilfen für die Browser-Tests.
import { expect } from '@playwright/test';

export const PASSWORD = 'attowbs-dev';
// Fester Schlüssel des Entwicklungssystems, gesetzt von dev/seed.rb.
const API_HEADERS = { 'X-Redmine-API-Key': `attowbsdevapikey${'0'.repeat(24)}` };
const ROLES = { alice: 'Manager', bob: 'Entwickler', carol: 'Reporter', dave: 'Leser' };
// Läuft Redmine unter einem Unterpfad (ATTO_WBS_URL=http://host/redmine), tragen ihn alle Adressen.
export const ROOT = new URL(process.env.ATTO_WBS_URL || 'http://127.0.0.1:3777').pathname.replace(/\/$/, '');

// Womit die Karte nach einer verlorenen Antwort nachsieht: die Nachfrage unter der Kennung und – bei einem älteren Server
// oder einem abgebrochenen Vorgang – der Stand. Auch der erste Abruf der Karte geht an diese Adresse.
export const LOOKUPS = /\/atto_wbs\/(data|settle)(\?|$)/;

export async function login(page, username = 'admin') {
  await page.goto(`${ROOT}/login`);
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.click('#login-submit');
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.locator('a.logout')).toHaveCount(1);
}

// Öffnet die Karte eines Projekts und wartet, bis sie gezeichnet ist.
export async function openMap(page, identifier) {
  await page.goto(`${ROOT}/projects/${identifier}/atto_wbs`);
  await expect(page.locator('g.wbs-node').first()).toBeVisible();
}

// Firefox meldet eine Schrift von Redmine, deren Laden ein Seitenwechsel abgebrochen hat (NS_BINDING_ABORTED,
// status=2152398850), als Fehler in der Konsole. Mit der Karte hat das nichts zu tun.
const NOISE = /downloadable font: download failed .*status=2152398850/;

// Sammelt Konsolenfehler und nicht abgefangene Ausnahmen der Seite.
export function watchErrors(page) {
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error' && !NOISE.test(message.text())) errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

export const nodeCount = (page) => page.locator('g.wbs-node').count();

// Der Knoten mit genau diesem Betreff (Ticket) oder Namen (Projekt).
export function node(page, title) {
  const exact = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  return page.locator('g.wbs-node').filter({ has: page.locator('text.wbs-subject, text.wbs-name', { hasText: exact }) });
}

async function api(request, method, path, data) {
  const response = await request[method](`${ROOT}${path}`, { headers: API_HEADERS, data });
  expect(response.ok(), `${method.toUpperCase()} ${path} → ${response.status()} ${await response.text()}`).toBe(true);
  return response.status() === 204 || method === 'delete' ? null : response.json().catch(() => null);
}

let lookups = null;
async function loadLookups(request) {
  if (!lookups) {
    const [users, roles, statuses, trackers] = await Promise.all([
      api(request, 'get', '/users.json?limit=100'), api(request, 'get', '/roles.json'),
      api(request, 'get', '/issue_statuses.json'), api(request, 'get', '/trackers.json'),
    ]);
    lookups = {
      users: Object.fromEntries(users.users.map((user) => [user.login, user.id])),
      roles: Object.fromEntries(roles.roles.map((role) => [role.name, role.id])),
      closedStatus: statuses.issue_statuses.find((status) => status.is_closed).id,
      trackers: trackers.trackers.map((tracker) => tracker.id),
    };
  }
  return lookups;
}

let counter = 0;

// Legt ein eigenes Projekt für einen Test an, mit alice (Manager), bob
// (Entwickler), carol (Reporter) und dave (Leser) als Mitgliedern.
//   issues: [{ subject, closed?, as?: Anmeldename der anlegenden Person, children?: [...] }]
//   parent: Kennung eines Oberprojekts
// Liefert { id, identifier, name, ids: { [Betreff]: Ticketnummer } }.
export async function createProject(request, { issues = [], name, parent } = {}) {
  const known = await loadLookups(request);
  counter += 1;
  const identifier = `t-${Date.now().toString(36)}-${counter}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const project = (await api(request, 'post', '/projects.json', {
    project: {
      name: name ?? `Test ${identifier}`, identifier, is_public: false, parent_id: parent,
      enabled_module_names: ['issue_tracking', 'time_tracking', 'atto_wbs'], tracker_ids: known.trackers,
    },
  })).project;
  for (const [member, role] of Object.entries(ROLES)) {
    await api(request, 'post', `/projects/${project.id}/memberships.json`, {
      membership: { user_id: known.users[member], role_ids: [known.roles[role]] },
    });
  }

  const ids = {};
  const add = async (items, parentId) => {
    for (const item of items) {
      const response = await request.post(`${ROOT}/issues.json`, {
        headers: item.as ? { ...API_HEADERS, 'X-Redmine-Switch-User': item.as } : API_HEADERS,
        data: { issue: { project_id: project.id, subject: item.subject, parent_issue_id: parentId, tracker_id: known.trackers[0] } },
      });
      expect(response.ok(), `Ticket „${item.subject}“ anlegen → ${response.status()} ${await response.text()}`).toBe(true);
      const { issue } = await response.json();
      ids[item.subject] = issue.id;
      await add(item.children ?? [], issue.id);
      // Erst nach den Unteraufgaben schließen: Redmine schließt kein Ticket mit offenen Unteraufgaben.
      if (item.closed) await api(request, 'put', `/issues/${issue.id}.json`, { issue: { status_id: known.closedStatus } });
    }
  };
  await add(issues, undefined);
  return { id: project.id, identifier, name: project.name, ids };
}

// Legt für die angemeldete Person eine private Abfrage im Projekt an (Redmine bietet dafür kein REST)
// und liefert ihre Nummer.
export async function createQuery(page, identifier, name, field, operator, values) {
  const form = await page.request.get(`${ROOT}/projects/${identifier}/queries/new`);
  const token = /name="authenticity_token" value="([^"]+)"/.exec(await form.text())[1];
  const params = new URLSearchParams({ authenticity_token: token, type: 'IssueQuery', 'query[name]': name, 'query[visibility]': '0' });
  params.append('f[]', field);
  params.append(`op[${field}]`, operator);
  for (const value of values) params.append(`v[${field}][]`, value);
  const response = await page.request.post(`${ROOT}/projects/${identifier}/queries`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, data: params.toString(), maxRedirects: 0,
  });
  expect(response.status(), 'Abfrage anlegen').toBe(302);
  return Number(/query_id=(\d+)/.exec(response.headers().location)[1]);
}

// Gibt einer Person in einem Projekt eine andere Rolle (createProject trägt alle mit ihrer üblichen ein).
export async function setRole(request, projectId, username, role) {
  const known = await loadLookups(request);
  const { memberships } = await api(request, 'get', `/projects/${projectId}/memberships.json?limit=100`);
  const membership = memberships.find((item) => item.user?.id === known.users[username]);
  await api(request, 'put', `/memberships/${membership.id}.json`, { membership: { role_ids: [known.roles[role]] } });
}

export async function deleteProject(request, id) {
  await request.delete(`${ROOT}/projects/${id}.json`, { headers: API_HEADERS });
}

// Tickets eines Projekts, wie Redmine sie jetzt führt (auch erledigte).
export async function issuesOf(request, projectId) {
  const data = await api(request, 'get', `/issues.json?project_id=${projectId}&status_id=*&limit=100&sort=id`);
  return data.issues;
}

// Ändert ein Ticket über REST, auf Wunsch als eine andere Person (Anmeldename).
export async function updateIssue(request, id, attrs, as) {
  const response = await request.put(`${ROOT}/issues/${id}.json`, {
    headers: as ? { ...API_HEADERS, 'X-Redmine-Switch-User': as } : API_HEADERS,
    data: { issue: attrs },
  });
  expect(response.ok(), `Ticket ${id} ändern → ${response.status()} ${await response.text()}`).toBe(true);
}

// Löscht ein Ticket über REST – wie jemand anderes, während die Karte offen ist.
export async function deleteIssue(request, id) {
  const response = await request.delete(`${ROOT}/issues/${id}.json`, { headers: API_HEADERS });
  expect(response.ok(), `Ticket ${id} löschen → ${response.status()}`).toBe(true);
}

// Macht ein Ticket zum Vorgänger eines anderen: Verschiebt es sich, verschiebt Redmine das andere mit.
export async function precede(request, id, followerId) {
  await api(request, 'post', `/issues/${id}/relations.json`, { relation: { issue_to_id: followerId, relation_type: 'precedes' } });
}

// Bucht Zeit auf ein Ticket.
export async function logTime(request, issueId, hours = 1) {
  const activities = await api(request, 'get', '/enumerations/time_entry_activities.json');
  await api(request, 'post', '/time_entries.json', {
    time_entry: { issue_id: issueId, hours, activity_id: activities.time_entry_activities[0].id },
  });
}
