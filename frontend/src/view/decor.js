// Gestaltung in der Zeichnung: die Farbwerte der Astfarben und die Formen der
// Symbole. Die Namen sind dieselben wie im Modell (model/decor.js).
//
// Symbole sind eigene gezeichnete Formen im Feld 16×16 – keine Emojis, damit
// sie überall gleich aussehen. Jeder Teil trägt seine Farbe im Element und
// nicht im Stylesheet: So stimmen sie auch im Export.
import { svgEl } from './svg.js';

export const BRANCH_COLORS = {
  red: '#d64545', orange: '#e0802b', yellow: '#c9a227', green: '#3a9a5c', teal: '#2b9c9c',
  blue: '#3b7dd8', violet: '#8259c9', pink: '#d0559a', grey: '#7b8794',
};

// Die Schrift auf einer farbigen Fläche (#rrggbb): Weiß oder Schwarz – was sich nach WCAG stärker abhebt.
// Auf jeder Astfarbe ergibt das mindestens 4,5:1; Weiß allein kam auf Gelb nur auf 2,4:1.
export function inkOn(color) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? '');
  if (!match) return '#ffffff';
  const [r, g, b] = match.slice(1).map((hex) => parseInt(hex, 16) / 255)
    .map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

export const ICON_SIZE = 14; // Kantenlänge eines Symbols in der Karte
export const ICON_GAP = 3;   // Abstand vor jedem Symbol

const WHITE = '#ffffff';
const line = (d, stroke, w = 1.6) => ({ d, stroke, w });

// name → Teile [{ d, fill? , stroke?, w? }], von unten nach oben gezeichnet.
export const ICON_SHAPES = {
  flag: [{ d: 'M3 1h1.6v14H3z', fill: '#5b6470' }, { d: 'M5.2 2h8.3l-2.4 3.2 2.4 3.3H5.2z', fill: '#d64545' }],
  star: [{ d: 'M8 1.2l2.06 4.3 4.74.62-3.47 3.27.88 4.69L8 11.8l-4.21 2.28.88-4.69L1.2 6.12l4.74-.62z', fill: '#e0a100' }],
  question: [
    { d: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z', fill: '#3b7dd8' },
    line('M6 6.3a2 2 0 1 1 3.1 1.7c-.7.45-1.1.85-1.1 1.7', WHITE), line('M8 11.9v.2', WHITE, 1.8),
  ],
  // Ein Kreis und kein Dreieck: Das Dreieck ist die Warnmarke, die die Karte selbst setzt.
  attention: [
    { d: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z', fill: '#d64545' },
    line('M8 4.4v4.6', WHITE, 1.8), line('M8 11.6v.2', WHITE, 1.9),
  ],
  check: [{ d: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z', fill: '#3a9a5c' }, line('M4.6 8.3l2.3 2.3 4.5-4.9', WHITE)],
  clock: [
    { d: 'M8 1.6a6.4 6.4 0 1 0 0 12.8A6.4 6.4 0 0 0 8 1.6z', fill: WHITE, stroke: '#4a6fa5', w: 1.6 },
    line('M8 4.6V8l2.4 1.5', '#4a6fa5', 1.4),
  ],
  idea: [
    { d: 'M8 1.2a4.7 4.7 0 0 0-2.7 8.5c.45.32.7.75.7 1.3h4c0-.55.25-.98.7-1.3A4.7 4.7 0 0 0 8 1.2z', fill: '#f0b90b' },
    line('M6.3 12.6h3.4M6.9 14.4h2.2', '#6b6f76', 1.3),
  ],
  risk: [{ d: 'M9.6 0.8L3.2 9.1h3.7L5.9 15.2l6.9-8.7H9z', fill: '#c0392b' }],
  lock: [
    line('M5.4 7.2V5.1a2.6 2.6 0 0 1 5.2 0v2.1', '#5b6470'),
    { d: 'M3.4 7h9.2v7.6H3.4z', fill: '#5b6470' }, line('M8 10v1.8', WHITE, 1.5),
  ],
  pin: [
    { d: 'M8 1.1a4.7 4.7 0 0 0-4.7 4.7c0 3.5 4.7 9.1 4.7 9.1s4.7-5.6 4.7-9.1A4.7 4.7 0 0 0 8 1.1z', fill: '#8259c9' },
    { d: 'M8 4.2a1.7 1.7 0 1 0 0 3.4a1.7 1.7 0 0 0 0-3.4z', fill: WHITE },
  ],
};

// Die Teile eines Symbols als SVG-Elemente (im Feld 16×16).
export function iconParts(name) {
  return (ICON_SHAPES[name] ?? []).map((part) => svgEl('path', {
    d: part.d, fill: part.fill ?? 'none', stroke: part.stroke ?? null, 'stroke-width': part.stroke ? part.w ?? 1.6 : null,
    'stroke-linecap': part.stroke ? 'round' : null, 'stroke-linejoin': part.stroke ? 'round' : null,
  }));
}

// Ein Symbol als eigenes kleines Bild, etwa für einen Menüeintrag.
export function iconImage(name, size = 16) {
  return svgEl('svg', { class: 'wbs-icon-image', viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' }, iconParts(name));
}
