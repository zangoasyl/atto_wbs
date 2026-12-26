// Die Eingabe auf der Karte (ui/editor.js): ein Ticket anlegen, einen Betreff ändern, einen Rahmen
// beschriften. Die Eingabe steht über ihrem Knoten oder ihrer Beschriftung und wandert mit dem Ausschnitt.
//
// createEditing({ state, stage, scene, viewport, notice, focusMap, covered, arranged, manySelected }) →
//   startCreate(key, asSibling)   legt ein Ticket an und öffnet die Eingabe für den Betreff → false, wenn es nicht geht
//   createByKey(asSibling)        dasselbe für Tab und Enter: nennt den Grund, wenn es nicht geht
//   createByButton(asSibling)     dasselbe für die Schaltflächen der Werkzeugleiste
//   startRename(key)              öffnet die Eingabe über dem Betreff (Vorgabe: der gewählte Knoten)
//   createFrame(kind, keys)       legt einen Rahmen an und öffnet die Eingabe für seine Beschriftung
//   startFrameRename(key)         öffnet die Eingabe über der Beschriftung eines Rahmens
//   placeEditor()                 rückt die offene Eingabe an ihren Platz (nach Zoomen und Verschieben)
// state: liest controller, mapView, lastCards, focusKey, groupBy, pickedGroup; schreibt editor
// covered(): was auf der Fläche liegt. arranged(done): Hinweis für den, der die Anordnung nicht speichern darf.
import { t } from '../i18n.js';
import { MAX_LABEL } from '../model/frames.js';
import { createKeyVerdict } from '../model/hints.js';
import { openEditor } from '../ui/editor.js';
import { SUCCESS_NOTICE_MS } from './constants.js';

export function createEditing({ state, stage, scene, viewport, notice, focusMap, covered, arranged, manySelected }) {
  let editingKey = null;   // der Knoten, dem die offene Eingabe gilt
  let editingFrame = null; // oder der Rahmen, dessen Beschriftung sie gilt

  // Legt einen Rahmen an und öffnet gleich die Eingabe für seine Beschriftung.
  function createFrame(kind, keys) {
    const key = state.controller.addFrame({ kind, nodes: keys });
    arranged(key != null);
    if (key != null) startFrameRename(key);
  }

  function frameEditorPlace(key) {
    const rect = scene.frameLabelRect(key);
    return rect ? { rect, zoom: viewport.get().zoom, offsetX: 0 } : null;
  }

  // Öffnet die Eingabe über der Beschriftung eines Rahmens.
  function startFrameRename(key) {
    if (!state.controller || !state.controller.can.frame().ok) return false;
    const frame = state.controller.frames().find((item) => item.key === key);
    if (!frame) return false;
    state.editor?.commit();
    const at = frameEditorPlace(key);
    if (!at) return false;
    viewport.reveal({ left: at.rect.left, right: at.rect.left + 240, top: at.rect.top - 8, bottom: at.rect.bottom + 8 }, 24, covered());
    const done = (apply) => (text, via) => {
      state.editor = null;
      editingFrame = null;
      if (apply) arranged(state.controller.updateFrame(key, { label: text }));
      if (via === 'key') focusMap();
    };
    editingFrame = key;
    state.editor = openEditor({
      stage, value: frame.label, ...frameEditorPlace(key),
      label: t('frame.label'), maxLength: MAX_LABEL,
      onCommit: done(true),
      onCancel: done(false),
    });
    return true;
  }

  // Tab und Enter, die gerade nichts anlegen dürfen, nennen den Grund – und gelten als erledigt, damit
  // Tab nicht stattdessen still aus der Karte wandert; sein Hinweis nennt deshalb auch den Weg hinaus.
  // → false: Die Taste gehört dem Browser (nichts gewählt, oder Tab für jemanden, der nirgends anlegen darf).
  function createByKey(asSibling) {
    if (!state.controller) return false;
    const key = state.controller.selection;
    const verdict = createKeyVerdict({
      sibling: asSibling,
      selected: Boolean(key) || state.pickedGroup != null,
      many: manySelected(),
      grouped: state.groupBy != null,
      busy: state.controller.busy,
      mayCreate: state.controller.canCreate,
      atFocusRoot: key != null && key === state.focusKey,
      verdict: key ? (asSibling ? state.controller.can.sibling(key) : state.controller.can.child(key)) : null,
    });
    if (!verdict) return false;
    if (verdict.ok) return startCreate(key, asSibling);
    const text = asSibling ? t(verdict.reason) : `${t(verdict.reason)} ${t('tab_out')}`;
    notice.show('refused', text, 'info', { timeout: SUCCESS_NOTICE_MS, closable: true });
    return true;
  }

  // Legt ein Ticket an (unter key oder als dessen Geschwister) und öffnet
  // die Eingabe für den Betreff. false, wenn es nicht erlaubt ist.
  function startCreate(key, asSibling) {
    if (!state.controller || !key) return false;
    if (asSibling && key === state.focusKey) return false; // läge außerhalb des gezeigten Asts
    state.editor?.commit();
    const created = asSibling ? state.controller.beginSibling(key) : state.controller.beginCreate(key);
    if (!created) return false;
    const opened = editSubject(created, '', (text) => state.controller.commitCreate(text), () => state.controller.cancelCreate());
    if (!opened) state.controller.cancelCreate();
    return opened;
  }

  function startRename(key = state.controller?.selection) {
    if (!state.controller || !key || !state.controller.can.rename(key).ok) return false;
    state.editor?.commit();
    const subject = state.controller.tree.nodes.get(key).data.subject || '';
    return editSubject(key, subject, (text) => state.controller.rename(key, text), () => {});
  }

  // Wo die Eingabe für den Betreff eines Knotens hingehört; null, wenn er nicht gezeichnet ist.
  function editorPlace(key) {
    const rect = scene.rectOf(key);
    if (!rect) return null;
    const { zoom } = viewport.get();
    return { rect, zoom, offsetX: (state.lastCards.get(key)?.subjectX ?? 0) * zoom };
  }

  function placeEditor() {
    const at = editingFrame != null ? frameEditorPlace(editingFrame) : editorPlace(editingKey);
    if (at) state.editor.place(at);
    else state.editor.commit();
  }

  // Öffnet die Eingabe über dem Knoten und holt ihn dafür ins Bild.
  function editSubject(key, value, onCommit, onCancel) {
    const rect = scene.rectOf(key);
    if (!rect) return false;
    viewport.reveal({ left: rect.left, right: Math.max(rect.right, rect.left + 280), top: rect.top, bottom: rect.bottom }, 24, covered());
    const done = (callback) => (text, via) => {
      state.editor = null;
      editingKey = null;
      callback(text);
      if (via === 'key') focusMap();
    };
    editingKey = key;
    state.editor = openEditor({
      stage, value, ...editorPlace(key),
      label: t('subject_label'),
      onCommit: done(onCommit),
      onCancel: done(onCancel),
    });
    return true;
  }

  // Die Schaltflächen der Werkzeugleiste: Ohne Auswahl entsteht die Unteraufgabe unter der Mitte der Sicht.
  function createByButton(asSibling) {
    if (asSibling) return startCreate(state.controller?.selection, true);
    return state.controller && startCreate(state.controller.selection ?? state.mapView?.rootKey ?? state.controller.tree.rootKey, false);
  }

  return { startCreate, createByKey, createByButton, startRename, createFrame, startFrameRename, placeEditor };
}
