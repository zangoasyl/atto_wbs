// Die Anordnung in der Auflage: freie Positionen, Seiten und Reihenfolge.
//
// overlay.layout = { [key]: Änderung | null }
//   Änderung { parent, pos?, side?, rank? }
//            nur die Felder, die von der gespeicherten Anordnung abweichen
//            sollen; parent ist der Elternknoten, für den sie gilt. So
//            überschreibt, wer Geschwister umsortiert, nicht die Position,
//            die jemand anderes inzwischen gespeichert hat.
//   null     der gespeicherte Eintrag soll ganz weg („Neu anordnen“)
//
// Der geladene Stand steht in payload.layout = { can_save, nodes: { [key]: Eintrag } },
// Eintrag { parent, pos: [along, dy] | null, side: 'L' | 'R' | null, rank: Zahl | null }.
// Ein Eintrag kann außerdem Astfarbe und Symbole tragen (model/decor.js); trägt er
// nur die, ist parent null – er ist dann keine Anordnung und „Neu anordnen“ lässt ihn stehen.
// Für einen Knoten gilt der geladene Eintrag, überlagert von der Änderung –
// beides nur, solange der Knoten unter diesem Elternknoten hängt.
//
// Jeder Befehl liefert eine neue Auflage; ändert er nichts, die alte.

import { sortByRank, ranksAfterInsert } from '../layout/order.js';
import { freePos } from './position.js';

const FIELDS = ['pos', 'side', 'rank'];
const localOf = (overlay) => overlay.layout ?? {};
const loadedOf = (payload) => payload.layout?.nodes ?? {};
const isNew = (key) => key[0] === 'n';
// Hat der geladene Eintrag einen Platz (und nicht nur Farbe oder Symbole)?
const placed = (payload, key) => loadedOf(payload)[key]?.parent != null;

// Darf die Person die Anordnung dieser Karte speichern?
export function canSaveLayout(payload) {
  return payload.layout?.can_save === true;
}

const samePos = (a, b) => (a == null || b == null ? a == null && b == null : a[0] === b[0] && a[1] === b[1]);
const sameValue = (field, a, b) => (field === 'pos' ? samePos(a ?? null, b ?? null) : (a ?? null) === (b ?? null));

// Die Werte eines Eintrags in gültiger Form; Abstände sind auf MAX_OFFSET begrenzt.
function clean({ pos = null, side = null, rank = null }) {
  const free = freePos({ pos });
  return {
    pos: free ? [free[0], free[1]] : null,
    side: side === 'L' || side === 'R' ? side : null,
    rank: Number.isInteger(rank) && rank >= 0 ? rank : null,
  };
}

const blank = (entry) => entry.pos == null && entry.side == null && entry.rank == null;

// Der geladene Eintrag, wenn er für diesen Elternknoten gemacht ist.
function baseFor(payload, key, parent) {
  const loaded = loadedOf(payload)[key];
  return loaded && loaded.parent === parent ? loaded : null;
}

// Die Felder der Änderung, die vom geladenen Stand abweichen: { parent, … }
// oder null, wenn keines abweicht.
function deltaOf(patch, base) {
  const out = { parent: patch.parent };
  let any = false;
  for (const field of FIELDS) {
    if (!(field in patch) || sameValue(field, patch[field], base?.[field])) continue;
    out[field] = patch[field] ?? null;
    any = true;
  }
  return any ? out : null;
}

// Der Eintrag, der für den Knoten gilt: der geladene, überlagert von der
// Änderung der Auflage – beides nur, wenn es für den jetzigen Elternknoten
// gemacht ist. null, wenn nichts angeordnet ist.
export function entryFor(payload, overlay, tree, key) {
  return entryIn(localOf(overlay), payload, tree, key);
}

function entryIn(layout, payload, tree, key) {
  const parent = tree.nodes.get(key)?.parent;
  if (!parent) return null;
  const local = layout[key];
  if (local === null) return null;
  const base = baseFor(payload, key, parent);
  const patch = local && local.parent === parent ? local : null;
  if (!base && !patch) return null;
  const entry = { parent };
  for (const field of FIELDS) entry[field] = (patch && field in patch ? patch[field] : base?.[field]) ?? null;
  return blank(entry) ? null : entry;
}

// Alle Kinder eines Knotens in der Reihenfolge der Anordnung.
export function orderedChildren(payload, overlay, tree, key) {
  const node = tree.nodes.get(key);
  if (!node) return [];
  return sortByRank(node.children, (child) => entryFor(payload, overlay, tree, child)?.rank);
}

// Schreibt in den Entwurf der Anordnung, was der Knoten haben soll: Gemerkt
// werden nur die Felder, die vom geladenen Stand abweichen.
function put(layout, payload, tree, key, values) {
  const parent = tree.nodes.get(key).parent;
  const delta = deltaOf({ parent, ...clean(values) }, baseFor(payload, key, parent));
  if (delta) layout[key] = delta;
  else delete layout[key];
}

