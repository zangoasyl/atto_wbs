// Treffer einer gespeicherten Abfrage: welche Tickets sie trifft, wann neu gefragt wird und welche
// Antwort noch zählt. Ohne Oberfläche; die Karte zeichnet neu, wenn onChange ruft.
//
// createQueryHits({ load(query) → Promise<{ ids }>, onChange({ first }) }) →
//   ids       Set der Ticketnummern oder null (nichts gewählt, noch nicht geladen, gescheitert)
//   state     'idle' | 'loading' | 'failed' | 'gone'
//   choose(query)   die gewählte Abfrage (null: keine); ein Wechsel verwirft, was noch unterwegs ist
//   ensure(issues)  sorgt dafür, dass die Treffer zu dieser Ticketliste gehören (fragt je Liste einmal)
//   refresh()       beim nächsten ensure neu fragen, auch für dieselbe Liste
import { ApiError } from '../api.js';

export function createQueryHits({ load, onChange }) {
  let query = null;
  let ids = null;
  let state = 'idle';
  let run = 0;          // laufende Nummer des Abrufs – ein überholter zählt nicht mehr
  let askedFor = null;  // Ticketliste, für die zuletzt gefragt wurde

  return {
    get ids() { return ids; },
    get state() { return state; },

    choose(next) {
      if (next === query) return;
      query = next;
      ids = null;
      askedFor = null;
      state = 'idle';
      run += 1; // auch beim Abwählen: Die späte Antwort der alten Abfrage soll nichts mehr ändern
    },

    refresh() {
      askedFor = null;
    },

    ensure(issues) {
      if (query == null || askedFor === issues) return;
      askedFor = issues;
      run += 1;
      const mine = run;
      const first = ids === null;
      if (first) state = 'loading';
      load(query).then((reply) => {
        if (mine !== run) return;
        ids = new Set(reply.ids);
        state = 'idle';
        onChange({ first }); // first: erst jetzt steht fest, was passt
      }, (error) => {
        if (mine !== run) return;
        ids = null;
        state = error instanceof ApiError && error.kind === 'gone' ? 'gone' : 'failed';
        onChange({ first: false });
      });
    },
  };
}
