// Änderungsliste: was beim Speichern geschieht und was beim letzten
// Speichern nicht durchging. Rechts über der Karte, auf Wunsch eingeblendet.
import { el } from './dom.js';
import { t } from '../i18n.js';

// handlers: { onDiscard(change), onMine(key), onTheirs(key), onPick(key), onClose() }
export function createPendingPanel(stage, handlers) {
  const title = el('h3', { class: 'wbs-pending-title' });
  const list = el('ul', { class: 'wbs-changes' });
  const empty = el('p', { class: 'wbs-pending-empty', text: t('changes_empty') });
  const close = el('button', { type: 'button', name: 'close', class: 'wbs-icon-button', title: t('changes_close'), 'aria-label': t('changes_close'), text: '×', onclick: () => handlers.onClose() });
  const panel = el('aside', { class: 'wbs-pending', hidden: true, 'aria-label': t('changes_title') }, [
    el('div', { class: 'wbs-pending-head' }, [title, close]),
    empty,
    list,
  ]);
  // Klicks und Mausrad in der Liste sollen die Karte nicht bewegen.
  for (const type of ['pointerdown', 'wheel']) panel.addEventListener(type, (event) => event.stopPropagation());
  stage.append(panel);

  const action = (name, label, onclick, hint) => el('button', { type: 'button', name, text: label, title: hint, onclick });

  function entryEl(entry, busy) {
    const pick = entry.change.key ? () => handlers.onPick(entry.change.key) : undefined; // die Anordnung gehört zu keinem Knoten
    // Zeilen, die zu einem Knoten führen, sind Schaltflächen: mit Tab erreichbar, mit Enter bedienbar.
    const lines = entry.lines.map((line) => (pick
      ? el('button', { type: 'button', class: 'wbs-change-line', title: t('changes_pick_hint'), text: line, onclick: pick })
      : el('div', { class: 'wbs-change-line wbs-change-plain', text: line })));
    const buttons = [];
    let heldBox = null;
    if (entry.held) {
      const conflict = entry.held.kind === 'conflict';
      const isDelete = entry.change.kind === 'delete';
      if (conflict) {
        buttons.push(
          action('mine', t(isDelete ? 'resolve_delete' : 'resolve_mine'), () => handlers.onMine(entry.change.key)),
          action('theirs', t(isDelete ? 'resolve_keep' : 'resolve_theirs'), () => handlers.onTheirs(entry.change.key),
            entry.canTheirs.ok ? undefined : t(entry.canTheirs.reason)),
        );
        buttons.at(-1).disabled = !entry.canTheirs.ok;
      }
      heldBox = el('div', { class: `wbs-held-box wbs-held-${entry.held.kind}` }, [
        el('strong', { text: entry.held.title }),
        ...entry.held.lines.map((line) => el('div', { class: 'wbs-held-line', text: line })),
      ]);
    }
    const discard = action('discard', t('discard'), () => handlers.onDiscard(entry.change), entry.canDiscard.ok ? t('discard_hint') : t(entry.canDiscard.reason));
    discard.disabled = !entry.canDiscard.ok;
    buttons.push(discard);
    for (const item of buttons) if (busy) item.disabled = true;
    return el('li', { class: `wbs-change wbs-change-${entry.change.kind}${entry.held ? ' wbs-change-held' : ''}`, 'data-key': entry.change.key ?? '' }, [
      ...lines, heldBox, el('div', { class: 'wbs-change-buttons' }, buttons),
    ]);
  }

  let drawn = null; // was zuletzt gezeichnet wurde

  return {
    get open() { return !panel.hidden; },
    setOpen(value) { panel.hidden = !value; },
    // entries: [{ change, lines: [text], held: { kind, title, lines } | null, canDiscard: { ok, reason }, canTheirs: { ok, reason } }]
    // Was nicht gespeichert werden konnte, steht oben.
    render(entries, { busy = false } = {}) {
      const ordered = [...entries.filter((entry) => entry.held), ...entries.filter((entry) => !entry.held)];
      // Unverändertes bleibt stehen: Die Karte zeichnet oft neu (Auswahl, eintreffende
      // Auskunft), und ein Neuaufbau nähme der Liste jedes Mal den Tastaturfokus.
      const signature = JSON.stringify([ordered, busy]);
      if (signature === drawn) return;
      drawn = signature;
      title.textContent = entries.length ? `${t('changes_title')} (${entries.length})` : t('changes_title');
      empty.hidden = entries.length > 0;
      list.replaceChildren(...ordered.map((entry) => entryEl(entry, busy)));
    },
  };
}
