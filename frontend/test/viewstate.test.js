import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadViewState, saveViewState } from '../src/state/viewstate.js';

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (key) => (key in data ? data[key] : null), setItem: (key, value) => { data[key] = String(value); } };
}

const EXPORT = { format: 'png', area: 'all', scale: 2, paper: 'a4', orientation: 'landscape', legend: true, title: true, date: true };
const DEFAULTS = { collapsed: [], showClosed: false, zoom: null, panX: 0, panY: 0, colorBy: 'status_id', legendOpen: true, detailsOpen: null, density: 'standard', minimapOpen: true, filter: null, groupBy: null, export: EXPORT, presentDepth: 1, fresh: true };

test('leerer Speicher → Vorgaben, als erster Besuch markiert', () => {
  assert.deepEqual(loadViewState(fakeStorage(), '2:p1'), DEFAULTS);
});

test('gespeicherter Stand wird gelesen', () => {
  const storage = fakeStorage();
  const state = { collapsed: ['i5'], showClosed: true, zoom: 0.5, panX: 10, panY: -20, colorBy: 'assigned_to_id', legendOpen: false, detailsOpen: false, density: 'compact', minimapOpen: false,
    filter: { assignee: 'me', mode: 'only' }, groupBy: 'status_id',
    export: { format: 'pdf', area: 'view', scale: 3, paper: 'a3', orientation: 'portrait', legend: false, title: true, date: false }, presentDepth: 3, fresh: false };
  saveViewState(storage, '2:p1', state);
  assert.deepEqual(loadViewState(storage, '2:p1'), state);
});

test('schreibt unter dem Schlüssel attoWbs:<Person>:<Projekt>', () => {
  const storage = fakeStorage();
  saveViewState(storage, '2:p1', DEFAULTS);
  assert.deepEqual(Object.keys(storage.data), ['attoWbs:2:p1']);
});

test('Stände verschiedener Projekte bleiben getrennt', () => {
  const storage = fakeStorage();
  saveViewState(storage, '2:p1', { ...DEFAULTS, collapsed: ['i1'] });
  assert.deepEqual(loadViewState(storage, '2:p2'), DEFAULTS);
});

test('kaputtes JSON → Vorgaben', () => {
  assert.deepEqual(loadViewState(fakeStorage({ 'attoWbs:2:p1': '{oops' }), '2:p1'), DEFAULTS);
});

test('unbrauchbare Werte werden durch Vorgaben ersetzt', () => {
  const stored = JSON.stringify({ collapsed: 'x', showClosed: 'ja', zoom: 'groß', panX: null, panY: 7 });
  assert.deepEqual(loadViewState(fakeStorage({ 'attoWbs:2:p1': stored }), '2:p1'),
    { ...DEFAULTS, panY: 7, fresh: false });
});

test('gesperrter Speicher wirft nicht', () => {
  const locked = { getItem() { throw new Error('gesperrt'); }, setItem() { throw new Error('gesperrt'); } };
  assert.deepEqual(loadViewState(locked, '2:p1'), DEFAULTS);
  assert.doesNotThrow(() => saveViewState(locked, '2:p1', DEFAULTS));
});

test('fehlender Speicher wirft nicht', () => {
  assert.deepEqual(loadViewState(undefined, '2:p1'), DEFAULTS);
  assert.doesNotThrow(() => saveViewState(undefined, '2:p1', DEFAULTS));
});

test('Einfärbung und Legende: ein Stand von früher ohne diese Angaben bekommt die Vorgaben', () => {
  const storage = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ collapsed: ['i5'], showClosed: true, zoom: 1, panX: 0, panY: 0 }) });
  const state = loadViewState(storage, '2:p1');
  assert.equal(state.colorBy, 'status_id');
  assert.equal(state.legendOpen, true);
  assert.deepEqual(state.collapsed, ['i5']);
});

