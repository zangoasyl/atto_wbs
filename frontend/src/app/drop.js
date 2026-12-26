// Umhängen, Einreihen und frei Ablegen durch Ziehen: beschreibt, was Loslassen an einer Stelle bedeutete
// (oder warum es dort nicht geht), und führt es aus – samt Rückfrage, wenn Tickets dabei das Projekt
// wechseln. Dazu, was zur gemeinsamen Anordnung gehört: die Seiten der Hauptäste und „Neu anordnen“.
//
// createDrop({ state, container, notice, focusMap, dragKeys, dragTop, drawnChildren, groupAt, computeLayout,
//              describeValue, describeSet, applyValue, applySet }) →
//   Rückrufe für ui/dragdrop.js:
//   canDrag(key)                     → lässt sich der Knoten ziehen?
//   dragCount(key, where)            → wie viele Tickets Loslassen an dieser Stelle beträfe
//   dragSlot(key, point)             → die Einfügestelle unter einem Punkt der Karte oder null
//   freeOver(key, over)              → über diesem Knoten losgelassen heißt „frei ablegen“
//   describeDrop(dragged, where)     → { ok, text }
//   dropNode(dragged, where)         Loslassen an einer erlaubten Stelle
//   Außerdem:
//   confirmSwitch(key, targetKey), confirmSwitchMany(keys, targetKey)
//                                    → Promise<boolean>: fragt nach, wenn bestehende Tickets das Projekt wechseln
//   arranged(done)                   wer die Anordnung nicht speichern darf, erfährt das beim ersten Mal
//   resetPosition()                  der gewählte Knoten kehrt an den Platz zurück, den die Karte ihm gäbe
//   resetWholeLayout()               „Neu anordnen“ für die ganze Karte, mit Rückfrage
// state: liest controller, mapView, lastLayout, lastCards, groupBy, focusKey; schreibt focusSides
// dragKeys(key): die Knoten, die mit diesem gezogen werden; dragTop(key): davon die obersten;
// drawnChildren(key): die gezeichneten Kinder eines Knotens (alle drei: app/selection.js). groupAt(key): die Gruppe an einem Knoten.
// describeValue … applySet: Werte setzen (app/values.js) – in einer Gruppen-Sicht und auf der Legende.
import { t } from '../i18n.js';
import { MAX_OFFSET, V_GAP, posFor } from '../layout/mindmap.js';
import { slotAt } from '../layout/order.js';
import { projectName, titleOf } from '../model/names.js';
import { GROUPED } from '../model/rules.js';
import { descendants, isDescendant } from '../model/tree.js';
import { confirmDialog } from '../ui/dialog.js';
import { SUCCESS_NOTICE_MS } from './constants.js';

