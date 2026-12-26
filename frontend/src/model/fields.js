// Die Felder eines Tickets, die sich in der Karte setzen lassen: ihre Art,
// ob sie für ein Ticket gerade änderbar sind und welche Werte erlaubt sind.
// Die Auskunft je Ticket (detail) kommt vom Server (siehe state/details.js);
// sie stammt aus Redmines eigenen Regeln und wird hier nur ausgewertet.

const OK = { ok: true };
const no = (reason) => ({ ok: false, reason });

// Kernfelder in der Reihenfolge der Seitenleiste.
//   kind: 'text' | 'longtext' | 'choice' | 'date' | 'hours' | 'percent'
//   lookup: Liste in den Kartendaten, aus der die Namen der Werte kommen
//   optional: darf leer sein
export const FIELDS = [
  { name: 'subject', kind: 'text' },
  { name: 'tracker_id', kind: 'choice', lookup: 'trackers' },
  { name: 'status_id', kind: 'choice', lookup: 'statuses' },
  { name: 'priority_id', kind: 'choice', lookup: 'priorities' },
  { name: 'assigned_to_id', kind: 'choice', lookup: 'users', optional: true },
  { name: 'fixed_version_id', kind: 'choice', lookup: 'versions', optional: true },
  { name: 'start_date', kind: 'date', optional: true },
  { name: 'due_date', kind: 'date', optional: true },
  { name: 'estimated_hours', kind: 'hours', optional: true },
  { name: 'done_ratio', kind: 'percent' },
  { name: 'description', kind: 'longtext', optional: true },
];
const CORE = new Map(FIELDS.map((field) => [field.name, field]));

const CUSTOM = /^cf_\d+$/;
export const isCustomField = (field) => CUSTOM.test(field);
export const customId = (field) => Number(field.slice(3));

// Detail-Felder stehen nicht in den Kartendaten; ihren geladenen Wert kennt
// nur die Auskunft je Ticket.
export const isDetailField = (field) => field === 'description' || isCustomField(field);

export const coreField = (field) => CORE.get(field) ?? null;

const customOf = (detail, field) => detail?.custom_fields?.find((item) => item.id === customId(field)) ?? null;

const CUSTOM_KINDS = { string: 'text', text: 'longtext', int: 'int', float: 'float', date: 'date', bool: 'bool' };
const CHOICE_FORMATS = ['list', 'enumeration', 'user', 'version'];

// Wie das Feld eingegeben wird. Benutzerdefinierte Felder brauchen dafür die Auskunft.
export function fieldKind(field, detail = null) {
  if (CORE.has(field)) return CORE.get(field).kind;
  const custom = customOf(detail, field);
  if (!custom) return 'readonly';
  if (CHOICE_FORMATS.includes(custom.format)) return custom.multiple ? 'choices' : 'choice';
  return CUSTOM_KINDS[custom.format] ?? 'readonly';
}

// Lässt sich das Feld an diesem Ticket ändern? Sonst mit Grund.
export function fieldState(detail, field) {
  if (!detail) return no('rules.details_pending');
  if (!detail.editable) return no('rules.no_edit');
  if (isCustomField(field)) {
    const custom = customOf(detail, field);
    if (!custom) return no('rules.field_missing');
    return custom.editable && !detail.readonly?.includes(field) ? OK : no('rules.field_readonly');
  }
  if (detail.hidden?.includes(field)) return no('rules.field_hidden');
  if (detail.derived?.includes(field)) return no('rules.field_derived');
  if (detail.readonly?.includes(field)) return no('rules.field_readonly');
  return OK;
}

// Der Wert, wie er ins Ticket geht: Der Betreff verliert Leerzeichen am Rand – wie beim Umbenennen
// in der Karte –, alles andere bleibt, wie es eingegeben wurde.
export function cleanValue(field, value) {
  return field === 'subject' && typeof value === 'string' ? value.trim() : value;
}

// Muss das Feld einen Wert haben?
export function isRequired(detail, field) {
  if (CORE.has(field) && !CORE.get(field).optional) return true;
  return Boolean(detail?.required?.includes(field));
}

// Die erlaubten Werte eines Auswahlfeldes, sonst null.
export function choicesOf(detail, field) {
  if (isCustomField(field)) return customOf(detail, field)?.choices?.map((choice) => choice.value) ?? null;
  return CORE.get(field)?.kind === 'choice' ? detail?.choices?.[field] ?? [] : null;
}

