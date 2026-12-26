// Summen je Ast: geschätzte und gebuchte Zeit, Fortschritt, Zeitraum, Anzahl.
// Reine Funktion über dem Baum (mit Auflage), damit die Summen ungespeicherten
// Änderungen sofort folgen.
//
// rollups(tree, { today }) → Map<key, Rollup> für jeden Knoten, der nicht zum
// Löschen vorgemerkt ist:
//   estimated   Summe der Schätzungen (das Ticket selbst und alles darunter), 0 ohne
//   spent       Summe der gebuchten Zeit; null, sobald sie für ein Ticket des Asts
//               nicht sichtbar ist (der Server liefert dann spent_hours: null)
//   done        Fortschritt in Prozent über die Blatt-Tickets des Asts, gewichtet mit
//               deren Schätzung; ein Blatt ohne Schätzung bekommt den Durchschnitt der
//               geschätzten Blätter (ohne jede Schätzung zählen alle gleich); ein
//               erledigtes Blatt zählt 100. null, wenn der Ast kein Ticket enthält.
//   start, due  frühester Beginn, späteste Fälligkeit ('YYYY-MM-DD' oder null)
//   open, total Anzahl offener und aller Tickets
//   overdue     das Ticket selbst ist offen und vor heute fällig
//   late        der Zeitraum ist verspätet: Sein Ende (due) liegt vor heute, und im Ast ist ein
//               offenes Ticket überfällig. Gehört zum gezeigten Ende – ein überfälliges Ticket,
//               unter dem noch etwas bis ins neue Jahr läuft, hat keinen verspäteten Zeitraum.
//   overbooked  gebucht über geschätzt (am Ast gemessen)
//   own         der Ast besteht nur aus dem Ticket selbst
// Erledigte Tickets zählen immer mit, auch wenn die Karte sie ausblendet.

const round2 = (value) => Math.round(value * 100) / 100;
const isLate = (anyOverdue, due, today) => anyOverdue && due != null && today != null && due < today;

export function rollups(tree, { today = null } = {}) {
  const { nodes, rootKey } = tree;
  // Von oben nach unten einsammeln; rückwärts gelesen stehen Kinder vor ihren Eltern.
  const order = [];
  const stack = nodes.has(rootKey) ? [rootKey] : [];
  while (stack.length) {
    const node = nodes.get(stack.pop());
    if (!node || node.removed) continue;
    order.push(node);
    for (const child of node.children) stack.push(child);
  }

  const sums = new Map();
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const node = order[index];
    const isIssue = node.kind === 'issue';
    const data = node.data ?? {};
    const closed = isIssue && data.closed === true;
    const sum = {
      estimated: 0, spent: 0, start: null, due: null, open: 0, total: 0, anyOverdue: false,
      // Blätter für den Fortschritt: geschätzte (Stunden, Stunden × Prozent, Anzahl) und ungeschätzte (Prozent, Anzahl)
      leafHours: 0, leafDone: 0, leafCount: 0, bareDone: 0, bareCount: 0,
    };
    let issueChildren = 0;
    for (const childKey of node.children) {
      const child = sums.get(childKey);
      if (!child) continue; // vorgemerkt gelöscht
      if (nodes.get(childKey).kind === 'issue') issueChildren += 1;
      sum.estimated += child.estimated;
      sum.spent = sum.spent === null || child.spent === null ? null : sum.spent + child.spent;
      if (child.start && (!sum.start || child.start < sum.start)) sum.start = child.start;
      if (child.due && (!sum.due || child.due > sum.due)) sum.due = child.due;
      sum.open += child.open;
      sum.total += child.total;
      if (child.anyOverdue) sum.anyOverdue = true;
      sum.leafHours += child.leafHours;
      sum.leafDone += child.leafDone;
      sum.leafCount += child.leafCount;
      sum.bareDone += child.bareDone;
      sum.bareCount += child.bareCount;
    }
    if (isIssue) {
      const hours = Number(data.estimated_hours) > 0 ? Number(data.estimated_hours) : 0;
      sum.estimated += hours;
      // undefined: neues Ticket, noch nichts gebucht. null: nicht sichtbar.
      if (data.spent_hours === null) sum.spent = null;
      else if (sum.spent !== null) sum.spent += Number(data.spent_hours) || 0;
      if (data.start_date && (!sum.start || data.start_date < sum.start)) sum.start = data.start_date;
      if (data.due_date && (!sum.due || data.due_date > sum.due)) sum.due = data.due_date;
      sum.total += 1;
      if (!closed) sum.open += 1;
      if (issueChildren === 0) {
        const ratio = closed ? 100 : Math.min(100, Math.max(0, Number(data.done_ratio) || 0));
        if (hours > 0) {
          sum.leafHours += hours;
          sum.leafDone += hours * ratio;
          sum.leafCount += 1;
        } else {
          sum.bareDone += ratio;
          sum.bareCount += 1;
        }
      }
    }
    sum.overdue = isIssue && !closed && Boolean(data.due_date) && today != null && data.due_date < today;
    if (sum.overdue) sum.anyOverdue = true;
    sum.own = isIssue && sum.total === 1;
    sums.set(node.key, sum);
  }

  const out = new Map();
  for (const [key, sum] of sums) {
    const average = sum.leafCount ? sum.leafHours / sum.leafCount : 1;
    const weight = sum.leafHours + average * sum.bareCount;
    const estimated = round2(sum.estimated);
    const spent = sum.spent === null ? null : round2(sum.spent);
    out.set(key, {
      estimated,
      spent,
      done: weight > 0 ? Math.round((sum.leafDone + average * sum.bareDone) / weight) : null,
      start: sum.start,
      due: sum.due,
      open: sum.open,
      total: sum.total,
      overdue: sum.overdue,
      late: isLate(sum.anyOverdue, sum.due, today),
      overbooked: spent !== null && estimated > 0 && spent > estimated,
      own: sum.own,
    });
  }
  return out;
}

