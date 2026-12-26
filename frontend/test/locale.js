// Die Texte der Oberfläche, wie sie eine Person liest: das Wörterbuch aus config/locales/<Sprache>.yml, das der
// Server der Karte mitgibt (der Zweig atto_wbs.js). Für Tests, die prüfen, welcher Satz dasteht.
// Kein YAML-Parser: Die Sprachdateien bestehen nur aus Zeilen „Schlüssel:“ und „Schlüssel: Text“ – der Text
// ohne oder in doppelten Anführungszeichen, ohne Rückstrich. Jede andere Zeile bricht mit einer Meldung ab,
// statt still etwas Falsches zu liefern – auch ein Text ohne Anführungszeichen, den YAML nicht als Text
// läse (Yes, No, true, 12, 14:03, 2026-12-22 …): Der Server gäbe der Karte dafür einen Wahrheitswert, eine
// Zahl oder ein Datum, und im Hinweis stünde der Schlüssel.
// Maß ist Rubys Leser (Psych, YAML 1.1): Wo dieser hier Text liefert, liefert Ruby denselben. Umgekehrt gilt es
// nicht – einiges, was Ruby als Text läse, weist er ab (y, n, 1e3, einfache Anführungszeichen, Kommentar am
// Zeilenende); das kostet höchstens ein Paar Anführungszeichen in der Sprachdatei.
import { readFileSync } from 'node:fs';

// Was YAML 1.1 (Ruby) ohne Anführungszeichen nicht als Text liest – als Wert wie als Schlüssel.
const NOT_TEXT = new RegExp(`^(?:${[
  'y|n|yes|no|true|false|on|off|null|~', // Wahrheitswert oder nichts
  '[-+]?(?:\\d[\\d_,]*)?\\.?\\d*(?:e[-+]?\\d+)?', // Zahl – auch die leere Stelle
  '[-+]?\\.(?:inf|nan)',
  '[-+]?0x[\\da-f_,]+|[-+]?0b[01_,]+|[-+]?0o?[0-7_,]+', // Zahl zur Basis 16, 2, 8 – auch mit Trennzeichen
  '[-+]?\\d[\\d_]*(?::[0-5]?\\d)+(?:\\.[\\d_]*)?', // Zahl zur Basis 60: 14:03 → 50580
  '\\d{4}-\\d{1,2}-\\d{1,2}', // Datum
  '-?\\d{4}-\\d{1,2}-\\d{1,2}(?:t|\\s+)\\d{1,2}:\\d\\d:\\d\\d(?:\\.\\d*)?(?:\\s*(?:z|[-+]\\d{1,2}(?::?\\d\\d)?))?', // Zeitstempel
  ':.*', // Symbol (:Text) – oder gar kein gültiges YAML (: Text)
].join('|')})$`, 'i');
// Ohne Anführungszeichen endet der Text an „: “ und an „ #“ (auch mit Tabulator), und „Text:“ wäre ein Schlüssel.
const plainIsText = (text) => !NOT_TEXT.test(text) && !/:[ \t]|[ \t]#|:$/.test(text);

export function parseLocale(text, name = 'Sprachdatei') {
  const root = {};
  const open = [{ indent: -1, map: root }]; // die offenen Gruppen, von außen nach innen
  const groups = []; // jede begonnene Gruppe mit ihrer Zeile: Bleibt sie leer, war es ein Schlüssel ohne Wert
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    const where = `${name}, Zeile ${index + 1}`;
    const match = /^( *)([A-Za-z0-9_]+):(?: +(.*))?$/.exec(line);
    if (!match) throw new Error(`${where}: nicht „Schlüssel: Text“ – ${line}`);
    const [, spaces, key, rest] = match;
    if (NOT_TEXT.test(key)) throw new Error(`${where}: Schlüssel „${key}“ läse YAML nicht als Text – ${line}`);
    while (open.at(-1).indent >= spaces.length) open.pop();
    const { map } = open.at(-1);
    if (key in map) throw new Error(`${where}: Schlüssel „${key}“ steht doppelt`);
    if (rest === undefined) {
      map[key] = {};
      open.push({ indent: spaces.length, map: map[key] });
      groups.push({ key, map: map[key], where });
      return;
    }
    // Leerzeichen und Tabulatoren am Ende gehören nicht zum Text, ein geschütztes Leerzeichen schon.
    const value = rest.replace(/[ \t]+$/, '');
    const quoted = /^"([^"]*)"$/.exec(value);
    if (/\\/.test(value) || (!quoted && (/^['"|>&*!%@`[{#,\]}?\t-]/.test(value) || !plainIsText(value)))) {
      throw new Error(`${where}: Schreibweise, die dieser Leser nicht kennt – ${line}`);
    }
    map[key] = quoted ? quoted[1] : value;
  });
  // „Schlüssel:“ ohne etwas darunter ist für YAML kein leerer Zweig, sondern nichts (nil).
  const empty = groups.find((group) => !Object.keys(group.map).length);
  if (empty) throw new Error(`${empty.where}: Schlüssel „${empty.key}“ hat keinen Wert`);
  return root;
}

// language: 'de' | 'en' → das Wörterbuch für initI18n
export function readLocale(language) {
  const text = readFileSync(new URL(`../../config/locales/${language}.yml`, import.meta.url), 'utf8');
  return parseLocale(text, `${language}.yml`)[language].atto_wbs.js;
}
