// Die Auflage: alle ungespeicherten Änderungen über dem geladenen Stand.
//
// Eine Auflage ist ein unveränderliches Objekt aus reinem JSON:
//   edits    { [key]: { [feld]: wert } }   geänderte Felder bestehender Tickets;
//                                          'parent' ist der Schlüssel des neuen Elternknotens
//   created  { [key]: { parent, subject, tracker_id, … } }   neue Tickets (Schlüssel n1, n2, …)
//   deleted  [key]                         gelöschte Tickets; alles darunter ist mitgemeint
//   held     { [key]: { status, … } }      Ergebnis des letzten Speicherns, solange unerledigt
//   detailBase { [key]: { [feld]: wert } } der geladene Wert geänderter Detail-Felder
//                                          (Beschreibung, benutzerdefinierte Felder): Sie stehen
//                                          nicht in den Kartendaten, der Server braucht ihn für
//                                          die Konfliktprüfung
//   doomed   { [key]: { updated_on, mark?, project_id?, row? } }
//                                          jedes bestehende Ticket, dessen Löschen die Person entschieden hat – das gelöschte,
//                                          alles, was sie darunter sah, und was sie darunter gezogen hatte –, mit dem Stand, in dem
//                                          sie es dabei vor sich hatte (siehe doomOf). Nur was hier steht, geht je in einen
//                                          Löschauftrag (toRequest), und immer mit diesem Stand; wer seither geändert hat,
//                                          entscheidet der Server. Zeigt die Karte mehr als gelöscht, weil ein neuer Stand es
//                                          so ergibt, ist das ein Konflikt, über den die Person entscheidet (siehe settleDoomed)
//   doomed_old  [key]: nur in einem Entwurf bis 1.1.2, bis er auf einem Stand liegt (siehe loadedDoomed)
//   shelved  { [key]: { status, fields } } der offene Konflikt um geänderte Felder eines Tickets, das zum Löschen
//                                          vorgemerkt ist: In held steht dann das Ergebnis des Löschens. Wird es
//                                          wiederhergestellt, gilt der Konflikt wieder
//   seq      Zähler für neue Schlüssel
//
// Das Projekt eines Tickets steht nie in der Auflage. Es ergibt sich aus dem
// Elternknoten, so wie Redmine es beim Speichern hält: Ein umgehängtes oder
// neues Ticket nimmt das Projekt seines neuen Obertickets, und Unteraufgaben
// wandern mit, solange sie im Projekt ihres Obertickets lagen.
//
// Jeder Befehl liefert eine neue Auflage und lässt die alte unberührt.

import { buildTree, descendants, isDescendant, depthOf, projectIdOf } from './tree.js';
import { defaultTracker } from './rules.js';
import { rebaseLayout } from './arrange.js';
import { rebaseDecor } from './decor.js';
import { rebaseFrames } from './frames.js';
import { isDetailField, isCustomField, customId, sameValue } from './fields.js';

// Reihenfolge der Felder in Änderungsliste und Anfrage.
const FIELD_ORDER = [
  'subject', 'description', 'tracker_id', 'status_id', 'priority_id', 'assigned_to_id',
  'fixed_version_id', 'start_date', 'due_date', 'estimated_hours', 'done_ratio',
];

export function emptyOverlay() {
  return { edits: {}, created: {}, deleted: [], held: {}, layout: {}, decor: {}, frames: {}, frameSeq: 0, detailBase: {}, seq: 0 };
}

// true, wenn es nichts zu speichern gibt.
export function isEmpty(overlay) {
  return Object.keys(overlay.edits).length === 0
    && Object.keys(overlay.created).length === 0
    && overlay.deleted.length === 0;
}

// Die Einträge in doomed ändern sich nie, sie werden nur ersetzt: Es können Tausende sein, und jeder Schritt im Verlauf
// trägt sie.
const copy = ({ doomed, ...overlay }) => {
  const draft = structuredClone(overlay);
  draft.detailBase ??= {}; // Entwürfe aus früheren Fassungen kennen das Feld nicht
  if (doomed) draft.doomed = { ...doomed };
  return draft;
};
const isNew = (key) => key[0] === 'n';
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const same = sameValue;

// Die geänderten Felder in fester Reihenfolge: Kernfelder, dann benutzerdefinierte nach Nummer.
const fieldNames = (edit) => [
  ...FIELD_ORDER.filter((field) => field in edit),
  ...Object.keys(edit).filter(isCustomField).sort((a, b) => customId(a) - customId(b)),
];

// Der geladene Wert eines geänderten Feldes.
const baseValue = (overlay, issue, key, field) => (isDetailField(field)
  ? overlay.detailBase?.[key]?.[field] ?? null
  : issue[field] ?? null);

// Grundlagen ohne zugehörige Änderung fallen weg.
//   payload  der geladene Stand, wenn der Befehl ändert, was gelöscht ist: Dann wird nachgezogen, worüber entschieden ist
//   before   was die Karte vor dem Befehl als gelöscht zeigte (removedKeys), wenn er dazu etwas hinzufügen kann (siehe settleDoomed)
//   fresh    kein Befehl: Es ist ein neuer Stand
function tidy(draft, payload = null, before = null, fresh = false) {
  for (const [key, bases] of Object.entries(draft.detailBase)) {
    for (const field of Object.keys(bases)) {
      if (draft.edits[key]?.[field] === undefined) delete bases[field];
    }
    if (!Object.keys(bases).length) delete draft.detailBase[key];
  }
  shelve(draft);
  if (payload) settleDoomed(draft, payload, before, fresh);
  if (draft.doomed && !Object.keys(draft.doomed).length) delete draft.doomed;
  return draft;
}

// An einem Ticket, das zum Löschen vorgemerkt ist, steht in held das Ergebnis des Löschens. Ein Konflikt um seine
// geänderten Felder wartet solange beiseite – sonst wäre er mit dem Löschen vergessen, und nach dem Wiederherstellen
// überschriebe das Speichern den fremden Wert still.
function shelve(draft) {
  const shelved = { ...draft.shelved };
  for (const key of draft.deleted) {
    if (draft.held[key]?.status !== 'conflict' || !draft.held[key].fields) continue;
    shelved[key] = draft.held[key];
    delete draft.held[key];
  }
  for (const key of Object.keys(shelved)) {
    if (draft.deleted.includes(key)) continue;
    if (draft.edits[key]) draft.held[key] ??= shelved[key];
    delete shelved[key];
  }
  if (Object.keys(shelved).length) draft.shelved = shelved;
  else delete draft.shelved;
}

// Geladene Tickets nach Schlüssel; je Datenstand einmal aufgebaut.
const indexes = new WeakMap();
function indexOf(payload) {
  let index = indexes.get(payload);
  if (!index) {
    index = new Map(payload.issues.map((issue) => [`i${issue.id}`, issue]));
    indexes.set(payload, index);
  }
  return index;
}

// Baum des geladenen Stands ohne Auflage; je Datenstand einmal aufgebaut.
const baseTrees = new WeakMap();
function baseTreeOf(payload) {
  let tree = baseTrees.get(payload);
  if (!tree) {
    tree = buildTree(payload);
    baseTrees.set(payload, tree);
  }
  return tree;
}

// Elternknoten eines Tickets im geladenen Stand.
function baseParentKey(payload, issue) {
  const parentKey = `i${issue.parent_id}`;
  return issue.parent_id != null && indexOf(payload).has(parentKey) ? parentKey : `p${issue.project_id}`;
}

// Wo das Ticket im geladenen Stand hängt, als Bezug für Vergleiche: wie
// baseParentKey, nur dass ein Oberticket außerhalb der Karte als 'x<Nummer>'
// erscheint. So unterscheidet sich „oberstes Ticket im Projekt“ davon – und
// ein Ticket lässt sich von einem Oberticket außerhalb lösen.
function baseParentRef(payload, issue) {
  if (issue.parent_id != null && !indexOf(payload).has(`i${issue.parent_id}`)) return `x${issue.parent_id}`;
  return baseParentKey(payload, issue);
}

// Liegt das Ticket im geladenen Stand im Projekt seines Obertickets?
function inParentProject(payload, issue) {
  const parent = issue.parent_id != null ? indexOf(payload).get(`i${issue.parent_id}`) : null;
  return Boolean(parent) && parent.project_id === issue.project_id;
}

// Projekt jedes Tickets nach den Regeln oben. Liefert eine Funktion
// key => { projectId, follows }; follows sagt, ob das Projekt vom
// Elternknoten bestimmt wird.
function projectResolver(payload, overlay) {
  const index = indexOf(payload);
  const known = new Map();
  const parentOf = (key) => {
    if (isNew(key)) return overlay.created[key]?.parent ?? null;
    const issue = index.get(key);
    if (!issue) return null;
    const moved = overlay.edits[key]?.parent;
    if (moved !== undefined) return moved;
    return inParentProject(payload, issue) ? `i${issue.parent_id}` : null;
  };
  const own = (key) => (key[0] === 'p' ? Number(key.slice(1)) : index.get(key)?.project_id ?? null);

  const resolve = (key) => {
    const chain = [];
    let current = key;
    let projectId = null;
    // Die Kette der bestimmenden Elternknoten hinauf, bis ein Projekt feststeht.
    while (current != null) {
      if (known.has(current)) { projectId = known.get(current); break; }
      const parent = current[0] === 'p' || chain.includes(current) ? null : parentOf(current);
      if (parent == null || !(parent[0] === 'p' || index.has(parent) || parent in overlay.created)) {
        projectId = own(current);
        known.set(current, projectId);
        break;
      }
      chain.push(current);
      current = parent;
    }
    for (const item of chain) known.set(item, projectId ?? own(item));
    return known.get(key);
  };

  return (key) => ({ projectId: resolve(key), follows: key[0] !== 'p' && parentOf(key) != null });
}

// Die Tickets der Karte mit allen ungespeicherten Änderungen:
// { …Ticket, key, parent_key?, follows, state: null|'new'|'changed'|'deleted', changed: [feld], held }
export function effectiveIssues(payload, overlay) {
  const projectOf = projectResolver(payload, overlay);
  const deleted = new Set(overlay.deleted);
  const issues = payload.issues.map((issue) => {
    const key = `i${issue.id}`;
    const edit = overlay.edits[key] ?? {};
    const { projectId, follows } = projectOf(key);
    const item = { ...issue, key, follows, state: null, changed: Object.keys(edit), held: overlay.held[key] ?? null };
    for (const [field, value] of Object.entries(edit)) {
      if (field === 'parent') item.parent_key = value;
      else item[field] = value;
    }
    if ('status_id' in edit) item.closed = Boolean(payload.statuses?.[edit.status_id]?.closed);
    if (projectId != null && projectId !== issue.project_id) {
      item.project_id = projectId;
      item.changed.push('project_id');
    }
    if (item.changed.length) item.state = 'changed';
    if (deleted.has(key)) item.state = 'deleted';
    return item;
  });

  for (const [key, created] of Object.entries(overlay.created)) {
    const { parent, ...fields } = created;
    issues.push({
      id: null, parent_id: null, status_id: null, priority_id: null, assigned_to_id: null,
      fixed_version_id: null, start_date: null, due_date: null, estimated_hours: null,
      done_ratio: 0, updated_on: null, author_id: payload.user?.id ?? null, closed: false,
      ...fields,
      key, parent_key: parent, project_id: projectOf(key).projectId, follows: true,
      state: 'new', changed: [], held: overlay.held[key] ?? null,
    });
  }
  return issues;
}

