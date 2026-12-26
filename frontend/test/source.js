// Quelltext lesen, ohne ihn auszuführen – für wiring.test.js, das prüft, wie die Module verdrahtet sind.
// Kein Parser: Die Funktionen kennen, was dieser Quelltext braucht, und sind dort einzeln geprüft. Wo sie
// vereinfachen, steht es dabei.

// Der Quelltext ohne Kommentare; der Inhalt von Zeichenketten, Textvorlagen und Mustern ist durch Leerzeichen
// ersetzt. Ausdrücke in ${…} bleiben stehen (aus „${“ wird „ {“). Jedes Zeichen bleibt an seiner Stelle.
export function codeOf(text) {
  const blank = (part) => part.replace(/[^\n]/g, ' ');
  const open = []; // je offenem ${ einer Textvorlage: wie tief die geschweiften Klammern davor waren
  let out = '';
  let depth = 0;
  let last = ''; // das letzte Zeichen, das kein Leerraum ist: Es entscheidet, ob „/“ teilt oder ein Muster beginnt
  for (let at = 0; at < text.length;) {
    const char = text[at];
    const two = text.slice(at, at + 2);
    if (two === '//' || two === '/*') {
      const found = two === '//' ? text.indexOf('\n', at) : text.indexOf('*/', at + 2);
      const end = found < 0 ? text.length : found + (two === '//' ? 0 : 2);
      out += blank(text.slice(at, end));
      at = end;
    } else if (char === "'" || char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== char) end += text[end] === '\\' ? 2 : 1;
      out += char + blank(text.slice(at + 1, end)) + char;
      at = end + 1;
      last = char;
    } else if (char === '`' || (char === '}' && open.at(-1) === depth)) {
      // Beginn einer Textvorlage – oder das Ende eines ${…} darin: weiter bis zum nächsten ${ oder zum Schluss
      if (char === '}') open.pop();
      let end = at + 1;
      while (end < text.length && text[end] !== '`' && text.slice(end, end + 2) !== '${') end += text[end] === '\\' ? 2 : 1;
      const goesOn = text[end] !== '`';
      if (goesOn) open.push(depth);
      out += char + blank(text.slice(at + 1, end)) + (goesOn ? ' {' : '`');
      at = end + (goesOn ? 2 : 1);
      last = goesOn ? '{' : '`';
    } else if (char === '/' && (last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last) || /\b(?:return|typeof|case|in|of|void|delete)\s*$/.test(out))) {
      let end = at + 1;
      let inClass = false;
      for (; end < text.length && text[end] !== '\n' && (text[end] !== '/' || inClass); end += 1) {
        if (text[end] === '\\') end += 1;
        else if (text[end] === '[') inClass = true;
        else if (text[end] === ']') inClass = false;
      }
      const flags = text.slice(end + 1).match(/^[a-z]*/)[0];
      out += `/${blank(text.slice(at + 1, end))}/${blank(flags)}`;
      at = end + 1 + flags.length;
      last = '/';
    } else {
      if (char === '{') depth += 1;
      if (char === '}') depth -= 1;
      out += char;
      at += 1;
      if (!/\s/.test(char)) last = char;
    }
  }
  return out;
}

// Die Stelle der Klammer, die die Klammer an der Stelle „at“ schließt.
function closing(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i += 1) {
    if ('([{'.includes(code[i])) depth += 1;
    else if (')]}'.includes(code[i])) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return code.length;
}

// Rückwärts von „at“: die Stelle der Klammer, die das umschließt, was dort steht (−1: keine) – und, wenn
// gewünscht, schon das Komma davor auf derselben Ebene.
function enclosing(code, at, { orComma = false } = {}) {
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (')]}'.includes(code[i])) depth += 1;
    else if ('([{'.includes(code[i])) {
      if (depth === 0) return i;
      depth -= 1;
    } else if (orComma && code[i] === ',' && depth === 0) return i;
  }
  return -1;
}

// Ein Name, wie er für sich steht: nicht hinter einem Punkt (wohl aber hinter „...“), nicht als Teil eines längeren.
const alone = (name) => `(?<![\\w$])(?<!(?<!\\.\\.)\\.)${name.replace(/\$/g, '\\$')}(?![\\w$])`;

// Die Namen X, die als state.X vorkommen.
export const stateNames = (code) => [...new Set([...code.matchAll(new RegExp(`${alone('state')}\\.(\\w+)`, 'g'))].map((match) => match[1]))];

