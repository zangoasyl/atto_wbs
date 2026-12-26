// Präsentation: in welchen Schritten die Karte vorgeführt wird. Reine Funktionen.

export const DEPTHS = [1, 2, 3];

// Die Schritte: das Gesamtbild (die Mitte), dann in Lesereihenfolge jeder Hauptast; mit
// depth 2 oder 3 folgen jedem Ast die Knoten darunter, die selbst Unterknoten haben – ein
// einzelnes Blatt wäre ab der zweiten Ebene kein lohnender Schritt.
//   kidsOf(key)  die gezeichneten Kinder (für zugeklappte Knoten [])
// → [key]
export function presentationSteps({ rootKey, kidsOf, depth }) {
  const limit = Math.min(3, Math.max(1, Math.round(Number(depth)) || 1));
  const out = [rootKey];
  const seen = new Set(out);
  const walk = (key, level) => {
    for (const child of kidsOf(key)) {
      if (seen.has(child)) continue;
      if (level > 1 && !kidsOf(child).length) continue;
      seen.add(child);
      out.push(child);
      if (level < limit) walk(child, level + 1);
    }
  };
  walk(rootKey, 1);
  return out;
}

// Der Knoten und alles, was unter ihm gezeichnet ist.
export function branchKeys(key, kidsOf) {
  const out = new Set([key]);
  const pending = [key];
  while (pending.length) {
    for (const child of kidsOf(pending.pop())) {
      if (out.has(child)) continue;
      out.add(child);
      pending.push(child);
    }
  }
  return out;
}
