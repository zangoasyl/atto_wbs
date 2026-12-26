// Baut aus den Daten des Servers den Baum der Karte.
//
// Knoten: { key, kind: 'project'|'issue', id, parent: string|null, children: string[],
//           data, extParent: number|null, openBelow: boolean,
//           state, changed: string[], held, removed: boolean }
//   key        'p<ID>' für Projekte, 'i<ID>' für Tickets, 'n<N>' für neue, ungespeicherte Tickets
//   data       der Datensatz des Servers, bei Tickets mit den ungespeicherten Änderungen darin
//   extParent  Nummer des Obertickets, wenn es nicht in der Karte liegt
//   extOmitted 'closed' | 'cut', wenn dieses Oberticket nur wegen der Ladegrenze fehlt (erledigt bzw.
//              abgeschnitten) – sonst null: Es liegt wirklich außerhalb der Karte
//   openBelow  true, wenn unter dem Knoten ein Ticket hängt, das auch ohne „Erledigte zeigen“ stehen bleibt
//   state      null | 'new' | 'changed' | 'deleted' (aus der Auflage, siehe overlay.js)
//   changed    Namen der geänderten Felder
//   held       Ergebnis des letzten Speicherns, solange es unerledigt ist
//   removed    true für gelöschte Knoten und alles darunter
//
// Ein Ticket darf key und parent_key mitbringen (so liefert sie effectiveIssues);
// sonst ergeben sie sich aus id und parent_id.

const keyOf = (issue) => issue.key ?? `i${issue.id}`;

// Bestehende Tickets nach Nummer, danach neue in der Reihenfolge ihres Anlegens.
const rank = (issue) => (issue.id != null ? [0, issue.id] : [1, Number(String(issue.key).slice(1))]);

export function buildTree(payload) {
  const rootKey = payload.root;
  const nodes = new Map();
  const make = (key, kind, data, parent) => {
    const node = {
      key, kind, id: data.id ?? null, parent, children: [], data, extParent: null, extOmitted: null, openBelow: false,
      state: data.state ?? null, changed: data.changed ?? [], held: data.held ?? null, removed: false,
    };
    nodes.set(key, node);
    return node;
  };

  for (const project of payload.projects) {
    const key = `p${project.id}`;
    make(key, 'project', project, key === rootKey || project.parent_id == null ? null : `p${project.parent_id}`);
  }

  const issues = [...payload.issues].sort((a, b) => {
    const [groupA, numberA] = rank(a);
    const [groupB, numberB] = rank(b);
    return groupA - groupB || numberA - numberB;
  });
  const issueKeys = new Set(issues.map(keyOf));
  const omitted = payload.omitted_parents ?? null; // { Nummer: erledigt? } – Obertickets, die die Ladegrenze ausließ
  for (const issue of issues) {
    const projectKey = `p${issue.project_id}`;
    let parent = projectKey;
    let extParent = null;
    if (issue.parent_key !== undefined) {
      if (issueKeys.has(issue.parent_key) || nodes.has(issue.parent_key)) parent = issue.parent_key;
    } else if (issue.parent_id != null) {
      if (issueKeys.has(`i${issue.parent_id}`)) parent = `i${issue.parent_id}`;
      else extParent = issue.parent_id;
    }
    const node = make(keyOf(issue), 'issue', issue, parent);
    node.extParent = extParent;
    if (extParent != null && omitted && Object.hasOwn(omitted, extParent)) node.extOmitted = omitted[extParent] ? 'closed' : 'cut';
  }

  // Kinder eintragen: erst Unterprojekte in gelieferter Reihenfolge, dann
  // Tickets. Was keinen Elternknoten in der Karte hat, hängt an der Wurzel,
  // damit nichts verloren geht.
  const attach = (key) => {
    const node = nodes.get(key);
    if (key === rootKey) return;
    if (!node.parent || !nodes.has(node.parent)) node.parent = rootKey;
    nodes.get(node.parent).children.push(key);
  };
  for (const project of payload.projects) attach(`p${project.id}`);
  for (const issue of issues) attach(keyOf(issue));
  breakCycles(nodes, rootKey, issues, issueKeys);

  const tree = { rootKey, nodes };
  for (const node of nodes.values()) {
    if (node.state !== 'deleted') continue;
    node.removed = true;
    for (const key of descendants(tree, node.key)) nodes.get(key).removed = true;
  }
  markOpenBelow(nodes, rootKey);
  return tree;
}

