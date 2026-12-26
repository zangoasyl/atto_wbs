// Kleine Helfer zum Erzeugen von SVG-Elementen.

const SVG_NS = 'http://www.w3.org/2000/svg';

// svgEl('rect', { width: 10 }, [kinder]) – Text immer über textContent,
// nie als Markup.
export function svgEl(name, attrs = {}, children = []) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    if (key === 'text') element.textContent = value;
    else element.setAttribute(key, value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}
