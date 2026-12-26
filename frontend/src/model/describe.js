// Ungespeicherte Änderungen und Speicherergebnisse in Klartext.
// Reine Funktionen; die Texte kommen über t aus den Sprachdateien.
//   ctx: { tree, payload, t, formatTime(iso),
//          choiceLabel?(key, feld, wert) → Beschriftung eines Auswahlwertes aus der Auskunft je Ticket,
//          key? → für describeHeld: das Ticket, um dessen Ergebnis es geht }

import { isCustomField, customId } from './fields.js';
import { disputeOf } from './overlay.js';

const MAX_TEXT = 48; // längere Betreffs werden in der Liste gekürzt

const clip = (text) => {
  const value = String(text ?? '');
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1).trimEnd()}…` : value;
};

const quoted = (ctx, text) => ctx.t('quoted', { text: clip(text) });
const projectName = (ctx, id) => quoted(ctx, ctx.payload.projects.find((project) => project.id === Number(id))?.name ?? `#${id}`);

// „#12 „Betreff““ für bestehende, „„Betreff“ (neu)“ für neue Tickets, der Name für Projekte.
function refOf(ctx, key) {
  const node = ctx.tree.nodes.get(key);
  if (!node) return key[0] === 'i' ? `#${key.slice(1)}` : key;
  if (node.kind === 'project') return quoted(ctx, node.data.name);
  if (node.id == null) return ctx.t('new_mark', { text: quoted(ctx, node.data.subject) });
  return `#${node.id} ${quoted(ctx, node.data.subject)}`;
}

// Bestehendes Ticket mit dem Betreff, den Redmine gerade führt. subject: der Betreff aus der Auskunft für ein
// Ticket, das der geladene Stand nicht kennt; fehlt auch er, steht nur die Nummer da.
function baseRef(ctx, key, subject) {
  const id = Number(key.slice(1));
  const known = ctx.payload.issues.find((item) => item.id === id)?.subject ?? subject;
  return known == null ? `#${id}` : `#${id} ${quoted(ctx, known)}`;
}

const LOOKUPS = { status_id: 'statuses', priority_id: 'priorities', tracker_id: 'trackers', assigned_to_id: 'users', fixed_version_id: 'versions' };

// Name eines Feldes: Kernfelder aus den Sprachdateien, benutzerdefinierte wie
// in Redmine (hint: der Name aus einer Meldung des Servers).
function fieldLabel(ctx, field, hint) {
  if (!isCustomField(field)) return ctx.t(`fields.${field}`);
  return ctx.payload.custom_fields?.[customId(field)]?.name ?? hint ?? `#${customId(field)}`;
}

// Ein Wert eines benutzerdefinierten Feldes, wie Redmine ihn zeigt.
function customText(ctx, field, value, key) {
  const label = ctx.choiceLabel?.(key, field, value);
  if (label) return label;
  const format = ctx.payload.custom_fields?.[customId(field)]?.format;
  if (format === 'user') return ctx.payload.users?.[value]?.name ?? `#${value}`;
  if (format === 'version') return ctx.payload.versions?.[value]?.name ?? `#${value}`;
  if (format === 'bool') return ctx.t(value === '1' ? 'value_yes' : 'value_no');
  if (['list', 'enumeration', 'int', 'float', 'date'].includes(format)) return String(value);
  return quoted(ctx, String(value).replace(/\s+/g, ' '));
}

function valueText(ctx, field, value, key) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return ctx.t('value_empty');
  if (isCustomField(field)) {
    return Array.isArray(value) ? value.map((item) => customText(ctx, field, item, key)).join(', ') : customText(ctx, field, value, key);
  }
  if (field === 'description') return quoted(ctx, String(value).replace(/\s+/g, ' '));
  if (field === 'subject') return quoted(ctx, value);
  if (field === 'project_id') return projectName(ctx, value);
  if (field === 'parent_id') return typeof value === 'number' ? baseRef(ctx, `i${value}`) : refOf(ctx, String(value));
  if (LOOKUPS[field]) return ctx.payload[LOOKUPS[field]]?.[value]?.name ?? `#${value}`;
  return String(value);
}

// Name eines Wertes der Kernfelder mit Nachschlageliste (Status, Tracker,
// Priorität, Zuständige, Version), wie er in Menüs und Listen steht.
export function lookupName(payload, field, value) {
  return LOOKUPS[field] ? payload[LOOKUPS[field]]?.[value]?.name ?? `#${value}` : String(value);
}

