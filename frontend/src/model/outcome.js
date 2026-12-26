// Was aus einer Anfrage zum Speichern wurde, deren Antwort die Karte nicht bekam. Reine Funktionen; wie die Karte
// nachfragt, steht in state/outcome.js, was sie daraus macht, in app/controller.js.
//
// Der Vermerk (doubt) hält fest, was mit der Anfrage hinausging – reines JSON. Er entsteht, BEVOR sie hinausgeht, und
// liegt mit im Entwurf (inDoubt): So weiß die Karte auch nach einem Absturz oder Neuladen mitten im Speichern Bescheid.
//   save     die Kennung der Anfrage: Unter ihr hält der Server fest, was daraus wurde. Ältere Entwürfe haben keine
//   now      die Serverzeit des Stands beim Senden, wenn der Server sie nennt; user: die Nummer der Person, die sendet
//   created  { [key]: neues Ticket }            known    [Nummer]: die Tickets, die es da schon gab
//   issue_mark  die höchste Ticketnummer dieses Stands, wenn der Server sie nennt: Ein neues Ticket trägt eine höhere
//   edits    { [key]: { feld: wert } }          was      die Werte davor (siehe sentBases)
//   deleted  [key]: gelöscht samt dem, was dabei mitgeht
//   erased   { [key]: [Nummer] }: je Löschauftrag, was mit ihm geht
//   names    { [key]: Betreff } der geänderten und gelöschten Tickets, für die Meldungen nach dem Neuladen
//   before   was dieses Speichern mit früheren Anfragen schon erreicht hat (siehe savedBefore); fehlt, wenn es die erste ist
//   frames   die Anordnung (siehe arrangementInDoubt); eine Anfrage trägt entweder Tickets oder Anordnung
//   bases    nur in der Karte, nach dem Zurückholen eines ungeklärten Entwurfs: die Grundwerte, die er mitbrachte
//            (siehe snapshotBases) – der geladene Stand ist nicht der, auf dem die Änderungen beruhen
import { buildTree, isDescendant } from './tree.js';
import {
  emptyOverlay, effectiveIssues, sentBases, carryOnEdits, carryOnShown, carryOn, adoptCreated, rebase, reviveDraft, holdUnseen, goneTargets,
  goneIssues, otherwiseUnseen,
} from './overlay.js';
import { carryOnLayout } from './arrange.js';
import { carryOnDecor } from './decor.js';
import { carryOnFrames, dropSentFrames, framesFor, matchCreatedFrames, settleSentFrames } from './frames.js';
import { isDetailField, sameValue } from './fields.js';

const SAVED = ['created', 'updated', 'deleted', 'unchanged'];
const REFUSED = ['conflict', 'rejected', 'skipped'];

// Was der neue Stand den Änderungen genommen hat und was sonst zu melden ist (siehe onLost im Controller).
export const NOTHING_LOST = () => ({ moves: [], created: [], reasons: {}, deleted: [], stuck: [], dropped: [], hidden: [], appeared: [], vanished: [], unknown: [] });
// Weitere Listen kommen nur vor, wenn etwas darin steht.
const filled = (lists) => Object.fromEntries(Object.entries(lists).filter(([, list]) => (Array.isArray(list) ? list : Object.keys(list)).length));

// Die Betreffe (names) der gemeldeten Tickets, die der geladene Stand nicht kennt.
function subjectsFor(lost, names, payload) {
  const known = keysOf(payload.issues);
  const listed = ['dropped', 'hidden', 'vanished', 'outside', 'partly', 'turned', 'stays', 'lapsed'].flatMap((name) => lost[name] ?? [])
    .map((item) => item.key ?? item);
  return Object.fromEntries(listed.filter((key) => names[key] != null && !known.has(key)).map((key) => [key, names[key]]));
}

const treeOf = (payload, overlay) => buildTree({ ...payload, issues: effectiveIssues(payload, overlay) });
const keysOf = (issues) => new Set(issues.map((issue) => `i${issue.id}`));
const sameEntry = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => name in a && name in b && sameValue(a[name], b[name]));

