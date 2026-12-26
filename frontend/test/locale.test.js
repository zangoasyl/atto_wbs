// Die Sprachdateien, wie die Karte sie bekommt – und der kleine Leser dafür (locale.js), auf den sich die Tests
// stützen, die den Wortlaut eines Hinweises prüfen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLocale, readLocale } from './locale.js';

const whole = (language) => parseLocale(readFileSync(new URL(`../../config/locales/${language}.yml`, import.meta.url), 'utf8'), `${language}.yml`)[language];
// Alle Schlüssel mit ihrem Weg: ['atto_wbs.js.export.failed', …]
const paths = (map, prefix = '') => Object.entries(map)
  .flatMap(([key, value]) => (typeof value === 'object' ? paths(value, `${prefix}${key}.`) : [`${prefix}${key}`]));

test('Der Leser versteht „Schlüssel: Text“ mit und ohne Anführungszeichen und Gruppen in Gruppen', () => {
  const text = ['de:', '  plain: Karte wird geladen …', '  quoted: "Rahmen: %{names}"', '  group:', '    inner: A4', '    deeper:', '      leaf: „so“', '  after: zurück auf der ersten Ebene'].join('\n');
  assert.deepEqual(parseLocale(text), {
    de: { plain: 'Karte wird geladen …', quoted: 'Rahmen: %{names}', group: { inner: 'A4', deeper: { leaf: '„so“' } }, after: 'zurück auf der ersten Ebene' },
  });
});

test('Der Leser weist ab, was YAML nicht als Text läse, was er nicht kennt und was doppelt steht – mit der Zeile', () => {
  // Ohne Anführungszeichen liest YAML das als Wahrheitswert, Zahl oder nichts: Die Karte bekäme keinen Text.
  for (const value of ['Yes', 'No', 'yes', 'true', 'Off', 'null', '~', '12', '1.5', '']) {
    assert.throws(() => parseLocale(`de:\n  key: ${value}`, 'probe.yml'), /probe\.yml, Zeile 2/, `„${value}“ ging durch`);
  }
  assert.deepEqual(parseLocale('de:\n  key: "Yes"').de.key, 'Yes'); // in Anführungszeichen ist es Text
  for (const line of ['  key: \'einfach\'', '  key: |', '  key: "mit \\" Rückstrich"', '  key: Text: mit Doppelpunkt', '  key: Text # Kommentar', '  - Liste', '  key ohne Doppelpunkt']) {
    assert.throws(() => parseLocale(`de:\n${line}`, 'probe.yml'), /probe\.yml, Zeile 2/, `„${line}“ ging durch`);
  }
  assert.throws(() => parseLocale('de:\n  key: eins\n  other: zwei\n  key: drei', 'probe.yml'), /Zeile 4: Schlüssel „key“ steht doppelt/);
  // Derselbe Name in zwei Gruppen ist nicht doppelt.
  assert.deepEqual(parseLocale('de:\n  a:\n    key: eins\n  b:\n    key: zwei').de, { a: { key: 'eins' }, b: { key: 'zwei' } });
});

// Gegen Rubys YAML-Leser (Psych) nachgestellt: Was der ohne Anführungszeichen nicht als Text liest, darf auch
// dieser Leser nicht als Text durchlassen – sonst prüften die Tests einen Satz, den die Karte nie bekommt.
test('Der Leser weist auch ab, was Ruby als Uhrzeit, Datum, Zahl in anderer Schreibweise oder Symbol läse', () => {
  const notText = [
    '14:03', '1:30', '12:30:45', '190:20:30', '-1:30', '1:30.5', // Ruby: eine Zahl zur Basis 60 (14:03 → 50580)
    '2026-12-22', '2026-1-2', '2026-12-22 14:03:27', '2026-12-22T14:03:27Z', '2026-12-22 14:03:27.5 +01:00', // Date, Time
    ':Text', ':text_mit_unterstrich', // Symbol
    '0b101', '-0b1', '-0x1F', '+0x1f', '-017', '0x,4a', '0x79,', '0b,', // Zahl zur Basis 2, 16, 8 – auch mit Trennzeichen
  ];
  for (const value of notText) {
    assert.throws(() => parseLocale(`de:\n  key: ${value}`, 'probe.yml'), /probe\.yml, Zeile 2/, `„${value}“ ging durch`);
    assert.deepEqual(parseLocale(`de:\n  key: "${value}"`).de.key, value, `„${value}“ in Anführungszeichen`);
  }
  // Was nur so ähnlich aussieht, bleibt Text.
  for (const value of ['14:03 Uhr', 'um 14:03', '22.12.2026', '2026-12', 'Stand 2026-12-22', '1:2:3:x', 'A:B', '0b102', 'b101', '1-2', '12 Tickets']) {
    assert.deepEqual(parseLocale(`de:\n  key: ${value}`).de.key, value, `„${value}“`);
  }
});