const counted = (ctx, key, count, vars) => ctx.t(count === 0 ? key : count === 1 ? `${key}_one` : `${key}_many`, { ...vars, count });

// Ein Eintrag aus pendingChanges → Zeilen wie „#35 „Betrieb“ jetzt unter #12 „Konzept““.
export function describeChange(change, ctx) {
  const { t } = ctx;
  if (change.kind === 'layout') {
    // count zählt Knoten (Platz, Astfarbe, Symbole) und Rahmen zusammen.
    const frames = change.frames ?? 0;
    const nodes = change.count - frames;
    const lines = [];
    if (nodes > 0) lines.push(t(nodes === 1 ? 'change_layout_one' : 'change_layout_many', { count: nodes }));
    if (frames > 0) lines.push(t(frames === 1 ? 'change_frames_one' : 'change_frames_many', { count: frames }));
    return lines;
  }
  if (change.kind === 'create') {
    const node = ctx.tree.nodes.get(change.key);
    const subject = quoted(ctx, node?.data.subject);
    const parent = ctx.tree.nodes.get(node?.parent);
    return [parent?.kind === 'project'
      ? t('change_new_project', { subject, project: refOf(ctx, parent.key) })
      : t('change_new_under', { subject, target: refOf(ctx, node?.parent) })];
  }
  if (change.kind === 'delete') return [counted(ctx, 'change_delete', change.below, { ref: baseRef(ctx, change.key) })];

  const ref = baseRef(ctx, change.key);
  return change.fields.map(({ field, from, to }) => {
    if (field === 'parent') {
      // 'x<Nummer>': Das bisherige Oberticket liegt außerhalb der Karte.
      if (from?.[0] === 'x' && to[0] === 'p') return t('change_detach', { ref, parent: `#${from.slice(1)}`, project: refOf(ctx, to) });
      return to[0] === 'p'
        ? t('change_top', { ref, project: refOf(ctx, to) })
        : t('change_parent', { ref, target: refOf(ctx, to) });
    }
    if (field === 'project_id') return counted(ctx, 'change_project', change.carried, { ref, project: projectName(ctx, to) });
    return t('change_field', {
      ref: field === 'subject' ? `#${change.key.slice(1)}` : ref, // der alte Betreff steht schon in der Zeile
      field: fieldLabel(ctx, field),
      from: valueText(ctx, field, from, change.key),
      to: valueText(ctx, field, to, change.key),
    });
  });
}

// Warum ein Löschen strittig ist: jedes Ticket, um das es geht (disputeOf), in genau einer der Zeilen; davor (errors), weshalb
// der Server es außerdem abgelehnt hat. → [Zeile]
function reasonLines(held, ctx) {
  const dispute = disputeOf(ctx.key, held);
  const loaded = new Set(ctx.payload.issues.map((issue) => `i${issue.id}`));
  const line = (name, wanted) => {
    const found = dispute.filter(wanted);
    return found.length ? [ctx.t(name, { refs: found.map(({ key, subject }) => baseRef(ctx, key, subject)).join(', ') })] : [];
  };
  const lines = [
    ...(held.errors ?? []),
    ...line('held_changed', ({ key, as }) => as === 'changed' && key === ctx.key),
    ...line('held_descendant_changed', ({ key, as }) => as === 'changed' && key !== ctx.key),
    ...line('held_more', ({ key, as }) => as === 'added' && loaded.has(key)),
    ...line('held_unloaded', ({ key, as }) => as === 'added' && !loaded.has(key)),
    ...line('held_gone', ({ as }) => as === 'away'),
  ];
  return lines.length ? lines : [ctx.t('held_descendants')];
}

// Das Ergebnis des letzten Speicherns für ein Ticket → { kind, title, lines } oder null.
export function describeHeld(held, ctx) {
  if (!held) return null;
  const { t } = ctx;
  if (held.status === 'conflict') {
    const lines = held.fields
      ? Object.entries(held.fields).map(([field, detail]) => t(detail.by && detail.at ? 'held_conflict_field_by' : 'held_conflict_field', {
        field: fieldLabel(ctx, field, detail.label),
        mine: valueText(ctx, field, detail.mine, ctx.key),
        theirs: valueText(ctx, field, detail.theirs, ctx.key),
        by: detail.by,
        at: detail.at ? ctx.formatTime(detail.at) : '',
      }))
      : reasonLines(held, ctx);
    return { kind: 'conflict', title: t('held_conflict'), lines };
  }
  if (held.status === 'rejected') return { kind: 'rejected', title: t('held_rejected'), lines: [...(held.errors ?? [])] };
  // child_stays: die Unteraufgaben, die erst wegziehen müssen, bevor das Ticket gelöscht wird.
  const refs = (held.ids ?? []).map((id) => baseRef(ctx, `i${id}`)).join(', ');
  return { kind: 'skipped', title: t('held_skipped'), lines: [t(`held_${held.reason ?? 'parent_failed'}`, { refs })] };
}

