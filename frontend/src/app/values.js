// Werte setzen durch Ziehen: ein Eintrag der Legende auf ein Ticket – oder ein Ticket in eine andere Gruppe
// einer Gruppen-Sicht. Beschreibt, was Loslassen bedeutete (oder warum es nicht geht), und führt es aus.
// Was erlaubt ist, steht in der Auskunft je Ticket; sie wird dafür nachgeladen.
//
// createValues({ state, scene, pick, focusMap, refreshDrag, dragKeys }) →
//   describeValue(entryKey, nodeKey, options)          → { ok, text } für einen Eintrag der Legende
//   describeSet(field, value, label, nodeKey, options) → { ok, text } für ein Feld und einen Wert
//   applyValue(entryKey, nodeKey), applySet(field, value, nodeKey)   setzt den Wert
//   markValueTarget(nodeKey, ok)                       zeichnet den Knoten unter einem gezogenen Legendeneintrag aus (null: keiner)
//   forgetValueFailure()                               der Server ist wieder erreichbar: Das Scheitern gilt nicht mehr → ob eines vermerkt war
// state (nur lesen): controller, lastScale
// refreshDrag(): ein laufendes Ziehen (Karte, Legende) bewertet seine Stelle neu.
// dragKeys(key): die Tickets, für die ein Wert gilt – die ganze Auswahl, wenn der Knoten dazugehört (app/selection.js).
import { t } from '../i18n.js';
import { sameValue } from '../model/fields.js';
import { BUSY } from './constants.js';

const VALUE_DELAY = 120; // ms; so lange muss ein gezogener Legendeneintrag auf einem Ticket stehen, bevor dessen Auskunft angefragt wird

export function createValues({ state, scene, pick, focusMap, refreshDrag, dragKeys }) {
  let valueTimer = null;   // die Auskunft für das Ticket unter einem gezogenen Legendeneintrag ist vorgemerkt …
  let valueWaiting = null; // … für diese Tickets
  let valueFailure = null; // für diese Tickets ließ sich die Auskunft beim Ziehen auf die Legende nicht laden

  // Was es bedeutet, den Wert eines Legendeneintrags für diesen Knoten zu setzen.
  function describeValue(entryKey, nodeKey, options) {
    const entry = state.lastScale?.entries.find((item) => item.key === entryKey);
    if (!entry) return { ok: false, text: '' };
    return describeSet(state.lastScale.mode, entry.value, entry.label, nodeKey, options);
  }

  function forgetValueWish() {
    clearTimeout(valueTimer);
    valueWaiting = null;
  }

  // Dasselbe für ein Feld und einen Wert: von der Legende oder von der Gruppe, in die gezogen wird.
  // soon: kurz warten, bevor die Auskunft angefragt wird – ein Legendeneintrag, der über die Karte
  // gezogen wird, überfährt viele Tickets, und nur das, auf dem er stehen bleibt, zählt.
  function describeSet(field, value, label, nodeKey, { soon = false } = {}) {
    const node = state.controller?.tree.nodes.get(nodeKey);
    if (!node) return { ok: false, text: '' };
    if (state.controller.busy) return { ok: false, text: t(BUSY.reason) };
    if (node.kind !== 'issue') return { ok: false, text: t('rules.is_project') };
    const keys = dragKeys(nodeKey);
    // Was erlaubt ist, steht in der Auskunft je Ticket; trifft sie ein, wird neu bewertet.
    const wanted = keys.join(',');
    const ask = () => state.controller.ensureDetails(keys).then(() => {
      if (valueFailure === wanted) valueFailure = null;
    }, () => {
      if (valueFailure === wanted) return;
      valueFailure = wanted; // der Hinweis soll nicht bei „wird noch geladen“ stehen bleiben
      refreshDrag();
    });
    if (!soon || keys.every((key) => state.controller.detailState(key) !== 'missing')) {
      forgetValueWish();
      ask();
    } else if (valueWaiting !== wanted) {
      forgetValueWish();
      valueWaiting = wanted;
      valueTimer = setTimeout(() => {
        valueWaiting = null;
        if (state.controller) ask();
      }, VALUE_DELAY);
    }
    const verdict = state.controller.can.setField(keys, field, value);
    if (!verdict.ok) {
      const failed = verdict.reason === 'rules.details_pending' && valueFailure === wanted;
      return { ok: false, text: t(failed ? 'panel_failed' : verdict.reason) };
    }
    const many = keys.length > 1;
    if (keys.every((key) => sameValue(state.controller.valueOf(key, field), value))) {
      return { ok: false, text: t(many ? 'rules.same_value_many' : 'rules.same_value') };
    }
    const vars = { field: t(`fields.${field}`), value: label ?? t('legend_none'), count: keys.length };
    const name = value == null ? 'drop_clear' : 'drop_value';
    return { ok: true, text: t(many ? `${name}_many` : name, vars) };
  }

  function applyValue(entryKey, nodeKey) {
    const entry = state.lastScale?.entries.find((item) => item.key === entryKey);
    if (entry) applySet(state.lastScale.mode, entry.value, nodeKey);
  }

  function applySet(field, value, nodeKey) {
    if (!state.controller || state.controller.busy) return;
    if (!state.controller.isSelected(nodeKey)) pick(nodeKey);
    state.controller.setField(dragKeys(nodeKey), field, value);
    focusMap();
  }

  function markValueTarget(nodeKey, ok) {
    if (nodeKey == null) forgetValueWish(); // der Zeiger ist weitergezogen, bevor nachgefragt wurde
    scene.markDrop(nodeKey, ok);
  }

  function forgetValueFailure() {
    const failed = Boolean(valueFailure);
    valueFailure = null;
    return failed;
  }

  return { describeValue, describeSet, applyValue, applySet, markValueTarget, forgetValueFailure };
}
