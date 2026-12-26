// Suche und Filter und die Hinweise, die daraus folgen: zum nächsten Treffer springen, den Filter setzen,
// der Filterleiste sagen, was es zu wählen gibt, und über der Karte erklären, warum sie leer ist oder was
// die Ladegrenze weglässt.
//
// createFindFilter({ state, toolbar, notice, queryHits, locale, render, persist, showNode, revealNode }) →
//   setFindText(text)             der Suchtext hat sich geändert
//   gotoHit(step)                 springt zum nächsten (+1) oder vorigen (−1) Treffer der Suche
//   setFilter(next)               setzt den Filter und zeichnet neu
//   reapplyFilter()               „nur Treffer“ neu anwenden: bestimmt neu, was gezeigt wird
//   setShowClosed(value)          der Schalter „Erledigte zeigen“
//   queryChanged(change)          die Treffer der gewählten Abfrage sind da oder haben sich geändert (Rückruf von queryHits)
//   matchContext()                → woran sich bemisst, was zum Filter passt (für model/filter.js)
//   refreshFilter(base, context)  beim Zeichnen: Auswahlwerte und Zähler der Filterleiste
//   updateHints(shown)            beim Zeichnen: die Hinweise über der Karte
//   refreshLimit()                der Hinweis zur Ladegrenze, nach dem Laden und nach jedem Speichern
// state: liest controller, mapView, hits, focusKey, groupBy; schreibt filter, keep, showClosed, findText, currentHit
// queryHits: die Treffer der gewählten Abfrage (state/queryhits.js).
import { t } from '../i18n.js';
import { matchContext as contextFrom, matches } from '../model/filter.js';
import { closedFilterHint, emptyHint, limitHint, showsClosedForFilter } from '../model/hints.js';
import { SUCCESS_NOTICE_MS } from './constants.js';

