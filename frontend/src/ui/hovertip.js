// Tooltip über einem Knoten der Karte: Betreff, Summen, Warnungen. Er erscheint,
// wenn die Maus eine Weile ruht, und verschwindet bei jeder Handlung.
import { el } from './dom.js';

const DELAY = 400; // ms Ruhe über einem Knoten
const GAP = 14;    // Abstand zum Mauszeiger

// stage: das Element, über dem der Tooltip liegt (position: relative).
// → { schedule(id, contentOf, clientX, clientY), show(content, clientX, clientY), hide(), shownFor }
//   content: { title, note: Text|null, caption: Text|null, lines: [{ label, value, flag }], warnings: [Text] }
export function createHoverTip(stage, { delay = DELAY } = {}) {
  const box = el('div', { class: 'wbs-tip', role: 'tooltip', hidden: true });
  stage.append(box);
  let timer = null;
  let waiting = null; // id, auf den der Wecker gestellt ist
  let shown = null;   // id, dessen Tooltip gerade steht

  function place(clientX, clientY) {
    const origin = stage.getBoundingClientRect();
    let left = clientX - origin.left + GAP;
    let top = clientY - origin.top + GAP;
    // Am Rand weicht der Tooltip auf die andere Seite des Zeigers aus.
    if (left + box.offsetWidth > origin.width - 4) left = clientX - origin.left - GAP - box.offsetWidth;
    if (top + box.offsetHeight > origin.height - 4) top = clientY - origin.top - GAP - box.offsetHeight;
    box.style.left = `${Math.max(4, left)}px`;
    box.style.top = `${Math.max(4, top)}px`;
  }

  function show(content, clientX, clientY) {
    const parts = [el('div', { class: 'wbs-tip-title', text: content.title })];
    if (content.note) parts.push(el('div', { class: 'wbs-tip-note', text: content.note }));
    if (content.lines.length) {
      if (content.caption) parts.push(el('div', { class: 'wbs-tip-caption', text: content.caption }));
      parts.push(el('dl', { class: 'wbs-tip-lines' }, content.lines.flatMap((line) => [
        el('dt', { text: line.label }),
        el('dd', { class: line.flag ? `wbs-flag wbs-flag-${line.flag}` : null, text: line.value }),
      ])));
    }
    if (content.warnings.length) {
      parts.push(el('ul', { class: 'wbs-tip-warnings' }, content.warnings.map((text) => el('li', { text }))));
    }
    box.replaceChildren(...parts);
    box.hidden = false;
    place(clientX, clientY);
  }

  function hide() {
    clearTimeout(timer);
    timer = null;
    waiting = null;
    shown = null;
    box.hidden = true;
  }

  return {
    element: box,
    get shownFor() { return shown; },
    show,
    hide,
    // Stellt den Wecker für den Knoten id (neu). Über demselben Knoten bleibt ein
    // schon gezeigter Tooltip stehen; contentOf() wird erst beim Zeigen gefragt
    // und darf null liefern (dann erscheint nichts).
    schedule(id, contentOf, clientX, clientY) {
      if (shown === id) return;
      if (shown !== null) hide();
      clearTimeout(timer);
      waiting = id;
      timer = setTimeout(() => {
        timer = null;
        if (waiting !== id) return;
        waiting = null;
        const content = contentOf();
        if (!content) return;
        shown = id;
        show(content, clientX, clientY);
      }, delay);
    },
  };
}