// Was für alle Tickets erlaubt ist, in der Reihenfolge des ersten. null, wenn
// das Feld keine Auswahl ist.
export function commonChoices(details, field) {
  if (!details.length) return null;
  const [first, ...rest] = details.map((detail) => choicesOf(detail, field));
  if (!first || rest.some((list) => !list)) return null;
  return first.filter((value) => rest.every((list) => list.includes(value)));
}

// Beschriftung eines Auswahlwertes eines benutzerdefinierten Feldes, sonst null.
export function choiceLabel(detail, field, value) {
  return customOf(detail, field)?.choices?.find((choice) => choice.value === value)?.label ?? null;
}

// Der geladene Wert eines Detail-Feldes; leer ist null.
export function detailValue(detail, field) {
  const value = field === 'description' ? detail?.description : customOf(detail, field)?.value;
  return value == null || value === '' ? null : value;
}

const blank = (value) => (value === '' || value === undefined || (Array.isArray(value) && !value.length) ? null : value);

// Gleicher Wert? Leer ist leer; Listen zählen ohne Reihenfolge.
export function sameValue(a, b) {
  const left = blank(a);
  const right = blank(b);
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    const sorted = [...right].sort();
    return [...left].sort().every((value, position) => value === sorted[position]);
  }
  return left === right;
}

const isDate = (text) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

// Liest eine getippte Eingabe für ein Feld dieser Art.
// → { ok: true, value } oder { ok: false, reason }
export function parseInput(kind, raw) {
  const text = String(raw ?? '');
  const trimmed = text.trim();
  switch (kind) {
    case 'text':
      return { ok: true, value: text === '' ? null : text };
    case 'longtext':
      return { ok: true, value: text === '' ? null : text.replace(/\r\n/g, '\n') };
    case 'date':
      if (!trimmed) return { ok: true, value: null };
      return isDate(trimmed) ? { ok: true, value: trimmed } : no('rules.bad_date');
    case 'hours': {
      if (!trimmed) return { ok: true, value: null };
      // Zwei Nachkommastellen, wie Redmine sie zeigt: Mehr Stellen kämen je nach
      // Datenbank anders zurück, und die Änderung gälte nie als gespeichert.
      const hours = (value) => ({ ok: true, value: Math.round(value * 100) / 100 });
      // Stunden:Minuten – die Zahl hinter dem Doppelpunkt zählt als Minuten, wie viele es auch sind
      // („1:75“ sind 2,25 Stunden): so rechnet Redmines eigenes Formular.
      const clock = /^(\d+):(\d+)$/.exec(trimmed);
      if (clock) return hours(Number(clock[1]) + Number(clock[2]) / 60);
      // Dazu dessen übrige Schreibweisen: „2“, „2,5“, „5.“, „.5“, „1.5h“, „2 hours“ …
      const bare = /^(\d+)[.,]$/.exec(trimmed);
      if (bare) return hours(Number(bare[1]));
      const plain = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:h|hours?)?$/i.exec(trimmed);
      if (plain) return hours(Number(plain[1].replace(',', '.')));
      // … und „1h30“, „1h 30m“, „90m“, „45 min“.
      const parts = /^(?:(\d+)\s*(?:h|hours?))?\s*(?:(\d+)\s*(?:m|min)?)?$/i.exec(trimmed);
      if (parts && (parts[1] || parts[2])) return hours(Number(parts[1] ?? 0) + Number(parts[2] ?? 0) / 60);
      return no('rules.bad_hours');
    }
    case 'percent': {
      if (!trimmed) return { ok: true, value: 0 };
      return /^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 100 ? { ok: true, value: Number(trimmed) } : no('rules.bad_percent');
    }
    case 'int':
      if (!trimmed) return { ok: true, value: null };
      return /^[+-]?\d+$/.test(trimmed) ? { ok: true, value: trimmed } : no('rules.bad_int');
    case 'float':
      if (!trimmed) return { ok: true, value: null };
      return /^[+-]?\d+([.,]\d+)?$/.test(trimmed) ? { ok: true, value: trimmed.replace(',', '.') } : no('rules.bad_float');
    case 'bool':
      if (!trimmed) return { ok: true, value: null };
      return trimmed === '0' || trimmed === '1' ? { ok: true, value: trimmed } : no('rules.bad_value');
    default:
      return no('rules.bad_value');
  }
}
