// Die Seitenleiste mit den Details der Auswahl: auf und zu, zeichnen und nachladen, was ihr noch fehlt, und
// was aus ihren Eingaben wird – eine Änderung der Karte oder ein Kommentar in Redmine. Die Leiste selbst ist
// ui/sidebar.js, was sie zeigt, bestimmt view/panel.js.
//
// createDetails({ state, open, sidebar, toolbar, scene, viewport, notice, locale, covered, persist, pick,
//                 revealNode, focusMap }) →
//   toggleDetails()                    öffnet oder schließt die Seitenleiste → true
//   refreshSidebar()                   zeichnet sie für die Auswahl und lädt nach, was ihr noch fehlt
//   setFromPanel(keys, field, value)   → { ok, text }: eine Eingabe wird zur Änderung – oder nennt, warum nicht
//   sendComment(key, text)             → Promise<{ ok, text }>: schreibt einen Kommentar nach Redmine
//   commentLost(key, reason)           ein Kommentar scheiterte, während ein anderes Ticket gewählt war
//   retryDetails()                     die Auskunft war nicht zu laden: noch einmal versuchen
//   forgetDetailFailure()              der Server ist wieder erreichbar: Das Scheitern gilt nicht mehr → ob eines vermerkt war
// state: liest controller, lastLayout; schreibt detailsChosen
// open: ob die Leiste zu Beginn offen ist. main.js bestimmt das, bevor die Karte aufgebaut ist, und hat Leiste
//   und Werkzeugleiste schon danach gestellt.
// covered(): was auf der Fläche liegt (app/stage.js). persist(): merkt sich die Ansicht.
import { ApiError } from '../api.js';
import { t } from '../i18n.js';
import { titleOf } from '../model/names.js';
import { panelModel } from '../view/panel.js';
import { BUSY } from './constants.js';

export function createDetails({
  state, open, sidebar, toolbar, scene, viewport, notice, locale, covered, persist, pick, revealNode, focusMap,
}) {
  let detailsOpen = open;
  let detailFailure = null; // { keys }: Für diese Auswahl ist das Laden der Auskunft gescheitert
  let detailLoading = null; // was gerade geladen wird, und der wievielte Versuch
  let detailTimer = null;

  function toggleDetails() {
    detailsOpen = !detailsOpen;
    state.detailsChosen = detailsOpen;
    sidebar.setOpen(detailsOpen);
    toolbar.setDetails(detailsOpen);
    persist();
    refreshSidebar();
    // Die Fläche ist jetzt schmaler oder breiter: Der gewählte Knoten bleibt im Bild.
    const key = state.controller?.selection;
    const rect = key ? scene.rectOf(key) : null;
    if (rect) viewport.reveal(rect, 40, covered());
    return true;
  }

  // Zeichnet die Seitenleiste für die Auswahl und lädt nach, was ihr noch fehlt.
  function refreshSidebar() {
    if (!detailsOpen) return;
    const model = state.controller ? panelModel(state.controller, { t, failure: detailFailure, locale }) : { kind: 'none' };
    sidebar.render(model);
    if (model.need) loadDetailsSoon(model.need);
    // Nichts mehr offen: Die nächste Nachfrage zu dieser Auswahl (etwa nach einem
    // Trackerwechsel) zählt wieder als erster Versuch.
    else if (detailLoading && !detailLoading.running) detailLoading = null;
  }

  // Lädt die Auskunft kurz verzögert, damit schnelles Durchwählen nicht je Knoten eine Anfrage auslöst.
  function loadDetailsSoon(need) {
    const signature = `${need.keys.join(',')}|${need.history}`;
    if (detailLoading?.signature === signature && detailLoading.running) return;
    const tries = detailLoading?.signature === signature ? detailLoading.tries + 1 : 1;
    if (tries > 3) { // die Antwort kam, half aber nicht: nicht endlos fragen
      detailLoading = null;
      detailFailure = { keys: need.keys };
      refreshSidebar();
      return;
    }
    const mine = { signature, tries, running: true };
    detailLoading = mine;
    clearTimeout(detailTimer);
    detailTimer = setTimeout(async () => {
      let failed = null;
      try {
        await state.controller.ensureDetails(need.keys, { history: need.history });
        if (detailFailure) detailFailure = null;
      } catch (error) {
        failed = error instanceof ApiError ? error.kind : 'network';
      }
      mine.running = false;
      if (detailLoading !== mine) return; // inzwischen ist etwas anderes gewählt
      if (failed) {
        detailLoading = null;
        detailFailure = { keys: need.keys, kind: failed };
      }
      refreshSidebar();
    }, 120);
  }

  // Eine Eingabe aus der Seitenleiste wird zur Änderung – oder nennt, warum nicht.
  function setFromPanel(keys, field, value) {
    if (!state.controller) return { ok: false, text: '' };
    if (state.controller.busy) return { ok: false, text: t(BUSY.reason) };
    const verdict = state.controller.can.setField(keys, field, value);
    if (!verdict.ok) return { ok: false, text: t(verdict.reason) };
    state.controller.setField(keys, field, value);
    return { ok: true };
  }

  async function sendComment(key, text) {
    try {
      await state.controller.comment(key, text);
      return { ok: true };
    } catch (error) {
      const kind = error instanceof ApiError ? error.kind : 'network';
      if (kind === 'invalid' && error.message) return { ok: false, text: error.message };
      if (['auth', 'forbidden', 'gone'].includes(kind)) return { ok: false, text: t(`comment_error_${kind}`) };
      // Fehlt nur die Antwort, kann der Kommentar gespeichert sein: „Bitte noch einmal“ legte ihn dann doppelt an.
      return { ok: false, text: t(error instanceof ApiError && error.definite ? 'comment_error_network' : 'comment_error_open') };
    }
  }

  // Der Kommentar scheiterte, während ein anderes Ticket gewählt war: Die Karte sagt es und führt zurück.
  function commentLost(key, reason) {
    const node = state.controller?.tree.nodes.get(key);
    if (!node) return;
    notice.show('comment-lost', t('comment_lost', { ticket: titleOf(node).trim(), reason }), 'error', {
      closable: true,
      actions: [{
        name: 'show-ticket',
        label: t('comment_lost_show'),
        onClick: () => {
          notice.hide('comment-lost');
          if (!state.controller.tree.nodes.has(key)) return;
          if (!detailsOpen) toggleDetails();
          pick(key);
          if (state.lastLayout?.boxes.has(key)) revealNode(key);
          focusMap();
        },
      }],
    });
  }

  function retryDetails() {
    detailFailure = null;
    refreshSidebar();
  }

  function forgetDetailFailure() {
    const failed = Boolean(detailFailure);
    detailFailure = null;
    return failed;
  }

  return { toggleDetails, refreshSidebar, setFromPanel, sendComment, commentLost, retryDetails, forgetDetailFailure };
}
