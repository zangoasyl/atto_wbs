// Hinweise der Karte zum PNG-Export: dass gerade ein Bild entsteht, und wie ein Export ausging.
//
// Mehrere Exporte können zugleich laufen – der Dialog lässt sich öffnen, während ein großes Bild noch
// rechnet. Gesperrt wird dabei nichts: Ein Export, der beim Rastern hängt, hielte sonst bis zum Neuladen
// jeden weiteren auf (der Abruf der Schriften hat seine eigene Frist: export/fonts.js). Stattdessen wird gezählt:
//   – „… wird erzeugt“ steht, solange irgendein Export läuft.
//   – Jedes Ergebnis, das etwas zu sagen hat (verringerte Auflösung, Fehler), bekommt seinen eigenen
//     Hinweis. Keines nimmt einem laufenden Export seinen Hinweis oder einem anderen Export sein Ergebnis.
//   – Jeder dieser Hinweise nennt seinen Export (exportName): Stehen zwei nebeneinander, etwa zwei Fehler,
//     ist sonst nicht zu sehen, welcher Export gemeint ist.
//   – Der nächste Export räumt weg, was vor seinem Dialog dastand.
import { t } from '../i18n.js';

// Der Name eines Exports für seine Hinweise: Format, Uhrzeit des Starts, Bereich und – beim PNG – die
// Auflösung, in den Worten des Dialogs. „PNG von 14:03:27 (Ganze Karte, dreifach)“
// options: die Wahl aus dem Dialog ({ format, area, scale }). started: Date. locale: die Sprache der Seite.
// Die Uhrzeit hält zwei Exporte mit derselben Wahl auseinander (auf die Sekunde).
export function exportName(options, started, locale) {
  let time;
  try {
    time = started.toLocaleTimeString(locale || undefined, { timeStyle: 'medium' });
  } catch {
    time = started.toLocaleTimeString(undefined, { timeStyle: 'medium' }); // eine Sprachkennung, die der Browser nicht kennt
  }
  const vars = { type: String(options.format).toUpperCase(), time, area: t(`export.area_${options.area}`) };
  return options.format === 'png'
    ? t('export.which_scaled', { ...vars, scale: t(`export.scale_${options.scale}`) })
    : t('export.which', vars);
}

// notice: die Hinweise der Karte (ui/notice.js: show, hide)
// → { begin() → end(), result(which, text, kind), older() → drop() }
export function createExportNotes(notice) {
  let running = 0;           // Exporte, die gerade rechnen
  let count = 0;             // fortlaufende Nummer für die Kennungen der Ergebnisse
  const results = new Set(); // Kennungen der gemeldeten Ergebnisse

  return {
    // Ein Export beginnt zu rechnen. → end(): Er ist zu Ende, gleich wie (zählt nur einmal).
    begin() {
      running += 1;
      notice.show('export-working', t('export.working'), 'info');
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        running -= 1;
        if (running === 0) notice.hide('export-working');
      };
    },
    // Meldet, wie ein Export ausging. which: sein Name (exportName). kind: 'info' | 'error'
    result(which, text, kind) {
      count += 1;
      const id = `export-result-${count}`;
      results.add(id);
      notice.show(id, t('export.result', { which, text }), kind, { closable: true });
    },
    // Merkt sich die Ergebnisse, die jetzt dastehen. → drop(): räumt genau sie weg – nicht, was inzwischen
    // dazugekommen ist (ein Export kann enden, während der Dialog des nächsten offen ist).
    older() {
      const ids = [...results];
      return () => {
        for (const id of ids) {
          results.delete(id);
          notice.hide(id);
        }
      };
    },
  };
}
