// Geometrie für Export und Druck: welche Fläche der Karte ausgegeben wird, wie
// groß ein PNG höchstens sein darf, wie groß ein Blatt ist und wo Kopfzeile,
// Legende und Karte auf der Seite stehen. Reine Funktionen.

export const MARGIN = 24;        // Rand um die ganze Karte
export const MAX_SIDE = 16384;   // längste Seite eines PNG in Pixeln
export const MAX_PIXELS = 64e6;  // größte Fläche eines PNG
export const SAFE_PIXELS = 16e6; // Fläche für den zweiten Anlauf, wenn der Browser das große Bild nicht schafft
export const PAPERS = { a4: [210, 297], a3: [297, 420], letter: [215.9, 279.4] }; // mm, hochkant
export const PAGE_MARGIN = 10;   // Rand des Blatts in mm

const FORMATS = ['png', 'svg', 'pdf'];
const AREAS = ['all', 'view'];
const SCALES = [1, 2, 3];
const ORIENTATIONS = ['landscape', 'portrait'];

const finite = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const round2 = (value) => Math.round(value * 100) / 100;

// Die ganze Karte mit Rand. bounds: Ausdehnung des Gezeichneten oder null.
export function mapArea(bounds) {
  const usable = bounds && [bounds.x, bounds.y, bounds.w, bounds.h].every((value) => typeof value === 'number' && Number.isFinite(value));
  const box = usable ? bounds : { x: 0, y: 0, w: 0, h: 0 };
  return { x: box.x - MARGIN, y: box.y - MARGIN, w: Math.max(0, box.w) + 2 * MARGIN, h: Math.max(0, box.h) + 2 * MARGIN };
}

// Der Ausschnitt, den die Fläche (size, Bildschirm-px) gerade zeigt, in Koordinaten der Karte.
export function viewArea({ zoom, panX, panY }, { width, height }) {
  const given = finite(zoom, 1);
  const scale = given > 0 ? given : 1; // ein unbrauchbarer Zoom zählt als 100 %
  return {
    x: (0 - finite(panX, 0)) / scale, y: (0 - finite(panY, 0)) / scale,
    w: Math.max(1, finite(width, 0)) / scale, h: Math.max(1, finite(height, 0)) / scale,
  };
}

// Die Auflösung eines PNG: die gewünschte (1 bis 3), verringert, wenn das Bild sonst
// zu groß würde. maxPixels: eine kleinere Grenze für die Fläche. → { scale, reduced }
export function pngScale(givenWidth, givenHeight, wanted, maxPixels = MAX_PIXELS) {
  // Ein Bild ohne brauchbare Maße ist ein Pixel groß – sonst endete die Suche unten nie.
  const side = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1);
  const width = side(givenWidth);
  const height = side(givenHeight);
  // Unter einem Bildpunkt gilt die Grenze nicht: Kleiner wird kein Bild, die Suche unten endete nie.
  const area = typeof maxPixels === 'number' && maxPixels >= 1 ? Math.min(maxPixels, MAX_PIXELS) : MAX_PIXELS;
  const asked = Math.min(3, Math.max(1, Math.round(Number(wanted)) || 1));
  let scale = asked;
  const fits = () => Math.ceil(width * scale) <= MAX_SIDE && Math.ceil(height * scale) <= MAX_SIDE
    && Math.ceil(width * scale) * Math.ceil(height * scale) <= area;
  if (fits()) return { scale, reduced: false };
  scale = Math.min(MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(area / (width * height)));
  while (!fits()) scale *= 0.995; // das Aufrunden auf ganze Pixel kann noch knapp darüber liegen
  return { scale: Math.floor(scale * 1000) / 1000, reduced: true };
}

// Der Hinweis, wenn ein PNG weniger Auflösung bekam als gewünscht: Schlüssel des Texts und seine Angaben.
//   scale: die erreichte Auflösung (pngScale), wanted: die gewünschte (1 bis 3)
// Abgerundet, damit knapp unter dem Gewünschten nicht dieselbe Zahl dasteht – von den Tausendsteln aus,
// die pngScale liefert: 1,15 × 100 ist im Rechner 114,99…, gezeigt würden sonst 114 %. Ist das Bild kleiner
// als auf dem Bildschirm, wird es unscharf: Dann verweist der Hinweis auf SVG und PDF.
export function reducedHint(scale, wanted) {
  const percent = Math.max(1, Math.floor(Math.round(scale * 1000) / 10));
  return { key: percent < 100 ? 'export.reduced_small' : 'export.reduced', vars: { percent, wanted: Math.round(wanted * 100) } };
}

// Blatt und bedruckbare Fläche in Millimetern.
export function pageBox(paper, orientation) {
  const [short, long] = PAPERS[paper] ?? PAPERS.a4;
  const portrait = orientation === 'portrait';
  const width = portrait ? short : long;
  const height = portrait ? long : short;
  return { width, height, innerWidth: round2(width - 2 * PAGE_MARGIN), innerHeight: round2(height - 2 * PAGE_MARGIN) };
}

