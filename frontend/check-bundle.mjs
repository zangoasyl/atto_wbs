// Prüft, dass das eingecheckte Bündel dem Quellstand entspricht.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { options, outfile } from './build.mjs';

const result = await build({ ...options, outfile, write: false });
const fresh = result.outputFiles[0].text;
const committed = await readFile(outfile, 'utf8').catch(() => '');
if (fresh !== committed) {
  console.error('assets/javascripts/atto_wbs.js ist nicht aktuell. Bitte "npm run build" ausführen und einchecken.');
  process.exit(1);
}
console.log('Bündel ist aktuell.');
