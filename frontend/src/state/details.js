// Zwischenspeicher für die Details einzelner Tickets: erlaubte Werte,
// Sperren, Beschreibung, benutzerdefinierte Felder, Verlauf. Die Karte lädt
// sie erst, wenn jemand ein Ticket bearbeitet, und immer für alle gewählten
// Tickets in einer Anfrage.
//
// Ein Eintrag gilt für den Stand (updated_on), mit dem die Karte das Ticket
// kennt. Lädt die Karte neu und bringt einen anderen Stand mit, werden die
// Details beim nächsten Bedarf neu geholt.
//
// load({ ids, fresh: [[Projekt, Tracker]], history }) → Promise der Serverantwort
//   { issues: { id: Detail }, new: { 'p:t': Detail }, users, versions }

const CHUNK = 100; // mehr Tickets nimmt der Server je Anfrage nicht an
const FRESH_CHUNK = 20; // und mehr Paare aus Projekt und Tracker (für neue Tickets) auch nicht

export function createDetails({ load }) {
  const byId = new Map();    // id → { stamp, detail | null, history }
  const fresh = new Map();   // 'p:t' → Detail | null
  const flying = new Map();  // id → { stamp, history, promise }
  const flyingFresh = new Map(); // 'p:t' → Promise
  const handlers = new Set();
  let epoch = 0;             // steigt beim Vergessen; ältere Antworten verfallen

  const entryFor = (id, stamp) => {
    const entry = byId.get(id);
    return entry && entry.stamp === stamp ? entry : null;
  };

  async function request(issues, pairs, history) {
    const started = epoch;
    const answer = await load({ ids: issues.map((issue) => issue.id), fresh: pairs, history });
    if (started !== epoch) return;
    for (const { id, stamp } of issues) byId.set(id, { stamp, detail: answer?.issues?.[id] ?? null, history });
    for (const [project, tracker] of pairs) fresh.set(`${project}:${tracker}`, answer?.new?.[`${project}:${tracker}`] ?? null);
    const lookups = { users: answer?.users ?? {}, versions: answer?.versions ?? {} };
    for (const handler of [...handlers]) handler(lookups);
  }

  return {
    // Die Details des Tickets, wenn sie für diesen Stand geladen sind; sonst null.
    peek(id, stamp) {
      return entryFor(id, stamp)?.detail ?? null;
    },

    hasHistory(id, stamp) {
      const entry = entryFor(id, stamp);
      return Boolean(entry?.detail && entry.history);
    },

    // true, wenn der Server zu diesem Ticket nichts geliefert hat (gelöscht oder nicht sichtbar).
    unavailable(id, stamp) {
      const entry = entryFor(id, stamp);
      return Boolean(entry) && entry.detail === null;
    },

    // true, wenn der Server für ein neues Ticket in diesem Projekt und Tracker nichts liefert.
    unavailableFresh(projectId, trackerId) {
      const key = `${projectId}:${trackerId}`;
      return fresh.has(key) && fresh.get(key) === null;
    },

    // Auskunft für ein noch nicht gespeichertes Ticket in Projekt und Tracker.
    peekFresh(projectId, trackerId) {
      return fresh.get(`${projectId}:${trackerId}`) ?? null;
    },

    // Lädt, was fehlt. issues: [{ id, stamp }], fresh: [[Projekt, Tracker]].
    // Schlägt fehl, wenn eine der nötigen Anfragen scheitert.
    async ensure({ issues = [], fresh: pairs = [], history = false } = {}) {
      const waits = [];
      const need = [];
      const seen = new Set();
      for (const { id, stamp } of issues) {
        if (seen.has(id)) continue;
        seen.add(id);
        const have = entryFor(id, stamp);
        if (have && (have.detail === null || have.history || !history)) continue;
        const running = flying.get(id);
        if (running && running.stamp === stamp && (running.history || !history)) waits.push(running.promise);
        else need.push({ id, stamp });
      }
      const needPairs = [];
      for (const [project, tracker] of pairs) {
        const key = `${project}:${tracker}`;
        if (fresh.has(key) || seen.has(key)) continue;
        seen.add(key);
        if (flyingFresh.has(key)) waits.push(flyingFresh.get(key));
        else needPairs.push([project, tracker]);
      }

      // Tickets und Paare gehen in Portionen, jede Anfrage nimmt von beiden, was noch offen ist.
      const rounds = Math.max(Math.ceil(need.length / CHUNK), Math.ceil(needPairs.length / FRESH_CHUNK));
      for (let round = 0; round < rounds; round += 1) {
        const chunk = need.slice(round * CHUNK, (round + 1) * CHUNK);
        const chunkPairs = needPairs.slice(round * FRESH_CHUNK, (round + 1) * FRESH_CHUNK);
        const promise = request(chunk, chunkPairs, history).finally(() => {
          for (const { id } of chunk) if (flying.get(id)?.promise === promise) flying.delete(id);
          for (const [project, tracker] of chunkPairs) {
            if (flyingFresh.get(`${project}:${tracker}`) === promise) flyingFresh.delete(`${project}:${tracker}`);
          }
        });
        for (const { id, stamp } of chunk) flying.set(id, { stamp, history, promise });
        for (const [project, tracker] of chunkPairs) flyingFresh.set(`${project}:${tracker}`, promise);
        waits.push(promise);
      }
      await Promise.all(waits);
    },

    // Nach einer eigenen Änderung am Server (Kommentar): Der Eintrag gilt für
    // den neuen Stand weiter; change(detail) liefert die angepassten Details.
    touch(id, stamp, change) {
      const entry = byId.get(id);
      if (!entry?.detail) return;
      byId.set(id, { ...entry, stamp, detail: change(entry.detail) });
    },

    // Ohne Angabe alles, sonst die genannten Tickets. Laufende Antworten verfallen.
    forget(ids) {
      epoch += 1;
      flying.clear();
      flyingFresh.clear();
      if (ids) {
        for (const id of ids) byId.delete(id);
      } else {
        byId.clear();
        fresh.clear();
      }
    },

    // handler({ users, versions }) nach jeder Antwort; liefert die Funktion zum Abmelden.
    onChange(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
}
