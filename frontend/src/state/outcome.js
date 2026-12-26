// Nachfragen, was aus einem Speichern wurde, dessen Antwort nicht ankam.
//
// Jede Anfrage zum Speichern trägt eine Kennung (newSaveId in api.js); unter ihr hält der Server fest, was daraus
// wurde. Kennt er sie nicht oder ist er älter, muss der Stand der Karte sagen, was angekommen ist – dann fragt sie
// auch, was er nicht führt: die Detail-Felder (detailsInDoubt) und Tickets, die er nicht lädt (unseenStates).
//
// Jede dieser Fragen lässt sich abbrechen, auch wenn der Server schon auf die erste nie antwortet: waiting sagt, dass die
// Karte fragt, stop() hört auf. Der Ausgang bleibt dann offen.
//
// createOutcome({ io, pause, onWait, clock }) →
//   find(doubt)   → Promise<{ state, answer?, made?, data }>; doubt: der Vermerk (model/outcome.js)
//                   'done'     fertig; answer { results, layout } ist die Antwort, die verloren ging
//                   'void'     nie begonnen, und der Server beginnt damit auch nicht mehr: Nichts ist gespeichert
//                   'unknown'  niemand weiß es: am Stand (data) messen. made: was die Person seit dem Senden anlegte – auch,
//                              was der Stand nicht führt (Zeilen wie in data.issues); fehlt bei einem älteren Server
//                   Arbeitet Redmine noch daran, fragt sie von selbst wieder – in wachsenden Abständen, zusammen höchstens
//                   zwei Minuten. Scheitert mit dem Grund; ApiError 'busy': Redmine arbeitet weiter;
//                   'stopped': stop() wurde gerufen, bevor überhaupt feststand, ob Redmine noch arbeitet
//   waiting       'busy': Redmine arbeitet noch; 'asking': die Antwort steht noch aus; null: Es läuft keine Frage
//   stop()        hört auf zu fragen und zu warten, auch mitten in einer Anfrage
//   away(value)   true: Die Person verlässt die Seite – es wird aufgehört und auch nichts Neues begonnen
//   detailsInDoubt(sent, fresh), unseenStates(keys, edits)   siehe dort
// io: siehe app/controller.js. pause(ms) → Promise. onWait(): waiting hat sich geändert. clock() → ms.
import { ApiError } from '../api.js';
import { detailValue, isDetailField } from '../model/fields.js';

const DETAIL_CHUNK = 100; // so viele Tickets nimmt die Auskunft je Anfrage
const PAUSES = [1, 2, 4, 8, 15, 15, 15, 15, 15, 15, 15]; // Sekunden bis zur nächsten Nachfrage; zusammen zwei Minuten
const LIMIT_MS = 120_000; // … auch dann, wenn die Antworten selbst lange dauern

// Der Server räumt seine Aufzeichnungen nach frühestens 30 Tagen weg. „Nie begonnen“ gilt deshalb nur, wenn das Senden
// nicht länger her ist – gemessen an seiner eigenen Uhr: then und now sind die Zeiten der Stände beim Senden und jetzt.
const TRUSTED_MS = 14 * 24 * 60 * 60 * 1000;
export const stillKnown = (then, now) => Date.parse(now) - Date.parse(then) <= TRUSTED_MS; // fehlt eine: NaN, also false

