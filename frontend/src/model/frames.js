// Rahmen in der Auflage: beschriftete, farbige Rahmen um einen Ast oder um
// eine Auswahl von Knoten. Ein Rahmen ist an seine Knoten gebunden.
//
// Ein Rahmen: { label, color, kind, nodes }
//   kind 'branch'  ein Knoten samt allem, was unter ihm hängt (nodes hat genau einen Schlüssel)
//   kind 'nodes'   genau die genannten Knoten
//
// Der geladene Stand steht in payload.layout.frames = [{ id, label, color, kind, nodes }].
// overlay.frames = { [key]: Rahmen | null }
//   'f<Nummer>'  ein gespeicherter Rahmen, geändert (ganzer Rahmen) oder zu löschen (null)
//   'x<n>'       ein neuer, noch nicht gespeicherter Rahmen
// Die Mitglieder eines gespeicherten Rahmens stehen fest: Es gelten immer die geladenen, auch
// wenn die Auflage aus einem Stand stammt, der nur einen Teil davon kannte (Ladegrenze). Ändern
// lassen sich Beschriftung und Farbe; der Server nimmt beim Ändern kein Mitglied heraus.
// overlay.frameSeq zählt die neuen Schlüssel.
//
// Jeder Befehl liefert eine neue Auflage; ändert er nichts, die alte.

import { COLORS } from './decor.js';

export const MAX_LABEL = 60;
const KINDS = ['branch', 'nodes'];

const localOf = (overlay) => overlay.frames ?? {};
const isNew = (key) => key[0] === 'n';
const isFresh = (key) => key[0] === 'x';
const numberOf = (key) => Number(key.slice(1));
const cleanLabel = (label) => String(label ?? '').trim().slice(0, MAX_LABEL).trim();
const sameMembers = (a, b) => a.length === b.length && a.every((key) => b.includes(key));
const sameFrame = (a, b) => a.label === b.label && a.color === b.color && a.kind === b.kind && sameMembers(a.nodes, b.nodes);

// Die Knoten, die der Stand führt: Der Server nennt zu einem Rahmen nur diese Mitglieder (ein Ticket kann inzwischen
// gelöscht, nicht mehr sichtbar oder – über der Ladegrenze – erledigt sein).
function presentIn(payload) {
  const keys = new Set([
    ...(payload.issues ?? []).map((issue) => `i${issue.id}`), ...(payload.projects ?? []).map((project) => `p${project.id}`),
  ]);
  return (key) => keys.has(key);
}

function loadedOf(payload) {
  const out = new Map();
  for (const { id, label, color, kind, nodes } of payload.layout?.frames ?? []) {
    out.set(`f${id}`, { label: label ?? '', color, kind, nodes: [...nodes] });
  }
  return out;
}

// Die Rahmen der Karte: die gespeicherten, überlagert von der Auflage, dahinter die neuen.
// → [{ key, label, color, kind, nodes }]
export function framesFor(payload, overlay) {
  const local = localOf(overlay);
  const out = [];
  for (const [key, frame] of loadedOf(payload)) {
    if (local[key] === null) continue;
    out.push({ key, ...(local[key] ? { ...local[key], nodes: frame.nodes } : frame) });
  }
  const fresh = Object.keys(local).filter((key) => isFresh(key) && local[key]).sort((a, b) => numberOf(a) - numberOf(b));
  for (const key of fresh) out.push({ key, ...local[key] });
  return out.map((frame) => ({ ...frame, nodes: [...frame.nodes] }));
}

// Legt einen Rahmen an. → { overlay, key } (key null, wenn daraus kein Rahmen wird)
export function addFrame(overlay, { kind, nodes, color = 'blue', label = '' }) {
  const members = [...new Set(nodes ?? [])];
  const usable = KINDS.includes(kind) && COLORS.includes(color) && members.length > 0 && (kind !== 'branch' || members.length === 1);
  if (!usable) return { overlay, key: null };
  const seq = (overlay.frameSeq ?? 0) + 1;
  const key = `x${seq}`;
  const frame = { label: cleanLabel(label), color, kind, nodes: members };
  return { overlay: { ...overlay, frames: { ...localOf(overlay), [key]: frame }, frameSeq: seq }, key };
}

