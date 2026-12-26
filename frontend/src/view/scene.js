// Zeichnet Knoten und Verbindungen als SVG und hält sie beim erneuten
// Zeichnen aktuell: vorhandene Elemente werden wiederverwendet.
import { svgEl } from './svg.js';
import { ICON_SIZE, iconParts, inkOn } from './decor.js';
import { FRAME_LABEL_H, FRAME_LABEL_INSET } from './frames.js';

const RADIUS = 5;      // Eckenradius der Karten
const TOGGLE_GAP = 11; // Abstand des Klappknopfs von der Kartenkante

export function createScene(svg) {
  // Rahmen liegen unter Linien und Knoten. Hilfstechnik erfährt sie über die Namen ihrer Knoten.
  const frameLayer = svgEl('g', { class: 'wbs-frames', 'aria-hidden': 'true' });
  const linkLayer = svgEl('g', { class: 'wbs-links' });
  const nodeLayer = svgEl('g', { class: 'wbs-nodes' });
  const layer = svgEl('g', { class: 'wbs-viewport' }, [frameLayer, linkLayer, nodeLayer]);
  svg.append(layer);

  const dragLayer = svgEl('g', { class: 'wbs-drag-layer' });
  layer.append(dragLayer);

  const nodeEls = new Map(); // key → { g, signature }
  const linkEls = new Map(); // Schlüssel des Kindes → path
  const frameEls = new Map(); // Schlüssel des Rahmens → { g, signature }
  let lastBoxes = new Map();
  // Marken während des Ziehens; sie überstehen ein erneutes Zeichnen.
  const marks = { sources: new Set(), target: null, ok: false };
  let lassoHits = new Set();
  let insertMark = null; // Einfügemarke während des Ziehens
  let toggleHandler = null;
  let selectHandler = null;

  // Ein Klick auf den Klappknopf klappt, auf einen Knoten wählt ihn aus,
  // ins Leere hebt die Auswahl auf.
  svg.addEventListener('click', (event) => {
    const node = event.target.closest?.('.wbs-node');
    if (event.target.closest?.('.wbs-toggle')) toggleHandler?.(node.dataset.key);
    else selectHandler?.(node ? node.dataset.key : null, event);
  });

  // input: { boxes, links: [{ from, to, color?: Farbwert der Astfarbe }], cards, collapsedKeys: Set, hiddenCounts: Map, expandable: Set,
  //          selected: key|null oder Set der gewählten Knoten, dimmed: Set der abgeblendeten Knoten, cut: Set der zum Umhängen vorgemerkten,
  //          warnBelow: Map<key, Zahl der Tickets mit Warnung unter dem Knoten> (gezeigt an zugeklappten Ästen),
  //          hits: Set der Treffer der Suche, currentHit: der Treffer, bei dem die Suche steht,
  //          levelOf(key) → Ebene im Baum (Wurzel 1),
  //          frames: [{ key, label, text: gezeigte Beschriftung, color: Farbwert, x, y, w, h, labelW }] – größere zuerst,
  //          frameNames: Map<key, [Beschriftung]> – die Rahmen, zu denen ein Knoten gehört,
  //          branchOf(key) → Name der Astfarbe, die der Knoten selbst trägt (oder null),
  //          labels: { expand, collapse, free, warnings(n), warnBelow(n), icon(name) → Name des Symbols,
  //                    branch(Name der Astfarbe) → Text für Hilfstechnik,
  //                    frame: Name eines Rahmens ohne Beschriftung, frames(Namen) → Text für Hilfstechnik } }
  // Frei platzierte Knoten (box.free) tragen eine kleine Marke. Jeder Knoten
  // ist für Hilfstechnik ein Baumeintrag (treeitem) mit Ebene, Auswahl und Klappzustand.
  function render({ boxes, links, cards, collapsedKeys, hiddenCounts, expandable, selected = null, dimmed = null, cut = null, warnBelow = null, hits = null, currentHit = null, levelOf = null, frames = [], frameNames = null, branchOf = null, labels }) {
    for (const [key, entry] of nodeEls) {
      if (!boxes.has(key)) {
        entry.g.remove();
        nodeEls.delete(key);
      }
    }
    const chosen = selected instanceof Set ? selected : new Set(selected == null ? [] : [selected]);
    for (const [key, box] of boxes) {
      const card = cards.get(key);
      const collapsed = collapsedKeys.has(key);
      const hidden = hiddenCounts.get(key) || 0;
      const isSelected = chosen.has(key);
      const free = box.free === true;
      const dim = dimmed?.has(key) === true;
      const isCut = cut?.has(key) === true;
      const level = levelOf?.(key) ?? null;
      const warn = collapsed ? warnBelow?.get(key) || 0 : 0;
      const hit = key === currentHit ? 2 : hits?.has(key) ? 1 : 0;
      const inFrames = frameNames?.get(key) ?? null;
      const branch = branchOf?.(key) ?? null;
      const signature = JSON.stringify([card, collapsed, hidden, expandable.has(key), box.dir, labels, isSelected, free, dim, isCut, level, warn, hit, inFrames, branch]);
      let entry = nodeEls.get(key);
      if (!entry) {
        entry = { g: svgEl('g', { 'data-key': key, id: nodeId(key), role: 'treeitem' }), signature: null };
        nodeEls.set(key, entry);
        nodeLayer.append(entry.g);
      }
      if (entry.signature !== signature) {
        fillNode(entry.g, card, { collapsed, hidden, canToggle: expandable.has(key), dir: box.dir, labels, isSelected, free, dim, isCut, level, warn, hit, inFrames, branch });
        entry.signature = signature;
        applyMarks(key, entry.g);
      }
      entry.g.setAttribute('transform', `translate(${box.x},${box.y})`);
    }

    const wanted = new Set(links.map((link) => link.to));
    for (const [key, path] of linkEls) {
      if (!wanted.has(key)) {
        path.remove();
        linkEls.delete(key);
      }
    }
    for (const link of links) {
      let path = linkEls.get(link.to);
      if (!path) {
        path = svgEl('path', { class: 'wbs-link' });
        linkEls.set(link.to, path);
        linkLayer.append(path);
      }
      path.setAttribute('data-from', link.from);
      path.setAttribute('data-to', link.to);
      path.setAttribute('d', linkPath(boxes.get(link.from), boxes.get(link.to)));
      // Die Astfarbe steht am Element selbst (nicht im Stylesheet), damit sie auch im Export stimmt.
      if (link.color) path.setAttribute('stroke', link.color);
      else path.removeAttribute('stroke');
      path.classList.toggle('wbs-link-colored', Boolean(link.color));
    }
    renderFrames(frames, labels);
    lastBoxes = boxes;
  }

  function renderFrames(frames, labels) {
    const wanted = new Set(frames.map((frame) => frame.key));
    for (const [key, entry] of frameEls) {
      if (!wanted.has(key)) {
        entry.g.remove();
        frameEls.delete(key);
      }
    }
    for (const frame of frames) {
      let entry = frameEls.get(frame.key);
      if (!entry) {
        entry = { g: svgEl('g', { class: 'wbs-frame', 'data-key': frame.key }), signature: null };
        frameEls.set(frame.key, entry);
      }
      const signature = JSON.stringify(frame);
      if (entry.signature !== signature) {
        fillFrame(entry.g, frame, labels);
        entry.signature = signature;
      }
      frameLayer.append(entry.g); // in dieser Reihenfolge: kleinere Rahmen liegen über größeren
    }
  }

  function applyMarks(key, g) {
    g.classList.toggle('wbs-drag-source', marks.sources.has(key));
    g.classList.toggle('wbs-drop-ok', key === marks.target && marks.ok);
    g.classList.toggle('wbs-drop-no', key === marks.target && !marks.ok);
  }

  function setMarks(change) {
    const touched = new Set([...marks.sources, marks.target]);
    Object.assign(marks, change);
    for (const key of marks.sources) touched.add(key);
    touched.add(marks.target);
    for (const key of touched) {
      const entry = nodeEls.get(key);
      if (entry) applyMarks(key, entry.g);
    }
  }

  // Halbtransparentes Abbild eines Knotens, das beim Ziehen dem Zeiger folgt.
  // count(n) zeigt daran, wie viele Tickets mitgezogen werden (ab zwei).
  function ghost(key) {
    const entry = nodeEls.get(key);
    if (!entry) return null;
    const copy = entry.g.cloneNode(true);
    for (const name of ['data-key', 'id', 'role', 'aria-level', 'aria-selected', 'aria-expanded']) copy.removeAttribute(name);
    copy.setAttribute('aria-hidden', 'true');
    copy.classList.remove('wbs-node', 'wbs-selected', 'wbs-drag-source');
    copy.classList.add('wbs-ghost');
    for (const part of copy.querySelectorAll('title, .wbs-toggle, .wbs-focus')) part.remove();
    dragLayer.append(copy);
    let badge = null;
    return {
      move(x, y) { copy.setAttribute('transform', `translate(${x},${y})`); },
      count(number) {
        badge?.remove();
        badge = null;
        if (!(number > 1)) return;
        const text = String(number);
        const width = Math.max(20, 12 + text.length * 7);
        badge = svgEl('g', { class: 'wbs-ghost-badge', transform: `translate(${(lastBoxes.get(key)?.w ?? 0) - width / 2},-10)` }, [
          svgEl('rect', { x: 0, y: 0, width, height: 20, rx: 10 }),
          svgEl('text', { class: 'wbs-ghost-count', x: width / 2, y: 14, 'text-anchor': 'middle', text }),
        ]);
        copy.append(badge);
      },
      remove() { copy.remove(); },
    };
  }

  return {
    layer,
    render,
    onToggle(handler) { toggleHandler = handler; },
    // handler(key|null, event): Klick auf einen Knoten oder ins Leere.
    onSelect(handler) { selectHandler = handler; },
    // Lage eines gezeichneten Knotens in Koordinaten der Karte: { x, y, w, h }, sonst null.
    boxOf(key) { return lastBoxes.get(key) ?? null; },
    ghost,
    // Der Knoten, der gerade gezogen wird (oder null).
    markDragging(keys) { setMarks({ sources: new Set(keys == null ? [] : [].concat(keys)) }); },
    // Die Knoten, die ein Auswahlrahmen gerade berührt.
    markLasso(keys) {
      const next = new Set(keys);
      for (const key of new Set([...lassoHits, ...next])) nodeEls.get(key)?.g.classList.toggle('wbs-lasso-hit', next.has(key));
      lassoHits = next;
    },
    // Der Knoten unter dem Zeiger (oder null) und ob Loslassen dort erlaubt ist.
    markDrop(key, ok = false) { setMarks({ target: key, ok }); },
    // Waagerechte Marke an einer Einfügestelle { x, y, w } (oder null) und ob
    // Loslassen dort erlaubt ist.
    markInsert(slot, ok = false) {
      if (!slot) {
        insertMark?.remove();
        insertMark = null;
        return;
      }
      if (!insertMark) {
        insertMark = svgEl('path', { class: 'wbs-insert' });
        dragLayer.append(insertMark);
      }
      insertMark.classList.toggle('wbs-insert-no', !ok);
      insertMark.setAttribute('d', `M${slot.x},${slot.y} H${slot.x + slot.w}`);
    },
    // Lage eines gezeichneten Knotens auf dem Bildschirm, sonst null.
    rectOf(key) {
      return nodeEls.get(key)?.g.querySelector('.wbs-card').getBoundingClientRect() ?? null;
    },
    // Wo die Beschriftung eines Rahmens auf dem Bildschirm steht (DOMRect), sonst null.
    frameLabelRect(key) {
      return frameEls.get(key)?.g.querySelector('.wbs-frame-label')?.getBoundingClientRect() ?? null;
    },
    // Schlüssel des Knotens an einer Bildschirmposition, sonst null.
    nodeAt(clientX, clientY) {
      return document.elementFromPoint(clientX, clientY)?.closest?.('.wbs-node')?.dataset.key ?? null;
    },
  };
}