export function createDrop({
  state, container, notice, focusMap, dragKeys, dragTop, drawnChildren, groupAt, computeLayout,
  describeValue, describeSet, applyValue, applySet,
}) {
  let toldUnsaved = false; // der Hinweis „wird nicht gespeichert“ kam schon
  let dragScope = null;    // der gezogene Knoten samt Teilbaum, für die Einfügestellen

  // Die Mitte bleibt, wo sie ist. In einer Gruppen-Sicht lassen sich nur Tickets ziehen: in eine andere Gruppe.
  function canDrag(key) {
    if (!state.controller || !state.mapView || key === state.mapView.rootKey) return false;
    return state.groupBy ? state.mapView.node(key)?.kind === 'issue' : state.controller.can.arrange(key).ok;
  }

  function dragCount(key, where) {
    if (where.kind === 'value' || (state.groupBy && where.kind === 'node')) return dragKeys(key).length;
    return where.kind === 'free' ? 1 : dragTop(key).length;
  }

  function dragSlot(key, point) {
    if (!state.lastLayout || state.groupBy) return null; // eine Gruppen-Sicht ordnet selbst an
    const { tree } = state.controller;
    if (dragScope?.key !== key || dragScope.tree !== tree) {
      // Zwischen den gezogenen Knoten und ihren Ästen gibt es keine Einfügestelle.
      const exclude = new Set();
      for (const item of dragKeys(key)) {
        exclude.add(item);
        for (const below of descendants(tree, item)) exclude.add(below);
      }
      dragScope = { key, tree, exclude };
    }
    return slotAt(state.lastLayout.boxes, drawnChildren, point, { exclude: dragScope.exclude, gap: V_GAP });
  }

  // Über dem eigenen Ast kann ein Knoten nie hängen; dort loslassen legt ihn frei ab.
  const freeOver = (key, over) => !state.groupBy && isDescendant(state.controller.tree, over, key);

  // Was Loslassen an dieser Stelle bedeutet – oder warum es dort nicht geht.
  //   where: { kind: 'node', target } | { kind: 'slot', parent, before, dir } | { kind: 'free', box }
  function describeDrop(dragged, where) {
    if (where.kind === 'value') return describeValue(where.value, dragged);
    if (state.groupBy) {
      // In einer Gruppen-Sicht führt Ziehen nur in eine andere Gruppe: Es setzt deren Wert.
      const group = where.kind === 'node' ? groupAt(where.target) : null;
      if (!group) return { ok: false, text: t(GROUPED.reason) };
      return describeSet(group.data.field, group.data.value, group.data.value == null ? null : group.data.name, dragged);
    }
    if (where.kind === 'free') return { ok: true, text: t('drop_free') };
    const top = dragTop(dragged);
    if (top.length > 1) return describeDropMany(top, where);
    const key = top[0] ?? dragged;
    const node = state.controller.tree.nodes.get(key);
    const targetKey = where.kind === 'slot' ? where.parent : where.target;
    if (where.kind === 'slot' && node.parent === targetKey) return { ok: true, text: t('drop_insert') };
    if (node.kind === 'project') return { ok: false, text: t('drop_project_fixed') };
    const verdict = state.controller.can.move(key, targetKey);
    if (!verdict.ok) return { ok: false, text: t(verdict.reason) };
    const target = state.controller.tree.nodes.get(targetKey);
    let text = t(target.kind === 'issue' ? 'drop_child' : 'drop_top', { target: titleOf(target) });
    if (where.kind === 'slot') text = t('drop_insert_under', { text });
    const change = state.controller.projectSwitch(key, targetKey);
    return { ok: true, text: change ? t('drop_switch', { text, project: projectName(state.controller.payload, change.to) }) : text };
  }

  // Dasselbe für mehrere gewählte Tickets: Ist das Ziel für eines nicht erlaubt, ist es gesperrt.
  function describeDropMany(keys, where) {
    const targetKey = where.kind === 'slot' ? where.parent : where.target;
    const count = keys.length;
    const verdict = state.controller.can.moveMany(keys, targetKey);
    if (!verdict.ok) {
      // Hängen alle schon dort, sortiert die Einfügestelle sie nur um.
      if (where.kind === 'slot' && verdict.reason === 'rules.same_parent') return { ok: true, text: t('drop_insert_many', { count }) };
      return { ok: false, text: t(verdict.reason) };
    }
    const target = state.controller.tree.nodes.get(targetKey);
    let text = t(target.kind === 'issue' ? 'drop_child_many' : 'drop_top_many', { count, target: titleOf(target) });
    if (where.kind === 'slot') text = t('drop_insert_under', { text });
    const change = state.controller.projectSwitchMany(keys, targetKey);
    return { ok: true, text: change ? t('drop_switch_many', { text, project: projectName(state.controller.payload, change.to) }) : text };
  }

  // Die Rückfrage, wenn bestehende Tickets beim Umhängen das Projekt wechseln – gemeinsam für ein Ticket und
  // für mehrere. change: was wechselt (controller.projectSwitch…) oder null; first(change): ihr erster Satz.
  // → Promise<boolean>: Es gibt nichts zu fragen (nichts wechselt, oder nur neue Tickets), oder es wurde zugestimmt.
  async function askSwitch(change, first) {
    if (!change || change.existing === 0) return true;
    return confirmDialog({
      parent: container,
      title: t('switch_title'),
      lines: [
        first(change),
        t('switch_effects'),
        [t('switch_version'), t('switch_tracker'), t('switch_relations'), t('switch_time')],
        t('switch_when'),
      ],
      confirm: t('switch_confirm'),
      cancel: t('cancel'),
    });
  }

  // Die beiden Rückfragen unterscheiden sich im ersten Satz – und darin, wonach die Steuerung gefragt wird –,
  // deshalb bleiben beide stehen: Für mehrere gewählte Tickets nennt er die Gesamtzahl und das Zielprojekt
  // („5 Tickets wechseln in das Projekt …“), für ein Ticket seinen Betreff, die Zahl seiner Unteraufgaben und
  // auch das Projekt, aus dem es kommt. Welche gilt, entscheidet der Aufrufer: Beim Ziehen mehrerer gewählter
  // Tickets ist es die erste, auch wenn nur eines davon ganz oben hängt.
  async function confirmSwitchMany(keys, targetKey) {
    return askSwitch(state.controller.projectSwitchMany(keys, targetKey),
      (change) => t(change.issues.length === 1 ? 'switch_count_one' : 'switch_count', { count: change.issues.length, to: projectName(state.controller.payload, change.to) }));
  }

  async function confirmSwitch(key, targetKey) {
    return askSwitch(state.controller.projectSwitch(key, targetKey), (change) => {
      const carried = change.issues.length - 1;
      const which = carried === 0 ? 'switch_one' : carried === 1 ? 'switch_with_one' : 'switch_many';
      return t(which, { subject: state.controller.tree.nodes.get(key).data.subject || '', count: carried, from: projectName(state.controller.payload, change.from), to: projectName(state.controller.payload, change.to) });
    });
  }

  // Die Seiten der Hauptäste, wie sie gerade gezeichnet sind.
  function currentSides() {
    const sides = {};
    for (const key of state.mapView.kidsOf(state.mapView.rootKey)) {
      const box = state.lastLayout.boxes.get(key);
      if (box) sides[key] = box.dir < 0 ? 'L' : 'R';
    }
    return sides;
  }

  // Was beim Anordnen unter parentKey zur Seite gespeichert wird. Die Seiten gehören zu den
  // Hauptästen der ganzen Karte; um die Mitte eines gezeigten Asts merkt sie sich nur dieser Fokus.
  function sideArgs(parentKey, side, keys) {
    if (parentKey !== state.mapView.rootKey) return { side: null, sides: null };
    if (state.focusKey == null) return { side, sides: currentSides() };
    state.focusSides = new Map(Object.entries(currentSides()));
    for (const key of keys) state.focusSides.set(key, side);
    return { side: null, sides: null };
  }

  // Wer die Anordnung nicht speichern darf, erfährt das beim ersten Anordnen oder Gestalten.
  function arranged(done) {
    if (!done || state.controller.canSaveLayout || toldUnsaved) return;
    toldUnsaved = true;
    notice.show('layout-unsaved', t('layout_not_saved'), 'info', { closable: true });
  }

  // Legt den Knoten dort ab, wo sein Abbild losgelassen wurde.
  function placeFree(key, box) {
    const { tree } = state.controller;
    const parentKey = tree.nodes.get(key).parent;
    const main = parentKey === state.mapView.rootKey;
    let parentBox = state.lastLayout.boxes.get(parentKey);
    if (!parentBox) return;
    let side = null;
    if (main) {
      side = box.x + box.w / 2 < parentBox.x + parentBox.w / 2 ? 'L' : 'R';
    } else if (!state.lastLayout.boxes.get(key)?.free) {
      // Verlässt der Knoten den Stapel, rückt sein Elternknoten nach. Der
      // Abstand zählt ab dessen neuem Platz, sonst spränge der Knoten.
      const trial = computeLayout((item) => state.lastCards.get(item), (item) => (item === key ? { pos: [0, 0] } : state.controller.layoutEntry(item)));
      parentBox = trial.boxes.get(parentKey) ?? parentBox;
    }
    const dir = main ? (side === 'L' ? -1 : 1) : parentBox.dir;
    const pos = posFor(parentBox, box, dir);
    if (!state.controller.isSelected(key)) state.controller.select(key); // eine Mehrfachauswahl, zu der er gehört, bleibt
    const done = state.controller.place(key, { pos, ...sideArgs(parentKey, side, [key]) });
    arranged(done);
    // Jenseits der Grenze landet der Knoten an ihr und nicht dort, wo er losgelassen wurde.
    if (done && pos.some((value) => Math.abs(value) > MAX_OFFSET)) {
      notice.show('layout-far', t('layout_too_far'), 'info', { timeout: SUCCESS_NOTICE_MS, closable: true });
    }
  }

  // Loslassen an einer erlaubten Stelle: umhängen, einreihen oder frei ablegen.
  async function dropNode(dragged, where) {
    if (where.kind === 'value') {
      applyValue(where.value, dragged);
      return;
    }
    if (state.groupBy) {
      const group = where.kind === 'node' ? groupAt(where.target) : null;
      if (group) applySet(group.data.field, group.data.value, dragged);
      return;
    }
    if (where.kind === 'free') {
      placeFree(dragged, where.box);
      focusMap();
      return;
    }
    const targetKey = where.kind === 'slot' ? where.parent : where.target;
    const top = dragTop(dragged);
    if (top.length > 1) {
      if (await confirmSwitchMany(top, targetKey)) {
        if (where.kind === 'slot') {
          const side = targetKey === state.mapView.rootKey ? (where.dir < 0 ? 'L' : 'R') : null;
          arranged(state.controller.insertMany(top, targetKey, where.before, sideArgs(targetKey, side, top)) > 0);
        } else {
          state.controller.moveMany(top, targetKey);
        }
      }
      focusMap();
      return;
    }
    const key = top[0] ?? dragged;
    const moves = state.controller.tree.nodes.get(key).parent !== targetKey;
    if (moves && !(await confirmSwitch(key, targetKey))) {
      focusMap();
      return;
    }
    if (where.kind === 'slot') {
      const side = targetKey === state.mapView.rootKey ? (where.dir < 0 ? 'L' : 'R') : null;
      arranged(state.controller.insert(key, targetKey, where.before, sideArgs(targetKey, side, [key])));
    } else {
      state.controller.move(key, targetKey);
    }
    focusMap();
  }

  function resetPosition() {
    if (state.controller?.selection) state.controller.resetPosition(state.controller.selection);
    focusMap();
  }

  // „Neu anordnen“ gilt für die ganze Karte und fragt deshalb nach.
  async function resetWholeLayout() {
    if (!state.controller?.can.resetLayout().ok) return;
    const confirmed = await confirmDialog({
      parent: container,
      title: t('reset_layout_title'),
      lines: [t('reset_layout_text'), t('reset_layout_keeps'), t(state.controller.canSaveLayout ? 'reset_layout_shared' : 'reset_layout_private')],
      confirm: t('reset_layout'),
      cancel: t('cancel'),
    });
    if (confirmed) state.controller.resetLayout();
    focusMap();
  }

  return {
    canDrag, dragCount, dragSlot, freeOver, describeDrop, dropNode,
    confirmSwitch, confirmSwitchMany, arranged, resetPosition, resetWholeLayout,
  };
}