// Setzt ein Feld in einem Entwurf. Entspricht der Wert dem geladenen Stand,
// verschwindet die Änderung. Bei Detail-Feldern ist loaded der geladene Wert;
// er wird beim ersten Ändern zur Grundlage.
function setEdit(draft, payload, key, field, value, loaded) {
  if (isNew(key)) {
    if (draft.created[key]) draft.created[key][field] = value;
    return;
  }
  const issue = indexOf(payload).get(key);
  if (!issue) return;
  let base;
  if (field === 'parent') {
    base = baseParentRef(payload, issue);
  } else if (isDetailField(field)) {
    const bases = draft.detailBase[key] ?? {};
    if (!(field in bases)) {
      if (loaded === undefined) return; // ohne geladenen Wert lässt sich nichts vergleichen
      bases[field] = loaded ?? null;
      draft.detailBase[key] = bases;
    }
    base = bases[field];
  } else {
    base = issue[field];
  }
  const edit = draft.edits[key] ?? {};
  if (same(base, value)) delete edit[field];
  else edit[field] = value;
  if (Object.keys(edit).length) draft.edits[key] = edit;
  else delete draft.edits[key];
}

// Legt ein neues Ticket unter parentKey an. Liefert { overlay, key }.
export function createIssue(overlay, tree, payload, parentKey, subject = '') {
  const draft = copy(overlay);
  draft.seq += 1;
  const key = `n${draft.seq}`;
  draft.created[key] = { parent: parentKey, subject, tracker_id: defaultTracker(tree, payload, parentKey) };
  return { overlay: draft, key };
}

export function setField(overlay, payload, key, field, value, loaded) {
  return setFields(overlay, payload, [key], field, value, { bases: { [key]: loaded } });
}

// Setzt ein Feld für mehrere Tickets in einem Schritt. bases: der geladene
// Wert je Ticket, nötig bei Detail-Feldern.
export function setFields(overlay, payload, keys, field, value, { bases = {} } = {}) {
  const draft = copy(overlay);
  for (const key of keys) {
    setEdit(draft, payload, key, field, value, bases[key]);
    settle(draft, key, [field]);
  }
  return tidy(draft);
}

// Eine neue Eingabe erledigt, was vom letzten Speichern am Ticket hängen blieb –
// außer einem Konflikt um andere Felder: Der bleibt, bis die Person ihn
// entscheidet (sonst setzte sich mein Wert still gegen den fremden durch).
function settle(draft, key, fields) {
  const held = draft.held[key];
  if (held?.status === 'conflict' && held.fields) {
    const rest = Object.fromEntries(Object.entries(held.fields).filter(([name]) => !fields.includes(name)));
    if (Object.keys(rest).length) {
      draft.held[key] = { ...held, fields: rest };
      return;
    }
  }
  delete draft.held[key];
}

// Hängt key unter targetKey. Unzulässiges (sich selbst, eigener Nachfahre,
// Projektknoten) ändert nichts; ob die Person es darf, prüft rules.js.
export function moveNode(overlay, tree, payload, key, targetKey) {
  const node = tree.nodes.get(key);
  const target = tree.nodes.get(targetKey);
  if (!node || !target || node.kind !== 'issue' || key === targetKey || isDescendant(tree, targetKey, key)) return overlay;

  const draft = copy(overlay);
  setEdit(draft, payload, key, 'parent', targetKey);
  settle(draft, key, ['parent_id', 'project_id']);
  fixTrackers(draft, tree, payload, key, targetKey);
  return pulledOut(draft, payload);
}

// Wer ein Ticket umhängt, um dessen Löschen es in einem Konflikt geht, hat darüber entschieden.
const pulledOut = (draft, payload) => (draft.deleted.length ? tidy(draft, payload) : draft);

// Löst ein Ticket von seinem Oberticket außerhalb der Karte: Es bleibt, wo es
// in der Karte hängt (am Projektknoten), ist danach aber oberstes Ticket.
export function detachNode(overlay, tree, payload, key) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue' || node.extParent == null) return overlay;
  const draft = copy(overlay);
  setEdit(draft, payload, key, 'parent', node.parent);
  settle(draft, key, ['parent_id', 'project_id']);
  return pulledOut(draft, payload);
}

// Neue Tickets brauchen einen Tracker, den ihr Projekt erlaubt. Nach einem
// Umzug in ein anderes Projekt bekommen sie notfalls den des neuen Obertickets.
function fixTrackers(draft, tree, payload, key, targetKey) {
  const projectId = projectIdOf(tree, targetKey);
  if (projectId === projectIdOf(tree, key)) return;
  const allowed = payload.projects.find((project) => project.id === projectId)?.trackers ?? [];
  const preferred = tree.nodes.get(targetKey).data.tracker_id;
  const fallback = allowed.includes(preferred) ? preferred : allowed[0] ?? null;
  for (const item of [key, ...descendants(tree, key)]) {
    const created = draft.created[item];
    if (created && tree.nodes.get(item).data.follows && !allowed.includes(created.tracker_id)) created.tracker_id = fallback;
  }
}

// Markiert ein Ticket zum Löschen. Ein neues Ticket verschwindet einfach.
//   payload  der geladene Stand: So, wie er das Ticket und alles darunter zeigt, hat die Person es bei ihrer
//            Entscheidung vor sich. Was davon schon vorher zum Löschen vorgemerkt war, behält seinen älteren Stand – hat
//            seither jemand etwas daran geändert, meldet es der Server. Worüber noch nicht entschieden ist (more, siehe
//            settleDoomed), bleibt offen, auch wenn jetzt das Ticket darüber gelöscht wird.
export function deleteNode(overlay, tree, key, payload) {
  const node = tree.nodes.get(key);
  if (!node || node.kind !== 'issue' || node.removed) return overlay;

  const draft = copy(overlay);
  if (node.state === 'new') {
    dropCreated(draft, tree, key, 'delete');
  } else {
    const below = descendants(tree, key);
    draft.deleted = draft.deleted.filter((item) => !below.includes(item));
    for (const item of below) {
      if (draft.created[item] && !isNew(tree.nodes.get(item).parent)) dropCreated(draft, tree, item, 'delete');
    }
    draft.deleted.push(key);
    for (const item of below) if (draft.held[item] && !draft.held[item].fields) delete draft.held[item]; // es galt ihrem eigenen Löschen
  }
  shelve(draft);
  delete draft.held[key];
  draft.doomed ??= {};
  for (const item of payload ? [key, ...descendants(tree, key)] : []) {
    const open = tree.nodes.get(item).removed && !draft.doomed[item];
    if (indexOf(payload).has(item) && !open) draft.doomed[item] ??= doomOf(indexOf(payload).get(item), payload.journal_mark);
  }
  return tidy(draft, payload);
}

// Entfernt ein neues Ticket samt neuen Unteraufgaben. Bestehende Tickets
// darunter werden mitgelöscht ('delete') oder an ihren alten Platz
// zurückgehängt ('revert').
function dropCreated(draft, tree, key, existingBelow) {
  const stack = [key];
  while (stack.length) {
    const current = stack.pop();
    const node = tree.nodes.get(current);
    if (!node) continue;
    if (node.state === 'new') {
      delete draft.created[current];
      delete draft.held[current];
      stack.push(...node.children);
    } else if (existingBelow === 'delete') {
      delete draft.edits[current];
      delete draft.held[current];
      if (!draft.deleted.includes(current)) draft.deleted.push(current);
    } else if (draft.edits[current]) {
      delete draft.edits[current].parent;
      if (!Object.keys(draft.edits[current]).length) delete draft.edits[current];
    }
  }
}

// Nimmt das Löschen zurück – für eines oder mehrere. Was darunter hing oder darunter gezogen war, wird dann auch nicht
// mehr gelöscht. payload: der geladene Stand.
export function restoreNode(overlay, keys, payload) {
  const draft = copy(overlay);
  const back = new Set([keys].flat());
  draft.deleted = draft.deleted.filter((item) => !back.has(item));
  for (const key of back) delete draft.held[key];
  return tidy(draft, payload);
}

// Lässt sich dieser Eintrag der Änderungsliste einzeln verwerfen? Nicht,
// wenn das Ticket dadurch unter einen eigenen Nachfahren geriete.
export function canDiscard(overlay, tree, payload, change) {
  if (change.kind !== 'update' || overlay.edits[change.key]?.parent === undefined) return { ok: true };
  const home = baseParentKey(payload, indexOf(payload).get(change.key));
  return isDescendant(tree, home, change.key) ? { ok: false, reason: 'rules.discard_blocked' } : { ok: true };
}

// Gibt es, was ein Eintrag der Änderungsliste nennt, noch? Eine Liste kann veraltet sein: Mit einem neuen Ticket
// verschwinden auch die neuen darunter.
const stillPending = (overlay, { kind, key }) => (kind === 'create' ? key in overlay.created
  : kind === 'delete' ? overlay.deleted.includes(key) : key in overlay.edits);

// Verwirft einen Eintrag der Änderungsliste (siehe pendingChanges). Ein veralteter Eintrag ändert nichts.
export function discardChange(overlay, tree, payload, change) {
  if (!stillPending(overlay, change) || !canDiscard(overlay, tree, payload, change).ok) return overlay;
  const before = removedKeys(payload, tree);
  const draft = copy(overlay);
  if (change.kind === 'create') dropCreated(draft, tree, change.key, 'revert');
  else if (change.kind === 'delete') draft.deleted = draft.deleted.filter((item) => item !== change.key);
  else delete draft.edits[change.key];
  delete draft.held[change.key];
  return tidy(draft, payload, before);
}

