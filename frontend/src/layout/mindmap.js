// Ordnet einen Baum als Mindmap an: Wurzel in der Mitte, Äste nach rechts und
// links. Reine Funktion ohne Bildschirmzugriff.
//
// Eingabe:
//   rootKey            Schlüssel der Wurzel
//   childrenOf(key)    sichtbare Kinder in Reihenfolge (für eingeklappte Knoten [])
//   sizeOf(key)        { w, h } des Knotens
//   weightOf(key)      (optional) Gewicht eines Hauptasts für die Verteilung auf die Seiten;
//                      ohne Angabe zählt die gezeichnete Höhe. Ein Gewicht, das nicht vom
//                      Auf- und Zuklappen abhängt, hält die Äste beim Klappen auf ihrer Seite.
//   wrapOf(key)        (optional) Zeilen je Spalte: Die Kinder dieses Knotens stehen als Block aus
//                      Spalten neben ihm statt in einem Stapel (Gruppen-Sicht). Nur wenn alle Kinder
//                      Blätter sind; 0 oder nichts: Stapel. Für die Wurzel gilt es nie.
//   padOf(key)         (optional) { top, bottom }: zusätzlicher Platz über und unter dem Teilbaum dieses
//                      Knotens, etwa für einen Rahmen um den Ast. Verschachtelt addiert er sich; an der
//                      Wurzel hat er keine Wirkung.
//   entryOf(key)       gespeicherte Anordnung: { side?: 'L'|'R', pos?: [along, dy] }
//                      side   Seite eines Kinds der Wurzel
//                      pos    freie Position: along = Abstand von der Außenkante des
//                             Elternknotens zur nahen Kante des Knotens in Wuchsrichtung,
//                             dy = senkrechter Abstand der Mitten
// Ausgabe:
//   boxes   Map key → { x, y, w, h, dir, free?, col? }   dir: +1 rechts, −1 links, 0 Wurzel;
//                                                  free: true bei frei platzierten Knoten;
//                                                  col: Spalte (ab 0) einer Karte in einem Block
//   links   [{ from, to }]                         eine Kante je Nicht-Wurzel-Knoten – in einem Block
//                                                  nur zur ersten Spalte (weitere liefen hinter den Karten durch)
//   bounds  { x, y, w, h }                         umschließt alle Knoten

import { MAX_OFFSET, freePos } from '../model/position.js';

export const H_GAP = 48; // waagerechter Abstand zwischen Eltern und Kind
export const V_GAP = 10; // senkrechter Abstand zwischen Geschwister-Teilbäumen
export const COLUMN_GAP = 12; // waagerechter Abstand zwischen den Spalten eines Blocks
export const BLOCK_PAD = 14;  // Luft über und unter einem Block, damit benachbarte Blöcke nicht verschmelzen
// Was eine freie Position ist, sagt das Modell (model/position.js); von hier aus bleibt es erreichbar.
export { MAX_OFFSET, freePos };

