// Ein nachgebauter Server nach dem Vertrag K3: Jede Anfrage zum Speichern trägt eine Kennung (save), und unter ihr hält er
// fest, was daraus wurde – settle fragt danach. Angewandt wird wie in lib/atto_wbs/change_applier.rb: Steht ein Wert schon
// da, ist die Änderung „unchanged“; passt der Stand nicht zur Grundlage (base), ist sie ein Konflikt; ein Umzug unter ein
// Ticket, das es nicht gibt, wird abgelehnt.
//
// mode: was mit der nächsten Anfrage zum Speichern geschieht ('ok', wenn die Liste leer ist)
//   'ok'      sie kommt an, die Antwort auch
//   'slow'    wie 'ok', aber Redmine arbeitet daran, bis finish() gerufen wird
//   'lost'    sie wird angewandt, die Antwort geht verloren
//   'never'   sie erreicht den Server nie
//   'queued'  die Verbindung bricht ab, die Anfrage steckt noch in der Warteschlange: Sie trifft ein, sobald arrive() gerufen wird
//   'running' die Verbindung bricht ab, bevor Redmine die erste Änderung geschrieben hat: Es arbeitet daran, bis finish() gerufen wird
//   'half'    wie 'running', aber die erste Änderung steht schon im Stand
//   'died'    begonnen und abgebrochen (der Prozess ist tot): Die erste Änderung ist angewandt, niemand kennt das Ergebnis
//   'given_up' wie 'died', aber die Karte bekommt eine Antwort: Der Server hat das Speichern im Lauf aufgegeben (409)
//   'twice'   ein Proxy hat die Anfrage wiederholt: Angewandt ist sie, die Karte bekommt aber „lag schon vor“ (409)
// Eine Anfrage ohne Kennung nimmt er immer an.
// down: Der Server ist nicht zu erreichen – für settle, load und details. old: ein älterer Server, er kennt settle nicht (404)
//   und übergeht save. limit: Über der Ladegrenze führt der Stand keine erledigten Tickets. login: wer angemeldet ist – die
//   Antwort eines Speicherns bekommt nur, wer es sandte.
// verdicts: { [key]: Ergebnis } – so endet eine Änderung an diesem Ticket, statt angewandt zu werden (etwa: abgelehntes Löschen).
// Gelöscht wird wie dort nur am gesehenen Stand: Jeder fremde Eintrag im Verlauf eines Tickets, den die Karte nicht kannte, ist ein
// Konflikt, ebenso eine Unteraufgabe, über die niemand entschieden hat.
// bodies: alles, was zum Speichern ankam; log: [Kennung, Ausgang] je angenommener oder abgelehnter Anfrage; asked: die Nachfragen
// (Kennungen); sent, marks: die Zeiten, die sie als Zeit des Sendens nannten, und die Marken dazu (issue_mark). Weiß der Server
// nicht, was aus einem Speichern wurde, nennt er dazu, was seine Person seit der Marke anlegte – auch, was der Stand nicht führt (made).
import { ApiError } from '../src/api.js';
import { I, standard } from './fixtures.js';

