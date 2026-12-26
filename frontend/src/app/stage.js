// Die Fläche der Karte und ihr Ausschnitt: wie groß die Fläche ist, dass die Zeichnung ihrer Größe folgt,
// wo die Karte stehen bleibt, wenn sich die Seite um sie verschiebt – und die Befehle, die einen Knoten
// oder die ganze Karte ins Bild holen.
//
// bindStage({ state, container, stage, svg, scene, viewport, legend, minimap, fitStep, focusMap }) →
//   stageSize()       → { w, h } der Fläche
//   fitHeight()       passt die Höhe der Karte an das Fenster an
//   covered()         → was auf der Fläche liegt (für viewport.reveal und viewport.fit)
//   revealNode(key)   holt einen Knoten ins Bild
//   fitMap()          zeigt die ganze Karte
//   centerOn(x, y)    holt einen Punkt der Karte in die Mitte der Fläche (Klick oder Ziehen im Übersichtsfenster)
// state (nur lesen): viewportReady, presenting, mapView, lastBounds, lastLayout
// fitStep(): die Präsentation passt ihren Schritt neu ein.
// Beim Erzeugen wird die Höhe einmal gemessen; danach hört das Modul auf Größenänderungen von Fenster und Fläche.
const MIN_HEIGHT = 420;

export function bindStage({ state, container, stage, svg, scene, viewport, legend, minimap, fitStep, focusMap }) {
  // Gemessen wird die Fläche, nicht die Zeichnung: Die zieht ihre Größe erst nach (sizeSvg).
  const stageSize = () => {
    const rect = stage.getBoundingClientRect();
    return { w: rect.width, h: rect.height };
  };

  // Die Zeichnung trägt die Größe der Fläche in festen Pixeln. Mit „100 %“ hinge ihr Layout an dem der
  // Seite: Jede Änderung außerhalb (Zoomanzeige, Rahmen der Übersicht, Hinweis am Zeiger) ließe den Browser
  // alle Knoten neu anordnen – bei 2.000 Tickets über 100 ms je Schritt (docs/geschwindigkeit.md).
  const sizeSvg = () => {
    const width = `${stage.clientWidth}px`;
    const height = `${stage.clientHeight}px`;
    if (svg.style.width !== width) svg.style.width = width;
    if (svg.style.height !== height) svg.style.height = height;
  };

  // Wo die Fläche auf der Seite beginnt. Bricht die Leiste in eine weitere Zeile um (etwa weil „2 gewählt“
  // oder „Speichern (1)“ dazukommt), rutscht die Fläche nach unten und wird kleiner. Die Karte bleibt dann
  // auf dem Bildschirm stehen, wo sie war, statt unter dem Zeiger wegzurutschen – und kehrt mit der Leiste
  // zurück. Solange die Karte noch lädt, präsentiert oder druckt, wird nur neu vermessen.
  let stageTop = null;
  let stageUnsteady = true;
  function anchorMap() {
    const top = stage.getBoundingClientRect().top + window.scrollY;
    const unsteady = !state.viewportReady || Boolean(state.presenting) || document.fullscreenElement != null
      || document.documentElement.classList.contains('wbs-printing');
    const moved = stageTop == null || unsteady || stageUnsteady ? 0 : top - stageTop;
    stageTop = top;
    stageUnsteady = unsteady;
    if (moved) viewport.set({ panY: viewport.get().panY - moved });
  }

  // Ändert die Fläche ihre Größe (Fenster, Seitenleiste, Pfadleiste), zieht die Zeichnung nach, und der
  // Rahmen der Übersicht stimmt wieder. Ohne ResizeObserver bleibt es bei den 100 % aus dem Stylesheet.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      sizeSvg();
      anchorMap();
      minimap.setView(viewport.get(), stageSize());
      fitStep(); // die Präsentation passt ihren Schritt neu ein (Vollbild an oder aus)
    }).observe(stage);
  }

  const fitHeight = () => {
    // Im Vollbild klebt die Karte am Fensterrand: Gemessen wird erst wieder, wenn sie an ihrem Platz steht.
    if (state.presenting || document.fullscreenElement === container) return;
    const top = container.getBoundingClientRect().top + window.scrollY;
    container.style.height = `${Math.max(MIN_HEIGHT, window.innerHeight - top - 16)}px`;
  };
  fitHeight();
  window.addEventListener('resize', fitHeight);

  // Was auf der Fläche liegt: die offene Legende oben links und das Übersichtsfenster unten rechts.
  const covered = () => ({ topLeft: legend.box, corner: minimap.inset });
  // Holt einen Knoten ins Bild (nach dem Wählen mit der Tastatur).
  function revealNode(key) {
    const rect = scene.rectOf(key);
    if (rect) viewport.reveal(rect, 40, covered());
  }

  // Zeigt die ganze Karte. Passt sie auch beim kleinsten Zoom nicht, bleibt die Wurzel im Bild.
  function fitMap() {
    if (state.lastBounds) viewport.fit(state.lastBounds, state.lastLayout?.boxes.get(state.mapView?.rootKey) ?? null, { left: legend.inset, corner: minimap.inset });
  }

  function centerOn(x, y) {
    const { zoom } = viewport.get();
    const size = stageSize();
    viewport.set({ panX: size.w / 2 - x * zoom, panY: size.h / 2 - y * zoom });
    focusMap(); // danach gelten die Tasten der Karte
  }

  return { stageSize, fitHeight, covered, revealNode, fitMap, centerOn };
}
