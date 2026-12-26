// Schriften fürs Rastern. Ein SVG, das als Bild gezeichnet wird, kennt die
// Web-Schriften der Seite nicht: Ohne sie nähme das PNG auf jedem Rechner,
// der die Schrift nicht selbst hat, eine Ersatzschrift – mit Breiten, die nicht
// zur gemessenen Karte passen. Deshalb kommen die benutzten Schnitte als
// eingebettete Dateien ins Abbild.

const SVG_NS = 'http://www.w3.org/2000/svg';
const bare = (family) => String(family ?? '').trim().replace(/^["']|["']$/g, '').trim();
const sameName = (a, b) => bare(a).toLowerCase() === bare(b).toLowerCase();
const upright = (style) => !/italic|oblique/i.test(String(style ?? ''));

function weightOf(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === 'bold') return 700;
  const number = parseFloat(text);
  return Number.isFinite(number) ? number : 400;
}

// Die Adresse der Schriftdatei aus dem src einer @font-face-Regel, am liebsten
// woff2. base: Adresse des Stylesheets. → { url, format } | null
export function parseSrc(src, base) {
  const found = [];
  const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)(?:\s*format\(\s*["']?([\w-]+)["']?\s*\))?/gi;
  for (const match of String(src ?? '').matchAll(pattern)) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (!raw) continue;
    try {
      found.push({ url: raw.startsWith('data:') ? raw : new URL(raw, base).href, format: match[4]?.toLowerCase() ?? null });
    } catch {
      // keine brauchbare Adresse
    }
  }
  return found.find((item) => item.format === 'woff2') ?? found[0] ?? null;
}

// Die @font-face-Regeln der Seite. → [{ family, weight, style, url, format }]
export function pageFaces(doc = document) {
  const faces = [];
  const visit = (rules, base) => {
    for (const rule of rules) {
      if (rule.type === 5 || rule.constructor?.name === 'CSSFontFaceRule') {
        const source = parseSrc(rule.style.getPropertyValue('src'), base);
        const family = bare(rule.style.getPropertyValue('font-family'));
        if (source && family) {
          faces.push({
            family, weight: rule.style.getPropertyValue('font-weight') || '400', style: rule.style.getPropertyValue('font-style') || 'normal', ...source,
          });
        }
      } else if (rule.styleSheet) { // @import
        try {
          visit(rule.styleSheet.cssRules, rule.styleSheet.href ?? base);
        } catch {
          // Stylesheet fremder Herkunft
        }
      } else if (rule.type !== 1 && rule.cssRules) { // @media, @supports, @layer
        visit(rule.cssRules, base);
      }
    }
  };
  for (const sheet of doc.styleSheets) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // Stylesheet fremder Herkunft
    }
    visit(rules, sheet.href ?? doc.baseURI);
  }
  return faces;
}

// Welche Schrift jede Textzeile des Abbilds nennt. → [{ families, weight, style }]
export function usedFonts(svg) {
  const inherited = (element, name, fallback) => {
    for (let at = element; at?.getAttribute; at = at.parentNode) {
      const value = at.getAttribute(name);
      if (value) return value;
    }
    return fallback;
  };
  const seen = new Map();
  for (const text of svg.querySelectorAll('text')) {
    if (!text.textContent.trim()) continue;
    const use = { families: inherited(text, 'font-family', ''), weight: inherited(text, 'font-weight', '400'), style: inherited(text, 'font-style', 'normal') };
    seen.set(`${use.families}|${use.weight}|${use.style}`, use);
  }
  return [...seen.values()];
}

// Die Schnitte, die das Abbild braucht: je Textart die erste Familie der Liste,
// die die Seite als Web-Schrift liefert, im passenden Schnitt. Schriften des
// Systems brauchen nichts.
export function neededFaces(faces, used) {
  const picked = [];
  for (const use of used) {
    const family = String(use.families ?? '').split(',').find((name) => faces.some((face) => sameName(face.family, name)));
    if (!family) continue;
    const candidates = faces.filter((face) => sameName(face.family, family));
    const sameStyle = candidates.filter((face) => upright(face.style) === upright(use.style));
    const wanted = weightOf(use.weight);
    const distance = (face) => {
      const [low, high = low] = String(face.weight).trim().split(/\s+/).map(weightOf);
      return wanted < low ? low - wanted : wanted > high ? wanted - high : 0;
    };
    let best = null;
    for (const face of sameStyle.length ? sameStyle : candidates) {
      if (!best || distance(face) < distance(best)) best = face;
    }
    if (best && !picked.includes(best)) picked.push(best);
  }
  return picked;
}

// faces: [{ family, weight, style, format, data: 'data:…' }] → Text für ein <style>
export function fontFaceCss(faces) {
  return faces.map((face) => `@font-face{font-family:"${String(face.family).replace(/["\\]/g, '\\$&')}";`
    + `src:url("${face.data}")${face.format ? ` format("${face.format}")` : ''};font-weight:${face.weight};font-style:${face.style};}`).join('');
}

const loaded = new Map(); // Adresse → Promise<data:-Adresse | null>

// So lange (ms) darf eine Schriftdatei auf sich warten lassen. Danach geht der Export ohne sie weiter – mit
// der Schrift des Rechners –, statt mit jedem weiteren an demselben Abruf zu hängen.
const PATIENCE = 8000;

function asDataUrl(url, fetchImpl, patience) {
  if (url.startsWith('data:')) return Promise.resolve(url);
  if (!loaded.has(url)) {
    const abort = new AbortController();
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        abort.abort(); // der liegen gebliebene Abruf soll nicht weiterlaufen
        reject(new Error('timeout'));
      }, patience);
    });
    const fetched = fetchImpl(url, { credentials: 'same-origin', signal: abort.signal })
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
      .then((blob) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      }));
    loaded.set(url, Promise.race([fetched, late])
      .catch(() => {
        loaded.delete(url); // beim nächsten Mal ein neuer Versuch
        return null;
      })
      .finally(() => clearTimeout(timer)));
  }
  return loaded.get(url);
}

// Schreibt die Web-Schriften, die das Abbild benutzt, mit eingebetteter Datei
// hinein. Was sich nicht laden lässt (fremde Herkunft, keine Antwort binnen
// patience ms), bleibt weg: Dann gilt wie zuvor die Schrift des Rechners.
// → Zahl der eingebetteten Schnitte
export async function embedFonts(svg, doc = document, fetchImpl = globalThis.fetch, { patience = PATIENCE } = {}) {
  const faces = neededFaces(pageFaces(doc), usedFonts(svg));
  const ready = (await Promise.all(faces.map(async (face) => ({ ...face, data: await asDataUrl(face.url, fetchImpl, patience) })))).filter((face) => face.data);
  if (!ready.length) return 0;
  const style = doc.createElementNS(SVG_NS, 'style');
  style.textContent = fontFaceCss(ready);
  svg.insertBefore(style, svg.firstChild);
  return ready.length;
}