const ME = 7;
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function ledgerServer({ data = standard(), old = false, limit = false } = {}) {
  let clock = Date.parse('2026-12-23T08:00:00Z');
  const tick = () => new Date(clock += 1000).toISOString().replace('.000', '');
  const server = {
    data: structuredClone({ ...data, layout: data.layout ?? { can_save: true, nodes: {}, frames: [] } }),
    mode: [], down: null, old, limit, login: ME, verdicts: {}, journals: [], texts: {}, bodies: [], log: [], asked: [], sent: [], marks: [], loads: 0, details: 0, nextId: 101, nextFrame: 1, version: '9.9.9',
    saves: new Map(), waiting: [], open: [],
  };
  const { saves } = server;
  const find = (id) => server.data.issues.find((issue) => issue.id === id);
  const closed = (issue) => Boolean(server.data.statuses[issue.status_id]?.closed);
  const heldIn = (issue, field) => (field === 'description' ? server.texts[issue.id] ?? 'Alt' : issue[field] ?? null);
  Object.assign(server, {
    issue: find,
    named: (subject) => server.data.issues.filter((issue) => issue.subject === subject),
    pass: (ms) => { clock += ms; },
    foreign: (id, attrs) => {
      const { description, ...rest } = attrs;
      if (description !== undefined) server.texts[id] = description;
      Object.assign(find(id), rest, { updated_on: tick() });
      server.journals.push(id);
    },
    // Betreffe und Beschriftungen, die mehr als einmal in Redmine stehen.
    doubled: () => {
      const seen = [...server.data.issues.map((issue) => issue.subject), ...server.data.layout.frames.map((frame) => frame.label)];
      return [...new Set(seen.filter((name, at) => seen.indexOf(name) !== at))];
    },
    remove: (id) => { server.data.issues = server.data.issues.filter((issue) => issue.id !== id); },
  });

  // Eine Zeile des Stands: samt der Nummer des letzten Eintrags im Verlauf des Tickets.
  const rowOf = (issue) => ({ ...structuredClone(issue), lock_version: 0, journal: [server.journals.lastIndexOf(issue.id) + 1, 0] });

  server.view = () => {
    const stand = { ...structuredClone(server.data), user: { id: server.login, name: 'Ich' } };
    if (server.limit) Object.assign(stand, { closed_excluded: true, truncated: false, issues: stand.issues.filter((issue) => !closed(issue)) });
    const keys = new Set([...stand.issues.map((issue) => `i${issue.id}`), ...stand.projects.map((project) => `p${project.id}`)]);
    stand.layout.frames = stand.layout.frames.map((frame) => ({ ...frame, nodes: frame.nodes.filter((key) => keys.has(key)) })).filter((frame) => frame.nodes.length);
    stand.layout.nodes = Object.fromEntries(Object.entries(stand.layout.nodes).filter(([key]) => keys.has(key)));
    stand.journal_mark = server.journals.length;
    if (server.old) return stand;
    stand.issues = stand.issues.map(rowOf);
    stand.layout.frame_mark = server.nextFrame - 1;
    stand.issue_mark = Math.max(0, ...server.data.issues.map((issue) => issue.id));
    return { ...stand, now: tick(), version: server.version };
  };

  const descendants = (id) => {
    const below = [];
    for (let grew = true; grew;) {
      grew = false;
      for (const item of server.data.issues) {
        if (!below.includes(item.id) && (item.parent_id === id || below.includes(item.parent_id))) {
          below.push(item.id);
          grew = true;
        }
      }
    }
    return below;
  };

  function applyOne(change, ids) {
    const key = change.op === 'create' ? change.key : `i${change.id}`;
    if (server.verdicts[key]) return { key, ...server.verdicts[key] };
    const attrs = { ...change.attrs };
    if (typeof attrs.parent_id === 'string') {
      if (!(attrs.parent_id in ids)) return { key, status: 'skipped', reason: 'parent_failed' };
      attrs.parent_id = ids[attrs.parent_id];
    }
    const lacks = attrs.parent_id != null && !find(attrs.parent_id);
    const banned = attrs.subject === 'Abgelehnt' ? { key, status: 'rejected', errors: ['Betreff ist nicht erlaubt'] } : null;
    if (change.op === 'create') {
      if (banned) return banned;
      if (lacks) return { key, status: 'rejected', errors: ['Übergeordnetes Ticket wurde nicht gefunden.'] };
      const id = server.nextId++;
      ids[key] = id;
      const project = attrs.parent_id != null ? find(attrs.parent_id).project_id : attrs.project_id;
      server.data.issues.push(I(id, { ...attrs, parent_id: attrs.parent_id ?? null, project_id: project, author_id: ME, updated_on: tick() }));
      return { key, status: 'created', id };
    }
    const issue = find(change.id);
    if (!issue) return { key, status: 'gone' };
    if (change.op === 'delete') {
      const below = descendants(change.id);
      const leaving = (change.base.leaving ?? []).flatMap((id) => [id, ...descendants(id)]);
      const staying = below.filter((id) => !change.base.descendants.includes(id));
      const unseen = staying.filter((id) => !leaving.includes(id));
      const { seen, mark = 0 } = change.base;
      const touched = (id) => server.journals.lastIndexOf(id) + 1 > (seen?.rows[id]?.[seen.fields.indexOf('journal')]?.[0] ?? mark);
      const itself = touched(change.id);
      const changed = change.base.descendants.filter((id) => below.includes(id) && touched(id));
      if (itself || unseen.length || changed.length) {
        const reason = itself ? 'changed' : unseen.length ? 'descendants' : 'descendant_changed';
        const issues = [...(itself ? [change.id] : []), ...unseen, ...changed].map((id) => rowOf(find(id)));
        return { key, status: 'conflict', reason, itself, unseen, changed, issues, mark: server.journals.length };
      }
      if (staying.length) return { key, status: 'skipped', reason: 'child_stays', ids: staying.filter((id) => !staying.includes(find(id).parent_id)) };
      server.data.issues = server.data.issues.filter((item) => item.id !== change.id && !below.includes(item.id));
      return { key, status: 'deleted' };
    }
    const todo = Object.entries(attrs).filter(([field, value]) => !same(heldIn(issue, field), value));
    const strife = todo.filter(([field]) => !same(heldIn(issue, field), change.base[field]));
    if (strife.length) {
      return { key, status: 'conflict', fields: Object.fromEntries(strife.map(([field, value]) => [field, { mine: value, theirs: heldIn(issue, field), by: 'Bob', at: '2026-12-23T08:00:00Z' }])) };
    }
    if (!todo.length) return { key, status: 'unchanged' };
    if (banned) return banned;
    if (lacks) return { key, status: 'rejected', errors: ['Übergeordnetes Ticket wurde nicht gefunden.'] };
    const { description, ...rest } = Object.fromEntries(todo);
    if (description !== undefined) server.texts[issue.id] = description;
    Object.assign(issue, rest, { updated_on: tick() });
    if ('status_id' in rest) issue.closed = closed(issue);
    return { key, status: 'updated' };
  }

  function applyLayout(layout) {
    if (!server.data.layout.can_save) return { status: 'rejected', error: 'Du darfst die Anordnung nicht speichern.' };
    const stored = server.data.layout.nodes;
    const answer = { status: 'saved', saved: 0, rejected: {} };
    const blank = { parent: null, pos: null, side: null, rank: null };
    for (const [key, entry] of Object.entries(layout.nodes)) {
      if (key[0] === 'i' && !find(Number(key.slice(1)))) {
        answer.rejected[key] = 'unknown';
        continue;
      }
      const row = { ...(stored[key] ?? blank) };
      if (entry === null) Object.assign(row, blank);
      else {
        const { color, icons, ...place } = entry;
        if ('color' in entry) row.color = color;
        if ('icons' in entry) row.icons = icons;
        if (Object.keys(place).length > 1) Object.assign(row, row.parent === place.parent ? {} : blank, place);
      }
      if (row.pos == null && row.side == null && row.rank == null) row.parent = null;
      if (row.color == null) delete row.color;
      if (!row.icons?.length) delete row.icons;
      if (row.parent == null && !('color' in row) && !('icons' in row)) delete stored[key];
      else stored[key] = row;
      answer.saved += 1;
    }
    if (!layout.frames) return answer;
    answer.frames = { saved: 0, rejected: {}, created: {} };
    const frames = server.data.layout.frames;
    const stamp = server.old ? {} : { by: ME, at: tick() };
    for (const [key, frame] of Object.entries(layout.frames)) {
      const at = frames.findIndex((item) => `f${item.id}` === key);
      if (key[0] === 'x') {
        const id = server.nextFrame++;
        frames.push({ id, ...frame, ...stamp });
        answer.frames.created[key] = `f${id}`;
      } else if (at < 0) {
        answer.frames.rejected[key] = 'unknown';
        continue;
      } else if (frame === null) frames.splice(at, 1);
      else Object.assign(frames[at], { label: frame.label, color: frame.color }, stamp);
      answer.frames.saved += 1;
    }
    return answer;
  }

  // Wendet eine Anfrage an: advance(n) die nächsten n Änderungen, finish() den Rest samt Anordnung → die Antwort (ohne data)
  function begin(body) {
    const ids = {};
    const order = { create: 0, update: 1, delete: 2 };
    const results = Array(body.changes.length);
    const todo = [...body.changes.keys()].sort((a, b) => order[body.changes[a].op] - order[body.changes[b].op] || a - b);
    const advance = (count) => { for (const at of todo.splice(0, count)) results[at] = applyOne(body.changes[at], ids); };
    return {
      advance,
      finish() {
        advance(todo.length);
        return { results, layout: body.layout ? applyLayout(body.layout) : null };
      },
    };
  }
  const refuse = (reason) => new ApiError(reason, `409 ${reason}`);

  // Die Anfrage trifft beim Server ein. → die Antwort (ohne data); wirft, wenn er sie nicht annimmt.
  function take(body) {
    const known = body.save && saves.get(body.save); // ohne Kennung (ein älteres Bündel) nimmt er jede an
    if (known && !server.old) {
      const reason = known.state === 'void' ? 'superseded' : 'duplicate';
      server.log.push([body.save, reason]);
      throw refuse(reason);
    }
    const answer = begin(body).finish();
    saves.set(body.save, { state: 'done', answer });
    server.log.push([body.save, 'done']);
    return answer;
  }

  // Die Warteschlange: Die zurückgehaltenen Anfragen treffen ein. → was der Server zu jeder sagt
  server.arrive = () => server.waiting.splice(0).map((body) => {
    try {
      take(body);
      return 'done';
    } catch (error) {
      return error.kind;
    }
  });
  // Redmine ist mit dem fertig, woran es arbeitete.
  server.finish = () => { for (const complete of server.open.splice(0)) complete(); };

  const offline = () => new ApiError('network', 'Verbindung abgebrochen');
  server.io = {
    async token() { return 'tok'; },
    async apply(body) {
      server.bodies.push(structuredClone(body));
      server.onApply?.(body);
      const mode = server.mode.shift() ?? 'ok';
      const { save } = body;
      if (mode === 'never') throw offline();
      if (mode === 'queued') {
        server.waiting.push(structuredClone(body));
        throw offline();
      }
      if (['running', 'half', 'died', 'given_up'].includes(mode)) {
        const job = begin(structuredClone(body));
        if (mode !== 'running') job.advance(1);
        const over = mode === 'died' || mode === 'given_up';
        saves.set(save, { state: over ? 'unknown' : 'started' });
        if (mode === 'given_up') throw new ApiError('server', 'HTTP 409'); // so kommt ein 409 ohne bekannten Grund aus postJson
        if (!over) {
          server.open.push(() => {
            saves.set(save, { state: 'done', answer: job.finish() });
            server.log.push([save, 'done']);
          });
        }
        throw offline();
      }
      if (mode === 'slow') {
        saves.set(save, { state: 'started' });
        await new Promise((resolve) => { server.open.push(resolve); });
        saves.delete(save);
      }
      const taken = take(body);
      if (mode === 'lost') throw offline();
      if (mode === 'twice') throw refuse('duplicate');
      const { layout, ...rest } = structuredClone(taken);
      return { ...rest, ...(layout ? { layout } : {}), data: server.view() };
    },
    async settle({ save, sent, issue_mark: mark }) {
      server.asked.push(save);
      server.sent.push(sent);
      server.marks.push(mark);
      server.onSettle?.(save);
      if (server.down) throw server.down;
      if (server.old) throw new ApiError('gone', 'HTTP 404');
      if (!saves.has(save)) saves.set(save, { state: 'void' });
      const { state, answer } = saves.get(save);
      if (state === 'started') return { state: 'busy' };
      const unknown = state === 'unknown' || (state === 'done' && server.login !== ME);
      if (unknown) {
        const made = server.data.issues.filter((issue) => issue.id > mark && [ME, server.login].includes(issue.author_id));
        return { state: 'unknown', ...(Number.isInteger(mark) ? { made: structuredClone(made) } : {}), data: server.view() };
      }
      return { state, ...(state === 'done' ? { answer: structuredClone(answer) } : {}), data: server.view() };
    },
    async load(options) {
      server.loads += 1;
      if (server.down) throw server.down;
      return options?.settle && server.open.length ? { busy: true } : server.view();
    },
    async details({ ids, state }) {
      server.details += 1;
      if (server.down) throw server.down;
      return { issues: Object.fromEntries(ids.filter(find).map((id) => [id, {
        updated_on: find(id).updated_on, editable: true, description: heldIn(find(id), 'description'),
        required: [], readonly: [], hidden: [], derived: [], custom_fields: [], choices: { status_id: [1, 5] },
        ...(state && !server.old ? { state: structuredClone(find(id)) } : {}),
      }])), new: {}, users: {}, versions: {} };
    },
  };
  return server;
}

// Der Speicher des Browsers: für alle Tabs derselbe. full: Er nimmt nichts mehr an; 'nearly': nur noch ganz Kleines.
export function browserStorage() {
  const items = new Map();
  const storage = {
    full: false,
    get length() { return items.size; },
    key: (at) => [...items.keys()][at] ?? null,
    keys: () => [...items.keys()],
    getItem: (key) => items.get(key) ?? null,
    fits: (value) => !storage.full || (storage.full === 'nearly' && String(value).length < 100),
    setItem: (key, value) => {
      if (!storage.fits(value)) throw new Error('QuotaExceededError');
      items.set(key, String(value));
    },
    removeItem: (key) => { items.delete(key); },
  };
  return storage;
}
