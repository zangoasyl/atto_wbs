// Ausschnitt der Karte: Verschieben durch Ziehen auf der leeren Fläche,
// Zoomen mit dem Mausrad um den Zeiger oder mit zwei Fingern.

// 2 %: Auch eine Karte mit 2.000 aufgeklappten Tickets (gut 26.000 px hoch) passt damit noch ganz ins Bild.
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 3;
const FIT_PADDING = 40;
const CLICK_SLOP = 4; // so viele Pixel darf ein Klick wackeln, ohne als Verschieben zu gelten

const clamp = (zoom) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

// Der Ausschnitt, der bounds auf der Fläche (stage: { w, h }) vollständig und mittig zeigt;
// vergrößert ohne „max“ nie über 100 %. Ist die Karte größer, als der kleinste Zoom zeigen kann, steht
// stattdessen keep (die Wurzel) in der Mitte – sonst läge womöglich kein einziger Knoten im Bild.
//   left     so viel Breite am linken Rand ist belegt (die Legende)
//   corner   { w, h }: ein Fenster unten rechts (die Übersicht). Stünde die Karte darunter, rückt sie darüber.
//   bottom   so viel Höhe am unteren Rand ist belegt (die Leiste der Präsentation)
//   max      größter Zoom, den das Einpassen wählt (Vorgabe 1; die Präsentation zeigt kleine Äste größer)
// → { zoom, panX, panY }
export function fitView(bounds, stage, keep = null, { left = 0, corner = null, bottom = 0, max = 1 } = {}) {
  const limit = typeof max === 'number' && max > 0 ? Math.min(max, MAX_ZOOM) : 1;
  const attempt = (reserved) => {
    const takenX = Math.min(Math.max(left, 0), stage.w / 2); // auf schmalen Schirmen nie mehr als die Hälfte
    const takenY = Math.min(Math.max(reserved, 0), stage.h / 2);
    const scaleX = (stage.w - takenX - 2 * FIT_PADDING) / Math.max(bounds.w, 1);
    const scaleY = (stage.h - takenY - 2 * FIT_PADDING) / Math.max(bounds.h, 1);
    const wanted = Math.min(scaleX, scaleY, limit);
    const target = wanted < MIN_ZOOM && keep ? keep : bounds;
    const zoom = clamp(wanted);
    return {
      zoom,
      panX: takenX + (stage.w - takenX) / 2 - (target.x + target.w / 2) * zoom,
      panY: (stage.h - takenY) / 2 - (target.y + target.h / 2) * zoom,
    };
  };
  const taken = typeof bottom === 'number' && bottom > 0 ? bottom : 0;
  const plain = attempt(taken);
  if (!corner || corner.h <= taken) return plain;
  const right = plain.panX + (bounds.x + bounds.w) * plain.zoom;
  const low = plain.panY + (bounds.y + bounds.h) * plain.zoom;
  return right > stage.w - corner.w && low > stage.h - corner.h ? attempt(corner.h) : plain;
}

// Die Mitte des freien Teils der Fläche (stage: { w, h }) – dieselbe, um die fitView die Karte legt.
//   left   so viel Breite am linken Rand ist belegt (die Legende); nie mehr als die halbe Fläche
// → { x, y }
export function freeCenter(stage, { left = 0 } = {}) {
  const taken = Math.min(Math.max(left, 0), stage.w / 2);
  return { x: taken + (stage.w - taken) / 2, y: stage.h / 2 };
}