// Der Vermerk zu einer Portion Ticket-Änderungen (part, aus toRequest): die neuen Tickets, die Änderungen an
// bestehenden und die Löschaufträge samt dem, was sie mitlöschen. Nicht dabei sind Änderungen an strittigen Tickets:
// Sie können nicht angekommen sein (overlay trägt sie schon als Konflikt, siehe holdUnseen).
export function ticketsInDoubt(payload, overlay, part) {
  const keys = (op) => new Set(part.filter((change) => change.op === op).map((change) => change.key ?? `i${change.id}`));
  const [made, edited] = [keys('create'), keys('update')];
  const erased = Object.fromEntries(part.filter((change) => change.op === 'delete').map((change) => [`i${change.id}`, change.base?.descendants ?? []]));
  const gone = new Set(Object.entries(erased).flatMap(([key, below]) => [key, ...below.map((id) => `i${id}`)]));
  const only = (entries, wanted) => Object.fromEntries(Object.entries(entries).filter(wanted));
  const sent = { ...overlay, created: only(overlay.created, ([key]) => made.has(key)), deleted: overlay.deleted.filter((key) => gone.has(key)) };
  const at = treeOf(payload, { ...sent, edits: only(overlay.edits, ([key]) => edited.has(key)) });
  sent.edits = only(overlay.edits, ([key]) => edited.has(key) && !at.nodes.get(key)?.removed && overlay.held?.[key]?.status !== 'conflict');
  return {
    ...(payload.issue_mark != null ? { issue_mark: payload.issue_mark } : {}),
    created: sent.created, known: payload.issues.map((issue) => issue.id), edits: sent.edits, was: sentBases(payload, sent), deleted: sent.deleted, erased,
    names: Object.fromEntries(payload.issues.filter((issue) => edited.has(`i${issue.id}`) || gone.has(`i${issue.id}`)).map((issue) => [`i${issue.id}`, issue.subject])),
  };
}

// Der Vermerk zu einem Speichern der Anordnung (nodes, frames: wie gesendet) – sein Teil frames:
//   sent, known  die neuen Rahmen und die Rahmen, die es da schon gab; since, mark: die Serverzeit und die Rahmen-Marke
//                dieses Stands, wenn der Server sie nennt (siehe matchCreatedFrames)
//   went, was    was sonst hinausging – Plätze, Farben, Symbole, Änderungen an bestehenden Rahmen – und die geladenen
//                Einträge und Rahmen davor (siehe carryOnArrangement); fehlen, wenn nur neue Rahmen hinausgingen
export function arrangementInDoubt(payload, nodes, frames) {
  const loaded = payload.layout ?? {};
  const only = (fresh) => Object.fromEntries(Object.entries(frames).filter(([key, frame]) => (key[0] === 'x') === fresh && (frame || !fresh)));
  const went = { nodes, frames: only(false) };
  const was = {
    nodes: Object.fromEntries(Object.keys(nodes).filter((key) => loaded.nodes?.[key]).map((key) => [key, loaded.nodes[key]])),
    frames: Object.fromEntries(framesFor(payload, emptyOverlay()).filter((frame) => frame.key in went.frames).map(({ key, ...frame }) => [key, frame])),
  };
  const more = Object.keys(went.nodes).length + Object.keys(went.frames).length > 0;
  return {
    created: {}, known: payload.issues.map((issue) => issue.id), edits: {}, was: {}, deleted: [],
    frames: {
      sent: only(true), known: (loaded.frames ?? []).map((frame) => `f${frame.id}`),
      ...(payload.now ? { since: payload.now } : {}), ...(loaded.frame_mark != null ? { mark: loaded.frame_mark } : {}), ...(more ? { went, was } : {}),
    },
  };
}

// Was ein Speichern (summary: sein Ergebnis bisher) schon erreicht hat, als Teil des Vermerks zu seiner nächsten Anfrage:
// Erfährt die Person erst nach dem Neuladen, was aus der wurde, soll die Meldung nicht verschweigen, was davor gelang.
export function savedBefore({ status, error, ...done }) {
  return Object.values(done).some(Boolean) ? { before: done } : {};
}
// Das Ergebnis eines Speicherns, dessen letzte Anfrage erst jetzt geklärt ist: counts und layout sagen, was aus ihr wurde
// (answer null: Sie kam nie an – lost), before, was davor schon gelungen war.
export function wholeSave({ before = {} }, counts, answer) {
  const sum = Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, (before[name] ?? 0) + count]));
  return { ...before, ...sum, ...layoutSummary(answer?.layout, before), ...(answer ? {} : { lost: true }) };
}

// Die Auflage, wie sie nach dem Vermerk hinausging.
export const sentOf = (doubt) => ({
  ...emptyOverlay(), created: doubt.created ?? {}, edits: doubt.edits ?? {}, deleted: doubt.deleted ?? [], erased: doubt.erased ?? {},
});
const idsOf = (made) => Object.fromEntries(made.map((result) => [result.key, `i${result.id}`]));

// Die Detail-Felder aus dem, was hinausging: { [key]: { feld: wert } } – nur für Tickets, die der Stand führt
// und deren Wert davor bekannt ist. Leer heißt: Es gibt dazu nichts nachzusehen.
export function detailEdits(sent, was, data) {
  const known = keysOf(data.issues);
  const out = {};
  for (const [key, edit] of Object.entries(sent.edits ?? {})) {
    const fields = Object.entries(edit).filter(([field]) => isDetailField(field) && known.has(key) && field in (was[key] ?? {}));
    if (fields.length) out[key] = Object.fromEntries(fields);
  }
  return out;
}

