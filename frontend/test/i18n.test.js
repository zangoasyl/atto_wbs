import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initI18n, t } from '../src/i18n.js';

test('Text mit Platzhalter', () => {
  initI18n({ hello: 'Hallo %{name}', plain: 'Text' });
  assert.equal(t('hello', { name: 'Ada' }), 'Hallo Ada');
  assert.equal(t('plain'), 'Text');
  assert.equal(t('hello'), 'Hallo %{name}');
});

test('Untergruppen über Punkte im Schlüssel', () => {
  initI18n({ rules: { no_edit: 'Kein Recht' } });
  assert.equal(t('rules.no_edit'), 'Kein Recht');
  assert.equal(t('rules.fehlt'), 'rules.fehlt');
  assert.equal(t('rules'), 'rules');
  assert.equal(t('a.b.c'), 'a.b.c');
});

test('fehlender Eintrag und kaputtes Wörterbuch', () => {
  initI18n(null);
  assert.equal(t('unbekannt'), 'unbekannt');
});
