// Filter der Karte: Schaltfläche mit der Zahl gesetzter Kriterien und eine
// Aufklappfläche mit den Kriterien. Was passt, entscheidet model/filter.js.
import { el, setText } from './dom.js';
import { t } from '../i18n.js';
import { EMPTY_FILTER, activeCount } from '../model/filter.js';

const EDGE = 8; // so viel Abstand hält das Feld zum Rand der Karte

const SELECTS = ['status', 'assignee', 'tracker', 'version', 'priority', 'query'];

// handlers: { onChange(filter), onReapply() }
// → { button, panel, info, isOpen, open(), close(),
//     setState({ filter, options: { assignee, tracker, version, priority, query: [{ value, label }] },
//                shown, total, queryState: 'idle'|'loading'|'failed', stale: boolean }) }
export function createFilterMenu(handlers) {
  let filter = { ...EMPTY_FILTER };
  const button = el('button', {
    type: 'button', name: 'filter', text: t('filter.button'), title: t('filter.hint'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    onclick: () => (panel.hidden ? open() : close()),
  });
  // Neben der Schaltfläche: wie viele Tickets passen.
  const info = el('span', { class: 'wbs-filter-info', role: 'status', hidden: true });

  const selects = {};
  const rows = SELECTS.map((name) => {
    const select = el('select', { name: `filter-${name}`, onchange: () => change({ [name]: parse(name, select.value) }) });
    selects[name] = select;
    return el('label', { class: 'wbs-filter-row' }, [el('span', { text: t(`filter.${name}`) }), select]);
  });
  const problems = el('input', { type: 'checkbox', name: 'filter-problems', onchange: () => change({ problems: problems.checked }) });
  const modes = ['highlight', 'only'].map((mode) => {
    const radio = el('input', { type: 'radio', name: 'filter-mode', value: mode, onchange: () => radio.checked && change({ mode }) });
    return { mode, radio, label: el('label', { class: 'wbs-filter-check' }, [radio, el('span', { text: t(`filter.mode_${mode}`) })]) };
  });
  const status = el('p', { class: 'wbs-filter-status', role: 'status', hidden: true });
  const reapply = el('button', { type: 'button', name: 'filter-reapply', text: t('filter.reapply'), title: t('filter.reapply_hint'), hidden: true, onclick: () => handlers.onReapply() });
  const reset = el('button', { type: 'button', name: 'filter-reset', text: t('filter.reset'), onclick: () => change({ ...EMPTY_FILTER }) });
  const panel = el('div', { class: 'wbs-filter', role: 'dialog', 'aria-label': t('filter.title'), hidden: true }, [
    ...rows,
    el('label', { class: 'wbs-filter-check' }, [problems, el('span', { text: t('filter.problems') })]),
    el('fieldset', { class: 'wbs-filter-modes' }, [el('legend', { text: t('filter.mode') }), ...modes.map((item) => item.label)]),
    status,
    el('div', { class: 'wbs-filter-buttons' }, [reapply, reset]),
  ]);

  function parse(name, value) {
    if (value === '') return null;
    if (name === 'status' || value === 'me' || value === 'none') return value;
    return Number(value);
  }
  function change(patch) {
    filter = { ...filter, ...patch };
    handlers.onChange(filter);
  }

  function outside(event) {
    if (!panel.contains(event.target) && !button.contains(event.target)) close();
  }
  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
    button.focus();
  }
  // Das Feld hängt linksbündig unter der Schaltfläche. Steht die weit rechts (schmales Fenster), ragte es
  // aus der Karte: Dann rückt es so weit nach links, dass es ganz zu sehen ist.
  function place() {
    panel.style.left = '';
    const frame = panel.closest('.wbs-app')?.getBoundingClientRect();
    if (!frame) return;
    const box = panel.getBoundingClientRect();
    const over = box.right - (Math.min(frame.right, document.documentElement.clientWidth) - EDGE);
    const room = box.left - (frame.left + EDGE);
    if (over > 0) panel.style.left = `${-Math.max(0, Math.min(over, room))}px`;
  }
  function open() {
    panel.hidden = false;
    place();
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', place);
    panel.addEventListener('keydown', onKey);
    selects.status.focus();
  }
  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('resize', place);
    panel.removeEventListener('keydown', onKey);
  }

  function fill(select, options, value) {
    const wanted = value == null ? '' : String(value);
    const signature = JSON.stringify(options);
    if (select.dataset.options !== signature) {
      select.dataset.options = signature;
      select.replaceChildren(...options.map((option) => el('option', { value: String(option.value), text: option.label })));
    }
    select.value = wanted;
  }

  return {
    button,
    panel,
    info,
    get isOpen() { return !panel.hidden; },
    open,
    close,
    setState({ filter: next, options, shown, total, queryState = 'idle', stale = false }) {
      filter = { ...next };
      const any = { value: '', label: t('filter.any') };
      fill(selects.status, [any, { value: 'open', label: t('filter.open') }, { value: 'closed', label: t('filter.closed') }], filter.status);
      fill(selects.assignee, [any, { value: 'me', label: t('filter.me') }, { value: 'none', label: t('filter.nobody') }, ...options.assignee], filter.assignee);
      fill(selects.tracker, [any, ...options.tracker], filter.tracker);
      fill(selects.version, [any, { value: 'none', label: t('filter.no_version') }, ...options.version], filter.version);
      fill(selects.priority, [any, ...options.priority], filter.priority);
      fill(selects.query, [{ value: '', label: t('filter.no_query') }, ...options.query], filter.query);
      selects.query.closest('label').hidden = options.query.length === 0;
      problems.checked = filter.problems === true;
      for (const item of modes) item.radio.checked = item.mode === filter.mode;

      const count = activeCount(filter);
      setText(button, count ? t('filter.button_count', { count }) : t('filter.button'));
      button.classList.toggle('wbs-filter-active', count > 0);
      info.hidden = count === 0;
      info.textContent = count ? t('filter.info', { shown, total }) : '';

      const lines = [];
      if (queryState === 'loading') lines.push(t('filter.query_loading'));
      if (queryState === 'failed') lines.push(t('filter.query_failed'));
      if (queryState === 'gone') lines.push(t('filter.query_gone'));
      if (stale) lines.push(t('filter.stale'));
      status.hidden = lines.length === 0;
      status.textContent = lines.join(' ');
      status.classList.toggle('wbs-filter-error', queryState === 'failed' || queryState === 'gone');
      reapply.hidden = !(count > 0 && filter.mode === 'only');
      reset.disabled = count === 0 && filter.mode === 'highlight';
    },
  };
}