// Kennung des Elements eines Knotens (für aria-activedescendant).
export const nodeId = (key) => `wbs-node-${key}`;

// Ein Rahmen: die Fläche zart in seiner Farbe, die Beschriftung als Etikett auf der oberen Kante.
// Farben stehen am Element (nicht im Stylesheet), damit sie auch im Export stimmen.
function fillFrame(g, frame, labels) {
  g.replaceChildren(
    svgEl('rect', {
      class: 'wbs-frame-box', x: frame.x, y: frame.y, width: frame.w, height: frame.h, rx: 8,
      stroke: frame.color, fill: frame.color, 'fill-opacity': '0.06',
    }),
    svgEl('g', { class: 'wbs-frame-label', transform: `translate(${frame.x + FRAME_LABEL_INSET},${frame.y - FRAME_LABEL_H / 2})` }, [
      svgEl('title', { text: frame.label || labels.frame || '' }),
      svgEl('rect', { width: frame.labelW, height: FRAME_LABEL_H, rx: FRAME_LABEL_H / 2, fill: frame.color }),
      frame.text ? svgEl('text', { x: frame.labelW / 2, y: FRAME_LABEL_H - 3.5, 'text-anchor': 'middle', fill: inkOn(frame.color), text: frame.text }) : null,
    ]),
  );
}

