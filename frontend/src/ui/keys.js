// Tastenkürzel der Karte. Die meisten gelten nur, wenn der Fokus auf der
// Kartenfläche selbst liegt – nicht auf Schaltflächen darin (Legende,
// Änderungsliste, Hinweise), wo Enter und Leertaste die Schaltfläche bedienen.
// Strg+Z/Y gelten in der ganzen Karte samt Werkzeugleiste, Strg+S auf der
// ganzen Seite, außer in fremden Eingabefeldern.

const isTextField = (target) => target instanceof HTMLElement
  && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
const ZOOM_STEP = 1.25;

// root: die ganze Karte samt Werkzeugleiste
// surface: die Kartenfläche (das SVG)
// actions: { move(richtung, erweitern), child, sibling, rename, remove, toggle, zoom(faktor), fit,
//            selectAll, help, details, menu, undo, redo, deselect, save, find, focus, unfocus, minimap, cut, paste } – jede liefert true,
//            wenn sie etwas getan hat
export function bindKeys(root, surface, actions) {
  document.addEventListener('keydown', (event) => {
    // Manche Browser melden beim automatischen Ausfüllen ein keydown ohne Taste.
    if (event.defaultPrevented || typeof event.key !== 'string' || !event.key) return;
    const inside = root.contains(event.target);
    const typing = isTextField(event.target);
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
    const key = event.key.toLowerCase();

    if (mod && key === 's' && !event.shiftKey) {
      if (typing && !inside) return; // in Redmines eigenen Feldern bleibt alles beim Alten
      event.preventDefault();        // nie den „Seite speichern“-Dialog des Browsers
      actions.save();
      return;
    }
    // Strg+F sucht in der Karte, solange der Fokus in ihr liegt – nicht aus einem ihrer Eingabefelder heraus
    // (außer dem Suchfeld selbst) und nicht aus einem Dialog.
    if (mod && key === 'f' && !event.shiftKey && inside && !event.target.closest?.('dialog')
      && (!typing || event.target.name === 'find')) {
      event.preventDefault();
      actions.find();
      return;
    }
    if (!inside || typing || event.target.closest?.('dialog')) return;

    const onMap = event.target === surface;
    let handled = false;
    if (mod) {
      if (key === 'z') actions[event.shiftKey ? 'redo' : 'undo']();
      else if (key === 'y') actions.redo();
      else if (key === 'a' && onMap && !event.shiftKey) handled = actions.selectAll();
      // Umhängen ohne Maus: vormerken und unter dem gewählten Knoten einfügen.
      else if (key === 'x' && onMap && !event.shiftKey) handled = actions.cut();
      else if (key === 'v' && onMap && !event.shiftKey) handled = actions.paste();
      // Strg+Z/Y auch ohne Wirkung abfangen, damit der Browser nichts Eigenes rückgängig macht.
      handled = handled || key === 'z' || key === 'y';
    } else if (onMap && !event.altKey) {
      if (ARROWS[event.key]) handled = actions.move(ARROWS[event.key], event.shiftKey);
      // Umschalt+F10 und die Menütaste öffnen das Kontextmenü.
      else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') handled = actions.menu();
      else if (event.key === 'Tab' && !event.shiftKey) handled = actions.child();
      else if (event.key === 'Enter') handled = actions.sibling();
      else if (event.key === 'F2') handled = actions.rename();
      else if (event.key === 'Delete' || event.key === 'Backspace') handled = actions.remove();
      else if (event.key === ' ') handled = actions.toggle();
      else if (event.key === '+' || event.key === '=') handled = actions.zoom(ZOOM_STEP);
      else if (event.key === '-') handled = actions.zoom(1 / ZOOM_STEP);
      else if (event.key === '0') handled = actions.fit();
      else if (event.key === '?') handled = actions.help();
      else if (event.key === '/') handled = actions.find();
      else if (event.key === 'i' || event.key === 'I') handled = actions.details();
      else if (key === 'f') handled = event.shiftKey ? actions.unfocus() : actions.focus();
      else if (key === 'm') handled = actions.minimap();
      else if (event.key === 'Escape') handled = actions.deselect();
    }
    if (handled) event.preventDefault();
  });
}