// Konflikt: meinen Wert beim nächsten Speichern durchsetzen. Bei Detail-
// Feldern wird der fremde Wert zur neuen Grundlage – sonst meldete der Server
// denselben Konflikt wieder. (Kernfelder bringt der neu geladene Stand mit.)
// Ein strittiges Löschen (payload: der geladene Stand) gilt ab jetzt auch für das, worum es in dem Konflikt geht – genau
// für die Tickets, die er der Person nennt (disputeOf), in dem Stand, in dem er sie zeigt (issues, auch für Tickets, die
// die Karte nicht lädt). Was er nicht nennt, behält den Stand, in dem die Person es sah: Hat daran jemand etwas geändert,
// hat sie es noch nicht erfahren. Ein Konflikt um geänderte Felder des Tickets bleibt davon unberührt (shelved).
export function resolveMine(overlay, key, payload) {
  const draft = copy(overlay);
  if (draft.deleted.includes(key)) {
    draft.doomed ??= {};
    const held = draft.held[key] ?? {};
    delete draft.held[key];
    const index = indexOf(payload);
    const tree = treeWith(payload, overlay);
    const shown = new Map((held.issues ?? []).map((issue) => [`i${issue.id}`, issue]));
    for (const { key: item, as } of disputeOf(key, held)) {
      if (as === 'away' || !(shown.has(item) || index.has(item))) continue;
      const now = shown.has(item) ? doomOf(shown.get(item), held.mark) : doomOf(index.get(item), payload.journal_mark);
      // Hat sie es inzwischen in einem neueren Stand entschieden (ein anderer Konflikt nannte es auch), gilt der.
      if (!(draft.doomed[item]?.mark > now.mark)) draft.doomed[item] = now;
      if (index.has(item) && !tree.nodes.get(item).removed) draft.doomed[item].beside = workOn(draft, item);
    }
    return tidy(draft, payload);
  }
  const edit = draft.edits[key];
  for (const [field, detail] of Object.entries(overlay.held[key]?.fields ?? {})) {
    if (!isDetailField(field) || edit?.[field] === undefined) continue;
    const theirs = detail?.theirs ?? null;
    if (same(edit[field], theirs)) delete edit[field];
    else (draft.detailBase[key] ??= {})[field] = theirs;
  }
  if (edit && !Object.keys(edit).length) delete draft.edits[key];
  delete draft.held[key];
  return tidy(draft);
}

// Worum es in einem Konflikt um ein Löschen geht. Aus dieser EINEN Liste kommt, was die Person liest (describe.js), und
// was „Trotzdem löschen“ entscheidet (resolveMine): Entschieden wird nichts, was nicht dasteht.
//   held  itself, changed, unseen, gone  was der Server nennt (ChangeApplier#conflict_about); auf einen Auftrag ohne gesehene
//                                        Zeilen nennt er nur reason und ids
//         more                           was ein neuer Stand dazu brachte (holdUndecided)
// → [{ key, as, subject? }]  as: 'changed'  seit der Entscheidung geändert – das Ticket selbst oder eines darunter
//                                'added'    hängt darunter, und niemand hat über sein Löschen entschieden
//                                'away'     hing darunter, jetzt nicht mehr: Es bleibt; zu entscheiden ist daran nichts
//   subject  für ein Ticket, das die Karte nicht lädt
export function disputeOf(key, held) {
  const { reason, ids = [], itself = reason === 'changed', unseen = [], more = [], gone = [] } = held;
  const changed = held.changed ?? (reason === 'descendant_changed' ? ids : []);
  const added = [...new Set([...unseen, ...more])].sort((a, b) => a - b);
  const subjects = { ...held.names, ...Object.fromEntries((held.issues ?? []).map(({ id, subject }) => [id, subject])) };
  const all = (list, as) => list.map((id) => ({ key: `i${id}`, as, ...(subjects[id] === undefined ? null : { subject: subjects[id] }) }));
  return [
    ...(itself ? [{ key, as: 'changed' }] : []), ...all(changed.filter((id) => !added.includes(id)), 'changed'),
    ...all(added, 'added'), ...all(gone.filter((id) => !added.includes(id)), 'away'),
  ];
}

// Lässt sich für diesen Konflikt der fremde Stand behalten? Nicht, wenn der strittige Umzug sich nicht
// verwerfen lässt (siehe canDiscard) – sonst gälte der Konflikt als entschieden, und mein Umzug bliebe.
export function canResolveTheirs(overlay, tree, payload, key) {
  const held = overlay.held[key];
  if (!held || overlay.edits[key]?.parent === undefined) return { ok: true };
  const disputed = !held.fields || Object.keys(held.fields).some((field) => field === 'parent_id' || field === 'project_id');
  return disputed ? canDiscard(overlay, tree, payload, { kind: 'update', key }) : { ok: true };
}

// Konflikt: den fremden Stand behalten. Verworfen werden nur die strittigen
// Felder; bei einem strittigen Löschen bleibt das Ticket.
export function resolveTheirs(overlay, tree, payload, key) {
  const held = overlay.held[key];
  if (!held || !canResolveTheirs(overlay, tree, payload, key).ok) return overlay;
  const before = removedKeys(payload, tree);
  const draft = copy(overlay);
  delete draft.held[key];
  draft.deleted = draft.deleted.filter((item) => item !== key);
  const edit = draft.edits[key];
  if (!edit) return tidy(draft, payload, before);

  const fields = held.fields ? Object.keys(held.fields) : Object.keys(edit);
  for (const field of fields) {
    const name = field === 'parent_id' || field === 'project_id' ? 'parent' : field;
    delete edit[name];
  }
  if (!Object.keys(edit).length) delete draft.edits[key];
  return tidy(draft, payload, before);
}

// Knoten von oben nach unten.
function preorder(tree) {
  return [tree.rootKey, ...descendants(tree, tree.rootKey)];
}

// Der Baum mit allen ungespeicherten Änderungen.
const treeWith = (payload, overlay) => buildTree({ ...payload, issues: effectiveIssues(payload, overlay) });

// Die bestehenden Tickets, die ein Baum als gelöscht zeigt. → Set von Schlüsseln
function removedKeys(payload, tree) {
  const index = indexOf(payload);
  return new Set([...tree.nodes.values()].filter((node) => node.removed && index.has(node.key)).map((node) => node.key));
}

// Mit welchem zum Löschen vorgemerkten Ticket (deleted) geht dieses? Mit dem nächsten auf dem Weg nach oben.
function deletedWith(tree, deleted, key) {
  let current = key;
  while (current && !deleted.has(current)) current = tree.nodes.get(current)?.parent;
  return current;
}

// Trägt der Stand eine brauchbare Verlaufsmarke? (Ein älterer Server nennt keine.)
const usableMark = (mark) => Number.isInteger(mark) && mark >= 0;

// Was der Löschauftrag je Ticket vom gesehenen Stand nennt. Der Server hält jeden Wert gegen den in Redmine; was
// abweicht, braucht dort eine eigene Erklärung (lib/atto_wbs/seen_check.rb). lock_version und journal: Fassung und
// Verlaufsmarke dieses Tickets (TreeBuilder#seen_state).
export const SEEN_FIELDS = ['project_id', 'parent_id', 'subject', 'tracker_id', 'status_id', 'priority_id', 'assigned_to_id', 'fixed_version_id', 'author_id',
  'start_date', 'due_date', 'estimated_hours', 'done_ratio', 'lock_version', 'journal'];

// Der Stand, in dem die Person ein Ticket vor sich hatte, als sie sein Löschen entschied (siehe doomed):
//   updated_on        der Änderungsstempel
//   mark, project_id  die Verlaufsmarke des Stands und das Projekt, in dem das Ticket lag; fehlen, wenn der Server keine nennt
//   row               die Werte zu SEEN_FIELDS; fehlt bei einem älteren Server und im Entwurf einer älteren Fassung
//   under             unter welchem Oberticket ein neuerer Stand es zeigte, wenn unter einem anderen
//   beside            nur bei einem Ticket, das die Karte nicht unter dem gelöschten zeigt, weil sie sein Oberticket nicht
//                     lädt: Die Person hat es mit einem Konflikt entschieden (resolveMine), der es nannte
const doomOf = (issue, mark) => ({
  updated_on: issue.updated_on ?? null,
  ...(usableMark(mark) ? { mark, project_id: issue.project_id ?? null } : null),
  ...(usableMark(mark) && Array.isArray(issue.journal) ? { row: SEEN_FIELDS.map((field) => issue[field] ?? null) } : null),
});
// Was die Person an einem Ticket geändert hat, als Text zum Vergleichen (siehe beside in settleDoomed).
const workOn = (overlay, key) => JSON.stringify(overlay.edits[key] ?? null);
// Gilt die Entscheidung über ein Ticket noch, das der Baum nicht unter dem gelöschten zeigt?
const decidedBeside = (overlay, index, key) => !index.has(key) || overlay.doomed[key].beside === workOn(overlay, key);
const lastParent = (entry) => (entry?.under === undefined ? entry?.row?.[SEEN_FIELDS.indexOf('parent_id')] ?? null : entry.under);
const subjectInRow = (entry) => entry?.row?.[SEEN_FIELDS.indexOf('subject')] ?? null;

// Für den Entwurf im Browser: doomed samt den Namen seiner Werte – eine andere Fassung kann andere führen.
export const storedDoomed = (overlay) => (overlay.doomed
  ? { doomed: overlay.doomed, doomed_fields: SEEN_FIELDS, ...(overlay.doomed_old ? { doomed_old: overlay.doomed_old } : null) } : {});

// … und zurück. Ein Entwurf bis 1.1.2 führt kein doomed, sondern je gelöschtem Ticket in seinen Grundwerten (bases) dessen
// Stempel, die der Unteraufgaben (below) und die Marke. Was die Person aus dem Ast gezogen hatte, steht dort auch: Darüber
// hat sie anders entschieden – samt allem, was daran hängt. Wer worunter hängt, sagt erst der Stand: Bis dahin steht in
// doomed_old, was herausgezogen war (siehe dropPulledOut).
export function loadedDoomed(stored, bases) {
  const doomed = {};
  const pulled = new Set();
  if (isRecord(stored.doomed)) {
    const fields = Array.isArray(stored.doomed_fields) ? stored.doomed_fields : [];
    for (const [key, entry] of Object.entries(stored.doomed)) {
      if (!isRecord(entry) || entry.updated_on === undefined) continue;
      const { row, ...rest } = entry;
      const values = Array.isArray(row) ? Object.fromEntries(fields.map((name, at) => [name, row[at]])) : null;
      doomed[key] = { ...rest, ...(values ? { row: SEEN_FIELDS.map((name) => values[name] ?? null) } : null) };
    }
    if (Array.isArray(stored.doomed_old)) for (const key of stored.doomed_old) pulled.add(key);
  } else {
    for (const [key, base] of Object.entries(isRecord(bases) ? bases : {})) {
      if (!isRecord(base) || base.updated_on === undefined) continue;
      const seenAs = (stamp, project) => ({ updated_on: stamp, ...(usableMark(base.mark) ? { mark: base.mark, project_id: project ?? null } : null) });
      doomed[key] = seenAs(base.updated_on, base.seen_project);
      for (const [id, stamp] of Object.entries(isRecord(base.below) ? base.below : {})) {
        if (stored.edits[`i${id}`]?.parent === undefined) doomed[`i${id}`] ??= seenAs(stamp);
        else pulled.add(`i${id}`);
      }
    }
  }
  return Object.keys(doomed).length ? { doomed, ...(pulled.size ? { doomed_old: [...pulled] } : null) } : {};
}