// Ändert Beschriftung oder Farbe eines Rahmens.
export function updateFrame(overlay, payload, key, { label, color } = {}) {
  const current = framesFor(payload, overlay).find((frame) => frame.key === key);
  if (!current || (color !== undefined && !COLORS.includes(color))) return overlay;
  const next = {
    label: label === undefined ? current.label : cleanLabel(label), color: color ?? current.color,
    kind: current.kind, nodes: current.nodes,
  };
  if (sameFrame(next, current)) return overlay;
  const frames = { ...localOf(overlay) };
  const loaded = loadedOf(payload).get(key);
  if (loaded && sameFrame(next, loaded)) delete frames[key];
  else frames[key] = next;
  return { ...overlay, frames };
}

// Entfernt einen Rahmen; die Knoten bleiben.
export function removeFrame(overlay, payload, key) {
  const local = localOf(overlay);
  const frames = { ...local };
  if (isFresh(key)) {
    if (!local[key]) return overlay;
    delete frames[key];
  } else {
    if (!loadedOf(payload).has(key) || local[key] === null) return overlay;
    frames[key] = null;
  }
  return { ...overlay, frames };
}

// Die Rahmen, zu denen ein Knoten unmittelbar gehört.
export function framesOf(frames, nodeKey) {
  return frames.filter((frame) => frame.nodes.includes(nodeKey));
}

// Was die Auflage gegenüber dem geladenen Stand ändert: [[key, Rahmen | null]].
// Mitglieder, die es nicht mehr gibt, fallen heraus; ein Rahmen ohne Mitglieder
// gibt es nicht (ein gespeicherter wird dann gelöscht).
function effective(payload, overlay, exists) {
  const loaded = loadedOf(payload);
  const out = [];
  for (const [key, local] of Object.entries(localOf(overlay))) {
    const base = loaded.get(key);
    if (!isFresh(key) && !base) continue; // den gespeicherten Rahmen gibt es nicht mehr
    if (local === null) {
      out.push([key, null]);
      continue;
    }
    const frame = { ...local, nodes: (base ?? local).nodes.filter(exists) };
    if (!frame.nodes.length) {
      if (base) out.push([key, null]);
    } else if (!base || !sameFrame(frame, base)) {
      out.push([key, frame]);
    }
  }
  return out;
}

// Die Rahmen mit ungespeicherter Änderung. exists(key) sagt, ob es einen Knoten gibt.
export function frameChangedKeys(payload, overlay, exists) {
  return effective(payload, overlay, exists).map(([key]) => key);
}

// Was an den Server geht: { [key]: Rahmen | null }. Rahmen mit neuen Tickets warten auf deren Nummer.
export function frameChanges(payload, overlay, exists) {
  return Object.fromEntries(effective(payload, overlay, exists)
    .filter(([, frame]) => frame === null || !frame.nodes.some(isNew)));
}

// Verwirft alle ungespeicherten Änderungen an Rahmen.
export function discardFrames(overlay) {
  return Object.keys(localOf(overlay)).length ? { ...overlay, frames: {} } : overlay;
}

// Nimmt einzelne Rahmen aus der Auflage (etwa solche, die der Server nicht annimmt).
export function dropFrameKeys(overlay, keys) {
  const frames = { ...localOf(overlay) };
  let any = false;
  for (const key of keys) {
    if (!(key in frames)) continue;
    delete frames[key];
    any = true;
  }
  return any ? { ...overlay, frames } : overlay;
}

// Der Server hat neue Rahmen angelegt: created = { 'x1': 'f17' }. Sie tragen danach ihre Nummer.
export function adoptFrames(overlay, created) {
  const local = localOf(overlay);
  if (!Object.keys(created ?? {}).some((key) => key in local)) return overlay;
  return { ...overlay, frames: Object.fromEntries(Object.entries(local).map(([key, frame]) => [created[key] ?? key, frame])) };
}

