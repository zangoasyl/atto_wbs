// Der Entwurf im Browser, wie eine Person ihn erlebt: Was ungespeichert ist, liegt dort bereit; nach dem Neuladen wird es
// angeboten; und hat ein anderer Tab es übernommen, sagt die Karte es. Wem ein Entwurf gehört, regelt state/draftbox.js,
// was beim Wiederherstellen gilt, app/controller.js. Dazu gehört auch das Verlassen der Seite: die Rückfrage des Browsers
// und dass danach nichts weiterläuft.
//
// createDrafts({ state, sidebar, notice, locale, viewId, safeStorage, focusMap, openPending, revealShown }) →
//   keepDraft()    legt den ungespeicherten Stand im Browser ab – oder räumt ihn weg → ob alles Ungespeicherte dort liegt
//   sending()      gleich geht eine Anfrage zum Speichern hinaus: legt den Entwurf mit dem Vermerk dazu ab
//                  → Promise; false, wenn ein anderer Tab diese Änderungen übernommen hat (dann geht sie nicht hinaus)
//   offerDraft()   bietet an, was von einem früheren Besuch der Karte liegen blieb: eines nach dem anderen, das Jüngste
//                  zuerst – das nächste, sobald hier nichts Ungespeichertes mehr da ist. Bis zur Entscheidung ist das Bearbeiten gesperrt → Promise, erfüllt, sobald das Angebot steht
//   reloadPage()   lädt die Seite neu; was ungespeichert ist, liegt als Entwurf bereit
// state (nur lesen): controller, editor
// openPending(), revealShown(): siehe app/saving.js. viewId: unter diesem Namen liegen die Entwürfe im Browser.
// safeStorage(): der Speicher des Browsers, wenn es ihn gibt.
// Beim Erzeugen: hört auf „beforeunload“, „pagehide“, „pageshow“ und „storage“ des Fensters.
import { t } from '../i18n.js';
import { allWell, describeSaved } from '../model/describe.js';
import { isEmpty } from '../model/overlay.js';
import { createDraftBox } from '../state/draftbox.js';
import { SUCCESS_NOTICE_MS } from './constants.js';

// Was der geladene Stand führt (siehe seen in state/draftbox.js).
const seenNow = (payload) => ({ known: payload.issues.map((issue) => issue.id), ...(payload.issue_mark == null ? {} : { issue_mark: payload.issue_mark }) });

