// Werkzeugleiste über der Karte.
import { el, setText } from './dom.js';
import { t } from '../i18n.js';
import { COLOR_MODES } from '../view/coloring.js';
import { DENSITIES } from '../view/nodecard.js';
import { GROUP_MODES } from '../model/regroup.js';
import { createFindBar } from './findbar.js';
import { createFilterMenu } from './filtermenu.js';

// handlers: { onFit(), onZoom(factor), onShowClosed(boolean), onColorBy(Feld), onDensity(Dichte), onHelp(), onDetails(),
//             onGroupBy(Feld | null: Hierarchie),
//             onUndo(), onRedo(), onChild(), onSibling(), onRename(), onRemove(), onSave(), onChanges(),
//             onResetPosition(), onResetLayout(), onExport(), onPresent(),
//             find: { onInput, onNext, onPrev, onLeave }, filter: { onChange, onReapply } }
// → …, find: das Suchfeld (ui/findbar.js), filter: der Filter (ui/filtermenu.js)
export function createToolbar(container, handlers) {
  const zoomValue = el('span', { class: 'wbs-zoom-value', text: '100 %', title: t('zoom') });
  const showClosed = el('input', { type: 'checkbox', name: 'show-closed', onchange: () => handlers.onShowClosed(showClosed.checked) });
  const button = (name, label, title, onclick) => el('button', { type: 'button', name, title, text: label, onclick });
  const colorBy = el('select', { name: 'color-by', title: t('color_by_hint'), onchange: () => handlers.onColorBy(colorBy.value) },
    COLOR_MODES.map((mode) => el('option', { value: mode, text: t(`fields.${mode}`) })));
  const density = el('select', { name: 'density', title: t('density_hint'), onchange: () => handlers.onDensity(density.value) },
    DENSITIES.map((value) => el('option', { value, text: t(`density_${value}`) })));

  // Ansicht: die Hierarchie oder dieselben Tickets nach einem Feld gruppiert (model/regroup.js).
  const groupBy = el('select', { name: 'group-by', title: t('group_by_hint'), onchange: () => handlers.onGroupBy(groupBy.value || null) }, [
    el('option', { value: '', text: t('group_by_none') }),
    ...GROUP_MODES.map((mode) => el('option', { value: mode, text: t(`group_by_${mode}`) })),
  ]);

  const find = createFindBar(handlers.find);
  const filter = createFilterMenu(handlers.filter);

  const edit = {
    undo: button('undo', '↶', t('undo_hint'), () => handlers.onUndo()),
    redo: button('redo', '↷', t('redo_hint'), () => handlers.onRedo()),
    child: button('add-child', t('add_child'), t('add_child_hint'), () => handlers.onChild()),
    sibling: button('add-sibling', t('add_sibling'), t('add_sibling_hint'), () => handlers.onSibling()),
    rename: button('rename', t('rename'), t('rename_hint'), () => handlers.onRename()),
    remove: button('remove', t('remove'), t('remove_hint'), () => handlers.onRemove()),
  };
  const hints = Object.fromEntries(Object.entries(edit).map(([name, element]) => [name, element.title]));
  edit.undo.setAttribute('aria-label', t('undo'));
  edit.redo.setAttribute('aria-label', t('redo'));
  const editGroup = el('span', { class: 'wbs-group wbs-edit', hidden: true }, [
    el('span', { class: 'wbs-group' }, [edit.undo, edit.redo]),
    el('span', { class: 'wbs-group' }, [edit.child, edit.sibling, edit.rename, edit.remove]),
  ]);
  const changes = button('changes', t('changes'), t('changes_hint'), () => handlers.onChanges());
  changes.setAttribute('aria-pressed', 'false');
  edit.save = button('save', t('save'), t('save_hint'), () => handlers.onSave());
  edit.save.classList.add('wbs-primary');
  hints.save = edit.save.title;
  const saveGroup = el('span', { class: 'wbs-group wbs-save', hidden: true }, [changes, edit.save]);
  // Wie viele Tickets gewählt sind (ab zwei).
  const selectionCount = el('span', { class: 'wbs-group wbs-selection-count', role: 'status', hidden: true });
  const details = button('details', t('details'), t('details_hint'), () => handlers.onDetails());
  details.setAttribute('aria-pressed', 'false');
  details.setAttribute('aria-keyshortcuts', 'i');
  const minimap = button('minimap', t('minimap.button'), t('minimap.hint'), () => handlers.onMinimap());
  minimap.setAttribute('aria-pressed', 'false');
  minimap.setAttribute('aria-keyshortcuts', 'm');
  const help = button('help', '?', t('help_hint'), () => handlers.onHelp());
  help.setAttribute('aria-label', t('help.title'));
  help.setAttribute('aria-keyshortcuts', '?');

  // Ausgeben und vorführen: gehen erst, wenn die Karte geladen ist.
  const output = {
    export: button('export', t('export.button'), t('export.hint'), () => handlers.onExport()),
    present: button('present', t('present.button'), t('present.hint'), () => handlers.onPresent()),
  };
  for (const element of Object.values(output)) element.disabled = true;

  // Anordnen darf jede Person, auch wer nichts bearbeiten darf.
  const arrange = {
    resetPosition: button('reset-position', t('reset_position'), t('reset_position_hint'), () => handlers.onResetPosition()),
    resetLayout: button('reset-layout', t('reset_layout'), t('reset_layout_hint'), () => handlers.onResetLayout()),
  };
  const arrangeHints = Object.fromEntries(Object.entries(arrange).map(([name, element]) => [name, element.title]));
  const arrangeGroup = el('span', { class: 'wbs-group wbs-arrange' }, Object.values(arrange));
  for (const element of Object.values(arrange)) element.disabled = true;

  const bar = el('div', { class: 'wbs-toolbar', role: 'toolbar', 'aria-label': t('toolbar') }, [
    el('span', { class: 'wbs-group' }, [
      button('fit', t('fit'), t('fit_hint'), () => handlers.onFit()),
      button('zoom-out', '−', t('zoom_out'), () => handlers.onZoom(1 / 1.25)),
      zoomValue,
      button('zoom-in', '+', t('zoom_in'), () => handlers.onZoom(1.25)),
    ]),
    el('label', { class: 'wbs-group wbs-check' }, [showClosed, el('span', { text: t('show_closed') })]),
    el('label', { class: 'wbs-group wbs-view' }, [el('span', { text: t('group_by') }), groupBy]),
    el('label', { class: 'wbs-group wbs-color' }, [el('span', { text: t('color_by') }), colorBy]),
    el('label', { class: 'wbs-group wbs-density' }, [el('span', { text: t('density') }), density]),
    find.element,
    el('span', { class: 'wbs-group wbs-filter-group' }, [filter.button, filter.info, filter.panel]),
    editGroup,
    arrangeGroup,
    selectionCount,
    el('span', { class: 'wbs-group wbs-output' }, Object.values(output)),
    el('span', { class: 'wbs-group wbs-help-group' }, [minimap, details, help]),
    saveGroup,
  ]);
  container.append(bar);

  return {
    find,
    filter,
    setZoom(zoom) { setText(zoomValue, `${Math.round(zoom * 100)} %`); },
    setShowClosed(value) { showClosed.checked = value; },
    // false: Erledigte Tickets sind nicht geladen (Ladegrenze) – der Schalter ruht und sagt, warum.
    setClosedAvailable(available) {
      showClosed.disabled = !available;
      showClosed.closest('label').title = available ? '' : t('show_closed_unavailable');
    },
    setColorBy(mode) { colorBy.value = mode; },
    setDensity(value) { density.value = value; },
    setGroupBy(mode) { groupBy.value = mode ?? ''; },

    // state: { resetPosition, resetLayout: { ok, reason } }
    setArrangeState(state) {
      for (const [name, element] of Object.entries(arrange)) {
        const { ok, reason } = state[name];
        element.disabled = !ok;
        element.title = ok ? arrangeHints[name] : t(reason);
      }
    },

    // state: { visible, restore: boolean, count: Zahl der Änderungen, changesOpen: boolean,
    //          undo, redo, child, sibling, rename, remove, save: { ok, reason } }
    // Gesperrte Schaltflächen nennen im Tooltip den Grund.
    setDetails(open) {
      details.setAttribute('aria-pressed', String(Boolean(open)));
    },
    setMinimap(open) {
      minimap.setAttribute('aria-pressed', String(Boolean(open)));
    },
    // Export und Präsentation: bedienbar, sobald die Karte steht.
    setOutput(ready) {
      for (const element of Object.values(output)) element.disabled = !ready;
    },
    focusOutput(name) { output[name]?.focus(); },
    setSelected(count) {
      selectionCount.hidden = !(count > 1);
      setText(selectionCount, count > 1 ? t('selected_count', { count }) : '');
    },
    setEditState(state) {
      editGroup.hidden = !state.visible;
      saveGroup.hidden = !state.visible;
      if (!state.visible) return;
      setText(edit.remove, state.restore ? t('restore') : t('remove'));
      hints.remove = state.restore ? t('restore_hint') : t('remove_hint');
      setText(edit.save, state.count ? t('save_count', { count: state.count }) : t('save'));
      changes.setAttribute('aria-pressed', String(state.changesOpen));
      for (const [name, element] of Object.entries(edit)) {
        const { ok, reason } = state[name];
        element.disabled = !ok;
        element.title = ok ? hints[name] : t(reason);
      }
    },
  };
}
