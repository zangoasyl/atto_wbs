// Auswahlrahmen: Mit gedrückter Umschalttaste auf der leeren Fläche ziehen
// spannt einen Rahmen auf. Was er berührt, meldet er laufend (onPreview) und
// beim Loslassen (onSelect). Esc bricht ab.
//   hitTest(rect) → Schlüssel der Knoten, die das Rechteck { x, y, w, h } (Koordinaten der Karte) berührt
import { el } from './dom.js';

const THRESHOLD = 4; // px Bewegung, ab denen aus einem Klick ein Rahmen wird

export function createLasso({ svg, stage, viewport, hitTest, onPreview = () => {}, onSelect }) {
  let pending = null; // gedrückt, noch unter der Schwelle
  let drag = null;    // { id, start: Punkt der Karte, box: Element, keys }
  let swallowClick = false;

  function toMap(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    const { zoom, panX, panY } = viewport.get();
    return { x: (clientX - rect.left - panX) / zoom, y: (clientY - rect.top - panY) / zoom };
  }

  function update(event) {
    const end = toMap(event.clientX, event.clientY);
    const area = {
      x: Math.min(drag.start.x, end.x), y: Math.min(drag.start.y, end.y),
      w: Math.abs(end.x - drag.start.x), h: Math.abs(end.y - drag.start.y),
    };
    // Der Rahmen liegt als Element über der Fläche, in Punkten des Bildschirms.
    const { zoom, panX, panY } = viewport.get();
    Object.assign(drag.box.style, {
      left: `${area.x * zoom + panX}px`,
      top: `${area.y * zoom + panY}px`,
      width: `${area.w * zoom}px`,
      height: `${area.h * zoom}px`,
    });
    drag.keys = hitTest(area);
    onPreview(drag.keys);
  }

  function finish(done) {
    const { id, keys, box } = drag;
    drag = null;
    box.remove();
    onPreview([]);
    window.removeEventListener('keydown', onKey, true);
    if (svg.hasPointerCapture?.(id)) svg.releasePointerCapture(id);
    swallowClick = true; // dem Loslassen folgt ein Klick; der soll die Auswahl nicht aufheben
    setTimeout(() => { swallowClick = false; }, 300);
    if (done) onSelect(keys);
  }

  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }

  svg.addEventListener('pointerdown', (event) => {
    swallowClick = false;
    if (event.button !== 0 || !event.shiftKey || drag || event.target.closest?.('.wbs-node')) return;
    pending = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }, true);

  svg.addEventListener('pointermove', (event) => {
    if (drag) {
      if (event.pointerId === drag.id) update(event);
      return;
    }
    if (!pending || event.pointerId !== pending.id) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < THRESHOLD) return;
    drag = { id: pending.id, start: toMap(pending.x, pending.y), box: el('div', { class: 'wbs-lasso' }), keys: [] };
    pending = null;
    stage.append(drag.box);
    try {
      svg.setPointerCapture(drag.id);
    } catch {
      // Den Zeiger gibt es für den Browser nicht (mehr): Dann geht es ohne Fang weiter.
    }
    window.addEventListener('keydown', onKey, true);
    update(event);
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

  return { get active() { return drag !== null; } };
}
