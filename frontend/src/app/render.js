// Zeichnet die Karte: bestimmt die Sicht (Hierarchie, Ast im Fokus, „nur Treffer“, Gruppen-Sicht), ordnet
// sie an und reicht der Zeichnung, der Legende, der Pfadleiste, dem Übersichtsfenster und den Leisten, was
// sie zeigen sollen. Hält dabei die Auswahl bei dem, was dasteht.
//
// createRender({ state, view, svg, scene, viewport, toolbar, legend, minimap, pathbar, queryHits, measure, locale,
//                stageSize, fitMap, collapsedNow, rollupFor, pick, settleFocus, focusPath, cutNow, dropCut,
//                abandonPresent, computeLayout, shownFrames, matchContext, refreshFilter, updateHints }) →
//   render()   zeichnet neu
// state: liest controller, colorBy, density, legendOpen, groupBy, filter, findText, focusKey, cutKeys, presenting,
//   viewportReady; schreibt mapView, lastLayout, lastBounds, lastCards, lastScale, lastLegend, renders, keep, hits,
//   currentHit, highlight, pickedGroup, outsideView
// view: der Stand, mit dem die Seite geladen wurde (für den Ausschnitt, bevor der gemerkte gesetzt ist).
// abandonPresent(): beendet eine Präsentation, deren Schritt nicht mehr dasteht, und sagt es → der Ausschnitt von davor.
import { t } from '../i18n.js';
import { boundsWithFrames, countBelow, drawnAncestor, keysBelow, shownIssues, warningTotals } from '../model/drawn.js';
import { isActive, matches, nextKeep, searchHits } from '../model/filter.js';
import { projectName } from '../model/names.js';
import { groupView, isGroupKey } from '../model/regroup.js';
import { depthOf, foreignProject } from '../model/tree.js';
import { buildView, shownSelection } from '../model/viewtree.js';
import { WARNING_RULES, warningsBelow } from '../model/warnings.js';
import { colorScale, countByEntry } from '../view/coloring.js';
import { BRANCH_COLORS } from '../view/decor.js';
import { FRAME_LABEL_H, frameLabel, frameRects } from '../view/frames.js';
import { createCardCache } from '../view/nodecard.js';
import { nodeId, toggleReach } from '../view/scene.js';
import { extParentText } from '../view/summary.js';
import { viewSwitch } from '../view/viewport.js';

