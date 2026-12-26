// Farbskalen der Karte: Welche Farbe bekommt ein Ticket, wenn nach einem Feld
// eingefärbt wird, und welche Einträge zeigt die Legende dazu. Reine
// Funktionen ohne Bildschirmzugriff.

export const COLOR_MODES = ['status_id', 'tracker_id', 'priority_id', 'assigned_to_id', 'fixed_version_id', 'done_ratio'];

export const CLOSED_COLOR = '#9aa0a6';
export const NEW_COLOR = '#c5ced8';  // neues Ticket: sein Status steht erst nach dem Speichern fest
export const NONE_COLOR = '#aab2bd'; // „ohne“ und Werte, die die Karte nicht kennt

// Unterscheidbare Farben für Werte ohne Rangfolge. Die ersten acht sind die
// Statusfarben der ersten Etappen.
const PALETTE = [
  '#3b82c4', '#e0912b', '#2f9e6b', '#8a63d2', '#d6558b', '#17a2b8',
  '#b08900', '#5b6b7c', '#c2553d', '#6a9a1f', '#4f5fd1', '#a8528f',
];
const PRIORITY_STOPS = ['#7d93a8', '#3b82c4', '#e0912b', '#d64545', '#8e1b3f']; // niedrig → hoch
const DONE_STOPS = ['#b3bcc8', '#d9a520', '#2f9e6b'];                           // 0 % → 100 %
const DONE_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const toHex = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const mix = (from, to, share) => toHex(channels(from).map((value, i) => value + (channels(to)[i] - value) * share));

// Mischt die Farbe mit Weiß; share 0 lässt sie, 1 ergibt Weiß.
export function tint(color, share = 0.86) {
  return mix(color, '#ffffff', share);
}

// Farbe an der Stelle t (0…1) eines Verlaufs über mehrere Stützfarben.
function ramp(stops, t) {
  const at = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const low = Math.min(Math.floor(at), stops.length - 2);
  return mix(stops[low], stops[low + 1], at - low);
}

const numericIds = (lookup) => Object.keys(lookup ?? {}).map(Number).sort((a, b) => a - b);
const byPosition = (lookup) => numericIds(lookup).sort((a, b) => (lookup[a].position - lookup[b].position) || (a - b));
const compareLabels = (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });

// Status: alle Status nach Position; offene aus der Palette, erledigte grau.
function statusScale(payload) {
  const ids = byPosition(payload.statuses);
  const open = ids.filter((id) => !payload.statuses[id].closed);
  const color = (id) => {
    const status = payload.statuses?.[id];
    if (!status) return NONE_COLOR;
    return status.closed ? CLOSED_COLOR : PALETTE[open.indexOf(id) % PALETTE.length];
  };
  return {
    entries: ids.map((id) => ({
      key: String(id), value: id, label: payload.statuses[id].name, color: color(id), closed: payload.statuses[id].closed === true,
    })),
    keyOf: (data) => (data.status_id == null ? null : String(data.status_id)),
    color,
    missing: NEW_COLOR,
  };
}

function trackerScale(payload) {
  const ids = numericIds(payload.trackers);
  const color = (id) => (ids.includes(id) ? PALETTE[ids.indexOf(id) % PALETTE.length] : NONE_COLOR);
  return {
    entries: ids.map((id) => ({ key: String(id), value: id, label: payload.trackers[id].name, color: color(id) })),
    keyOf: (data) => (data.tracker_id == null ? null : String(data.tracker_id)),
    color,
    missing: NONE_COLOR,
  };
}

function priorityScale(payload) {
  const ids = byPosition(payload.priorities);
  const color = (id) => {
    const index = ids.indexOf(id);
    if (index < 0) return NONE_COLOR;
    return ramp(PRIORITY_STOPS, ids.length > 1 ? index / (ids.length - 1) : 0.25);
  };
  return {
    entries: ids.map((id) => ({ key: String(id), value: id, label: payload.priorities[id].name, color: color(id) })),
    keyOf: (data) => (data.priority_id == null ? null : String(data.priority_id)),
    color,
    missing: NONE_COLOR,
  };
}