test('Einfärbung: Ein unbekanntes Feld fällt auf den Status zurück', () => {
  const storage = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ colorBy: 'geheim', legendOpen: 'ja' }) });
  const state = loadViewState(storage, '2:p1');
  assert.equal(state.colorBy, 'status_id');
  assert.equal(state.legendOpen, true);
});

test('Details: unentschieden (null), bis die Person sie ein- oder ausgeblendet hat', () => {
  const storage = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ collapsed: [] }) });
  assert.equal(loadViewState(storage, '2:p1').detailsOpen, null);
  saveViewState(storage, '2:p1', { ...DEFAULTS, detailsOpen: null });
  assert.equal(loadViewState(storage, '2:p1').detailsOpen, null); // die Vorgabe wird nicht festgeschrieben
  saveViewState(storage, '2:p1', { ...DEFAULTS, detailsOpen: false });
  assert.equal(loadViewState(storage, '2:p1').detailsOpen, false);
  saveViewState(storage, '2:p1', { ...DEFAULTS, detailsOpen: true });
  assert.equal(loadViewState(storage, '2:p1').detailsOpen, true);
});

test('Kartendichte und Übersichtsfenster: gemerkt; Unbekanntes und alte Stände fallen auf die Vorgabe', () => {
  const storage = fakeStorage();
  saveViewState(storage, '2:p1', { ...DEFAULTS, density: 'detailed', minimapOpen: false });
  const loaded = loadViewState(storage, '2:p1');
  assert.equal(loaded.density, 'detailed');
  assert.equal(loaded.minimapOpen, false);
  const old = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ collapsed: ['i5'], colorBy: 'tracker_id' }) });
  assert.equal(loadViewState(old, '2:p1').density, 'standard');
  assert.equal(loadViewState(old, '2:p1').minimapOpen, true);
  const odd = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ density: 'riesig', minimapOpen: 'ja' }) });
  assert.equal(loadViewState(odd, '2:p1').density, 'standard');
  assert.equal(loadViewState(odd, '2:p1').minimapOpen, true);
});

test('Filter: wird gemerkt, wie er ist; Unsinn fällt weg', () => {
  const storage = fakeStorage();
  saveViewState(storage, '2:p1', { ...DEFAULTS, filter: { status: 'open', problems: true } });
  assert.deepEqual(loadViewState(storage, '2:p1').filter, { status: 'open', problems: true });
  for (const bad of ['"x"', '[1]', '7', 'null']) {
    const odd = fakeStorage({ 'attoWbs:2:p1': `{"filter":${bad}}` });
    assert.equal(loadViewState(odd, '2:p1').filter, null);
  }
});

test('Export und Präsentation: die letzte Wahl wird gemerkt; Unbekanntes und alte Stände fallen auf die Vorgaben', () => {
  const storage = fakeStorage();
  saveViewState(storage, '2:p1', { ...DEFAULTS, export: { ...EXPORT, format: 'svg', legend: false }, presentDepth: 2 });
  const loaded = loadViewState(storage, '2:p1');
  assert.deepEqual(loaded.export, { ...EXPORT, format: 'svg', legend: false });
  assert.equal(loaded.presentDepth, 2);

  const odd = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ export: { format: 'exe', scale: 9, paper: 'a0', orientation: 7, title: 'ja' }, presentDepth: 7 }) });
  assert.deepEqual(loadViewState(odd, '2:p1').export, EXPORT);
  assert.equal(loadViewState(odd, '2:p1').presentDepth, 1);
  const text = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ export: 'png', presentDepth: '2' }) });
  assert.deepEqual(loadViewState(text, '2:p1').export, EXPORT);
  assert.equal(loadViewState(text, '2:p1').presentDepth, 1);
  const old = fakeStorage({ 'attoWbs:2:p1': JSON.stringify({ collapsed: ['i1'] }) });
  assert.deepEqual(loadViewState(old, '2:p1').export, EXPORT);
  assert.equal(loadViewState(old, '2:p1').presentDepth, 1);
});
