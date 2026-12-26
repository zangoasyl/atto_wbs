import test from 'node:test';
import assert from 'node:assert/strict';
import { COLOR_MODES, colorScale, countByEntry, tint, NEW_COLOR, NONE_COLOR, CLOSED_COLOR } from '../src/view/coloring.js';

const payload = () => ({
  statuses: {
    1: { name: 'Neu', closed: false, position: 1 },
    2: { name: 'In Arbeit', closed: false, position: 2 },
    5: { name: 'Erledigt', closed: true, position: 5 },
    3: { name: 'Gelöst', closed: false, position: 3 },
  },
  trackers: { 1: { name: 'Fehler' }, 2: { name: 'Feature' }, 3: { name: 'Support' } },
  priorities: { 6: { name: 'Hoch', position: 3 }, 4: { name: 'Niedrig', position: 1 }, 5: { name: 'Normal', position: 2 } },
  users: { 7: { name: 'Zoe' }, 3: { name: 'Anna' }, 9: { name: 'Nur Autorin' } },
  versions: { 2: { name: '1.0', project_id: 1, status: 'open' }, 4: { name: '0.9', project_id: 1, status: 'closed' } },
  issues: [
    { id: 1, status_id: 1, tracker_id: 1, priority_id: 5, assigned_to_id: 7, fixed_version_id: 2, done_ratio: 0 },
    { id: 2, status_id: 2, tracker_id: 2, priority_id: 6, assigned_to_id: 3, fixed_version_id: null, done_ratio: 45 },
    { id: 3, status_id: 5, tracker_id: 1, priority_id: 4, assigned_to_id: null, fixed_version_id: 4, done_ratio: 100 },
    { id: 4, status_id: 1, tracker_id: 1, priority_id: 5, assigned_to_id: 7, fixed_version_id: 2, done_ratio: 95 },
  ],
});

const HEX = /^#[0-9a-f]{6}$/;
const keys = (scale) => scale.entries.map((entry) => entry.key);
const distinct = (list) => new Set(list).size === list.length;

test('Einfärben geht nach Status, Tracker, Priorität, Zuständigen, Version und % erledigt', () => {
  assert.deepEqual(COLOR_MODES, ['status_id', 'tracker_id', 'priority_id', 'assigned_to_id', 'fixed_version_id', 'done_ratio']);
  for (const mode of COLOR_MODES) {
    const scale = colorScale(mode, payload());
    assert.equal(scale.mode, mode);
    assert.ok(scale.entries.length > 0, mode);
    for (const entry of scale.entries) assert.match(entry.color, HEX, `${mode} ${entry.key}`);
  }
});

test('Ein unbekannter Modus fällt auf den Status zurück', () => {
  assert.equal(colorScale('quatsch', payload()).mode, 'status_id');
  assert.equal(colorScale(undefined, payload()).mode, 'status_id');
});

test('Status: alle Status nach Position, offene verschieden gefärbt, erledigte grau', () => {
  const scale = colorScale('status_id', payload());
  assert.deepEqual(keys(scale), ['1', '2', '3', '5']);
  assert.deepEqual(scale.entries.map((entry) => entry.label), ['Neu', 'In Arbeit', 'Gelöst', 'Erledigt']);
  assert.deepEqual(scale.entries.map((entry) => entry.value), [1, 2, 3, 5]);
  assert.ok(distinct(scale.entries.slice(0, 3).map((entry) => entry.color)));
  assert.equal(scale.entries[3].color, CLOSED_COLOR);
  assert.equal(scale.entries[3].closed, true);
  assert.equal(scale.colorOf({ status_id: 2 }), scale.entries[1].color);
  assert.equal(scale.keyOf({ status_id: 5 }), '5');
});

test('Status: Ein neues Ticket hat noch keinen und bekommt eine eigene Farbe', () => {
  const scale = colorScale('status_id', payload());
  assert.equal(scale.keyOf({ status_id: null }), null);
  assert.equal(scale.colorOf({ status_id: null }), NEW_COLOR);
});

test('Ein Wert, den die Karte nicht kennt, wird grau statt zu scheitern', () => {
  const scale = colorScale('status_id', payload());
  assert.equal(scale.colorOf({ status_id: 77 }), NONE_COLOR);
  assert.equal(scale.keyOf({ status_id: 77 }), '77');
});

