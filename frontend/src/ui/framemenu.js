// Die Einträge zu Rahmen im Kontextmenü: am Knoten, an einer Auswahl und am Rahmen selbst.
import { t } from '../i18n.js';
import { COLORS } from '../model/decor.js';
import { BRANCH_COLORS } from '../view/decor.js';
import { swatch } from './decormenu.js';

// Was sich mit einem vorhandenen Rahmen tun lässt: beschriften, Farbe, entfernen.
//   frame      { key, label, color }
//   rename     (Schlüssel) öffnet die Eingabe für die Beschriftung
//   done       (Ergebnis) nach jeder Änderung
export function frameActions({ frame, controller, reasonOf, rename, done = () => {} }) {
  const blocked = reasonOf(controller.can.frame());
  return [
    { name: 'frame-rename', label: t('frame.rename'), disabled: blocked, onSelect: () => rename(frame.key) },
    {
      name: 'frame-color', label: t('frame.color'), disabled: blocked,
      items: () => COLORS.map((name) => ({
        name: `c-${name}`, label: t(`decor.colors.${name}`), mark: swatch(BRANCH_COLORS[name]),
        checked: frame.color === name, onSelect: () => done(controller.updateFrame(frame.key, { color: name })),
      })),
    },
    { name: 'frame-remove', label: t('frame.remove'), disabled: blocked, onSelect: () => done(controller.removeFrame(frame.key)) },
  ];
}

// Das Untermenü „Rahmen“ für die Knoten keys: einen neuen anlegen – um den Ast eines Knotens oder
// um genau die gewählten – und die Rahmen, zu denen ein einzelner Knoten gehört.
//   create     (Art, Knoten) legt den Rahmen an
export function frameItems({ keys, controller, reasonOf, create, rename, done }) {
  const many = keys.length > 1;
  const items = () => {
    const own = many ? [] : controller.frames().filter((frame) => frame.nodes.includes(keys[0]));
    return [
      { name: 'frame-new', label: t(many ? 'frame.new_selection' : 'frame.new_branch'), onSelect: () => create(many ? 'nodes' : 'branch', keys) },
      ...own.map((frame, index) => ({
        name: `frame-${frame.key}`, label: frame.label || t('frame.unnamed'), mark: swatch(BRANCH_COLORS[frame.color]), separator: index === 0,
        items: () => frameActions({ frame, controller, reasonOf, rename, done }),
      })),
    ];
  };
  return [{ name: 'frame', label: t('frame.title'), disabled: reasonOf(controller.can.frame(keys)), items }];
}