// Der erste Stand zu einem Entwurf bis 1.1.2: Was unter einem Ticket hängt, das die Person herausgezogen hatte, wollte sie
// nicht mitlöschen, auch wenn dessen Stempel dabeisteht. Von einem Ticket, das der Stand nicht führt, weiß niemand, ob es
// dort hängt: Auch darüber gilt nichts als entschieden, und der Server fragt.
function dropPulledOut(draft, index) {
  if (!draft.doomed_old) return;
  const pulled = new Set(draft.doomed_old);
  const deleted = new Set(draft.deleted);
  const decided = (key) => {
    for (let item = key; index.has(item); item = `i${index.get(item).parent_id}`) {
      if (deleted.has(item)) return true;
      if (pulled.has(item)) return false;
    }
    return deleted.has(key);
  };
  draft.doomed = Object.fromEntries(Object.entries(draft.doomed).filter(([key]) => decided(key)));
  delete draft.doomed_old;
}

// Zieht nach, worüber entschieden ist (doomed), wenn sich geändert hat, was die Karte als gelöscht zeigt.
//   before  was sie davor zeigte, wenn ein Befehl der Person dazu etwas hinzufügt (sie nimmt etwa den Umzug aus einem
//           gelöschten Ast zurück): Das sieht sie und hat es damit entschieden, am Stand von jetzt. Ohne before kommt der
//           Unterschied aus einem neuen Stand – ein Umzug entfiel, weil es sein Ziel nicht mehr gibt, oder jemand hat etwas
//           darunter gehängt. Darüber hat niemand entschieden: Das Löschen wird zum Konflikt (more), und bis die Person
//           ihn löst, geht es nicht hinaus.
function settleDoomed(draft, payload, before, fresh) {
  const index = indexOf(payload);
  draft.doomed ??= {};
  dropPulledOut(draft, index);
  if (!draft.deleted.length) {
    draft.doomed = {};
    return;
  }
  const tree = treeWith(payload, draft);
  const removed = removedKeys(payload, tree);
  if (before) for (const key of removed) if (!before.has(key)) draft.doomed[key] ??= doomOf(index.get(key), payload.journal_mark);
  // Ein Ticket, das der Stand nicht (mehr) führt – über der Ladegrenze erledigt, nicht mehr sichtbar –, hing zuletzt unter
  // einem, das weiter gelöscht wird: Es gehört noch dazu. Was damit ist, sagt der Server. Ein geladenes, das nur in der
  // Karte woanders steht, gehört dazu, wenn die Person genau darüber entschieden und es seither nicht angefasst hat.
  const goesWith = hangsUnder(payload, draft, removed, removed);
  const goes = (key) => removed.has(key) || (decidedBeside(draft, index, key) && goesWith(key) !== null);
  draft.doomed = Object.fromEntries(Object.entries(draft.doomed).filter(([key]) => goes(key)).map(([key, entry]) => {
    const now = index.has(key) ? index.get(key).parent_id ?? null : lastParent(entry);
    return [key, now === lastParent(entry) ? entry : { ...entry, under: now }];
  }));
  dropSettled(draft, payload, removed, goesWith, fresh);
  holdUndecided(draft, tree, [...removed].filter((key) => !draft.doomed[key]));
}

// Ein Ticket, um das es in einem Konflikt geht, wird nicht mehr mitgelöscht: Die Person zieht es selbst heraus oder hat es
// wiederhergestellt – dann ist es dort nicht mehr strittig, und bleibt nichts zu entscheiden, entfällt der Konflikt. Oder
// ein neuer Stand (fresh) zeigt es woanders: Dann sagt der Konflikt, dass es bleibt.
function dropSettled(draft, payload, removed, goesWith, fresh) {
  const index = indexOf(payload);
  const inRedmine = hangsUnder(payload, { ...draft, edits: {} }, removed, removed);
  for (const key of draft.deleted) {
    const held = draft.held[key];
    if (held?.status !== 'conflict' || held.fields) continue;
    // Von einem Ticket, das die Karte nicht lädt, weiß sie nur, wo es zuletzt hing: Es bleibt strittig.
    const stays = (id) => index.has(`i${id}`) && goesWith(`i${id}`) === null;
    const { unseen = [], changed = [], gone = [] } = held;
    const out = [...unseen, ...changed].filter(stays);
    if (!out.length) continue;
    const away = fresh ? out.filter((id) => inRedmine(`i${id}`) === null && !gone.includes(id)) : [];
    const now = { ...held, unseen: unseen.filter((id) => !stays(id)), changed: changed.filter((id) => !stays(id)), gone: [...gone, ...new Set(away)] };
    if (away.length || held.errors || disputeOf(key, now).some(({ as }) => as !== 'away')) draft.held[key] = now;
    else delete draft.held[key];
  }
}

// Hält jedes Löschen als Konflikt zurück, mit dem auch Tickets gingen, über die niemand entschieden hat (undecided):
// more nennt ihre Nummern. (Zu einem Ticket, dessen eigenes Löschen dasteht, ohne dass jemand weiß, in welchem Stand die
// Person es sah, sagt der Konflikt, dass es sich geändert hat.) Hat der Server das Löschen gerade abgelehnt, bleibt sein
// Grund daneben stehen (errors). Wo es nichts mehr zu entscheiden gibt, entfällt der Vermerk.
function holdUndecided(draft, tree, undecided) {
  const deleted = new Set(draft.deleted);
  const open = {};
  for (const key of undecided) (open[deletedWith(tree, deleted, key)] ??= []).push(key);
  for (const key of draft.deleted) {
    const { more: old, ...held } = draft.held[key] ?? {};
    if (open[key]) {
      const ids = open[key].filter((item) => item !== key).map((item) => Number(item.slice(1))).sort((a, b) => a - b);
      const conflict = held.status === 'conflict' ? held : { status: 'conflict', reason: ids.length ? 'more' : 'changed', ...(held.errors ? { errors: held.errors } : null) };
      if (open[key].includes(key)) conflict.itself = true;
      draft.held[key] = { ...conflict, ...(ids.length ? { more: ids } : null) };
    } else if (old && held.reason === 'more') {
      if (held.errors) draft.held[key] = { status: 'rejected', errors: held.errors };
      else delete draft.held[key];
    } else if (old) draft.held[key] = held;
  }
}

// Der Löschauftrag trägt je Ticket den Stand der Entscheidung (rows): die ganze Zeile, dahinter die Marke, die der Stand
// dabei trug (mark) – oder, aus dem Entwurf einer älteren Fassung, nur diese oder nichts (null); dann gilt der Stempel.
// Die Marke des Auftrags ist die kleinste: Von ihr an sucht der Server, was geschehen ist. Eine Fassung vor 1.1.2 nennt
// gar keine Marke; ihr Server versteht nur die Stempel (modern).
function doomedBase(entries, key, below, modern) {
  const all = [key, ...below];
  const id = (item) => item.slice(1);
  const marks = all.map((item) => entries[item].mark).filter(usableMark);
  const row = (item) => (entries[item].row ? [...entries[item].row, entries[item].mark] : entries[item].mark ?? null);
  return {
    updated_on: entries[key].updated_on, descendants: below.map((item) => Number(id(item))),
    stamps: Object.fromEntries(below.map((item) => [id(item), entries[item].updated_on])),
    ...(marks.length ? { mark: Math.min(...marks), project_id: entries[key].project_id ?? null } : null),
    ...(modern ? { seen: { fields: [...SEEN_FIELDS, 'mark'], rows: Object.fromEntries(all.map((item) => [id(item), row(item)])) } } : null),
  };
}

// Die ungespeicherten Änderungen als Liste für die Oberfläche:
// [{ kind: 'create'|'update'|'delete', key, fields: [{ field, from, to }], below, carried, held }]
//   below    beim Löschen: Zahl der mitgelöschten bestehenden Tickets, auch derer, die die Karte nicht lädt
//   carried  beim Umhängen: Zahl der Unteraufgaben, die das Projekt mitwechseln
export function pendingChanges(payload, overlay, tree) {
  const index = indexOf(payload);
  const order = preorder(tree).map((key) => tree.nodes.get(key));
  const entry = (kind, node, extra) => ({ kind, key: node.key, fields: [], below: 0, carried: 0, held: node.held, ...extra });
  const list = [];

  for (const node of order) {
    if (node.state !== 'new' || node.removed) continue;
    list.push(entry('create', node, {
      fields: [{ field: 'subject', from: null, to: node.data.subject }, { field: 'parent', from: null, to: node.parent }],
    }));
  }

  for (const node of order) {
    const edit = overlay.edits[node.key];
    if (!edit || node.removed) continue;
    const issue = index.get(node.key);
    const fields = fieldNames(edit)
      .map((field) => ({ field, from: baseValue(overlay, issue, node.key, field), to: edit[field] }));
    let carried = 0;
    if ('parent' in edit) {
      fields.push({ field: 'parent', from: baseParentRef(payload, issue), to: edit.parent });
      if (node.data.project_id !== issue.project_id) {
        fields.push({ field: 'project_id', from: issue.project_id, to: node.data.project_id });
        carried = carriedCount(tree, overlay, index, node.key);
      }
    }
    list.push(entry('update', node, { fields, carried }));
  }

  const removed = removedKeys(payload, tree);
  for (const node of order) {
    if (!overlay.deleted.includes(node.key)) continue;
    const below = descendants(tree, node.key).filter((key) => !isNew(key)).length
      + besideBranch(payload, overlay, new Set([node.key, ...descendants(tree, node.key)]), removed).gone.length;
    list.push(entry('delete', node, { below, held: node.held ?? waitsFor(payload, overlay, tree, removed, node.key) }));
  }
  return list;
}

