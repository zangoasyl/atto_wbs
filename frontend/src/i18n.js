// Texte der Oberfläche. Das Wörterbuch liefert der Server in der Sprache
// der angemeldeten Person.

let dictionary = {};

export function initI18n(dict) {
  dictionary = dict && typeof dict === 'object' ? dict : {};
}

// t('hidden_count', { count: 3 }) ersetzt %{count}. Punkte im Schlüssel
// führen in Untergruppen ('rules.no_edit'). Fehlt ein Eintrag, kommt der
// Schlüssel zurück, damit die Lücke sichtbar ist.
export function t(key, vars = {}) {
  let template = dictionary;
  for (const part of String(key).split('.')) template = template?.[part];
  if (typeof template !== 'string') return key;
  return template.replace(/%\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}
