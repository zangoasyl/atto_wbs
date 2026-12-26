// Export und Druck: das Abbild der Karte als SVG, PNG oder über den Druckdialog (PDF) – nach den Einstellungen
// aus dem Export-Dialog, mit Titel, Datum und Legende. Die Geometrie und das Abbild selbst liegen unter export/.
//
// createExport({ state, container, stage, scene, viewport, toolbar, notice, measure, locale, hoverTip, stageSize,
//                persist }) →
//   exportMap()   fragt im Dialog, was gewünscht ist, und erzeugt es
// state: liest controller, focusKey, lastBounds, lastLayout, lastLegend, menu, editor; schreibt exportOptions
// measure: misst Textbreiten (view/measure.js). hoverTip: der Hinweis unter dem Zeiger; er weicht dem Dialog.
// persist(): merkt sich die Ansicht – hier die letzte Wahl im Dialog.
import { download, rasterize } from '../export/files.js';
import { embedFonts } from '../export/fonts.js';
import { SAFE_PIXELS, composePage, fileName, legendBlock, mapArea, pngScale, reducedHint, viewArea } from '../export/geometry.js';
import { createExportNotes, exportName } from '../export/notes.js';
import { printSnapshot } from '../export/print.js';
import { buildSnapshot, serializeSvg } from '../export/snapshot.js';
import { t } from '../i18n.js';
import { titleOf } from '../model/names.js';
import { openExportDialog } from '../ui/exportdialog.js';
import { formatDay } from '../view/summary.js';

export function createExport({
  state, container, stage, scene, viewport, toolbar, notice, measure, locale, hoverTip, stageSize, persist,
}) {
  // Titel des Abbilds: das Projekt der Karte, im Fokus dahinter der Ast.
  function exportTitle() {
    const { tree } = state.controller;
    const name = titleOf(tree.nodes.get(tree.rootKey)).trim();
    return state.focusKey == null ? name : `${name} – ${titleOf(tree.nodes.get(state.focusKey)).trim()}`;
  }

  // Was gezeichnet ist, in Koordinaten der Karte – samt Klappknöpfen und Rahmen, die über die Knoten hinausragen.
  function drawnBounds() {
    try {
      const box = scene.layer.getBBox();
      if (box.width > 0 && box.height > 0) return { x: box.x, y: box.y, w: box.width, h: box.height };
    } catch {
      // nicht gezeichnet (Fläche ohne Größe): die berechnete Ausdehnung reicht
    }
    return state.lastBounds;
  }

  // Das Abbild der Karte nach den gewählten Einstellungen. → { svg, page }
  function snapshotOf(options) {
    const size = stageSize();
    const area = options.area === 'view'
      ? viewArea(viewport.get(), { width: size.w, height: size.h })
      : mapArea(drawnBounds());
    const page = composePage({
      area,
      title: options.title ? exportTitle() : '',
      date: options.date ? formatDay(state.controller.payload.today ?? null, locale) : '',
      legend: options.legend && state.lastLegend ? legendBlock(state.lastLegend, measure) : null,
    }, measure);
    return {
      page,
      svg: buildSnapshot({
        layer: scene.layer, area, page,
        // Der Ausschnitt enthält nur, was in ihm liegt; die SVG-Datei hält ihre Textbreiten fest.
        crop: options.area === 'view' ? stage.getBoundingClientRect() : null,
        measure: options.format === 'svg' ? measure : null,
      }),
    };
  }

  // „… wird erzeugt“ und die Ergebnisse der PNG-Exporte: Es können mehrere zugleich laufen (export/notes.js).
  const exportNotes = createExportNotes(notice);

  // which: der Name dieses Exports für seine Hinweise (exportName)
  async function runExport(options, which) {
    const { svg, page } = snapshotOf(options);
    if (options.format === 'pdf') {
      printSnapshot(svg, options); // der Druckdialog des Browsers; „Als PDF speichern“ macht die Datei
      return;
    }
    const root = state.controller.tree.nodes.get(state.controller.tree.rootKey);
    const identifier = state.controller.payload.projects.find((project) => project.id === root.id)?.identifier;
    const name = (ext) => fileName(identifier, state.controller.payload.today, ext);
    if (options.format === 'svg') {
      download(new Blob([serializeSvg(svg)], { type: 'image/svg+xml;charset=utf-8' }), name('svg'));
      return;
    }
    // PNG: Ein großes Bild braucht ein paar Sekunden – die Karte sagt, dass sie daran arbeitet, …
    const ended = exportNotes.begin();
    let image;
    try {
      await new Promise((painted) => { requestAnimationFrame(() => setTimeout(painted, 0)); }); // der Hinweis soll dastehen, bevor gerechnet wird
      // … mit der Schrift der Karte, auch wo der Rechner sie nicht hat …
      await embedFonts(svg);
      // … und so groß wie gewünscht – oder so groß, wie ein Bild sein darf.
      const draw = (maxPixels) => {
        const { scale, reduced } = pngScale(page.width, page.height, options.scale, maxPixels);
        const width = Math.max(1, Math.round(page.width * scale));
        const height = Math.max(1, Math.round(page.height * scale));
        return rasterize(serializeSvg(svg, { width, height }), width, height).then((blob) => ({ blob, scale, reduced }));
      };
      try {
        image = await draw();
      } catch (error) {
        // Manche Browser und Geräte schaffen so große Bilder nicht: ein zweiter Anlauf mit kleinerer Fläche.
        if (pngScale(page.width, page.height, options.scale, SAFE_PIXELS).scale >= pngScale(page.width, page.height, options.scale).scale) throw error;
        image = await draw(SAFE_PIXELS);
      }
    } finally {
      ended(); // gelungen oder nicht: Dieser Export rechnet nicht mehr
    }
    download(image.blob, name('png'));
    if (image.reduced) {
      const hint = reducedHint(image.scale, options.scale);
      exportNotes.result(which, t(hint.key, hint.vars), 'info');
    }
  }

  async function exportMap() {
    if (!state.controller || !state.lastLayout) return;
    state.menu?.close();
    state.editor?.commit();
    hoverTip.hide();
    const dropOlder = exportNotes.older(); // die Ergebnisse früherer Exporte, wie sie vor dem Dialog dastehen
    const chosen = await openExportDialog({ parent: container, options: state.exportOptions });
    toolbar.focusOutput('export');
    if (!chosen || !state.controller || !state.lastLayout) return;
    state.exportOptions = chosen;
    persist();
    dropOlder();
    // Was dieser Export zu melden hat, trägt seinen Namen: Mehrere können zugleich laufen und enden.
    const which = exportName(chosen, new Date(), locale);
    try {
      await runExport(chosen, which);
    } catch (error) {
      console.warn('attoWBS:', error);
      exportNotes.result(which, t('export.failed'), 'error');
    }
  }

  return { exportMap };
}
