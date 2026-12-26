// Hinweise und Fehlermeldungen über der Kartenfläche. Mehrere Hinweise
// können gleichzeitig stehen; jeder hat eine Kennung.
import { el } from './dom.js';

const WIDEST = 640;    // px: breiter liest sich ein Hinweis nicht besser
const READABLE = 280;  // px: Schmaler wird ein langer Hinweis zur Säule
const GAP = 12;        // px: Abstand zum Rand der Fläche und zu dem, was daneben steht

// Wo die Hinweise stehen, damit sie lesbar sind und weder Legende noch Änderungsliste sie überdecken (alles in px):
//   stage    die Breite der Kartenfläche
//   legend   so weit reicht die Legende von links herein, panel die Änderungsliste von rechts (0: steht nicht da)
//   natural  so breit wären die Hinweise ohne Umbruch
// Mittig über der Karte; liegt dort etwas, daneben. Bleibt neben der Legende zu wenig, nehmen sie auch deren Breite
// ein, und die Legende muss unter sie rücken (below).
// → { left, right: Abstand zu den Rändern der Fläche, below }
export function noticeSpot({ stage, legend = 0, panel = 0, natural = WIDEST }) {
  const right = stage - panel - 2 * GAP >= READABLE ? panel : 0; // nimmt die Liste alles ein, stehen sie unter ihr
  const below = legend > 0 && stage - legend - right - 2 * GAP < Math.min(READABLE, natural);
  const from = (below ? 0 : legend) + GAP;
  const to = stage - right - GAP;
  const width = Math.min(WIDEST, to - from);
  const left = Math.max(from, Math.min((stage - WIDEST) / 2, to - width));
  return { left, right: stage - left - width, below };
}

export function createNotice(stage) {
  const box = el('div', { class: 'wbs-notice', role: 'status', hidden: true });
  stage.append(box);
  // Legende und Änderungsliste entstehen nach den Hinweisen; ab dem ersten Hinweis zählt auch, wenn sie auf- und zugehen.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => requestAnimationFrame(place)) : null;
  const observed = new Set();
  const neighbour = (selector) => {
    const node = stage.querySelector(selector);
    if (node && !observed.has(node)) {
      observed.add(node);
      observer?.observe(node);
    }
    return node?.offsetWidth ? node : null; // was verborgen ist, hat keine Breite
  };
  observer?.observe(stage);

  function place() {
    let below = 0;
    if (!box.hidden) {
      const legend = neighbour('.wbs-legend');
      const panel = neighbour('.wbs-pending');
      box.style.width = 'max-content';
      const natural = box.offsetWidth;
      box.style.width = '';
      const spot = noticeSpot({
        stage: stage.clientWidth, legend: legend ? legend.offsetLeft + legend.offsetWidth : 0, panel: panel?.offsetWidth ?? 0, natural,
      });
      box.style.left = `${spot.left}px`;
      box.style.right = `${spot.right}px`;
      // Reicht die Höhe nicht, gehen die Hinweise vor: über dem Übersichtsfenster und, wenn es sein muss, zum Rollen.
      box.classList.remove('wbs-notice-tight');
      const bottom = box.offsetTop + box.offsetHeight;
      const minimap = neighbour('.wbs-minimap');
      const hidden = minimap && bottom > minimap.offsetTop && box.offsetLeft + box.offsetWidth > minimap.offsetLeft;
      box.classList.toggle('wbs-notice-tight', Boolean(hidden) || bottom > stage.clientHeight - GAP);
      if (spot.below) below = box.offsetTop + box.offsetHeight;
    }
    stage.style.setProperty('--wbs-notice-bottom', `${below}px`); // die Legende rückt darunter (Stylesheet)
  }

  const items = new Map();
  const timers = new Map();

  const ranks = new Map(); // Kennung → was zuerst zu lesen ist, steht oben (siehe show)
  const signs = new Map(); // Kennung → woran sich zeigt, dass derselbe Hinweis schon steht

  // Was schon steht, bleibt im Dokument: Ein Hinweis, der nur wieder verlangt wird, verliert weder
  // den Tastaturfokus noch einen halben Klick, und ein Bildschirmleser liest ihn nicht noch einmal.
  function refresh() {
    const wanted = [...items.keys()].sort((a, b) => ranks.get(b) - ranks.get(a)).map((id) => items.get(id)); // bei Gleichstand: wie gekommen
    for (const child of [...box.children]) if (!wanted.includes(child)) child.remove();
    wanted.forEach((item, index) => {
      if (box.children[index] !== item) box.insertBefore(item, box.children[index] ?? null);
    });
    box.hidden = items.size === 0;
    place();
  }

  function hide(id) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    signs.delete(id);
    if (items.delete(id)) refresh();
  }

  return {
    // kind: 'info' | 'error'
    // options: { actions: [{ name, label, onClick }], timeout: ms bis zum Ausblenden, closable: boolean,
    //            rank: Höheres steht weiter oben (auf einer schmalen Karte passt nicht alles hin); sonst 0 }
    show(id, text, kind = 'info', { actions = [], timeout = 0, closable = false, rank = 0 } = {}) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      ranks.set(id, rank);
      // Ein bleibender Hinweis, der unverändert wieder verlangt wird (jede Zeichnung fragt neu), bleibt
      // stehen; nur seine Schaltflächen bekommen die neuen Handlungen. Hinweise mit Frist melden ein
      // Ereignis und werden jedes Mal neu gezeigt – auch für den Bildschirmleser.
      const sign = JSON.stringify([text, kind, closable, actions.map((action) => [action.name, action.label])]);
      if (timeout <= 0 && signs.get(id) === sign && items.has(id)) {
        const shown = [...items.get(id).querySelectorAll('button')];
        actions.forEach((action, index) => { shown[index].onclick = action.onClick; });
        return;
      }
      if (timeout > 0) signs.delete(id);
      else signs.set(id, sign);
      const buttons = actions.map((action) => el('button', { type: 'button', name: action.name, text: action.label, onclick: action.onClick }));
      if (closable) buttons.push(el('button', { type: 'button', name: 'dismiss', class: 'wbs-icon-button', text: '×', 'aria-label': 'OK', onclick: () => hide(id) }));
      items.set(id, el('div', { class: `wbs-notice-item wbs-notice-${kind}${buttons.length ? ' wbs-notice-actions' : ''}` }, [
        el('span', { text }), ...(buttons.length ? [el('div', { class: 'wbs-notice-buttons' }, buttons)] : []),
      ]));
      if (timeout > 0) timers.set(id, setTimeout(() => hide(id), timeout));
      refresh();
    },
    hide,
  };
}
