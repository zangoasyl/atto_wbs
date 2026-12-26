// Der Hinweis über einer Karte, in der nur die Mitte steht.

// Liefert den Schlüssel des Hinweistexts oder null, wenn keiner nötig ist.
//   total          Knoten der Karte samt Mitte
//   shown          gezeigte Knoten samt Mitte (ohne Gruppenknoten)
//   rootCollapsed  die Mitte ist zugeklappt – dann fehlen die Tickets mit Absicht
//   onlyHits       ein Filter mit „nur Treffer“ ist aktiv
//   queryState     Stand der gespeicherten Abfrage des Filters: 'idle' | 'loading' | 'failed' | 'gone'
//   filterSays     der Filter nennt schon selbst, warum nichts passt (closedFilterHint)
export function emptyHint({ total, shown, canEdit, focused, rootCollapsed, grouped, onlyHits, queryState, filterSays = false }) {
  if (total <= 1) return canEdit ? 'empty_editable' : 'empty';
  if (shown !== 1 || focused || (rootCollapsed && !grouped)) return null;
  // Lädt die Abfrage noch oder ist sie gescheitert, sagt der Filter das selbst.
  if (onlyHits) return queryState === 'idle' && !filterSays ? 'filter_empty' : null;
  return 'all_closed';
}

// Der Filter sucht erledigte Tickets, die Karte zeigt aber keine: Dann passt nichts – in beiden
// Arten des Filters, und unter „hervorheben“ sähe man es sonst nicht.
//   status        Status-Kriterium des Filters
//   showClosed    „Erledigte zeigen“ ist an
//   closedLoaded  die Karte hat erledigte Tickets geladen (über der Ladegrenze nicht)
// → null | 'filter.closed_hidden' („Erledigte zeigen“ hilft) | 'filter.closed_unloaded'
export function closedFilterHint({ status, showClosed, closedLoaded }) {
  if (status !== 'closed') return null;
  if (!closedLoaded) return 'filter.closed_unloaded';
  return showClosed ? null : 'filter.closed_hidden';
}

// Die Ladegrenze: was der Karte fehlt, als Schlüssel des Hinweistexts mit seinen Angaben – oder null.
//   truncated        selbst die offenen Tickets sind abgeschnitten
//   closed_excluded  es fehlen nur die erledigten
export function limitHint(payload) {
  if (payload.truncated) return { key: 'truncated', vars: { count: payload.issues.length } };
  return payload.closed_excluded ? { key: 'closed_excluded', vars: {} } : null;
}

// Tab (Unteraufgabe) und Enter (Geschwister) legen an – oder sagen, warum nicht.
// → { ok: true } | { ok: false, reason } | null: Die Taste gehört dem Browser.
// Dem Browser gehört sie, wenn nichts gewählt ist – und Tab auch dann, wenn die Person in dieser Karte
// nirgends anlegen darf: Für sie nennt die Taste nie etwas Nützliches, und die Karte hielte sie nur fest.
// verdict: was die Regeln des Baums zum gewählten Knoten sagen (für einen Gruppenknoten: nichts).
export function createKeyVerdict({ sibling, selected, many, grouped, busy, mayCreate, atFocusRoot, verdict }) {
  if (!selected) return null;
  if (!mayCreate && !sibling) return null;
  if (many) return { ok: false, reason: 'rules.many_selected' };
  if (grouped) return { ok: false, reason: 'rules.grouped' };
  if (busy) return { ok: false, reason: 'rules.busy' };
  if (sibling && atFocusRoot) return { ok: false, reason: 'rules.focus_root' };
  return verdict ?? { ok: true };
}

// Wer neu nach erledigten Tickets filtert, muss sie sehen: Die Karte schaltet „Erledigte zeigen“ dann
// selbst ein – außer sie hat die erledigten gar nicht geladen (zu groß); dort sagt es der Filter-Hinweis.
export function showsClosedForFilter({ status, before, showClosed, closedLoaded }) {
  return status === 'closed' && before !== 'closed' && !showClosed && Boolean(closedLoaded);
}
