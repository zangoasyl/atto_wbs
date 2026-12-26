// Die Kontextmenüs der Karte (ui/menu.js): für einen Knoten, für mehrere gewählte, für eine Gruppe, für die
// leere Fläche und für einen Rahmen. Jeder Punkt führt einen Befehl aus, den es auch anders gibt (Taste,
// Werkzeugleiste, Ziehen); was gerade nicht geht, ist gesperrt und nennt den Grund.
//
// createMenus({ state, container, focusMap, reasonOf, pick, toggleNode, setFocus, fitMap, arranged,
//               resetWholeLayout, startCreate, startRename, createFrame, startFrameRename,
//               cutVerdict, startCut, pasteVerdict, pasteInto }) →
//   showMenu(key, x, y)        öffnet das Menü für den Knoten (null: die leere Fläche) am Bildschirmpunkt
//   showFrameMenu(key, x, y)   öffnet das Menü eines Rahmens
// state: liest controller, mapView, editor, groupBy, groupCollapsed, focusKey; schreibt menu
// reasonOf(verdict): der Grund als Text oder null (app/toolstate.js). Die übrigen Funktionen sind die Befehle,
// die die Menüpunkte auslösen.
import { t } from '../i18n.js';
import { lookupName } from '../model/describe.js';
import { sameValue } from '../model/fields.js';
import { titleOf } from '../model/names.js';
import { isGroupKey } from '../model/regroup.js';
import { decorItems } from '../ui/decormenu.js';
import { frameActions, frameItems } from '../ui/framemenu.js';
import { modKeyName } from '../ui/help.js';
import { openMenu } from '../ui/menu.js';
import { FOCUS_ROOT, OK } from './constants.js';

// Felder im Kontextmenü: beim einzelnen Ticket und bei einer Mehrfachauswahl.
const MENU_FIELDS = ['tracker_id', 'status_id', 'priority_id', 'assigned_to_id', 'fixed_version_id', 'done_ratio'];
const MENU_FIELDS_MANY = ['status_id', 'assigned_to_id', 'priority_id', 'tracker_id', 'fixed_version_id'];
const DONE_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

