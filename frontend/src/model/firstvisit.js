// Der erste Besuch einer Karte: Kleine Karten beginnen ganz ausgeklappt, große bis Ebene 2.
export const EXPAND_ALL_LIMIT = 150; // bis zu so vielen Knoten ist beim ersten Besuch alles ausgeklappt

// kidsOf(key) → Schlüssel der Kinder.
// → die Schlüssel, die beim ersten Besuch zugeklappt sind (leer: alles bleibt ausgeklappt)
export function firstVisitCollapsed(rootKey, kidsOf, limit = EXPAND_ALL_LIMIT) {
  let count = 1;
  const pending = [...kidsOf(rootKey)];
  while (pending.length) {
    count += 1;
    pending.push(...kidsOf(pending.pop()));
  }
  if (count <= limit) return [];
  const collapsed = [];
  for (const first of kidsOf(rootKey)) {
    for (const second of kidsOf(first)) {
      if (kidsOf(second).length) collapsed.push(second);
    }
  }
  return collapsed;
}