// Wie weit der Ausschnitt zu verschieben ist, damit rect (Bildschirm-px) mit Rand ganz in der Fläche
// area ({ left, top, right, bottom }) liegt – und nicht unter dem, was auf ihr liegt:
//   topLeft  { w, h }: die offene Legende oben links
//   corner   { w, h }: das Übersichtsfenster unten rechts
// Was darunter läge, rückt auf dem kürzesten Weg heraus. Die Fläche daneben bleibt frei: Ein Knoten
// unterhalb der Legende oder links vom Fenster wird nicht verschoben.
// Geprüft werden alle Lagen, die an einer Kante von Legende oder Fenster anliegen – auch beide zugleich:
// In einer schmalen Fläche (offene Seitenleiste) schöbe sonst die Legende den Knoten unter das Fenster.
// Ist nirgends Platz, bleibt der Knoten in der Fläche und so wenig verdeckt wie möglich.
// → { dx, dy }; so wenig wie nötig, 0/0 wenn nichts zu tun ist.
const COVER_GAP = 8;
// Verdeckte Flächen (px²), die sich um weniger unterscheiden, gelten als gleich: Aus Bruchteilen von Pixeln
// gerechnet, weicht dieselbe Fläche je nach Lage in den letzten Stellen ab (um 10⁻¹³ px²) – exakt verglichen,
// gewänne dann die „weniger verdeckte“ Lage mit dem längeren Weg.
const SAME_COVER = 1e-6;
// Ebenso zwei Wege (px): Sonst entschiede ein Rundungsfehler, ob der Knoten zur Seite oder nach unten rückt.
const SAME_WAY = 1e-6;
export function revealShift(rect, area, margin = 24, { topLeft = null, corner = null } = {}) {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  // Die nächste Lage in der Fläche. Ist das Rechteck breiter (höher) als sie, zählt sein Anfang.
  const within = (low, size, min, max) => (low < min ? min : Math.max(min, Math.min(low, max - size)));
  const inX = (left) => within(left, width, area.left + margin, area.right - margin);
  const inY = (top) => within(top, height, area.top + margin, area.bottom - margin);
  const legend = topLeft && { right: area.left + topLeft.w + COVER_GAP, bottom: area.top + topLeft.h + COVER_GAP };
  const minimap = corner && { left: area.right - corner.w - COVER_GAP, top: area.bottom - corner.h - COVER_GAP };
  // Die Ränder der Fläche zählen mit: Ist nirgends Platz, liegt dort oft am wenigsten verdeckt.
  const lefts = [inX(rect.left), area.left + margin, area.right - margin - width];
  const tops = [inY(rect.top), area.top + margin, area.bottom - margin - height];
  if (legend) {
    lefts.push(legend.right);
    tops.push(legend.bottom);
  }
  if (minimap) {
    lefts.push(minimap.left - width);
    tops.push(minimap.top - height);
  }
  const overlap = (lowA, highA, lowB, highB) => Math.max(0, Math.min(highA, highB) - Math.max(lowA, lowB));
  const covered = (left, top) => (legend ? overlap(left, left + width, area.left, legend.right) * overlap(top, top + height, area.top, legend.bottom) : 0)
    + (minimap ? overlap(left, left + width, minimap.left, area.right) * overlap(top, top + height, minimap.top, area.bottom) : 0);
  let best = null;
  for (const left of lefts) {
    if (inX(left) !== left) continue; // läge außerhalb der Fläche
    for (const top of tops) {
      if (inY(top) !== top) continue;
      const dx = left - rect.left;
      const dy = top - rect.top;
      const lot = { dx, dy, covered: covered(left, top), way: Math.abs(dx) + Math.abs(dy) };
      // Erst zählt, was verdeckt bliebe, dann der Weg; bei gleichem Weg der senkrechte.
      const better = !best || lot.covered < best.covered - SAME_COVER
        || (lot.covered <= best.covered + SAME_COVER && (lot.way < best.way - SAME_WAY
          || (lot.way <= best.way + SAME_WAY && Math.abs(dx) < Math.abs(best.dx))));
      if (better) best = lot;
    }
  }
  return { dx: best.dx, dy: best.dy };
}

// Wechsel der Sicht (ganze Karte, Ast, Gruppen-Sicht): was mit dem Ausschnitt geschieht.
// Ein Ast und eine Gruppen-Sicht werden eingepasst; der Ausschnitt der ganzen Karte in der
// Hierarchie bleibt gemerkt, bis sie wieder gezeigt wird.
//   before, after  die Sicht vorher und jetzt: { focus: Schlüssel des Asts oder null, group: Feld der Gruppen-Sicht oder null }
//   outside        der gemerkte Ausschnitt der ganzen Karte (oder null)
//   current        der Ausschnitt jetzt (oder null, solange es keinen gibt)
// → null, wenn die Sicht dieselbe ist. Sonst { outside, restore }:
//     outside  was ab jetzt gemerkt ist
//     restore  der Ausschnitt, der wieder gilt – null: die neue Sicht wird eingepasst
export function viewSwitch(before, after, { outside = null, current = null } = {}) {
  if (before.focus === after.focus && before.group === after.group) return null;
  const whole = (sight) => sight.focus == null && sight.group == null;
  if (whole(before)) return { outside: current, restore: null };
  if (whole(after)) return { outside: null, restore: outside };
  return { outside, restore: null };
}

// Zoomt view um den Punkt (cx, cy) der Fläche: Was dort liegt, bleibt dort. → { zoom, panX, panY }
export function zoomAround(view, factor, cx, cy) {
  const zoom = clamp(view.zoom * factor);
  const ratio = zoom / view.zoom;
  return { zoom, panX: cx - (cx - view.panX) * ratio, panY: cy - (cy - view.panY) * ratio };
}

