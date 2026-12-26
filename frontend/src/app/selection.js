// Was auf der Karte gewählt und was zugeklappt ist – in der Hierarchie und in einer Gruppen-Sicht
// (model/regroup.js). Die Steuerung kennt nur Knoten des Baums: Eine gewählte Gruppe und zugeklappte
// Gruppen merkt sich die Karte selbst.
//
// createSelection({ state, redraw, focusMap }) →
//   collapsedNow()        → Set der Schlüssel, die gerade zugeklappt gezeichnet werden
//   pick(key, options)    wählt einen gezeichneten Knoten (null: nichts); options wie controller.select
//   showNode(key)         wählt einen Knoten und klappt auf, was ihn verdeckt
//   toggleNode(key)       klappt einen Knoten oder eine Gruppe auf oder zu
//   rollupFor(key)        → die Summen eines gezeichneten Knotens
//   groupAt(key)          → die Gruppe, in die Loslassen auf diesem Knoten führt, oder null
//   manySelected()        → sind mehrere Knoten gewählt?
//   dragKeys(key)         → die Knoten, für die eine Geste an diesem gilt: die ganze Auswahl, wenn er dazugehört
//   dragTop(key)          → davon die obersten
//   drawnChildren(key)    → die Kinder, die von einem Knoten gezeichnet sind
//   lassoHits(area)       → die Tickets, die ein Rechteck der Karte berührt (Rückruf von ui/lasso.js)
//   addToSelection(keys)  nimmt, was der Auswahlrahmen berührt hat, zur Auswahl hinzu
// state: liest controller, mapView, lastLayout, groupBy, groupCollapsed, renders; schreibt pickedGroup
// redraw(): zeichnet Karte, Werkzeugleiste und Seitenleiste neu.
import { isGroupKey } from '../model/regroup.js';
import { sumOwn } from '../model/rollup.js';

export function createSelection({ state, redraw, focusMap }) {
  // Was gerade zugeklappt gezeichnet wird: in der Hierarchie die gemerkten Äste, in einer Gruppen-Sicht nur Gruppen.
  const collapsedNow = () => (state.groupBy ? state.groupCollapsed : state.controller.collapsed);

  // Wählt einen gezeichneten Knoten (null: nichts). Die Wahl einer Gruppe merkt sich die Karte selbst.
  function pick(key, options) {
    if (isGroupKey(key)) {
      if (state.pickedGroup === key) return;
      state.pickedGroup = key;
      if (state.controller.selection) state.controller.select(null); // zeichnet neu
      else redraw();
      return;
    }
    const hadGroup = state.pickedGroup != null;
    state.pickedGroup = null;
    const before = state.renders;
    state.controller.select(key, options);
    if (hadGroup && state.renders === before) redraw();
  }

  // Wählt einen Knoten und klappt auf, was ihn verdeckt.
  function showNode(key) {
    state.pickedGroup = null;
    if (!state.groupBy) {
      state.controller.show(key); // zeichnet neu
      return;
    }
    // Die gemerkten Äste der Hierarchie bleiben, wie sie sind: Hier verdeckt nur eine zugeklappte Gruppe.
    const group = state.mapView?.parentOf(key);
    if (isGroupKey(group)) state.groupCollapsed.delete(group);
    const before = state.renders;
    state.controller.select(key);
    if (state.renders === before) redraw();
  }

  function toggleNode(key) {
    if (!isGroupKey(key)) {
      state.controller.toggle(key);
      return;
    }
    if (state.groupCollapsed.has(key)) state.groupCollapsed.delete(key);
    else state.groupCollapsed.add(key);
    redraw();
  }

  // Die Summen eines gezeichneten Knotens: in der Hierarchie die seines Asts. In einer Gruppen-Sicht
  // stehen Ober- und Unteraufgaben nebeneinander – dort zählt jedes Ticket für sich und eine Gruppe ihre Tickets.
  function rollupFor(key) {
    const node = state.groupBy && key !== state.mapView.rootKey ? state.mapView.node(key) : null;
    if (!node) return state.controller.rollupOf(key);
    const members = node.kind === 'group' ? state.mapView.kidsOf(key).map((member) => state.mapView.node(member)) : [node];
    return sumOwn(members, { today: state.controller.payload.today ?? null });
  }

  // Die Gruppe, in die Loslassen auf diesem Knoten führt: er selbst oder die Gruppe des Tickets.
  function groupAt(key) {
    const group = isGroupKey(key) ? key : state.mapView.parentOf(key);
    return isGroupKey(group) ? state.mapView.node(group) ?? null : null;
  }

  const manySelected = () => Boolean(state.controller) && state.controller.selected.length > 1;
  // Die Knoten, die mit diesem zusammen gezogen werden: die ganze Auswahl, wenn er dazugehört. Dieselben sind
  // es, für die ein Wert gilt, der durch Ziehen gesetzt wird (app/values.js).
  const dragKeys = (key) => (state.controller.isSelected(key) && state.controller.selected.length > 1 ? state.controller.selected : [key]);
  // Davon die obersten – was unter einem anderen gezogenen hängt, wandert ohnehin mit.
  const dragTop = (key) => {
    const keys = dragKeys(key);
    return keys.length > 1 ? state.controller.topmost(keys) : keys;
  };

  // Die Mitte der Sicht ist nie zugeklappt.
  const drawnChildren = (key) => (key !== state.mapView.rootKey && collapsedNow().has(key) ? [] : state.mapView.kidsOf(key));

  function lassoHits(area) {
    if (!state.controller || !state.lastLayout) return [];
    const touched = [];
    for (const [key, box] of state.lastLayout.boxes) {
      if (state.mapView.node(key)?.kind !== 'issue') continue;
      if (box.x < area.x + area.w && box.x + box.w > area.x && box.y < area.y + area.h && box.y + box.h > area.y) touched.push(key);
    }
    return touched;
  }

  function addToSelection(keys) {
    if (!state.controller) return;
    state.controller.selectMany([...new Set([...state.controller.selected, ...keys])]);
    focusMap();
  }

  return {
    collapsedNow, pick, showNode, toggleNode, rollupFor, groupAt, manySelected, dragKeys, dragTop, drawnChildren,
    lassoHits, addToSelection,
  };
}
