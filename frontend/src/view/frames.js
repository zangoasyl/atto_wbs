// Geometrie der Rahmen: wo ein Rahmen um seine Knoten liegt und wie viel Platz
// die Anordnung dafür frei hält. Reine Funktionen; gezeichnet wird in scene.js.
//
// Ein Rahmen (model/frames.js): { key, label, color, kind: 'branch'|'nodes', nodes: [key] }
//   branch  um einen Knoten und alles, was unter ihm gezeichnet ist
//   nodes   um genau die genannten Knoten

import { truncate } from './nodecard.js';

export const FRAME_PAD = 6;      // Rand zwischen Inhalt und Kante
export const FRAME_LABEL_H = 14; // Höhe der Beschriftung; sie sitzt mittig auf der oberen Kante
export const FRAME_LABEL_INSET = 10; // so weit steht die Beschriftung von der linken Kante ab
const LABEL_STYLE = { size: 10, weight: '600' };
const HANDLE_W = 22; // ein Rahmen ohne Beschriftung trägt an ihrer Stelle einen kurzen Griff

// Die gezeigte Beschriftung eines Rechtecks aus frameRects: gekürzt, wenn der Rahmen schmaler ist.
// → { text, labelW }
export function frameLabel(rect, measure) {
  if (!rect.label) return { text: '', labelW: HANDLE_W };
  const text = truncate(rect.label, Math.max(40, rect.w - 2 * FRAME_LABEL_INSET - 12), measure, LABEL_STYLE);
  return { text, labelW: Math.ceil(measure(text, LABEL_STYLE) + 12) };
}

// Die gezeichneten Knoten eines Rahmens. Ein Ast-Rahmen braucht seinen Knoten:
// Ist nur noch ein Teil des Asts zu sehen (Fokus auf einen Unterknoten), gibt es ihn nicht.
function drawnMembers(frame, boxes, descendantsOf) {
  if (frame.kind === 'branch') {
    const top = frame.nodes[0];
    if (!boxes.has(top)) return [];
    return [top, ...descendantsOf(top).filter((key) => boxes.has(key))];
  }
  return frame.nodes.filter((key) => boxes.has(key));
}

// frames: wie oben. options:
//   boxes               Map key → { x, y, w, h, dir } der gezeichneten Knoten
//   descendantsOf(key)  alle Knoten unter key
//   reachOf(key)        (optional) so weit ragt etwas über die Karte hinaus – auf der Seite, zu der
//                       der Knoten wächst (Klappknopf)
// → [{ key, label, color, x, y, w, h }], größere zuerst (so liegen kleinere obenauf). Die Beschriftung
//   ragt FRAME_LABEL_H / 2 über y hinaus. Rahmen ohne gezeichnetes Mitglied fehlen.
export function frameRects(frames, { boxes, descendantsOf, reachOf = null }) {
  const drawn = [];
  frames.forEach((frame, index) => {
    const members = drawnMembers(frame, boxes, descendantsOf);
    if (members.length) drawn.push({ frame, index, members: new Set(members) });
  });
  // Von innen nach außen: Ein Rahmen umschließt jeden schon gesetzten, dessen Knoten alle in ihm liegen.
  drawn.sort((a, b) => a.members.size - b.members.size || b.index - a.index);
  const done = [];
  for (const entry of drawn) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    const cover = (x1, y1, x2, y2) => {
      if (x1 < left) left = x1;
      if (y1 < top) top = y1;
      if (x2 > right) right = x2;
      if (y2 > bottom) bottom = y2;
    };
    for (const key of entry.members) {
      const box = boxes.get(key);
      const reach = Math.max(0, Number(reachOf?.(key)) || 0);
      cover(box.dir < 0 ? box.x - reach : box.x, box.y, box.dir < 0 ? box.x + box.w : box.x + box.w + reach, box.y + box.h);
    }
    for (const inner of done) {
      if (inner.members.size > entry.members.size) continue;
      let inside = true;
      for (const key of inner.members) {
        if (!entry.members.has(key)) {
          inside = false;
          break;
        }
      }
      if (inside) cover(inner.rect.x, inner.rect.y - FRAME_LABEL_H / 2, inner.rect.x + inner.rect.w, inner.rect.y + inner.rect.h);
    }
    const edge = FRAME_PAD + FRAME_LABEL_H / 2;
    entry.rect = {
      key: entry.frame.key, label: entry.frame.label, color: entry.frame.color,
      x: left - FRAME_PAD, y: top - edge, w: right - left + 2 * FRAME_PAD, h: bottom - top + edge + FRAME_PAD,
    };
    done.push(entry);
  }
  return done.reverse().map((entry) => entry.rect);
}

// Der Platz, den die Anordnung für die Rahmen frei hält: Map key → { top, bottom } (für layoutMindmap).
//   parentOf(key), childrenOf(key)  die gezeichnete Hierarchie
// Ein Ast-Rahmen braucht ihn über und unter seinem Ast. Ein Rahmen um eine Auswahl braucht ihn
// über dem ersten und unter dem letzten seiner Knoten unter jedem Elternknoten.
export function framePads(frames, { parentOf, childrenOf }) {
  const pads = new Map();
  const add = (key, top, bottom) => {
    const pad = pads.get(key) ?? { top: 0, bottom: 0 };
    pads.set(key, { top: pad.top + top, bottom: pad.bottom + bottom });
  };
  const TOP = FRAME_LABEL_H + FRAME_PAD;
  for (const frame of frames) {
    if (frame.kind === 'branch') {
      if (frame.nodes.length) add(frame.nodes[0], TOP, FRAME_PAD);
      continue;
    }
    const groups = new Map(); // Elternknoten → Mitglieder
    for (const key of frame.nodes) {
      const parent = parentOf(key);
      if (parent == null) continue;
      if (!groups.has(parent)) groups.set(parent, new Set());
      groups.get(parent).add(key);
    }
    for (const [parent, members] of groups) {
      const shown = childrenOf(parent).filter((key) => members.has(key));
      if (!shown.length) continue;
      add(shown[0], TOP, 0);
      add(shown[shown.length - 1], 0, FRAME_PAD);
    }
  }
  return pads;
}
