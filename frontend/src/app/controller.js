// Zustand und Befehle der Karte, ohne Zeichnung und ohne Browser.
//
// Hält den geladenen Stand, den Verlauf der Auflage (für Rückgängig), die
// Auswahl und was auf- oder zugeklappt ist. Jeder Befehl prüft die Regeln,
// ändert den Zustand und meldet sich über onChange; gezeichnet wird woanders.

import { buildTree, visibleChildren, descendants } from '../model/tree.js';
import {
  emptyOverlay, isEmpty, effectiveIssues, createIssue, setField, setFields, moveNode, detachNode, deleteNode, restoreNode, pendingChanges,
  toRequest, rebase, canDiscard, discardChange, resolveMine, resolveTheirs, canResolveTheirs, goneTargets, snapshotBases, reviveDraft,
  carryOnEdits, carryOnOpen, goneIssues, holdUnseen,
} from '../model/overlay.js';
import {
  NOTHING_LOST, ticketsInDoubt, arrangementInDoubt, sentOf, detailEdits, byAnswer, byState, framesByState, settleByState, withShown, carryOnArrangement,
  turnedDown, countResults, layoutSummary, dropSaved, dropArranged, savedBefore, wholeSave, withoutUnseen,
} from '../model/outcome.js';
import {
  canSaveLayout, entryFor, placeNode, resetPosition, insertNode, resetLayout, discardLayout, dropLayoutKeys,
  layoutChangedKeys, layoutChanges,
} from '../model/arrange.js';
import {
  decorFor, setColor, toggleIcon, clearIcons, canAddIcon, branchColors, decorChangedKeys, decorChanges, discardDecor, dropDecorKeys,
} from '../model/decor.js';
import {
  framesFor, addFrame, updateFrame, removeFrame, frameChangedKeys, frameChanges, discardFrames, dropFrameKeys, adoptFrames,
  settleSentFrames,
} from '../model/frames.js';
import { sortByRank } from '../layout/order.js';
import { ApiError, newSaveId } from '../api.js';
import { canEditAnything, canCreateAnything, canCreateUnder, canRename, canDelete, canMove, canDrag, canDetach, movesProject, GROUPED } from '../model/rules.js';
import { createHistory } from '../state/history.js';
import { createDetails } from '../state/details.js';
import { createOutcome } from '../state/outcome.js';
import { rollups } from '../model/rollup.js';
import { warningSummary, zoneDay } from '../model/warnings.js';
import { fieldState, isRequired, commonChoices, detailValue, isDetailField, sameValue, cleanValue } from '../model/fields.js';

const OK = { ok: true };
const no = (reason) => ({ ok: false, reason });

const CHUNK_SIZE = 50; // so viele Änderungen je Anfrage; hält jede Anfrage kurz
const LAYOUT_CHUNK = 2000; // so viele Knoten der Anordnung je Anfrage (der Server nimmt höchstens 5000)
const later = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const changeKey = (change) => (change.op === 'create' ? change.key : `i${change.id}`);

