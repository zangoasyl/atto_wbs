// Ziehen in der Karte: umhängen, einreihen, frei ablegen. Kennt weder Regeln
// noch Daten und fragt über Rückrufe:
//   canDrag(key)           → boolean
//   slotAt(key, point)     → Einfügestelle { parent, before, dir, x, y, w } unter dem Punkt der Karte oder null
//   describe(key, where)   → { ok, text }   was Loslassen hier bedeutet, oder warum es nicht geht
//   freeOver(key, over)    → boolean        über diesem Knoten losgelassen heißt „frei ablegen“
//                                           (der eigene Ast: Dort kann der Knoten nie hängen)
//   onDrop(key, where)     Loslassen an einer erlaubten Stelle
//   panelAt(x, y)          → { value: Schlüssel|null }, wenn der Bildschirmpunkt über der Legende liegt
//                            (null: kein Eintrag getroffen – dort geschieht nichts), sonst null
//   markValue(value, ok)   der Eintrag der Legende unter dem Zeiger (oder null)
//   sourcesOf(key)         → Schlüssel aller Knoten, die mitgezogen werden (bei einer Mehrfachauswahl)
//   countFor(key, where)   → wie viele Tickets Loslassen hier beträfe (das Abbild nennt die Zahl ab zwei)
// where:
//   { kind: 'value', value }                       auf einem Eintrag der Legende: Wert setzen
//   { kind: 'node', target }                       auf der Mitte eines anderen Knotens: umhängen
//   { kind: 'slot', parent, before, dir, x, y, w } an einer Einfügestelle: einreihen
//   { kind: 'free', box: { x, y, w, h } }          im Leeren oder mit Alt: frei ablegen
import { createTip } from './tip.js';

const THRESHOLD = 5;  // px Bewegung, ab denen aus einem Klick ein Ziehen wird
const FREE_MIN = 12;  // px Bewegung, ab denen Loslassen im Leeren den Knoten frei ablegt
const EDGE = 36;      // px vom Rand, ab denen der Ausschnitt mitwandert
const MAX_SPEED = 16; // px je Bild

