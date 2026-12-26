// Misst Textbreiten über ein unsichtbares Canvas, mit Zwischenspeicher.
//
// Gemessen wird in vielfacher Größe und dann geteilt: In kleiner Schrift
// rundet der Browser jede Zeichenbreite auf ganze Pixel, und die Summe weicht
// dann um mehrere Pixel von dem ab, was die Karte zeichnet. Dort gilt
// text-rendering: geometricPrecision (siehe Stylesheet), damit die Texte bei
// jeder Zoomstufe gleich breit bleiben wie hier gemessen.
const PRECISION = 16;

export const FONT_SIZES = { id: 11, subject: 13, name: 13, root: 16, ext: 11, label: 10, sum: 11 };

export function createMeasurer(fontFamily) {
  const context = document.createElement('canvas').getContext('2d');
  const cache = new Map();
  // style: { size: Pixel, weight?: 'normal'|'bold'|'600' }
  return function measure(text, style = {}) {
    const font = `${style.weight || 'normal'} ${(style.size || FONT_SIZES.subject) * PRECISION}px ${fontFamily}`;
    const key = `${font}|${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      context.font = font;
      width = context.measureText(text).width / PRECISION;
      cache.set(key, width);
    }
    return width;
  };
}
