# attoWBS – User guide

attoWBS shows the issues of a project and its subprojects as a mind map. In
the map you can create, edit, re-parent and assign issues; the graphical
arrangement is saved and is the same for everyone.

Open the map with the **attoWBS** tab of the project. The **?** button in the
toolbar shows the most important shortcuts at any time.

![The map: toolbar at the top, legend with the warnings on the left, details of the selected issue on the right, overview window at the bottom right](images/map.png)

## Contents

1. [Reading the map](#1-reading-the-map)
2. [Creating, renaming and deleting issues](#2-creating-renaming-and-deleting-issues)
3. [Re-parenting](#3-re-parenting)
4. [Collecting changes, saving, conflicts](#4-collecting-changes-saving-conflicts)
5. [Arranging](#5-arranging)
6. [Searching, filtering, focus](#6-searching-filtering-focus)
7. [Colours, legend, setting values](#7-colours-legend-setting-values)
8. [Totals and warnings](#8-totals-and-warnings)
9. [The “Details” sidebar](#9-the-details-sidebar)
10. [Styling: branch colours, icons, frames](#10-styling-branch-colours-icons-frames)
11. [Export and presentation](#11-export-and-presentation)
12. [Keyboard shortcuts](#12-keyboard-shortcuts)
13. [Permissions](#13-permissions)
14. [Limits](#14-limits)

## 1. Reading the map

- The open project is in the **centre**. Its issues without a parent and its
  subprojects hang below it as branches, followed by their own issues and
  subprojects.
- You only see what Redmine lets you see anyway.
- A **card** shows number and subject; the “Standard” density adds the totals
  line (spent / estimated · progress) and a progress bar. **Cards** in the
  toolbar switches between “Compact”, “Standard” and “Detailed”.
- The small circle on a branch collapses and expands it (space bar). A
  collapsed branch shows how many nodes it hides.
- **Closed issues** are hidden at first; “Show closed” brings them in. The
  totals always include them.
- If the parent of an issue is outside the map (in another project), the issue
  is shown below its project node and marked “↗ #number”.
- **Zoom:** mouse wheel, two fingers or `+` / `−`; **Fit** (`0`) shows the
  whole map. **Pan:** drag the empty background.
- The **overview window** at the bottom right (`M`) shows the whole map in
  miniature; click or drag in it to move the visible area.
- Zoom, collapsed branches, colouring, filter and density are remembered per
  person in the browser.

## 2. Creating, renaming and deleting issues

| What | How |
|---|---|
| Add a subtask | Select a node, `Tab` – type the subject, `Enter` |
| Add a sibling | Select a node, `Enter` |
| Rename | `F2`, or click the subject of the selected issue |
| Mark for deletion | `Del`; the context menu restores it |
| Undo / redo | `Ctrl+Z` / `Ctrl+Y` |

A new issue gets the tracker of its parent if the project allows it. Set
status, assignee, priority and so on in the context menu (right-click) or in
the sidebar.

When Redmine deletes an issue, it deletes the subtasks too; the map tells you
how many before saving. Only what the map has shown you as deleted is deleted.
If there are subtasks below it that you are not allowed to see, attoWBS
refuses the deletion. attoWBS does not delete issues with logged time – that
is only possible in Redmine itself.

## 3. Re-parenting

- **Drag:** dropping an issue on another one makes it a subtask of that issue;
  dropping it on a project node makes it a top-level issue of the project.
  While you drag, a hint at the pointer says what dropping will do – or why it
  is not possible.
- **Without a mouse:** select an issue, `Ctrl+X` (mark), select the target,
  `Ctrl+V`. The context menu offers the same as “Cut” and “Paste here”. `Esc`
  clears the mark.
- **Several issues** move together: select them with `Ctrl`+click,
  `Shift`+click or a selection rectangle (hold `Shift` and drag on the empty
  background), then drag or cut them.
- **Into another project:** if the target belongs to another project of the
  map, the issue and its subtasks change project. The map asks first and names
  the project and the number of issues.
- Project nodes cannot be re-parented.

## 4. Collecting changes, saving, conflicts

Changes to issues are **collected**. Changed nodes are marked, the **Changes**
button lists everything, and you can discard single entries there. **Save**
(`Ctrl+S`) writes everything to Redmine – with journal entries and
notifications, just like a change made in the issue itself.

- Whatever Redmine rejects (missing permission, workflow, required field) stays
  in the list with the reason; the rest is saved.
- **Conflict:** if somebody else has changed the same field in the meantime,
  the list shows both values. You decide per issue: “Use my value” or “Keep
  their version”. The latter is locked (with the reason) as long as a disputed
  move cannot be taken back. The comparison is always made with the state you
  had in front of you, so other people's changes are never overwritten
  silently. In the same way, the map does not delete an issue that somebody
  else has changed, commented on, linked, moved to another project or given a
  new subtask since you loaded it. Your own changes, also those from a second
  tab, do not stand in the way of a deletion; nor does a new watcher.
- **Deletion conflict:** it names every issue involved: whether the issue
  itself was changed, which subtasks were changed and which were added, even
  those that a very large map does not load. It also names what somebody has
  moved out in the meantime; that is not deleted. “Delete anyway” covers
  exactly what is listed; if anything changes after that, the map asks again.
  If you drag an issue out of a branch and delete the branch, the issue is
  kept. If that move falls through because its target is gone or is being
  deleted itself, the map does not delete the branch but names the issue and
  asks. While the move is still disputed, the deletion is listed as “Held
  back”: decide on the move, and both go through with the next save. If one
  deleted issue has ended up below another in Redmine, the list says that it
  is deleted together with the other one.
- **The map says what can no longer be carried out:** if the target of a move
  is no longer in the map (deleted, moved, no longer visible or – in very large
  maps – closed in the meantime), the move is dropped. If Redmine gave a reason
  for rejecting it, the notice names it. A new issue whose parent is no longer
  in the map hangs from the centre. If a changed issue itself is no longer in
  the map, the notice says for each issue what applies in Redmine: saved,
  rejected (with the reason), changed by somebody else, or which fields differ
  from what was sent. It only says “saved” if Redmine confirms it. If this
  cannot be settled, the map says so; check the issue in Redmine then.
- If you leave the page with unsaved changes, the browser warns you. After a
  crash or an accidental close, the map offers to **restore the draft** the
  next time you open it.
- **Several tabs:** every browser tab has its own draft. If the map is still
  open in another tab, its draft is not offered; the map only says that it
  exists. Several leftover drafts are offered one after the other, the most
  recent first; the next one follows once nothing is unsaved here. Restoring a
  draft takes it over. If the earlier tab was still open after all, it stops
  sending and asks what should happen to the changes there: “Discard here” or
  “Keep them here anyway”. If you keep them and save in both tabs, new issues
  are created twice; the notice warns you about that. If a draft comes from an
  earlier version of attoWBS, reload the map in the other tabs too; they can no
  longer save. If the browser cannot store a draft (its storage is full or
  blocked), the map says so: save soon in that case.
- **If the connection breaks while saving,** the map asks Redmine what became
  of the save and carries on as if the answer had arrived. If the request never
  got there, the map sends it once more by itself. Nothing is created twice,
  not even a frame: Redmine carries out a save at most once, even one that is
  still waiting in the server's queue. The message afterwards covers everything
  this save achieved, including the parts before the interruption.
- A change that you have taken back in the meantime but that had already
  reached Redmine is reverted by the same save. This also applies to a move
  below a newly created issue, to description and custom fields, and to a new
  frame that you have removed again. If only conflicts remain, the list of
  changes opens.
- **If you reload the page in the middle of saving** (or close it, or the
  browser crashes), the map offers the draft the next time and says when
  restoring it what has been saved. Until that is settled, the map counts as
  unsaved, even if it shows “0 changes”. If the check fails because your
  session has expired, the map says so: sign in again in a second tab, then
  save here.
- **Redmine is still working:** if the connection breaks while Redmine is still
  processing your save (for example because a proxy in front of it times out),
  the map waits and asks again by itself, for about two minutes at most. **Stop
  waiting** ends this at any time so that you can carry on; the next “Save”
  asks again. When restoring a draft, **Carry on anyway** does the same. Until
  this is settled, a new issue may appear twice in the map – in Redmine it is
  created only once.
- **After an update of attoWBS,** a notice asks you to reload the page. Unsaved
  changes are kept as a draft.
- The same applies to the **arrangement** – positions, order, branch colours,
  icons and frames: if the answer to saving it is lost, the map asks what has
  arrived. What arrived and still stands counts as saved; what did not arrive
  is still waiting to be saved; what arrived and has been taken back since
  returns to its previous value with the next “Save” (a removed frame is
  created anew). The map does not mistake somebody else's identical frame for
  your own. If you have lost the permission “Save arrangement” in the
  meantime, the message says so.
- After a reload, the map also asks when restoring the draft, but writes
  nothing: a change that you had taken back and that had already reached
  Redmine is then listed as an unsaved change back to the old value (“Save
  (1)”) and is only sent when you click “Save”. For description and custom
  fields the map fetches the details of the issues concerned; if they cannot be
  reached or your session has expired, it says so, stays unsaved and checks
  first the next time you save.
- The map says explicitly what it cannot put right by itself:
  - It does not delete a new issue on its own if you removed it again after
    Redmine had already created it. The issue is then selected in the map and
    named in the notice; delete it there if you do not want it and are allowed
    to.
  - A move that has already arrived, away from a parent that is not or no
    longer in the map, cannot be taken back here – move the issue back in
    Redmine if the former parent still exists.
  - A deletion that has already arrived cannot be undone.
  - If an issue on which you took back a change is no longer in the map, the
    change may have arrived all the same. The map can neither see nor correct
    this; the notice names the issue – check it in Redmine.
  - If Redmine gives no information about an issue (for example because you are
    no longer allowed to see it), the map cannot check whether a change to
    description or custom fields that you took back has arrived. The notice
    names the issue in this case too – check it in Redmine.

Comments from the sidebar are saved at once, independently of “Save”.

![Two collected changes: a new issue (dashed green) and a re-parented one (dot in the corner); the list on the right, “Save (2)” at the top](images/changes.png)

## 5. Arranging

The map arranges itself. In addition, you can **place nodes freely**:

- **Drag a node into empty space** – or anywhere while holding `Alt`: it then
  stays where you put it, and its branch moves along.
- **Drag it between siblings** to insert it there. This sets the order of the
  branches and, at the centre, the side (left or right).
- **Reset position** hands a node back to the automatic layout; **Rearrange**
  resets the whole map (after asking).

The arrangement belongs to the issue: it is the same for everyone and in every
map in which the node appears. It is saved with “Save” if you have the
permission **“Save arrangement”**. Without it you can still move and style
nodes, but only until you reload the page; the map tells you so.

## 6. Searching, filtering, focus

- **Search** (`Ctrl+F` or `/`): matches in number and subject are highlighted;
  `Enter` and the arrows next to the field jump from match to match, also into
  collapsed branches.
- **Filter:** by status (open, closed or all), assignee (“me”, “nobody” or a
  person), tracker, target version, priority, only issues with a warning, or a
  **saved query** from Redmine. Whatever does not match is either dimmed or
  hidden, as you prefer. The line “n of m issues” says how many match. As in
  Redmine, “me” also matches what is assigned to one of your groups. If the
  filter looks for closed issues while they are hidden, the map says so and
  offers “Show closed”; if it has not loaded the closed ones at all (see
  “Limits”), it says that instead.
- **Focus:** double-click a node (or press `F`) to show only its branch. The
  path above the map leads back; `Shift+F` or a double-click on the centre
  shows everything again. The page address remembers the focus, so you can
  share it as a link.
- **View “by …”:** the same issues, grouped by version, assignee, status,
  tracker or priority. Dragging an issue into another group sets that value.
  Hierarchy and arrangement do not change in this view.

## 7. Colours, legend, setting values

**Colour by** in the toolbar colours the cards by status, tracker, priority,
assignee, target version or progress. The **legend** on the left shows the
values and their counts:

- Click an entry to highlight the issues with this value.
- Drag an issue onto an entry (or the entry onto an issue) to **set the
  value**, for example the status or the assignee. With a multi-selection this
  applies to all selected issues.

The **context menu** (right-click, `Shift+F10`) sets the same values: tracker,
status, priority, assignee, target version, progress. It only offers what
permissions and workflow allow for the issue; for everything that is locked,
the reason appears at the bottom of the menu when you point at the entry or
reach it with the keyboard.

![View “by assignee”: the same issues, one branch per person, coloured by assignee](images/view-by-assignee.png)

## 8. Totals and warnings

- Every node carries the **totals of its branch**: spent and estimated hours
  and progress (weighted by estimate); the tooltip and the “Detailed” density
  add the date range from the earliest start to the latest end. Spent time
  above the estimate is shown in red.
- The **date range** is shown in red if its end has passed and an open issue in
  the branch is overdue. In a grouped view, the tooltip of a group shows the
  totals of its issues.
- **Warnings** (yellow triangle): overdue, blocked by an open issue,
  unassigned, no estimate, unchanged for a long time. A collapsed branch
  shows how many issues below it have a warning, counting what the map
  currently shows. Click a warning in the legend to highlight the issues
  concerned. “Unchanged for a long time” counts the days in your time zone.
- Administrators choose in the plugin settings which warnings exist and after
  how many days an issue counts as “unchanged for a long time”.

## 9. The “Details” sidebar

**Details** (`I`) shows the selected issue on the right: fields, description,
history and a comment field.

- Fields you can change: subject, tracker, status, priority, assignee, target
  version, start date, due date, estimated time, progress, description and
  simple custom fields. The change goes into the list of changes and is written
  with “Save”.
- Estimated time accepts the same notations as Redmine's form: `2`, `2.5`,
  `1:30`, `1h30`, `90m`.
- With **several issues selected**, an entry applies to all of them; fields
  with different values show “(various)”.
- Fields that Redmine calculates from the subtasks, or that role and workflow
  lock, are locked; a line above the fields says which and why.
- A **comment** is saved at once. If that fails, the text stays and the reason
  is shown at the field. If another issue is selected by then, the map tells
  you and leads back with “Show issue”.

## 10. Styling: branch colours, icons, frames

Everything in this section belongs to the shared arrangement (permission “Save
arrangement”).

- **Branch colour** (context menu): colours the lines of a branch; branches
  below inherit it until one gets its own.
- **Icons** (context menu): up to three marks on a node – flag, star, question,
  attention, tick, clock, idea, risk, lock, pin. The submenu stays open after
  you tick one, until you click elsewhere or press `Esc`.
- **Frame** (context menu): a labelled, coloured frame around a branch or the
  selected nodes. Double-click the label to change it; right-click it to change
  the colour or remove the frame. A frame is tied to its nodes and moves with
  them. It holds at most 500 nodes; saving rejects anything beyond that and
  says so.

## 11. Export and presentation

**Export** opens a dialog:

- **PNG** (image) in single to triple resolution or **SVG** (vector graphics),
  either the whole map or the current view.
- **PDF or print:** choose paper size and orientation; the print dialog of the
  browser opens. For a PDF file, choose “Save as PDF” there. The map is fitted
  onto one page.
- Optionally with **title, date and legend**.

The map is exported as it is: with focus, filter, collapsed branches and even
unsaved changes. Selection, search matches and controls are left out. For very
large maps the PNG resolution is reduced and the map names the one achieved; if
the image would be smaller than on screen, it points to SVG and PDF, which stay
sharp at any size. If an export fails, the message stays until you close it or
start the next export. Every message names its export, so that you can tell
several apart.

- **PNG** and **PDF** look the same as on screen, on any computer.
- The **SVG file** stays small and can be edited further. If a computer lacks
  Redmine's font, it shows a similar one; text widths are fixed, so nothing
  overlaps.
- “Current view” contains only what is visible – the SVG file, too, contains
  nothing of the rest of the map.
- The browser can print address and date on the page (“Headers and footers”);
  you can switch this off in the print dialog.

**Presentation** shows the map full-screen, step by step: first the whole picture,
then every main branch by itself – optionally also the branches of the second
and third level. A bar at the bottom names the branch and its totals. Go on with
`→`, space bar or a click, back with `←`; `Home` and `End` jump to the start and
the end; `Esc` or the browser's “Back” ends the presentation. Nothing can be
changed meanwhile. If the map no longer shows everything that was to be
presented, the presentation ends by itself and says so.

## 12. Keyboard shortcuts

On a Mac, use `⌘` instead of `Ctrl`.

| Key | Effect |
|---|---|
| `←` `→` `↑` `↓` | Move to the neighbouring node |
| `Shift` + arrow | Add the neighbour to the selection |
| `Ctrl+A` | Select all issues shown |
| `Tab` | Add a subtask |
| `Enter` | Add a sibling |
| `F2` | Rename |
| `Del` | Mark for deletion |
| `Ctrl+X` / `Ctrl+V` | Mark for moving / insert below the selected node |
| Space bar | Expand or collapse the branch |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+S` | Save |
| `+` / `−` / `0` | Zoom in / zoom out / fit the whole map |
| `Shift+F10` | Context menu |
| `Ctrl+F` or `/` | Search in the map |
| `F` / `Shift+F` | Show only the branch / show everything again |
| `I` | Show or hide the details |
| `M` | Show or hide the overview window |
| `?` | Help |
| `Esc` | Clear the mark, end the search, clear the highlight, clear the selection |

`Tab` and `Enter` say why nothing can be created at the moment – for example
with several issues selected, in a view “by …” or without the necessary
permission. `Tab` then stays in the map: leave it with `Esc` (clear the
selection) followed by `Tab`, or with `Shift+Tab`. If you are not allowed to
create issues anywhere in the map, `Tab` always moves on to the next element of
the page.

## 13. Permissions

- **View attoWBS:** open the map. It only shows what Redmine shows that person
  anyway.
- **Save arrangement:** save positions, order, branch colours, icons and
  frames. The permission is checked in the open project.
- Redmine's own permissions apply to issues: add, edit, manage subtasks (for
  re-parenting), delete, add notes. Moving to another project requires the
  permission to edit in the old project and to add issues in the new one.
- What you are not allowed to do is locked in the map, with the reason. The
  server checks everything again independently.
- Closed projects are read-only.

## 14. Limits

- **Load limit:** if a map has more issues than set in the plugin settings
  (default 2,000), it only loads the open ones and says so; “Show closed” is
  then unavailable. If that is still too many, it loads only the first ones up
  to the limit. The totals only include what is loaded. An issue whose parent
  is missing for this reason is marked “⋯ #number” (instead of “↗ #number” for
  a parent outside the map); the tooltip names the reason.
- **One arrangement per node:** if an issue appears in several maps (project
  and parent project), its arrangement is the same everywhere. Position and
  order apply relative to the parent below which the node hung when it was
  arranged. If it hangs below a different one in another map, it is lined up
  automatically there; arranging it anew in that map replaces the arrangement
  from the other one. Colour and icons are not affected: they apply everywhere.
- **Touch:** you can pan and zoom the map with your fingers; editing needs a
  mouse or a keyboard.
- **PDF:** is created with the print dialog of the browser.