const samePatch = (a, b) => a.parent === b.parent
  && FIELDS.every((field) => (field in a) === (field in b) && (!(field in a) || sameValue(field, a[field], b[field])));

function sameLayout(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b
    && (a[key] === null || b[key] === null ? a[key] === b[key] : samePatch(a[key], b[key])));
}

// Führt change(layout) auf einer Kopie aus und liefert die neue Auflage –
// oder die alte, wenn sich nichts geändert hat.
function edit(overlay, change) {
  const layout = structuredClone(localOf(overlay));
  change(layout);
  return sameLayout(layout, localOf(overlay)) ? overlay : { ...overlay, layout };
}

// Hält die Hauptäste auf der Seite fest, auf der sie gerade stehen. Sonst
// würde die selbsttätige Verteilung die übrigen umsortieren, sobald einer
// bewegt wird. sides: { [key]: 'L' | 'R' } wie gerade gezeichnet.
function pinSides(layout, payload, tree, sides, except) {
  for (const key of tree.nodes.get(tree.rootKey).children) {
    const side = sides?.[key];
    if (key === except || (side !== 'L' && side !== 'R')) continue;
    const current = entryIn(layout, payload, tree, key) ?? {};
    if (current.side !== side) put(layout, payload, tree, key, { ...current, side });
  }
}

// Legt einen Knoten frei ab. pos = [along, dy] zum Elternknoten; side nur
// für Kinder der Wurzel.
export function placeNode(overlay, payload, tree, key, { pos, side = null, sides = null }) {
  const node = tree.nodes.get(key);
  if (!node?.parent || !freePos({ pos })) return overlay;
  const current = entryFor(payload, overlay, tree, key) ?? {};
  const main = node.parent === tree.rootKey;
  return edit(overlay, (layout) => {
    put(layout, payload, tree, key, { ...current, pos, side: main ? side ?? current.side : current.side });
    if (main) pinSides(layout, payload, tree, sides, key);
  });
}

// Nimmt die freie Position zurück; der Knoten reiht sich wieder ein.
export function resetPosition(overlay, payload, tree, key) {
  const current = entryFor(payload, overlay, tree, key);
  if (!current?.pos) return overlay;
  return edit(overlay, (layout) => put(layout, payload, tree, key, { ...current, pos: null }));
}

// Reiht einen Knoten unter seinen Geschwistern vor beforeKey ein (null: ans
// Ende). Der Knoten hängt dafür schon unter dem richtigen Elternknoten.
export function insertNode(overlay, payload, tree, key, beforeKey = null, { side = null, sides = null } = {}) {
  const node = tree.nodes.get(key);
  if (!node?.parent || key === beforeKey) return overlay;
  const main = node.parent === tree.rootKey;
  const siblings = orderedChildren(payload, overlay, tree, node.parent);
  const ranks = ranksAfterInsert(siblings, key, beforeKey);
  const own = entryFor(payload, overlay, tree, key) ?? {};
  const newSide = main ? side ?? own.side : own.side;

  // Steht der Knoten schon dort, bleibt alles, wie es ist.
  const order = Object.keys(ranks).sort((a, b) => ranks[a] - ranks[b]);
  const unchanged = !own.pos && (newSide ?? null) === (own.side ?? null)
    && order.every((item, index) => item === siblings[index]);
  if (unchanged) return overlay;
  // Ein Hauptast liegt an seiner Stelle, wenn er auf der Seite bleibt, auf der er gezeichnet ist, und
  // unter den Hauptästen DIESER Seite seinen Platz behält – dazwischen dürfen welche der anderen stehen.
  // Auch dann bleibt alles: Sonst stünden nach dem Zurücklegen die Seiten aller Hauptäste fest.
  if (main && sides && !own.pos && newSide && newSide === (own.side ?? sides[key])) {
    const onSide = (list) => list.filter((item) => item === key || sides[item] === newSide);
    const was = onSide(siblings);
    if (onSide(order).every((item, index) => item === was[index])) return overlay;
  }

  return edit(overlay, (layout) => {
    for (const sibling of order) {
      const current = sibling === key ? { ...own, pos: null, side: newSide } : entryFor(payload, overlay, tree, sibling) ?? {};
      put(layout, payload, tree, sibling, { ...current, rank: ranks[sibling] });
    }
    if (main) pinSides(layout, payload, tree, sides, key);
  });
}

// Alles neu anordnen: jede gespeicherte und jede ungespeicherte Anordnung
// der Karte fällt weg.
export function resetLayout(overlay, payload) {
  return edit(overlay, (layout) => {
    for (const key of Object.keys(layout)) delete layout[key];
    for (const key of Object.keys(loadedOf(payload))) if (placed(payload, key)) layout[key] = null;
  });
}

