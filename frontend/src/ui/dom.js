// Kleiner Helfer zum Erzeugen von HTML-Elementen. Text wird immer als
// Textknoten gesetzt, nie als Markup.
export function el(name, attrs = {}, children = []) {
  const element = document.createElement(name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'text') element.textContent = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child) element.append(child);
  return element;
}

// Setzt den Text eines Elements, das nur Text enthält, ohne seinen Textknoten zu ersetzen.
// WebKit (Safari) verwirft einen Klick, wenn unter dem Zeiger beim Loslassen ein anderer Knoten liegt
// als beim Drücken: Was beim Auffrischen neu beschriftet wird und klickbar ist, geht deshalb hier durch.
export function setText(element, text) {
  const node = element.firstChild;
  if (node && node.nodeType === 3 && !node.nextSibling) {
    if (node.nodeValue !== text) node.nodeValue = text;
  } else {
    element.textContent = text;
  }
}
