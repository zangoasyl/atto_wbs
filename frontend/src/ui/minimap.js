// Übersichtsfenster unten rechts in der Kartenfläche: die ganze gezeigte Karte
// in klein, darauf der Rahmen des Ausschnitts. Klick oder Ziehen holt die Stelle
// in die Mitte. Für Hilfstechnik verborgen – die Karte selbst ist bedienbar.
import { el } from './dom.js';
import { MINI, miniGeometry, toMini, toMap, viewRect } from '../view/minimap.js';

const MIN_FRAME = 6;  // kleiner wird der Rahmen des Ausschnitts nicht gezeichnet
const MIN_MARK = 1.5; // kleiner wird kein Knoten gezeichnet
const MARGIN = 10;    // Abstand zum Rand der Fläche (wie im Stylesheet)

// handlers: { onJump(mapX, mapY) } – dieser Punkt der Karte soll in die Mitte des Ausschnitts
export function createMinimap(stage, handlers) {
  const canvas = el('canvas', { class: 'wbs-minimap-canvas' });
  const frame = el('div', { class: 'wbs-minimap-view' });
  const box = el('div', { class: 'wbs-minimap', 'aria-hidden': 'true', hidden: true }, [canvas, frame]);
  canvas.style.width = `${MINI.w}px`;
  canvas.style.height = `${MINI.h}px`;
  stage.append(box);

  let open = false;
  let ready = false; // es gibt etwas zu zeigen
  let geometry = miniGeometry(null);
  let lastView = null;
  let lastStage = null;
  let drawn = null;  // was zuletzt gezeichnet wurde

  const show = () => { box.hidden = !(open && ready); };

  function placeFrame() {
    if (!lastView || !lastStage) return;
    const rect = viewRect(lastView, lastStage, geometry);
    // Auch ein winziger oder ganz daneben liegender Ausschnitt bleibt als Marke sichtbar.
    const w = Math.max(rect.w, MIN_FRAME);
    const h = Math.max(rect.h, MIN_FRAME);
    const x = Math.min(Math.max(rect.x - (w - rect.w) / 2, 0), MINI.w - w);
    const y = Math.min(Math.max(rect.y - (h - rect.h) / 2, 0), MINI.h - h);
    frame.style.left = `${x}px`;
    frame.style.top = `${y}px`;
    frame.style.width = `${w}px`;
    frame.style.height = `${h}px`;
  }

  function draw({ boxes, colorOf, selected }) {
    const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1)); // gerätescharf
    if (canvas.width !== Math.round(MINI.w * ratio)) {
      canvas.width = Math.round(MINI.w * ratio);
      canvas.height = Math.round(MINI.h * ratio);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, MINI.w, MINI.h);
    const later = [];
    for (const [key, item] of boxes) {
      const rect = toMini(item, geometry);
      const w = Math.max(rect.w, MIN_MARK);
      const h = Math.max(rect.h, MIN_MARK);
      const mark = { x: rect.x - (w - rect.w) / 2, y: rect.y - (h - rect.h) / 2, w, h };
      if (selected?.has(key)) later.push(mark); // Gewähltes liegt obenauf
      ctx.fillStyle = colorOf(key) || '#8793a0';
      ctx.fillRect(mark.x, mark.y, mark.w, mark.h);
    }
    ctx.strokeStyle = '#1f2933';
    ctx.lineWidth = 1;
    for (const mark of later) ctx.strokeRect(mark.x - 1, mark.y - 1, mark.w + 2, mark.h + 2);
  }

  // Zeigen und Ziehen in der Miniatur: Die Stelle kommt in die Mitte des Ausschnitts.
  let dragging = null;
  const jump = (event) => {
    const rect = canvas.getBoundingClientRect();
    const point = {
      x: Math.min(Math.max(event.clientX - rect.left, 0), MINI.w),
      y: Math.min(Math.max(event.clientY - rect.top, 0), MINI.h),
    };
    const target = toMap(point, geometry);
    handlers.onJump(target.x, target.y);
  };
  box.addEventListener('pointerdown', (event) => {
    event.stopPropagation(); // die Karte darunter soll nichts davon merken
    if (event.button !== 0) return;
    event.preventDefault();  // kein Textmarkieren, der Fokus bleibt, wo er ist
    dragging = event.pointerId;
    try {
      box.setPointerCapture(event.pointerId);
    } catch {
      // ohne Fang geht es weiter, solange der Zeiger über dem Fenster bleibt
    }
    box.classList.add('wbs-minimap-dragging');
    jump(event);
  });
  box.addEventListener('pointermove', (event) => {
    if (dragging === event.pointerId) jump(event);
  });
  const end = (event) => {
    if (dragging !== event.pointerId) return;
    dragging = null;
    box.classList.remove('wbs-minimap-dragging');
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  for (const type of ['wheel', 'click', 'dblclick', 'contextmenu']) box.addEventListener(type, (event) => event.stopPropagation());

  return {
    element: box,
    get open() { return open; },
    // Platz, den das offene Fenster unten rechts belegt (für das Einpassen), sonst null.
    get inset() { return open && ready ? { w: MINI.w + 2 * MARGIN + 2, h: MINI.h + 2 * MARGIN + 2 } : null; },
    setOpen(value) {
      open = Boolean(value);
      show();
    },
    // boxes: Map key → { x, y, w, h }; bounds: deren Umriss; colorOf(key) → Farbe; selected: Set der gewählten Knoten
    render({ boxes, bounds, colorOf, selected = null }) {
      ready = boxes.size > 0;
      geometry = miniGeometry(bounds);
      show();
      // Unverändertes wird nicht neu gezeichnet (die Karte zeichnet oft).
      const signature = JSON.stringify([[...boxes].map(([key, item]) => [key, item.x, item.y, item.w, item.h, colorOf(key), selected?.has(key) === true]), bounds]);
      if (signature !== drawn) {
        drawn = signature;
        draw({ boxes, colorOf, selected });
      }
      placeFrame();
    },
    // viewport: { zoom, panX, panY }; stageSize: { w, h } der Kartenfläche
    setView(viewport, stageSize) {
      lastView = viewport;
      lastStage = stageSize;
      placeFrame();
    },
  };
}