// Nach einem Speichern mit offenem Ausgang, wenn feststeht, welche der gesendeten neuen Rahmen angekommen sind
// (created, siehe matchCreatedFrames): Die angekommenen tragen ihre Nummer – was die Person seither an Beschriftung
// oder Farbe geändert hat, wird zur Änderung daran. Einen, den sie inzwischen wieder entfernt hat, führt die Auflage
// nicht mehr; er steht aber in Redmine: Er wird zum Löschen vorgemerkt, damit das nächste Speichern ihn dort entfernt.
// Derselbe Rahmen ist es nur mit denselben Mitgliedern: Nach „Rückgängig“ vergibt die Auflage die Schlüssel neu,
// und ein anderer neuer Rahmen kann den des gesendeten tragen. Verglichen werden die Mitglieder, die der Stand
// (payload) noch führt – die Auflage kann die übrigen schon abgelegt haben (siehe rebaseFrames).
//   sent: { 'x1': Rahmen, … } wie gesendet
export function settleSentFrames(overlay, sent, created, payload = null) {
  const arrived = Object.entries(created ?? {}).filter(([key]) => sent?.[key]);
  if (!arrived.length) return overlay;
  const present = payload ? presentIn(payload) : () => true;
  const frames = { ...localOf(overlay) };
  for (const [key, saved] of arrived) {
    const mine = frames[key];
    if (mine && mine.kind === sent[key].kind && sameMembers(mine.nodes.filter(present), sent[key].nodes.filter(present))) {
      delete frames[key];
      frames[saved] = mine;
    } else {
      frames[saved] = null;
    }
  }
  return { ...overlay, frames };
}

// Hat die Person den Rahmen gespeichert, und zwar seit dem Stand, den die Karte beim Senden hatte?
// Der Server nennt dazu je Rahmen by (Nummer der Person oder null) und im Stand die höchste vergebene Rahmen-Nummer
// (mark, layout.frame_mark): Ein Rahmen, der mit diesem Senden entstand, trägt eine höhere.
// Nannte der Stand beim Senden keine Marke (älterer Server, älterer Entwurf), entscheiden die Uhrzeiten: at ist der
// Zeitpunkt des letzten Speicherns, since die Serverzeit (now) jenes Stands. Ein paar Sekunden Spielraum: Laufen
// mehrere Server, gehen ihre Uhren nie ganz gleich – der eigene Rahmen gälte sonst als fremd und entstünde doppelt.
// Ein noch älterer Server nennt auch by nicht: Dann lässt sich nichts ausschließen.
const CLOCK_SLACK_MS = 5000;
function savedByMe(frame, me, since, mark) {
  if (frame.by === undefined) return true;
  if (frame.by == null || frame.by !== me) return false;
  if (mark != null) return frame.id > mark;
  return since == null || frame.at == null || Date.parse(frame.at) >= Date.parse(since) - CLOCK_SLACK_MS;
}

// Nach einem Speichern mit offenem Ausgang, dessen Antwort sich nicht abholen ließ: Welche der gesendeten neuen Rahmen
// stehen jetzt am Server?
// Wiedererkannt wird ein Rahmen, den es beim Senden noch nicht gab (known: die Schlüssel der damals
// geladenen) und der dem gesendeten gleicht; jeder gespeicherte höchstens einmal.
// Der Server nennt zu einem Rahmen nur die Mitglieder, die der Stand führt (siehe presentIn): Verglichen wird
// deshalb mit denen des gesendeten, die es im Stand noch gibt. Führt der Stand keines mehr, gibt es nichts
// wiederzuerkennen.
// Ein gleich aussehender Rahmen einer anderen Person ist nicht der gesendete (siehe savedByMe) – wer den eigenen
// inzwischen wieder entfernt hat, löschte sonst den fremden.
//   sent: { 'x1': Rahmen, … } wie gesendet → { 'x1': 'f17' }
//   since, mark: die Serverzeit (payload.now) und die Rahmen-Marke des Stands beim Senden, wenn die Karte sie kennt
export function matchCreatedFrames(sent, known, payload, since = null, mark = null) {
  const created = {};
  const taken = new Set();
  const mine = new Set((payload.layout?.frames ?? []).filter((frame) => savedByMe(frame, payload.user?.id, since, mark)).map((frame) => `f${frame.id}`));
  const loaded = [...loadedOf(payload)].filter(([savedKey]) => mine.has(savedKey));
  const present = presentIn(payload);
  for (const [key, sentFrame] of Object.entries(sent ?? {})) {
    if (!isFresh(key) || !sentFrame) continue;
    const frame = { ...sentFrame, nodes: sentFrame.nodes.filter(present) };
    if (!frame.nodes.length) continue;
    const match = loaded.find(([savedKey, saved]) => !known.has(savedKey) && !taken.has(savedKey) && sameFrame(saved, frame));
    if (!match) continue;
    created[key] = match[0];
    taken.add(match[0]);
  }
  return created;
}