// Jeder Knoten muss von der Wurzel aus erreichbar sein. Ein Kreis entsteht,
// wenn ein ungespeichertes Umhängen auf einen neuen Stand trifft, in dem
// jemand anders gegenläufig umgehängt hat (A unter B, inzwischen B unter A).
// Dann zeigt die Karte das Ticket mit der ungespeicherten Änderung an seinem
// Platz in Redmine; die Änderung selbst bleibt in der Auflage stehen.
function breakCycles(nodes, rootKey, issues, issueKeys) {
  const reached = () => {
    const found = new Set([rootKey]);
    const stack = [rootKey];
    while (stack.length) {
      for (const child of nodes.get(stack.pop()).children) {
        if (!found.has(child)) {
          found.add(child);
          stack.push(child);
        }
      }
    }
    return found;
  };
  let seen = reached();
  if (seen.size === nodes.size) return;

  const rehang = (node, parent) => {
    const old = nodes.get(node.parent);
    if (old) old.children = old.children.filter((key) => key !== node.key);
    node.parent = nodes.has(parent) && parent !== node.key ? parent : rootKey;
    nodes.get(node.parent).children.push(node.key);
    seen = reached();
  };
  // Erst die Tickets mit ungespeichertem Umhängen: zurück an ihren Platz in Redmine.
  for (const issue of issues) {
    const node = nodes.get(keyOf(issue));
    if (seen.has(node.key) || issue.parent_key === undefined) continue;
    const home = issue.parent_id != null && issueKeys.has(`i${issue.parent_id}`) ? `i${issue.parent_id}` : `p${issue.project_id}`;
    rehang(node, home);
  }
  // Was dann noch fehlt, hängt an sein Projekt.
  for (const issue of issues) {
    const node = nodes.get(keyOf(issue));
    if (!seen.has(node.key)) rehang(node, `p${issue.project_id}`);
  }
  for (const node of nodes.values()) {
    if (!seen.has(node.key)) rehang(node, rootKey);
  }
}

// Ohne Rekursion, damit auch sehr tiefe Ketten funktionieren.
function markOpenBelow(nodes, rootKey) {
  const order = [];
  const stack = [rootKey];
  while (stack.length) {
    const key = stack.pop();
    order.push(key);
    for (const child of nodes.get(key).children) stack.push(child);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const node = nodes.get(order[i]);
    if (!node.parent) continue;
    if (staysVisible(node) || node.openBelow) nodes.get(node.parent).openBelow = true;
  }
}

// Ein Ticket, das auch ohne „Erledigte zeigen“ in der Karte steht: ein offenes,
// und jedes mit ungespeicherter Änderung – was noch gespeichert werden soll,
// verschwindet nicht unter der Hand (etwa beim Erledigen).
const staysVisible = (node) => node.kind === 'issue' && (!node.data.closed || node.state != null);

// Kinder eines Knotens, wie sie in der Karte erscheinen. Ohne showClosed
// entfällt ein erledigtes Ticket, außer es ist ungespeichert geändert oder
// unter ihm hängt noch eines, das stehen bleibt.
export function visibleChildren(tree, key, { showClosed }) {
  const node = tree.nodes.get(key);
  if (!node) return [];
  if (showClosed) return [...node.children];
  return node.children.filter((childKey) => {
    const child = tree.nodes.get(childKey);
    return child.kind === 'project' || staysVisible(child) || child.openBelow;
  });
}

// Alle Knoten unter einem Knoten, von oben nach unten (ohne ihn selbst).
export function descendants(tree, key) {
  const out = [];
  const stack = [...(tree.nodes.get(key)?.children ?? [])].reverse();
  while (stack.length) {
    const current = stack.pop();
    out.push(current);
    const children = tree.nodes.get(current).children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}

// Liegt key irgendwo unter ancestorKey?
export function isDescendant(tree, key, ancestorKey) {
  let current = tree.nodes.get(key)?.parent;
  while (current) {
    if (current === ancestorKey) return true;
    current = tree.nodes.get(current)?.parent;
  }
  return false;
}

// Abstand zur Wurzel.
export function depthOf(tree, key) {
  let depth = 0;
  let current = tree.nodes.get(key)?.parent;
  while (current) {
    depth += 1;
    current = tree.nodes.get(current)?.parent;
  }
  return depth;
}

// Projekt eines Knotens: bei Projektknoten das Projekt selbst.
export function projectIdOf(tree, key) {
  const node = tree.nodes.get(key);
  if (!node) return null;
  return node.kind === 'project' ? node.id : node.data.project_id;
}

// Das Projekt eines Tickets, wenn es nicht das seines Elternknotens ist
// (Ticket eines Unterprojekts unter einem Ticket des Hauptprojekts), sonst null.
// Solche Tickets tragen in der Karte den Projektnamen als Etikett.
export function foreignProject(tree, key) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue' || !node.parent) return null;
  const own = node.data.project_id ?? null;
  return own != null && own !== projectIdOf(tree, node.parent) ? own : null;
}

// Unteraufgaben, die das Projekt wechseln, wenn key es tut. Redmine nimmt
// eine Unteraufgabe mit, solange sie im selben Projekt liegt wie ihr
// Oberticket; die Kette endet am ersten Ticket eines anderen Projekts.
// data.follows (aus der Auflage) sagt das genauer als der Projektvergleich.
export function carriedAlong(tree, key) {
  const start = tree.nodes.get(key);
  if (!start || start.kind !== 'issue') return [];
  const follows = (node, parent) => node.kind === 'issue'
    && (node.data.follows ?? node.data.project_id === parent.data.project_id);
  const out = [];
  const stack = [];
  const push = (parent) => {
    for (let i = parent.children.length - 1; i >= 0; i--) {
      const child = tree.nodes.get(parent.children[i]);
      if (follows(child, parent)) stack.push(child);
    }
  };
  push(start);
  while (stack.length) {
    const node = stack.pop();
    out.push(node.key);
    push(node);
  }
  return out;
}
