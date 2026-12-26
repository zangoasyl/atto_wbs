// Bündelt frontend/src zu einer Datei, die Redmine ohne Build-Schritt ausliefert.
// Aufruf: npm run build
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Die Fassung des Plugins, wie sie der Server nennt: Weichen beide ab, bittet die Karte, die Seite neu zu laden
// (frontend/src/app/version.js). Wer die Nummer ändert, baut das Bündel neu – sonst scheitert check-bundle.mjs.
export const version = readFileSync(path.join(root, 'lib/atto_wbs.rb'), 'utf8').match(/^\s*VERSION = '([^']+)'/m)?.[1];
if (!version) throw new Error("lib/atto_wbs.rb nennt keine VERSION = '…'");

export const outfile = path.join(root, 'assets/javascripts/atto_wbs.js');

export const options = {
  entryPoints: [path.join(root, 'frontend/src/main.js')],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: false, // lesbar lassen: das Bündel ist eingecheckt, Unterschiede sollen prüfbar sein
  charset: 'utf8',
  define: { 'globalThis.ATTO_WBS_VERSION': JSON.stringify(version) },
  legalComments: 'none',
  banner: { js: '/* attoWBS – erzeugt mit "npm run build" aus frontend/src. Nicht von Hand ändern. */' },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await build({ ...options, outfile });
  console.log(`geschrieben: ${path.relative(root, outfile)}`);
}