// Was der Server von den gesendeten Rahmen übernommen hat (seine Antwort ist da, siehe model/outcome.js) und was die
// Auflage unverändert so führt, ist erledigt: Was dort jetzt steht, gilt – auch wenn es inzwischen jemand geändert hat.
//   sent: { 'f4': Rahmen | null } unter der Nummer, die der Rahmen jetzt trägt
export function dropSentFrames(overlay, sent) {
  const local = localOf(overlay);
  return dropFrameKeys(overlay, Object.entries(sent).filter(([key, frame]) => key in local
    && (frame && local[key] ? sameFrame(frame, local[key]) : frame === local[key])).map(([key]) => key));
}

// Nach einem Speichern mit offenem Ausgang, für BESTEHENDE Rahmen, deren Änderung oder Löschung hinausging: Was davon
// im Stand jetzt (payload) steht, ist angekommen. Hat die Person es inzwischen zurückgenommen, wird die Rücknahme zur
// Änderung zurück – sonst bliebe in Redmine still stehen, was sie nicht mehr will (wie carryOnEdits bei Tickets):
//   – Beschriftung und Farbe gehen je für sich auf den Wert davor.
//   – Ein Rahmen, dessen Löschung ankam und den die Karte wieder zeigt, entsteht neu (mit neuer Nummer: den alten
//     gibt es nicht mehr), samt dem, was seither an ihm geändert wurde.
// Vor rebaseFrames zu rufen: Danach fehlt der Auflage, was jetzt so gespeichert ist – behalten sähe aus wie zurückgenommen.
//   sent: { 'f4': Rahmen | null } wie gesendet    was: { 'f4': Rahmen } die geladenen davor
export function carryOnFrames(overlay, sent, was, payload) {
  const loaded = loadedOf(payload);
  const present = presentIn(payload);
  let next = overlay;
  for (const [key, wanted] of Object.entries(sent ?? {})) {
    const before = was?.[key];
    const local = localOf(next)[key];
    const now = loaded.get(key);
    if (isFresh(key) || !before || local === null) continue; // null: Er soll (weiter) weg – das klärt rebaseFrames
    if (wanted === null) {
      if (now) continue; // die Löschung kam nicht an
      const { label, color } = local ?? before;
      const made = addFrame(dropFrameKeys(next, [key]), { kind: before.kind, nodes: before.nodes.filter(present), color, label });
      if (made.key) next = made.overlay;
    } else if (now && !local) {
      const back = { ...now };
      for (const field of ['label', 'color']) {
        if (now[field] === wanted[field] && before[field] !== wanted[field]) back[field] = before[field];
      }
      if (!sameFrame(back, now)) next = { ...next, frames: { ...localOf(next), [key]: back } };
    }
  }
  return next;
}

// Nach dem Speichern: neue Tickets tragen ihre Nummer, und was jetzt so
// gespeichert ist oder niemanden mehr umschließt, fällt weg.
export function rebaseFrames(frames, payload, renamed = (key) => key, exists = () => true) {
  const moved = Object.fromEntries(Object.entries(frames ?? {})
    .map(([key, frame]) => [key, frame && { ...frame, nodes: [...new Set(frame.nodes.map(renamed))] }]));
  return Object.fromEntries(effective(payload, { frames: moved }, exists));
}
