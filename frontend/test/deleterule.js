// Nachgebauter Server für die Tests zum Löschen: die Regel aus lib/atto_wbs/seen_check.rb über einem Verlauf im
// Speicher. Weggelassen sind Beziehungen, Notizen und Einstellungen (die prüfen die Ruby-Tests);
// hochgerechnet wird nur die Fälligkeit (due_date) – sie steht für alles, was Redmine aus Unteraufgaben ableitet.
//
//   issues    die Tickets, je mit lock_version und journal: [höchste Nummer, Zahl] – wie im Stand (siehe createLedger)
//   journals  [{ id, by: 'ich' | 'andere', set: { feld: wert }, former?: bisheriges Oberticket, child?: true }]; die Nummer eines Eintrags ist sein Platz ab 1
import { isDeepStrictEqual } from 'node:util';

const VALUES = ['project_id', 'parent_id', 'subject', 'tracker_id', 'status_id', 'priority_id', 'assigned_to_id', 'fixed_version_id', 'author_id',
  'start_date', 'due_date', 'estimated_hours', 'done_ratio'];

// Tickets und Verlauf eines nachgebauten Redmine.
//   stamp()          der nächste Stempel (sekundengenau, wie in Redmine)
//   touched(id, by, how)  erfährt jedes Speichern eines Tickets und wer es ausgelöst hat; how: 'entry' (mit Eintrag), 'silent'
//                         (still, wie über einen Vorgänger), 'carried' (mitgenommen in ein anderes Projekt), 'rolled' (hochgerechnet)
export function createLedger(data, stamp, touched = () => {}) {
  const journals = [];
  const silent = []; // Verschiebungen ohne Eintrag: { id, by, at: Platz im Verlauf } – in Redmine steht ihre Ursache an einem anderen Ticket
  const find = (id) => data.issues.find((issue) => issue.id === id);
  const childrenOf = (id) => data.issues.filter((issue) => issue.parent_id === id);
  const below = (id) => childrenOf(id).flatMap((issue) => [issue.id, ...below(issue.id)]);
  const above = (id) => {
    const out = [];
    for (let up = find(find(id)?.parent_id); up; up = find(up.parent_id)) out.push(up.id);
    return out;
  };
  data.journal_mark = 0;
  for (const issue of data.issues) Object.assign(issue, { lock_version: 0, journal: [0, 0] });

  const log = (issue, by, set, more = {}) => {
    data.journal_mark = journals.push({ id: issue.id, by, set, ...more });
    issue.journal = [data.journal_mark, issue.journal[1] + 1];
  };
  // Speichert ein Ticket: Jedes Speichern zählt die Fassung weiter. quiet: in derselben Sekunde, der Stempel bleibt.
  const store = (issue, by, attrs, how, { quiet = false } = {}) => {
    Object.assign(issue, attrs, { lock_version: issue.lock_version + 1 }, quiet ? {} : { updated_on: stamp() });
    touched(issue.id, by, how);
  };
  const latestDue = (children) => children.map((child) => child.due_date ?? null).filter(Boolean).sort().at(-1) ?? null;
  const rollUp = (id, by) => {
    const issue = find(id);
    const children = issue ? childrenOf(id) : [];
    if (!children.length) return;
    const due = latestDue(children);
    if (due !== (issue.due_date ?? null)) store(issue, by, { due_date: due }, 'rolled');
    rollUp(issue.parent_id, by);
  };
  // Redmine nimmt Unteraufgaben im selben Projekt ohne Eintrag mit.
  const carry = (id, by, from, to) => {
    for (const child of childrenOf(id).filter((issue) => issue.project_id === from)) {
      store(child, by, { project_id: to }, 'carried');
      carry(child.id, by, from, to);
    }
  };
  const lose = (id, by) => {
    if (!find(id)) return;
    store(find(id), by, {}, 'entry');
    log(find(id), by, {}, { child: true });
  };

  return {
    journals, find, below, above,
    // Ändert ein Ticket mit Eintrag, samt allem, was Redmine dabei ohne Eintrag bewegt. options: quiet – in derselben
    // Sekunde; silent – ohne Eintrag am Ticket (wie eine Verschiebung über einen Vorgänger).
    change(id, by, attrs = {}, options = {}) {
      const issue = find(id);
      const { parent_id: parent, project_id: from } = issue;
      store(issue, by, attrs, options.silent ? 'silent' : 'entry', options);
      if (options.silent) silent.push({ id, by, at: journals.length });
      else log(issue, by, attrs, 'parent_id' in attrs ? { former: parent } : {});
      if ('project_id' in attrs && attrs.project_id !== from) carry(id, by, from, attrs.project_id);
      if ('parent_id' in attrs && attrs.parent_id !== parent) {
        for (const other of [parent, attrs.parent_id]) lose(other, by);
        rollUp(parent, by);
      }
      rollUp(issue.parent_id, by);
    },
    add(issue, by) {
      data.issues.push(Object.assign(issue, { lock_version: 0, journal: [0, 0], updated_on: stamp() }));
      touched(issue.id, by, 'entry');
      lose(issue.parent_id, by);
      rollUp(issue.parent_id, by);
    },
    remove(id, by) {
      const { parent_id: parent } = find(id);
      const doomed = new Set([id, ...below(id)]);
      data.issues = data.issues.filter((issue) => !doomed.has(issue.id));
      lose(parent, by);
      rollUp(parent, by);
    },

    // Was der Server zu einem Löschauftrag sagt, bevor er löscht: null oder { status, reason, ids?, issues?, mark? }.
    //   before      { Nummer: Stempel } vor dem Stapel – nur für Aufträge, die keine gesehenen Zeilen nennen
    //   hidden(id)  darf die Person dieses Ticket nicht sehen?
    refusal({ id, base }, before, hidden = () => false) {
      const root = find(id);
      const under = below(id);
      if (base.seen && under.some(hidden)) return { status: 'rejected', errors: ['Darunter hängt, was du nicht sehen darfst.'] };
      // Je Ticket die ganze Zeile – oder nur die Marke (Entwurf aus 1.1.2) oder nichts (null, aus 1.1.1).
      const rows = base.seen && Object.fromEntries(Object.entries(base.seen.rows)
        .filter(([, row]) => Array.isArray(row)).map(([key, row]) => [key, Object.fromEntries(base.seen.fields.map((name, at) => [name, row[at]]))]));
      const isMark = (mark) => Number.isInteger(mark) && mark >= 0;
      const aboveMark = (mark) => journals.filter((entry, at) => at >= mark);
      const own = (list) => list.some((entry) => entry.by === 'ich');
      const foreign = (list) => list.some((entry) => entry.by === 'andere');

      // Projektwechsel, die das Ticket mitnehmen konnten: unter welchem Oberticket sein Ast wann hing (SeenCheck#carriers).
      const carriers = (item, from, to) => {
        const found = [];
        const visit = (parent, first, last) => {
          if (parent == null || first >= last) return;
          found.push(...journals.filter((entry, at) => entry.id === parent && 'project_id' in entry.set && at >= first && at < last));
          found.push(...carriers(parent, first, last));
        };
        journals.forEach((entry, at) => {
          if (entry.id !== item || !('parent_id' in entry.set) || at < from) return;
          visit(entry.former, from, Math.min(at, to));
          from = Math.min(at, to);
        });
        visit(find(item)?.parent_id, from, to);
        return found;
      };
      const changed = (issue) => {
        const stamp0 = issue === root ? base.updated_on : base.stamps[issue.id];
        const taken = issue === root && 'project_id' in base && base.project_id !== issue.project_id;
        if (stamp0 == null) return true;
        const seen = rows?.[issue.id];
        if (rows && !(issue.id in base.seen.rows)) return true;
        const mark = seen ? seen.journal[0] : rows ? base.seen.rows[issue.id] : base.mark;
        if (!isMark(mark)) return before.get(issue.id) !== stamp0 || taken;
        const entries = aboveMark(mark).filter((entry) => entry.id === issue.id);
        if (foreign(entries)) return true;
        if (seen && journals.slice(0, mark).filter((entry) => entry.id === issue.id).length !== seen.journal[1]) return true;
        const carried = seen ? carriers(issue.id, seen.mark, Infinity)
          : aboveMark(base.mark).filter((entry) => above(issue.id).includes(entry.id) && 'project_id' in entry.set);
        const moved = seen ? issue.updated_on !== stamp0 || issue.lock_version !== seen.lock_version : before.get(issue.id) !== stamp0;
        const differing = seen ? VALUES.filter((name) => !isDeepStrictEqual(seen[name] ?? null, issue[name] ?? null)) : taken ? ['project_id'] : [];
        if ((moved || !seen) && foreign(carried)) return true;
        if (!moved && !differing.length) return false;
        const branch = [issue.id, ...below(issue.id)];
        const since = aboveMark(base.mark).filter((entry) => branch.includes(entry.id));
        const rolled = own(since.filter((entry) => (entry.id !== issue.id && 'due_date' in entry.set) || entry.child));
        // Wie DateCauses#foreign?: Eine fremde Ursache im Vorgänger geht einer eigenen darunter vor.
        const shifted = silent.some((entry) => entry.id === issue.id && entry.by === 'andere' && entry.at >= base.mark);
        const carriedByMe = carried.some((entry) => entry.by === 'ich' && entry.set.project_id === issue.project_id);
        const explained = (name) => {
          const last = entries.filter((entry) => name in entry.set).at(-1);
          if (last && isDeepStrictEqual(last.set[name] ?? null, issue[name] ?? null)) return true;
          if (name === 'project_id') return carriedByMe;
          if (name !== 'due_date') return false;
          // Hochgerechnet: genau der Wert der Unteraufgaben (jede wird für sich geprüft) – oder der letzte, der stehen
          // blieb, als ich ihm die letzte Unteraufgabe nahm.
          const children = childrenOf(issue.id);
          return children.length ? (issue.due_date ?? null) === latestDue(children) : !shifted && own(since.filter((other) => other.id === issue.id && other.child));
        };
        if (differing.length) return !differing.every(explained);
        return !(entries.length || carriedByMe || (seen ? rolled : own(since)));
      };

      const itself = changed(root);
      const leaving = new Set((base.leaving ?? []).filter((item) => under.includes(item)).flatMap((item) => [item, ...below(item)]));
      const staying = under.filter((item) => !base.descendants.includes(item));
      const unseen = staying.filter((item) => !leaving.has(item));
      const ids = under.filter((item) => base.descendants.includes(item) && changed(find(item))).sort((a, b) => a - b);
      // Was nicht mehr darunter hängt. Hat jemand anderes es herausgezogen, ist auch das ein Konflikt.
      const gone = base.descendants.filter((item) => !under.includes(item));
      const pulled = rows && isMark(base.mark) && journals.some((entry, at) => at >= base.mark && entry.by === 'andere' && gone.includes(entry.id)
        && 'parent_id' in entry.set && (entry.former === id || base.descendants.includes(entry.former)));
      if (itself || unseen.length || ids.length || pulled) {
        const reason = itself ? 'changed' : unseen.length ? 'descendants' : ids.length ? 'descendant_changed' : 'gone';
        if (!base.seen) return { status: 'conflict', reason, ...(reason === 'descendant_changed' ? { ids } : {}) };
        const shown = [...(itself ? [id] : []), ...unseen, ...ids];
        return { status: 'conflict', reason, itself, unseen, changed: ids, gone, issues: structuredClone(shown.map(find)), mark: journals.length };
      }
      if (staying.length) return { status: 'skipped', reason: 'child_stays', ids: staying.filter((item) => !staying.includes(find(item).parent_id)) };
      return null;
    },
  };
}
