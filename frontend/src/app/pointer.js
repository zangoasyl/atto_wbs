// Der Zeiger auf der Karte: Klick wählt (und benennt beim zweiten Klick auf den Betreff um), Doppelklick
// zeigt nur den Ast oder beschriftet einen Rahmen, Ruhen über einem Knoten zeigt den Tooltip, Rechtsklick
// öffnet das Kontextmenü. Ziehen gehört nicht hierher (ui/dragdrop.js, ui/lasso.js, view/viewport.js).
//
// bindPointer({ state, container, stage, svg, scene, locale, focusMap, manySelected, pick, toggleNode, rollupFor,
//               setFocus, startRename, startFrameRename, showMenu, showFrameMenu }) →
//   hoverTip   der Tooltip (ui/hovertip.js), damit andere ihn wegnehmen können
// state (nur lesen): controller, mapView, groupBy, menu, editor, presenting, menuByKeyAt
// Beim Erzeugen: hängt sich an die Zeichnung (svg, scene) und an die Karte (container).
import { t } from '../i18n.js';
import { isGroupKey } from '../model/regroup.js';
import { createHoverTip } from '../ui/hovertip.js';
import { tipModel } from '../view/summary.js';

const RENAME_CLICK_DELAY = 400; // ms; ein Doppelklick soll nicht umbenennen
const DOUBLE_CLICK_MS = 350;     // so lange wartet das Umbenennen per Klick ab, ob ein Doppelklick daraus wird

export function bindPointer({
  state, container, stage, svg, scene, locale, focusMap, manySelected, pick, toggleNode, rollupFor,
  setFocus, startRename, startFrameRename, showMenu, showFrameMenu,
}) {
  let renameTimer = null; // Umbenennen per Klick wartet kurz ab, ob ein Doppelklick daraus wird
  let selectedAt = 0;

  scene.onToggle((key) => state.controller && toggleNode(key));
  scene.onSelect((key, event) => {
    if (!state.controller) return;
    focusMap();
    clearTimeout(renameTimer);
    const now = performance.now();
    // Eine Gruppe lässt sich wählen (für die Tastatur), gehört aber zu keiner Mehrfachauswahl.
    if (isGroupKey(key)) {
      if (!(event.ctrlKey || event.metaKey || event.shiftKey)) pick(key);
      return;
    }
    // Strg/Cmd+Klick nimmt ein Ticket zur Auswahl hinzu oder heraus, Umschalt+Klick nimmt es hinzu.
    if (key && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      selectedAt = now;
      state.controller.select(key, event.shiftKey ? { add: true } : { toggle: true });
      return;
    }
    // Wer mit gedrückter Taste knapp danebenklickt, soll die Auswahl nicht verlieren.
    if (!key && (event.ctrlKey || event.metaKey || event.shiftKey)) return;
    const onTitle = event.target.classList?.contains('wbs-subject');
    const alone = state.controller.selected.length <= 1;
    if (key && key === state.controller.selection && alone && onTitle && now - selectedAt > RENAME_CLICK_DELAY) {
      // Erst wenn kein zweiter Klick folgt – ein Doppelklick benennt nicht um.
      if (event.detail <= 1) {
        renameTimer = setTimeout(() => {
          if (state.controller.selection === key && !manySelected() && !state.menu) startRename(key);
        }, DOUBLE_CLICK_MS);
      }
      return;
    }
    if (key !== state.controller.selection) selectedAt = now;
    pick(key);
  });
  // Wer nach dem Klick gleich wieder drückt (Doppelklick, Ziehen), will nicht umbenennen.
  svg.addEventListener('pointerdown', () => clearTimeout(renameTimer), true);

  // Doppelklick: nur den Ast dieses Knotens zeigen – auf die Mitte eines gezeigten Asts: wieder die ganze Karte.
  svg.addEventListener('dblclick', (event) => {
    clearTimeout(renameTimer);
    if (!state.controller || !state.mapView || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target.closest?.('.wbs-toggle, .wbs-free-mark')) return;
    const label = event.target.closest?.('.wbs-frame-label');
    if (label) { // Doppelklick auf die Beschriftung eines Rahmens: beschriften
      startFrameRename(label.closest('.wbs-frame').dataset.key);
      return;
    }
    const key = event.target.closest?.('.wbs-node')?.dataset.key;
    if (!key || isGroupKey(key)) return; // eine Gruppe ist kein Ast der Karte
    if (key === state.mapView.rootKey) setFocus(null);
    else if ((state.groupBy ? state.controller.childrenOf(key) : state.mapView.kidsOf(key)).length) setFocus(key);
  });

  // Tooltip über einem Knoten: Summen und Warnungen. Nur mit der Maus, nach
  // kurzer Ruhe, und nie während gezogen, getippt oder ein Menü gezeigt wird.
  const hoverTip = createHoverTip(stage);
  function tipContent(key) {
    // Der gezeichnete Knoten: in einer Gruppen-Sicht auch eine Gruppe, die es im Baum nicht gibt.
    const node = state.controller ? state.mapView?.node(key) ?? state.controller.tree.nodes.get(key) : null;
    if (!node || state.menu || state.editor) return null;
    return tipModel(node, {
      rollup: rollupFor(key), warnings: state.controller.warnings().byNode.get(key) ?? [],
      t, locale, today: state.controller.payload.today ?? null, tree: state.controller.tree, dayOf: state.controller.dayOf,
    });
  }
  svg.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || event.buttons !== 0 || state.menu || state.editor) {
      hoverTip.hide();
      return;
    }
    const key = event.target.closest?.('.wbs-node')?.dataset.key ?? null;
    if (key == null || event.target.closest('.wbs-toggle, .wbs-free-mark, .wbs-icon')) hoverTip.hide(); // die haben ihren eigenen Hinweis
    else hoverTip.schedule(key, () => tipContent(key), event.clientX, event.clientY);
  });
  svg.addEventListener('pointerleave', () => hoverTip.hide());
  for (const type of ['pointerdown', 'wheel', 'keydown']) container.addEventListener(type, () => hoverTip.hide(), true);

  // Rechtsklick: Kontextmenü für den Knoten (oder die Auswahl, zu der er gehört) oder die leere Fläche.
  svg.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (state.presenting) return; // auch die Kontextmenü-Taste öffnet in der Präsentation nichts
    if (!state.controller || performance.now() - state.menuByKeyAt < 300) return; // die Tastatur hat es gerade geöffnet
    const frame = event.target.closest?.('.wbs-frame')?.dataset.key ?? null;
    if (frame != null) showFrameMenu(frame, event.clientX, event.clientY);
    else showMenu(event.target.closest?.('.wbs-node')?.dataset.key ?? null, event.clientX, event.clientY);
  });

  return { hoverTip };
}
