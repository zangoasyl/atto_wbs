// Ordnet an, was die Karte gerade zeigt: die Sicht (Hierarchie, Ast im Fokus oder Gruppen-Sicht) mit dem,
// was zugeklappt ist, den gemerkten Plätzen und dem Platz, den Rahmen brauchen (layout/mindmap.js).
//
// createLayout({ state, collapsedNow }) →
//   computeLayout(sizeOf, entryOf)   → { boxes, links, bounds }; sizeOf(key) → Karte mit Größe,
//                                      entryOf(key) → gemerkter Platz (Vorgabe: der der Steuerung)
//   shownFrames()                    → die Rahmen, die gerade zu zeichnen sind
// state (nur lesen): controller, mapView, groupBy, focusKey, focusSides
// collapsedNow(): Set der Schlüssel, die gerade zugeklappt gezeichnet werden.
import { layoutMindmap } from '../layout/mindmap.js';
import { leavesBelow } from '../model/drawn.js';
import { gridRows, isGroupKey } from '../model/regroup.js';
import { framePads } from '../view/frames.js';

export function createLayout({ state, collapsedNow }) {
  // Die Rahmen, die gerade zu zeichnen sind; eine Gruppen-Sicht kennt keine.
  const shownFrames = () => (state.controller && !state.groupBy ? state.controller.frames() : []);

  function computeLayout(sizeOf, entryOf = state.controller.layoutEntry) {
    const collapsed = collapsedNow();
    const root = state.mapView.rootKey;
    // Eine Gruppen-Sicht ordnet immer selbst an. Um die Mitte eines gezeigten Asts verteilt das
    // Layout die Kinder selbst; ihre Seite gilt nur, soweit dieser Fokus sie sich gemerkt hat.
    const entry = state.groupBy ? () => null : state.focusKey == null ? entryOf : (key) => {
      const stored = entryOf(key);
      if (state.mapView.parentOf(key) !== root) return stored;
      const side = state.focusSides.get(key) ?? null;
      return stored || side ? { ...stored, side } : stored;
    };
    const drawnKids = (key) => (key !== root && collapsed.has(key) ? [] : state.mapView.kidsOf(key));
    // Rahmen brauchen Platz für Kante und Beschriftung, damit sie die Nachbarn nicht überdecken.
    const frames = shownFrames();
    const pads = frames.length ? framePads(frames, { parentOf: state.mapView.parentOf, childrenOf: drawnKids }) : null;
    return layoutMindmap({
      rootKey: root,
      childrenOf: drawnKids,
      sizeOf,
      entryOf: entry,
      padOf: pads ? (key) => pads.get(key) ?? null : null,
      // Eine Gruppe wiegt, was ihr Block hoch ist – ob sie gerade zugeklappt ist oder nicht.
      weightOf: state.groupBy ? (key) => Math.min(state.mapView.kidsOf(key).length, gridRows(state.mapView.kidsOf(key).length)) + 2 : (key) => leavesBelow(state.mapView, key),
      // In einer Gruppen-Sicht stehen die Tickets einer Gruppe als Block aus Spalten neben ihr.
      wrapOf: state.groupBy ? (key) => (isGroupKey(key) ? gridRows(state.mapView.kidsOf(key).length) : 0) : null,
    });
  }

  return { computeLayout, shownFrames };
}
