// Präsentation: Die Karte führt Schritt für Schritt durch ihre Äste – im Vollbild, wenn der Browser es
// erlaubt. Gezeigt wird die Karte, wie sie gerade aufgeklappt ist; währenddessen gehören die Tasten der
// Präsentation, und nichts lässt sich ändern. Die Schritte bestimmt model/present.js, die Leiste ist ui/presenter.js.
//
// createPresent({ state, container, stage, svg, viewport, toolbar, notice, locale, hoverTip, focusMap, fitHeight,
//                 persist, render, rollupFor, drawnChildren }) →
//   startPresent()     fragt im Dialog, wie tief es gehen soll, und beginnt
//   stopPresent()      beendet sie: zeichnet neu und stellt den Ausschnitt von davor wieder her
//   abandonPresent()   sie endet von selbst, weil ein Schritt nicht mehr dasteht (beim Zeichnen bemerkt): sagt es
//                      → der Ausschnitt von davor
//   fitStep()          passt den Ast des Schritts in die Fläche über der Leiste ein (nach einer Größenänderung)
// state: liest controller, mapView, lastLayout, lastBounds, menu, editor; schreibt presenting, presentDepth
//   presenting: { steps: Schlüssel der Schritte, index, branch: Knoten des gezeigten Asts (null: alles),
//                 before: Ausschnitt vorher, fullscreen: der Browser zeigt die Karte im Vollbild } oder null
// fitHeight(): passt die Karte an die Fensterhöhe an (app/stage.js) – während der Präsentation ruht das.
// rollupFor(key), drawnChildren(key): Summen und gezeichnete Kinder eines Knotens (app/selection.js).
// Beim Erzeugen: hängt die Leiste an die Fläche und hört auf „resize“ des Fensters, auf „fullscreenchange“
// und – in der Fangphase – auf „keydown“ des Dokuments.
import { t } from '../i18n.js';
import { titleOf } from '../model/names.js';
import { branchKeys, presentationSteps } from '../model/present.js';
import { openPresentDialog } from '../ui/presentdialog.js';
import { createPresenter } from '../ui/presenter.js';
import { summaryLines } from '../view/summary.js';

const PRESENT_ZOOM = 2; // so weit vergrößert die Präsentation einen kleinen Ast
// Tasten der Präsentation: Schritte vor und zurück, Anfang, Ende, beenden.
const PRESENT_KEYS = {
  ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, Enter: 1,
  ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1,
  Home: 'first', End: 'last', Escape: 'stop',
};