// Neue Tickets, die hinausgingen, inzwischen wieder entfernt wurden und trotzdem in Redmine stehen:
// made sind die angekommenen, kept die Auflage jetzt. → [{ key: 'i<Nummer>', subject }]
const appearedOf = (made, sent, kept) => made.filter((result) => !(result.key in kept.created))
  .map((result) => ({ key: `i${result.id}`, subject: sent.created[result.key].subject }));

// Was von der gesendeten Anordnung im Stand jetzt (fresh) steht, ist angekommen. Hat die Person es inzwischen
// zurückgenommen, wird die Rücknahme zur Änderung zurück (wie carryOnEdits bei Tickets) – die Karte bietet wieder
// zum Speichern an, was sie zeigt.
// Vor rebase zu rufen: Danach fehlt der Auflage, was jetzt so gespeichert ist – behalten sähe aus wie zurückgenommen.
//   went, was: aus dem Vermerk (arrangementInDoubt)
export const carryOnArrangement = (overlay, { went, was }, fresh) => carryOnFrames(
  carryOnDecor(carryOnLayout(overlay, went?.nodes, was?.nodes, fresh), went?.nodes, was?.nodes, fresh), went?.frames, was?.frames, fresh,
);

const PLACE = ['pos', 'side', 'rank'];
const equal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null); // ein Platz ist [längs, quer]: Die Reihenfolge zählt

// Wie carryOnShown (model/overlay.js), für die Anordnung: Was hinausging und im geladenen Stand schon so steht, hat die
// Person nicht zurückgenommen, auch wenn die Auflage es nicht mehr nennt.
//   made  { 'x1': 'f17' }: welche der gesendeten neuen Rahmen (sent) angekommen sind, soweit bekannt
function arrangementShown(overlay, { went, sent = {} }, payload, made) {
  const layout = { ...overlay.layout };
  const decor = { ...overlay.decor };
  const frames = { ...overlay.frames };
  const loaded = payload.layout?.nodes ?? {};
  for (const [key, entry] of Object.entries(went?.nodes ?? {})) {
    const now = loaded[key] ?? {};
    if (!entry) {
      if (!(key in layout) && now.parent == null) layout[key] = null;
      continue;
    }
    const place = now.parent === entry.parent ? now : {};
    for (const field of PLACE) {
      const open = layout[key] !== null && !(layout[key] && (field in layout[key] || layout[key].parent !== entry.parent));
      if (field in entry && open && equal(place[field], entry[field])) layout[key] = { parent: entry.parent, ...layout[key], [field]: entry[field] };
    }
    if ('color' in entry && !('color' in (decor[key] ?? {})) && (now.color ?? null) === entry.color) decor[key] = { ...decor[key], color: entry.color };
    if ('icons' in entry && !('icons' in (decor[key] ?? {})) && equal(now.icons ?? [], entry.icons)) decor[key] = { ...decor[key], icons: entry.icons };
  }
  const stands = new Map(framesFor(payload, emptyOverlay()).map(({ key, ...frame }) => [key, frame]));
  for (const [key, frame] of Object.entries(went?.frames ?? {})) {
    if (key in frames) continue;
    const now = stands.get(key);
    if (frame ? now?.label === frame.label && now.color === frame.color : !now) frames[key] = frame;
  }
  for (const [key, saved] of Object.entries(made ?? {})) {
    if (key in frames || !sent[key] || !stands.has(saved) || frames[saved] === null) continue;
    frames[key] = frames[saved] ?? sent[key]; // unter seiner Nummer steht er schon da – mit dem, was die Person daran geändert hat
    delete frames[saved];
  }
  return { ...overlay, layout, decor, frames };
}

// Gibt der Auflage zurück, was hinausging und in der Karte so steht (siehe carryOnShown). Nur nach dem Zurückholen
// eines ungeklärten Entwurfs (doubt.bases) kann der geladene Stand Gesendetes schon zeigen.
//   ids, made: die Nummern der angekommenen neuen Tickets und Rahmen, soweit bekannt; loaded: siehe carryOnShown
export function withShown(overlay, doubt, payload, { ids = {}, made = {}, loaded } = {}) {
  if (!doubt.bases) return overlay;
  return arrangementShown(carryOnShown(overlay, sentOf(doubt), payload, ids, loaded), doubt.frames ?? {}, payload, made);
}

