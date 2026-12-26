// Gestaltung in der Auflage: Astfarbe und Symbole je Knoten.
//
// overlay.decor = { [key]: { color?: Name | null, icons?: [Name] } }
//   nur die Felder, die vom geladenen Stand abweichen sollen.
//
// Der geladene Stand steht im Eintrag des Knotens in payload.layout.nodes
// (color, icons – beide fehlen, wenn nichts gesetzt ist). Farbe und Symbole
// gehören zum Knoten selbst, unabhängig davon, wo er hängt; auch die Mitte
// der Karte kann sie tragen.
//
// Jeder Befehl liefert eine neue Auflage; ändert er nichts, die alte.

// Dieselben Namen wie am Server (AttoWbs::LayoutStore).
export const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'violet', 'pink', 'grey'];
export const ICONS = ['flag', 'star', 'question', 'attention', 'check', 'clock', 'idea', 'risk', 'lock', 'pin'];
export const MAX_ICONS = 3;

const localOf = (overlay) => overlay.decor ?? {};
const isNew = (key) => key[0] === 'n';
const sameList = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);

function loadedFor(payload, key) {
  const entry = payload.layout?.nodes?.[key];
  return { color: entry?.color ?? null, icons: entry?.icons ?? [] };
}

// Farbe und Symbole, die für den Knoten gelten: { color: Name | null, icons: [Name] }.
export function decorFor(payload, overlay, key) {
  const base = loadedFor(payload, key);
  const local = localOf(overlay)[key];
  return {
    color: local && 'color' in local ? local.color : base.color,
    icons: [...(local && 'icons' in local ? local.icons : base.icons)],
  };
}

// Die Felder, die vom geladenen Stand abweichen, oder null.
function deltaOf(wanted, base) {
  const out = {};
  if ('color' in wanted && (wanted.color ?? null) !== base.color) out.color = wanted.color ?? null;
  if ('icons' in wanted && !sameList(wanted.icons, base.icons)) out.icons = [...wanted.icons];
  return Object.keys(out).length ? out : null;
}

const sameDelta = (a, b) => (a == null || b == null ? a == null && b == null
  : ('color' in a) === ('color' in b) && a.color === b.color
    && ('icons' in a) === ('icons' in b) && (!('icons' in a) || sameList(a.icons, b.icons)));

// Setzt für jeden Knoten, was change(jetzt) liefert ({ color?, icons? } oder null für „bleibt“).
function edit(overlay, payload, keys, change) {
  const decor = { ...localOf(overlay) };
  let any = false;
  for (const key of keys) {
    const wanted = change(decorFor(payload, overlay, key));
    if (!wanted) continue;
    const delta = deltaOf({ ...decor[key], ...wanted }, loadedFor(payload, key));
    if (sameDelta(delta, decor[key])) continue;
    if (delta) decor[key] = delta;
    else delete decor[key];
    any = true;
  }
  return any ? { ...overlay, decor } : overlay;
}

// Gibt den Knoten eine Astfarbe (null: keine).
export function setColor(overlay, payload, keys, color) {
  if (color !== null && !COLORS.includes(color)) return overlay;
  return edit(overlay, payload, keys, () => ({ color }));
}

// Lässt sich das Symbol für diese Knoten umschalten? Abwählen geht immer;
// vergeben nur, wenn wenigstens einer noch Platz hat.
export function canAddIcon(payload, overlay, keys, icon) {
  const now = keys.map((key) => decorFor(payload, overlay, key).icons);
  return now.every((icons) => icons.includes(icon)) || now.some((icons) => !icons.includes(icon) && icons.length < MAX_ICONS);
}

// Schaltet ein Symbol um: Tragen es alle, verschwindet es bei allen; sonst
// bekommen es alle, die es nicht tragen und noch Platz haben.
export function toggleIcon(overlay, payload, keys, icon) {
  if (!ICONS.includes(icon)) return overlay;
  const everywhere = keys.length > 0 && keys.every((key) => decorFor(payload, overlay, key).icons.includes(icon));
  return edit(overlay, payload, keys, ({ icons }) => {
    if (everywhere) return { icons: icons.filter((item) => item !== icon) };
    return icons.includes(icon) || icons.length >= MAX_ICONS ? null : { icons: [...icons, icon] };
  });
}