test('Tracker: alle Tracker der Karte in Reihenfolge ihrer Nummern, verschieden gefärbt', () => {
  const scale = colorScale('tracker_id', payload());
  assert.deepEqual(keys(scale), ['1', '2', '3']);
  assert.deepEqual(scale.entries.map((entry) => entry.label), ['Fehler', 'Feature', 'Support']);
  assert.ok(distinct(scale.entries.map((entry) => entry.color)));
});

test('Priorität: nach Position, als Verlauf von niedrig nach hoch', () => {
  const scale = colorScale('priority_id', payload());
  assert.deepEqual(keys(scale), ['4', '5', '6']);
  assert.ok(distinct(scale.entries.map((entry) => entry.color)));
  assert.equal(scale.colorOf({ priority_id: 6 }), scale.entries[2].color);
});

test('Priorität: Eine einzige Priorität bekommt auch eine Farbe', () => {
  const data = payload();
  data.priorities = { 5: { name: 'Normal', position: 1 } };
  assert.match(colorScale('priority_id', data).entries[0].color, HEX);
});

test('Zuständige: nur wer ein Ticket der Karte hat, nach Namen, dazu „ohne“', () => {
  const scale = colorScale('assigned_to_id', payload());
  assert.deepEqual(keys(scale), ['3', '7', 'none']);
  assert.deepEqual(scale.entries.map((entry) => entry.label), ['Anna', 'Zoe', null]);
  assert.deepEqual(scale.entries.map((entry) => entry.value), [3, 7, null]);
  assert.equal(scale.entries[2].color, NONE_COLOR);
  assert.notEqual(scale.entries[0].color, scale.entries[1].color);
  assert.equal(scale.keyOf({ assigned_to_id: null }), 'none');
  assert.equal(scale.colorOf({ assigned_to_id: null }), NONE_COLOR);
});

test('Zuständige: Die Farbe hängt nicht davon ab, welche Tickets gerade gezeigt werden', () => {
  const data = payload();
  const all = colorScale('assigned_to_id', data);
  const some = colorScale('assigned_to_id', data, data.issues.slice(0, 1)); // nur Zoe ist zu sehen
  assert.equal(some.colorOf({ assigned_to_id: 7 }), all.colorOf({ assigned_to_id: 7 }));
  assert.equal(some.colorOf({ assigned_to_id: 3 }), all.colorOf({ assigned_to_id: 3 }));
});

test('Zuständige: Wer in der Karte neu zugewiesen wird, bekommt einen Eintrag', () => {
  const data = payload();
  data.users[12] = { name: 'Bert' };
  const scale = colorScale('assigned_to_id', data, [...data.issues, { id: null, assigned_to_id: 12 }]);
  assert.deepEqual(keys(scale), ['3', '12', '7', 'none']);
  assert.ok(distinct(scale.entries.map((entry) => entry.color)));
});

test('Zuständige: Fehlt der Name, steht die Nummer da', () => {
  const data = payload();
  const scale = colorScale('assigned_to_id', data, [{ assigned_to_id: 55 }]);
  assert.equal(scale.entries.find((entry) => entry.key === '55').label, '#55');
});

test('Version: wie Zuständige, mit „ohne“', () => {
  const scale = colorScale('fixed_version_id', payload());
  assert.deepEqual(keys(scale), ['4', '2', 'none']); // 0.9 vor 1.0
  assert.equal(scale.keyOf({ fixed_version_id: null }), 'none');
});

test('% erledigt: Zehnerschritte, abgerundet, 100 nur bei 100', () => {
  const scale = colorScale('done_ratio', payload());
  assert.deepEqual(keys(scale), ['0', '10', '20', '30', '40', '50', '60', '70', '80', '90', '100']);
  assert.equal(scale.entries[4].label, '40 %');
  assert.equal(scale.entries[4].value, 40);
  assert.ok(distinct(scale.entries.map((entry) => entry.color)));
  assert.equal(scale.keyOf({ done_ratio: 45 }), '40');
  assert.equal(scale.keyOf({ done_ratio: 95 }), '90');
  assert.equal(scale.keyOf({ done_ratio: 100 }), '100');
  assert.equal(scale.keyOf({ done_ratio: 9 }), '0');
  assert.equal(scale.keyOf({ done_ratio: null }), '0');
  assert.equal(scale.keyOf({ done_ratio: 250 }), '100');
  assert.equal(scale.keyOf({ done_ratio: -5 }), '0');
});

