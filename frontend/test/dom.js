// Eine kleine Attrappe von Dokument und Fenster – gerade so viel, dass main.js die Karte in Node wirklich
// aufbauen kann (creating.js, creating.test.js). Kein Browser: Es gibt keine Anordnung (jede Fläche misst, was
// „size“ sagt), keine Stile und keine Ereignisse von selbst. Fehlt etwas, sagt es der Fehler im Test
// („… is not a function“) – dann kommt es hier dazu.

class Style {
  setProperty(name, value) { this[name] = value; }
  removeProperty(name) { delete this[name]; }
}

class Classes {
  constructor() { this.set = new Set(); }
  add(...names) { for (const name of names) this.set.add(name); }
  remove(...names) { for (const name of names) this.set.delete(name); }
  contains(name) { return this.set.has(name); }
  toggle(name, on = !this.set.has(name)) {
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
}

class Listening {
  constructor() { this.listeners = []; }
  addEventListener(type, run) { this.listeners.push([type, run]); }
  removeEventListener(type, run) { this.listeners = this.listeners.filter(([t, r]) => t !== type || r !== run); }
}

const camel = (name) => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

// Trifft ein einfacher Selektor (name, .klasse, [attribut], [attribut="wert"], auch verbunden) dieses Element?
// Nachfahren und Kinder („a b“, „a > b“) prüft er nur am letzten Teil: Für den Aufbau der Karte genügt das.
function matches(node, selector) {
  return selector.split(',').some((part) => {
    const last = part.trim().split(/[\s>]+/).at(-1);
    return [...last.matchAll(/([.#]?[\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:[\w-]+(?:\([^)]*\))?/g)].every(([, plain, attribute, value]) => {
      if (attribute) return node.hasAttribute(attribute) && (value === undefined || node.getAttribute(attribute) === value);
      if (!plain) return true;
      if (plain[0] === '.') return node.classList.contains(plain.slice(1));
      return plain[0] === '#' ? node.id === plain.slice(1) : node.localName === plain;
    });
  });
}

class Element extends Listening {
  constructor(name, page) {
    super();
    Object.assign(this, { localName: name, nodeType: 1, ownerDocument: page.document, page, parentNode: null, childNodes: [], attributes: new Map() });
    Object.assign(this, { style: new Style(), dataset: {}, classList: new Classes(), value: '', text: '' });
    Object.assign(this, { hidden: false, disabled: false, checked: false, tabIndex: -1, scrollTop: 0, scrollLeft: 0 });
  }
  get parentElement() { return this.parentNode; }
  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get isConnected() { return this === this.page.document.documentElement || Boolean(this.parentNode?.isConnected); }
  get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(...(value === '' ? [] : [String(value)])); }
  get id() { return this.getAttribute('id') ?? ''; }
  get className() { return [...this.classList.set].join(' '); }
  set className(value) { this.setAttribute('class', value); }
  get options() { return this.children.filter((node) => node.localName === 'option'); }
  get clientWidth() { return this.page.size.width; }
  get clientHeight() { return this.page.size.height; }
  get offsetWidth() { return this.page.size.width; }
  get offsetHeight() { return this.page.size.height; }
  get offsetLeft() { return 0; }
  get offsetTop() { return 0; }
  getBoundingClientRect() {
    const { width, height } = this.page.size;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height };
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'class') this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean));
    if (name.startsWith('data-')) this.dataset[camel(name.slice(5))] = String(value);
    if (['hidden', 'disabled', 'checked'].includes(name)) this[name] = true;
    if (name === 'value') this.value = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (['hidden', 'disabled', 'checked'].includes(name)) this[name] = false;
  }
  toggleAttribute(name, on = !this.hasAttribute(name)) {
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
  }
  insertBefore(node, before) {
    const child = typeof node === 'object' ? node : this.page.document.createTextNode(String(node));
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    return child;
  }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  appendChild(node) { return this.insertBefore(node, null); }
  prepend(...nodes) { for (const node of nodes.reverse()) this.insertBefore(node, this.firstChild); }
  removeChild(node) { this.childNodes = this.childNodes.filter((other) => other !== node); node.parentNode = null; return node; }
  replaceChildren(...nodes) {
    for (const node of [...this.childNodes]) this.removeChild(node);
    this.append(...nodes);
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) { return node === this || this.childNodes.some((child) => child === node || (child.nodeType === 1 && child.contains(node))); }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [...(matches(child, selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return matches(this, selector) ? this : this.parentNode?.closest(selector) ?? null; }
  focus() { this.page.document.activeElement = this; }
  blur() {}
  getContext() { return new Proxy({}, { get: (target, name) => target[name] ?? (name === 'measureText' ? (text) => ({ width: text.length * 8 }) : () => {}) }); }
}

// Die Seite: { window, document, Klassen, … } – was der Browser-Teil als Namen der Umgebung benutzt (eslint.config.js, BROWSER).
//   size      so groß ist jede Fläche; innerWidth/innerHeight gleichen ihr
//   storage   der Inhalt des Speichers im Browser: { schlüssel: text }
//   hash      der Teil der Adresse hinter „#“, samt „#“
//   change    ({ window, document, area: das Element der Karte }) ändert die Seite, bevor etwas läuft
//   answers   (Adresse) → die Antwort des Servers als Wert; ohne Angabe bleibt jede Anfrage offen (siehe creating.js)
export function createPage({ size = { width: 1200, height: 800 }, storage = {}, hash = '', lang = 'de', container = {}, change = () => {} } = {}) {
  const page = { size };
  const stored = new Map(Object.entries(storage));
  const document = new Listening();
  page.document = document;
  const make = (name) => new Element(name, page);
  Object.assign(document, {
    readyState: 'complete', activeElement: null, fullscreenElement: null, fonts: { ready: Promise.resolve() },
    createElement: make, createElementNS: (space, name) => make(name),
    createTextNode: (text) => ({ nodeType: 3, nodeValue: text, parentNode: null, get textContent() { return this.nodeValue; } }),
    getElementById: (id) => document.documentElement.querySelector(`#${id}`),
    querySelector: (selector) => document.documentElement.querySelector(selector),
    querySelectorAll: (selector) => document.documentElement.querySelectorAll(selector),
    elementFromPoint: () => null,
  });
  document.documentElement = make('html');
  document.documentElement.lang = lang;
  document.body = make('body');
  document.documentElement.append(document.body);
  const area = make('div');
  area.setAttribute('id', 'atto-wbs');
  Object.assign(area.dataset, container);
  document.body.append(area);

  const window = new Listening();
  Object.assign(window, {
    document, innerWidth: size.width, innerHeight: size.height, scrollX: 0, scrollY: 0, devicePixelRatio: 1,
    location: { hash, pathname: '/projects/x/atto_wbs', search: '' },
    history: { state: null, pushState() {}, replaceState() {} },
    localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, String(value)), removeItem: (key) => stored.delete(key) },
  });
  change({ window, document, area });
  class ResizeObserver { observe() {} disconnect() {} }
  return {
    window, document, fetch: () => new Promise(() => {}), ResizeObserver, HTMLElement: Element, console, performance, URL, structuredClone,
    setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    getComputedStyle: () => ({ fontFamily: 'sans-serif', getPropertyValue: () => '' }), CSS: { escape: (text) => text },
  };
}
