// Die Sicht: was von der Karte gezeichnet wird. Zeichnung, Tastatur-Navigation,
// Zähler und Übersichtsfenster fragen nur sie – nicht den Baum direkt.
//
// buildView({ tree, childrenOf, focusKey, keep }) → View
//   childrenOf(key)  die Kinder, wie die Steuerung sie liefert (sichtbar, in Reihenfolge)
//   focusKey         Wurzel der Sicht (Fokus auf einen Ast); unbekannt oder null: die ganze Karte
//   keep             Set von Schlüsseln: nur diese Knoten und ihre Vorfahren bis zur Wurzel der Sicht
//
// View = { rootKey, kidsOf(key) → string[], node(key), parentOf(key) → string|null,
//          has(key), keys() → string[] in Lesereihenfolge (Eltern vor Kindern) }
// Eingeklappte Äste gehören zur Sicht; das Einklappen wendet erst das Layout an.

export function buildView({ tree, childrenOf, focusKey = null, keep = null }) {
  const rootKey = focusKey != null && tree.nodes.has(focusKey) ? focusKey : tree.rootKey;
  const parents = new Map([[rootKey, null]]);
  const kids = new Map();
  const order = [];

  // Erst alles unter der Wurzel einsammeln …
  const stack = [rootKey];
  while (stack.length) {
    const key = stack.pop();
    order.push(key);
    const children = childrenOf(key).filter((child) => !parents.has(child)); // ein Knoten erscheint nur einmal
    kids.set(key, children);
    for (const child of children) parents.set(child, key);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }

  // … dann auf die gewünschten Knoten samt Vorfahren beschränken.
  if (keep) {
    const shown = new Set([rootKey]);
    for (const key of keep) {
      let up = key;
      while (up != null && parents.has(up) && !shown.has(up)) {
        shown.add(up);
        up = parents.get(up);
      }
    }
    for (const key of [...parents.keys()]) {
      if (shown.has(key)) kids.set(key, kids.get(key).filter((child) => shown.has(child)));
      else {
        parents.delete(key);
        kids.delete(key);
      }
    }
    const kept = order.filter((key) => shown.has(key));
    order.length = 0;
    order.push(...kept);
  }

  return makeView({ rootKey, parents, kids, order, nodeOf: (key) => tree.nodes.get(key) });
}

// Worauf der Fokus tatsächlich liegt: auf dem gewünschten Knoten, wenn es ihn
// gibt und er sichtbar ist, sonst auf dem nächsten sichtbaren Vorfahren. null
// heißt: die ganze Karte (kein Wunsch, nichts Sichtbares – oder die Wurzel selbst).
//   visible(key) → ob der Knoten gerade zur Karte gehört (z. B. nicht als erledigt ausgeblendet)
export function resolveFocus(tree, key, { visible = () => true } = {}) {
  const seen = new Set();
  let up = key != null && tree.nodes.has(key) ? key : null;
  while (up != null && !seen.has(up)) {
    if (up === tree.rootKey) return null;
    if (visible(up)) return up;
    seen.add(up);
    up = tree.nodes.get(up)?.parent ?? null;
  }
  return null;
}

// Baut die Sicht aus fertigen Tabellen (auch für Sichten mit künstlichen Knoten).
export function makeView({ rootKey, parents, kids, order, nodeOf }) {
  return {
    rootKey,
    kidsOf: (key) => kids.get(key) ?? [],
    node: (key) => (parents.has(key) ? nodeOf(key) : undefined),
    parentOf: (key) => parents.get(key) ?? null,
    has: (key) => parents.has(key),
    keys: () => [...order],
  };
}

// Was von einer Mehrfachauswahl noch in der Karte steht – was ein Filter, ein
// zugeklappter Ast oder „Erledigte zeigen“ wegnimmt, soll keine Handlung mehr
// treffen. Liefert null, wenn nichts zu tun ist; sonst die verbleibenden
// Schlüssel und den Knoten, der die Auswahl führt. Steht nichts mehr da,
// bleibt der führende Knoten allein gewählt.
export function shownSelection(selected, primary, isShown) {
  if (selected.length <= 1) return null;
  const keys = selected.filter(isShown);
  if (keys.length === selected.length) return null;
  if (!keys.length) return { keys: [primary], primary };
  return { keys, primary: keys.includes(primary) ? primary : keys.at(-1) };
}