test('Mehr Werte als Farben: Die Palette beginnt von vorn', () => {
  const data = payload();
  data.trackers = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, { name: `T${i + 1}` }]));
  const scale = colorScale('tracker_id', data);
  assert.equal(scale.entries.length, 30);
  for (const entry of scale.entries) assert.match(entry.color, HEX);
});

test('Zählung je Eintrag: auch Einträge ohne Ticket stehen mit 0 da', () => {
  const data = payload();
  const scale = colorScale('status_id', data);
  const counts = countByEntry(scale, data.issues);
  assert.deepEqual([...counts], [['1', 2], ['2', 1], ['3', 0], ['5', 1]]);
});

test('Zählung: neue Tickets ohne Status zählen bei keinem Eintrag', () => {
  const data = payload();
  const scale = colorScale('status_id', data);
  assert.equal(countByEntry(scale, [{ status_id: null }]).get('1'), 0);
});

test('Zählung nach Zuständigen zählt „ohne“ mit', () => {
  const data = payload();
  const counts = countByEntry(colorScale('assigned_to_id', data), data.issues);
  assert.deepEqual([...counts], [['3', 1], ['7', 2], ['none', 1]]);
});

test('Tönung mischt die Farbe mit Weiß', () => {
  assert.equal(tint('#000000', 0.5), '#808080');
  assert.equal(tint('#3b82c4', 1), '#ffffff');
  assert.equal(tint('#3b82c4', 0), '#3b82c4');
  const light = tint('#3b82c4');
  assert.match(light, HEX);
  for (const channel of [1, 3, 5]) assert.ok(parseInt(light.slice(channel, channel + 2), 16) >= 0xd0, light);
});

// --- Befund der Prüfung Etappe 4: Farben springen nicht, wenn Namen nachgeladen werden ---

test('Nachgeladene Personen (noch an keinem Ticket) verschieben die Farben der Zuständigen nicht', () => {
  const data = payload();
  const issues = [{ assigned_to_id: 7 }, { assigned_to_id: 9 }];
  const before = colorScale('assigned_to_id', data, issues);
  const colors = [before.colorOf({ assigned_to_id: 7 }), before.colorOf({ assigned_to_id: 9 })];
  // die Auskunft je Ticket bringt wählbare Personen mit kleineren Nummern
  data.users = { 1: { name: 'Admin', extra: true }, 5: { name: 'Bea', extra: true }, 8: { name: 'Cem', extra: true }, ...data.users };
  const after = colorScale('assigned_to_id', data, issues);
  assert.deepEqual([after.colorOf({ assigned_to_id: 7 }), after.colorOf({ assigned_to_id: 9 })], colors);
});

test('Mit Farbgedächtnis behalten Zuständige ihre Farbe, auch wenn jemand Neues ein Ticket bekommt', () => {
  const data = payload();
  const memory = {};
  const first = colorScale('assigned_to_id', data, [{ assigned_to_id: 7 }, { assigned_to_id: 9 }], memory);
  const colors = [first.colorOf({ assigned_to_id: 3 }), first.colorOf({ assigned_to_id: 7 }), first.colorOf({ assigned_to_id: 9 })];
  data.users = { 5: { name: 'Bea', extra: true }, ...data.users };
  const second = colorScale('assigned_to_id', data, [{ assigned_to_id: 7 }, { assigned_to_id: 9 }, { assigned_to_id: 5 }], memory);
  assert.deepEqual([second.colorOf({ assigned_to_id: 3 }), second.colorOf({ assigned_to_id: 7 }), second.colorOf({ assigned_to_id: 9 })], colors);
  const fresh = second.colorOf({ assigned_to_id: 5 });
  assert.notEqual(fresh, NONE_COLOR);
  assert.equal(colors.includes(fresh), false);
  // dasselbe für Versionen, getrennt gemerkt
  const versions = colorScale('fixed_version_id', { ...data, versions: { 4: { name: 'v1' }, 6: { name: 'v2' } } }, [{ fixed_version_id: 6 }], memory);
  assert.notEqual(versions.colorOf({ fixed_version_id: 6 }), NONE_COLOR);
});