// Verwirft alle ungespeicherten Änderungen der Anordnung.
export function discardLayout(overlay) {
  return Object.keys(localOf(overlay)).length ? { ...overlay, layout: {} } : overlay;
}

// Nimmt einzelne Knoten aus der ungespeicherten Anordnung (etwa solche, die
// der Server nicht annimmt).
export function dropLayoutKeys(overlay, keys) {
  return edit(overlay, (layout) => {
    for (const key of keys) delete layout[key];
  });
}

// Nach einem Speichern der Anordnung mit offenem Ausgang: Was von den gesendeten Plätzen im Stand jetzt (payload)
// steht, ist angekommen. Hat die Person es inzwischen zurückgenommen, wird die Rücknahme zur Änderung zurück auf
// den Wert davor – sonst bliebe in Redmine still stehen, was sie nicht mehr will (wie carryOnEdits bei Tickets).
// Je Feld: Was sie behalten oder weitergeändert hat, sagt die Auflage schon; was nicht ankam oder jemand anderes
// inzwischen anders gelegt hat, bleibt, wie es geladen ist.
// Vor rebaseLayout zu rufen: Danach fehlt der Auflage, was jetzt so gespeichert ist – behalten sähe aus wie zurückgenommen.
//   sent  { [key]: Eintrag | null } wie an den Server gesendet (siehe layoutChanges); ein Eintrag ohne parent trägt
//         nur Farbe oder Symbole (model/decor.js) und zählt hier nicht
//   was   { [key]: Eintrag } die geladenen Einträge davor
export function carryOnLayout(overlay, sent, was, payload) {
  const before = { layout: { nodes: was ?? {} } };
  return edit(overlay, (layout) => {
    for (const [key, entry] of Object.entries(sent ?? {})) {
      // „Eintrag weg“ heißt: alle Felder leer, unter dem Elternknoten des gespeicherten Eintrags.
      const wanted = entry ?? (placed(before, key) ? { parent: was[key].parent, pos: null, side: null, rank: null } : {});
      const local = layout[key];
      if (wanted.parent == null || local === null || (local && local.parent !== wanted.parent)) continue;
      const old = baseFor(before, key, wanted.parent);
      const now = baseFor(payload, key, wanted.parent);
      const back = {};
      for (const field of FIELDS) {
        if (!(field in wanted) || (local && field in local)) continue;
        const arrived = sameValue(field, now?.[field], wanted[field]) && !sameValue(field, old?.[field], wanted[field]);
        if (arrived) back[field] = old?.[field] ?? null;
      }
      if (Object.keys(back).length) layout[key] = { parent: wanted.parent, ...local, ...back };
    }
  });
}

// Was die Auflage im jetzigen Baum gegenüber dem geladenen Stand ändert:
// [[key, { parent, geänderte Felder } | null]].
function effective(payload, overlay, tree) {
  const out = [];
  for (const [key, local] of Object.entries(localOf(overlay))) {
    if (local === null) {
      if (placed(payload, key)) out.push([key, null]);
      continue;
    }
    if (tree.nodes.get(key)?.parent !== local.parent) continue;
    const delta = deltaOf(local, baseFor(payload, key, local.parent));
    if (delta) out.push([key, delta]);
  }
  return out;
}

// Die Knoten mit ungespeicherter Anordnung.
export function layoutChangedKeys(payload, overlay, tree) {
  return effective(payload, overlay, tree).map(([key]) => key);
}

// Zahl der Knoten mit ungespeicherter Anordnung.
export function layoutChangeCount(payload, overlay, tree) {
  return effective(payload, overlay, tree).length;
}

// Was an den Server geht: { [key]: { parent, geänderte Felder } | null }.
// Felder, die fehlen, lässt der Server, wie sie sind. Neue Tickets und
// Einträge, deren Umhängen noch nicht gespeichert ist, warten.
//   baseParentOf(key)  Elternknoten im geladenen Stand (oder null)
export function layoutChanges(payload, overlay, tree, baseParentOf) {
  const nodes = {};
  for (const [key, entry] of effective(payload, overlay, tree)) {
    if (isNew(key)) continue;
    if (entry === null || baseParentOf(key) === entry.parent) nodes[key] = entry;
  }
  return nodes;
}

// Nach dem Speichern: neue Schlüssel werden zu Ticketnummern, und was jetzt
// so gespeichert ist, fällt weg. exists(key) sagt, ob es den Knoten noch gibt.
export function rebaseLayout(layout, payload, renamed = (key) => key, exists = () => true) {
  const out = {};
  for (const [oldKey, entry] of Object.entries(layout ?? {})) {
    const key = renamed(oldKey);
    if (!exists(key)) continue;
    if (entry === null) {
      if (placed(payload, key)) out[key] = null;
      continue;
    }
    const next = { ...entry, parent: renamed(entry.parent) };
    const delta = deltaOf(next, baseFor(payload, key, next.parent));
    if (delta) out[key] = delta;
  }
  return out;
}
