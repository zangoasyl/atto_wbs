// Kleiner Hinweis am Zeiger während des Ziehens: was Loslassen hier bedeutet
// oder warum es nicht geht.
import { el } from './dom.js';

export function createTip(stage) {
  const tip = el('div', { class: 'wbs-drag-tip', role: 'status', hidden: true });
  stage.append(tip);
  return {
    // verdict: { ok, text } oder null (kein Hinweis)
    set(verdict) {
      tip.textContent = verdict?.text ?? '';
      tip.classList.toggle('wbs-drag-tip-no', Boolean(verdict) && !verdict.ok);
      tip.hidden = !verdict?.text;
    },
    // Rückt den Hinweis neben den Zeiger, ohne die Kartenfläche zu verlassen.
    place(clientX, clientY) {
      if (tip.hidden) return;
      const origin = stage.getBoundingClientRect();
      tip.style.left = `${Math.max(4, Math.min(clientX - origin.left + 16, origin.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${Math.max(4, Math.min(clientY - origin.top + 20, origin.height - tip.offsetHeight - 4))}px`;
    },
    hide() { tip.hidden = true; },
  };
}
