// Dialog „Karte exportieren“: Format, Bereich, Auflösung, Papier und was mit aufs Blatt soll.
import { el } from './dom.js';
import { t } from '../i18n.js';
import { openDialog } from './dialog.js';
import { PAPERS, normalizeExportOptions } from '../export/geometry.js';

// options: die zuletzt gewählten Einstellungen (normalizeExportOptions).
// Liefert ein Versprechen: die gewählten Einstellungen – oder null nach Abbrechen und Esc.
export function openExportDialog({ parent = document.body, options }) {
  const start = normalizeExportOptions(options);
  const choice = (type, name, value, label, chosen) => el('label', { class: 'wbs-choice' }, [
    el('input', { type, name, value, checked: chosen }),
    el('span', { text: label }),
  ]);
  const group = (label, children, extra = {}) => el('fieldset', extra, [el('legend', { text: label }), ...children]);
  const select = (name, label, values, current) => el('select', { name, 'aria-label': label },
    values.map(([value, text]) => el('option', { value, text, selected: String(value) === String(current) })));

  const scale = select('scale', t('export.scale'), [1, 2, 3].map((value) => [value, t(`export.scale_${value}`)]), start.scale);
  const paper = select('paper', t('export.paper'), Object.keys(PAPERS).map((name) => [name, t(`export.paper_${name}`)]), start.paper);
  const orientations = ['landscape', 'portrait']
    .map((value) => choice('radio', 'orientation', value, t(`export.orientation_${value}`), start.orientation === value));
  const legend = choice('checkbox', 'with-legend', '1', t('export.with_legend'), start.legend);
  const title = choice('checkbox', 'with-title', '1', t('export.with_title'), start.title);
  const date = choice('checkbox', 'with-date', '1', t('export.with_date'), start.date);
  const pdfNote = el('p', { class: 'wbs-export-note', text: t('export.pdf_hint') });
  const checked = (label) => label.querySelector('input').checked;

  const { closed, form, ok } = openDialog({
    parent,
    name: 'wbs-export',
    title: t('export.title'),
    confirm: t('export.confirm'),
    cancel: t('cancel'),
    body: [
      group(t('export.format'), ['png', 'svg', 'pdf'].map((value) => choice('radio', 'format', value, t(`export.format_${value}`), start.format === value))),
      group(t('export.area'), ['all', 'view'].map((value) => choice('radio', 'area', value, t(`export.area_${value}`), start.area === value))),
      group(t('export.scale'), [scale], { class: 'wbs-export-png' }),
      group(t('export.paper'), [paper, ...orientations, pdfNote], { class: 'wbs-export-pdf' }),
      group(t('export.extras'), [title, date, legend]),
    ],
    read: ({ elements }) => normalizeExportOptions({
      format: elements.format.value, area: elements.area.value, scale: Number(scale.value), paper: paper.value,
      orientation: elements.orientation.value, legend: checked(legend), title: checked(title), date: checked(date),
    }),
    none: null,
  });

  // Auflösung gibt es nur beim PNG, Papier und Ausrichtung nur beim Drucken.
  function sync() {
    const format = form.elements.format.value;
    scale.disabled = format !== 'png';
    paper.disabled = format !== 'pdf';
    for (const item of orientations) item.querySelector('input').disabled = format !== 'pdf';
    pdfNote.hidden = format !== 'pdf';
    ok.textContent = t(format === 'pdf' ? 'export.print' : 'export.confirm');
  }
  form.addEventListener('change', sync);
  sync();
  return closed;
}
