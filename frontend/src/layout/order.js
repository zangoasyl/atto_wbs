// Reihenfolge der Geschwister und Einfügestellen beim Ziehen. Reine Funktionen.

// Knoten mit Rang zuerst (aufsteigend), die übrigen dahinter in ihrer
// bisherigen Reihenfolge. rankOf(key) → Zahl oder null/undefined.
export function sortByRank(keys, rankOf) {
  const ranked = [];
  const rest = [];
  keys.forEach((key, index) => {
    const rank = rankOf(key);
    if (Number.isFinite(rank)) ranked.push({ key, rank, index });
    else rest.push(key);
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return [...ranked.map((item) => item.key), ...rest];
}

// Ränge aller Geschwister, nachdem key vor beforeKey (oder ans Ende)
// gesetzt wurde: { [key]: 0, 1, 2 … }. key darf von woanders kommen.
export function ranksAfterInsert(siblings, key, beforeKey = null) {
  const order = siblings.filter((item) => item !== key);
  const at = beforeKey == null ? -1 : order.indexOf(beforeKey);
  order.splice(at < 0 ? order.length : at, 0, key);
  return Object.fromEntries(order.map((item, index) => [item, index]));
}

const EDGE_ZONE = 0.25; // oberes und unteres Viertel einer Karte heißen „davor“ und „danach“
const REACH = 16; // so weit über und unter einer Karte gilt die Stelle höchstens noch
const MARK_OFFSET = 8; // so weit neben der Karte steht die Marke höchstens

// Die Einfügestelle unter einem Punkt der Karte.
//   boxes      Map key → { x, y, w, h, dir, free? } aus layoutMindmap
//   kidsOf     key → gezeichnete Kinder in Reihenfolge
//   point      { x, y } in Koordinaten der Karte
//   exclude    Schlüssel, neben denen nichts eingefügt wird (der gezogene Knoten samt Teilbaum)
//   gap        Abstand, der vor dem ersten und nach dem letzten Geschwister angenommen wird
// → { parent, before: key | null, dir, x, y, w } oder null.
//   before   das Geschwister, vor dem eingefügt wird (null: ans Ende)
//   dir      Wuchsrichtung der Spalte (bei Kindern der Wurzel die Seite)
//   x, y, w  waagerechte Marke
export function slotAt(boxes, kidsOf, point, { exclude = new Set(), gap = 10 } = {}) {
  for (const parent of boxes.keys()) {
    if (exclude.has(parent)) continue;
    // Frei platzierte Knoten stehen nicht im Stapel und bieten keine Stelle.
    const stack = (kidsOf(parent) || []).filter((key) => boxes.has(key) && !boxes.get(key).free);
    for (let index = 0; index < stack.length; index += 1) {
      const key = stack[index];
      if (exclude.has(key)) continue;
      const box = boxes.get(key);
      if (point.x < box.x || point.x > box.x + box.w) continue;

      // Nachbarn in derselben Spalte (bei der Wurzel stehen die Kinder auf zwei Seiten).
      const neighbour = (step) => {
        for (let i = index + step; i >= 0 && i < stack.length; i += step) {
          if (boxes.get(stack[i]).dir === box.dir) return boxes.get(stack[i]);
        }
        return null;
      };
      const above = neighbour(-1);
      const below = neighbour(1);
      const roomAbove = Math.max(0, above ? box.y - (above.y + above.h) : gap) / 2;
      const roomBelow = Math.max(0, below ? below.y - (box.y + box.h) : gap) / 2;
      if (point.y < box.y - Math.min(roomAbove, REACH)) continue;
      if (point.y > box.y + box.h + Math.min(roomBelow, REACH)) continue;

      const rel = (point.y - box.y) / box.h;
      if (rel < EDGE_ZONE) {
        return { parent, before: key, dir: box.dir, x: box.x, y: box.y - Math.min(roomAbove, MARK_OFFSET), w: box.w };
      }
      if (rel > 1 - EDGE_ZONE) {
        let before = null;
        for (let i = index + 1; i < stack.length && before === null; i += 1) {
          if (!exclude.has(stack[i])) before = stack[i];
        }
        return { parent, before, dir: box.dir, x: box.x, y: box.y + box.h + Math.min(roomBelow, MARK_OFFSET), w: box.w };
      }
      return null; // Mitte der Karte: dort wird umgehängt
    }
  }
  return null;
}