// Worauf wartet ein Löschen, an dem selbst nichts strittig ist? → in der Form, in der der Server von einem spricht, das
// wartet; null: auf nichts
//   goes_with    In Redmine hängt das Ticket unter einem anderen gelöschten: Beide gehen in einem Auftrag, und der kam dort
//                nicht durch oder wartet selbst.
//   child_stays  Darunter hängt noch ein Ticket, das hier herausgezogen war und jetzt mit einem anderen gelöscht würde:
//                Darüber ist dort zu entscheiden (holdUndecided), und bis dahin geht kein Auftrag hinaus (toRequest).
function waitsFor(payload, overlay, tree, removed, key) {
  if (!Object.keys(overlay.held).length) return null;
  const baseTree = baseTreeOf(payload);
  let root = key; // das oberste gelöschte Ticket darüber: Zu ihm gehört der Auftrag
  for (let up = baseTree.nodes.get(key)?.parent; removed.has(up); up = baseTree.nodes.get(up).parent) root = up;
  const held = (item) => (overlay.held[item] && !overlay.held[item].fields) || (item === root && waitsFor(payload, overlay, tree, removed, item));
  const holder = [deletedWith(tree, new Set(overlay.deleted), root), root].find((item) => item !== key && held(item));
  if (holder) return { status: 'skipped', reason: 'goes_with', ids: [Number(holder.slice(1))] };
  // … oder sein Umzug ist strittig oder abgelehnt.
  const stays = (item) => (removed.has(item) ? !overlay.doomed?.[item] : overlay.edits[item]?.parent !== undefined && overlay.held[item]);
  const open = descendants(baseTree, key).filter(stays);
  const ids = open.filter((item) => !open.includes(baseTree.nodes.get(item).parent)).map((item) => Number(item.slice(1)));
  return ids.length ? { status: 'skipped', reason: 'child_stays', ids } : null;
}

// Unter welchem dieser Tickets (tops) hängt ein anderes in Redmine, auch wenn die Karte es dort nicht zeigt? Über der
// Ladegrenze fehlt ihr ein erledigtes – und was unter ihm hängt, steht in der Karte woanders, mit allem, was wiederum
// darunter hängt. Aus den Zeilen, die zu einem Löschen gemerkt sind oder die ein Konflikt mitbrachte, lässt es sich sagen.
//   removed  was die Karte als gelöscht zeigt: Hat die Person so eines umgehängt, ging es dabei nur in einen anderen
//            gelöschten Ast. Hat sie ein anderes umgehängt, hat sie es herausgezogen.
// → (key, own) → das nächste solche Ticket, das Ticket selbst eingeschlossen; null, wenn es keines gibt oder die Person es
//   oder eines dazwischen herausgezogen hat. own: Es selbst und sein eigener Umzug zählen nicht.
function hangsUnder(payload, overlay, tops, removed) {
  const index = indexOf(payload);
  const parents = new Map(Object.values(overlay.held).flatMap((held) => held.issues ?? []).map((issue) => [`i${issue.id}`, issue.parent_id]));
  const parentOf = (key) => (index.has(key) ? index.get(key).parent_id : lastParent(overlay.doomed?.[key]) ?? parents.get(key)) ?? null;
  const found = new Map();
  const climb = (key, own = false) => {
    if (!own) {
      if (tops.has(key)) return key;
      if (index.has(key) && !removed.has(key) && overlay.edits[key]?.parent !== undefined) return null;
      if (found.has(key)) return found.get(key);
      found.set(key, null); // steht er im Kreis, führt er nirgendwohin
    }
    const parent = parentOf(key);
    const top = parent === null ? null : climb(`i${parent}`);
    if (!own) found.set(key, top);
    return top;
  };
  return climb;
}

// Was in Redmine unter einem gelöschten Ticket hängt, ohne dass der Baum es dort zeigt. within: die Schlüssel des Asts.
// → { gone, leaving }: entschieden; herausgezogen
function besideBranch(payload, overlay, within, removed) {
  const index = indexOf(payload);
  const above = hangsUnder(payload, overlay, within, removed);
  const elsewhere = (key) => !within.has(key);
  return {
    gone: Object.keys(overlay.doomed ?? {}).filter((key) => elsewhere(key) && (removed.has(key) || decidedBeside(overlay, index, key)) && above(key) !== null),
    leaving: Object.keys(overlay.edits).filter((key) => elsewhere(key) && overlay.edits[key].parent !== undefined && index.has(key) && !removed.has(key) && above(key, true) !== null),
  };
}

// Bestehende Unteraufgaben, die wegen dieses Umzugs das Projekt wechseln.
// Selbst umgehängte Tickets zählen bei ihrem eigenen Eintrag.
function carriedCount(tree, overlay, index, key) {
  let count = 0;
  const stack = [...tree.nodes.get(key).children];
  while (stack.length) {
    const node = tree.nodes.get(stack.pop());
    if (node.kind !== 'issue' || overlay.edits[node.key]?.parent !== undefined) continue;
    const issue = index.get(node.key);
    if (issue && issue.project_id !== node.data.project_id) count += 1;
    stack.push(...node.children);
  }
  return count;
}

// Verweis auf einen Elternknoten, wie ihn der Server erwartet: null für
// Projektknoten, die Nummer für bestehende, der Schlüssel für neue Tickets.
const parentRef = (key) => {
  if (key[0] === 'p') return null;
  return isNew(key) ? key : Number(key.slice(1));
};

// Die Anfrage an den Server: { changes: [...] }.
// Reihenfolge: anlegen von oben nach unten, ändern nach Tiefe im Zielbaum,
// löschen zuletzt. Strittige Tickets (held.status 'conflict') bleiben weg,
// bis die Person entschieden hat.
//   seen  der Stand, den die Person vor sich hatte, wenn der geladene ihm vorausgeeilt ist (ein Speichern in
//         Portionen übernimmt mit jeder Antwort einen neuen): Aus ihm kommt die Grundlage (base) jeder Änderung,
//         damit der Server meldet, was jemand anderes inzwischen geändert hat. Ein Löschauftrag braucht ihn nicht: Er
//         nennt nur Tickets, deren Löschen die Person entschieden hat, und den Stand, den sie dabei sah (siehe doomed).
export function toRequest(payload, overlay, tree, seen = payload) {
  const index = indexOf(payload);
  const shown = indexOf(seen);
  const order = preorder(tree).map((key) => tree.nodes.get(key));
  const disputed = (key) => overlay.held[key]?.status === 'conflict';
  const changes = [];

  for (const node of order) {
    if (node.state !== 'new' || node.removed) continue;
    const { parent, ...fields } = overlay.created[node.key];
    changes.push({ op: 'create', key: node.key, attrs: { project_id: node.data.project_id, parent_id: parentRef(parent), ...fields } });
  }

  const updates = [];
  for (const node of order) {
    const edit = overlay.edits[node.key];
    if (!edit || node.removed || disputed(node.key)) continue;
    const issue = index.get(node.key);
    const was = shown.get(node.key) ?? issue;
    const base = {};
    const attrs = {};
    for (const field of fieldNames(edit)) {
      base[field] = baseValue(overlay, was, node.key, field);
      attrs[field] = edit[field];
    }
    if ('parent' in edit) {
      // Das Projekt geht bei jedem Umhängen mit, auch wenn es bleibt: Daran
      // erkennt der Server, wenn Redmine das Ticket inzwischen in ein anderes
      // Projekt genommen hat.
      base.parent_id = was.parent_id ?? null;
      attrs.parent_id = parentRef(edit.parent);
      base.project_id = was.project_id;
      attrs.project_id = node.data.project_id;
    }
    updates.push({
      key: node.key, moves: 'parent' in edit, depth: depthOf(tree, node.key),
      change: { op: 'update', id: issue.id, base, attrs },
    });
  }
  updates.sort((a, b) => a.depth - b.depth || a.change.id - b.change.id);
  const baseTree = baseTreeOf(payload);
  changes.push(...inSafeOrder(updates, tree, baseTree));

  // Gelöscht wird je zusammenhängendem Ast des GELADENEN Baums: Was unter ein gelöschtes Ticket gezogen wurde, hängt in
  // Redmine woanders und bekommt einen eigenen Auftrag statt eines Umzugs. Das Tiefste zuerst: Ein hineingezogenes Ticket
  // geht vor seinem Ziel hinaus. Fiele die Portionsgrenze dazwischen und wäre das Ziel schon gelöscht, hätte das Ticket im
  // neuen Stand keinen Platz mehr unter ihm – und bliebe stehen.
  const removed = removedKeys(payload, tree);
  const deleted = new Set(overlay.deleted);
  const doomed = overlay.doomed ?? {};
  const roots = [...removed].filter((key) => !removed.has(baseTree.nodes.get(key).parent))
    .map((key) => ({ key, id: index.get(key).id, depth: depthOf(tree, key) }))
    .sort((a, b) => b.depth - a.depth || a.id - b.id);
  for (const { key, id } of roots) {
    // Ein Konflikt um geänderte Felder hält das Löschen nicht auf: Was die Person darin sah, will sie nicht behalten.
    if ([deletedWith(tree, deleted, key), key].some((item) => disputed(item) && !overlay.held[item].fields)) continue;
    const under = descendants(baseTree, key).filter((item) => index.has(item));
    const gone = [key, ...under].filter((item) => removed.has(item));
    // Worüber die Person nicht entschieden hat, wird nicht gelöscht: Ein Konflikt fragt sie (siehe settleDoomed).
    if (gone.some((item) => !doomed[item])) continue;
    const beside = besideBranch(payload, overlay, new Set([key, ...under]), removed);
    const below = [...gone.slice(1), ...beside.gone].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const base = doomedBase(doomed, key, below, usableMark(payload.journal_mark));
    // Ein Stand ohne Marke (der Entwurf einer älteren Fassung) sagt das ausdrücklich: Fehlt sie ganz, ist die Seite veraltet.
    if (!('mark' in base) && base.seen) base.mark = null;
    // Was die Person aus dem Ast herauszieht. Hängt es noch da – sein Umzug ist strittig oder abgelehnt –, hält der Server
    // das Löschen zurück, statt zu melden, dass etwas dazugekommen sei.
    const leaving = [...under.filter((item) => !removed.has(item) && removed.has(baseTree.nodes.get(item).parent)), ...beside.leaving];
    if (leaving.length && base.seen) base.leaving = leaving.map((item) => index.get(item).id);
    changes.push({ op: 'delete', id, base });
  }
  return { changes };
}

// Bringt die Änderungen in eine Reihenfolge, in der Redmine sie einzeln
// annehmen kann. updates ist nach Tiefe im Zielbaum vorsortiert.
//   1. Wer einen Ast verlässt, dessen Wurzel selbst umzieht, kommt vor der
//      Wurzel: Wechselt die Wurzel das Projekt, nimmt Redmine alles mit, was
//      in dem Augenblick noch darunter hängt; und ein Ticket kann erst unter
//      seine frühere Unteraufgabe, wenn die den Ast verlassen hat.
//   2. Künftige Obertickets, die selbst umziehen, kommen vor ihren
//      Unteraufgaben, damit deren Projekt schon feststeht.
// Widersprechen sich die Regeln (zwei wandernde Äste tauschen Unteraufgaben),
// geht 1 vor; was dann nicht passt, lehnt der Server ab, und es bleibt als
// ungespeichert stehen.
function inSafeOrder(updates, tree, baseTree) {
  const byKey = new Map(updates.map((item) => [item.key, item]));
  const first = new Map(updates.map((item) => [item.key, []]));
  for (const item of updates) {
    for (let up = tree.nodes.get(item.key)?.parent; up; up = tree.nodes.get(up)?.parent) {
      if (byKey.get(up)?.moves) first.get(item.key).push(up);
    }
  }
  for (const item of updates) {
    if (!item.moves) continue;
    for (let up = baseTree.nodes.get(item.key)?.parent; up; up = baseTree.nodes.get(up)?.parent) {
      if (byKey.get(up)?.moves && !isDescendant(tree, item.key, up)) first.get(up).unshift(item.key);
    }
  }

  const done = new Set();
  const open = new Set();
  const out = [];
  const visit = (key) => {
    if (done.has(key) || open.has(key)) return;
    open.add(key);
    for (const other of first.get(key)) visit(other);
    open.delete(key);
    done.add(key);
    out.push(byKey.get(key).change);
  };
  for (const item of updates) visit(item.key);
  return out;
}