// Der Vermerk ohne die Detail-Felder, zu denen die Karte nichts zeigt: Nach dem Zurückholen eines ungeklärten Entwurfs ist die
// Änderung daran zurückgenommen, und die Auskunft war nie geladen. Die Karte führt dann keine Änderung – also schreibt sie auch
// keine: Es bleibt, was dort steht. (Ist die Auskunft geladen, gilt, was sie zeigt: siehe carryOnShown.)
export function withoutUnseen(doubt, overlay, loaded) {
  if (!doubt.bases) return doubt;
  const seen = (key, field) => !isDetailField(field) || overlay.edits[key]?.[field] !== undefined || loaded(key, field) !== undefined;
  const edits = Object.entries(doubt.edits ?? {}).map(([key, edit]) => [key, Object.fromEntries(Object.entries(edit).filter(([field]) => seen(key, field)))]);
  return { ...doubt, edits: Object.fromEntries(edits.filter(([, edit]) => Object.keys(edit).length)) };
}

// Was der Server von der Anordnung übernommen hat und die Auflage unverändert so führt, ist erledigt.
function dropPlaced(overlay, nodes) {
  const layout = { ...overlay.layout };
  const decor = { ...overlay.decor };
  const strip = (map, key, entry, fields) => {
    const rest = Object.fromEntries(Object.entries(map[key]).filter(([field, value]) => !(fields.includes(field) && field in entry && equal(value, entry[field]))));
    if (Object.keys(rest).some((field) => fields.includes(field))) map[key] = rest;
    else delete map[key];
  };
  for (const [key, entry] of Object.entries(nodes)) {
    // null heißt „kein Platz mehr“; mit einer neuen Farbe zusammen ging es als Eintrag mit leeren Feldern hinaus (layoutToSend im Controller).
    if (layout[key] === null && (!entry || PLACE.every((field) => entry[field] === null))) delete layout[key];
    if (!entry) continue;
    if (layout[key] && layout[key].parent === entry.parent) strip(layout, key, entry, PLACE);
    if (decor[key]) strip(decor, key, entry, ['color', 'icons']);
  }
  return { ...overlay, layout, decor };
}

// Der Server hat eine Anordnung gespeichert (layout: seine Antwort): Was davon hinausging (nodes, frames) und in der Auflage
// unverändert so steht, ist erledigt – auch was er nicht annahm, denn das ließe sich auch später nicht speichern.
export function dropArranged(overlay, nodes, frames, layout) {
  const created = layout.frames?.created ?? {};
  return dropSentFrames(dropPlaced(overlay, nodes), Object.fromEntries(Object.entries(frames).map(([key, frame]) => [created[key] ?? key, frame])));
}

// Die Anordnung nach der Antwort des Servers (layout, wie in der Antwort von apply; null: Nichts davon kam an).
function arrangementByAnswer(overlay, frames, layout, fresh) {
  if (!frames || layout?.status !== 'saved') return overlay;
  const taken = (entries, refused = {}) => Object.fromEntries(Object.entries(entries ?? {}).filter(([key]) => !(key in refused)));
  const went = { nodes: taken(frames.went?.nodes, layout.rejected), frames: taken(frames.went?.frames, layout.frames?.rejected) };
  const next = carryOnArrangement(settleSentFrames(overlay, frames.sent, layout.frames?.created, fresh), { went, was: frames.was }, fresh);
  return dropArranged(next, frames.went?.nodes ?? {}, { ...frames.sent, ...frames.went?.frames }, layout);
}

// Was ein Speichern der Anordnung ergab, wie es in das Ergebnis von save() gehört (siehe describeLayoutOutcome). before: das
// Ergebnis bisher – was der Server nicht annahm, zählt über alle Portionen. Unbrauchbares zählt eigens, ebenso Rahmen:
// Sie brauchen je eine andere Meldung (full: Der Rahmen fasste damit mehr Knoten, als der Server je Rahmen zulässt).
export function layoutSummary(layout, before = {}) {
  if (!layout) return {};
  if (layout.status === 'rejected') return { layout: 'rejected', layoutError: layout.error ?? null };
  const nodes = Object.values(layout.rejected ?? {});
  const frames = Object.values(layout.frames?.rejected ?? {});
  const sum = (name, count) => (before[name] ?? 0) + count;
  const invalid = (reasons) => reasons.filter((reason) => reason === 'invalid').length;
  return {
    layout: 'saved', layoutRejected: sum('layoutRejected', nodes.length + frames.length), layoutInvalid: sum('layoutInvalid', invalid(nodes) + invalid(frames)),
    ...(frames.length ? {
      framesRejected: sum('framesRejected', frames.length), framesInvalid: sum('framesInvalid', invalid(frames)),
      framesFull: sum('framesFull', frames.filter((reason) => reason === 'full').length),
    } : {}),
  };
}

// Änderungen, die der Server nicht übernommen hat, an Tickets, die der Stand nicht mehr führt: Sie entfallen, und in
// der Änderungsliste steht kein Grund. → [{ key, errors?: [Text] }] (errors: Redmine hat abgelehnt; sonst: Konflikt)
export function turnedDown(overlay, fresh, results) {
  const known = keysOf(fresh.issues);
  return results.filter(({ key, status }) => REFUSED.includes(status) && !known.has(key) && (key in overlay.edits || overlay.deleted.includes(key)))
    .map(({ key, status, errors }) => ({ key, ...(status === 'conflict' ? {} : { errors: errors ?? [] }) }));
}

