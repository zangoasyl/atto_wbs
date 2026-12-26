// Eingabefeld für den Betreff, direkt über dem Knoten.
// Enter übernimmt, Esc verwirft; verliert das Feld den Fokus, wird übernommen.
import { el } from './dom.js';

// options: { stage, rect: DOMRect des Knotens, offsetX: Beginn des Betreffs im Knoten (Bildschirm-px),
//            zoom, value, label, maxLength: längste Eingabe (sonst 255), onCommit(text, via), onCancel(text, via) }
// Liefert { place({ rect, offsetX, zoom }), close(), commit(), dirty } – close beendet die Eingabe ohne
// Rückruf, commit übernimmt sie; dirty: Der Text weicht vom Anfangswert ab.
export function openEditor({ stage, rect, offsetX = 0, zoom = 1, value = '', label, maxLength = 255, onCommit, onCancel }) {
  const input = el('input', { class: 'wbs-editor', type: 'text', maxlength: maxLength, 'aria-label': label, autocomplete: 'off' });
  input.value = value;

  // Setzt die Eingabe über den Knoten; nach Zoomen oder Verschieben erneut aufrufen.
  function place(at) {
    const origin = stage.getBoundingClientRect();
    const scale = Math.min(1.4, Math.max(0.85, at.zoom)); // lesbar auch bei kleinem Zoom
    const left = Math.max(4, at.rect.left - origin.left + at.offsetX - 4);
    Object.assign(input.style, {
      left: `${left}px`,
      top: `${at.rect.top - origin.top + at.rect.height / 2}px`,
      width: `${Math.max(120, Math.min(origin.width - left - 4, Math.max(220, at.rect.width - at.offsetX + 12)))}px`,
      fontSize: `${13 * scale}px`,
    });
  }
  place({ rect, offsetX, zoom });

  // via: 'key' (Tastatur – der Fokus soll in der Karte bleiben) oder 'blur'
  // (die Person hat woandershin geklickt oder die Karte bewegt).
  let done = false;
  const finish = (callback, via) => {
    if (done) return;
    done = true;
    const text = input.value;
    input.remove();
    callback?.(text, via);
  };

  input.addEventListener('keydown', (event) => {
    // Strg+S geht an die Karte weiter: Sie übernimmt die Eingabe und speichert.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return;
    event.stopPropagation(); // alle anderen Kürzel der Karte gelten beim Tippen nicht
    if (event.isComposing) return; // Enter einer Eingabemethode bestätigt nur das Zeichen
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(onCommit, 'key');
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finish(onCancel, 'key');
    } else if (event.key === 'Tab') {
      event.preventDefault(); // der Fokus bleibt in der Karte
      finish(onCommit, 'key');
    }
  });
  input.addEventListener('blur', () => finish(onCommit, 'blur'));
  // Klicks und Mausrad im Feld sollen die Karte nicht bewegen.
  for (const type of ['pointerdown', 'click', 'dblclick', 'wheel']) {
    input.addEventListener(type, (event) => event.stopPropagation());
  }

  stage.append(input);
  input.focus({ preventScroll: true });
  input.select();
  return {
    place,
    close: () => finish(null),
    commit: () => finish(onCommit, 'blur'),
    get dirty() { return !done && input.value !== value; },
  };
}
