// Suchfeld der Werkzeugleiste: Text, Zähler „3 / 12“, vor und zurück.
import { el } from './dom.js';
import { t } from '../i18n.js';

// handlers: { onInput(text), onNext(), onPrev(), onLeave() – Esc: Suche geleert, Fokus zurück zur Karte }
// → { element, focus(), clear(), value, setCount(aktueller (1-basiert, 0 = keiner), gesamt) }
export function createFindBar(handlers) {
  const input = el('input', {
    type: 'search', name: 'find', class: 'wbs-find-input', placeholder: t('find.placeholder'), 'aria-label': t('find.label'),
    title: t('find.hint'), autocomplete: 'off', spellcheck: 'false',
  });
  const count = el('span', { class: 'wbs-find-count', role: 'status', hidden: true });
  const prev = el('button', { type: 'button', name: 'find-prev', text: '▲', title: t('find.prev'), 'aria-label': t('find.prev'), disabled: true, onclick: () => handlers.onPrev() });
  const next = el('button', { type: 'button', name: 'find-next', text: '▼', title: t('find.next'), 'aria-label': t('find.next'), disabled: true, onclick: () => handlers.onNext() });
  const element = el('span', { class: 'wbs-group wbs-find', role: 'search' }, [input, count, prev, next]);

  input.addEventListener('input', () => handlers.onInput(input.value));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey)) handlers.onPrev();
      else handlers.onNext();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      input.value = '';
      handlers.onInput('');
      handlers.onLeave();
    }
  });

  return {
    element,
    get value() { return input.value; },
    focus() {
      input.focus();
      input.select();
    },
    clear() { input.value = ''; },
    setCount(current, total) {
      const active = input.value.trim() !== '';
      count.hidden = !active;
      count.textContent = active ? `${current} / ${total}` : '';
      count.classList.toggle('wbs-find-none', active && total === 0);
      prev.disabled = !active || total === 0;
      next.disabled = !active || total === 0;
    },
  };
}
