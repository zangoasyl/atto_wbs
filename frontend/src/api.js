// Datenabruf vom Server. Fehler kommen als ApiError mit einer Art, nach der
// die Oberfläche die passende Meldung wählt.

export class ApiError extends Error {
  // kind: 'auth' (nicht angemeldet), 'forbidden', 'invalid' (Anfrage abgelehnt), 'server', 'network',
  //       'offline' (Server nicht erreichbar, bevor etwas gesendet wurde),
  //       'gone' (das Ziel einer Änderung gibt es nicht mehr),
  //       'busy' (beim Nachsehen: Redmine arbeitet noch am letzten Speichern – siehe state/outcome.js),
  //       'stopped' (die Person hat das Nachsehen abgebrochen),
  //       'superseded' (der Server hat diese Anfrage zum Speichern nicht mehr angenommen: Eine Karte hat schon
  //         nachgefragt, bevor sie eintraf – die im anderen Tab, die denselben Entwurf wiederhergestellt hat),
  //       'duplicate' (dieselbe Anfrage lag dem Server schon vor, etwa weil ein Proxy sie wiederholt hat: Was aus
  //         ihr wurde, sagt er beim Nachfragen),
  //       'void' (die Anfrage ist nie angekommen; der Server hat es bestätigt),
  //       'taken' (nicht gesendet: Ein anderer Tab hat den Entwurf übernommen)
  constructor(kind, message) {
    super(message || kind);
    this.name = 'ApiError';
    this.kind = kind;
  }

  // true: Der Server hat die Anfrage sicher abgelehnt, es wurde nichts
  // gespeichert. false: Der Ausgang ist offen (Netz weg, Zeitüberschreitung,
  // Serverfehler) – ein Teil kann gespeichert sein.
  get definite() {
    return ['auth', 'forbidden', 'invalid', 'offline', 'gone', 'superseded', 'void', 'taken'].includes(this.kind);
  }
}

function kindForStatus(status) {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 422) return 'invalid';
  return 'server';
}

export const ASK_LIMIT_MS = 120_000; // so lange wartet die Karte auf die Antwort auf eine Frage – so lange wie auf Redmine insgesamt
// Wie fetch, gibt aber nach ms auf (die Anfrage gilt dann als gescheitert: 'network'). Nur für Fragen, die nichts ändern –
// eine Anfrage zum Speichern darf so lange dauern, wie Redmine braucht. Kennt der Browser AbortController nicht, wartet sie.
export const within = (ms, fetchImpl = (...args) => globalThis.fetch(...args)) => (url, options) => {
  if (!globalThis.AbortController) return fetchImpl(url, options);
  const control = new globalThis.AbortController();
  globalThis.setTimeout(() => control.abort(), ms); // läuft weiter, wenn die Antwort beginnt: Auch ihr Rest kann ausbleiben. Danach bewirkt es nichts.
  return fetchImpl(url, { ...options, signal: control.signal });
};

// Liest die JSON-Antwort. Eine abgelaufene Sitzung beantwortet Redmine je
// nach Einstellung mit der Anmeldeseite statt mit JSON.
async function readJson(response) {
  const type = response.headers.get('Content-Type') || '';
  if (!type.includes('json')) throw new ApiError('auth', 'Antwort ist kein JSON');
  try {
    return await response.json();
  } catch (error) {
    throw new ApiError('server', error?.message);
  }
}

const csrfToken = () => globalThis.document?.querySelector('meta[name="csrf-token"]')?.content ?? '';

// Schickt body als JSON. Lehnt der Server ab (422, 403, 404, 409) und nennt einen
// Grund, trägt der Fehler dessen Meldung.
export async function postJson(url, body, fetchImpl = globalThis.fetch, token = csrfToken()) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        'X-CSRF-Token': token, 'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiError('network', error?.message);
  }
  if (!response.ok) {
    const detail = [403, 404, 409, 422].includes(response.status) ? await response.json().catch(() => null) : null;
    // Jeder andere Grund – auch „given_up“: im Lauf aufgegeben, ein Teil kann gespeichert sein – lässt den Ausgang offen.
    const known = response.status === 409 && ['superseded', 'duplicate'].includes(detail?.reason) ? detail.reason : kindForStatus(response.status);
    const kind = response.status === 404 ? 'gone' : known;
    throw new ApiError(kind, typeof detail?.error === 'string' ? detail.error : `HTTP ${response.status}`);
  }
  return readJson(response);
}