// Zuständige und Versionen: Einträge nur für Werte, die an einem Ticket
// stehen, nach Namen sortiert, „ohne“ am Ende. Die Farbe richtet sich nach
// dem Rang der Nummer unter den Werten der Karte – so wechselt sie nicht,
// wenn Tickets aus- oder eingeblendet werden. Nur nachgeladene Namen (extra)
// zählen dabei nicht mit, solange sie an keinem Ticket stehen. slots merkt
// sich die vergebenen Plätze: Wer später dazukommt, nimmt den nächsten freien
// und verschiebt niemanden.
function referenceScale(field, lookup, issues, slots = null) {
  const present = new Set();
  for (const issue of issues) if (issue[field] != null) present.add(Number(issue[field]));
  const fromMap = numericIds(lookup).filter((id) => lookup[id]?.extra !== true);
  const known = [...new Set([...fromMap, ...present])].sort((a, b) => a - b);
  let slotOf = (id) => known.indexOf(id);
  if (slots) {
    for (const id of known) if (!slots.has(id)) slots.set(id, slots.size);
    slotOf = (id) => slots.get(id) ?? -1;
  }
  const color = (id) => (slotOf(id) >= 0 ? PALETTE[slotOf(id) % PALETTE.length] : NONE_COLOR);
  const entries = [...present]
    .map((id) => ({ key: String(id), value: id, label: lookup?.[id]?.name ?? `#${id}`, color: color(id) }))
    .sort(compareLabels);
  entries.push({ key: 'none', value: null, label: null, color: NONE_COLOR });
  return {
    entries,
    keyOf: (data) => (data[field] == null ? 'none' : String(data[field])),
    color: (id) => (id == null ? NONE_COLOR : color(Number(id))),
    missing: NONE_COLOR,
  };
}

// % erledigt in Zehnerschritten, abgerundet: 100 % steht nur bei wirklich fertigen Tickets.
function doneScale() {
  const step = (value) => Math.min(100, Math.max(0, Math.floor((Number(value) || 0) / 10) * 10));
  const color = (value) => ramp(DONE_STOPS, step(value) / 100);
  return {
    entries: DONE_STEPS.map((value) => ({ key: String(value), value, label: `${value} %`, color: color(value) })),
    keyOf: (data) => String(step(data.done_ratio)),
    color,
    missing: NONE_COLOR,
  };
}

// mode: eines aus COLOR_MODES (sonst Status). issues: die Tickets, deren Werte
// in der Legende stehen sollen (Daten der Knoten, mit ungespeicherten Änderungen).
// memory: ein Objekt, das der Aufrufer über die Zeichnungen hinweg behält – darin
// merkt sich die Skala, welche Farbe Zuständige und Versionen bekommen haben.
// → { mode, entries: [{ key, value, label, color, closed? }], keyOf(data), colorOf(data) }
//   label null bedeutet „ohne“; keyOf null: Das Ticket gehört zu keinem Eintrag.
export function colorScale(mode, payload, issues = payload.issues ?? [], memory = null) {
  const slotsFor = (field) => (memory ? (memory[field] ??= new Map()) : null);
  const chosen = COLOR_MODES.includes(mode) ? mode : 'status_id';
  let scale;
  if (chosen === 'status_id') scale = statusScale(payload);
  else if (chosen === 'tracker_id') scale = trackerScale(payload);
  else if (chosen === 'priority_id') scale = priorityScale(payload);
  else if (chosen === 'assigned_to_id') scale = referenceScale('assigned_to_id', payload.users, issues, slotsFor('assigned_to_id'));
  else if (chosen === 'fixed_version_id') scale = referenceScale('fixed_version_id', payload.versions, issues, slotsFor('fixed_version_id'));
  else scale = doneScale();

  return {
    mode: chosen,
    entries: scale.entries,
    keyOf: scale.keyOf,
    colorOf(data) {
      const value = data[chosen];
      if (value == null && chosen !== 'done_ratio') return scale.missing;
      return scale.color(chosen === 'done_ratio' ? value : Number(value));
    },
  };
}

// Zahl der Tickets je Eintrag, in Reihenfolge der Einträge; auch 0.
export function countByEntry(scale, issues) {
  const counts = new Map(scale.entries.map((entry) => [entry.key, 0]));
  for (const issue of issues) {
    const key = scale.keyOf(issue);
    if (counts.has(key)) counts.set(key, counts.get(key) + 1);
  }
  return counts;
}
