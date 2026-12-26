// Speichern und was dazugehört: die Änderungen nach Redmine schreiben und sagen, was daraus wurde, die Liste der
// ungespeicherten Änderungen (ui/pending.js). Was gespeichert wird und was danach gilt, entscheidet app/controller.js;
// um den Entwurf im Browser kümmert sich app/drafts.js.
//
// createSaving({ state, sidebar, pending, scene, viewport, notice, locale, focusMap, covered,
//                revealNode, showNode, withinBranch, setFocus, refreshToolbar, refreshSidebar,
//                forgetDetailFailure, forgetValueFailure }) →
//   save()                  schreibt alle Änderungen nach Redmine und meldet, was daraus wurde
//   refreshPending()        zeichnet die Änderungsliste neu, wenn sie offen ist
//   togglePending()         öffnet oder schließt sie (Schaltfläche „Änderungen“)
//   closePending()          schließt sie (ihr ×)
//   discardChange(change)   verwirft eine Änderung
//   keepMine(key)           Strittiges: Die eigene Änderung gilt
//   takeTheirs(key)         Strittiges: Der Stand aus Redmine gilt
//   showChange(key)         zeigt den Knoten einer Änderung – auch wenn er außerhalb des gezeigten Asts liegt
//   showWaiting()           zeigt, dass Redmine noch arbeitet und die Karte wartet – oder nimmt den Hinweis weg
//   openPending()           öffnet die Änderungsliste
//   revealShown()           holt ins Bild, was das letzte Nachsehen ungefragt in die Karte brachte
//   showLost(lost, from)    sagt, welchen Umzügen ein neuer Stand das Ziel genommen hat
// state (nur lesen): controller, editor, lastLayout, focusKey
// forgetDetailFailure(), forgetValueFailure(): vergessen, dass eine Auskunft nicht zu laden war (app/details.js,
//   app/values.js) → ob eines vermerkt war.
// from: die Steuerung, die den Verlust meldet – beim Laden steht sie noch nicht in state.controller.
import { ApiError } from '../api.js';
import { t } from '../i18n.js';
import { allWell, describeChange, describeHeld, describeLost, describeSaved, describeTickets } from '../model/describe.js';
import { choiceLabel } from '../model/fields.js';
import { SUCCESS_NOTICE_MS } from './constants.js';