// Die Kennung einer Anfrage zum Speichern: 32 zufällige Hexziffern. (crypto.randomUUID gibt es nur über HTTPS.)
export const newSaveId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

// Fragt, was aus dem Speichern mit dieser Kennung wurde: body = { save, sent? } → { state, answer?, data? } (siehe state/outcome.js).
export function settleSave(url, body, token, fetchImpl = globalThis.fetch) {
  return postJson(url, body, fetchImpl, token);
}

// gone: Eine 404 heißt hier „das Gesuchte gibt es nicht mehr“ (sonst gilt sie als Fehler des Servers).
export async function getJson(url, fetchImpl = globalThis.fetch, { gone = false } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    });
  } catch (error) {
    throw new ApiError('network', error?.message);
  }
  if (!response.ok) throw new ApiError(gone && response.status === 404 ? 'gone' : kindForStatus(response.status), `HTTP ${response.status}`);
  return readJson(response);
}

// Der Stand der Karte. settle: Die Karte sieht nach einem Speichern mit offenem Ausgang nach, was angekommen ist, und
// der Server kennt die Nachfrage mit der Kennung (settleSave) nicht.
// Solange Redmine noch an einem Speichern derselben Person in diesem Projekt arbeitet, antwortet der Server dann
// mit { busy: true } statt mit einem halben Stand. Ein älterer Server kennt settle nicht und liefert den Stand.
export function getData(url, { settle = false } = {}, fetchImpl = globalThis.fetch) {
  return getJson(settle ? `${url}${url.includes('?') ? '&' : '?'}settle=1` : url, fetchImpl);
}

// Holt das Token, mit dem die Sitzung Änderungen schicken darf. Die Karte
// fragt vor jedem Speichern neu: Nach einer neuen Anmeldung gilt das Token
// der geladenen Seite nicht mehr.
export async function fetchToken(url, fetchImpl = globalThis.fetch) {
  const reply = await getJson(url, fetchImpl);
  if (typeof reply?.token !== 'string' || !reply.token) throw new ApiError('server', 'kein Token');
  return reply.token;
}

// Was die genannten Tickets gerade erlauben, dazu Beschreibung,
// benutzerdefinierte Felder und auf Wunsch der Verlauf.
//   ids: Ticketnummern, fresh: [[Projekt, Tracker]] für noch nicht gespeicherte Tickets
//   state: Je Ticket kommt auch sein Stand mit (state), wie die Karte ihn in issues führt – zum Nachsehen bei
//          einem Ticket, das der geladene Stand nicht führt. Ein älterer Server kennt das nicht und lässt ihn weg.
export function getDetails(url, { ids = [], fresh = [], history = false, state = false } = {}, fetchImpl = globalThis.fetch) {
  const params = new URLSearchParams();
  if (ids.length) params.set('ids', ids.join(','));
  if (fresh.length) params.set('new', fresh.map((pair) => pair.join(':')).join(','));
  if (history) params.set('history', '1');
  if (state) params.set('state', '1');
  const query = params.toString();
  return getJson(query ? `${url}${url.includes('?') ? '&' : '?'}${query}` : url, fetchImpl);
}

// Legt sofort einen Kommentar an: body = { id, notes }.
export function postComment(url, body, token, fetchImpl = globalThis.fetch) {
  return postJson(url, body, fetchImpl, token);
}

// Wertet eine gespeicherte Abfrage für die Karte aus: → { id, ids: [Ticketnummern] }.
export function getQuery(url, id, fetchImpl = globalThis.fetch) {
  return getJson(`${url}${url.includes('?') ? '&' : '?'}id=${encodeURIComponent(id)}`, fetchImpl, { gone: true });
}