export function createDrafts({ state, sidebar, notice, locale, viewId, safeStorage, focusMap, openPending, revealShown }) {
  let quiet = false;      // die Seite lädt gleich neu, und alles Ungespeicherte liegt im Entwurf
  let unkept = false;     // gesagt ist, dass sich nichts ablegen lässt
  let left = [];          // was außer dem angebotenen Entwurf noch liegen geblieben ist und nach ihm drankommt (die Plätze)
  let discarded = false;  // Den übernommenen Entwurf, über den hier noch nicht entschieden ist, hat ein anderer Tab verworfen
  const box = createDraftBox({
    store: safeStorage, viewId, seen: () => seenNow(state.controller.payload), onTaken: () => showTaken(), onDropped: () => keepAgain(),
    connect: () => (window.BroadcastChannel ? new window.BroadcastChannel(`attoWbsDraft:${viewId}`) : null),
    pause: (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); }),
  });

  const timeOf = (draft) => (draft.stamp ? new Date(draft.stamp).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' }) : '?');

  // Legt ab. Nimmt der Browser nichts an, sagt es die Karte einmal – und wieder, wenn es zwischendurch ging.
  function stow() {
    const kept = box.keep({ ...state.controller.draft(), stamp: Date.now() });
    if (kept === 'failed') tellUnkept();
    else tellKept();
    return kept;
  }
  function tellUnkept() {
    if (unkept) return;
    unkept = true;
    notice.show('draft-unkept', t('draft_unkept'), 'info', { closable: true });
  }
  function tellKept() {
    unkept = false;
    notice.hide('draft-unkept');
  }
  // Hier ist nichts mehr offen.
  function clearOwn() {
    box.drop();
    tellKept();
  }

  // Solange die Karte gesperrt ist – über einen Entwurf ist nicht entschieden –, gibt es nichts Neues abzulegen.
  function keepDraft() {
    if (state.controller.locked) return true;
    if (box.check()) showTaken();
    else if (state.controller.dirty) return stow() !== 'failed';
    else {
      clearOwn();
      if (left.length && !state.controller.busy) void offerDraft(left);
    }
    return true;
  }

  // Ein anderer Tab hat den Entwurf von hier verworfen. Hier wird noch daran gearbeitet: Er liegt gleich wieder da.
  function keepAgain() {
    if (state.controller.locked) discarded = true;
    else if (state.controller.dirty) stow();
  }

  async function sending() {
    stow();
    await box.settle(); // sonst sähe er nicht, was ein anderer Tab eben schrieb (siehe state/draftbox.js)
    return !box.check();
  }

  // Ein anderer Tab hat den Entwurf von hier an sich genommen: Speicherten beide, entstünde Neues doppelt. Wer hier noch
  // etwas Ungespeichertes hat, entscheidet ausdrücklich. Ein laufendes Speichern hält vor der nächsten Anfrage an (sending)
  // und kommt danach über keepDraft hierher; ebenso ein Entwurf, der gerade erst zurückkommt (siehe offer).
  function showTaken() {
    if (state.controller.busy || state.controller.locked === 'rules.draft_pending') return;
    state.editor?.commit(); // was gerade getippt ist, gehört dazu
    sidebar.flush();
    if (!state.controller.dirty) {
      clearOwn();
      return;
    }
    state.controller.hold('rules.draft_taken');
    notice.show('draft-taken', t('draft_taken'), 'info', {
      rank: 1,
      actions: [
        { name: 'drop-here', label: t('draft_drop_here'), onClick: () => {
          quiet = true; // im anderen Tab geht es weiter
          window.location.reload();
        } },
        { name: 'keep-here', label: t('draft_keep_here'), onClick: () => {
          notice.hide('draft-taken');
          box.startOver();
          state.controller.release();
          keepDraft();
          focusMap();
        } },
      ],
    });
  }

  function reloadPage() {
    state.editor?.commit();
    sidebar.flush();
    // Ließ sich der Entwurf nicht ablegen oder ist noch etwas halb getippt, fragt der Browser wie sonst.
    quiet = keepDraft() && !state.editor?.dirty && !sidebar.dirty;
    window.location.reload();
  }

  // Gibt es an dem Entwurf etwas zurückzuholen? Auch einer, der nur Plätze, Farben, Symbole oder Rahmen enthält, zählt –
  // und einer, der nur den offenen Ausgang eines Speicherns trägt: Was hinausging, steht vielleicht in Redmine.
  const inDoubt = ({ inDoubt: doubt }) => Boolean(doubt) && (!isEmpty({ edits: {}, deleted: [], ...doubt }) || Boolean(doubt.frames));
  const worthIt = (draft) => !isEmpty(draft.overlay) || inDoubt(draft)
    || ['layout', 'decor', 'frames'].some((part) => Object.keys(draft.overlay[part] ?? {}).length > 0);

  // among: nur diese Plätze – was bis dahin dazukam, hat ein anderer Tab eben erst abgelegt, und dabei stört niemand.
  async function offerDraft(among = null) {
    if (state.controller.locked) return; // da steht schon eines
    left = [];
    const all = box.others().filter(({ draft }) => worthIt(draft));
    // Ein Tab früherer Fassung legte noch einmal ab, was hier längst übernommen ist: Das sagt die Karte, statt es anzubieten.
    for (const { id, draft } of all.filter(({ known }) => known)) {
      box.forget(id);
      notice.show('draft-known', t('draft_known', { time: timeOf(draft) }), 'info', { closable: true });
    }
    const found = all.filter(({ id, known }) => !known && (!among || among.includes(id)));
    if (!found.length) return;
    state.controller.hold('rules.draft_pending');
    const asked = box.living();
    const open = asked && await asked;
    const [first, ...rest] = found.filter(({ id }) => !open?.has(id));
    if (first) {
      left = rest.map(({ id }) => id);
      offer(first);
      return;
    }
    // Wer in einem anderen Tab gerade daran arbeitet, soll es wissen – aber nicht noch einmal dasselbe in der Hand haben.
    state.controller.release();
    if (!among) notice.show('draft-elsewhere', t('draft_elsewhere', { time: timeOf(found[0].draft) }), 'info', { closable: true });
  }

  // Bietet einen Entwurf an. id: sein Platz; null, wenn er schon diesem Tab gehört.
  // reason: Das Wiederherstellen ist gescheitert, und das ist der Grund – dann steht auch der Ausweg da, ungeklärt
  // weiterzuarbeiten.
  function offer({ id, draft, shared = false }, reason = null) {
    let restoring = false;  // ein Klick auf „Wiederherstellen“ läuft noch
    let discarding = false; // währenddessen kam einer auf „Verwerfen“

    // Über diesen Entwurf ist entschieden: Die Karte ist frei, und liegt noch einer da, kommt der dran.
    function next() {
      notice.hide('draft');
      state.controller.release();
      focusMap();
      return offerDraft(left);
    }
    function discard() {
      if (id == null) {
        clearOwn();
        box.unnote();
      }
      const waiting = id == null ? null : box.discard(id);
      return waiting ? waiting.then(next) : next();
    }
    // Es gibt ihn nicht mehr, oder ein anderer Tab hat ihn inzwischen – auch von hier.
    function gone() {
      box.letGo();
      notice.show('draft-stale', t('draft_gone'), 'info', { closable: true });
      return next();
    }
    const mineNow = () => (box.check() || discarded ? null : draft);

    // Bei offenem Ausgang fragt die Karte nach, was angekommen ist. Arbeitet Redmine noch am letzten Speichern oder lässt
    // sich gerade nicht nachsehen, bleibt das Angebot stehen: Am Stand der geladenen Seite gälte Angekommenes als nicht
    // angekommen. Ein weiterer Klick versucht es noch einmal.
    async function restore() {
      if (restoring) return;
      restoring = true;
      const mine = id == null ? mineNow() : await box.claim(id);
      if (!mine) {
        await gone();
        return;
      }
      if (id != null) discarded = false;
      if (box.bare) tellUnkept(); // schon der übernommene passt nicht hinein
      const restored = discarding ? null : await state.controller.restoreDraftSettled(mine);
      if (restored === null) {
        id = null;
        if (discarding) await discard();
        else offer({ id, draft: mine }, state.controller.lookError?.kind ?? 'failed');
        return;
      }
      notice.hide('draft');
      revealShown();
      focusMap();
      await tellRestored();
    }

    const text = reason ? t(`draft_restore_${['busy', 'auth', 'stopped'].includes(reason) ? reason : 'failed'}`)
      // Trägt der Entwurf einen offenen Ausgang, sagt das Angebot es dazu: Wer verwirft, lässt vielleicht etwas in Redmine stehen.
      : [t(inDoubt(draft) && !shared ? 'draft_offer_in_doubt' : 'draft_offer', { time: timeOf(draft) }),
        // Ein Tab mit einer Fassung von damals weiß nichts vom Übernehmen; speichern lässt ihn der Server nicht mehr.
        ...(id === '' ? [t(shared ? 'draft_offer_shared' : 'draft_offer_old')] : [])].join(' ');
    notice.show('draft', text, 'info', {
      rank: 1,
      actions: [
        { name: 'restore', label: t('draft_restore'), onClick: restore },
        ...(reason ? [{ name: 'restore-open', label: t('draft_restore_open'), onClick: () => {
          if (restoring) return null;
          if (!mineNow()) return gone();
          notice.hide('draft');
          state.controller.restoreDraftOpen(draft);
          focusMap();
          notice.show('draft-doubt', t('draft_open'), 'info', { closable: true });
          return null;
        } }] : []),
        { name: 'discard-draft', label: t('draft_discard'), onClick: () => {
          if (!restoring) return discard();
          discarding = true; // das Wiederherstellen fragt gerade nach: Es hört auf, dann wird verworfen
          state.controller.stopWaiting();
          return null;
        } },
      ],
    });
  }

  // Der Entwurf ist wieder in der Karte: sagen, was der Server zu dem letzten Speichern vor dem Neuladen gesagt hat.
  async function tellRestored() {
    const { answer } = state.controller.lastLook;
    const listed = state.controller.pending().some((change) => change.held);
    const result = answer ? describeSaved(answer, { reasons: listed, t }).join(' ') : '';
    const news = answer && (result ? t(answer.lost ? 'draft_answered_partly' : 'draft_answered', { result }) : t('draft_void'));
    // Gingen vor dem Neuladen Beschreibung oder Felder mit offenem Ausgang hinaus, und die Antwort war nicht abzuholen,
    // sieht die Karte gleich nach, was davon in Redmine steht. Gelingt das nicht, bleibt sie ungespeichert, und
    // „Speichern“ sieht nach. Ist dabei die Anmeldung abgelaufen, sagt der Hinweis das: Sonst erführe niemand, dass erst
    // eine neue Anmeldung hilft.
    if (!(await state.controller.lookUp())) {
      notice.show('draft-doubt', t(state.controller.lookError?.kind === 'auth' ? 'draft_in_doubt_auth' : 'draft_in_doubt'), 'info', { closable: true });
    }
    if (state.controller.dirty) {
      if (news) notice.show('draft-stale', news, 'info', { closable: true });
      if (listed) openPending();
      return;
    }
    clearOwn();
    if (answer) {
      const clean = allWell(answer);
      notice.show('draft-stale', `${news} ${t('draft_nothing_left')}`, 'info', { timeout: clean ? SUCCESS_NOTICE_MS : 0, closable: !clean });
    } else {
      const look = state.controller.lastLook;
      notice.show('draft-stale', t(look.unsure ? 'draft_stale_unsure' : look.noted ? 'draft_stale_noted' : 'draft_stale'), 'info', { timeout: SUCCESS_NOTICE_MS });
    }
    await offerDraft(left);
  }

  window.addEventListener('beforeunload', (event) => {
    // Auch halb getippter Text in einer offenen Betreff-Eingabe ginge verloren.
    // … ebenso eine begonnene Beschreibung, ein Feld oder ein ungesendeter Kommentar in der Seitenleiste.
    if (quiet || (!state.controller?.dirty && !state.editor?.dirty && !sidebar.dirty)) return;
    event.preventDefault();
    event.returnValue = ''; // ältere Browser brauchen das für die Rückfrage
  });
  // Wer die Seite verlässt, für den fragt sie nicht weiter nach; der Entwurf weiß, was offen ist. Hebt der Browser sie auf
  // und die Person kommt zurück, geht es weiter – sofern der Entwurf noch ihr gehört.
  window.addEventListener('pagehide', () => {
    state.controller?.setAway(true);
    box.listen(false); // eine offene Leitung hielte den Browser davon ab, die Seite aufzuheben
  });
  window.addEventListener('pageshow', () => {
    quiet = false;
    box.listen(true);
    state.controller?.setAway(false);
    if (state.controller) box.check();
  });
  box.listen(true);
  window.addEventListener('storage', () => { if (state.controller) box.check(); });

  return { keepDraft, sending, offerDraft, reloadPage };
}
