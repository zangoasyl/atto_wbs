// Die freie Position eines Knotens: was als solche gilt und wie weit sie reichen darf.
// Reine Regel ohne Zeichnung – Modell (model/arrange.js) und Zeichnung (layout/mindmap.js) fragen beide hier.

// Weiter als so viele Punkte liegt kein frei platzierter Knoten von seinem
// Elternknoten weg – sonst fände ihn niemand wieder. Dieselbe Grenze prüft der Server.
export const MAX_OFFSET = 5000;

// Eine freie Position gilt nur mit zwei endlichen Zahlen. Abstände über
// MAX_OFFSET werden auf die Grenze gekürzt, auch wenn sie so gespeichert sind.
export function freePos(entry) {
  const pos = entry?.pos;
  if (!Array.isArray(pos) || pos.length !== 2) return null;
  if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) return null;
  const along = Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, pos[0]));
  const dy = Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, pos[1]));
  return along === pos[0] && dy === pos[1] ? pos : [along, dy];
}
