// Verlauf für Rückgängig und Wiederholen. Die Stände sind unveränderliche
// Werte (hier: Auflagen), der Verlauf merkt sich nur ihre Reihenfolge.

const LIMIT = 200;

export function createHistory(initial) {
  let past = [];
  let future = [];
  let current = initial;

  return {
    get current() { return current; },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,

    // Neuer Stand; was sich wiederholen ließe, verfällt.
    push(next) {
      if (next === current) return current;
      past.push(current);
      if (past.length > LIMIT) past.shift();
      future = [];
      current = next;
      return current;
    },

    undo() {
      if (!past.length) return current;
      future.push(current);
      current = past.pop();
      return current;
    },

    redo() {
      if (!future.length) return current;
      past.push(current);
      current = future.pop();
      return current;
    },

    // Tauscht den aktuellen Stand, ohne einen Schritt anzulegen.
    replace(next) {
      current = next;
      return current;
    },

    // Neuer Anfang ohne Verlauf (nach dem Speichern oder Neuladen).
    reset(next) {
      past = [];
      future = [];
      current = next;
      return current;
    },
  };
}