export function createOutcome({ io, pause, onWait = () => {}, clock = () => Date.now() }) {
  let waiting = null;
  let halt = null;
  let left = false;

  function setWaiting(value) {
    if (waiting === value) return;
    waiting = value;
    onWait();
  }

  // Führt eine Frage aus, die sich abbrechen lässt. work(race): Worauf darin gewartet wird, läuft über race(Promise) – das endet mit stop().
  async function stoppable(work) {
    const ended = () => (waiting === 'busy' ? new ApiError('busy', 'Redmine arbeitet noch am letzten Speichern') : new ApiError('stopped', 'abgebrochen'));
    if (left) throw ended();
    const stopped = new Promise((resolve, reject) => { halt = () => reject(ended()); });
    stopped.catch(() => {}); // auch wenn gerade niemand darauf wartet
    setWaiting('asking');
    try {
      return await work((promise) => Promise.race([promise, stopped]));
    } finally {
      halt = null;
      setWaiting(null);
    }
  }

  // Eine Nachfrage. → { state, answer?, data } oder { state: 'busy' }
  async function ask({ save, now, issue_mark: mark }) {
    if (save && io.settle) {
      let reply = null;
      try {
        // sent: Liegt das Senden vor dem Anlegen der Aufzeichnungen, sagt der Server selbst „unbekannt“ statt „nie begonnen“.
        reply = await io.settle({ save, ...(now ? { sent: now } : {}), ...(mark != null ? { issue_mark: mark } : {}) }, io.token ? await io.token() : undefined);
      } catch (error) {
        if (!(error instanceof ApiError && error.kind === 'gone')) throw error; // 404: Der Server kennt die Nachfrage nicht
      }
      if (reply?.state === 'busy') return { state: 'busy' };
      if (reply) {
        const usable = Array.isArray(reply.data?.issues) && (reply.state === 'done' ? Array.isArray(reply.answer?.results) : ['void', 'unknown'].includes(reply.state));
        if (!usable) throw new ApiError('server', 'unerwartete Antwort');
        return reply.state === 'void' && !stillKnown(now, reply.data.now) ? { ...reply, state: 'unknown' } : reply;
      }
    }
    const data = await io.load({ settle: true });
    return data?.busy === true && !Array.isArray(data.issues) ? { state: 'busy' } : { state: 'unknown', data };
  }

  const find = (doubt) => stoppable(async (race) => {
    const begun = clock();
    for (const seconds of [...PAUSES, 0]) {
      const found = await race(ask(doubt));
      if (found.state !== 'busy') return found;
      setWaiting('busy');
      if (!seconds || clock() - begun + seconds * 1000 > LIMIT_MS) break;
      await race(pause(seconds * 1000));
    }
    throw new ApiError('busy', 'Redmine arbeitet noch am letzten Speichern');
  });

  // Fragt die Auskunft zu vielen Tickets in Portionen. each(id, Auskunft | undefined) bekommt jedes.
  // → false, wenn der Server klar absagt oder es keine Auskunft gibt. Bricht die Verbindung ab oder ist die Anmeldung
  // abgelaufen, hat die Karte nichts erfahren: Der Fehler geht an den Aufrufer, und der Ausgang bleibt offen.
  async function askDetails(ids, options, each) {
    if (!io.details) return false;
    if (!ids.length) return true;
    return stoppable(async (race) => {
      for (let start = 0; start < ids.length; start += DETAIL_CHUNK) {
        const part = ids.slice(start, start + DETAIL_CHUNK);
        let answer;
        try {
          answer = await race(io.details({ ids: part, fresh: [], history: false, ...options }));
        } catch (error) {
          if (!(error instanceof ApiError && error.definite && error.kind !== 'auth')) throw error;
          return false;
        }
        for (const id of part) each(id, answer?.issues?.[id]);
      }
      return true;
    });
  }

  const valuesOf = (detail, edits) => Object.fromEntries(edits.flatMap((edit) => Object.keys(edit ?? {})).filter(isDetailField)
    .map((field) => [field, detailValue(detail, field)]));

  // Was Redmine jetzt in den Detail-Feldern führt, die hinausgingen (der geladene Stand kennt sie nicht):
  // { [key]: { feld: wert } | null }. null: Zu diesem Ticket blieb die Auskunft aus – der Server führt es in seiner
  // Antwort nicht oder hat klar abgesagt; was dort angekommen ist, bleibt unbekannt (siehe carryOnEdits).
  async function detailsInDoubt(sent, fresh) {
    const known = new Set(fresh.issues.map((issue) => issue.id));
    const ids = Object.entries(sent.edits ?? {}).filter(([, edit]) => Object.keys(edit).some(isDetailField))
      .map(([key]) => Number(key.slice(1))).filter((id) => known.has(id));
    const found = {};
    const answered = await askDetails(ids, {}, (id, detail) => { found[`i${id}`] = detail ? valuesOf(detail, [sent.edits[`i${id}`]]) : null; });
    if (!answered && io.details) for (const id of ids) found[`i${id}`] ??= null;
    return found;
  }

  // Was Redmine zu geänderten Tickets führt, die der Stand nicht (mehr) lädt (keys: missing aus carryOnEdits):
  // { [key]: { issue, values } } – issue ist die Zeile des Tickets, wie die Karte sie in issues führte (state der
  // Auskunft), values sind seine Detail-Felder, soweit die Änderungen (edits: gesendet und jetzt) sie nennen. Daran misst
  // otherwiseUnseen, ob die Änderung angekommen ist: Dass es das Ticket gibt, belegt das nicht.
  // Ein Ticket fehlt darin, wenn die Auskunft es nicht führt (gelöscht, nicht mehr sichtbar) oder seinen Stand nicht
  // nennt (ein älterer Server) – und ebenso, wenn sie klar absagt oder es keine gibt: Dann ist nichts belegt.
  async function unseenStates(keys, ...edits) {
    const found = {};
    await askDetails(keys.map((key) => Number(key.slice(1))), { state: true }, (id, detail) => {
      if (detail?.state?.id === id) found[`i${id}`] = { issue: detail.state, values: valuesOf(detail, edits.map((edit) => edit[`i${id}`])) };
    });
    return found;
  }

  function away(value) {
    left = value;
    if (left) halt?.();
  }

  return { find, detailsInDoubt, unseenStates, away, stop: () => halt?.(), get waiting() { return waiting; } };
}
