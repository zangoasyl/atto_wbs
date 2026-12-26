// Was die Person in der Karte tun darf. Die Oberfläche sperrt damit, was der
// Server ohnehin ablehnen würde, und nennt den Grund (Übersetzungsschlüssel).
// Maßgeblich bleibt die Prüfung auf dem Server.

import { descendants, isDescendant, projectIdOf, carriedAlong } from './tree.js';

const OK = { ok: true };
const no = (reason) => ({ ok: false, reason });

// In einer Gruppen-Sicht (model/regroup.js) lassen sich Hierarchie und Anordnung nicht ändern.
export const GROUPED = Object.freeze({ ok: false, reason: 'rules.grouped' });

const projectOf = (payload, id) => payload.projects.find((project) => project.id === id);

// Gilt das Recht im Projekt, bei auf Tracker beschränkten Rechten auch für
// diesen Tracker?
function allowed(project, permission, trackerId) {
  if (!project || !project.perms[permission]) return false;
  const limit = project.limits?.[permission];
  return !limit || limit.includes(trackerId);
}

// Darf die Person die Felder dieses Tickets ändern? Neue Tickets gehören ihr.
function editable(payload, node) {
  if (node.state === 'new') return true;
  const project = projectOf(payload, node.data.project_id);
  return allowed(project, 'edit', node.data.tracker_id)
    || (allowed(project, 'edit_own', node.data.tracker_id) && node.data.author_id === payload.user?.id);
}

// Gibt es überhaupt etwas zu bearbeiten? Sonst bleibt die Karte reine Ansicht.
export function canEditAnything(payload) {
  return payload.projects.some((project) => {
    const { add, edit, edit_own: editOwn, delete: del } = project.perms ?? {};
    return !project.closed && Boolean(add || edit || editOwn || del);
  });
}

// Darf die Person in dieser Karte überhaupt irgendwo ein Ticket anlegen?
export function canCreateAnything(payload) {
  return payload.projects.some((project) => !project.closed && Boolean(project.perms?.add) && Boolean(project.trackers?.length));
}

export function canCreateUnder(tree, payload, parentKey) {
  const parent = tree.nodes.get(parentKey);
  if (!parent || parent.removed) return no('rules.removed');
  const project = projectOf(payload, projectIdOf(tree, parentKey));
  if (project?.closed) return no('rules.closed');
  if (!project?.perms.add || !project.trackers?.length) return no('rules.no_add');
  if (parent.kind === 'issue' && !project.perms.subtasks) return no('rules.no_subtasks');
  return OK;
}

export function canRename(tree, payload, key) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue') return no('rules.is_project');
  if (node.removed) return no('rules.removed');
  return editable(payload, node) ? OK : no('rules.no_edit');
}

// Lässt sich dieses Ticket überhaupt ziehen? Ob ein bestimmtes Ziel taugt,
// sagt canMove.
export function canDrag(tree, payload, key) {
  return canRename(tree, payload, key);
}

export function canDelete(tree, payload, key) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue') return no('rules.is_project');
  if (node.removed) return no('rules.removed');
  if (node.state === 'new') return OK;
  const deletable = (item) => item.state === 'new'
    || allowed(projectOf(payload, item.data.project_id), 'delete', item.data.tracker_id);
  if (!deletable(node)) return no('rules.no_delete');
  // Redmine löscht Unteraufgaben mit; attoWBS tut das nur, wenn die Person
  // jede davon auch selbst löschen dürfte.
  const below = descendants(tree, key).map((childKey) => tree.nodes.get(childKey));
  return below.every(deletable) ? OK : no('rules.no_delete_below');
}

// Darf key unter targetKey gehängt werden?
export function canMove(tree, payload, key, targetKey) {
  const node = tree.nodes.get(key);
  const target = tree.nodes.get(targetKey);
  if (!node || node.kind !== 'issue') return no('rules.is_project');
  if (!target || node.removed || target.removed) return no('rules.removed');
  if (key === targetKey) return no('rules.self');
  if (isDescendant(tree, targetKey, key)) return no('rules.own_descendant');
  if (node.parent === targetKey) return no('rules.same_parent');
  if (!editable(payload, node)) return no('rules.no_edit');

  const project = projectOf(payload, projectIdOf(tree, targetKey));
  if (project?.closed) return no('rules.closed');
  if (project?.id !== node.data.project_id && !project?.perms.add) return no('rules.no_add_target');
  // Redmine verlangt „Unteraufgaben verwalten“ im Zielprojekt, sobald sich
  // das Oberticket ändert – auch beim Lösen vom bisherigen Oberticket.
  const hadParent = tree.nodes.get(node.parent)?.kind === 'issue' || node.extParent != null;
  if ((target.kind === 'issue' || hadParent) && !project?.perms.subtasks) return no('rules.no_subtasks');
  return OK;
}

// Lässt sich das Ticket von seinem Oberticket außerhalb der Karte lösen?
export function canDetach(tree, payload, key) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue') return no('rules.is_project');
  if (node.removed) return no('rules.removed');
  if (node.extParent == null) return no('rules.no_outside_parent');
  if (!editable(payload, node)) return no('rules.no_edit');
  const project = projectOf(payload, node.data.project_id);
  if (project?.closed) return no('rules.closed');
  // Redmine verlangt „Unteraufgaben verwalten“, sobald sich das Oberticket ändert.
  return project?.perms.subtasks ? OK : no('rules.no_subtasks');
}

// Tracker für ein neues Ticket unter parentKey: der des Obertickets, wenn er
// im Projekt erlaubt ist, sonst der erste erlaubte.
export function defaultTracker(tree, payload, parentKey) {
  const parent = tree.nodes.get(parentKey);
  const trackers = projectOf(payload, projectIdOf(tree, parentKey))?.trackers ?? [];
  if (parent?.kind === 'issue' && trackers.includes(parent.data.tracker_id)) return parent.data.tracker_id;
  return trackers[0] ?? null;
}

// Wechselt das Ticket beim Umhängen das Projekt? Liefert dann das alte und
// neue Projekt und alle Tickets, die mitwechseln.
export function movesProject(tree, key, targetKey) {
  const from = projectIdOf(tree, key);
  const to = projectIdOf(tree, targetKey);
  if (from == null || to == null || from === to) return null;
  return { from, to, issues: [key, ...carriedAlong(tree, key)] };
}
