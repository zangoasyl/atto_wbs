// Das Abbild der Karte: ein eigenständiges SVG aus dem, was gerade gezeichnet
// ist. Es braucht kein Stylesheet – die wirksamen Farben, Striche und Schriften
// stehen in den Elementen –, enthält keine Bedienelemente und trägt wahlweise
// Kopfzeile und Legende. Daraus entstehen SVG-Datei, PNG und Druckseite.
import { svgEl } from '../view/svg.js';
import { splitColor, xmlSafe } from './clean.js';
import { DATE_STYLE, HEADER_PAD, LEGEND_PAD, LEGEND_STYLE, LEGEND_TITLE_STYLE, SWATCH, TITLE_STYLE } from './geometry.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHAPES = new Set(['rect', 'path', 'circle', 'ellipse', 'line', 'polygon', 'polyline']);
const TEXTS = new Set(['text', 'tspan']);
const UNSTYLED = new Set(['title', 'desc', 'defs', 'clipPath']);
// Was nur der Bedienung dient: Auswahlrahmen, Trefferring der Suche, Trefferfläche des
// Klappknopfs, Marke „frei platziert“, alles, was beim Ziehen entsteht.
const DROPPED = ['wbs-focus', 'wbs-hit-ring', 'wbs-toggle-hit', 'wbs-free-mark', 'wbs-drag-layer'];
// Zustände der Bedienung, die die Karte umfärben: Fürs Abbild gelten sie nicht.
// Beim Ausschnitt: Was ganz außerhalb liegt, kommt gar nicht erst in die Datei.
const CROPPED = ['wbs-node', 'wbs-link', 'wbs-frame', 'wbs-frame-label'];
const STATES = ['wbs-selected', 'wbs-hit', 'wbs-hit-current', 'wbs-lasso-hit', 'wbs-drag-source', 'wbs-drop-ok', 'wbs-drop-no', 'wbs-cut'];
const INK = '#1f2933';
const MUTED = '#5b6b7c';
let counter = 0;

function dropped(element) {
  const list = element.classList;
  if (DROPPED.some((name) => list.contains(name))) return true;
  // Der Klappknopf eines aufgeklappten Asts ist ein Bedienelement; am zugeklappten bleibt die Zahl
  // des Verborgenen – ohne den Hinweis „Aufklappen“.
  if (element.localName === 'title' && element.parentNode?.classList?.contains('wbs-toggle')) return true;
  return list.contains('wbs-toggle') && !element.parentNode?.classList?.contains('wbs-collapsed');
}

const keepAttribute = (name) => !(name === 'id' || name === 'class' || name === 'style' || name === 'role' || name === 'tabindex'
  || name.startsWith('aria-') || name.startsWith('data-'));

// Schreibt die wirksamen Werte ins Element – nur, was vom Üblichen abweicht, damit die Datei klein bleibt.
function inline(clone, name, style, baseFont) {
  const set = (property, value, usual) => {
    if (value && value !== usual) clone.setAttribute(property, value);
  };
  // Farbe und Deckkraft getrennt: rgba() kennt SVG 1.1 nicht, manche Programme zeichnen dann schwarz.
  const paint = (property, value, opacity) => {
    const { color, alpha } = splitColor(value);
    clone.setAttribute(property, color);
    const total = Math.round(alpha * (opacity === '' || opacity == null ? 1 : Number(opacity)) * 1000) / 1000;
    if (color !== 'none' && total < 1) clone.setAttribute(`${property}-opacity`, String(total));
    return color !== 'none';
  };
  set('opacity', style.opacity, '1');
  if (SHAPES.has(name)) {
    paint('fill', style.fill || 'none', style.fillOpacity);
    if (style.stroke && style.stroke !== 'none' && paint('stroke', style.stroke, style.strokeOpacity)) {
      set('stroke-width', style.strokeWidth, '1px');
      set('stroke-dasharray', style.strokeDasharray, 'none');
      set('stroke-linecap', style.strokeLinecap, 'butt');
      set('stroke-linejoin', style.strokeLinejoin, 'miter');
    } else {
      clone.removeAttribute('stroke');
    }
  } else if (TEXTS.has(name)) {
    paint('fill', style.fill || INK, style.fillOpacity);
    set('font-family', style.fontFamily, baseFont);
    clone.setAttribute('font-size', style.fontSize);
    set('font-weight', style.fontWeight, '400');
    set('font-style', style.fontStyle, 'normal');
    set('text-anchor', style.textAnchor, 'start');
    set('text-decoration', style.textDecorationLine, 'none');
    // Kein Attribut von SVG: Ziffern gleicher Breite gehen nur als Stil.
    if (style.fontVariantNumeric && style.fontVariantNumeric !== 'normal') clone.setAttribute('style', `font-variant-numeric:${style.fontVariantNumeric}`);
  }
}

