// Übersichtsfenster: die Rechnung zwischen Karte und Miniatur. Reine
// Funktionen ohne Bildschirmzugriff; gezeichnet wird in ui/minimap.js.

export const MINI = { w: 180, h: 120, pad: 6 }; // Größe der Miniatur in CSS-Pixeln
// Größer wird die Karte in der Miniatur nie abgebildet – ein einzelner Knoten füllte sie sonst aus.
export const MAX_MINI_SCALE = 0.25;

const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// Wie die Karte (bounds: { x, y, w, h }) in die Miniatur passt: ganz, mittig, mit Rand.
// → { scale, dx, dy, w, h }: Punkt der Karte (x, y) ↦ (x·scale + dx, y·scale + dy)
export function miniGeometry(bounds, size = MINI, pad = MINI.pad) {
  const w = Math.max(1, finite(bounds?.w, 1));
  const h = Math.max(1, finite(bounds?.h, 1));
  const x = finite(bounds?.x, 0);
  const y = finite(bounds?.y, 0);
  const scale = Math.min((size.w - 2 * pad) / w, (size.h - 2 * pad) / h, MAX_MINI_SCALE);
  return { scale, dx: (size.w - w * scale) / 2 - x * scale, dy: (size.h - h * scale) / 2 - y * scale, w: size.w, h: size.h };
}

// Rechteck der Karte → Rechteck der Miniatur
export const toMini = (rect, g) => ({ x: rect.x * g.scale + g.dx, y: rect.y * g.scale + g.dy, w: rect.w * g.scale, h: rect.h * g.scale });

// Punkt der Miniatur → Punkt der Karte
export const toMap = (point, g) => ({ x: (point.x - g.dx) / g.scale, y: (point.y - g.dy) / g.scale });

// Der Ausschnitt, den die Fläche (stage: { w, h }) beim Stand viewport ({ zoom, panX, panY })
// zeigt, als Rechteck der Miniatur – auf die Miniatur begrenzt.
export function viewRect(viewport, stage, g) {
  const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
  const raw = toMini({ x: -viewport.panX / zoom, y: -viewport.panY / zoom, w: stage.w / zoom, h: stage.h / zoom }, g);
  const within = (value, max) => Math.min(max, Math.max(0, finite(value, 0)));
  const left = within(raw.x, g.w);
  const top = within(raw.y, g.h);
  return { x: left, y: top, w: within(raw.x + raw.w, g.w) - left, h: within(raw.y + raw.h, g.h) - top };
}
