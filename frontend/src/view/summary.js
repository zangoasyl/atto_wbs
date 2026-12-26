// Die Summen eines Asts (model/rollup.js) als Text – eine Quelle für Tooltip,
// Seitenleiste und die Summenzeile am Knoten.
import { formatHours } from '../model/rollup.js';
import { openBlockers, idleDays } from '../model/warnings.js';

// '2026-12-31' → '31.12.2026' bzw. 'Dec 31, 2026'; ohne Verschiebung durch Zeitzonen.
export function formatDay(day, locale) {
  if (day == null) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day));
  if (!match) return String(day);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  try {
    return date.toLocaleDateString(locale || undefined, { timeZone: 'UTC', dateStyle: 'medium' });
  } catch {
    return String(day);
  }
}

// → [{ label, value, flag: null|'overdue'|'overbooked' }]
export function summaryLines(rollup, { t, locale }) {
  const lines = [];
  const add = (key, value, flag = null) => lines.push({ label: t(`sum.${key}`), value, flag });
  if (rollup.estimated > 0) add('estimated', formatHours(rollup.estimated, locale));
  if (rollup.spent !== null) add('spent', formatHours(rollup.spent, locale), rollup.overbooked ? 'overbooked' : null);
  if (rollup.done !== null) add('done', `${rollup.done} %`);
  const from = formatDay(rollup.start, locale);
  const to = formatDay(rollup.due, locale);
  const late = rollup.late ? 'overdue' : null; // rot ist das gezeigte Ende, wenn es vorbei ist
  if (from && to) add('period', t('sum.range', { from, to }), late);
  else if (from) add('period', t('sum.from', { date: from }));
  else if (to) add('period', t('sum.until', { date: to }), late);
  // Ein einzelnes Ticket zählt sich nicht selbst.
  if (!rollup.own) add('tickets', t('sum.open_of', { open: rollup.open, total: rollup.total }));
  return lines;
}

// Die Summenzeile am Knoten in Teilen: [{ text: '10 / 24 h', flag }, { text: '40 %', flag }]
// (gebucht / geschätzt, Fortschritt). Leer, wenn es nichts zu nennen gibt.
export function shortParts(rollup, { locale }) {
  const parts = [];
  const bare = (hours) => formatHours(hours, locale).replace(/ h$/, '');
  const spent = rollup.spent !== null && (rollup.spent > 0 || rollup.estimated > 0) ? bare(rollup.spent) : null;
  const estimated = rollup.estimated > 0 ? bare(rollup.estimated) : null;
  const flag = rollup.overbooked ? 'overbooked' : null;
  if (spent !== null) parts.push({ text: `${spent} / ${estimated ?? '–'} h`, flag });
  else if (estimated !== null) parts.push({ text: `${estimated} h`, flag: null });
  if (rollup.done !== null) parts.push({ text: `${rollup.done} %`, flag: null });
  return parts;
}

// … und als ein Text: 'Σ 10 / 24 h · 40 %'.
export function shortSummary(rollup, options) {
  const parts = shortParts(rollup, options);
  return parts.length ? `Σ ${parts.map((part) => part.text).join(' · ')}` : '';
}

// Die Warnungen eines Tickets (Regeln aus model/warnings.js) im Klartext.
// ctx: { t, locale, today, tree }
export function warningLines(node, rules, { t, locale, today, tree, dayOf = null }) {
  return rules.map((rule) => {
    if (rule === 'overdue') return t('warn.overdue', { date: formatDay(node.data.due_date, locale) });
    if (rule === 'blocked') return t('warn.blocked', { ids: openBlockers(node, tree).map((id) => `#${id}`).join(', ') });
    if (rule === 'stale') return t('warn.stale', { days: idleDays(node, today, dayOf) ?? '?' });
    return t(`warn.${rule}`);
  });
}

// Was der Tooltip über einem Knoten zeigt.
// → { title, caption: Überschrift der Zeilen oder null, lines: [{ label, value, flag }], warnings: [Text] }
// Der Satz zur Marke ↗ #ID bzw. ⋯ #ID. omitted: null | 'closed' | 'cut'
export const extParentText = (id, omitted, t) => t(omitted ? `ext_parent.omitted_${omitted}` : 'ext_parent.outside', { id });

export function tipModel(node, { rollup, warnings = [], t, locale, today, tree, dayOf = null }) {
  const { data } = node;
  const title = node.kind === 'issue' ? `${data.id == null ? '' : `#${data.id}`} ${data.subject || ''}`.trim() : data.name || '';
  const lines = rollup ? summaryLines(rollup, { t, locale }) : [];
  // Eine Gruppe (Gruppen-Sicht) nennt die Summen ihrer Tickets; Warnungen hat nur ein Ticket.
  if (node.kind === 'group') return { title, note: null, caption: lines.length ? t('sum.group_title') : null, lines, warnings: [] };
  return {
    title,
    // Wo das Oberticket ist, wenn es nicht in der Karte steht.
    note: node.extParent == null ? null : extParentText(node.extParent, node.extOmitted, t),
    caption: rollup && !rollup.own && lines.length ? t('sum.title') : null,
    lines,
    warnings: warningLines(node, warnings, { t, locale, today, tree, dayOf }),
  };
}
