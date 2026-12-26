// Drucken und PDF: Das Abbild steht als einziges auf der Druckseite, eingepasst auf ein
// Blatt im gewählten Format. „Als PDF speichern“ im Druckdialog macht daraus die PDF-Datei.
import { PAGE_MARGIN, pageBox } from './geometry.js';

let pending = null; // was gerade für den Druck in der Seite hängt: { box, style, onAfter }

// Nimmt die Druckseite wieder aus dem Dokument.
export function cleanupPrint() {
  if (!pending) return;
  window.removeEventListener('afterprint', pending.onAfter);
  pending.box.remove();
  pending.style.remove();
  document.documentElement.classList.remove('wbs-printing');
  pending = null;
}

// svg: das Abbild (export/snapshot.js). Öffnet den Druckdialog des Browsers.
// Aufgeräumt wird nach dem Drucken – auch nach Abbrechen – und vor dem nächsten Druck.
export function printSnapshot(svg, { paper, orientation }) {
  cleanupPrint();
  const page = pageBox(paper, orientation);
  // Das Bild füllt die bedruckbare Fläche und behält dabei sein Seitenverhältnis. Ein Millimeter
  // weniger in der Höhe: Rundungen des Browsers sollen keine zweite, leere Seite erzeugen.
  svg.setAttribute('width', `${page.innerWidth}mm`);
  svg.setAttribute('height', `${page.innerHeight - 1}mm`);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const style = document.createElement('style');
  style.textContent = `@page { size: ${page.width}mm ${page.height}mm; margin: ${PAGE_MARGIN}mm; }`;
  const box = document.createElement('div');
  box.className = 'wbs-print';
  box.append(svg);
  document.head.append(style);
  document.body.append(box);
  document.documentElement.classList.add('wbs-printing');
  const onAfter = () => cleanupPrint();
  pending = { box, style, onAfter };
  window.addEventListener('afterprint', onAfter);
  try {
    window.print();
  } catch (error) {
    // Der Browser druckt nicht (gesperrt, eingebettet ohne Erlaubnis): Die Druckseite soll nicht
    // stehen bleiben – ein späterer gewöhnlicher Druck zeigte sonst dieses Abbild.
    cleanupPrint();
    throw error;
  }
}
