// Schalter der Ansicht: wonach die Karte einfärbt und ordnet, wie viel eine Karte zeigt, welcher Eintrag
// der Legende hervorgehoben ist und ob Legende und Übersichtsfenster offen sind. Die Schalter zeichnen
// neu, soweit die Karte geladen ist – nur das Übersichtsfenster nicht: Es geht auf oder zu, ohne dass sich
// die Karte ändert. Jeder Schalter wird gemerkt (app/persist.js), die Hervorhebung nicht.
//
// createViewOptions({ state, toolbar, minimap, render, redraw, persist, dropCut }) →
//   setColorBy(mode)       das Feld, nach dem eingefärbt wird
//   setDensity(value)      wie viel eine Karte zeigt
//   setGroupBy(mode)       Gruppen-Sicht nach diesem Feld – oder (alles andere) die Hierarchie
//   toggleHighlight(key)   hebt die Tickets eines Eintrags der Legende hervor oder nimmt die Hervorhebung zurück
//   setLegendOpen(open)    die Legende ist auf- oder zugeklappt worden
//   toggleMinimap()        Übersichtsfenster auf oder zu → true
// state: liest controller, menu, editor; schreibt colorBy, density, groupBy, groupCollapsed, pickedGroup,
//   highlight, legendOpen, minimapOpen
// redraw(): zeichnet Karte, Werkzeugleiste und Seitenleiste neu. dropCut(): hebt das Vormerken zum Umhängen auf.
import { GROUP_MODES } from '../model/regroup.js';

export function createViewOptions({ state, toolbar, minimap, render, redraw, persist, dropCut }) {
  function setColorBy(mode) {
    state.colorBy = mode;
    if (!String(state.highlight).startsWith('warn:')) state.highlight = null; // die Einträge des alten Feldes gibt es nicht mehr
    if (state.controller) render();
    persist();
  }

  function setDensity(value) {
    state.density = value;
    if (state.controller) render();
    persist();
  }

  function setGroupBy(mode) {
    state.groupBy = GROUP_MODES.includes(mode) ? mode : null;
    state.groupCollapsed = new Set();
    state.pickedGroup = null;
    dropCut();
    if (state.controller) {
      state.menu?.close();
      state.editor?.commit();
      state.controller.setGrouped(state.groupBy != null); // Hierarchie und Anordnung stehen in einer Gruppen-Sicht still
      redraw();
    }
    persist();
  }

  function toggleHighlight(key) {
    state.highlight = state.highlight === key ? null : key;
    if (state.controller) render();
  }

  function setLegendOpen(open) {
    state.legendOpen = open;
    if (state.controller) render();
    persist();
  }

  function toggleMinimap() {
    state.minimapOpen = !state.minimapOpen;
    minimap.setOpen(state.minimapOpen);
    toolbar.setMinimap(state.minimapOpen);
    persist();
    return true;
  }

  return { setColorBy, setDensity, setGroupBy, toggleHighlight, setLegendOpen, toggleMinimap };
}