const outside = (box, area) => box.right < area.left || box.left > area.right || box.bottom < area.top || box.top > area.bottom;

// options: { baseFont, crop: Fläche auf dem Bildschirm | null, textLength: Textbreiten festhalten? }
function copy(node, options) {
  if (node.nodeType === 3) return document.createTextNode(xmlSafe(node.nodeValue));
  if (node.nodeType !== 1 || dropped(node)) return null;
  if (options.crop && CROPPED.some((cls) => node.classList.contains(cls)) && outside(node.getBoundingClientRect(), options.crop)) return null;
  const name = node.localName;
  const style = UNSTYLED.has(name) ? null : getComputedStyle(node);
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return null;
  const clone = document.createElementNS(SVG_NS, name);
  for (const attribute of node.attributes) {
    if (keepAttribute(attribute.name)) clone.setAttribute(attribute.name, xmlSafe(attribute.value));
  }
  if (style) inline(clone, name, style, options.baseFont);
  // Die gemessene Breite des Texts: Nimmt ein Programm eine Ersatzschrift, läuft trotzdem nichts ineinander.
  if (options.textLength && name === 'text' && !node.firstElementChild && node.textContent.trim().length > 1) setTextLength(clone, node.getComputedTextLength?.());
  for (const child of node.childNodes) {
    const made = copy(child, options);
    if (made) clone.append(made);
  }
  return clone;
}

function setTextLength(element, length) {
  if (Number.isFinite(length) && length > 0) element.setAttribute('textLength', String(Math.round(length * 100) / 100));
}

// measure: misst die Breite eines Texts – oder null, wenn die Breiten nicht festgehalten werden.
const texter = (measure) => (text, x, y, style, extra = {}) => {
  const clean = xmlSafe(text);
  const element = svgEl('text', {
    x, y, fill: INK, 'font-size': `${style.size}px`, 'font-weight': style.weight ?? null, text: clean, ...extra,
  });
  if (measure && clean.trim().length > 1) setTextLength(element, measure(clean, style));
  return element;
};

function legendEl({ x, y, block }, textEl) {
  const parts = [svgEl('rect', { width: block.w, height: block.h, rx: 6, fill: '#ffffff', stroke: '#c5ced8' })];
  for (const item of block.items) {
    if (item.kind === 'title') {
      parts.push(textEl(item.text, item.x, item.y, LEGEND_TITLE_STYLE));
      continue;
    }
    if (item.kind === 'entry') {
      parts.push(svgEl('rect', { x: LEGEND_PAD, y: item.y - SWATCH + 1, width: SWATCH, height: SWATCH, rx: 2, fill: item.color || '#8793a0' }));
    } else { // Warnung: das Dreieck der Warnmarke
      parts.push(svgEl('path', { d: `M${LEGEND_PAD + SWATCH / 2},${item.y - SWATCH + 0.5} l${SWATCH / 2 + 0.5},${SWATCH} h-${SWATCH + 1} z`, fill: '#e0a100' }));
    }
    parts.push(textEl(item.text, item.x, item.y, LEGEND_STYLE));
    parts.push(textEl(String(item.count), block.w - LEGEND_PAD, item.y, LEGEND_STYLE, { fill: MUTED, 'text-anchor': 'end' }));
  }
  return svgEl('g', { transform: `translate(${x},${y})` }, parts);
}

