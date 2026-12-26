// Kontextmenü: Einträge an einer Bildschirmposition, mit Untermenüs. Bedienbar
// mit Maus und Tastatur (Rollen menu, menuitem, menuitemradio).
//
// openMenu({ parent, x, y, title?, items, onClose? }) → { close() }
//   parent   Element, in das das Menü gehängt wird (dort gelten die Stilregeln)
//   x, y     Bildschirmposition (clientX, clientY); das Menü bleibt im Fenster
//   title    Überschrift (etwa das Ticket oder „3 Tickets“)
//   items    [{ name, label,
//               hint?: Tastenkürzel, rechts angezeigt,
//               disabled?: Grund als Text – der Eintrag ist gesperrt und nennt ihn
//                 (als Tooltip, am Fuß des Menüs, solange er angesteuert ist, und als Beschreibung für Hilfstechnik),
//               lockable?: Grund als Text, aus dem der Eintrag später gesperrt sein kann (nach einem Häkchen im
//                 selben Untermenü, siehe toggle): Für ihn hält das Menü von Anfang an Breite und Platz frei,
//               checked?: boolean – macht den Eintrag zum Auswahlpunkt (menuitemradio),
//               toggle?: true – mit checked: ein Schalter, der neben anderen an sein kann (menuitemcheckbox);
//                 in einem Untermenü aus einer Funktion bleibt das Menü nach dem Schalten offen und zeigt den neuen Stand,
//               mark?: Element – kleines Bild vor dem Text (Farbfeld, Symbol),
//               separator?: true – Trennlinie davor,
//               items?: [...] | () => [...] | Promise<[...]> – Untermenü,
//               onSelect?() }]
//   onClose(selected)  nach dem Schließen; selected: Es wurde ein Eintrag gewählt
import { el } from './dom.js';
import { t } from '../i18n.js';

const HOVER_MS = 160; // Zeigen öffnet ein Untermenü nach kurzer Ruhe
const MARGIN = 4;     // Abstand zum Fensterrand

let reasonCounter = 0; // für die ids der Gründe gesperrter Einträge

