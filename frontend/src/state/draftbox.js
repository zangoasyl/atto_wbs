// Wem gehört ein Entwurf? Dieselbe Karte kann in mehreren Tabs offen sein, und der Speicher des Browsers ist für alle
// derselbe. Damit nie zwei Tabs dieselben Änderungen senden und keiner die Arbeit eines anderen wegräumt:
//
//   – Jeder Tab hat seinen eigenen Platz, unter einem Namen, den er mit seiner ersten ungespeicherten Änderung bekommt. Er
//     schreibt und räumt nur dort. Ist alles gespeichert, ist der Platz weg; die nächste Arbeit bekommt einen neuen.
//   – Angeboten wird, was ein Tab zurückließ, den es nicht mehr gibt (others, ohne die living). Lebende antworten auf
//     eine Frage in die Runde (BroadcastChannel). Wer nicht antwortet – ein eingefrorener Tab, ein Browser ohne diese
//     Möglichkeit –, gilt als weg. Das darf sich irren: Dafür ist der nächste Punkt da.
//   – Wer einen Entwurf wiederherstellt, nimmt ihn an sich (claim): Danach steht er unter seinem Namen und sonst nirgends.
//     Zwei können denselben nicht holen, und ein altes Angebot führt ins Leere.
//   – Lebt der frühere Besitzer doch noch, gehören ihm seine Änderungen nicht mehr (taken): Er schreibt keinen Entwurf mehr
//     und sendet nichts mehr, bis die Person ausdrücklich anders entscheidet (startOver). Wurde sein Entwurf in einem anderen
//     Tab nur verworfen, hat ihn niemand sonst: Dann macht er weiter und legt ihn neu ab.
//
// Warum dabei keine Anfrage verloren geht: Der Besitzer legt vor jeder Anfrage ab, was gleich hinausgeht, und sieht DANACH
// nach, ob jemand den Entwurf beansprucht. Der andere meldet ERST den Anspruch an, wartet einen Augenblick und liest dann.
// Einer von beiden sieht den anderen also immer: Entweder sendet der Besitzer nicht mehr, oder der neue Entwurf kennt die
// Anfrage und fragt nach, was aus ihr wurde. Zwei Eigenheiten des Browsers gehören dazu:
//   – Was ein anderer Tab schreibt, kommt erst etwas später an. Dafür ist der Augenblick da.
//   – Solange ein Tab in einer langen Aufgabe steckt, kommt gar nichts an, auch wenn es längst dasteht. Deshalb kommen beide
//     zwischen dem Schreiben und dem Nachsehen einmal zur Ruhe (settle).
//
// Neben jedem Platz kann eine Marke stehen: „<seit wann> <Name>“, jemand beansprucht ihn; „… <Name> +“, er hat ihn; „… -“,
// verworfen. In den beiden letzten Fällen ist der Platz für immer erledigt. Schreibt der frühere Besitzer noch einmal
// hinein, weil er es noch nicht sah, ist das kein Entwurf mehr. Bleibt ein Anspruch ohne Folgen (der Tab ist abgestürzt),
// gilt er nach einigen Augenblicken als aufgegeben.
//
// Der eine Platz früherer Fassungen (bis 1.1.2): Ein Tab von damals, der noch offen ist, legt dort weiter ab, auch was hier
// längst übernommen ist. Daneben steht deshalb, was zuletzt übernommen wurde. Liegt dort wieder dasselbe, ist es kein
// Entwurf mehr (known); hat jemand etwas dazugetan (shared), trägt er für die neuen Tickets von damals einen offenen
// Ausgang: Beim Wiederherstellen sieht die Karte nach, ob es sie schon gibt.
//
// createDraftBox({ store, viewId, seen, connect, pause, onTaken, onDropped }) →
//   keep(draft)   legt ab → 'kept' | 'failed' (der Speicher nimmt nichts an) | 'taken' (gehört einem anderen Tab)
//   settle()      → Promise: Der Tab war einmal in Ruhe – danach zeigt check(), was andere bis eben schrieben
//   check()       → gehört der Entwurf von hier jetzt einem anderen Tab? Ruft beim ersten Mal onTaken(); hat ihn jemand
//                 verworfen, onDropped()
//   drop()        hier ist nichts mehr offen: räumt den eigenen Platz
//   startOver()   der Entwurf gehört einem anderen, und die Person will die Änderungen trotzdem auch hier: ein neuer Platz
//   letGo()       der Entwurf gehört einem anderen, und hier braucht ihn niemand: Der Platz bleibt, wie er ist
//   others()      → [{ id, draft, known?, shared? }]: was sonst da liegt, das Jüngste zuerst. id '': der eine Platz früherer
//                 Fassungen – hat ein Tab daraus schon übernommen (shared), kommt er zuletzt
//   living()      → Promise<Set der id>: wessen Tab offen ist; null, wenn die Tabs nicht miteinander reden können
//   claim(id)     → Promise<Entwurf | null>: nimmt ihn an sich; null: Es gibt ihn nicht mehr, oder ein anderer war schneller
//   forget(id)    räumt einen Entwurf, den es schon anderswo gibt (known)
//   unnote()      der eben übernommene Entwurf ist verworfen: Legt ein alter Tab ihn wieder ab, wird er wieder angeboten
//   discard(id)   wirft ihn weg. → Promise, wenn ihn gerade jemand beansprucht: Dann wartet es, was daraus wird
//   bare          der Speicher nimmt den eigenen Entwurf gerade nicht an: Es gibt ihn nur auf dieser Seite
//   listen(on)    antwortet anderen Tabs – oder nicht mehr (die Seite wird verlassen)
// store(): der Speicher des Browsers, wenn es ihn gibt. seen(): { known, issue_mark? } – die Tickets des geladenen Stands
// und seine Marke, wie im Vermerk zu einem offenen Ausgang (model/outcome.js). connect(): ein BroadcastChannel oder null. pause(ms) → Promise.
import { newSaveId } from '../api.js';
import { clearDraft, draftKey, loadDraft, saveDraft } from './draft.js';

