// Was die Tasten der Karte tun – welche Taste was auslöst, steht in ui/keys.js – und die Hilfe, die Tasten
// und Mausgesten auflistet.
//
// bindKeyboard({ state, container, stage, svg, scene, viewport, toolbar, legend, focusMap, covered, revealNode,
//                fitMap, pick, toggleNode, manySelected, drawnChildren, setFocus, createByKey, startRename,
//                removeSelection, startCut, cutNow, pasteInto, dropCut, showMenu, toggleDetails, toggleMinimap,
//                setFindText, toggleHighlight, redraw, save }) →
//   showHelp()   öffnet die Hilfe → true
// state: liest controller, mapView, lastLayout, focusKey, cutKeys, findText, highlight, menu, editor;
//   schreibt pickedGroup, menuByKeyAt
// Die Befehle kommen aus den anderen Modulen unter app/; hier steht nur, was allein die Tastatur betrifft:
// der Weg zum Nachbarn, was Esc der Reihe nach aufhebt, wo das Kontextmenü ohne Zeiger aufgeht.
// Beim Erzeugen: hört auf „keydown“ am Dokument (ui/keys.js).
import { neighbour } from '../model/navigate.js';
import { isGroupKey } from '../model/regroup.js';
import { openHelp } from '../ui/help.js';
import { bindKeys } from '../ui/keys.js';
import { MANY } from './constants.js';

export function bindKeyboard({
  state, container, stage, svg, scene, viewport, toolbar, legend, focusMap, covered, revealNode,
  fitMap, pick, toggleNode, manySelected, drawnChildren, setFocus, createByKey, startRename,
  removeSelection, startCut, cutNow, pasteInto, dropCut, showMenu, toggleDetails, toggleMinimap,
  setFindText, toggleHighlight, redraw, save,
}) {
  function showHelp() {
    state.menu?.close();
    state.editor?.commit();
    openHelp({ parent: container, onClose: () => focusMap() });
    return true;
  }

  bindKeys(container, svg, {
    // Pfeiltasten: zum Nachbarn in der gezeichneten Karte; mit Umschalt kommt er zur Auswahl hinzu.
    move: (direction, extend) => {
      if (!state.controller || !state.lastLayout) return false;
      const from = state.pickedGroup ?? state.controller.selection;
      if (!from || !state.lastLayout.boxes.has(from)) {
        pick(state.mapView.rootKey);
        revealNode(state.mapView.rootKey);
        return true;
      }
      const next = neighbour({
        boxes: state.lastLayout.boxes,
        parentOf: (key) => state.mapView.parentOf(key),
        childrenOf: drawnChildren,
      }, from, direction);
      if (next) {
        if (!isGroupKey(next)) pick(next, extend ? { add: true } : {});
        else if (!extend) pick(next); // eine Gruppe kommt zu keiner Auswahl hinzu
        revealNode(next);
      }
      return true; // die Pfeile rollen nie die Seite
    },
    toggle: () => {
      const key = state.pickedGroup ?? state.controller?.selection;
      if (!key || key === state.mapView?.rootKey || !state.mapView?.kidsOf(key).length) return Boolean(key);
      toggleNode(key);
      return true;
    },
    zoom: (factor) => {
      viewport.zoomCentered(factor, { left: legend.inset });
      return true;
    },
    fit: () => {
      fitMap();
      return true;
    },
    selectAll: () => {
      if (!state.controller || !state.lastLayout) return false;
      state.pickedGroup = null;
      state.controller.selectMany([...state.lastLayout.boxes.keys()].filter((key) => !isGroupKey(key)));
      return true;
    },
    help: () => showHelp(),
    details: () => toggleDetails(),
    minimap: () => toggleMinimap(),
    find: () => {
      toolbar.find.focus();
      return true;
    },
    // F zeigt nur den Ast des gewählten Knotens, Umschalt+F wieder die ganze Karte.
    focus: () => Boolean(state.controller?.selection) && !manySelected() && setFocus(state.controller.selection),
    unfocus: () => state.focusKey != null && setFocus(null),
    // Anlegen und Umbenennen gelten einem einzelnen Ticket.
    child: () => createByKey(false),
    sibling: () => createByKey(true),
    rename: () => manySelected() || startRename(),
    // Entf entfernt nur. Wiederherstellen kann allein die Schaltfläche (removeOrRestore in app/toolstate.js).
    remove: () => removeSelection(),
    undo: () => Boolean(state.controller?.undo()),
    redo: () => Boolean(state.controller?.redo()),
    cut: () => {
      if (!state.controller || (!state.controller.selection && !manySelected())) return false;
      return startCut(manySelected() ? state.controller.selected : [state.controller.selection]);
    },
    paste: () => {
      if (!state.controller || !cutNow().length) return false; // nichts vorgemerkt: die Taste gehört dem Browser
      pasteInto(manySelected() ? MANY : state.pickedGroup ?? state.controller.selection);
      return true;
    },
    deselect: () => {
      if (state.cutKeys.size) { // Esc hebt zuerst das Vormerken zum Umhängen auf …
        dropCut();
        redraw();
        return true;
      }
      if (state.findText !== '') { // … beendet dann die Suche: das Feld leeren, weiter wie beim Leeren von Hand …
        toolbar.find.clear();
        setFindText('');
        return true;
      }
      if (state.highlight != null) { // … dann die Hervorhebung – wie ein zweiter Klick auf ihren Eintrag der Legende
        toggleHighlight(state.highlight);
        return true;
      }
      if (!state.controller?.selection && !state.pickedGroup) return false;
      pick(null);
      return true;
    },
    save: () => save(),
    menu: () => {
      if (!state.controller) return false;
      state.menuByKeyAt = performance.now();
      const key = state.pickedGroup ?? state.controller.selection;
      const area = stage.getBoundingClientRect();
      let rect = key ? scene.rectOf(key) : null;
      if (rect) {
        viewport.reveal(rect, 40, covered()); // das Menü soll an einem sichtbaren Knoten hängen
        rect = scene.rectOf(key);
      }
      if (rect) showMenu(key, Math.min(rect.left + 24, rect.right), rect.bottom + 2);
      else showMenu(null, area.left + area.width / 2, area.top + area.height / 2);
      return true;
    },
  });

  return { showHelp };
}
