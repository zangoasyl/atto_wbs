// Was ins Abbild geht, muss in jeder SVG-Datei stehen dürfen – auch in
// Programmen, die strenger lesen als ein Browser.

// XML 1.0 erlaubt Tab, Zeilenwechsel und alles ab U+0020 außer einzelnen
// Surrogaten und U+FFFE/U+FFFF. Redmine speichert auch Steuerzeichen.
// eslint-disable-next-line no-control-regex -- Tab und Zeilenwechsel sind gemeint: Sie darf XML enthalten
const NOT_XML = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;

export const xmlSafe = (text) => String(text ?? '').replace(NOT_XML, '');

const fraction = (text) => (String(text).trim().endsWith('%') ? parseFloat(text) / 100 : parseFloat(text));
const byte = (value) => Math.min(255, Math.max(0, Math.round(value)));

// Trennt die Deckkraft von der Farbe: SVG 1.1 kennt weder rgba() noch
// „rgb(… / …)“. → { color: 'rgb(r, g, b)' | 'none' | der Wert, alpha: 0…1 }
export function splitColor(value) {
  const text = String(value ?? '').trim();
  if (!text || text === 'none') return { color: 'none', alpha: 1 };
  if (text === 'transparent') return { color: 'none', alpha: 0 };
  const rgb = text.match(/^rgba?\(([^)]*)\)$/i);
  const srgb = rgb ? null : text.match(/^color\(\s*srgb\s+([^)]*)\)$/i);
  const parts = (rgb ?? srgb)?.[1].split(/[\s,/]+/).filter(Boolean);
  if (!parts || parts.length < 3) return { color: text, alpha: 1 };
  const alpha = parts.length > 3 ? fraction(parts[3]) : 1;
  if (!(alpha > 0)) return { color: 'none', alpha: 0 };
  const channel = (part) => (srgb ? byte(fraction(part) * 255) : byte(part.endsWith('%') ? parseFloat(part) * 2.55 : parseFloat(part)));
  return { color: `rgb(${channel(parts[0])}, ${channel(parts[1])}, ${channel(parts[2])})`, alpha: Math.min(1, alpha) };
}