test('Der Leser weist Schlüssel ab, die Ruby nicht als Text läse: yes, no, on, off, true, null, Zahlen', () => {
  for (const key of ['yes', 'no', 'on', 'off', 'true', 'false', 'null', 'Yes', 'NO', '1', '12', '1_0', '0x1', '017']) {
    assert.throws(() => parseLocale(`de:\n  ${key}: Text`, 'probe.yml'), /probe\.yml, Zeile 2: Schlüssel „/, `Schlüssel „${key}“ ging durch`);
    assert.throws(() => parseLocale(`de:\n  ${key}:\n    inner: Text`, 'probe.yml'), /probe\.yml, Zeile 2: Schlüssel „/, `Gruppe „${key}“ ging durch`);
  }
  // Schlüssel, wie sie in den Sprachdateien stehen – auch solche, die mit einem solchen Wort nur beginnen.
  const fine = ['key', 'value_yes', 'no_parent', 'on_top', 'null_value', 'scale_1', 'a4', 'x1', '_1'];
  for (const key of fine) assert.deepEqual(parseLocale(`de:\n  ${key}: Text`).de, { [key]: 'Text' }, key);
});

test('Ein Schlüssel ohne Wert ist keine leere Gruppe: Ruby läse nichts (nil), der Leser bricht mit der Zeile ab', () => {
  const none = /Zeile 2: Schlüssel „key“ hat keinen Wert/;
  assert.throws(() => parseLocale('de:\n  key:\n  other: Text', 'probe.yml'), none); // gleich tief geht es weiter
  assert.throws(() => parseLocale('de:\n  key:\nen:\n  other: Text', 'probe.yml'), none); // weiter außen
  assert.throws(() => parseLocale('de:\n  key:', 'probe.yml'), none); // am Ende der Datei
  assert.throws(() => parseLocale('de:\n  key:\n\n  # nur ein Kommentar\n', 'probe.yml'), none);
  assert.throws(() => parseLocale('de:\n  group:\n    key:\n  other: Text', 'probe.yml'), /Zeile 3: Schlüssel „key“ hat keinen Wert/);
  assert.throws(() => parseLocale('de:', 'probe.yml'), /Zeile 1: Schlüssel „de“ hat keinen Wert/);
  // Eine Gruppe mit Inhalt bleibt eine Gruppe – auch mit Leerzeile und Kommentar davor.
  assert.deepEqual(parseLocale('de:\n  group:\n\n    # Kommentar\n    key: Text').de, { group: { key: 'Text' } });
});

test('Leerzeichen um den Wert liest der Leser wie Ruby: mehrere nach dem Doppelpunkt, keine am Ende – ein geschütztes bleibt', () => {
  assert.deepEqual(parseLocale('de:\n  key:  "Text"').de.key, 'Text'); // nicht „"Text"“ samt Anführungszeichen
  assert.deepEqual(parseLocale('de:\n  key:    Text').de.key, 'Text');
  assert.deepEqual(parseLocale('de:\n  key: Text  ').de.key, 'Text');
  assert.deepEqual(parseLocale('de:\n  key: Text\t').de.key, 'Text');
  assert.deepEqual(parseLocale('de:\n  key: Text\u00a0').de.key, 'Text\u00a0'); // geschütztes Leerzeichen: gehört zum Text
  assert.deepEqual(parseLocale('de:\n  key: 12\u00a0Tickets').de.key, '12\u00a0Tickets');
  // Zeilenenden wie unter Windows ändern nichts.
  assert.deepEqual(parseLocale('de:\r\n  key: Text\r\n  other: "Zwei"\r\n').de, { key: 'Text', other: 'Zwei' });
  // Zwei Stücke in Anführungszeichen sind kein Text (Ruby bricht ab), ebenso ein Kommentar oder Doppelpunkt hinter einem Tabulator.
  for (const line of ['  key: "a" "b"', '  key: "a"b"', '  key: Text\t# Kommentar', '  key: Text:\tmehr', '  key:   ', '  key: ']) {
    assert.throws(() => parseLocale(`de:\n${line}`, 'probe.yml'), /probe\.yml, Zeile 2/, `„${line}“ ging durch`);
  }
});

test('Beide Sprachdateien: Jeder Eintrag kommt als Text bei der Karte an, kein Schlüssel steht doppelt', () => {
  for (const language of ['de', 'en']) {
    const texts = whole(language); // bricht mit Datei und Zeile ab, wenn ein Eintrag kein Text wäre
    assert.ok(paths(texts).length > 500, `${language}.yml: nur ${paths(texts).length} Einträge gelesen`);
    assert.equal(typeof readLocale(language).export.failed, 'string');
  }
});

test('Beide Sprachdateien haben dieselben Schlüssel', () => {
  const [german, english] = [paths(whole('de')), paths(whole('en'))];
  assert.deepEqual(german.filter((key) => !english.includes(key)), [], 'fehlt in en.yml');
  assert.deepEqual(english.filter((key) => !german.includes(key)), [], 'fehlt in de.yml');
});