// Nimmt alle Symbole weg.
export function clearIcons(overlay, payload, keys) {
  return edit(overlay, payload, keys, ({ icons }) => (icons.length ? { icons: [] } : null));
}

// Die Farbe jedes Asts: die eigene Farbe eines Knotens, sonst die des
// nächsten Vorfahren, der eine hat. → Map key → Name (Knoten ohne Farbe fehlen).
//   colorOf(key)  die eigene Farbe des Knotens oder null
export function branchColors(tree, colorOf) {
  const out = new Map();
  const stack = [[tree.rootKey, null]];
  while (stack.length) { // ohne Rekursion, damit auch sehr tiefe Ketten gehen
    const [key, inherited] = stack.pop();
    const color = colorOf(key) ?? inherited;
    if (color) out.set(key, color);
    for (const child of tree.nodes.get(key)?.children ?? []) stack.push([child, color]);
  }
  return out;
}

function effective(payload, overlay, exists) {
  const out = [];
  for (const [key, local] of Object.entries(localOf(overlay))) {
    if (!exists(key)) continue;
    const delta = deltaOf(local, loadedFor(payload, key));
    if (delta) out.push([key, delta]);
  }
  return out;
}

// Die Knoten mit ungespeicherter Gestaltung. exists(key) sagt, ob es den Knoten gibt.
export function decorChangedKeys(payload, overlay, exists) {
  return effective(payload, overlay, exists).map(([key]) => key);
}

// Was an den Server geht: { [key]: { color?, icons? } }. Neue Tickets warten auf ihre Nummer.
export function decorChanges(payload, overlay, exists) {
  return Object.fromEntries(effective(payload, overlay, exists).filter(([key]) => !isNew(key)));
}

// Verwirft alle ungespeicherten Farben und Symbole.
export function discardDecor(overlay) {
  return Object.keys(localOf(overlay)).length ? { ...overlay, decor: {} } : overlay;
}

// Nimmt einzelne Knoten aus der ungespeicherten Gestaltung (etwa solche, die der Server nicht annimmt).
export function dropDecorKeys(overlay, keys) {
  const decor = { ...localOf(overlay) };
  let any = false;
  for (const key of keys) {
    if (!(key in decor)) continue;
    delete decor[key];
    any = true;
  }
  return any ? { ...overlay, decor } : overlay;
}

// Nach einem Speichern der Anordnung mit offenem Ausgang: Farbe oder Symbole, die hinausgingen, im Stand jetzt
// (payload) stehen und inzwischen zurückgenommen sind, werden zur Änderung zurück auf den Wert davor (siehe
// carryOnLayout in model/arrange.js). Vor rebaseDecor zu rufen.
//   sent  { [key]: Eintrag | null } wie an den Server gesendet; hier zählen color und icons
//   was   { [key]: Eintrag } die geladenen Einträge davor
export function carryOnDecor(overlay, sent, was, payload) {
  const before = { layout: { nodes: was ?? {} } };
  const decor = { ...localOf(overlay) };
  let any = false;
  for (const [key, wanted] of Object.entries(sent ?? {})) {
    if (!wanted) continue;
    const old = loadedFor(before, key);
    const now = loadedFor(payload, key);
    const back = {};
    const open = (field) => field in wanted && !(decor[key] && field in decor[key]);
    if (open('color') && now.color === wanted.color && old.color !== wanted.color) back.color = old.color;
    if (open('icons') && sameList(now.icons, wanted.icons) && !sameList(old.icons, wanted.icons)) back.icons = [...old.icons];
    if (!Object.keys(back).length) continue;
    decor[key] = { ...decor[key], ...back };
    any = true;
  }
  return any ? { ...overlay, decor } : overlay;
}

// Nach dem Speichern: neue Schlüssel werden zu Ticketnummern, und was jetzt
// so gespeichert ist, fällt weg.
export function rebaseDecor(decor, payload, renamed = (key) => key, exists = () => true) {
  const out = {};
  for (const [oldKey, local] of Object.entries(decor ?? {})) {
    const key = renamed(oldKey);
    if (!exists(key)) continue;
    const delta = deltaOf(local, loadedFor(payload, key));
    if (delta) out[key] = delta;
  }
  return out;
}