// options: { payload, collapsed: [key], showClosed: boolean, onChange(reason),
//            onLost({ moves: [key], created: [key], reasons: { [key]: [Text] }, deleted: [key],
//                     stuck: [{ key, parent }], dropped: [key], hidden: [key], appeared: [{ key, subject }],
//                     vanished: [key], unknown: [key], subjects?: { [key]: Betreff },
//                     outside?: [key], partly?: [{ key, fields }], turned?: [{ key, errors? }], stays?: [key], lapsed?: [key] }):
//              Ein neuer Stand nimmt Umzügen das Ziel (reasons: der Grund, mit dem der Server einen solchen
//              Umzug abgelehnt hat) oder neuen Tickets das Oberticket, oder ein
//              zurückgenommenes Löschen ist schon geschehen, oder ein zurückgenommener Umzug ist schon
//              geschehen und lässt sich nicht zurückstellen (stuck; parent: Nummer des früheren Obertickets
//              außerhalb der Karte), oder der neue Stand führt ein geändertes Ticket nicht mehr. Dann sagt die Liste,
//              was in Redmine steht: nichts von der Änderung (dropped: nie gesendet; turned: abgelehnt mit errors, sonst
//              ein Konflikt), alles (hidden: Die Karte lädt es nicht mehr, weil es erledigt ist; outside: sonst), alles bis
//              auf einige Felder (partly) – oder es ließ sich nicht klären (lapsed). stays: Die Änderung ist zurückgenommen,
//              aber gespeichert, und die Karte kann sie nicht zurückstellen.
//              subjects: der Betreff solcher Tickets, wenn der geladene Stand sie nicht kennt;
//              oder ein wieder entferntes neues Ticket war schon angelegt und steht jetzt in der Karte
//              (appeared; key: sein Schlüssel im neuen Stand), oder es bleibt offen, ob eine zurückgenommene
//              Änderung ankam: Der neue Stand führt ihr Ticket nicht mehr (vanished), oder die Auskunft zu
//              seinen Detail-Feldern blieb aus (unknown);
//              gerufen, solange der alte Baum noch gilt (beim Zurückholen eines Entwurfs: sobald der Baum
//              dessen neue Tickets kennt),
//            io: { apply({ changes, layout?, save }, token) → Promise<{ results, layout?, data }>,
//                    (save: die Kennung der Anfrage, bei jeder eine neue)
//                  settle?({ save, sent? }, token) → Promise<{ state, answer?, data? }>,
//                    (was aus der Anfrage mit dieser Kennung wurde; sent: die Serverzeit des Stands beim Senden – siehe state/outcome.js; fehlt bei einem älteren Server)
//                  load({ settle }?) → Promise<Daten | { busy: true }>, token?() → Promise<Zeichenkette>,
//                    (settle: zum Nachsehen; { busy: true }, solange Redmine noch an einem Speichern der Person arbeitet)
//                  details?({ ids, fresh, history, state? }) → Promise<Auskunft>,
//                    (state: je Ticket auch sein Stand, wie die Karte ihn in issues führt – zum Nachsehen)
//                  comment?({ id, notes }, token) → Promise<{ issue: { id, updated_on, previous_on }, journal }> }, chunkSize,
//            onSend(): gleich geht eine Anfrage zum Speichern hinaus, und draft() trägt schon den Vermerk dazu: Hier wird der
//              Entwurf abgelegt. false (oder ein Promise darauf): nicht senden – ein anderer Tab hat ihn übernommen,
//            pause(ms) → Promise: wartet zwischen zwei Nachfragen, clock() → ms: die Uhr dazu }
// onChange-Gründe: 'select', 'view', 'create', 'edit', 'busy' (auch: waiting hat sich geändert), 'details'
export function createController({
  payload: initialPayload, collapsed: initiallyCollapsed = [], showClosed: initialShowClosed = false,
  onChange = () => {}, onRename = () => {}, onLost = () => {}, onSend = () => true, io = null, pause = later, clock,
  chunkSize = CHUNK_SIZE, layoutChunk = LAYOUT_CHUNK,
}) {
  // Namen von Personen und Versionen, die erst die Auskunft je Ticket mitbringt
  // (wählbar, aber noch an keinem Ticket der Karte). Sie ergänzen die Listen.
  const extra = { users: {}, versions: {} };
  const withExtras = (data) => (Object.keys(extra.users).length || Object.keys(extra.versions).length
    ? { ...data, users: { ...extra.users, ...data.users }, versions: { ...extra.versions, ...data.versions } }
    : data);
  let payload = initialPayload;
  let busy = false;        // ein Speichern läuft
  // Der Vermerk zu der Anfrage, deren Ausgang offen ist (model/outcome.js) – von kurz vor dem Senden, bis ihre Antwort da
  // oder geklärt ist, was aus ihr wurde; sonst null. Es ist höchstens eine: Vor der nächsten wird nachgefragt.
  let doubt = null;
  // Der Stand, den die Person vor sich hatte, als sie auf „Speichern“ klickte (siehe save), und was der Server in diesem
  // Speichern schon beurteilt hat. Nur während gespeichert wird.
  let seen = null;
  let judged = new Set();
  // Detail-Felder, die vor einem Neuladen mit offenem Ausgang hinausgingen, wenn die Antwort nicht abzuholen war:
  // { sent: { edits }, was } (siehe restoreDraft). Was Redmine in ihnen führt, weiß erst die Auskunft; bis sie gefragt
  // ist, gilt die Karte als ungespeichert.
  let detailsInQuestion = null;
  let looking = null;       // das laufende Nachsehen dazu
  let lookError = null;     // woran das letzte Nachsehen gescheitert ist (etwa: die Anmeldung ist abgelaufen), sonst null
  // Was das letzte Speichern oder Zurückholen eines Entwurfs der Person zu sagen hatte:
  //   shown  das Ticket, das dabei ungefragt in die Karte kam und dafür gewählt wurde (siehe reveal), sonst null
  //   noted  es gab etwas zu melden (onLost) – „alles stand schon in Redmine“ wäre dann zu viel gesagt
  //          (nicht bei hidden und outside: Das ist gespeichert und wird nur nicht mehr gezeigt)
  //   unsure gemeldet ist nur, dass etwas offen bleibt (vanished, unknown, lapsed) – dann wäre auch „nicht alles steht so
  //          in Redmine“ zu viel gesagt
  //   answer was aus der offenen Anfrage wurde, wenn der Server es gesagt hat: { saved, failed, gone, layout… } wie das
  //          Ergebnis von save() – lauter Nullen, wenn sie nie ankam; sonst null
  const NOTHING_SEEN = { shown: null, noted: false, unsure: false, answer: null };
  const UNSURE = ['vanished', 'unknown', 'lapsed'];
  const HARMLESS = ['hidden', 'outside'];
  let lastLook = NOTHING_SEEN;
  // Was restoreDraft gemeldet hat. Das Nachsehen danach (lookUp) meldet es mit: Die Oberfläche zeigt nur die letzte Meldung.
  let toldOnRestore = null;
  let progress = null;     // { done, total } während des Speicherns
  let lock = null;         // Grund, aus dem gerade nichts geändert werden darf
  const history = createHistory(emptyOverlay());
  let draft = null;      // Auflage mit einem Ticket, das gerade angelegt wird
  let creating = null;   // dessen Schlüssel
  let beforeCreate = null; // Auswahl vor dem Anlegen
  let selection = null;      // der zuletzt gewählte Knoten
  const chosen = new Set();  // alle gewählten; mehr als einer nur bei Tickets
  let showClosed = initialShowClosed;
  let tree = null;
  let grouped = false; // Gruppen-Sicht: Hierarchie und Anordnung sind gesperrt

  const overlay = () => draft ?? history.current;
  const treeOf = (state) => buildTree({ ...payload, issues: effectiveIssues(payload, state) });
  const rebuild = () => { tree = treeOf(overlay()); };
  rebuild();
  const collapsed = new Set(initiallyCollapsed.filter((key) => tree.nodes.has(key)));

  // Die gewählten Knoten von oben nach unten.
  const inOrder = () => (chosen.size <= 1 ? [...chosen]
    : [tree.rootKey, ...descendants(tree, tree.rootKey)].filter((key) => chosen.has(key)));

  // Wählt genau einen Knoten (oder keinen).
  function choose(key) {
    selection = key;
    chosen.clear();
    if (key != null) chosen.add(key);
  }

  function changed(reason) {
    rebuild();
    for (const key of [...chosen]) if (!tree.nodes.has(key)) chosen.delete(key);
    if (selection && !chosen.has(selection)) selection = inOrder().at(-1) ?? null;
    onChange(reason);
  }

  // Die Auskunft je Ticket: was es gerade erlaubt, dazu Beschreibung,
  // benutzerdefinierte Felder und Verlauf (siehe state/details.js).
  const details = createDetails({
    load: (request) => (io?.details ? io.details(request) : Promise.reject(new ApiError('server', 'kein Zugang zum Server'))),
  });
  details.onChange((lookups) => {
    // extra: nur nachgeladen, noch an keinem Ticket der Karte – zählt nicht für die Farben.
    for (const [id, user] of Object.entries(lookups.users ?? {})) extra.users[id] = { ...user, extra: true };
    for (const [id, version] of Object.entries(lookups.versions ?? {})) extra.versions[id] = { ...version, extra: true };
    payload = withExtras(payload);
    changed('details');
  });

  // Der Tag eines Zeitpunkts in der Zeitzone der Person, wie der Server sie nennt (payload.zone).
  let dayFn = null;
  let dayZone = null;
  const dayOf = (iso) => {
    if (!dayFn || dayZone !== (payload.zone ?? null)) {
      dayZone = payload.zone ?? null;
      dayFn = zoneDay(dayZone);
    }
    return dayFn(iso);
  };

  // Geladene Tickets nach Schlüssel, je Datenstand einmal aufgebaut.
  let issueIndex = null;
  let indexedFrom = null;
  const loadedIssue = (key) => {
    if (indexedFrom !== payload) {
      indexedFrom = payload;
      issueIndex = new Map(payload.issues.map((issue) => [`i${issue.id}`, issue]));
    }
    return issueIndex.get(key) ?? null;
  };

  function detailOf(key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== 'issue') return null;
    if (node.id == null) return details.peekFresh(node.data.project_id, node.data.tracker_id);
    return details.peek(node.id, loadedIssue(key)?.updated_on ?? null);
  }

  // Der Wert, den das Feld mit allen ungespeicherten Änderungen gerade hat.
  function currentValue(key, field) {
    const node = tree.nodes.get(key);
    if (!isDetailField(field)) return node.data[field] ?? null;
    const edited = node.id == null ? overlay().created[key] : overlay().edits[key];
    return edited && field in edited ? edited[field] : detailValue(detailOf(key), field);
  }

  // Zu diesem Ticket liefert der Server nichts: gelöscht oder nicht mehr sichtbar.
  function detailGone(key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== 'issue') return false;
    return node.id == null
      ? details.unavailableFresh(node.data.project_id, node.data.tracker_id)
      : details.unavailable(node.id, loadedIssue(key)?.updated_on ?? null);
  }

  const listOf = (keys) => (Array.isArray(keys) ? keys : [keys]);

  // Lässt sich das Feld für alle diese Tickets setzen – und, wenn ein Wert
  // genannt ist, auf diesen Wert? Was für eines nicht geht, geht für keines.
  function fieldCheck(keys, field, given) {
    const value = cleanValue(field, given);
    const list = listOf(keys);
    if (!list.length) return no('rules.nothing_selected');
    const found = [];
    for (const key of list) {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== 'issue') return no('rules.is_project');
      if (node.removed) return no('rules.removed');
      const detail = detailOf(key);
      // Liefert der Server zu dem Ticket nichts mehr, wird da auch nichts mehr geladen.
      if (!detail && detailGone(key)) return no('rules.details_gone');
      const state = fieldState(detail, field);
      if (!state.ok) return state;
      found.push(detail);
    }
    if (value === undefined) return OK;
    if (sameValue(value, null)) return found.some((detail) => isRequired(detail, field)) ? no('rules.field_required') : OK;
    const allowed = commonChoices(found, field);
    if (allowed && !listOf(value).every((item) => allowed.includes(item))) {
      return no(list.length === 1 ? 'rules.value_not_allowed_one' : 'rules.value_not_allowed');
    }
    return OK;
  }

  // Die obersten Tickets einer Auswahl: Was unter einem anderen gewählten
  // Ticket hängt, ist mit ihm gemeint.
  function topmost(keys) {
    const wanted = new Set(listOf(keys).filter((key) => tree.nodes.get(key)?.kind === 'issue'));
    const covered = (key) => {
      for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up)?.parent) if (wanted.has(up)) return true;
      return false;
    };
    return [tree.rootKey, ...descendants(tree, tree.rootKey)].filter((key) => wanted.has(key) && !covered(key));
  }

  // Wiederherstellen mehrerer: Alle obersten müssen zum Löschen vorgemerkt sein.
  function restoreCheck(keys) {
    const top = topmost(keys);
    if (!top.length) return no('rules.nothing_selected');
    return top.every((key) => history.current.deleted.includes(key)) ? OK : no('rules.not_deleted');
  }

  function removeCheck(keys) {
    const top = topmost(keys);
    if (!top.length) return no('rules.nothing_selected');
    for (const key of top) {
      const verdict = canDelete(tree, payload, key);
      if (!verdict.ok) return verdict;
    }
    return OK;
  }

  // Umhängen mehrerer Tickets: Was schon am Ziel hängt, bleibt einfach dort;
  // ist das Ziel für ein anderes nicht erlaubt, geht es für keines.
  function moveCheck(keys, targetKey) {
    const top = topmost(keys);
    if (!top.length) return no('rules.nothing_selected');
    if (top.includes(targetKey)) return no('rules.self');
    let movable = 0;
    for (const key of top) {
      const verdict = canMove(tree, payload, key, targetKey);
      if (verdict.ok) movable += 1;
      else if (verdict.reason !== 'rules.same_parent') return verdict;
    }
    return movable ? OK : no('rules.same_parent');
  }

  // Was an der gemeinsamen Anordnung ungespeichert ist: Knoten mit geändertem
  // Platz, geänderter Astfarbe oder geänderten Symbolen (jeder einmal) und
  // geänderte Rahmen. → { nodes: Zahl, frames: Zahl }
  function layoutPending(state, at) {
    const exists = (key) => at.nodes.has(key);
    const nodes = new Set([...layoutChangedKeys(payload, state, at), ...decorChangedKeys(payload, state, exists)]);
    return { nodes: nodes.size, frames: frameChangedKeys(payload, state, exists).length };
  }
  // Zahl dieser Änderungen – nur für Personen, die die Anordnung speichern
  // dürfen. Bei allen anderen gilt sie für die Sitzung.
  const layoutCount = (state = history.current, at = tree) => {
    if (!canSaveLayout(payload)) return 0;
    const pending = layoutPending(state, at);
    return pending.nodes + pending.frames;
  };
  // Der Baum des geladenen Stands, für die Frage, wo ein Knoten in Redmine hängt.
  let loadedTree = null;
  let loadedFrom = null;
  const baseParentOf = (key) => {
    if (loadedFrom !== payload) {
      loadedFrom = payload;
      loadedTree = buildTree(payload);
    }
    return loadedTree.nodes.get(key)?.parent ?? null;
  };
  // Was von der Anordnung jetzt gesendet würde: { nodes, frames }. Der Rest
  // wartet auf ein Ticket, das noch nicht gespeichert ist (neu angelegt oder
  // umgehängt). Platz und Gestaltung eines Knotens gehen in einem Eintrag.
  function layoutToSend(state = history.current, at = tree) {
    const exists = (key) => at.nodes.has(key);
    const nodes = { ...layoutChanges(payload, state, at, baseParentOf) };
    for (const [key, decor] of Object.entries(decorChanges(payload, state, exists))) {
      // „Platz weg“ und neue Farbe zugleich: Der Server löscht mit null nur den
      // Platz – als Eintrag mit leeren Feldern nimmt er die Farbe gleich mit.
      nodes[key] = nodes[key] === null
        ? { parent: payload.layout.nodes[key].parent, pos: null, side: null, rank: null, ...decor }
        : { ...nodes[key], ...decor };
    }
    return { nodes, frames: frameChanges(payload, state, exists) };
  }
  const readyCount = () => {
    const { nodes, frames } = layoutToSend();
    return Object.keys(nodes).length + Object.keys(frames).length;
  };
  const nothingPending = () => isEmpty(history.current) && layoutCount() === 0;
  // Das Recht an der Anordnung fehlt (inzwischen entzogen), und die Karte trägt Anordnung, die nicht in Redmine steht.
  const layoutDenied = () => {
    if (canSaveLayout(payload)) return false;
    const pending = layoutPending(history.current, treeOf(history.current));
    return pending.nodes + pending.frames > 0;
  };
  // So meldet ein Speichern, dass die Anordnung am fehlenden Recht hängt (wie eine Ablehnung des Servers).
  const deniedOutcome = (summary) => ({ ...summary, status: 'saved', layout: 'rejected', layoutError: null, layoutDenied: true });
  // Ist der Ausgang eines Speicherns offen – für Tickets, für die Anordnung oder (nach dem Zurückholen eines Entwurfs) für Detail-Felder?
  const outcomeOpen = () => Boolean(doubt) || Boolean(detailsInQuestion);
  const outcome = createOutcome({ io: io ?? {}, pause, clock, onWait: () => onChange('busy') }); // fragt nach, was aus einer Anfrage wurde

  // Übernimmt eine neue Auflage als Schritt im Verlauf. false, wenn sich
  // nichts geändert hat.
  function commit(next) {
    if (busy || lock || next === history.current) return false;
    history.push(next);
    changed('edit');
    return true;
  }

  // Gestalten lässt sich, was in der Karte steht und nicht zum Löschen vorgemerkt ist.
  function decorateCheck(keys) {
    const list = [keys].flat();
    if (!list.length) return no('rules.nothing_selected');
    return list.every((key) => tree.nodes.has(key) && !tree.nodes.get(key).removed) ? OK : no('rules.removed');
  }

  const can = {
    child: (key) => canCreateUnder(tree, payload, key),
    sibling: (key) => {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== 'issue') return no('rules.is_project');
      return canCreateUnder(tree, payload, node.parent);
    },
    rename: (key) => canRename(tree, payload, key),
    remove: (key) => canDelete(tree, payload, key),
    restore: (key) => (history.current.deleted.includes(key) ? OK : no('rules.not_deleted')),
    drag: (key) => canDrag(tree, payload, key),
    move: (key, targetKey) => canMove(tree, payload, key, targetKey),
    detach: (key) => canDetach(tree, payload, key),
    undo: () => (history.canUndo() ? OK : no('rules.nothing_to_undo')),
    redo: () => (history.canRedo() ? OK : no('rules.nothing_to_redo')),
    discard: (change) => (change.kind === 'layout' ? OK : canDiscard(history.current, tree, payload, change)),
    resolveTheirs: (key) => canResolveTheirs(history.current, tree, payload, key),
    // Bei offenem Ausgang gibt es immer etwas zu tun: nachsehen, was angekommen ist.
    save: () => (nothingPending() && !outcomeOpen() ? no('rules.nothing_to_save') : OK),
    // Anordnen darf jede Person; ob es gespeichert wird, ist eine andere Frage.
    arrange: (key) => {
      const node = tree.nodes.get(key);
      if (!node || node.removed) return no('rules.removed');
      return node.parent ? OK : no('rules.is_root');
    },
    resetPosition: (key) => (entryFor(payload, overlay(), tree, key)?.pos ? can.arrange(key) : no('rules.not_free')),
    resetLayout: () => (resetLayout(history.current, payload) === history.current ? no('rules.nothing_arranged') : OK),
    // Astfarbe und Symbole: an jedem Knoten der Karte, auch an der Mitte.
    decorate: decorateCheck,
    icon: (keys, icon) => {
      const verdict = decorateCheck(keys);
      if (!verdict.ok) return verdict;
      return canAddIcon(payload, history.current, [keys].flat(), icon) ? OK : no('rules.icons_full');
    },
    // Rahmen anlegen (um diese Knoten) oder ändern (ohne Angabe).
    frame: (keys = null) => (keys == null ? OK : decorateCheck(keys)),
    setField: fieldCheck,
    removeMany: removeCheck,
    restoreMany: restoreCheck,
    moveMany: moveCheck,
  };
  // Solange die Karte gesperrt ist (hold), geht nichts davon.
  // In einer Gruppen-Sicht steht außerdem alles still, was Hierarchie oder Anordnung ändert.
  const STRUCTURAL = new Set(['child', 'sibling', 'move', 'moveMany', 'detach', 'arrange', 'resetPosition', 'resetLayout', 'frame']);
  for (const [name, check] of Object.entries(can)) {
    can[name] = (...args) => {
      if (lock) return no(lock);
      return grouped && STRUCTURAL.has(name) ? GROUPED : check(...args);
    };
  }

  function beginCreate(parentKey) {
    if (busy || lock || grouped) return null;
    if (creating) cancelCreate();
    if (!can.child(parentKey).ok) return null;
    // Nach „Rückgängig“ zählt die Auflage von vorn. Ging unter einer Nummer schon ein neues Ticket hinaus, dessen Ausgang
    // offen ist, bekommt dieses eine andere: Sonst gälte es als jenes.
    const used = Object.keys(doubt?.created ?? {}).map((key) => Number(key.slice(1)));
    const created = createIssue({ ...history.current, seq: Math.max(history.current.seq, ...used) }, tree, payload, parentKey, '');
    draft = created.overlay;
    creating = created.key;
    beforeCreate = selection;
    choose(created.key);
    collapsed.delete(parentKey);
    changed('create');
    return created.key;
  }

  function cancelCreate() {
    if (!creating) return;
    draft = null;
    creating = null;
    choose(beforeCreate);
    changed('create');
  }

  const tellLost = (lost) => {
    const told = Object.keys(lost).filter((name) => Array.isArray(lost[name]) && lost[name].length);
    if (!told.length) return;
    const amiss = told.filter((name) => !HARMLESS.includes(name));
    if (amiss.length) lastLook = { ...lastLook, noted: true, unsure: (lastLook.unsure || !lastLook.noted) && amiss.every((name) => UNSURE.includes(name)) };
    onLost(lost);
  };

  // Was unter einem Ticket hängt, das ohnehin gelöscht werden sollte, ist kein eigener Verlust.
  const doomed = (key) => Boolean(tree.nodes.get(tree.nodes.get(key)?.parent)?.removed);

  // Übernimmt einen neuen Datenstand samt dazu passender Auflage. Der
  // Rückgängig-Verlauf beginnt neu, weil seine Schritte zum alten Stand gehören.
  // lost: was das Nachsehen nach offenem Ausgang dazu fand; sonst sagen es die Ergebnisse der Antwort.
  function adopt(fresh, next, results = [], lost = null) {
    const turned = turnedDown(history.current, fresh, results).filter(({ key }) => !doomed(key));
    tellLost(lost ?? {
      ...NOTHING_LOST(), ...goneTargets(history.current, fresh, results), ...(turned.length ? { turned } : {}),
      dropped: goneIssues(history.current, fresh, results, doomed).filter((key) => !turned.some((item) => item.key === key)),
    });
    const renamed = Object.fromEntries(results.filter((result) => result.status === 'created')
      .map((result) => [result.key, `i${result.id}`]));
    if (renamed[selection]) selection = renamed[selection];
    for (const [from, to] of Object.entries(renamed)) {
      if (collapsed.delete(from)) collapsed.add(to);
      if (chosen.delete(from)) chosen.add(to);
    }
    payload = withExtras(fresh);
    history.reset(next);
    // Wer sich Schlüssel gemerkt hat (z. B. den Fokus-Ast), erfährt, dass neue Tickets jetzt ihre Nummer tragen.
    if (Object.keys(renamed).length) {
      rebuild();
      onRename(renamed);
    }
    reveal(lost?.appeared);
  }

  // Zeigt, was ungefragt in die Karte kam: Das erste dieser Tickets wird gewählt, sein Ast aufgeklappt.
  function reveal(appeared = []) {
    if (!appeared.length) return;
    rebuild();
    const key = appeared.map((item) => item.key).find((item) => tree.nodes.has(item));
    if (!key) return;
    for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up).parent) collapsed.delete(up);
    choose(key);
    lastLook = { ...lastLook, shown: key };
  }

  // Die Auflage mit allem, was ein laufendes Speichern nicht bis zum Server gebracht hat und was auf dem Stand jetzt
  // strittig wäre (siehe save). Außerhalb eines Speicherns: die Auflage, wie sie ist.
  const heldBack = () => (seen && seen !== payload
    ? holdUnseen(history.current, payload, snapshotBases(seen, history.current), (key) => !judged.has(key))
    : history.current);

  // Die Grundwerte hinter den Änderungen (state). Nach dem Zurückholen eines ungeklärten Entwurfs gelten für das, was er
  // mitbrachte, seine: Der geladene Stand kann Gesendetes schon zeigen, oder was jemand anderes seither getan hat.
  function basesOf(state) {
    const bases = snapshotBases(payload, state);
    for (const [key, kept] of Object.entries(doubt?.bases ?? {})) bases[key] = { ...bases[key], ...kept };
    return bases;
  }

  // Der Wert eines Detail-Felds, den die Karte zeigt, wenn es keine Änderung daran gibt; undefined, solange die Auskunft fehlt.
  const loadedValue = (key, field) => (detailOf(key) ? detailValue(detailOf(key), field) : undefined);

  // In einem ungeklärten Entwurf kann eine Beschreibung schon angekommen sein, und die Auskunft zeigt sie so. Ab da ist sie die
  // Grundlage der Änderung: Stellte jemand den Text von vorher wieder her, gälte das sonst als „keine Änderung“.
  function onArrived(keys, field) {
    const state = history.current;
    const arrived = !doubt?.bases || !isDetailField(field) ? [] : keys.filter((key) => {
      const given = doubt.edits?.[key]?.[field];
      return given !== undefined && loadedValue(key, field) !== undefined && sameValue(loadedValue(key, field), given);
    });
    if (!arrived.length) return state;
    const next = { ...state, detailBase: { ...state.detailBase } };
    for (const key of arrived) next.detailBase[key] = { ...next.detailBase[key], [field]: loadedValue(key, field) };
    return next;
  }

  // Schickt eine Anfrage zum Speichern und liefert ihre Antwort – auch wenn sie unterwegs verloren ging: Dann holt die
  // Karte sie ab und verfährt mit ihr, als wäre sie angekommen. Weiß der Server von der Anfrage nichts und nimmt er sie
  // auch nicht mehr an, geht sie noch einmal hinaus (einmal), unter einer neuen Kennung.
  //   summary       was dieses Speichern bisher erreicht hat: Auch das steht im Vermerk
  //   note()        der Vermerk dazu; er steht im Entwurf, bevor sie hinausgeht (onSend)
  //   usable(reply) ist die Antwort zu gebrauchen?
  // → { reply, fetched? }        die Antwort; fetched: abgeholt – seither kann jemand anderes etwas geändert haben
  //   { error }                  sicher nicht gespeichert – oder offen, dann steht doubt noch
  //   { error, data, made? }     offen, und niemand weiß es: am Stand (data) messen; doubt steht noch. made: siehe find in state/outcome.js
  async function exchange(body, token, summary, note, usable) {
    for (let again = false; ; again = true) {
      const id = newSaveId();
      doubt = { ...note(), ...savedBefore(summary), save: id, user: payload.user?.id, ...(payload.now ? { now: payload.now } : {}) };
      if ((await onSend()) === false) {
        doubt = null;
        return { error: new ApiError('taken') };
      }
      let error;
      let reply;
      try {
        reply = await io.apply({ ...body, save: id }, token);
        if (!usable(reply)) throw new ApiError('server', 'unerwartete Antwort');
        doubt = null;
        return { reply };
      } catch (caught) {
        error = caught;
      }
      if (error instanceof ApiError && error.definite) {
        doubt = null;
        return { error };
      }
      let found;
      try {
        found = await outcome.find(doubt);
      } catch (reason) {
        lookError = reason;
        return { error };
      }
      reply = { ...found.answer, data: found.data };
      if (found.state === 'done' && usable(reply)) {
        doubt = null;
        return { reply, fetched: true };
      }
      if (found.state !== 'void') return { error, data: found.data, made: found.made };
      doubt = null;
      if (again) return { error: new ApiError('void') };
    }
  }

  // Der Server hat gesagt, was aus der offenen Anfrage wurde (answer; null: Sie kam nie an und kommt nicht mehr an).
  // Die Person kann seither weitergearbeitet haben (siehe byAnswer). → was byAnswer ergibt
  function answered(answer, fresh) {
    // Bei der Anordnung hält save() selbst zurück, was der neue Stand an Tickets anders führt.
    const bases = doubt.frames && !doubt.bases ? null : basesOf(history.current);
    const result = byAnswer({ overlay: history.current, bases, doubt, answer, payload, fresh, doomed, loaded: loadedValue });
    adopt(fresh, result.overlay, result.adopted, result.lost);
    return result;
  }

  // Niemand weiß, was aus der offenen Anfrage wurde: am Stand messen, was angekommen ist. Schon angelegte Tickets und
  // Rahmen werden erkannt, schon gespeicherte Änderungen fallen weg, inzwischen fremd Geändertes wird zum Konflikt.
  // Erkannt wird an dem, was hinausging: Wer inzwischen weitergearbeitet hat, bekommt nichts doppelt, und seine
  // Weiterarbeit wird zur Änderung daran.
  //   rows  was die Person seit dem Senden anlegte, auch wenn der Stand es nicht führt
  async function measured(fresh, rows) {
    const { frames } = doubt;
    if (frames) {
      const made = framesByState(doubt, fresh);
      const next = carryOnArrangement(settleSentFrames(withShown(history.current, doubt, payload, { made, loaded: loadedValue }), frames.sent, made, fresh), frames, fresh);
      adopt(fresh, doubt.bases ? reviveDraft(fresh, next, basesOf(history.current)) : rebase(next, fresh, []));
      return;
    }
    const held = await outcome.detailsInDoubt(sentOf(doubt), fresh);
    const found = byState({ overlay: history.current, doubt, payload, fresh, details: held, rows, loaded: loadedValue });
    const unseen = await outcome.unseenStates(found.carried.missing, found.sent.edits, found.now.edits);
    const result = settleByState({ measured: found, bases: basesOf(history.current), doubt, payload, fresh, unseen, doomed });
    adopt(fresh, result.overlay, result.adopted, result.lost);
  }

  // Fragt nach, was aus der offenen Anfrage wurde, und zieht die Karte nach.
  //   fresh, made  der Stand zum Messen, wenn die Nachfrage schon beantwortet ist, und was dazu kam (siehe exchange)
  // → { answer?, …was byAnswer ergibt }; null, wenn es offen bleibt (lookError nennt den Grund)
  async function settle(fresh = null, made = undefined) {
    try {
      const found = fresh ? { state: 'unknown', data: fresh, made } : await outcome.find(doubt);
      let result = {};
      if (found.state === 'unknown') await measured(found.data, found.made);
      else {
        const answer = found.state === 'done' ? found.answer : null;
        result = { answer, ...answered(answer, found.data) };
        lastLook = { ...lastLook, answer: wholeSave({}, result.counts, answer) };
      }
      doubt = null;
      lookError = null;
      return result;
    } catch (error) {
      lookError = error; // weiter offen: Der nächste Versuch fragt wieder.
      return null;
    }
  }

  // Nach dem Zurückholen eines Entwurfs mit offenem Ausgang: die Auskunft zu den Tickets holen, deren Detail-Felder
  // damals hinausgingen, und verfahren wie settle() – Angekommenes, das zurückgenommen ist, wird zur Änderung
  // zurück; Angekommenes, das blieb, ist erledigt; an Angekommenem Weitergearbeitetes baut auf ihm auf.
  // Mehrere Aufrufe teilen sich eine Anfrage. → Promise<true>, wenn nichts mehr offen ist.
  function settleDetails() {
    if (!detailsInQuestion) return Promise.resolve(true);
    looking ??= (async () => {
      const asked = detailsInQuestion;
      try {
        const found = await outcome.detailsInDoubt(asked.sent, payload);
        const carried = (state) => carryOnEdits(state, asked.sent, asked.was, payload, found);
        const settled = (state) => rebase(carried(state).overlay, payload, []);
        const mark = (state) => JSON.stringify([state.edits, state.detailBase]);
        // Zurückgenommen, und die Auskunft blieb aus: Ob es ankam, bleibt offen – das erfährt die Person.
        const unknown = carried(history.current).unknown;
        if (unknown.length) tellLost({ ...(toldOnRestore ?? NOTHING_LOST()), unknown });
        const next = settled(history.current);
        if (mark(next) !== mark(history.current)) {
          // Der Verlauf beginnt neu: Ein „Rückgängig“ nähme sonst die Rückstellung still wieder weg.
          history.reset(next);
          if (draft) draft = settled(draft); // ein Ticket, das gerade angelegt wird, bleibt
        }
        detailsInQuestion = null;
        lookError = null;
        return true;
      } catch (error) {
        lookError = error;
        return false; // weiter offen: Der nächste Versuch fragt wieder
      } finally {
        looking = null;
        changed('edit');
      }
    })();
    return looking;
  }

  // Was mit einem Ticket ginge, das ein Entwurf (saved) löschen soll. Fehlt es im neuen Stand, ist das kein eigener Verlust.
  const doomedIn = (saved) => (key) => Boolean(saved.doomed?.[key]) && !saved.deleted.includes(key);

  // Das Ende jedes Zurückholens: next ist die Auflage des Entwurfs auf dem geladenen Stand, lost, was dabei zu melden ist.
  // question: Detail-Felder, zu denen noch nachzusehen ist; answer: was der Server zu der offenen Anfrage sagte (lastLook).
  function takeBack(next, lost, question = null, answer = null) {
    lock = null;
    lookError = null;
    doubt = null;
    detailsInQuestion = question;
    lastLook = { ...NOTHING_SEEN, answer };
    const arranged = layoutCount(next, treeOf(next)) > 0;
    reveal(lost.appeared);
    const restored = (!isEmpty(next) || arranged) && commit(next);
    tellLost(lost); // erst jetzt: Der Baum kennt die neuen Tickets des Entwurfs mit ihrem Betreff
    toldOnRestore = lost;
    if (restored) return true;
    onChange('view'); // die Sperre ist weg, auch wenn sonst nichts geschah
    return false;
  }

  // Schickt die Anordnung, nach den Tickets. Was auf ein noch nicht
  // gespeichertes Ticket oder Umhängen wartet, bleibt in der Auflage. Plätze,
  // Farben und Symbole werden je Knoten zusammengeführt. Fehlt die Antwort, wird
  // nachgefragt, bevor noch einmal etwas hinausgeht (siehe exchange): Ein neuer Rahmen
  // entstünde sonst doppelt, und was die Person inzwischen zurücknimmt, stünde still
  // in Redmine.
  // Eine große Anordnung geht in Portionen (der Server nimmt je Anfrage nur eine begrenzte Zahl Knoten);
  // die Rahmen reisen mit der letzten.
  async function saveLayout(summary, token) {
    const sent = new Set();
    let result = summary;
    for (;;) {
      const { nodes, frames } = layoutToSend(history.current, treeOf(history.current));
      const fresh = Object.keys(nodes).filter((key) => !sent.has(key));
      const last = fresh.length <= layoutChunk;
      const keys = last ? fresh : fresh.slice(0, layoutChunk);
      for (const key of keys) sent.add(key);
      if (!keys.length && !(last && Object.keys(frames).length)) return result;
      const part = Object.fromEntries(keys.map((key) => [key, nodes[key]]));
      result = await saveLayoutPart(result, token, part, last ? frames : {});
      if (result.layout !== 'saved' || last) return result;
    }
  }

  async function saveLayoutPart(summary, token, nodes, frames) {
    const withFrames = Object.keys(frames).length > 0;
    const { reply, fetched, error, data } = await exchange(
      { changes: [], layout: withFrames ? { nodes, frames } : { nodes } }, token, summary,
      () => arrangementInDoubt(payload, nodes, frames),
      (given) => ['saved', 'rejected'].includes(given?.layout?.status) && Array.isArray(given.data?.issues),
    );
    if (error) {
      if (data && await settle(data)) {
        // Am Stand gemessen. Fehlt inzwischen das Recht, ist nicht gespeichert, was die Karte noch trägt – das sagt das Ergebnis.
        if (layoutDenied()) return deniedOutcome(summary);
        // Ist alles angekommen, was mit dieser Anfrage hinausging, war sie gelungen – nur die Antwort fehlte.
        // (Was sonst noch wartet – spätere Portionen, die Gestaltung eines noch nicht angelegten Tickets –, zählt hier nicht.)
        const left = layoutToSend(history.current, treeOf(history.current));
        const arrived = Object.keys(nodes).every((key) => !(key in left.nodes)) && Object.keys(frames).every((key) => !(key in left.frames));
        if (arrived) return { ...summary, status: 'saved', ...layoutSummary({ status: 'saved' }, summary) };
      }
      // layout: 'failed' sagt der Oberfläche, dass die Tickets davor gespeichert sind.
      return { ...summary, status: 'failed', layout: 'failed', error };
    }
    if (reply.layout.status === 'rejected') {
      adopt(reply.data, rebase(history.current, reply.data, []));
      return { ...summary, status: 'saved', ...layoutSummary(reply.layout) };
    }
    // Einzelne Knoten, die der Server nicht annimmt (inzwischen gelöscht, nicht
    // mehr sichtbar oder mit unbrauchbaren Werten), lassen sich auch später
    // nicht speichern. Dasselbe gilt für Rahmen; neu angelegte tragen danach ihre Nummer. Sagt die
    // Antwort zu den Rahmen nichts, bleiben deren Änderungen für das nächste Speichern stehen.
    const rejected = Object.keys(reply.layout.rejected ?? {});
    let next = dropDecorKeys(dropLayoutKeys(history.current, rejected), rejected);
    next = adoptFrames(dropFrameKeys(next, Object.keys(reply.layout.frames?.rejected ?? {})), reply.layout.frames?.created);
    if (fetched) next = dropArranged(next, nodes, frames, reply.layout);
    adopt(reply.data, rebase(next, reply.data, []));
    return { ...summary, status: 'saved', ...layoutSummary(reply.layout, summary) };
  }

  // Holt das Token der Sitzung frisch. Scheitert das, wurde nichts gesendet: Der Fehler steht dann fest (definite).
  async function tokenFor() {
    try {
      return await io.token();
    } catch (error) {
      throw error instanceof ApiError && error.definite ? error : new ApiError('offline', error?.message);
    }
  }

  // Schickt die Änderungen in Portionen. Jede Antwort bringt den neuen
  // Datenstand mit; danach ist die Karte wieder auf dem Stand von Redmine.
  // Grundlage jeder Änderung bleibt dabei der Stand, den die Person vor sich hatte (seen): Was jemand anderes
  // seit dem Laden geändert hat, meldet der Server auch in einer späteren Portion als Konflikt.
  // Geht eine Antwort verloren, holt die Karte sie ab und macht mit der nächsten Portion weiter (siehe exchange).
  // → { status: 'saved'|'settled'|'looked'|'nothing'|'failed'|'busy', saved, failed, gone, error?,
  //     ('settled': nur nachgesehen, alles stand schon da; 'looked': nachgesehen, aber es bleibt etwas zu entscheiden)
  //     layout?: 'saved'|'rejected', layoutRejected?: Zahl, layoutInvalid?: Zahl, layoutError?: Text }
  async function save() {
    const summary = { status: 'nothing', saved: 0, failed: 0, gone: 0 };
    if (busy) return { ...summary, status: 'busy' };
    if (!io) return { ...summary, status: 'failed', error: new ApiError('server', 'kein Zugang zum Server') };
    if (creating) cancelCreate();
    busy = true;
    progress = null;
    lastLook = NOTHING_SEEN;
    toldOnRestore = null;
    judged = new Set();
    onChange('busy');
    // Der Stand, den die Person vor sich hat. Ab dem ersten neuen Stand, den dieses Speichern übernimmt, eilt der
    // geladene ihm voraus; was noch nicht beim Server war, beruht weiter auf ihm.
    // (Ein Löschauftrag trägt immer den Stand, in dem die Person sein Löschen entschied, siehe doomed in overlay.js.)
    // Was dieses Speichern nicht bis zum Server gebracht hat (abgebrochen, zurückgehalten, schon vorher strittig), stünde
    // sonst auf dem neuen Stand: Führt der an einem solchen Ticket etwas anders als seen, wird es zum Konflikt (siehe holdUnseen).
    const holdBack = () => {
      const next = heldBack();
      if (next !== history.current) history.reset(next);
      seen = null;
    };
    // Zählt mit, was der Server geantwortet hat.
    const count = (counts) => { for (const [name, value] of Object.entries(counts)) summary[name] += value; };
    try {
      const looked = outcomeOpen();
      const arrangedLooked = Boolean(doubt?.frames);
      // Scheitert das Nachsehen, kommt sein Grund mit: Ist die Anmeldung abgelaufen, hilft „Verbindung abgebrochen“ niemandem.
      const lookFailed = () => ({ ...summary, status: 'failed', error: lookError ?? new ApiError('network') });
      const attempted = new Set();
      // Neue Tickets, die dieses Speichern nicht anlegen konnte. Was darunter hängt, geht nicht hinaus:
      // Über die Portionsgrenze könnte der Server den Bezug nicht auflösen. Es bleibt mit dem Grund
      // stehen, den der Server innerhalb einer Portion nennt.
      const failedNew = new Set();
      if (detailsInQuestion && !(await settleDetails())) return lookFailed();
      if (doubt) {
        // Nach dem Nachfragen zu Tickets ist schon zurückgehalten, was der neue Stand anders führt; zur Anordnung nicht.
        if (doubt.frames && !doubt.bases) seen = payload;
        const settled = await settle();
        if (!settled) return lookFailed();
        // Die Antwort der offenen Anfrage zählt, als wäre sie jetzt angekommen; Abgelehntes geht nicht gleich noch einmal hinaus.
        if (settled.answer) {
          count(settled.counts);
          Object.assign(summary, layoutSummary(settled.answer.layout));
          if (settled.answer.layout || summary.saved + summary.failed + summary.gone) summary.status = 'saved';
          for (const key of settled.refused) {
            attempted.add(key);
            if (key[0] === 'n') failedNew.add(key);
          }
        }
      }
      seen ??= payload;
      // War der Ausgang der Anordnung offen und fehlt jetzt das Recht, steht nicht in Redmine, was die Karte davon noch
      // trägt: Das sagt dieses Speichern, statt „alles stand schon da“ oder nichts zu melden.
      const denied = arrangedLooked && layoutDenied();
      // Nur nachgesehen, und alles stand schon da.
      if (looked && nothingPending()) return denied ? deniedOutcome(summary) : { ...summary, status: summary.status === 'saved' ? 'saved' : 'settled' };

      const todo = () => toRequest(payload, history.current, treeOf(history.current), seen).changes
        .filter((change) => !attempted.has(changeKey(change)));
      const holdOrphans = () => {
        for (;;) {
          const orphans = todo().filter((change) => typeof change.attrs?.parent_id === 'string' && failedNew.has(change.attrs.parent_id));
          if (!orphans.length) return;
          for (const change of orphans) {
            attempted.add(changeKey(change));
            if (change.op === 'create') failedNew.add(change.key);
          }
          summary.failed += orphans.length;
          const results = orphans.map((change) => ({ key: changeKey(change), status: 'skipped', reason: 'parent_failed' }));
          history.reset(rebase(history.current, payload, results, orphans));
        }
      };
      holdOrphans();
      let changes = todo();
      const total = changes.length;
      const asked = new Set(changes.map(changeKey));
      // Ob die Anordnung mitgeht, entscheidet das Recht beim Start: Wurde es
      // inzwischen entzogen, sagt der Server das, statt dass sie still liegen bleibt.
      const withLayout = layoutCount() > 0;

      // Das Token der Sitzung frisch holen. Scheitert das, wurde nichts gesendet.
      let token;
      if ((changes.length || withLayout) && io.token) {
        try {
          token = await tokenFor();
        } catch (error) {
          return { ...summary, status: 'failed', error };
        }
      }
      while (changes.length) {
        const part = changes.slice(0, chunkSize);
        progress = { done: attempted.size, total: Math.max(total, attempted.size + changes.length) };
        onChange('busy');
        const { reply, fetched, error, data, made } = await exchange(
          { changes: part }, token, summary,
          // Offen ist nur, was mit dieser Portion hinausging: Frühere sind beantwortet, spätere gingen nie hinaus.
          () => ticketsInDoubt(payload, heldBack(), part),
          (given) => Array.isArray(given?.results) && given.results.length === part.length && Array.isArray(given.data?.issues),
        );
        if (error) {
          if (data) {
            holdBack(); // vor dem Messen: Es vergleicht mit dem geladenen Stand, nicht mit dem gesehenen
            await settle(data, made);
          }
          return { ...summary, status: 'failed', error };
        }
        for (const change of part) attempted.add(changeKey(change));
        // Was der Server ablehnt oder zurückhält, ist damit nicht beurteilt: Er hat es am Stand von da geprüft – hat jemand
        // das Feld gleich danach geändert, zeigt es erst der neue Stand: holdBack macht daraus einen Konflikt.
        // (Ein Löschen beurteilt die geänderten Felder desselben Tickets nicht: Sie gingen nicht mit hinaus.)
        reply.results.forEach(({ key, status }, position) => {
          if (part[position].op !== 'delete' && status !== 'rejected' && status !== 'skipped') judged.add(key);
        });
        reply.results.forEach((result, position) => {
          if (part[position].op === 'create' && result.status !== 'created') failedNew.add(part[position].key);
        });
        count(countResults(reply.results));
        const current = fetched ? dropSaved(history.current, reply.results) : history.current;
        adopt(reply.data, rebase(current, reply.data, reply.results, part), reply.results);
        summary.status = 'saved';
        holdOrphans();
        changes = todo();
      }
      // Was hinausgehen sollte und stehen bleibt, ist auch nicht gespeichert: Ein neuer Stand hat es unterwegs strittig
      // gemacht – oder ein Löschen wartet darauf, dass über ein anderes entschieden wird.
      const left = pendingChanges(payload, history.current, treeOf(history.current))
        .filter(({ kind, key, held }) => !attempted.has(key) && (asked.has(key) || (kind === 'delete' && held?.status !== 'conflict')));
      summary.failed += left.length;
      if (left.length) summary.status = 'saved';
      const sentAll = withLayout ? await saveLayout(summary, token) : summary;
      const ended = denied && !withLayout && sentAll.status !== 'failed' ? deniedOutcome(sentAll) : sentAll;
      // Nur nachgesehen, und was bleibt, lässt sich gerade nicht senden (ein Konflikt): Auch das ist ein Ergebnis.
      return looked && ended.status === 'nothing' ? { ...ended, status: 'looked' } : ended;
    } finally {
      holdBack();
      busy = false;
      progress = null;
      changed('edit');
    }
  }

  // Summen und Warnungen: je Baumstand höchstens einmal berechnet, und erst, wenn jemand fragt.
  const derived = { tree: null, payload: null, sums: null, warnings: null, colors: null, colorsFor: null };
  function derivedNow() {
    if (derived.tree !== tree || derived.payload !== payload) {
      Object.assign(derived, { tree, payload, sums: null, warnings: null, colors: null, colorsFor: null });
    }
    return derived;
  }

  return {
    get payload() { return payload; },
    // Summen des Asts unter einem Knoten (model/rollup.js) oder null.
    rollupOf(key) {
      const now = derivedNow();
      now.sums ??= rollups(tree, { today: payload.today ?? null });
      return now.sums.get(key) ?? null;
    },
    // Warnhinweise der Karte (model/warnings.js): { byNode, totals, count }.
    warnings() {
      const now = derivedNow();
      now.warnings ??= warningSummary(tree, {
        tree, rules: payload.warnings?.rules ?? {}, staleDays: payload.warnings?.stale_days ?? 30, today: payload.today ?? null, dayOf,
      });
      return now.warnings;
    },
    // Der Tag eines Zeitpunkts in der Zeitzone der Person (für „lange unverändert“).
    dayOf,
    get busy() { return busy; },
    get progress() { return progress; },
    get unsettled() { return Boolean(doubt) && !doubt.frames; },
    // Ist der Ausgang eines Speicherns offen – für Tickets, für die Anordnung oder für Detail-Felder eines zurückgeholten Entwurfs?
    get outcomeOpen() { return outcomeOpen(); },
    // Sieht nach, was von den Detail-Feldern eines zurückgeholten Entwurfs mit offenem Ausgang angekommen ist
    // (siehe restoreDraft). → Promise<true>, wenn dazu nichts mehr offen ist; false, wenn die Auskunft nicht zu erreichen war.
    lookUp: () => settleDetails(),
    // Woran das letzte Nachsehen gescheitert ist (lookUp, restoreDraftSettled, zu Beginn eines Speicherns oder gleich
    // nach einer verlorenen Antwort): der Fehler, sonst null. kind 'busy': Redmine arbeitet noch am letzten Speichern.
    get lookError() { return lookError; },
    // Fragt die Karte gerade nach, was aus dem letzten Speichern wurde? 'asking', 'busy' (Redmine arbeitet noch daran) oder null.
    get waiting() { return outcome.waiting; },
    // Hört auf zu warten: Das Speichern oder Wiederherstellen endet, der Ausgang bleibt offen.
    stopWaiting: () => outcome.stop(),
    // Die Person verlässt die Seite (true) – es wird nicht mehr nachgefragt – oder kommt zu ihr zurück (false).
    setAway: (value) => outcome.away(value),
    // Was das letzte Speichern oder Zurückholen eines Entwurfs zu sagen hatte: { shown: Schlüssel | null, noted, unsure, answer } (siehe oben).
    get lastLook() { return lastLook; },
    save,

    // Einen Eintrag der Änderungsliste (aus pending()) verwerfen.
    discard(change) {
      if (!can.discard(change).ok) return false;
      if (change.kind === 'layout') return commit(discardFrames(discardDecor(discardLayout(history.current))));
      return commit(discardChange(history.current, tree, payload, change));
    },
    // Konflikt entscheiden: meinen Wert beim nächsten Speichern durchsetzen …
    resolveMine(key) {
      return commit(resolveMine(history.current, key, payload));
    },
    // … oder den Stand aus Redmine behalten.
    resolveTheirs(key) {
      return commit(resolveTheirs(history.current, tree, payload, key));
    },

    // Der Stand für den Entwurf im Browser.
    draft() {
      const state = doubt ? withShown(heldBack(), doubt, payload, { loaded: loadedValue }) : heldBack();
      // Ohne das Recht gilt die Anordnung nur für die Sitzung.
      const current = canSaveLayout(payload) ? state : { ...state, layout: {}, decor: {}, frames: {} };
      const stored = { overlay: current, bases: basesOf(state) };
      // Offener Ausgang: Der Entwurf trägt den Vermerk zu der Anfrage. Wer die Seite neu lädt und den Entwurf zurückholt,
      // bekommt so nichts doppelt – auch mitten im Speichern: Der Vermerk steht, bevor sie hinausgeht (siehe exchange).
      if (doubt) {
        const { bases, ...inDoubt } = withoutUnseen(doubt, heldBack(), loadedValue);
        return { ...stored, inDoubt };
      }
      if (!detailsInQuestion) return stored;
      // Detail-Felder eines zurückgeholten Entwurfs, zu denen noch nicht nachgesehen ist: Der Vermerk bleibt.
      const known = payload.issues.map((issue) => issue.id);
      return { ...stored, inDoubt: { created: {}, known, edits: detailsInQuestion.sent.edits, was: detailsInQuestion.was, deleted: [] } };
    },
    // Holt einen Entwurf zurück. false, wenn davon nichts mehr gilt.
    // inDoubt: Der Entwurf stammt aus einem Speichern mit offenem Ausgang, und die Antwort ließ sich nicht abholen (sonst
    // siehe restoreDraftSettled). Dann wird am geladenen Stand gemessen, was angekommen ist; die Weiterarbeit daran wird
    // zur Änderung am Ticket.
    // Detail-Felder bleiben dabei zunächst, wie sie sind: Was Redmine in ihnen führt, weiß erst die Auskunft.
    // Gingen welche hinaus, bleibt der Ausgang für sie offen, bis lookUp() oder das nächste Speichern nachsieht.
    // unseen: was die Auskunft zu Tickets des Entwurfs führt, die der geladene Stand nicht lädt (unseenStates). Nur was
    // sie belegt, heißt „gespeichert“; ohne sie – das Zurückholen selbst wartet auf nichts und fragt nicht – bleibt
    // offen, was aus den Änderungen an einem solchen Ticket wurde (lapsed). made: siehe byState (rows).
    restoreDraft({ overlay: saved, bases, inDoubt = null }, { unseen = {}, made: rows } = {}) {
      const under = doomedIn(saved);
      if (!inDoubt) {
        const lost = { ...NOTHING_LOST(), ...goneTargets(saved, payload), dropped: goneIssues(saved, payload, [], under) };
        return takeBack(reviveDraft(payload, saved, bases), lost);
      }
      const { frames } = inDoubt;
      let state = saved;
      // Was von der Anordnung hinausging, zuerst – solange die Auflage noch nicht auf dem geladenen Stand steht (siehe carryOnArrangement).
      if (frames) {
        const made = framesByState(inDoubt, payload);
        state = carryOnArrangement(settleSentFrames(saved, frames.sent, made, payload), frames, payload);
      }
      const found = byState({ overlay: state, doubt: inDoubt, payload, fresh: payload, rows });
      const result = settleByState({ measured: found, bases, doubt: inDoubt, payload, fresh: payload, unseen, doomed: under });
      const edits = io?.details ? detailEdits(found.sent, inDoubt.was ?? {}, payload) : {};
      return takeBack(result.overlay, result.lost, Object.keys(edits).length ? { sent: { edits }, was: inDoubt.was } : null);
    },
    // Wie restoreDraft, für einen Entwurf mit offenem Ausgang aber erst nach dem Nachfragen: Sagt der Server, was aus der
    // Anfrage wurde, gilt das. Sonst wird an einem frischen Stand gemessen – die geladene Seite kann einen zeigen, an dem
    // Redmine noch gearbeitet hat: An ihm gälte Angekommenes als nicht angekommen und ginge noch einmal hinaus. Fehlt dem
    // frischen Stand ein Ticket, das der Entwurf ändert, fragt die Karte vorher die Auskunft, ob Redmine es so führt.
    // → wie restoreDraft; null, wenn Redmine noch arbeitet oder sich nicht nachsehen oder nicht fragen ließ (lookError
    //   nennt den Grund): Dann ist nichts geschehen, und über den Entwurf ist weiter nicht entschieden.
    async restoreDraftSettled(stored) {
      const { overlay: saved, bases, inDoubt } = stored;
      if (!inDoubt || !io?.load) return this.restoreDraft(stored);
      lookError = null;
      let found;
      let unseen = {};
      try {
        found = await outcome.find(inDoubt);
        if (found.state === 'unknown') {
          // Erst fragen, dann übernehmen: Bleibt die Auskunft aus, ist nichts geschehen.
          const first = byState({ overlay: saved, doubt: inDoubt, payload: found.data, fresh: found.data, rows: found.made });
          unseen = await outcome.unseenStates(first.carried.missing, first.sent.edits, first.now.edits);
        }
      } catch (error) {
        lookError = error;
        return null;
      }
      const fresh = found.data;
      adopt(fresh, rebase(history.current, fresh, []));
      changed('view');
      if (found.state === 'unknown') return this.restoreDraft(stored, { unseen, made: found.made });
      const answer = found.state === 'done' ? found.answer : null;
      const result = byAnswer({ overlay: saved, bases, doubt: inDoubt, answer, payload: fresh, fresh, doomed: doomedIn(saved) });
      return takeBack(result.overlay, result.lost, null, wholeSave(inDoubt, result.counts, answer));
    },
    // Holt einen Entwurf mit offenem Ausgang zurück, OHNE dass geklärt ist, was angekommen ist – der Ausweg, wenn Redmine
    // nicht aufhört zu arbeiten oder sich nicht nachsehen lässt. Es geht weiter, nur das Speichern wartet: Es fragt zuerst
    // nach. Bis dahin kann in der Karte doppelt stehen, was angekommen ist. → true, wenn es etwas zurückzuholen gab
    restoreDraftOpen({ overlay: saved, bases, inDoubt }) {
      const next = carryOnOpen(saved, payload);
      lock = null;
      lastLook = NOTHING_SEEN;
      detailsInQuestion = null;
      doubt = { ...inDoubt, bases };
      if ((!isEmpty(next) || layoutCount(next, treeOf(next)) > 0) && commit(next)) return true;
      // Zu sehen ist davon nichts (etwa: ein Rahmen soll weg, und der Stand führt ihn schon nicht mehr). Fürs Klären bleibt es stehen.
      history.reset(next);
      changed('edit');
      return false;
    },
    // Sperrt alle Änderungen mit einem Grund, bis release() sie wieder freigibt.
    hold(reason) {
      if (creating) cancelCreate();
      lock = reason;
      onChange('view');
    },
    release() {
      lock = null;
      onChange('view');
    },
    get locked() { return lock; },
    get overlay() { return overlay(); },
    get tree() { return tree; },
    // Gruppen-Sicht: Die Karte zeigt die Tickets nach einem Feld geordnet statt nach der Hierarchie.
    get grouped() { return grouped; },
    setGrouped(value) { grouped = Boolean(value); },
    get selection() { return selection; },
    get selected() { return inOrder(); },
    isSelected: (key) => chosen.has(key),
    get creating() { return creating; },
    get collapsed() { return collapsed; },
    get showClosed() { return showClosed; },
    // Ein offener Ausgang zählt als ungespeichert: Was hinausging, steht vielleicht in Redmine, auch wenn es zurückgenommen ist.
    get dirty() { return !nothingPending() || outcomeOpen(); },
    get canSaveLayout() { return canSaveLayout(payload); },
    // Der Eintrag der Anordnung, der für den Knoten gerade gilt, oder null.
    layoutEntry: (key) => entryFor(payload, overlay(), tree, key),
    get canEdit() { return canEditAnything(payload); },
    get canCreate() { return canCreateAnything(payload); },
    can,

    childrenOf: (key) => sortByRank(
      visibleChildren(tree, key, { showClosed }),
      (child) => entryFor(payload, overlay(), tree, child)?.rank,
    ),
    // Ticket-Änderungen und, als ein Eintrag, die ungespeicherte Anordnung:
    // count Knoten sind geändert, ready davon lassen sich jetzt senden.
    pending: () => {
      const count = layoutCount();
      const layout = count ? [{ kind: 'layout', count, ready: readyCount(), frames: layoutPending(history.current, tree).frames }] : [];
      return [...pendingChanges(payload, history.current, tree), ...layout];
    },

    // Wählt einen Knoten. add: zur Auswahl hinzunehmen, toggle: hinzunehmen
    // oder herausnehmen. Mehr als einen gibt es nur bei Tickets.
    select(key, { add = false, toggle = false } = {}) {
      if (key != null && !tree.nodes.has(key)) return;
      if (!add && !toggle) {
        if (key === selection && chosen.size <= 1) return;
        choose(key);
        onChange('select');
        return;
      }
      if (key == null || tree.nodes.get(key).kind !== 'issue') return;
      for (const item of [...chosen]) if (tree.nodes.get(item)?.kind !== 'issue') chosen.delete(item);
      if (toggle && chosen.has(key)) {
        chosen.delete(key);
        if (selection === key || !chosen.has(selection)) selection = inOrder().at(-1) ?? null;
      } else {
        chosen.add(key);
        selection = key;
      }
      onChange('select');
    },

    // Wählt genau diese Tickets; Projektknoten und Unbekanntes fallen weg.
    // primary führt die Auswahl, wenn er dabei ist – sonst das erste Ticket.
    selectMany(keys, primary = null) {
      chosen.clear();
      for (const key of keys) if (tree.nodes.get(key)?.kind === 'issue') chosen.add(key);
      selection = chosen.has(primary) ? primary : inOrder()[0] ?? null;
      onChange('select');
    },

    // Die Auskunft zu einem Ticket, wenn sie geladen ist; sonst null.
    detailOf,
    // Wie es um die Auskunft zu diesem Knoten steht: 'ready' (geladen),
    // 'missing' (noch nicht geladen), 'gone' (der Server liefert zu diesem
    // Ticket nichts: gelöscht oder nicht sichtbar), 'none' (kein Ticket).
    detailState(key) {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== 'issue') return 'none';
      if (detailOf(key)) return 'ready';
      return detailGone(key) ? 'gone' : 'missing';
    },
    // true, wenn zu diesem Ticket auch der Verlauf geladen ist.
    hasHistory(key) {
      const node = tree.nodes.get(key);
      return Boolean(node?.id != null && details.hasHistory(node.id, loadedIssue(key)?.updated_on ?? null));
    },
    // Lädt die Auskunft für diese Knoten in einer Anfrage, soweit sie fehlt.
    async ensureDetails(keys, { history: withHistory = false } = {}) {
      const issues = [];
      const fresh = [];
      for (const key of listOf(keys)) {
        const node = tree.nodes.get(key);
        if (!node || node.kind !== 'issue') continue;
        if (node.id == null) fresh.push([node.data.project_id, node.data.tracker_id]);
        else issues.push({ id: node.id, stamp: loadedIssue(key)?.updated_on ?? null });
      }
      await details.ensure({ issues, fresh, history: withHistory });
    },

    // Der Wert eines Feldes mit allen ungespeicherten Änderungen.
    valueOf: (key, field) => (tree.nodes.get(key)?.kind === 'issue' ? currentValue(key, field) : null),

    // Die für alle diese Tickets erlaubten Werte eines Auswahlfeldes:
    // { ok, values, current, required } – current ist der gemeinsame Wert oder
    // undefined, wenn die Tickets verschiedene haben.
    choicesFor(keys, field) {
      const list = listOf(keys);
      const verdict = can.setField(list, field);
      if (!verdict.ok) return verdict;
      const found = list.map(detailOf);
      const values = commonChoices(found, field);
      if (!values) return no('rules.not_a_choice');
      const currents = list.map((key) => currentValue(key, field));
      const current = currents.every((value) => sameValue(value, currents[0])) ? currents[0] ?? null : undefined;
      return { ok: true, values, current, required: found.some((detail) => isRequired(detail, field)) };
    },

    // Setzt ein Feld für alle diese Tickets in einem Schritt. Liefert die Zahl
    // der geänderten Tickets; 0, wenn es für eines nicht geht oder nichts zu ändern ist.
    setField(keys, field, given) {
      const list = listOf(keys);
      const value = cleanValue(field, given);
      if (!can.setField(list, field, value ?? null).ok) return 0;
      const changing = list.filter((key) => !sameValue(currentValue(key, field), value));
      if (!changing.length) return 0;
      const bases = isDetailField(field)
        ? Object.fromEntries(changing.map((key) => [key, detailValue(detailOf(key), field)]))
        : {};
      return commit(setFields(onArrived(changing, field), payload, changing, field, value ?? null, { bases })) ? changing.length : 0;
    },

    // Merkt alle diese Tickets zum Löschen vor (die obersten; was darunter
    // hängt, ist mitgemeint). Liefert ihre Zahl.
    removeMany(keys) {
      if (!can.removeMany(keys).ok) return 0;
      const top = topmost(keys);
      let next = history.current;
      for (const key of top) next = deleteNode(next, tree, key, payload);
      return commit(next) ? top.length : 0;
    },

    // Die obersten dieser Tickets (was unter einem anderen von ihnen hängt,
    // ist mitgemeint), in der Reihenfolge der Karte.
    topmost,

    // Nimmt das Vormerken zum Löschen für alle diese Tickets zurück. Liefert ihre Zahl.
    restoreMany(keys) {
      if (!can.restoreMany(keys).ok) return 0;
      const top = topmost(keys);
      return commit(restoreNode(history.current, top, payload)) ? top.length : 0;
    },

    // Reiht alle diese Tickets (die obersten) unter parentKey vor beforeKey
    // ein (null: ans Ende), in der Reihenfolge der Karte. Was noch woanders
    // hängt, wird im selben Schritt umgehängt. Ist das Ziel für eines nicht
    // erlaubt, geschieht nichts. Liefert ihre Zahl.
    insertMany(keys, parentKey, beforeKey = null, { side = null, sides = null } = {}) {
      const top = topmost(keys).filter((key) => key !== beforeKey);
      if (!top.length || top.includes(parentKey)) return 0;
      for (const key of top) {
        if (!can.arrange(key).ok) return 0;
        if (tree.nodes.get(key).parent !== parentKey && !canMove(tree, payload, key, parentKey).ok) return 0;
      }
      let next = history.current;
      let current = tree;
      for (const key of top) {
        if (current.nodes.get(key).parent !== parentKey) {
          next = moveNode(next, current, payload, key, parentKey);
          current = treeOf(next);
        }
        next = insertNode(next, payload, current, key, beforeKey, { side, sides });
      }
      if (next === history.current) return 0;
      collapsed.delete(parentKey);
      chosen.clear();
      for (const key of listOf(keys)) if (tree.nodes.get(key)?.kind === 'issue') chosen.add(key);
      if (!chosen.has(selection)) selection = inOrder()[0] ?? null;
      return commit(next) ? top.length : 0;
    },

    // Hängt alle diese Tickets unter targetKey (die obersten; Unteraufgaben
    // folgen). Liefert die Zahl der umgehängten.
    moveMany(keys, targetKey) {
      if (!can.moveMany(keys, targetKey).ok) return 0;
      let next = history.current;
      let current = tree;
      let count = 0;
      for (const key of topmost(keys)) {
        if (!canMove(current, payload, key, targetKey).ok) continue;
        next = moveNode(next, current, payload, key, targetKey);
        current = treeOf(next);
        count += 1;
      }
      collapsed.delete(targetKey);
      chosen.clear();
      for (const key of listOf(keys)) if (tree.nodes.get(key)?.kind === 'issue') chosen.add(key);
      if (!chosen.has(selection)) selection = inOrder()[0] ?? null;
      return commit(next) ? count : 0;
    },

    // Wechseln Tickets beim gemeinsamen Umhängen das Projekt? Dann
    // { to, issues: [alle wechselnden Schlüssel], existing }, sonst null.
    projectSwitchMany(keys, targetKey) {
      const issues = [];
      let to = null;
      for (const key of topmost(keys)) {
        const info = movesProject(tree, key, targetKey);
        if (!info) continue;
        to = info.to;
        issues.push(...info.issues);
      }
      return issues.length ? { to, issues, existing: issues.filter((item) => item[0] === 'i').length } : null;
    },

    // Schickt einen Kommentar sofort ab, unabhängig von „Speichern“. Danach
    // kennt die Karte den neuen Stand des Tickets; die ungespeicherten
    // Änderungen und ihr Verlauf bleiben. Liefert den Eintrag des Verlaufs
    // oder scheitert mit einem ApiError.
    async comment(key, text) {
      const node = tree.nodes.get(key);
      const notes = String(text ?? '');
      if (!node || node.kind !== 'issue' || node.id == null) throw new ApiError('invalid', 'kein gespeichertes Ticket');
      if (!notes.trim()) throw new ApiError('invalid', '');
      if (!io?.comment) throw new ApiError('server', 'kein Zugang zum Server');
      const token = io.token ? await tokenFor() : undefined;
      const reply = await io.comment({ id: node.id, notes }, token);
      const stamp = reply?.issue?.updated_on;
      if (typeof stamp !== 'string' || !reply.journal) throw new ApiError('server', 'unerwartete Antwort');
      // previous_on: der Stand unmittelbar vor meinem Kommentar. Weicht er vom geladenen ab, hat jemand
      // das Ticket inzwischen geändert: Dann bleibt der geladene Stand maßgeblich – sonst prüfte ein
      // folgendes Löschen nicht mehr gegen die fremde Änderung – und die Auskunft wird neu geholt.
      const known = payload.issues.find((issue) => issue.id === node.id)?.updated_on ?? null;
      const before = reply.issue.previous_on;
      if (before != null && before !== known) {
        details.forget([node.id]);
      } else {
        payload = { ...payload, issues: payload.issues.map((issue) => (issue.id === node.id ? { ...issue, updated_on: stamp } : issue)) };
        details.touch(node.id, stamp, (detail) => ({
          ...detail, updated_on: stamp, journals: detail.journals ? [reply.journal, ...detail.journals] : detail.journals,
        }));
      }
      changed('details');
      return reply.journal;
    },

    toggle(key) {
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      onChange('view');
    },

    setShowClosed(value) {
      showClosed = Boolean(value);
      onChange('view');
    },

    // Wählt einen Knoten aus und klappt alles auf, was ihn verdeckt.
    show(key) {
      if (!tree.nodes.has(key)) return;
      for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up).parent) collapsed.delete(up);
      choose(key);
      onChange('view');
    },

    // Legt ein Ticket an, das erst mit commitCreate in den Verlauf kommt.
    beginCreate,
    beginSibling(key) {
      return can.sibling(key).ok ? beginCreate(tree.nodes.get(key).parent) : null;
    },
    cancelCreate,

    // Übernimmt das gerade angelegte Ticket. Ohne Betreff wird es verworfen.
    commitCreate(subject) {
      if (!creating) return null;
      const text = String(subject ?? '').trim();
      if (!text) { cancelCreate(); return null; }
      const key = creating;
      const next = setField(draft, payload, key, 'subject', text);
      draft = null;
      creating = null;
      history.push(next);
      changed('edit');
      return key;
    },

    rename(key, subject) {
      const text = String(subject ?? '').trim();
      if (!text || !can.rename(key).ok) return false;
      if (text === tree.nodes.get(key).data.subject) return false;
      return commit(setField(history.current, payload, key, 'subject', text));
    },

    remove(key) {
      if (!can.remove(key).ok) return false;
      const node = tree.nodes.get(key);
      if (node.state === 'new' && selection === key) choose(node.parent);
      return commit(deleteNode(history.current, tree, key, payload));
    },

    restore(key) {
      return can.restore(key).ok && commit(restoreNode(history.current, key, payload));
    },

    move(key, targetKey) {
      if (!can.move(key, targetKey).ok) return false;
      collapsed.delete(targetKey);
      choose(key);
      return commit(moveNode(history.current, tree, payload, key, targetKey));
    },

    // Löst ein Ticket von seinem Oberticket außerhalb der Karte.
    detach(key) {
      if (!can.detach(key).ok) return false;
      choose(key);
      return commit(detachNode(history.current, tree, payload, key));
    },

    // Legt einen Knoten frei ab: pos = [along, dy] zum Elternknoten, side nur
    // für Kinder der Wurzel, sides = die Seiten der Hauptäste, wie sie gerade stehen.
    place(key, { pos, side = null, sides = null }) {
      return can.arrange(key).ok && commit(placeNode(history.current, payload, tree, key, { pos, side, sides }));
    },

    resetPosition(key) {
      return can.resetPosition(key).ok && commit(resetPosition(history.current, payload, tree, key));
    },

    // Reiht einen Knoten unter parentKey vor beforeKey ein (null: ans Ende).
    // Hängt er noch woanders, wird er im selben Schritt umgehängt.
    insert(key, parentKey, beforeKey = null, { side = null, sides = null } = {}) {
      if (!can.arrange(key).ok) return false;
      let next = history.current;
      let nextTree = tree;
      const moves = tree.nodes.get(key).parent !== parentKey;
      if (moves) {
        if (!can.move(key, parentKey).ok) return false;
        next = moveNode(next, tree, payload, key, parentKey);
        nextTree = treeOf(next);
      }
      next = insertNode(next, payload, nextTree, key, beforeKey, { side, sides });
      if (next === history.current) return false;
      if (moves) {
        collapsed.delete(parentKey);
        choose(key);
      }
      return commit(next);
    },

    // Alles neu anordnen: jede Position, Seite und Reihenfolge der Karte fällt weg.
    resetLayout() {
      return can.resetLayout().ok && commit(resetLayout(history.current, payload));
    },

    // --- Gestalten: Astfarbe, Symbole, Rahmen (Teil der gemeinsamen Anordnung) ---

    // Farbe und Symbole des Knotens: { color: Name | null, icons: [Name] }.
    decorOf: (key) => decorFor(payload, overlay(), key),
    // Die Farbe des Asts, in dem der Knoten hängt: seine eigene, sonst die des
    // nächsten Vorfahren mit Farbe; null, wenn es keine gibt.
    branchColorOf(key) {
      const now = derivedNow();
      const state = overlay();
      if (now.colorsFor !== state) {
        now.colorsFor = state;
        now.colors = branchColors(tree, (item) => decorFor(payload, state, item).color);
      }
      return now.colors.get(key) ?? null;
    },
    // Die Rahmen der Karte, wie sie gerade gelten: [{ key, label, color, kind, nodes }].
    // Mitglieder, die es nicht mehr gibt, fehlen; ein Rahmen ohne Mitglieder auch.
    frames() {
      return framesFor(payload, overlay())
        .map((frame) => ({ ...frame, nodes: frame.nodes.filter((key) => tree.nodes.has(key)) }))
        .filter((frame) => frame.nodes.length > 0);
    },
    setColor(keys, color) {
      return can.decorate(keys).ok && commit(setColor(history.current, payload, [keys].flat(), color));
    },
    toggleIcon(keys, icon) {
      return can.icon(keys, icon).ok && commit(toggleIcon(history.current, payload, [keys].flat(), icon));
    },
    clearIcons(keys) {
      return can.decorate(keys).ok && commit(clearIcons(history.current, payload, [keys].flat()));
    },
    // Legt einen Rahmen um einen Ast ('branch', ein Knoten) oder um genau diese
    // Knoten ('nodes') an. → Schlüssel des Rahmens oder null.
    addFrame({ kind, nodes, color, label }) {
      if (!can.frame(nodes).ok) return null;
      const made = addFrame(history.current, { kind, nodes, color, label });
      return made.key && commit(made.overlay) ? made.key : null;
    },
    // Ändert Beschriftung oder Farbe eines Rahmens.
    updateFrame(key, patch) {
      return can.frame().ok && commit(updateFrame(history.current, payload, key, patch));
    },
    removeFrame(key) {
      return can.frame().ok && commit(removeFrame(history.current, payload, key));
    },

    // Wechselt key beim Umhängen unter targetKey das Projekt? Dann
    // { from, to, issues: [alle wechselnden Schlüssel], existing: Zahl der bestehenden Tickets darunter },
    // sonst null. Neue Tickets haben in Redmine noch nichts zu verlieren.
    projectSwitch(key, targetKey) {
      const info = movesProject(tree, key, targetKey);
      return info && { ...info, existing: info.issues.filter((item) => item[0] === 'i').length };
    },

    undo() {
      if (busy || lock) return false;
      if (creating) cancelCreate();
      if (!history.canUndo()) return false;
      history.undo();
      changed('edit');
      return true;
    },

    redo() {
      if (busy || lock || creating || !history.canRedo()) return false;
      history.redo();
      changed('edit');
      return true;
    },
  };
}