// Die Auflage ohne die Änderungen, die der Server übernommen hat – für eine abgeholte Antwort: Bis dahin kann jemand anderes
// dieselben Felder geändert haben, und dann gilt, was dort steht.
export function dropSaved(overlay, results) {
  const saved = new Set(results.filter(({ status }) => status === 'updated' || status === 'unchanged').map(({ key }) => key));
  return { ...overlay, edits: Object.fromEntries(Object.entries(overlay.edits).filter(([key]) => !saved.has(key))) };
}

// Wie viele Änderungen gespeichert, gescheitert und verschwunden sind.
export const countResults = (results) => ({
  saved: results.filter((result) => SAVED.includes(result.status)).length,
  failed: results.filter((result) => REFUSED.includes(result.status)).length,
  gone: results.filter((result) => result.status === 'gone').length,
});

// Was der Server abgelehnt oder zurückgehalten hat und was die Auflage (now) weiter will: Es bleibt mit seinem Grund
// stehen, wie nach jeder Antwort. Was seither geändert wurde, wartet ohne ihn auf das nächste Speichern – außer bei
// einem Konflikt: Über ihn entscheidet die Person, solange sie das strittige Feld noch ändern will.
//   held  was schon zurückgehalten ist: Strittige Felder kommen zusammen
// → [{ result, op }], op: 'create' | 'update' | 'delete'
function refusals(results, now, sent, at, held) {
  const out = [];
  for (const result of results) {
    const { key, status } = result;
    if (!REFUSED.includes(status)) continue;
    if (key in sent.created) {
      if (now.created[key] && sameEntry(now.created[key], sent.created[key])) out.push({ result, op: 'create' });
    } else if (key in sent.erased) {
      if (at.nodes.get(key)?.removed) out.push({ result, op: 'delete' });
    } else if (at.nodes.get(key)?.removed) {
      continue; // Inzwischen soll das ganze Ticket weg: Warum eine Änderung daran nicht ging, hält das Löschen nicht auf.
    } else if (status === 'conflict' && result.fields) {
      const edit = now.edits[key] ?? {};
      const nameOf = (name) => (name === 'parent_id' || name === 'project_id' ? 'parent' : name);
      const fields = Object.fromEntries(Object.entries(result.fields).filter(([name]) => nameOf(name) in edit)
        .map(([name, detail]) => [name, nameOf(name) === 'parent' ? detail : { ...detail, mine: edit[name] }]));
      if (Object.keys(fields).length) out.push({ result: { ...result, fields: { ...held[key]?.fields, ...fields } }, op: 'update' });
    } else if (now.edits[key] && sameEntry(now.edits[key], sent.edits[key])) out.push({ result, op: 'update' });
  }
  return out;
}

// Löschaufträge für Tickets, die nur mitgingen, weil sie inzwischen unter einem gelöschten hingen (sent.deleted nennt sie nicht):
// Welche davon will die Person nicht mehr löschen – und in Redmine sind sie doch weg?
//   gone(key)  ist das Ticket dort gelöscht?
function wronglyErased(sent, now, at, gone) {
  const wanted = (key, seen = []) => {
    if (now.deleted.includes(key) || at.nodes.get(key)?.removed) return true;
    const up = now.edits[key]?.parent;
    if (up !== undefined) return !seen.includes(up) && wanted(up, [...seen, up]);
    // Der Stand führt das Ticket schon nicht mehr: Es geht mit, solange der Auftrag gilt, mit dem es ging.
    return Object.entries(sent.erased).some(([root, below]) => below.includes(Number(key.slice(1))) && now.deleted.includes(root));
  };
  return Object.keys(sent.erased).filter((key) => !sent.deleted.includes(key) && gone(key) && !wanted(key));
}

// In einem ungeklärten Entwurf kann ein angekommenes neues Ticket doppelt in der Karte stehen: unter seinem vorläufigen
// Schlüssel und, weil der geladene Stand es schon zeigt, unter seiner Nummer. Jetzt ist es eines (adopted). Hat die Person
// das unter der Nummer gelöscht, will sie das andere behalten; hat sie eines unter das andere gehängt, geht das nicht mehr.
//   sent  die Auflage, wie sie hinausging; at  der Baum, den die Person vor sich hatte
function mergeDoubles(overlay, sent, adopted, at) {
  const deleted = new Set(overlay.deleted);
  const edits = { ...overlay.edits };
  const created = { ...overlay.created };
  for (const { key, id } of adopted) {
    const number = `i${id}`;
    deleted.delete(number);
    const up = created[key].parent;
    if (up === number || isDescendant(at, up, number)) created[key] = { ...created[key], parent: sent.created[key].parent };
    const { parent, ...rest } = edits[number] ?? {};
    if (parent === undefined || (parent !== key && !isDescendant(at, parent, key))) continue;
    if (Object.keys(rest).length) edits[number] = rest;
    else delete edits[number];
  }
  return { ...overlay, edits, created, deleted: [...deleted] };
}

