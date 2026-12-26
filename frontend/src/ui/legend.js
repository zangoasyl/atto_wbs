// Legende der Einfärbung, links über der Karte: je Wert Farbe, Name und Zahl
// der gezeigten Tickets. Ein Klick auf einen Eintrag hebt dessen Tickets
// hervor. Ein Eintrag lässt sich auf ein Ticket ziehen – das setzt den Wert;
// der umgekehrte Weg (Ticket auf Eintrag) läuft über dragdrop.js.
import { el } from './dom.js';
import { t } from '../i18n.js';

const THRESHOLD = 5; // px Bewegung, ab denen aus einem Klick ein Ziehen wird

// tip: gemeinsamer Hinweis am Zeiger (tip.js)
// handlers: { onPick(key)               Klick auf einen Eintrag
//             onOpen(open)              ein- oder ausgeklappt
//             nodeAt(clientX, clientY)  → Schlüssel des Knotens dort oder null
//             describe(entry, node)     → { ok, text }: was Loslassen dort bedeutet
//             onMark(node|null, ok)     der Knoten unter dem Zeiger
//             onDrop(entry, node)       Loslassen auf einem erlaubten Knoten }
export function createLegend(stage, tip, handlers) {
  const title = el('span', { class: 'wbs-legend-title' });
  const toggle = el('button', {
    type: 'button', name: 'legend-toggle', class: 'wbs-legend-toggle', 'aria-expanded': 'true',
    onclick: () => handlers.onOpen(toggle.getAttribute('aria-expanded') !== 'true'),
  }, [el('span', { class: 'wbs-legend-arrow', 'aria-hidden': 'true' }), title]);
  const list = el('ul', { class: 'wbs-legend-list' });
  // Zweiter Block: je Warnregel mit Treffern eine Zeile. Klicken hebt hervor; ziehen lässt sich hier nichts.
  const warnTotal = el('span', { class: 'wbs-legend-count' });
  const warnList = el('ul', { class: 'wbs-legend-list' });
  const warnBlock = el('div', { class: 'wbs-legend-warnings', hidden: true }, [
    el('div', { class: 'wbs-legend-heading' }, [el('span', { text: t('warn.title') }), warnTotal]),
    warnList,
  ]);
  warnList.addEventListener('click', (event) => {
    const button = event.target.closest('.wbs-legend-warning');
    if (button) handlers.onPick(button.dataset.key);
  });
  const panel = el('aside', { class: 'wbs-legend', 'aria-label': t('legend') }, [toggle, list, warnBlock]);
  const chip = el('div', { class: 'wbs-legend-chip', hidden: true });
  // Klicks und Mausrad in der Legende sollen die Karte nicht bewegen.
  for (const type of ['pointerdown', 'wheel']) panel.addEventListener(type, (event) => event.stopPropagation());
  stage.append(panel, chip);

  const items = new Map(); // key → { li, button, swatch, label, count }
  let order = '';
  let pending = null;      // gedrückter Eintrag, noch unter der Schwelle
  let drag = null;         // laufendes Ziehen
  let swallowClick = false;

  function itemFor(key) {
    let item = items.get(key);
    if (!item) {
      const swatch = el('span', { class: 'wbs-legend-swatch', 'aria-hidden': 'true' });
      const label = el('span', { class: 'wbs-legend-label' });
      const count = el('span', { class: 'wbs-legend-count' });
      const button = el('button', { type: 'button', class: 'wbs-legend-entry', 'data-key': key, 'aria-pressed': 'false', title: t('legend_entry_hint') }, [swatch, label, count]);
      item = { li: el('li', {}, [button]), button, swatch, label, count };
      items.set(key, item);
    }
    return item;
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('.wbs-legend-entry');
    if (!button) return;
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    handlers.onPick(button.dataset.key);
  });

  // --- Eintrag auf ein Ticket ziehen ---

  function evaluate() {
    const verdict = drag.over ? handlers.describe(drag.key, drag.over) : null;
    drag.ok = Boolean(verdict?.ok);
    handlers.onMark(drag.over, drag.ok);
    tip.set(verdict);
    tip.place(drag.x, drag.y);
  }

  function move(event) {
    if (drag) {
      if (event.pointerId !== drag.id) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      const origin = stage.getBoundingClientRect();
      chip.style.left = `${drag.x - origin.left + 10}px`;
      chip.style.top = `${drag.y - origin.top - 10}px`;
      const over = handlers.nodeAt(drag.x, drag.y);
      if (over !== drag.over) {
        drag.over = over;
        evaluate();
      } else {
        tip.place(drag.x, drag.y);
      }
      return;
    }
    if (!pending || event.pointerId !== pending.id) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < THRESHOLD) return;
    const item = items.get(pending.key);
    drag = { key: pending.key, id: pending.id, x: event.clientX, y: event.clientY, over: null, ok: false };
    pending = null;
    if (!item) {
      end(false);
      return;
    }
    chip.replaceChildren(item.swatch.cloneNode(true), el('span', { text: item.label.textContent }));
    chip.hidden = false;
    panel.classList.add('wbs-legend-dragging');
    window.addEventListener('keydown', onKey, true);
    move(event);
  }

  function end(drop) {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', onKey, true);
    pending = null;
    if (!drag) return;
    const { key, over, ok } = drag;
    drag = null;
    chip.hidden = true;
    tip.hide();
    panel.classList.remove('wbs-legend-dragging');
    handlers.onMark(null, false);
    // Endet das Ziehen auf demselben Eintrag, folgt noch ein Klick; der soll nichts hervorheben.
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 0);
    if (drop && over && ok) handlers.onDrop(key, over);
  }
  const up = (event) => { if (!drag || event.pointerId === drag.id) end(true); };
  const cancel = () => end(false);
  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    end(false);
  }

  list.addEventListener('pointerdown', (event) => {
    const button = event.target.closest('.wbs-legend-entry');
    if (event.button !== 0 || !button || drag) return;
    swallowClick = false;
    pending = { key: button.dataset.key, id: event.pointerId, x: event.clientX, y: event.clientY };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  });

  const warnItems = new Map(); // key → { li, button, label, count }
  let warnOrder = '';
  function renderWarnings(rows, total, highlight) {
    warnBlock.hidden = rows.length === 0;
    warnTotal.textContent = String(total);
    for (const row of rows) {
      let item = warnItems.get(row.key);
      if (!item) {
        const label = el('span', { class: 'wbs-legend-label' });
        const count = el('span', { class: 'wbs-legend-count' });
        const button = el('button', { type: 'button', class: 'wbs-legend-warning', 'data-key': row.key, 'aria-pressed': 'false', title: t('warn.legend_hint') },
          [el('span', { class: 'wbs-legend-sign', 'aria-hidden': 'true' }), label, count]);
        item = { li: el('li', {}, [button]), button, label, count };
        warnItems.set(row.key, item);
      }
      item.label.textContent = row.label;
      item.count.textContent = String(row.count);
      item.button.setAttribute('aria-pressed', String(row.key === highlight));
    }
    const next = rows.map((row) => row.key).join('\n');
    if (next !== warnOrder) {
      warnList.replaceChildren(...rows.map((row) => warnItems.get(row.key).li));
      warnOrder = next;
    }
  }

  return {
    element: panel,
    // Breite, die die offene Legende links von der Karte belegt (für das Einpassen).
    get inset() {
      return panel.hidden || toggle.getAttribute('aria-expanded') !== 'true' ? 0 : panel.offsetLeft + panel.offsetWidth;
    },
    // Die Ecke oben links, die die Legende belegt – eingeklappt nur ihr Kopf (für das Heranholen eines
    // Knotens); null, wenn sie nicht dasteht.
    get box() {
      return panel.hidden ? null : { w: panel.offsetLeft + panel.offsetWidth, h: panel.offsetTop + panel.offsetHeight };
    },
    get dragging() { return drag !== null; },
    // Bewertet die Stelle unter dem Zeiger neu (die Auskunft zum Ticket ist eingetroffen).
    refresh() { if (drag) evaluate(); },
    // Der Eintrag unter einem Bildschirmpunkt: { value: Schlüssel|null }, wenn der
    // Punkt über der Legende liegt (null: daneben getroffen), sonst null.
    at(clientX, clientY) {
      const hit = document.elementFromPoint(clientX, clientY);
      if (!hit || !panel.contains(hit)) return null;
      return { value: hit.closest('.wbs-legend-entry')?.dataset.key ?? null };
    },
    // Markiert den Eintrag, über dem gerade ein Ticket gezogen wird.
    markDrop(key, ok = false) {
      for (const [itemKey, item] of items) {
        item.button.classList.toggle('wbs-legend-drop-ok', itemKey === key && ok);
        item.button.classList.toggle('wbs-legend-drop-no', itemKey === key && !ok);
      }
    },
    // state: { title, entries: [{ key, label, color, count }], highlight: key|null, open: boolean,
    //          warnings: [{ key: 'warn:<Regel>', label, count }], warningCount: Tickets mit Warnung }
    // Vorhandene Einträge bleiben stehen (und behalten den Fokus); nur ihr Inhalt ändert sich.
    render({ title: text, entries, highlight, open, warnings = [], warningCount = 0 }) {
      renderWarnings(open ? warnings : [], warningCount, highlight);
      title.textContent = text;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.title = t(open ? 'legend_hide' : 'legend_show');
      panel.classList.toggle('wbs-legend-closed', !open);
      const shown = open ? entries : [];
      const wanted = new Set(shown.map((entry) => entry.key));
      for (const key of [...items.keys()]) if (!wanted.has(key)) items.delete(key);
      for (const entry of shown) {
        const item = itemFor(entry.key);
        item.swatch.style.background = entry.color;
        item.label.textContent = entry.label;
        item.count.textContent = String(entry.count);
        item.button.setAttribute('aria-pressed', String(entry.key === highlight));
        item.button.classList.toggle('wbs-legend-empty', entry.count === 0);
      }
      const next = shown.map((entry) => entry.key).join('\n');
      if (next !== order || list.childElementCount !== shown.length) {
        list.replaceChildren(...shown.map((entry) => items.get(entry.key).li));
        order = next;
      }
      list.hidden = !open;
    },
  };
}
