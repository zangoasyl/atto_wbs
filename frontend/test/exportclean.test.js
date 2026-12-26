import { test } from 'node:test';
import assert from 'node:assert/strict';
import { xmlSafe, splitColor } from '../src/export/clean.js';
import { neededFaces, fontFaceCss, parseSrc } from '../src/export/fonts.js';

test('xmlSafe entfernt, was in XML 1.0 nicht stehen darf – und sonst nichts', () => {
  assert.equal(xmlSafe('Lager\u000bhalle\u0001 \u000c1'), 'Lagerhalle 1');
  assert.equal(xmlSafe('a\ufffeb\uffffc'), 'abc');
  assert.equal(xmlSafe('Zeile\n\tzwei\r'), 'Zeile\n\tzwei\r');
  assert.equal(xmlSafe('<b>fett</b> & "so" 🚀 äöü ß 日本語'), '<b>fett</b> & "so" 🚀 äöü ß 日本語');
  // Ein einzelnes Surrogat (halbes Emoji) bricht encodeURIComponent und XML; ein ganzes Paar bleibt.
  assert.equal(xmlSafe('halb\ud83d!'), 'halb!');
  assert.equal(xmlSafe('halb\ude80!'), 'halb!');
  assert.equal(xmlSafe('ganz\ud83d\ude80!'), 'ganz🚀!');
  assert.doesNotThrow(() => encodeURIComponent(xmlSafe('x\ud83dy')));
  assert.equal(xmlSafe(null), '');
  assert.equal(xmlSafe(12), '12');
});

test('splitColor trennt die Deckkraft von der Farbe: SVG 1.1 kennt kein rgba()', () => {
  assert.deepEqual(splitColor('rgba(31, 41, 51, 0.12)'), { color: 'rgb(31, 41, 51)', alpha: 0.12 });
  assert.deepEqual(splitColor('rgba(255,255,255,.82)'), { color: 'rgb(255, 255, 255)', alpha: 0.82 });
  assert.deepEqual(splitColor('rgb(31 41 51 / 50%)'), { color: 'rgb(31, 41, 51)', alpha: 0.5 });
  assert.deepEqual(splitColor('rgb(31 41 51 / 0.25)'), { color: 'rgb(31, 41, 51)', alpha: 0.25 });
  assert.deepEqual(splitColor('rgb(31, 41, 51)'), { color: 'rgb(31, 41, 51)', alpha: 1 });
  assert.deepEqual(splitColor('#1f2933'), { color: '#1f2933', alpha: 1 });
  assert.deepEqual(splitColor('rgba(0, 0, 0, 0)'), { color: 'none', alpha: 0 });
  assert.deepEqual(splitColor('transparent'), { color: 'none', alpha: 0 });
  assert.deepEqual(splitColor('none'), { color: 'none', alpha: 1 });
  // Was moderne Farbfunktionen ergeben
  assert.deepEqual(splitColor('color(srgb 1 0.5 0 / 0.4)'), { color: 'rgb(255, 128, 0)', alpha: 0.4 });
  assert.deepEqual(splitColor('color(srgb 0.2 0.4 0.6)'), { color: 'rgb(51, 102, 153)', alpha: 1 });
  // Unbekanntes bleibt, wie es ist
  assert.deepEqual(splitColor('url(#verlauf)'), { color: 'url(#verlauf)', alpha: 1 });
  assert.deepEqual(splitColor(''), { color: 'none', alpha: 1 });
});

const FACES = [
  { family: 'Noto Sans', weight: '400', style: 'normal', url: 'http://x/NotoSans-Regular.woff2', format: 'woff2' },
  { family: 'Noto Sans', weight: '700', style: 'normal', url: 'http://x/NotoSans-Bold.woff2', format: 'woff2' },
  { family: 'Noto Sans', weight: '400', style: 'italic', url: 'http://x/NotoSans-Italic.woff2', format: 'woff2' },
  { family: 'Noto Sans', weight: '700', style: 'italic', url: 'http://x/NotoSans-BoldItalic.woff2', format: 'woff2' },
  { family: 'Andere', weight: '100 900', style: 'normal', url: 'http://x/Andere.woff2', format: 'woff2' },
];
const urls = (faces) => faces.map((face) => face.url.split('/').pop());

