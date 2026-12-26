// Was gerade geht und was nicht – und warum: Gesperrte Schaltflächen und Menüpunkte nennen den Grund, und
// während gespeichert wird, liegt ein Schleier über der Karte.
//
// createToolState({ state, container, toolbar, pending, veil, manySelected, focusMap }) →
//   reasonOf(verdict)   → der Grund, aus dem etwas gerade nicht geht (Text), oder null; während gespeichert
//                         wird, ist es immer dieser
//   refreshToolbar()    setzt, was die Werkzeugleiste gerade anbietet
//   removeSelection()   entfernt die Auswahl, ein Ticket oder mehrere → ob etwas entfernt wurde (die Taste Entf)
//   removeOrRestore()   ihre Schaltfläche „Entfernen“, die für Entferntes „Wiederherstellen“ heißt
//   showBusy()          zeigt oder nimmt den Schleier mit dem Fortschritt des Speicherns
// state (nur lesen): controller, mapView, focusKey
// pending: die Änderungsliste (ob sie offen ist); veil: das Element des Schleiers.
import { t } from '../i18n.js';
import { BUSY, FOCUS_ROOT, MANY_SELECTED, NO_SELECTION } from './constants.js';

export function createToolState({ state, container, toolbar, pending, veil, manySelected, focusMap }) {
  const reasonOf = (verdict) => {
    const actual = state.controller.busy ? BUSY : verdict;
    return actual.ok ? null : t(actual.reason);
  };

  // Gesperrte Schaltflächen nennen den Grund.
  function refreshToolbar() {
    const { can, selection: key, busy } = state.controller;
    const many = manySelected();
    const keys = state.controller.selected;
    const restore = Boolean(key) && (many ? can.restoreMany(keys).ok : can.restore(key).ok);
    const unlessBusy = (verdict) => (busy ? BUSY : verdict);
    // Was nur für ein einzelnes Ticket gilt, ist bei mehreren gewählten gesperrt.
    const single = (verdict) => unlessBusy(many ? MANY_SELECTED : verdict);
    toolbar.setSelected(keys.length);
    toolbar.setArrangeState({
      resetPosition: single(key ? can.resetPosition(key) : NO_SELECTION),
      resetLayout: unlessBusy(can.resetLayout()),
    });
    toolbar.setEditState({
      visible: state.controller.canEdit || state.controller.canSaveLayout,
      restore,
      count: state.controller.pending().length,
      changesOpen: pending.open,
      undo: unlessBusy(can.undo()),
      redo: unlessBusy(can.redo()),
      child: single(can.child(key ?? state.mapView?.rootKey ?? state.controller.tree.rootKey)),
      sibling: single(key ? (key === state.focusKey ? FOCUS_ROOT : can.sibling(key)) : NO_SELECTION),
      rename: single(key ? can.rename(key) : NO_SELECTION),
      remove: unlessBusy(key ? (restore ? { ok: true } : many ? can.removeMany(keys) : can.remove(key)) : NO_SELECTION),
      save: unlessBusy(sendable()),
    });
  }

  // Entfernt die Auswahl – ein Ticket oder alle gewählten. → true, wenn dabei etwas entfernt wurde
  // Das ist, was die Taste Entf tut (app/keyboard.js) und die Schaltfläche, solange nichts wiederherzustellen ist.
  function removeSelection() {
    const key = state.controller?.selection;
    if (!key) return false;
    if (manySelected()) return state.controller.removeMany(state.controller.selected) > 0;
    return state.controller.remove(key);
  }

  // Die Schaltfläche „Entfernen“. Zwei Dinge unterscheiden sie von der Taste Entf, deshalb bleibt beides stehen:
  //   – Ist die Auswahl schon entfernt, heißt sie „Wiederherstellen“ und stellt wieder her. Die Taste entfernt
  //     nur; auf Entferntem tut sie nichts und überlässt den Tastendruck dem Browser (deshalb ihr Rückgabewert).
  //   – Danach bekommt die Karte den Tastaturfokus, der auf der Schaltfläche lag.
  function removeOrRestore() {
    const key = state.controller?.selection;
    if (!key) return;
    if (manySelected()) {
      const keys = state.controller.selected;
      if (state.controller.can.restoreMany(keys).ok) state.controller.restoreMany(keys);
      else removeSelection();
    } else if (state.controller.can.restore(key).ok) state.controller.restore(key);
    else removeSelection();
    focusMap();
  }

  // Gibt es etwas zu senden? Strittiges wartet auf eine Entscheidung – und
  // mit ihm die Anordnung der Knoten, deren Umhängen strittig ist.
  function sendable() {
    const verdict = state.controller.can.save();
    if (!verdict.ok) return verdict;
    // Bei offenem Ausgang gibt es immer etwas zu tun: nachsehen, was angekommen ist.
    const open = state.controller.outcomeOpen || state.controller.pending()
      .some((change) => (change.kind === 'layout' ? change.ready > 0 : change.held?.status !== 'conflict'));
    return open ? verdict : { ok: false, reason: 'rules.only_conflicts' };
  }

  function showBusy() {
    const { busy, progress } = state.controller;
    container.classList.toggle('wbs-busy', busy);
    veil.hidden = !busy;
    veil.textContent = progress && progress.total > progress.done && progress.done > 0
      ? t('saving_progress', { done: progress.done, total: progress.total })
      : t('saving');
  }

  return { reasonOf, refreshToolbar, removeSelection, removeOrRestore, showBusy };
}