export function layoutMindmap({ rootKey, childrenOf, sizeOf, entryOf, weightOf = null, wrapOf = null, padOf = null }) {
  // 1. Knoten in Vorordnung sammeln (ohne Rekursion, tiefe Ketten sind erlaubt).
  //    Frei platzierte Kinder stehen nicht im Stapel ihrer Geschwister.
  const stacked = new Map();
  const loose = new Map();
  const posOf = new Map();
  const order = [];
  const pending = [rootKey];
  while (pending.length) {
    const key = pending.pop();
    order.push(key);
    const list = childrenOf(key) || [];
    const inStack = [];
    const free = [];
    for (const child of list) {
      const pos = freePos(entryOf(child));
      if (pos) {
        posOf.set(child, pos);
        free.push(child);
      } else {
        inStack.push(child);
      }
    }
    stacked.set(key, inStack);
    loose.set(key, free);
    for (let i = list.length - 1; i >= 0; i--) pending.push(list[i]);
  }

  // 2. Von unten nach oben: Höhe des Kinderblocks und des ganzen Teilbaums. Ein Teilbaum reicht von der
  //    Mitte seines Knotens up nach oben und down nach unten; ohne zusätzlichen Platz ist beides gleich.
  const size = new Map();
  const treeHeight = new Map();
  const up = new Map();
  const NO_PAD = { top: 0, bottom: 0 };
  const pads = new Map();
  const padFor = (key) => {
    if (!padOf || key === rootKey) return NO_PAD;
    let pad = pads.get(key);
    if (!pad) {
      const given = padOf(key);
      pad = given ? { top: Math.max(0, Number(given.top) || 0), bottom: Math.max(0, Number(given.bottom) || 0) } : NO_PAD;
      pads.set(key, pad);
    }
    return pad;
  };
  const heightOf = (list) => {
    let sum = list.length > 1 ? V_GAP * (list.length - 1) : 0;
    for (const key of list) sum += treeHeight.get(key);
    return sum;
  };
  // Wo im Stapel die Mitte des Elternknotens liegt: in der Mitte des Stapels. Reicht der erste Teilbaum
  // weiter nach oben als nach unten (oder der letzte weiter nach unten), zählt dieser Überhang nicht mit:
  // So bleibt ein einziges Kind auf der Höhe seines Elternknotens, und Platz für einen Rahmen am Rand
  // des Stapels verschiebt den Elternknoten nicht.
  const skewOf = (key) => 2 * up.get(key) - treeHeight.get(key);
  const anchorOf = (list) => {
    if (!list.length) return 0;
    const over = Math.max(0, skewOf(list[0]));
    const under = Math.max(0, -skewOf(list[list.length - 1]));
    return (heightOf(list) + over - under) / 2;
  };
  // Block aus Spalten statt Stapel: nur für Blätter, nie an der Wurzel.
  const blocks = new Map(); // key → { columns: [{ keys, w, h }], h }
  const blockOf = (key) => {
    const rows = key === rootKey ? 0 : Math.floor(Number(wrapOf?.(key)) || 0);
    const list = stacked.get(key);
    if (rows < 1 || !list.length) return null;
    if (list.some((child) => stacked.get(child).length || loose.get(child).length)) return null;
    const columns = [];
    for (let at = 0; at < list.length; at += rows) {
      const keys = list.slice(at, at + rows);
      let w = 0;
      let h = V_GAP * (keys.length - 1);
      for (const child of keys) {
        w = Math.max(w, size.get(child).w);
        h += size.get(child).h;
      }
      columns.push({ keys, w, h });
    }
    return { columns, h: Math.max(...columns.map((column) => column.h)) };
  };
  for (let i = order.length - 1; i >= 0; i--) {
    const key = order[i];
    const own = sizeOf(key);
    size.set(key, own);
    const block = blockOf(key);
    if (block) blocks.set(key, block);
    const pad = padFor(key);
    const below = block ? block.h + 2 * BLOCK_PAD : heightOf(stacked.get(key));
    const anchor = block ? below / 2 : anchorOf(stacked.get(key));
    const above = Math.max(own.h / 2, anchor) + pad.top;
    up.set(key, above);
    treeHeight.set(key, above + Math.max(own.h / 2, below - anchor) + pad.bottom);
  }

  // 3. Kinder der Wurzel auf die Seiten verteilen: mit side wie gespeichert, die
  //    übrigen an der Stelle geteilt, an der beide Seiten möglichst gleich schwer
  //    sind. Was schon auf einer Seite festliegt, zählt dort mit.
  const weigh = weightOf ?? ((key) => treeHeight.get(key) + V_GAP);
  const sideOf = new Map();
  const unsided = [];
  const load = { R: 0, L: 0 };
  for (const key of stacked.get(rootKey)) {
    const side = entryOf(key)?.side;
    if (side === 'R' || side === 'L') {
      sideOf.set(key, side);
      load[side] += weigh(key);
    } else {
      unsided.push(key);
    }
  }
  if (unsided.length) {
    const weights = unsided.map(weigh);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let best = unsided.length;
    let bestDiff = Math.abs(load.R + total - load.L);
    let above = total;
    // Von „alle rechts“ rückwärts: bei gleichem Unterschied stehen mehr rechts.
    for (let count = unsided.length - 1; count >= 0; count--) {
      above -= weights[count];
      const diff = Math.abs(load.R + above - (load.L + total - above));
      if (diff < bestDiff) {
        best = count;
        bestDiff = diff;
      }
    }
    unsided.forEach((key, index) => sideOf.set(key, index < best ? 'R' : 'L'));
  }
  const right = stacked.get(rootKey).filter((key) => sideOf.get(key) === 'R');
  const left = stacked.get(rootKey).filter((key) => sideOf.get(key) === 'L');

  // 4. Von oben nach unten platzieren.
  const boxes = new Map();
  const links = [];
  const rootSize = size.get(rootKey);
  const rootBox = { x: -rootSize.w / 2, y: -rootSize.h / 2, w: rootSize.w, h: rootSize.h, dir: 0 };
  boxes.set(rootKey, rootBox);

  const todo = [];
  // Stapelt die Teilbäume einer Liste senkrecht, zusammen mittig um centerY.
  const stackChildren = (parentKey, list, edge, centerY, dir) => {
    let y = centerY - anchorOf(list);
    for (const key of list) {
      links.push({ from: parentKey, to: key });
      todo.push({ key, edge, centerY: y + up.get(key), dir, free: false });
      y += treeHeight.get(key) + V_GAP;
    }
  };
  // Setzt die Kinder als Block: Spalte für Spalte nach außen, alle Spalten oben bündig, der Block mittig um centerY.
  const placeBlock = (parentKey, block, edge, centerY, dir) => {
    let at = edge;
    block.columns.forEach((column, index) => {
      let y = centerY - block.h / 2;
      for (const key of column.keys) {
        const own = size.get(key);
        boxes.set(key, { x: dir > 0 ? at : at - own.w, y, w: own.w, h: own.h, dir, col: index });
        if (index === 0) links.push({ from: parentKey, to: key });
        y += own.h + V_GAP;
      }
      at += dir * (column.w + COLUMN_GAP);
    });
  };
  // Setzt frei platzierte Kinder in ihrem Abstand zum Elternknoten.
  const placeLoose = (parentKey, parentBox, centerY, dirOf) => {
    for (const key of loose.get(parentKey)) {
      const [along, dy] = posOf.get(key);
      const dir = dirOf(key);
      const edge = dir > 0 ? parentBox.x + parentBox.w + along : parentBox.x - along;
      links.push({ from: parentKey, to: key });
      todo.push({ key, edge, centerY: centerY + dy, dir, free: true });
    }
  };
  stackChildren(rootKey, right, rootBox.x + rootBox.w + H_GAP, 0, 1);
  stackChildren(rootKey, left, rootBox.x - H_GAP, 0, -1);
  placeLoose(rootKey, rootBox, 0, (key) => (entryOf(key)?.side === 'L' ? -1 : 1));

  while (todo.length) {
    const { key, edge, centerY, dir, free } = todo.pop();
    const own = size.get(key);
    const box = { x: dir > 0 ? edge : edge - own.w, y: centerY - own.h / 2, w: own.w, h: own.h, dir };
    if (free) box.free = true;
    boxes.set(key, box);
    const childEdge = dir > 0 ? box.x + box.w + H_GAP : box.x - H_GAP;
    const block = blocks.get(key);
    if (block) placeBlock(key, block, childEdge, centerY, dir);
    else stackChildren(key, stacked.get(key), childEdge, centerY, dir);
    placeLoose(key, box, centerY, () => dir);
  }

  return { boxes, links, bounds: boundsOf(boxes) };
}

function boundsOf(boxes) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes.values()) {
    if (box.x < left) left = box.x;
    if (box.y < top) top = box.y;
    if (box.x + box.w > right) right = box.x + box.w;
    if (box.y + box.h > bottom) bottom = box.y + box.h;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// Die freie Position, die ein Knoten an der Stelle box unter seinem Elternknoten
// hätte – die Umkehrung der Platzierung oben. dir ist die Wuchsrichtung des Knotens.
export function posFor(parentBox, box, dir) {
  const along = dir > 0 ? box.x - (parentBox.x + parentBox.w) : parentBox.x - (box.x + box.w);
  const dy = box.y + box.h / 2 - (parentBox.y + parentBox.h / 2);
  return [Math.round(along), Math.round(dy)];
}