// So weit ragt der Klappknopf eines Knotens über die Kante seiner Karte hinaus.
export function toggleReach({ collapsed, hidden = 0, warn = 0 }) {
  if (!collapsed) return TOGGLE_GAP + 7;
  return TOGGLE_GAP + pillWidth(hidden) / 2 + (warn > 0 ? 4 + warnSpan(warn) : 0);
}
const pillWidth = (hidden) => Math.max(18, 10 + String(hidden).length * 6.5);
const warnSpan = (warn) => 13 + String(warn).length * 6.5; // Dreieck und Zahl

function fillNode(g, card, { collapsed, hidden, canToggle, dir, labels, isSelected, free, dim, isCut = false, level, warn = 0, hit = 0, inFrames = null, branch = null }) {
  // „wbs-group“ heißt schon eine Gruppe der Werkzeugleiste – der Gruppenknoten einer Gruppen-Sicht heißt anders.
  const classes = ['wbs-node', card.kind === 'group' ? 'wbs-groupnode' : `wbs-${card.kind}`];
  if (card.kind === 'root') classes.push('wbs-project');
  else if (dir === 0) classes.push('wbs-center'); // die Mitte eines allein gezeigten Asts
  if (card.closed) classes.push('wbs-closed');
  if (collapsed) classes.push('wbs-collapsed');
  if (card.state === 'new') classes.push('wbs-new');
  if (card.state === 'changed') classes.push('wbs-changed');
  if (card.removed) classes.push('wbs-removed');
  if (card.held) classes.push('wbs-held');
  if (isSelected) classes.push('wbs-selected');
  if (free) classes.push('wbs-free');
  if (dim) classes.push('wbs-dim');
  if (isCut) classes.push('wbs-cut'); // zum Umhängen vorgemerkt
  if (hit) classes.push('wbs-hit');
  if (hit === 2) classes.push('wbs-hit-current');
  g.setAttribute('class', classes.join(' '));
  // Fläche und Rahmen in der Tönung der Farbe; das Stylesheet liest die beiden Werte.
  if (card.tint) g.setAttribute('style', `--wbs-tint:${card.tint};--wbs-edge:${card.edge}`);
  else g.removeAttribute('style');
  g.setAttribute('aria-selected', String(isSelected));
  if (level != null) g.setAttribute('aria-level', String(level));
  if (canToggle) g.setAttribute('aria-expanded', String(!collapsed));
  else g.removeAttribute('aria-expanded');
  // Der volle Text für Hilfstechnik; für die Maus zeigt ihn der Tooltip der Karte (ui/hovertip.js).
  const warnText = card.badge ? labels.warnings?.(card.badge.count) : null;
  const icons = card.icons ?? [];
  const iconText = icons.map((icon) => labels.icon?.(icon.name) ?? icon.name).join(', ');
  const frameText = inFrames?.length ? labels.frames?.(inFrames.join(', ')) : null;
  const extText = card.ext ? labels.ext?.(card.ext) : null;
  // Die Astfarbe sieht man an den Linien; Hilfstechnik erfährt sie am Knoten, der sie trägt.
  const branchText = branch ? labels.branch?.(branch) : null;
  g.setAttribute('aria-label', [card.title, extText, iconText, branchText, frameText, warnText].filter(Boolean).join(' – '));
  const radius = card.radius ?? (card.kind === 'issue' ? RADIUS : card.h / 2);
  const parts = [
    hit > 0 && svgEl('rect', { class: 'wbs-hit-ring', x: -4, y: -4, width: card.w + 8, height: card.h + 8, rx: radius + 4 }),
    isSelected && svgEl('rect', { class: 'wbs-focus', x: -3, y: -3, width: card.w + 6, height: card.h + 6, rx: radius + 3 }),
    svgEl('rect', { class: 'wbs-card', width: card.w, height: card.h, rx: radius }),
    card.barColor && svgEl('path', { class: 'wbs-bar', fill: card.barColor, d: barPath(card.h) }),
    ...card.lines.map((line) => svgEl('text', { class: line.cls, x: line.x, y: line.y, text: line.text })),
    ...icons.map((icon) => iconEl(icon, labels.icon?.(icon.name) ?? icon.name)),
    card.label && labelEl(card.label),
    card.progress && progressEl(card.progress),
    card.badge && badgeEl(card.badge),
    card.removed && svgEl('path', { class: 'wbs-strike', d: `M8,${card.h / 2} H${card.w - 8}` }),
    card.state === 'changed' && !card.held && svgEl('circle', { class: 'wbs-mark', cx: card.w - 1, cy: 1, r: 4 }),
    card.held && heldMark(card),
    free && freeMark(card, labels.free),
    canToggle && toggleEl(card, { collapsed, hidden, dir, labels, warn }),
  ];
  // Nur echte Elemente einhängen: false oder null würden als Text gezeichnet.
  g.replaceChildren(...parts.filter(Boolean));
}

