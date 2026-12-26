// Einstieg des Browser-Teils von attoWBS: lädt die Daten, hält den Zustand der Karte und verdrahtet die
// Bausteine der Oberfläche (ui/, view/) mit den Modulen unter app/, die Maus, Tastatur und Werkzeugleiste
// zu Befehlen machen und die Karte zeichnen. Die Daten, ihre Änderungen und die Regeln dafür liegen in
// app/controller.js.
import { ApiError, getJson, getData, postJson, settleSave, fetchToken, getDetails, postComment, getQuery, within, ASK_LIMIT_MS } from './api.js';
import { createQueryHits } from './state/queryhits.js';
import { initI18n, t } from './i18n.js';
import { BUNDLE_VERSION } from './version.js';
import { createController } from './app/controller.js';
import { createCutPaste } from './app/cutpaste.js';
import { createDetails } from './app/details.js';
import { createDrafts } from './app/drafts.js';
import { createDrop } from './app/drop.js';
import { createEditing } from './app/editing.js';
import { createExport } from './app/export.js';
import { createFindFilter } from './app/findfilter.js';
import { createFocus } from './app/focus.js';
import { bindKeyboard } from './app/keyboard.js';
import { createLayout } from './app/layout.js';
import { createLive } from './app/live.js';
import { createMenus } from './app/menus.js';
import { createPersist } from './app/persist.js';
import { bindPointer } from './app/pointer.js';
import { createPresent } from './app/present.js';
import { createRender } from './app/render.js';
import { createSaving } from './app/saving.js';
import { createSelection } from './app/selection.js';
import { bindStage } from './app/stage.js';
import { createToolState } from './app/toolstate.js';
import { createValues } from './app/values.js';
import { createVersionCheck } from './app/version.js';
import { createViewOptions } from './app/viewoptions.js';
import { firstVisitCollapsed } from './model/firstvisit.js';
import { loadViewState } from './state/viewstate.js';
import { createMeasurer } from './view/measure.js';
import { createScene } from './view/scene.js';
import { svgEl } from './view/svg.js';
import { createViewport } from './view/viewport.js';
import { el } from './ui/dom.js';
import { createDragDrop } from './ui/dragdrop.js';
import { createLegend } from './ui/legend.js';
import { createLasso } from './ui/lasso.js';
import { createSidebar } from './ui/sidebar.js';
import { createPathBar } from './ui/pathbar.js';
import { createMinimap } from './ui/minimap.js';
import { EMPTY_FILTER, normalizeFilter } from './model/filter.js';
import { createNotice } from './ui/notice.js';
import { createPendingPanel } from './ui/pending.js';
import { createTip } from './ui/tip.js';
import { createToolbar } from './ui/toolbar.js';

function readTranslations() {
  try {
    return JSON.parse(document.getElementById('atto-wbs-i18n')?.textContent || '{}');
  } catch {
    return {};
  }
}