export function createRender({
  state, view, svg, scene, viewport, toolbar, legend, minimap, pathbar, queryHits, measure, locale,
  stageSize, fitMap, collapsedNow, rollupFor, pick, settleFocus, focusPath, cutNow, dropCut,
  abandonPresent, computeLayout, shownFrames, matchContext, refreshFilter, updateHints,
}) {
  const cardCache = createCardCache(measure);
  const colorMemory = {};  // welche Farbe Zuständige und Versionen in dieser Sitzung haben
  let groupShown = null;   // wonach die letzte Zeichnung gruppiert war
  let fitPending = false;  // nach dem nächsten Zeichnen: Ausschnitt an den neuen Fokus anpassen
  let restoreView = null;  // … und zwar auf diesen (zurück in der ganzen Karte), sonst einpassen

  // Zeichnet die Karte neu. Die Schritte stehen darunter, in der Reihenfolge, in der sie gebraucht werden.
  function render() {
    state.renders += 1;
    const { tree } = state.controller;
    const { base, context } = settleView(tree);
    const collapsed = collapsedNow();
    const kidsOf = state.mapView.kidsOf;
    // Die Farbskala gilt für alle gezeigten Tickets, auch die in zugeklappten Ästen.
    const shown = shownIssues(state.mapView);
    const scale = colorScale(state.colorBy, state.controller.payload, shown, colorMemory);
    const warnings = state.controller.warnings();
    // Die Legende zählt die Warnungen der Tickets, die die Karte zeigt (Fokus, „nur Treffer“).
    const { totals: warnTotals, count: warnCount } = warningTotals(state.mapView, warnings.byNode);
    const warnRule = settleHighlight(scale, warnTotals);
    const { cards, cardOf } = cardsFor(tree, scale, warnings);
    const layout = computeLayout(cardOf);
    if (keepSelectionDrawn(tree, layout)) return; // zeichnet neu
    const selection = state.controller.selection;

    const expandable = new Set();
    const hiddenCounts = new Map();
    for (const key of layout.boxes.keys()) {
      if (key === state.mapView.rootKey) continue;
      if (kidsOf(key).length) expandable.add(key);
      if (collapsed.has(key)) hiddenCounts.set(key, countBelow(state.mapView, key));
    }
    // Die Mitte der Sicht ist nie zugeklappt, auch wenn der Knoten es in der ganzen Karte ist.
    const collapsedDrawn = collapsed.has(state.mapView.rootKey) ? new Set([...collapsed].filter((key) => key !== state.mapView.rootKey)) : collapsed;
    const rootDepth = depthOf(tree, state.mapView.rootKey);
    // Suche: Treffer in der ganzen Sicht, auch in zugeklappten Ästen.
    state.hits = searchHits(state.mapView, state.findText);
    if (state.currentHit != null && !state.hits.includes(state.currentHit)) state.currentHit = null;
    const hitSet = new Set(state.hits);
    const searching = state.findText.trim() !== '';
    toolbar.find.setCount(state.currentHit == null ? 0 : state.hits.indexOf(state.currentHit) + 1, state.hits.length);
    if (state.cutKeys.size && !cutNow().length) dropCut(); // die vorgemerkten Tickets gibt es nicht mehr
    let dimmed = dimmedFor({ layout, cards, warnings, warnRule, hitSet, searching, context });
    // Präsentation: Steht ein Schritt nicht mehr da (die Karte zeigt inzwischen anderes), endet sie.
    // Sonst tritt zurück, was nicht zum gezeigten Ast gehört.
    if (state.presenting && state.presenting.steps.some((key) => !layout.boxes.has(key))) viewport.set(abandonPresent());
    if (state.presenting?.branch) {
      dimmed = dimmed ?? new Set();
      for (const key of layout.boxes.keys()) if (!state.presenting.branch.has(key)) dimmed.add(key);
    }
    refreshFilter(base, context);
    showLegend(scale, shown, warnTotals, warnCount);
    const chosenNow = new Set(state.pickedGroup ? [state.pickedGroup] : state.controller.selected);
    // An einem zugeklappten Ast (oder einer Gruppe) steht, wie viele der Tickets darunter eine Warnung
    // tragen – gezählt wird, was die Karte zeigt.
    const warnBelow = warningsBelow(state.mapView, warnings.byNode);
    const { frameShapes, frameNames } = framesFor(layout, { kidsOf, expandable, collapsedDrawn, hiddenCounts, warnBelow });
    // Die Beschriftung eines Rahmens ragt über seine obere Kante hinaus.
    const bounds = boundsWithFrames(layout.bounds, frameShapes, FRAME_LABEL_H);
    scene.render({
      boxes: layout.boxes,
      frames: frameShapes,
      frameNames,
      // In der Hierarchie tragen die Linien die Farbe ihres Asts; eine Gruppen-Sicht kennt keine Äste.
      links: state.groupBy ? layout.links : layout.links.map((link) => {
        const color = BRANCH_COLORS[state.controller.branchColorOf(link.to)];
        return color ? { ...link, color } : link;
      }),
      cards,
      collapsedKeys: collapsedDrawn,
      hiddenCounts,
      expandable,
      selected: chosenNow,
      dimmed,
      cut: state.cutKeys.size ? new Set(cutNow()) : null,
      hits: hitSet,
      currentHit: state.currentHit,
      warnBelow,
      // Die Mitte der Sicht ist Ebene 1; in einer Gruppen-Sicht folgen die Gruppen und darunter die Tickets.
      levelOf: state.groupBy
        ? (key) => (key === state.mapView.rootKey ? 1 : isGroupKey(key) ? 2 : 3)
        : (key) => depthOf(tree, key) - rootDepth + 1,
      // Astfarben zeigt nur die Hierarchie; dort nennt der Knoten, der eine trägt, sie auch der Hilfstechnik.
      branchOf: state.groupBy ? null : (key) => state.controller.decorOf(key).color ?? null,
      labels: {
        expand: t('expand'), collapse: t('collapse'), free: t('free_mark'),
        icon: (name) => t(`decor.icon_names.${name}`),
        branch: (name) => t('decor.color_named', { color: t(`decor.colors.${name}`) }),
        frame: t('frame.unnamed'), frames: (names) => t('frame.member_of', { names }),
        warnings: (count) => t(count === 1 ? 'warn.count_one' : 'warn.count', { count }),
        warnBelow: (count) => t(count === 1 ? 'warn.below_one' : 'warn.below', { count }),
        ext: ({ id, omitted }) => extParentText(id, omitted, t),
      },
    });
    // Hilfstechnik erfährt über die Fläche, welcher Knoten gerade gewählt ist.
    const active = state.pickedGroup ?? selection;
    if (active && layout.boxes.has(active)) svg.setAttribute('aria-activedescendant', nodeId(active));
    else svg.removeAttribute('aria-activedescendant');
    state.lastBounds = bounds;
    state.lastCards = cards;
    state.lastLayout = layout;
    // Gruppen sind keine Tickets: Stehen nur sie um die Mitte, ist die Karte so leer wie ohne sie.
    updateHints(state.groupBy ? state.mapView.keys().filter((key) => !isGroupKey(key)).length : layout.boxes.size);
    pathbar.render(focusPath());
    minimap.render({
      boxes: layout.boxes, bounds, selected: chosenNow,
      // Tickets in ihrer Farbe (blass, was zurücktritt), Projekte in der Farbe der Karte.
      colorOf: (key) => {
        const card = cards.get(key);
        if (card.kind !== 'issue') return '#2f6690';
        return dimmed?.has(key) ? '#cfd6dd' : card.barColor ?? '#8793a0';
      },
    });
    minimap.setView(viewport.get(), stageSize());
    // Beim Betreten eines Asts einpassen; zurück in der ganzen Karte gilt wieder der Ausschnitt von vorher.
    if (fitPending) {
      fitPending = false;
      if (restoreView) viewport.set(restoreView);
      else fitMap();
      restoreView = null;
    }
  }

  // Bestimmt die Sicht dieser Zeichnung – was die Karte zeigt (state.mapView). → { base, context }
  //   base: die Sicht ohne „nur Treffer“ und ohne Gruppen: was es zu filtern gibt
  //   context: woran sich bemisst, was zum Filter passt
  function settleView(tree) {
    // Die Treffer der gewählten Abfrage: beim Wählen und wieder, wenn die Karte neue Tickets geladen hat.
    // Wird sie abgewählt oder gewechselt, zählt eine Antwort, die noch unterwegs ist, nicht mehr.
    queryHits.choose(state.filter.query);
    queryHits.ensure(state.controller.payload.issues);
    const context = matchContext();
    const whole = buildView({ tree, childrenOf: state.controller.childrenOf });
    // „Nur Treffer“: beim Anwenden bestimmt, danach nur erweitert (model/filter.js).
    state.keep = nextKeep(state.keep, { filter: state.filter, base: whole, nodes: tree.nodes, context });
    // Fokus: der gewünschte Ast – sonst der nächste sichtbare darüber, sonst die ganze Karte.
    const focusBefore = settleFocus(tree, whole);
    // Ein Ast und eine Gruppen-Sicht werden eingepasst. Der Ausschnitt der ganzen Karte in der
    // Hierarchie bleibt gemerkt, bis sie wieder gezeigt wird (view/viewport.js).
    const switched = viewSwitch({ focus: focusBefore, group: groupShown }, { focus: state.focusKey, group: state.groupBy }, {
      outside: state.outsideView,
      current: state.viewportReady ? viewport.get() : view.zoom == null ? null : { zoom: view.zoom, panX: view.panX, panY: view.panY },
    });
    if (switched) {
      fitPending = true;
      state.outsideView = switched.outside;
      restoreView = switched.restore;
      groupShown = state.groupBy;
    }
    const base = state.focusKey == null ? whole : buildView({ tree, childrenOf: state.controller.childrenOf, focusKey: state.focusKey });
    state.mapView = state.keep ? buildView({ tree, childrenOf: state.controller.childrenOf, focusKey: state.focusKey, keep: state.keep.set }) : base;
    if (state.groupBy) {
      // Gruppiert werden die Tickets, die die Hierarchie gerade zeigte (Fokus, Erledigte) – unter
      // „nur Treffer“ nur die Treffer, ohne die Tickets, die dort bloß den Weg zu ihnen zeigen.
      const shownNow = state.mapView;
      const members = shownNow.keys().filter((key) => key !== shownNow.rootKey
        && shownNow.node(key).kind === 'issue' && (!state.keep || state.keep.set.has(key)));
      state.mapView = groupView({ tree, issues: members, field: state.groupBy, payload: state.controller.payload, t, rootKey: shownNow.rootKey });
    }
    if (state.pickedGroup && (state.controller.selection || !state.mapView.has(state.pickedGroup))) state.pickedGroup = null;
    return { base, context };
  }

  // Die Hervorhebung gilt nur, solange es ihren Eintrag in der Legende gibt; sonst endet sie hier.
  // → die Warnregel, die beim Aufruf hervorgehoben war (null: keine Warnregel). Ob noch etwas hervorgehoben
  //   ist, sagt state.highlight.
  function settleHighlight(scale, warnTotals) {
    const warnRule = String(state.highlight).startsWith('warn:') ? state.highlight.slice(5) : null;
    if (warnRule != null) {
      if (!(warnTotals[warnRule] > 0)) state.highlight = null; // die letzte Warnung dieser Art ist weg
    } else if (state.highlight != null && !scale.entries.some((entry) => entry.key === state.highlight)) {
      state.highlight = null;
    }
    return warnRule;
  }

  // Die Karten der Knoten; neu gemessen wird nur, woran sich seit der letzten Zeichnung etwas geändert hat
  // (view/nodecard.js). → { cards: Map der Karten dieser Zeichnung – sie füllt sich, wo cardOf(key) fragt –, cardOf }
  function cardsFor(tree, scale, warnings) {
    const sums = new Map(); // die Summen einer Gruppen-Sicht, je Zeichnung einmal gerechnet
    const rootNode = state.mapView.node(state.mapView.rootKey);
    const homeProject = rootNode.kind === 'project' ? rootNode.id : rootNode.data.project_id ?? null;
    const lookups = {
      statuses: state.controller.payload.statuses,
      scale,
      density: state.density,
      locale,
      users: state.controller.payload.users,
      rollupOf: !state.groupBy ? state.controller.rollupOf : (key) => {
        if (!sums.has(key)) sums.set(key, rollupFor(key));
        return sums.get(key);
      },
      warningsOf: (key) => warnings.byNode.get(key) ?? [],
      iconsOf: (key) => (isGroupKey(key) ? [] : state.controller.decorOf(key).icons),
      // Ein Ticket unter einem Knoten eines anderen Projekts nennt sein Projekt. In einer Gruppen-Sicht
      // fehlen die Projektknoten: Dort nennt es jedes Ticket, das nicht zum Projekt der Mitte gehört.
      labelOf: (node) => {
        const id = state.groupBy
          ? (node.data.project_id != null && node.data.project_id !== homeProject ? node.data.project_id : null)
          : foreignProject(tree, node.key);
        return id == null ? null : projectName(state.controller.payload, id) || null;
      },
    };
    const cards = new Map();
    cardCache.begin(lookups);
    const cardOf = (key) => {
      let card = cards.get(key);
      if (!card) {
        card = cardCache.get(state.mapView.node(key), lookups);
        cards.set(key, card);
      }
      return card;
    };
    return { cards, cardOf };
  }

  // Hält die Auswahl bei dem, was dasteht. → true, wenn dafür neu gewählt wurde (das zeichnet neu)
  function keepSelectionDrawn(tree, layout) {
    // Gewählt bleibt nur, was dasteht: Aus einer Mehrfachauswahl fällt heraus, was
    // der Filter, ein zugeklappter Ast oder „Erledigte zeigen“ wegnimmt – sonst
    // träfen Löschen, Ziehen und das Menü Tickets, die niemand sieht.
    const narrowed = shownSelection(state.controller.selected, state.controller.selection, (key) => layout.boxes.has(key));
    if (narrowed) {
      if (layout.boxes.has(narrowed.primary)) state.controller.selectMany(narrowed.keys, narrowed.primary);
      else state.controller.select(narrowed.primary);
      return true; // zeichnet neu
    }

    // Die Auswahl bleibt sichtbar: Verschwindet der gewählte Knoten in einem
    // zugeklappten Ast, wandert sie zum nächsten sichtbaren Vorfahren.
    const selection = state.controller.selection;
    if (selection && !layout.boxes.has(selection)) {
      pick(drawnAncestor(selection, { drawn: (key) => layout.boxes.has(key), view: state.mapView, nodes: tree.nodes })); // zeichnet neu
      return true;
    }
    return false;
  }

  // Zurücktreten: Legende, Suche und Filter überlagern sich – blass ist ein Ticket,
  // sobald eines davon es verlangt.
  // → Set der Schlüssel, die blass gezeichnet werden, oder null (nichts tritt zurück)
  function dimmedFor({ layout, cards, warnings, warnRule, hitSet, searching, context }) {
    const filtering = isActive(state.filter);
    let dimmed = null;
    if (state.highlight != null || searching || filtering) {
      dimmed = new Set();
      const picked = warnRule != null
        ? (key) => warnings.byNode.get(key)?.includes(warnRule) === true
        : (key) => cards.get(key).colorKey === state.highlight;
      for (const key of layout.boxes.keys()) {
        const node = state.mapView.node(key);
        if (node.kind !== 'issue') continue;
        if ((state.highlight != null && !picked(key)) || (searching && !hitSet.has(key)) || (filtering && !matches(node, state.filter, context))) dimmed.add(key);
      }
    }
    return dimmed;
  }

  // Zeigt die Legende und merkt sich, was sie zeigt (für den Export und für das Ziehen ihrer Einträge).
  function showLegend(scale, shown, warnTotals, warnCount) {
    const counts = countByEntry(scale, shown);
    legend.element.hidden = false;
    const legendModel = {
      title: t(`fields.${scale.mode}`),
      entries: scale.entries.map((entry) => ({
        key: entry.key, label: entry.label ?? t('legend_none'), color: entry.color, count: counts.get(entry.key) ?? 0,
      })),
      highlight: state.highlight,
      open: state.legendOpen,
      warnings: WARNING_RULES.filter((rule) => warnTotals[rule] > 0)
        .map((rule) => ({ key: `warn:${rule}`, label: t(`warn.short.${rule}`), count: warnTotals[rule] })),
      warningCount: warnCount,
    };
    legend.render(legendModel);
    state.lastLegend = { ...legendModel, warningsTitle: t('warn.title') };
    state.lastScale = scale;
  }

  // Rahmen um das, was von ihren Knoten gezeichnet ist. → { frameShapes, frameNames: Map Knoten → Beschriftungen }
  function framesFor(layout, { kidsOf, expandable, collapsedDrawn, hiddenCounts, warnBelow }) {
    const frameList = shownFrames();
    const frameNames = new Map();
    let frameShapes = [];
    if (frameList.length) {
      const reachOf = (key) => (expandable.has(key)
        ? toggleReach({ collapsed: collapsedDrawn.has(key), hidden: hiddenCounts.get(key) || 0, warn: collapsedDrawn.has(key) ? warnBelow?.get(key) || 0 : 0 })
        : 0);
      frameShapes = frameRects(frameList, { boxes: layout.boxes, descendantsOf: (key) => keysBelow(kidsOf, key), reachOf })
        .map((rect) => ({ ...rect, color: BRANCH_COLORS[rect.color] ?? BRANCH_COLORS.grey, ...frameLabel(rect, measure) }));
      for (const frame of frameList) {
        for (const key of frame.nodes) {
          if (!frameNames.has(key)) frameNames.set(key, []);
          frameNames.get(key).push(frame.label || t('frame.unnamed'));
        }
      }
    }
    return { frameShapes, frameNames };
  }

  return { render };
}
