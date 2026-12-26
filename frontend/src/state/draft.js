// Entwurf: die ungespeicherten Änderungen, je Person und Projekt im Browser
// abgelegt, damit sie einen Absturz oder versehentliches Schließen überstehen.
//
// Zum Entwurf gehören die geladenen Werte der geänderten Felder (bases). An
// ihnen erkennt die Karte beim Wiederherstellen, was inzwischen jemand
// anders geändert hat. Offene Konflikte gehören ebenfalls dazu: Über sie hat
// die Person noch nicht entschieden, und ohne sie würde das nächste Speichern
// den fremden Wert überschreiben. Auch die ungespeicherte Anordnung gehört dazu,
// samt Astfarben, Symbolen und Rahmen.

import { COLORS, ICONS, MAX_ICONS } from '../model/decor.js';
import { MAX_LABEL } from '../model/frames.js';
import { storedDoomed, loadedDoomed } from '../model/overlay.js';

const PREFIX = 'attoWbsDraft:';
// Der Name, unter dem der Entwurf im Speicher des Browsers liegt.
export const draftKey = (id) => PREFIX + id;
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Nur offene Konflikte in brauchbarer Form: je Feld beide Werte oder ein Grund.
function conflictsOf(held) {
  if (!isRecord(held)) return {};
  return Object.fromEntries(Object.entries(held).filter(([, item]) => isRecord(item) && item.status === 'conflict'
    && (item.fields === undefined
      ? typeof item.reason === 'string'
      : isRecord(item.fields) && Object.values(item.fields).every(isRecord))));
}

// Konflikte an Tickets, die zum Löschen vorgemerkt sind (siehe overlay.js) – nur, wenn es welche gibt.
function shelvedOf({ shelved }) {
  const found = conflictsOf(shelved);
  return Object.keys(found).length ? { shelved: found } : {};
}

// Nur brauchbare Einträge der Anordnung: null (Eintrag soll weg) oder
// { parent, pos?: [Zahl, Zahl] | null, side?: 'L' | 'R' | null, rank?: Zahl | null }.
// Welche Felder da sind, bleibt erhalten: Nur sie hat die Person geändert.
function layoutOf(layout) {
  if (!isRecord(layout)) return {};
  const number = (value) => typeof value === 'number' && Number.isFinite(value);
  const usable = (item) => item === null || (isRecord(item) && typeof item.parent === 'string'
    && (item.pos == null || (Array.isArray(item.pos) && item.pos.length === 2 && item.pos.every(number)))
    && (item.side == null || item.side === 'L' || item.side === 'R')
    && (item.rank == null || (Number.isInteger(item.rank) && item.rank >= 0)));
  const kept = (item) => Object.fromEntries([['parent', item.parent],
    ...['pos', 'side', 'rank'].filter((field) => field in item).map((field) => [field, item[field] ?? null])]);
  return Object.fromEntries(Object.entries(layout).filter(([, item]) => usable(item))
    .map(([key, item]) => [key, item && kept(item)]));
}

// Nur brauchbare Farben und Symbole: { color?: Name | null, icons?: [Name] } je Knoten.
function decorOf(decor) {
  if (!isRecord(decor)) return {};
  const out = {};
  for (const [key, item] of Object.entries(decor)) {
    if (!isRecord(item)) continue;
    const kept = {};
    if ('color' in item) {
      if (item.color !== null && !COLORS.includes(item.color)) continue;
      kept.color = item.color;
    }
    if ('icons' in item) {
      const icons = item.icons;
      if (!Array.isArray(icons) || icons.length > MAX_ICONS || new Set(icons).size !== icons.length
        || !icons.every((icon) => ICONS.includes(icon))) continue;
      kept.icons = icons;
    }
    if (Object.keys(kept).length) out[key] = kept;
  }
  return out;
}

// Nur brauchbare Rahmen: null (soll weg) oder { label, color, kind, nodes } unter f<Nummer> oder x<n>.
function framesOf(frames) {
  if (!isRecord(frames)) return {};
  const usable = (item) => item === null || (isRecord(item) && typeof item.label === 'string' && item.label.length <= MAX_LABEL
    && COLORS.includes(item.color) && (item.kind === 'branch' || item.kind === 'nodes')
    && Array.isArray(item.nodes) && item.nodes.length > 0 && item.nodes.every((key) => typeof key === 'string')
    && (item.kind !== 'branch' || item.nodes.length === 1));
  return Object.fromEntries(Object.entries(frames).filter(([key, item]) => /^[fx][1-9]\d*$/.test(key) && usable(item))
    .map(([key, item]) => [key, item && { label: item.label, color: item.color, kind: item.kind, nodes: item.nodes }]));
}

