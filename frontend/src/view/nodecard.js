// Berechnet Inhalt und Größe eines Knotens: welche Texte wo stehen. Reine
// Funktion; gezeichnet wird in scene.js.
import { FONT_SIZES } from './measure.js';
import { CLOSED_COLOR, colorScale, tint } from './coloring.js';
import { shortParts, formatDay } from './summary.js';
import { formatHours } from '../model/rollup.js';
import { ICON_SIZE, ICON_GAP, ICON_SHAPES } from './decor.js';

export const MAX_SUBJECT_WIDTH = 240;
export const MAX_LABEL_WIDTH = 110; // Projekt-Etikett
const MIN_ISSUE_WIDTH = 120; // auch ein leerer Betreff braucht Platz für die Eingabe
const LABEL_PAD = 5;
const LABEL_HEIGHT = 16;
const EDGE_SHARE = 0.45; // der Rahmen ist kräftiger getönt als die Fläche
export const DENSITIES = ['compact', 'standard', 'detailed'];
const ROW_HEIGHT = 18;       // um so viel wächst eine Karte mit der zweiten Zeile
const PIECE_GAP = 4;         // Abstand zwischen den Teilen der zweiten Zeile
const MAX_PERSON_WIDTH = 90; // Zuständige in der ausführlichen Karte
const BADGE_SIZE = 14;       // Warnmarke

// Farbe eines Status, wenn nach Status eingefärbt wird. Was die Karte nicht kennt, ist grau.
export function statusColor(statuses, statusId) {
  if (!statuses?.[statusId]) return CLOSED_COLOR;
  return colorScale('status_id', { statuses }).colorOf({ status_id: statusId });
}