// Nach dem Speichern und Neuladen: Was jetzt so in Redmine steht, fällt aus
// der Auflage; neue Schlüssel werden zu Ticketnummern; was nicht gespeichert
// wurde, bleibt und trägt sein Ergebnis in held.
//   payload  der neu geladene Stand
//   results  die Antwort des Servers
//   changes  die gesendeten Änderungen (gleiche Reihenfolge wie results)
export function rebase(overlay, payload, results, changes = []) {
  const draft = copy(overlay);
  const index = indexOf(payload);

  const ids = {};
  for (const result of results) {
    if (result.status !== 'created' || !draft.created[result.key]) continue;
    ids[result.key] = `i${result.id}`;
    delete draft.created[result.key];
    delete draft.held[result.key];
  }
  const renamed = (key) => ids[key] ?? key;
  for (const created of Object.values(draft.created)) created.parent = renamed(created.parent);
  for (const edit of Object.values(draft.edits)) if (edit.parent !== undefined) edit.parent = renamed(edit.parent);

  // Detail-Felder stehen nicht im geladenen Stand. Erledigt sind sie, wenn
  // der Server die Änderung gespeichert hat (oder der Wert schon dastand).
  results.forEach((result, position) => {
    const change = changes[position];
    const edit = draft.edits[result.key];
    if (!edit || change?.op !== 'update' || !['updated', 'unchanged'].includes(result.status)) return;
    for (const field of Object.keys(change.attrs ?? {})) {
      if (isDetailField(field) && same(edit[field], change.attrs[field])) delete edit[field];
    }
  });

  const projects = new Set(payload.projects.map((project) => `p${project.id}`));
  const exists = (key) => index.has(key) || projects.has(key) || key in draft.created;
  for (const [key, edit] of Object.entries(draft.edits)) {
    const issue = index.get(key);
    if (!issue) { delete draft.edits[key]; continue; }
    if (edit.parent !== undefined && !exists(edit.parent)) delete edit.parent;
    for (const field of Object.keys(edit)) {
      if (isDetailField(field)) continue;
      const base = field === 'parent' ? baseParentRef(payload, issue) : issue[field];
      if (same(base, edit[field])) delete edit[field];
    }
    if (!Object.keys(edit).length) delete draft.edits[key];
  }
  for (const created of Object.values(draft.created)) {
    if (!exists(created.parent)) created.parent = payload.root;
  }
  draft.deleted = draft.deleted.filter((key) => index.has(key));

  const pending = (key) => key in draft.created || key in draft.edits || draft.deleted.includes(key);
  results.forEach((result, position) => {
    if (!['conflict', 'rejected', 'skipped'].includes(result.status)) return;
    // Ein gescheiterter Löschauftrag für ein mitgemeintes Ticket wird sichtbar,
    // indem das Ticket selbst als zu löschen stehen bleibt.
    if (changes[position]?.op === 'delete' && index.has(result.key) && !draft.deleted.includes(result.key)) {
      draft.deleted.push(result.key);
      shelve(draft);
    }
    if (!pending(result.key)) return;
    const { key, ...rest } = result;
    // Was nicht mehr darunter hängt, geht nicht mehr mit. Lädt die Karte es nicht, heißt es, wie die Person es kannte.
    if (rest.gone?.length) rest.names = Object.fromEntries(rest.gone.map((id) => [id, subjectInRow(draft.doomed?.[`i${id}`])]).filter(([, subject]) => subject));
    for (const id of rest.gone ?? []) delete draft.doomed?.[`i${id}`];
    draft.held[key] = rest;
  });
  for (const key of Object.keys(draft.held)) if (!pending(key)) delete draft.held[key];
  shelve(draft);
  refreshConflicts(draft.held, draft, index);
  if (draft.shelved) refreshConflicts(draft.shelved, draft, index);
  draft.layout = rebaseLayout(draft.layout, payload, renamed, exists);
  draft.decor = rebaseDecor(draft.decor, payload, renamed, exists);
  draft.frames = rebaseFrames(draft.frames, payload, renamed, exists);
  draft.frameSeq ??= 0; // Entwürfe aus früheren Fassungen kennen die Gestaltung nicht
  return tidy(draft, payload, null, true);
}

// Was im neuen Stand kein Ziel mehr hat: Umzüge unter ein Ticket, das es nicht mehr gibt, und neue
// Tickets, deren Oberticket verschwunden ist. rebase lässt die einen fallen und hängt die anderen an die
// Mitte; mit dieser Liste kann die Oberfläche es sagen. overlay ist die Auflage VOR dem Umsetzen.
// Das Ziel ist gelöscht, hat die Karte verlassen, ist nicht mehr sichtbar oder – über der Ladegrenze – erledigt.
// Hat der Server einen solchen Umzug abgelehnt und einen Grund genannt, kommt der Grund mit: Mit dem Umzug
// fällt auch sein Ergebnis aus der Auflage, und die Änderungsliste könnte ihn nicht mehr nennen.
//   → { moves: [key], created: [key], reasons: { [key]: [Text] } }
export function goneTargets(overlay, payload, results = []) {
  const index = indexOf(payload);
  const projects = new Set(payload.projects.map((project) => `p${project.id}`));
  const born = new Map(results.filter((result) => result.status === 'created').map((result) => [result.key, result.id])); // die angelegten: ihre Nummer
  // Ein gespeicherter Umzug ist nicht entfallen, auch wenn sein Ziel im neuen Stand fehlt: Über der Ladegrenze
  // sind erledigte Tickets nicht geladen, es gibt sie aber noch. Gespeichert ist, was der Server so meldet –
  // oder, ohne Antwort (nachgesehen, Entwurf), was im neuen Stand schon unter dem Ziel hängt.
  const saved = new Set(results.filter((result) => result.status === 'updated' || result.status === 'unchanged').map((result) => result.key));
  const arrived = (key, { parent }) => saved.has(key)
    || ((born.has(parent) || parent[0] === 'i') && index.get(key).parent_id === (born.get(parent) ?? parentRef(parent)));
  // Ein angelegtes neues Ticket, das der neue Stand nicht (mehr) führt, ist kein Ziel mehr.
  const vanished = (key) => born.has(key) && !index.has(`i${born.get(key)}`);
  const exists = (key) => index.has(key) || projects.has(key) || (key in overlay.created && !vanished(key));
  const moves = Object.entries(overlay.edits)
    .filter(([key, edit]) => index.has(key) && edit.parent !== undefined && !exists(edit.parent) && !arrived(key, edit))
    .map(([key]) => key);
  const refused = results.filter((result) => result.status === 'rejected' && moves.includes(result.key) && result.errors?.length);
  return {
    moves,
    created: Object.entries(overlay.created)
      .filter(([key, created]) => !born.has(key) && !exists(created.parent)).map(([key]) => key),
    reasons: Object.fromEntries(refused.map((result) => [result.key, [...result.errors]])),
  };
}

// Änderungen, die mit dem neuen Stand wegfallen, weil er ihr Ticket nicht mehr führt (siehe rebase): geänderte
// Felder und vorgemerktes Löschen. Das Ticket ist gelöscht, hat die Karte verlassen, ist nicht mehr sichtbar
// oder – über der Ladegrenze – erledigt. overlay ist die Auflage VOR dem Umsetzen.
// Nicht gemeint ist, was das Speichern selbst erledigt (gespeichert, gelöscht) oder schon als verschwunden
// gezählt hat (results), und was unter einem Ticket hing, das die Person ohnehin löschen wollte (doomed(key);
// das weiß nur der Stand davor).
//   → [key]
export function goneIssues(overlay, payload, results = [], doomed = () => false) {
  const index = indexOf(payload);
  const settled = new Set(results.filter((result) => ['updated', 'unchanged', 'deleted', 'gone'].includes(result.status))
    .map((result) => result.key));
  const keys = new Set([...Object.keys(overlay.edits), ...overlay.deleted]);
  return [...keys].filter((key) => !index.has(key) && !settled.has(key) && !doomed(key));
}

// Offene Konflikte zeigen den fremden Wert, der jetzt in Redmine steht. Wer
// „Meinen Wert durchsetzen“ wählt, soll wissen, was er überschreibt. Felder,
// an denen es meine Änderung nicht mehr gibt, sind erledigt.
function refreshConflicts(all, draft, index) {
  for (const [key, held] of Object.entries(all)) {
    const issue = index.get(key);
    if (held.status !== 'conflict' || !held.fields || !issue) continue;
    const edit = draft.edits[key] ?? {};
    const fields = {};
    for (const [name, detail] of Object.entries(held.fields)) {
      const field = name === 'parent_id' || name === 'project_id' ? 'parent' : name;
      if (!(field in edit)) continue;
      // Den fremden Wert eines Detail-Feldes kennt nur die Meldung des Servers.
      if (isDetailField(name)) { fields[name] = detail; continue; }
      const theirs = issue[name] ?? null;
      // Wer und wann gilt nur für den Wert, den der Server gemeldet hat.
      fields[name] = same(detail?.theirs, theirs) ? detail : { mine: detail?.mine ?? null, theirs };
    }
    if (Object.keys(fields).length) all[key] = { ...held, fields };
    else delete all[key];
  }
}

// Die geladenen Werte hinter allen Änderungen: { [key]: { feld: wert, parent_id?, project_id? } }. (Der Stand hinter einem
// Löschen steht in der Auflage, siehe doomed.) Gehört zum Entwurf im Browser (siehe reviveDraft).
export function snapshotBases(payload, overlay) {
  const index = indexOf(payload);
  const bases = {};
  for (const [key, edit] of Object.entries(overlay.edits)) {
    const issue = index.get(key);
    if (!issue) continue;
    bases[key] = {};
    for (const field of Object.keys(edit)) {
      if (field === 'parent') {
        // Ein Umzug hat auch das Projekt zur Grundlage (siehe toRequest).
        bases[key].parent_id = issue.parent_id ?? null;
        bases[key].project_id = issue.project_id ?? null;
      } else if (!isDetailField(field)) bases[key][field] = issue[field] ?? null; // Detail-Felder: siehe detailBase
    }
  }
  return bases;
}

