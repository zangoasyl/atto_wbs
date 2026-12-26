// Merkt sich die Ansicht im Browser (state/viewstate.js): eingeklappte Äste, Schalter, Filter, die letzte
// Wahl in den Dialogen und den Ausschnitt.
//
// createPersist({ state, view, viewId, viewport, safeStorage }) →
//   persist()       jetzt merken
//   persistSoon()   gleich merken (bündelt Zoomen und Verschieben)
// state (nur lesen): controller, showClosed, colorBy, legendOpen, detailsChosen, density, minimapOpen, groupBy,
//   filter, exportOptions, presentDepth, viewportReady, focusKey, presenting, outsideView
// view: der Stand, mit dem die Seite geladen wurde – er gilt weiter, solange die Karte noch lädt.
// Beim Erzeugen: Verlässt die Person die Seite, wird ein noch ausstehendes Merken nachgeholt.
import { saveViewState } from '../state/viewstate.js';

export function createPersist({ state, view, viewId, viewport, safeStorage }) {
  // Klappen und Schalter werden sofort gemerkt, Zoomen und Verschieben
  // gebündelt, weil sie viele Ereignisse in kurzer Zeit auslösen.
  let saveTimer = null;
  // Gemerkt wird der Ausschnitt der ganzen Karte in der Hierarchie – nicht der eines Asts oder einer
  // Gruppen-Sicht. Bevor der gemerkte Ausschnitt gesetzt ist, bleibt er, wie er war.
  function spotToKeep() {
    if (!state.viewportReady) return { zoom: view.zoom, panX: view.panX, panY: view.panY };
    // Während einer Präsentation gilt der Ausschnitt von davor.
    if (state.focusKey == null && state.groupBy == null) return state.presenting ? state.presenting.before : viewport.get();
    return state.outsideView ?? { zoom: null, panX: 0, panY: 0 };
  }
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const collapsed = state.controller ? [...state.controller.collapsed] : view.collapsed;
    saveViewState(safeStorage(), viewId, {
      collapsed,
      showClosed: state.showClosed,
      colorBy: state.colorBy,
      legendOpen: state.legendOpen,
      detailsOpen: state.detailsChosen,
      density: state.density,
      minimapOpen: state.minimapOpen,
      groupBy: state.groupBy,
      filter: state.controller ? state.filter : view.filter,
      export: state.exportOptions,
      presentDepth: state.presentDepth,
      ...spotToKeep(),
    });
  }
  function persistSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 250);
  }
  window.addEventListener('pagehide', () => { if (saveTimer) persist(); });

  return { persist, persistSoon };
}
