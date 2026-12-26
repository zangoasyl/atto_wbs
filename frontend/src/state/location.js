// Der Fokus auf einen Ast steht in der Adresse: …/atto_wbs#focus=i12. So
// lässt er sich verlinken, und „Zurück“ im Browser führt wieder hinaus.

const KEY = /^[ip][1-9]\d{0,14}$/; // gespeicherte Tickets und Projekte; neue Tickets (n…) haben keine Adresse

// '#focus=i12' → 'i12'; alles andere → null
export function parseFocus(hash) {
  if (typeof hash !== 'string') return null;
  let value;
  try {
    value = new URLSearchParams(hash.replace(/^#/, '')).get('focus');
  } catch {
    return null;
  }
  return value !== null && KEY.test(value) ? value : null;
}

// 'i12' → '#focus=i12'; ohne Fokus und für neue Tickets ''
export function focusHash(key) {
  return typeof key === 'string' && KEY.test(key) ? `#focus=${key}` : '';
}

// Nennt die Adresse überhaupt einen Fokus – auch einen, mit dem sich nichts anfangen lässt?
export function focusAsked(hash) {
  if (typeof hash !== 'string') return false;
  try {
    return new URLSearchParams(hash.replace(/^#/, '')).has('focus');
  } catch {
    return false;
  }
}