// layer   die Ebene der Szene (g.wbs-viewport) im Dokument
// area    die Fläche der Karte, die ausgegeben wird: { x, y, w, h }
// page    aus composePage: Größe der Seite, Platz der Karte, Kopfzeile, Legende
// crop    die Fläche auf dem Bildschirm (getBoundingClientRect), außerhalb derer nichts kopiert wird – für
//         den Ausschnitt: Sonst stünden die Betreffs der übrigen Karte unsichtbar in der Datei
// measure misst Textbreiten (text, style) – gesetzt, wenn die Datei sie festhalten soll (SVG-Datei)
// → ein SVG-Element (nicht im Dokument)
export function buildSnapshot({ layer, area, page, crop = null, measure = null }) {
  counter += 1;
  const textEl = texter(measure);
  const clipId = `wbs-export-clip-${counter}`;
  const baseFont = getComputedStyle(layer.ownerSVGElement ?? layer).fontFamily;
  // Den Namensraum (xmlns) schreibt der XMLSerializer selbst; als Attribut gesetzt stünde er womöglich doppelt da.
  const svg = svgEl('svg', {
    width: page.width, height: page.height, viewBox: `0 0 ${page.width} ${page.height}`,
    'font-family': baseFont, 'text-rendering': 'geometricPrecision',
  });
  svg.append(svgEl('rect', { width: page.width, height: page.height, fill: '#ffffff' }));
  // Die Karte: beschnitten auf ihre Fläche, damit ein Ausschnitt nicht über Kopfzeile und Legende läuft.
  svg.append(svgEl('defs', {}, [
    svgEl('clipPath', { id: clipId }, [svgEl('rect', { x: page.map.x, y: page.map.y, width: area.w, height: area.h })]),
  ]));
  const content = svgEl('g', { transform: `translate(${page.map.x - area.x},${page.map.y - area.y})` });
  // Auswahl, Treffer und Marken des Ziehens färben Karten um. Für die Dauer des Kopierens gelten sie
  // nicht; der Bildschirm zeigt davon nichts, weil vor dem nächsten Bild alles wieder steht.
  const marked = [];
  for (const element of layer.querySelectorAll(STATES.map((name) => `.${name}`).join(','))) {
    const names = STATES.filter((name) => element.classList.contains(name));
    element.classList.remove(...names);
    marked.push([element, names]);
  }
  try {
    const options = { baseFont, crop, textLength: Boolean(measure) };
    for (const child of layer.childNodes) {
      const made = copy(child, options);
      if (made) content.append(made);
    }
  } finally {
    for (const [element, names] of marked) element.classList.add(...names);
  }
  svg.append(svgEl('g', { 'clip-path': `url(#${clipId})` }, [content]));
  if (page.header) {
    if (page.header.title) svg.append(textEl(page.header.title, HEADER_PAD, page.header.y, TITLE_STYLE));
    if (page.header.date) svg.append(textEl(page.header.date, page.width - HEADER_PAD, page.header.y, DATE_STYLE, { fill: MUTED, 'text-anchor': 'end' }));
  }
  if (page.legend) svg.append(legendEl(page.legend, textEl));
  return svg;
}

// Das Abbild als Text einer SVG-Datei. size: { width, height } in Pixeln, wenn das Bild
// in einer anderen Größe gebraucht wird (PNG in höherer Auflösung).
export function serializeSvg(svg, size = null) {
  let source = svg;
  if (size) {
    source = svg.cloneNode(true);
    source.setAttribute('width', size.width);
    source.setAttribute('height', size.height);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(source)}`;
}