// Angekommene neue Tickets, die der Stand nicht führt (inzwischen erledigt, verschoben, gelöscht): Was die Person daran
// weiter wollte, kann die Karte nicht mehr schreiben. now: die Auflage jetzt, edits: ihre Änderungen unter den Nummern
// → { outside, partly, stays: für die Meldung (siehe carryOnEdits), names: { [key]: Betreff } }
function awayOf(made, sent, ids, now, edits, known) {
  const away = made.map((result) => [result.key, ids[result.key]]).filter(([, id]) => !known.has(id));
  const kept = away.filter(([key]) => key in now.created).map(([, id]) => id);
  return {
    outside: kept.filter((id) => !edits[id]), partly: kept.filter((id) => edits[id]).map((id) => ({ key: id, fields: Object.keys(edits[id]) })),
    stays: away.filter(([key]) => !(key in now.created)).map(([, id]) => id),
    names: Object.fromEntries(away.map(([key, id]) => [id, sent.created[key].subject])),
  };
}

// Die Karte kennt die Antwort des Servers: abgeholt – oder er sagt, dass er die Anfrage nie begonnen hat und auch nicht
// mehr beginnen wird (answer null: Nichts davon ist gespeichert). Die Person kann seither weitergearbeitet haben:
// Was angekommen und zurückgenommen ist, wird zur Änderung zurück; was angekommen ist und blieb, ist erledigt; was an
// Angekommenem weitergeändert wurde, baut darauf auf; was nicht ankam, bleibt – mit dem Grund des Servers.
//   overlay  die Auflage jetzt              bases   die Grundwerte dahinter (snapshotBases); null: Fremde Änderungen an
//   doubt    der Vermerk                            Tickets hält der Aufrufer selbst zurück (siehe save im Controller)
//   answer   { results, layout } | null     payload der geladene Stand, auf dem overlay liegt; fresh: der Stand jetzt
//   doomed   (key) → hing das Ticket unter einem, das ohnehin gelöscht werden soll?      loaded: siehe carryOnShown
// → { overlay, lost, counts: { saved, failed, gone }, refused: [key], adopted: [Ergebnis] }
export function byAnswer({ overlay, bases, doubt, answer, payload, fresh, doomed, loaded = () => undefined }) {
  const results = answer?.results ?? [];
  const sent = sentOf(withoutUnseen(doubt, overlay, loaded));
  const verdicts = new Map(results.map((result) => [result.key, result]));
  const known = keysOf(fresh.issues);
  const made = results.filter((result) => result.status === 'created' && result.key in sent.created);
  const ids = idsOf(made);
  const now = withShown(overlay, doubt, payload, { ids, made: answer?.layout?.frames?.created, loaded });
  const adopted = made.filter((result) => result.key in now.created);
  const carried = carryOnEdits(now, sent, doubt.was ?? {}, fresh, {}, ids, verdicts);
  const arranged = arrangementByAnswer(carried.overlay, doubt.frames, answer?.layout, fresh);
  const at = treeOf(payload, now);
  const carriedOn = carryOn(mergeDoubles(arranged, sent, adopted, at), sent, adopted);
  const targets = goneTargets(carriedOn, fresh, [...adopted, ...results.filter((result) => REFUSED.includes(result.status))]);
  let next = rebase(carriedOn, fresh, adopted);
  const hold = (list) => (list.length ? rebase(next, fresh, list.map(({ result }) => result), list.map(({ op }) => ({ op }))) : next);
  const refused = refusals(results, now, sent, at, next.held);
  next = hold(refused);
  if (bases) {
    const grounds = { ...bases };
    for (const [key, values] of Object.entries(carried.arrived)) grounds[key] = { ...grounds[key], ...values };
    // An einem angekommenen neuen Ticket gilt als Grundlage, was hinausging: Was jemand seither geändert hat, ist fremd.
    for (const { key, id } of adopted) {
      const { parent, ...fields } = sent.created[key];
      const up = ids[parent] ?? parent;
      grounds[`i${id}`] = { ...fields, parent_id: up[0] === 'i' ? Number(up.slice(1)) : null };
    }
    // Nach dem Urteil des Servers: Ein Löschen, das er abgelehnt hat, sagt weiter seinen Grund – und behält den Stand, den
    // die Person vor sich hatte, als Grundlage. Sonst löschte das nächste Speichern mit dem von jetzt Fremdes mit.
    next = holdUnseen(next, fresh, grounds);
    // Zu einem strittigen Feld weiß der Server mehr, als der Vergleich ergibt: wer es geändert hat, und wann.
    next = hold(refusals(results.filter(({ status, fields }) => status === 'conflict' && fields), now, sent, at, next.held));
  }
  const standing = refused.map(({ result }) => result.key).filter((key) => next.held[key]);

  // (Soll das ganze Ticket inzwischen weg, ist es das: Warum eine Änderung daran nicht ging, zählt nicht mehr.)
  const turned = turnedDown(now, fresh, results).filter(({ key }) => !doomed(key) && (key in sent.erased || !now.deleted.includes(key)));
  const away = awayOf(made, sent, ids, now, carriedOn.edits, known);
  const closes = (key) => Boolean(fresh.closed_excluded && fresh.statuses?.[sent.edits[key].status_id]?.closed);
  const lists = {
    outside: [...carried.outside.filter((key) => !closes(key)), ...away.outside], partly: [...carried.partly, ...away.partly], turned,
    stays: [...carried.stays, ...away.stays],
  };
  // Erledigt ist, was der Server übernommen hat – ein seither vorgemerktes Löschen an einem solchen Ticket nicht.
  const done = [
    ...results.filter(({ key, status }) => status === 'gone' || (SAVED.includes(status) && !(now.deleted.includes(key) && status !== 'deleted'))),
    ...sent.deleted.filter((key) => verdicts.get(key)?.status === 'deleted' || Object.entries(sent.erased)
      .some(([root, below]) => verdicts.get(root)?.status === 'deleted' && below.includes(Number(key.slice(1))))).map((key) => ({ key, status: 'deleted' })),
  ];
  const told = new Set(turned.map(({ key }) => key));
  const lost = {
    ...NOTHING_LOST(), ...targets, stuck: carried.stuck,
    deleted: [...carried.undeletable, ...wronglyErased(sent, now, at, (key) => verdicts.get(key)?.status === 'deleted')],
    dropped: goneIssues(now, fresh, done, doomed).filter((key) => !told.has(key)),
    hidden: carried.outside.filter(closes), appeared: appearedOf(made, sent, now).filter(({ key }) => known.has(key)),
  };
  Object.assign(lost, filled({ ...lists, subjects: subjectsFor({ ...lost, ...lists }, { ...doubt.names, ...away.names }, payload) }));
  return { overlay: next, lost, adopted, refused: standing, counts: { ...countResults(results), failed: standing.length + turned.length } };
}