// stage: das Element, dessen Rechteck die Fläche ist. Die Zeichnung selbst trägt ihre Größe in festen
// Pixeln und zieht erst nach, wenn der Browser die neue Größe der Fläche gemeldet hat.
export function createViewport(svg, layer, stage = svg) {
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  const listeners = [];

  const get = () => ({ zoom, panX, panY });
  function apply() {
    layer.setAttribute('transform', `translate(${panX},${panY}) scale(${zoom})`);
    for (const listener of listeners) listener(get());
  }

  function set(next) {
    zoom = clamp(next.zoom ?? zoom);
    panX = next.panX ?? panX;
    panY = next.panY ?? panY;
    apply();
  }

  // Zoomt um den Punkt (cx, cy), gemessen ab der linken oberen Ecke der Fläche.
  function zoomBy(factor, cx, cy) {
    ({ zoom, panX, panY } = zoomAround({ zoom, panX, panY }, factor, cx, cy));
    apply();
  }

  // Zeigt bounds vollständig und mittig (siehe fitView).
  function fit(bounds, keep = null, insets = {}) {
    const rect = stage.getBoundingClientRect();
    ({ zoom, panX, panY } = fitView(bounds, { w: rect.width, h: rect.height }, keep, insets));
    apply();
  }

  let drag = null;
  let swallowClick = false;

  // Zwei Finger: Ihr Abstand ändert den Zoom, ihre Mitte verschiebt den Ausschnitt.
  const touches = new Map(); // pointerId → { x, y }
  let pinch = null;          // { distance, cx, cy } beim letzten Ereignis
  const pinchState = () => {
    const [a, b] = [...touches.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };
  svg.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch') return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touches.size !== 2) return;
    pinch = pinchState();
    drag = null; // das Verschieben mit einem Finger endet
    svg.classList.remove('wbs-panning');
  }, true);
  svg.addEventListener('pointermove', (event) => {
    if (!touches.has(event.pointerId)) return;
    touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!pinch || touches.size < 2) return;
    const next = pinchState();
    const rect = stage.getBoundingClientRect();
    panX += next.cx - pinch.cx;
    panY += next.cy - pinch.cy;
    if (pinch.distance > 0 && next.distance > 0) zoomBy(next.distance / pinch.distance, next.cx - rect.left, next.cy - rect.top);
    else apply();
    pinch = next;
    swallowClick = true; // dem Loslassen folgt womöglich ein Klick; der soll nichts auswählen
    setTimeout(() => { swallowClick = false; }, 300);
  }, true);
  const endTouch = (event) => {
    if (touches.delete(event.pointerId) && touches.size < 2) pinch = null;
  };
  svg.addEventListener('pointerup', endTouch, true);
  svg.addEventListener('pointercancel', endTouch, true);

  svg.addEventListener('pointerdown', (event) => {
    // Mit Umschalt spannt Ziehen im Leeren den Auswahlrahmen auf. Die Beschriftung eines Rahmens
    // ist kein Griff zum Verschieben: Der gefangene Zeiger nähme ihr sonst Klick und Doppelklick.
    if (pinch || event.button !== 0 || event.shiftKey || event.target.closest?.('.wbs-node, .wbs-frame-label')) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
    try {
      svg.setPointerCapture(event.pointerId);
    } catch {
      // Den Zeiger gibt es für den Browser nicht (mehr): Dann geht es ohne Fang weiter.
    }
    svg.classList.add('wbs-panning');
  });
  svg.addEventListener('pointermove', (event) => {
    if (pinch || !drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    panX += dx;
    panY += dy;
    drag.x = event.clientX;
    drag.y = event.clientY;
    apply();
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    // Nach dem Verschieben folgt noch ein Klick; der soll nichts auswählen oder abwählen.
    if (drag.moved > CLICK_SLOP) {
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
    }
    drag = null;
    svg.classList.remove('wbs-panning');
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('click', (event) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopImmediatePropagation();
  }, true);

  svg.addEventListener('wheel', (event) => {
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    zoomBy(Math.exp(-delta * 0.0015), event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });

  return {
    get,
    set,
    fit,
    zoomBy,
    // Läuft gerade ein Zwei-Finger-Zoom? Dann ruht das Ziehen von Knoten.
    get pinching() { return pinch !== null; },
    // Zoomt um die Mitte der freien Fläche (für die Schaltflächen + und −). insets wie bei fit: Neben der
    // Legende liegt die Mitte weiter rechts – eine eingepasste Karte bleibt so an ihrem Platz.
    zoomCentered(factor, insets = {}) {
      const rect = stage.getBoundingClientRect();
      const center = freeCenter({ w: rect.width, h: rect.height }, insets);
      zoomBy(factor, center.x, center.y);
    },
    // Verschiebt den Ausschnitt gerade so weit, dass rect (Bildschirm-px) ganz
    // in der Fläche liegt – und nicht unter Legende oder Übersichtsfenster (insets wie revealShift).
    reveal(rect, margin = 24, insets = {}) {
      const { dx, dy } = revealShift(rect, stage.getBoundingClientRect(), margin, insets);
      if (dx || dy) set({ panX: panX + dx, panY: panY + dy });
    },
    onChange(listener) { listeners.push(listener); },
  };
}