// Name der Datei: attowbs-<Projektkennung>-<JJJJ-MM-TT>.<Endung>
export function fileName(identifier, day, ext) {
  const name = String(identifier ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'karte';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(day ?? '')) ? `-${day}` : '';
  return `attowbs-${name}${date}.${ext}`;
}

// Was die Person zuletzt im Export-Dialog gewählt hat – nur bekannte Werte, sonst die Vorgabe.
export function normalizeExportOptions(raw) {
  const given = raw && typeof raw === 'object' ? raw : {};
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  const flag = (value) => value !== false; // abgewählt ist nur, was ausdrücklich abgewählt wurde
  return {
    format: pick(given.format, FORMATS, 'png'),
    area: pick(given.area, AREAS, 'all'),
    scale: pick(given.scale, SCALES, 2),
    paper: pick(given.paper, Object.keys(PAPERS), 'a4'),
    orientation: pick(given.orientation, ORIENTATIONS, 'landscape'),
    legend: flag(given.legend),
    title: flag(given.title),
    date: flag(given.date),
  };
}

// --- Legende und Seite ---

export const LEGEND_STYLE = { size: 11 };
export const LEGEND_TITLE_STYLE = { size: 11, weight: '600' };
export const TITLE_STYLE = { size: 16, weight: '600' };
export const DATE_STYLE = { size: 11 };
const ROW = 18;        // Zeilenhöhe der Legende
export const SWATCH = 10;     // Farbfeld
export const LEGEND_PAD = 10; // Rand im Kasten der Legende
export const HEADER_PAD = MARGIN / 2; // Abstand von Titel und Datum zum Rand der Seite
const HEADER_H = 34;   // Höhe der Kopfzeile
const GAP = 16;        // Abstand zwischen Legende und Karte

// Die Legende als Liste gesetzter Zeilen.
//   model: { title, entries: [{ label, color, count }], warningsTitle?, warnings: [{ label, count }] }
// → null (nichts zu zeigen) oder { w, h, items: [{ kind: 'title'|'entry'|'warning', text, count?, color?, x, y }] }
//   y ist die Grundlinie des Textes; Farbfeld oder Warnzeichen steht links davon, die Zahl rechtsbündig bei w − Rand.
export function legendBlock(model, measure) {
  const entries = model?.entries ?? [];
  const warnings = model?.warnings ?? [];
  if (!entries.length && !warnings.length) return null;
  const items = [];
  let y = LEGEND_PAD + 11;
  let inner = 0;
  const textX = LEGEND_PAD + SWATCH + 6;
  const add = (item, style, indent) => {
    items.push({ ...item, x: indent, y });
    const count = item.count == null ? 0 : measure(String(item.count), LEGEND_STYLE) + 12;
    inner = Math.max(inner, indent - LEGEND_PAD + measure(item.text, style) + count);
    y += ROW;
  };
  if (entries.length) {
    add({ kind: 'title', text: model.title ?? '' }, LEGEND_TITLE_STYLE, LEGEND_PAD);
    for (const entry of entries) add({ kind: 'entry', text: entry.label ?? '', count: entry.count ?? 0, color: entry.color }, LEGEND_STYLE, textX);
  }
  if (warnings.length) {
    if (entries.length) y += 4;
    add({ kind: 'title', text: model.warningsTitle ?? '' }, LEGEND_TITLE_STYLE, LEGEND_PAD);
    for (const warning of warnings) add({ kind: 'warning', text: warning.label ?? '', count: warning.count ?? 0 }, LEGEND_STYLE, textX);
  }
  return { w: Math.ceil(inner + 2 * LEGEND_PAD), h: y - ROW + 4 + LEGEND_PAD, items };
}

// Setzt Kopfzeile, Legende und Karte auf die Seite (alles in Punkten der Karte).
//   area    die Fläche der Karte, die ausgegeben wird
//   title, date  Texte der Kopfzeile (fehlen beide: keine Kopfzeile)
//   legend  ein Block aus legendBlock oder null
// → { width, height, map: { x, y } – dorthin kommt die linke obere Ecke von area,
//     header: null | { title, date, y: Grundlinie }, legend: null | { x, y, block } }
export function composePage({ area, title = '', date = '', legend = null }, measure) {
  const hasHeader = Boolean(title || date);
  const top = hasHeader ? HEADER_H : 0;
  const left = legend ? MARGIN / 2 + legend.w + GAP : 0;
  const legendTop = top + (hasHeader ? 0 : MARGIN / 2);
  const needed = hasHeader ? MARGIN + measure(title, TITLE_STYLE) + (date ? 24 + measure(date, DATE_STYLE) : 0) : 0;
  const width = Math.ceil(Math.max(left + area.w, needed));
  const height = Math.ceil(Math.max(top + area.h, legend ? legendTop + legend.h + MARGIN / 2 : 0));
  return {
    width, height,
    map: { x: left, y: top },
    header: hasHeader ? { title, date, y: 23 } : null,
    legend: legend ? { x: MARGIN / 2, y: legendTop, block: legend } : null,
  };
}
