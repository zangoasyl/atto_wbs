// Warnhinweise an Tickets. Reine Funktionen über dem Baum (mit Auflage),
// damit sie ungespeicherten Änderungen sofort folgen.
//
// ctx: { tree, rules: { overdue, blocked, unassigned, unestimated, stale: boolean },
//        staleDays: Zahl, today: 'YYYY-MM-DD',
//        dayOf?: Zeitpunkt → Tag in der Zeitzone der Person (zoneDay); ohne Angabe der Tag in UTC }

// Reihenfolge der Anzeige.
export const WARNING_RULES = ['overdue', 'blocked', 'unassigned', 'unestimated', 'stale'];

const DAY = 86400000;
const dayNumber = (text) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text ?? ''));
  return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY : null;
};

const CHECKS = {
  // fällig vor heute
  overdue: (node, { today }) => Boolean(node.data.due_date) && today != null && node.data.due_date < today,
  // durch ein offenes Ticket blockiert; für Tickets der Karte gilt ihr Stand mit Auflage
  blocked: (node, { tree }) => openBlockers(node, tree).length > 0,
  unassigned: (node) => node.data.assigned_to_id == null,
  // ohne Schätzung – nur Tickets ohne Unteraufgaben; Obertickets summieren ihre Unteraufgaben
  unestimated: (node, { tree }) => {
    const hours = node.data.estimated_hours;
    if (hours != null && hours !== '') return false;
    return !node.children.some((key) => {
      const child = tree.nodes.get(key);
      return child?.kind === 'issue' && !child.removed;
    });
  },
  // gespeichert, ohne ungespeicherte Änderung und seit mehr als staleDays Tagen unverändert
  stale: (node, { today, staleDays, dayOf }) => {
    if (node.id == null || node.state != null) return false;
    const days = idleDays(node, today, dayOf);
    return days != null && days > staleDays;
  },
};

// Nummern der Tickets, die das Ticket noch blockieren: Tickets der Karte nur,
// solange sie (mit Auflage) offen und nicht zum Löschen vorgemerkt sind; für
// Tickets außerhalb der Karte gilt die Angabe des Servers.
export function openBlockers(node, tree) {
  return (node.data.blocked_by ?? []).filter((id) => {
    const blocker = tree.nodes.get(`i${id}`);
    return !blocker || (!blocker.removed && blocker.data.closed !== true);
  });
}

// Volle Tage seit der letzten Änderung, oder null. today ist der Tag der Person; dayOf nennt den Tag
// der letzten Änderung in derselben Zeitzone (ohne Angabe: in UTC – das kann einen Tag danebenliegen).
export function idleDays(node, today, dayOf = null) {
  const now = dayNumber(today);
  const then = dayNumber(dayOf ? dayOf(node.data.updated_on) : node.data.updated_on);
  return now != null && then != null ? now - then : null;
}

// Der Tag eines Zeitpunkts in der Zeitzone der Person: zoneDay(zone)(iso) → 'YYYY-MM-DD' oder null.
//   zone: { name: IANA-Name wie 'Europe/Berlin' oder null, utc_offset: Sekunden vor UTC } – vom Server
// Nach Namen stimmt der Tag auch über die Sommerzeit hinweg; kennt der Browser den Namen nicht (oder
// hat die Person keine Zeitzone gewählt), zählt der heutige Abstand zu UTC. Je Zeitpunkt einmal gerechnet.
export function zoneDay(zone) {
  let format = null;
  if (zone?.name) {
    try {
      format = new Intl.DateTimeFormat('en-CA', { timeZone: zone.name, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch { /* diesen Namen kennt der Browser nicht */ }
  }
  const offset = Number.isFinite(zone?.utc_offset) ? zone.utc_offset * 1000 : 0;
  const known = new Map();
  return (iso) => {
    if (known.has(iso)) return known.get(iso);
    const time = typeof iso === 'string' ? Date.parse(iso) : NaN;
    let day = null;
    if (!Number.isNaN(time)) {
      if (format) {
        const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, part.value]));
        day = `${parts.year}-${parts.month}-${parts.day}`;
      } else day = new Date(time + offset).toISOString().slice(0, 10);
    }
    known.set(iso, day);
    return day;
  };
}

// Die Warnungen eines Knotens, in der Reihenfolge von WARNING_RULES. Nur offene
// Tickets, die nicht zum Löschen vorgemerkt sind, haben welche.
export function warningsOf(node, ctx) {
  if (!node || node.kind !== 'issue' || node.removed || node.data.closed === true) return [];
  const rules = ctx.rules ?? {};
  return WARNING_RULES.filter((rule) => rules[rule] === true && CHECKS[rule](node, ctx));
}

// → { byNode: Map<key, string[]> (nur Knoten mit Warnung),
//     totals: { [Regel]: Anzahl Tickets }, count: Tickets mit mindestens einer Warnung }
// Wie viele davon unter einem Knoten liegen, hängt von der gezeigten Sicht ab: warningsBelow.
export function warningSummary(tree, ctx) {
  const { nodes, rootKey } = tree;
  const byNode = new Map();
  const totals = Object.fromEntries(WARNING_RULES.map((rule) => [rule, 0]));
  let count = 0;

  const stack = nodes.has(rootKey) ? [rootKey] : [];
  while (stack.length) {
    const node = nodes.get(stack.pop());
    if (!node) continue;
    const found = warningsOf(node, ctx);
    if (found.length) {
      byNode.set(node.key, found);
      count += 1;
      for (const rule of found) totals[rule] += 1;
    }
    for (const child of node.children) stack.push(child);
  }
  return { byNode, totals, count };
}

// Tickets mit Warnung unter jedem Knoten der Sicht (ohne ihn selbst): gezählt wird, was die Karte
// zeigt – was „nur Treffer“, ein Fokus oder eine Gruppen-Sicht wegnimmt, zählt nicht mit.
//   view: { keys() in Lesereihenfolge (Eltern vor Kindern), parentOf(key) }   byNode: aus warningSummary
// → Map<key, Zahl> (nur Knoten mit mindestens einem)
export function warningsBelow(view, byNode) {
  const below = new Map();
  const order = view.keys();
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const key = order[index];
    const carried = (below.get(key) ?? 0) + (byNode.get(key)?.length ? 1 : 0);
    const parent = view.parentOf(key);
    if (carried && parent != null) below.set(parent, (below.get(parent) ?? 0) + carried);
  }
  return below;
}
