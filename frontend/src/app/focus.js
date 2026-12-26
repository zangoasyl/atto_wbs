// Fokus auf einen Ast: Die Karte zeigt nur diesen Knoten mit allem darunter. Der Ast steht in der Adresse
// (#focus=i12, state/location.js), damit „Zurück“ und „Vor“ des Browsers und ein Lesezeichen ihn treffen.
//
// createFocus({ state, notice, redraw, stopPresent }) →
//   setFocus(key)                 zeigt nur den Ast dieses Knotens (null: die ganze Karte) → true, wenn sich etwas ändert
//   withinBranch(key, rootKey)    → liegt der Knoten im Ast unter rootKey?
//   focusPath()                   → der Weg von der Wurzel zum gezeigten Ast, für die Pfadleiste
//   settleFocus(tree, whole)      legt beim Zeichnen fest, welchen Ast die Karte zeigt → der bisher gezeigte
//   focusRenamed(renamed)         neue Tickets tragen nach dem Speichern ihre Nummer: Der Fokus zieht mit
// state: liest controller, menu, editor; schreibt focusKey, focusSides
// redraw(): zeichnet Karte, Werkzeugleiste und Seitenleiste neu. stopPresent(): beendet eine laufende Präsentation.
// Beim Erzeugen: liest den gewünschten Ast aus der Adresse und hört auf „popstate“ und „hashchange“ des Fensters.
import { t } from '../i18n.js';
import { titleOf } from '../model/names.js';
import { resolveFocus } from '../model/viewtree.js';
import { focusAsked, focusHash, parseFocus } from '../state/location.js';

export function createFocus({ state, notice, redraw, stopPresent }) {
  let focusWish = parseFocus(window.location.hash); // der Ast, den die Person sehen will
  let focusBroken = focusWish == null && focusAsked(window.location.hash); // die Adresse nennt einen unbrauchbaren

  // Liegt der Knoten im Ast unter rootKey (oder ist er es selbst)?
  function withinBranch(key, rootKey) {
    const { nodes } = state.controller.tree;
    const seen = new Set();
    for (let up = key; up != null && !seen.has(up); up = nodes.get(up)?.parent ?? null) {
      if (up === rootKey) return true;
      seen.add(up);
    }
    return false;
  }

  // Der Fokus steht in der Adresse; ein neues, ungespeichertes Ticket hat noch keine und steht nur im Verlauf.
  function writeFocusAddress(key, how) {
    const url = `${window.location.pathname}${window.location.search}${focusHash(key)}`;
    const old = window.history.state;
    const entry = { ...(old && typeof old === 'object' ? old : {}), attoWbsFocus: key ?? null };
    try {
      if (how === 'push') window.history.pushState(entry, '', url);
      else window.history.replaceState(entry, '', url);
    } catch {
      // ohne Zugriff auf den Verlauf bleibt die Adresse, wie sie ist
    }
  }

  // Zeigt nur den Ast dieses Knotens (null: wieder die ganze Karte). Liefert true, wenn sich etwas geändert hat.
  function setFocus(key) {
    if (!state.controller) return false;
    const { tree } = state.controller;
    const next = key == null || key === tree.rootKey || !tree.nodes.has(key) ? null : key;
    if (next === state.focusKey) return false;
    state.menu?.close();
    state.editor?.commit();
    notice.hide('focus-gone');
    focusWish = next;
    focusBroken = false;
    writeFocusAddress(next, 'push');
    showFocus();
    return true;
  }

  // Zeichnet mit dem gewünschten Fokus neu. Die Auswahl bleibt, wenn sie im Ast liegt; sonst ist seine Mitte gewählt.
  function showFocus() {
    const wish = focusWish != null && state.controller.tree.nodes.has(focusWish) ? focusWish : null;
    if (wish && !withinBranch(state.controller.selection, wish)) {
      state.controller.select(wish); // zeichnet neu
    } else {
      redraw();
    }
  }

  // „Zurück“ und „Vor“ des Browsers und eine von Hand geänderte Adresse.
  function focusFromAddress() {
    const hash = window.location.hash;
    let wish = parseFocus(hash);
    const broken = wish == null && focusAsked(hash);
    const noted = window.history.state?.attoWbsFocus;
    if (wish == null && !broken && typeof noted === 'string' && state.controller?.tree.nodes.has(noted)) wish = noted;
    if (wish === (focusWish ?? null) && !broken) return;
    // Die Sicht wechselt: Eine laufende Präsentation endet zuerst – in ihrer eigenen Sicht, mit dem
    // Ausschnitt von davor. Sie liefe sonst über der anderen Sicht weiter.
    stopPresent();
    focusWish = wish;
    focusBroken = broken;
    if (!state.controller) return;
    state.menu?.close();
    state.editor?.commit();
    if (wish != null) notice.hide('focus-gone');
    showFocus();
  }
  window.addEventListener('popstate', focusFromAddress);
  window.addEventListener('hashchange', focusFromAddress);

  // Der Weg von der Wurzel der Karte zum gezeigten Ast, für die Pfadleiste.
  function focusPath() {
    if (state.focusKey == null) return [];
    const { nodes } = state.controller.tree;
    const path = [];
    const seen = new Set();
    for (let up = state.focusKey; up != null && nodes.has(up) && !seen.has(up); up = nodes.get(up).parent ?? null) {
      seen.add(up);
      path.unshift({ key: up, text: titleOf(nodes.get(up)).trim() || '…' });
    }
    return path;
  }

  // Gehört zu jeder Zeichnung: der gewünschte Ast – sonst der nächste sichtbare darüber, sonst die ganze Karte.
  // whole: die Sicht der ganzen Karte (model/viewtree.js). → der Ast, den die Karte bisher zeigte
  function settleFocus(tree, whole) {
    const focusBefore = state.focusKey;
    if (focusWish === tree.rootKey) { // die Wurzel ist die ganze Karte
      focusWish = null;
      writeFocusAddress(null, 'replace');
    }
    state.focusKey = resolveFocus(tree, focusWish, { visible: (key) => whole.has(key) });
    if (focusBroken || (focusWish ?? null) !== state.focusKey) {
      notice.show('focus-gone', t(state.focusKey ? 'focus.gone_up' : 'focus.gone_all'), 'info', { closable: true });
      focusBroken = false;
      focusWish = state.focusKey;
      writeFocusAddress(state.focusKey, 'replace');
    }
    if (state.focusKey !== focusBefore) state.focusSides = new Map();
    return focusBefore;
  }

  // Neue Tickets tragen nach dem Speichern ihre Nummer: Der Fokus auf einem solchen Ast zieht mit.
  function focusRenamed(renamed) {
    if (state.focusKey != null && renamed[state.focusKey]) state.focusKey = renamed[state.focusKey];
    if (focusWish != null && renamed[focusWish]) {
      focusWish = renamed[focusWish];
      writeFocusAddress(focusWish, 'replace');
    }
    state.focusSides = new Map([...state.focusSides].map(([key, side]) => [renamed[key] ?? key, side]));
  }

  return { setFocus, withinBranch, focusPath, settleFocus, focusRenamed };
}
