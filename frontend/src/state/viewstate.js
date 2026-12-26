// Ansichtszustand, den sich der Browser je Person und Projekt merkt:
// eingeklappte Äste, „Erledigte zeigen“, Zoom und Ausschnitt, wonach
// eingefärbt wird, ob die Legende und ob die Seitenleiste (Details) offen ist,
// wie viel eine Karte zeigt (Dichte), ob das Übersichtsfenster offen ist, der Filter,
// die letzte Wahl im Export-Dialog und die Tiefe der Präsentation
// (detailsOpen null: noch nicht entschieden – dann richtet sie sich nach dem Platz).
// Er gehört nicht zur gemeinsamen Anordnung.
import { COLOR_MODES } from '../view/coloring.js';
import { DENSITIES } from '../view/nodecard.js';
import { GROUP_MODES } from '../model/regroup.js';
import { normalizeExportOptions } from '../export/geometry.js';
import { DEPTHS } from '../model/present.js';

const PREFIX = 'attoWbs:';

function defaults() {
  // zoom null bedeutet: Karte einpassen. fresh: noch nie gespeichert.
  return { collapsed: [], showClosed: false, zoom: null, panX: 0, panY: 0, colorBy: 'status_id', legendOpen: true, detailsOpen: null, density: 'standard', minimapOpen: true, filter: null, groupBy: null, export: normalizeExportOptions(null), presentDepth: 1, fresh: true };
}

const finite = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

// id: '<Personen-ID>:<Projektschlüssel>'
export function loadViewState(storage, id) {
  const state = defaults();
  let stored;
  try {
    const raw = storage?.getItem(PREFIX + id);
    if (raw == null) return state;
    stored = JSON.parse(raw);
  } catch {
    return state;
  }
  if (!stored || typeof stored !== 'object') return state;
  return {
    collapsed: Array.isArray(stored.collapsed) ? stored.collapsed.filter((key) => typeof key === 'string') : [],
    showClosed: stored.showClosed === true,
    zoom: finite(stored.zoom, null),
    panX: finite(stored.panX, 0),
    panY: finite(stored.panY, 0),
    colorBy: COLOR_MODES.includes(stored.colorBy) ? stored.colorBy : 'status_id',
    legendOpen: stored.legendOpen !== false,
    detailsOpen: typeof stored.detailsOpen === 'boolean' ? stored.detailsOpen : null,
    density: DENSITIES.includes(stored.density) ? stored.density : 'standard',
    minimapOpen: stored.minimapOpen !== false,
    // Gruppen-Sicht: das Feld, nach dem die Tickets geordnet sind; null: die Hierarchie
    groupBy: GROUP_MODES.includes(stored.groupBy) ? stored.groupBy : null,
    // Der Filter, wie er gemerkt wurde; ob seine Werte noch gelten, prüft normalizeFilter mit den Kartendaten.
    filter: stored.filter && typeof stored.filter === 'object' && !Array.isArray(stored.filter) ? stored.filter : null,
    export: normalizeExportOptions(stored.export),
    presentDepth: DEPTHS.includes(stored.presentDepth) ? stored.presentDepth : 1,
    fresh: false,
  };
}

export function saveViewState(storage, id, state) {
  const { collapsed, showClosed, zoom, panX, panY, colorBy, legendOpen, detailsOpen, density, minimapOpen, filter = null, groupBy = null, presentDepth = 1 } = state;
  try {
    storage?.setItem(PREFIX + id, JSON.stringify({
      collapsed, showClosed, zoom, panX, panY, colorBy, legendOpen, detailsOpen, density, minimapOpen, filter, groupBy,
      export: normalizeExportOptions(state.export), presentDepth,
    }));
  } catch {
    // Speicher voll oder gesperrt: Der Zustand gilt dann nur für diese Sitzung.
  }
}
