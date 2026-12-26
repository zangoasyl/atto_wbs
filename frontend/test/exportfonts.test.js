import test from 'node:test';
import assert from 'node:assert/strict';
import { embedFonts } from '../src/export/fonts.js';

// Eine Seite mit einer Web-Schrift und ein Abbild, das sie benutzt – so viel, wie embedFonts davon ansieht.
function page(url) {
  const rule = {
    type: 5,
    style: {
      getPropertyValue: (name) => ({ src: `url("${url}") format("woff2")`, 'font-family': '"Karte"', 'font-weight': '400', 'font-style': 'normal' }[name] ?? ''),
    },
  };
  const inserted = [];
  const doc = {
    baseURI: 'http://redmine.test/',
    styleSheets: [{ href: 'http://redmine.test/app.css', cssRules: [rule] }],
    createElementNS: () => ({ textContent: '' }),
  };
  const text = { textContent: 'Ticket', parentNode: null, getAttribute: (name) => (name === 'font-family' ? 'Karte, sans-serif' : null) };
  const svg = { firstChild: null, querySelectorAll: () => [text], insertBefore: (node) => inserted.push(node) };
  return { doc, svg, inserted };
}

const settled = (promise, ms) => Promise.race([promise.then((value) => ({ value })), new Promise((resolve) => { setTimeout(() => resolve('läuft noch'), ms); })]);

test('Schriften einbetten: Antwortet der Abruf einer Schriftdatei nicht, geht der Export nach einer Frist ohne sie weiter', async () => {
  const { doc, svg, inserted } = page('http://redmine.test/fonts/haengt-1.woff2');
  const fetchNever = () => new Promise(() => {});
  const outcome = await settled(embedFonts(svg, doc, fetchNever, { patience: 20 }), 1000);
  assert.deepEqual(outcome, { value: 0 }, 'kein Schnitt eingebettet – es gilt die Schrift des Rechners');
  assert.equal(inserted.length, 0);
});

test('Schriften einbetten: Ein hängender Abruf hält den nächsten Export nicht auf – der versucht es neu', async () => {
  const { doc, svg } = page('http://redmine.test/fonts/haengt-2.woff2');
  let calls = 0;
  const signals = [];
  const fetchNever = (url, options) => {
    calls += 1;
    signals.push(options?.signal);
    return new Promise(() => {});
  };
  const first = embedFonts(svg, doc, fetchNever, { patience: 20 });
  assert.deepEqual(await settled(first, 1000), { value: 0 });
  assert.equal(signals[0]?.aborted, true, 'der liegen gebliebene Abruf wird abgebrochen');
  const second = embedFonts(page('http://redmine.test/fonts/haengt-2.woff2').svg, doc, fetchNever, { patience: 20 });
  assert.deepEqual(await settled(second, 1000), { value: 0 });
  assert.equal(calls, 2, 'der zweite Export wartet nicht auf den Abruf des ersten');
});

test('Schriften einbetten: Scheitert der Abruf sofort, braucht es keine Frist', async () => {
  const { doc, svg } = page('http://redmine.test/fonts/fehlt.woff2');
  const started = Date.now();
  const outcome = await settled(embedFonts(svg, doc, () => Promise.resolve({ ok: false, status: 404 }), { patience: 5000 }), 1000);
  assert.deepEqual(outcome, { value: 0 });
  assert.ok(Date.now() - started < 1000);
});