// Ein Symbol des Knotens (view/decor.js), mit seinem Namen als Hinweis.
function iconEl(icon, label) {
  return svgEl('g', { class: 'wbs-icon', 'data-icon': icon.name, transform: `translate(${icon.x},${icon.y}) scale(${ICON_SIZE / 16})` }, [
    svgEl('title', { text: label }),
    ...iconParts(icon.name),
  ]);
}

// Etikett mit dem Namen des Projekts, wenn das Ticket unter einem fremden Knoten hängt.
function labelEl(label) {
  return svgEl('g', { class: 'wbs-label', transform: `translate(${label.x},${label.y})` }, [
    svgEl('rect', { width: label.w, height: label.h, rx: label.h / 2 }),
    svgEl('text', { x: label.w / 2, y: label.h / 2 + 3.5, 'text-anchor': 'middle', text: label.text }),
  ]);
}

// Fortschritt des Asts (oder des Tickets) als schmaler Balken unter der zweiten Zeile.
function progressEl(progress) {
  const value = Math.max(0, Math.min(100, progress.value));
  return svgEl('g', { class: 'wbs-progress', transform: `translate(${progress.x},${progress.y})` }, [
    svgEl('rect', { class: 'wbs-progress-track', width: progress.w, height: 3, rx: 1.5 }),
    value > 0 && svgEl('rect', { class: 'wbs-progress-value', width: Math.max(3, (progress.w * value) / 100), height: 3, rx: 1.5 }),
  ].filter(Boolean));
}

