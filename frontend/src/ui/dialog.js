// Dialoge als HTML-<dialog>: das gemeinsame Gerüst und die Rückfrage. Alle Texte werden als Textknoten gesetzt.
import { el } from './dom.js';

let counter = 0;

// Das Gerüst aller Dialoge: Überschrift, Inhalt, darunter „Abbrechen“ und die Bestätigung.
//   parent    Element, in das der Dialog gehängt wird (dort gelten die Stilregeln)
//   name      zusätzliche Klasse am <dialog>
//   title     Überschrift
//   body      Elemente zwischen Überschrift und Schaltflächen
//   confirm, cancel  Beschriftungen der Schaltflächen
//   read(form)  das Ergebnis bei Bestätigung
//   none      das Ergebnis bei Abbrechen und Esc
// Der Inhalt steht in einem Formular: Es hält Auswahlknöpfe für sich (gleichnamige Felder der Seite
// gehören nicht dazu), und Enter bestätigt.
// → { closed: Versprechen auf das Ergebnis, form, ok: die Schaltfläche zum Bestätigen }
export function openDialog({ parent = document.body, name = '', title, body = [], confirm, cancel, read, none }) {
  counter += 1;
  const titleId = `wbs-dialog-title-${counter}`;
  const ok = el('button', { type: 'submit', name: 'confirm', class: 'wbs-primary', text: confirm });
  const no = el('button', { type: 'button', name: 'cancel', text: cancel });
  const form = el('form', { method: 'dialog' }, [...body, el('div', { class: 'wbs-dialog-buttons' }, [no, ok])]);
  const dialog = el('dialog', { class: name ? `wbs-dialog ${name}` : 'wbs-dialog', 'aria-labelledby': titleId }, [
    el('h3', { id: titleId, text: title }),
    form,
  ]);

  let result = none;
  const closed = new Promise((resolve) => {
    form.addEventListener('submit', () => {
      result = read(form);
    });
    no.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
  });
  // Tasten im Dialog gehören dem Dialog, nicht der Karte dahinter.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());

  parent.append(dialog);
  dialog.showModal();
  ok.focus();
  return { closed, form, ok };
}

// Eine Rückfrage. lines: Absätze; ein Eintrag, der selbst eine Liste ist, wird zur Aufzählung.
// Liefert ein Versprechen: true bei Bestätigung, false bei Abbrechen oder Esc.
export function confirmDialog({ parent = document.body, title, lines = [], confirm, cancel }) {
  return openDialog({
    parent, title, confirm, cancel,
    body: lines.map((line) => (Array.isArray(line)
      ? el('ul', {}, line.map((item) => el('li', { text: item })))
      : el('p', { text: line }))),
    read: () => true,
    none: false,
  }).closed;
}
