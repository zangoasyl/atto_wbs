// Festwerte, die mehrere Module der Karte teilen: Urteile, die die Karte selbst fällt (die Regeln der
// Steuerung liefern ihre eigenen, model/rules.js), und wie lange eine Erfolgsmeldung stehen bleibt.
export const OK = { ok: true };
export const BUSY = { ok: false, reason: 'rules.busy' };
export const NO_SELECTION = { ok: false, reason: 'rules.no_selection' };
export const MANY_SELECTED = { ok: false, reason: 'rules.many_selected' };
export const FOCUS_ROOT = { ok: false, reason: 'rules.focus_root' };
export const GROUPED_VIEW = { ok: false, reason: 'rules.grouped' };
// Ziel des Einfügens, wenn mehrere Knoten gewählt sind (pasteVerdict in app/cutpaste.js).
export const MANY = Symbol('mehrere gewählt');
export const SUCCESS_NOTICE_MS = 6000;
