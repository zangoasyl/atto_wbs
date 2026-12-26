// Pfadleiste über der Karte: der Weg vom Projekt zu dem Ast, den die Karte
// gerade allein zeigt (Fokus). Jeder Schritt davor führt dorthin zurück.
import { el } from './dom.js';
import { t } from '../i18n.js';

// handlers: { onPick(key|null) } – null heißt: wieder die ganze Karte
export function createPathBar(container, handlers) {
  const list = el('ol', { class: 'wbs-path-steps' });
  const leave = el('button', {
    type: 'button', name: 'focus-leave', class: 'wbs-path-leave', text: t('focus.leave'), title: t('focus.leave_hint'),
    onclick: () => handlers.onPick(null),
  });
  const bar = el('nav', { class: 'wbs-path', hidden: true, 'aria-label': t('focus.path_label') }, [
    el('span', { class: 'wbs-path-label', text: t('focus.path_title') }), list, leave,
  ]);
  container.append(bar);
  let drawn = '[]';

  return {
    element: bar,
    // path: [{ key, text }] von der Wurzel der Karte bis zum gezeigten Ast; leer: kein Fokus
    render(path) {
      const signature = JSON.stringify(path);
      if (signature === drawn) return;
      drawn = signature;
      bar.hidden = path.length === 0;
      list.replaceChildren(...path.map((step, index) => el('li', {}, [index === path.length - 1
        ? el('span', { class: 'wbs-path-current', 'aria-current': 'location', text: step.text })
        : el('button', {
          type: 'button', class: 'wbs-path-step', 'data-key': step.key, text: step.text,
          onclick: () => handlers.onPick(index === 0 ? null : step.key),
        })])));
    },
  };
}
