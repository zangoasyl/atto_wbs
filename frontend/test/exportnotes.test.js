import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initI18n } from '../src/i18n.js';
import { createExportNotes, exportName } from '../src/export/notes.js';
import { readLocale } from './locale.js';

// Die Texte, wie sie in der Karte stehen (deutsch; wo es um Englisch geht, stellt der Test um und zurück).
const GERMAN = readLocale('de');
initI18n(GERMAN);
const WORKING = 'Das Bild wird erzeugt …';
const FAILED = 'Der Export ist nicht gelungen.';
// Zwei Exporte, wie sie zugleich laufen können: gestartet um 14:03:27 und 14:03:41 (Ortszeit).
const WHOLE = exportName({ format: 'png', area: 'all', scale: 3 }, new Date(2026, 11, 22, 14, 3, 27), 'de');
const VIEW = exportName({ format: 'png', area: 'view', scale: 1 }, new Date(2026, 11, 22, 14, 3, 41), 'de');

// Attrappe der Hinweise der Karte: was gerade dasteht, in der Reihenfolge des Erscheinens.
function fakeNotice() {
  const shown = new Map();
  return {
    show(id, text, kind = 'info', { closable = false } = {}) { shown.set(id, { text, kind, closable }); },
    hide(id) { shown.delete(id); },
    texts: () => [...shown.values()].map((item) => item.text),
    items: () => [...shown.values()],
  };
}

test('Ein Export: „… wird erzeugt“ steht, bis er endet – ohne Schaltfläche zum Schließen', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  assert.deepEqual(notice.texts(), []);
  const end = notes.begin();
  assert.deepEqual(notice.items(), [{ text: WORKING, kind: 'info', closable: false }]);
  end();
  assert.deepEqual(notice.texts(), []);
});

test('Zwei Exporte zugleich: Der Hinweis bleibt, bis auch der letzte endet – gleich, welcher zuerst fertig ist', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const notice = fakeNotice();
    const notes = createExportNotes(notice);
    const ends = [notes.begin(), notes.begin()];
    assert.deepEqual(notice.texts(), [WORKING]); // ein Hinweis, nicht zwei
    ends[order[0]]();
    assert.deepEqual(notice.texts(), [WORKING]);
    ends[order[1]]();
    assert.deepEqual(notice.texts(), []);
  }
});

test('Das Ende eines Exports zählt nur einmal', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const first = notes.begin();
  notes.begin();
  first();
  first();
  assert.deepEqual(notice.texts(), [WORKING]); // der zweite läuft noch
});

test('Ein Ergebnis nimmt dem laufenden Export den Hinweis nicht, und dessen Ende nimmt das Ergebnis nicht', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const first = notes.begin();
  const second = notes.begin();
  first();
  notes.result(WHOLE, FAILED, 'error');
  assert.deepEqual(notice.items(), [
    { text: WORKING, kind: 'info', closable: false },
    { text: `${WHOLE} – ${FAILED}`, kind: 'error', closable: true },
  ]);
  second(); // gelungen: nichts zu melden
  assert.deepEqual(notice.texts(), [`${WHOLE} – ${FAILED}`]);
});

test('Jedes Ergebnis hat seinen eigenen Hinweis: Verringerte Auflösung und Fehler stehen nebeneinander', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const ends = [notes.begin(), notes.begin(), notes.begin()];
  ends[0]();
  notes.result(WHOLE, '57 % statt 300 %', 'info');
  ends[1]();
  notes.result(VIEW, FAILED, 'error');
  ends[2]();
  notes.result(WHOLE, '80 % statt 200 %', 'info');
  assert.deepEqual(notice.texts(), [`${WHOLE} – 57 % statt 300 %`, `${VIEW} – ${FAILED}`, `${WHOLE} – 80 % statt 200 %`]);
});

test('older: Der nächste Export räumt weg, was vor seinem Dialog dastand – nicht, was während des Dialogs dazukam', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const running = notes.begin();
  notes.result(WHOLE, 'alt', 'error');
  const drop = notes.older(); // der Dialog des nächsten Exports öffnet sich
  running();
  notes.result(VIEW, 'kam während des Dialogs', 'error');
  assert.deepEqual(notice.texts(), [`${WHOLE} – alt`, `${VIEW} – kam während des Dialogs`]);
  drop(); // bestätigt
  assert.deepEqual(notice.texts(), [`${VIEW} – kam während des Dialogs`]);
  notes.older()();
  assert.deepEqual(notice.texts(), []);
});

test('older ohne Bestätigung (Dialog abgebrochen) räumt nichts weg', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  notes.result(WHOLE, 'bleibt', 'error');
  notes.older();
  assert.deepEqual(notice.texts(), [`${WHOLE} – bleibt`]);
});

test('Ein Export, der hängt, hält keinen anderen auf: Der nächste beginnt, endet und meldet sich; der Hinweis steht weiter', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  notes.begin(); // endet nie
  for (let round = 0; round < 3; round += 1) {
    notes.older()();
    const end = notes.begin();
    end();
    notes.result(VIEW, `Ergebnis ${round}`, 'info');
    assert.deepEqual(notice.texts(), [WORKING, `${VIEW} – Ergebnis ${round}`]);
  }
});

