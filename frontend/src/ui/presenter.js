// Präsentation: die Leiste mit dem Namen und den Summen des gezeigten Asts und den
// Schaltflächen zum Blättern. Sie gehört zu einer Fläche über der ganzen Karte: Die Karte
// darunter bekommt währenddessen keine Maus – nichts lässt sich wählen, ziehen oder öffnen –,
// und ein Klick auf die Fläche blättert weiter.
import { el } from './dom.js';
import { t } from '../i18n.js';

// stage: das Element der Karte. handlers: { onPrev(byKeyboard), onNext(byKeyboard), onClose }
//   byKeyboard: die Schaltfläche wurde mit Enter oder Leertaste bedient, nicht mit der Maus
// → { element, setShown(boolean), inset: Höhe der Leiste (so viel der Fläche ist unten belegt),
//     buttons: die Schaltflächen in ihrer Reihenfolge (für die Tab-Taste),
//     render({ index, total, title, lines: [{ label, value, flag }] }) }
export function createPresenter(stage, handlers) {
  const act = (handler) => (event) => {
    event.stopPropagation(); // ein Klick auf eine Schaltfläche ist kein Klick auf die Karte (der blättert weiter)
    handler(event.detail === 0); // ein Klick ohne Maus hat keine Klickzahl
  };
  const button = (name, label, hint, handler) => el('button', { type: 'button', name, title: hint, 'aria-label': hint, text: label, onclick: act(handler) });
  const prev = button('present-prev', '‹', t('present.prev'), handlers.onPrev);
  const next = button('present-next', '›', t('present.next'), handlers.onNext);
  const close = button('present-close', '✕', t('present.close'), handlers.onClose);
  // „2 / 5“ ist fürs Auge; angesagt wird „Schritt 2 von 5“ zusammen mit dem Ast.
  const position = el('span', { class: 'wbs-present-position', 'aria-hidden': 'true' });
  const spoken = el('span', { class: 'wbs-visually-hidden' });
  const title = el('div', { class: 'wbs-present-title' });
  const lines = el('dl', { class: 'wbs-present-lines' });
  const panel = el('div', { class: 'wbs-present-panel', role: 'status', 'aria-live': 'polite' }, [spoken, title, lines]);
  const controls = el('div', { class: 'wbs-present-controls' }, [prev, position, next, close]);
  const bar = el('div', { class: 'wbs-present-bar' }, [panel, controls]);
  const element = el('div', { class: 'wbs-present', hidden: true }, [bar]);
  // Klicks in der Leiste blättern nicht (ihr Text soll sich markieren lassen).
  bar.addEventListener('click', (event) => event.stopPropagation());
  element.addEventListener('click', () => handlers.onNext());
  element.addEventListener('contextmenu', (event) => event.preventDefault());
  // Das Rad gehört nicht der Karte darunter und nicht der Seite.
  element.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
  stage.append(element);

  return {
    element,
    setShown(shown) { element.hidden = !shown; },
    get inset() { return element.hidden ? 0 : bar.offsetHeight; },
    buttons: [prev, next, close],
    render(step) {
      title.textContent = step.title;
      lines.replaceChildren(...step.lines.map((line) => el('div', { class: 'wbs-present-line' }, [
        el('dt', { text: line.label }),
        el('dd', { class: line.flag ? `wbs-flag wbs-flag-${line.flag}` : null, text: line.value }),
      ])));
      lines.hidden = !step.lines.length;
      position.textContent = `${step.index + 1} / ${step.total}`;
      spoken.textContent = t('present.step', { index: step.index + 1, total: step.total });
      prev.disabled = step.index === 0;
      next.disabled = step.index >= step.total - 1;
    },
  };
}
