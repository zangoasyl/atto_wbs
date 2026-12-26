// Gemeinsame Testdaten für Auflage, Regeln und Baum.
import { buildTree } from '../src/model/tree.js';
import { effectiveIssues, emptyOverlay } from '../src/model/overlay.js';

export const PERMS = { add: true, edit: true, edit_own: false, delete: true, subtasks: true, notes: true };

export const P = (id, parent_id = null, extra = {}) => ({
  id, name: `P${id}`, identifier: `p${id}`, parent_id, closed: false,
  perms: { ...PERMS }, limits: {}, trackers: [1, 2], ...extra,
});

export const I = (id, extra = {}) => ({
  id, project_id: 1, parent_id: null, subject: `T${id}`, tracker_id: 1, status_id: 1,
  author_id: 7, updated_on: '2026-12-21T10:00:00Z', closed: false, ...extra,
});

export const payloadOf = (projects, issues) => ({
  root: `p${projects[0].id}`,
  user: { id: 7, name: 'Ich' },
  projects,
  issues,
  statuses: { 1: { name: 'Neu', closed: false }, 5: { name: 'Erledigt', closed: true } },
});

// Projekt 1 mit Unterprojekten 2 und 3.
//   10 ─ 11 ─ 12            alle in Projekt 1
//            ├ 13           Projekt 2 (fremdes Kind)
//            └ 14 ─ 15      14 in Projekt 3, 15 wieder in Projekt 1
//   30                      Projekt 1
//   20 ─ 21                 Projekt 2
export const standard = () => payloadOf(
  [P(1), P(2, 1), P(3, 1)],
  [
    I(10), I(11, { parent_id: 10 }), I(12, { parent_id: 11 }),
    I(13, { parent_id: 11, project_id: 2 }),
    I(14, { parent_id: 11, project_id: 3 }), I(15, { parent_id: 14 }),
    I(30),
    I(20, { project_id: 2 }), I(21, { project_id: 2, parent_id: 20 }),
  ],
);

export const treeOf = (payload, overlay = emptyOverlay()) =>
  buildTree({ ...payload, issues: effectiveIssues(payload, overlay) });