const MAX_LISTED = 3; // mehr Tickets nennt ein Hinweis nicht einzeln

function listed(ctx, keys, ref) {
  const refs = keys.slice(0, MAX_LISTED).map(ref).join(', ');
  return keys.length > MAX_LISTED ? ctx.t('list_more', { list: refs, count: keys.length - MAX_LISTED }) : refs;
}

// Was ein neuer Stand meinen Änderungen genommen hat (siehe goneTargets) und was das Nachsehen nach offenem
// Ausgang sonst zu sagen hat (siehe onLost im Controller) → [Zeile].
// ctx.tree ist der Baum VOR dem neuen Stand: Nur er kennt die neuen Tickets noch unter ihrem Schlüssel.
export function describeLost(lost, ctx) {
  const line = (name, keys, nameOf) => {
    if (!keys.length) return [];
    return [keys.length === 1
      ? ctx.t(`lost_${name}_one`, { ref: nameOf(keys[0]) })
      : ctx.t(`lost_${name}_many`, { count: keys.length, refs: listed(ctx, keys, nameOf) })];
  };
  // Dass das Ticket neu ist, sagt schon der Satz.
  const subject = (key) => quoted(ctx, ctx.tree.nodes.get(key)?.data.subject ?? '');
  const ref = (key) => refOf(ctx, key);
  // Ein angekommener Umzug, der sich nicht zurückstellen lässt: mit dem früheren Oberticket außerhalb der Karte.
  const stuck = ({ key, parent }) => ctx.t('lost_stuck_ref', { ref: ref(key), parent: `#${parent}` });
  // Ein wieder entferntes neues Ticket, das doch angelegt wurde: Der Baum davor kennt es nicht, Nummer und Betreff kommen mit.
  const appeared = ({ key, subject: title }) => `#${key.slice(1)} ${quoted(ctx, title)}`;
  // Ein Ticket, das der neue Stand nicht mehr führt.
  const away = (key) => baseRef(ctx, key, lost.subjects?.[key]);
  const textOf = (errors) => errors.map((text) => String(text).trim().replace(/[.!]+$/, '')).filter(Boolean).join('; ');
  const turnedReason = (errors) => {
    if (!errors) return ctx.t('lost_turned_conflict');
    return textOf(errors) ? ctx.t('lost_turned_refused', { reason: textOf(errors) }) : ctx.t('lost_turned_refused_plain');
  };
  // Umzüge, die der Server mit einem Grund abgelehnt hat (lost.reasons), nennen ihn – statt zu behaupten, das Ziel fehle.
  const reasonOf = (key) => textOf(lost.reasons?.[key] ?? []);
  const refused = lost.moves.filter((key) => reasonOf(key));
  const refusedLines = () => {
    if (refused.length === 1) return [ctx.t('lost_refused_one', { ref: ref(refused[0]), reason: reasonOf(refused[0]) })];
    return line('refused', refused, (key) => ctx.t('lost_refused_ref', { ref: ref(key), reason: reasonOf(key) }));
  };
  return [
    ...line('move', lost.moves.filter((key) => !reasonOf(key)), ref), ...refusedLines(),
    ...line('created', lost.created, subject), ...line('deleted', lost.deleted ?? [], ref),
    ...line('stuck', lost.stuck ?? [], stuck), ...line('appeared', lost.appeared ?? [], appeared),
    // Änderungen an Tickets, die der neue Stand nicht mehr führt: mit dem Betreff, den Redmine führte – kennt ihn der
    // geladene Stand nicht (ein Entwurf nach dem Neuladen), mit dem aus der Auskunft (lost.subjects), soweit sie gefragt wurde.
    ...line('dropped', lost.dropped ?? [], away),
    // Kein Verlust: Die Änderung ist gespeichert und hat das Ticket erledigt – über der Ladegrenze zeigt die Karte es dann nicht mehr.
    ...line('hidden', lost.hidden ?? [], away),
    // Ebenso, aber das Ticket fehlt aus einem anderen Grund (jemand hat es erledigt, verschoben oder gelöscht).
    ...line('outside', lost.outside ?? [], away),
    // Gespeichert bis auf einige Felder, abgelehnt oder strittig: Mit dem Ticket fehlt auch sein Eintrag in der Änderungsliste.
    ...line('partly', lost.partly ?? [], ({ key, fields }) => ctx.t('lost_partly_ref', {
      ref: away(key), fields: fields.map((field) => fieldLabel(ctx, field === 'parent' ? 'parent_id' : field)).join(', '),
    })),
    ...line('turned', lost.turned ?? [], ({ key, errors }) => ctx.t('lost_turned_ref', { ref: away(key), reason: turnedReason(errors) })),
    // Zurückgenommen, aber gespeichert – und außerhalb der Karte, wo sie es nicht zurückstellen kann.
    ...line('stays', lost.stays ?? [], away),
    // Es ließ sich nicht klären, ob die Änderungen angekommen sind.
    ...line('lapsed', lost.lapsed ?? [], away),
    // Zurückgenommene Änderungen, von denen offen bleibt, ob sie ankamen: Der neue Stand führt das Ticket nicht mehr
    // (vanished), oder die Auskunft zu seinen Detail-Feldern blieb aus (unknown).
    ...line('vanished', lost.vanished ?? [], away),
    ...line('unknown', lost.unknown ?? [], (key) => baseRef(ctx, key)),
  ];
}