// Am Stand erkennt die Karte Eigenes daran, wer es angelegt hat – und das ist, wer gesendet hat. Im selben Browser kann
// inzwischen jemand anderes angemeldet sein (die Antwort bekommt der nicht), und das kann schon beim Senden so gewesen sein:
// Der Vermerk nennt die Person der Seite (doubt.user), die Anmeldung galt für alle Tabs. Als eigen zählen deshalb beide.
function asSender(doubt, fresh) {
  if (doubt.user == null || doubt.user === fresh.user?.id) return fresh;
  const me = (id) => (id === fresh.user?.id ? doubt.user : id);
  return {
    ...fresh, user: { ...fresh.user, id: doubt.user }, issues: fresh.issues.map((issue) => ({ ...issue, author_id: me(issue.author_id) })),
    ...(fresh.layout?.frames ? { layout: { ...fresh.layout, frames: fresh.layout.frames.map((frame) => ({ ...frame, by: me(frame.by) })) } } : {}),
  };
}
// Welche der gesendeten neuen Rahmen im Stand jetzt stehen (siehe matchCreatedFrames).
export const framesByState = (doubt, fresh) => matchCreatedFrames(doubt.frames.sent, new Set(doubt.frames.known), asSender(doubt, fresh), doubt.frames.since, doubt.frames.mark);

// Ohne Antwort (ein älterer Server, ein abgebrochener Vorgang): Was der Stand jetzt führt, muss sagen, was ankam.
//   details  was Redmine in den gesendeten Detail-Feldern führt (siehe detailsInDoubt in state/outcome.js)
//   rows     was die Person seit dem Senden anlegte, auch wenn der Stand es nicht führt (made aus find in state/outcome.js)
// → { sent, made, ids, now, carried }: die Auflage, wie sie hinausging; die neuen Tickets daraus, die der Stand führt
//   (ids: ihr Schlüssel → 'i<Nummer>'); die Auflage jetzt (siehe withShown); was carryOnEdits dazu findet
export function byState({ overlay, doubt, payload, fresh, details = {}, rows = [], loaded = () => undefined }) {
  const sent = sentOf(withoutUnseen(doubt, overlay, loaded));
  // Erkannt wird alles, was hinausging – auch ein neues Ticket, das inzwischen wieder entfernt wurde: Seine
  // Nummer braucht der Vergleich der Umzüge darunter, und dass es jetzt existiert, erfährt die Person.
  const listed = keysOf(fresh.issues);
  const all = { ...fresh, issues: [...fresh.issues, ...rows.filter((issue) => !listed.has(`i${issue.id}`))] };
  const made = adoptCreated(sent, { issues: doubt.known.map((id) => ({ id })) }, asSender(doubt, all));
  const ids = idsOf(made);
  const now = withShown(overlay, doubt, payload, { ids, loaded });
  return { sent, made, ids, now, carried: carryOnEdits(now, sent, doubt.was ?? {}, fresh, details, ids) };
}