test('neededFaces nimmt nur die Schriftschnitte, die das Abbild benutzt', () => {
  const families = '"Noto Sans", sans-serif';
  assert.deepEqual(urls(neededFaces(FACES, [{ families, weight: '400', style: 'normal' }])), ['NotoSans-Regular.woff2']);
  assert.deepEqual(urls(neededFaces(FACES, [
    { families, weight: '400', style: 'normal' }, { families, weight: '600', style: 'normal' }, { families, weight: '400', style: 'normal' },
  ])), ['NotoSans-Regular.woff2', 'NotoSans-Bold.woff2']);
  assert.deepEqual(urls(neededFaces(FACES, [{ families, weight: 'bold', style: 'italic' }])), ['NotoSans-BoldItalic.woff2']);
  assert.deepEqual(urls(neededFaces(FACES, [{ families: 'Andere, "Noto Sans"', weight: '500', style: 'normal' }])), ['Andere.woff2']);
  // Eine Schrift des Systems braucht nichts
  assert.deepEqual(neededFaces(FACES, [{ families: 'Arial, sans-serif', weight: '400', style: 'normal' }]), []);
  assert.deepEqual(neededFaces([], [{ families, weight: '400', style: 'normal' }]), []);
  // Groß- und Kleinschreibung und Anführungszeichen spielen keine Rolle
  assert.deepEqual(urls(neededFaces(FACES, [{ families: "'noto sans'", weight: 'normal', style: 'normal' }])), ['NotoSans-Regular.woff2']);
  // Kursiv ohne passenden Schnitt: der aufrechte derselben Familie
  assert.deepEqual(urls(neededFaces(FACES.slice(0, 2), [{ families, weight: '400', style: 'italic' }])), ['NotoSans-Regular.woff2']);
});

test('parseSrc findet die Adresse der Schriftdatei, am liebsten woff2', () => {
  assert.deepEqual(parseSrc('url("/NotoSans-Regular.woff2") format("woff2")', 'http://host/redmine/assets/application.css'),
    { url: 'http://host/NotoSans-Regular.woff2', format: 'woff2' });
  assert.deepEqual(parseSrc("local('X'), url(fonts/a.woff) format('woff'), url(fonts/a.woff2) format('woff2')", 'http://host/themes/t/stylesheets/application.css'),
    { url: 'http://host/themes/t/stylesheets/fonts/a.woff2', format: 'woff2' });
  assert.deepEqual(parseSrc('url(a.ttf)', 'http://host/css/x.css'), { url: 'http://host/css/a.ttf', format: null });
  assert.equal(parseSrc('local("Arial")', 'http://host/x.css'), null);
  assert.equal(parseSrc('', 'http://host/x.css'), null);
  // Schon eingebettet: bleibt
  assert.deepEqual(parseSrc('url(data:font/woff2;base64,AAAA) format("woff2")', 'http://host/x.css'), { url: 'data:font/woff2;base64,AAAA', format: 'woff2' });
});

test('fontFaceCss schreibt die Regeln mit eingebetteter Datei', () => {
  const css = fontFaceCss([
    { family: 'Noto "Sans"', weight: '700', style: 'normal', format: 'woff2', data: 'data:font/woff2;base64,QUJD' },
    { family: 'Andere', weight: '100 900', style: 'italic', format: null, data: 'data:font/ttf;base64,REVG' },
  ]);
  assert.equal(css, '@font-face{font-family:"Noto \\"Sans\\"";src:url("data:font/woff2;base64,QUJD") format("woff2");font-weight:700;font-style:normal;}'
    + '@font-face{font-family:"Andere";src:url("data:font/ttf;base64,REVG");font-weight:100 900;font-style:italic;}');
  assert.equal(fontFaceCss([]), '');
});