export function createMenus({
  state, container, focusMap, reasonOf, pick, toggleNode, setFocus, fitMap, arranged,
  resetWholeLayout, startCreate, startRename, createFrame, startFrameRename,
  cutVerdict, startCut, pasteVerdict, pasteInto,
}) {
  // Das Menü für den Knoten (oder die Auswahl, zu der er gehört) oder die leere Fläche.
  function showMenu(key, x, y) {
    state.menu?.close();
    state.editor?.commit();
    const group = isGroupKey(key);
    if (key && !(group ? state.mapView?.has(key) : state.controller.tree.nodes.has(key))) return;
    if (group || (key && !state.controller.isSelected(key))) pick(key);
    const keys = key && !group && state.controller.selected.length > 1 ? state.controller.selected : null;
    const spec = !key ? emptyMenu() : group ? groupMenu(key) : keys ? manyMenu(keys) : nodeMenu(key);
    state.menu = openMenu({
      parent: container, x, y, ...spec,
      onClose: () => {
        state.menu = null;
        focusMap();
      },
    });
  }

  // Der erste Grund, aus dem eines der Tickets nicht bearbeitet werden kann.
  const editReason = (keys) => keys.map((key) => reasonOf(state.controller.can.rename(key))).find(Boolean) ?? null;

  // Die Werte eines Feldes als Untermenü: was für alle Tickets erlaubt ist, der aktuelle markiert.
  async function fieldChoices(keys, field) {
    await state.controller.ensureDetails(keys);
    const blocked = (reason) => [{ name: 'blocked', label: t(reason), disabled: t(reason) }];
    const choose = (value) => () => state.controller.setField(keys, field, value);
    if (field === 'done_ratio') {
      const verdict = state.controller.can.setField(keys, field);
      if (!verdict.ok) return blocked(verdict.reason);
      const values = keys.map((key) => state.controller.valueOf(key, field) ?? 0);
      const current = values.every((value) => value === values[0]) ? values[0] : undefined;
      return DONE_STEPS.map((value) => ({ name: `v${value}`, label: `${value} %`, checked: current === value, onSelect: choose(value) }));
    }
    const choices = state.controller.choicesFor(keys, field);
    if (!choices.ok) return blocked(choices.reason);
    const items = choices.values.map((value) => ({
      name: `v${value}`, label: lookupName(state.controller.payload, field, value),
      checked: sameValue(choices.current, value), onSelect: choose(value),
    }));
    if (!choices.required) items.unshift({ name: 'none', label: t('legend_none'), checked: choices.current === null, onSelect: choose(null) });
    return items;
  }

  const fieldItems = (keys, fields) => fields.map((field, index) => ({
    name: field, label: t(`fields.${field}`), disabled: editReason(keys), separator: index === 0,
    items: () => fieldChoices(keys, field),
  }));

  // Astfarbe, Symbole und Rahmen der Knoten – Teil der gemeinsamen Anordnung.
  const decorMenu = (keys) => [
    ...decorItems({ keys, controller: state.controller, reasonOf, grouped: state.groupBy != null, done: arranged }),
    ...frameItems({ keys, controller: state.controller, reasonOf, create: createFrame, rename: startFrameRename, done: arranged }),
  ];

  // Das Menü eines Rahmens (Rechtsklick auf seine Beschriftung oder Kante).
  function showFrameMenu(key, x, y) {
    state.menu?.close();
    state.editor?.commit();
    const frame = state.controller.frames().find((item) => item.key === key);
    if (!frame) return;
    state.menu = openMenu({
      parent: container, x, y, title: frame.label || t('frame.unnamed'),
      items: frameActions({ frame, controller: state.controller, reasonOf, rename: startFrameRename, done: arranged }),
      onClose: () => {
        state.menu = null;
        focusMap();
      },
    });
  }

  function openInRedmine(node) {
    const url = node.kind === 'project'
      ? `${container.dataset.projectsUrl}/${encodeURIComponent(node.data.identifier)}`
      : `${container.dataset.issuesUrl}/${node.id}`;
    window.open(url, '_blank', 'noopener');
  }

  function nodeMenu(key) {
    const { tree, can } = state.controller;
    const node = tree.nodes.get(key);
    const items = [];
    const add = (name, label, verdict, onSelect, extra = {}) => items.push({ name, label, disabled: reasonOf(verdict), onSelect, ...extra });
    // Nur diesen Ast zeigen – an der Mitte eines gezeigten Asts: wieder die ganze Karte.
    const focusItem = () => {
      if (key !== state.mapView.rootKey) items.push({ name: 'focus', label: t('focus.set'), hint: 'F', onSelect: () => setFocus(key) });
      else if (state.focusKey != null) items.push({ name: 'unfocus', label: t('focus.leave_menu'), hint: t('key_shift_f'), onSelect: () => setFocus(null) });
    };
    if (node.kind === 'project') {
      add('child', t('menu_new_issue'), can.child(key), () => startCreate(key, false), { hint: t('key_tab') });
      if (key !== tree.rootKey) add('reset-position', t('reset_position'), can.resetPosition(key), () => state.controller.resetPosition(key), { separator: true });
      add('paste', t('cut.paste'), pasteVerdict(key), () => pasteInto(key), { separator: true, hint: `${modKeyName()}+V` });
      items.push(...decorMenu([key]));
      add('open', t('menu_open'), OK, () => openInRedmine(node), { separator: true });
      focusItem();
      return { title: node.data.name || '', items };
    }
    const restore = can.restore(key).ok;
    add('child', t('add_child'), can.child(key), () => startCreate(key, false), { hint: t('key_tab') });
    add('sibling', t('add_sibling'), key === state.focusKey ? FOCUS_ROOT : can.sibling(key), () => startCreate(key, true), { hint: t('key_enter') });
    add('rename', t('rename'), can.rename(key), () => startRename(key), { hint: 'F2' });
    items.push(...fieldItems([key], MENU_FIELDS));
    add('reset-position', t('reset_position'), can.resetPosition(key), () => state.controller.resetPosition(key), { separator: true });
    if (node.extParent != null) add('detach', t('menu_detach'), can.detach(key), () => state.controller.detach(key));
    add('cut', t('cut.cut'), cutVerdict([key]), () => startCut([key]), { separator: true, hint: `${modKeyName()}+X` });
    add('paste', t('cut.paste'), pasteVerdict(key), () => pasteInto(key), { hint: `${modKeyName()}+V` });
    items.push(...decorMenu([key]));
    add('open', t('menu_open'), node.id == null ? { ok: false, reason: 'rules.not_saved_yet' } : OK, () => openInRedmine(node), { separator: true });
    focusItem();
    if (restore) add('remove', t('restore'), OK, () => state.controller.restore(key), { separator: true });
    else add('remove', t('remove'), can.remove(key), () => state.controller.remove(key), { separator: true, hint: t('key_delete') });
    return { title: titleOf(node), items };
  }

  function manyMenu(keys) {
    const items = fieldItems(keys, MENU_FIELDS_MANY);
    items.push({
      name: 'cut', label: t('cut.cut'), separator: true, hint: `${modKeyName()}+X`,
      disabled: reasonOf(cutVerdict(state.controller.topmost(keys))), onSelect: () => startCut(keys),
    });
    items.push(...decorMenu(keys));
    items.push({
      name: 'remove', label: t('remove'), separator: true, disabled: reasonOf(state.controller.can.removeMany(keys)),
      onSelect: () => state.controller.removeMany(keys),
    });
    return { title: t('menu_many', { count: keys.length }), items };
  }

  // Eine Gruppe lässt sich nur klappen; ihre Tickets wechseln per Ziehen.
  function groupMenu(key) {
    const group = state.mapView.node(key);
    const items = [];
    if (state.mapView.kidsOf(key).length) {
      items.push({ name: 'toggle', label: t(state.groupCollapsed.has(key) ? 'expand' : 'collapse'), hint: t('key_space'), onSelect: () => toggleNode(key) });
    }
    items.push({ name: 'fit', label: t('fit'), separator: items.length > 0, onSelect: () => fitMap() });
    return { title: `${group.data.name} (${group.data.count})`, items };
  }

  function emptyMenu() {
    const { can } = state.controller;
    const root = state.mapView.rootKey; // im Fokus entsteht Neues unter dem gezeigten Ast
    const items = [
      { name: 'child', label: t(state.focusKey != null ? 'add_child' : 'menu_new_issue'), disabled: reasonOf(can.child(root)), onSelect: () => startCreate(root, false) },
      { name: 'fit', label: t('fit'), separator: true, onSelect: () => fitMap() },
    ];
    if (state.focusKey != null) items.push({ name: 'unfocus', label: t('focus.leave_menu'), hint: t('key_shift_f'), onSelect: () => setFocus(null) });
    items.push({ name: 'reset-layout', label: t('reset_layout'), disabled: reasonOf(can.resetLayout()), onSelect: () => resetWholeLayout() });
    return { title: '', items };
  }

  return { showMenu, showFrameMenu };
}