// Warnmarke: ein Dreieck mit Ausrufezeichen, bei mehreren Warnungen mit ihrer Zahl.
function badgeEl(badge) {
  return svgEl('g', { class: 'wbs-warn', 'data-count': String(badge.count), transform: `translate(${badge.x},${badge.y})` }, [
    svgEl('path', { class: 'wbs-warn-sign', d: 'M7,1 L13.5,13 H0.5 Z' }),
    svgEl('path', { class: 'wbs-warn-mark', d: 'M7,5.2 V9 M7,10.6 V11.4' }),
    badge.count > 1 && svgEl('text', { x: 15, y: 11.5, text: String(badge.count) }),
  ].filter(Boolean));
}

// Warnzeichen an Tickets, deren Änderung beim Speichern nicht durchging.
function heldMark(card) {
  return svgEl('g', { class: 'wbs-held-mark', transform: `translate(${card.w - 1},1)` }, [
    svgEl('circle', { r: 7 }),
    svgEl('text', { y: 3.5, 'text-anchor': 'middle', text: '!' }),
  ]);
}

// Kleine Raute an der unteren Kante: Der Knoten liegt, wo ihn jemand hingelegt hat.
function freeMark(card, label) {
  return svgEl('g', { class: 'wbs-free-mark', transform: `translate(${card.w / 2},${card.h})` }, [
    svgEl('title', { text: label }),
    svgEl('path', { d: 'M0,-4.5 L4.5,0 L0,4.5 L-4.5,0 Z' }),
  ]);
}

