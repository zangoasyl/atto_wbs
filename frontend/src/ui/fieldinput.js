// Eingabe für ein Feld der Seitenleiste. Jede Eingabe wird beim Verlassen
// des Feldes oder mit Enter zur Änderung; eine ungültige bleibt im Feld
// stehen, nennt den Fehler und ändert nichts.
import { el } from './dom.js';
import { t } from '../i18n.js';
import { parseInput, sameValue } from '../model/fields.js';

const MIXED = 'mixed'; // Auswahlwert für „(verschieden)“ bei einer Mehrfachauswahl
const TEXT_KINDS = ['text', 'hours', 'int', 'float'];

let counter = 0;

const optionValue = (value) => (value == null ? '' : String(value));
// Stunden mit höchstens zwei Nachkommastellen, alles andere wie es ist.
const display = (kind, value) => {
  if (value == null) return '';
  return kind === 'hours' && typeof value === 'number' ? String(Math.round(value * 100) / 100) : String(value);
};

// field: Eintrag aus panelModel (view/panel.js)
// onCommit(value) → { ok: true } | { ok: false, text }
// → { element, update(field), commit() (bringt ein, was gerade getippt ist),
//     describe(id) (das Element mit dieser id nennt, warum das Feld gesperrt ist; null: keines),
//     dirty (im Feld steht Getipptes, das noch keine Änderung ist) }
export function createFieldInput(field, onCommit) {
  counter += 1;
  const id = `wbs-field-${counter}`;
  const { name, kind } = field;
  let current = field;
  let optionsKey = null;
  const textual = kind !== 'choice' && kind !== 'choices' && kind !== 'readonly';
  // Der Text, zu dem der Wert des Feldes gehört: was zuletzt hineingeschrieben
  // oder erfolgreich übernommen wurde. Steht etwas anderes da, wurde getippt.
  let shown = '';
  const write = (text) => {
    control.value = text;
    shown = control.value;
  };

  const error = el('div', { class: 'wbs-field-error', id: `${id}-error`, role: 'alert', hidden: true });
  const star = el('span', { class: 'wbs-field-star', 'aria-hidden': 'true', text: ' *', hidden: true });
  const label = el('label', { class: 'wbs-field-label', for: id }, [el('span', { text: field.label }), star]);
  let control;
  if (kind === 'readonly') control = el('div', { class: 'wbs-field-text', id });
  else if (kind === 'choice' || kind === 'choices') control = el('select', { id, name, multiple: kind === 'choices' });
  else if (kind === 'longtext') control = el('textarea', { id, name, rows: 3 });
  else control = el('input', { id, name, type: kind === 'date' ? 'date' : 'text', autocomplete: 'off', inputmode: kind === 'hours' || kind === 'float' ? 'decimal' : null });
  const element = el('div', { class: `wbs-field wbs-field-${kind}`, 'data-field': name }, [label, control, error]);

  // Was das Feld für Hilfstechnik beschreibt: die Fehlermeldung und der Grund, aus dem es gesperrt ist.
  let reasonId = null;
  function describeControl() {
    const ids = [error.hidden ? null : error.id, reasonId].filter(Boolean);
    if (ids.length) control.setAttribute('aria-describedby', ids.join(' '));
    else control.removeAttribute('aria-describedby');
  }
  function showError(text) {
    error.textContent = text;
    error.hidden = false;
    element.classList.add('wbs-field-invalid');
    control.setAttribute('aria-invalid', 'true');
    describeControl();
  }
  function clearError() {
    error.hidden = true;
    error.textContent = '';
    element.classList.remove('wbs-field-invalid');
    control.removeAttribute('aria-invalid');
    describeControl();
  }

  // Was im Feld steht, als Wert – oder warum es keiner ist.
  function read() {
    if (kind === 'choice') {
      if (control.value === MIXED) return null;
      const choice = current.choices.find((item) => optionValue(item.value) === control.value);
      return choice ? { ok: true, value: choice.value } : null;
    }
    if (kind === 'choices') return { ok: true, value: [...control.selectedOptions].map((option) => option.value) };
    if (kind === 'date' && control.validity?.badInput) return { ok: false, reason: 'rules.bad_date' };
    return parseInput(kind, control.value);
  }

  function commit() {
    if (current.disabled || kind === 'readonly') return;
    // Nichts getippt: Das Feld zeigt, was hineingeschrieben wurde – etwa auf zwei
    // Stellen gerundete Stunden. Daraus darf keine Änderung werden.
    if (textual && error.hidden && control.value === shown && !(kind === 'date' && control.validity?.badInput)) return;
    const parsed = read();
    if (!parsed) return;
    if (!parsed.ok) {
      showError(t(parsed.reason));
      return;
    }
    if (current.value !== undefined && sameValue(parsed.value, current.value)) {
      clearError();
      if (TEXT_KINDS.includes(kind)) write(display(kind, current.value)); // „1,50“ wird „1.5“
      else if (textual) shown = control.value;
      return;
    }
    const typed = control.value;
    const verdict = onCommit(parsed.value);
    if (verdict.ok) {
      clearError();
      if (textual && control.value === typed) shown = typed; // übernommen; steht noch so da, solange der Fokus bleibt
    } else {
      showError(verdict.text);
    }
  }

  if (kind === 'choice' || kind === 'choices') {
    control.addEventListener('change', commit);
  } else if (kind !== 'readonly') {
    control.addEventListener('change', commit);
    control.addEventListener('blur', () => {
      commit(); // ein halb getipptes Datum meldet kein „change“
      // Beim Verlassen zeigt das Feld, was gilt: „ Titel “ wird „Titel“, „1h30“ wird „1.5“.
      if (error.hidden && control.value === shown) write(display(kind, current.value));
    });
    control.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || (kind === 'longtext' && !(event.ctrlKey || event.metaKey))) return;
      event.preventDefault();
      commit();
    });
  }

  function fillOptions(next) {
    const mixed = kind === 'choice' && next.value === undefined;
    const key = JSON.stringify([next.choices, mixed]);
    if (key === optionsKey) return;
    optionsKey = key;
    // (replaceChildren machte aus einem null den Text „null“ – deshalb die Liste ohne Lücke.)
    control.replaceChildren(
      ...(mixed ? [el('option', { value: MIXED, disabled: true, text: t('panel_mixed') })] : []),
      ...next.choices.map((choice) => el('option', { value: optionValue(choice.value), text: choice.label })),
    );
    if (kind === 'choices') control.size = Math.min(6, Math.max(2, next.choices.length));
  }

  function update(next) {
    current = next;
    element.classList.toggle('wbs-field-changed', Boolean(next.changed));
    element.classList.toggle('wbs-field-required', Boolean(next.required));
    element.classList.toggle('wbs-field-disabled', Boolean(next.disabled));
    star.hidden = !next.required;
    if (next.disabled) element.title = next.disabled;
    else element.removeAttribute('title');
    if (next.changed) label.title = t('panel_changed');
    else label.removeAttribute('title');
    if (kind === 'readonly') {
      control.textContent = next.text || t('legend_none');
      return;
    }
    control.disabled = Boolean(next.disabled);
    if (next.required) control.setAttribute('aria-required', 'true');
    else control.removeAttribute('aria-required');
    if (kind === 'choice') {
      fillOptions(next);
      control.value = next.value === undefined ? MIXED : optionValue(next.value);
    } else if (kind === 'choices') {
      fillOptions(next);
      const chosen = new Set((next.value ?? []).map(String));
      for (const option of control.options) option.selected = chosen.has(option.value);
    } else if (error.hidden && document.activeElement !== control) {
      // Was gerade getippt wird oder als fehlerhaft dasteht, bleibt stehen.
      write(display(kind, next.value));
    }
  }

  update(field);
  return {
    element,
    update,
    commit,
    describe(describedBy) {
      reasonId = describedBy ?? null;
      describeControl();
    },
    get dirty() { return textual && !current.disabled && control.value !== shown; },
  };
}