const MOMENT_MS = 300;                 // so lange wartet ein Tab auf die anderen
const GIVEN_UP_MS = 5000;              // so alt ist ein Anspruch ohne Folgen, wenn er als aufgegeben gilt
const MARK_MS = 24 * 60 * 60 * 1000;   // so lange bleibt eine Marke stehen
const OLD_MS = 30 * 24 * 60 * 60 * 1000; // so lange merkt sich der Browser, was aus dem Platz früherer Fassungen übernommen ist
const DROPPED = '-';
const DONE = '+';

export function createDraftBox({ store, viewId, seen = () => ({ known: [] }), connect = () => null, pause, onTaken = () => {}, onDropped = () => {} }) {
  let mine = null;     // der Name des eigenen Platzes, solange etwas abzulegen ist
  let bare = false;    // dort liegt nichts, weil der Speicher es nicht annimmt
  let taken = false;
  let channel = null;
  let answers = null;  // die Namen der Tabs, die gerade auf living() antworten

  const placeOf = (id) => (id ? `${viewId}#${id}` : viewId);
  const slotOf = (id) => draftKey(placeOf(id));
  const markKey = (id) => `${slotOf(id)}!`;
  // Liest oder schreibt im Speicher; ist er gesperrt oder voll, kommt fallback.
  const attempt = (work, fallback) => {
    try {
      return work(store()) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const read = (key) => attempt((storage) => storage.getItem(key), null);
  const load = (id) => loadDraft(store(), placeOf(id));
  const save = (id, draft) => saveDraft(store(), placeOf(id), draft);
  const clear = (id) => clearDraft(store(), placeOf(id));
  const settle = () => pause(0);

  // Setzt eine Marke (words: Name, DROPPED oder Name und DONE) → was jetzt dort steht; null, wenn es nicht ging
  const sign = (id, ...words) => attempt((storage) => {
    const text = [Date.now(), ...words].join(' ');
    storage.setItem(markKey(id), text);
    return text;
  }, null);
  // → { at, dropped, over: der Platz ist erledigt, fresh: jemand übernimmt ihn gerade } oder null
  function markOf(id) {
    const text = read(markKey(id));
    if (text == null) return null;
    const [at, name, done] = text.split(' ');
    const dropped = name === DROPPED;
    const over = dropped || done === DONE || Boolean(name && read(slotOf(name)) != null); // abgelegt hat er ihn schon
    return { at: Number(at), dropped, over, fresh: !over && Date.now() - Number(at) < GIVEN_UP_MS };
  }

  // Was aus dem Platz früherer Fassungen zuletzt übernommen wurde.
  const oldKey = `attoWbsTaken:${viewId}`;
  const workIn = ({ overlay }) => JSON.stringify(['edits', 'created', 'deleted', 'layout', 'decor', 'frames'].map((part) => overlay[part] ?? null));
  const noteOld = (draft) => attempt((storage) => storage.setItem(oldKey, JSON.stringify({ at: Date.now(), work: workIn(draft), created: draft.overlay.created, ...seen() })));
  // Der übernommene Entwurf ist verworfen: Ihn gibt es hier nirgends mehr.
  const unnote = () => attempt((storage) => storage.removeItem(oldKey));
  function withOld(item) {
    const old = item.id === '' && attempt(() => JSON.parse(read(oldKey)), null);
    if (!old || !(Date.now() - old.at < OLD_MS)) return item;
    if (old.work === workIn(item.draft)) return { ...item, known: true };
    const created = Object.fromEntries(Object.entries(old.created).filter(([key]) => key in item.draft.overlay.created));
    if (!Object.keys(created).length) return item;
    const { inDoubt = { known: old.known, ...(old.issue_mark == null ? {} : { issue_mark: old.issue_mark }) } } = item.draft;
    return { ...item, shared: true, draft: { ...item.draft, inDoubt: { ...inDoubt, created: { ...created, ...inDoubt.created } } } };
  }

  // Wie steht es um den eigenen Platz? 'mine' (auch: Es gibt noch keinen), 'dropped' oder 'taken'
  function look() {
    if (mine == null) return 'mine';
    const mark = markOf(mine);
    if (mark?.over) clear(mine); // was hier danach noch hineingeriet, ist kein Entwurf mehr
    if (mark?.dropped) return 'dropped';
    return mark || (!bare && attempt((storage) => storage.getItem(slotOf(mine)) == null, false)) ? 'taken' : 'mine';
  }

  function check() {
    if (taken) return true;
    const state = look();
    if (state === 'dropped') {
      mine = null; // der nächste Entwurf von hier bekommt einen neuen Platz
      onDropped();
    } else if (state === 'taken') {
      taken = true;
      onTaken();
    }
    return taken;
  }

  function keep(draft) {
    for (;;) {
      if (look() === 'dropped') mine = null;
      if (check()) return 'taken';
      mine ??= newSaveId();
      bare = !save(mine, draft); // passt er nicht hinein, liegt dort auch kein alter mehr (siehe saveDraft)
      if (look() !== 'dropped') return check() ? 'taken' : bare ? 'failed' : 'kept';
    }
  }

  function letGo() {
    mine = null;
    bare = false;
    taken = false;
  }
  function drop() {
    if (mine != null) clear(mine);
    letGo();
  }

  function others() {
    const prefix = slotOf('');
    const all = attempt((storage) => Array.from({ length: storage.length ?? 0 }, (_, at) => storage.key(at)), [])
      .filter((key) => key?.startsWith(`${prefix}#`));
    for (const key of all.filter((name) => name.endsWith('!'))) {
      const id = key.slice(prefix.length + 1, -1);
      const { at, over } = markOf(id);
      if (over) clear(id); // Hier schrieb der frühere Besitzer noch hinein: Das hat längst ein anderer, oder niemand will es.
      if (!(Date.now() - at < MARK_MS) && read(slotOf(id)) == null) attempt((storage) => storage.removeItem(key));
    }
    const ids = all.filter((key) => !key.endsWith('!')).map((key) => key.slice(prefix.length + 1));
    return [...ids, ''].filter((id) => id !== mine).map((id) => ({ id, draft: load(id) }))
      .filter(({ draft }) => draft).map(withOld)
      .sort((a, b) => Boolean(a.shared) - Boolean(b.shared) || (b.draft.stamp ?? 0) - (a.draft.stamp ?? 0));
  }

  function listen(on) {
    if (!on) channel?.close();
    channel = on ? channel ?? connect() : null;
    if (!channel) return;
    const line = channel;
    line.onmessage = ({ data }) => {
      if (data?.asking && mine != null && !taken) line.postMessage({ mine });
      if (data?.mine) answers?.add(data.mine);
    };
  }
  function living() {
    if (!channel) return null;
    answers = new Set();
    channel.postMessage({ asking: true });
    return pause(MOMENT_MS).then(() => answers);
  }

  // Der Platz ist erledigt. Erst die Marke, dann räumen: Der frühere Besitzer sieht jede Änderung einzeln, und ein leerer
  // Platz ohne Marke hieße für ihn „übernommen“. War für die Marke kein Raum, ist er danach da.
  // Den einen Platz früherer Fassungen beschreibt ein Tab von damals immer wieder, und Marken kennt er nicht: Dort bleibt keine.
  function finish(id, ...words) {
    const signed = id && sign(id, ...words);
    clear(id);
    if (id && !signed) sign(id, ...words);
    if (!id) attempt((storage) => storage.removeItem(markKey(id)));
  }

  function discard(id) {
    if (load(id) && markOf(id)?.fresh) return pause(MOMENT_MS).then(() => discard(id));
    if (load(id)) finish(id, DROPPED);
    return null;
  }

  async function claim(id) {
    const name = newSaveId();
    for (let begun = null; begun === null || Date.now() - begun > GIVEN_UP_MS / 2;) {
      // Kam der Tab lange nicht dran, gilt sein Anspruch bei den anderen womöglich schon als aufgegeben: noch einmal.
      if (!load(id) || markOf(id)?.over) return null;
      begun = Date.now();
      // Nimmt der Speicher nichts mehr an, geht es ohne Anspruch: Dann sagt dem anderen nur, dass sein Platz danach leer ist.
      const claimed = sign(id, name);
      await pause(MOMENT_MS);
      await settle();
      if (claimed && read(markKey(id)) !== claimed) return null; // jemand kam danach
    }
    const found = load(id);
    const draft = found && withOld({ id, draft: found }).draft;
    // Erst ablegen, dann räumen: Stürzt der Browser dazwischen ab, liegt er zweimal da statt gar nicht (siehe over).
    let kept = draft && save(name, draft);
    finish(id, name, DONE);
    if (!draft) return null;
    if (!kept) kept = save(name, draft); // nur für beide war kein Platz
    if (id === '' && kept) noteOld(draft);
    mine = name;
    bare = !kept;
    taken = false;
    return draft;
  }

  return { keep, settle, check, drop, startOver: drop, letGo, others, living, claim, forget: clear, unnote, discard, listen, get bare() { return bare; } };
}
