// Die Untermenüs „Astfarbe“ und „Symbole“ des Kontextmenüs – für einen Knoten
// oder für alle gewählten.
import { el } from './dom.js';
import { t } from '../i18n.js';
import { COLORS, ICONS } from '../model/decor.js';
import { BRANCH_COLORS, iconImage } from '../view/decor.js';

// Ein rundes Farbfeld vor dem Text eines Eintrags; ohne Farbe durchgestrichen.
export function swatch(color) {
  const mark = el('span', { class: 'wbs-swatch' });
  if (color) mark.style.background = color; // über das Objekt gesetzt: gilt auch unter einer strengen Inhaltsrichtlinie
  else mark.classList.add('wbs-swatch-none');
  return mark;
}

// keys        die Knoten, um die es geht
// controller  decorOf(key), can.decorate/icon, setColor, toggleIcon, clearIcons
// reasonOf    (Urteil) → Grund als Text oder null
// grouped     Es wird eine Gruppen-Sicht gezeigt: Astfarben sind dort nicht zu sehen.
// done        (Ergebnis) nach jeder Änderung
// → Einträge für openMenu
export function decorItems({ keys, controller, reasonOf, grouped = false, done = () => {} }) {
  const blocked = reasonOf(controller.can.decorate(keys));
  const now = () => keys.map((key) => controller.decorOf(key));

  const colorItems = () => {
    const colors = now().map((decor) => decor.color ?? null);
    const current = colors.every((color) => color === colors[0]) ? colors[0] : undefined; // gemischt: keiner markiert
    const pick = (color) => () => done(controller.setColor(keys, color));
    return [
      { name: 'c-none', label: t('decor.no_color'), mark: swatch(null), checked: current === null, onSelect: pick(null) },
      ...COLORS.map((name) => ({
        name: `c-${name}`, label: t(`decor.colors.${name}`), mark: swatch(BRANCH_COLORS[name]),
        checked: current === name, onSelect: pick(name),
      })),
    ];
  };

  const iconItems = () => {
    const lists = now().map((decor) => decor.icons);
    return [
      ...ICONS.map((name) => ({
        name: `s-${name}`, label: t(`decor.icon_names.${name}`), mark: iconImage(name),
        toggle: true, checked: lists.every((icons) => icons.includes(name)),
        disabled: reasonOf(controller.can.icon(keys, name)),
        lockable: t('rules.icons_full'), // nach dem dritten Häkchen: Das Menü hält den Platz für den Grund frei
        onSelect: () => done(controller.toggleIcon(keys, name)),
      })),
      {
        name: 'icons-clear', label: t('decor.icons_clear'), separator: true,
        disabled: lists.some((icons) => icons.length) ? null : t('decor.no_icons'),
        lockable: t('decor.no_icons'), // nach dem letzten abgewählten Häkchen
        onSelect: () => done(controller.clearIcons(keys)),
      },
    ];
  };

  return [
    { name: 'color', label: t('decor.color'), separator: true, disabled: blocked ?? (grouped ? t('decor.color_grouped') : null), items: colorItems },
    { name: 'icons', label: t('decor.icons'), disabled: blocked, items: iconItems },
  ];
}