// Was aus den Tickets wurde, in Sätzen: [Text] – auch dann, wenn danach die Anordnung scheiterte. summary wie von
// controller.save(). reasons: Die Änderungsliste nennt zu Nichtgespeichertem den Grund.
export function describeTickets(summary, { reasons, t }) {
  const parts = [];
  if (summary.failed) parts.push(t(reasons ? 'saved_partly' : 'saved_partly_plain', { saved: summary.saved, failed: summary.failed }));
  else if (summary.saved) parts.push(t(summary.saved === 1 ? 'saved_one' : 'saved_many', { count: summary.saved }));
  if (summary.gone) parts.push(t(summary.gone === 1 ? 'saved_gone_one' : 'saved_gone_many', { count: summary.gone }));
  return parts;
}
// … und aus allem zusammen.
export const describeSaved = (summary, { reasons, t }) => [...describeTickets(summary, { reasons, t }), ...describeLayoutOutcome(summary, t)];
// Ging alles gut? Nur dann verschwindet die Meldung von selbst. (layoutRejected: Knoten und Rahmen, die der Server nicht annahm.)
export const allWell = (summary) => !summary.failed && !summary.gone && !summary.layoutRejected && summary.layout !== 'rejected';

// Was aus der Anordnung wurde, in Sätzen: [Text]. summary wie von controller.save().
// Knoten und Rahmen bekommen je ihren Satz; „gibt es nicht mehr“ und „unbrauchbar“ sind verschiedene Gründe.
//   layoutRejected / layoutInvalid  alle abgelehnten Einträge / davon unbrauchbare
//   framesRejected / framesInvalid / framesFull  davon Rahmen / davon unbrauchbare / davon zu volle
export function describeLayoutOutcome(summary, t) {
  // layoutDenied: Der Server kam nicht dazu, es zu sagen (die Antwort ging verloren) – nachgesehen zeigt: Das Recht fehlt.
  if (summary.layout === 'rejected') return [t('save_layout_rejected', { message: summary.layoutDenied ? t('layout_not_saved') : summary.layoutError ?? '' })];
  if (summary.layout !== 'saved') return [];
  const frames = summary.framesRejected ?? 0;
  const framesInvalid = summary.framesInvalid ?? 0;
  const framesFull = summary.framesFull ?? 0;
  const nodesInvalid = (summary.layoutInvalid ?? 0) - framesInvalid;
  const counts = [
    ['saved_layout_partly', (summary.layoutRejected ?? 0) - frames - nodesInvalid],
    ['saved_layout_invalid', nodesInvalid],
    ['saved_frames_partly', frames - framesInvalid - framesFull],
    ['saved_frames_invalid', framesInvalid],
    ['saved_frames_full', framesFull],
  ].filter(([, count]) => count > 0);
  if (!counts.length) return [t('saved_layout')];
  return counts.map(([name, count]) => t(count === 1 ? `${name}_one` : `${name}_many`, { count }));
}