// Farbstreifen am linken Rand, der den runden Ecken der Karte folgt.
function barPath(h) {
  return `M${RADIUS},0 A${RADIUS},${RADIUS} 0 0 0 0,${RADIUS} V${h - RADIUS} A${RADIUS},${RADIUS} 0 0 0 ${RADIUS},${h} Z`;
}

function toggleEl(card, { collapsed, hidden, dir, labels, warn = 0 }) {
  const x = dir < 0 ? -TOGGLE_GAP : card.w + TOGGLE_GAP;
  const group = svgEl('g', { class: 'wbs-toggle', transform: `translate(${x},${card.h / 2})` });
  const warnText = warn > 0 ? labels.warnBelow?.(warn) : null;
  group.append(svgEl('title', { text: collapsed ? [labels.expand, warnText].filter(Boolean).join(' – ') : labels.collapse }));
  if (collapsed) {
    const text = String(hidden);
    const width = pillWidth(hidden);
    group.append(
      svgEl('rect', { x: -width / 2, y: -9, width, height: 18, rx: 9 }),
      svgEl('text', { y: 3.5, 'text-anchor': 'middle', text }),
    );
    // Daneben, vom Knoten weg: wie viele Tickets im zugeklappten Ast eine Warnung tragen.
    if (warn > 0) {
      const text2 = String(warn);
      const span = warnSpan(warn);
      const left = dir < 0 ? -(width / 2 + 4 + span) : width / 2 + 4;
      // Eine unsichtbare Fläche über Zahl, Lücke und Warnung: Der Klappknopf ist überall anklickbar.
      group.append(svgEl('rect', {
        class: 'wbs-toggle-hit', x: Math.min(-width / 2, left), y: -9, width: width + 4 + span, height: 18,
      }));
      group.append(svgEl('g', { class: 'wbs-toggle-warn', transform: `translate(${left},-6)` }, [
        svgEl('path', { class: 'wbs-warn-sign', d: 'M6,0.5 L11.5,11 H0.5 Z' }),
        svgEl('path', { class: 'wbs-warn-mark', d: 'M6,4.2 V7.4 M6,8.8 V9.4' }),
        svgEl('text', { x: 13.5, y: 9.5, text: text2 }),
      ]));
    }
  } else {
    group.append(svgEl('circle', { r: 7 }), svgEl('path', { d: 'M-3.5,0 H3.5' }));
  }
  return group;
}

// Geschwungene Linie von der Kante des Elternknotens zur Kante des Kindes.
function linkPath(parent, child) {
  const toRight = child.dir >= 0;
  const x1 = toRight ? parent.x + parent.w : parent.x;
  const y1 = parent.y + parent.h / 2;
  const x2 = toRight ? child.x : child.x + child.w;
  const y2 = child.y + child.h / 2;
  const mid = (x1 + x2) / 2;
  return `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`;
}
