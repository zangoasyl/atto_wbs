// Filter und Suche: welche Tickets passen. Reine Funktionen.

// status: 'open'|'closed'|null · assignee: Nummer|'me'|'none'|null · version: Nummer|'none'|null
// tracker, priority, query: Nummer|null · problems: nur Tickets mit Warnung
// mode: 'highlight' (Rest tritt zurück) | 'only' (nur Treffer und ihre Vorfahren zeigen)
export const EMPTY_FILTER = Object.freeze({
  status: null, assignee: null, tracker: null, version: null, priority: null, problems: false, query: null, mode: 'highlight',
});

const CRITERIA = ['status', 'assignee', 'tracker', 'version', 'priority', 'query'];

// Anzahl der gesetzten Kriterien (die Art der Anzeige ist keines).
export function activeCount(filter) {
  return CRITERIA.filter((name) => filter[name] != null).length + (filter.problems ? 1 : 0);
}

export const isActive = (filter) => activeCount(filter) > 0;

// Woran sich bemisst, was zum Filter passt: an der angemeldeten Person samt ihren Gruppen, an den Warnungen
// und an den Treffern der gewählten Abfrage. → ctx für matches und nextKeep
//   payload   die Kartendaten; user: { id, group_ids } ist die angemeldete Person (fehlt sie, trifft „ich“ nichts)
//   warnings  { byNode: Map Schlüssel → Warnregeln } (model/warnings.js)
//   queryIds  Set der Ticketnummern, die die Abfrage trifft – oder null, solange sie nicht geladen sind
export function matchContext({ payload, warnings, queryIds = null }) {
  const { user } = payload;
  return { userId: user?.id ?? null, groupIds: user?.group_ids ?? [], warningsOf: (key) => warnings.byNode.get(key) ?? [], queryIds };
}

// ctx: { userId, groupIds?: Nummern der Gruppen der Person, warningsOf?(key) → string[], queryIds: Set<Nummer>|null }
// Alle gesetzten Kriterien müssen passen; Projekte passen nie.
export function matches(node, filter, ctx = {}) {
  if (!node || node.kind !== 'issue') return false;
  const { data } = node;
  if (filter.status === 'open' && data.closed === true) return false;
  if (filter.status === 'closed' && data.closed !== true) return false;
  if (filter.assignee != null) {
    const assigned = data.assigned_to_id ?? null;
    if (filter.assignee === 'me') {
      // Wie Redmines „ich“: die Person selbst oder eine ihrer Gruppen.
      if (assigned == null || !(assigned === ctx.userId || ctx.groupIds?.includes(assigned))) return false;
    } else if (filter.assignee === 'none' ? assigned != null : assigned !== filter.assignee) return false;
  }
  if (filter.tracker != null && data.tracker_id !== filter.tracker) return false;
  if (filter.version != null) {
    if (filter.version === 'none' ? data.fixed_version_id != null : data.fixed_version_id !== filter.version) return false;
  }
  if (filter.priority != null && data.priority_id !== filter.priority) return false;
  if (filter.problems && !(ctx.warningsOf?.(node.key)?.length > 0)) return false;
  // Eine Abfrage, deren Treffer noch nicht geladen sind, trifft nichts; neue Tickets kennt Redmine noch nicht.
  if (filter.query != null && !(ctx.queryIds && node.id != null && ctx.queryIds.has(node.id))) return false;
  return true;
}

// „Nur Treffer“: welche Tickets gezeigt bleiben. Bestimmt wird das beim Anwenden des Filters und
// danach nur erweitert – was neu angelegt wird oder nach einer Änderung nicht mehr passt, bleibt
// stehen, bis der Filter sich ändert oder neu angewendet wird (dann beginnt der Aufrufer mit null).
//   keep     der bisherige Stand { set: gezeigte Tickets, known: alle Knoten, die schon gesehen wurden } oder null
//   filter   der Filter; base: die ganze Sicht (keys(), node(key)); nodes: Map aller Knoten des Baums
//   context  wie bei matches
// → der neue Stand (der übergebene bleibt unberührt) oder null, wenn der Filter nicht „nur Treffer“ zeigt
export function nextKeep(keep, { filter, base, nodes, context }) {
  if (!isActive(filter) || filter.mode !== 'only') return null;
  const next = keep
    ? { set: new Set(keep.set), known: new Set(keep.known) }
    : { set: new Set(), known: new Set(nodes.keys()) };
  for (const key of base.keys()) if (matches(base.node(key), filter, context)) next.set.add(key);
  for (const [key, node] of nodes) {
    if (next.known.has(key)) continue;
    next.known.add(key);
    if (node.kind === 'issue') next.set.add(key);
  }
  return next;
}

// Ein gemerkter Filter, auf das beschränkt, was es in dieser Karte gibt.
export function normalizeFilter(stored, payload = {}) {
  const out = { ...EMPTY_FILTER };
  if (!stored || typeof stored !== 'object') return out;
  const known = (table, id) => Number.isInteger(id) && Object.prototype.hasOwnProperty.call(table ?? {}, String(id));
  if (stored.status === 'open' || stored.status === 'closed') out.status = stored.status;
  if (stored.assignee === 'me' || stored.assignee === 'none' || known(payload.users, stored.assignee)) out.assignee = stored.assignee;
  if (known(payload.trackers, stored.tracker)) out.tracker = stored.tracker;
  if (stored.version === 'none' || known(payload.versions, stored.version)) out.version = stored.version;
  if (known(payload.priorities, stored.priority)) out.priority = stored.priority;
  if (stored.problems === true) out.problems = true;
  if (Number.isInteger(stored.query) && (payload.queries ?? []).some((query) => query.id === stored.query)) out.query = stored.query;
  if (stored.mode === 'only') out.mode = 'only';
  return out;
}

// Schlüssel der Tickets der Sicht, die zum Suchtext passen: Betreff enthält ihn
// (ohne Groß/Klein), oder er ist eine Nummer (mit oder ohne #) und die
// Ticketnummer beginnt damit. Die genaue Nummer zuerst, sonst Lesereihenfolge.
export function searchHits(view, text) {
  const needle = String(text ?? '').trim().toLowerCase();
  if (!needle) return [];
  const number = /^#?(\d+)$/.exec(needle)?.[1] ?? null;
  const byText = needle.startsWith('#') ? null : needle;
  if (number === null && byText === null) return [];
  const exact = [];
  const rest = [];
  for (const key of view.keys()) {
    const node = view.node(key);
    if (!node || node.kind !== 'issue') continue;
    const id = node.id == null ? null : String(node.id);
    if (number !== null && id === number) exact.push(key);
    else if (number !== null && id !== null && id.startsWith(number)) rest.push(key);
    else if (byText !== null && String(node.data.subject ?? '').toLowerCase().includes(byText)) rest.push(key);
  }
  return [...exact, ...rest];
}