// Der Zähler für neue Rahmen: mindestens so hoch wie der höchste Schlüssel x<n>.
function frameSeqOf(seq, frames) {
  const used = Object.keys(frames).filter((key) => key[0] === 'x').map((key) => Number(key.slice(1)));
  return Math.max(Number.isInteger(seq) && seq >= 0 ? seq : 0, ...used);
}

// Nur brauchbare Grundlagen der Detail-Felder: { key: { feld: wert } }.
function detailBaseOf(bases) {
  if (!isRecord(bases)) return {};
  return Object.fromEntries(Object.entries(bases).filter(([, item]) => isRecord(item)));
}

// Nur brauchbare Einträge von Knoten, wie sie an den Server gehen oder von ihm kommen: null (Eintrag soll weg) oder
// Platz ({ parent, pos?, side?, rank? }) und Gestaltung ({ color?, icons? }) in einem.
function nodeEntriesOf(nodes) {
  if (!isRecord(nodes)) return {};
  const place = layoutOf(nodes);
  const decor = decorOf(nodes);
  return Object.fromEntries(Object.keys(nodes).filter((key) => key in place || key in decor)
    .map((key) => [key, nodes[key] === null ? null : { ...place[key], ...decor[key] }]));
}

// Die Anordnung, deren Speichern offen ausging (siehe arrangementInDoubt in model/outcome.js):
// { sent, known, since?, mark?, went?, was? } oder null.
//   sent    { 'x<n>': Rahmen }: neue Rahmen, die hinausgingen
//   known   ['f<Nummer>']: die Rahmen, die es beim Senden schon gab – ein gleicher älterer ist nicht der gesendete
//   since   die Serverzeit des Stands beim Senden (ein neuer Rahmen von davor ist nicht der gesendete); mark: seine
//           Rahmen-Marke (ebenso einer mit einer Nummer bis dahin)
//   went    { nodes: { [key]: Eintrag | null }, frames: { 'f<Nummer>': Rahmen | null } }: was sonst hinausging – Plätze,
//           Farben, Symbole und Änderungen an bestehenden Rahmen;  was: die geladenen Einträge und Rahmen davor
// Der Name stammt aus der Fassung, die nur neue Rahmen vermerkte; ältere Entwürfe kennen since, mark, went und was nicht.
function framesInDoubtOf(value) {
  if (!isRecord(value) || !Array.isArray(value.known) || !value.known.every((key) => typeof key === 'string' && /^f[1-9]\d*$/.test(key))) return null;
  const sent = Object.fromEntries(Object.entries(framesOf(value.sent)).filter(([key, frame]) => key[0] === 'x' && frame));
  const saved = (frames, usable) => Object.fromEntries(Object.entries(framesOf(frames)).filter(([key, frame]) => key[0] === 'f' && usable(frame)));
  const went = { nodes: nodeEntriesOf(value.went?.nodes), frames: saved(value.went?.frames, () => true) };
  const was = { nodes: nodeEntriesOf(value.was?.nodes), frames: saved(value.was?.frames, Boolean) };
  for (const key of Object.keys(was.nodes)) if (was.nodes[key] === null) delete was.nodes[key];
  const more = Object.keys(went.nodes).length + Object.keys(went.frames).length > 0;
  if (!Object.keys(sent).length && !more) return null;
  const since = typeof value.since === 'string' && !Number.isNaN(Date.parse(value.since)) ? { since: value.since } : {};
  const mark = Number.isInteger(value.mark) && value.mark >= 0 ? { mark: value.mark } : {};
  return { sent, known: value.known, ...since, ...mark, ...(more ? { went, was } : {}) };
}

// Was dasselbe Speichern vorher schon erreicht hatte (siehe savedBefore in model/outcome.js): nur brauchbare Angaben.
const COUNTS = ['saved', 'failed', 'gone', 'layoutRejected', 'layoutInvalid', 'framesRejected', 'framesInvalid', 'framesFull'];
function beforeOf(value) {
  if (!isRecord(value)) return {};
  const usable = ([name, item]) => (COUNTS.includes(name) ? Number.isInteger(item) && item > 0 : name === 'layout' && item === 'saved');
  return Object.fromEntries(Object.entries(value).filter(usable));
}