export function createDragDrop({
  svg, stage, scene, viewport, canDrag, slotAt, describe, onDrop,
  freeOver = () => false, panelAt = () => null, markValue = () => {}, tip = createTip(stage),
  sourcesOf = (key) => [key], countFor = () => 1,
}) {

  let pending = null;    // gedrückter Knoten, noch unter der Schwelle
  let drag = null;       // laufendes Ziehen
  let swallowClick = false;

  // Bildschirmpunkt → Koordinaten der Karte.
  function toMap(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const { zoom, panX, panY } = viewport.get();
    return { x: (clientX - rect.left - panX) / zoom, y: (clientY - rect.top - panY) / zoom };
  }

  function begin(start, event) {
    const box = scene.boxOf(start.key);
    const ghost = scene.ghost(start.key);
    if (!box || !ghost) return;
    const grab = toMap(start.x, start.y);
    drag = {
      key: start.key, id: start.id, ghost, x: event.clientX, y: event.clientY, alt: event.altKey,
      grab, grabX: grab.x - box.x, grabY: grab.y - box.y, w: box.w, h: box.h,
      where: null, signature: null, ok: false, frame: 0,
    };
    svg.setPointerCapture(start.id);
    svg.classList.add('wbs-dragging');
    scene.markDragging(sourcesOf(start.key));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    drag.frame = requestAnimationFrame(autoPan);
    update();
  }

  // Was Loslassen an der jetzigen Stelle bedeutet.
  function locate(point, box) {
    if (drag.alt) return { kind: 'free', box };
    // Die Legende liegt über der Karte: Dort zählt nur ein getroffener Eintrag.
    const panel = panelAt(drag.x, drag.y);
    if (panel) return panel.value == null ? { kind: 'none' } : { kind: 'value', value: panel.value };
    const slot = slotAt(drag.key, point);
    if (slot) return { kind: 'slot', ...slot };
    const over = scene.nodeAt(drag.x, drag.y);
    if (over && over !== drag.key && !freeOver(drag.key, over)) return { kind: 'node', target: over };
    // Ein kleiner Ruck soll nichts verstellen.
    const moved = Math.hypot(point.x - drag.grab.x, point.y - drag.grab.y) * viewport.get().zoom;
    return moved < FREE_MIN ? { kind: 'none' } : { kind: 'free', box };
  }

  const signatureOf = (where) => {
    if (where.kind === 'value') return `value:${where.value}`;
    if (where.kind === 'node') return `node:${where.target}`;
    if (where.kind === 'slot') return `slot:${where.parent}:${where.before}:${where.dir}`;
    return where.kind;
  };

  // Abbild, Ziel und Hinweis an die Zeigerposition anpassen.
  function update() {
    const point = toMap(drag.x, drag.y);
    const box = { x: point.x - drag.grabX, y: point.y - drag.grabY, w: drag.w, h: drag.h };
    drag.ghost.move(box.x, box.y);

    const where = locate(point, box);
    const signature = signatureOf(where);
    drag.where = where;
    if (signature !== drag.signature) {
      drag.signature = signature;
      const verdict = where.kind === 'none' ? null : describe(drag.key, where);
      drag.ok = Boolean(verdict?.ok);
      scene.markDrop(where.kind === 'node' ? where.target : null, drag.ok);
      scene.markInsert(where.kind === 'slot' ? where : null, drag.ok);
      markValue(where.kind === 'value' ? where.value : null, drag.ok);
      drag.ghost.count(where.kind === 'none' ? 1 : countFor(drag.key, where));
      tip.set(verdict);
    }
    tip.place(drag.x, drag.y);
  }

  // Nahe am Rand wandert der Ausschnitt mit, umso schneller, je näher.
  function autoPan() {
    if (!drag) return;
    const rect = stage.getBoundingClientRect();
    const speed = (distance) => (distance < EDGE ? Math.ceil(MAX_SPEED * Math.min(1, (EDGE - distance) / EDGE)) : 0);
    const dx = speed(drag.x - rect.left) - speed(rect.right - drag.x);
    const dy = speed(drag.y - rect.top) - speed(rect.bottom - drag.y);
    if (dx || dy) {
      const { panX, panY } = viewport.get();
      viewport.set({ panX: panX + dx, panY: panY + dy });
      update();
    }
    drag.frame = requestAnimationFrame(autoPan);
  }

  function finish(drop) {
    const { key, where, ok, id } = drag;
    cancelAnimationFrame(drag.frame);
    drag.ghost.remove();
    drag = null;
    scene.markDrop(null);
    scene.markInsert(null);
    scene.markDragging(null);
    markValue(null, false);
    tip.hide();
    svg.classList.remove('wbs-dragging');
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    if (svg.hasPointerCapture?.(id)) svg.releasePointerCapture(id);
    swallowClick = true; // dem Loslassen folgt noch ein Klick; der soll nichts auswählen
    if (drop && ok && where && where.kind !== 'none') onDrop(key, where);
  }

  // Esc bricht ab; Alt schaltet auf freies Ablegen um.
  function onKey(event) {
    if (event.key === 'Alt') {
      event.preventDefault(); // sonst springt der Fokus in manchen Browsern ins Menü
      if (drag.alt !== (event.type === 'keydown')) {
        drag.alt = event.type === 'keydown';
        update();
      }
      return;
    }
    if (event.key !== 'Escape' || event.type !== 'keydown') return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }

  svg.addEventListener('pointerdown', (event) => {
    swallowClick = false;
    const node = event.target.closest?.('.wbs-node');
    if (event.button !== 0 || !node || event.target.closest('.wbs-toggle') || drag) return;
    pending = { key: node.dataset.key, id: event.pointerId, x: event.clientX, y: event.clientY };
  }, true);

  svg.addEventListener('pointermove', (event) => {
    if (viewport.pinching) { // zwei Finger zoomen: kein Knoten wird dabei gezogen
      pending = null;
      if (drag) finish(false);
      return;
    }
    if (drag) {
      if (event.pointerId !== drag.id) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.alt = event.altKey;
      update();
      return;
    }
    if (!pending || event.pointerId !== pending.id) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < THRESHOLD) return;
    const start = pending;
    pending = null;
    if (canDrag(start.key)) begin(start, event);
  });

  svg.addEventListener('pointerup', (event) => {
    pending = null;
    if (drag && event.pointerId === drag.id) finish(true);
  });
  svg.addEventListener('pointercancel', (event) => {
    pending = null;
    if (drag && event.pointerId === drag.id) finish(false);
  });
  svg.addEventListener('click', (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopImmediatePropagation();
  }, true);

  return {
    get active() { return drag !== null; },
    // Bewertet die Stelle unter dem Zeiger neu (etwa wenn die Auskunft zum Ticket eingetroffen ist).
    refresh() {
      if (!drag) return;
      drag.signature = null;
      update();
    },
  };
}