// Dieselben Summen über eine Liste von Tickets, jedes genau einmal mit seinen
// eigenen Werten – ohne das, was in der Hierarchie darunter hängt. Für
// Gruppen-Sichten: Dort stehen Ober- und Unteraufgaben nebeneinander, und
// Äste zu summieren zählte doppelt. Ein einzelnes Ticket ergibt seine eigenen Werte (own).
export function sumOwn(nodes, { today = null } = {}) {
  let estimated = 0;
  let spent = 0;
  let start = null;
  let due = null;
  let open = 0;
  let total = 0;
  let leafHours = 0;
  let leafDone = 0;
  let leafCount = 0;
  let bareDone = 0;
  let bareCount = 0;
  let overdue = false;
  let anyOverdue = false;
  for (const node of nodes) {
    if (!node || node.kind !== 'issue' || node.removed) continue;
    const data = node.data ?? {};
    const closed = data.closed === true;
    const planned = Number(data.estimated_hours) > 0 ? Number(data.estimated_hours) : 0;
    estimated += planned;
    if (data.spent_hours === null) spent = null;
    else if (spent !== null) spent += Number(data.spent_hours) || 0;
    if (data.start_date && (!start || data.start_date < start)) start = data.start_date;
    if (data.due_date && (!due || data.due_date > due)) due = data.due_date;
    total += 1;
    if (!closed) open += 1;
    const ratio = closed ? 100 : Math.min(100, Math.max(0, Number(data.done_ratio) || 0));
    if (planned > 0) {
      leafHours += planned;
      leafDone += planned * ratio;
      leafCount += 1;
    } else {
      bareDone += ratio;
      bareCount += 1;
    }
    overdue = !closed && Boolean(data.due_date) && today != null && data.due_date < today;
    if (overdue) anyOverdue = true;
  }
  const average = leafCount ? leafHours / leafCount : 1;
  const weight = leafHours + average * bareCount;
  const hours = round2(estimated);
  const booked = spent === null ? null : round2(spent);
  return {
    estimated: hours,
    spent: booked,
    done: weight > 0 ? Math.round((leafDone + average * bareDone) / weight) : null,
    start,
    due,
    open,
    total,
    overdue: total === 1 && overdue,
    late: isLate(anyOverdue, due, today),
    overbooked: booked !== null && hours > 0 && booked > hours,
    own: total === 1,
  };
}

// '12 h', '1,5 h' – in der Sprache der Person, höchstens zwei Nachkommastellen.
export function formatHours(value, locale) {
  let text;
  try {
    text = new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 2 }).format(value);
  } catch {
    text = String(round2(value));
  }
  return `${text} h`;
}