// Zerlegt Text in sichtbare Zeichen, damit das Kürzen kein Emoji zerschneidet.
function graphemes(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

// Kürzt text auf höchstens maxWidth und hängt dann „…“ an.
export function truncate(text, maxWidth, measure, style) {
  if (measure(text, style) <= maxWidth) return text;
  const parts = graphemes(text);
  let low = 0;
  let high = parts.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${parts.slice(0, middle).join('')}…`, style) <= maxWidth) low = middle;
    else high = middle - 1;
  }
  return `${parts.slice(0, low).join('').trimEnd()}…`;
}

// Was die Dichte der Karte zusätzlich zeigt – die Teile der zweiten Zeile,
// der Fortschritt in Prozent und die Warnungen am Ticket selbst:
//   kompakt:     nur die Warnmarke
//   standard:    Knoten mit Unterknoten nennen die Summen ihres Asts
//   ausführlich: dazu nennt jedes einzelne Ticket Zuständige, Fälligkeit, Schätzung und Fortschritt
// → { pieces: [{ text, flag, person? }], progress: Zahl|null, warnings: [Regel] }
function extrasOf(node, lookups) {
  const density = DENSITIES.includes(lookups.density) ? lookups.density : 'compact';
  const warnings = node.kind === 'issue' ? lookups.warningsOf?.(node.key) ?? [] : [];
  const none = { pieces: [], progress: null, warnings };
  if (density === 'compact') return none;
  const rollup = lookups.rollupOf?.(node.key) ?? null;
  if (!rollup) return none;
  const { locale } = lookups;
  if (!rollup.own) {
    const sums = shortParts(rollup, { locale });
    if (!sums.length) return none;
    const sumPieces = [{ text: 'Σ', flag: null }];
    sums.forEach((part, index) => {
      if (index) sumPieces.push({ text: '·', flag: null });
      sumPieces.push(part);
    });
    return { pieces: sumPieces, progress: rollup.done, warnings };
  }
  if (density !== 'detailed' || node.kind !== 'issue') return none;
  const { data } = node;
  const parts = [];
  const person = data.assigned_to_id == null ? null : lookups.users?.[data.assigned_to_id]?.name ?? `#${data.assigned_to_id}`;
  if (person) parts.push({ text: person, flag: null, person: true });
  if (data.due_date) parts.push({ text: formatDay(data.due_date, locale), flag: rollup.overdue ? 'overdue' : null });
  if (data.estimated_hours != null && data.estimated_hours !== '') parts.push({ text: formatHours(Number(data.estimated_hours), locale), flag: null });
  const done = data.closed === true ? 100 : Number(data.done_ratio) || 0;
  parts.push({ text: `${done} %`, flag: null });
  const pieces = [];
  parts.forEach((part, index) => {
    if (index) pieces.push({ text: '·', flag: null });
    pieces.push(part);
  });
  return { pieces, progress: done, warnings };
}

// Die Symbole eines Knotens, die es gibt (model/decor.js), in der Reihenfolge des Vergebens.
const iconsOf = (node, lookups) => (lookups.iconsOf?.(node.key) ?? []).filter((name) => ICON_SHAPES[name]);

// Setzt die Symbole ab x nebeneinander, senkrecht mittig um centerY: → { icons: [{ name, x, y }], right }
function placeIcons(names, x0, centerY) {
  let x = x0;
  const icons = names.map((name) => {
    x += ICON_GAP;
    const icon = { name, x, y: centerY - ICON_SIZE / 2 };
    x += ICON_SIZE;
    return icon;
  });
  return { icons, right: x };
}

// Setzt die zweite Zeile: → { lines, right: rechtes Ende }
function secondRow(pieces, x0, y, measure) {
  const style = { size: FONT_SIZES.sum };
  const lines = [];
  let x = x0;
  pieces.forEach((piece, index) => {
    if (index) x += PIECE_GAP;
    const text = piece.person ? truncate(piece.text, MAX_PERSON_WIDTH, measure, style) : piece.text;
    lines.push({ text, x, y, cls: piece.flag ? `wbs-sum wbs-flag wbs-flag-${piece.flag}` : 'wbs-sum' });
    x += measure(text, style);
  });
  return { lines, right: x };
}

// lookups: { statuses, scale?: Farbskala aus coloring.js (sonst nach Status),
//            labelOf?(node) → Text des Projekt-Etiketts oder null,
//            density?: 'compact'|'standard'|'detailed' (ohne Angabe kompakt), locale?, users?,
//            rollupOf?(key) → Summen des Asts (model/rollup.js), warningsOf?(key) → Regeln der Warnungen am Ticket,
//            iconsOf?(key) → Namen der Symbole des Knotens }
// → { kind: 'issue'|'project'|'root', w, h, title, lines: [{ text, x, y, cls }],
//     barColor, tint, edge: Farben von Streifen, Fläche und Rahmen (Projekte: null),
//     colorKey: Eintrag der Legende, zu dem das Ticket gehört (oder null),
//     label: null | { text, x, y, w, h } – das Projekt-Etikett,
//     progress: null | { x, y, w, value } – Fortschrittsbalken unter der zweiten Zeile (Zeilen mit cls wbs-sum),
//     badge: null | { count, rules, x, y, w } – Warnmarke,
//     icons: [{ name, x, y }] – Symbole (ICON_SIZE groß), hinter Betreff oder Name,
//     radius?: Eckenradius, wenn er nicht aus der Art folgt,
//     state: null|'new'|'changed'|'deleted', removed: boolean, held: boolean }
export function cardContent(node, lookups, measure) {
  const flags = { state: node.state ?? null, removed: node.removed === true, held: Boolean(node.held) };
  const extras = extrasOf(node, lookups);
  if (node.kind === 'project') return { ...projectCard(node, measure, extras, iconsOf(node, lookups)), ...flags };
  if (node.kind === 'group') return { ...groupCard(node, lookups, measure, extras), icons: [], ...flags };

  const { data } = node;
  const idText = data.id == null ? '+' : `#${data.id}`; // neue Tickets haben noch keine Nummer
  const idStyle = { size: FONT_SIZES.id };
  const subjectStyle = { size: FONT_SIZES.subject };
  const subject = truncate(data.subject || '', MAX_SUBJECT_WIDTH, measure, subjectStyle);
  const h = 28;
  const baseline = 18;
  let x = 12; // hinter dem Farbstreifen
  const lines = [{ text: idText, x, y: baseline, cls: 'wbs-id' }];
  x += measure(idText, idStyle) + 6;
  lines.push({ text: subject, x, y: baseline, cls: 'wbs-subject' });
  x += measure(subject, subjectStyle);
  if (node.extParent != null) {
    // ↗ liegt außerhalb der Karte; ⋯ gehört dazu, ist aber wegen der Ladegrenze nicht geladen
    const ext = `${node.extOmitted ? '⋯' : '↗'} #${node.extParent}`;
    x += 8;
    lines.push({ text: ext, x, y: baseline, cls: 'wbs-ext' });
    x += measure(ext, { size: FONT_SIZES.ext });
  }
  const marks = placeIcons(iconsOf(node, lookups), x, h / 2);
  x = marks.right;
  // Das Etikett nennt das Projekt eines Tickets, das unter einem fremden Knoten hängt.
  const labelName = lookups.labelOf?.(node) || null;
  let label = null;
  if (labelName) {
    const style = { size: FONT_SIZES.label, weight: '600' };
    const text = truncate(labelName, MAX_LABEL_WIDTH, measure, style);
    const labelWidth = Math.ceil(measure(text, style) + 2 * LABEL_PAD);
    x += 8;
    label = { text, x, y: (h - LABEL_HEIGHT) / 2, w: labelWidth, h: LABEL_HEIGHT };
    x += labelWidth;
  }
  let badge = null;
  if (extras.warnings.length) {
    const count = extras.warnings.length;
    const badgeWidth = BADGE_SIZE + (count > 1 ? 9 : 0);
    x += 6;
    badge = { count, rules: extras.warnings, x, y: (h - BADGE_SIZE) / 2, w: badgeWidth };
    x += badgeWidth;
  }
  let height = h;
  let progress = null;
  if (extras.pieces.length) {
    const row = secondRow(extras.pieces, 12, h + 5, measure);
    lines.push(...row.lines);
    x = Math.max(x, row.right);
    height = h + ROW_HEIGHT;
  }
  const scale = scaleOf(lookups);
  const color = scale.colorOf(data);
  const title = `${data.id == null ? '' : idText} ${data.subject || ''}`.trim();
  const width = data.subject || label ? Math.ceil(x + 10) : Math.max(MIN_ISSUE_WIDTH, Math.ceil(x + 10));
  if (extras.pieces.length && extras.progress != null) progress = { x: 12, y: height - 7, w: width - 22, value: extras.progress };
  return {
    kind: 'issue',
    w: width,
    h: height,
    progress,
    badge,
    icons: marks.icons,
    barColor: color,
    tint: tint(color),
    edge: tint(color, EDGE_SHARE),
    colorKey: scale.keyOf(data),
    label,
    title: labelName ? `${title} · ${labelName}` : title,
    ext: node.extParent == null ? null : { id: node.extParent, omitted: node.extOmitted ?? null },
    lines,
    subjectX: lines[1].x, // hier beginnt der Betreff; die Eingabe zum Umbenennen setzt dort an
    ...flags,
  };
}

function projectCard(node, measure, extras, iconNames = []) {
  const isRoot = node.parent === null;
  const style = { size: isRoot ? FONT_SIZES.root : FONT_SIZES.name, weight: '600' };
  const name = truncate(node.data.name || '', MAX_SUBJECT_WIDTH + 60, measure, style);
  const padding = isRoot ? 18 : 14;
  const h = isRoot ? 44 : 32;
  const base = {
    kind: isRoot ? 'root' : 'project', barColor: null, tint: null, edge: null, colorKey: null, label: null, badge: null,
    title: node.data.name || '',
  };
  const nameWidth = measure(name, style);
  if (!extras.pieces.length) {
    const plainMarks = placeIcons(iconNames, padding + nameWidth, h / 2);
    return {
      ...base, w: Math.ceil(plainMarks.right + padding), h, progress: null, icons: plainMarks.icons,
      lines: [{ text: name, x: padding, y: h / 2 + (isRoot ? 6 : 5), cls: 'wbs-name' }],
    };
  }
  // Mit Summenzeile: Der Name rückt nach oben, darunter stehen Summen und Fortschritt.
  const top = isRoot ? 24 : 19;
  const marks = placeIcons(iconNames, padding + nameWidth, top - 5);
  const row = secondRow(extras.pieces, padding, top + 17, measure);
  const w = Math.ceil(Math.max(marks.right, row.right) + padding);
  const height = h + ROW_HEIGHT;
  return {
    ...base, w, h: height, radius: 16, icons: marks.icons,
    progress: extras.progress == null ? null : { x: padding, y: height - 9, w: w - 2 * padding, value: extras.progress },
    lines: [{ text: name, x: padding, y: top, cls: 'wbs-name' }, ...row.lines],
  };
}

// Gruppenknoten einer Gruppen-Sicht (model/regroup.js): Name und Anzahl, darunter die Summen der Gruppe.
// Wird nach demselben Feld eingefärbt, trägt die Fläche die Farbe des Eintrags der Legende.
function groupCard(node, lookups, measure, extras) {
  const { data } = node;
  const style = { size: FONT_SIZES.name, weight: '600' };
  const countStyle = { size: FONT_SIZES.sum };
  const name = truncate(data.name || '', MAX_SUBJECT_WIDTH, measure, style);
  const count = String(data.count);
  const padding = 14;
  const h = 32;
  const countX = padding + measure(name, style) + 8;
  const headRight = countX + measure(count, countStyle);
  const scale = scaleOf(lookups);
  const color = scale.mode === data.field ? scale.colorOf({ [data.field]: data.value }) : null;
  const base = {
    kind: 'group', barColor: null, tint: color ? tint(color) : null, edge: color ? tint(color, EDGE_SHARE) : null,
    colorKey: null, label: null, badge: null, title: `${data.name} (${data.count})`,
  };
  const head = (y) => [{ text: name, x: padding, y, cls: 'wbs-name' }, { text: count, x: countX, y, cls: 'wbs-group-count' }];
  if (!extras.pieces.length) return { ...base, w: Math.ceil(headRight + padding), h, progress: null, lines: head(h / 2 + 5) };
  const top = 19;
  const row = secondRow(extras.pieces, padding, top + 17, measure);
  const w = Math.ceil(Math.max(headRight, row.right) + padding);
  const height = h + ROW_HEIGHT;
  return {
    ...base, w, h: height, radius: 16,
    progress: extras.progress == null ? null : { x: padding, y: height - 9, w: w - 2 * padding, value: extras.progress },
    lines: [...head(top), ...row.lines],
  };
}

// Die Skala der Zeichnung; ohne Angabe wird nach Status eingefärbt.
const fallbackScales = new WeakMap();
function scaleOf(lookups) {
  if (lookups.scale) return lookups.scale;
  const statuses = lookups.statuses ?? {};
  let scale = fallbackScales.get(statuses);
  if (!scale) {
    scale = colorScale('status_id', { statuses });
    fallbackScales.set(statuses, scale);
  }
  return scale;
}

// Was an einem Knoten den Inhalt seiner Karte bestimmt.
function signatureOf(node, lookups) {
  const { data } = node;
  const flags = `${node.state ?? ''}|${node.removed === true}|${Boolean(node.held)}|${node.kind === 'group' ? '' : iconsOf(node, lookups).join(',')}`;
  // Zweite Zeile, Fortschritt und Warnmarke: alles, was die Dichte dazugibt.
  const extras = JSON.stringify(extrasOf(node, lookups));
  if (node.kind === 'project') return `p|${node.parent === null}|${flags}|${extras}|${data.name}`;
  const scale = scaleOf(lookups);
  if (node.kind === 'group') {
    const color = scale.mode === data.field ? scale.colorOf({ [data.field]: data.value }) : '';
    return `g|${data.field}|${data.value}|${data.count}|${color}|${extras}|${data.name}`;
  }
  const look = `${scale.colorOf(data)}|${scale.keyOf(data) ?? ''}|${lookups.labelOf?.(node) ?? ''}`;
  return `i|${data.id}|${data.closed === true}|${node.extParent ?? ''}${node.extOmitted ?? ''}|${flags}|${look}|${extras}|${data.subject}`;
}

// Hält die Karteninhalte zwischen zwei Zeichnungen: Solange sich an einem
// Knoten nichts Sichtbares geändert hat, wird nichts neu gemessen.
//   begin(lookups)       vor jeder Zeichnung; was in der letzten nicht gebraucht wurde, fällt weg
//   get(node, lookups)   → Inhalt wie cardContent, dazu closed: boolean
export function createCardCache(measure) {
  let previous = new Map();
  let current = new Map();
  let statuses = null;
  return {
    begin(lookups) {
      // Ein neuer Datenstand kann andere Status und damit andere Farben bringen.
      previous = lookups.statuses === statuses ? current : new Map();
      statuses = lookups.statuses;
      current = new Map();
    },
    get(node, lookups) {
      let entry = current.get(node.key);
      if (!entry) {
        const signature = signatureOf(node, lookups);
        const old = previous.get(node.key);
        if (old && old.signature === signature) {
          entry = old;
        } else {
          const card = cardContent(node, lookups, measure);
          card.closed = node.kind === 'issue' && node.data.closed === true;
          entry = { signature, card };
        }
        current.set(node.key, entry);
      }
      return entry.card;
    },
  };
}
