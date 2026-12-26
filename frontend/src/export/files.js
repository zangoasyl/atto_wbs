// Dateien aus dem Abbild: PNG über ein Canvas, und das Herunterladen.

// Safari und Firefox melden ein SVG-Bild als geladen, bevor eine darin eingebettete Schrift bereit ist.
const FONT_WAIT = 120; // Millisekunden

// Gibt den Speicher einer Zeichenfläche sofort frei. Safari zählt den Speicher aller Zeichenflächen
// einer Seite zusammen und räumt ihn erst spät weg – nach einigen großen Bildern entstünde keines mehr.
function release(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

// Zeichnet den Text einer SVG-Datei in ein PNG der Größe width × height (Pixel).
// Das SVG kommt als data:-Adresse ins Bild: So gilt das Canvas in jedem Browser als unbedenklich.
export function rasterize(svgText, width, height) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = async () => {
      const canvas = document.createElement('canvas');
      try {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('canvas');
        const draw = () => {
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, width, height);
          context.drawImage(image, 0, 0, width, height);
        };
        draw();
        if (svgText.includes('@font-face')) {
          // Das erste Zeichnen stößt das Laden der Schrift an; das zweite zeichnet mit ihr.
          await image.decode?.().catch(() => {});
          await new Promise((done) => { setTimeout(done, FONT_WAIT); });
          draw();
        }
        canvas.toBlob((blob) => {
          release(canvas);
          if (blob) resolve(blob);
          else reject(new Error('png'));
        }, 'image/png');
      } catch (error) {
        release(canvas); // auch wenn es scheitert – gerade vor einem zweiten Anlauf zählt der Speicher
        reject(error);
      }
    };
    image.onerror = () => reject(new Error('image'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  });
}

// Bietet den Inhalt als Datei zum Herunterladen an.
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000); // der Browser braucht die Adresse noch einen Augenblick
}
