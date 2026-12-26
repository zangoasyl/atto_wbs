// Hilfe: alle Tastenkürzel und Mausgesten der Karte in einem Dialog.
import { el } from './dom.js';
import { t } from '../i18n.js';

// Reihenfolge der Einträge; die Texte stehen unter help.keys.* und help.mouse.*.
const KEYS = [
  ['arrows', ['←', '→', '↑', '↓']],
  ['extend', ['⇧', '←→↑↓']],
  ['all', ['Strg', 'A']],
  ['child', ['Tab']],
  ['sibling', ['Enter']],
  ['rename', ['F2']],
  ['remove', ['Entf']],
  ['cut', ['Strg', 'X']],
  ['paste', ['Strg', 'V']],
  ['toggle', ['␣']],
  ['undo', ['Strg', 'Z']],
  ['redo', ['Strg', 'Y']],
  ['save', ['Strg', 'S']],
  ['zoom', ['+', '−']],
  ['fit', ['0']],
  ['menu', ['⇧', 'F10']],
  ['find', ['Strg', 'F']],
  ['focus', ['F']],
  ['unfocus', ['⇧', 'F']],
  ['details', ['I']],
  ['minimap', ['M']],
  ['help', ['?']],
  ['escape', ['Esc']],
];
const MOUSE = ['select', 'multi', 'rename', 'focus', 'move', 'insert', 'free', 'value', 'regroup', 'menu', 'decor', 'frame', 'pan', 'zoom', 'export', 'present'];

// Auf Apple-Geräten heißt die Taste für die Kürzel ⌘ (Strg wirkt dort ebenfalls).
export const isApple = () => /mac|iphone|ipad/i.test(globalThis.navigator?.userAgentData?.platform ?? globalThis.navigator?.platform ?? '');
// Der Name der Taste für Kürzel wie „Strg+S“.
export const modKeyName = () => (isApple() ? '⌘' : t('help.key_names.ctrl'));

let counter = 0;

// Öffnet den Dialog; onClose läuft, wenn er wieder zu ist.
export function openHelp({ parent = document.body, onClose = () => {} } = {}) {
  counter += 1;
  const titleId = `wbs-help-title-${counter}`;
  const close = el('button', { type: 'button', name: 'close', class: 'wbs-primary', text: t('help.close') });
  const keyName = (name) => t(`help.key_names.${name}`);
  // Tastennamen, die je Sprache anders heißen.
  const cap = (text) => ({ Strg: modKeyName(), Entf: keyName('delete'), '␣': keyName('space'), '⇧': keyName('shift') }[text] ?? text);
  const dialog = el('dialog', { class: 'wbs-dialog wbs-help', 'aria-labelledby': titleId }, [
    el('h3', { id: titleId, text: t('help.title') }),
    el('div', { class: 'wbs-help-columns' }, [
      el('section', {}, [
        el('h4', { text: t('help.keyboard') }),
        el('dl', {}, KEYS.flatMap(([name, caps]) => [
          el('dt', {}, caps.map((text) => el('kbd', { text: cap(text) }))),
          el('dd', { text: t(`help.keys.${name}`) }),
        ])),
      ]),
      el('section', {}, [
        el('h4', { text: t('help.mouse_title') }),
        el('ul', {}, MOUSE.map((name) => el('li', { text: t(`help.mouse.${name}`) }))),
      ]),
    ]),
    el('div', { class: 'wbs-dialog-buttons' }, [close]),
  ]);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    dialog.remove();
    onClose();
  });
  // Tasten im Dialog gehören dem Dialog, nicht der Karte dahinter.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  parent.append(dialog);
  dialog.showModal();
  close.focus();
  return { close: () => dialog.close() };
}