export function createFindFilter({ state, toolbar, notice, queryHits, locale, render, persist, showNode, revealNode }) {
  // Was zum Filter passt, hängt an den Warnungen, der angemeldeten Person und den Treffern der Abfrage.
  function matchContext() {
    return contextFrom({ warnings: state.controller.warnings(), payload: state.controller.payload, queryIds: queryHits.ids });
  }

  function setFindText(text) {
    state.findText = text;
    state.currentHit = null;
    if (state.controller) render();
  }

  // Springt zum nächsten (+1) oder vorigen (−1) Treffer: klappt auf, was ihn verdeckt, wählt ihn und holt ihn ins Bild.
  function gotoHit(step) {
    if (!state.controller || !state.hits.length) return;
    const at = state.currentHit == null ? -1 : state.hits.indexOf(state.currentHit);
    const next = at < 0 ? (step > 0 ? 0 : state.hits.length - 1) : (at + step + state.hits.length) % state.hits.length;
    state.currentHit = state.hits[next];
    showNode(state.currentHit); // zeichnet neu
    revealNode(state.currentHit);
  }

  function setFilter(next) {
    const before = state.filter;
    state.filter = { ...next };
    state.keep = null;
    if (!state.controller) return;
    // Erledigte Tickets muss man sehen, um nach ihnen zu filtern.
    if (showsClosedForFilter({ status: state.filter.status, before: before.status, showClosed: state.showClosed, closedLoaded: !state.controller.payload.closed_excluded })) {
      state.showClosed = true;
      toolbar.setShowClosed(true);
      notice.show('filter-closed', t('filter.shows_closed'), 'info', { timeout: SUCCESS_NOTICE_MS, closable: true });
      state.controller.setShowClosed(true); // zeichnet neu
    }
    render();
    persist();
  }

  function reapplyFilter() {
    state.keep = null;     // die Menge der gezeigten Tickets neu bestimmen
    queryHits.refresh(); // und die Abfrage neu auswerten
    if (state.controller) render();
  }

  const byLabel = (a, b) => a.label.localeCompare(b.label, locale, { numeric: true });
  function refreshFilter(base, context) {
    const { payload } = state.controller;
    const present = { assignee: new Set(), version: new Set() };
    let total = 0;
    let shown = 0;
    for (const key of base.keys()) {
      const node = base.node(key);
      if (node.kind !== 'issue') continue;
      total += 1;
      if (matches(node, state.filter, context)) shown += 1;
      if (node.data.assigned_to_id != null) present.assignee.add(node.data.assigned_to_id);
      if (node.data.fixed_version_id != null) present.version.add(node.data.fixed_version_id);
    }
    // Ein gewählter Wert bleibt wählbar, auch wenn ihn gerade kein Ticket mehr trägt.
    if (Number.isInteger(state.filter.assignee)) present.assignee.add(state.filter.assignee);
    if (Number.isInteger(state.filter.version)) present.version.add(state.filter.version);
    const named = (table, ids) => [...ids].map((id) => ({ value: id, label: table?.[id]?.name ?? `#${id}` })).sort(byLabel);
    const all = (table) => Object.entries(table ?? {}).map(([id, item]) => ({ value: Number(id), label: item.name }));
    toolbar.filter.setState({
      filter: state.filter,
      options: {
        assignee: named(payload.users, present.assignee),
        version: named(payload.versions, present.version),
        tracker: all(payload.trackers).sort(byLabel),
        priority: all(payload.priorities),
        query: (payload.queries ?? []).map((query) => ({ value: query.id, label: query.name })),
      },
      shown,
      total,
      queryState: queryHits.state,
      // Unter „nur Treffer“ stehen Tickets, die nicht (mehr) passen.
      stale: Boolean(state.keep) && [...state.keep.set].some((key) => state.mapView.has(key) && !matches(state.mapView.node(key), state.filter, context)),
    });
  }

  function updateHints(shown) {
    const { tree, collapsed } = state.controller;
    // Sucht der Filter erledigte Tickets, die die Karte nicht zeigt, sagt er das – mit dem Schalter dazu.
    const closedHint = closedFilterHint({ status: state.filter.status, showClosed: state.showClosed, closedLoaded: !state.controller.payload.closed_excluded });
    if (closedHint === 'filter.closed_hidden') {
      notice.show('filter-closed-hidden', t(closedHint), 'info', {
        actions: [{ name: 'show-closed', label: t('show_closed'), onClick: () => turnOnClosed() }],
      });
    } else if (closedHint) notice.show('filter-closed-hidden', t(closedHint));
    else notice.hide('filter-closed-hidden');
    const hint = emptyHint({
      total: tree.nodes.size, shown, canEdit: state.controller.canEdit, focused: state.focusKey != null,
      rootCollapsed: collapsed.has(tree.rootKey), grouped: state.groupBy != null,
      onlyHits: Boolean(state.keep), queryState: queryHits.state, filterSays: closedHint != null,
    });
    if (hint) notice.show('empty', t(hint));
    else notice.hide('empty');
  }

  function queryChanged({ first }) {
    if (first) state.keep = null; // erst jetzt steht fest, was passt
    render();
  }

  function setShowClosed(value) {
    state.showClosed = value;
    state.keep = null; // andere Tickets sind sichtbar: „nur Treffer“ gilt neu
    if (state.controller) state.controller.setShowClosed(value);
    else persist();
  }

  function turnOnClosed() {
    if (!state.controller || state.showClosed) return;
    state.showClosed = true;
    state.keep = null; // andere Tickets sind sichtbar: „nur Treffer“ gilt neu
    toolbar.setShowClosed(true);
    state.controller.setShowClosed(true); // zeichnet neu
  }

  // Die Ladegrenze – beim Laden und wieder, wenn ein Speichern neue Daten gebracht hat: Der Hinweis sagt,
  // was fehlt, und „Erledigte zeigen“ ruht, wo erledigte Tickets nicht geladen sind.
  let limitShown = null;
  function refreshLimit() {
    const hint = limitHint(state.controller.payload);
    const signature = JSON.stringify(hint);
    if (signature === limitShown) return;
    limitShown = signature;
    if (hint) notice.show('limit', t(hint.key, hint.vars));
    else notice.hide('limit');
    toolbar.setClosedAvailable(!state.controller.payload.closed_excluded);
  }

  return {
    setFindText, gotoHit, setFilter, reapplyFilter, setShowClosed, queryChanged, matchContext, refreshFilter, updateHints, refreshLimit,
  };
}