export function openMenu({ parent, x, y, title = '', items, onClose = () => {} }) {
  const levels = []; // offene Menüs von außen nach innen: { box, rows: [{ def, row }], owner: Zeile des Elternmenüs }
  let closed = false;
  let hoverTimer = null;
  let keyed = false; // die letzte Eingabe im Menü kam von der Tastatur, nicht vom Zeiger

  // Der Grund, aus dem ein Eintrag gesperrt ist – außer er ist selbst nur ein Hinweis („Lädt …“).
  const reasonOf = (def) => (def.disabled && def.disabled !== def.label ? def.disabled : '');
  const reasonIds = new WeakMap();
  const reasonId = (def) => {
    if (!reasonIds.has(def)) {
      reasonCounter += 1;
      reasonIds.set(def, `wbs-menu-reason-${reasonCounter}`);
    }
    return reasonIds.get(def);
  };

  function rowFor(def) {
    const radio = def.checked !== undefined;
    const row = el('div', {
      class: 'wbs-menu-item',
      role: radio ? (def.toggle ? 'menuitemcheckbox' : 'menuitemradio') : 'menuitem',
      tabindex: '-1',
      'data-name': def.name,
      'data-hint': def.hint || null,
      'aria-keyshortcuts': def.hint || null,
      'aria-checked': radio ? String(def.checked === true) : null,
      'aria-disabled': def.disabled ? 'true' : null,
      'aria-describedby': reasonOf(def) ? reasonId(def) : null,
      'aria-haspopup': def.items ? 'menu' : null,
      'aria-expanded': def.items ? 'false' : null,
      title: def.disabled || null,
      text: def.label,
    });
    if (def.mark) {
      def.mark.classList.add('wbs-menu-mark');
      row.prepend(def.mark);
    }
    return row;
  }

  function fill(level, defs, heading = '') {
    level.rows = [];
    const children = [];
    if (heading) children.push(el('div', { class: 'wbs-menu-title', role: 'presentation', text: heading }));
    for (const def of defs) {
      if (def.separator && children.length) children.push(el('div', { class: 'wbs-menu-separator', role: 'separator' }));
      const row = rowFor(def);
      level.rows.push({ def, row });
      children.push(row);
    }
    // Der Grund des angesteuerten gesperrten Eintrags, sichtbar am Fuß des Menüs (ein Tooltip allein
    // erreicht weder die Tastatur noch den Finger) – und alle Gründe als Beschreibung für Hilfstechnik.
    // Der Fuß überdauert ein Neufüllen: Was place() für ihn festgelegt hat, gilt weiter.
    level.reason = level.reason ?? el('div', { class: 'wbs-menu-reason', 'aria-hidden': 'true', hidden: true });
    showReason(level, null);
    const described = defs.filter((def) => reasonOf(def));
    children.push(level.reason, el('div', { hidden: true }, described.map((def) => el('span', { id: reasonId(def), text: reasonOf(def) }))));
    level.box.replaceChildren(...children);
  }

  // Zeigt am Fuß, warum der angesteuerte Eintrag gesperrt ist. Den Platz dafür hat place() freigehalten:
  // Das Menü bleibt, wo es ist, und so breit, wie es ist.
  function showReason(level, entry) {
    const { box, reason } = level;
    const text = entry ? reasonOf(entry.def) : '';
    reason.textContent = text;
    reason.hidden = !text && !level.keepReason;
    // Rollt das Menü, klebt der Fuß an seinem unteren Rand: Eine Zeile, die ins Sichtbare rollt, hält über ihm an.
    box.style.scrollPaddingBottom = reason.hidden ? '' : `${reason.offsetHeight}px`;
  }

  // Legt das Menü an den Punkt, ein Untermenü neben seine Zeile – immer ganz im Fenster. Breite und Platz
  // sind die des ungünstigsten Falls, des Fußes mit dem längsten Grund: Erscheint er später, rückt nichts
  // unter dem Zeiger weg.
  function place(level, at) {
    const { box, reason } = level;
    box.style.left = '0px';
    box.style.top = '0px';
    box.style.width = '';
    box.style.maxHeight = '';
    reason.style.minHeight = '';
    // Das größte Maß über alle Zustände des Fußes: ohne Grund, mit jedem der Gründe – und mit denen, die erst
    // ein Häkchen bringt (lockable). Nach dem Neufüllen wird nicht neu gelegt: Der Platz muss schon da sein.
    const reasons = [...new Set(level.rows.flatMap(({ def }) => [reasonOf(def), def.lockable]).filter(Boolean))];
    const largest = (measure) => Math.max(...['', ...reasons].map((text) => {
      reason.textContent = text;
      reason.hidden = !text;
      return measure();
    }));
    const width = Math.ceil(largest(() => box.getBoundingClientRect().width));
    box.style.width = `${width}px`; // erst bei fester Breite steht fest, wie hoch der Fuß wird
    const foot = largest(() => reason.getBoundingClientRect().height);
    reason.style.minHeight = `${foot}px`;
    const height = box.getBoundingClientRect().height; // mit dem höchsten Fuß, wenn es Gründe gibt
    // Passt das Menü samt Fuß nicht ins Fenster, rollt es. Dann bleibt der Fuß stehen, auch leer: Sein Kommen
    // und Gehen verschöbe sonst die Zeilen (am Ende der Rolle) oder verdeckte die unterste.
    level.keepReason = foot > 0 && box.scrollHeight > box.clientHeight;
    if (!level.keepReason) reason.style.minHeight = '';
    showReason(level, entryOf(level, document.activeElement));
    const maxLeft = Math.max(MARGIN, window.innerWidth - width - MARGIN);
    const maxTop = Math.max(MARGIN, window.innerHeight - height - MARGIN);
    let left;
    let top;
    if (level.owner) {
      const rect = level.owner.getBoundingClientRect();
      left = rect.right - 2;
      if (left > maxLeft) left = rect.left - width + 2; // rechts kein Platz: links daneben
      top = rect.top - 5;
    } else {
      left = at.x;
      top = at.y;
    }
    top = Math.min(Math.max(MARGIN, top), maxTop);
    box.style.left = `${Math.min(Math.max(MARGIN, left), maxLeft)}px`;
    box.style.top = `${top}px`;
    // Braucht der Fuß später doch mehr Platz (ein Häkchen bringt einen Grund, den kein Eintrag als lockable
    // angekündigt hat), rollt das Menü, statt zu rücken oder aus dem Fenster zu ragen.
    box.style.maxHeight = `${window.innerHeight - MARGIN - top}px`;
  }

  function addLevel(defs, { owner = null, label, heading = '' }) {
    const box = el('div', { class: `wbs-menu${owner ? ' wbs-submenu' : ''}`, role: 'menu', 'aria-label': label, tabindex: '-1' });
    const level = { box, rows: [], owner };
    fill(level, defs, heading);
    box.addEventListener('keydown', (event) => onKey(level, event));
    box.addEventListener('click', (event) => {
      const entry = entryOf(level, event.target);
      if (entry) activate(level, entry, false);
    });
    box.addEventListener('pointermove', (event) => {
      keyed = false;
      const entry = entryOf(level, event.target);
      if (!entry || document.activeElement === entry.row) return;
      entry.row.focus({ preventScroll: true });
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        if (closed || document.activeElement !== entry.row) return;
        if (entry.def.items && !entry.def.disabled) openSub(level, entry, false);
        else closeBelow(level);
      }, HOVER_MS);
    });
    box.addEventListener('focusin', (event) => showReason(level, entryOf(level, event.target)));
    box.addEventListener('contextmenu', (event) => event.preventDefault());
    parent.append(box);
    levels.push(level);
    return level;
  }

  const entryOf = (level, target) => {
    const row = target.closest?.('.wbs-menu-item');
    return row ? level.rows.find((entry) => entry.row === row) ?? null : null;
  };

  // Schließt alle Untermenüs unterhalb dieses Menüs.
  function closeBelow(level) {
    const index = levels.indexOf(level);
    if (index < 0) return;
    for (const lower of levels.splice(index + 1)) {
      lower.box.remove();
      lower.owner?.setAttribute('aria-expanded', 'false');
    }
  }

  // Der Fokus beim Öffnen: der markierte Wert, sonst der erste Eintrag. Wer mit der Tastatur öffnet, sieht
  // ihn auch in einem rollenden Menü (eine lange Liste, der markierte Wert weit unten); unter dem Zeiger
  // rollt nichts.
  function focusFirst(level) {
    const entry = level.rows.find((item) => item.def.checked === true) ?? level.rows[0];
    if (entry && keyed) focusRow(entry.row);
    else (entry?.row ?? level.box).focus({ preventScroll: true });
  }

  function openSub(level, entry, takeFocus) {
    if (levels[levels.indexOf(level) + 1]?.owner === entry.row) { // ist schon offen
      if (takeFocus) focusFirst(levels[levels.indexOf(level) + 1]);
      return;
    }
    closeBelow(level);
    const { def, row } = entry;
    let content;
    try {
      content = typeof def.items === 'function' ? def.items() : def.items;
    } catch {
      content = Promise.reject(new Error('menu'));
    }
    const waiting = typeof content?.then === 'function';
    const note = (name, label) => [{ name, label, disabled: label }];
    const sub = addLevel(waiting ? note('loading', t('menu_loading')) : shown(content), { owner: row, label: def.label });
    // Nach einem Häkchen (toggle) zeigt das Untermenü den neuen Stand; der Fokus bleibt auf dem Eintrag.
    if (typeof def.items === 'function' && !waiting) {
      sub.refill = (name) => {
        const inside = sub.box.contains(document.activeElement);
        fill(sub, shown(def.items()));
        if (inside) (sub.rows.find((item) => item.def.name === name)?.row ?? sub.box).focus({ preventScroll: true });
      };
    }
    row.setAttribute('aria-expanded', 'true');
    place(sub);
    if (takeFocus) focusFirst(sub);
    if (!waiting) return;
    const settle = (defs) => {
      if (closed || !levels.includes(sub)) return;
      const inside = sub.box.contains(document.activeElement);
      fill(sub, defs);
      place(sub);
      if (inside) focusFirst(sub);
    };
    content.then((defs) => settle(shown(defs)), () => settle(note('failed', t('menu_failed'))));
  }

  // Ein leeres Untermenü sagt, dass es nichts zu wählen gibt.
  const shown = (defs) => (defs?.length ? defs : [{ name: 'empty', label: t('menu_empty'), disabled: t('menu_empty') }]);

  function activate(level, entry, viaKey) {
    const { def } = entry;
    if (def.disabled) return;
    if (def.items) {
      openSub(level, entry, viaKey);
      return;
    }
    if (def.toggle && level.refill) {
      // An- und Abwählen lässt das Menü offen: Mehrere Häkchen brauchen nicht jedes Mal den Weg hierher.
      def.onSelect?.();
      if (!closed && levels.includes(level)) level.refill(def.name);
      return;
    }
    close(true);
    def.onSelect?.();
  }

  function move(level, from, step) {
    const count = level.rows.length;
    if (!count) return;
    const index = level.rows.findIndex((entry) => entry.row === from);
    const next = index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count;
    focusRow(level.rows[next].row);
  }

  // Gibt einer Zeile mit der Tastatur den Fokus: In einem rollenden Menü rollt sie ins Sichtbare.
  // (Unter der Maus rollt nichts – dort bleibt es bei focus allein.)
  function focusRow(row) {
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'nearest' });
  }

  function onKey(level, event) {
    event.stopPropagation(); // die Kürzel der Karte gelten hier nicht
    keyed = true;
    const entry = entryOf(level, event.target);
    const backToOwner = () => {
      const { owner } = level;
      closeBelow(levels[levels.indexOf(level) - 1]);
      owner.focus({ preventScroll: true });
    };
    let handled = true;
    if (event.key === 'ArrowDown') move(level, entry?.row, 1);
    else if (event.key === 'ArrowUp') move(level, entry?.row, -1);
    else if (event.key === 'Home') focusRow(level.rows[0]?.row);
    else if (event.key === 'End') focusRow(level.rows[level.rows.length - 1]?.row);
    else if (event.key === 'ArrowRight') {
      if (entry?.def.items && !entry.def.disabled) openSub(level, entry, true);
    } else if (event.key === 'ArrowLeft') {
      if (level.owner) backToOwner();
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (entry) activate(level, entry, true);
    } else if (event.key === 'Escape') {
      if (level.owner) backToOwner();
      else close(false);
    } else if (event.key === 'Tab') {
      close(false);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Buchstaben-Sprung: der nächste Eintrag, der so beginnt.
      const letter = event.key.toLocaleLowerCase();
      const start = level.rows.findIndex((item) => item.row === entry?.row);
      for (let offset = 1; offset <= level.rows.length; offset++) {
        const candidate = level.rows[(start + offset + level.rows.length) % level.rows.length];
        if (candidate.def.label.toLocaleLowerCase().startsWith(letter)) {
          focusRow(candidate.row);
          break;
        }
      }
    } else {
      handled = false;
    }
    if (handled) event.preventDefault();
  }

  const outside = (event) => {
    if (!levels.some((level) => level.box.contains(event.target))) close(false);
  };
  const away = () => close(false);
  const scrolled = (event) => {
    if (!levels.some((level) => level.box.contains(event.target))) close(false);
  };

  function close(selected) {
    if (closed) return;
    closed = true;
    clearTimeout(hoverTimer);
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('blur', away);
    window.removeEventListener('resize', away);
    window.removeEventListener('scroll', scrolled, true);
    window.removeEventListener('wheel', scrolled, true);
    for (const level of levels.splice(0)) level.box.remove();
    onClose(selected);
  }

  const root = addLevel(items, { label: title || t('menu'), heading: title });
  place(root, { x, y });
  focusFirst(root);
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('blur', away);
  window.addEventListener('resize', away);
  window.addEventListener('scroll', scrolled, true);
  window.addEventListener('wheel', scrolled, true);

  return {
    close: () => close(false),
    get open() { return !closed; },
  };
}
