// Umhängen ohne Maus: Tickets vormerken (Ausschneiden) und unter einem Knoten einfügen. Dieselbe Änderung
// wie beim Ziehen auf einen Knoten, mit denselben Prüfungen und Rückfragen.
//
// createCutPaste({ state, notice, reasonOf, redraw, focusMap, revealNode, confirmSwitch, confirmSwitchMany }) →
//   cutNow()                 → die vorgemerkten Tickets, soweit es sie noch gibt
//   dropCut()                hebt das Vormerken auf (zeichnet nicht neu)
//   cutVerdict(keys)         → lassen sich diese Tickets vormerken?
//   startCut(keys)           merkt sie vor – oder sagt, warum nicht
//   pasteVerdict(targetKey)  → darf das Vorgemerkte unter diesen Knoten? (MANY: mehrere Knoten sind gewählt)
//   pasteInto(targetKey)     hängt das Vorgemerkte um – oder sagt, warum nicht
//   cutRenamed(renamed)      neue Tickets tragen nach dem Speichern ihre Nummer: Das Vormerken zieht mit
// state: liest controller, groupBy; schreibt cutKeys
// reasonOf(verdict): der Grund als Text oder null (app/toolstate.js). confirmSwitch…: Rückfrage beim Projektwechsel.
import { t } from '../i18n.js';
import { titleOf } from '../model/names.js';
import { isGroupKey } from '../model/regroup.js';
import { modKeyName } from '../ui/help.js';
import { GROUPED_VIEW, MANY, NO_SELECTION, OK } from './constants.js';

export function createCutPaste({ state, notice, reasonOf, redraw, focusMap, revealNode, confirmSwitch, confirmSwitchMany }) {
  const cutNow = () => (state.controller ? [...state.cutKeys].filter((key) => state.controller.tree.nodes.has(key)) : []);
  // Hebt das Vormerken auf (zeichnet nicht neu).
  function dropCut() {
    state.cutKeys = new Set();
    notice.hide('cut');
    notice.hide('cut-refused');
  }
  const refuseCut = (reason) => notice.show('cut-refused', reason, 'error', { closable: true, timeout: 8000 });

  // Lassen sich diese Tickets vormerken? Ob das Ziel passt, zeigt sich beim Einfügen.
  function cutVerdict(keys) {
    if (!keys.length) return NO_SELECTION;
    if (state.groupBy != null) return GROUPED_VIEW;
    return keys.map((key) => (isGroupKey(key) ? GROUPED_VIEW : state.controller.can.drag(key))).find((verdict) => !verdict.ok) ?? OK;
  }

  function startCut(keys) {
    const top = keys.length > 1 ? state.controller.topmost(keys) : keys;
    const reason = reasonOf(cutVerdict(top));
    if (reason) {
      refuseCut(reason);
      return true;
    }
    state.cutKeys = new Set(top);
    notice.hide('cut-refused');
    const key = modKeyName();
    const text = top.length === 1
      ? t('cut.pending_one', { subject: titleOf(state.controller.tree.nodes.get(top[0])), key })
      : t('cut.pending_many', { count: top.length, key });
    notice.show('cut', text, 'info', {
      actions: [{ name: 'cut-cancel', label: t('cut.cancel'), onClick: () => { dropCut(); redraw(); focusMap(); } }],
    });
    redraw();
    return true;
  }

  // Darf das Vorgemerkte unter diesen Knoten? MANY: mehrere Knoten sind gewählt.
  function pasteVerdict(targetKey) {
    const keys = cutNow();
    if (!keys.length) return { ok: false, reason: 'cut.nothing' };
    if (targetKey === MANY) return { ok: false, reason: 'rules.many_selected' };
    if (targetKey == null || isGroupKey(targetKey)) return { ok: false, reason: 'cut.no_target' };
    return keys.length > 1 ? state.controller.can.moveMany(keys, targetKey) : state.controller.can.move(keys[0], targetKey);
  }

  async function pasteInto(targetKey) {
    const keys = cutNow();
    const reason = reasonOf(pasteVerdict(targetKey));
    if (reason) {
      refuseCut(reason);
      return;
    }
    const agreed = keys.length > 1 ? await confirmSwitchMany(keys, targetKey) : await confirmSwitch(keys[0], targetKey);
    if (agreed) {
      // Erst das Vormerken aufheben: Das Umhängen zeichnet neu.
      dropCut();
      if (keys.length > 1) state.controller.moveMany(keys, targetKey);
      else state.controller.move(keys[0], targetKey);
      revealNode(keys[0]);
    }
    focusMap();
  }

  function cutRenamed(renamed) {
    state.cutKeys = new Set([...state.cutKeys].map((key) => renamed[key] ?? key));
  }

  return { cutNow, dropCut, cutVerdict, startCut, pasteVerdict, pasteInto, cutRenamed };
}
