// Kleine Rechnungen rund um eine Zeichnung der Karte, ohne Oberfläche: was eine Sicht (model/viewtree.js)
// zählt, wohin die Auswahl wandert, wenn ihr Knoten nicht mehr dasteht, und wie weit Rahmen die Karte dehnen.

// Die Daten aller Tickets der Sicht – auch derer in zugeklappten Ästen,
// nicht aber ausgeblendeter erledigter.
export function shownIssues(view) {
  const out = [];
  for (const key of view.keys()) {
    const node = view.node(key);
    if (node.kind === 'issue') out.push(node.data);
  }
  return out;
}

// Alle Nachfahren eines Knotens. kidsOf(key) → Schlüssel der Kinder.
export function keysBelow(kidsOf, key) {
  const out = [];
  const pending = [...kidsOf(key)];
  while (pending.length) {
    const next = pending.pop();
    out.push(next);
    pending.push(...kidsOf(next));
  }
  return out;
}

// Anzahl der Nachfahren eines Knotens in der Sicht.
export function countBelow(view, key) {
  let count = 0;
  const pending = [...view.kidsOf(key)];
  while (pending.length) {
    count += 1;
    pending.push(...view.kidsOf(pending.pop()));
  }
  return count;
}

// Zahl der Blätter eines Asts, unabhängig vom Auf- und Zuklappen. Danach
// verteilen sich die Hauptäste auf die Seiten; Klappen sortiert so nichts um.
export function leavesBelow(view, key) {
  let count = 0;
  const pending = [key];
  while (pending.length) {
    const kids = view.kidsOf(pending.pop());
    if (kids.length) pending.push(...kids);
    else count += 1;
  }
  return count;
}

// Die Warnungen der Knoten, die die Sicht zeigt: wie viele Knoten eine tragen und wie oft jede Regel vorkommt.
//   byNode: Map Schlüssel → Regeln (model/warnings.js)  → { totals: { regel: anzahl }, count }
export function warningTotals(view, byNode) {
  const totals = {};
  let count = 0;
  for (const key of view.keys()) {
    const list = byNode.get(key);
    if (!list?.length) continue;
    count += 1;
    for (const rule of list) totals[rule] = (totals[rule] ?? 0) + 1;
  }
  return { totals, count };
}

// Der nächste gezeichnete Vorfahr eines Knotens, der selbst nicht (mehr) gezeichnet ist – oder null.
// Gesucht wird in der Sicht, außerhalb von ihr im Baum.
//   drawn(key) → ob der Knoten gezeichnet ist; nodes: die Knoten des Baums
export function drawnAncestor(key, { drawn, view, nodes }) {
  let up = key;
  const seen = new Set(); // endet auch, falls der Baum je einen Kreis hätte
  while (up && !drawn(up) && !seen.has(up)) {
    seen.add(up);
    up = (view.has(up) ? view.parentOf(up) : nodes.get(up)?.parent) ?? null;
  }
  if (up && !drawn(up)) up = null;
  return up;
}

// Die Ausdehnung der Karte samt ihrer Rahmen. Deren Beschriftung sitzt mittig auf der oberen Kante und
// ragt um ihre halbe Höhe hinaus.
//   bounds, rects: { x, y, w, h }; labelHeight: Höhe der Beschriftung
export function boundsWithFrames(bounds, rects, labelHeight) {
  return rects.reduce((sum, rect) => {
    const left = Math.min(sum.x, rect.x);
    const top = Math.min(sum.y, rect.y - labelHeight / 2);
    return {
      x: left, y: top,
      w: Math.max(sum.x + sum.w, rect.x + rect.w) - left, h: Math.max(sum.y + sum.h, rect.y + rect.h) - top,
    };
  }, bounds);
}