// Steht, was an der Stelle „at“ beginnt, als Ziel in einem Muster, dem zugewiesen wird? [a, { b: HIER }] = …
function assignedByPattern(code, at) {
  for (let from = at; ;) {
    const before = enclosing(code, from, { orComma: true }); // Anfang dieser Stelle des Musters
    const bracket = code[before] === ',' ? enclosing(code, before) : before;
    if (bracket < 0 || code[bracket] === '(') return false;
    // Vor dem Ziel steht an seiner Stelle nichts, „...“ oder „schlüssel:“ – sonst ist es ein Vorgabewert, also gelesen.
    if (!/^\s*(?:\.\.\.\s*|[\w$]+\s*:\s*)?$/.test(code.slice(before + 1, from))) return false;
    const next = code.slice(closing(code, bracket) + 1).match(/^\s*(=(?![=>])|,|\]|\}|of\b|in\b)/)?.[1];
    if (next === '=') return true;
    if (next === 'of' || next === 'in') return /\bfor\s*\(\s*$/.test(code.slice(0, bracket));
    if (next === undefined) return false;
    from = bracket; // das Muster steht selbst in einem größeren
  }
}

// Die Namen X, denen als state.X etwas zugewiesen wird – in jeder Form: =, += … ??=, ++ und --, delete,
// durch Zerlegen ([state.a, { b: state.b }] = …) und als Laufvariable (for (state.a of …)).
// Nicht erkannt: Schreiben über einen zweiten Namen für state – deshalb prüft wiring.test.js, dass es keinen gibt.
export function writtenIn(code) {
  const state = alone('state');
  const written = new Set();
  const add = (pattern) => {
    for (const match of code.matchAll(new RegExp(pattern, 'g'))) written.add(match[1]);
  };
  add(`${state}\\.(\\w+)\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])`);
  add(`${state}\\.(\\w+)[^\\S\\n]*(?:\\+\\+|--)`);
  add(`(?:\\+\\+|--)[^\\S\\n]*${state}\\.(\\w+)`);
  add(`\\bdelete\\s+${state}\\.(\\w+)`);
  add(`\\bfor\\s*\\(\\s*${state}\\.(\\w+)\\s+(?:of|in)\\b`);
  for (const match of code.matchAll(new RegExp(`${state}\\.(\\w+)`, 'g'))) {
    if (assignedByPattern(code, match.index)) written.add(match[1]);
  }
  return [...written];
}

// Kommt der Name für sich vor – nicht als Eigenschaft (a.name) und nicht als Schlüssel ({ name: … })?
// Als Schlüssel gilt ein Name vor einem Doppelpunkt, wenn davor „{“ oder „,“ steht.
export function standsAlone(code, name) {
  for (const match of code.matchAll(new RegExp(alone(name), 'g'))) {
    let before = match.index - 1;
    while (before >= 0 && /\s/.test(code[before])) before -= 1;
    const isKey = /^\s*:/.test(code.slice(match.index + name.length)) && (before < 0 || '{,'.includes(code[before]));
    if (!isKey) return true;
  }
  return false;
}

// Alle Namen, die eine Datei irgendwo erklärt: Eingeführtes, Variablen, Funktionen, Parameter, Zerlegtes.
// Vereinfacht: ohne Gültigkeitsbereiche. Ein Name, der in einer Funktion erklärt ist, gilt für die ganze Datei.
export function declaredIn(code) {
  const declared = new Set();
  // Die Namen in einer Liste oder einem Muster – ohne Schlüssel ({ schlüssel: name }).
  const add = (part) => {
    for (const match of part.matchAll(/(?<![\w$])(?<!(?<!\.\.)\.)[A-Za-z_$][\w$]*(?![\w$])(?!\s*:)/g)) declared.add(match[0]);
  };
  for (const match of code.matchAll(/\bimport\s+([^;]*?)\s+from\b/g)) add(match[1].replace(/[\w$]+\s+as\s+/g, ''));
  for (const match of code.matchAll(/\b(?:const|let|var)\s*(?=[[{]|\s[A-Za-z_$])/g)) {
    const at = match.index + match[0].length;
    if ('[{'.includes(code[at])) add(code.slice(at, closing(code, at) + 1));
    else declared.add(code.slice(at).match(/[A-Za-z_$][\w$]*/)[0]);
  }
  for (const match of code.matchAll(/\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(/g)) {
    if (match[1]) declared.add(match[1]);
    const at = match.index + match[0].length - 1;
    add(code.slice(at, closing(code, at) + 1));
  }
  for (const match of code.matchAll(/=>/g)) {
    let at = match.index - 1;
    while (at >= 0 && /\s/.test(code[at])) at -= 1;
    if (code[at] === ')') add(code.slice(enclosing(code, at), at + 1));
    else add(code.slice(0, at + 1).match(/[A-Za-z_$][\w$]*$/)?.[0] ?? '');
  }
  for (const match of code.matchAll(/\bcatch\s*\(([^)]*)\)/g)) add(match[1]);
  return declared;
}

// Die Namen, die eine Datei herausgibt: export function a, export const b, export { c, d as e }.
export function exportedBy(code) {
  const names = [...code.matchAll(/\bexport\s+(?:async\s+)?(?:function\s*\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1]);
  for (const match of code.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(',')) if (part.trim()) names.push(part.trim().split(/\s+as\s+/).at(-1));
  }
  return names;
}
