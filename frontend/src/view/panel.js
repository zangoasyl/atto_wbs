// Was die Seitenleiste für die Auswahl zeigt, als Daten: Felder mit Wert,
// Art, Auswahl und Sperre, Beschreibung, Verlauf. Die Oberfläche
// (ui/sidebar.js) zeichnet nur, was hier steht.
import { fieldKind, isRequired, isCustomField, customId, sameValue } from '../model/fields.js';
import { lookupName } from '../model/describe.js';
import { summaryLines, warningLines } from './summary.js';

// Kernfelder der Seitenleiste, in ihrer Reihenfolge; die Beschreibung steht für sich.
export const PANEL_FIELDS = ['subject', 'tracker_id', 'status_id', 'priority_id', 'assigned_to_id', 'fixed_version_id',
  'start_date', 'due_date', 'estimated_hours', 'done_ratio'];
// Bei einer Mehrfachauswahl nur, was sich für mehrere Tickets gemeinsam wählen lässt.
export const PANEL_FIELDS_MANY = ['status_id', 'priority_id', 'assigned_to_id', 'tracker_id', 'fixed_version_id', 'done_ratio'];
export const DONE_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
export const MAX_MANY = 100; // mehr Tickets fragt die Karte nicht auf einmal ab

const sameKeys = (a, b) => a.length === b.length && a.every((key, index) => key === b[index]);

// controller: die Steuerung der Karte. t: Übersetzer.
// failure: { keys, kind } – für diese Auswahl ist das Laden zuletzt gescheitert
// (kind 'auth': nicht mehr angemeldet; das Modell nennt es als reason 'auth', sonst 'network').
// → { kind: 'none' }
//   { kind: 'project', key, name, identifier, count, summary, warnings }
//   { kind: 'issue', key, id, isNew, removed, subject, state, need, fields, description, journals, journalsMore, canComment,
//     summary, warnings }
//   { kind: 'many', keys, count, gone, state, need, fields }   keys: die Tickets, für die die Felder gelten;
//       count: so viele sind gewählt; gone: so viele davon gibt es in Redmine nicht mehr
// summary: Summen des Asts als [{ label, value, flag }] – null für ein einzelnes Ticket und wo es nichts zu summieren gibt.
// warnings: Warnhinweise des Tickets im Klartext.
// state: 'loading' | 'ready' | 'failed' | 'gone' | 'too_many'
// need:  { keys, history } – was noch zu laden ist, sonst null
export function panelModel(controller, { t, failure = null, maxMany = MAX_MANY, locale = undefined } = {}) {
  const { tree, selection } = controller;
  const node = selection ? tree.nodes.get(selection) : null;
  if (!node) return { kind: 'none' };
  const keys = controller.selected;
  if (keys.length > 1) return manyModel(controller, keys, { t, failure, maxMany });
  if (node.kind === 'project') {
    let count = 0;
    for (const item of tree.nodes.values()) {
      if (item.kind === 'issue' && !item.removed && item.data.project_id === node.data.id) count += 1;
    }
    return { kind: 'project', key: node.key, name: node.data.name, identifier: node.data.identifier, count, ...overviewOf(controller, node, { t, locale }) };
  }
  return { ...issueModel(controller, node, { t, failure }), ...overviewOf(controller, node, { t, locale }) };
}

// Summen des Asts und Warnungen des Knotens, wie die Karte sie gerade rechnet.
function overviewOf(controller, node, { t, locale }) {
  const rollup = controller.rollupOf(node.key);
  const summary = rollup && !rollup.own && rollup.total > 0 ? summaryLines(rollup, { t, locale }) : null;
  const rules = controller.warnings().byNode.get(node.key) ?? [];
  const warnings = warningLines(node, rules, { t, locale, today: controller.payload.today ?? null, tree: controller.tree, dayOf: controller.dayOf });
  return { summary, warnings };
}

function issueModel(controller, node, { t, failure }) {
  const { key } = node;
  const isNew = node.id == null;
  const model = {
    kind: 'issue', key, id: node.id ?? null, isNew, removed: Boolean(node.removed), subject: node.data.subject ?? '',
    state: 'loading', need: null, fields: [], description: null, journals: null, journalsMore: 0, canComment: false,
  };
  const status = controller.detailState(key);
  if (status === 'gone') return { ...model, state: 'gone' };
  if (status !== 'ready') {
    if (failure && sameKeys(failure.keys, [key])) return { ...model, state: 'failed', reason: reasonOf(failure) };
    return { ...model, need: { keys: [key], history: !isNew } };
  }
  const detail = controller.detailOf(key);
  const names = [
    ...PANEL_FIELDS.filter((name) => !detail.hidden?.includes(name)),
    ...(detail.custom_fields ?? []).map((field) => `cf_${field.id}`),
  ];
  const changed = !isNew && node.changed.includes('description');
  const verdict = controller.can.setField([key], 'description');
  return {
    ...model,
    state: 'ready',
    // Die Felder stehen schon da; der Verlauf kommt nach, wenn er noch fehlt.
    need: isNew || controller.hasHistory(key) ? null : { keys: [key], history: true },
    fields: names.map((name) => fieldModel(controller, [key], name, t)),
    description: {
      raw: controller.valueOf(key, 'description') ?? '',
      // Gerendert hat Redmine nur den gespeicherten Text.
      html: changed || isNew ? null : detail.description_html ?? '',
      changed,
      disabled: verdict.ok ? null : t(verdict.reason),
    },
    journals: isNew ? null : detail.journals ?? null,
    journalsMore: detail.journals_more ?? 0,
    canComment: !isNew && Boolean(detail.can_comment),
  };
}