export function createPresent({
  state, container, stage, svg, viewport, toolbar, notice, locale, hoverTip, focusMap, fitHeight,
  persist, render, rollupFor, drawnChildren,
}) {
  const presenter = createPresenter(stage, {
    onPrev: (byKeyboard) => {
      goToStep(state.presenting ? state.presenting.index - 1 : 0);
      afterPresentButton(byKeyboard);
    },
    onNext: (byKeyboard) => {
      goToStep(state.presenting ? state.presenting.index + 1 : 0);
      afterPresentButton(byKeyboard);
    },
    onClose: () => stopPresent(),
  });
  // Nach einem Mausklick gelten wieder die Tasten der Karte. Wer die Schaltfläche mit der Tastatur
  // bedient hat, bleibt auf ihr – außer sie ruht jetzt (erster oder letzter Schritt, siehe showStep).
  function afterPresentButton(byKeyboard) {
    if (!byKeyboard) focusMap();
  }

  // Passt den Ast des Schritts in die Fläche über der Leiste ein.
  function fitStep() {
    if (!state.presenting || !state.lastLayout) return;
    const { boxes } = state.lastLayout;
    let bounds = state.lastBounds;
    if (state.presenting.branch) {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const key of state.presenting.branch) {
        const box = boxes.get(key);
        if (!box) continue;
        left = Math.min(left, box.x);
        top = Math.min(top, box.y);
        right = Math.max(right, box.x + box.w);
        bottom = Math.max(bottom, box.y + box.h);
      }
      if (left <= right) bounds = { x: left, y: top, w: right - left, h: bottom - top };
    }
    if (bounds) viewport.fit(bounds, boxes.get(state.presenting.steps[state.presenting.index]) ?? null, { bottom: presenter.inset, max: PRESENT_ZOOM });
  }

  function showStep() {
    const key = state.presenting.steps[state.presenting.index];
    state.presenting.branch = state.presenting.index === 0 ? null : branchKeys(key, drawnChildren);
    render(); // lässt zurücktreten, was nicht zum Ast gehört
    if (!state.presenting) return;
    const node = state.mapView.node(key);
    const rollup = rollupFor(key);
    const focused = document.activeElement;
    presenter.render({
      index: state.presenting.index,
      total: state.presenting.steps.length,
      title: node.kind === 'group' ? node.data.name ?? '' : titleOf(node).trim(),
      lines: rollup ? summaryLines(rollup, { t, locale }) : [],
    });
    // Ruht jetzt die Schaltfläche, auf der der Fokus stand (erster oder letzter Schritt – gleich, ob sie selbst
    // oder ein Tastenkürzel geblättert hat), gehört er der Karte: Der Browser nähme ihn ihr sonst ersatzlos.
    if (focused?.disabled && presenter.buttons.includes(focused)) focusMap();
    fitStep(); // nach der Leiste: Ihre Höhe hängt vom Text ab
  }

  function goToStep(index) {
    if (!state.presenting) return;
    const next = Math.min(state.presenting.steps.length - 1, Math.max(0, index));
    if (next === state.presenting.index) return;
    state.presenting.index = next;
    showStep();
  }

  async function startPresent() {
    if (!state.controller || !state.lastLayout || state.presenting || state.controller.busy) return;
    state.menu?.close();
    state.editor?.commit();
    hoverTip.hide();
    const chosen = await openPresentDialog({ parent: container, depth: state.presentDepth });
    if (!chosen || !state.controller || !state.lastLayout || !state.mapView || state.presenting || state.controller.busy) {
      toolbar.focusOutput('present');
      return;
    }
    state.presentDepth = chosen.depth;
    persist();
    notice.hide('present-gone');
    state.presenting = {
      // Gezeigt wird die Karte, wie sie gerade aufgeklappt ist.
      steps: presentationSteps({ rootKey: state.mapView.rootKey, kidsOf: drawnChildren, depth: state.presentDepth }),
      index: 0, branch: null, before: viewport.get(), fullscreen: false,
    };
    container.classList.add('wbs-presenting');
    presenter.setShown(true);
    // Vollbild, wenn der Browser es erlaubt – sonst füllt die Karte das Fenster.
    try {
      container.requestFullscreen?.()?.then(noteFullscreen, () => {});
    } catch {
      // bleibt im Fenster
    }
    focusMap();
    showStep();
  }

  // Räumt die Präsentation weg, ohne zu zeichnen. → der Ausschnitt von davor
  function leavePresent() {
    const { before } = state.presenting;
    state.presenting = null;
    container.classList.remove('wbs-presenting');
    presenter.setShown(false);
    focusMap(); // die Leiste ist weg: Stand der Fokus auf einer ihrer Schaltflächen, stünde er sonst nirgends
    if (document.fullscreenElement === container) document.exitFullscreen?.()?.catch?.(() => {});
    return before;
  }

  // Die Präsentation endet von selbst, weil ein Schritt nicht mehr dasteht (render): Die Person erfährt es –
  // gleich, was ihn weggenommen hat (Treffer einer Abfrage, die erst jetzt kommen, oder etwas anderes).
  // → der Ausschnitt von davor
  function abandonPresent() {
    const before = leavePresent();
    fitHeight(); // währenddessen ruhte das Anpassen an die Fensterhöhe (im Vollbild wartet es auf dessen Ende)
    notice.show('present-gone', t('present.gone'), 'info', { closable: true });
    return before;
  }

  function stopPresent() {
    if (!state.presenting) return;
    const before = leavePresent();
    fitHeight(); // währenddessen ruhte das Anpassen an die Fensterhöhe
    if (state.controller) render(); // nichts tritt mehr zurück
    viewport.set(before);
  }

  // Merkt sich, dass die Präsentation im Vollbild steht. Nicht jeder Browser meldet das zuerst mit
  // „fullscreenchange“ (WebKit setzt fullscreenElement früher): Deshalb sieht die Karte auch nach, wenn
  // die Anfrage erfüllt ist und wenn das Fenster seine Größe ändert.
  function noteFullscreen() {
    if (state.presenting && document.fullscreenElement === container) state.presenting.fullscreen = true;
  }
  window.addEventListener('resize', noteFullscreen);

  // Verlässt der Browser das Vollbild (Esc), endet auch die Präsentation.
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement === container) {
      noteFullscreen();
      // Die Präsentation endete, bevor das Vollbild stand (Esc gleich nach dem Start): Es endet mit.
      if (!state.presenting) document.exitFullscreen?.()?.catch?.(() => {});
      return;
    }
    if (state.presenting?.fullscreen) stopPresent();
    // Erst jetzt steht die Karte wieder an ihrem Platz in der Seite.
    if (!state.presenting) fitHeight();
  });

  // Während der Präsentation gehören die Tasten ihr: Die Kürzel der Karte ruhen, nichts lässt sich ändern.
  document.addEventListener('keydown', (event) => {
    if (!state.presenting || typeof event.key !== 'string' || event.target.closest?.('dialog')) return;
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) {
      // Kürzel des Browsers bleiben – außer denen, die die Karte sonst selbst abfängt.
      if (!event.altKey && ['s', 'a', 'z', 'y', 'f'].includes(event.key.toLowerCase())) event.preventDefault();
      return;
    }
    // Tab wandert zwischen der Karte und den Schaltflächen der Leiste – und bleibt in der Präsentation.
    if (event.key === 'Tab') {
      event.preventDefault();
      const stops = [svg, ...presenter.buttons.filter((button) => !button.disabled)];
      const at = stops.indexOf(document.activeElement);
      // Steht der Fokus außerhalb der Runde (-1), beginnt Tab bei der Karte und Umschalt+Tab beim letzten Halt.
      stops[((at < 0 && event.shiftKey ? 0 : at) + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      return;
    }
    // Eine Schaltfläche der Leiste, die den Fokus hat, bedient sich mit Enter und Leertaste selbst.
    if ((event.key === 'Enter' || event.key === ' ') && presenter.buttons.includes(event.target)) return;
    const step = PRESENT_KEYS[event.key];
    if (step === undefined) {
      // Es öffnet sich kein Menü.
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (step === 'stop') stopPresent();
    else if (step === 'first') goToStep(0);
    else if (step === 'last') goToStep(state.presenting.steps.length - 1);
    else goToStep(state.presenting.index + step);
  }, true);

  return { startPresent, stopPresent, abandonPresent, fitStep };
}
