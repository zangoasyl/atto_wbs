// Seitenleiste rechts neben der Karte: Details der Auswahl ansehen und
// ändern, Kommentar sofort speichern. Zeichnet, was view/panel.js liefert.
import { el } from './dom.js';
import { t } from '../i18n.js';
import { createFieldInput } from './fieldinput.js';
import { lockNotes } from '../view/panel.js';

let lockCounter = 0; // für die ids der Hinweise zu gesperrten Feldern

// handlers:
//   onSet(keys, name, value) → { ok: true } | { ok: false, text }
//   onComment(key, text)     → Promise<{ ok: true } | { ok: false, text }>
//   onRetry()                Auskunft erneut laden
//   urlFor(model)            → Adresse des Tickets oder Projekts in Redmine
// locale: die Sprache der Seite, für Datum und Uhrzeit im Verlauf (main.js liest sie einmal und reicht sie)
export function createSidebar(handlers, { locale } = {}) {
  const title = el('h3', { class: 'wbs-sidebar-title' });
  const body = el('div', { class: 'wbs-sidebar-body' });
  const element = el('aside', { class: 'wbs-sidebar', 'aria-label': t('details') }, [
    el('div', { class: 'wbs-sidebar-head' }, [title]),
    body,
  ]);

  let frameKey = null;      // woran sich zeigt, ob alles neu aufgebaut werden muss
  let model = { kind: 'none' };
  let inputs = new Map();   // Feldname → Eingabe
  let parts = {};           // die Blöcke unter den Feldern
  let editing = false;      // Beschreibung wird gerade bearbeitet
  const sending = new Set(); // Tickets, deren Kommentar unterwegs ist
  let commentUi = null;      // das Kommentarfeld, das gerade dasteht: { key, area, error, refresh }
  const drafts = new Map(); // Ticket → begonnener Kommentar
  const failed = new Map(); // Ticket → warum sein letzter Kommentar nicht gespeichert wurde
  // Ticket → getippte, noch nicht übernommene Beschreibung. Sie übersteht den
  // Neuaufbau der Leiste und wird beim Wechsel der Auswahl und vor dem Speichern
  // zur Änderung.
  const descriptions = new Map();
  const asValue = (text) => (text === '' ? null : text.replace(/\r\n/g, '\n'));
  // → { ok } wie onSet; ohne Entwurf ist nichts zu tun.
  function commitDescription(key) {
    if (!descriptions.has(key)) return { ok: true };
    const verdict = handlers.onSet([key], 'description', asValue(descriptions.get(key)));
    if (verdict.ok) descriptions.delete(key);
    return verdict;
  }

  const keysOf = (current) => (current.kind === 'many' ? current.keys : [current.key]);
  const countText = (count) => t(count === 1 ? 'panel_tickets_one' : 'panel_tickets_many', { count });
  const when = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(locale || undefined, { dateStyle: 'medium', timeStyle: 'short' });
  };
  // Von Redmine formatierter Text. Links öffnen daneben, damit die Karte offen bleibt.
  function formatted(html, className) {
    const box = el('div', { class: `${className} wiki` });
    box.innerHTML = html;
    for (const anchor of box.querySelectorAll('a[href]')) {
      anchor.target = '_blank';
      anchor.rel = 'noopener';
    }
    return box;
  }
  const link = (current, text) => el('a', { class: 'wbs-sidebar-link', href: handlers.urlFor(current), target: '_blank', rel: 'noopener', title: t('menu_open'), text });

  function fillTitle() {
    if (model.kind === 'issue') {
      title.replaceChildren(
        model.isNew ? el('span', { class: 'wbs-sidebar-new', text: t('panel_new') }) : link(model, `#${model.id}`),
        el('span', { class: 'wbs-sidebar-subject', text: model.subject }),
      );
    } else if (model.kind === 'project') {
      title.replaceChildren(link(model, model.name));
    } else if (model.kind === 'many') {
      title.replaceChildren(el('span', { text: countText(model.count) }));
    } else {
      title.replaceChildren(el('span', { text: t('details') }));
    }
  }

  const note = (className, text) => el('p', { class: className, text });

  // Warnhinweise des Tickets und Summen des Asts: zwei Blöcke, die bei jeder
  // Zeichnung den Stand der Karte zeigen (auch ungespeicherte Änderungen).
  function warningsBlock() {
    const block = el('ul', { class: 'wbs-warnings', 'aria-label': t('warn.title') });
    parts.warnings = block;
    parts.warningsKey = null;
    return block;
  }
  function summaryBlock() {
    const block = el('div', { class: 'wbs-summary' });
    parts.summary = block;
    parts.summaryKey = null;
    return block;
  }
  function refreshOverview() {
    if (parts.warnings) {
      const key = JSON.stringify(model.warnings ?? []);
      if (key !== parts.warningsKey) {
        parts.warningsKey = key;
        parts.warnings.replaceChildren(...(model.warnings ?? []).map((text) => el('li', { text })));
        parts.warnings.hidden = !model.warnings?.length;
      }
    }
    if (parts.summary) {
      const key = JSON.stringify(model.summary ?? null);
      if (key !== parts.summaryKey) {
        parts.summaryKey = key;
        parts.summary.replaceChildren(
          el('div', { class: 'wbs-field-label', text: t('sum.title') }),
          el('dl', {}, (model.summary ?? []).flatMap((line) => [
            el('dt', { text: line.label }),
            el('dd', { class: line.flag ? `wbs-flag wbs-flag-${line.flag}` : null, text: line.value }),
          ])),
        );
        parts.summary.hidden = !model.summary?.length;
      }
    }
  }

  function descriptionBlock() {
    const { description } = model;
    const head = el('div', { class: 'wbs-field-head' }, [el('span', { class: 'wbs-field-label', text: t('fields.description') })]);
    const block = el('div', { class: `wbs-field wbs-field-description${description.changed ? ' wbs-field-changed' : ''}`, 'data-field': 'description' }, [head]);
    if (description.disabled) block.title = description.disabled;
    const { key } = model;
    if (descriptions.has(key) && !description.disabled) editing = true; // ein begonnener Text bleibt offen
    if (editing && !description.disabled) {
      const area = el('textarea', { name: 'description', rows: 8, 'aria-label': t('fields.description') });
      area.value = descriptions.get(key) ?? description.raw;
      const error = el('div', { class: 'wbs-field-error', role: 'alert', hidden: true });
      area.addEventListener('input', () => {
        if (asValue(area.value) === asValue(description.raw ?? '')) descriptions.delete(key);
        else descriptions.set(key, area.value);
      });
      const apply = () => {
        const verdict = descriptions.has(key) ? commitDescription(key) : { ok: true };
        if (!verdict.ok) {
          error.textContent = verdict.text;
          error.hidden = false;
          return;
        }
        editing = false;
        refreshDescription(true);
      };
      const cancel = () => {
        descriptions.delete(key);
        editing = false;
        refreshDescription(true);
      };
      parts.applyDescription = apply;
      area.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) apply();
        if (event.key === 'Escape') cancel();
      });
      block.append(area, error, el('div', { class: 'wbs-field-buttons' }, [
        el('button', { type: 'button', name: 'apply-description', class: 'wbs-primary', text: t('panel_apply'), onclick: apply }),
        el('button', { type: 'button', name: 'cancel-description', text: t('cancel'), onclick: cancel }),
      ]));
      queueMicrotask(() => area.isConnected && area.focus());
      return block;
    }
    if (!description.disabled) {
      head.append(el('button', {
        type: 'button', name: 'edit-description', text: t('panel_edit'),
        onclick: () => {
          editing = true;
          refreshDescription(true);
        },
      }));
    }
    if (!description.raw) block.append(el('div', { class: 'wbs-description wbs-muted', text: t('panel_no_description') }));
    else if (description.html != null) block.append(formatted(description.html, 'wbs-description'));
    else {
      // Ungespeichert: so, wie es getippt wurde. Formatiert wird erst in Redmine.
      block.append(el('div', { class: 'wbs-description wbs-description-raw', text: description.raw }), note('wbs-description-note', t('panel_description_raw')));
    }
    return block;
  }

  function refreshDescription(force = false) {
    if (!parts.description || (editing && !force)) return;
    const key = JSON.stringify([model.description, editing]);
    if (!force && key === parts.descriptionKey) return;
    const block = descriptionBlock();
    parts.description.replaceWith(block);
    parts.description = block;
    parts.descriptionKey = key;
  }

  function journalsBlock() {
    const block = el('div', { class: 'wbs-journals' }, [el('h4', { text: t('panel_history') })]);
    if (!model.journals) block.append(note('wbs-muted', t('menu_loading')));
    else if (!model.journals.length) block.append(note('wbs-muted', t('panel_history_empty')));
    else {
      block.append(el('ol', {}, model.journals.map((journal) => el('li', { class: 'wbs-journal' }, [
        el('div', { class: 'wbs-journal-head' }, [
          el('span', { class: 'wbs-journal-user', text: journal.user || t('panel_someone') }),
          el('time', { datetime: journal.at, text: when(journal.at) }),
        ]),
        journal.details?.length ? el('ul', { class: 'wbs-journal-details' }, journal.details.map((text) => el('li', { text }))) : null,
        journal.notes_html ? formatted(journal.notes_html, 'wbs-journal-notes') : null,
      ]))));
      if (model.journalsMore > 0) {
        block.append(el('p', { class: 'wbs-muted' }, [
          el('a', { href: handlers.urlFor(model), target: '_blank', rel: 'noopener', text: t(model.journalsMore === 1 ? 'panel_history_more_one' : 'panel_history_more', { count: model.journalsMore }) }),
        ]));
      }
    }
    return block;
  }

  function refreshJournals() {
    if (!parts.journals) return;
    const key = JSON.stringify([model.journals?.map((journal) => journal.id) ?? null, model.journalsMore]);
    if (key === parts.journalsKey) return;
    const block = journalsBlock();
    parts.journals.replaceWith(block);
    parts.journals = block;
    parts.journalsKey = key;
  }

  function commentBlock() {
    const { key } = model;
    const area = el('textarea', { name: 'comment', rows: 3, id: 'wbs-comment', placeholder: t('panel_comment_hint') });
    area.value = drafts.get(key) ?? '';
    // Ein Kommentar, der scheiterte, während ein anderes Ticket gewählt war, zeigt seinen Grund hier.
    const error = el('div', { class: 'wbs-comment-error', role: 'alert', hidden: !failed.has(key), text: failed.get(key) ?? '' });
    const send = el('button', { type: 'button', name: 'comment-save', text: t('panel_comment_save') });
    const refresh = () => {
      send.disabled = sending.has(key) || !area.value.trim();
      area.readOnly = sending.has(key);
    };
    area.addEventListener('input', () => {
      if (area.value) drafts.set(key, area.value);
      else drafts.delete(key);
      refresh();
    });
    const submit = async () => {
      const text = area.value;
      if (sending.has(key) || !text.trim()) return;
      sending.add(key);
      refresh();
      const result = await handlers.onComment(key, text);
      sending.delete(key);
      if (result.ok) {
        drafts.delete(key);
        failed.delete(key);
      } else failed.set(key, result.text);
      // Inzwischen kann etwas anderes gewählt und wieder zurückgewählt worden sein: Es zählt das Feld,
      // das jetzt für dieses Ticket dasteht – das eines anderen Tickets war nie gesperrt.
      const shown = commentUi?.key === key ? commentUi : null;
      if (!shown) {
        // Niemand sieht das Feld: Der Grund steht dort, sobald das Ticket wieder gewählt ist – und die
        // Karte sagt es gleich, sonst gälte der Kommentar als gespeichert.
        if (!result.ok) handlers.onCommentLost?.(key, result.text);
        return;
      }
      if (result.ok) {
        shown.area.value = '';
        shown.error.hidden = true;
        shown.error.textContent = '';
      } else {
        shown.error.textContent = result.text;
        shown.error.hidden = false;
      }
      shown.refresh();
    };
    send.addEventListener('click', submit);
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit();
    });
    refresh();
    commentUi = { key, area, error, refresh };
    return el('div', { class: 'wbs-comment' }, [
      el('label', { class: 'wbs-field-label', for: 'wbs-comment', text: t('panel_comment') }),
      area, error,
      el('div', { class: 'wbs-field-buttons' }, [send]),
    ]);
  }

  // Die Felder – und darüber, sichtbar, warum welche gesperrt sind (der Tooltip allein erreicht
  // weder die Tastatur noch den Finger). → [Hinweise, Felder]
  function fieldsBlock() {
    inputs = new Map();
    const keys = keysOf(model);
    lockCounter += 1;
    parts.locks = el('div', { class: 'wbs-field-locks', id: `wbs-field-locks-${lockCounter}`, hidden: true });
    parts.locksKey = null;
    const fields = el('div', { class: 'wbs-fields' }, model.fields.map((field) => {
      const input = createFieldInput(field, (value) => handlers.onSet(keys, field.name, value));
      inputs.set(field.name, input);
      return input.element;
    }));
    refreshLocks();
    return [parts.locks, fields];
  }

  function refreshLocks() {
    if (!parts.locks) return;
    const notes = lockNotes(model.fields);
    const key = JSON.stringify(notes);
    if (key === parts.locksKey) return;
    parts.locksKey = key;
    const idOf = new Map();
    parts.locks.replaceChildren(...notes.map((lockNote, index) => {
      const id = `${parts.locks.id}-${index}`;
      for (const name of lockNote.names) idOf.set(name, id);
      return el('p', { id, text: lockNote.labels ? t('panel_locked_some', { fields: lockNote.labels.join(', '), reason: lockNote.reason }) : lockNote.reason });
    }));
    parts.locks.hidden = !notes.length;
    for (const [name, input] of inputs) input.describe(idOf.get(name) ?? null);
  }

  function rebuild() {
    inputs = new Map();
    parts = {};
    editing = false;
    commentUi = null; // das alte Feld steht nicht mehr da – auch wenn der neue Aufbau keines hat
    fillTitle();
    const content = [];
    if (model.kind === 'none') {
      content.push(note('wbs-muted wbs-sidebar-hint', t('panel_none')));
    } else if (model.kind === 'project') {
      content.push(note('wbs-sidebar-project', model.count ? countText(model.count) : t('panel_tickets_none')));
      content.push(summaryBlock());
    } else if (model.state === 'loading') {
      content.push(note('wbs-muted wbs-sidebar-loading', t('menu_loading')));
    } else if (model.state === 'failed') {
      content.push(el('div', { class: 'wbs-sidebar-error', role: 'alert' }, [
        el('p', { text: t(model.reason === 'auth' ? 'panel_failed_auth' : 'panel_failed') }),
        el('button', { type: 'button', name: 'retry', text: t('panel_retry'), onclick: () => handlers.onRetry() }),
      ]));
    } else if (model.state === 'gone') {
      content.push(note('wbs-sidebar-error', t(model.kind === 'many' ? 'panel_gone_all' : 'panel_gone')));
    } else if (model.state === 'too_many') {
      content.push(note('wbs-muted', t('panel_too_many')));
    } else {
      if (model.kind === 'issue' && model.removed) content.push(note('wbs-sidebar-removed', t('panel_removed')));
      // Fehlt eines der gewählten Tickets, sagt der Satz darunter, wofür die Felder gelten – nicht „für alle“.
      if (model.kind === 'many' && !model.gone) content.push(note('wbs-muted', t('panel_many_hint')));
      if (model.kind === 'many' && model.gone) {
        content.push(note('wbs-sidebar-error', t(model.gone === 1 ? 'panel_many_gone_one' : 'panel_many_gone_many', { count: model.gone })));
      }
      if (model.kind === 'issue') content.push(warningsBlock());
      content.push(...fieldsBlock());
      if (model.kind === 'issue') {
        content.push(summaryBlock());
        parts.description = descriptionBlock();
        parts.descriptionKey = JSON.stringify([model.description, editing]);
        content.push(parts.description);
        if (model.canComment) content.push(commentBlock());
        if (!model.isNew) {
          parts.journals = journalsBlock();
          parts.journalsKey = JSON.stringify([model.journals?.map((journal) => journal.id) ?? null, model.journalsMore]);
          content.push(parts.journals);
        }
      }
    }
    body.replaceChildren(...content);
    refreshOverview();
  }

  // Woran sich zeigt, dass der Aufbau ein anderer ist (nicht nur die Werte).
  const frameOf = (current) => JSON.stringify([
    current.kind, current.key ?? current.keys ?? null, current.state ?? null, current.isNew ?? null, current.removed ?? null,
    current.canComment ?? null, current.count ?? null,
    (current.fields ?? []).map((field) => [field.name, field.kind, field.label]),
  ]);

  return {
    element,
    get open() { return !element.hidden; },
    setOpen(open) { element.hidden = !open; },
    // In der Leiste steht Getipptes, das noch keine Änderung und kein gesendeter Kommentar ist.
    get dirty() {
      return descriptions.size > 0 || [...drafts.values()].some((text) => text.trim() !== '')
        || [...inputs.values()].some((input) => input.dirty);
    },
    // Bringt ein, was gerade getippt ist (vor dem Speichern): das Feld mit dem
    // Fokus und begonnene Beschreibungen.
    flush() {
      for (const input of [...inputs.values()]) input.commit();
      if (model.kind === 'issue' && descriptions.has(model.key) && parts.applyDescription) parts.applyDescription();
      for (const key of [...descriptions.keys()]) commitDescription(key);
    },
    render(next) {
      const left = model.kind === 'issue' && !(next.kind === 'issue' && next.key === model.key) ? model.key : null;
      model = next;
      const key = frameOf(next);
      if (key !== frameKey) {
        frameKey = key;
        // Stand der Fokus in der Leiste, soll er nach dem Neuaufbau im selben Feld stehen.
        const active = element.contains(document.activeElement) ? document.activeElement.getAttribute('name') : null;
        rebuild();
        if (active) body.querySelector(`[name="${CSS.escape(active)}"]`)?.focus();
        // Eine begonnene Beschreibung des verlassenen Tickets wird zur Änderung (zuletzt: zeichnet neu).
        if (left) commitDescription(left);
        return;
      }
      fillTitle();
      for (const field of next.fields ?? []) inputs.get(field.name)?.update(field);
      refreshLocks();
      refreshOverview();
      refreshDescription();
      refreshJournals();
    },
  };
}