async function start(container) {
  initI18n(readTranslations());

  const viewId = `${container.dataset.userId}:${container.dataset.projectKey}`;
  const view = loadViewState(safeStorage(), viewId);
  let showClosed = view.showClosed;
  let colorBy = view.colorBy;       // das Feld, nach dem eingefärbt wird
  let legendOpen = view.legendOpen;
  let density = view.density;       // wie viel eine Karte zeigt: compact | standard | detailed
  let minimapOpen = view.minimapOpen; // das Übersichtsfenster unten rechts
  const locale = document.documentElement.lang || undefined;
  // Die Sicht: was von der Karte gezeichnet wird (model/viewtree.js). Entsteht mit jeder Zeichnung neu.
  let mapView = null;
  let filter = { ...EMPTY_FILTER };  // gilt erst mit den Kartendaten (normalizeFilter)
  let keep = null;                   // „nur Treffer“: { set: gezeigte Tickets, known: alle Knoten, die es beim Anwenden gab }
  // Treffer der gewählten Abfrage (state/queryhits.js).
  const queryHits = createQueryHits({
    load: (query) => getQuery(container.dataset.queryUrl, query),
    onChange: (change) => queryChanged(change),
  });
  let findText = '';                 // Suchtext (wird nicht gemerkt)
  let hits = [];                     // Treffer der Suche in Lesereihenfolge
  let currentHit = null;             // der Treffer, bei dem die Suche steht
  // Fokus auf einen Ast: Die Karte zeigt nur diesen Knoten mit allem darunter. Er steht in der Adresse (#focus=i12).
  let focusKey = null;               // der Ast, den die Karte tatsächlich zeigt (null: die ganze Karte)
  let focusSides = new Map();        // Seiten seiner Kinder – nur solange dieser Fokus besteht, nie gespeichert
  let outsideView = null;            // Zoom und Ausschnitt der ganzen Karte, während ein Ast gezeigt wird
  let viewportReady = false;         // der gemerkte Ausschnitt ist gesetzt
  // Gruppen-Sicht: dieselben Tickets statt nach Hierarchie nach einem Feld geordnet (model/regroup.js)
  let groupBy = view.groupBy;        // das Feld – oder null: die Hierarchie
  let groupCollapsed = new Set();    // zugeklappte Gruppen – gilt nur, solange diese Sicht steht
  let pickedGroup = null;            // der gewählte Gruppenknoten; die Steuerung kennt nur Knoten des Baums
  let renders = 0;                   // Zahl der Zeichnungen – zeigt, ob ein Befehl der Steuerung neu gezeichnet hat
  // Seitenleiste mit den Details der Auswahl: offen, wo Platz ist – bis die Person selbst entscheidet.
  let detailsChosen = view.detailsOpen;
  const detailsOpenFirst = detailsChosen ?? container.clientWidth >= 900; // gemessen, bevor die Karte aufgebaut ist
  let highlight = null;             // Eintrag der Legende, dessen Tickets hervorgehoben sind
  let lastScale = null;             // die Farbskala der letzten Zeichnung
  let lastLegend = null;            // was die Legende zuletzt zeigte (für den Export)
  let exportOptions = view.export;  // die letzte Wahl im Export-Dialog
  let presentDepth = view.presentDepth; // wie tief die Präsentation zuletzt ging
  // Laufende Präsentation: { steps: Schlüssel der Schritte, index, branch: Knoten des gezeigten Asts (null: alles),
  //                          before: Ausschnitt vorher, fullscreen: der Browser zeigt die Karte im Vollbild }
  let presenting = null;
  let cutKeys = new Set(); // zum Umhängen vorgemerkte Tickets (Ausschneiden, Strg+X)
  let controller = null; // gibt es erst, wenn die Daten geladen sind
  let lastBounds = null;
  let lastCards = new Map();
  let lastLayout = null;   // die zuletzt gezeichnete Anordnung
  let menu = null;       // offenes Kontextmenü
  let menuByKeyAt = -Infinity; // wann es zuletzt per Tastatur geöffnet wurde (performance.now())
  let editor = null;     // offene Eingabe für einen Betreff oder die Beschriftung eines Rahmens

  // Die Module unter app/ sehen diesen Zustand als lebende Zugriffe (app/live.js): Lesen und Schreiben
  // treffen die Variable selbst. Beim Verdrahten bekommt jedes Modul genannt, was es lesen und was es
  // schreiben darf.
  const live = createLive({
    controller: [() => controller],
    mapView: [() => mapView, (value) => { mapView = value; }],
    lastLayout: [() => lastLayout, (value) => { lastLayout = value; }],
    lastBounds: [() => lastBounds, (value) => { lastBounds = value; }],
    lastCards: [() => lastCards, (value) => { lastCards = value; }],
    lastScale: [() => lastScale, (value) => { lastScale = value; }],
    lastLegend: [() => lastLegend, (value) => { lastLegend = value; }],
    renders: [() => renders, (value) => { renders = value; }],
    showClosed: [() => showClosed, (value) => { showClosed = value; }],
    colorBy: [() => colorBy, (value) => { colorBy = value; }],
    density: [() => density, (value) => { density = value; }],
    legendOpen: [() => legendOpen, (value) => { legendOpen = value; }],
    minimapOpen: [() => minimapOpen, (value) => { minimapOpen = value; }],
    groupBy: [() => groupBy, (value) => { groupBy = value; }],
    groupCollapsed: [() => groupCollapsed, (value) => { groupCollapsed = value; }],
    pickedGroup: [() => pickedGroup, (value) => { pickedGroup = value; }],
    filter: [() => filter, (value) => { filter = value; }],
    keep: [() => keep, (value) => { keep = value; }],
    findText: [() => findText, (value) => { findText = value; }],
    hits: [() => hits, (value) => { hits = value; }],
    currentHit: [() => currentHit, (value) => { currentHit = value; }],
    highlight: [() => highlight, (value) => { highlight = value; }],
    focusKey: [() => focusKey, (value) => { focusKey = value; }],
    focusSides: [() => focusSides, (value) => { focusSides = value; }],
    outsideView: [() => outsideView, (value) => { outsideView = value; }],
    viewportReady: [() => viewportReady],
    cutKeys: [() => cutKeys, (value) => { cutKeys = value; }],
    menu: [() => menu, (value) => { menu = value; }],
    menuByKeyAt: [() => menuByKeyAt, (value) => { menuByKeyAt = value; }],
    editor: [() => editor, (value) => { editor = value; }],
    presenting: [() => presenting, (value) => { presenting = value; }],
    detailsChosen: [() => detailsChosen, (value) => { detailsChosen = value; }],
    exportOptions: [() => exportOptions, (value) => { exportOptions = value; }],
    presentDepth: [() => presentDepth, (value) => { presentDepth = value; }],
  });

  const svg = svgEl('svg', { class: 'wbs-svg', role: 'tree', 'aria-multiselectable': 'true', tabindex: 0, 'aria-label': t('map_label') });
  const stage = el('div', { class: 'wbs-stage' }, [svg]);
  const toolbar = createToolbar(container, {
    onFit: () => fitMap(),
    onZoom: (factor) => viewport.zoomCentered(factor, { left: legend.inset }),
    onShowClosed: (value) => setShowClosed(value),
    onHelp: () => showHelp(),
    onExport: () => exportMap(),
    onPresent: () => startPresent(),
    onDetails: () => toggleDetails(),
    onMinimap: () => toggleMinimap(),
    onColorBy: (mode) => setColorBy(mode),
    onDensity: (value) => setDensity(value),
    onGroupBy: (mode) => setGroupBy(mode),
    find: {
      onInput: (text) => setFindText(text),
      onNext: () => gotoHit(1),
      onPrev: () => gotoHit(-1),
      onLeave: () => focusMap(),
    },
    filter: {
      onChange: (next) => setFilter(next),
      onReapply: () => reapplyFilter(),
    },
    onUndo: () => controller?.undo(),
    onRedo: () => controller?.redo(),
    onChild: () => createByButton(false),
    onSibling: () => createByButton(true),
    onRename: () => startRename(),
    onRemove: () => removeOrRestore(),
    onSave: () => save(),
    onResetPosition: () => resetPosition(),
    onResetLayout: () => resetWholeLayout(),
    onChanges: () => togglePending(),
  });
  const sidebar = createSidebar({
    onSet: (keys, field, value) => setFromPanel(keys, field, value),
    onComment: (key, text) => sendComment(key, text),
    onCommentLost: (key, reason) => commentLost(key, reason),
    onRetry: () => retryDetails(),
    urlFor: (model) => (model.kind === 'project'
      ? `${container.dataset.projectsUrl}/${encodeURIComponent(model.identifier)}`
      : `${container.dataset.issuesUrl}/${model.id}`),
  }, { locale });
  sidebar.setOpen(detailsOpenFirst);
  toolbar.setDetails(detailsOpenFirst);
  sidebar.render({ kind: 'none' });
  const pathbar = createPathBar(container, {
    onPick: (key) => {
      setFocus(key);
      focusMap();
    },
  });
  container.append(el('div', { class: 'wbs-body' }, [stage, sidebar.element]));
  const notice = createNotice(stage);
  const veil = el('div', { class: 'wbs-busy-veil', role: 'status', hidden: true });
  stage.append(veil);
  const pending = createPendingPanel(stage, {
    onDiscard: (change) => discardChange(change),
    onMine: (key) => keepMine(key),
    onTheirs: (key) => takeTheirs(key),
    onPick: (key) => showChange(key),
    onClose: () => closePending(),
  });
  const scene = createScene(svg);
  const viewport = createViewport(svg, scene.layer, stage);
  const focusMap = () => svg.focus({ preventScroll: true });
  const tip = createTip(stage); // Hinweis am Zeiger, für jedes Ziehen
  const legend = createLegend(stage, tip, {
    onPick: (key) => toggleHighlight(key),
    onOpen: (open) => setLegendOpen(open),
    nodeAt: (x, y) => scene.nodeAt(x, y),
    describe: (entryKey, nodeKey) => describeValue(entryKey, nodeKey, { soon: true }),
    onMark: (nodeKey, ok) => markValueTarget(nodeKey, ok),
    onDrop: (entryKey, nodeKey) => applyValue(entryKey, nodeKey),
  });
  legend.element.hidden = true; // erscheint mit den Daten

  // Übersichtsfenster: Klick oder Ziehen darin holt die Stelle in die Mitte der Fläche.
  const minimap = createMinimap(stage, {
    onJump: (x, y) => centerOn(x, y),
  });
  minimap.setOpen(minimapOpen);
  toolbar.setMinimap(minimapOpen);

  // --- Module (app/*.js) ---
  // Jedes bekommt genannt, was es braucht. Was sich gegenseitig braucht, ist hier spät gebunden.

  const { stageSize, fitHeight, covered, revealNode, fitMap, centerOn } = bindStage({
    state: live(['viewportReady', 'presenting', 'mapView', 'lastBounds', 'lastLayout']),
    container, stage, svg, scene, viewport, legend, minimap, fitStep: () => fitStep(), focusMap,
  });

  const { persist, persistSoon } = createPersist({
    state: live(['controller', 'showClosed', 'colorBy', 'legendOpen', 'detailsChosen', 'density', 'minimapOpen', 'groupBy', 'filter',
      'exportOptions', 'presentDepth', 'viewportReady', 'focusKey', 'presenting', 'outsideView']),
    view, viewId, viewport, safeStorage,
  });
  viewport.onChange(({ zoom }) => {
    toolbar.setZoom(zoom);
    minimap.setView(viewport.get(), stageSize());
    if (editor) placeEditor(); // die Eingabe bleibt über ihrem Knoten
    persistSoon();
  });
  toolbar.setShowClosed(showClosed);
  toolbar.setColorBy(colorBy);
  toolbar.setDensity(density);
  toolbar.setGroupBy(groupBy);
  toolbar.filter.setState({
    filter, options: { assignee: [], version: [], tracker: [], priority: [], query: [] }, shown: 0, total: 0,
  });

  // Zeichnet Karte, Werkzeugleiste und Seitenleiste neu.
  const redraw = () => {
    render();
    refreshToolbar();
    refreshSidebar();
  };

  const {
    collapsedNow, pick, showNode, toggleNode, rollupFor, groupAt, manySelected, dragKeys, dragTop, drawnChildren,
    lassoHits, addToSelection,
  } = createSelection({
    state: live(['controller', 'mapView', 'lastLayout', 'groupBy', 'groupCollapsed', 'renders'], ['pickedGroup']),
    redraw, focusMap,
  });

  const { setFocus, withinBranch, focusPath, settleFocus, focusRenamed } = createFocus({
    state: live(['controller', 'menu', 'editor'], ['focusKey', 'focusSides']),
    notice, redraw, stopPresent: () => stopPresent(),
  });

  const { reasonOf, refreshToolbar, removeSelection, removeOrRestore, showBusy } = createToolState({
    state: live(['controller', 'mapView', 'focusKey']),
    container, toolbar, pending, veil, manySelected, focusMap,
  });

  const { computeLayout, shownFrames } = createLayout({
    state: live(['controller', 'mapView', 'groupBy', 'focusKey', 'focusSides']),
    collapsedNow,
  });

  // Ein laufendes Ziehen (auf der Karte, aus der Legende) bewertet seine Stelle neu.
  const refreshDrag = () => {
    dragdrop.refresh();
    legend.refresh();
  };
  const { describeValue, describeSet, applyValue, applySet, markValueTarget, forgetValueFailure } = createValues({
    state: live(['controller', 'lastScale']),
    scene, pick, focusMap, refreshDrag, dragKeys,
  });

  const {
    canDrag, dragCount, dragSlot, freeOver, describeDrop, dropNode,
    confirmSwitch, confirmSwitchMany, arranged, resetPosition, resetWholeLayout,
  } = createDrop({
    state: live(['controller', 'mapView', 'lastLayout', 'lastCards', 'groupBy', 'focusKey'], ['focusSides']),
    container, notice, focusMap, dragKeys, dragTop, drawnChildren,
    groupAt, computeLayout, describeValue, describeSet, applyValue, applySet,
  });

  const { cutNow, dropCut, cutVerdict, startCut, pasteVerdict, pasteInto, cutRenamed } = createCutPaste({
    state: live(['controller', 'groupBy'], ['cutKeys']),
    notice, reasonOf, redraw, focusMap, revealNode, confirmSwitch, confirmSwitchMany,
  });

  const {
    startCreate, createByKey, createByButton, startRename, createFrame, startFrameRename, placeEditor,
  } = createEditing({
    state: live(['controller', 'mapView', 'lastCards', 'focusKey', 'groupBy', 'pickedGroup'], ['editor']),
    stage, scene, viewport, notice, focusMap, covered, arranged, manySelected,
  });

  const { showMenu, showFrameMenu } = createMenus({
    state: live(['controller', 'mapView', 'editor', 'groupBy', 'groupCollapsed', 'focusKey'], ['menu']),
    container, focusMap, reasonOf, pick, toggleNode, setFocus, fitMap, arranged,
    resetWholeLayout, startCreate, startRename, createFrame, startFrameRename,
    cutVerdict, startCut, pasteVerdict, pasteInto,
  });

  const { hoverTip } = bindPointer({
    state: live(['controller', 'mapView', 'groupBy', 'menu', 'editor', 'presenting', 'menuByKeyAt']),
    container, stage, svg, scene, locale, focusMap, manySelected, pick, toggleNode, rollupFor,
    setFocus, startRename, startFrameRename, showMenu, showFrameMenu,
  });

  const {
    setFindText, gotoHit, setFilter, reapplyFilter, setShowClosed, queryChanged, matchContext, refreshFilter, updateHints, refreshLimit,
  } = createFindFilter({
    state: live(['controller', 'mapView', 'hits', 'focusKey', 'groupBy'], ['filter', 'keep', 'showClosed', 'findText', 'currentHit']),
    toolbar, notice, queryHits, locale, render: () => render(), persist, showNode, revealNode,
  });

  const measure = createMeasurer(getComputedStyle(container).fontFamily);
  const { render } = createRender({
    state: live(['controller', 'colorBy', 'density', 'legendOpen', 'groupBy', 'filter', 'findText', 'focusKey', 'cutKeys', 'presenting', 'viewportReady'],
      ['mapView', 'lastLayout', 'lastBounds', 'lastCards', 'lastScale', 'lastLegend', 'renders', 'keep', 'hits', 'currentHit', 'highlight',
        'pickedGroup', 'outsideView']),
    view, svg, scene, viewport, toolbar, legend, minimap, pathbar, queryHits, measure, locale,
    stageSize, fitMap, collapsedNow, rollupFor, pick, settleFocus, focusPath, cutNow, dropCut,
    abandonPresent: () => abandonPresent(), computeLayout, shownFrames, matchContext, refreshFilter, updateHints,
  });

  const { setColorBy, setDensity, setGroupBy, toggleHighlight, setLegendOpen, toggleMinimap } = createViewOptions({
    state: live(['controller', 'menu', 'editor'],
      ['colorBy', 'density', 'groupBy', 'groupCollapsed', 'pickedGroup', 'highlight', 'legendOpen', 'minimapOpen']),
    toolbar, minimap, render, redraw, persist, dropCut,
  });

  const {
    toggleDetails, refreshSidebar, setFromPanel, sendComment, commentLost, retryDetails, forgetDetailFailure,
  } = createDetails({
    state: live(['controller', 'lastLayout'], ['detailsChosen']),
    open: detailsOpenFirst, sidebar, toolbar, scene, viewport, notice, locale, covered, persist, pick, revealNode, focusMap,
  });

  const { showHelp } = bindKeyboard({
    state: live(['controller', 'mapView', 'lastLayout', 'focusKey', 'cutKeys', 'findText', 'highlight', 'menu', 'editor'],
      ['pickedGroup', 'menuByKeyAt']),
    container, stage, svg, scene, viewport, toolbar, legend, focusMap, covered, revealNode,
    fitMap, pick, toggleNode, manySelected, drawnChildren, setFocus, createByKey, startRename,
    removeSelection, startCut, cutNow, pasteInto, dropCut, showMenu, toggleDetails, toggleMinimap,
    setFindText, toggleHighlight, redraw,
    save: () => save(),
  });

  const { exportMap } = createExport({
    state: live(['controller', 'focusKey', 'lastBounds', 'lastLayout', 'lastLegend', 'menu', 'editor'], ['exportOptions']),
    container, stage, scene, viewport, toolbar, notice, measure, locale, hoverTip, stageSize, persist,
  });

  // Die Präsentation entsteht erst hier, nach bindStage, bindPointer und bindKeyboard. So bleibt die Reihenfolge, wie sie war:
  //   – Ihre Leiste hängt hinter Hinweisen, Legende, Übersichtsfenster und dem Hinweis unter dem Zeiger an der Fläche.
  //   – Ihr „resize“-Listener am Fenster (merkt das Vollbild) steht hinter dem von bindStage (Höhe der Karte).
  //   – Ihr „keydown“-Listener am Dokument steht hinter dem der Tastenkürzel (bindKeyboard). Er läuft in der
  //     Fangphase trotzdem vor ihm und hält die Kürzel an, solange präsentiert wird.
  // bindStage (fitStep), createFocus (stopPresent) und createRender (abandonPresent) entstehen früher und
  // brauchen sie doch; umgekehrt braucht sie fitHeight und render. Deshalb sind jene drei spät gebunden.
  const { startPresent, stopPresent, abandonPresent, fitStep } = createPresent({
    state: live(['controller', 'mapView', 'lastLayout', 'lastBounds', 'menu', 'editor'], ['presenting', 'presentDepth']),
    container, stage, svg, viewport, toolbar, notice, locale, hoverTip, focusMap, fitHeight,
    persist, render, rollupFor, drawnChildren,
  });

  // Das Speichern entsteht, wo es immer stand: nach der Präsentation, vor dem Ziehen – dort meldet es seinen
  // „beforeunload“-Listener an. Werkzeugleiste, Änderungsliste und bindKeyboard entstehen früher und brauchen es
  // doch; sie bekommen seine Befehle deshalb spät gebunden.
  const {
    save, refreshPending, togglePending, closePending, discardChange, keepMine, takeTheirs, showChange,
    showLost, showWaiting, openPending, revealShown,
  } = createSaving({
    state: live(['controller', 'editor', 'lastLayout', 'focusKey']),
    sidebar, pending, scene, viewport, notice, locale, focusMap, covered,
    revealNode, showNode, withinBranch, setFocus, refreshToolbar, refreshSidebar,
    forgetDetailFailure, forgetValueFailure,
  });

  const { keepDraft, sending, offerDraft, reloadPage } = createDrafts({
    state: live(['controller', 'editor']),
    sidebar, notice, locale, viewId, safeStorage, focusMap, openPending, revealShown,
  });

  const { checkVersion } = createVersionCheck({ state: live(['controller']), notice, bundle: BUNDLE_VERSION, reloadPage });

  const dragdrop = createDragDrop({
    svg, stage, scene, viewport, tip,
    panelAt: (x, y) => legend.at(x, y),
    markValue: (value, ok) => legend.markDrop(value, ok),
    canDrag,
    sourcesOf: dragKeys,
    countFor: dragCount,
    slotAt: dragSlot,
    describe: describeDrop,
    onDrop: dropNode,
    freeOver,
  });

  // Auswahlrahmen: mit Umschalt im Leeren ziehen. Was er berührt, kommt zur Auswahl hinzu.
  createLasso({
    svg, stage, viewport,
    hitTest: lassoHits,
    onPreview: (keys) => scene.markLasso(keys),
    onSelect: addToSelection,
  });

  function onChange(reason) {
    if (reason === 'busy') {
      showBusy();
      showWaiting();
      refreshToolbar();
      refreshPending();
      return;
    }
    showBusy();
    render();
    refreshToolbar();
    refreshPending();
    refreshSidebar();
    refreshLimit(); // ein Speichern kann die Karte über die Ladegrenze gebracht haben
    checkVersion(); // … und Redmine kann inzwischen aktualisiert sein
    if (reason !== 'select') persist();
    if (reason === 'edit') keepDraft();
    if (reason === 'details') refreshDrag(); // was erlaubt ist, steht jetzt fest: laufendes Ziehen neu bewerten
  }

  notice.show('loading', t('loading'));
  let payload;
  try {
    payload = await getJson(container.dataset.dataUrl);
  } catch (error) {
    notice.hide('loading');
    const kind = error instanceof ApiError ? error.kind : 'server';
    notice.show('error', t(`error_${kind}`), 'error');
    return;
  }

  const asking = within(ASK_LIMIT_MS);
  // Auch Daten in unerwarteter Form enden in einer Meldung, nicht im ewigen Laden.
  const { applyUrl, settleUrl } = container.dataset; // ein älterer Server nennt settleUrl nicht: Er kennt die Nachfrage nicht
  try {
    const loaded = createController({
      payload,
      collapsed: view.collapsed,
      showClosed,
      onChange: (reason) => controller && onChange(reason),
      // Ein neuer Stand hat Umzügen das Ziel genommen: sagen, statt sie still fallen zu lassen.
      onLost: (lost) => showLost(lost, controller ?? loaded),
      // Neue Tickets tragen nach dem Speichern ihre Nummer: Der Fokus auf einem solchen Ast zieht mit.
      onRename: (renamed) => {
        focusRenamed(renamed);
        cutRenamed(renamed);
      },
      onSend: () => sending(),
      io: {
        apply: (body, token) => postJson(applyUrl, body, undefined, token),
        ...(settleUrl ? { settle: (body, token) => settleSave(settleUrl, body, token, asking) } : {}),
        load: (options) => getData(container.dataset.dataUrl, options, asking), // { settle: true } beim Nachsehen
        token: () => fetchToken(container.dataset.tokenUrl, asking),
        details: (request) => getDetails(container.dataset.detailsUrl, request, asking),
        comment: (body, token) => postComment(container.dataset.commentUrl, body, token),
      },
    });
    if (view.fresh) for (const key of firstVisitCollapsed(loaded.tree.rootKey, loaded.childrenOf)) loaded.collapsed.add(key);
    await document.fonts?.ready; // Textbreiten erst messen, wenn die Schrift geladen ist
    controller = loaded;
    controller.setGrouped(groupBy != null);
    filter = normalizeFilter(view.filter, payload); // nur was es in dieser Karte gibt
    if (showClosed !== controller.showClosed) controller.setShowClosed(showClosed); // während des Ladens umgeschaltet
    render();
    refreshToolbar();
    refreshSidebar();
    toolbar.setOutput(true);
    notice.hide('loading');
    refreshLimit();
    if (view.zoom == null || focusKey != null || groupBy != null) fitMap(); // ein Ast aus der Adresse und eine Gruppen-Sicht werden immer eingepasst
    else viewport.set(view);
    viewportReady = true;
    if (controller.canEdit || controller.canSaveLayout) offerDraft();
    checkVersion();
  } catch (error) {
    controller = null;
    console.warn('attoWBS:', error);
    notice.hide('loading');
    notice.hide('empty');
    notice.show('error', t('error_server'), 'error');
  }
}

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function boot() {
  const container = document.getElementById('atto-wbs');
  if (container) start(container);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