export function createSaving({
  state, sidebar, pending, scene, viewport, notice, locale, focusMap, covered,
  revealNode, showNode, withinBranch, setFocus, refreshToolbar, refreshSidebar,
  forgetDetailFailure, forgetValueFailure,
}) {
  // Auf die Änderungsliste verweist eine Meldung nur, wenn dort ein Grund steht; sonst nennt ihn der Hinweis daneben.
  const listed = () => state.controller.pending().some((change) => change.held);

  // Schreibt alle Änderungen nach Redmine und meldet, was daraus wurde.
  async function save() {
    if (!state.controller || state.controller.busy) return;
    state.editor?.commit(); // eine offene Eingabe gehört dazu
    sidebar.flush();  // ebenso, was in der Seitenleiste gerade getippt ist
    if (!state.controller.can.save().ok) return;
    notice.hide('save');
    notice.hide('draft-stale'); // was beim Wiederherstellen vom letzten Speichern zu sagen war, ist jetzt überholt
    const summary = await state.controller.save();
    revealShown();
    if (!state.controller.outcomeOpen) notice.hide('draft-doubt'); // nachgesehen ist jetzt
    if (summary.status === 'saved') {
      // Der Server ist wieder erreichbar: Was vorher nicht zu laden war, wird neu versucht.
      const details = forgetDetailFailure();
      const values = forgetValueFailure();
      if (details || values) refreshSidebar();
      const parts = describeSaved(summary, { reasons: listed(), t });
      const clean = allWell(summary);
      if (parts.length) notice.show('save', parts.join(' '), clean ? 'info' : 'error', { timeout: clean ? SUCCESS_NOTICE_MS : 0, closable: !clean });
      if (summary.failed && state.controller.pending().length) openPending(); // nur, wenn es noch etwas zu entscheiden gibt
    } else if (summary.status === 'settled') {
      // Nach einem Verbindungsabbruch nur nachgesehen: Alles stand schon in Redmine – es sei denn, das Nachsehen
      // hatte etwas zu melden (etwa: ein angekommener Umzug lässt sich nicht zurücknehmen). Dann steht der Hinweis daneben.
      // Blieb dabei nur etwas offen (unsure), behauptet die Meldung weder das eine noch das andere. Hat der Server gesagt,
      // dass von dem letzten Speichern nichts kam (answer), stand dort auch nicht „alles schon“.
      const look = state.controller.lastLook;
      const plain = look.answer ? 'save_settled_void' : 'save_settled';
      notice.show('save', t(look.unsure ? 'save_settled_unsure' : look.noted ? 'save_settled_noted' : plain), 'info', { timeout: SUCCESS_NOTICE_MS });
    } else if (summary.status === 'looked') {
      // Nachgesehen, aber es bleibt etwas zu entscheiden: sagen und zeigen, statt zu schweigen.
      notice.show('save', t('save_looked'), 'info', { closable: true });
      openPending();
    } else if (summary.status === 'failed' && summary.layout === 'failed' && describeTickets(summary, { reasons: listed(), t }).length) {
      // Die Tickets sind gespeichert; nur die Anordnung kam nicht an und wartet weiter. Ist offen, ob sie ankam
      // (die Antwort fehlt, und auch das Nachsehen scheiterte), sagt die Meldung das, statt „nicht gespeichert“ zu behaupten.
      // Hat die Karte nachgesehen, kann ein Teil angekommen sein: Dann steht zum Speichern da, was fehlt. „Nicht
      // gespeichert“ heißt es nur, wenn der Server sicher abgelehnt hat.
      const refused = summary.error instanceof ApiError && summary.error.definite;
      const layoutText = state.controller.outcomeOpen ? t('save_layout_unsettled')
        : refused ? t('save_layout_failed', { reason: layoutErrorText(summary.error) }) : t('save_layout_settled');
      const text = [...describeTickets(summary, { reasons: listed(), t }), layoutText].join(' ');
      notice.show('save', text, 'error', { closable: true });
      if (summary.failed && state.controller.pending().length) openPending(); // nur, wenn es noch etwas zu entscheiden gibt
    } else if (summary.status === 'failed') {
      // Frühere Portionen sind gespeichert, auch wenn eine spätere scheiterte.
      notice.show('save', [...describeTickets(summary, { reasons: listed(), t }), saveErrorText(summary.error)].join(' '), 'error', { closable: true });
    }
    focusMap();
  }

  function showWaiting() {
    const waiting = state.controller?.waiting;
    if (!waiting) notice.hide('save-wait');
    else notice.show('save-wait', t(waiting === 'busy' ? 'save_waiting' : 'save_asking'), 'info', { rank: 2, actions: [{ name: 'stop-waiting', label: t('save_waiting_stop'), onClick: () => state.controller.stopWaiting() }] });
  }

  // Warum die Anordnung nicht ankam, in wenigen Worten.
  function layoutErrorText(error) {
    const kind = error instanceof ApiError ? error.kind : 'network';
    if (kind === 'invalid') return error.message;
    return t(`layout_reason_${['auth', 'forbidden', 'taken'].includes(kind) ? kind : kind === 'superseded' ? 'taken' : 'network'}`);
  }

  function saveErrorText(error) {
    if (!(error instanceof ApiError)) return t('save_error_unsettled');
    if (error.kind === 'invalid') return t('save_error_invalid', { message: error.message });
    if (error.definite) return t(`save_error_${error.kind}`);
    // Nachsehen wollte die Karte, aber Redmine arbeitet noch am letzten Speichern: Es ist nichts gesendet und nichts übernommen.
    // Ebenso, wenn die Person das Nachsehen abgebrochen hat.
    if (error.kind === 'busy' || error.kind === 'stopped') return t(`save_error_${error.kind}`);
    // Ausgang offen: Entweder hat die Karte schon nachgesehen, oder sie tut es beim nächsten Speichern –
    // etwa weil Redmine eben noch daran arbeitete.
    // Auf die Änderungsliste verweist sie nur, wenn dort noch etwas steht.
    if (!state.controller.outcomeOpen) return t(state.controller.pending().length ? 'save_error_settled' : 'save_error_settled_none');
    return t(state.controller.lookError?.kind === 'busy' ? 'save_error_unsettled_busy' : 'save_error_unsettled');
  }

  // Holt ins Bild, was das letzte Nachsehen ungefragt in die Karte brachte und dafür gewählt hat
  // (ein wieder entferntes neues Ticket, das doch angelegt war – der Hinweis daneben nennt es).
  function revealShown() {
    const key = state.controller.lastLook.shown;
    if (key && state.lastLayout?.boxes.has(key)) revealNode(key);
  }

  function openPending() {
    pending.setOpen(true);
    refreshPending();
    refreshToolbar();
  }

  const formatTime = (value) => new Date(value).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });

  function refreshPending() {
    if (!pending.open) return;
    // Beschriftungen von Auswahlwerten benutzerdefinierter Felder kennt nur die Auskunft je Ticket.
    const labelOf = (key, field, value) => choiceLabel(state.controller.detailOf(key), field, value);
    const ctx = { tree: state.controller.tree, payload: state.controller.payload, t, formatTime, choiceLabel: labelOf };
    pending.render(state.controller.pending().map((change) => ({
      change,
      lines: describeChange(change, ctx),
      held: describeHeld(change.held, { ...ctx, key: change.key }),
      canDiscard: state.controller.can.discard(change),
      canTheirs: change.held && change.key ? state.controller.can.resolveTheirs(change.key) : { ok: true },
    })), { busy: state.controller.busy });
  }

  function togglePending() {
    pending.setOpen(!pending.open);
    if (state.controller) {
      refreshPending();
      refreshToolbar();
    }
  }

  function closePending() {
    pending.setOpen(false);
    if (state.controller) refreshToolbar();
    focusMap();
  }

  const discardChange = (change) => state.controller?.discard(change);
  const keepMine = (key) => state.controller?.resolveMine(key);
  const takeTheirs = (key) => state.controller?.resolveTheirs(key);

  function showChange(key) {
    if (!state.controller) return;
    if (state.focusKey != null && !withinBranch(key, state.focusKey)) setFocus(null); // liegt außerhalb des gezeigten Asts
    showNode(key);
    const rect = scene.rectOf(key);
    if (rect) viewport.reveal(rect, 60, covered());
  }

  // Ein neuer Stand hat Umzügen das Ziel genommen: sagen, statt sie still fallen zu lassen.
  function showLost(lost, from) {
    const lines = describeLost(lost, { tree: from.tree, payload: from.payload, t });
    if (lines.length) notice.show('lost', lines.join(' '), 'info', { closable: true });
  }

  return {
    save, refreshPending, togglePending, closePending, discardChange, keepMine, takeTheirs, showChange,
    showLost, showWaiting, openPending, revealShown,
  };
}