// --- Wozu ein Hinweis gehört ---

test('Der Name eines Exports nennt Format, Uhrzeit des Starts, Bereich und – beim PNG – die Auflösung, in den Worten des Dialogs', () => {
  const at = new Date(2026, 11, 22, 14, 3, 27);
  assert.equal(WHOLE, 'PNG von 14:03:27 (Ganze Karte, dreifach)');
  assert.equal(VIEW, 'PNG von 14:03:41 (Aktueller Ausschnitt, einfach)');
  assert.equal(exportName({ format: 'png', area: 'all', scale: 2 }, at, 'de'), 'PNG von 14:03:27 (Ganze Karte, doppelt)');
  // SVG und PDF haben keine Auflösung.
  assert.equal(exportName({ format: 'svg', area: 'view', scale: 2 }, at, 'de'), 'SVG von 14:03:27 (Aktueller Ausschnitt)');
  assert.equal(exportName({ format: 'pdf', area: 'all', scale: 3 }, at, 'de'), 'PDF von 14:03:27 (Ganze Karte)');
  // Eine Sprachkennung, die der Browser nicht kennt, oder keine: Die Uhrzeit steht trotzdem da.
  for (const locale of [undefined, '', 'nicht_gültig!']) {
    assert.match(exportName({ format: 'png', area: 'all', scale: 3 }, at, locale), /^PNG von \S*\d{1,2}:03:27.* \(Ganze Karte, dreifach\)$/);
  }
});

test('Der Name eines Exports auf Englisch', () => {
  initI18n(readLocale('en'));
  try {
    const at = new Date(2026, 11, 22, 14, 3, 27);
    // Zwischen Uhrzeit und „PM“ setzt der Browser je nach Fassung ein schmales oder ein gewöhnliches Leerzeichen.
    assert.match(exportName({ format: 'png', area: 'all', scale: 3 }, at, 'en'), /^PNG from 2:03:27\sPM \(Whole map, triple\)$/);
    assert.match(exportName({ format: 'pdf', area: 'view', scale: 1 }, at, 'en'), /^PDF from 2:03:27\sPM \(Current view\)$/);
    const notice = fakeNotice();
    createExportNotes(notice).result(exportName({ format: 'png', area: 'view', scale: 1 }, at, 'en'), 'The export did not succeed.', 'error');
    assert.equal(notice.texts().length, 1);
    assert.match(notice.texts()[0], /^PNG from 2:03:27\sPM \(Current view, single\) – The export did not succeed\.$/);
  } finally {
    initI18n(GERMAN);
  }
});

test('Zwei Exporte scheitern zugleich: zwei Hinweise, und jeder sagt, zu welchem Export er gehört', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const ends = [notes.begin(), notes.begin()];
  ends[1]();
  notes.result(VIEW, FAILED, 'error');
  ends[0]();
  notes.result(WHOLE, FAILED, 'error');
  assert.deepEqual(notice.items(), [
    { text: 'PNG von 14:03:41 (Aktueller Ausschnitt, einfach) – Der Export ist nicht gelungen.', kind: 'error', closable: true },
    { text: 'PNG von 14:03:27 (Ganze Karte, dreifach) – Der Export ist nicht gelungen.', kind: 'error', closable: true },
  ]);
});

test('Zweimal dieselbe Wahl: Die Uhrzeit des Starts hält die beiden Hinweise auseinander', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  const choice = { format: 'png', area: 'all', scale: 2 };
  notes.result(exportName(choice, new Date(2026, 11, 22, 9, 15, 2), 'de'), FAILED, 'error');
  notes.result(exportName(choice, new Date(2026, 11, 22, 9, 15, 9), 'de'), FAILED, 'error');
  assert.deepEqual(notice.texts(), [
    'PNG von 09:15:02 (Ganze Karte, doppelt) – Der Export ist nicht gelungen.',
    'PNG von 09:15:09 (Ganze Karte, doppelt) – Der Export ist nicht gelungen.',
  ]);
});

test('Auch der Hinweis auf verringerte Auflösung nennt seinen Export – mit dem Satz aus der Sprachdatei', () => {
  const notice = fakeNotice();
  const notes = createExportNotes(notice);
  notes.result(WHOLE, GERMAN.export.reduced.replace('%{percent}', '120').replace('%{wanted}', '300'), 'info');
  notes.result(VIEW, GERMAN.export.reduced.replace('%{percent}', '80').replace('%{wanted}', '100'), 'info');
  assert.deepEqual(notice.items(), [
    { text: 'PNG von 14:03:27 (Ganze Karte, dreifach) – Die Karte ist sehr groß: Das Bild wurde mit geringerer Auflösung erzeugt (120 % statt 300 %).', kind: 'info', closable: true },
    { text: 'PNG von 14:03:41 (Aktueller Ausschnitt, einfach) – Die Karte ist sehr groß: Das Bild wurde mit geringerer Auflösung erzeugt (80 % statt 100 %).', kind: 'info', closable: true },
  ]);
});