// Setzt einen Entwurf auf den jetzt geladenen Stand. Was sich in Redmine
// seit dem Entwurf geändert hat, wird nicht still überschrieben, sondern als
// Konflikt zurückgehalten, bis die Person entschieden hat. Konflikte, die der
// Entwurf schon mitbringt, bleiben offen: Die Grundwerte (bases) zeigen nach
// einem Speichern mit Konflikt bereits den fremden Stand und würden ihn
// nicht mehr erkennen.
export function reviveDraft(payload, overlay, bases = {}) {
  const open = Object.fromEntries(Object.entries(overlay.held ?? {}).filter(([, held]) => held?.status === 'conflict'));
  const draft = rebase({ ...overlay, held: open }, payload, []);
  holdChanged(draft, payload, bases);
  return draft;
}

// Hält im Entwurf als Konflikt zurück, was der Stand (payload) an einem geänderten Ticket anders führt als die
// Grundwerte (bases, siehe snapshotBases). Ist das Ticket zum Löschen vorgemerkt, wartet der Konflikt beiseite (shelve).
// wanted(key): nur diese Tickets.
// → Zahl der Tickets, an denen sich dadurch etwas geändert hat.
function holdChanged(draft, payload, bases, wanted = () => true) {
  const index = indexOf(payload);
  let projectOf = null;
  let count = 0;
  for (const [key, edit] of Object.entries(draft.edits)) {
    const issue = index.get(key);
    const base = bases[key] ?? {};
    if (!issue || !wanted(key)) continue;
    const fields = {};
    for (const [field, mine] of Object.entries(edit)) {
      const name = field === 'parent' ? 'parent_id' : field;
      if (isDetailField(name) || !(name in base) || same(base[name], issue[name])) continue;
      fields[name] = { mine: field === 'parent' ? parentRef(mine) : mine, theirs: issue[name] ?? null };
    }
    // Wie der Server: Ein Umzug hat auch das Projekt zur Grundlage. Hat Redmine das Ticket inzwischen in ein anderes
    // genommen als das, in das mein Umzug führt, ist das ein Konflikt – auch wenn das Oberticket dasselbe blieb.
    if ('parent' in edit && 'project_id' in base && !same(base.project_id, issue.project_id)) {
      projectOf ??= projectResolver(payload, draft);
      const mine = projectOf(key).projectId;
      if (!same(mine, issue.project_id)) fields.project_id = { mine, theirs: issue.project_id ?? null };
    }
    if (Object.keys(fields).length) {
      const all = draft.deleted.includes(key) ? (draft.shelved ??= {}) : draft.held;
      all[key] = { status: 'conflict', fields: { ...(all[key]?.status === 'conflict' ? all[key].fields : null), ...fields } };
      count += 1;
    }
  }
  return count;
}

// Der geladene Stand ist dem vorausgeeilt, den die Person vor sich hatte – ein Speichern in Portionen übernimmt mit
// jeder Antwort einen neuen, ein Nachsehen ebenso. Änderungen, die dabei nicht beim Server waren, beruhen auf dem
// Stand davor (bases, siehe snapshotBases): Was der neue an ihrem Ticket anders führt, wird zum Konflikt – sonst
// ginge die Änderung beim nächsten Speichern mit dem fremden Wert als Grundlage hinaus und überschriebe ihn still.
//   wanted(key)  nur diese Tickets (die anderen hat der Server selbst beurteilt)
// → die Auflage; dieselbe, wenn es nichts zurückzuhalten gibt
export function holdUnseen(overlay, payload, bases, wanted = () => true) {
  const draft = copy(overlay);
  return holdChanged(draft, payload, bases, wanted) ? draft : overlay;
}

// Nach offenem Ausgang wurde weitergearbeitet: Was sich an einem inzwischen
// angelegten Ticket seit dem Senden geändert hat (Betreff, Platz, Felder),
// wird zur Änderung an diesem Ticket – sonst ginge es beim Erkennen verloren.
//   overlay  die Auflage jetzt
//   sent     die Auflage, wie sie hinausging
//   results  die erkannten Tickets ([{ key, status: 'created', id }])
export function carryOn(overlay, sent, results) {
  const draft = copy(overlay);
  for (const result of results) {
    const now = draft.created[result.key];
    const then = sent.created?.[result.key];
    if (result.status !== 'created' || !now || !then) continue;
    const key = `i${result.id}`;
    const edit = {};
    for (const field of new Set([...Object.keys(now), ...Object.keys(then)])) {
      if (same(now[field], then[field])) continue;
      edit[field] = now[field] ?? null;
      // Der Grundwert eines Detail-Felds ist, was gesendet wurde.
      if (isDetailField(field)) (draft.detailBase[key] ??= {})[field] = then[field] ?? null;
    }
    if (Object.keys(edit).length) draft.edits[key] = { ...draft.edits[key], ...edit };
  }
  return draft;
}

// Die Werte hinter dem, was hinausging, je bestehendem Ticket: { [key]: { feld: wert, parent?: Schlüssel } }.
// Anders als snapshotBases mit Detail-Feldern und mit dem Elternknoten als Schlüssel (für carryOnEdits);
// ein Oberticket außerhalb der Karte steht als 'x<Nummer>' da (siehe baseParentRef).
export function sentBases(payload, sent) {
  const index = indexOf(payload);
  const bases = {};
  for (const [key, edit] of Object.entries(sent.edits ?? {})) {
    const issue = index.get(key);
    if (!issue) continue;
    bases[key] = {};
    for (const field of Object.keys(edit)) {
      bases[key][field] = field === 'parent' ? baseParentRef(payload, issue) : baseValue(sent, issue, key, field);
    }
  }
  return bases;
}

// Was Redmine in einem Feld eines Tickets führt – das Maß dafür, ob angekommen ist, was hinausging:
//   issue   die Zeile des Tickets: aus dem Stand (fresh.issues) oder, für ein Ticket, das er nicht lädt, aus der Auskunft
//   values  seine Detail-Felder aus der Auskunft: { feld: wert }
// Der Elternknoten steht als Schlüssel da (siehe baseParentRef).
const heldValue = (fresh, issue, values, field) => (field === 'parent'
  ? baseParentRef(fresh, issue)
  : (isDetailField(field) ? values?.[field] : issue[field]) ?? null);

