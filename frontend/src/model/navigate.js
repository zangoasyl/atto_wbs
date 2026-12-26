// Nachbar eines Knotens für die Pfeiltasten. Richtet sich nach dem, was
// gezeichnet ist: nach außen zum Kind, nach innen zum Elternknoten, hoch und
// runter zu den Geschwistern und darüber hinaus in derselben Spalte.
//
// view: { boxes: Map key → { x, y, w, h, dir, col? }, parentOf(key), childrenOf(key) }
//       dir: +1 rechts der Wurzel, −1 links, 0 Wurzel
//       col: Spalte einer Karte in einem Block aus Spalten (Gruppen-Sicht): Dort führen die Pfeile
//            zur Seite erst in die Nachbarspalte, hoch und runter bleiben in der Spalte.
// direction: 'left' | 'right' | 'up' | 'down'
// → Schlüssel des Nachbarn oder null

const middle = (box) => box.y + box.h / 2;
const centre = (box) => box.x + box.w / 2;

export function neighbour(view, key, direction) {
  const box = view.boxes.get(key);
  if (!box) return null;

  if (direction === 'left' || direction === 'right') {
    const want = direction === 'right' ? 1 : -1;
    if (box.dir === 0) return nearestChild(view, key, (child) => child.dir === want);
    if (box.col != null) {
      const beside = inColumn(view, key, box.col + want * box.dir);
      if (beside) return beside;
    }
    // Von einem Knoten mit Block zu dessen erster Spalte.
    if (box.dir === want) return nearestChild(view, key, (child) => child.col == null || child.col === 0);
    const parent = view.parentOf(key);
    return parent != null && view.boxes.has(parent) ? parent : null;
  }
  if (direction === 'up' || direction === 'down') {
    if (box.dir === 0) return null;
    return vertical(view, key, direction === 'down' ? 1 : -1);
  }
  return null;
}

// Das Geschwister in dieser Spalte des Blocks, dessen Mitte der eigenen am nächsten liegt.
function inColumn(view, key, col) {
  const from = middle(view.boxes.get(key));
  let best = null;
  let bestDistance = Infinity;
  for (const sibling of view.childrenOf(view.parentOf(key)) ?? []) {
    const box = view.boxes.get(sibling);
    if (!box || box.col !== col) continue;
    const distance = Math.abs(middle(box) - from);
    if (distance < bestDistance) {
      best = sibling;
      bestDistance = distance;
    }
  }
  return best;
}

// Das Kind, dessen Mitte der eigenen am nächsten liegt; bei Gleichstand das erste.
function nearestChild(view, key, accept) {
  const from = middle(view.boxes.get(key));
  let best = null;
  let bestDistance = Infinity;
  for (const child of view.childrenOf(key) ?? []) {
    const box = view.boxes.get(child);
    if (!box || !accept(box)) continue;
    const distance = Math.abs(middle(box) - from);
    if (distance < bestDistance) {
      best = child;
      bestDistance = distance;
    }
  }
  return best;
}

// Der nächste Knoten über (sign −1) oder unter (sign +1) dem Knoten: erst
// unter den Geschwistern derselben Seite, dann unter allen Knoten, die
// waagerecht mit ihm überlappen. Die Seite der Karte wechselt dabei nie.
function vertical(view, key, sign) {
  const box = view.boxes.get(key);
  const parent = view.parentOf(key);
  let siblings = parent == null ? [] : (view.childrenOf(parent) ?? []);
  // In einem Block bleibt es bei der eigenen Spalte.
  if (box.col != null) siblings = siblings.filter((sibling) => view.boxes.get(sibling)?.col === box.col);
  return closest(view, box, sign, siblings.filter((sibling) => sibling !== key))
    ?? closest(view, box, sign, [...view.boxes.keys()].filter((other) => other !== key
      && overlaps(view.boxes.get(other), box)));
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x;

function closest(view, box, sign, keys) {
  let best = null;
  let bestGap = Infinity;
  let bestShift = Infinity;
  for (const key of keys) {
    const other = view.boxes.get(key);
    if (!other || other.dir !== box.dir) continue;
    const gap = sign * (middle(other) - middle(box));
    if (gap <= 0) continue;
    const shift = Math.abs(centre(other) - centre(box));
    if (gap < bestGap || (gap === bestGap && shift < bestShift)) {
      best = key;
      bestGap = gap;
      bestShift = shift;
    }
  }
  return best;
}