const reasonOf = (failure) => (failure.kind === 'auth' ? 'auth' : 'network');

function manyModel(controller, keys, { t, failure, maxMany }) {
  const model = { kind: 'many', keys, count: keys.length, state: 'loading', need: null, fields: [] };
  if (keys.length > maxMany) return { ...model, state: 'too_many' };
  if (keys.some((key) => controller.detailState(key) === 'missing')) {
    if (failure && sameKeys(failure.keys, keys)) return { ...model, state: 'failed', reason: reasonOf(failure) };
    return { ...model, need: { keys, history: false } };
  }
  // Ein Ticket, das es in Redmine nicht mehr gibt (oder das die Person nicht mehr sieht), sperrt die
  // übrigen nicht: Die Felder gelten für den Rest (keys), und die Leiste sagt, wie viele fehlen (gone).
  const usable = keys.filter((key) => controller.detailState(key) !== 'gone');
  if (!usable.length) return { ...model, state: 'gone' };
  const hidden = (name) => usable.some((key) => controller.detailOf(key)?.hidden?.includes(name));
  return {
    ...model,
    keys: usable,
    gone: keys.length - usable.length,
    state: 'ready',
    fields: PANEL_FIELDS_MANY.filter((name) => !hidden(name)).map((name) => fieldModel(controller, usable, name, t)),
  };
}

// Die Gründe gesperrter Felder, je Grund einmal und in der Reihenfolge der Felder:
// [{ reason, labels, names }] – labels: die Namen der betroffenen Felder; null, wenn der Grund für alle gilt.
export function lockNotes(fields) {
  const all = fields ?? [];
  const byReason = new Map();
  for (const field of all) {
    if (!field.disabled) continue;
    if (!byReason.has(field.disabled)) byReason.set(field.disabled, []);
    byReason.get(field.disabled).push(field);
  }
  return [...byReason].map(([reason, locked]) => ({
    reason,
    labels: locked.length === all.length ? null : locked.map((field) => field.label),
    names: locked.map((field) => field.name),
  }));
}

const customOf = (detail, name) => detail?.custom_fields?.find((item) => item.id === customId(name)) ?? null;

// Ein Feld für alle diese Tickets:
// { name, label, kind, value, required, disabled, changed, choices?, text? }
//   kind: 'text' | 'longtext' | 'date' | 'hours' | 'int' | 'float' | 'choice' | 'choices' | 'readonly'
//   value: der gemeinsame Wert; undefined, wenn die Tickets verschiedene haben
//   disabled: null oder der Grund als Text
function fieldModel(controller, keys, name, t) {
  const details = keys.map((key) => controller.detailOf(key));
  const custom = isCustomField(name) ? customOf(details[0], name) : null;
  let kind = name === 'done_ratio' ? 'choice' : fieldKind(name, details[0]);
  const verdict = controller.can.setField(keys, name);
  const values = keys.map((key) => controller.valueOf(key, name));
  const same = values.every((value) => sameValue(value, values[0]));
  const required = details.some((detail) => isRequired(detail, name));
  const model = {
    name,
    label: custom ? custom.name : t(`fields.${name}`),
    kind,
    value: same ? values[0] ?? null : undefined,
    required,
    disabled: verdict.ok ? null : t(verdict.reason),
    changed: keys.some((key) => controller.tree.nodes.get(key)?.changed?.includes(name)),
  };
  if (kind === 'readonly') return { ...model, text: custom?.text ?? '' };

  const none = { value: null, label: t('legend_none') };
  const withNone = (offered) => (required ? offered : [none, ...offered]);
  if (name === 'done_ratio') {
    const steps = [...new Set([...DONE_STEPS, ...values.filter((value) => typeof value === 'number')])].sort((a, b) => a - b);
    return { ...model, choices: steps.map((value) => ({ value, label: `${value} %` })) };
  }
  if (kind === 'bool') {
    kind = 'choice';
    return { ...model, kind, choices: withNone([{ value: '1', label: t('value_yes') }, { value: '0', label: t('value_no') }]) };
  }
  if (kind === 'choices') return { ...model, choices: custom?.choices?.map(({ value, label: text }) => ({ value, label: text })) ?? [] };
  if (kind !== 'choice') return model;
  if (custom) return { ...model, choices: withNone(custom.choices?.map(({ value, label: text }) => ({ value, label: text })) ?? []) };

  // Kernfeld mit Auswahl: was für alle erlaubt ist. Ist es gesperrt, steht nur der jetzige Wert da.
  const label = (value) => lookupName(controller.payload, name, value);
  const allowed = verdict.ok ? controller.choicesFor(keys, name) : null;
  let list = allowed?.ok ? allowed.values : [];
  for (const value of values) if (value != null && !list.some((item) => sameValue(item, value))) list = [...list, value];
  const choices = list.map((value) => ({ value, label: label(value) }));
  return { ...model, choices: verdict.ok || values.some((value) => value == null) ? withNone(choices) : choices };
}
