// Umgruppieren: dieselben Tickets statt nach Hierarchie nach einem Feld
// geordnet. Um die Mitte der Sicht stehen künstliche Gruppenknoten, darunter
// flach die Tickets. Die Gruppen folgen der Legende des Feldes (view/coloring.js).
import { colorScale } from '../view/coloring.js';
import { makeView } from './viewtree.js';

export const GROUP_MODES = ['fixed_version_id', 'assigned_to_id', 'status_id', 'tracker_id', 'priority_id'];
// Diese Felder kennen alle ihre Werte: Auch leere Gruppen stehen da, damit man hineinziehen kann.
const KEEP_EMPTY = new Set(['status_id', 'tracker_id', 'priority_id']);

// Zeilen je Spalte für die Tickets einer Gruppe: bis zehn in einer Spalte, darüber ein Block,
// der breiter als hoch wächst – 100 Tickets stehen in 6 Spalten zu 18, 500 in 13 zu 39.
export const gridRows = (count) => Math.max(10, Math.ceil(Math.sqrt(3 * Math.max(0, Number(count) || 0))));

// Schlüssel der Gruppenknoten: g:<Feld>:<Wert|none>. Sie gibt es nur in der Sicht, nicht im Baum.
export const isGroupKey = (key) => typeof key === 'string' && key.startsWith('g:');

// Tickets nach Nummer, neue (ohne Nummer) zuletzt in der Reihenfolge ihres Anlegens.
function byNumber(a, b) {
  if ((a.id == null) !== (b.id == null)) return a.id == null ? 1 : -1;
  if (a.id != null) return a.id - b.id;
  return (Number(String(a.key).slice(1)) || 0) - (Number(String(b.key).slice(1)) || 0);
}

// groupView({ tree, issues, field, payload, t, rootKey }) → View (wie model/viewtree.js)
//   issues   Schlüssel der Tickets, die gruppiert werden (was die Sicht gerade zeigt)
//   field    eines aus GROUP_MODES
//   rootKey  Mitte der Sicht: das Projekt oder der Knoten eines Fokus-Asts; sie gehört zu keiner Gruppe
// Gruppenknoten: { key, kind: 'group', parent: rootKey, children, data: { field, value: Nummer|null, name, count } }
export function groupView({ tree, issues, field, payload, t, rootKey = tree.rootKey }) {
  const seen = new Set([rootKey]);
  const members = [];
  for (const key of issues) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== 'issue' || seen.has(key)) continue;
    seen.add(key);
    members.push(node);
  }
  members.sort(byNumber);

  const scale = colorScale(field, payload, members.map((node) => node.data));
  const none = () => ({ value: null, name: t('legend_none'), list: [] });
  const groups = new Map(scale.entries.map((entry) => [entry.key, entry.label == null ? none() : { value: entry.value, name: entry.label, list: [] }]));
  for (const node of members) {
    let entry = scale.keyOf(node.data);
    // Neue Tickets ohne Status und Werte, die die Karte nicht kennt, stehen unter „ohne“ – ganz hinten.
    if (entry == null || !groups.has(entry)) entry = 'none';
    if (!groups.has(entry)) groups.set(entry, none());
    groups.get(entry).list.push(node.key);
  }

  const nodes = new Map();
  const parents = new Map([[rootKey, null]]);
  const kids = new Map();
  const order = [rootKey];
  const top = [];
  for (const [entry, group] of groups) {
    if (!group.list.length && (entry === 'none' || !KEEP_EMPTY.has(field))) continue;
    const key = `g:${field}:${entry}`;
    nodes.set(key, {
      key, kind: 'group', id: null, parent: rootKey, children: group.list,
      data: { field, value: group.value, name: group.name, count: group.list.length },
      state: null, removed: false, held: null,
    });
    top.push(key);
    parents.set(key, rootKey);
    kids.set(key, group.list);
    order.push(key);
    for (const member of group.list) {
      parents.set(member, key);
      kids.set(member, []);
      order.push(member);
    }
  }
  kids.set(rootKey, top);
  return makeView({ rootKey, parents, kids, order, nodeOf: (key) => nodes.get(key) ?? tree.nodes.get(key) });
}