// Der Vermerk zum offenen Ausgang (siehe model/outcome.js):
// { save?, now?, issue_mark?, user?, created, known, edits?, was?, deleted?, erased?, names?, before?, frames? } oder null.
// save, now: die Kennung der Anfrage und die Serverzeit beim Senden. Ältere Entwürfe kennen beides nicht; ist etwas davon
// unbrauchbar, fehlt es – dann wird wie bei ihnen am Stand gemessen.
// edits/was/deleted: was an bestehenden Tickets hinausging und die Werte davor; ältere Entwürfe kennen sie nicht.
// frames: was von der Anordnung hinausging (siehe framesInDoubtOf).
function inDoubtOf(value) {
  if (!isRecord(value) || !isRecord(value.created) || !Array.isArray(value.known) || !value.known.every(Number.isInteger)) return null;
  const result = { created: value.created, known: value.known };
  const records = (item) => isRecord(item) && Object.values(item).every(isRecord);
  if (records(value.edits) && records(value.was)) Object.assign(result, { edits: value.edits, was: value.was });
  if (Array.isArray(value.deleted) && value.deleted.every((key) => typeof key === 'string')) result.deleted = value.deleted;
  const erased = isRecord(value.erased) && Object.values(value.erased).every((below) => Array.isArray(below) && below.every(Number.isInteger));
  if (erased) result.erased = value.erased;
  if (isRecord(value.names) && Object.values(value.names).every((name) => typeof name === 'string')) result.names = value.names;
  // Ohne die Löschaufträge ließe sich eine Antwort nicht lesen: Dann gilt auch die Kennung nicht.
  if (typeof value.save === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(value.save) && (erased || value.erased === undefined)) result.save = value.save;
  if (typeof value.now === 'string' && !Number.isNaN(Date.parse(value.now))) result.now = value.now;
  if (Number.isInteger(value.issue_mark) && value.issue_mark >= 0) result.issue_mark = value.issue_mark;
  if (Number.isInteger(value.user)) result.user = value.user;
  const before = beforeOf(value.before);
  if (Object.keys(before).length) result.before = before;
  const frames = framesInDoubtOf(value.frames);
  if (frames) result.frames = frames;
  return result;
}

// id: '<Personen-ID>:<Projektschlüssel>'
// → ob der Entwurf jetzt im Browser liegt. Passt er nicht mehr hinein, bleibt dort auch der vorige nicht liegen: Der wüsste
// nichts von dem, was inzwischen hinausging, und ein neues Ticket daraus entstünde nach dem Neuladen doppelt.
export function saveDraft(storage, id, { overlay, bases = {}, stamp = null, inDoubt = null }) {
  // Abgelehntes und Zurückgehaltenes wird beim nächsten Speichern einfach
  // neu versucht; nur Konflikte müssen einen Neustart überstehen.
  const { edits, created, deleted, seq } = overlay;
  const held = conflictsOf(overlay.held);
  try {
    const layout = layoutOf(overlay.layout);
    const decor = decorOf(overlay.decor);
    const frames = framesOf(overlay.frames);
    const frameSeq = frameSeqOf(overlay.frameSeq, frames);
    const detailBase = detailBaseOf(overlay.detailBase);
    const text = JSON.stringify({
      overlay: { edits, created, deleted, held, layout, decor, frames, frameSeq, detailBase, seq, ...storedDoomed(overlay), ...shelvedOf(overlay) }, bases, stamp,
      inDoubt: inDoubtOf(inDoubt) ?? undefined,
    });
    if (!storage) return false;
    try {
      storage.setItem(draftKey(id), text);
    } catch {
      storage.removeItem(draftKey(id)); // Speicher voll: Der vorige Entwurf macht Platz
      storage.setItem(draftKey(id), text);
    }
    return true;
  } catch {
    return false; // Speicher voll oder gesperrt: dann gibt es keinen Entwurf.
  }
}

// → { overlay, bases, stamp, inDoubt? } oder null
export function loadDraft(storage, id) {
  let stored;
  try {
    const raw = storage?.getItem(draftKey(id));
    if (raw == null) return null;
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  const overlay = stored?.overlay;
  if (!isRecord(overlay) || !isRecord(overlay.edits) || !isRecord(overlay.created)
    || !Array.isArray(overlay.deleted) || !Number.isInteger(overlay.seq)) return null;
  const frames = framesOf(overlay.frames);
  return {
    overlay: {
      edits: overlay.edits, created: overlay.created, deleted: overlay.deleted, held: conflictsOf(overlay.held),
      layout: layoutOf(overlay.layout), decor: decorOf(overlay.decor), frames, frameSeq: frameSeqOf(overlay.frameSeq, frames),
      detailBase: detailBaseOf(overlay.detailBase), seq: overlay.seq, ...loadedDoomed(overlay, stored.bases), ...shelvedOf(overlay),
    },
    bases: isRecord(stored.bases) ? stored.bases : {},
    stamp: typeof stored.stamp === 'number' ? stored.stamp : null,
    ...(inDoubtOf(stored.inDoubt) ? { inDoubt: inDoubtOf(stored.inDoubt) } : {}),
  };
}

export function clearDraft(storage, id) {
  try {
    storage?.removeItem(draftKey(id));
  } catch {
    // nichts zu tun
  }
}