// Nach offenem Ausgang wurde weitergearbeitet – an BESTEHENDEN Tickets. Was von dem, was hinausging,
// in Redmine steht, ist mein eigener Stand:
//   – Habe ich die Änderung inzwischen zurückgenommen, wird die Rücknahme zur Änderung zurück;
//     sonst bliebe in Redmine still stehen, was ich nicht mehr will.
//   – Habe ich weitergeändert, gilt der angekommene Wert als Grundlage und nicht als fremder Konflikt.
//   overlay  die Auflage jetzt            sent   die Auflage, wie sie hinausging
//   was      die Werte davor (sentBases)  fresh  der Stand jetzt
//   details  { [key]: { feld: wert } | null }: was Redmine jetzt in den gesendeten Detail-Feldern führt;
//            fehlt ein Eintrag (noch nicht nachgesehen), bleibt das Feld, wie es ist; null heißt: nachgesehen,
//            aber die Auskunft zu diesem Ticket blieb aus
//   ids      { [vorläufiger Schlüssel]: 'i<Nummer>' }: die neuen Tickets, die mit hinausgingen und jetzt in
//            Redmine stehen – auch solche, die die Auflage nicht mehr führt. Ein Umzug unter ein neues Ticket
//            ging mit dessen vorläufigem Schlüssel hinaus; angekommen ist er, wenn das Ticket unter der Nummer hängt.
//   verdicts Map Schlüssel → Ergebnis des Servers, wenn die Karte seine Antwort abgeholt hat (leer: Nichts kam an).
//            Dann ist bekannt, was angekommen ist, und nichts wird mehr am Stand erraten: Was bleibt, ist erledigt,
//            auch wenn jemand anderes es inzwischen überschrieben hat; was der Server abgelehnt hat, gilt nicht als
//            angekommen, auch wenn dort zufällig derselbe Wert steht. details wird dann nicht gebraucht.
//            Ohne sie (null) misst die Karte am Stand.
// → { overlay, arrived, undeletable, stuck, vanished, missing, unknown, outside, partly, stays }
//   arrived      { [key]: { feld: wert, parent_id?, project_id? } } ergänzt die Grundwerte für reviveDraft
//   undeletable  [key]: zurückgenommenes Löschen, das in Redmine schon geschehen ist
//   stuck        [{ key, parent: Nummer }]: zurückgenommener Umzug, der schon geschehen ist und sich nicht
//                zurückstellen lässt, weil das frühere Oberticket außerhalb der Karte liegt oder im
//                Stand jetzt nicht mehr steht
//   vanished     [key]: Die Änderung an dem Ticket ist zurückgenommen, und der Stand jetzt führt es nicht mehr
//                (gelöscht, nicht mehr sichtbar, über der Ladegrenze erledigt): Ob sie ankam, lässt sich
//                nicht sehen und nicht richten. (Eine behaltene Änderung entfällt – das meldet goneIssues.)
//   missing      [key]: Die Auflage ändert das Ticket weiter, aber der Stand jetzt führt es nicht mehr. Ob die Änderung
//                angekommen ist, sagt nur die Auskunft (otherwiseUnseen, beim Aufrufer).
//   unknown      [key]: Die Änderung an einem Detail-Feld ist zurückgenommen, und die Auskunft zum Ticket
//                blieb aus: Ob sie ankam, bleibt offen.
//   Nur mit verdicts, zu Tickets, die der Stand jetzt nicht mehr führt:
//   outside      [key]: Die Änderung ist gespeichert
//   partly       [{ key, fields: [feld] }]: gespeichert, bis auf das, was danach daran geändert wurde
//   stays        [key]: zurückgenommen, aber gespeichert – die Karte kann es nicht zurückstellen
export function carryOnEdits(overlay, sent, was, fresh, details = {}, ids = {}, verdicts = null) {
  const draft = copy(overlay);
  const index = indexOf(fresh);
  const out = { arrived: {}, stuck: [], vanished: [], missing: [], outside: [], partly: [], stays: [] };
  const { arrived, stuck } = out;
  const unknown = new Set();
  const given = (field, value) => (field === 'parent' ? ids[value] ?? value : value);
  for (const [key, sentEdit] of Object.entries(sent.edits ?? {})) {
    if (verdicts && !SAVED.includes(verdicts.get(key)?.status)) continue; // der Server hat davon nichts übernommen
    const issue = index.get(key);
    const before = was[key];
    if (!issue) {
      const mine = draft.edits[key];
      if (draft.deleted.includes(key)) continue;
      if (!verdicts) (mine ? out.missing : out.vanished).push(key);
      else if (!mine) out.stays.push(key);
      else {
        const rest = [...new Set([...Object.keys(sentEdit), ...Object.keys(mine)])]
          .filter((field) => !(field in mine) || !(field in sentEdit) || !same(given(field, mine[field]), given(field, sentEdit[field])));
        if (rest.length) out.partly.push({ key, fields: rest });
        else out.outside.push(key);
      }
      continue;
    }
    for (const [field, raw] of Object.entries(sentEdit)) {
      const value = given(field, raw);
      const detail = isDetailField(field);
      const mine = draft.edits[key]?.[field];
      if (verdicts && mine !== undefined && same(given(field, mine), value)) {
        // Gespeichert und seither unverändert: erledigt – was jetzt dort steht, gilt, auch wenn es inzwischen fremd ist.
        delete draft.edits[key][field];
        if (!Object.keys(draft.edits[key]).length) delete draft.edits[key];
        continue;
      }
      if (!before || !(field in before)) continue;
      if (!verdicts && detail && key in details && !details[key]) {
        if (mine === undefined && !same(before[field], value)) unknown.add(key);
        continue;
      }
      if (!verdicts && detail && !(field in (details[key] ?? {}))) continue;
      // Ein Detail-Feld führt der Stand nicht: Mit der Antwort gilt der gesendete Wert als der letzte bekannte. Hat ihn
      // seither jemand überschrieben, meldet der Server beim Speichern den Konflikt.
      const held = verdicts && detail ? value : heldValue(fresh, issue, details[key], field);
      // Ein Oberticket, das der Stand nicht lädt, steht als 'x<Nummer>' da (siehe baseParentRef): Dann entscheidet die Nummer.
      const theirs = field === 'parent' && value[0] === 'i' && held === `x${value.slice(1)}` ? value : held;
      if (mine === undefined) {
        // Nicht angekommen oder inzwischen fremd geändert: Es gilt, was dort steht. Ebenso, wenn der Wert schon dastand,
        // bevor meine Änderung kam (unchanged): Dann habe ich nichts gespeichert, was zurückzunehmen wäre.
        if (!same(theirs, value) || same(before[field], value) || verdicts?.get(key).status === 'unchanged') continue;
        // Zurück unter ein Oberticket außerhalb der Karte kann die Karte nicht schreiben: Die Auflage kennt nur
        // Ziele in der Karte, und der Projektknoten als Ziel hieße „oberstes Ticket“. Also melden statt schreiben.
        // Ebenso, wenn der Stand jetzt das frühere Oberticket nicht mehr führt (gelöscht, nicht mehr sichtbar, über
        // der Ladegrenze erledigt): rebase ließe die Rücknahme still fallen, und der Umzug bliebe unbemerkt stehen.
        const former = field === 'parent' && typeof before.parent === 'string' ? before.parent : '';
        if (former[0] === 'x' || (former[0] === 'i' && !index.has(former))) {
          stuck.push({ key, parent: Number(former.slice(1)) });
          continue;
        }
        (draft.edits[key] ??= {})[field] = before[field];
      } else if (!same(theirs, value)) {
        // Weitergeändert, und dort steht nicht mehr, was ich sendete. Ohne Antwort klärt das reviveDraft an den Werten
        // davor. Mit ihr war der gesendete Wert der letzte, den ich kannte: Was jetzt anders dasteht, ist fremd.
        if (verdicts) (arrived[key] ??= {})[field === 'parent' ? 'parent_id' : field] = field === 'parent' ? parentRef(value) : value;
        continue;
      }
      if (detail && same(draft.edits[key][field], value)) {
        // Angekommen und seither unverändert: erledigt. (rebase erkennt das nicht – der geladene Stand führt das Feld nicht.)
        delete draft.edits[key][field];
        if (!Object.keys(draft.edits[key]).length) delete draft.edits[key];
      } else if (detail) (draft.detailBase[key] ??= {})[field] = value;
      else if (field === 'parent') {
        // Mit dem Umzug kam auch das Projekt an, in dem das Ticket jetzt liegt: Beides ist mein eigener Stand.
        Object.assign(arrived[key] ??= {}, { parent_id: issue.parent_id ?? null, project_id: issue.project_id ?? null });
      } else (arrived[key] ??= {})[field] = theirs;
    }
  }
  const undeletable = (sent.deleted ?? []).filter((key) => !draft.deleted.includes(key) && !index.has(key) && (!verdicts || erasedBy(sent, verdicts, key)));
  return { ...out, overlay: draft, undeletable, unknown: [...unknown] };
}

// Was der Server mit einer Änderung getan hat, wenn sie so in Redmine steht, wie sie hinausging.
const SAVED = ['updated', 'unchanged'];

// Hat ein Auftrag dieses Speicherns das Ticket gelöscht – sein eigener oder der eines Tickets, mit dem es ging?
// sent.erased: { [key des Auftrags]: [Nummern, die mit ihm gehen] }
const erasedBy = (sent, verdicts, key) => Object.entries(sent.erased ?? {})
  .some(([root, below]) => (root === key || below.includes(Number(key.slice(1)))) && verdicts.get(root)?.status === 'deleted');

// Was führt Redmine an einem Ticket, das der Stand nicht (mehr) führt, anders als eine Änderung daran?
//   edit    die Änderung: { feld: wert, parent?: Schlüssel }
//   fresh   der Stand jetzt
//   unseen  was die Auskunft zu dem Ticket führt: { issue: seine Zeile, wie der Stand sie in issues führte,
//           values: { feld: wert } seiner Detail-Felder } – oder nichts, wenn sie das Ticket nicht führt oder
//           seinen Stand nicht nennt
//   ids     wie bei carryOnEdits
// → [feld], gemessen wie in carryOnEdits an einem Ticket, das der Stand führt (heldValue). Leer heißt: JEDES Feld
//   steht dort so, die Änderung ist angekommen. null: Es gibt keinen Beleg – dann gilt nichts als angekommen.
export function otherwiseUnseen(edit, fresh, unseen, ids = {}) {
  if (!edit || !unseen?.issue) return null;
  return Object.entries(edit).filter(([field, given]) => {
    const value = field === 'parent' ? ids[given] ?? given : given;
    const theirs = heldValue(fresh, unseen.issue, unseen.values, field);
    // Hängt das Ticket unter einem Oberticket, das der Stand ebenfalls nicht lädt (etwa: mit ihm erledigt), steht
    // dieses als 'x<Nummer>' da (siehe baseParentRef): Dann entscheidet die Nummer.
    if (field === 'parent' && theirs[0] === 'x' && typeof value === 'string' && value[0] === 'i') return theirs.slice(1) !== value.slice(1);
    return !same(theirs, value);
  }).map(([field]) => field);
}

// Ein Entwurf mit offenem Ausgang kommt ungeklärt in die Karte zurück (Redmine arbeitet noch, oder es lässt sich nicht
// nachsehen). Der geladene Stand (payload) kann einen Teil davon schon zeigen. Zwei Schritte halten das auseinander:
//   carryOnOpen   nimmt aus der Auflage, was der Stand schon so zeigt – die Änderungsliste führt sonst „Neu → Neu“.
//                 Sonst bleibt alles, auch was an Tickets hängt, die der Stand nicht führt: Entschieden wird erst,
//                 wenn feststeht, was angekommen ist.
//   carryOnShown  gibt es beim Klären (und beim Ablegen des Entwurfs) zurück: Was hinausging (sent) und in der Karte so
//                 steht, ist nicht zurückgenommen – auch wenn die Auflage es nicht mehr nennt.
//                 loaded(key, feld): der Wert eines Detail-Felds, den die Karte zeigt (die Auskunft ist geladen), sonst undefined
export function carryOnOpen(overlay, payload) {
  const draft = copy(overlay);
  for (const [key, edit] of Object.entries(draft.edits)) {
    const issue = indexOf(payload).get(key);
    if (!issue) continue;
    for (const field of Object.keys(edit)) {
      if (!isDetailField(field) && same(heldValue(payload, issue, null, field), edit[field])) delete edit[field];
    }
    if (!Object.keys(edit).length) delete draft.edits[key];
  }
  return draft;
}

export function carryOnShown(overlay, sent, payload, ids = {}, loaded = () => undefined) {
  const draft = copy(overlay);
  for (const [key, edit] of Object.entries(sent.edits ?? {})) {
    const issue = indexOf(payload).get(key);
    if (!issue) continue;
    for (const [field, given] of Object.entries(edit)) {
      if (draft.edits[key]?.[field] !== undefined) continue;
      const shown = isDetailField(field) ? loaded(key, field) : heldValue(payload, issue, null, field);
      if (shown !== undefined && same(shown, field === 'parent' ? ids[given] ?? given : given)) (draft.edits[key] ??= {})[field] = given;
    }
  }
  return draft;
}

// Nach einem Speichern mit offenem Ausgang (Verbindung abgebrochen): Welche
// neuen Tickets hat Redmine trotzdem schon angelegt? Als angelegt gilt ein
// Ticket, das es vorher nicht gab, das von mir stammt und mit Betreff,
// Tracker und Platz einem neuen Ticket der Auflage entspricht.
// Liefert Ergebnisse wie der Server: [{ key, status: 'created', id }].
// overlay ist die Auflage, wie sie gesendet wurde – nicht die, an der die
// Person danach weitergearbeitet hat (siehe carryOn).
export function adoptCreated(overlay, oldPayload, freshPayload) {
  const before = new Set(oldPayload.issues.map((issue) => issue.id));
  const me = freshPayload.user?.id;
  const candidates = freshPayload.issues
    .filter((issue) => !before.has(issue.id) && issue.author_id === me)
    .sort((a, b) => a.id - b.id);
  const taken = new Set();
  const ids = {};
  const results = [];

  // Eltern vor Kindern, damit ein Kind sein schon erkanntes Oberticket findet.
  const pending = Object.keys(overlay.created).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  let progress = true;
  while (progress) {
    progress = false;
    for (const key of pending) {
      if (key in ids) continue;
      const created = overlay.created[key];
      const parent = created.parent in ids ? `i${ids[created.parent]}` : created.parent;
      if (isNew(parent)) continue; // Oberticket (noch) nicht erkannt
      const match = candidates.find((issue) => !taken.has(issue.id)
        && issue.subject === created.subject && issue.tracker_id === created.tracker_id
        && (parent[0] === 'p'
          ? issue.parent_id == null && issue.project_id === Number(parent.slice(1))
          : issue.parent_id === Number(parent.slice(1))));
      if (!match) continue;
      taken.add(match.id);
      ids[key] = match.id;
      results.push({ key, status: 'created', id: match.id });
      progress = true;
    }
  }
  return results;
}