// Was der gemessene Stand ergibt – die Auflage darauf und was der Person zu sagen ist.
//   measured  aus byState                   bases   die Grundwerte hinter der Auflage (snapshotBases)
//   payload   der Stand, den die Karte hat, wenn sie es meldet
//   unseen    was die Auskunft zu geänderten Tickets führt, die der Stand nicht mehr führt (siehe unseenStates in
//             state/outcome.js). Nur was sie belegt, heißt „gespeichert“ (hidden: erledigt und deshalb nicht geladen,
//             outside: sonst nicht in der Karte); steht dort nur ein Teil anders, nennt partly die Felder, steht dort
//             nichts davon, entfällt alles (dropped); ohne Beleg bleibt offen, ob es ankam (lapsed)
// → { overlay, lost, adopted }
export function settleByState({ measured, bases, doubt, payload, fresh, unseen = {}, doomed }) {
  const { sent, made, ids, now, carried } = measured;
  const adopted = made.filter((result) => result.key in now.created);
  const grounds = { ...bases };
  for (const [key, values] of Object.entries(carried.arrived)) grounds[key] = { ...grounds[key], ...values };
  const lists = { hidden: [], outside: [], partly: [], lapsed: [] };
  const absent = []; // Tickets, an denen in Redmine nichts so steht, wie die Person es geändert hat
  for (const key of carried.missing) {
    const mine = now.edits[key];
    const other = otherwiseUnseen(mine, fresh, unseen[key], ids);
    const closed = fresh.closed_excluded && fresh.statuses?.[unseen[key]?.issue?.status_id]?.closed;
    if (!other) {
      lists.lapsed.push(key);
      continue;
    }
    // Zurückgenommen, aber angekommen: Auch das steht dort anders, als die Karte es zeigte.
    const back = Object.fromEntries(Object.entries(sent.edits[key]).filter(([field]) => !(field in mine)));
    const kept = otherwiseUnseen(back, fresh, unseen[key], ids);
    const fields = [...other, ...Object.keys(back).filter((field) => !kept.includes(field))];
    if (other.length === Object.keys(mine).length && fields.length === other.length) absent.push(key);
    else if (fields.length) lists.partly.push({ key, fields });
    else lists[closed ? 'hidden' : 'outside'].push(key);
  }
  const at = treeOf(payload, now);
  const carriedOn = carryOn(mergeDoubles(carried.overlay, sent, adopted, at), sent, adopted);
  const known = keysOf(fresh.issues);
  const away = awayOf(made, sent, ids, now, carriedOn.edits, known);
  const { hidden, ...more } = { ...lists, outside: [...lists.outside, ...away.outside], partly: [...lists.partly, ...away.partly], stays: away.stays };
  // Ein Löschen, das hinausging und dessen Ticket jetzt fehlt, ist angekommen – kein Verlust (siehe goneIssues).
  const done = [...adopted, ...[...sent.deleted, ...Object.keys(sent.erased)].map((key) => ({ key, status: 'deleted' }))];
  const subjects = Object.fromEntries(carried.missing.filter((key) => typeof unseen[key]?.issue?.subject === 'string')
    .map((key) => [key, unseen[key].issue.subject]));
  const lost = {
    ...NOTHING_LOST(), ...goneTargets(carriedOn, fresh, adopted), // vor dem Umsetzen: Danach sind die Ziele schon bereinigt
    dropped: goneIssues(now, fresh, done, doomed).filter((key) => !carried.missing.includes(key) || absent.includes(key)),
    deleted: [...carried.undeletable, ...wronglyErased(sent, now, at, (key) => !known.has(key))], stuck: carried.stuck, hidden, appeared: appearedOf(made, sent, now).filter(({ key }) => known.has(key)),
    vanished: carried.vanished, unknown: carried.unknown,
  };
  Object.assign(lost, filled({ ...more, subjects: subjectsFor({ ...lost, ...more }, { ...doubt.names, ...away.names, ...subjects }, payload) }));
  return { adopted, overlay: reviveDraft(fresh, rebase(carriedOn, fresh, adopted), grounds), lost };
}
