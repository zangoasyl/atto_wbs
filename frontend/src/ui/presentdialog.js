// Dialog vor der Präsentation: wie tief sie in die Karte geht.
import { el } from './dom.js';
import { t } from '../i18n.js';
import { openDialog } from './dialog.js';
import { DEPTHS } from '../model/present.js';

// depth: die zuletzt gewählte Tiefe. Liefert ein Versprechen: { depth } – oder null nach Abbrechen und Esc.
export function openPresentDialog({ parent = document.body, depth = 1 }) {
  const start = DEPTHS.includes(depth) ? depth : 1;
  return openDialog({
    parent,
    name: 'wbs-present-dialog',
    title: t('present.title'),
    confirm: t('present.start'),
    cancel: t('cancel'),
    body: [
      el('fieldset', {}, [
        el('legend', { text: t('present.depth') }),
        ...DEPTHS.map((value) => el('label', { class: 'wbs-choice wbs-choice-row' }, [
          el('input', { type: 'radio', name: 'depth', value: String(value), checked: value === start }),
          el('span', { text: t(`present.depth_${value}`) }),
        ])),
      ]),
      el('p', { class: 'wbs-export-note', text: t('present.keys') }),
    ],
    read: (form) => ({ depth: Number(form.elements.depth.value) || 1 }),
    none: null,
  }).closed;
}
