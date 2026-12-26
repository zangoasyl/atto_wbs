/* attoWBS – erzeugt mit "npm run build" aus frontend/src. Nicht von Hand ändern. */
(() => {
  // frontend/src/api.js
  var ApiError = class extends Error {
    // kind: 'auth' (nicht angemeldet), 'forbidden', 'invalid' (Anfrage abgelehnt), 'server', 'network',
    //       'offline' (Server nicht erreichbar, bevor etwas gesendet wurde),
    //       'gone' (das Ziel einer Änderung gibt es nicht mehr),
    //       'busy' (beim Nachsehen: Redmine arbeitet noch am letzten Speichern – siehe state/outcome.js),
    //       'stopped' (die Person hat das Nachsehen abgebrochen),
    //       'superseded' (der Server hat diese Anfrage zum Speichern nicht mehr angenommen: Eine Karte hat schon
    //         nachgefragt, bevor sie eintraf – die im anderen Tab, die denselben Entwurf wiederhergestellt hat),
    //       'duplicate' (dieselbe Anfrage lag dem Server schon vor, etwa weil ein Proxy sie wiederholt hat: Was aus
    //         ihr wurde, sagt er beim Nachfragen),
    //       'void' (die Anfrage ist nie angekommen; der Server hat es bestätigt),
    //       'taken' (nicht gesendet: Ein anderer Tab hat den Entwurf übernommen)
    constructor(kind, message) {
      super(message || kind);
      this.name = "ApiError";
      this.kind = kind;
    }
    // true: Der Server hat die Anfrage sicher abgelehnt, es wurde nichts
    // gespeichert. false: Der Ausgang ist offen (Netz weg, Zeitüberschreitung,
    // Serverfehler) – ein Teil kann gespeichert sein.
    get definite() {
      return ["auth", "forbidden", "invalid", "offline", "gone", "superseded", "void", "taken"].includes(this.kind);
    }
  };
  function kindForStatus(status) {
    if (status === 401) return "auth";
    if (status === 403) return "forbidden";
    if (status === 422) return "invalid";
    return "server";
  }
  var ASK_LIMIT_MS = 12e4;
  var within = (ms, fetchImpl = (...args) => globalThis.fetch(...args)) => (url, options) => {
    if (!globalThis.AbortController) return fetchImpl(url, options);
    const control = new globalThis.AbortController();
    globalThis.setTimeout(() => control.abort(), ms);
    return fetchImpl(url, { ...options, signal: control.signal });
  };
  async function readJson(response) {
    const type = response.headers.get("Content-Type") || "";
    if (!type.includes("json")) throw new ApiError("auth", "Antwort ist kein JSON");
    try {
      return await response.json();
    } catch (error) {
      throw new ApiError("server", error?.message);
    }
  }
  var csrfToken = () => globalThis.document?.querySelector('meta[name="csrf-token"]')?.content ?? "";
  async function postJson(url, body, fetchImpl = globalThis.fetch, token = csrfToken()) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-CSRF-Token": token,
          "X-Requested-With": "XMLHttpRequest"
        },
        body: JSON.stringify(body)
      });
    } catch (error) {
      throw new ApiError("network", error?.message);
    }
    if (!response.ok) {
      const detail = [403, 404, 409, 422].includes(response.status) ? await response.json().catch(() => null) : null;
      const known = response.status === 409 && ["superseded", "duplicate"].includes(detail?.reason) ? detail.reason : kindForStatus(response.status);
      const kind = response.status === 404 ? "gone" : known;
      throw new ApiError(kind, typeof detail?.error === "string" ? detail.error : `HTTP ${response.status}`);
    }
    return readJson(response);
  }
  var newSaveId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte2) => byte2.toString(16).padStart(2, "0")).join("");
  function settleSave(url, body, token, fetchImpl = globalThis.fetch) {
    return postJson(url, body, fetchImpl, token);
  }
  async function getJson(url, fetchImpl = globalThis.fetch, { gone = false } = {}) {
    let response;
    try {
      response = await fetchImpl(url, {
        credentials: "same-origin",
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }
      });
    } catch (error) {
      throw new ApiError("network", error?.message);
    }
    if (!response.ok) throw new ApiError(gone && response.status === 404 ? "gone" : kindForStatus(response.status), `HTTP ${response.status}`);
    return readJson(response);
  }
  function getData(url, { settle: settle2 = false } = {}, fetchImpl = globalThis.fetch) {
    return getJson(settle2 ? `${url}${url.includes("?") ? "&" : "?"}settle=1` : url, fetchImpl);
  }
  async function fetchToken(url, fetchImpl = globalThis.fetch) {
    const reply = await getJson(url, fetchImpl);
    if (typeof reply?.token !== "string" || !reply.token) throw new ApiError("server", "kein Token");
    return reply.token;
  }
  function getDetails(url, { ids = [], fresh = [], history = false, state = false } = {}, fetchImpl = globalThis.fetch) {
    const params = new URLSearchParams();
    if (ids.length) params.set("ids", ids.join(","));
    if (fresh.length) params.set("new", fresh.map((pair) => pair.join(":")).join(","));
    if (history) params.set("history", "1");
    if (state) params.set("state", "1");
    const query = params.toString();
    return getJson(query ? `${url}${url.includes("?") ? "&" : "?"}${query}` : url, fetchImpl);
  }
  function postComment(url, body, token, fetchImpl = globalThis.fetch) {
    return postJson(url, body, fetchImpl, token);
  }
  function getQuery(url, id, fetchImpl = globalThis.fetch) {
    return getJson(`${url}${url.includes("?") ? "&" : "?"}id=${encodeURIComponent(id)}`, fetchImpl, { gone: true });
  }

  // frontend/src/state/queryhits.js
  function createQueryHits({ load, onChange }) {
    let query = null;
    let ids = null;
    let state = "idle";
    let run = 0;
    let askedFor = null;
    return {
      get ids() {
        return ids;
      },
      get state() {
        return state;
      },
      choose(next) {
        if (next === query) return;
        query = next;
        ids = null;
        askedFor = null;
        state = "idle";
        run += 1;
      },
      refresh() {
        askedFor = null;
      },
      ensure(issues) {
        if (query == null || askedFor === issues) return;
        askedFor = issues;
        run += 1;
        const mine = run;
        const first = ids === null;
        if (first) state = "loading";
        load(query).then((reply) => {
          if (mine !== run) return;
          ids = new Set(reply.ids);
          state = "idle";
          onChange({ first });
        }, (error) => {
          if (mine !== run) return;
          ids = null;
          state = error instanceof ApiError && error.kind === "gone" ? "gone" : "failed";
          onChange({ first: false });
        });
      }
    };
  }

  // frontend/src/i18n.js
  var dictionary = {};
  function initI18n(dict) {
    dictionary = dict && typeof dict === "object" ? dict : {};
  }
  function t(key, vars = {}) {
    let template = dictionary;
    for (const part of String(key).split(".")) template = template?.[part];
    if (typeof template !== "string") return key;
    return template.replace(/%\{(\w+)\}/g, (match, name) => name in vars ? String(vars[name]) : match);
  }

  // frontend/src/version.js
  var BUNDLE_VERSION = "1.1.4";

  // frontend/src/model/tree.js
  var keyOf = (issue) => issue.key ?? `i${issue.id}`;
  var rank = (issue) => issue.id != null ? [0, issue.id] : [1, Number(String(issue.key).slice(1))];
  function buildTree(payload) {
    const rootKey = payload.root;
    const nodes = /* @__PURE__ */ new Map();
    const make = (key, kind, data, parent) => {
      const node = {
        key,
        kind,
        id: data.id ?? null,
        parent,
        children: [],
        data,
        extParent: null,
        extOmitted: null,
        openBelow: false,
        state: data.state ?? null,
        changed: data.changed ?? [],
        held: data.held ?? null,
        removed: false
      };
      nodes.set(key, node);
      return node;
    };
    for (const project of payload.projects) {
      const key = `p${project.id}`;
      make(key, "project", project, key === rootKey || project.parent_id == null ? null : `p${project.parent_id}`);
    }
    const issues = [...payload.issues].sort((a, b) => {
      const [groupA, numberA] = rank(a);
      const [groupB, numberB] = rank(b);
      return groupA - groupB || numberA - numberB;
    });
    const issueKeys = new Set(issues.map(keyOf));
    const omitted = payload.omitted_parents ?? null;
    for (const issue of issues) {
      const projectKey = `p${issue.project_id}`;
      let parent = projectKey;
      let extParent = null;
      if (issue.parent_key !== void 0) {
        if (issueKeys.has(issue.parent_key) || nodes.has(issue.parent_key)) parent = issue.parent_key;
      } else if (issue.parent_id != null) {
        if (issueKeys.has(`i${issue.parent_id}`)) parent = `i${issue.parent_id}`;
        else extParent = issue.parent_id;
      }
      const node = make(keyOf(issue), "issue", issue, parent);
      node.extParent = extParent;
      if (extParent != null && omitted && Object.hasOwn(omitted, extParent)) node.extOmitted = omitted[extParent] ? "closed" : "cut";
    }
    const attach = (key) => {
      const node = nodes.get(key);
      if (key === rootKey) return;
      if (!node.parent || !nodes.has(node.parent)) node.parent = rootKey;
      nodes.get(node.parent).children.push(key);
    };
    for (const project of payload.projects) attach(`p${project.id}`);
    for (const issue of issues) attach(keyOf(issue));
    breakCycles(nodes, rootKey, issues, issueKeys);
    const tree = { rootKey, nodes };
    for (const node of nodes.values()) {
      if (node.state !== "deleted") continue;
      node.removed = true;
      for (const key of descendants(tree, node.key)) nodes.get(key).removed = true;
    }
    markOpenBelow(nodes, rootKey);
    return tree;
  }
  function breakCycles(nodes, rootKey, issues, issueKeys) {
    const reached = () => {
      const found = /* @__PURE__ */ new Set([rootKey]);
      const stack = [rootKey];
      while (stack.length) {
        for (const child of nodes.get(stack.pop()).children) {
          if (!found.has(child)) {
            found.add(child);
            stack.push(child);
          }
        }
      }
      return found;
    };
    let seen = reached();
    if (seen.size === nodes.size) return;
    const rehang = (node, parent) => {
      const old = nodes.get(node.parent);
      if (old) old.children = old.children.filter((key) => key !== node.key);
      node.parent = nodes.has(parent) && parent !== node.key ? parent : rootKey;
      nodes.get(node.parent).children.push(node.key);
      seen = reached();
    };
    for (const issue of issues) {
      const node = nodes.get(keyOf(issue));
      if (seen.has(node.key) || issue.parent_key === void 0) continue;
      const home = issue.parent_id != null && issueKeys.has(`i${issue.parent_id}`) ? `i${issue.parent_id}` : `p${issue.project_id}`;
      rehang(node, home);
    }
    for (const issue of issues) {
      const node = nodes.get(keyOf(issue));
      if (!seen.has(node.key)) rehang(node, `p${issue.project_id}`);
    }
    for (const node of nodes.values()) {
      if (!seen.has(node.key)) rehang(node, rootKey);
    }
  }
  function markOpenBelow(nodes, rootKey) {
    const order = [];
    const stack = [rootKey];
    while (stack.length) {
      const key = stack.pop();
      order.push(key);
      for (const child of nodes.get(key).children) stack.push(child);
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const node = nodes.get(order[i]);
      if (!node.parent) continue;
      if (staysVisible(node) || node.openBelow) nodes.get(node.parent).openBelow = true;
    }
  }
  var staysVisible = (node) => node.kind === "issue" && (!node.data.closed || node.state != null);
  function visibleChildren(tree, key, { showClosed }) {
    const node = tree.nodes.get(key);
    if (!node) return [];
    if (showClosed) return [...node.children];
    return node.children.filter((childKey) => {
      const child = tree.nodes.get(childKey);
      return child.kind === "project" || staysVisible(child) || child.openBelow;
    });
  }
  function descendants(tree, key) {
    const out = [];
    const stack = [...tree.nodes.get(key)?.children ?? []].reverse();
    while (stack.length) {
      const current = stack.pop();
      out.push(current);
      const children = tree.nodes.get(current).children;
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
    return out;
  }
  function isDescendant(tree, key, ancestorKey) {
    let current = tree.nodes.get(key)?.parent;
    while (current) {
      if (current === ancestorKey) return true;
      current = tree.nodes.get(current)?.parent;
    }
    return false;
  }
  function depthOf(tree, key) {
    let depth = 0;
    let current = tree.nodes.get(key)?.parent;
    while (current) {
      depth += 1;
      current = tree.nodes.get(current)?.parent;
    }
    return depth;
  }
  function projectIdOf(tree, key) {
    const node = tree.nodes.get(key);
    if (!node) return null;
    return node.kind === "project" ? node.id : node.data.project_id;
  }
  function foreignProject(tree, key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue" || !node.parent) return null;
    const own = node.data.project_id ?? null;
    return own != null && own !== projectIdOf(tree, node.parent) ? own : null;
  }
  function carriedAlong(tree, key) {
    const start2 = tree.nodes.get(key);
    if (!start2 || start2.kind !== "issue") return [];
    const follows = (node, parent) => node.kind === "issue" && (node.data.follows ?? node.data.project_id === parent.data.project_id);
    const out = [];
    const stack = [];
    const push = (parent) => {
      for (let i = parent.children.length - 1; i >= 0; i--) {
        const child = tree.nodes.get(parent.children[i]);
        if (follows(child, parent)) stack.push(child);
      }
    };
    push(start2);
    while (stack.length) {
      const node = stack.pop();
      out.push(node.key);
      push(node);
    }
    return out;
  }

  // frontend/src/model/rules.js
  var OK = { ok: true };
  var no = (reason) => ({ ok: false, reason });
  var GROUPED = Object.freeze({ ok: false, reason: "rules.grouped" });
  var projectOf = (payload, id) => payload.projects.find((project) => project.id === id);
  function allowed(project, permission, trackerId) {
    if (!project || !project.perms[permission]) return false;
    const limit = project.limits?.[permission];
    return !limit || limit.includes(trackerId);
  }
  function editable(payload, node) {
    if (node.state === "new") return true;
    const project = projectOf(payload, node.data.project_id);
    return allowed(project, "edit", node.data.tracker_id) || allowed(project, "edit_own", node.data.tracker_id) && node.data.author_id === payload.user?.id;
  }
  function canEditAnything(payload) {
    return payload.projects.some((project) => {
      const { add, edit: edit3, edit_own: editOwn, delete: del } = project.perms ?? {};
      return !project.closed && Boolean(add || edit3 || editOwn || del);
    });
  }
  function canCreateAnything(payload) {
    return payload.projects.some((project) => !project.closed && Boolean(project.perms?.add) && Boolean(project.trackers?.length));
  }
  function canCreateUnder(tree, payload, parentKey) {
    const parent = tree.nodes.get(parentKey);
    if (!parent || parent.removed) return no("rules.removed");
    const project = projectOf(payload, projectIdOf(tree, parentKey));
    if (project?.closed) return no("rules.closed");
    if (!project?.perms.add || !project.trackers?.length) return no("rules.no_add");
    if (parent.kind === "issue" && !project.perms.subtasks) return no("rules.no_subtasks");
    return OK;
  }
  function canRename(tree, payload, key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue") return no("rules.is_project");
    if (node.removed) return no("rules.removed");
    return editable(payload, node) ? OK : no("rules.no_edit");
  }
  function canDrag(tree, payload, key) {
    return canRename(tree, payload, key);
  }
  function canDelete(tree, payload, key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue") return no("rules.is_project");
    if (node.removed) return no("rules.removed");
    if (node.state === "new") return OK;
    const deletable = (item) => item.state === "new" || allowed(projectOf(payload, item.data.project_id), "delete", item.data.tracker_id);
    if (!deletable(node)) return no("rules.no_delete");
    const below = descendants(tree, key).map((childKey) => tree.nodes.get(childKey));
    return below.every(deletable) ? OK : no("rules.no_delete_below");
  }
  function canMove(tree, payload, key, targetKey) {
    const node = tree.nodes.get(key);
    const target = tree.nodes.get(targetKey);
    if (!node || node.kind !== "issue") return no("rules.is_project");
    if (!target || node.removed || target.removed) return no("rules.removed");
    if (key === targetKey) return no("rules.self");
    if (isDescendant(tree, targetKey, key)) return no("rules.own_descendant");
    if (node.parent === targetKey) return no("rules.same_parent");
    if (!editable(payload, node)) return no("rules.no_edit");
    const project = projectOf(payload, projectIdOf(tree, targetKey));
    if (project?.closed) return no("rules.closed");
    if (project?.id !== node.data.project_id && !project?.perms.add) return no("rules.no_add_target");
    const hadParent = tree.nodes.get(node.parent)?.kind === "issue" || node.extParent != null;
    if ((target.kind === "issue" || hadParent) && !project?.perms.subtasks) return no("rules.no_subtasks");
    return OK;
  }
  function canDetach(tree, payload, key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue") return no("rules.is_project");
    if (node.removed) return no("rules.removed");
    if (node.extParent == null) return no("rules.no_outside_parent");
    if (!editable(payload, node)) return no("rules.no_edit");
    const project = projectOf(payload, node.data.project_id);
    if (project?.closed) return no("rules.closed");
    return project?.perms.subtasks ? OK : no("rules.no_subtasks");
  }
  function defaultTracker(tree, payload, parentKey) {
    const parent = tree.nodes.get(parentKey);
    const trackers = projectOf(payload, projectIdOf(tree, parentKey))?.trackers ?? [];
    if (parent?.kind === "issue" && trackers.includes(parent.data.tracker_id)) return parent.data.tracker_id;
    return trackers[0] ?? null;
  }
  function movesProject(tree, key, targetKey) {
    const from = projectIdOf(tree, key);
    const to = projectIdOf(tree, targetKey);
    if (from == null || to == null || from === to) return null;
    return { from, to, issues: [key, ...carriedAlong(tree, key)] };
  }

  // frontend/src/layout/order.js
  function sortByRank(keys, rankOf) {
    const ranked = [];
    const rest = [];
    keys.forEach((key, index) => {
      const rank2 = rankOf(key);
      if (Number.isFinite(rank2)) ranked.push({ key, rank: rank2, index });
      else rest.push(key);
    });
    ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
    return [...ranked.map((item) => item.key), ...rest];
  }
  function ranksAfterInsert(siblings, key, beforeKey = null) {
    const order = siblings.filter((item) => item !== key);
    const at = beforeKey == null ? -1 : order.indexOf(beforeKey);
    order.splice(at < 0 ? order.length : at, 0, key);
    return Object.fromEntries(order.map((item, index) => [item, index]));
  }
  var EDGE_ZONE = 0.25;
  var REACH = 16;
  var MARK_OFFSET = 8;
  function slotAt(boxes, kidsOf, point, { exclude = /* @__PURE__ */ new Set(), gap = 10 } = {}) {
    for (const parent of boxes.keys()) {
      if (exclude.has(parent)) continue;
      const stack = (kidsOf(parent) || []).filter((key) => boxes.has(key) && !boxes.get(key).free);
      for (let index = 0; index < stack.length; index += 1) {
        const key = stack[index];
        if (exclude.has(key)) continue;
        const box = boxes.get(key);
        if (point.x < box.x || point.x > box.x + box.w) continue;
        const neighbour2 = (step) => {
          for (let i = index + step; i >= 0 && i < stack.length; i += step) {
            if (boxes.get(stack[i]).dir === box.dir) return boxes.get(stack[i]);
          }
          return null;
        };
        const above = neighbour2(-1);
        const below = neighbour2(1);
        const roomAbove = Math.max(0, above ? box.y - (above.y + above.h) : gap) / 2;
        const roomBelow = Math.max(0, below ? below.y - (box.y + box.h) : gap) / 2;
        if (point.y < box.y - Math.min(roomAbove, REACH)) continue;
        if (point.y > box.y + box.h + Math.min(roomBelow, REACH)) continue;
        const rel = (point.y - box.y) / box.h;
        if (rel < EDGE_ZONE) {
          return { parent, before: key, dir: box.dir, x: box.x, y: box.y - Math.min(roomAbove, MARK_OFFSET), w: box.w };
        }
        if (rel > 1 - EDGE_ZONE) {
          let before = null;
          for (let i = index + 1; i < stack.length && before === null; i += 1) {
            if (!exclude.has(stack[i])) before = stack[i];
          }
          return { parent, before, dir: box.dir, x: box.x, y: box.y + box.h + Math.min(roomBelow, MARK_OFFSET), w: box.w };
        }
        return null;
      }
    }
    return null;
  }

  // frontend/src/model/position.js
  var MAX_OFFSET = 5e3;
  function freePos(entry) {
    const pos = entry?.pos;
    if (!Array.isArray(pos) || pos.length !== 2) return null;
    if (!Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) return null;
    const along = Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, pos[0]));
    const dy = Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, pos[1]));
    return along === pos[0] && dy === pos[1] ? pos : [along, dy];
  }

  // frontend/src/model/arrange.js
  var FIELDS = ["pos", "side", "rank"];
  var localOf = (overlay) => overlay.layout ?? {};
  var loadedOf = (payload) => payload.layout?.nodes ?? {};
  var isNew = (key) => key[0] === "n";
  var placed = (payload, key) => loadedOf(payload)[key]?.parent != null;
  function canSaveLayout(payload) {
    return payload.layout?.can_save === true;
  }
  var samePos = (a, b) => a == null || b == null ? a == null && b == null : a[0] === b[0] && a[1] === b[1];
  var sameValue = (field, a, b) => field === "pos" ? samePos(a ?? null, b ?? null) : (a ?? null) === (b ?? null);
  function clean({ pos = null, side = null, rank: rank2 = null }) {
    const free = freePos({ pos });
    return {
      pos: free ? [free[0], free[1]] : null,
      side: side === "L" || side === "R" ? side : null,
      rank: Number.isInteger(rank2) && rank2 >= 0 ? rank2 : null
    };
  }
  var blank = (entry) => entry.pos == null && entry.side == null && entry.rank == null;
  function baseFor(payload, key, parent) {
    const loaded2 = loadedOf(payload)[key];
    return loaded2 && loaded2.parent === parent ? loaded2 : null;
  }
  function deltaOf(patch, base) {
    const out = { parent: patch.parent };
    let any = false;
    for (const field of FIELDS) {
      if (!(field in patch) || sameValue(field, patch[field], base?.[field])) continue;
      out[field] = patch[field] ?? null;
      any = true;
    }
    return any ? out : null;
  }
  function entryFor(payload, overlay, tree, key) {
    return entryIn(localOf(overlay), payload, tree, key);
  }
  function entryIn(layout, payload, tree, key) {
    const parent = tree.nodes.get(key)?.parent;
    if (!parent) return null;
    const local = layout[key];
    if (local === null) return null;
    const base = baseFor(payload, key, parent);
    const patch = local && local.parent === parent ? local : null;
    if (!base && !patch) return null;
    const entry = { parent };
    for (const field of FIELDS) entry[field] = (patch && field in patch ? patch[field] : base?.[field]) ?? null;
    return blank(entry) ? null : entry;
  }
  function orderedChildren(payload, overlay, tree, key) {
    const node = tree.nodes.get(key);
    if (!node) return [];
    return sortByRank(node.children, (child) => entryFor(payload, overlay, tree, child)?.rank);
  }
  function put(layout, payload, tree, key, values) {
    const parent = tree.nodes.get(key).parent;
    const delta = deltaOf({ parent, ...clean(values) }, baseFor(payload, key, parent));
    if (delta) layout[key] = delta;
    else delete layout[key];
  }
  var samePatch = (a, b) => a.parent === b.parent && FIELDS.every((field) => field in a === field in b && (!(field in a) || sameValue(field, a[field], b[field])));
  function sameLayout(a, b) {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((key) => key in b && (a[key] === null || b[key] === null ? a[key] === b[key] : samePatch(a[key], b[key])));
  }
  function edit(overlay, change) {
    const layout = structuredClone(localOf(overlay));
    change(layout);
    return sameLayout(layout, localOf(overlay)) ? overlay : { ...overlay, layout };
  }
  function pinSides(layout, payload, tree, sides, except) {
    for (const key of tree.nodes.get(tree.rootKey).children) {
      const side = sides?.[key];
      if (key === except || side !== "L" && side !== "R") continue;
      const current = entryIn(layout, payload, tree, key) ?? {};
      if (current.side !== side) put(layout, payload, tree, key, { ...current, side });
    }
  }
  function placeNode(overlay, payload, tree, key, { pos, side = null, sides = null }) {
    const node = tree.nodes.get(key);
    if (!node?.parent || !freePos({ pos })) return overlay;
    const current = entryFor(payload, overlay, tree, key) ?? {};
    const main = node.parent === tree.rootKey;
    return edit(overlay, (layout) => {
      put(layout, payload, tree, key, { ...current, pos, side: main ? side ?? current.side : current.side });
      if (main) pinSides(layout, payload, tree, sides, key);
    });
  }
  function resetPosition(overlay, payload, tree, key) {
    const current = entryFor(payload, overlay, tree, key);
    if (!current?.pos) return overlay;
    return edit(overlay, (layout) => put(layout, payload, tree, key, { ...current, pos: null }));
  }
  function insertNode(overlay, payload, tree, key, beforeKey = null, { side = null, sides = null } = {}) {
    const node = tree.nodes.get(key);
    if (!node?.parent || key === beforeKey) return overlay;
    const main = node.parent === tree.rootKey;
    const siblings = orderedChildren(payload, overlay, tree, node.parent);
    const ranks = ranksAfterInsert(siblings, key, beforeKey);
    const own = entryFor(payload, overlay, tree, key) ?? {};
    const newSide = main ? side ?? own.side : own.side;
    const order = Object.keys(ranks).sort((a, b) => ranks[a] - ranks[b]);
    const unchanged = !own.pos && (newSide ?? null) === (own.side ?? null) && order.every((item, index) => item === siblings[index]);
    if (unchanged) return overlay;
    if (main && sides && !own.pos && newSide && newSide === (own.side ?? sides[key])) {
      const onSide = (list) => list.filter((item) => item === key || sides[item] === newSide);
      const was = onSide(siblings);
      if (onSide(order).every((item, index) => item === was[index])) return overlay;
    }
    return edit(overlay, (layout) => {
      for (const sibling of order) {
        const current = sibling === key ? { ...own, pos: null, side: newSide } : entryFor(payload, overlay, tree, sibling) ?? {};
        put(layout, payload, tree, sibling, { ...current, rank: ranks[sibling] });
      }
      if (main) pinSides(layout, payload, tree, sides, key);
    });
  }
  function resetLayout(overlay, payload) {
    return edit(overlay, (layout) => {
      for (const key of Object.keys(layout)) delete layout[key];
      for (const key of Object.keys(loadedOf(payload))) if (placed(payload, key)) layout[key] = null;
    });
  }
  function discardLayout(overlay) {
    return Object.keys(localOf(overlay)).length ? { ...overlay, layout: {} } : overlay;
  }
  function dropLayoutKeys(overlay, keys) {
    return edit(overlay, (layout) => {
      for (const key of keys) delete layout[key];
    });
  }
  function carryOnLayout(overlay, sent, was, payload) {
    const before = { layout: { nodes: was ?? {} } };
    return edit(overlay, (layout) => {
      for (const [key, entry] of Object.entries(sent ?? {})) {
        const wanted = entry ?? (placed(before, key) ? { parent: was[key].parent, pos: null, side: null, rank: null } : {});
        const local = layout[key];
        if (wanted.parent == null || local === null || local && local.parent !== wanted.parent) continue;
        const old = baseFor(before, key, wanted.parent);
        const now = baseFor(payload, key, wanted.parent);
        const back = {};
        for (const field of FIELDS) {
          if (!(field in wanted) || local && field in local) continue;
          const arrived = sameValue(field, now?.[field], wanted[field]) && !sameValue(field, old?.[field], wanted[field]);
          if (arrived) back[field] = old?.[field] ?? null;
        }
        if (Object.keys(back).length) layout[key] = { parent: wanted.parent, ...local, ...back };
      }
    });
  }
  function effective(payload, overlay, tree) {
    const out = [];
    for (const [key, local] of Object.entries(localOf(overlay))) {
      if (local === null) {
        if (placed(payload, key)) out.push([key, null]);
        continue;
      }
      if (tree.nodes.get(key)?.parent !== local.parent) continue;
      const delta = deltaOf(local, baseFor(payload, key, local.parent));
      if (delta) out.push([key, delta]);
    }
    return out;
  }
  function layoutChangedKeys(payload, overlay, tree) {
    return effective(payload, overlay, tree).map(([key]) => key);
  }
  function layoutChanges(payload, overlay, tree, baseParentOf) {
    const nodes = {};
    for (const [key, entry] of effective(payload, overlay, tree)) {
      if (isNew(key)) continue;
      if (entry === null || baseParentOf(key) === entry.parent) nodes[key] = entry;
    }
    return nodes;
  }
  function rebaseLayout(layout, payload, renamed = (key) => key, exists = () => true) {
    const out = {};
    for (const [oldKey, entry] of Object.entries(layout ?? {})) {
      const key = renamed(oldKey);
      if (!exists(key)) continue;
      if (entry === null) {
        if (placed(payload, key)) out[key] = null;
        continue;
      }
      const next = { ...entry, parent: renamed(entry.parent) };
      const delta = deltaOf(next, baseFor(payload, key, next.parent));
      if (delta) out[key] = delta;
    }
    return out;
  }

  // frontend/src/model/decor.js
  var COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "violet", "pink", "grey"];
  var ICONS = ["flag", "star", "question", "attention", "check", "clock", "idea", "risk", "lock", "pin"];
  var MAX_ICONS = 3;
  var localOf2 = (overlay) => overlay.decor ?? {};
  var isNew2 = (key) => key[0] === "n";
  var sameList = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);
  function loadedFor(payload, key) {
    const entry = payload.layout?.nodes?.[key];
    return { color: entry?.color ?? null, icons: entry?.icons ?? [] };
  }
  function decorFor(payload, overlay, key) {
    const base = loadedFor(payload, key);
    const local = localOf2(overlay)[key];
    return {
      color: local && "color" in local ? local.color : base.color,
      icons: [...local && "icons" in local ? local.icons : base.icons]
    };
  }
  function deltaOf2(wanted, base) {
    const out = {};
    if ("color" in wanted && (wanted.color ?? null) !== base.color) out.color = wanted.color ?? null;
    if ("icons" in wanted && !sameList(wanted.icons, base.icons)) out.icons = [...wanted.icons];
    return Object.keys(out).length ? out : null;
  }
  var sameDelta = (a, b) => a == null || b == null ? a == null && b == null : "color" in a === "color" in b && a.color === b.color && "icons" in a === "icons" in b && (!("icons" in a) || sameList(a.icons, b.icons));
  function edit2(overlay, payload, keys, change) {
    const decor = { ...localOf2(overlay) };
    let any = false;
    for (const key of keys) {
      const wanted = change(decorFor(payload, overlay, key));
      if (!wanted) continue;
      const delta = deltaOf2({ ...decor[key], ...wanted }, loadedFor(payload, key));
      if (sameDelta(delta, decor[key])) continue;
      if (delta) decor[key] = delta;
      else delete decor[key];
      any = true;
    }
    return any ? { ...overlay, decor } : overlay;
  }
  function setColor(overlay, payload, keys, color) {
    if (color !== null && !COLORS.includes(color)) return overlay;
    return edit2(overlay, payload, keys, () => ({ color }));
  }
  function canAddIcon(payload, overlay, keys, icon) {
    const now = keys.map((key) => decorFor(payload, overlay, key).icons);
    return now.every((icons) => icons.includes(icon)) || now.some((icons) => !icons.includes(icon) && icons.length < MAX_ICONS);
  }
  function toggleIcon(overlay, payload, keys, icon) {
    if (!ICONS.includes(icon)) return overlay;
    const everywhere = keys.length > 0 && keys.every((key) => decorFor(payload, overlay, key).icons.includes(icon));
    return edit2(overlay, payload, keys, ({ icons }) => {
      if (everywhere) return { icons: icons.filter((item) => item !== icon) };
      return icons.includes(icon) || icons.length >= MAX_ICONS ? null : { icons: [...icons, icon] };
    });
  }
  function clearIcons(overlay, payload, keys) {
    return edit2(overlay, payload, keys, ({ icons }) => icons.length ? { icons: [] } : null);
  }
  function branchColors(tree, colorOf) {
    const out = /* @__PURE__ */ new Map();
    const stack = [[tree.rootKey, null]];
    while (stack.length) {
      const [key, inherited] = stack.pop();
      const color = colorOf(key) ?? inherited;
      if (color) out.set(key, color);
      for (const child of tree.nodes.get(key)?.children ?? []) stack.push([child, color]);
    }
    return out;
  }
  function effective2(payload, overlay, exists) {
    const out = [];
    for (const [key, local] of Object.entries(localOf2(overlay))) {
      if (!exists(key)) continue;
      const delta = deltaOf2(local, loadedFor(payload, key));
      if (delta) out.push([key, delta]);
    }
    return out;
  }
  function decorChangedKeys(payload, overlay, exists) {
    return effective2(payload, overlay, exists).map(([key]) => key);
  }
  function decorChanges(payload, overlay, exists) {
    return Object.fromEntries(effective2(payload, overlay, exists).filter(([key]) => !isNew2(key)));
  }
  function discardDecor(overlay) {
    return Object.keys(localOf2(overlay)).length ? { ...overlay, decor: {} } : overlay;
  }
  function dropDecorKeys(overlay, keys) {
    const decor = { ...localOf2(overlay) };
    let any = false;
    for (const key of keys) {
      if (!(key in decor)) continue;
      delete decor[key];
      any = true;
    }
    return any ? { ...overlay, decor } : overlay;
  }
  function carryOnDecor(overlay, sent, was, payload) {
    const before = { layout: { nodes: was ?? {} } };
    const decor = { ...localOf2(overlay) };
    let any = false;
    for (const [key, wanted] of Object.entries(sent ?? {})) {
      if (!wanted) continue;
      const old = loadedFor(before, key);
      const now = loadedFor(payload, key);
      const back = {};
      const open = (field) => field in wanted && !(decor[key] && field in decor[key]);
      if (open("color") && now.color === wanted.color && old.color !== wanted.color) back.color = old.color;
      if (open("icons") && sameList(now.icons, wanted.icons) && !sameList(old.icons, wanted.icons)) back.icons = [...old.icons];
      if (!Object.keys(back).length) continue;
      decor[key] = { ...decor[key], ...back };
      any = true;
    }
    return any ? { ...overlay, decor } : overlay;
  }
  function rebaseDecor(decor, payload, renamed = (key) => key, exists = () => true) {
    const out = {};
    for (const [oldKey, local] of Object.entries(decor ?? {})) {
      const key = renamed(oldKey);
      if (!exists(key)) continue;
      const delta = deltaOf2(local, loadedFor(payload, key));
      if (delta) out[key] = delta;
    }
    return out;
  }

  // frontend/src/model/frames.js
  var MAX_LABEL = 60;
  var KINDS = ["branch", "nodes"];
  var localOf3 = (overlay) => overlay.frames ?? {};
  var isNew3 = (key) => key[0] === "n";
  var isFresh = (key) => key[0] === "x";
  var numberOf = (key) => Number(key.slice(1));
  var cleanLabel = (label) => String(label ?? "").trim().slice(0, MAX_LABEL).trim();
  var sameMembers = (a, b) => a.length === b.length && a.every((key) => b.includes(key));
  var sameFrame = (a, b) => a.label === b.label && a.color === b.color && a.kind === b.kind && sameMembers(a.nodes, b.nodes);
  function presentIn(payload) {
    const keys = /* @__PURE__ */ new Set([
      ...(payload.issues ?? []).map((issue) => `i${issue.id}`),
      ...(payload.projects ?? []).map((project) => `p${project.id}`)
    ]);
    return (key) => keys.has(key);
  }
  function loadedOf2(payload) {
    const out = /* @__PURE__ */ new Map();
    for (const { id, label, color, kind, nodes } of payload.layout?.frames ?? []) {
      out.set(`f${id}`, { label: label ?? "", color, kind, nodes: [...nodes] });
    }
    return out;
  }
  function framesFor(payload, overlay) {
    const local = localOf3(overlay);
    const out = [];
    for (const [key, frame] of loadedOf2(payload)) {
      if (local[key] === null) continue;
      out.push({ key, ...local[key] ? { ...local[key], nodes: frame.nodes } : frame });
    }
    const fresh = Object.keys(local).filter((key) => isFresh(key) && local[key]).sort((a, b) => numberOf(a) - numberOf(b));
    for (const key of fresh) out.push({ key, ...local[key] });
    return out.map((frame) => ({ ...frame, nodes: [...frame.nodes] }));
  }
  function addFrame(overlay, { kind, nodes, color = "blue", label = "" }) {
    const members = [...new Set(nodes ?? [])];
    const usable = KINDS.includes(kind) && COLORS.includes(color) && members.length > 0 && (kind !== "branch" || members.length === 1);
    if (!usable) return { overlay, key: null };
    const seq = (overlay.frameSeq ?? 0) + 1;
    const key = `x${seq}`;
    const frame = { label: cleanLabel(label), color, kind, nodes: members };
    return { overlay: { ...overlay, frames: { ...localOf3(overlay), [key]: frame }, frameSeq: seq }, key };
  }
  function updateFrame(overlay, payload, key, { label, color } = {}) {
    const current = framesFor(payload, overlay).find((frame) => frame.key === key);
    if (!current || color !== void 0 && !COLORS.includes(color)) return overlay;
    const next = {
      label: label === void 0 ? current.label : cleanLabel(label),
      color: color ?? current.color,
      kind: current.kind,
      nodes: current.nodes
    };
    if (sameFrame(next, current)) return overlay;
    const frames = { ...localOf3(overlay) };
    const loaded2 = loadedOf2(payload).get(key);
    if (loaded2 && sameFrame(next, loaded2)) delete frames[key];
    else frames[key] = next;
    return { ...overlay, frames };
  }
  function removeFrame(overlay, payload, key) {
    const local = localOf3(overlay);
    const frames = { ...local };
    if (isFresh(key)) {
      if (!local[key]) return overlay;
      delete frames[key];
    } else {
      if (!loadedOf2(payload).has(key) || local[key] === null) return overlay;
      frames[key] = null;
    }
    return { ...overlay, frames };
  }
  function effective3(payload, overlay, exists) {
    const loaded2 = loadedOf2(payload);
    const out = [];
    for (const [key, local] of Object.entries(localOf3(overlay))) {
      const base = loaded2.get(key);
      if (!isFresh(key) && !base) continue;
      if (local === null) {
        out.push([key, null]);
        continue;
      }
      const frame = { ...local, nodes: (base ?? local).nodes.filter(exists) };
      if (!frame.nodes.length) {
        if (base) out.push([key, null]);
      } else if (!base || !sameFrame(frame, base)) {
        out.push([key, frame]);
      }
    }
    return out;
  }
  function frameChangedKeys(payload, overlay, exists) {
    return effective3(payload, overlay, exists).map(([key]) => key);
  }
  function frameChanges(payload, overlay, exists) {
    return Object.fromEntries(effective3(payload, overlay, exists).filter(([, frame]) => frame === null || !frame.nodes.some(isNew3)));
  }
  function discardFrames(overlay) {
    return Object.keys(localOf3(overlay)).length ? { ...overlay, frames: {} } : overlay;
  }
  function dropFrameKeys(overlay, keys) {
    const frames = { ...localOf3(overlay) };
    let any = false;
    for (const key of keys) {
      if (!(key in frames)) continue;
      delete frames[key];
      any = true;
    }
    return any ? { ...overlay, frames } : overlay;
  }
  function adoptFrames(overlay, created) {
    const local = localOf3(overlay);
    if (!Object.keys(created ?? {}).some((key) => key in local)) return overlay;
    return { ...overlay, frames: Object.fromEntries(Object.entries(local).map(([key, frame]) => [created[key] ?? key, frame])) };
  }
  function settleSentFrames(overlay, sent, created, payload = null) {
    const arrived = Object.entries(created ?? {}).filter(([key]) => sent?.[key]);
    if (!arrived.length) return overlay;
    const present = payload ? presentIn(payload) : () => true;
    const frames = { ...localOf3(overlay) };
    for (const [key, saved] of arrived) {
      const mine = frames[key];
      if (mine && mine.kind === sent[key].kind && sameMembers(mine.nodes.filter(present), sent[key].nodes.filter(present))) {
        delete frames[key];
        frames[saved] = mine;
      } else {
        frames[saved] = null;
      }
    }
    return { ...overlay, frames };
  }
  var CLOCK_SLACK_MS = 5e3;
  function savedByMe(frame, me, since, mark) {
    if (frame.by === void 0) return true;
    if (frame.by == null || frame.by !== me) return false;
    if (mark != null) return frame.id > mark;
    return since == null || frame.at == null || Date.parse(frame.at) >= Date.parse(since) - CLOCK_SLACK_MS;
  }
  function matchCreatedFrames(sent, known, payload, since = null, mark = null) {
    const created = {};
    const taken = /* @__PURE__ */ new Set();
    const mine = new Set((payload.layout?.frames ?? []).filter((frame) => savedByMe(frame, payload.user?.id, since, mark)).map((frame) => `f${frame.id}`));
    const loaded2 = [...loadedOf2(payload)].filter(([savedKey]) => mine.has(savedKey));
    const present = presentIn(payload);
    for (const [key, sentFrame] of Object.entries(sent ?? {})) {
      if (!isFresh(key) || !sentFrame) continue;
      const frame = { ...sentFrame, nodes: sentFrame.nodes.filter(present) };
      if (!frame.nodes.length) continue;
      const match = loaded2.find(([savedKey, saved]) => !known.has(savedKey) && !taken.has(savedKey) && sameFrame(saved, frame));
      if (!match) continue;
      created[key] = match[0];
      taken.add(match[0]);
    }
    return created;
  }
  function dropSentFrames(overlay, sent) {
    const local = localOf3(overlay);
    return dropFrameKeys(overlay, Object.entries(sent).filter(([key, frame]) => key in local && (frame && local[key] ? sameFrame(frame, local[key]) : frame === local[key])).map(([key]) => key));
  }
  function carryOnFrames(overlay, sent, was, payload) {
    const loaded2 = loadedOf2(payload);
    const present = presentIn(payload);
    let next = overlay;
    for (const [key, wanted] of Object.entries(sent ?? {})) {
      const before = was?.[key];
      const local = localOf3(next)[key];
      const now = loaded2.get(key);
      if (isFresh(key) || !before || local === null) continue;
      if (wanted === null) {
        if (now) continue;
        const { label, color } = local ?? before;
        const made = addFrame(dropFrameKeys(next, [key]), { kind: before.kind, nodes: before.nodes.filter(present), color, label });
        if (made.key) next = made.overlay;
      } else if (now && !local) {
        const back = { ...now };
        for (const field of ["label", "color"]) {
          if (now[field] === wanted[field] && before[field] !== wanted[field]) back[field] = before[field];
        }
        if (!sameFrame(back, now)) next = { ...next, frames: { ...localOf3(next), [key]: back } };
      }
    }
    return next;
  }
  function rebaseFrames(frames, payload, renamed = (key) => key, exists = () => true) {
    const moved = Object.fromEntries(Object.entries(frames ?? {}).map(([key, frame]) => [key, frame && { ...frame, nodes: [...new Set(frame.nodes.map(renamed))] }]));
    return Object.fromEntries(effective3(payload, { frames: moved }, exists));
  }

  // frontend/src/model/fields.js
  var OK2 = { ok: true };
  var no2 = (reason) => ({ ok: false, reason });
  var FIELDS2 = [
    { name: "subject", kind: "text" },
    { name: "tracker_id", kind: "choice", lookup: "trackers" },
    { name: "status_id", kind: "choice", lookup: "statuses" },
    { name: "priority_id", kind: "choice", lookup: "priorities" },
    { name: "assigned_to_id", kind: "choice", lookup: "users", optional: true },
    { name: "fixed_version_id", kind: "choice", lookup: "versions", optional: true },
    { name: "start_date", kind: "date", optional: true },
    { name: "due_date", kind: "date", optional: true },
    { name: "estimated_hours", kind: "hours", optional: true },
    { name: "done_ratio", kind: "percent" },
    { name: "description", kind: "longtext", optional: true }
  ];
  var CORE = new Map(FIELDS2.map((field) => [field.name, field]));
  var CUSTOM = /^cf_\d+$/;
  var isCustomField = (field) => CUSTOM.test(field);
  var customId = (field) => Number(field.slice(3));
  var isDetailField = (field) => field === "description" || isCustomField(field);
  var customOf = (detail, field) => detail?.custom_fields?.find((item) => item.id === customId(field)) ?? null;
  var CUSTOM_KINDS = { string: "text", text: "longtext", int: "int", float: "float", date: "date", bool: "bool" };
  var CHOICE_FORMATS = ["list", "enumeration", "user", "version"];
  function fieldKind(field, detail = null) {
    if (CORE.has(field)) return CORE.get(field).kind;
    const custom = customOf(detail, field);
    if (!custom) return "readonly";
    if (CHOICE_FORMATS.includes(custom.format)) return custom.multiple ? "choices" : "choice";
    return CUSTOM_KINDS[custom.format] ?? "readonly";
  }
  function fieldState(detail, field) {
    if (!detail) return no2("rules.details_pending");
    if (!detail.editable) return no2("rules.no_edit");
    if (isCustomField(field)) {
      const custom = customOf(detail, field);
      if (!custom) return no2("rules.field_missing");
      return custom.editable && !detail.readonly?.includes(field) ? OK2 : no2("rules.field_readonly");
    }
    if (detail.hidden?.includes(field)) return no2("rules.field_hidden");
    if (detail.derived?.includes(field)) return no2("rules.field_derived");
    if (detail.readonly?.includes(field)) return no2("rules.field_readonly");
    return OK2;
  }
  function cleanValue(field, value) {
    return field === "subject" && typeof value === "string" ? value.trim() : value;
  }
  function isRequired(detail, field) {
    if (CORE.has(field) && !CORE.get(field).optional) return true;
    return Boolean(detail?.required?.includes(field));
  }
  function choicesOf(detail, field) {
    if (isCustomField(field)) return customOf(detail, field)?.choices?.map((choice) => choice.value) ?? null;
    return CORE.get(field)?.kind === "choice" ? detail?.choices?.[field] ?? [] : null;
  }
  function commonChoices(details, field) {
    if (!details.length) return null;
    const [first, ...rest] = details.map((detail) => choicesOf(detail, field));
    if (!first || rest.some((list) => !list)) return null;
    return first.filter((value) => rest.every((list) => list.includes(value)));
  }
  function choiceLabel(detail, field, value) {
    return customOf(detail, field)?.choices?.find((choice) => choice.value === value)?.label ?? null;
  }
  function detailValue(detail, field) {
    const value = field === "description" ? detail?.description : customOf(detail, field)?.value;
    return value == null || value === "" ? null : value;
  }
  var blank2 = (value) => value === "" || value === void 0 || Array.isArray(value) && !value.length ? null : value;
  function sameValue2(a, b) {
    const left = blank2(a);
    const right = blank2(b);
    if (Array.isArray(left) || Array.isArray(right)) {
      if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
      const sorted = [...right].sort();
      return [...left].sort().every((value, position) => value === sorted[position]);
    }
    return left === right;
  }
  var isDate = (text) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const date = /* @__PURE__ */ new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
  };
  function parseInput(kind, raw) {
    const text = String(raw ?? "");
    const trimmed = text.trim();
    switch (kind) {
      case "text":
        return { ok: true, value: text === "" ? null : text };
      case "longtext":
        return { ok: true, value: text === "" ? null : text.replace(/\r\n/g, "\n") };
      case "date":
        if (!trimmed) return { ok: true, value: null };
        return isDate(trimmed) ? { ok: true, value: trimmed } : no2("rules.bad_date");
      case "hours": {
        if (!trimmed) return { ok: true, value: null };
        const hours = (value) => ({ ok: true, value: Math.round(value * 100) / 100 });
        const clock = /^(\d+):(\d+)$/.exec(trimmed);
        if (clock) return hours(Number(clock[1]) + Number(clock[2]) / 60);
        const bare2 = /^(\d+)[.,]$/.exec(trimmed);
        if (bare2) return hours(Number(bare2[1]));
        const plain = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*(?:h|hours?)?$/i.exec(trimmed);
        if (plain) return hours(Number(plain[1].replace(",", ".")));
        const parts = /^(?:(\d+)\s*(?:h|hours?))?\s*(?:(\d+)\s*(?:m|min)?)?$/i.exec(trimmed);
        if (parts && (parts[1] || parts[2])) return hours(Number(parts[1] ?? 0) + Number(parts[2] ?? 0) / 60);
        return no2("rules.bad_hours");
      }
      case "percent": {
        if (!trimmed) return { ok: true, value: 0 };
        return /^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 100 ? { ok: true, value: Number(trimmed) } : no2("rules.bad_percent");
      }
      case "int":
        if (!trimmed) return { ok: true, value: null };
        return /^[+-]?\d+$/.test(trimmed) ? { ok: true, value: trimmed } : no2("rules.bad_int");
      case "float":
        if (!trimmed) return { ok: true, value: null };
        return /^[+-]?\d+([.,]\d+)?$/.test(trimmed) ? { ok: true, value: trimmed.replace(",", ".") } : no2("rules.bad_float");
      case "bool":
        if (!trimmed) return { ok: true, value: null };
        return trimmed === "0" || trimmed === "1" ? { ok: true, value: trimmed } : no2("rules.bad_value");
      default:
        return no2("rules.bad_value");
    }
  }

  // frontend/src/model/overlay.js
  var FIELD_ORDER = [
    "subject",
    "description",
    "tracker_id",
    "status_id",
    "priority_id",
    "assigned_to_id",
    "fixed_version_id",
    "start_date",
    "due_date",
    "estimated_hours",
    "done_ratio"
  ];
  function emptyOverlay() {
    return { edits: {}, created: {}, deleted: [], held: {}, layout: {}, decor: {}, frames: {}, frameSeq: 0, detailBase: {}, seq: 0 };
  }
  function isEmpty(overlay) {
    return Object.keys(overlay.edits).length === 0 && Object.keys(overlay.created).length === 0 && overlay.deleted.length === 0;
  }
  var copy = ({ doomed, ...overlay }) => {
    const draft = structuredClone(overlay);
    draft.detailBase ??= {};
    if (doomed) draft.doomed = { ...doomed };
    return draft;
  };
  var isNew4 = (key) => key[0] === "n";
  var isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  var same = sameValue2;
  var fieldNames = (edit3) => [
    ...FIELD_ORDER.filter((field) => field in edit3),
    ...Object.keys(edit3).filter(isCustomField).sort((a, b) => customId(a) - customId(b))
  ];
  var baseValue = (overlay, issue, key, field) => isDetailField(field) ? overlay.detailBase?.[key]?.[field] ?? null : issue[field] ?? null;
  function tidy(draft, payload = null, before = null, fresh = false) {
    for (const [key, bases] of Object.entries(draft.detailBase)) {
      for (const field of Object.keys(bases)) {
        if (draft.edits[key]?.[field] === void 0) delete bases[field];
      }
      if (!Object.keys(bases).length) delete draft.detailBase[key];
    }
    shelve(draft);
    if (payload) settleDoomed(draft, payload, before, fresh);
    if (draft.doomed && !Object.keys(draft.doomed).length) delete draft.doomed;
    return draft;
  }
  function shelve(draft) {
    const shelved = { ...draft.shelved };
    for (const key of draft.deleted) {
      if (draft.held[key]?.status !== "conflict" || !draft.held[key].fields) continue;
      shelved[key] = draft.held[key];
      delete draft.held[key];
    }
    for (const key of Object.keys(shelved)) {
      if (draft.deleted.includes(key)) continue;
      if (draft.edits[key]) draft.held[key] ??= shelved[key];
      delete shelved[key];
    }
    if (Object.keys(shelved).length) draft.shelved = shelved;
    else delete draft.shelved;
  }
  var indexes = /* @__PURE__ */ new WeakMap();
  function indexOf(payload) {
    let index = indexes.get(payload);
    if (!index) {
      index = new Map(payload.issues.map((issue) => [`i${issue.id}`, issue]));
      indexes.set(payload, index);
    }
    return index;
  }
  var baseTrees = /* @__PURE__ */ new WeakMap();
  function baseTreeOf(payload) {
    let tree = baseTrees.get(payload);
    if (!tree) {
      tree = buildTree(payload);
      baseTrees.set(payload, tree);
    }
    return tree;
  }
  function baseParentKey(payload, issue) {
    const parentKey = `i${issue.parent_id}`;
    return issue.parent_id != null && indexOf(payload).has(parentKey) ? parentKey : `p${issue.project_id}`;
  }
  function baseParentRef(payload, issue) {
    if (issue.parent_id != null && !indexOf(payload).has(`i${issue.parent_id}`)) return `x${issue.parent_id}`;
    return baseParentKey(payload, issue);
  }
  function inParentProject(payload, issue) {
    const parent = issue.parent_id != null ? indexOf(payload).get(`i${issue.parent_id}`) : null;
    return Boolean(parent) && parent.project_id === issue.project_id;
  }
  function projectResolver(payload, overlay) {
    const index = indexOf(payload);
    const known = /* @__PURE__ */ new Map();
    const parentOf = (key) => {
      if (isNew4(key)) return overlay.created[key]?.parent ?? null;
      const issue = index.get(key);
      if (!issue) return null;
      const moved = overlay.edits[key]?.parent;
      if (moved !== void 0) return moved;
      return inParentProject(payload, issue) ? `i${issue.parent_id}` : null;
    };
    const own = (key) => key[0] === "p" ? Number(key.slice(1)) : index.get(key)?.project_id ?? null;
    const resolve = (key) => {
      const chain = [];
      let current = key;
      let projectId = null;
      while (current != null) {
        if (known.has(current)) {
          projectId = known.get(current);
          break;
        }
        const parent = current[0] === "p" || chain.includes(current) ? null : parentOf(current);
        if (parent == null || !(parent[0] === "p" || index.has(parent) || parent in overlay.created)) {
          projectId = own(current);
          known.set(current, projectId);
          break;
        }
        chain.push(current);
        current = parent;
      }
      for (const item of chain) known.set(item, projectId ?? own(item));
      return known.get(key);
    };
    return (key) => ({ projectId: resolve(key), follows: key[0] !== "p" && parentOf(key) != null });
  }
  function effectiveIssues(payload, overlay) {
    const projectOf2 = projectResolver(payload, overlay);
    const deleted = new Set(overlay.deleted);
    const issues = payload.issues.map((issue) => {
      const key = `i${issue.id}`;
      const edit3 = overlay.edits[key] ?? {};
      const { projectId, follows } = projectOf2(key);
      const item = { ...issue, key, follows, state: null, changed: Object.keys(edit3), held: overlay.held[key] ?? null };
      for (const [field, value] of Object.entries(edit3)) {
        if (field === "parent") item.parent_key = value;
        else item[field] = value;
      }
      if ("status_id" in edit3) item.closed = Boolean(payload.statuses?.[edit3.status_id]?.closed);
      if (projectId != null && projectId !== issue.project_id) {
        item.project_id = projectId;
        item.changed.push("project_id");
      }
      if (item.changed.length) item.state = "changed";
      if (deleted.has(key)) item.state = "deleted";
      return item;
    });
    for (const [key, created] of Object.entries(overlay.created)) {
      const { parent, ...fields } = created;
      issues.push({
        id: null,
        parent_id: null,
        status_id: null,
        priority_id: null,
        assigned_to_id: null,
        fixed_version_id: null,
        start_date: null,
        due_date: null,
        estimated_hours: null,
        done_ratio: 0,
        updated_on: null,
        author_id: payload.user?.id ?? null,
        closed: false,
        ...fields,
        key,
        parent_key: parent,
        project_id: projectOf2(key).projectId,
        follows: true,
        state: "new",
        changed: [],
        held: overlay.held[key] ?? null
      });
    }
    return issues;
  }
  function setEdit(draft, payload, key, field, value, loaded2) {
    if (isNew4(key)) {
      if (draft.created[key]) draft.created[key][field] = value;
      return;
    }
    const issue = indexOf(payload).get(key);
    if (!issue) return;
    let base;
    if (field === "parent") {
      base = baseParentRef(payload, issue);
    } else if (isDetailField(field)) {
      const bases = draft.detailBase[key] ?? {};
      if (!(field in bases)) {
        if (loaded2 === void 0) return;
        bases[field] = loaded2 ?? null;
        draft.detailBase[key] = bases;
      }
      base = bases[field];
    } else {
      base = issue[field];
    }
    const edit3 = draft.edits[key] ?? {};
    if (same(base, value)) delete edit3[field];
    else edit3[field] = value;
    if (Object.keys(edit3).length) draft.edits[key] = edit3;
    else delete draft.edits[key];
  }
  function createIssue(overlay, tree, payload, parentKey, subject = "") {
    const draft = copy(overlay);
    draft.seq += 1;
    const key = `n${draft.seq}`;
    draft.created[key] = { parent: parentKey, subject, tracker_id: defaultTracker(tree, payload, parentKey) };
    return { overlay: draft, key };
  }
  function setField(overlay, payload, key, field, value, loaded2) {
    return setFields(overlay, payload, [key], field, value, { bases: { [key]: loaded2 } });
  }
  function setFields(overlay, payload, keys, field, value, { bases = {} } = {}) {
    const draft = copy(overlay);
    for (const key of keys) {
      setEdit(draft, payload, key, field, value, bases[key]);
      settle(draft, key, [field]);
    }
    return tidy(draft);
  }
  function settle(draft, key, fields) {
    const held = draft.held[key];
    if (held?.status === "conflict" && held.fields) {
      const rest = Object.fromEntries(Object.entries(held.fields).filter(([name]) => !fields.includes(name)));
      if (Object.keys(rest).length) {
        draft.held[key] = { ...held, fields: rest };
        return;
      }
    }
    delete draft.held[key];
  }
  function moveNode(overlay, tree, payload, key, targetKey) {
    const node = tree.nodes.get(key);
    const target = tree.nodes.get(targetKey);
    if (!node || !target || node.kind !== "issue" || key === targetKey || isDescendant(tree, targetKey, key)) return overlay;
    const draft = copy(overlay);
    setEdit(draft, payload, key, "parent", targetKey);
    settle(draft, key, ["parent_id", "project_id"]);
    fixTrackers(draft, tree, payload, key, targetKey);
    return pulledOut(draft, payload);
  }
  var pulledOut = (draft, payload) => draft.deleted.length ? tidy(draft, payload) : draft;
  function detachNode(overlay, tree, payload, key) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue" || node.extParent == null) return overlay;
    const draft = copy(overlay);
    setEdit(draft, payload, key, "parent", node.parent);
    settle(draft, key, ["parent_id", "project_id"]);
    return pulledOut(draft, payload);
  }
  function fixTrackers(draft, tree, payload, key, targetKey) {
    const projectId = projectIdOf(tree, targetKey);
    if (projectId === projectIdOf(tree, key)) return;
    const allowed2 = payload.projects.find((project) => project.id === projectId)?.trackers ?? [];
    const preferred = tree.nodes.get(targetKey).data.tracker_id;
    const fallback = allowed2.includes(preferred) ? preferred : allowed2[0] ?? null;
    for (const item of [key, ...descendants(tree, key)]) {
      const created = draft.created[item];
      if (created && tree.nodes.get(item).data.follows && !allowed2.includes(created.tracker_id)) created.tracker_id = fallback;
    }
  }
  function deleteNode(overlay, tree, key, payload) {
    const node = tree.nodes.get(key);
    if (!node || node.kind !== "issue" || node.removed) return overlay;
    const draft = copy(overlay);
    if (node.state === "new") {
      dropCreated(draft, tree, key, "delete");
    } else {
      const below = descendants(tree, key);
      draft.deleted = draft.deleted.filter((item) => !below.includes(item));
      for (const item of below) {
        if (draft.created[item] && !isNew4(tree.nodes.get(item).parent)) dropCreated(draft, tree, item, "delete");
      }
      draft.deleted.push(key);
      for (const item of below) if (draft.held[item] && !draft.held[item].fields) delete draft.held[item];
    }
    shelve(draft);
    delete draft.held[key];
    draft.doomed ??= {};
    for (const item of payload ? [key, ...descendants(tree, key)] : []) {
      const open = tree.nodes.get(item).removed && !draft.doomed[item];
      if (indexOf(payload).has(item) && !open) draft.doomed[item] ??= doomOf(indexOf(payload).get(item), payload.journal_mark);
    }
    return tidy(draft, payload);
  }
  function dropCreated(draft, tree, key, existingBelow) {
    const stack = [key];
    while (stack.length) {
      const current = stack.pop();
      const node = tree.nodes.get(current);
      if (!node) continue;
      if (node.state === "new") {
        delete draft.created[current];
        delete draft.held[current];
        stack.push(...node.children);
      } else if (existingBelow === "delete") {
        delete draft.edits[current];
        delete draft.held[current];
        if (!draft.deleted.includes(current)) draft.deleted.push(current);
      } else if (draft.edits[current]) {
        delete draft.edits[current].parent;
        if (!Object.keys(draft.edits[current]).length) delete draft.edits[current];
      }
    }
  }
  function restoreNode(overlay, keys, payload) {
    const draft = copy(overlay);
    const back = new Set([keys].flat());
    draft.deleted = draft.deleted.filter((item) => !back.has(item));
    for (const key of back) delete draft.held[key];
    return tidy(draft, payload);
  }
  function canDiscard(overlay, tree, payload, change) {
    if (change.kind !== "update" || overlay.edits[change.key]?.parent === void 0) return { ok: true };
    const home = baseParentKey(payload, indexOf(payload).get(change.key));
    return isDescendant(tree, home, change.key) ? { ok: false, reason: "rules.discard_blocked" } : { ok: true };
  }
  var stillPending = (overlay, { kind, key }) => kind === "create" ? key in overlay.created : kind === "delete" ? overlay.deleted.includes(key) : key in overlay.edits;
  function discardChange(overlay, tree, payload, change) {
    if (!stillPending(overlay, change) || !canDiscard(overlay, tree, payload, change).ok) return overlay;
    const before = removedKeys(payload, tree);
    const draft = copy(overlay);
    if (change.kind === "create") dropCreated(draft, tree, change.key, "revert");
    else if (change.kind === "delete") draft.deleted = draft.deleted.filter((item) => item !== change.key);
    else delete draft.edits[change.key];
    delete draft.held[change.key];
    return tidy(draft, payload, before);
  }
  function resolveMine(overlay, key, payload) {
    const draft = copy(overlay);
    if (draft.deleted.includes(key)) {
      draft.doomed ??= {};
      const held = draft.held[key] ?? {};
      delete draft.held[key];
      const index = indexOf(payload);
      const tree = treeWith(payload, overlay);
      const shown = new Map((held.issues ?? []).map((issue) => [`i${issue.id}`, issue]));
      for (const { key: item, as } of disputeOf(key, held)) {
        if (as === "away" || !(shown.has(item) || index.has(item))) continue;
        const now = shown.has(item) ? doomOf(shown.get(item), held.mark) : doomOf(index.get(item), payload.journal_mark);
        if (!(draft.doomed[item]?.mark > now.mark)) draft.doomed[item] = now;
        if (index.has(item) && !tree.nodes.get(item).removed) draft.doomed[item].beside = workOn(draft, item);
      }
      return tidy(draft, payload);
    }
    const edit3 = draft.edits[key];
    for (const [field, detail] of Object.entries(overlay.held[key]?.fields ?? {})) {
      if (!isDetailField(field) || edit3?.[field] === void 0) continue;
      const theirs = detail?.theirs ?? null;
      if (same(edit3[field], theirs)) delete edit3[field];
      else (draft.detailBase[key] ??= {})[field] = theirs;
    }
    if (edit3 && !Object.keys(edit3).length) delete draft.edits[key];
    delete draft.held[key];
    return tidy(draft);
  }
  function disputeOf(key, held) {
    const { reason, ids = [], itself = reason === "changed", unseen = [], more = [], gone = [] } = held;
    const changed = held.changed ?? (reason === "descendant_changed" ? ids : []);
    const added = [.../* @__PURE__ */ new Set([...unseen, ...more])].sort((a, b) => a - b);
    const subjects = { ...held.names, ...Object.fromEntries((held.issues ?? []).map(({ id, subject }) => [id, subject])) };
    const all = (list, as) => list.map((id) => ({ key: `i${id}`, as, ...subjects[id] === void 0 ? null : { subject: subjects[id] } }));
    return [
      ...itself ? [{ key, as: "changed" }] : [],
      ...all(changed.filter((id) => !added.includes(id)), "changed"),
      ...all(added, "added"),
      ...all(gone.filter((id) => !added.includes(id)), "away")
    ];
  }
  function canResolveTheirs(overlay, tree, payload, key) {
    const held = overlay.held[key];
    if (!held || overlay.edits[key]?.parent === void 0) return { ok: true };
    const disputed = !held.fields || Object.keys(held.fields).some((field) => field === "parent_id" || field === "project_id");
    return disputed ? canDiscard(overlay, tree, payload, { kind: "update", key }) : { ok: true };
  }
  function resolveTheirs(overlay, tree, payload, key) {
    const held = overlay.held[key];
    if (!held || !canResolveTheirs(overlay, tree, payload, key).ok) return overlay;
    const before = removedKeys(payload, tree);
    const draft = copy(overlay);
    delete draft.held[key];
    draft.deleted = draft.deleted.filter((item) => item !== key);
    const edit3 = draft.edits[key];
    if (!edit3) return tidy(draft, payload, before);
    const fields = held.fields ? Object.keys(held.fields) : Object.keys(edit3);
    for (const field of fields) {
      const name = field === "parent_id" || field === "project_id" ? "parent" : field;
      delete edit3[name];
    }
    if (!Object.keys(edit3).length) delete draft.edits[key];
    return tidy(draft, payload, before);
  }
  function preorder(tree) {
    return [tree.rootKey, ...descendants(tree, tree.rootKey)];
  }
  var treeWith = (payload, overlay) => buildTree({ ...payload, issues: effectiveIssues(payload, overlay) });
  function removedKeys(payload, tree) {
    const index = indexOf(payload);
    return new Set([...tree.nodes.values()].filter((node) => node.removed && index.has(node.key)).map((node) => node.key));
  }
  function deletedWith(tree, deleted, key) {
    let current = key;
    while (current && !deleted.has(current)) current = tree.nodes.get(current)?.parent;
    return current;
  }
  var usableMark = (mark) => Number.isInteger(mark) && mark >= 0;
  var SEEN_FIELDS = [
    "project_id",
    "parent_id",
    "subject",
    "tracker_id",
    "status_id",
    "priority_id",
    "assigned_to_id",
    "fixed_version_id",
    "author_id",
    "start_date",
    "due_date",
    "estimated_hours",
    "done_ratio",
    "lock_version",
    "journal"
  ];
  var doomOf = (issue, mark) => ({
    updated_on: issue.updated_on ?? null,
    ...usableMark(mark) ? { mark, project_id: issue.project_id ?? null } : null,
    ...usableMark(mark) && Array.isArray(issue.journal) ? { row: SEEN_FIELDS.map((field) => issue[field] ?? null) } : null
  });
  var workOn = (overlay, key) => JSON.stringify(overlay.edits[key] ?? null);
  var decidedBeside = (overlay, index, key) => !index.has(key) || overlay.doomed[key].beside === workOn(overlay, key);
  var lastParent = (entry) => entry?.under === void 0 ? entry?.row?.[SEEN_FIELDS.indexOf("parent_id")] ?? null : entry.under;
  var subjectInRow = (entry) => entry?.row?.[SEEN_FIELDS.indexOf("subject")] ?? null;
  var storedDoomed = (overlay) => overlay.doomed ? { doomed: overlay.doomed, doomed_fields: SEEN_FIELDS, ...overlay.doomed_old ? { doomed_old: overlay.doomed_old } : null } : {};
  function loadedDoomed(stored, bases) {
    const doomed = {};
    const pulled = /* @__PURE__ */ new Set();
    if (isRecord(stored.doomed)) {
      const fields = Array.isArray(stored.doomed_fields) ? stored.doomed_fields : [];
      for (const [key, entry] of Object.entries(stored.doomed)) {
        if (!isRecord(entry) || entry.updated_on === void 0) continue;
        const { row, ...rest } = entry;
        const values = Array.isArray(row) ? Object.fromEntries(fields.map((name, at) => [name, row[at]])) : null;
        doomed[key] = { ...rest, ...values ? { row: SEEN_FIELDS.map((name) => values[name] ?? null) } : null };
      }
      if (Array.isArray(stored.doomed_old)) for (const key of stored.doomed_old) pulled.add(key);
    } else {
      for (const [key, base] of Object.entries(isRecord(bases) ? bases : {})) {
        if (!isRecord(base) || base.updated_on === void 0) continue;
        const seenAs = (stamp, project) => ({ updated_on: stamp, ...usableMark(base.mark) ? { mark: base.mark, project_id: project ?? null } : null });
        doomed[key] = seenAs(base.updated_on, base.seen_project);
        for (const [id, stamp] of Object.entries(isRecord(base.below) ? base.below : {})) {
          if (stored.edits[`i${id}`]?.parent === void 0) doomed[`i${id}`] ??= seenAs(stamp);
          else pulled.add(`i${id}`);
        }
      }
    }
    return Object.keys(doomed).length ? { doomed, ...pulled.size ? { doomed_old: [...pulled] } : null } : {};
  }
  function dropPulledOut(draft, index) {
    if (!draft.doomed_old) return;
    const pulled = new Set(draft.doomed_old);
    const deleted = new Set(draft.deleted);
    const decided = (key) => {
      for (let item = key; index.has(item); item = `i${index.get(item).parent_id}`) {
        if (deleted.has(item)) return true;
        if (pulled.has(item)) return false;
      }
      return deleted.has(key);
    };
    draft.doomed = Object.fromEntries(Object.entries(draft.doomed).filter(([key]) => decided(key)));
    delete draft.doomed_old;
  }
  function settleDoomed(draft, payload, before, fresh) {
    const index = indexOf(payload);
    draft.doomed ??= {};
    dropPulledOut(draft, index);
    if (!draft.deleted.length) {
      draft.doomed = {};
      return;
    }
    const tree = treeWith(payload, draft);
    const removed = removedKeys(payload, tree);
    if (before) {
      for (const key of removed) if (!before.has(key)) draft.doomed[key] ??= doomOf(index.get(key), payload.journal_mark);
    }
    const goesWith = hangsUnder(payload, draft, removed, removed);
    const goes = (key) => removed.has(key) || decidedBeside(draft, index, key) && goesWith(key) !== null;
    draft.doomed = Object.fromEntries(Object.entries(draft.doomed).filter(([key]) => goes(key)).map(([key, entry]) => {
      const now = index.has(key) ? index.get(key).parent_id ?? null : lastParent(entry);
      return [key, now === lastParent(entry) ? entry : { ...entry, under: now }];
    }));
    dropSettled(draft, payload, removed, goesWith, fresh);
    holdUndecided(draft, tree, [...removed].filter((key) => !draft.doomed[key]));
  }
  function dropSettled(draft, payload, removed, goesWith, fresh) {
    const index = indexOf(payload);
    const inRedmine = hangsUnder(payload, { ...draft, edits: {} }, removed, removed);
    for (const key of draft.deleted) {
      const held = draft.held[key];
      if (held?.status !== "conflict" || held.fields) continue;
      const stays = (id) => index.has(`i${id}`) && goesWith(`i${id}`) === null;
      const { unseen = [], changed = [], gone = [] } = held;
      const out = [...unseen, ...changed].filter(stays);
      if (!out.length) continue;
      const away = fresh ? out.filter((id) => inRedmine(`i${id}`) === null && !gone.includes(id)) : [];
      const now = { ...held, unseen: unseen.filter((id) => !stays(id)), changed: changed.filter((id) => !stays(id)), gone: [...gone, ...new Set(away)] };
      if (away.length || held.errors || disputeOf(key, now).some(({ as }) => as !== "away")) draft.held[key] = now;
      else delete draft.held[key];
    }
  }
  function holdUndecided(draft, tree, undecided) {
    const deleted = new Set(draft.deleted);
    const open = {};
    for (const key of undecided) (open[deletedWith(tree, deleted, key)] ??= []).push(key);
    for (const key of draft.deleted) {
      const { more: old, ...held } = draft.held[key] ?? {};
      if (open[key]) {
        const ids = open[key].filter((item) => item !== key).map((item) => Number(item.slice(1))).sort((a, b) => a - b);
        const conflict = held.status === "conflict" ? held : { status: "conflict", reason: ids.length ? "more" : "changed", ...held.errors ? { errors: held.errors } : null };
        if (open[key].includes(key)) conflict.itself = true;
        draft.held[key] = { ...conflict, ...ids.length ? { more: ids } : null };
      } else if (old && held.reason === "more") {
        if (held.errors) draft.held[key] = { status: "rejected", errors: held.errors };
        else delete draft.held[key];
      } else if (old) draft.held[key] = held;
    }
  }
  function doomedBase(entries, key, below, modern) {
    const all = [key, ...below];
    const id = (item) => item.slice(1);
    const marks = all.map((item) => entries[item].mark).filter(usableMark);
    const row = (item) => entries[item].row ? [...entries[item].row, entries[item].mark] : entries[item].mark ?? null;
    return {
      updated_on: entries[key].updated_on,
      descendants: below.map((item) => Number(id(item))),
      stamps: Object.fromEntries(below.map((item) => [id(item), entries[item].updated_on])),
      ...marks.length ? { mark: Math.min(...marks), project_id: entries[key].project_id ?? null } : null,
      ...modern ? { seen: { fields: [...SEEN_FIELDS, "mark"], rows: Object.fromEntries(all.map((item) => [id(item), row(item)])) } } : null
    };
  }
  function pendingChanges(payload, overlay, tree) {
    const index = indexOf(payload);
    const order = preorder(tree).map((key) => tree.nodes.get(key));
    const entry = (kind, node, extra) => ({ kind, key: node.key, fields: [], below: 0, carried: 0, held: node.held, ...extra });
    const list = [];
    for (const node of order) {
      if (node.state !== "new" || node.removed) continue;
      list.push(entry("create", node, {
        fields: [{ field: "subject", from: null, to: node.data.subject }, { field: "parent", from: null, to: node.parent }]
      }));
    }
    for (const node of order) {
      const edit3 = overlay.edits[node.key];
      if (!edit3 || node.removed) continue;
      const issue = index.get(node.key);
      const fields = fieldNames(edit3).map((field) => ({ field, from: baseValue(overlay, issue, node.key, field), to: edit3[field] }));
      let carried = 0;
      if ("parent" in edit3) {
        fields.push({ field: "parent", from: baseParentRef(payload, issue), to: edit3.parent });
        if (node.data.project_id !== issue.project_id) {
          fields.push({ field: "project_id", from: issue.project_id, to: node.data.project_id });
          carried = carriedCount(tree, overlay, index, node.key);
        }
      }
      list.push(entry("update", node, { fields, carried }));
    }
    const removed = removedKeys(payload, tree);
    for (const node of order) {
      if (!overlay.deleted.includes(node.key)) continue;
      const below = descendants(tree, node.key).filter((key) => !isNew4(key)).length + besideBranch(payload, overlay, /* @__PURE__ */ new Set([node.key, ...descendants(tree, node.key)]), removed).gone.length;
      list.push(entry("delete", node, { below, held: node.held ?? waitsFor(payload, overlay, tree, removed, node.key) }));
    }
    return list;
  }
  function waitsFor(payload, overlay, tree, removed, key) {
    if (!Object.keys(overlay.held).length) return null;
    const baseTree = baseTreeOf(payload);
    let root = key;
    for (let up = baseTree.nodes.get(key)?.parent; removed.has(up); up = baseTree.nodes.get(up).parent) root = up;
    const held = (item) => overlay.held[item] && !overlay.held[item].fields || item === root && waitsFor(payload, overlay, tree, removed, item);
    const holder = [deletedWith(tree, new Set(overlay.deleted), root), root].find((item) => item !== key && held(item));
    if (holder) return { status: "skipped", reason: "goes_with", ids: [Number(holder.slice(1))] };
    const stays = (item) => removed.has(item) ? !overlay.doomed?.[item] : overlay.edits[item]?.parent !== void 0 && overlay.held[item];
    const open = descendants(baseTree, key).filter(stays);
    const ids = open.filter((item) => !open.includes(baseTree.nodes.get(item).parent)).map((item) => Number(item.slice(1)));
    return ids.length ? { status: "skipped", reason: "child_stays", ids } : null;
  }
  function hangsUnder(payload, overlay, tops, removed) {
    const index = indexOf(payload);
    const parents = new Map(Object.values(overlay.held).flatMap((held) => held.issues ?? []).map((issue) => [`i${issue.id}`, issue.parent_id]));
    const parentOf = (key) => (index.has(key) ? index.get(key).parent_id : lastParent(overlay.doomed?.[key]) ?? parents.get(key)) ?? null;
    const found = /* @__PURE__ */ new Map();
    const climb = (key, own = false) => {
      if (!own) {
        if (tops.has(key)) return key;
        if (index.has(key) && !removed.has(key) && overlay.edits[key]?.parent !== void 0) return null;
        if (found.has(key)) return found.get(key);
        found.set(key, null);
      }
      const parent = parentOf(key);
      const top = parent === null ? null : climb(`i${parent}`);
      if (!own) found.set(key, top);
      return top;
    };
    return climb;
  }
  function besideBranch(payload, overlay, within2, removed) {
    const index = indexOf(payload);
    const above = hangsUnder(payload, overlay, within2, removed);
    const elsewhere = (key) => !within2.has(key);
    return {
      gone: Object.keys(overlay.doomed ?? {}).filter((key) => elsewhere(key) && (removed.has(key) || decidedBeside(overlay, index, key)) && above(key) !== null),
      leaving: Object.keys(overlay.edits).filter((key) => elsewhere(key) && overlay.edits[key].parent !== void 0 && index.has(key) && !removed.has(key) && above(key, true) !== null)
    };
  }
  function carriedCount(tree, overlay, index, key) {
    let count = 0;
    const stack = [...tree.nodes.get(key).children];
    while (stack.length) {
      const node = tree.nodes.get(stack.pop());
      if (node.kind !== "issue" || overlay.edits[node.key]?.parent !== void 0) continue;
      const issue = index.get(node.key);
      if (issue && issue.project_id !== node.data.project_id) count += 1;
      stack.push(...node.children);
    }
    return count;
  }
  var parentRef = (key) => {
    if (key[0] === "p") return null;
    return isNew4(key) ? key : Number(key.slice(1));
  };
  function toRequest(payload, overlay, tree, seen = payload) {
    const index = indexOf(payload);
    const shown = indexOf(seen);
    const order = preorder(tree).map((key) => tree.nodes.get(key));
    const disputed = (key) => overlay.held[key]?.status === "conflict";
    const changes = [];
    for (const node of order) {
      if (node.state !== "new" || node.removed) continue;
      const { parent, ...fields } = overlay.created[node.key];
      changes.push({ op: "create", key: node.key, attrs: { project_id: node.data.project_id, parent_id: parentRef(parent), ...fields } });
    }
    const updates = [];
    for (const node of order) {
      const edit3 = overlay.edits[node.key];
      if (!edit3 || node.removed || disputed(node.key)) continue;
      const issue = index.get(node.key);
      const was = shown.get(node.key) ?? issue;
      const base = {};
      const attrs = {};
      for (const field of fieldNames(edit3)) {
        base[field] = baseValue(overlay, was, node.key, field);
        attrs[field] = edit3[field];
      }
      if ("parent" in edit3) {
        base.parent_id = was.parent_id ?? null;
        attrs.parent_id = parentRef(edit3.parent);
        base.project_id = was.project_id;
        attrs.project_id = node.data.project_id;
      }
      updates.push({
        key: node.key,
        moves: "parent" in edit3,
        depth: depthOf(tree, node.key),
        change: { op: "update", id: issue.id, base, attrs }
      });
    }
    updates.sort((a, b) => a.depth - b.depth || a.change.id - b.change.id);
    const baseTree = baseTreeOf(payload);
    changes.push(...inSafeOrder(updates, tree, baseTree));
    const removed = removedKeys(payload, tree);
    const deleted = new Set(overlay.deleted);
    const doomed = overlay.doomed ?? {};
    const roots = [...removed].filter((key) => !removed.has(baseTree.nodes.get(key).parent)).map((key) => ({ key, id: index.get(key).id, depth: depthOf(tree, key) })).sort((a, b) => b.depth - a.depth || a.id - b.id);
    for (const { key, id } of roots) {
      if ([deletedWith(tree, deleted, key), key].some((item) => disputed(item) && !overlay.held[item].fields)) continue;
      const under = descendants(baseTree, key).filter((item) => index.has(item));
      const gone = [key, ...under].filter((item) => removed.has(item));
      if (gone.some((item) => !doomed[item])) continue;
      const beside = besideBranch(payload, overlay, /* @__PURE__ */ new Set([key, ...under]), removed);
      const below = [...gone.slice(1), ...beside.gone].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
      const base = doomedBase(doomed, key, below, usableMark(payload.journal_mark));
      if (!("mark" in base) && base.seen) base.mark = null;
      const leaving = [...under.filter((item) => !removed.has(item) && removed.has(baseTree.nodes.get(item).parent)), ...beside.leaving];
      if (leaving.length && base.seen) base.leaving = leaving.map((item) => index.get(item).id);
      changes.push({ op: "delete", id, base });
    }
    return { changes };
  }
  function inSafeOrder(updates, tree, baseTree) {
    const byKey = new Map(updates.map((item) => [item.key, item]));
    const first = new Map(updates.map((item) => [item.key, []]));
    for (const item of updates) {
      for (let up = tree.nodes.get(item.key)?.parent; up; up = tree.nodes.get(up)?.parent) {
        if (byKey.get(up)?.moves) first.get(item.key).push(up);
      }
    }
    for (const item of updates) {
      if (!item.moves) continue;
      for (let up = baseTree.nodes.get(item.key)?.parent; up; up = baseTree.nodes.get(up)?.parent) {
        if (byKey.get(up)?.moves && !isDescendant(tree, item.key, up)) first.get(up).unshift(item.key);
      }
    }
    const done = /* @__PURE__ */ new Set();
    const open = /* @__PURE__ */ new Set();
    const out = [];
    const visit = (key) => {
      if (done.has(key) || open.has(key)) return;
      open.add(key);
      for (const other of first.get(key)) visit(other);
      open.delete(key);
      done.add(key);
      out.push(byKey.get(key).change);
    };
    for (const item of updates) visit(item.key);
    return out;
  }
  function rebase(overlay, payload, results, changes = []) {
    const draft = copy(overlay);
    const index = indexOf(payload);
    const ids = {};
    for (const result of results) {
      if (result.status !== "created" || !draft.created[result.key]) continue;
      ids[result.key] = `i${result.id}`;
      delete draft.created[result.key];
      delete draft.held[result.key];
    }
    const renamed = (key) => ids[key] ?? key;
    for (const created of Object.values(draft.created)) created.parent = renamed(created.parent);
    for (const edit3 of Object.values(draft.edits)) if (edit3.parent !== void 0) edit3.parent = renamed(edit3.parent);
    results.forEach((result, position) => {
      const change = changes[position];
      const edit3 = draft.edits[result.key];
      if (!edit3 || change?.op !== "update" || !["updated", "unchanged"].includes(result.status)) return;
      for (const field of Object.keys(change.attrs ?? {})) {
        if (isDetailField(field) && same(edit3[field], change.attrs[field])) delete edit3[field];
      }
    });
    const projects = new Set(payload.projects.map((project) => `p${project.id}`));
    const exists = (key) => index.has(key) || projects.has(key) || key in draft.created;
    for (const [key, edit3] of Object.entries(draft.edits)) {
      const issue = index.get(key);
      if (!issue) {
        delete draft.edits[key];
        continue;
      }
      if (edit3.parent !== void 0 && !exists(edit3.parent)) delete edit3.parent;
      for (const field of Object.keys(edit3)) {
        if (isDetailField(field)) continue;
        const base = field === "parent" ? baseParentRef(payload, issue) : issue[field];
        if (same(base, edit3[field])) delete edit3[field];
      }
      if (!Object.keys(edit3).length) delete draft.edits[key];
    }
    for (const created of Object.values(draft.created)) {
      if (!exists(created.parent)) created.parent = payload.root;
    }
    draft.deleted = draft.deleted.filter((key) => index.has(key));
    const pending2 = (key) => key in draft.created || key in draft.edits || draft.deleted.includes(key);
    results.forEach((result, position) => {
      if (!["conflict", "rejected", "skipped"].includes(result.status)) return;
      if (changes[position]?.op === "delete" && index.has(result.key) && !draft.deleted.includes(result.key)) {
        draft.deleted.push(result.key);
        shelve(draft);
      }
      if (!pending2(result.key)) return;
      const { key, ...rest } = result;
      if (rest.gone?.length) rest.names = Object.fromEntries(rest.gone.map((id) => [id, subjectInRow(draft.doomed?.[`i${id}`])]).filter(([, subject]) => subject));
      for (const id of rest.gone ?? []) delete draft.doomed?.[`i${id}`];
      draft.held[key] = rest;
    });
    for (const key of Object.keys(draft.held)) if (!pending2(key)) delete draft.held[key];
    shelve(draft);
    refreshConflicts(draft.held, draft, index);
    if (draft.shelved) refreshConflicts(draft.shelved, draft, index);
    draft.layout = rebaseLayout(draft.layout, payload, renamed, exists);
    draft.decor = rebaseDecor(draft.decor, payload, renamed, exists);
    draft.frames = rebaseFrames(draft.frames, payload, renamed, exists);
    draft.frameSeq ??= 0;
    return tidy(draft, payload, null, true);
  }
  function goneTargets(overlay, payload, results = []) {
    const index = indexOf(payload);
    const projects = new Set(payload.projects.map((project) => `p${project.id}`));
    const born = new Map(results.filter((result) => result.status === "created").map((result) => [result.key, result.id]));
    const saved = new Set(results.filter((result) => result.status === "updated" || result.status === "unchanged").map((result) => result.key));
    const arrived = (key, { parent }) => saved.has(key) || (born.has(parent) || parent[0] === "i") && index.get(key).parent_id === (born.get(parent) ?? parentRef(parent));
    const vanished = (key) => born.has(key) && !index.has(`i${born.get(key)}`);
    const exists = (key) => index.has(key) || projects.has(key) || key in overlay.created && !vanished(key);
    const moves = Object.entries(overlay.edits).filter(([key, edit3]) => index.has(key) && edit3.parent !== void 0 && !exists(edit3.parent) && !arrived(key, edit3)).map(([key]) => key);
    const refused = results.filter((result) => result.status === "rejected" && moves.includes(result.key) && result.errors?.length);
    return {
      moves,
      created: Object.entries(overlay.created).filter(([key, created]) => !born.has(key) && !exists(created.parent)).map(([key]) => key),
      reasons: Object.fromEntries(refused.map((result) => [result.key, [...result.errors]]))
    };
  }
  function goneIssues(overlay, payload, results = [], doomed = () => false) {
    const index = indexOf(payload);
    const settled = new Set(results.filter((result) => ["updated", "unchanged", "deleted", "gone"].includes(result.status)).map((result) => result.key));
    const keys = /* @__PURE__ */ new Set([...Object.keys(overlay.edits), ...overlay.deleted]);
    return [...keys].filter((key) => !index.has(key) && !settled.has(key) && !doomed(key));
  }
  function refreshConflicts(all, draft, index) {
    for (const [key, held] of Object.entries(all)) {
      const issue = index.get(key);
      if (held.status !== "conflict" || !held.fields || !issue) continue;
      const edit3 = draft.edits[key] ?? {};
      const fields = {};
      for (const [name, detail] of Object.entries(held.fields)) {
        const field = name === "parent_id" || name === "project_id" ? "parent" : name;
        if (!(field in edit3)) continue;
        if (isDetailField(name)) {
          fields[name] = detail;
          continue;
        }
        const theirs = issue[name] ?? null;
        fields[name] = same(detail?.theirs, theirs) ? detail : { mine: detail?.mine ?? null, theirs };
      }
      if (Object.keys(fields).length) all[key] = { ...held, fields };
      else delete all[key];
    }
  }
  function snapshotBases(payload, overlay) {
    const index = indexOf(payload);
    const bases = {};
    for (const [key, edit3] of Object.entries(overlay.edits)) {
      const issue = index.get(key);
      if (!issue) continue;
      bases[key] = {};
      for (const field of Object.keys(edit3)) {
        if (field === "parent") {
          bases[key].parent_id = issue.parent_id ?? null;
          bases[key].project_id = issue.project_id ?? null;
        } else if (!isDetailField(field)) bases[key][field] = issue[field] ?? null;
      }
    }
    return bases;
  }
  function reviveDraft(payload, overlay, bases = {}) {
    const open = Object.fromEntries(Object.entries(overlay.held ?? {}).filter(([, held]) => held?.status === "conflict"));
    const draft = rebase({ ...overlay, held: open }, payload, []);
    holdChanged(draft, payload, bases);
    return draft;
  }
  function holdChanged(draft, payload, bases, wanted = () => true) {
    const index = indexOf(payload);
    let projectOf2 = null;
    let count = 0;
    for (const [key, edit3] of Object.entries(draft.edits)) {
      const issue = index.get(key);
      const base = bases[key] ?? {};
      if (!issue || !wanted(key)) continue;
      const fields = {};
      for (const [field, mine] of Object.entries(edit3)) {
        const name = field === "parent" ? "parent_id" : field;
        if (isDetailField(name) || !(name in base) || same(base[name], issue[name])) continue;
        fields[name] = { mine: field === "parent" ? parentRef(mine) : mine, theirs: issue[name] ?? null };
      }
      if ("parent" in edit3 && "project_id" in base && !same(base.project_id, issue.project_id)) {
        projectOf2 ??= projectResolver(payload, draft);
        const mine = projectOf2(key).projectId;
        if (!same(mine, issue.project_id)) fields.project_id = { mine, theirs: issue.project_id ?? null };
      }
      if (Object.keys(fields).length) {
        const all = draft.deleted.includes(key) ? draft.shelved ??= {} : draft.held;
        all[key] = { status: "conflict", fields: { ...all[key]?.status === "conflict" ? all[key].fields : null, ...fields } };
        count += 1;
      }
    }
    return count;
  }
  function holdUnseen(overlay, payload, bases, wanted = () => true) {
    const draft = copy(overlay);
    return holdChanged(draft, payload, bases, wanted) ? draft : overlay;
  }
  function carryOn(overlay, sent, results) {
    const draft = copy(overlay);
    for (const result of results) {
      const now = draft.created[result.key];
      const then = sent.created?.[result.key];
      if (result.status !== "created" || !now || !then) continue;
      const key = `i${result.id}`;
      const edit3 = {};
      for (const field of /* @__PURE__ */ new Set([...Object.keys(now), ...Object.keys(then)])) {
        if (same(now[field], then[field])) continue;
        edit3[field] = now[field] ?? null;
        if (isDetailField(field)) (draft.detailBase[key] ??= {})[field] = then[field] ?? null;
      }
      if (Object.keys(edit3).length) draft.edits[key] = { ...draft.edits[key], ...edit3 };
    }
    return draft;
  }
  function sentBases(payload, sent) {
    const index = indexOf(payload);
    const bases = {};
    for (const [key, edit3] of Object.entries(sent.edits ?? {})) {
      const issue = index.get(key);
      if (!issue) continue;
      bases[key] = {};
      for (const field of Object.keys(edit3)) {
        bases[key][field] = field === "parent" ? baseParentRef(payload, issue) : baseValue(sent, issue, key, field);
      }
    }
    return bases;
  }
  var heldValue = (fresh, issue, values, field) => field === "parent" ? baseParentRef(fresh, issue) : (isDetailField(field) ? values?.[field] : issue[field]) ?? null;
  function carryOnEdits(overlay, sent, was, fresh, details = {}, ids = {}, verdicts = null) {
    const draft = copy(overlay);
    const index = indexOf(fresh);
    const out = { arrived: {}, stuck: [], vanished: [], missing: [], outside: [], partly: [], stays: [] };
    const { arrived, stuck } = out;
    const unknown2 = /* @__PURE__ */ new Set();
    const given = (field, value) => field === "parent" ? ids[value] ?? value : value;
    for (const [key, sentEdit] of Object.entries(sent.edits ?? {})) {
      if (verdicts && !SAVED.includes(verdicts.get(key)?.status)) continue;
      const issue = index.get(key);
      const before = was[key];
      if (!issue) {
        const mine = draft.edits[key];
        if (draft.deleted.includes(key)) continue;
        if (!verdicts) (mine ? out.missing : out.vanished).push(key);
        else if (!mine) out.stays.push(key);
        else {
          const rest = [.../* @__PURE__ */ new Set([...Object.keys(sentEdit), ...Object.keys(mine)])].filter((field) => !(field in mine) || !(field in sentEdit) || !same(given(field, mine[field]), given(field, sentEdit[field])));
          if (rest.length) out.partly.push({ key, fields: rest });
          else out.outside.push(key);
        }
        continue;
      }
      for (const [field, raw] of Object.entries(sentEdit)) {
        const value = given(field, raw);
        const detail = isDetailField(field);
        const mine = draft.edits[key]?.[field];
        if (verdicts && mine !== void 0 && same(given(field, mine), value)) {
          delete draft.edits[key][field];
          if (!Object.keys(draft.edits[key]).length) delete draft.edits[key];
          continue;
        }
        if (!before || !(field in before)) continue;
        if (!verdicts && detail && key in details && !details[key]) {
          if (mine === void 0 && !same(before[field], value)) unknown2.add(key);
          continue;
        }
        if (!verdicts && detail && !(field in (details[key] ?? {}))) continue;
        const held = verdicts && detail ? value : heldValue(fresh, issue, details[key], field);
        const theirs = field === "parent" && value[0] === "i" && held === `x${value.slice(1)}` ? value : held;
        if (mine === void 0) {
          if (!same(theirs, value) || same(before[field], value) || verdicts?.get(key).status === "unchanged") continue;
          const former = field === "parent" && typeof before.parent === "string" ? before.parent : "";
          if (former[0] === "x" || former[0] === "i" && !index.has(former)) {
            stuck.push({ key, parent: Number(former.slice(1)) });
            continue;
          }
          (draft.edits[key] ??= {})[field] = before[field];
        } else if (!same(theirs, value)) {
          if (verdicts) (arrived[key] ??= {})[field === "parent" ? "parent_id" : field] = field === "parent" ? parentRef(value) : value;
          continue;
        }
        if (detail && same(draft.edits[key][field], value)) {
          delete draft.edits[key][field];
          if (!Object.keys(draft.edits[key]).length) delete draft.edits[key];
        } else if (detail) (draft.detailBase[key] ??= {})[field] = value;
        else if (field === "parent") {
          Object.assign(arrived[key] ??= {}, { parent_id: issue.parent_id ?? null, project_id: issue.project_id ?? null });
        } else (arrived[key] ??= {})[field] = theirs;
      }
    }
    const undeletable = (sent.deleted ?? []).filter((key) => !draft.deleted.includes(key) && !index.has(key) && (!verdicts || erasedBy(sent, verdicts, key)));
    return { ...out, overlay: draft, undeletable, unknown: [...unknown2] };
  }
  var SAVED = ["updated", "unchanged"];
  var erasedBy = (sent, verdicts, key) => Object.entries(sent.erased ?? {}).some(([root, below]) => (root === key || below.includes(Number(key.slice(1)))) && verdicts.get(root)?.status === "deleted");
  function otherwiseUnseen(edit3, fresh, unseen, ids = {}) {
    if (!edit3 || !unseen?.issue) return null;
    return Object.entries(edit3).filter(([field, given]) => {
      const value = field === "parent" ? ids[given] ?? given : given;
      const theirs = heldValue(fresh, unseen.issue, unseen.values, field);
      if (field === "parent" && theirs[0] === "x" && typeof value === "string" && value[0] === "i") return theirs.slice(1) !== value.slice(1);
      return !same(theirs, value);
    }).map(([field]) => field);
  }
  function carryOnOpen(overlay, payload) {
    const draft = copy(overlay);
    for (const [key, edit3] of Object.entries(draft.edits)) {
      const issue = indexOf(payload).get(key);
      if (!issue) continue;
      for (const field of Object.keys(edit3)) {
        if (!isDetailField(field) && same(heldValue(payload, issue, null, field), edit3[field])) delete edit3[field];
      }
      if (!Object.keys(edit3).length) delete draft.edits[key];
    }
    return draft;
  }
  function carryOnShown(overlay, sent, payload, ids = {}, loaded2 = () => void 0) {
    const draft = copy(overlay);
    for (const [key, edit3] of Object.entries(sent.edits ?? {})) {
      const issue = indexOf(payload).get(key);
      if (!issue) continue;
      for (const [field, given] of Object.entries(edit3)) {
        if (draft.edits[key]?.[field] !== void 0) continue;
        const shown = isDetailField(field) ? loaded2(key, field) : heldValue(payload, issue, null, field);
        if (shown !== void 0 && same(shown, field === "parent" ? ids[given] ?? given : given)) (draft.edits[key] ??= {})[field] = given;
      }
    }
    return draft;
  }
  function adoptCreated(overlay, oldPayload, freshPayload) {
    const before = new Set(oldPayload.issues.map((issue) => issue.id));
    const me = freshPayload.user?.id;
    const candidates = freshPayload.issues.filter((issue) => !before.has(issue.id) && issue.author_id === me).sort((a, b) => a.id - b.id);
    const taken = /* @__PURE__ */ new Set();
    const ids = {};
    const results = [];
    const pending2 = Object.keys(overlay.created).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    let progress = true;
    while (progress) {
      progress = false;
      for (const key of pending2) {
        if (key in ids) continue;
        const created = overlay.created[key];
        const parent = created.parent in ids ? `i${ids[created.parent]}` : created.parent;
        if (isNew4(parent)) continue;
        const match = candidates.find((issue) => !taken.has(issue.id) && issue.subject === created.subject && issue.tracker_id === created.tracker_id && (parent[0] === "p" ? issue.parent_id == null && issue.project_id === Number(parent.slice(1)) : issue.parent_id === Number(parent.slice(1))));
        if (!match) continue;
        taken.add(match.id);
        ids[key] = match.id;
        results.push({ key, status: "created", id: match.id });
        progress = true;
      }
    }
    return results;
  }

  // frontend/src/model/outcome.js
  var SAVED2 = ["created", "updated", "deleted", "unchanged"];
  var REFUSED = ["conflict", "rejected", "skipped"];
  var NOTHING_LOST = () => ({ moves: [], created: [], reasons: {}, deleted: [], stuck: [], dropped: [], hidden: [], appeared: [], vanished: [], unknown: [] });
  var filled = (lists) => Object.fromEntries(Object.entries(lists).filter(([, list]) => (Array.isArray(list) ? list : Object.keys(list)).length));
  function subjectsFor(lost, names, payload) {
    const known = keysOf(payload.issues);
    const listed2 = ["dropped", "hidden", "vanished", "outside", "partly", "turned", "stays", "lapsed"].flatMap((name) => lost[name] ?? []).map((item) => item.key ?? item);
    return Object.fromEntries(listed2.filter((key) => names[key] != null && !known.has(key)).map((key) => [key, names[key]]));
  }
  var treeOf = (payload, overlay) => buildTree({ ...payload, issues: effectiveIssues(payload, overlay) });
  var keysOf = (issues) => new Set(issues.map((issue) => `i${issue.id}`));
  var sameEntry = (a = {}, b = {}) => [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => name in a && name in b && sameValue2(a[name], b[name]));
  function ticketsInDoubt(payload, overlay, part) {
    const keys = (op) => new Set(part.filter((change) => change.op === op).map((change) => change.key ?? `i${change.id}`));
    const [made, edited] = [keys("create"), keys("update")];
    const erased = Object.fromEntries(part.filter((change) => change.op === "delete").map((change) => [`i${change.id}`, change.base?.descendants ?? []]));
    const gone = new Set(Object.entries(erased).flatMap(([key, below]) => [key, ...below.map((id) => `i${id}`)]));
    const only = (entries, wanted) => Object.fromEntries(Object.entries(entries).filter(wanted));
    const sent = { ...overlay, created: only(overlay.created, ([key]) => made.has(key)), deleted: overlay.deleted.filter((key) => gone.has(key)) };
    const at = treeOf(payload, { ...sent, edits: only(overlay.edits, ([key]) => edited.has(key)) });
    sent.edits = only(overlay.edits, ([key]) => edited.has(key) && !at.nodes.get(key)?.removed && overlay.held?.[key]?.status !== "conflict");
    return {
      ...payload.issue_mark != null ? { issue_mark: payload.issue_mark } : {},
      created: sent.created,
      known: payload.issues.map((issue) => issue.id),
      edits: sent.edits,
      was: sentBases(payload, sent),
      deleted: sent.deleted,
      erased,
      names: Object.fromEntries(payload.issues.filter((issue) => edited.has(`i${issue.id}`) || gone.has(`i${issue.id}`)).map((issue) => [`i${issue.id}`, issue.subject]))
    };
  }
  function arrangementInDoubt(payload, nodes, frames) {
    const loaded2 = payload.layout ?? {};
    const only = (fresh) => Object.fromEntries(Object.entries(frames).filter(([key, frame]) => key[0] === "x" === fresh && (frame || !fresh)));
    const went = { nodes, frames: only(false) };
    const was = {
      nodes: Object.fromEntries(Object.keys(nodes).filter((key) => loaded2.nodes?.[key]).map((key) => [key, loaded2.nodes[key]])),
      frames: Object.fromEntries(framesFor(payload, emptyOverlay()).filter((frame) => frame.key in went.frames).map(({ key, ...frame }) => [key, frame]))
    };
    const more = Object.keys(went.nodes).length + Object.keys(went.frames).length > 0;
    return {
      created: {},
      known: payload.issues.map((issue) => issue.id),
      edits: {},
      was: {},
      deleted: [],
      frames: {
        sent: only(true),
        known: (loaded2.frames ?? []).map((frame) => `f${frame.id}`),
        ...payload.now ? { since: payload.now } : {},
        ...loaded2.frame_mark != null ? { mark: loaded2.frame_mark } : {},
        ...more ? { went, was } : {}
      }
    };
  }
  function savedBefore({ status, error, ...done }) {
    return Object.values(done).some(Boolean) ? { before: done } : {};
  }
  function wholeSave({ before = {} }, counts, answer) {
    const sum = Object.fromEntries(Object.entries(counts).map(([name, count]) => [name, (before[name] ?? 0) + count]));
    return { ...before, ...sum, ...layoutSummary(answer?.layout, before), ...answer ? {} : { lost: true } };
  }
  var sentOf = (doubt) => ({
    ...emptyOverlay(),
    created: doubt.created ?? {},
    edits: doubt.edits ?? {},
    deleted: doubt.deleted ?? [],
    erased: doubt.erased ?? {}
  });
  var idsOf = (made) => Object.fromEntries(made.map((result) => [result.key, `i${result.id}`]));
  function detailEdits(sent, was, data) {
    const known = keysOf(data.issues);
    const out = {};
    for (const [key, edit3] of Object.entries(sent.edits ?? {})) {
      const fields = Object.entries(edit3).filter(([field]) => isDetailField(field) && known.has(key) && field in (was[key] ?? {}));
      if (fields.length) out[key] = Object.fromEntries(fields);
    }
    return out;
  }
  var appearedOf = (made, sent, kept) => made.filter((result) => !(result.key in kept.created)).map((result) => ({ key: `i${result.id}`, subject: sent.created[result.key].subject }));
  var carryOnArrangement = (overlay, { went, was }, fresh) => carryOnFrames(
    carryOnDecor(carryOnLayout(overlay, went?.nodes, was?.nodes, fresh), went?.nodes, was?.nodes, fresh),
    went?.frames,
    was?.frames,
    fresh
  );
  var PLACE = ["pos", "side", "rank"];
  var equal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  function arrangementShown(overlay, { went, sent = {} }, payload, made) {
    const layout = { ...overlay.layout };
    const decor = { ...overlay.decor };
    const frames = { ...overlay.frames };
    const loaded2 = payload.layout?.nodes ?? {};
    for (const [key, entry] of Object.entries(went?.nodes ?? {})) {
      const now = loaded2[key] ?? {};
      if (!entry) {
        if (!(key in layout) && now.parent == null) layout[key] = null;
        continue;
      }
      const place = now.parent === entry.parent ? now : {};
      for (const field of PLACE) {
        const open = layout[key] !== null && !(layout[key] && (field in layout[key] || layout[key].parent !== entry.parent));
        if (field in entry && open && equal(place[field], entry[field])) layout[key] = { parent: entry.parent, ...layout[key], [field]: entry[field] };
      }
      if ("color" in entry && !("color" in (decor[key] ?? {})) && (now.color ?? null) === entry.color) decor[key] = { ...decor[key], color: entry.color };
      if ("icons" in entry && !("icons" in (decor[key] ?? {})) && equal(now.icons ?? [], entry.icons)) decor[key] = { ...decor[key], icons: entry.icons };
    }
    const stands = new Map(framesFor(payload, emptyOverlay()).map(({ key, ...frame }) => [key, frame]));
    for (const [key, frame] of Object.entries(went?.frames ?? {})) {
      if (key in frames) continue;
      const now = stands.get(key);
      if (frame ? now?.label === frame.label && now.color === frame.color : !now) frames[key] = frame;
    }
    for (const [key, saved] of Object.entries(made ?? {})) {
      if (key in frames || !sent[key] || !stands.has(saved) || frames[saved] === null) continue;
      frames[key] = frames[saved] ?? sent[key];
      delete frames[saved];
    }
    return { ...overlay, layout, decor, frames };
  }
  function withShown(overlay, doubt, payload, { ids = {}, made = {}, loaded: loaded2 } = {}) {
    if (!doubt.bases) return overlay;
    return arrangementShown(carryOnShown(overlay, sentOf(doubt), payload, ids, loaded2), doubt.frames ?? {}, payload, made);
  }
  function withoutUnseen(doubt, overlay, loaded2) {
    if (!doubt.bases) return doubt;
    const seen = (key, field) => !isDetailField(field) || overlay.edits[key]?.[field] !== void 0 || loaded2(key, field) !== void 0;
    const edits = Object.entries(doubt.edits ?? {}).map(([key, edit3]) => [key, Object.fromEntries(Object.entries(edit3).filter(([field]) => seen(key, field)))]);
    return { ...doubt, edits: Object.fromEntries(edits.filter(([, edit3]) => Object.keys(edit3).length)) };
  }
  function dropPlaced(overlay, nodes) {
    const layout = { ...overlay.layout };
    const decor = { ...overlay.decor };
    const strip = (map, key, entry, fields) => {
      const rest = Object.fromEntries(Object.entries(map[key]).filter(([field, value]) => !(fields.includes(field) && field in entry && equal(value, entry[field]))));
      if (Object.keys(rest).some((field) => fields.includes(field))) map[key] = rest;
      else delete map[key];
    };
    for (const [key, entry] of Object.entries(nodes)) {
      if (layout[key] === null && (!entry || PLACE.every((field) => entry[field] === null))) delete layout[key];
      if (!entry) continue;
      if (layout[key] && layout[key].parent === entry.parent) strip(layout, key, entry, PLACE);
      if (decor[key]) strip(decor, key, entry, ["color", "icons"]);
    }
    return { ...overlay, layout, decor };
  }
  function dropArranged(overlay, nodes, frames, layout) {
    const created = layout.frames?.created ?? {};
    return dropSentFrames(dropPlaced(overlay, nodes), Object.fromEntries(Object.entries(frames).map(([key, frame]) => [created[key] ?? key, frame])));
  }
  function arrangementByAnswer(overlay, frames, layout, fresh) {
    if (!frames || layout?.status !== "saved") return overlay;
    const taken = (entries, refused = {}) => Object.fromEntries(Object.entries(entries ?? {}).filter(([key]) => !(key in refused)));
    const went = { nodes: taken(frames.went?.nodes, layout.rejected), frames: taken(frames.went?.frames, layout.frames?.rejected) };
    const next = carryOnArrangement(settleSentFrames(overlay, frames.sent, layout.frames?.created, fresh), { went, was: frames.was }, fresh);
    return dropArranged(next, frames.went?.nodes ?? {}, { ...frames.sent, ...frames.went?.frames }, layout);
  }
  function layoutSummary(layout, before = {}) {
    if (!layout) return {};
    if (layout.status === "rejected") return { layout: "rejected", layoutError: layout.error ?? null };
    const nodes = Object.values(layout.rejected ?? {});
    const frames = Object.values(layout.frames?.rejected ?? {});
    const sum = (name, count) => (before[name] ?? 0) + count;
    const invalid = (reasons) => reasons.filter((reason) => reason === "invalid").length;
    return {
      layout: "saved",
      layoutRejected: sum("layoutRejected", nodes.length + frames.length),
      layoutInvalid: sum("layoutInvalid", invalid(nodes) + invalid(frames)),
      ...frames.length ? {
        framesRejected: sum("framesRejected", frames.length),
        framesInvalid: sum("framesInvalid", invalid(frames)),
        framesFull: sum("framesFull", frames.filter((reason) => reason === "full").length)
      } : {}
    };
  }
  function turnedDown(overlay, fresh, results) {
    const known = keysOf(fresh.issues);
    return results.filter(({ key, status }) => REFUSED.includes(status) && !known.has(key) && (key in overlay.edits || overlay.deleted.includes(key))).map(({ key, status, errors }) => ({ key, ...status === "conflict" ? {} : { errors: errors ?? [] } }));
  }
  function dropSaved(overlay, results) {
    const saved = new Set(results.filter(({ status }) => status === "updated" || status === "unchanged").map(({ key }) => key));
    return { ...overlay, edits: Object.fromEntries(Object.entries(overlay.edits).filter(([key]) => !saved.has(key))) };
  }
  var countResults = (results) => ({
    saved: results.filter((result) => SAVED2.includes(result.status)).length,
    failed: results.filter((result) => REFUSED.includes(result.status)).length,
    gone: results.filter((result) => result.status === "gone").length
  });
  function refusals(results, now, sent, at, held) {
    const out = [];
    for (const result of results) {
      const { key, status } = result;
      if (!REFUSED.includes(status)) continue;
      if (key in sent.created) {
        if (now.created[key] && sameEntry(now.created[key], sent.created[key])) out.push({ result, op: "create" });
      } else if (key in sent.erased) {
        if (at.nodes.get(key)?.removed) out.push({ result, op: "delete" });
      } else if (at.nodes.get(key)?.removed) {
        continue;
      } else if (status === "conflict" && result.fields) {
        const edit3 = now.edits[key] ?? {};
        const nameOf = (name) => name === "parent_id" || name === "project_id" ? "parent" : name;
        const fields = Object.fromEntries(Object.entries(result.fields).filter(([name]) => nameOf(name) in edit3).map(([name, detail]) => [name, nameOf(name) === "parent" ? detail : { ...detail, mine: edit3[name] }]));
        if (Object.keys(fields).length) out.push({ result: { ...result, fields: { ...held[key]?.fields, ...fields } }, op: "update" });
      } else if (now.edits[key] && sameEntry(now.edits[key], sent.edits[key])) out.push({ result, op: "update" });
    }
    return out;
  }
  function wronglyErased(sent, now, at, gone) {
    const wanted = (key, seen = []) => {
      if (now.deleted.includes(key) || at.nodes.get(key)?.removed) return true;
      const up = now.edits[key]?.parent;
      if (up !== void 0) return !seen.includes(up) && wanted(up, [...seen, up]);
      return Object.entries(sent.erased).some(([root, below]) => below.includes(Number(key.slice(1))) && now.deleted.includes(root));
    };
    return Object.keys(sent.erased).filter((key) => !sent.deleted.includes(key) && gone(key) && !wanted(key));
  }
  function mergeDoubles(overlay, sent, adopted, at) {
    const deleted = new Set(overlay.deleted);
    const edits = { ...overlay.edits };
    const created = { ...overlay.created };
    for (const { key, id } of adopted) {
      const number = `i${id}`;
      deleted.delete(number);
      const up = created[key].parent;
      if (up === number || isDescendant(at, up, number)) created[key] = { ...created[key], parent: sent.created[key].parent };
      const { parent, ...rest } = edits[number] ?? {};
      if (parent === void 0 || parent !== key && !isDescendant(at, parent, key)) continue;
      if (Object.keys(rest).length) edits[number] = rest;
      else delete edits[number];
    }
    return { ...overlay, edits, created, deleted: [...deleted] };
  }
  function awayOf(made, sent, ids, now, edits, known) {
    const away = made.map((result) => [result.key, ids[result.key]]).filter(([, id]) => !known.has(id));
    const kept = away.filter(([key]) => key in now.created).map(([, id]) => id);
    return {
      outside: kept.filter((id) => !edits[id]),
      partly: kept.filter((id) => edits[id]).map((id) => ({ key: id, fields: Object.keys(edits[id]) })),
      stays: away.filter(([key]) => !(key in now.created)).map(([, id]) => id),
      names: Object.fromEntries(away.map(([key, id]) => [id, sent.created[key].subject]))
    };
  }
  function byAnswer({ overlay, bases, doubt, answer, payload, fresh, doomed, loaded: loaded2 = () => void 0 }) {
    const results = answer?.results ?? [];
    const sent = sentOf(withoutUnseen(doubt, overlay, loaded2));
    const verdicts = new Map(results.map((result) => [result.key, result]));
    const known = keysOf(fresh.issues);
    const made = results.filter((result) => result.status === "created" && result.key in sent.created);
    const ids = idsOf(made);
    const now = withShown(overlay, doubt, payload, { ids, made: answer?.layout?.frames?.created, loaded: loaded2 });
    const adopted = made.filter((result) => result.key in now.created);
    const carried = carryOnEdits(now, sent, doubt.was ?? {}, fresh, {}, ids, verdicts);
    const arranged = arrangementByAnswer(carried.overlay, doubt.frames, answer?.layout, fresh);
    const at = treeOf(payload, now);
    const carriedOn = carryOn(mergeDoubles(arranged, sent, adopted, at), sent, adopted);
    const targets = goneTargets(carriedOn, fresh, [...adopted, ...results.filter((result) => REFUSED.includes(result.status))]);
    let next = rebase(carriedOn, fresh, adopted);
    const hold = (list) => list.length ? rebase(next, fresh, list.map(({ result }) => result), list.map(({ op }) => ({ op }))) : next;
    const refused = refusals(results, now, sent, at, next.held);
    next = hold(refused);
    if (bases) {
      const grounds = { ...bases };
      for (const [key, values] of Object.entries(carried.arrived)) grounds[key] = { ...grounds[key], ...values };
      for (const { key, id } of adopted) {
        const { parent, ...fields } = sent.created[key];
        const up = ids[parent] ?? parent;
        grounds[`i${id}`] = { ...fields, parent_id: up[0] === "i" ? Number(up.slice(1)) : null };
      }
      next = holdUnseen(next, fresh, grounds);
      next = hold(refusals(results.filter(({ status, fields }) => status === "conflict" && fields), now, sent, at, next.held));
    }
    const standing = refused.map(({ result }) => result.key).filter((key) => next.held[key]);
    const turned = turnedDown(now, fresh, results).filter(({ key }) => !doomed(key) && (key in sent.erased || !now.deleted.includes(key)));
    const away = awayOf(made, sent, ids, now, carriedOn.edits, known);
    const closes = (key) => Boolean(fresh.closed_excluded && fresh.statuses?.[sent.edits[key].status_id]?.closed);
    const lists = {
      outside: [...carried.outside.filter((key) => !closes(key)), ...away.outside],
      partly: [...carried.partly, ...away.partly],
      turned,
      stays: [...carried.stays, ...away.stays]
    };
    const done = [
      ...results.filter(({ key, status }) => status === "gone" || SAVED2.includes(status) && !(now.deleted.includes(key) && status !== "deleted")),
      ...sent.deleted.filter((key) => verdicts.get(key)?.status === "deleted" || Object.entries(sent.erased).some(([root, below]) => verdicts.get(root)?.status === "deleted" && below.includes(Number(key.slice(1))))).map((key) => ({ key, status: "deleted" }))
    ];
    const told = new Set(turned.map(({ key }) => key));
    const lost = {
      ...NOTHING_LOST(),
      ...targets,
      stuck: carried.stuck,
      deleted: [...carried.undeletable, ...wronglyErased(sent, now, at, (key) => verdicts.get(key)?.status === "deleted")],
      dropped: goneIssues(now, fresh, done, doomed).filter((key) => !told.has(key)),
      hidden: carried.outside.filter(closes),
      appeared: appearedOf(made, sent, now).filter(({ key }) => known.has(key))
    };
    Object.assign(lost, filled({ ...lists, subjects: subjectsFor({ ...lost, ...lists }, { ...doubt.names, ...away.names }, payload) }));
    return { overlay: next, lost, adopted, refused: standing, counts: { ...countResults(results), failed: standing.length + turned.length } };
  }
  function asSender(doubt, fresh) {
    if (doubt.user == null || doubt.user === fresh.user?.id) return fresh;
    const me = (id) => id === fresh.user?.id ? doubt.user : id;
    return {
      ...fresh,
      user: { ...fresh.user, id: doubt.user },
      issues: fresh.issues.map((issue) => ({ ...issue, author_id: me(issue.author_id) })),
      ...fresh.layout?.frames ? { layout: { ...fresh.layout, frames: fresh.layout.frames.map((frame) => ({ ...frame, by: me(frame.by) })) } } : {}
    };
  }
  var framesByState = (doubt, fresh) => matchCreatedFrames(doubt.frames.sent, new Set(doubt.frames.known), asSender(doubt, fresh), doubt.frames.since, doubt.frames.mark);
  function byState({ overlay, doubt, payload, fresh, details = {}, rows = [], loaded: loaded2 = () => void 0 }) {
    const sent = sentOf(withoutUnseen(doubt, overlay, loaded2));
    const listed2 = keysOf(fresh.issues);
    const all = { ...fresh, issues: [...fresh.issues, ...rows.filter((issue) => !listed2.has(`i${issue.id}`))] };
    const made = adoptCreated(sent, { issues: doubt.known.map((id) => ({ id })) }, asSender(doubt, all));
    const ids = idsOf(made);
    const now = withShown(overlay, doubt, payload, { ids, loaded: loaded2 });
    return { sent, made, ids, now, carried: carryOnEdits(now, sent, doubt.was ?? {}, fresh, details, ids) };
  }
  function settleByState({ measured, bases, doubt, payload, fresh, unseen = {}, doomed }) {
    const { sent, made, ids, now, carried } = measured;
    const adopted = made.filter((result) => result.key in now.created);
    const grounds = { ...bases };
    for (const [key, values] of Object.entries(carried.arrived)) grounds[key] = { ...grounds[key], ...values };
    const lists = { hidden: [], outside: [], partly: [], lapsed: [] };
    const absent = [];
    for (const key of carried.missing) {
      const mine = now.edits[key];
      const other = otherwiseUnseen(mine, fresh, unseen[key], ids);
      const closed = fresh.closed_excluded && fresh.statuses?.[unseen[key]?.issue?.status_id]?.closed;
      if (!other) {
        lists.lapsed.push(key);
        continue;
      }
      const back = Object.fromEntries(Object.entries(sent.edits[key]).filter(([field]) => !(field in mine)));
      const kept = otherwiseUnseen(back, fresh, unseen[key], ids);
      const fields = [...other, ...Object.keys(back).filter((field) => !kept.includes(field))];
      if (other.length === Object.keys(mine).length && fields.length === other.length) absent.push(key);
      else if (fields.length) lists.partly.push({ key, fields });
      else lists[closed ? "hidden" : "outside"].push(key);
    }
    const at = treeOf(payload, now);
    const carriedOn = carryOn(mergeDoubles(carried.overlay, sent, adopted, at), sent, adopted);
    const known = keysOf(fresh.issues);
    const away = awayOf(made, sent, ids, now, carriedOn.edits, known);
    const { hidden, ...more } = { ...lists, outside: [...lists.outside, ...away.outside], partly: [...lists.partly, ...away.partly], stays: away.stays };
    const done = [...adopted, ...[...sent.deleted, ...Object.keys(sent.erased)].map((key) => ({ key, status: "deleted" }))];
    const subjects = Object.fromEntries(carried.missing.filter((key) => typeof unseen[key]?.issue?.subject === "string").map((key) => [key, unseen[key].issue.subject]));
    const lost = {
      ...NOTHING_LOST(),
      ...goneTargets(carriedOn, fresh, adopted),
      // vor dem Umsetzen: Danach sind die Ziele schon bereinigt
      dropped: goneIssues(now, fresh, done, doomed).filter((key) => !carried.missing.includes(key) || absent.includes(key)),
      deleted: [...carried.undeletable, ...wronglyErased(sent, now, at, (key) => !known.has(key))],
      stuck: carried.stuck,
      hidden,
      appeared: appearedOf(made, sent, now).filter(({ key }) => known.has(key)),
      vanished: carried.vanished,
      unknown: carried.unknown
    };
    Object.assign(lost, filled({ ...more, subjects: subjectsFor({ ...lost, ...more }, { ...doubt.names, ...away.names, ...subjects }, payload) }));
    return { adopted, overlay: reviveDraft(fresh, rebase(carriedOn, fresh, adopted), grounds), lost };
  }

  // frontend/src/state/history.js
  var LIMIT = 200;
  function createHistory(initial) {
    let past = [];
    let future = [];
    let current = initial;
    return {
      get current() {
        return current;
      },
      canUndo: () => past.length > 0,
      canRedo: () => future.length > 0,
      // Neuer Stand; was sich wiederholen ließe, verfällt.
      push(next) {
        if (next === current) return current;
        past.push(current);
        if (past.length > LIMIT) past.shift();
        future = [];
        current = next;
        return current;
      },
      undo() {
        if (!past.length) return current;
        future.push(current);
        current = past.pop();
        return current;
      },
      redo() {
        if (!future.length) return current;
        past.push(current);
        current = future.pop();
        return current;
      },
      // Tauscht den aktuellen Stand, ohne einen Schritt anzulegen.
      replace(next) {
        current = next;
        return current;
      },
      // Neuer Anfang ohne Verlauf (nach dem Speichern oder Neuladen).
      reset(next) {
        past = [];
        future = [];
        current = next;
        return current;
      }
    };
  }

  // frontend/src/state/details.js
  var CHUNK = 100;
  var FRESH_CHUNK = 20;
  function createDetails({ load }) {
    const byId = /* @__PURE__ */ new Map();
    const fresh = /* @__PURE__ */ new Map();
    const flying = /* @__PURE__ */ new Map();
    const flyingFresh = /* @__PURE__ */ new Map();
    const handlers = /* @__PURE__ */ new Set();
    let epoch = 0;
    const entryFor2 = (id, stamp) => {
      const entry = byId.get(id);
      return entry && entry.stamp === stamp ? entry : null;
    };
    async function request(issues, pairs, history) {
      const started = epoch;
      const answer = await load({ ids: issues.map((issue) => issue.id), fresh: pairs, history });
      if (started !== epoch) return;
      for (const { id, stamp } of issues) byId.set(id, { stamp, detail: answer?.issues?.[id] ?? null, history });
      for (const [project, tracker] of pairs) fresh.set(`${project}:${tracker}`, answer?.new?.[`${project}:${tracker}`] ?? null);
      const lookups = { users: answer?.users ?? {}, versions: answer?.versions ?? {} };
      for (const handler of [...handlers]) handler(lookups);
    }
    return {
      // Die Details des Tickets, wenn sie für diesen Stand geladen sind; sonst null.
      peek(id, stamp) {
        return entryFor2(id, stamp)?.detail ?? null;
      },
      hasHistory(id, stamp) {
        const entry = entryFor2(id, stamp);
        return Boolean(entry?.detail && entry.history);
      },
      // true, wenn der Server zu diesem Ticket nichts geliefert hat (gelöscht oder nicht sichtbar).
      unavailable(id, stamp) {
        const entry = entryFor2(id, stamp);
        return Boolean(entry) && entry.detail === null;
      },
      // true, wenn der Server für ein neues Ticket in diesem Projekt und Tracker nichts liefert.
      unavailableFresh(projectId, trackerId) {
        const key = `${projectId}:${trackerId}`;
        return fresh.has(key) && fresh.get(key) === null;
      },
      // Auskunft für ein noch nicht gespeichertes Ticket in Projekt und Tracker.
      peekFresh(projectId, trackerId) {
        return fresh.get(`${projectId}:${trackerId}`) ?? null;
      },
      // Lädt, was fehlt. issues: [{ id, stamp }], fresh: [[Projekt, Tracker]].
      // Schlägt fehl, wenn eine der nötigen Anfragen scheitert.
      async ensure({ issues = [], fresh: pairs = [], history = false } = {}) {
        const waits = [];
        const need = [];
        const seen = /* @__PURE__ */ new Set();
        for (const { id, stamp } of issues) {
          if (seen.has(id)) continue;
          seen.add(id);
          const have = entryFor2(id, stamp);
          if (have && (have.detail === null || have.history || !history)) continue;
          const running = flying.get(id);
          if (running && running.stamp === stamp && (running.history || !history)) waits.push(running.promise);
          else need.push({ id, stamp });
        }
        const needPairs = [];
        for (const [project, tracker] of pairs) {
          const key = `${project}:${tracker}`;
          if (fresh.has(key) || seen.has(key)) continue;
          seen.add(key);
          if (flyingFresh.has(key)) waits.push(flyingFresh.get(key));
          else needPairs.push([project, tracker]);
        }
        const rounds = Math.max(Math.ceil(need.length / CHUNK), Math.ceil(needPairs.length / FRESH_CHUNK));
        for (let round = 0; round < rounds; round += 1) {
          const chunk = need.slice(round * CHUNK, (round + 1) * CHUNK);
          const chunkPairs = needPairs.slice(round * FRESH_CHUNK, (round + 1) * FRESH_CHUNK);
          const promise = request(chunk, chunkPairs, history).finally(() => {
            for (const { id } of chunk) if (flying.get(id)?.promise === promise) flying.delete(id);
            for (const [project, tracker] of chunkPairs) {
              if (flyingFresh.get(`${project}:${tracker}`) === promise) flyingFresh.delete(`${project}:${tracker}`);
            }
          });
          for (const { id, stamp } of chunk) flying.set(id, { stamp, history, promise });
          for (const [project, tracker] of chunkPairs) flyingFresh.set(`${project}:${tracker}`, promise);
          waits.push(promise);
        }
        await Promise.all(waits);
      },
      // Nach einer eigenen Änderung am Server (Kommentar): Der Eintrag gilt für
      // den neuen Stand weiter; change(detail) liefert die angepassten Details.
      touch(id, stamp, change) {
        const entry = byId.get(id);
        if (!entry?.detail) return;
        byId.set(id, { ...entry, stamp, detail: change(entry.detail) });
      },
      // Ohne Angabe alles, sonst die genannten Tickets. Laufende Antworten verfallen.
      forget(ids) {
        epoch += 1;
        flying.clear();
        flyingFresh.clear();
        if (ids) {
          for (const id of ids) byId.delete(id);
        } else {
          byId.clear();
          fresh.clear();
        }
      },
      // handler({ users, versions }) nach jeder Antwort; liefert die Funktion zum Abmelden.
      onChange(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      }
    };
  }

  // frontend/src/state/outcome.js
  var DETAIL_CHUNK = 100;
  var PAUSES = [1, 2, 4, 8, 15, 15, 15, 15, 15, 15, 15];
  var LIMIT_MS = 12e4;
  var TRUSTED_MS = 14 * 24 * 60 * 60 * 1e3;
  var stillKnown = (then, now) => Date.parse(now) - Date.parse(then) <= TRUSTED_MS;
  function createOutcome({ io, pause, onWait = () => {
  }, clock = () => Date.now() }) {
    let waiting = null;
    let halt = null;
    let left = false;
    function setWaiting(value) {
      if (waiting === value) return;
      waiting = value;
      onWait();
    }
    async function stoppable(work) {
      const ended = () => waiting === "busy" ? new ApiError("busy", "Redmine arbeitet noch am letzten Speichern") : new ApiError("stopped", "abgebrochen");
      if (left) throw ended();
      const stopped = new Promise((resolve, reject) => {
        halt = () => reject(ended());
      });
      stopped.catch(() => {
      });
      setWaiting("asking");
      try {
        return await work((promise) => Promise.race([promise, stopped]));
      } finally {
        halt = null;
        setWaiting(null);
      }
    }
    async function ask({ save, now, issue_mark: mark }) {
      if (save && io.settle) {
        let reply = null;
        try {
          reply = await io.settle({ save, ...now ? { sent: now } : {}, ...mark != null ? { issue_mark: mark } : {} }, io.token ? await io.token() : void 0);
        } catch (error) {
          if (!(error instanceof ApiError && error.kind === "gone")) throw error;
        }
        if (reply?.state === "busy") return { state: "busy" };
        if (reply) {
          const usable = Array.isArray(reply.data?.issues) && (reply.state === "done" ? Array.isArray(reply.answer?.results) : ["void", "unknown"].includes(reply.state));
          if (!usable) throw new ApiError("server", "unerwartete Antwort");
          return reply.state === "void" && !stillKnown(now, reply.data.now) ? { ...reply, state: "unknown" } : reply;
        }
      }
      const data = await io.load({ settle: true });
      return data?.busy === true && !Array.isArray(data.issues) ? { state: "busy" } : { state: "unknown", data };
    }
    const find = (doubt) => stoppable(async (race) => {
      const begun = clock();
      for (const seconds of [...PAUSES, 0]) {
        const found = await race(ask(doubt));
        if (found.state !== "busy") return found;
        setWaiting("busy");
        if (!seconds || clock() - begun + seconds * 1e3 > LIMIT_MS) break;
        await race(pause(seconds * 1e3));
      }
      throw new ApiError("busy", "Redmine arbeitet noch am letzten Speichern");
    });
    async function askDetails(ids, options, each) {
      if (!io.details) return false;
      if (!ids.length) return true;
      return stoppable(async (race) => {
        for (let start2 = 0; start2 < ids.length; start2 += DETAIL_CHUNK) {
          const part = ids.slice(start2, start2 + DETAIL_CHUNK);
          let answer;
          try {
            answer = await race(io.details({ ids: part, fresh: [], history: false, ...options }));
          } catch (error) {
            if (!(error instanceof ApiError && error.definite && error.kind !== "auth")) throw error;
            return false;
          }
          for (const id of part) each(id, answer?.issues?.[id]);
        }
        return true;
      });
    }
    const valuesOf = (detail, edits) => Object.fromEntries(edits.flatMap((edit3) => Object.keys(edit3 ?? {})).filter(isDetailField).map((field) => [field, detailValue(detail, field)]));
    async function detailsInDoubt(sent, fresh) {
      const known = new Set(fresh.issues.map((issue) => issue.id));
      const ids = Object.entries(sent.edits ?? {}).filter(([, edit3]) => Object.keys(edit3).some(isDetailField)).map(([key]) => Number(key.slice(1))).filter((id) => known.has(id));
      const found = {};
      const answered = await askDetails(ids, {}, (id, detail) => {
        found[`i${id}`] = detail ? valuesOf(detail, [sent.edits[`i${id}`]]) : null;
      });
      if (!answered && io.details) for (const id of ids) found[`i${id}`] ??= null;
      return found;
    }
    async function unseenStates(keys, ...edits) {
      const found = {};
      await askDetails(keys.map((key) => Number(key.slice(1))), { state: true }, (id, detail) => {
        if (detail?.state?.id === id) found[`i${id}`] = { issue: detail.state, values: valuesOf(detail, edits.map((edit3) => edit3[`i${id}`])) };
      });
      return found;
    }
    function away(value) {
      left = value;
      if (left) halt?.();
    }
    return { find, detailsInDoubt, unseenStates, away, stop: () => halt?.(), get waiting() {
      return waiting;
    } };
  }

  // frontend/src/model/rollup.js
  var round2 = (value) => Math.round(value * 100) / 100;
  var isLate = (anyOverdue, due, today) => anyOverdue && due != null && today != null && due < today;
  function rollups(tree, { today = null } = {}) {
    const { nodes, rootKey } = tree;
    const order = [];
    const stack = nodes.has(rootKey) ? [rootKey] : [];
    while (stack.length) {
      const node = nodes.get(stack.pop());
      if (!node || node.removed) continue;
      order.push(node);
      for (const child of node.children) stack.push(child);
    }
    const sums = /* @__PURE__ */ new Map();
    for (let index = order.length - 1; index >= 0; index -= 1) {
      const node = order[index];
      const isIssue = node.kind === "issue";
      const data = node.data ?? {};
      const closed = isIssue && data.closed === true;
      const sum = {
        estimated: 0,
        spent: 0,
        start: null,
        due: null,
        open: 0,
        total: 0,
        anyOverdue: false,
        // Blätter für den Fortschritt: geschätzte (Stunden, Stunden × Prozent, Anzahl) und ungeschätzte (Prozent, Anzahl)
        leafHours: 0,
        leafDone: 0,
        leafCount: 0,
        bareDone: 0,
        bareCount: 0
      };
      let issueChildren = 0;
      for (const childKey of node.children) {
        const child = sums.get(childKey);
        if (!child) continue;
        if (nodes.get(childKey).kind === "issue") issueChildren += 1;
        sum.estimated += child.estimated;
        sum.spent = sum.spent === null || child.spent === null ? null : sum.spent + child.spent;
        if (child.start && (!sum.start || child.start < sum.start)) sum.start = child.start;
        if (child.due && (!sum.due || child.due > sum.due)) sum.due = child.due;
        sum.open += child.open;
        sum.total += child.total;
        if (child.anyOverdue) sum.anyOverdue = true;
        sum.leafHours += child.leafHours;
        sum.leafDone += child.leafDone;
        sum.leafCount += child.leafCount;
        sum.bareDone += child.bareDone;
        sum.bareCount += child.bareCount;
      }
      if (isIssue) {
        const hours = Number(data.estimated_hours) > 0 ? Number(data.estimated_hours) : 0;
        sum.estimated += hours;
        if (data.spent_hours === null) sum.spent = null;
        else if (sum.spent !== null) sum.spent += Number(data.spent_hours) || 0;
        if (data.start_date && (!sum.start || data.start_date < sum.start)) sum.start = data.start_date;
        if (data.due_date && (!sum.due || data.due_date > sum.due)) sum.due = data.due_date;
        sum.total += 1;
        if (!closed) sum.open += 1;
        if (issueChildren === 0) {
          const ratio = closed ? 100 : Math.min(100, Math.max(0, Number(data.done_ratio) || 0));
          if (hours > 0) {
            sum.leafHours += hours;
            sum.leafDone += hours * ratio;
            sum.leafCount += 1;
          } else {
            sum.bareDone += ratio;
            sum.bareCount += 1;
          }
        }
      }
      sum.overdue = isIssue && !closed && Boolean(data.due_date) && today != null && data.due_date < today;
      if (sum.overdue) sum.anyOverdue = true;
      sum.own = isIssue && sum.total === 1;
      sums.set(node.key, sum);
    }
    const out = /* @__PURE__ */ new Map();
    for (const [key, sum] of sums) {
      const average = sum.leafCount ? sum.leafHours / sum.leafCount : 1;
      const weight = sum.leafHours + average * sum.bareCount;
      const estimated = round2(sum.estimated);
      const spent = sum.spent === null ? null : round2(sum.spent);
      out.set(key, {
        estimated,
        spent,
        done: weight > 0 ? Math.round((sum.leafDone + average * sum.bareDone) / weight) : null,
        start: sum.start,
        due: sum.due,
        open: sum.open,
        total: sum.total,
        overdue: sum.overdue,
        late: isLate(sum.anyOverdue, sum.due, today),
        overbooked: spent !== null && estimated > 0 && spent > estimated,
        own: sum.own
      });
    }
    return out;
  }
  function sumOwn(nodes, { today = null } = {}) {
    let estimated = 0;
    let spent = 0;
    let start2 = null;
    let due = null;
    let open = 0;
    let total = 0;
    let leafHours = 0;
    let leafDone = 0;
    let leafCount = 0;
    let bareDone = 0;
    let bareCount = 0;
    let overdue = false;
    let anyOverdue = false;
    for (const node of nodes) {
      if (!node || node.kind !== "issue" || node.removed) continue;
      const data = node.data ?? {};
      const closed = data.closed === true;
      const planned = Number(data.estimated_hours) > 0 ? Number(data.estimated_hours) : 0;
      estimated += planned;
      if (data.spent_hours === null) spent = null;
      else if (spent !== null) spent += Number(data.spent_hours) || 0;
      if (data.start_date && (!start2 || data.start_date < start2)) start2 = data.start_date;
      if (data.due_date && (!due || data.due_date > due)) due = data.due_date;
      total += 1;
      if (!closed) open += 1;
      const ratio = closed ? 100 : Math.min(100, Math.max(0, Number(data.done_ratio) || 0));
      if (planned > 0) {
        leafHours += planned;
        leafDone += planned * ratio;
        leafCount += 1;
      } else {
        bareDone += ratio;
        bareCount += 1;
      }
      overdue = !closed && Boolean(data.due_date) && today != null && data.due_date < today;
      if (overdue) anyOverdue = true;
    }
    const average = leafCount ? leafHours / leafCount : 1;
    const weight = leafHours + average * bareCount;
    const hours = round2(estimated);
    const booked = spent === null ? null : round2(spent);
    return {
      estimated: hours,
      spent: booked,
      done: weight > 0 ? Math.round((leafDone + average * bareDone) / weight) : null,
      start: start2,
      due,
      open,
      total,
      overdue: total === 1 && overdue,
      late: isLate(anyOverdue, due, today),
      overbooked: booked !== null && hours > 0 && booked > hours,
      own: total === 1
    };
  }
  function formatHours(value, locale) {
    let text;
    try {
      text = new Intl.NumberFormat(locale || void 0, { maximumFractionDigits: 2 }).format(value);
    } catch {
      text = String(round2(value));
    }
    return `${text} h`;
  }

  // frontend/src/model/warnings.js
  var WARNING_RULES = ["overdue", "blocked", "unassigned", "unestimated", "stale"];
  var DAY = 864e5;
  var dayNumber = (text) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text ?? ""));
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY : null;
  };
  var CHECKS = {
    // fällig vor heute
    overdue: (node, { today }) => Boolean(node.data.due_date) && today != null && node.data.due_date < today,
    // durch ein offenes Ticket blockiert; für Tickets der Karte gilt ihr Stand mit Auflage
    blocked: (node, { tree }) => openBlockers(node, tree).length > 0,
    unassigned: (node) => node.data.assigned_to_id == null,
    // ohne Schätzung – nur Tickets ohne Unteraufgaben; Obertickets summieren ihre Unteraufgaben
    unestimated: (node, { tree }) => {
      const hours = node.data.estimated_hours;
      if (hours != null && hours !== "") return false;
      return !node.children.some((key) => {
        const child = tree.nodes.get(key);
        return child?.kind === "issue" && !child.removed;
      });
    },
    // gespeichert, ohne ungespeicherte Änderung und seit mehr als staleDays Tagen unverändert
    stale: (node, { today, staleDays, dayOf }) => {
      if (node.id == null || node.state != null) return false;
      const days = idleDays(node, today, dayOf);
      return days != null && days > staleDays;
    }
  };
  function openBlockers(node, tree) {
    return (node.data.blocked_by ?? []).filter((id) => {
      const blocker = tree.nodes.get(`i${id}`);
      return !blocker || !blocker.removed && blocker.data.closed !== true;
    });
  }
  function idleDays(node, today, dayOf = null) {
    const now = dayNumber(today);
    const then = dayNumber(dayOf ? dayOf(node.data.updated_on) : node.data.updated_on);
    return now != null && then != null ? now - then : null;
  }
  function zoneDay(zone) {
    let format = null;
    if (zone?.name) {
      try {
        format = new Intl.DateTimeFormat("en-CA", { timeZone: zone.name, year: "numeric", month: "2-digit", day: "2-digit" });
      } catch {
      }
    }
    const offset = Number.isFinite(zone?.utc_offset) ? zone.utc_offset * 1e3 : 0;
    const known = /* @__PURE__ */ new Map();
    return (iso) => {
      if (known.has(iso)) return known.get(iso);
      const time = typeof iso === "string" ? Date.parse(iso) : NaN;
      let day = null;
      if (!Number.isNaN(time)) {
        if (format) {
          const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, part.value]));
          day = `${parts.year}-${parts.month}-${parts.day}`;
        } else day = new Date(time + offset).toISOString().slice(0, 10);
      }
      known.set(iso, day);
      return day;
    };
  }
  function warningsOf(node, ctx) {
    if (!node || node.kind !== "issue" || node.removed || node.data.closed === true) return [];
    const rules = ctx.rules ?? {};
    return WARNING_RULES.filter((rule) => rules[rule] === true && CHECKS[rule](node, ctx));
  }
  function warningSummary(tree, ctx) {
    const { nodes, rootKey } = tree;
    const byNode = /* @__PURE__ */ new Map();
    const totals = Object.fromEntries(WARNING_RULES.map((rule) => [rule, 0]));
    let count = 0;
    const stack = nodes.has(rootKey) ? [rootKey] : [];
    while (stack.length) {
      const node = nodes.get(stack.pop());
      if (!node) continue;
      const found = warningsOf(node, ctx);
      if (found.length) {
        byNode.set(node.key, found);
        count += 1;
        for (const rule of found) totals[rule] += 1;
      }
      for (const child of node.children) stack.push(child);
    }
    return { byNode, totals, count };
  }
  function warningsBelow(view, byNode) {
    const below = /* @__PURE__ */ new Map();
    const order = view.keys();
    for (let index = order.length - 1; index >= 0; index -= 1) {
      const key = order[index];
      const carried = (below.get(key) ?? 0) + (byNode.get(key)?.length ? 1 : 0);
      const parent = view.parentOf(key);
      if (carried && parent != null) below.set(parent, (below.get(parent) ?? 0) + carried);
    }
    return below;
  }

  // frontend/src/app/controller.js
  var OK3 = { ok: true };
  var no3 = (reason) => ({ ok: false, reason });
  var CHUNK_SIZE = 50;
  var LAYOUT_CHUNK = 2e3;
  var later = (ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
  var changeKey = (change) => change.op === "create" ? change.key : `i${change.id}`;
  function createController({
    payload: initialPayload,
    collapsed: initiallyCollapsed = [],
    showClosed: initialShowClosed = false,
    onChange = () => {
    },
    onRename = () => {
    },
    onLost = () => {
    },
    onSend = () => true,
    io = null,
    pause = later,
    clock,
    chunkSize = CHUNK_SIZE,
    layoutChunk = LAYOUT_CHUNK
  }) {
    const extra = { users: {}, versions: {} };
    const withExtras = (data) => Object.keys(extra.users).length || Object.keys(extra.versions).length ? { ...data, users: { ...extra.users, ...data.users }, versions: { ...extra.versions, ...data.versions } } : data;
    let payload = initialPayload;
    let busy = false;
    let doubt = null;
    let seen = null;
    let judged = /* @__PURE__ */ new Set();
    let detailsInQuestion = null;
    let looking = null;
    let lookError = null;
    const NOTHING_SEEN = { shown: null, noted: false, unsure: false, answer: null };
    const UNSURE = ["vanished", "unknown", "lapsed"];
    const HARMLESS = ["hidden", "outside"];
    let lastLook = NOTHING_SEEN;
    let toldOnRestore = null;
    let progress = null;
    let lock = null;
    const history = createHistory(emptyOverlay());
    let draft = null;
    let creating = null;
    let beforeCreate = null;
    let selection = null;
    const chosen = /* @__PURE__ */ new Set();
    let showClosed = initialShowClosed;
    let tree = null;
    let grouped = false;
    const overlay = () => draft ?? history.current;
    const treeOf2 = (state) => buildTree({ ...payload, issues: effectiveIssues(payload, state) });
    const rebuild = () => {
      tree = treeOf2(overlay());
    };
    rebuild();
    const collapsed = new Set(initiallyCollapsed.filter((key) => tree.nodes.has(key)));
    const inOrder = () => chosen.size <= 1 ? [...chosen] : [tree.rootKey, ...descendants(tree, tree.rootKey)].filter((key) => chosen.has(key));
    function choose(key) {
      selection = key;
      chosen.clear();
      if (key != null) chosen.add(key);
    }
    function changed(reason) {
      rebuild();
      for (const key of [...chosen]) if (!tree.nodes.has(key)) chosen.delete(key);
      if (selection && !chosen.has(selection)) selection = inOrder().at(-1) ?? null;
      onChange(reason);
    }
    const details = createDetails({
      load: (request) => io?.details ? io.details(request) : Promise.reject(new ApiError("server", "kein Zugang zum Server"))
    });
    details.onChange((lookups) => {
      for (const [id, user] of Object.entries(lookups.users ?? {})) extra.users[id] = { ...user, extra: true };
      for (const [id, version] of Object.entries(lookups.versions ?? {})) extra.versions[id] = { ...version, extra: true };
      payload = withExtras(payload);
      changed("details");
    });
    let dayFn = null;
    let dayZone = null;
    const dayOf = (iso) => {
      if (!dayFn || dayZone !== (payload.zone ?? null)) {
        dayZone = payload.zone ?? null;
        dayFn = zoneDay(dayZone);
      }
      return dayFn(iso);
    };
    let issueIndex = null;
    let indexedFrom = null;
    const loadedIssue = (key) => {
      if (indexedFrom !== payload) {
        indexedFrom = payload;
        issueIndex = new Map(payload.issues.map((issue) => [`i${issue.id}`, issue]));
      }
      return issueIndex.get(key) ?? null;
    };
    function detailOf(key) {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== "issue") return null;
      if (node.id == null) return details.peekFresh(node.data.project_id, node.data.tracker_id);
      return details.peek(node.id, loadedIssue(key)?.updated_on ?? null);
    }
    function currentValue(key, field) {
      const node = tree.nodes.get(key);
      if (!isDetailField(field)) return node.data[field] ?? null;
      const edited = node.id == null ? overlay().created[key] : overlay().edits[key];
      return edited && field in edited ? edited[field] : detailValue(detailOf(key), field);
    }
    function detailGone(key) {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== "issue") return false;
      return node.id == null ? details.unavailableFresh(node.data.project_id, node.data.tracker_id) : details.unavailable(node.id, loadedIssue(key)?.updated_on ?? null);
    }
    const listOf = (keys) => Array.isArray(keys) ? keys : [keys];
    function fieldCheck(keys, field, given) {
      const value = cleanValue(field, given);
      const list = listOf(keys);
      if (!list.length) return no3("rules.nothing_selected");
      const found = [];
      for (const key of list) {
        const node = tree.nodes.get(key);
        if (!node || node.kind !== "issue") return no3("rules.is_project");
        if (node.removed) return no3("rules.removed");
        const detail = detailOf(key);
        if (!detail && detailGone(key)) return no3("rules.details_gone");
        const state = fieldState(detail, field);
        if (!state.ok) return state;
        found.push(detail);
      }
      if (value === void 0) return OK3;
      if (sameValue2(value, null)) return found.some((detail) => isRequired(detail, field)) ? no3("rules.field_required") : OK3;
      const allowed2 = commonChoices(found, field);
      if (allowed2 && !listOf(value).every((item) => allowed2.includes(item))) {
        return no3(list.length === 1 ? "rules.value_not_allowed_one" : "rules.value_not_allowed");
      }
      return OK3;
    }
    function topmost(keys) {
      const wanted = new Set(listOf(keys).filter((key) => tree.nodes.get(key)?.kind === "issue"));
      const covered = (key) => {
        for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up)?.parent) if (wanted.has(up)) return true;
        return false;
      };
      return [tree.rootKey, ...descendants(tree, tree.rootKey)].filter((key) => wanted.has(key) && !covered(key));
    }
    function restoreCheck(keys) {
      const top = topmost(keys);
      if (!top.length) return no3("rules.nothing_selected");
      return top.every((key) => history.current.deleted.includes(key)) ? OK3 : no3("rules.not_deleted");
    }
    function removeCheck(keys) {
      const top = topmost(keys);
      if (!top.length) return no3("rules.nothing_selected");
      for (const key of top) {
        const verdict = canDelete(tree, payload, key);
        if (!verdict.ok) return verdict;
      }
      return OK3;
    }
    function moveCheck(keys, targetKey) {
      const top = topmost(keys);
      if (!top.length) return no3("rules.nothing_selected");
      if (top.includes(targetKey)) return no3("rules.self");
      let movable = 0;
      for (const key of top) {
        const verdict = canMove(tree, payload, key, targetKey);
        if (verdict.ok) movable += 1;
        else if (verdict.reason !== "rules.same_parent") return verdict;
      }
      return movable ? OK3 : no3("rules.same_parent");
    }
    function layoutPending(state, at) {
      const exists = (key) => at.nodes.has(key);
      const nodes = /* @__PURE__ */ new Set([...layoutChangedKeys(payload, state, at), ...decorChangedKeys(payload, state, exists)]);
      return { nodes: nodes.size, frames: frameChangedKeys(payload, state, exists).length };
    }
    const layoutCount = (state = history.current, at = tree) => {
      if (!canSaveLayout(payload)) return 0;
      const pending2 = layoutPending(state, at);
      return pending2.nodes + pending2.frames;
    };
    let loadedTree = null;
    let loadedFrom = null;
    const baseParentOf = (key) => {
      if (loadedFrom !== payload) {
        loadedFrom = payload;
        loadedTree = buildTree(payload);
      }
      return loadedTree.nodes.get(key)?.parent ?? null;
    };
    function layoutToSend(state = history.current, at = tree) {
      const exists = (key) => at.nodes.has(key);
      const nodes = { ...layoutChanges(payload, state, at, baseParentOf) };
      for (const [key, decor] of Object.entries(decorChanges(payload, state, exists))) {
        nodes[key] = nodes[key] === null ? { parent: payload.layout.nodes[key].parent, pos: null, side: null, rank: null, ...decor } : { ...nodes[key], ...decor };
      }
      return { nodes, frames: frameChanges(payload, state, exists) };
    }
    const readyCount = () => {
      const { nodes, frames } = layoutToSend();
      return Object.keys(nodes).length + Object.keys(frames).length;
    };
    const nothingPending = () => isEmpty(history.current) && layoutCount() === 0;
    const layoutDenied = () => {
      if (canSaveLayout(payload)) return false;
      const pending2 = layoutPending(history.current, treeOf2(history.current));
      return pending2.nodes + pending2.frames > 0;
    };
    const deniedOutcome = (summary) => ({ ...summary, status: "saved", layout: "rejected", layoutError: null, layoutDenied: true });
    const outcomeOpen = () => Boolean(doubt) || Boolean(detailsInQuestion);
    const outcome = createOutcome({ io: io ?? {}, pause, clock, onWait: () => onChange("busy") });
    function commit(next) {
      if (busy || lock || next === history.current) return false;
      history.push(next);
      changed("edit");
      return true;
    }
    function decorateCheck(keys) {
      const list = [keys].flat();
      if (!list.length) return no3("rules.nothing_selected");
      return list.every((key) => tree.nodes.has(key) && !tree.nodes.get(key).removed) ? OK3 : no3("rules.removed");
    }
    const can = {
      child: (key) => canCreateUnder(tree, payload, key),
      sibling: (key) => {
        const node = tree.nodes.get(key);
        if (!node || node.kind !== "issue") return no3("rules.is_project");
        return canCreateUnder(tree, payload, node.parent);
      },
      rename: (key) => canRename(tree, payload, key),
      remove: (key) => canDelete(tree, payload, key),
      restore: (key) => history.current.deleted.includes(key) ? OK3 : no3("rules.not_deleted"),
      drag: (key) => canDrag(tree, payload, key),
      move: (key, targetKey) => canMove(tree, payload, key, targetKey),
      detach: (key) => canDetach(tree, payload, key),
      undo: () => history.canUndo() ? OK3 : no3("rules.nothing_to_undo"),
      redo: () => history.canRedo() ? OK3 : no3("rules.nothing_to_redo"),
      discard: (change) => change.kind === "layout" ? OK3 : canDiscard(history.current, tree, payload, change),
      resolveTheirs: (key) => canResolveTheirs(history.current, tree, payload, key),
      // Bei offenem Ausgang gibt es immer etwas zu tun: nachsehen, was angekommen ist.
      save: () => nothingPending() && !outcomeOpen() ? no3("rules.nothing_to_save") : OK3,
      // Anordnen darf jede Person; ob es gespeichert wird, ist eine andere Frage.
      arrange: (key) => {
        const node = tree.nodes.get(key);
        if (!node || node.removed) return no3("rules.removed");
        return node.parent ? OK3 : no3("rules.is_root");
      },
      resetPosition: (key) => entryFor(payload, overlay(), tree, key)?.pos ? can.arrange(key) : no3("rules.not_free"),
      resetLayout: () => resetLayout(history.current, payload) === history.current ? no3("rules.nothing_arranged") : OK3,
      // Astfarbe und Symbole: an jedem Knoten der Karte, auch an der Mitte.
      decorate: decorateCheck,
      icon: (keys, icon) => {
        const verdict = decorateCheck(keys);
        if (!verdict.ok) return verdict;
        return canAddIcon(payload, history.current, [keys].flat(), icon) ? OK3 : no3("rules.icons_full");
      },
      // Rahmen anlegen (um diese Knoten) oder ändern (ohne Angabe).
      frame: (keys = null) => keys == null ? OK3 : decorateCheck(keys),
      setField: fieldCheck,
      removeMany: removeCheck,
      restoreMany: restoreCheck,
      moveMany: moveCheck
    };
    const STRUCTURAL = /* @__PURE__ */ new Set(["child", "sibling", "move", "moveMany", "detach", "arrange", "resetPosition", "resetLayout", "frame"]);
    for (const [name, check] of Object.entries(can)) {
      can[name] = (...args) => {
        if (lock) return no3(lock);
        return grouped && STRUCTURAL.has(name) ? GROUPED : check(...args);
      };
    }
    function beginCreate(parentKey) {
      if (busy || lock || grouped) return null;
      if (creating) cancelCreate();
      if (!can.child(parentKey).ok) return null;
      const used = Object.keys(doubt?.created ?? {}).map((key) => Number(key.slice(1)));
      const created = createIssue({ ...history.current, seq: Math.max(history.current.seq, ...used) }, tree, payload, parentKey, "");
      draft = created.overlay;
      creating = created.key;
      beforeCreate = selection;
      choose(created.key);
      collapsed.delete(parentKey);
      changed("create");
      return created.key;
    }
    function cancelCreate() {
      if (!creating) return;
      draft = null;
      creating = null;
      choose(beforeCreate);
      changed("create");
    }
    const tellLost = (lost) => {
      const told = Object.keys(lost).filter((name) => Array.isArray(lost[name]) && lost[name].length);
      if (!told.length) return;
      const amiss = told.filter((name) => !HARMLESS.includes(name));
      if (amiss.length) lastLook = { ...lastLook, noted: true, unsure: (lastLook.unsure || !lastLook.noted) && amiss.every((name) => UNSURE.includes(name)) };
      onLost(lost);
    };
    const doomed = (key) => Boolean(tree.nodes.get(tree.nodes.get(key)?.parent)?.removed);
    function adopt(fresh, next, results = [], lost = null) {
      const turned = turnedDown(history.current, fresh, results).filter(({ key }) => !doomed(key));
      tellLost(lost ?? {
        ...NOTHING_LOST(),
        ...goneTargets(history.current, fresh, results),
        ...turned.length ? { turned } : {},
        dropped: goneIssues(history.current, fresh, results, doomed).filter((key) => !turned.some((item) => item.key === key))
      });
      const renamed = Object.fromEntries(results.filter((result) => result.status === "created").map((result) => [result.key, `i${result.id}`]));
      if (renamed[selection]) selection = renamed[selection];
      for (const [from, to] of Object.entries(renamed)) {
        if (collapsed.delete(from)) collapsed.add(to);
        if (chosen.delete(from)) chosen.add(to);
      }
      payload = withExtras(fresh);
      history.reset(next);
      if (Object.keys(renamed).length) {
        rebuild();
        onRename(renamed);
      }
      reveal(lost?.appeared);
    }
    function reveal(appeared = []) {
      if (!appeared.length) return;
      rebuild();
      const key = appeared.map((item) => item.key).find((item) => tree.nodes.has(item));
      if (!key) return;
      for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up).parent) collapsed.delete(up);
      choose(key);
      lastLook = { ...lastLook, shown: key };
    }
    const heldBack = () => seen && seen !== payload ? holdUnseen(history.current, payload, snapshotBases(seen, history.current), (key) => !judged.has(key)) : history.current;
    function basesOf(state) {
      const bases = snapshotBases(payload, state);
      for (const [key, kept] of Object.entries(doubt?.bases ?? {})) bases[key] = { ...bases[key], ...kept };
      return bases;
    }
    const loadedValue = (key, field) => detailOf(key) ? detailValue(detailOf(key), field) : void 0;
    function onArrived(keys, field) {
      const state = history.current;
      const arrived = !doubt?.bases || !isDetailField(field) ? [] : keys.filter((key) => {
        const given = doubt.edits?.[key]?.[field];
        return given !== void 0 && loadedValue(key, field) !== void 0 && sameValue2(loadedValue(key, field), given);
      });
      if (!arrived.length) return state;
      const next = { ...state, detailBase: { ...state.detailBase } };
      for (const key of arrived) next.detailBase[key] = { ...next.detailBase[key], [field]: loadedValue(key, field) };
      return next;
    }
    async function exchange(body, token, summary, note, usable) {
      for (let again = false; ; again = true) {
        const id = newSaveId();
        doubt = { ...note(), ...savedBefore(summary), save: id, user: payload.user?.id, ...payload.now ? { now: payload.now } : {} };
        if (await onSend() === false) {
          doubt = null;
          return { error: new ApiError("taken") };
        }
        let error;
        let reply;
        try {
          reply = await io.apply({ ...body, save: id }, token);
          if (!usable(reply)) throw new ApiError("server", "unerwartete Antwort");
          doubt = null;
          return { reply };
        } catch (caught) {
          error = caught;
        }
        if (error instanceof ApiError && error.definite) {
          doubt = null;
          return { error };
        }
        let found;
        try {
          found = await outcome.find(doubt);
        } catch (reason) {
          lookError = reason;
          return { error };
        }
        reply = { ...found.answer, data: found.data };
        if (found.state === "done" && usable(reply)) {
          doubt = null;
          return { reply, fetched: true };
        }
        if (found.state !== "void") return { error, data: found.data, made: found.made };
        doubt = null;
        if (again) return { error: new ApiError("void") };
      }
    }
    function answered(answer, fresh) {
      const bases = doubt.frames && !doubt.bases ? null : basesOf(history.current);
      const result = byAnswer({ overlay: history.current, bases, doubt, answer, payload, fresh, doomed, loaded: loadedValue });
      adopt(fresh, result.overlay, result.adopted, result.lost);
      return result;
    }
    async function measured(fresh, rows) {
      const { frames } = doubt;
      if (frames) {
        const made = framesByState(doubt, fresh);
        const next = carryOnArrangement(settleSentFrames(withShown(history.current, doubt, payload, { made, loaded: loadedValue }), frames.sent, made, fresh), frames, fresh);
        adopt(fresh, doubt.bases ? reviveDraft(fresh, next, basesOf(history.current)) : rebase(next, fresh, []));
        return;
      }
      const held = await outcome.detailsInDoubt(sentOf(doubt), fresh);
      const found = byState({ overlay: history.current, doubt, payload, fresh, details: held, rows, loaded: loadedValue });
      const unseen = await outcome.unseenStates(found.carried.missing, found.sent.edits, found.now.edits);
      const result = settleByState({ measured: found, bases: basesOf(history.current), doubt, payload, fresh, unseen, doomed });
      adopt(fresh, result.overlay, result.adopted, result.lost);
    }
    async function settle2(fresh = null, made = void 0) {
      try {
        const found = fresh ? { state: "unknown", data: fresh, made } : await outcome.find(doubt);
        let result = {};
        if (found.state === "unknown") await measured(found.data, found.made);
        else {
          const answer = found.state === "done" ? found.answer : null;
          result = { answer, ...answered(answer, found.data) };
          lastLook = { ...lastLook, answer: wholeSave({}, result.counts, answer) };
        }
        doubt = null;
        lookError = null;
        return result;
      } catch (error) {
        lookError = error;
        return null;
      }
    }
    function settleDetails() {
      if (!detailsInQuestion) return Promise.resolve(true);
      looking ??= (async () => {
        const asked = detailsInQuestion;
        try {
          const found = await outcome.detailsInDoubt(asked.sent, payload);
          const carried = (state) => carryOnEdits(state, asked.sent, asked.was, payload, found);
          const settled = (state) => rebase(carried(state).overlay, payload, []);
          const mark = (state) => JSON.stringify([state.edits, state.detailBase]);
          const unknown2 = carried(history.current).unknown;
          if (unknown2.length) tellLost({ ...toldOnRestore ?? NOTHING_LOST(), unknown: unknown2 });
          const next = settled(history.current);
          if (mark(next) !== mark(history.current)) {
            history.reset(next);
            if (draft) draft = settled(draft);
          }
          detailsInQuestion = null;
          lookError = null;
          return true;
        } catch (error) {
          lookError = error;
          return false;
        } finally {
          looking = null;
          changed("edit");
        }
      })();
      return looking;
    }
    const doomedIn = (saved) => (key) => Boolean(saved.doomed?.[key]) && !saved.deleted.includes(key);
    function takeBack(next, lost, question = null, answer = null) {
      lock = null;
      lookError = null;
      doubt = null;
      detailsInQuestion = question;
      lastLook = { ...NOTHING_SEEN, answer };
      const arranged = layoutCount(next, treeOf2(next)) > 0;
      reveal(lost.appeared);
      const restored = (!isEmpty(next) || arranged) && commit(next);
      tellLost(lost);
      toldOnRestore = lost;
      if (restored) return true;
      onChange("view");
      return false;
    }
    async function saveLayout(summary, token) {
      const sent = /* @__PURE__ */ new Set();
      let result = summary;
      for (; ; ) {
        const { nodes, frames } = layoutToSend(history.current, treeOf2(history.current));
        const fresh = Object.keys(nodes).filter((key) => !sent.has(key));
        const last = fresh.length <= layoutChunk;
        const keys = last ? fresh : fresh.slice(0, layoutChunk);
        for (const key of keys) sent.add(key);
        if (!keys.length && !(last && Object.keys(frames).length)) return result;
        const part = Object.fromEntries(keys.map((key) => [key, nodes[key]]));
        result = await saveLayoutPart(result, token, part, last ? frames : {});
        if (result.layout !== "saved" || last) return result;
      }
    }
    async function saveLayoutPart(summary, token, nodes, frames) {
      const withFrames = Object.keys(frames).length > 0;
      const { reply, fetched, error, data } = await exchange(
        { changes: [], layout: withFrames ? { nodes, frames } : { nodes } },
        token,
        summary,
        () => arrangementInDoubt(payload, nodes, frames),
        (given) => ["saved", "rejected"].includes(given?.layout?.status) && Array.isArray(given.data?.issues)
      );
      if (error) {
        if (data && await settle2(data)) {
          if (layoutDenied()) return deniedOutcome(summary);
          const left = layoutToSend(history.current, treeOf2(history.current));
          const arrived = Object.keys(nodes).every((key) => !(key in left.nodes)) && Object.keys(frames).every((key) => !(key in left.frames));
          if (arrived) return { ...summary, status: "saved", ...layoutSummary({ status: "saved" }, summary) };
        }
        return { ...summary, status: "failed", layout: "failed", error };
      }
      if (reply.layout.status === "rejected") {
        adopt(reply.data, rebase(history.current, reply.data, []));
        return { ...summary, status: "saved", ...layoutSummary(reply.layout) };
      }
      const rejected = Object.keys(reply.layout.rejected ?? {});
      let next = dropDecorKeys(dropLayoutKeys(history.current, rejected), rejected);
      next = adoptFrames(dropFrameKeys(next, Object.keys(reply.layout.frames?.rejected ?? {})), reply.layout.frames?.created);
      if (fetched) next = dropArranged(next, nodes, frames, reply.layout);
      adopt(reply.data, rebase(next, reply.data, []));
      return { ...summary, status: "saved", ...layoutSummary(reply.layout, summary) };
    }
    async function tokenFor() {
      try {
        return await io.token();
      } catch (error) {
        throw error instanceof ApiError && error.definite ? error : new ApiError("offline", error?.message);
      }
    }
    async function save() {
      const summary = { status: "nothing", saved: 0, failed: 0, gone: 0 };
      if (busy) return { ...summary, status: "busy" };
      if (!io) return { ...summary, status: "failed", error: new ApiError("server", "kein Zugang zum Server") };
      if (creating) cancelCreate();
      busy = true;
      progress = null;
      lastLook = NOTHING_SEEN;
      toldOnRestore = null;
      judged = /* @__PURE__ */ new Set();
      onChange("busy");
      const holdBack = () => {
        const next = heldBack();
        if (next !== history.current) history.reset(next);
        seen = null;
      };
      const count = (counts) => {
        for (const [name, value] of Object.entries(counts)) summary[name] += value;
      };
      try {
        const looked = outcomeOpen();
        const arrangedLooked = Boolean(doubt?.frames);
        const lookFailed = () => ({ ...summary, status: "failed", error: lookError ?? new ApiError("network") });
        const attempted = /* @__PURE__ */ new Set();
        const failedNew = /* @__PURE__ */ new Set();
        if (detailsInQuestion && !await settleDetails()) return lookFailed();
        if (doubt) {
          if (doubt.frames && !doubt.bases) seen = payload;
          const settled = await settle2();
          if (!settled) return lookFailed();
          if (settled.answer) {
            count(settled.counts);
            Object.assign(summary, layoutSummary(settled.answer.layout));
            if (settled.answer.layout || summary.saved + summary.failed + summary.gone) summary.status = "saved";
            for (const key of settled.refused) {
              attempted.add(key);
              if (key[0] === "n") failedNew.add(key);
            }
          }
        }
        seen ??= payload;
        const denied = arrangedLooked && layoutDenied();
        if (looked && nothingPending()) return denied ? deniedOutcome(summary) : { ...summary, status: summary.status === "saved" ? "saved" : "settled" };
        const todo = () => toRequest(payload, history.current, treeOf2(history.current), seen).changes.filter((change) => !attempted.has(changeKey(change)));
        const holdOrphans = () => {
          for (; ; ) {
            const orphans = todo().filter((change) => typeof change.attrs?.parent_id === "string" && failedNew.has(change.attrs.parent_id));
            if (!orphans.length) return;
            for (const change of orphans) {
              attempted.add(changeKey(change));
              if (change.op === "create") failedNew.add(change.key);
            }
            summary.failed += orphans.length;
            const results = orphans.map((change) => ({ key: changeKey(change), status: "skipped", reason: "parent_failed" }));
            history.reset(rebase(history.current, payload, results, orphans));
          }
        };
        holdOrphans();
        let changes = todo();
        const total = changes.length;
        const asked = new Set(changes.map(changeKey));
        const withLayout = layoutCount() > 0;
        let token;
        if ((changes.length || withLayout) && io.token) {
          try {
            token = await tokenFor();
          } catch (error) {
            return { ...summary, status: "failed", error };
          }
        }
        while (changes.length) {
          const part = changes.slice(0, chunkSize);
          progress = { done: attempted.size, total: Math.max(total, attempted.size + changes.length) };
          onChange("busy");
          const { reply, fetched, error, data, made } = await exchange(
            { changes: part },
            token,
            summary,
            // Offen ist nur, was mit dieser Portion hinausging: Frühere sind beantwortet, spätere gingen nie hinaus.
            () => ticketsInDoubt(payload, heldBack(), part),
            (given) => Array.isArray(given?.results) && given.results.length === part.length && Array.isArray(given.data?.issues)
          );
          if (error) {
            if (data) {
              holdBack();
              await settle2(data, made);
            }
            return { ...summary, status: "failed", error };
          }
          for (const change of part) attempted.add(changeKey(change));
          reply.results.forEach(({ key, status }, position) => {
            if (part[position].op !== "delete" && status !== "rejected" && status !== "skipped") judged.add(key);
          });
          reply.results.forEach((result, position) => {
            if (part[position].op === "create" && result.status !== "created") failedNew.add(part[position].key);
          });
          count(countResults(reply.results));
          const current = fetched ? dropSaved(history.current, reply.results) : history.current;
          adopt(reply.data, rebase(current, reply.data, reply.results, part), reply.results);
          summary.status = "saved";
          holdOrphans();
          changes = todo();
        }
        const left = pendingChanges(payload, history.current, treeOf2(history.current)).filter(({ kind, key, held }) => !attempted.has(key) && (asked.has(key) || kind === "delete" && held?.status !== "conflict"));
        summary.failed += left.length;
        if (left.length) summary.status = "saved";
        const sentAll = withLayout ? await saveLayout(summary, token) : summary;
        const ended = denied && !withLayout && sentAll.status !== "failed" ? deniedOutcome(sentAll) : sentAll;
        return looked && ended.status === "nothing" ? { ...ended, status: "looked" } : ended;
      } finally {
        holdBack();
        busy = false;
        progress = null;
        changed("edit");
      }
    }
    const derived = { tree: null, payload: null, sums: null, warnings: null, colors: null, colorsFor: null };
    function derivedNow() {
      if (derived.tree !== tree || derived.payload !== payload) {
        Object.assign(derived, { tree, payload, sums: null, warnings: null, colors: null, colorsFor: null });
      }
      return derived;
    }
    return {
      get payload() {
        return payload;
      },
      // Summen des Asts unter einem Knoten (model/rollup.js) oder null.
      rollupOf(key) {
        const now = derivedNow();
        now.sums ??= rollups(tree, { today: payload.today ?? null });
        return now.sums.get(key) ?? null;
      },
      // Warnhinweise der Karte (model/warnings.js): { byNode, totals, count }.
      warnings() {
        const now = derivedNow();
        now.warnings ??= warningSummary(tree, {
          tree,
          rules: payload.warnings?.rules ?? {},
          staleDays: payload.warnings?.stale_days ?? 30,
          today: payload.today ?? null,
          dayOf
        });
        return now.warnings;
      },
      // Der Tag eines Zeitpunkts in der Zeitzone der Person (für „lange unverändert“).
      dayOf,
      get busy() {
        return busy;
      },
      get progress() {
        return progress;
      },
      get unsettled() {
        return Boolean(doubt) && !doubt.frames;
      },
      // Ist der Ausgang eines Speicherns offen – für Tickets, für die Anordnung oder für Detail-Felder eines zurückgeholten Entwurfs?
      get outcomeOpen() {
        return outcomeOpen();
      },
      // Sieht nach, was von den Detail-Feldern eines zurückgeholten Entwurfs mit offenem Ausgang angekommen ist
      // (siehe restoreDraft). → Promise<true>, wenn dazu nichts mehr offen ist; false, wenn die Auskunft nicht zu erreichen war.
      lookUp: () => settleDetails(),
      // Woran das letzte Nachsehen gescheitert ist (lookUp, restoreDraftSettled, zu Beginn eines Speicherns oder gleich
      // nach einer verlorenen Antwort): der Fehler, sonst null. kind 'busy': Redmine arbeitet noch am letzten Speichern.
      get lookError() {
        return lookError;
      },
      // Fragt die Karte gerade nach, was aus dem letzten Speichern wurde? 'asking', 'busy' (Redmine arbeitet noch daran) oder null.
      get waiting() {
        return outcome.waiting;
      },
      // Hört auf zu warten: Das Speichern oder Wiederherstellen endet, der Ausgang bleibt offen.
      stopWaiting: () => outcome.stop(),
      // Die Person verlässt die Seite (true) – es wird nicht mehr nachgefragt – oder kommt zu ihr zurück (false).
      setAway: (value) => outcome.away(value),
      // Was das letzte Speichern oder Zurückholen eines Entwurfs zu sagen hatte: { shown: Schlüssel | null, noted, unsure, answer } (siehe oben).
      get lastLook() {
        return lastLook;
      },
      save,
      // Einen Eintrag der Änderungsliste (aus pending()) verwerfen.
      discard(change) {
        if (!can.discard(change).ok) return false;
        if (change.kind === "layout") return commit(discardFrames(discardDecor(discardLayout(history.current))));
        return commit(discardChange(history.current, tree, payload, change));
      },
      // Konflikt entscheiden: meinen Wert beim nächsten Speichern durchsetzen …
      resolveMine(key) {
        return commit(resolveMine(history.current, key, payload));
      },
      // … oder den Stand aus Redmine behalten.
      resolveTheirs(key) {
        return commit(resolveTheirs(history.current, tree, payload, key));
      },
      // Der Stand für den Entwurf im Browser.
      draft() {
        const state = doubt ? withShown(heldBack(), doubt, payload, { loaded: loadedValue }) : heldBack();
        const current = canSaveLayout(payload) ? state : { ...state, layout: {}, decor: {}, frames: {} };
        const stored = { overlay: current, bases: basesOf(state) };
        if (doubt) {
          const { bases, ...inDoubt } = withoutUnseen(doubt, heldBack(), loadedValue);
          return { ...stored, inDoubt };
        }
        if (!detailsInQuestion) return stored;
        const known = payload.issues.map((issue) => issue.id);
        return { ...stored, inDoubt: { created: {}, known, edits: detailsInQuestion.sent.edits, was: detailsInQuestion.was, deleted: [] } };
      },
      // Holt einen Entwurf zurück. false, wenn davon nichts mehr gilt.
      // inDoubt: Der Entwurf stammt aus einem Speichern mit offenem Ausgang, und die Antwort ließ sich nicht abholen (sonst
      // siehe restoreDraftSettled). Dann wird am geladenen Stand gemessen, was angekommen ist; die Weiterarbeit daran wird
      // zur Änderung am Ticket.
      // Detail-Felder bleiben dabei zunächst, wie sie sind: Was Redmine in ihnen führt, weiß erst die Auskunft.
      // Gingen welche hinaus, bleibt der Ausgang für sie offen, bis lookUp() oder das nächste Speichern nachsieht.
      // unseen: was die Auskunft zu Tickets des Entwurfs führt, die der geladene Stand nicht lädt (unseenStates). Nur was
      // sie belegt, heißt „gespeichert“; ohne sie – das Zurückholen selbst wartet auf nichts und fragt nicht – bleibt
      // offen, was aus den Änderungen an einem solchen Ticket wurde (lapsed). made: siehe byState (rows).
      restoreDraft({ overlay: saved, bases, inDoubt = null }, { unseen = {}, made: rows } = {}) {
        const under = doomedIn(saved);
        if (!inDoubt) {
          const lost = { ...NOTHING_LOST(), ...goneTargets(saved, payload), dropped: goneIssues(saved, payload, [], under) };
          return takeBack(reviveDraft(payload, saved, bases), lost);
        }
        const { frames } = inDoubt;
        let state = saved;
        if (frames) {
          const made = framesByState(inDoubt, payload);
          state = carryOnArrangement(settleSentFrames(saved, frames.sent, made, payload), frames, payload);
        }
        const found = byState({ overlay: state, doubt: inDoubt, payload, fresh: payload, rows });
        const result = settleByState({ measured: found, bases, doubt: inDoubt, payload, fresh: payload, unseen, doomed: under });
        const edits = io?.details ? detailEdits(found.sent, inDoubt.was ?? {}, payload) : {};
        return takeBack(result.overlay, result.lost, Object.keys(edits).length ? { sent: { edits }, was: inDoubt.was } : null);
      },
      // Wie restoreDraft, für einen Entwurf mit offenem Ausgang aber erst nach dem Nachfragen: Sagt der Server, was aus der
      // Anfrage wurde, gilt das. Sonst wird an einem frischen Stand gemessen – die geladene Seite kann einen zeigen, an dem
      // Redmine noch gearbeitet hat: An ihm gälte Angekommenes als nicht angekommen und ginge noch einmal hinaus. Fehlt dem
      // frischen Stand ein Ticket, das der Entwurf ändert, fragt die Karte vorher die Auskunft, ob Redmine es so führt.
      // → wie restoreDraft; null, wenn Redmine noch arbeitet oder sich nicht nachsehen oder nicht fragen ließ (lookError
      //   nennt den Grund): Dann ist nichts geschehen, und über den Entwurf ist weiter nicht entschieden.
      async restoreDraftSettled(stored) {
        const { overlay: saved, bases, inDoubt } = stored;
        if (!inDoubt || !io?.load) return this.restoreDraft(stored);
        lookError = null;
        let found;
        let unseen = {};
        try {
          found = await outcome.find(inDoubt);
          if (found.state === "unknown") {
            const first = byState({ overlay: saved, doubt: inDoubt, payload: found.data, fresh: found.data, rows: found.made });
            unseen = await outcome.unseenStates(first.carried.missing, first.sent.edits, first.now.edits);
          }
        } catch (error) {
          lookError = error;
          return null;
        }
        const fresh = found.data;
        adopt(fresh, rebase(history.current, fresh, []));
        changed("view");
        if (found.state === "unknown") return this.restoreDraft(stored, { unseen, made: found.made });
        const answer = found.state === "done" ? found.answer : null;
        const result = byAnswer({ overlay: saved, bases, doubt: inDoubt, answer, payload: fresh, fresh, doomed: doomedIn(saved) });
        return takeBack(result.overlay, result.lost, null, wholeSave(inDoubt, result.counts, answer));
      },
      // Holt einen Entwurf mit offenem Ausgang zurück, OHNE dass geklärt ist, was angekommen ist – der Ausweg, wenn Redmine
      // nicht aufhört zu arbeiten oder sich nicht nachsehen lässt. Es geht weiter, nur das Speichern wartet: Es fragt zuerst
      // nach. Bis dahin kann in der Karte doppelt stehen, was angekommen ist. → true, wenn es etwas zurückzuholen gab
      restoreDraftOpen({ overlay: saved, bases, inDoubt }) {
        const next = carryOnOpen(saved, payload);
        lock = null;
        lastLook = NOTHING_SEEN;
        detailsInQuestion = null;
        doubt = { ...inDoubt, bases };
        if ((!isEmpty(next) || layoutCount(next, treeOf2(next)) > 0) && commit(next)) return true;
        history.reset(next);
        changed("edit");
        return false;
      },
      // Sperrt alle Änderungen mit einem Grund, bis release() sie wieder freigibt.
      hold(reason) {
        if (creating) cancelCreate();
        lock = reason;
        onChange("view");
      },
      release() {
        lock = null;
        onChange("view");
      },
      get locked() {
        return lock;
      },
      get overlay() {
        return overlay();
      },
      get tree() {
        return tree;
      },
      // Gruppen-Sicht: Die Karte zeigt die Tickets nach einem Feld geordnet statt nach der Hierarchie.
      get grouped() {
        return grouped;
      },
      setGrouped(value) {
        grouped = Boolean(value);
      },
      get selection() {
        return selection;
      },
      get selected() {
        return inOrder();
      },
      isSelected: (key) => chosen.has(key),
      get creating() {
        return creating;
      },
      get collapsed() {
        return collapsed;
      },
      get showClosed() {
        return showClosed;
      },
      // Ein offener Ausgang zählt als ungespeichert: Was hinausging, steht vielleicht in Redmine, auch wenn es zurückgenommen ist.
      get dirty() {
        return !nothingPending() || outcomeOpen();
      },
      get canSaveLayout() {
        return canSaveLayout(payload);
      },
      // Der Eintrag der Anordnung, der für den Knoten gerade gilt, oder null.
      layoutEntry: (key) => entryFor(payload, overlay(), tree, key),
      get canEdit() {
        return canEditAnything(payload);
      },
      get canCreate() {
        return canCreateAnything(payload);
      },
      can,
      childrenOf: (key) => sortByRank(
        visibleChildren(tree, key, { showClosed }),
        (child) => entryFor(payload, overlay(), tree, child)?.rank
      ),
      // Ticket-Änderungen und, als ein Eintrag, die ungespeicherte Anordnung:
      // count Knoten sind geändert, ready davon lassen sich jetzt senden.
      pending: () => {
        const count = layoutCount();
        const layout = count ? [{ kind: "layout", count, ready: readyCount(), frames: layoutPending(history.current, tree).frames }] : [];
        return [...pendingChanges(payload, history.current, tree), ...layout];
      },
      // Wählt einen Knoten. add: zur Auswahl hinzunehmen, toggle: hinzunehmen
      // oder herausnehmen. Mehr als einen gibt es nur bei Tickets.
      select(key, { add = false, toggle = false } = {}) {
        if (key != null && !tree.nodes.has(key)) return;
        if (!add && !toggle) {
          if (key === selection && chosen.size <= 1) return;
          choose(key);
          onChange("select");
          return;
        }
        if (key == null || tree.nodes.get(key).kind !== "issue") return;
        for (const item of [...chosen]) if (tree.nodes.get(item)?.kind !== "issue") chosen.delete(item);
        if (toggle && chosen.has(key)) {
          chosen.delete(key);
          if (selection === key || !chosen.has(selection)) selection = inOrder().at(-1) ?? null;
        } else {
          chosen.add(key);
          selection = key;
        }
        onChange("select");
      },
      // Wählt genau diese Tickets; Projektknoten und Unbekanntes fallen weg.
      // primary führt die Auswahl, wenn er dabei ist – sonst das erste Ticket.
      selectMany(keys, primary = null) {
        chosen.clear();
        for (const key of keys) if (tree.nodes.get(key)?.kind === "issue") chosen.add(key);
        selection = chosen.has(primary) ? primary : inOrder()[0] ?? null;
        onChange("select");
      },
      // Die Auskunft zu einem Ticket, wenn sie geladen ist; sonst null.
      detailOf,
      // Wie es um die Auskunft zu diesem Knoten steht: 'ready' (geladen),
      // 'missing' (noch nicht geladen), 'gone' (der Server liefert zu diesem
      // Ticket nichts: gelöscht oder nicht sichtbar), 'none' (kein Ticket).
      detailState(key) {
        const node = tree.nodes.get(key);
        if (!node || node.kind !== "issue") return "none";
        if (detailOf(key)) return "ready";
        return detailGone(key) ? "gone" : "missing";
      },
      // true, wenn zu diesem Ticket auch der Verlauf geladen ist.
      hasHistory(key) {
        const node = tree.nodes.get(key);
        return Boolean(node?.id != null && details.hasHistory(node.id, loadedIssue(key)?.updated_on ?? null));
      },
      // Lädt die Auskunft für diese Knoten in einer Anfrage, soweit sie fehlt.
      async ensureDetails(keys, { history: withHistory = false } = {}) {
        const issues = [];
        const fresh = [];
        for (const key of listOf(keys)) {
          const node = tree.nodes.get(key);
          if (!node || node.kind !== "issue") continue;
          if (node.id == null) fresh.push([node.data.project_id, node.data.tracker_id]);
          else issues.push({ id: node.id, stamp: loadedIssue(key)?.updated_on ?? null });
        }
        await details.ensure({ issues, fresh, history: withHistory });
      },
      // Der Wert eines Feldes mit allen ungespeicherten Änderungen.
      valueOf: (key, field) => tree.nodes.get(key)?.kind === "issue" ? currentValue(key, field) : null,
      // Die für alle diese Tickets erlaubten Werte eines Auswahlfeldes:
      // { ok, values, current, required } – current ist der gemeinsame Wert oder
      // undefined, wenn die Tickets verschiedene haben.
      choicesFor(keys, field) {
        const list = listOf(keys);
        const verdict = can.setField(list, field);
        if (!verdict.ok) return verdict;
        const found = list.map(detailOf);
        const values = commonChoices(found, field);
        if (!values) return no3("rules.not_a_choice");
        const currents = list.map((key) => currentValue(key, field));
        const current = currents.every((value) => sameValue2(value, currents[0])) ? currents[0] ?? null : void 0;
        return { ok: true, values, current, required: found.some((detail) => isRequired(detail, field)) };
      },
      // Setzt ein Feld für alle diese Tickets in einem Schritt. Liefert die Zahl
      // der geänderten Tickets; 0, wenn es für eines nicht geht oder nichts zu ändern ist.
      setField(keys, field, given) {
        const list = listOf(keys);
        const value = cleanValue(field, given);
        if (!can.setField(list, field, value ?? null).ok) return 0;
        const changing = list.filter((key) => !sameValue2(currentValue(key, field), value));
        if (!changing.length) return 0;
        const bases = isDetailField(field) ? Object.fromEntries(changing.map((key) => [key, detailValue(detailOf(key), field)])) : {};
        return commit(setFields(onArrived(changing, field), payload, changing, field, value ?? null, { bases })) ? changing.length : 0;
      },
      // Merkt alle diese Tickets zum Löschen vor (die obersten; was darunter
      // hängt, ist mitgemeint). Liefert ihre Zahl.
      removeMany(keys) {
        if (!can.removeMany(keys).ok) return 0;
        const top = topmost(keys);
        let next = history.current;
        for (const key of top) next = deleteNode(next, tree, key, payload);
        return commit(next) ? top.length : 0;
      },
      // Die obersten dieser Tickets (was unter einem anderen von ihnen hängt,
      // ist mitgemeint), in der Reihenfolge der Karte.
      topmost,
      // Nimmt das Vormerken zum Löschen für alle diese Tickets zurück. Liefert ihre Zahl.
      restoreMany(keys) {
        if (!can.restoreMany(keys).ok) return 0;
        const top = topmost(keys);
        return commit(restoreNode(history.current, top, payload)) ? top.length : 0;
      },
      // Reiht alle diese Tickets (die obersten) unter parentKey vor beforeKey
      // ein (null: ans Ende), in der Reihenfolge der Karte. Was noch woanders
      // hängt, wird im selben Schritt umgehängt. Ist das Ziel für eines nicht
      // erlaubt, geschieht nichts. Liefert ihre Zahl.
      insertMany(keys, parentKey, beforeKey = null, { side = null, sides = null } = {}) {
        const top = topmost(keys).filter((key) => key !== beforeKey);
        if (!top.length || top.includes(parentKey)) return 0;
        for (const key of top) {
          if (!can.arrange(key).ok) return 0;
          if (tree.nodes.get(key).parent !== parentKey && !canMove(tree, payload, key, parentKey).ok) return 0;
        }
        let next = history.current;
        let current = tree;
        for (const key of top) {
          if (current.nodes.get(key).parent !== parentKey) {
            next = moveNode(next, current, payload, key, parentKey);
            current = treeOf2(next);
          }
          next = insertNode(next, payload, current, key, beforeKey, { side, sides });
        }
        if (next === history.current) return 0;
        collapsed.delete(parentKey);
        chosen.clear();
        for (const key of listOf(keys)) if (tree.nodes.get(key)?.kind === "issue") chosen.add(key);
        if (!chosen.has(selection)) selection = inOrder()[0] ?? null;
        return commit(next) ? top.length : 0;
      },
      // Hängt alle diese Tickets unter targetKey (die obersten; Unteraufgaben
      // folgen). Liefert die Zahl der umgehängten.
      moveMany(keys, targetKey) {
        if (!can.moveMany(keys, targetKey).ok) return 0;
        let next = history.current;
        let current = tree;
        let count = 0;
        for (const key of topmost(keys)) {
          if (!canMove(current, payload, key, targetKey).ok) continue;
          next = moveNode(next, current, payload, key, targetKey);
          current = treeOf2(next);
          count += 1;
        }
        collapsed.delete(targetKey);
        chosen.clear();
        for (const key of listOf(keys)) if (tree.nodes.get(key)?.kind === "issue") chosen.add(key);
        if (!chosen.has(selection)) selection = inOrder()[0] ?? null;
        return commit(next) ? count : 0;
      },
      // Wechseln Tickets beim gemeinsamen Umhängen das Projekt? Dann
      // { to, issues: [alle wechselnden Schlüssel], existing }, sonst null.
      projectSwitchMany(keys, targetKey) {
        const issues = [];
        let to = null;
        for (const key of topmost(keys)) {
          const info = movesProject(tree, key, targetKey);
          if (!info) continue;
          to = info.to;
          issues.push(...info.issues);
        }
        return issues.length ? { to, issues, existing: issues.filter((item) => item[0] === "i").length } : null;
      },
      // Schickt einen Kommentar sofort ab, unabhängig von „Speichern“. Danach
      // kennt die Karte den neuen Stand des Tickets; die ungespeicherten
      // Änderungen und ihr Verlauf bleiben. Liefert den Eintrag des Verlaufs
      // oder scheitert mit einem ApiError.
      async comment(key, text) {
        const node = tree.nodes.get(key);
        const notes = String(text ?? "");
        if (!node || node.kind !== "issue" || node.id == null) throw new ApiError("invalid", "kein gespeichertes Ticket");
        if (!notes.trim()) throw new ApiError("invalid", "");
        if (!io?.comment) throw new ApiError("server", "kein Zugang zum Server");
        const token = io.token ? await tokenFor() : void 0;
        const reply = await io.comment({ id: node.id, notes }, token);
        const stamp = reply?.issue?.updated_on;
        if (typeof stamp !== "string" || !reply.journal) throw new ApiError("server", "unerwartete Antwort");
        const known = payload.issues.find((issue) => issue.id === node.id)?.updated_on ?? null;
        const before = reply.issue.previous_on;
        if (before != null && before !== known) {
          details.forget([node.id]);
        } else {
          payload = { ...payload, issues: payload.issues.map((issue) => issue.id === node.id ? { ...issue, updated_on: stamp } : issue) };
          details.touch(node.id, stamp, (detail) => ({
            ...detail,
            updated_on: stamp,
            journals: detail.journals ? [reply.journal, ...detail.journals] : detail.journals
          }));
        }
        changed("details");
        return reply.journal;
      },
      toggle(key) {
        if (collapsed.has(key)) collapsed.delete(key);
        else collapsed.add(key);
        onChange("view");
      },
      setShowClosed(value) {
        showClosed = Boolean(value);
        onChange("view");
      },
      // Wählt einen Knoten aus und klappt alles auf, was ihn verdeckt.
      show(key) {
        if (!tree.nodes.has(key)) return;
        for (let up = tree.nodes.get(key).parent; up; up = tree.nodes.get(up).parent) collapsed.delete(up);
        choose(key);
        onChange("view");
      },
      // Legt ein Ticket an, das erst mit commitCreate in den Verlauf kommt.
      beginCreate,
      beginSibling(key) {
        return can.sibling(key).ok ? beginCreate(tree.nodes.get(key).parent) : null;
      },
      cancelCreate,
      // Übernimmt das gerade angelegte Ticket. Ohne Betreff wird es verworfen.
      commitCreate(subject) {
        if (!creating) return null;
        const text = String(subject ?? "").trim();
        if (!text) {
          cancelCreate();
          return null;
        }
        const key = creating;
        const next = setField(draft, payload, key, "subject", text);
        draft = null;
        creating = null;
        history.push(next);
        changed("edit");
        return key;
      },
      rename(key, subject) {
        const text = String(subject ?? "").trim();
        if (!text || !can.rename(key).ok) return false;
        if (text === tree.nodes.get(key).data.subject) return false;
        return commit(setField(history.current, payload, key, "subject", text));
      },
      remove(key) {
        if (!can.remove(key).ok) return false;
        const node = tree.nodes.get(key);
        if (node.state === "new" && selection === key) choose(node.parent);
        return commit(deleteNode(history.current, tree, key, payload));
      },
      restore(key) {
        return can.restore(key).ok && commit(restoreNode(history.current, key, payload));
      },
      move(key, targetKey) {
        if (!can.move(key, targetKey).ok) return false;
        collapsed.delete(targetKey);
        choose(key);
        return commit(moveNode(history.current, tree, payload, key, targetKey));
      },
      // Löst ein Ticket von seinem Oberticket außerhalb der Karte.
      detach(key) {
        if (!can.detach(key).ok) return false;
        choose(key);
        return commit(detachNode(history.current, tree, payload, key));
      },
      // Legt einen Knoten frei ab: pos = [along, dy] zum Elternknoten, side nur
      // für Kinder der Wurzel, sides = die Seiten der Hauptäste, wie sie gerade stehen.
      place(key, { pos, side = null, sides = null }) {
        return can.arrange(key).ok && commit(placeNode(history.current, payload, tree, key, { pos, side, sides }));
      },
      resetPosition(key) {
        return can.resetPosition(key).ok && commit(resetPosition(history.current, payload, tree, key));
      },
      // Reiht einen Knoten unter parentKey vor beforeKey ein (null: ans Ende).
      // Hängt er noch woanders, wird er im selben Schritt umgehängt.
      insert(key, parentKey, beforeKey = null, { side = null, sides = null } = {}) {
        if (!can.arrange(key).ok) return false;
        let next = history.current;
        let nextTree = tree;
        const moves = tree.nodes.get(key).parent !== parentKey;
        if (moves) {
          if (!can.move(key, parentKey).ok) return false;
          next = moveNode(next, tree, payload, key, parentKey);
          nextTree = treeOf2(next);
        }
        next = insertNode(next, payload, nextTree, key, beforeKey, { side, sides });
        if (next === history.current) return false;
        if (moves) {
          collapsed.delete(parentKey);
          choose(key);
        }
        return commit(next);
      },
      // Alles neu anordnen: jede Position, Seite und Reihenfolge der Karte fällt weg.
      resetLayout() {
        return can.resetLayout().ok && commit(resetLayout(history.current, payload));
      },
      // --- Gestalten: Astfarbe, Symbole, Rahmen (Teil der gemeinsamen Anordnung) ---
      // Farbe und Symbole des Knotens: { color: Name | null, icons: [Name] }.
      decorOf: (key) => decorFor(payload, overlay(), key),
      // Die Farbe des Asts, in dem der Knoten hängt: seine eigene, sonst die des
      // nächsten Vorfahren mit Farbe; null, wenn es keine gibt.
      branchColorOf(key) {
        const now = derivedNow();
        const state = overlay();
        if (now.colorsFor !== state) {
          now.colorsFor = state;
          now.colors = branchColors(tree, (item) => decorFor(payload, state, item).color);
        }
        return now.colors.get(key) ?? null;
      },
      // Die Rahmen der Karte, wie sie gerade gelten: [{ key, label, color, kind, nodes }].
      // Mitglieder, die es nicht mehr gibt, fehlen; ein Rahmen ohne Mitglieder auch.
      frames() {
        return framesFor(payload, overlay()).map((frame) => ({ ...frame, nodes: frame.nodes.filter((key) => tree.nodes.has(key)) })).filter((frame) => frame.nodes.length > 0);
      },
      setColor(keys, color) {
        return can.decorate(keys).ok && commit(setColor(history.current, payload, [keys].flat(), color));
      },
      toggleIcon(keys, icon) {
        return can.icon(keys, icon).ok && commit(toggleIcon(history.current, payload, [keys].flat(), icon));
      },
      clearIcons(keys) {
        return can.decorate(keys).ok && commit(clearIcons(history.current, payload, [keys].flat()));
      },
      // Legt einen Rahmen um einen Ast ('branch', ein Knoten) oder um genau diese
      // Knoten ('nodes') an. → Schlüssel des Rahmens oder null.
      addFrame({ kind, nodes, color, label }) {
        if (!can.frame(nodes).ok) return null;
        const made = addFrame(history.current, { kind, nodes, color, label });
        return made.key && commit(made.overlay) ? made.key : null;
      },
      // Ändert Beschriftung oder Farbe eines Rahmens.
      updateFrame(key, patch) {
        return can.frame().ok && commit(updateFrame(history.current, payload, key, patch));
      },
      removeFrame(key) {
        return can.frame().ok && commit(removeFrame(history.current, payload, key));
      },
      // Wechselt key beim Umhängen unter targetKey das Projekt? Dann
      // { from, to, issues: [alle wechselnden Schlüssel], existing: Zahl der bestehenden Tickets darunter },
      // sonst null. Neue Tickets haben in Redmine noch nichts zu verlieren.
      projectSwitch(key, targetKey) {
        const info = movesProject(tree, key, targetKey);
        return info && { ...info, existing: info.issues.filter((item) => item[0] === "i").length };
      },
      undo() {
        if (busy || lock) return false;
        if (creating) cancelCreate();
        if (!history.canUndo()) return false;
        history.undo();
        changed("edit");
        return true;
      },
      redo() {
        if (busy || lock || creating || !history.canRedo()) return false;
        history.redo();
        changed("edit");
        return true;
      }
    };
  }

  // frontend/src/model/names.js
  var titleOf = (node) => node.kind === "project" ? node.data.name : `${node.data.id == null ? "" : `#${node.data.id} `}${node.data.subject || ""}`;
  var projectName = (payload, id) => payload.projects.find((project) => project.id === id)?.name ?? "";

  // frontend/src/view/coloring.js
  var COLOR_MODES = ["status_id", "tracker_id", "priority_id", "assigned_to_id", "fixed_version_id", "done_ratio"];
  var CLOSED_COLOR = "#9aa0a6";
  var NEW_COLOR = "#c5ced8";
  var NONE_COLOR = "#aab2bd";
  var PALETTE = [
    "#3b82c4",
    "#e0912b",
    "#2f9e6b",
    "#8a63d2",
    "#d6558b",
    "#17a2b8",
    "#b08900",
    "#5b6b7c",
    "#c2553d",
    "#6a9a1f",
    "#4f5fd1",
    "#a8528f"
  ];
  var PRIORITY_STOPS = ["#7d93a8", "#3b82c4", "#e0912b", "#d64545", "#8e1b3f"];
  var DONE_STOPS = ["#b3bcc8", "#d9a520", "#2f9e6b"];
  var DONE_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  var channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  var toHex = (rgb) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;
  var mix = (from, to, share) => toHex(channels(from).map((value, i) => value + (channels(to)[i] - value) * share));
  function tint(color, share = 0.86) {
    return mix(color, "#ffffff", share);
  }
  function ramp(stops, t2) {
    const at = Math.min(Math.max(t2, 0), 1) * (stops.length - 1);
    const low = Math.min(Math.floor(at), stops.length - 2);
    return mix(stops[low], stops[low + 1], at - low);
  }
  var numericIds = (lookup) => Object.keys(lookup ?? {}).map(Number).sort((a, b) => a - b);
  var byPosition = (lookup) => numericIds(lookup).sort((a, b) => lookup[a].position - lookup[b].position || a - b);
  var compareLabels = (a, b) => a.label.localeCompare(b.label, void 0, { numeric: true, sensitivity: "base" });
  function statusScale(payload) {
    const ids = byPosition(payload.statuses);
    const open = ids.filter((id) => !payload.statuses[id].closed);
    const color = (id) => {
      const status = payload.statuses?.[id];
      if (!status) return NONE_COLOR;
      return status.closed ? CLOSED_COLOR : PALETTE[open.indexOf(id) % PALETTE.length];
    };
    return {
      entries: ids.map((id) => ({
        key: String(id),
        value: id,
        label: payload.statuses[id].name,
        color: color(id),
        closed: payload.statuses[id].closed === true
      })),
      keyOf: (data) => data.status_id == null ? null : String(data.status_id),
      color,
      missing: NEW_COLOR
    };
  }
  function trackerScale(payload) {
    const ids = numericIds(payload.trackers);
    const color = (id) => ids.includes(id) ? PALETTE[ids.indexOf(id) % PALETTE.length] : NONE_COLOR;
    return {
      entries: ids.map((id) => ({ key: String(id), value: id, label: payload.trackers[id].name, color: color(id) })),
      keyOf: (data) => data.tracker_id == null ? null : String(data.tracker_id),
      color,
      missing: NONE_COLOR
    };
  }
  function priorityScale(payload) {
    const ids = byPosition(payload.priorities);
    const color = (id) => {
      const index = ids.indexOf(id);
      if (index < 0) return NONE_COLOR;
      return ramp(PRIORITY_STOPS, ids.length > 1 ? index / (ids.length - 1) : 0.25);
    };
    return {
      entries: ids.map((id) => ({ key: String(id), value: id, label: payload.priorities[id].name, color: color(id) })),
      keyOf: (data) => data.priority_id == null ? null : String(data.priority_id),
      color,
      missing: NONE_COLOR
    };
  }
  function referenceScale(field, lookup, issues, slots = null) {
    const present = /* @__PURE__ */ new Set();
    for (const issue of issues) if (issue[field] != null) present.add(Number(issue[field]));
    const fromMap = numericIds(lookup).filter((id) => lookup[id]?.extra !== true);
    const known = [.../* @__PURE__ */ new Set([...fromMap, ...present])].sort((a, b) => a - b);
    let slotOf = (id) => known.indexOf(id);
    if (slots) {
      for (const id of known) if (!slots.has(id)) slots.set(id, slots.size);
      slotOf = (id) => slots.get(id) ?? -1;
    }
    const color = (id) => slotOf(id) >= 0 ? PALETTE[slotOf(id) % PALETTE.length] : NONE_COLOR;
    const entries = [...present].map((id) => ({ key: String(id), value: id, label: lookup?.[id]?.name ?? `#${id}`, color: color(id) })).sort(compareLabels);
    entries.push({ key: "none", value: null, label: null, color: NONE_COLOR });
    return {
      entries,
      keyOf: (data) => data[field] == null ? "none" : String(data[field]),
      color: (id) => id == null ? NONE_COLOR : color(Number(id)),
      missing: NONE_COLOR
    };
  }
  function doneScale() {
    const step = (value) => Math.min(100, Math.max(0, Math.floor((Number(value) || 0) / 10) * 10));
    const color = (value) => ramp(DONE_STOPS, step(value) / 100);
    return {
      entries: DONE_STEPS.map((value) => ({ key: String(value), value, label: `${value} %`, color: color(value) })),
      keyOf: (data) => String(step(data.done_ratio)),
      color,
      missing: NONE_COLOR
    };
  }
  function colorScale(mode, payload, issues = payload.issues ?? [], memory = null) {
    const slotsFor = (field) => memory ? memory[field] ??= /* @__PURE__ */ new Map() : null;
    const chosen = COLOR_MODES.includes(mode) ? mode : "status_id";
    let scale;
    if (chosen === "status_id") scale = statusScale(payload);
    else if (chosen === "tracker_id") scale = trackerScale(payload);
    else if (chosen === "priority_id") scale = priorityScale(payload);
    else if (chosen === "assigned_to_id") scale = referenceScale("assigned_to_id", payload.users, issues, slotsFor("assigned_to_id"));
    else if (chosen === "fixed_version_id") scale = referenceScale("fixed_version_id", payload.versions, issues, slotsFor("fixed_version_id"));
    else scale = doneScale();
    return {
      mode: chosen,
      entries: scale.entries,
      keyOf: scale.keyOf,
      colorOf(data) {
        const value = data[chosen];
        if (value == null && chosen !== "done_ratio") return scale.missing;
        return scale.color(chosen === "done_ratio" ? value : Number(value));
      }
    };
  }
  function countByEntry(scale, issues) {
    const counts = new Map(scale.entries.map((entry) => [entry.key, 0]));
    for (const issue of issues) {
      const key = scale.keyOf(issue);
      if (counts.has(key)) counts.set(key, counts.get(key) + 1);
    }
    return counts;
  }

  // frontend/src/model/viewtree.js
  function buildView({ tree, childrenOf, focusKey = null, keep = null }) {
    const rootKey = focusKey != null && tree.nodes.has(focusKey) ? focusKey : tree.rootKey;
    const parents = /* @__PURE__ */ new Map([[rootKey, null]]);
    const kids = /* @__PURE__ */ new Map();
    const order = [];
    const stack = [rootKey];
    while (stack.length) {
      const key = stack.pop();
      order.push(key);
      const children = childrenOf(key).filter((child) => !parents.has(child));
      kids.set(key, children);
      for (const child of children) parents.set(child, key);
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
    }
    if (keep) {
      const shown = /* @__PURE__ */ new Set([rootKey]);
      for (const key of keep) {
        let up = key;
        while (up != null && parents.has(up) && !shown.has(up)) {
          shown.add(up);
          up = parents.get(up);
        }
      }
      for (const key of [...parents.keys()]) {
        if (shown.has(key)) kids.set(key, kids.get(key).filter((child) => shown.has(child)));
        else {
          parents.delete(key);
          kids.delete(key);
        }
      }
      const kept = order.filter((key) => shown.has(key));
      order.length = 0;
      order.push(...kept);
    }
    return makeView({ rootKey, parents, kids, order, nodeOf: (key) => tree.nodes.get(key) });
  }
  function resolveFocus(tree, key, { visible = () => true } = {}) {
    const seen = /* @__PURE__ */ new Set();
    let up = key != null && tree.nodes.has(key) ? key : null;
    while (up != null && !seen.has(up)) {
      if (up === tree.rootKey) return null;
      if (visible(up)) return up;
      seen.add(up);
      up = tree.nodes.get(up)?.parent ?? null;
    }
    return null;
  }
  function makeView({ rootKey, parents, kids, order, nodeOf }) {
    return {
      rootKey,
      kidsOf: (key) => kids.get(key) ?? [],
      node: (key) => parents.has(key) ? nodeOf(key) : void 0,
      parentOf: (key) => parents.get(key) ?? null,
      has: (key) => parents.has(key),
      keys: () => [...order]
    };
  }
  function shownSelection(selected, primary, isShown) {
    if (selected.length <= 1) return null;
    const keys = selected.filter(isShown);
    if (keys.length === selected.length) return null;
    if (!keys.length) return { keys: [primary], primary };
    return { keys, primary: keys.includes(primary) ? primary : keys.at(-1) };
  }

  // frontend/src/model/regroup.js
  var GROUP_MODES = ["fixed_version_id", "assigned_to_id", "status_id", "tracker_id", "priority_id"];
  var KEEP_EMPTY = /* @__PURE__ */ new Set(["status_id", "tracker_id", "priority_id"]);
  var gridRows = (count) => Math.max(10, Math.ceil(Math.sqrt(3 * Math.max(0, Number(count) || 0))));
  var isGroupKey = (key) => typeof key === "string" && key.startsWith("g:");
  function byNumber(a, b) {
    if (a.id == null !== (b.id == null)) return a.id == null ? 1 : -1;
    if (a.id != null) return a.id - b.id;
    return (Number(String(a.key).slice(1)) || 0) - (Number(String(b.key).slice(1)) || 0);
  }
  function groupView({ tree, issues, field, payload, t: t2, rootKey = tree.rootKey }) {
    const seen = /* @__PURE__ */ new Set([rootKey]);
    const members = [];
    for (const key of issues) {
      const node = tree.nodes.get(key);
      if (!node || node.kind !== "issue" || seen.has(key)) continue;
      seen.add(key);
      members.push(node);
    }
    members.sort(byNumber);
    const scale = colorScale(field, payload, members.map((node) => node.data));
    const none = () => ({ value: null, name: t2("legend_none"), list: [] });
    const groups = new Map(scale.entries.map((entry) => [entry.key, entry.label == null ? none() : { value: entry.value, name: entry.label, list: [] }]));
    for (const node of members) {
      let entry = scale.keyOf(node.data);
      if (entry == null || !groups.has(entry)) entry = "none";
      if (!groups.has(entry)) groups.set(entry, none());
      groups.get(entry).list.push(node.key);
    }
    const nodes = /* @__PURE__ */ new Map();
    const parents = /* @__PURE__ */ new Map([[rootKey, null]]);
    const kids = /* @__PURE__ */ new Map();
    const order = [rootKey];
    const top = [];
    for (const [entry, group] of groups) {
      if (!group.list.length && (entry === "none" || !KEEP_EMPTY.has(field))) continue;
      const key = `g:${field}:${entry}`;
      nodes.set(key, {
        key,
        kind: "group",
        id: null,
        parent: rootKey,
        children: group.list,
        data: { field, value: group.value, name: group.name, count: group.list.length },
        state: null,
        removed: false,
        held: null
      });
      top.push(key);
      parents.set(key, rootKey);
      kids.set(key, group.list);
      order.push(key);
      for (const member of group.list) {
        parents.set(member, key);
        kids.set(member, []);
        order.push(member);
      }
    }
    kids.set(rootKey, top);
    return makeView({ rootKey, parents, kids, order, nodeOf: (key) => nodes.get(key) ?? tree.nodes.get(key) });
  }

  // frontend/src/ui/dom.js
  function el(name, attrs = {}, children = []) {
    const element = document.createElement(name);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children) if (child) element.append(child);
    return element;
  }
  function setText(element, text) {
    const node = element.firstChild;
    if (node && node.nodeType === 3 && !node.nextSibling) {
      if (node.nodeValue !== text) node.nodeValue = text;
    } else {
      element.textContent = text;
    }
  }

  // frontend/src/ui/help.js
  var KEYS = [
    ["arrows", ["←", "→", "↑", "↓"]],
    ["extend", ["⇧", "←→↑↓"]],
    ["all", ["Strg", "A"]],
    ["child", ["Tab"]],
    ["sibling", ["Enter"]],
    ["rename", ["F2"]],
    ["remove", ["Entf"]],
    ["cut", ["Strg", "X"]],
    ["paste", ["Strg", "V"]],
    ["toggle", ["␣"]],
    ["undo", ["Strg", "Z"]],
    ["redo", ["Strg", "Y"]],
    ["save", ["Strg", "S"]],
    ["zoom", ["+", "−"]],
    ["fit", ["0"]],
    ["menu", ["⇧", "F10"]],
    ["find", ["Strg", "F"]],
    ["focus", ["F"]],
    ["unfocus", ["⇧", "F"]],
    ["details", ["I"]],
    ["minimap", ["M"]],
    ["help", ["?"]],
    ["escape", ["Esc"]]
  ];
  var MOUSE = ["select", "multi", "rename", "focus", "move", "insert", "free", "value", "regroup", "menu", "decor", "frame", "pan", "zoom", "export", "present"];
  var isApple = () => /mac|iphone|ipad/i.test(globalThis.navigator?.userAgentData?.platform ?? globalThis.navigator?.platform ?? "");
  var modKeyName = () => isApple() ? "⌘" : t("help.key_names.ctrl");
  var counter = 0;
  function openHelp({ parent = document.body, onClose = () => {
  } } = {}) {
    counter += 1;
    const titleId = `wbs-help-title-${counter}`;
    const close = el("button", { type: "button", name: "close", class: "wbs-primary", text: t("help.close") });
    const keyName = (name) => t(`help.key_names.${name}`);
    const cap = (text) => ({ Strg: modKeyName(), Entf: keyName("delete"), "␣": keyName("space"), "⇧": keyName("shift") })[text] ?? text;
    const dialog = el("dialog", { class: "wbs-dialog wbs-help", "aria-labelledby": titleId }, [
      el("h3", { id: titleId, text: t("help.title") }),
      el("div", { class: "wbs-help-columns" }, [
        el("section", {}, [
          el("h4", { text: t("help.keyboard") }),
          el("dl", {}, KEYS.flatMap(([name, caps]) => [
            el("dt", {}, caps.map((text) => el("kbd", { text: cap(text) }))),
            el("dd", { text: t(`help.keys.${name}`) })
          ]))
        ]),
        el("section", {}, [
          el("h4", { text: t("help.mouse_title") }),
          el("ul", {}, MOUSE.map((name) => el("li", { text: t(`help.mouse.${name}`) })))
        ])
      ]),
      el("div", { class: "wbs-dialog-buttons" }, [close])
    ]);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      onClose();
    });
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    parent.append(dialog);
    dialog.showModal();
    close.focus();
    return { close: () => dialog.close() };
  }

  // frontend/src/app/constants.js
  var OK4 = { ok: true };
  var BUSY = { ok: false, reason: "rules.busy" };
  var NO_SELECTION = { ok: false, reason: "rules.no_selection" };
  var MANY_SELECTED = { ok: false, reason: "rules.many_selected" };
  var FOCUS_ROOT = { ok: false, reason: "rules.focus_root" };
  var GROUPED_VIEW = { ok: false, reason: "rules.grouped" };
  var MANY = /* @__PURE__ */ Symbol("mehrere gewählt");
  var SUCCESS_NOTICE_MS = 6e3;

  // frontend/src/app/cutpaste.js
  function createCutPaste({ state, notice, reasonOf: reasonOf2, redraw, focusMap, revealNode, confirmSwitch, confirmSwitchMany }) {
    const cutNow = () => state.controller ? [...state.cutKeys].filter((key) => state.controller.tree.nodes.has(key)) : [];
    function dropCut() {
      state.cutKeys = /* @__PURE__ */ new Set();
      notice.hide("cut");
      notice.hide("cut-refused");
    }
    const refuseCut = (reason) => notice.show("cut-refused", reason, "error", { closable: true, timeout: 8e3 });
    function cutVerdict(keys) {
      if (!keys.length) return NO_SELECTION;
      if (state.groupBy != null) return GROUPED_VIEW;
      return keys.map((key) => isGroupKey(key) ? GROUPED_VIEW : state.controller.can.drag(key)).find((verdict) => !verdict.ok) ?? OK4;
    }
    function startCut(keys) {
      const top = keys.length > 1 ? state.controller.topmost(keys) : keys;
      const reason = reasonOf2(cutVerdict(top));
      if (reason) {
        refuseCut(reason);
        return true;
      }
      state.cutKeys = new Set(top);
      notice.hide("cut-refused");
      const key = modKeyName();
      const text = top.length === 1 ? t("cut.pending_one", { subject: titleOf(state.controller.tree.nodes.get(top[0])), key }) : t("cut.pending_many", { count: top.length, key });
      notice.show("cut", text, "info", {
        actions: [{ name: "cut-cancel", label: t("cut.cancel"), onClick: () => {
          dropCut();
          redraw();
          focusMap();
        } }]
      });
      redraw();
      return true;
    }
    function pasteVerdict(targetKey) {
      const keys = cutNow();
      if (!keys.length) return { ok: false, reason: "cut.nothing" };
      if (targetKey === MANY) return { ok: false, reason: "rules.many_selected" };
      if (targetKey == null || isGroupKey(targetKey)) return { ok: false, reason: "cut.no_target" };
      return keys.length > 1 ? state.controller.can.moveMany(keys, targetKey) : state.controller.can.move(keys[0], targetKey);
    }
    async function pasteInto(targetKey) {
      const keys = cutNow();
      const reason = reasonOf2(pasteVerdict(targetKey));
      if (reason) {
        refuseCut(reason);
        return;
      }
      const agreed = keys.length > 1 ? await confirmSwitchMany(keys, targetKey) : await confirmSwitch(keys[0], targetKey);
      if (agreed) {
        dropCut();
        if (keys.length > 1) state.controller.moveMany(keys, targetKey);
        else state.controller.move(keys[0], targetKey);
        revealNode(keys[0]);
      }
      focusMap();
    }
    function cutRenamed(renamed) {
      state.cutKeys = new Set([...state.cutKeys].map((key) => renamed[key] ?? key));
    }
    return { cutNow, dropCut, cutVerdict, startCut, pasteVerdict, pasteInto, cutRenamed };
  }

  // frontend/src/model/describe.js
  var MAX_TEXT = 48;
  var clip = (text) => {
    const value = String(text ?? "");
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT - 1).trimEnd()}…` : value;
  };
  var quoted = (ctx, text) => ctx.t("quoted", { text: clip(text) });
  var projectName2 = (ctx, id) => quoted(ctx, ctx.payload.projects.find((project) => project.id === Number(id))?.name ?? `#${id}`);
  function refOf(ctx, key) {
    const node = ctx.tree.nodes.get(key);
    if (!node) return key[0] === "i" ? `#${key.slice(1)}` : key;
    if (node.kind === "project") return quoted(ctx, node.data.name);
    if (node.id == null) return ctx.t("new_mark", { text: quoted(ctx, node.data.subject) });
    return `#${node.id} ${quoted(ctx, node.data.subject)}`;
  }
  function baseRef(ctx, key, subject) {
    const id = Number(key.slice(1));
    const known = ctx.payload.issues.find((item) => item.id === id)?.subject ?? subject;
    return known == null ? `#${id}` : `#${id} ${quoted(ctx, known)}`;
  }
  var LOOKUPS = { status_id: "statuses", priority_id: "priorities", tracker_id: "trackers", assigned_to_id: "users", fixed_version_id: "versions" };
  function fieldLabel(ctx, field, hint) {
    if (!isCustomField(field)) return ctx.t(`fields.${field}`);
    return ctx.payload.custom_fields?.[customId(field)]?.name ?? hint ?? `#${customId(field)}`;
  }
  function customText(ctx, field, value, key) {
    const label = ctx.choiceLabel?.(key, field, value);
    if (label) return label;
    const format = ctx.payload.custom_fields?.[customId(field)]?.format;
    if (format === "user") return ctx.payload.users?.[value]?.name ?? `#${value}`;
    if (format === "version") return ctx.payload.versions?.[value]?.name ?? `#${value}`;
    if (format === "bool") return ctx.t(value === "1" ? "value_yes" : "value_no");
    if (["list", "enumeration", "int", "float", "date"].includes(format)) return String(value);
    return quoted(ctx, String(value).replace(/\s+/g, " "));
  }
  function valueText(ctx, field, value, key) {
    if (value == null || value === "" || Array.isArray(value) && !value.length) return ctx.t("value_empty");
    if (isCustomField(field)) {
      return Array.isArray(value) ? value.map((item) => customText(ctx, field, item, key)).join(", ") : customText(ctx, field, value, key);
    }
    if (field === "description") return quoted(ctx, String(value).replace(/\s+/g, " "));
    if (field === "subject") return quoted(ctx, value);
    if (field === "project_id") return projectName2(ctx, value);
    if (field === "parent_id") return typeof value === "number" ? baseRef(ctx, `i${value}`) : refOf(ctx, String(value));
    if (LOOKUPS[field]) return ctx.payload[LOOKUPS[field]]?.[value]?.name ?? `#${value}`;
    return String(value);
  }
  function lookupName(payload, field, value) {
    return LOOKUPS[field] ? payload[LOOKUPS[field]]?.[value]?.name ?? `#${value}` : String(value);
  }
  var counted = (ctx, key, count, vars) => ctx.t(count === 0 ? key : count === 1 ? `${key}_one` : `${key}_many`, { ...vars, count });
  function describeChange(change, ctx) {
    const { t: t2 } = ctx;
    if (change.kind === "layout") {
      const frames = change.frames ?? 0;
      const nodes = change.count - frames;
      const lines = [];
      if (nodes > 0) lines.push(t2(nodes === 1 ? "change_layout_one" : "change_layout_many", { count: nodes }));
      if (frames > 0) lines.push(t2(frames === 1 ? "change_frames_one" : "change_frames_many", { count: frames }));
      return lines;
    }
    if (change.kind === "create") {
      const node = ctx.tree.nodes.get(change.key);
      const subject = quoted(ctx, node?.data.subject);
      const parent = ctx.tree.nodes.get(node?.parent);
      return [parent?.kind === "project" ? t2("change_new_project", { subject, project: refOf(ctx, parent.key) }) : t2("change_new_under", { subject, target: refOf(ctx, node?.parent) })];
    }
    if (change.kind === "delete") return [counted(ctx, "change_delete", change.below, { ref: baseRef(ctx, change.key) })];
    const ref = baseRef(ctx, change.key);
    return change.fields.map(({ field, from, to }) => {
      if (field === "parent") {
        if (from?.[0] === "x" && to[0] === "p") return t2("change_detach", { ref, parent: `#${from.slice(1)}`, project: refOf(ctx, to) });
        return to[0] === "p" ? t2("change_top", { ref, project: refOf(ctx, to) }) : t2("change_parent", { ref, target: refOf(ctx, to) });
      }
      if (field === "project_id") return counted(ctx, "change_project", change.carried, { ref, project: projectName2(ctx, to) });
      return t2("change_field", {
        ref: field === "subject" ? `#${change.key.slice(1)}` : ref,
        // der alte Betreff steht schon in der Zeile
        field: fieldLabel(ctx, field),
        from: valueText(ctx, field, from, change.key),
        to: valueText(ctx, field, to, change.key)
      });
    });
  }
  function reasonLines(held, ctx) {
    const dispute = disputeOf(ctx.key, held);
    const loaded2 = new Set(ctx.payload.issues.map((issue) => `i${issue.id}`));
    const line2 = (name, wanted) => {
      const found = dispute.filter(wanted);
      return found.length ? [ctx.t(name, { refs: found.map(({ key, subject }) => baseRef(ctx, key, subject)).join(", ") })] : [];
    };
    const lines = [
      ...held.errors ?? [],
      ...line2("held_changed", ({ key, as }) => as === "changed" && key === ctx.key),
      ...line2("held_descendant_changed", ({ key, as }) => as === "changed" && key !== ctx.key),
      ...line2("held_more", ({ key, as }) => as === "added" && loaded2.has(key)),
      ...line2("held_unloaded", ({ key, as }) => as === "added" && !loaded2.has(key)),
      ...line2("held_gone", ({ as }) => as === "away")
    ];
    return lines.length ? lines : [ctx.t("held_descendants")];
  }
  function describeHeld(held, ctx) {
    if (!held) return null;
    const { t: t2 } = ctx;
    if (held.status === "conflict") {
      const lines = held.fields ? Object.entries(held.fields).map(([field, detail]) => t2(detail.by && detail.at ? "held_conflict_field_by" : "held_conflict_field", {
        field: fieldLabel(ctx, field, detail.label),
        mine: valueText(ctx, field, detail.mine, ctx.key),
        theirs: valueText(ctx, field, detail.theirs, ctx.key),
        by: detail.by,
        at: detail.at ? ctx.formatTime(detail.at) : ""
      })) : reasonLines(held, ctx);
      return { kind: "conflict", title: t2("held_conflict"), lines };
    }
    if (held.status === "rejected") return { kind: "rejected", title: t2("held_rejected"), lines: [...held.errors ?? []] };
    const refs = (held.ids ?? []).map((id) => baseRef(ctx, `i${id}`)).join(", ");
    return { kind: "skipped", title: t2("held_skipped"), lines: [t2(`held_${held.reason ?? "parent_failed"}`, { refs })] };
  }
  var MAX_LISTED = 3;
  function listed(ctx, keys, ref) {
    const refs = keys.slice(0, MAX_LISTED).map(ref).join(", ");
    return keys.length > MAX_LISTED ? ctx.t("list_more", { list: refs, count: keys.length - MAX_LISTED }) : refs;
  }
  function describeLost(lost, ctx) {
    const line2 = (name, keys, nameOf) => {
      if (!keys.length) return [];
      return [keys.length === 1 ? ctx.t(`lost_${name}_one`, { ref: nameOf(keys[0]) }) : ctx.t(`lost_${name}_many`, { count: keys.length, refs: listed(ctx, keys, nameOf) })];
    };
    const subject = (key) => quoted(ctx, ctx.tree.nodes.get(key)?.data.subject ?? "");
    const ref = (key) => refOf(ctx, key);
    const stuck = ({ key, parent }) => ctx.t("lost_stuck_ref", { ref: ref(key), parent: `#${parent}` });
    const appeared = ({ key, subject: title }) => `#${key.slice(1)} ${quoted(ctx, title)}`;
    const away = (key) => baseRef(ctx, key, lost.subjects?.[key]);
    const textOf = (errors) => errors.map((text) => String(text).trim().replace(/[.!]+$/, "")).filter(Boolean).join("; ");
    const turnedReason = (errors) => {
      if (!errors) return ctx.t("lost_turned_conflict");
      return textOf(errors) ? ctx.t("lost_turned_refused", { reason: textOf(errors) }) : ctx.t("lost_turned_refused_plain");
    };
    const reasonOf2 = (key) => textOf(lost.reasons?.[key] ?? []);
    const refused = lost.moves.filter((key) => reasonOf2(key));
    const refusedLines = () => {
      if (refused.length === 1) return [ctx.t("lost_refused_one", { ref: ref(refused[0]), reason: reasonOf2(refused[0]) })];
      return line2("refused", refused, (key) => ctx.t("lost_refused_ref", { ref: ref(key), reason: reasonOf2(key) }));
    };
    return [
      ...line2("move", lost.moves.filter((key) => !reasonOf2(key)), ref),
      ...refusedLines(),
      ...line2("created", lost.created, subject),
      ...line2("deleted", lost.deleted ?? [], ref),
      ...line2("stuck", lost.stuck ?? [], stuck),
      ...line2("appeared", lost.appeared ?? [], appeared),
      // Änderungen an Tickets, die der neue Stand nicht mehr führt: mit dem Betreff, den Redmine führte – kennt ihn der
      // geladene Stand nicht (ein Entwurf nach dem Neuladen), mit dem aus der Auskunft (lost.subjects), soweit sie gefragt wurde.
      ...line2("dropped", lost.dropped ?? [], away),
      // Kein Verlust: Die Änderung ist gespeichert und hat das Ticket erledigt – über der Ladegrenze zeigt die Karte es dann nicht mehr.
      ...line2("hidden", lost.hidden ?? [], away),
      // Ebenso, aber das Ticket fehlt aus einem anderen Grund (jemand hat es erledigt, verschoben oder gelöscht).
      ...line2("outside", lost.outside ?? [], away),
      // Gespeichert bis auf einige Felder, abgelehnt oder strittig: Mit dem Ticket fehlt auch sein Eintrag in der Änderungsliste.
      ...line2("partly", lost.partly ?? [], ({ key, fields }) => ctx.t("lost_partly_ref", {
        ref: away(key),
        fields: fields.map((field) => fieldLabel(ctx, field === "parent" ? "parent_id" : field)).join(", ")
      })),
      ...line2("turned", lost.turned ?? [], ({ key, errors }) => ctx.t("lost_turned_ref", { ref: away(key), reason: turnedReason(errors) })),
      // Zurückgenommen, aber gespeichert – und außerhalb der Karte, wo sie es nicht zurückstellen kann.
      ...line2("stays", lost.stays ?? [], away),
      // Es ließ sich nicht klären, ob die Änderungen angekommen sind.
      ...line2("lapsed", lost.lapsed ?? [], away),
      // Zurückgenommene Änderungen, von denen offen bleibt, ob sie ankamen: Der neue Stand führt das Ticket nicht mehr
      // (vanished), oder die Auskunft zu seinen Detail-Feldern blieb aus (unknown).
      ...line2("vanished", lost.vanished ?? [], away),
      ...line2("unknown", lost.unknown ?? [], (key) => baseRef(ctx, key))
    ];
  }
  function describeTickets(summary, { reasons, t: t2 }) {
    const parts = [];
    if (summary.failed) parts.push(t2(reasons ? "saved_partly" : "saved_partly_plain", { saved: summary.saved, failed: summary.failed }));
    else if (summary.saved) parts.push(t2(summary.saved === 1 ? "saved_one" : "saved_many", { count: summary.saved }));
    if (summary.gone) parts.push(t2(summary.gone === 1 ? "saved_gone_one" : "saved_gone_many", { count: summary.gone }));
    return parts;
  }
  var describeSaved = (summary, { reasons, t: t2 }) => [...describeTickets(summary, { reasons, t: t2 }), ...describeLayoutOutcome(summary, t2)];
  var allWell = (summary) => !summary.failed && !summary.gone && !summary.layoutRejected && summary.layout !== "rejected";
  function describeLayoutOutcome(summary, t2) {
    if (summary.layout === "rejected") return [t2("save_layout_rejected", { message: summary.layoutDenied ? t2("layout_not_saved") : summary.layoutError ?? "" })];
    if (summary.layout !== "saved") return [];
    const frames = summary.framesRejected ?? 0;
    const framesInvalid = summary.framesInvalid ?? 0;
    const framesFull = summary.framesFull ?? 0;
    const nodesInvalid = (summary.layoutInvalid ?? 0) - framesInvalid;
    const counts = [
      ["saved_layout_partly", (summary.layoutRejected ?? 0) - frames - nodesInvalid],
      ["saved_layout_invalid", nodesInvalid],
      ["saved_frames_partly", frames - framesInvalid - framesFull],
      ["saved_frames_invalid", framesInvalid],
      ["saved_frames_full", framesFull]
    ].filter(([, count]) => count > 0);
    if (!counts.length) return [t2("saved_layout")];
    return counts.map(([name, count]) => t2(count === 1 ? `${name}_one` : `${name}_many`, { count }));
  }

  // frontend/src/view/summary.js
  function formatDay(day, locale) {
    if (day == null) return "";
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day));
    if (!match) return String(day);
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    try {
      return date.toLocaleDateString(locale || void 0, { timeZone: "UTC", dateStyle: "medium" });
    } catch {
      return String(day);
    }
  }
  function summaryLines(rollup, { t: t2, locale }) {
    const lines = [];
    const add = (key, value, flag = null) => lines.push({ label: t2(`sum.${key}`), value, flag });
    if (rollup.estimated > 0) add("estimated", formatHours(rollup.estimated, locale));
    if (rollup.spent !== null) add("spent", formatHours(rollup.spent, locale), rollup.overbooked ? "overbooked" : null);
    if (rollup.done !== null) add("done", `${rollup.done} %`);
    const from = formatDay(rollup.start, locale);
    const to = formatDay(rollup.due, locale);
    const late = rollup.late ? "overdue" : null;
    if (from && to) add("period", t2("sum.range", { from, to }), late);
    else if (from) add("period", t2("sum.from", { date: from }));
    else if (to) add("period", t2("sum.until", { date: to }), late);
    if (!rollup.own) add("tickets", t2("sum.open_of", { open: rollup.open, total: rollup.total }));
    return lines;
  }
  function shortParts(rollup, { locale }) {
    const parts = [];
    const bare2 = (hours) => formatHours(hours, locale).replace(/ h$/, "");
    const spent = rollup.spent !== null && (rollup.spent > 0 || rollup.estimated > 0) ? bare2(rollup.spent) : null;
    const estimated = rollup.estimated > 0 ? bare2(rollup.estimated) : null;
    const flag = rollup.overbooked ? "overbooked" : null;
    if (spent !== null) parts.push({ text: `${spent} / ${estimated ?? "–"} h`, flag });
    else if (estimated !== null) parts.push({ text: `${estimated} h`, flag: null });
    if (rollup.done !== null) parts.push({ text: `${rollup.done} %`, flag: null });
    return parts;
  }
  function warningLines(node, rules, { t: t2, locale, today, tree, dayOf = null }) {
    return rules.map((rule) => {
      if (rule === "overdue") return t2("warn.overdue", { date: formatDay(node.data.due_date, locale) });
      if (rule === "blocked") return t2("warn.blocked", { ids: openBlockers(node, tree).map((id) => `#${id}`).join(", ") });
      if (rule === "stale") return t2("warn.stale", { days: idleDays(node, today, dayOf) ?? "?" });
      return t2(`warn.${rule}`);
    });
  }
  var extParentText = (id, omitted, t2) => t2(omitted ? `ext_parent.omitted_${omitted}` : "ext_parent.outside", { id });
  function tipModel(node, { rollup, warnings = [], t: t2, locale, today, tree, dayOf = null }) {
    const { data } = node;
    const title = node.kind === "issue" ? `${data.id == null ? "" : `#${data.id}`} ${data.subject || ""}`.trim() : data.name || "";
    const lines = rollup ? summaryLines(rollup, { t: t2, locale }) : [];
    if (node.kind === "group") return { title, note: null, caption: lines.length ? t2("sum.group_title") : null, lines, warnings: [] };
    return {
      title,
      // Wo das Oberticket ist, wenn es nicht in der Karte steht.
      note: node.extParent == null ? null : extParentText(node.extParent, node.extOmitted, t2),
      caption: rollup && !rollup.own && lines.length ? t2("sum.title") : null,
      lines,
      warnings: warningLines(node, warnings, { t: t2, locale, today, tree, dayOf })
    };
  }

  // frontend/src/view/panel.js
  var PANEL_FIELDS = [
    "subject",
    "tracker_id",
    "status_id",
    "priority_id",
    "assigned_to_id",
    "fixed_version_id",
    "start_date",
    "due_date",
    "estimated_hours",
    "done_ratio"
  ];
  var PANEL_FIELDS_MANY = ["status_id", "priority_id", "assigned_to_id", "tracker_id", "fixed_version_id", "done_ratio"];
  var DONE_STEPS2 = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  var MAX_MANY = 100;
  var sameKeys = (a, b) => a.length === b.length && a.every((key, index) => key === b[index]);
  function panelModel(controller, { t: t2, failure = null, maxMany = MAX_MANY, locale = void 0 } = {}) {
    const { tree, selection } = controller;
    const node = selection ? tree.nodes.get(selection) : null;
    if (!node) return { kind: "none" };
    const keys = controller.selected;
    if (keys.length > 1) return manyModel(controller, keys, { t: t2, failure, maxMany });
    if (node.kind === "project") {
      let count = 0;
      for (const item of tree.nodes.values()) {
        if (item.kind === "issue" && !item.removed && item.data.project_id === node.data.id) count += 1;
      }
      return { kind: "project", key: node.key, name: node.data.name, identifier: node.data.identifier, count, ...overviewOf(controller, node, { t: t2, locale }) };
    }
    return { ...issueModel(controller, node, { t: t2, failure }), ...overviewOf(controller, node, { t: t2, locale }) };
  }
  function overviewOf(controller, node, { t: t2, locale }) {
    const rollup = controller.rollupOf(node.key);
    const summary = rollup && !rollup.own && rollup.total > 0 ? summaryLines(rollup, { t: t2, locale }) : null;
    const rules = controller.warnings().byNode.get(node.key) ?? [];
    const warnings = warningLines(node, rules, { t: t2, locale, today: controller.payload.today ?? null, tree: controller.tree, dayOf: controller.dayOf });
    return { summary, warnings };
  }
  function issueModel(controller, node, { t: t2, failure }) {
    const { key } = node;
    const isNew5 = node.id == null;
    const model = {
      kind: "issue",
      key,
      id: node.id ?? null,
      isNew: isNew5,
      removed: Boolean(node.removed),
      subject: node.data.subject ?? "",
      state: "loading",
      need: null,
      fields: [],
      description: null,
      journals: null,
      journalsMore: 0,
      canComment: false
    };
    const status = controller.detailState(key);
    if (status === "gone") return { ...model, state: "gone" };
    if (status !== "ready") {
      if (failure && sameKeys(failure.keys, [key])) return { ...model, state: "failed", reason: reasonOf(failure) };
      return { ...model, need: { keys: [key], history: !isNew5 } };
    }
    const detail = controller.detailOf(key);
    const names = [
      ...PANEL_FIELDS.filter((name) => !detail.hidden?.includes(name)),
      ...(detail.custom_fields ?? []).map((field) => `cf_${field.id}`)
    ];
    const changed = !isNew5 && node.changed.includes("description");
    const verdict = controller.can.setField([key], "description");
    return {
      ...model,
      state: "ready",
      // Die Felder stehen schon da; der Verlauf kommt nach, wenn er noch fehlt.
      need: isNew5 || controller.hasHistory(key) ? null : { keys: [key], history: true },
      fields: names.map((name) => fieldModel(controller, [key], name, t2)),
      description: {
        raw: controller.valueOf(key, "description") ?? "",
        // Gerendert hat Redmine nur den gespeicherten Text.
        html: changed || isNew5 ? null : detail.description_html ?? "",
        changed,
        disabled: verdict.ok ? null : t2(verdict.reason)
      },
      journals: isNew5 ? null : detail.journals ?? null,
      journalsMore: detail.journals_more ?? 0,
      canComment: !isNew5 && Boolean(detail.can_comment)
    };
  }
  var reasonOf = (failure) => failure.kind === "auth" ? "auth" : "network";
  function manyModel(controller, keys, { t: t2, failure, maxMany }) {
    const model = { kind: "many", keys, count: keys.length, state: "loading", need: null, fields: [] };
    if (keys.length > maxMany) return { ...model, state: "too_many" };
    if (keys.some((key) => controller.detailState(key) === "missing")) {
      if (failure && sameKeys(failure.keys, keys)) return { ...model, state: "failed", reason: reasonOf(failure) };
      return { ...model, need: { keys, history: false } };
    }
    const usable = keys.filter((key) => controller.detailState(key) !== "gone");
    if (!usable.length) return { ...model, state: "gone" };
    const hidden = (name) => usable.some((key) => controller.detailOf(key)?.hidden?.includes(name));
    return {
      ...model,
      keys: usable,
      gone: keys.length - usable.length,
      state: "ready",
      fields: PANEL_FIELDS_MANY.filter((name) => !hidden(name)).map((name) => fieldModel(controller, usable, name, t2))
    };
  }
  function lockNotes(fields) {
    const all = fields ?? [];
    const byReason = /* @__PURE__ */ new Map();
    for (const field of all) {
      if (!field.disabled) continue;
      if (!byReason.has(field.disabled)) byReason.set(field.disabled, []);
      byReason.get(field.disabled).push(field);
    }
    return [...byReason].map(([reason, locked]) => ({
      reason,
      labels: locked.length === all.length ? null : locked.map((field) => field.label),
      names: locked.map((field) => field.name)
    }));
  }
  var customOf2 = (detail, name) => detail?.custom_fields?.find((item) => item.id === customId(name)) ?? null;
  function fieldModel(controller, keys, name, t2) {
    const details = keys.map((key) => controller.detailOf(key));
    const custom = isCustomField(name) ? customOf2(details[0], name) : null;
    let kind = name === "done_ratio" ? "choice" : fieldKind(name, details[0]);
    const verdict = controller.can.setField(keys, name);
    const values = keys.map((key) => controller.valueOf(key, name));
    const same2 = values.every((value) => sameValue2(value, values[0]));
    const required = details.some((detail) => isRequired(detail, name));
    const model = {
      name,
      label: custom ? custom.name : t2(`fields.${name}`),
      kind,
      value: same2 ? values[0] ?? null : void 0,
      required,
      disabled: verdict.ok ? null : t2(verdict.reason),
      changed: keys.some((key) => controller.tree.nodes.get(key)?.changed?.includes(name))
    };
    if (kind === "readonly") return { ...model, text: custom?.text ?? "" };
    const none = { value: null, label: t2("legend_none") };
    const withNone = (offered) => required ? offered : [none, ...offered];
    if (name === "done_ratio") {
      const steps = [.../* @__PURE__ */ new Set([...DONE_STEPS2, ...values.filter((value) => typeof value === "number")])].sort((a, b) => a - b);
      return { ...model, choices: steps.map((value) => ({ value, label: `${value} %` })) };
    }
    if (kind === "bool") {
      kind = "choice";
      return { ...model, kind, choices: withNone([{ value: "1", label: t2("value_yes") }, { value: "0", label: t2("value_no") }]) };
    }
    if (kind === "choices") return { ...model, choices: custom?.choices?.map(({ value, label: text }) => ({ value, label: text })) ?? [] };
    if (kind !== "choice") return model;
    if (custom) return { ...model, choices: withNone(custom.choices?.map(({ value, label: text }) => ({ value, label: text })) ?? []) };
    const label = (value) => lookupName(controller.payload, name, value);
    const allowed2 = verdict.ok ? controller.choicesFor(keys, name) : null;
    let list = allowed2?.ok ? allowed2.values : [];
    for (const value of values) if (value != null && !list.some((item) => sameValue2(item, value))) list = [...list, value];
    const choices = list.map((value) => ({ value, label: label(value) }));
    return { ...model, choices: verdict.ok || values.some((value) => value == null) ? withNone(choices) : choices };
  }

  // frontend/src/app/details.js
  function createDetails2({
    state,
    open,
    sidebar,
    toolbar,
    scene,
    viewport,
    notice,
    locale,
    covered,
    persist,
    pick,
    revealNode,
    focusMap
  }) {
    let detailsOpen = open;
    let detailFailure = null;
    let detailLoading = null;
    let detailTimer = null;
    function toggleDetails() {
      detailsOpen = !detailsOpen;
      state.detailsChosen = detailsOpen;
      sidebar.setOpen(detailsOpen);
      toolbar.setDetails(detailsOpen);
      persist();
      refreshSidebar();
      const key = state.controller?.selection;
      const rect = key ? scene.rectOf(key) : null;
      if (rect) viewport.reveal(rect, 40, covered());
      return true;
    }
    function refreshSidebar() {
      if (!detailsOpen) return;
      const model = state.controller ? panelModel(state.controller, { t, failure: detailFailure, locale }) : { kind: "none" };
      sidebar.render(model);
      if (model.need) loadDetailsSoon(model.need);
      else if (detailLoading && !detailLoading.running) detailLoading = null;
    }
    function loadDetailsSoon(need) {
      const signature = `${need.keys.join(",")}|${need.history}`;
      if (detailLoading?.signature === signature && detailLoading.running) return;
      const tries = detailLoading?.signature === signature ? detailLoading.tries + 1 : 1;
      if (tries > 3) {
        detailLoading = null;
        detailFailure = { keys: need.keys };
        refreshSidebar();
        return;
      }
      const mine = { signature, tries, running: true };
      detailLoading = mine;
      clearTimeout(detailTimer);
      detailTimer = setTimeout(async () => {
        let failed = null;
        try {
          await state.controller.ensureDetails(need.keys, { history: need.history });
          if (detailFailure) detailFailure = null;
        } catch (error) {
          failed = error instanceof ApiError ? error.kind : "network";
        }
        mine.running = false;
        if (detailLoading !== mine) return;
        if (failed) {
          detailLoading = null;
          detailFailure = { keys: need.keys, kind: failed };
        }
        refreshSidebar();
      }, 120);
    }
    function setFromPanel(keys, field, value) {
      if (!state.controller) return { ok: false, text: "" };
      if (state.controller.busy) return { ok: false, text: t(BUSY.reason) };
      const verdict = state.controller.can.setField(keys, field, value);
      if (!verdict.ok) return { ok: false, text: t(verdict.reason) };
      state.controller.setField(keys, field, value);
      return { ok: true };
    }
    async function sendComment(key, text) {
      try {
        await state.controller.comment(key, text);
        return { ok: true };
      } catch (error) {
        const kind = error instanceof ApiError ? error.kind : "network";
        if (kind === "invalid" && error.message) return { ok: false, text: error.message };
        if (["auth", "forbidden", "gone"].includes(kind)) return { ok: false, text: t(`comment_error_${kind}`) };
        return { ok: false, text: t(error instanceof ApiError && error.definite ? "comment_error_network" : "comment_error_open") };
      }
    }
    function commentLost(key, reason) {
      const node = state.controller?.tree.nodes.get(key);
      if (!node) return;
      notice.show("comment-lost", t("comment_lost", { ticket: titleOf(node).trim(), reason }), "error", {
        closable: true,
        actions: [{
          name: "show-ticket",
          label: t("comment_lost_show"),
          onClick: () => {
            notice.hide("comment-lost");
            if (!state.controller.tree.nodes.has(key)) return;
            if (!detailsOpen) toggleDetails();
            pick(key);
            if (state.lastLayout?.boxes.has(key)) revealNode(key);
            focusMap();
          }
        }]
      });
    }
    function retryDetails() {
      detailFailure = null;
      refreshSidebar();
    }
    function forgetDetailFailure() {
      const failed = Boolean(detailFailure);
      detailFailure = null;
      return failed;
    }
    return { toggleDetails, refreshSidebar, setFromPanel, sendComment, commentLost, retryDetails, forgetDetailFailure };
  }

  // frontend/src/state/draft.js
  var PREFIX = "attoWbsDraft:";
  var draftKey = (id) => PREFIX + id;
  var isRecord2 = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  function conflictsOf(held) {
    if (!isRecord2(held)) return {};
    return Object.fromEntries(Object.entries(held).filter(([, item]) => isRecord2(item) && item.status === "conflict" && (item.fields === void 0 ? typeof item.reason === "string" : isRecord2(item.fields) && Object.values(item.fields).every(isRecord2))));
  }
  function shelvedOf({ shelved }) {
    const found = conflictsOf(shelved);
    return Object.keys(found).length ? { shelved: found } : {};
  }
  function layoutOf(layout) {
    if (!isRecord2(layout)) return {};
    const number = (value) => typeof value === "number" && Number.isFinite(value);
    const usable = (item) => item === null || isRecord2(item) && typeof item.parent === "string" && (item.pos == null || Array.isArray(item.pos) && item.pos.length === 2 && item.pos.every(number)) && (item.side == null || item.side === "L" || item.side === "R") && (item.rank == null || Number.isInteger(item.rank) && item.rank >= 0);
    const kept = (item) => Object.fromEntries([
      ["parent", item.parent],
      ...["pos", "side", "rank"].filter((field) => field in item).map((field) => [field, item[field] ?? null])
    ]);
    return Object.fromEntries(Object.entries(layout).filter(([, item]) => usable(item)).map(([key, item]) => [key, item && kept(item)]));
  }
  function decorOf(decor) {
    if (!isRecord2(decor)) return {};
    const out = {};
    for (const [key, item] of Object.entries(decor)) {
      if (!isRecord2(item)) continue;
      const kept = {};
      if ("color" in item) {
        if (item.color !== null && !COLORS.includes(item.color)) continue;
        kept.color = item.color;
      }
      if ("icons" in item) {
        const icons = item.icons;
        if (!Array.isArray(icons) || icons.length > MAX_ICONS || new Set(icons).size !== icons.length || !icons.every((icon) => ICONS.includes(icon))) continue;
        kept.icons = icons;
      }
      if (Object.keys(kept).length) out[key] = kept;
    }
    return out;
  }
  function framesOf(frames) {
    if (!isRecord2(frames)) return {};
    const usable = (item) => item === null || isRecord2(item) && typeof item.label === "string" && item.label.length <= MAX_LABEL && COLORS.includes(item.color) && (item.kind === "branch" || item.kind === "nodes") && Array.isArray(item.nodes) && item.nodes.length > 0 && item.nodes.every((key) => typeof key === "string") && (item.kind !== "branch" || item.nodes.length === 1);
    return Object.fromEntries(Object.entries(frames).filter(([key, item]) => /^[fx][1-9]\d*$/.test(key) && usable(item)).map(([key, item]) => [key, item && { label: item.label, color: item.color, kind: item.kind, nodes: item.nodes }]));
  }
  function frameSeqOf(seq, frames) {
    const used = Object.keys(frames).filter((key) => key[0] === "x").map((key) => Number(key.slice(1)));
    return Math.max(Number.isInteger(seq) && seq >= 0 ? seq : 0, ...used);
  }
  function detailBaseOf(bases) {
    if (!isRecord2(bases)) return {};
    return Object.fromEntries(Object.entries(bases).filter(([, item]) => isRecord2(item)));
  }
  function nodeEntriesOf(nodes) {
    if (!isRecord2(nodes)) return {};
    const place = layoutOf(nodes);
    const decor = decorOf(nodes);
    return Object.fromEntries(Object.keys(nodes).filter((key) => key in place || key in decor).map((key) => [key, nodes[key] === null ? null : { ...place[key], ...decor[key] }]));
  }
  function framesInDoubtOf(value) {
    if (!isRecord2(value) || !Array.isArray(value.known) || !value.known.every((key) => typeof key === "string" && /^f[1-9]\d*$/.test(key))) return null;
    const sent = Object.fromEntries(Object.entries(framesOf(value.sent)).filter(([key, frame]) => key[0] === "x" && frame));
    const saved = (frames, usable) => Object.fromEntries(Object.entries(framesOf(frames)).filter(([key, frame]) => key[0] === "f" && usable(frame)));
    const went = { nodes: nodeEntriesOf(value.went?.nodes), frames: saved(value.went?.frames, () => true) };
    const was = { nodes: nodeEntriesOf(value.was?.nodes), frames: saved(value.was?.frames, Boolean) };
    for (const key of Object.keys(was.nodes)) if (was.nodes[key] === null) delete was.nodes[key];
    const more = Object.keys(went.nodes).length + Object.keys(went.frames).length > 0;
    if (!Object.keys(sent).length && !more) return null;
    const since = typeof value.since === "string" && !Number.isNaN(Date.parse(value.since)) ? { since: value.since } : {};
    const mark = Number.isInteger(value.mark) && value.mark >= 0 ? { mark: value.mark } : {};
    return { sent, known: value.known, ...since, ...mark, ...more ? { went, was } : {} };
  }
  var COUNTS = ["saved", "failed", "gone", "layoutRejected", "layoutInvalid", "framesRejected", "framesInvalid", "framesFull"];
  function beforeOf(value) {
    if (!isRecord2(value)) return {};
    const usable = ([name, item]) => COUNTS.includes(name) ? Number.isInteger(item) && item > 0 : name === "layout" && item === "saved";
    return Object.fromEntries(Object.entries(value).filter(usable));
  }
  function inDoubtOf(value) {
    if (!isRecord2(value) || !isRecord2(value.created) || !Array.isArray(value.known) || !value.known.every(Number.isInteger)) return null;
    const result = { created: value.created, known: value.known };
    const records = (item) => isRecord2(item) && Object.values(item).every(isRecord2);
    if (records(value.edits) && records(value.was)) Object.assign(result, { edits: value.edits, was: value.was });
    if (Array.isArray(value.deleted) && value.deleted.every((key) => typeof key === "string")) result.deleted = value.deleted;
    const erased = isRecord2(value.erased) && Object.values(value.erased).every((below) => Array.isArray(below) && below.every(Number.isInteger));
    if (erased) result.erased = value.erased;
    if (isRecord2(value.names) && Object.values(value.names).every((name) => typeof name === "string")) result.names = value.names;
    if (typeof value.save === "string" && /^[A-Za-z0-9-]{16,64}$/.test(value.save) && (erased || value.erased === void 0)) result.save = value.save;
    if (typeof value.now === "string" && !Number.isNaN(Date.parse(value.now))) result.now = value.now;
    if (Number.isInteger(value.issue_mark) && value.issue_mark >= 0) result.issue_mark = value.issue_mark;
    if (Number.isInteger(value.user)) result.user = value.user;
    const before = beforeOf(value.before);
    if (Object.keys(before).length) result.before = before;
    const frames = framesInDoubtOf(value.frames);
    if (frames) result.frames = frames;
    return result;
  }
  function saveDraft(storage, id, { overlay, bases = {}, stamp = null, inDoubt = null }) {
    const { edits, created, deleted, seq } = overlay;
    const held = conflictsOf(overlay.held);
    try {
      const layout = layoutOf(overlay.layout);
      const decor = decorOf(overlay.decor);
      const frames = framesOf(overlay.frames);
      const frameSeq = frameSeqOf(overlay.frameSeq, frames);
      const detailBase = detailBaseOf(overlay.detailBase);
      const text = JSON.stringify({
        overlay: { edits, created, deleted, held, layout, decor, frames, frameSeq, detailBase, seq, ...storedDoomed(overlay), ...shelvedOf(overlay) },
        bases,
        stamp,
        inDoubt: inDoubtOf(inDoubt) ?? void 0
      });
      if (!storage) return false;
      try {
        storage.setItem(draftKey(id), text);
      } catch {
        storage.removeItem(draftKey(id));
        storage.setItem(draftKey(id), text);
      }
      return true;
    } catch {
      return false;
    }
  }
  function loadDraft(storage, id) {
    let stored;
    try {
      const raw = storage?.getItem(draftKey(id));
      if (raw == null) return null;
      stored = JSON.parse(raw);
    } catch {
      return null;
    }
    const overlay = stored?.overlay;
    if (!isRecord2(overlay) || !isRecord2(overlay.edits) || !isRecord2(overlay.created) || !Array.isArray(overlay.deleted) || !Number.isInteger(overlay.seq)) return null;
    const frames = framesOf(overlay.frames);
    return {
      overlay: {
        edits: overlay.edits,
        created: overlay.created,
        deleted: overlay.deleted,
        held: conflictsOf(overlay.held),
        layout: layoutOf(overlay.layout),
        decor: decorOf(overlay.decor),
        frames,
        frameSeq: frameSeqOf(overlay.frameSeq, frames),
        detailBase: detailBaseOf(overlay.detailBase),
        seq: overlay.seq,
        ...loadedDoomed(overlay, stored.bases),
        ...shelvedOf(overlay)
      },
      bases: isRecord2(stored.bases) ? stored.bases : {},
      stamp: typeof stored.stamp === "number" ? stored.stamp : null,
      ...inDoubtOf(stored.inDoubt) ? { inDoubt: inDoubtOf(stored.inDoubt) } : {}
    };
  }
  function clearDraft(storage, id) {
    try {
      storage?.removeItem(draftKey(id));
    } catch {
    }
  }

  // frontend/src/state/draftbox.js
  var MOMENT_MS = 300;
  var GIVEN_UP_MS = 5e3;
  var MARK_MS = 24 * 60 * 60 * 1e3;
  var OLD_MS = 30 * 24 * 60 * 60 * 1e3;
  var DROPPED = "-";
  var DONE = "+";
  function createDraftBox({ store, viewId, seen = () => ({ known: [] }), connect = () => null, pause, onTaken = () => {
  }, onDropped = () => {
  } }) {
    let mine = null;
    let bare2 = false;
    let taken = false;
    let channel = null;
    let answers = null;
    const placeOf = (id) => id ? `${viewId}#${id}` : viewId;
    const slotOf = (id) => draftKey(placeOf(id));
    const markKey = (id) => `${slotOf(id)}!`;
    const attempt = (work, fallback) => {
      try {
        return work(store()) ?? fallback;
      } catch {
        return fallback;
      }
    };
    const read = (key) => attempt((storage) => storage.getItem(key), null);
    const load = (id) => loadDraft(store(), placeOf(id));
    const save = (id, draft) => saveDraft(store(), placeOf(id), draft);
    const clear = (id) => clearDraft(store(), placeOf(id));
    const settle2 = () => pause(0);
    const sign = (id, ...words) => attempt((storage) => {
      const text = [Date.now(), ...words].join(" ");
      storage.setItem(markKey(id), text);
      return text;
    }, null);
    function markOf(id) {
      const text = read(markKey(id));
      if (text == null) return null;
      const [at, name, done] = text.split(" ");
      const dropped2 = name === DROPPED;
      const over = dropped2 || done === DONE || Boolean(name && read(slotOf(name)) != null);
      return { at: Number(at), dropped: dropped2, over, fresh: !over && Date.now() - Number(at) < GIVEN_UP_MS };
    }
    const oldKey = `attoWbsTaken:${viewId}`;
    const workIn = ({ overlay }) => JSON.stringify(["edits", "created", "deleted", "layout", "decor", "frames"].map((part) => overlay[part] ?? null));
    const noteOld = (draft) => attempt((storage) => storage.setItem(oldKey, JSON.stringify({ at: Date.now(), work: workIn(draft), created: draft.overlay.created, ...seen() })));
    const unnote = () => attempt((storage) => storage.removeItem(oldKey));
    function withOld(item) {
      const old = item.id === "" && attempt(() => JSON.parse(read(oldKey)), null);
      if (!old || !(Date.now() - old.at < OLD_MS)) return item;
      if (old.work === workIn(item.draft)) return { ...item, known: true };
      const created = Object.fromEntries(Object.entries(old.created).filter(([key]) => key in item.draft.overlay.created));
      if (!Object.keys(created).length) return item;
      const { inDoubt = { known: old.known, ...old.issue_mark == null ? {} : { issue_mark: old.issue_mark } } } = item.draft;
      return { ...item, shared: true, draft: { ...item.draft, inDoubt: { ...inDoubt, created: { ...created, ...inDoubt.created } } } };
    }
    function look() {
      if (mine == null) return "mine";
      const mark = markOf(mine);
      if (mark?.over) clear(mine);
      if (mark?.dropped) return "dropped";
      return mark || !bare2 && attempt((storage) => storage.getItem(slotOf(mine)) == null, false) ? "taken" : "mine";
    }
    function check() {
      if (taken) return true;
      const state = look();
      if (state === "dropped") {
        mine = null;
        onDropped();
      } else if (state === "taken") {
        taken = true;
        onTaken();
      }
      return taken;
    }
    function keep(draft) {
      for (; ; ) {
        if (look() === "dropped") mine = null;
        if (check()) return "taken";
        mine ??= newSaveId();
        bare2 = !save(mine, draft);
        if (look() !== "dropped") return check() ? "taken" : bare2 ? "failed" : "kept";
      }
    }
    function letGo() {
      mine = null;
      bare2 = false;
      taken = false;
    }
    function drop() {
      if (mine != null) clear(mine);
      letGo();
    }
    function others() {
      const prefix = slotOf("");
      const all = attempt((storage) => Array.from({ length: storage.length ?? 0 }, (_, at) => storage.key(at)), []).filter((key) => key?.startsWith(`${prefix}#`));
      for (const key of all.filter((name) => name.endsWith("!"))) {
        const id = key.slice(prefix.length + 1, -1);
        const { at, over } = markOf(id);
        if (over) clear(id);
        if (!(Date.now() - at < MARK_MS) && read(slotOf(id)) == null) attempt((storage) => storage.removeItem(key));
      }
      const ids = all.filter((key) => !key.endsWith("!")).map((key) => key.slice(prefix.length + 1));
      return [...ids, ""].filter((id) => id !== mine).map((id) => ({ id, draft: load(id) })).filter(({ draft }) => draft).map(withOld).sort((a, b) => Boolean(a.shared) - Boolean(b.shared) || (b.draft.stamp ?? 0) - (a.draft.stamp ?? 0));
    }
    function listen(on) {
      if (!on) channel?.close();
      channel = on ? channel ?? connect() : null;
      if (!channel) return;
      const line2 = channel;
      line2.onmessage = ({ data }) => {
        if (data?.asking && mine != null && !taken) line2.postMessage({ mine });
        if (data?.mine) answers?.add(data.mine);
      };
    }
    function living() {
      if (!channel) return null;
      answers = /* @__PURE__ */ new Set();
      channel.postMessage({ asking: true });
      return pause(MOMENT_MS).then(() => answers);
    }
    function finish(id, ...words) {
      const signed = id && sign(id, ...words);
      clear(id);
      if (id && !signed) sign(id, ...words);
      if (!id) attempt((storage) => storage.removeItem(markKey(id)));
    }
    function discard(id) {
      if (load(id) && markOf(id)?.fresh) return pause(MOMENT_MS).then(() => discard(id));
      if (load(id)) finish(id, DROPPED);
      return null;
    }
    async function claim(id) {
      const name = newSaveId();
      for (let begun = null; begun === null || Date.now() - begun > GIVEN_UP_MS / 2; ) {
        if (!load(id) || markOf(id)?.over) return null;
        begun = Date.now();
        const claimed = sign(id, name);
        await pause(MOMENT_MS);
        await settle2();
        if (claimed && read(markKey(id)) !== claimed) return null;
      }
      const found = load(id);
      const draft = found && withOld({ id, draft: found }).draft;
      let kept = draft && save(name, draft);
      finish(id, name, DONE);
      if (!draft) return null;
      if (!kept) kept = save(name, draft);
      if (id === "" && kept) noteOld(draft);
      mine = name;
      bare2 = !kept;
      taken = false;
      return draft;
    }
    return { keep, settle: settle2, check, drop, startOver: drop, letGo, others, living, claim, forget: clear, unnote, discard, listen, get bare() {
      return bare2;
    } };
  }

  // frontend/src/app/drafts.js
  var seenNow = (payload) => ({ known: payload.issues.map((issue) => issue.id), ...payload.issue_mark == null ? {} : { issue_mark: payload.issue_mark } });
  function createDrafts({ state, sidebar, notice, locale, viewId, safeStorage: safeStorage2, focusMap, openPending, revealShown }) {
    let quiet = false;
    let unkept = false;
    let left = [];
    let discarded = false;
    const box = createDraftBox({
      store: safeStorage2,
      viewId,
      seen: () => seenNow(state.controller.payload),
      onTaken: () => showTaken(),
      onDropped: () => keepAgain(),
      connect: () => window.BroadcastChannel ? new window.BroadcastChannel(`attoWbsDraft:${viewId}`) : null,
      pause: (ms) => new Promise((resolve) => {
        window.setTimeout(resolve, ms);
      })
    });
    const timeOf = (draft) => draft.stamp ? new Date(draft.stamp).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "?";
    function stow() {
      const kept = box.keep({ ...state.controller.draft(), stamp: Date.now() });
      if (kept === "failed") tellUnkept();
      else tellKept();
      return kept;
    }
    function tellUnkept() {
      if (unkept) return;
      unkept = true;
      notice.show("draft-unkept", t("draft_unkept"), "info", { closable: true });
    }
    function tellKept() {
      unkept = false;
      notice.hide("draft-unkept");
    }
    function clearOwn() {
      box.drop();
      tellKept();
    }
    function keepDraft() {
      if (state.controller.locked) return true;
      if (box.check()) showTaken();
      else if (state.controller.dirty) return stow() !== "failed";
      else {
        clearOwn();
        if (left.length && !state.controller.busy) void offerDraft(left);
      }
      return true;
    }
    function keepAgain() {
      if (state.controller.locked) discarded = true;
      else if (state.controller.dirty) stow();
    }
    async function sending() {
      stow();
      await box.settle();
      return !box.check();
    }
    function showTaken() {
      if (state.controller.busy || state.controller.locked === "rules.draft_pending") return;
      state.editor?.commit();
      sidebar.flush();
      if (!state.controller.dirty) {
        clearOwn();
        return;
      }
      state.controller.hold("rules.draft_taken");
      notice.show("draft-taken", t("draft_taken"), "info", {
        rank: 1,
        actions: [
          { name: "drop-here", label: t("draft_drop_here"), onClick: () => {
            quiet = true;
            window.location.reload();
          } },
          { name: "keep-here", label: t("draft_keep_here"), onClick: () => {
            notice.hide("draft-taken");
            box.startOver();
            state.controller.release();
            keepDraft();
            focusMap();
          } }
        ]
      });
    }
    function reloadPage() {
      state.editor?.commit();
      sidebar.flush();
      quiet = keepDraft() && !state.editor?.dirty && !sidebar.dirty;
      window.location.reload();
    }
    const inDoubt = ({ inDoubt: doubt }) => Boolean(doubt) && (!isEmpty({ edits: {}, deleted: [], ...doubt }) || Boolean(doubt.frames));
    const worthIt = (draft) => !isEmpty(draft.overlay) || inDoubt(draft) || ["layout", "decor", "frames"].some((part) => Object.keys(draft.overlay[part] ?? {}).length > 0);
    async function offerDraft(among = null) {
      if (state.controller.locked) return;
      left = [];
      const all = box.others().filter(({ draft }) => worthIt(draft));
      for (const { id, draft } of all.filter(({ known }) => known)) {
        box.forget(id);
        notice.show("draft-known", t("draft_known", { time: timeOf(draft) }), "info", { closable: true });
      }
      const found = all.filter(({ id, known }) => !known && (!among || among.includes(id)));
      if (!found.length) return;
      state.controller.hold("rules.draft_pending");
      const asked = box.living();
      const open = asked && await asked;
      const [first, ...rest] = found.filter(({ id }) => !open?.has(id));
      if (first) {
        left = rest.map(({ id }) => id);
        offer(first);
        return;
      }
      state.controller.release();
      if (!among) notice.show("draft-elsewhere", t("draft_elsewhere", { time: timeOf(found[0].draft) }), "info", { closable: true });
    }
    function offer({ id, draft, shared = false }, reason = null) {
      let restoring = false;
      let discarding = false;
      function next() {
        notice.hide("draft");
        state.controller.release();
        focusMap();
        return offerDraft(left);
      }
      function discard() {
        if (id == null) {
          clearOwn();
          box.unnote();
        }
        const waiting = id == null ? null : box.discard(id);
        return waiting ? waiting.then(next) : next();
      }
      function gone() {
        box.letGo();
        notice.show("draft-stale", t("draft_gone"), "info", { closable: true });
        return next();
      }
      const mineNow = () => box.check() || discarded ? null : draft;
      async function restore() {
        if (restoring) return;
        restoring = true;
        const mine = id == null ? mineNow() : await box.claim(id);
        if (!mine) {
          await gone();
          return;
        }
        if (id != null) discarded = false;
        if (box.bare) tellUnkept();
        const restored = discarding ? null : await state.controller.restoreDraftSettled(mine);
        if (restored === null) {
          id = null;
          if (discarding) await discard();
          else offer({ id, draft: mine }, state.controller.lookError?.kind ?? "failed");
          return;
        }
        notice.hide("draft");
        revealShown();
        focusMap();
        await tellRestored();
      }
      const text = reason ? t(`draft_restore_${["busy", "auth", "stopped"].includes(reason) ? reason : "failed"}`) : [
        t(inDoubt(draft) && !shared ? "draft_offer_in_doubt" : "draft_offer", { time: timeOf(draft) }),
        // Ein Tab mit einer Fassung von damals weiß nichts vom Übernehmen; speichern lässt ihn der Server nicht mehr.
        ...id === "" ? [t(shared ? "draft_offer_shared" : "draft_offer_old")] : []
      ].join(" ");
      notice.show("draft", text, "info", {
        rank: 1,
        actions: [
          { name: "restore", label: t("draft_restore"), onClick: restore },
          ...reason ? [{ name: "restore-open", label: t("draft_restore_open"), onClick: () => {
            if (restoring) return null;
            if (!mineNow()) return gone();
            notice.hide("draft");
            state.controller.restoreDraftOpen(draft);
            focusMap();
            notice.show("draft-doubt", t("draft_open"), "info", { closable: true });
            return null;
          } }] : [],
          { name: "discard-draft", label: t("draft_discard"), onClick: () => {
            if (!restoring) return discard();
            discarding = true;
            state.controller.stopWaiting();
            return null;
          } }
        ]
      });
    }
    async function tellRestored() {
      const { answer } = state.controller.lastLook;
      const listed2 = state.controller.pending().some((change) => change.held);
      const result = answer ? describeSaved(answer, { reasons: listed2, t }).join(" ") : "";
      const news = answer && (result ? t(answer.lost ? "draft_answered_partly" : "draft_answered", { result }) : t("draft_void"));
      if (!await state.controller.lookUp()) {
        notice.show("draft-doubt", t(state.controller.lookError?.kind === "auth" ? "draft_in_doubt_auth" : "draft_in_doubt"), "info", { closable: true });
      }
      if (state.controller.dirty) {
        if (news) notice.show("draft-stale", news, "info", { closable: true });
        if (listed2) openPending();
        return;
      }
      clearOwn();
      if (answer) {
        const clean2 = allWell(answer);
        notice.show("draft-stale", `${news} ${t("draft_nothing_left")}`, "info", { timeout: clean2 ? SUCCESS_NOTICE_MS : 0, closable: !clean2 });
      } else {
        const look = state.controller.lastLook;
        notice.show("draft-stale", t(look.unsure ? "draft_stale_unsure" : look.noted ? "draft_stale_noted" : "draft_stale"), "info", { timeout: SUCCESS_NOTICE_MS });
      }
      await offerDraft(left);
    }
    window.addEventListener("beforeunload", (event) => {
      if (quiet || !state.controller?.dirty && !state.editor?.dirty && !sidebar.dirty) return;
      event.preventDefault();
      event.returnValue = "";
    });
    window.addEventListener("pagehide", () => {
      state.controller?.setAway(true);
      box.listen(false);
    });
    window.addEventListener("pageshow", () => {
      quiet = false;
      box.listen(true);
      state.controller?.setAway(false);
      if (state.controller) box.check();
    });
    box.listen(true);
    window.addEventListener("storage", () => {
      if (state.controller) box.check();
    });
    return { keepDraft, sending, offerDraft, reloadPage };
  }

  // frontend/src/layout/mindmap.js
  var H_GAP = 48;
  var V_GAP = 10;
  var COLUMN_GAP = 12;
  var BLOCK_PAD = 14;
  function layoutMindmap({ rootKey, childrenOf, sizeOf, entryOf, weightOf: weightOf2 = null, wrapOf = null, padOf = null }) {
    const stacked = /* @__PURE__ */ new Map();
    const loose = /* @__PURE__ */ new Map();
    const posOf = /* @__PURE__ */ new Map();
    const order = [];
    const pending2 = [rootKey];
    while (pending2.length) {
      const key = pending2.pop();
      order.push(key);
      const list = childrenOf(key) || [];
      const inStack = [];
      const free = [];
      for (const child of list) {
        const pos = freePos(entryOf(child));
        if (pos) {
          posOf.set(child, pos);
          free.push(child);
        } else {
          inStack.push(child);
        }
      }
      stacked.set(key, inStack);
      loose.set(key, free);
      for (let i = list.length - 1; i >= 0; i--) pending2.push(list[i]);
    }
    const size = /* @__PURE__ */ new Map();
    const treeHeight = /* @__PURE__ */ new Map();
    const up = /* @__PURE__ */ new Map();
    const NO_PAD = { top: 0, bottom: 0 };
    const pads = /* @__PURE__ */ new Map();
    const padFor = (key) => {
      if (!padOf || key === rootKey) return NO_PAD;
      let pad = pads.get(key);
      if (!pad) {
        const given = padOf(key);
        pad = given ? { top: Math.max(0, Number(given.top) || 0), bottom: Math.max(0, Number(given.bottom) || 0) } : NO_PAD;
        pads.set(key, pad);
      }
      return pad;
    };
    const heightOf = (list) => {
      let sum = list.length > 1 ? V_GAP * (list.length - 1) : 0;
      for (const key of list) sum += treeHeight.get(key);
      return sum;
    };
    const skewOf = (key) => 2 * up.get(key) - treeHeight.get(key);
    const anchorOf = (list) => {
      if (!list.length) return 0;
      const over = Math.max(0, skewOf(list[0]));
      const under = Math.max(0, -skewOf(list[list.length - 1]));
      return (heightOf(list) + over - under) / 2;
    };
    const blocks = /* @__PURE__ */ new Map();
    const blockOf = (key) => {
      const rows = key === rootKey ? 0 : Math.floor(Number(wrapOf?.(key)) || 0);
      const list = stacked.get(key);
      if (rows < 1 || !list.length) return null;
      if (list.some((child) => stacked.get(child).length || loose.get(child).length)) return null;
      const columns = [];
      for (let at = 0; at < list.length; at += rows) {
        const keys = list.slice(at, at + rows);
        let w = 0;
        let h = V_GAP * (keys.length - 1);
        for (const child of keys) {
          w = Math.max(w, size.get(child).w);
          h += size.get(child).h;
        }
        columns.push({ keys, w, h });
      }
      return { columns, h: Math.max(...columns.map((column) => column.h)) };
    };
    for (let i = order.length - 1; i >= 0; i--) {
      const key = order[i];
      const own = sizeOf(key);
      size.set(key, own);
      const block = blockOf(key);
      if (block) blocks.set(key, block);
      const pad = padFor(key);
      const below = block ? block.h + 2 * BLOCK_PAD : heightOf(stacked.get(key));
      const anchor = block ? below / 2 : anchorOf(stacked.get(key));
      const above = Math.max(own.h / 2, anchor) + pad.top;
      up.set(key, above);
      treeHeight.set(key, above + Math.max(own.h / 2, below - anchor) + pad.bottom);
    }
    const weigh = weightOf2 ?? ((key) => treeHeight.get(key) + V_GAP);
    const sideOf = /* @__PURE__ */ new Map();
    const unsided = [];
    const load = { R: 0, L: 0 };
    for (const key of stacked.get(rootKey)) {
      const side = entryOf(key)?.side;
      if (side === "R" || side === "L") {
        sideOf.set(key, side);
        load[side] += weigh(key);
      } else {
        unsided.push(key);
      }
    }
    if (unsided.length) {
      const weights = unsided.map(weigh);
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let best = unsided.length;
      let bestDiff = Math.abs(load.R + total - load.L);
      let above = total;
      for (let count = unsided.length - 1; count >= 0; count--) {
        above -= weights[count];
        const diff = Math.abs(load.R + above - (load.L + total - above));
        if (diff < bestDiff) {
          best = count;
          bestDiff = diff;
        }
      }
      unsided.forEach((key, index) => sideOf.set(key, index < best ? "R" : "L"));
    }
    const right = stacked.get(rootKey).filter((key) => sideOf.get(key) === "R");
    const left = stacked.get(rootKey).filter((key) => sideOf.get(key) === "L");
    const boxes = /* @__PURE__ */ new Map();
    const links = [];
    const rootSize = size.get(rootKey);
    const rootBox = { x: -rootSize.w / 2, y: -rootSize.h / 2, w: rootSize.w, h: rootSize.h, dir: 0 };
    boxes.set(rootKey, rootBox);
    const todo = [];
    const stackChildren = (parentKey, list, edge, centerY, dir) => {
      let y = centerY - anchorOf(list);
      for (const key of list) {
        links.push({ from: parentKey, to: key });
        todo.push({ key, edge, centerY: y + up.get(key), dir, free: false });
        y += treeHeight.get(key) + V_GAP;
      }
    };
    const placeBlock = (parentKey, block, edge, centerY, dir) => {
      let at = edge;
      block.columns.forEach((column, index) => {
        let y = centerY - block.h / 2;
        for (const key of column.keys) {
          const own = size.get(key);
          boxes.set(key, { x: dir > 0 ? at : at - own.w, y, w: own.w, h: own.h, dir, col: index });
          if (index === 0) links.push({ from: parentKey, to: key });
          y += own.h + V_GAP;
        }
        at += dir * (column.w + COLUMN_GAP);
      });
    };
    const placeLoose = (parentKey, parentBox, centerY, dirOf) => {
      for (const key of loose.get(parentKey)) {
        const [along, dy] = posOf.get(key);
        const dir = dirOf(key);
        const edge = dir > 0 ? parentBox.x + parentBox.w + along : parentBox.x - along;
        links.push({ from: parentKey, to: key });
        todo.push({ key, edge, centerY: centerY + dy, dir, free: true });
      }
    };
    stackChildren(rootKey, right, rootBox.x + rootBox.w + H_GAP, 0, 1);
    stackChildren(rootKey, left, rootBox.x - H_GAP, 0, -1);
    placeLoose(rootKey, rootBox, 0, (key) => entryOf(key)?.side === "L" ? -1 : 1);
    while (todo.length) {
      const { key, edge, centerY, dir, free } = todo.pop();
      const own = size.get(key);
      const box = { x: dir > 0 ? edge : edge - own.w, y: centerY - own.h / 2, w: own.w, h: own.h, dir };
      if (free) box.free = true;
      boxes.set(key, box);
      const childEdge = dir > 0 ? box.x + box.w + H_GAP : box.x - H_GAP;
      const block = blocks.get(key);
      if (block) placeBlock(key, block, childEdge, centerY, dir);
      else stackChildren(key, stacked.get(key), childEdge, centerY, dir);
      placeLoose(key, box, centerY, () => dir);
    }
    return { boxes, links, bounds: boundsOf(boxes) };
  }
  function boundsOf(boxes) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const box of boxes.values()) {
      if (box.x < left) left = box.x;
      if (box.y < top) top = box.y;
      if (box.x + box.w > right) right = box.x + box.w;
      if (box.y + box.h > bottom) bottom = box.y + box.h;
    }
    return { x: left, y: top, w: right - left, h: bottom - top };
  }
  function posFor(parentBox, box, dir) {
    const along = dir > 0 ? box.x - (parentBox.x + parentBox.w) : parentBox.x - (box.x + box.w);
    const dy = box.y + box.h / 2 - (parentBox.y + parentBox.h / 2);
    return [Math.round(along), Math.round(dy)];
  }

  // frontend/src/ui/dialog.js
  var counter2 = 0;
  function openDialog({ parent = document.body, name = "", title, body = [], confirm, cancel, read, none }) {
    counter2 += 1;
    const titleId = `wbs-dialog-title-${counter2}`;
    const ok = el("button", { type: "submit", name: "confirm", class: "wbs-primary", text: confirm });
    const no4 = el("button", { type: "button", name: "cancel", text: cancel });
    const form = el("form", { method: "dialog" }, [...body, el("div", { class: "wbs-dialog-buttons" }, [no4, ok])]);
    const dialog = el("dialog", { class: name ? `wbs-dialog ${name}` : "wbs-dialog", "aria-labelledby": titleId }, [
      el("h3", { id: titleId, text: title }),
      form
    ]);
    let result = none;
    const closed = new Promise((resolve) => {
      form.addEventListener("submit", () => {
        result = read(form);
      });
      no4.addEventListener("click", () => dialog.close());
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(result);
      });
    });
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    parent.append(dialog);
    dialog.showModal();
    ok.focus();
    return { closed, form, ok };
  }
  function confirmDialog({ parent = document.body, title, lines = [], confirm, cancel }) {
    return openDialog({
      parent,
      title,
      confirm,
      cancel,
      body: lines.map((line2) => Array.isArray(line2) ? el("ul", {}, line2.map((item) => el("li", { text: item }))) : el("p", { text: line2 })),
      read: () => true,
      none: false
    }).closed;
  }

  // frontend/src/app/drop.js
  function createDrop({
    state,
    container,
    notice,
    focusMap,
    dragKeys,
    dragTop,
    drawnChildren,
    groupAt,
    computeLayout,
    describeValue,
    describeSet,
    applyValue,
    applySet
  }) {
    let toldUnsaved = false;
    let dragScope = null;
    function canDrag2(key) {
      if (!state.controller || !state.mapView || key === state.mapView.rootKey) return false;
      return state.groupBy ? state.mapView.node(key)?.kind === "issue" : state.controller.can.arrange(key).ok;
    }
    function dragCount(key, where) {
      if (where.kind === "value" || state.groupBy && where.kind === "node") return dragKeys(key).length;
      return where.kind === "free" ? 1 : dragTop(key).length;
    }
    function dragSlot(key, point) {
      if (!state.lastLayout || state.groupBy) return null;
      const { tree } = state.controller;
      if (dragScope?.key !== key || dragScope.tree !== tree) {
        const exclude = /* @__PURE__ */ new Set();
        for (const item of dragKeys(key)) {
          exclude.add(item);
          for (const below of descendants(tree, item)) exclude.add(below);
        }
        dragScope = { key, tree, exclude };
      }
      return slotAt(state.lastLayout.boxes, drawnChildren, point, { exclude: dragScope.exclude, gap: V_GAP });
    }
    const freeOver = (key, over) => !state.groupBy && isDescendant(state.controller.tree, over, key);
    function describeDrop(dragged, where) {
      if (where.kind === "value") return describeValue(where.value, dragged);
      if (state.groupBy) {
        const group = where.kind === "node" ? groupAt(where.target) : null;
        if (!group) return { ok: false, text: t(GROUPED.reason) };
        return describeSet(group.data.field, group.data.value, group.data.value == null ? null : group.data.name, dragged);
      }
      if (where.kind === "free") return { ok: true, text: t("drop_free") };
      const top = dragTop(dragged);
      if (top.length > 1) return describeDropMany(top, where);
      const key = top[0] ?? dragged;
      const node = state.controller.tree.nodes.get(key);
      const targetKey = where.kind === "slot" ? where.parent : where.target;
      if (where.kind === "slot" && node.parent === targetKey) return { ok: true, text: t("drop_insert") };
      if (node.kind === "project") return { ok: false, text: t("drop_project_fixed") };
      const verdict = state.controller.can.move(key, targetKey);
      if (!verdict.ok) return { ok: false, text: t(verdict.reason) };
      const target = state.controller.tree.nodes.get(targetKey);
      let text = t(target.kind === "issue" ? "drop_child" : "drop_top", { target: titleOf(target) });
      if (where.kind === "slot") text = t("drop_insert_under", { text });
      const change = state.controller.projectSwitch(key, targetKey);
      return { ok: true, text: change ? t("drop_switch", { text, project: projectName(state.controller.payload, change.to) }) : text };
    }
    function describeDropMany(keys, where) {
      const targetKey = where.kind === "slot" ? where.parent : where.target;
      const count = keys.length;
      const verdict = state.controller.can.moveMany(keys, targetKey);
      if (!verdict.ok) {
        if (where.kind === "slot" && verdict.reason === "rules.same_parent") return { ok: true, text: t("drop_insert_many", { count }) };
        return { ok: false, text: t(verdict.reason) };
      }
      const target = state.controller.tree.nodes.get(targetKey);
      let text = t(target.kind === "issue" ? "drop_child_many" : "drop_top_many", { count, target: titleOf(target) });
      if (where.kind === "slot") text = t("drop_insert_under", { text });
      const change = state.controller.projectSwitchMany(keys, targetKey);
      return { ok: true, text: change ? t("drop_switch_many", { text, project: projectName(state.controller.payload, change.to) }) : text };
    }
    async function askSwitch(change, first) {
      if (!change || change.existing === 0) return true;
      return confirmDialog({
        parent: container,
        title: t("switch_title"),
        lines: [
          first(change),
          t("switch_effects"),
          [t("switch_version"), t("switch_tracker"), t("switch_relations"), t("switch_time")],
          t("switch_when")
        ],
        confirm: t("switch_confirm"),
        cancel: t("cancel")
      });
    }
    async function confirmSwitchMany(keys, targetKey) {
      return askSwitch(
        state.controller.projectSwitchMany(keys, targetKey),
        (change) => t(change.issues.length === 1 ? "switch_count_one" : "switch_count", { count: change.issues.length, to: projectName(state.controller.payload, change.to) })
      );
    }
    async function confirmSwitch(key, targetKey) {
      return askSwitch(state.controller.projectSwitch(key, targetKey), (change) => {
        const carried = change.issues.length - 1;
        const which = carried === 0 ? "switch_one" : carried === 1 ? "switch_with_one" : "switch_many";
        return t(which, { subject: state.controller.tree.nodes.get(key).data.subject || "", count: carried, from: projectName(state.controller.payload, change.from), to: projectName(state.controller.payload, change.to) });
      });
    }
    function currentSides() {
      const sides = {};
      for (const key of state.mapView.kidsOf(state.mapView.rootKey)) {
        const box = state.lastLayout.boxes.get(key);
        if (box) sides[key] = box.dir < 0 ? "L" : "R";
      }
      return sides;
    }
    function sideArgs(parentKey, side, keys) {
      if (parentKey !== state.mapView.rootKey) return { side: null, sides: null };
      if (state.focusKey == null) return { side, sides: currentSides() };
      state.focusSides = new Map(Object.entries(currentSides()));
      for (const key of keys) state.focusSides.set(key, side);
      return { side: null, sides: null };
    }
    function arranged(done) {
      if (!done || state.controller.canSaveLayout || toldUnsaved) return;
      toldUnsaved = true;
      notice.show("layout-unsaved", t("layout_not_saved"), "info", { closable: true });
    }
    function placeFree(key, box) {
      const { tree } = state.controller;
      const parentKey = tree.nodes.get(key).parent;
      const main = parentKey === state.mapView.rootKey;
      let parentBox = state.lastLayout.boxes.get(parentKey);
      if (!parentBox) return;
      let side = null;
      if (main) {
        side = box.x + box.w / 2 < parentBox.x + parentBox.w / 2 ? "L" : "R";
      } else if (!state.lastLayout.boxes.get(key)?.free) {
        const trial = computeLayout((item) => state.lastCards.get(item), (item) => item === key ? { pos: [0, 0] } : state.controller.layoutEntry(item));
        parentBox = trial.boxes.get(parentKey) ?? parentBox;
      }
      const dir = main ? side === "L" ? -1 : 1 : parentBox.dir;
      const pos = posFor(parentBox, box, dir);
      if (!state.controller.isSelected(key)) state.controller.select(key);
      const done = state.controller.place(key, { pos, ...sideArgs(parentKey, side, [key]) });
      arranged(done);
      if (done && pos.some((value) => Math.abs(value) > MAX_OFFSET)) {
        notice.show("layout-far", t("layout_too_far"), "info", { timeout: SUCCESS_NOTICE_MS, closable: true });
      }
    }
    async function dropNode(dragged, where) {
      if (where.kind === "value") {
        applyValue(where.value, dragged);
        return;
      }
      if (state.groupBy) {
        const group = where.kind === "node" ? groupAt(where.target) : null;
        if (group) applySet(group.data.field, group.data.value, dragged);
        return;
      }
      if (where.kind === "free") {
        placeFree(dragged, where.box);
        focusMap();
        return;
      }
      const targetKey = where.kind === "slot" ? where.parent : where.target;
      const top = dragTop(dragged);
      if (top.length > 1) {
        if (await confirmSwitchMany(top, targetKey)) {
          if (where.kind === "slot") {
            const side = targetKey === state.mapView.rootKey ? where.dir < 0 ? "L" : "R" : null;
            arranged(state.controller.insertMany(top, targetKey, where.before, sideArgs(targetKey, side, top)) > 0);
          } else {
            state.controller.moveMany(top, targetKey);
          }
        }
        focusMap();
        return;
      }
      const key = top[0] ?? dragged;
      const moves = state.controller.tree.nodes.get(key).parent !== targetKey;
      if (moves && !await confirmSwitch(key, targetKey)) {
        focusMap();
        return;
      }
      if (where.kind === "slot") {
        const side = targetKey === state.mapView.rootKey ? where.dir < 0 ? "L" : "R" : null;
        arranged(state.controller.insert(key, targetKey, where.before, sideArgs(targetKey, side, [key])));
      } else {
        state.controller.move(key, targetKey);
      }
      focusMap();
    }
    function resetPosition2() {
      if (state.controller?.selection) state.controller.resetPosition(state.controller.selection);
      focusMap();
    }
    async function resetWholeLayout() {
      if (!state.controller?.can.resetLayout().ok) return;
      const confirmed = await confirmDialog({
        parent: container,
        title: t("reset_layout_title"),
        lines: [t("reset_layout_text"), t("reset_layout_keeps"), t(state.controller.canSaveLayout ? "reset_layout_shared" : "reset_layout_private")],
        confirm: t("reset_layout"),
        cancel: t("cancel")
      });
      if (confirmed) state.controller.resetLayout();
      focusMap();
    }
    return {
      canDrag: canDrag2,
      dragCount,
      dragSlot,
      freeOver,
      describeDrop,
      dropNode,
      confirmSwitch,
      confirmSwitchMany,
      arranged,
      resetPosition: resetPosition2,
      resetWholeLayout
    };
  }

  // frontend/src/model/hints.js
  function emptyHint({ total, shown, canEdit, focused, rootCollapsed, grouped, onlyHits, queryState, filterSays = false }) {
    if (total <= 1) return canEdit ? "empty_editable" : "empty";
    if (shown !== 1 || focused || rootCollapsed && !grouped) return null;
    if (onlyHits) return queryState === "idle" && !filterSays ? "filter_empty" : null;
    return "all_closed";
  }
  function closedFilterHint({ status, showClosed, closedLoaded }) {
    if (status !== "closed") return null;
    if (!closedLoaded) return "filter.closed_unloaded";
    return showClosed ? null : "filter.closed_hidden";
  }
  function limitHint(payload) {
    if (payload.truncated) return { key: "truncated", vars: { count: payload.issues.length } };
    return payload.closed_excluded ? { key: "closed_excluded", vars: {} } : null;
  }
  function createKeyVerdict({ sibling, selected, many, grouped, busy, mayCreate, atFocusRoot, verdict }) {
    if (!selected) return null;
    if (!mayCreate && !sibling) return null;
    if (many) return { ok: false, reason: "rules.many_selected" };
    if (grouped) return { ok: false, reason: "rules.grouped" };
    if (busy) return { ok: false, reason: "rules.busy" };
    if (sibling && atFocusRoot) return { ok: false, reason: "rules.focus_root" };
    return verdict ?? { ok: true };
  }
  function showsClosedForFilter({ status, before, showClosed, closedLoaded }) {
    return status === "closed" && before !== "closed" && !showClosed && Boolean(closedLoaded);
  }

  // frontend/src/ui/editor.js
  function openEditor({ stage, rect, offsetX = 0, zoom = 1, value = "", label, maxLength = 255, onCommit, onCancel }) {
    const input = el("input", { class: "wbs-editor", type: "text", maxlength: maxLength, "aria-label": label, autocomplete: "off" });
    input.value = value;
    function place(at) {
      const origin = stage.getBoundingClientRect();
      const scale = Math.min(1.4, Math.max(0.85, at.zoom));
      const left = Math.max(4, at.rect.left - origin.left + at.offsetX - 4);
      Object.assign(input.style, {
        left: `${left}px`,
        top: `${at.rect.top - origin.top + at.rect.height / 2}px`,
        width: `${Math.max(120, Math.min(origin.width - left - 4, Math.max(220, at.rect.width - at.offsetX + 12)))}px`,
        fontSize: `${13 * scale}px`
      });
    }
    place({ rect, offsetX, zoom });
    let done = false;
    const finish = (callback, via) => {
      if (done) return;
      done = true;
      const text = input.value;
      input.remove();
      callback?.(text, via);
    };
    input.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") return;
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        finish(onCommit, "key");
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(onCancel, "key");
      } else if (event.key === "Tab") {
        event.preventDefault();
        finish(onCommit, "key");
      }
    });
    input.addEventListener("blur", () => finish(onCommit, "blur"));
    for (const type of ["pointerdown", "click", "dblclick", "wheel"]) {
      input.addEventListener(type, (event) => event.stopPropagation());
    }
    stage.append(input);
    input.focus({ preventScroll: true });
    input.select();
    return {
      place,
      close: () => finish(null),
      commit: () => finish(onCommit, "blur"),
      get dirty() {
        return !done && input.value !== value;
      }
    };
  }

  // frontend/src/app/editing.js
  function createEditing({ state, stage, scene, viewport, notice, focusMap, covered, arranged, manySelected }) {
    let editingKey = null;
    let editingFrame = null;
    function createFrame(kind, keys) {
      const key = state.controller.addFrame({ kind, nodes: keys });
      arranged(key != null);
      if (key != null) startFrameRename(key);
    }
    function frameEditorPlace(key) {
      const rect = scene.frameLabelRect(key);
      return rect ? { rect, zoom: viewport.get().zoom, offsetX: 0 } : null;
    }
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
        if (via === "key") focusMap();
      };
      editingFrame = key;
      state.editor = openEditor({
        stage,
        value: frame.label,
        ...frameEditorPlace(key),
        label: t("frame.label"),
        maxLength: MAX_LABEL,
        onCommit: done(true),
        onCancel: done(false)
      });
      return true;
    }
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
        verdict: key ? asSibling ? state.controller.can.sibling(key) : state.controller.can.child(key) : null
      });
      if (!verdict) return false;
      if (verdict.ok) return startCreate(key, asSibling);
      const text = asSibling ? t(verdict.reason) : `${t(verdict.reason)} ${t("tab_out")}`;
      notice.show("refused", text, "info", { timeout: SUCCESS_NOTICE_MS, closable: true });
      return true;
    }
    function startCreate(key, asSibling) {
      if (!state.controller || !key) return false;
      if (asSibling && key === state.focusKey) return false;
      state.editor?.commit();
      const created = asSibling ? state.controller.beginSibling(key) : state.controller.beginCreate(key);
      if (!created) return false;
      const opened = editSubject(created, "", (text) => state.controller.commitCreate(text), () => state.controller.cancelCreate());
      if (!opened) state.controller.cancelCreate();
      return opened;
    }
    function startRename(key = state.controller?.selection) {
      if (!state.controller || !key || !state.controller.can.rename(key).ok) return false;
      state.editor?.commit();
      const subject = state.controller.tree.nodes.get(key).data.subject || "";
      return editSubject(key, subject, (text) => state.controller.rename(key, text), () => {
      });
    }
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
    function editSubject(key, value, onCommit, onCancel) {
      const rect = scene.rectOf(key);
      if (!rect) return false;
      viewport.reveal({ left: rect.left, right: Math.max(rect.right, rect.left + 280), top: rect.top, bottom: rect.bottom }, 24, covered());
      const done = (callback) => (text, via) => {
        state.editor = null;
        editingKey = null;
        callback(text);
        if (via === "key") focusMap();
      };
      editingKey = key;
      state.editor = openEditor({
        stage,
        value,
        ...editorPlace(key),
        label: t("subject_label"),
        onCommit: done(onCommit),
        onCancel: done(onCancel)
      });
      return true;
    }
    function createByButton(asSibling) {
      if (asSibling) return startCreate(state.controller?.selection, true);
      return state.controller && startCreate(state.controller.selection ?? state.mapView?.rootKey ?? state.controller.tree.rootKey, false);
    }
    return { startCreate, createByKey, createByButton, startRename, createFrame, startFrameRename, placeEditor };
  }

  // frontend/src/export/files.js
  var FONT_WAIT = 120;
  function release(canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
  function rasterize(svgText, width, height) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = async () => {
        const canvas = document.createElement("canvas");
        try {
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("canvas");
          const draw = () => {
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, width, height);
            context.drawImage(image, 0, 0, width, height);
          };
          draw();
          if (svgText.includes("@font-face")) {
            await image.decode?.().catch(() => {
            });
            await new Promise((done) => {
              setTimeout(done, FONT_WAIT);
            });
            draw();
          }
          canvas.toBlob((blob) => {
            release(canvas);
            if (blob) resolve(blob);
            else reject(new Error("png"));
          }, "image/png");
        } catch (error) {
          release(canvas);
          reject(error);
        }
      };
      image.onerror = () => reject(new Error("image"));
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
    });
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3e4);
  }

  // frontend/src/export/fonts.js
  var SVG_NS = "http://www.w3.org/2000/svg";
  var bare = (family) => String(family ?? "").trim().replace(/^["']|["']$/g, "").trim();
  var sameName = (a, b) => bare(a).toLowerCase() === bare(b).toLowerCase();
  var upright = (style) => !/italic|oblique/i.test(String(style ?? ""));
  function weightOf(value) {
    const text = String(value ?? "").trim().toLowerCase();
    if (text === "bold") return 700;
    const number = parseFloat(text);
    return Number.isFinite(number) ? number : 400;
  }
  function parseSrc(src, base) {
    const found = [];
    const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)(?:\s*format\(\s*["']?([\w-]+)["']?\s*\))?/gi;
    for (const match of String(src ?? "").matchAll(pattern)) {
      const raw = match[1] ?? match[2] ?? match[3];
      if (!raw) continue;
      try {
        found.push({ url: raw.startsWith("data:") ? raw : new URL(raw, base).href, format: match[4]?.toLowerCase() ?? null });
      } catch {
      }
    }
    return found.find((item) => item.format === "woff2") ?? found[0] ?? null;
  }
  function pageFaces(doc = document) {
    const faces = [];
    const visit = (rules, base) => {
      for (const rule of rules) {
        if (rule.type === 5 || rule.constructor?.name === "CSSFontFaceRule") {
          const source = parseSrc(rule.style.getPropertyValue("src"), base);
          const family = bare(rule.style.getPropertyValue("font-family"));
          if (source && family) {
            faces.push({
              family,
              weight: rule.style.getPropertyValue("font-weight") || "400",
              style: rule.style.getPropertyValue("font-style") || "normal",
              ...source
            });
          }
        } else if (rule.styleSheet) {
          try {
            visit(rule.styleSheet.cssRules, rule.styleSheet.href ?? base);
          } catch {
          }
        } else if (rule.type !== 1 && rule.cssRules) {
          visit(rule.cssRules, base);
        }
      }
    };
    for (const sheet of doc.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      visit(rules, sheet.href ?? doc.baseURI);
    }
    return faces;
  }
  function usedFonts(svg) {
    const inherited = (element, name, fallback) => {
      for (let at = element; at?.getAttribute; at = at.parentNode) {
        const value = at.getAttribute(name);
        if (value) return value;
      }
      return fallback;
    };
    const seen = /* @__PURE__ */ new Map();
    for (const text of svg.querySelectorAll("text")) {
      if (!text.textContent.trim()) continue;
      const use = { families: inherited(text, "font-family", ""), weight: inherited(text, "font-weight", "400"), style: inherited(text, "font-style", "normal") };
      seen.set(`${use.families}|${use.weight}|${use.style}`, use);
    }
    return [...seen.values()];
  }
  function neededFaces(faces, used) {
    const picked = [];
    for (const use of used) {
      const family = String(use.families ?? "").split(",").find((name) => faces.some((face) => sameName(face.family, name)));
      if (!family) continue;
      const candidates = faces.filter((face) => sameName(face.family, family));
      const sameStyle = candidates.filter((face) => upright(face.style) === upright(use.style));
      const wanted = weightOf(use.weight);
      const distance = (face) => {
        const [low, high = low] = String(face.weight).trim().split(/\s+/).map(weightOf);
        return wanted < low ? low - wanted : wanted > high ? wanted - high : 0;
      };
      let best = null;
      for (const face of sameStyle.length ? sameStyle : candidates) {
        if (!best || distance(face) < distance(best)) best = face;
      }
      if (best && !picked.includes(best)) picked.push(best);
    }
    return picked;
  }
  function fontFaceCss(faces) {
    return faces.map((face) => `@font-face{font-family:"${String(face.family).replace(/["\\]/g, "\\$&")}";src:url("${face.data}")${face.format ? ` format("${face.format}")` : ""};font-weight:${face.weight};font-style:${face.style};}`).join("");
  }
  var loaded = /* @__PURE__ */ new Map();
  var PATIENCE = 8e3;
  function asDataUrl(url, fetchImpl, patience) {
    if (url.startsWith("data:")) return Promise.resolve(url);
    if (!loaded.has(url)) {
      const abort = new AbortController();
      let timer;
      const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(new Error("timeout"));
        }, patience);
      });
      const fetched = fetchImpl(url, { credentials: "same-origin", signal: abort.signal }).then((response) => response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))).then((blob) => new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      }));
      loaded.set(url, Promise.race([fetched, late]).catch(() => {
        loaded.delete(url);
        return null;
      }).finally(() => clearTimeout(timer)));
    }
    return loaded.get(url);
  }
  async function embedFonts(svg, doc = document, fetchImpl = globalThis.fetch, { patience = PATIENCE } = {}) {
    const faces = neededFaces(pageFaces(doc), usedFonts(svg));
    const ready = (await Promise.all(faces.map(async (face) => ({ ...face, data: await asDataUrl(face.url, fetchImpl, patience) })))).filter((face) => face.data);
    if (!ready.length) return 0;
    const style = doc.createElementNS(SVG_NS, "style");
    style.textContent = fontFaceCss(ready);
    svg.insertBefore(style, svg.firstChild);
    return ready.length;
  }

  // frontend/src/export/geometry.js
  var MARGIN = 24;
  var MAX_SIDE = 16384;
  var MAX_PIXELS = 64e6;
  var SAFE_PIXELS = 16e6;
  var PAPERS = { a4: [210, 297], a3: [297, 420], letter: [215.9, 279.4] };
  var PAGE_MARGIN = 10;
  var FORMATS = ["png", "svg", "pdf"];
  var AREAS = ["all", "view"];
  var SCALES = [1, 2, 3];
  var ORIENTATIONS = ["landscape", "portrait"];
  var finite = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
  var round22 = (value) => Math.round(value * 100) / 100;
  function mapArea(bounds) {
    const usable = bounds && [bounds.x, bounds.y, bounds.w, bounds.h].every((value) => typeof value === "number" && Number.isFinite(value));
    const box = usable ? bounds : { x: 0, y: 0, w: 0, h: 0 };
    return { x: box.x - MARGIN, y: box.y - MARGIN, w: Math.max(0, box.w) + 2 * MARGIN, h: Math.max(0, box.h) + 2 * MARGIN };
  }
  function viewArea({ zoom, panX, panY }, { width, height }) {
    const given = finite(zoom, 1);
    const scale = given > 0 ? given : 1;
    return {
      x: (0 - finite(panX, 0)) / scale,
      y: (0 - finite(panY, 0)) / scale,
      w: Math.max(1, finite(width, 0)) / scale,
      h: Math.max(1, finite(height, 0)) / scale
    };
  }
  function pngScale(givenWidth, givenHeight, wanted, maxPixels = MAX_PIXELS) {
    const side = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
    const width = side(givenWidth);
    const height = side(givenHeight);
    const area = typeof maxPixels === "number" && maxPixels >= 1 ? Math.min(maxPixels, MAX_PIXELS) : MAX_PIXELS;
    const asked = Math.min(3, Math.max(1, Math.round(Number(wanted)) || 1));
    let scale = asked;
    const fits = () => Math.ceil(width * scale) <= MAX_SIDE && Math.ceil(height * scale) <= MAX_SIDE && Math.ceil(width * scale) * Math.ceil(height * scale) <= area;
    if (fits()) return { scale, reduced: false };
    scale = Math.min(MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(area / (width * height)));
    while (!fits()) scale *= 0.995;
    return { scale: Math.floor(scale * 1e3) / 1e3, reduced: true };
  }
  function reducedHint(scale, wanted) {
    const percent = Math.max(1, Math.floor(Math.round(scale * 1e3) / 10));
    return { key: percent < 100 ? "export.reduced_small" : "export.reduced", vars: { percent, wanted: Math.round(wanted * 100) } };
  }
  function pageBox(paper, orientation) {
    const [short, long] = PAPERS[paper] ?? PAPERS.a4;
    const portrait = orientation === "portrait";
    const width = portrait ? short : long;
    const height = portrait ? long : short;
    return { width, height, innerWidth: round22(width - 2 * PAGE_MARGIN), innerHeight: round22(height - 2 * PAGE_MARGIN) };
  }
  function fileName(identifier, day, ext) {
    const name = String(identifier ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "") || "karte";
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(day ?? "")) ? `-${day}` : "";
    return `attowbs-${name}${date}.${ext}`;
  }
  function normalizeExportOptions(raw) {
    const given = raw && typeof raw === "object" ? raw : {};
    const pick = (value, allowed2, fallback) => allowed2.includes(value) ? value : fallback;
    const flag = (value) => value !== false;
    return {
      format: pick(given.format, FORMATS, "png"),
      area: pick(given.area, AREAS, "all"),
      scale: pick(given.scale, SCALES, 2),
      paper: pick(given.paper, Object.keys(PAPERS), "a4"),
      orientation: pick(given.orientation, ORIENTATIONS, "landscape"),
      legend: flag(given.legend),
      title: flag(given.title),
      date: flag(given.date)
    };
  }
  var LEGEND_STYLE = { size: 11 };
  var LEGEND_TITLE_STYLE = { size: 11, weight: "600" };
  var TITLE_STYLE = { size: 16, weight: "600" };
  var DATE_STYLE = { size: 11 };
  var ROW = 18;
  var SWATCH = 10;
  var LEGEND_PAD = 10;
  var HEADER_PAD = MARGIN / 2;
  var HEADER_H = 34;
  var GAP = 16;
  function legendBlock(model, measure) {
    const entries = model?.entries ?? [];
    const warnings = model?.warnings ?? [];
    if (!entries.length && !warnings.length) return null;
    const items = [];
    let y = LEGEND_PAD + 11;
    let inner = 0;
    const textX = LEGEND_PAD + SWATCH + 6;
    const add = (item, style, indent) => {
      items.push({ ...item, x: indent, y });
      const count = item.count == null ? 0 : measure(String(item.count), LEGEND_STYLE) + 12;
      inner = Math.max(inner, indent - LEGEND_PAD + measure(item.text, style) + count);
      y += ROW;
    };
    if (entries.length) {
      add({ kind: "title", text: model.title ?? "" }, LEGEND_TITLE_STYLE, LEGEND_PAD);
      for (const entry of entries) add({ kind: "entry", text: entry.label ?? "", count: entry.count ?? 0, color: entry.color }, LEGEND_STYLE, textX);
    }
    if (warnings.length) {
      if (entries.length) y += 4;
      add({ kind: "title", text: model.warningsTitle ?? "" }, LEGEND_TITLE_STYLE, LEGEND_PAD);
      for (const warning of warnings) add({ kind: "warning", text: warning.label ?? "", count: warning.count ?? 0 }, LEGEND_STYLE, textX);
    }
    return { w: Math.ceil(inner + 2 * LEGEND_PAD), h: y - ROW + 4 + LEGEND_PAD, items };
  }
  function composePage({ area, title = "", date = "", legend = null }, measure) {
    const hasHeader = Boolean(title || date);
    const top = hasHeader ? HEADER_H : 0;
    const left = legend ? MARGIN / 2 + legend.w + GAP : 0;
    const legendTop = top + (hasHeader ? 0 : MARGIN / 2);
    const needed = hasHeader ? MARGIN + measure(title, TITLE_STYLE) + (date ? 24 + measure(date, DATE_STYLE) : 0) : 0;
    const width = Math.ceil(Math.max(left + area.w, needed));
    const height = Math.ceil(Math.max(top + area.h, legend ? legendTop + legend.h + MARGIN / 2 : 0));
    return {
      width,
      height,
      map: { x: left, y: top },
      header: hasHeader ? { title, date, y: 23 } : null,
      legend: legend ? { x: MARGIN / 2, y: legendTop, block: legend } : null
    };
  }

  // frontend/src/export/notes.js
  function exportName(options, started, locale) {
    let time;
    try {
      time = started.toLocaleTimeString(locale || void 0, { timeStyle: "medium" });
    } catch {
      time = started.toLocaleTimeString(void 0, { timeStyle: "medium" });
    }
    const vars = { type: String(options.format).toUpperCase(), time, area: t(`export.area_${options.area}`) };
    return options.format === "png" ? t("export.which_scaled", { ...vars, scale: t(`export.scale_${options.scale}`) }) : t("export.which", vars);
  }
  function createExportNotes(notice) {
    let running = 0;
    let count = 0;
    const results = /* @__PURE__ */ new Set();
    return {
      // Ein Export beginnt zu rechnen. → end(): Er ist zu Ende, gleich wie (zählt nur einmal).
      begin() {
        running += 1;
        notice.show("export-working", t("export.working"), "info");
        let ended = false;
        return () => {
          if (ended) return;
          ended = true;
          running -= 1;
          if (running === 0) notice.hide("export-working");
        };
      },
      // Meldet, wie ein Export ausging. which: sein Name (exportName). kind: 'info' | 'error'
      result(which, text, kind) {
        count += 1;
        const id = `export-result-${count}`;
        results.add(id);
        notice.show(id, t("export.result", { which, text }), kind, { closable: true });
      },
      // Merkt sich die Ergebnisse, die jetzt dastehen. → drop(): räumt genau sie weg – nicht, was inzwischen
      // dazugekommen ist (ein Export kann enden, während der Dialog des nächsten offen ist).
      older() {
        const ids = [...results];
        return () => {
          for (const id of ids) {
            results.delete(id);
            notice.hide(id);
          }
        };
      }
    };
  }

  // frontend/src/export/print.js
  var pending = null;
  function cleanupPrint() {
    if (!pending) return;
    window.removeEventListener("afterprint", pending.onAfter);
    pending.box.remove();
    pending.style.remove();
    document.documentElement.classList.remove("wbs-printing");
    pending = null;
  }
  function printSnapshot(svg, { paper, orientation }) {
    cleanupPrint();
    const page = pageBox(paper, orientation);
    svg.setAttribute("width", `${page.innerWidth}mm`);
    svg.setAttribute("height", `${page.innerHeight - 1}mm`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    const style = document.createElement("style");
    style.textContent = `@page { size: ${page.width}mm ${page.height}mm; margin: ${PAGE_MARGIN}mm; }`;
    const box = document.createElement("div");
    box.className = "wbs-print";
    box.append(svg);
    document.head.append(style);
    document.body.append(box);
    document.documentElement.classList.add("wbs-printing");
    const onAfter = () => cleanupPrint();
    pending = { box, style, onAfter };
    window.addEventListener("afterprint", onAfter);
    try {
      window.print();
    } catch (error) {
      cleanupPrint();
      throw error;
    }
  }

  // frontend/src/view/svg.js
  var SVG_NS2 = "http://www.w3.org/2000/svg";
  function svgEl(name, attrs = {}, children = []) {
    const element = document.createElementNS(SVG_NS2, name);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null) continue;
      if (key === "text") element.textContent = value;
      else element.setAttribute(key, value);
    }
    for (const child of children) if (child) element.append(child);
    return element;
  }

  // frontend/src/export/clean.js
  var NOT_XML = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
  var xmlSafe = (text) => String(text ?? "").replace(NOT_XML, "");
  var fraction = (text) => String(text).trim().endsWith("%") ? parseFloat(text) / 100 : parseFloat(text);
  var byte = (value) => Math.min(255, Math.max(0, Math.round(value)));
  function splitColor(value) {
    const text = String(value ?? "").trim();
    if (!text || text === "none") return { color: "none", alpha: 1 };
    if (text === "transparent") return { color: "none", alpha: 0 };
    const rgb = text.match(/^rgba?\(([^)]*)\)$/i);
    const srgb = rgb ? null : text.match(/^color\(\s*srgb\s+([^)]*)\)$/i);
    const parts = (rgb ?? srgb)?.[1].split(/[\s,/]+/).filter(Boolean);
    if (!parts || parts.length < 3) return { color: text, alpha: 1 };
    const alpha = parts.length > 3 ? fraction(parts[3]) : 1;
    if (!(alpha > 0)) return { color: "none", alpha: 0 };
    const channel = (part) => srgb ? byte(fraction(part) * 255) : byte(part.endsWith("%") ? parseFloat(part) * 2.55 : parseFloat(part));
    return { color: `rgb(${channel(parts[0])}, ${channel(parts[1])}, ${channel(parts[2])})`, alpha: Math.min(1, alpha) };
  }

  // frontend/src/export/snapshot.js
  var SVG_NS3 = "http://www.w3.org/2000/svg";
  var SHAPES = /* @__PURE__ */ new Set(["rect", "path", "circle", "ellipse", "line", "polygon", "polyline"]);
  var TEXTS = /* @__PURE__ */ new Set(["text", "tspan"]);
  var UNSTYLED = /* @__PURE__ */ new Set(["title", "desc", "defs", "clipPath"]);
  var DROPPED2 = ["wbs-focus", "wbs-hit-ring", "wbs-toggle-hit", "wbs-free-mark", "wbs-drag-layer"];
  var CROPPED = ["wbs-node", "wbs-link", "wbs-frame", "wbs-frame-label"];
  var STATES = ["wbs-selected", "wbs-hit", "wbs-hit-current", "wbs-lasso-hit", "wbs-drag-source", "wbs-drop-ok", "wbs-drop-no", "wbs-cut"];
  var INK = "#1f2933";
  var MUTED = "#5b6b7c";
  var counter3 = 0;
  function dropped(element) {
    const list = element.classList;
    if (DROPPED2.some((name) => list.contains(name))) return true;
    if (element.localName === "title" && element.parentNode?.classList?.contains("wbs-toggle")) return true;
    return list.contains("wbs-toggle") && !element.parentNode?.classList?.contains("wbs-collapsed");
  }
  var keepAttribute = (name) => !(name === "id" || name === "class" || name === "style" || name === "role" || name === "tabindex" || name.startsWith("aria-") || name.startsWith("data-"));
  function inline(clone, name, style, baseFont) {
    const set = (property, value, usual) => {
      if (value && value !== usual) clone.setAttribute(property, value);
    };
    const paint = (property, value, opacity) => {
      const { color, alpha } = splitColor(value);
      clone.setAttribute(property, color);
      const total = Math.round(alpha * (opacity === "" || opacity == null ? 1 : Number(opacity)) * 1e3) / 1e3;
      if (color !== "none" && total < 1) clone.setAttribute(`${property}-opacity`, String(total));
      return color !== "none";
    };
    set("opacity", style.opacity, "1");
    if (SHAPES.has(name)) {
      paint("fill", style.fill || "none", style.fillOpacity);
      if (style.stroke && style.stroke !== "none" && paint("stroke", style.stroke, style.strokeOpacity)) {
        set("stroke-width", style.strokeWidth, "1px");
        set("stroke-dasharray", style.strokeDasharray, "none");
        set("stroke-linecap", style.strokeLinecap, "butt");
        set("stroke-linejoin", style.strokeLinejoin, "miter");
      } else {
        clone.removeAttribute("stroke");
      }
    } else if (TEXTS.has(name)) {
      paint("fill", style.fill || INK, style.fillOpacity);
      set("font-family", style.fontFamily, baseFont);
      clone.setAttribute("font-size", style.fontSize);
      set("font-weight", style.fontWeight, "400");
      set("font-style", style.fontStyle, "normal");
      set("text-anchor", style.textAnchor, "start");
      set("text-decoration", style.textDecorationLine, "none");
      if (style.fontVariantNumeric && style.fontVariantNumeric !== "normal") clone.setAttribute("style", `font-variant-numeric:${style.fontVariantNumeric}`);
    }
  }
  var outside = (box, area) => box.right < area.left || box.left > area.right || box.bottom < area.top || box.top > area.bottom;
  function copy2(node, options) {
    if (node.nodeType === 3) return document.createTextNode(xmlSafe(node.nodeValue));
    if (node.nodeType !== 1 || dropped(node)) return null;
    if (options.crop && CROPPED.some((cls) => node.classList.contains(cls)) && outside(node.getBoundingClientRect(), options.crop)) return null;
    const name = node.localName;
    const style = UNSTYLED.has(name) ? null : getComputedStyle(node);
    if (style && (style.display === "none" || style.visibility === "hidden")) return null;
    const clone = document.createElementNS(SVG_NS3, name);
    for (const attribute of node.attributes) {
      if (keepAttribute(attribute.name)) clone.setAttribute(attribute.name, xmlSafe(attribute.value));
    }
    if (style) inline(clone, name, style, options.baseFont);
    if (options.textLength && name === "text" && !node.firstElementChild && node.textContent.trim().length > 1) setTextLength(clone, node.getComputedTextLength?.());
    for (const child of node.childNodes) {
      const made = copy2(child, options);
      if (made) clone.append(made);
    }
    return clone;
  }
  function setTextLength(element, length) {
    if (Number.isFinite(length) && length > 0) element.setAttribute("textLength", String(Math.round(length * 100) / 100));
  }
  var texter = (measure) => (text, x, y, style, extra = {}) => {
    const clean2 = xmlSafe(text);
    const element = svgEl("text", {
      x,
      y,
      fill: INK,
      "font-size": `${style.size}px`,
      "font-weight": style.weight ?? null,
      text: clean2,
      ...extra
    });
    if (measure && clean2.trim().length > 1) setTextLength(element, measure(clean2, style));
    return element;
  };
  function legendEl({ x, y, block }, textEl) {
    const parts = [svgEl("rect", { width: block.w, height: block.h, rx: 6, fill: "#ffffff", stroke: "#c5ced8" })];
    for (const item of block.items) {
      if (item.kind === "title") {
        parts.push(textEl(item.text, item.x, item.y, LEGEND_TITLE_STYLE));
        continue;
      }
      if (item.kind === "entry") {
        parts.push(svgEl("rect", { x: LEGEND_PAD, y: item.y - SWATCH + 1, width: SWATCH, height: SWATCH, rx: 2, fill: item.color || "#8793a0" }));
      } else {
        parts.push(svgEl("path", { d: `M${LEGEND_PAD + SWATCH / 2},${item.y - SWATCH + 0.5} l${SWATCH / 2 + 0.5},${SWATCH} h-${SWATCH + 1} z`, fill: "#e0a100" }));
      }
      parts.push(textEl(item.text, item.x, item.y, LEGEND_STYLE));
      parts.push(textEl(String(item.count), block.w - LEGEND_PAD, item.y, LEGEND_STYLE, { fill: MUTED, "text-anchor": "end" }));
    }
    return svgEl("g", { transform: `translate(${x},${y})` }, parts);
  }
  function buildSnapshot({ layer, area, page, crop = null, measure = null }) {
    counter3 += 1;
    const textEl = texter(measure);
    const clipId = `wbs-export-clip-${counter3}`;
    const baseFont = getComputedStyle(layer.ownerSVGElement ?? layer).fontFamily;
    const svg = svgEl("svg", {
      width: page.width,
      height: page.height,
      viewBox: `0 0 ${page.width} ${page.height}`,
      "font-family": baseFont,
      "text-rendering": "geometricPrecision"
    });
    svg.append(svgEl("rect", { width: page.width, height: page.height, fill: "#ffffff" }));
    svg.append(svgEl("defs", {}, [
      svgEl("clipPath", { id: clipId }, [svgEl("rect", { x: page.map.x, y: page.map.y, width: area.w, height: area.h })])
    ]));
    const content = svgEl("g", { transform: `translate(${page.map.x - area.x},${page.map.y - area.y})` });
    const marked = [];
    for (const element of layer.querySelectorAll(STATES.map((name) => `.${name}`).join(","))) {
      const names = STATES.filter((name) => element.classList.contains(name));
      element.classList.remove(...names);
      marked.push([element, names]);
    }
    try {
      const options = { baseFont, crop, textLength: Boolean(measure) };
      for (const child of layer.childNodes) {
        const made = copy2(child, options);
        if (made) content.append(made);
      }
    } finally {
      for (const [element, names] of marked) element.classList.add(...names);
    }
    svg.append(svgEl("g", { "clip-path": `url(#${clipId})` }, [content]));
    if (page.header) {
      if (page.header.title) svg.append(textEl(page.header.title, HEADER_PAD, page.header.y, TITLE_STYLE));
      if (page.header.date) svg.append(textEl(page.header.date, page.width - HEADER_PAD, page.header.y, DATE_STYLE, { fill: MUTED, "text-anchor": "end" }));
    }
    if (page.legend) svg.append(legendEl(page.legend, textEl));
    return svg;
  }
  function serializeSvg(svg, size = null) {
    let source = svg;
    if (size) {
      source = svg.cloneNode(true);
      source.setAttribute("width", size.width);
      source.setAttribute("height", size.height);
    }
    return `<?xml version="1.0" encoding="UTF-8"?>
${new XMLSerializer().serializeToString(source)}`;
  }

  // frontend/src/ui/exportdialog.js
  function openExportDialog({ parent = document.body, options }) {
    const start2 = normalizeExportOptions(options);
    const choice = (type, name, value, label, chosen) => el("label", { class: "wbs-choice" }, [
      el("input", { type, name, value, checked: chosen }),
      el("span", { text: label })
    ]);
    const group = (label, children, extra = {}) => el("fieldset", extra, [el("legend", { text: label }), ...children]);
    const select = (name, label, values, current) => el(
      "select",
      { name, "aria-label": label },
      values.map(([value, text]) => el("option", { value, text, selected: String(value) === String(current) }))
    );
    const scale = select("scale", t("export.scale"), [1, 2, 3].map((value) => [value, t(`export.scale_${value}`)]), start2.scale);
    const paper = select("paper", t("export.paper"), Object.keys(PAPERS).map((name) => [name, t(`export.paper_${name}`)]), start2.paper);
    const orientations = ["landscape", "portrait"].map((value) => choice("radio", "orientation", value, t(`export.orientation_${value}`), start2.orientation === value));
    const legend = choice("checkbox", "with-legend", "1", t("export.with_legend"), start2.legend);
    const title = choice("checkbox", "with-title", "1", t("export.with_title"), start2.title);
    const date = choice("checkbox", "with-date", "1", t("export.with_date"), start2.date);
    const pdfNote = el("p", { class: "wbs-export-note", text: t("export.pdf_hint") });
    const checked = (label) => label.querySelector("input").checked;
    const { closed, form, ok } = openDialog({
      parent,
      name: "wbs-export",
      title: t("export.title"),
      confirm: t("export.confirm"),
      cancel: t("cancel"),
      body: [
        group(t("export.format"), ["png", "svg", "pdf"].map((value) => choice("radio", "format", value, t(`export.format_${value}`), start2.format === value))),
        group(t("export.area"), ["all", "view"].map((value) => choice("radio", "area", value, t(`export.area_${value}`), start2.area === value))),
        group(t("export.scale"), [scale], { class: "wbs-export-png" }),
        group(t("export.paper"), [paper, ...orientations, pdfNote], { class: "wbs-export-pdf" }),
        group(t("export.extras"), [title, date, legend])
      ],
      read: ({ elements }) => normalizeExportOptions({
        format: elements.format.value,
        area: elements.area.value,
        scale: Number(scale.value),
        paper: paper.value,
        orientation: elements.orientation.value,
        legend: checked(legend),
        title: checked(title),
        date: checked(date)
      }),
      none: null
    });
    function sync() {
      const format = form.elements.format.value;
      scale.disabled = format !== "png";
      paper.disabled = format !== "pdf";
      for (const item of orientations) item.querySelector("input").disabled = format !== "pdf";
      pdfNote.hidden = format !== "pdf";
      ok.textContent = t(format === "pdf" ? "export.print" : "export.confirm");
    }
    form.addEventListener("change", sync);
    sync();
    return closed;
  }

  // frontend/src/app/export.js
  function createExport({
    state,
    container,
    stage,
    scene,
    viewport,
    toolbar,
    notice,
    measure,
    locale,
    hoverTip,
    stageSize,
    persist
  }) {
    function exportTitle() {
      const { tree } = state.controller;
      const name = titleOf(tree.nodes.get(tree.rootKey)).trim();
      return state.focusKey == null ? name : `${name} – ${titleOf(tree.nodes.get(state.focusKey)).trim()}`;
    }
    function drawnBounds() {
      try {
        const box = scene.layer.getBBox();
        if (box.width > 0 && box.height > 0) return { x: box.x, y: box.y, w: box.width, h: box.height };
      } catch {
      }
      return state.lastBounds;
    }
    function snapshotOf(options) {
      const size = stageSize();
      const area = options.area === "view" ? viewArea(viewport.get(), { width: size.w, height: size.h }) : mapArea(drawnBounds());
      const page = composePage({
        area,
        title: options.title ? exportTitle() : "",
        date: options.date ? formatDay(state.controller.payload.today ?? null, locale) : "",
        legend: options.legend && state.lastLegend ? legendBlock(state.lastLegend, measure) : null
      }, measure);
      return {
        page,
        svg: buildSnapshot({
          layer: scene.layer,
          area,
          page,
          // Der Ausschnitt enthält nur, was in ihm liegt; die SVG-Datei hält ihre Textbreiten fest.
          crop: options.area === "view" ? stage.getBoundingClientRect() : null,
          measure: options.format === "svg" ? measure : null
        })
      };
    }
    const exportNotes = createExportNotes(notice);
    async function runExport(options, which) {
      const { svg, page } = snapshotOf(options);
      if (options.format === "pdf") {
        printSnapshot(svg, options);
        return;
      }
      const root = state.controller.tree.nodes.get(state.controller.tree.rootKey);
      const identifier = state.controller.payload.projects.find((project) => project.id === root.id)?.identifier;
      const name = (ext) => fileName(identifier, state.controller.payload.today, ext);
      if (options.format === "svg") {
        download(new Blob([serializeSvg(svg)], { type: "image/svg+xml;charset=utf-8" }), name("svg"));
        return;
      }
      const ended = exportNotes.begin();
      let image;
      try {
        await new Promise((painted) => {
          requestAnimationFrame(() => setTimeout(painted, 0));
        });
        await embedFonts(svg);
        const draw = (maxPixels) => {
          const { scale, reduced } = pngScale(page.width, page.height, options.scale, maxPixels);
          const width = Math.max(1, Math.round(page.width * scale));
          const height = Math.max(1, Math.round(page.height * scale));
          return rasterize(serializeSvg(svg, { width, height }), width, height).then((blob) => ({ blob, scale, reduced }));
        };
        try {
          image = await draw();
        } catch (error) {
          if (pngScale(page.width, page.height, options.scale, SAFE_PIXELS).scale >= pngScale(page.width, page.height, options.scale).scale) throw error;
          image = await draw(SAFE_PIXELS);
        }
      } finally {
        ended();
      }
      download(image.blob, name("png"));
      if (image.reduced) {
        const hint = reducedHint(image.scale, options.scale);
        exportNotes.result(which, t(hint.key, hint.vars), "info");
      }
    }
    async function exportMap() {
      if (!state.controller || !state.lastLayout) return;
      state.menu?.close();
      state.editor?.commit();
      hoverTip.hide();
      const dropOlder = exportNotes.older();
      const chosen = await openExportDialog({ parent: container, options: state.exportOptions });
      toolbar.focusOutput("export");
      if (!chosen || !state.controller || !state.lastLayout) return;
      state.exportOptions = chosen;
      persist();
      dropOlder();
      const which = exportName(chosen, /* @__PURE__ */ new Date(), locale);
      try {
        await runExport(chosen, which);
      } catch (error) {
        console.warn("attoWBS:", error);
        exportNotes.result(which, t("export.failed"), "error");
      }
    }
    return { exportMap };
  }

  // frontend/src/model/filter.js
  var EMPTY_FILTER = Object.freeze({
    status: null,
    assignee: null,
    tracker: null,
    version: null,
    priority: null,
    problems: false,
    query: null,
    mode: "highlight"
  });
  var CRITERIA = ["status", "assignee", "tracker", "version", "priority", "query"];
  function activeCount(filter) {
    return CRITERIA.filter((name) => filter[name] != null).length + (filter.problems ? 1 : 0);
  }
  var isActive = (filter) => activeCount(filter) > 0;
  function matchContext({ payload, warnings, queryIds = null }) {
    const { user } = payload;
    return { userId: user?.id ?? null, groupIds: user?.group_ids ?? [], warningsOf: (key) => warnings.byNode.get(key) ?? [], queryIds };
  }
  function matches(node, filter, ctx = {}) {
    if (!node || node.kind !== "issue") return false;
    const { data } = node;
    if (filter.status === "open" && data.closed === true) return false;
    if (filter.status === "closed" && data.closed !== true) return false;
    if (filter.assignee != null) {
      const assigned = data.assigned_to_id ?? null;
      if (filter.assignee === "me") {
        if (assigned == null || !(assigned === ctx.userId || ctx.groupIds?.includes(assigned))) return false;
      } else if (filter.assignee === "none" ? assigned != null : assigned !== filter.assignee) return false;
    }
    if (filter.tracker != null && data.tracker_id !== filter.tracker) return false;
    if (filter.version != null) {
      if (filter.version === "none" ? data.fixed_version_id != null : data.fixed_version_id !== filter.version) return false;
    }
    if (filter.priority != null && data.priority_id !== filter.priority) return false;
    if (filter.problems && !(ctx.warningsOf?.(node.key)?.length > 0)) return false;
    if (filter.query != null && !(ctx.queryIds && node.id != null && ctx.queryIds.has(node.id))) return false;
    return true;
  }
  function nextKeep(keep, { filter, base, nodes, context }) {
    if (!isActive(filter) || filter.mode !== "only") return null;
    const next = keep ? { set: new Set(keep.set), known: new Set(keep.known) } : { set: /* @__PURE__ */ new Set(), known: new Set(nodes.keys()) };
    for (const key of base.keys()) if (matches(base.node(key), filter, context)) next.set.add(key);
    for (const [key, node] of nodes) {
      if (next.known.has(key)) continue;
      next.known.add(key);
      if (node.kind === "issue") next.set.add(key);
    }
    return next;
  }
  function normalizeFilter(stored, payload = {}) {
    const out = { ...EMPTY_FILTER };
    if (!stored || typeof stored !== "object") return out;
    const known = (table, id) => Number.isInteger(id) && Object.prototype.hasOwnProperty.call(table ?? {}, String(id));
    if (stored.status === "open" || stored.status === "closed") out.status = stored.status;
    if (stored.assignee === "me" || stored.assignee === "none" || known(payload.users, stored.assignee)) out.assignee = stored.assignee;
    if (known(payload.trackers, stored.tracker)) out.tracker = stored.tracker;
    if (stored.version === "none" || known(payload.versions, stored.version)) out.version = stored.version;
    if (known(payload.priorities, stored.priority)) out.priority = stored.priority;
    if (stored.problems === true) out.problems = true;
    if (Number.isInteger(stored.query) && (payload.queries ?? []).some((query) => query.id === stored.query)) out.query = stored.query;
    if (stored.mode === "only") out.mode = "only";
    return out;
  }
  function searchHits(view, text) {
    const needle = String(text ?? "").trim().toLowerCase();
    if (!needle) return [];
    const number = /^#?(\d+)$/.exec(needle)?.[1] ?? null;
    const byText = needle.startsWith("#") ? null : needle;
    if (number === null && byText === null) return [];
    const exact = [];
    const rest = [];
    for (const key of view.keys()) {
      const node = view.node(key);
      if (!node || node.kind !== "issue") continue;
      const id = node.id == null ? null : String(node.id);
      if (number !== null && id === number) exact.push(key);
      else if (number !== null && id !== null && id.startsWith(number)) rest.push(key);
      else if (byText !== null && String(node.data.subject ?? "").toLowerCase().includes(byText)) rest.push(key);
    }
    return [...exact, ...rest];
  }

  // frontend/src/app/findfilter.js
  function createFindFilter({ state, toolbar, notice, queryHits, locale, render, persist, showNode, revealNode }) {
    function matchContext2() {
      return matchContext({ warnings: state.controller.warnings(), payload: state.controller.payload, queryIds: queryHits.ids });
    }
    function setFindText(text) {
      state.findText = text;
      state.currentHit = null;
      if (state.controller) render();
    }
    function gotoHit(step) {
      if (!state.controller || !state.hits.length) return;
      const at = state.currentHit == null ? -1 : state.hits.indexOf(state.currentHit);
      const next = at < 0 ? step > 0 ? 0 : state.hits.length - 1 : (at + step + state.hits.length) % state.hits.length;
      state.currentHit = state.hits[next];
      showNode(state.currentHit);
      revealNode(state.currentHit);
    }
    function setFilter(next) {
      const before = state.filter;
      state.filter = { ...next };
      state.keep = null;
      if (!state.controller) return;
      if (showsClosedForFilter({ status: state.filter.status, before: before.status, showClosed: state.showClosed, closedLoaded: !state.controller.payload.closed_excluded })) {
        state.showClosed = true;
        toolbar.setShowClosed(true);
        notice.show("filter-closed", t("filter.shows_closed"), "info", { timeout: SUCCESS_NOTICE_MS, closable: true });
        state.controller.setShowClosed(true);
      }
      render();
      persist();
    }
    function reapplyFilter() {
      state.keep = null;
      queryHits.refresh();
      if (state.controller) render();
    }
    const byLabel = (a, b) => a.label.localeCompare(b.label, locale, { numeric: true });
    function refreshFilter(base, context) {
      const { payload } = state.controller;
      const present = { assignee: /* @__PURE__ */ new Set(), version: /* @__PURE__ */ new Set() };
      let total = 0;
      let shown = 0;
      for (const key of base.keys()) {
        const node = base.node(key);
        if (node.kind !== "issue") continue;
        total += 1;
        if (matches(node, state.filter, context)) shown += 1;
        if (node.data.assigned_to_id != null) present.assignee.add(node.data.assigned_to_id);
        if (node.data.fixed_version_id != null) present.version.add(node.data.fixed_version_id);
      }
      if (Number.isInteger(state.filter.assignee)) present.assignee.add(state.filter.assignee);
      if (Number.isInteger(state.filter.version)) present.version.add(state.filter.version);
      const named = (table, ids) => [...ids].map((id) => ({ value: id, label: table?.[id]?.name ?? `#${id}` })).sort(byLabel);
      const all = (table) => Object.entries(table ?? {}).map(([id, item]) => ({ value: Number(id), label: item.name }));
      toolbar.filter.setState({
        filter: state.filter,
        options: {
          assignee: named(payload.users, present.assignee),
          version: named(payload.versions, present.version),
          tracker: all(payload.trackers).sort(byLabel),
          priority: all(payload.priorities),
          query: (payload.queries ?? []).map((query) => ({ value: query.id, label: query.name }))
        },
        shown,
        total,
        queryState: queryHits.state,
        // Unter „nur Treffer“ stehen Tickets, die nicht (mehr) passen.
        stale: Boolean(state.keep) && [...state.keep.set].some((key) => state.mapView.has(key) && !matches(state.mapView.node(key), state.filter, context))
      });
    }
    function updateHints(shown) {
      const { tree, collapsed } = state.controller;
      const closedHint = closedFilterHint({ status: state.filter.status, showClosed: state.showClosed, closedLoaded: !state.controller.payload.closed_excluded });
      if (closedHint === "filter.closed_hidden") {
        notice.show("filter-closed-hidden", t(closedHint), "info", {
          actions: [{ name: "show-closed", label: t("show_closed"), onClick: () => turnOnClosed() }]
        });
      } else if (closedHint) notice.show("filter-closed-hidden", t(closedHint));
      else notice.hide("filter-closed-hidden");
      const hint = emptyHint({
        total: tree.nodes.size,
        shown,
        canEdit: state.controller.canEdit,
        focused: state.focusKey != null,
        rootCollapsed: collapsed.has(tree.rootKey),
        grouped: state.groupBy != null,
        onlyHits: Boolean(state.keep),
        queryState: queryHits.state,
        filterSays: closedHint != null
      });
      if (hint) notice.show("empty", t(hint));
      else notice.hide("empty");
    }
    function queryChanged({ first }) {
      if (first) state.keep = null;
      render();
    }
    function setShowClosed(value) {
      state.showClosed = value;
      state.keep = null;
      if (state.controller) state.controller.setShowClosed(value);
      else persist();
    }
    function turnOnClosed() {
      if (!state.controller || state.showClosed) return;
      state.showClosed = true;
      state.keep = null;
      toolbar.setShowClosed(true);
      state.controller.setShowClosed(true);
    }
    let limitShown = null;
    function refreshLimit() {
      const hint = limitHint(state.controller.payload);
      const signature = JSON.stringify(hint);
      if (signature === limitShown) return;
      limitShown = signature;
      if (hint) notice.show("limit", t(hint.key, hint.vars));
      else notice.hide("limit");
      toolbar.setClosedAvailable(!state.controller.payload.closed_excluded);
    }
    return {
      setFindText,
      gotoHit,
      setFilter,
      reapplyFilter,
      setShowClosed,
      queryChanged,
      matchContext: matchContext2,
      refreshFilter,
      updateHints,
      refreshLimit
    };
  }

  // frontend/src/state/location.js
  var KEY = /^[ip][1-9]\d{0,14}$/;
  function parseFocus(hash) {
    if (typeof hash !== "string") return null;
    let value;
    try {
      value = new URLSearchParams(hash.replace(/^#/, "")).get("focus");
    } catch {
      return null;
    }
    return value !== null && KEY.test(value) ? value : null;
  }
  function focusHash(key) {
    return typeof key === "string" && KEY.test(key) ? `#focus=${key}` : "";
  }
  function focusAsked(hash) {
    if (typeof hash !== "string") return false;
    try {
      return new URLSearchParams(hash.replace(/^#/, "")).has("focus");
    } catch {
      return false;
    }
  }

  // frontend/src/app/focus.js
  function createFocus({ state, notice, redraw, stopPresent }) {
    let focusWish = parseFocus(window.location.hash);
    let focusBroken = focusWish == null && focusAsked(window.location.hash);
    function withinBranch(key, rootKey) {
      const { nodes } = state.controller.tree;
      const seen = /* @__PURE__ */ new Set();
      for (let up = key; up != null && !seen.has(up); up = nodes.get(up)?.parent ?? null) {
        if (up === rootKey) return true;
        seen.add(up);
      }
      return false;
    }
    function writeFocusAddress(key, how) {
      const url = `${window.location.pathname}${window.location.search}${focusHash(key)}`;
      const old = window.history.state;
      const entry = { ...old && typeof old === "object" ? old : {}, attoWbsFocus: key ?? null };
      try {
        if (how === "push") window.history.pushState(entry, "", url);
        else window.history.replaceState(entry, "", url);
      } catch {
      }
    }
    function setFocus(key) {
      if (!state.controller) return false;
      const { tree } = state.controller;
      const next = key == null || key === tree.rootKey || !tree.nodes.has(key) ? null : key;
      if (next === state.focusKey) return false;
      state.menu?.close();
      state.editor?.commit();
      notice.hide("focus-gone");
      focusWish = next;
      focusBroken = false;
      writeFocusAddress(next, "push");
      showFocus();
      return true;
    }
    function showFocus() {
      const wish = focusWish != null && state.controller.tree.nodes.has(focusWish) ? focusWish : null;
      if (wish && !withinBranch(state.controller.selection, wish)) {
        state.controller.select(wish);
      } else {
        redraw();
      }
    }
    function focusFromAddress() {
      const hash = window.location.hash;
      let wish = parseFocus(hash);
      const broken = wish == null && focusAsked(hash);
      const noted = window.history.state?.attoWbsFocus;
      if (wish == null && !broken && typeof noted === "string" && state.controller?.tree.nodes.has(noted)) wish = noted;
      if (wish === (focusWish ?? null) && !broken) return;
      stopPresent();
      focusWish = wish;
      focusBroken = broken;
      if (!state.controller) return;
      state.menu?.close();
      state.editor?.commit();
      if (wish != null) notice.hide("focus-gone");
      showFocus();
    }
    window.addEventListener("popstate", focusFromAddress);
    window.addEventListener("hashchange", focusFromAddress);
    function focusPath() {
      if (state.focusKey == null) return [];
      const { nodes } = state.controller.tree;
      const path = [];
      const seen = /* @__PURE__ */ new Set();
      for (let up = state.focusKey; up != null && nodes.has(up) && !seen.has(up); up = nodes.get(up).parent ?? null) {
        seen.add(up);
        path.unshift({ key: up, text: titleOf(nodes.get(up)).trim() || "…" });
      }
      return path;
    }
    function settleFocus(tree, whole) {
      const focusBefore = state.focusKey;
      if (focusWish === tree.rootKey) {
        focusWish = null;
        writeFocusAddress(null, "replace");
      }
      state.focusKey = resolveFocus(tree, focusWish, { visible: (key) => whole.has(key) });
      if (focusBroken || (focusWish ?? null) !== state.focusKey) {
        notice.show("focus-gone", t(state.focusKey ? "focus.gone_up" : "focus.gone_all"), "info", { closable: true });
        focusBroken = false;
        focusWish = state.focusKey;
        writeFocusAddress(state.focusKey, "replace");
      }
      if (state.focusKey !== focusBefore) state.focusSides = /* @__PURE__ */ new Map();
      return focusBefore;
    }
    function focusRenamed(renamed) {
      if (state.focusKey != null && renamed[state.focusKey]) state.focusKey = renamed[state.focusKey];
      if (focusWish != null && renamed[focusWish]) {
        focusWish = renamed[focusWish];
        writeFocusAddress(focusWish, "replace");
      }
      state.focusSides = new Map([...state.focusSides].map(([key, side]) => [renamed[key] ?? key, side]));
    }
    return { setFocus, withinBranch, focusPath, settleFocus, focusRenamed };
  }

  // frontend/src/model/navigate.js
  var middle = (box) => box.y + box.h / 2;
  var centre = (box) => box.x + box.w / 2;
  function neighbour(view, key, direction) {
    const box = view.boxes.get(key);
    if (!box) return null;
    if (direction === "left" || direction === "right") {
      const want = direction === "right" ? 1 : -1;
      if (box.dir === 0) return nearestChild(view, key, (child) => child.dir === want);
      if (box.col != null) {
        const beside = inColumn(view, key, box.col + want * box.dir);
        if (beside) return beside;
      }
      if (box.dir === want) return nearestChild(view, key, (child) => child.col == null || child.col === 0);
      const parent = view.parentOf(key);
      return parent != null && view.boxes.has(parent) ? parent : null;
    }
    if (direction === "up" || direction === "down") {
      if (box.dir === 0) return null;
      return vertical(view, key, direction === "down" ? 1 : -1);
    }
    return null;
  }
  function inColumn(view, key, col) {
    const from = middle(view.boxes.get(key));
    let best = null;
    let bestDistance = Infinity;
    for (const sibling of view.childrenOf(view.parentOf(key)) ?? []) {
      const box = view.boxes.get(sibling);
      if (!box || box.col !== col) continue;
      const distance = Math.abs(middle(box) - from);
      if (distance < bestDistance) {
        best = sibling;
        bestDistance = distance;
      }
    }
    return best;
  }
  function nearestChild(view, key, accept) {
    const from = middle(view.boxes.get(key));
    let best = null;
    let bestDistance = Infinity;
    for (const child of view.childrenOf(key) ?? []) {
      const box = view.boxes.get(child);
      if (!box || !accept(box)) continue;
      const distance = Math.abs(middle(box) - from);
      if (distance < bestDistance) {
        best = child;
        bestDistance = distance;
      }
    }
    return best;
  }
  function vertical(view, key, sign) {
    const box = view.boxes.get(key);
    const parent = view.parentOf(key);
    let siblings = parent == null ? [] : view.childrenOf(parent) ?? [];
    if (box.col != null) siblings = siblings.filter((sibling) => view.boxes.get(sibling)?.col === box.col);
    return closest(view, box, sign, siblings.filter((sibling) => sibling !== key)) ?? closest(view, box, sign, [...view.boxes.keys()].filter((other) => other !== key && overlaps(view.boxes.get(other), box)));
  }
  var overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x;
  function closest(view, box, sign, keys) {
    let best = null;
    let bestGap = Infinity;
    let bestShift = Infinity;
    for (const key of keys) {
      const other = view.boxes.get(key);
      if (!other || other.dir !== box.dir) continue;
      const gap = sign * (middle(other) - middle(box));
      if (gap <= 0) continue;
      const shift = Math.abs(centre(other) - centre(box));
      if (gap < bestGap || gap === bestGap && shift < bestShift) {
        best = key;
        bestGap = gap;
        bestShift = shift;
      }
    }
    return best;
  }

  // frontend/src/ui/keys.js
  var isTextField = (target) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
  var ARROWS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
  var ZOOM_STEP = 1.25;
  function bindKeys(root, surface, actions) {
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || typeof event.key !== "string" || !event.key) return;
      const inside = root.contains(event.target);
      const typing = isTextField(event.target);
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
      const key = event.key.toLowerCase();
      if (mod && key === "s" && !event.shiftKey) {
        if (typing && !inside) return;
        event.preventDefault();
        actions.save();
        return;
      }
      if (mod && key === "f" && !event.shiftKey && inside && !event.target.closest?.("dialog") && (!typing || event.target.name === "find")) {
        event.preventDefault();
        actions.find();
        return;
      }
      if (!inside || typing || event.target.closest?.("dialog")) return;
      const onMap = event.target === surface;
      let handled = false;
      if (mod) {
        if (key === "z") actions[event.shiftKey ? "redo" : "undo"]();
        else if (key === "y") actions.redo();
        else if (key === "a" && onMap && !event.shiftKey) handled = actions.selectAll();
        else if (key === "x" && onMap && !event.shiftKey) handled = actions.cut();
        else if (key === "v" && onMap && !event.shiftKey) handled = actions.paste();
        handled = handled || key === "z" || key === "y";
      } else if (onMap && !event.altKey) {
        if (ARROWS[event.key]) handled = actions.move(ARROWS[event.key], event.shiftKey);
        else if (event.key === "F10" && event.shiftKey || event.key === "ContextMenu") handled = actions.menu();
        else if (event.key === "Tab" && !event.shiftKey) handled = actions.child();
        else if (event.key === "Enter") handled = actions.sibling();
        else if (event.key === "F2") handled = actions.rename();
        else if (event.key === "Delete" || event.key === "Backspace") handled = actions.remove();
        else if (event.key === " ") handled = actions.toggle();
        else if (event.key === "+" || event.key === "=") handled = actions.zoom(ZOOM_STEP);
        else if (event.key === "-") handled = actions.zoom(1 / ZOOM_STEP);
        else if (event.key === "0") handled = actions.fit();
        else if (event.key === "?") handled = actions.help();
        else if (event.key === "/") handled = actions.find();
        else if (event.key === "i" || event.key === "I") handled = actions.details();
        else if (key === "f") handled = event.shiftKey ? actions.unfocus() : actions.focus();
        else if (key === "m") handled = actions.minimap();
        else if (event.key === "Escape") handled = actions.deselect();
      }
      if (handled) event.preventDefault();
    });
  }

  // frontend/src/app/keyboard.js
  function bindKeyboard({
    state,
    container,
    stage,
    svg,
    scene,
    viewport,
    toolbar,
    legend,
    focusMap,
    covered,
    revealNode,
    fitMap,
    pick,
    toggleNode,
    manySelected,
    drawnChildren,
    setFocus,
    createByKey,
    startRename,
    removeSelection,
    startCut,
    cutNow,
    pasteInto,
    dropCut,
    showMenu,
    toggleDetails,
    toggleMinimap,
    setFindText,
    toggleHighlight,
    redraw,
    save
  }) {
    function showHelp() {
      state.menu?.close();
      state.editor?.commit();
      openHelp({ parent: container, onClose: () => focusMap() });
      return true;
    }
    bindKeys(container, svg, {
      // Pfeiltasten: zum Nachbarn in der gezeichneten Karte; mit Umschalt kommt er zur Auswahl hinzu.
      move: (direction, extend) => {
        if (!state.controller || !state.lastLayout) return false;
        const from = state.pickedGroup ?? state.controller.selection;
        if (!from || !state.lastLayout.boxes.has(from)) {
          pick(state.mapView.rootKey);
          revealNode(state.mapView.rootKey);
          return true;
        }
        const next = neighbour({
          boxes: state.lastLayout.boxes,
          parentOf: (key) => state.mapView.parentOf(key),
          childrenOf: drawnChildren
        }, from, direction);
        if (next) {
          if (!isGroupKey(next)) pick(next, extend ? { add: true } : {});
          else if (!extend) pick(next);
          revealNode(next);
        }
        return true;
      },
      toggle: () => {
        const key = state.pickedGroup ?? state.controller?.selection;
        if (!key || key === state.mapView?.rootKey || !state.mapView?.kidsOf(key).length) return Boolean(key);
        toggleNode(key);
        return true;
      },
      zoom: (factor) => {
        viewport.zoomCentered(factor, { left: legend.inset });
        return true;
      },
      fit: () => {
        fitMap();
        return true;
      },
      selectAll: () => {
        if (!state.controller || !state.lastLayout) return false;
        state.pickedGroup = null;
        state.controller.selectMany([...state.lastLayout.boxes.keys()].filter((key) => !isGroupKey(key)));
        return true;
      },
      help: () => showHelp(),
      details: () => toggleDetails(),
      minimap: () => toggleMinimap(),
      find: () => {
        toolbar.find.focus();
        return true;
      },
      // F zeigt nur den Ast des gewählten Knotens, Umschalt+F wieder die ganze Karte.
      focus: () => Boolean(state.controller?.selection) && !manySelected() && setFocus(state.controller.selection),
      unfocus: () => state.focusKey != null && setFocus(null),
      // Anlegen und Umbenennen gelten einem einzelnen Ticket.
      child: () => createByKey(false),
      sibling: () => createByKey(true),
      rename: () => manySelected() || startRename(),
      // Entf entfernt nur. Wiederherstellen kann allein die Schaltfläche (removeOrRestore in app/toolstate.js).
      remove: () => removeSelection(),
      undo: () => Boolean(state.controller?.undo()),
      redo: () => Boolean(state.controller?.redo()),
      cut: () => {
        if (!state.controller || !state.controller.selection && !manySelected()) return false;
        return startCut(manySelected() ? state.controller.selected : [state.controller.selection]);
      },
      paste: () => {
        if (!state.controller || !cutNow().length) return false;
        pasteInto(manySelected() ? MANY : state.pickedGroup ?? state.controller.selection);
        return true;
      },
      deselect: () => {
        if (state.cutKeys.size) {
          dropCut();
          redraw();
          return true;
        }
        if (state.findText !== "") {
          toolbar.find.clear();
          setFindText("");
          return true;
        }
        if (state.highlight != null) {
          toggleHighlight(state.highlight);
          return true;
        }
        if (!state.controller?.selection && !state.pickedGroup) return false;
        pick(null);
        return true;
      },
      save: () => save(),
      menu: () => {
        if (!state.controller) return false;
        state.menuByKeyAt = performance.now();
        const key = state.pickedGroup ?? state.controller.selection;
        const area = stage.getBoundingClientRect();
        let rect = key ? scene.rectOf(key) : null;
        if (rect) {
          viewport.reveal(rect, 40, covered());
          rect = scene.rectOf(key);
        }
        if (rect) showMenu(key, Math.min(rect.left + 24, rect.right), rect.bottom + 2);
        else showMenu(null, area.left + area.width / 2, area.top + area.height / 2);
        return true;
      }
    });
    return { showHelp };
  }

  // frontend/src/model/drawn.js
  function shownIssues(view) {
    const out = [];
    for (const key of view.keys()) {
      const node = view.node(key);
      if (node.kind === "issue") out.push(node.data);
    }
    return out;
  }
  function keysBelow(kidsOf, key) {
    const out = [];
    const pending2 = [...kidsOf(key)];
    while (pending2.length) {
      const next = pending2.pop();
      out.push(next);
      pending2.push(...kidsOf(next));
    }
    return out;
  }
  function countBelow(view, key) {
    let count = 0;
    const pending2 = [...view.kidsOf(key)];
    while (pending2.length) {
      count += 1;
      pending2.push(...view.kidsOf(pending2.pop()));
    }
    return count;
  }
  function leavesBelow(view, key) {
    let count = 0;
    const pending2 = [key];
    while (pending2.length) {
      const kids = view.kidsOf(pending2.pop());
      if (kids.length) pending2.push(...kids);
      else count += 1;
    }
    return count;
  }
  function warningTotals(view, byNode) {
    const totals = {};
    let count = 0;
    for (const key of view.keys()) {
      const list = byNode.get(key);
      if (!list?.length) continue;
      count += 1;
      for (const rule of list) totals[rule] = (totals[rule] ?? 0) + 1;
    }
    return { totals, count };
  }
  function drawnAncestor(key, { drawn, view, nodes }) {
    let up = key;
    const seen = /* @__PURE__ */ new Set();
    while (up && !drawn(up) && !seen.has(up)) {
      seen.add(up);
      up = (view.has(up) ? view.parentOf(up) : nodes.get(up)?.parent) ?? null;
    }
    if (up && !drawn(up)) up = null;
    return up;
  }
  function boundsWithFrames(bounds, rects, labelHeight) {
    return rects.reduce((sum, rect) => {
      const left = Math.min(sum.x, rect.x);
      const top = Math.min(sum.y, rect.y - labelHeight / 2);
      return {
        x: left,
        y: top,
        w: Math.max(sum.x + sum.w, rect.x + rect.w) - left,
        h: Math.max(sum.y + sum.h, rect.y + rect.h) - top
      };
    }, bounds);
  }

  // frontend/src/view/measure.js
  var PRECISION = 16;
  var FONT_SIZES = { id: 11, subject: 13, name: 13, root: 16, ext: 11, label: 10, sum: 11 };
  function createMeasurer(fontFamily) {
    const context = document.createElement("canvas").getContext("2d");
    const cache = /* @__PURE__ */ new Map();
    return function measure(text, style = {}) {
      const font = `${style.weight || "normal"} ${(style.size || FONT_SIZES.subject) * PRECISION}px ${fontFamily}`;
      const key = `${font}|${text}`;
      let width = cache.get(key);
      if (width === void 0) {
        context.font = font;
        width = context.measureText(text).width / PRECISION;
        cache.set(key, width);
      }
      return width;
    };
  }

  // frontend/src/view/decor.js
  var BRANCH_COLORS = {
    red: "#d64545",
    orange: "#e0802b",
    yellow: "#c9a227",
    green: "#3a9a5c",
    teal: "#2b9c9c",
    blue: "#3b7dd8",
    violet: "#8259c9",
    pink: "#d0559a",
    grey: "#7b8794"
  };
  function inkOn(color) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? "");
    if (!match) return "#ffffff";
    const [r, g, b] = match.slice(1).map((hex) => parseInt(hex, 16) / 255).map((part) => part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return 1.05 / (light + 0.05) >= (light + 0.05) / 0.05 ? "#ffffff" : "#000000";
  }
  var ICON_SIZE = 14;
  var ICON_GAP = 3;
  var WHITE = "#ffffff";
  var line = (d, stroke, w = 1.6) => ({ d, stroke, w });
  var ICON_SHAPES = {
    flag: [{ d: "M3 1h1.6v14H3z", fill: "#5b6470" }, { d: "M5.2 2h8.3l-2.4 3.2 2.4 3.3H5.2z", fill: "#d64545" }],
    star: [{ d: "M8 1.2l2.06 4.3 4.74.62-3.47 3.27.88 4.69L8 11.8l-4.21 2.28.88-4.69L1.2 6.12l4.74-.62z", fill: "#e0a100" }],
    question: [
      { d: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z", fill: "#3b7dd8" },
      line("M6 6.3a2 2 0 1 1 3.1 1.7c-.7.45-1.1.85-1.1 1.7", WHITE),
      line("M8 11.9v.2", WHITE, 1.8)
    ],
    // Ein Kreis und kein Dreieck: Das Dreieck ist die Warnmarke, die die Karte selbst setzt.
    attention: [
      { d: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z", fill: "#d64545" },
      line("M8 4.4v4.6", WHITE, 1.8),
      line("M8 11.6v.2", WHITE, 1.9)
    ],
    check: [{ d: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1z", fill: "#3a9a5c" }, line("M4.6 8.3l2.3 2.3 4.5-4.9", WHITE)],
    clock: [
      { d: "M8 1.6a6.4 6.4 0 1 0 0 12.8A6.4 6.4 0 0 0 8 1.6z", fill: WHITE, stroke: "#4a6fa5", w: 1.6 },
      line("M8 4.6V8l2.4 1.5", "#4a6fa5", 1.4)
    ],
    idea: [
      { d: "M8 1.2a4.7 4.7 0 0 0-2.7 8.5c.45.32.7.75.7 1.3h4c0-.55.25-.98.7-1.3A4.7 4.7 0 0 0 8 1.2z", fill: "#f0b90b" },
      line("M6.3 12.6h3.4M6.9 14.4h2.2", "#6b6f76", 1.3)
    ],
    risk: [{ d: "M9.6 0.8L3.2 9.1h3.7L5.9 15.2l6.9-8.7H9z", fill: "#c0392b" }],
    lock: [
      line("M5.4 7.2V5.1a2.6 2.6 0 0 1 5.2 0v2.1", "#5b6470"),
      { d: "M3.4 7h9.2v7.6H3.4z", fill: "#5b6470" },
      line("M8 10v1.8", WHITE, 1.5)
    ],
    pin: [
      { d: "M8 1.1a4.7 4.7 0 0 0-4.7 4.7c0 3.5 4.7 9.1 4.7 9.1s4.7-5.6 4.7-9.1A4.7 4.7 0 0 0 8 1.1z", fill: "#8259c9" },
      { d: "M8 4.2a1.7 1.7 0 1 0 0 3.4a1.7 1.7 0 0 0 0-3.4z", fill: WHITE }
    ]
  };
  function iconParts(name) {
    return (ICON_SHAPES[name] ?? []).map((part) => svgEl("path", {
      d: part.d,
      fill: part.fill ?? "none",
      stroke: part.stroke ?? null,
      "stroke-width": part.stroke ? part.w ?? 1.6 : null,
      "stroke-linecap": part.stroke ? "round" : null,
      "stroke-linejoin": part.stroke ? "round" : null
    }));
  }
  function iconImage(name, size = 16) {
    return svgEl("svg", { class: "wbs-icon-image", viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true", focusable: "false" }, iconParts(name));
  }

  // frontend/src/view/nodecard.js
  var MAX_SUBJECT_WIDTH = 240;
  var MAX_LABEL_WIDTH = 110;
  var MIN_ISSUE_WIDTH = 120;
  var LABEL_PAD = 5;
  var LABEL_HEIGHT = 16;
  var EDGE_SHARE = 0.45;
  var DENSITIES = ["compact", "standard", "detailed"];
  var ROW_HEIGHT = 18;
  var PIECE_GAP = 4;
  var MAX_PERSON_WIDTH = 90;
  var BADGE_SIZE = 14;
  function graphemes(text) {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter(void 0, { granularity: "grapheme" }).segment(text), (part) => part.segment);
    }
    return Array.from(text);
  }
  function truncate(text, maxWidth, measure, style) {
    if (measure(text, style) <= maxWidth) return text;
    const parts = graphemes(text);
    let low = 0;
    let high = parts.length;
    while (low < high) {
      const middle2 = Math.ceil((low + high) / 2);
      if (measure(`${parts.slice(0, middle2).join("")}…`, style) <= maxWidth) low = middle2;
      else high = middle2 - 1;
    }
    return `${parts.slice(0, low).join("").trimEnd()}…`;
  }
  function extrasOf(node, lookups) {
    const density = DENSITIES.includes(lookups.density) ? lookups.density : "compact";
    const warnings = node.kind === "issue" ? lookups.warningsOf?.(node.key) ?? [] : [];
    const none = { pieces: [], progress: null, warnings };
    if (density === "compact") return none;
    const rollup = lookups.rollupOf?.(node.key) ?? null;
    if (!rollup) return none;
    const { locale } = lookups;
    if (!rollup.own) {
      const sums = shortParts(rollup, { locale });
      if (!sums.length) return none;
      const sumPieces = [{ text: "Σ", flag: null }];
      sums.forEach((part, index) => {
        if (index) sumPieces.push({ text: "·", flag: null });
        sumPieces.push(part);
      });
      return { pieces: sumPieces, progress: rollup.done, warnings };
    }
    if (density !== "detailed" || node.kind !== "issue") return none;
    const { data } = node;
    const parts = [];
    const person = data.assigned_to_id == null ? null : lookups.users?.[data.assigned_to_id]?.name ?? `#${data.assigned_to_id}`;
    if (person) parts.push({ text: person, flag: null, person: true });
    if (data.due_date) parts.push({ text: formatDay(data.due_date, locale), flag: rollup.overdue ? "overdue" : null });
    if (data.estimated_hours != null && data.estimated_hours !== "") parts.push({ text: formatHours(Number(data.estimated_hours), locale), flag: null });
    const done = data.closed === true ? 100 : Number(data.done_ratio) || 0;
    parts.push({ text: `${done} %`, flag: null });
    const pieces = [];
    parts.forEach((part, index) => {
      if (index) pieces.push({ text: "·", flag: null });
      pieces.push(part);
    });
    return { pieces, progress: done, warnings };
  }
  var iconsOf = (node, lookups) => (lookups.iconsOf?.(node.key) ?? []).filter((name) => ICON_SHAPES[name]);
  function placeIcons(names, x0, centerY) {
    let x = x0;
    const icons = names.map((name) => {
      x += ICON_GAP;
      const icon = { name, x, y: centerY - ICON_SIZE / 2 };
      x += ICON_SIZE;
      return icon;
    });
    return { icons, right: x };
  }
  function secondRow(pieces, x0, y, measure) {
    const style = { size: FONT_SIZES.sum };
    const lines = [];
    let x = x0;
    pieces.forEach((piece, index) => {
      if (index) x += PIECE_GAP;
      const text = piece.person ? truncate(piece.text, MAX_PERSON_WIDTH, measure, style) : piece.text;
      lines.push({ text, x, y, cls: piece.flag ? `wbs-sum wbs-flag wbs-flag-${piece.flag}` : "wbs-sum" });
      x += measure(text, style);
    });
    return { lines, right: x };
  }
  function cardContent(node, lookups, measure) {
    const flags = { state: node.state ?? null, removed: node.removed === true, held: Boolean(node.held) };
    const extras = extrasOf(node, lookups);
    if (node.kind === "project") return { ...projectCard(node, measure, extras, iconsOf(node, lookups)), ...flags };
    if (node.kind === "group") return { ...groupCard(node, lookups, measure, extras), icons: [], ...flags };
    const { data } = node;
    const idText = data.id == null ? "+" : `#${data.id}`;
    const idStyle = { size: FONT_SIZES.id };
    const subjectStyle = { size: FONT_SIZES.subject };
    const subject = truncate(data.subject || "", MAX_SUBJECT_WIDTH, measure, subjectStyle);
    const h = 28;
    const baseline = 18;
    let x = 12;
    const lines = [{ text: idText, x, y: baseline, cls: "wbs-id" }];
    x += measure(idText, idStyle) + 6;
    lines.push({ text: subject, x, y: baseline, cls: "wbs-subject" });
    x += measure(subject, subjectStyle);
    if (node.extParent != null) {
      const ext = `${node.extOmitted ? "⋯" : "↗"} #${node.extParent}`;
      x += 8;
      lines.push({ text: ext, x, y: baseline, cls: "wbs-ext" });
      x += measure(ext, { size: FONT_SIZES.ext });
    }
    const marks = placeIcons(iconsOf(node, lookups), x, h / 2);
    x = marks.right;
    const labelName = lookups.labelOf?.(node) || null;
    let label = null;
    if (labelName) {
      const style = { size: FONT_SIZES.label, weight: "600" };
      const text = truncate(labelName, MAX_LABEL_WIDTH, measure, style);
      const labelWidth = Math.ceil(measure(text, style) + 2 * LABEL_PAD);
      x += 8;
      label = { text, x, y: (h - LABEL_HEIGHT) / 2, w: labelWidth, h: LABEL_HEIGHT };
      x += labelWidth;
    }
    let badge = null;
    if (extras.warnings.length) {
      const count = extras.warnings.length;
      const badgeWidth = BADGE_SIZE + (count > 1 ? 9 : 0);
      x += 6;
      badge = { count, rules: extras.warnings, x, y: (h - BADGE_SIZE) / 2, w: badgeWidth };
      x += badgeWidth;
    }
    let height = h;
    let progress = null;
    if (extras.pieces.length) {
      const row = secondRow(extras.pieces, 12, h + 5, measure);
      lines.push(...row.lines);
      x = Math.max(x, row.right);
      height = h + ROW_HEIGHT;
    }
    const scale = scaleOf(lookups);
    const color = scale.colorOf(data);
    const title = `${data.id == null ? "" : idText} ${data.subject || ""}`.trim();
    const width = data.subject || label ? Math.ceil(x + 10) : Math.max(MIN_ISSUE_WIDTH, Math.ceil(x + 10));
    if (extras.pieces.length && extras.progress != null) progress = { x: 12, y: height - 7, w: width - 22, value: extras.progress };
    return {
      kind: "issue",
      w: width,
      h: height,
      progress,
      badge,
      icons: marks.icons,
      barColor: color,
      tint: tint(color),
      edge: tint(color, EDGE_SHARE),
      colorKey: scale.keyOf(data),
      label,
      title: labelName ? `${title} · ${labelName}` : title,
      ext: node.extParent == null ? null : { id: node.extParent, omitted: node.extOmitted ?? null },
      lines,
      subjectX: lines[1].x,
      // hier beginnt der Betreff; die Eingabe zum Umbenennen setzt dort an
      ...flags
    };
  }
  function projectCard(node, measure, extras, iconNames = []) {
    const isRoot = node.parent === null;
    const style = { size: isRoot ? FONT_SIZES.root : FONT_SIZES.name, weight: "600" };
    const name = truncate(node.data.name || "", MAX_SUBJECT_WIDTH + 60, measure, style);
    const padding = isRoot ? 18 : 14;
    const h = isRoot ? 44 : 32;
    const base = {
      kind: isRoot ? "root" : "project",
      barColor: null,
      tint: null,
      edge: null,
      colorKey: null,
      label: null,
      badge: null,
      title: node.data.name || ""
    };
    const nameWidth = measure(name, style);
    if (!extras.pieces.length) {
      const plainMarks = placeIcons(iconNames, padding + nameWidth, h / 2);
      return {
        ...base,
        w: Math.ceil(plainMarks.right + padding),
        h,
        progress: null,
        icons: plainMarks.icons,
        lines: [{ text: name, x: padding, y: h / 2 + (isRoot ? 6 : 5), cls: "wbs-name" }]
      };
    }
    const top = isRoot ? 24 : 19;
    const marks = placeIcons(iconNames, padding + nameWidth, top - 5);
    const row = secondRow(extras.pieces, padding, top + 17, measure);
    const w = Math.ceil(Math.max(marks.right, row.right) + padding);
    const height = h + ROW_HEIGHT;
    return {
      ...base,
      w,
      h: height,
      radius: 16,
      icons: marks.icons,
      progress: extras.progress == null ? null : { x: padding, y: height - 9, w: w - 2 * padding, value: extras.progress },
      lines: [{ text: name, x: padding, y: top, cls: "wbs-name" }, ...row.lines]
    };
  }
  function groupCard(node, lookups, measure, extras) {
    const { data } = node;
    const style = { size: FONT_SIZES.name, weight: "600" };
    const countStyle = { size: FONT_SIZES.sum };
    const name = truncate(data.name || "", MAX_SUBJECT_WIDTH, measure, style);
    const count = String(data.count);
    const padding = 14;
    const h = 32;
    const countX = padding + measure(name, style) + 8;
    const headRight = countX + measure(count, countStyle);
    const scale = scaleOf(lookups);
    const color = scale.mode === data.field ? scale.colorOf({ [data.field]: data.value }) : null;
    const base = {
      kind: "group",
      barColor: null,
      tint: color ? tint(color) : null,
      edge: color ? tint(color, EDGE_SHARE) : null,
      colorKey: null,
      label: null,
      badge: null,
      title: `${data.name} (${data.count})`
    };
    const head = (y) => [{ text: name, x: padding, y, cls: "wbs-name" }, { text: count, x: countX, y, cls: "wbs-group-count" }];
    if (!extras.pieces.length) return { ...base, w: Math.ceil(headRight + padding), h, progress: null, lines: head(h / 2 + 5) };
    const top = 19;
    const row = secondRow(extras.pieces, padding, top + 17, measure);
    const w = Math.ceil(Math.max(headRight, row.right) + padding);
    const height = h + ROW_HEIGHT;
    return {
      ...base,
      w,
      h: height,
      radius: 16,
      progress: extras.progress == null ? null : { x: padding, y: height - 9, w: w - 2 * padding, value: extras.progress },
      lines: [...head(top), ...row.lines]
    };
  }
  var fallbackScales = /* @__PURE__ */ new WeakMap();
  function scaleOf(lookups) {
    if (lookups.scale) return lookups.scale;
    const statuses = lookups.statuses ?? {};
    let scale = fallbackScales.get(statuses);
    if (!scale) {
      scale = colorScale("status_id", { statuses });
      fallbackScales.set(statuses, scale);
    }
    return scale;
  }
  function signatureOf(node, lookups) {
    const { data } = node;
    const flags = `${node.state ?? ""}|${node.removed === true}|${Boolean(node.held)}|${node.kind === "group" ? "" : iconsOf(node, lookups).join(",")}`;
    const extras = JSON.stringify(extrasOf(node, lookups));
    if (node.kind === "project") return `p|${node.parent === null}|${flags}|${extras}|${data.name}`;
    const scale = scaleOf(lookups);
    if (node.kind === "group") {
      const color = scale.mode === data.field ? scale.colorOf({ [data.field]: data.value }) : "";
      return `g|${data.field}|${data.value}|${data.count}|${color}|${extras}|${data.name}`;
    }
    const look = `${scale.colorOf(data)}|${scale.keyOf(data) ?? ""}|${lookups.labelOf?.(node) ?? ""}`;
    return `i|${data.id}|${data.closed === true}|${node.extParent ?? ""}${node.extOmitted ?? ""}|${flags}|${look}|${extras}|${data.subject}`;
  }
  function createCardCache(measure) {
    let previous = /* @__PURE__ */ new Map();
    let current = /* @__PURE__ */ new Map();
    let statuses = null;
    return {
      begin(lookups) {
        previous = lookups.statuses === statuses ? current : /* @__PURE__ */ new Map();
        statuses = lookups.statuses;
        current = /* @__PURE__ */ new Map();
      },
      get(node, lookups) {
        let entry = current.get(node.key);
        if (!entry) {
          const signature = signatureOf(node, lookups);
          const old = previous.get(node.key);
          if (old && old.signature === signature) {
            entry = old;
          } else {
            const card = cardContent(node, lookups, measure);
            card.closed = node.kind === "issue" && node.data.closed === true;
            entry = { signature, card };
          }
          current.set(node.key, entry);
        }
        return entry.card;
      }
    };
  }

  // frontend/src/view/frames.js
  var FRAME_PAD = 6;
  var FRAME_LABEL_H = 14;
  var FRAME_LABEL_INSET = 10;
  var LABEL_STYLE = { size: 10, weight: "600" };
  var HANDLE_W = 22;
  function frameLabel(rect, measure) {
    if (!rect.label) return { text: "", labelW: HANDLE_W };
    const text = truncate(rect.label, Math.max(40, rect.w - 2 * FRAME_LABEL_INSET - 12), measure, LABEL_STYLE);
    return { text, labelW: Math.ceil(measure(text, LABEL_STYLE) + 12) };
  }
  function drawnMembers(frame, boxes, descendantsOf) {
    if (frame.kind === "branch") {
      const top = frame.nodes[0];
      if (!boxes.has(top)) return [];
      return [top, ...descendantsOf(top).filter((key) => boxes.has(key))];
    }
    return frame.nodes.filter((key) => boxes.has(key));
  }
  function frameRects(frames, { boxes, descendantsOf, reachOf = null }) {
    const drawn = [];
    frames.forEach((frame, index) => {
      const members = drawnMembers(frame, boxes, descendantsOf);
      if (members.length) drawn.push({ frame, index, members: new Set(members) });
    });
    drawn.sort((a, b) => a.members.size - b.members.size || b.index - a.index);
    const done = [];
    for (const entry of drawn) {
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      const cover = (x1, y1, x2, y2) => {
        if (x1 < left) left = x1;
        if (y1 < top) top = y1;
        if (x2 > right) right = x2;
        if (y2 > bottom) bottom = y2;
      };
      for (const key of entry.members) {
        const box = boxes.get(key);
        const reach = Math.max(0, Number(reachOf?.(key)) || 0);
        cover(box.dir < 0 ? box.x - reach : box.x, box.y, box.dir < 0 ? box.x + box.w : box.x + box.w + reach, box.y + box.h);
      }
      for (const inner of done) {
        if (inner.members.size > entry.members.size) continue;
        let inside = true;
        for (const key of inner.members) {
          if (!entry.members.has(key)) {
            inside = false;
            break;
          }
        }
        if (inside) cover(inner.rect.x, inner.rect.y - FRAME_LABEL_H / 2, inner.rect.x + inner.rect.w, inner.rect.y + inner.rect.h);
      }
      const edge = FRAME_PAD + FRAME_LABEL_H / 2;
      entry.rect = {
        key: entry.frame.key,
        label: entry.frame.label,
        color: entry.frame.color,
        x: left - FRAME_PAD,
        y: top - edge,
        w: right - left + 2 * FRAME_PAD,
        h: bottom - top + edge + FRAME_PAD
      };
      done.push(entry);
    }
    return done.reverse().map((entry) => entry.rect);
  }
  function framePads(frames, { parentOf, childrenOf }) {
    const pads = /* @__PURE__ */ new Map();
    const add = (key, top, bottom) => {
      const pad = pads.get(key) ?? { top: 0, bottom: 0 };
      pads.set(key, { top: pad.top + top, bottom: pad.bottom + bottom });
    };
    const TOP = FRAME_LABEL_H + FRAME_PAD;
    for (const frame of frames) {
      if (frame.kind === "branch") {
        if (frame.nodes.length) add(frame.nodes[0], TOP, FRAME_PAD);
        continue;
      }
      const groups = /* @__PURE__ */ new Map();
      for (const key of frame.nodes) {
        const parent = parentOf(key);
        if (parent == null) continue;
        if (!groups.has(parent)) groups.set(parent, /* @__PURE__ */ new Set());
        groups.get(parent).add(key);
      }
      for (const [parent, members] of groups) {
        const shown = childrenOf(parent).filter((key) => members.has(key));
        if (!shown.length) continue;
        add(shown[0], TOP, 0);
        add(shown[shown.length - 1], 0, FRAME_PAD);
      }
    }
    return pads;
  }

  // frontend/src/app/layout.js
  function createLayout({ state, collapsedNow }) {
    const shownFrames = () => state.controller && !state.groupBy ? state.controller.frames() : [];
    function computeLayout(sizeOf, entryOf = state.controller.layoutEntry) {
      const collapsed = collapsedNow();
      const root = state.mapView.rootKey;
      const entry = state.groupBy ? () => null : state.focusKey == null ? entryOf : (key) => {
        const stored = entryOf(key);
        if (state.mapView.parentOf(key) !== root) return stored;
        const side = state.focusSides.get(key) ?? null;
        return stored || side ? { ...stored, side } : stored;
      };
      const drawnKids = (key) => key !== root && collapsed.has(key) ? [] : state.mapView.kidsOf(key);
      const frames = shownFrames();
      const pads = frames.length ? framePads(frames, { parentOf: state.mapView.parentOf, childrenOf: drawnKids }) : null;
      return layoutMindmap({
        rootKey: root,
        childrenOf: drawnKids,
        sizeOf,
        entryOf: entry,
        padOf: pads ? (key) => pads.get(key) ?? null : null,
        // Eine Gruppe wiegt, was ihr Block hoch ist – ob sie gerade zugeklappt ist oder nicht.
        weightOf: state.groupBy ? (key) => Math.min(state.mapView.kidsOf(key).length, gridRows(state.mapView.kidsOf(key).length)) + 2 : (key) => leavesBelow(state.mapView, key),
        // In einer Gruppen-Sicht stehen die Tickets einer Gruppe als Block aus Spalten neben ihr.
        wrapOf: state.groupBy ? (key) => isGroupKey(key) ? gridRows(state.mapView.kidsOf(key).length) : 0 : null
      });
    }
    return { computeLayout, shownFrames };
  }

  // frontend/src/app/live.js
  var unknown = new Proxy(/* @__PURE__ */ Object.create(null), {
    get(target, name) {
      if (typeof name === "symbol") return void 0;
      throw new ReferenceError(`Zustand „${name}“ ist diesem Modul nicht gereicht`);
    },
    set(target, name) {
      throw new ReferenceError(`Zustand „${String(name)}“ ist diesem Modul nicht gereicht`);
    }
  });
  function createLive(cells) {
    return function live(read, write = []) {
      const state = Object.create(unknown);
      for (const name of [...read, ...write]) {
        if (!Object.hasOwn(cells, name)) throw new ReferenceError(`Zustand „${name}“ gibt es nicht`);
        const [get, set] = cells[name];
        const writable = write.includes(name);
        if (writable && !set) throw new ReferenceError(`Zustand „${name}“ lässt sich nicht schreiben`);
        Object.defineProperty(state, name, { enumerable: true, get, set: writable ? set : void 0 });
      }
      return Object.freeze(state);
    };
  }

  // frontend/src/ui/decormenu.js
  function swatch(color) {
    const mark = el("span", { class: "wbs-swatch" });
    if (color) mark.style.background = color;
    else mark.classList.add("wbs-swatch-none");
    return mark;
  }
  function decorItems({ keys, controller, reasonOf: reasonOf2, grouped = false, done = () => {
  } }) {
    const blocked = reasonOf2(controller.can.decorate(keys));
    const now = () => keys.map((key) => controller.decorOf(key));
    const colorItems = () => {
      const colors = now().map((decor) => decor.color ?? null);
      const current = colors.every((color) => color === colors[0]) ? colors[0] : void 0;
      const pick = (color) => () => done(controller.setColor(keys, color));
      return [
        { name: "c-none", label: t("decor.no_color"), mark: swatch(null), checked: current === null, onSelect: pick(null) },
        ...COLORS.map((name) => ({
          name: `c-${name}`,
          label: t(`decor.colors.${name}`),
          mark: swatch(BRANCH_COLORS[name]),
          checked: current === name,
          onSelect: pick(name)
        }))
      ];
    };
    const iconItems = () => {
      const lists = now().map((decor) => decor.icons);
      return [
        ...ICONS.map((name) => ({
          name: `s-${name}`,
          label: t(`decor.icon_names.${name}`),
          mark: iconImage(name),
          toggle: true,
          checked: lists.every((icons) => icons.includes(name)),
          disabled: reasonOf2(controller.can.icon(keys, name)),
          lockable: t("rules.icons_full"),
          // nach dem dritten Häkchen: Das Menü hält den Platz für den Grund frei
          onSelect: () => done(controller.toggleIcon(keys, name))
        })),
        {
          name: "icons-clear",
          label: t("decor.icons_clear"),
          separator: true,
          disabled: lists.some((icons) => icons.length) ? null : t("decor.no_icons"),
          lockable: t("decor.no_icons"),
          // nach dem letzten abgewählten Häkchen
          onSelect: () => done(controller.clearIcons(keys))
        }
      ];
    };
    return [
      { name: "color", label: t("decor.color"), separator: true, disabled: blocked ?? (grouped ? t("decor.color_grouped") : null), items: colorItems },
      { name: "icons", label: t("decor.icons"), disabled: blocked, items: iconItems }
    ];
  }

  // frontend/src/ui/framemenu.js
  function frameActions({ frame, controller, reasonOf: reasonOf2, rename, done = () => {
  } }) {
    const blocked = reasonOf2(controller.can.frame());
    return [
      { name: "frame-rename", label: t("frame.rename"), disabled: blocked, onSelect: () => rename(frame.key) },
      {
        name: "frame-color",
        label: t("frame.color"),
        disabled: blocked,
        items: () => COLORS.map((name) => ({
          name: `c-${name}`,
          label: t(`decor.colors.${name}`),
          mark: swatch(BRANCH_COLORS[name]),
          checked: frame.color === name,
          onSelect: () => done(controller.updateFrame(frame.key, { color: name }))
        }))
      },
      { name: "frame-remove", label: t("frame.remove"), disabled: blocked, onSelect: () => done(controller.removeFrame(frame.key)) }
    ];
  }
  function frameItems({ keys, controller, reasonOf: reasonOf2, create, rename, done }) {
    const many = keys.length > 1;
    const items = () => {
      const own = many ? [] : controller.frames().filter((frame) => frame.nodes.includes(keys[0]));
      return [
        { name: "frame-new", label: t(many ? "frame.new_selection" : "frame.new_branch"), onSelect: () => create(many ? "nodes" : "branch", keys) },
        ...own.map((frame, index) => ({
          name: `frame-${frame.key}`,
          label: frame.label || t("frame.unnamed"),
          mark: swatch(BRANCH_COLORS[frame.color]),
          separator: index === 0,
          items: () => frameActions({ frame, controller, reasonOf: reasonOf2, rename, done })
        }))
      ];
    };
    return [{ name: "frame", label: t("frame.title"), disabled: reasonOf2(controller.can.frame(keys)), items }];
  }

  // frontend/src/ui/menu.js
  var HOVER_MS = 160;
  var MARGIN2 = 4;
  var reasonCounter = 0;
  function openMenu({ parent, x, y, title = "", items, onClose = () => {
  } }) {
    const levels = [];
    let closed = false;
    let hoverTimer = null;
    let keyed = false;
    const reasonOf2 = (def) => def.disabled && def.disabled !== def.label ? def.disabled : "";
    const reasonIds = /* @__PURE__ */ new WeakMap();
    const reasonId = (def) => {
      if (!reasonIds.has(def)) {
        reasonCounter += 1;
        reasonIds.set(def, `wbs-menu-reason-${reasonCounter}`);
      }
      return reasonIds.get(def);
    };
    function rowFor(def) {
      const radio = def.checked !== void 0;
      const row = el("div", {
        class: "wbs-menu-item",
        role: radio ? def.toggle ? "menuitemcheckbox" : "menuitemradio" : "menuitem",
        tabindex: "-1",
        "data-name": def.name,
        "data-hint": def.hint || null,
        "aria-keyshortcuts": def.hint || null,
        "aria-checked": radio ? String(def.checked === true) : null,
        "aria-disabled": def.disabled ? "true" : null,
        "aria-describedby": reasonOf2(def) ? reasonId(def) : null,
        "aria-haspopup": def.items ? "menu" : null,
        "aria-expanded": def.items ? "false" : null,
        title: def.disabled || null,
        text: def.label
      });
      if (def.mark) {
        def.mark.classList.add("wbs-menu-mark");
        row.prepend(def.mark);
      }
      return row;
    }
    function fill(level, defs, heading = "") {
      level.rows = [];
      const children = [];
      if (heading) children.push(el("div", { class: "wbs-menu-title", role: "presentation", text: heading }));
      for (const def of defs) {
        if (def.separator && children.length) children.push(el("div", { class: "wbs-menu-separator", role: "separator" }));
        const row = rowFor(def);
        level.rows.push({ def, row });
        children.push(row);
      }
      level.reason = level.reason ?? el("div", { class: "wbs-menu-reason", "aria-hidden": "true", hidden: true });
      showReason(level, null);
      const described = defs.filter((def) => reasonOf2(def));
      children.push(level.reason, el("div", { hidden: true }, described.map((def) => el("span", { id: reasonId(def), text: reasonOf2(def) }))));
      level.box.replaceChildren(...children);
    }
    function showReason(level, entry) {
      const { box, reason } = level;
      const text = entry ? reasonOf2(entry.def) : "";
      reason.textContent = text;
      reason.hidden = !text && !level.keepReason;
      box.style.scrollPaddingBottom = reason.hidden ? "" : `${reason.offsetHeight}px`;
    }
    function place(level, at) {
      const { box, reason } = level;
      box.style.left = "0px";
      box.style.top = "0px";
      box.style.width = "";
      box.style.maxHeight = "";
      reason.style.minHeight = "";
      const reasons = [...new Set(level.rows.flatMap(({ def }) => [reasonOf2(def), def.lockable]).filter(Boolean))];
      const largest = (measure) => Math.max(...["", ...reasons].map((text) => {
        reason.textContent = text;
        reason.hidden = !text;
        return measure();
      }));
      const width = Math.ceil(largest(() => box.getBoundingClientRect().width));
      box.style.width = `${width}px`;
      const foot = largest(() => reason.getBoundingClientRect().height);
      reason.style.minHeight = `${foot}px`;
      const height = box.getBoundingClientRect().height;
      level.keepReason = foot > 0 && box.scrollHeight > box.clientHeight;
      if (!level.keepReason) reason.style.minHeight = "";
      showReason(level, entryOf(level, document.activeElement));
      const maxLeft = Math.max(MARGIN2, window.innerWidth - width - MARGIN2);
      const maxTop = Math.max(MARGIN2, window.innerHeight - height - MARGIN2);
      let left;
      let top;
      if (level.owner) {
        const rect = level.owner.getBoundingClientRect();
        left = rect.right - 2;
        if (left > maxLeft) left = rect.left - width + 2;
        top = rect.top - 5;
      } else {
        left = at.x;
        top = at.y;
      }
      top = Math.min(Math.max(MARGIN2, top), maxTop);
      box.style.left = `${Math.min(Math.max(MARGIN2, left), maxLeft)}px`;
      box.style.top = `${top}px`;
      box.style.maxHeight = `${window.innerHeight - MARGIN2 - top}px`;
    }
    function addLevel(defs, { owner = null, label, heading = "" }) {
      const box = el("div", { class: `wbs-menu${owner ? " wbs-submenu" : ""}`, role: "menu", "aria-label": label, tabindex: "-1" });
      const level = { box, rows: [], owner };
      fill(level, defs, heading);
      box.addEventListener("keydown", (event) => onKey(level, event));
      box.addEventListener("click", (event) => {
        const entry = entryOf(level, event.target);
        if (entry) activate(level, entry, false);
      });
      box.addEventListener("pointermove", (event) => {
        keyed = false;
        const entry = entryOf(level, event.target);
        if (!entry || document.activeElement === entry.row) return;
        entry.row.focus({ preventScroll: true });
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          if (closed || document.activeElement !== entry.row) return;
          if (entry.def.items && !entry.def.disabled) openSub(level, entry, false);
          else closeBelow(level);
        }, HOVER_MS);
      });
      box.addEventListener("focusin", (event) => showReason(level, entryOf(level, event.target)));
      box.addEventListener("contextmenu", (event) => event.preventDefault());
      parent.append(box);
      levels.push(level);
      return level;
    }
    const entryOf = (level, target) => {
      const row = target.closest?.(".wbs-menu-item");
      return row ? level.rows.find((entry) => entry.row === row) ?? null : null;
    };
    function closeBelow(level) {
      const index = levels.indexOf(level);
      if (index < 0) return;
      for (const lower of levels.splice(index + 1)) {
        lower.box.remove();
        lower.owner?.setAttribute("aria-expanded", "false");
      }
    }
    function focusFirst(level) {
      const entry = level.rows.find((item) => item.def.checked === true) ?? level.rows[0];
      if (entry && keyed) focusRow(entry.row);
      else (entry?.row ?? level.box).focus({ preventScroll: true });
    }
    function openSub(level, entry, takeFocus) {
      if (levels[levels.indexOf(level) + 1]?.owner === entry.row) {
        if (takeFocus) focusFirst(levels[levels.indexOf(level) + 1]);
        return;
      }
      closeBelow(level);
      const { def, row } = entry;
      let content;
      try {
        content = typeof def.items === "function" ? def.items() : def.items;
      } catch {
        content = Promise.reject(new Error("menu"));
      }
      const waiting = typeof content?.then === "function";
      const note = (name, label) => [{ name, label, disabled: label }];
      const sub = addLevel(waiting ? note("loading", t("menu_loading")) : shown(content), { owner: row, label: def.label });
      if (typeof def.items === "function" && !waiting) {
        sub.refill = (name) => {
          const inside = sub.box.contains(document.activeElement);
          fill(sub, shown(def.items()));
          if (inside) (sub.rows.find((item) => item.def.name === name)?.row ?? sub.box).focus({ preventScroll: true });
        };
      }
      row.setAttribute("aria-expanded", "true");
      place(sub);
      if (takeFocus) focusFirst(sub);
      if (!waiting) return;
      const settle2 = (defs) => {
        if (closed || !levels.includes(sub)) return;
        const inside = sub.box.contains(document.activeElement);
        fill(sub, defs);
        place(sub);
        if (inside) focusFirst(sub);
      };
      content.then((defs) => settle2(shown(defs)), () => settle2(note("failed", t("menu_failed"))));
    }
    const shown = (defs) => defs?.length ? defs : [{ name: "empty", label: t("menu_empty"), disabled: t("menu_empty") }];
    function activate(level, entry, viaKey) {
      const { def } = entry;
      if (def.disabled) return;
      if (def.items) {
        openSub(level, entry, viaKey);
        return;
      }
      if (def.toggle && level.refill) {
        def.onSelect?.();
        if (!closed && levels.includes(level)) level.refill(def.name);
        return;
      }
      close(true);
      def.onSelect?.();
    }
    function move(level, from, step) {
      const count = level.rows.length;
      if (!count) return;
      const index = level.rows.findIndex((entry) => entry.row === from);
      const next = index < 0 ? step > 0 ? 0 : count - 1 : (index + step + count) % count;
      focusRow(level.rows[next].row);
    }
    function focusRow(row) {
      if (!row) return;
      row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: "nearest" });
    }
    function onKey(level, event) {
      event.stopPropagation();
      keyed = true;
      const entry = entryOf(level, event.target);
      const backToOwner = () => {
        const { owner } = level;
        closeBelow(levels[levels.indexOf(level) - 1]);
        owner.focus({ preventScroll: true });
      };
      let handled = true;
      if (event.key === "ArrowDown") move(level, entry?.row, 1);
      else if (event.key === "ArrowUp") move(level, entry?.row, -1);
      else if (event.key === "Home") focusRow(level.rows[0]?.row);
      else if (event.key === "End") focusRow(level.rows[level.rows.length - 1]?.row);
      else if (event.key === "ArrowRight") {
        if (entry?.def.items && !entry.def.disabled) openSub(level, entry, true);
      } else if (event.key === "ArrowLeft") {
        if (level.owner) backToOwner();
      } else if (event.key === "Enter" || event.key === " ") {
        if (entry) activate(level, entry, true);
      } else if (event.key === "Escape") {
        if (level.owner) backToOwner();
        else close(false);
      } else if (event.key === "Tab") {
        close(false);
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const letter = event.key.toLocaleLowerCase();
        const start2 = level.rows.findIndex((item) => item.row === entry?.row);
        for (let offset = 1; offset <= level.rows.length; offset++) {
          const candidate = level.rows[(start2 + offset + level.rows.length) % level.rows.length];
          if (candidate.def.label.toLocaleLowerCase().startsWith(letter)) {
            focusRow(candidate.row);
            break;
          }
        }
      } else {
        handled = false;
      }
      if (handled) event.preventDefault();
    }
    const outside2 = (event) => {
      if (!levels.some((level) => level.box.contains(event.target))) close(false);
    };
    const away = () => close(false);
    const scrolled = (event) => {
      if (!levels.some((level) => level.box.contains(event.target))) close(false);
    };
    function close(selected) {
      if (closed) return;
      closed = true;
      clearTimeout(hoverTimer);
      document.removeEventListener("pointerdown", outside2, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("wheel", scrolled, true);
      for (const level of levels.splice(0)) level.box.remove();
      onClose(selected);
    }
    const root = addLevel(items, { label: title || t("menu"), heading: title });
    place(root, { x, y });
    focusFirst(root);
    document.addEventListener("pointerdown", outside2, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("wheel", scrolled, true);
    return {
      close: () => close(false),
      get open() {
        return !closed;
      }
    };
  }

  // frontend/src/app/menus.js
  var MENU_FIELDS = ["tracker_id", "status_id", "priority_id", "assigned_to_id", "fixed_version_id", "done_ratio"];
  var MENU_FIELDS_MANY = ["status_id", "assigned_to_id", "priority_id", "tracker_id", "fixed_version_id"];
  var DONE_STEPS3 = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  function createMenus({
    state,
    container,
    focusMap,
    reasonOf: reasonOf2,
    pick,
    toggleNode,
    setFocus,
    fitMap,
    arranged,
    resetWholeLayout,
    startCreate,
    startRename,
    createFrame,
    startFrameRename,
    cutVerdict,
    startCut,
    pasteVerdict,
    pasteInto
  }) {
    function showMenu(key, x, y) {
      state.menu?.close();
      state.editor?.commit();
      const group = isGroupKey(key);
      if (key && !(group ? state.mapView?.has(key) : state.controller.tree.nodes.has(key))) return;
      if (group || key && !state.controller.isSelected(key)) pick(key);
      const keys = key && !group && state.controller.selected.length > 1 ? state.controller.selected : null;
      const spec = !key ? emptyMenu() : group ? groupMenu(key) : keys ? manyMenu(keys) : nodeMenu(key);
      state.menu = openMenu({
        parent: container,
        x,
        y,
        ...spec,
        onClose: () => {
          state.menu = null;
          focusMap();
        }
      });
    }
    const editReason = (keys) => keys.map((key) => reasonOf2(state.controller.can.rename(key))).find(Boolean) ?? null;
    async function fieldChoices(keys, field) {
      await state.controller.ensureDetails(keys);
      const blocked = (reason) => [{ name: "blocked", label: t(reason), disabled: t(reason) }];
      const choose = (value) => () => state.controller.setField(keys, field, value);
      if (field === "done_ratio") {
        const verdict = state.controller.can.setField(keys, field);
        if (!verdict.ok) return blocked(verdict.reason);
        const values = keys.map((key) => state.controller.valueOf(key, field) ?? 0);
        const current = values.every((value) => value === values[0]) ? values[0] : void 0;
        return DONE_STEPS3.map((value) => ({ name: `v${value}`, label: `${value} %`, checked: current === value, onSelect: choose(value) }));
      }
      const choices = state.controller.choicesFor(keys, field);
      if (!choices.ok) return blocked(choices.reason);
      const items = choices.values.map((value) => ({
        name: `v${value}`,
        label: lookupName(state.controller.payload, field, value),
        checked: sameValue2(choices.current, value),
        onSelect: choose(value)
      }));
      if (!choices.required) items.unshift({ name: "none", label: t("legend_none"), checked: choices.current === null, onSelect: choose(null) });
      return items;
    }
    const fieldItems = (keys, fields) => fields.map((field, index) => ({
      name: field,
      label: t(`fields.${field}`),
      disabled: editReason(keys),
      separator: index === 0,
      items: () => fieldChoices(keys, field)
    }));
    const decorMenu = (keys) => [
      ...decorItems({ keys, controller: state.controller, reasonOf: reasonOf2, grouped: state.groupBy != null, done: arranged }),
      ...frameItems({ keys, controller: state.controller, reasonOf: reasonOf2, create: createFrame, rename: startFrameRename, done: arranged })
    ];
    function showFrameMenu(key, x, y) {
      state.menu?.close();
      state.editor?.commit();
      const frame = state.controller.frames().find((item) => item.key === key);
      if (!frame) return;
      state.menu = openMenu({
        parent: container,
        x,
        y,
        title: frame.label || t("frame.unnamed"),
        items: frameActions({ frame, controller: state.controller, reasonOf: reasonOf2, rename: startFrameRename, done: arranged }),
        onClose: () => {
          state.menu = null;
          focusMap();
        }
      });
    }
    function openInRedmine(node) {
      const url = node.kind === "project" ? `${container.dataset.projectsUrl}/${encodeURIComponent(node.data.identifier)}` : `${container.dataset.issuesUrl}/${node.id}`;
      window.open(url, "_blank", "noopener");
    }
    function nodeMenu(key) {
      const { tree, can } = state.controller;
      const node = tree.nodes.get(key);
      const items = [];
      const add = (name, label, verdict, onSelect, extra = {}) => items.push({ name, label, disabled: reasonOf2(verdict), onSelect, ...extra });
      const focusItem = () => {
        if (key !== state.mapView.rootKey) items.push({ name: "focus", label: t("focus.set"), hint: "F", onSelect: () => setFocus(key) });
        else if (state.focusKey != null) items.push({ name: "unfocus", label: t("focus.leave_menu"), hint: t("key_shift_f"), onSelect: () => setFocus(null) });
      };
      if (node.kind === "project") {
        add("child", t("menu_new_issue"), can.child(key), () => startCreate(key, false), { hint: t("key_tab") });
        if (key !== tree.rootKey) add("reset-position", t("reset_position"), can.resetPosition(key), () => state.controller.resetPosition(key), { separator: true });
        add("paste", t("cut.paste"), pasteVerdict(key), () => pasteInto(key), { separator: true, hint: `${modKeyName()}+V` });
        items.push(...decorMenu([key]));
        add("open", t("menu_open"), OK4, () => openInRedmine(node), { separator: true });
        focusItem();
        return { title: node.data.name || "", items };
      }
      const restore = can.restore(key).ok;
      add("child", t("add_child"), can.child(key), () => startCreate(key, false), { hint: t("key_tab") });
      add("sibling", t("add_sibling"), key === state.focusKey ? FOCUS_ROOT : can.sibling(key), () => startCreate(key, true), { hint: t("key_enter") });
      add("rename", t("rename"), can.rename(key), () => startRename(key), { hint: "F2" });
      items.push(...fieldItems([key], MENU_FIELDS));
      add("reset-position", t("reset_position"), can.resetPosition(key), () => state.controller.resetPosition(key), { separator: true });
      if (node.extParent != null) add("detach", t("menu_detach"), can.detach(key), () => state.controller.detach(key));
      add("cut", t("cut.cut"), cutVerdict([key]), () => startCut([key]), { separator: true, hint: `${modKeyName()}+X` });
      add("paste", t("cut.paste"), pasteVerdict(key), () => pasteInto(key), { hint: `${modKeyName()}+V` });
      items.push(...decorMenu([key]));
      add("open", t("menu_open"), node.id == null ? { ok: false, reason: "rules.not_saved_yet" } : OK4, () => openInRedmine(node), { separator: true });
      focusItem();
      if (restore) add("remove", t("restore"), OK4, () => state.controller.restore(key), { separator: true });
      else add("remove", t("remove"), can.remove(key), () => state.controller.remove(key), { separator: true, hint: t("key_delete") });
      return { title: titleOf(node), items };
    }
    function manyMenu(keys) {
      const items = fieldItems(keys, MENU_FIELDS_MANY);
      items.push({
        name: "cut",
        label: t("cut.cut"),
        separator: true,
        hint: `${modKeyName()}+X`,
        disabled: reasonOf2(cutVerdict(state.controller.topmost(keys))),
        onSelect: () => startCut(keys)
      });
      items.push(...decorMenu(keys));
      items.push({
        name: "remove",
        label: t("remove"),
        separator: true,
        disabled: reasonOf2(state.controller.can.removeMany(keys)),
        onSelect: () => state.controller.removeMany(keys)
      });
      return { title: t("menu_many", { count: keys.length }), items };
    }
    function groupMenu(key) {
      const group = state.mapView.node(key);
      const items = [];
      if (state.mapView.kidsOf(key).length) {
        items.push({ name: "toggle", label: t(state.groupCollapsed.has(key) ? "expand" : "collapse"), hint: t("key_space"), onSelect: () => toggleNode(key) });
      }
      items.push({ name: "fit", label: t("fit"), separator: items.length > 0, onSelect: () => fitMap() });
      return { title: `${group.data.name} (${group.data.count})`, items };
    }
    function emptyMenu() {
      const { can } = state.controller;
      const root = state.mapView.rootKey;
      const items = [
        { name: "child", label: t(state.focusKey != null ? "add_child" : "menu_new_issue"), disabled: reasonOf2(can.child(root)), onSelect: () => startCreate(root, false) },
        { name: "fit", label: t("fit"), separator: true, onSelect: () => fitMap() }
      ];
      if (state.focusKey != null) items.push({ name: "unfocus", label: t("focus.leave_menu"), hint: t("key_shift_f"), onSelect: () => setFocus(null) });
      items.push({ name: "reset-layout", label: t("reset_layout"), disabled: reasonOf2(can.resetLayout()), onSelect: () => resetWholeLayout() });
      return { title: "", items };
    }
    return { showMenu, showFrameMenu };
  }

  // frontend/src/model/present.js
  var DEPTHS = [1, 2, 3];
  function presentationSteps({ rootKey, kidsOf, depth }) {
    const limit = Math.min(3, Math.max(1, Math.round(Number(depth)) || 1));
    const out = [rootKey];
    const seen = new Set(out);
    const walk = (key, level) => {
      for (const child of kidsOf(key)) {
        if (seen.has(child)) continue;
        if (level > 1 && !kidsOf(child).length) continue;
        seen.add(child);
        out.push(child);
        if (level < limit) walk(child, level + 1);
      }
    };
    walk(rootKey, 1);
    return out;
  }
  function branchKeys(key, kidsOf) {
    const out = /* @__PURE__ */ new Set([key]);
    const pending2 = [key];
    while (pending2.length) {
      for (const child of kidsOf(pending2.pop())) {
        if (out.has(child)) continue;
        out.add(child);
        pending2.push(child);
      }
    }
    return out;
  }

  // frontend/src/state/viewstate.js
  var PREFIX2 = "attoWbs:";
  function defaults() {
    return { collapsed: [], showClosed: false, zoom: null, panX: 0, panY: 0, colorBy: "status_id", legendOpen: true, detailsOpen: null, density: "standard", minimapOpen: true, filter: null, groupBy: null, export: normalizeExportOptions(null), presentDepth: 1, fresh: true };
  }
  var finite2 = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
  function loadViewState(storage, id) {
    const state = defaults();
    let stored;
    try {
      const raw = storage?.getItem(PREFIX2 + id);
      if (raw == null) return state;
      stored = JSON.parse(raw);
    } catch {
      return state;
    }
    if (!stored || typeof stored !== "object") return state;
    return {
      collapsed: Array.isArray(stored.collapsed) ? stored.collapsed.filter((key) => typeof key === "string") : [],
      showClosed: stored.showClosed === true,
      zoom: finite2(stored.zoom, null),
      panX: finite2(stored.panX, 0),
      panY: finite2(stored.panY, 0),
      colorBy: COLOR_MODES.includes(stored.colorBy) ? stored.colorBy : "status_id",
      legendOpen: stored.legendOpen !== false,
      detailsOpen: typeof stored.detailsOpen === "boolean" ? stored.detailsOpen : null,
      density: DENSITIES.includes(stored.density) ? stored.density : "standard",
      minimapOpen: stored.minimapOpen !== false,
      // Gruppen-Sicht: das Feld, nach dem die Tickets geordnet sind; null: die Hierarchie
      groupBy: GROUP_MODES.includes(stored.groupBy) ? stored.groupBy : null,
      // Der Filter, wie er gemerkt wurde; ob seine Werte noch gelten, prüft normalizeFilter mit den Kartendaten.
      filter: stored.filter && typeof stored.filter === "object" && !Array.isArray(stored.filter) ? stored.filter : null,
      export: normalizeExportOptions(stored.export),
      presentDepth: DEPTHS.includes(stored.presentDepth) ? stored.presentDepth : 1,
      fresh: false
    };
  }
  function saveViewState(storage, id, state) {
    const { collapsed, showClosed, zoom, panX, panY, colorBy, legendOpen, detailsOpen, density, minimapOpen, filter = null, groupBy = null, presentDepth = 1 } = state;
    try {
      storage?.setItem(PREFIX2 + id, JSON.stringify({
        collapsed,
        showClosed,
        zoom,
        panX,
        panY,
        colorBy,
        legendOpen,
        detailsOpen,
        density,
        minimapOpen,
        filter,
        groupBy,
        export: normalizeExportOptions(state.export),
        presentDepth
      }));
    } catch {
    }
  }

  // frontend/src/app/persist.js
  function createPersist({ state, view, viewId, viewport, safeStorage: safeStorage2 }) {
    let saveTimer = null;
    function spotToKeep() {
      if (!state.viewportReady) return { zoom: view.zoom, panX: view.panX, panY: view.panY };
      if (state.focusKey == null && state.groupBy == null) return state.presenting ? state.presenting.before : viewport.get();
      return state.outsideView ?? { zoom: null, panX: 0, panY: 0 };
    }
    function persist() {
      clearTimeout(saveTimer);
      saveTimer = null;
      const collapsed = state.controller ? [...state.controller.collapsed] : view.collapsed;
      saveViewState(safeStorage2(), viewId, {
        collapsed,
        showClosed: state.showClosed,
        colorBy: state.colorBy,
        legendOpen: state.legendOpen,
        detailsOpen: state.detailsChosen,
        density: state.density,
        minimapOpen: state.minimapOpen,
        groupBy: state.groupBy,
        filter: state.controller ? state.filter : view.filter,
        export: state.exportOptions,
        presentDepth: state.presentDepth,
        ...spotToKeep()
      });
    }
    function persistSoon() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(persist, 250);
    }
    window.addEventListener("pagehide", () => {
      if (saveTimer) persist();
    });
    return { persist, persistSoon };
  }

  // frontend/src/ui/hovertip.js
  var DELAY = 400;
  var GAP2 = 14;
  function createHoverTip(stage, { delay = DELAY } = {}) {
    const box = el("div", { class: "wbs-tip", role: "tooltip", hidden: true });
    stage.append(box);
    let timer = null;
    let waiting = null;
    let shown = null;
    function place(clientX, clientY) {
      const origin = stage.getBoundingClientRect();
      let left = clientX - origin.left + GAP2;
      let top = clientY - origin.top + GAP2;
      if (left + box.offsetWidth > origin.width - 4) left = clientX - origin.left - GAP2 - box.offsetWidth;
      if (top + box.offsetHeight > origin.height - 4) top = clientY - origin.top - GAP2 - box.offsetHeight;
      box.style.left = `${Math.max(4, left)}px`;
      box.style.top = `${Math.max(4, top)}px`;
    }
    function show(content, clientX, clientY) {
      const parts = [el("div", { class: "wbs-tip-title", text: content.title })];
      if (content.note) parts.push(el("div", { class: "wbs-tip-note", text: content.note }));
      if (content.lines.length) {
        if (content.caption) parts.push(el("div", { class: "wbs-tip-caption", text: content.caption }));
        parts.push(el("dl", { class: "wbs-tip-lines" }, content.lines.flatMap((line2) => [
          el("dt", { text: line2.label }),
          el("dd", { class: line2.flag ? `wbs-flag wbs-flag-${line2.flag}` : null, text: line2.value })
        ])));
      }
      if (content.warnings.length) {
        parts.push(el("ul", { class: "wbs-tip-warnings" }, content.warnings.map((text) => el("li", { text }))));
      }
      box.replaceChildren(...parts);
      box.hidden = false;
      place(clientX, clientY);
    }
    function hide() {
      clearTimeout(timer);
      timer = null;
      waiting = null;
      shown = null;
      box.hidden = true;
    }
    return {
      element: box,
      get shownFor() {
        return shown;
      },
      show,
      hide,
      // Stellt den Wecker für den Knoten id (neu). Über demselben Knoten bleibt ein
      // schon gezeigter Tooltip stehen; contentOf() wird erst beim Zeigen gefragt
      // und darf null liefern (dann erscheint nichts).
      schedule(id, contentOf, clientX, clientY) {
        if (shown === id) return;
        if (shown !== null) hide();
        clearTimeout(timer);
        waiting = id;
        timer = setTimeout(() => {
          timer = null;
          if (waiting !== id) return;
          waiting = null;
          const content = contentOf();
          if (!content) return;
          shown = id;
          show(content, clientX, clientY);
        }, delay);
      }
    };
  }

  // frontend/src/app/pointer.js
  var RENAME_CLICK_DELAY = 400;
  var DOUBLE_CLICK_MS = 350;
  function bindPointer({
    state,
    container,
    stage,
    svg,
    scene,
    locale,
    focusMap,
    manySelected,
    pick,
    toggleNode,
    rollupFor,
    setFocus,
    startRename,
    startFrameRename,
    showMenu,
    showFrameMenu
  }) {
    let renameTimer = null;
    let selectedAt = 0;
    scene.onToggle((key) => state.controller && toggleNode(key));
    scene.onSelect((key, event) => {
      if (!state.controller) return;
      focusMap();
      clearTimeout(renameTimer);
      const now = performance.now();
      if (isGroupKey(key)) {
        if (!(event.ctrlKey || event.metaKey || event.shiftKey)) pick(key);
        return;
      }
      if (key && (event.ctrlKey || event.metaKey || event.shiftKey)) {
        selectedAt = now;
        state.controller.select(key, event.shiftKey ? { add: true } : { toggle: true });
        return;
      }
      if (!key && (event.ctrlKey || event.metaKey || event.shiftKey)) return;
      const onTitle = event.target.classList?.contains("wbs-subject");
      const alone = state.controller.selected.length <= 1;
      if (key && key === state.controller.selection && alone && onTitle && now - selectedAt > RENAME_CLICK_DELAY) {
        if (event.detail <= 1) {
          renameTimer = setTimeout(() => {
            if (state.controller.selection === key && !manySelected() && !state.menu) startRename(key);
          }, DOUBLE_CLICK_MS);
        }
        return;
      }
      if (key !== state.controller.selection) selectedAt = now;
      pick(key);
    });
    svg.addEventListener("pointerdown", () => clearTimeout(renameTimer), true);
    svg.addEventListener("dblclick", (event) => {
      clearTimeout(renameTimer);
      if (!state.controller || !state.mapView || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target.closest?.(".wbs-toggle, .wbs-free-mark")) return;
      const label = event.target.closest?.(".wbs-frame-label");
      if (label) {
        startFrameRename(label.closest(".wbs-frame").dataset.key);
        return;
      }
      const key = event.target.closest?.(".wbs-node")?.dataset.key;
      if (!key || isGroupKey(key)) return;
      if (key === state.mapView.rootKey) setFocus(null);
      else if ((state.groupBy ? state.controller.childrenOf(key) : state.mapView.kidsOf(key)).length) setFocus(key);
    });
    const hoverTip = createHoverTip(stage);
    function tipContent(key) {
      const node = state.controller ? state.mapView?.node(key) ?? state.controller.tree.nodes.get(key) : null;
      if (!node || state.menu || state.editor) return null;
      return tipModel(node, {
        rollup: rollupFor(key),
        warnings: state.controller.warnings().byNode.get(key) ?? [],
        t,
        locale,
        today: state.controller.payload.today ?? null,
        tree: state.controller.tree,
        dayOf: state.controller.dayOf
      });
    }
    svg.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0 || state.menu || state.editor) {
        hoverTip.hide();
        return;
      }
      const key = event.target.closest?.(".wbs-node")?.dataset.key ?? null;
      if (key == null || event.target.closest(".wbs-toggle, .wbs-free-mark, .wbs-icon")) hoverTip.hide();
      else hoverTip.schedule(key, () => tipContent(key), event.clientX, event.clientY);
    });
    svg.addEventListener("pointerleave", () => hoverTip.hide());
    for (const type of ["pointerdown", "wheel", "keydown"]) container.addEventListener(type, () => hoverTip.hide(), true);
    svg.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (state.presenting) return;
      if (!state.controller || performance.now() - state.menuByKeyAt < 300) return;
      const frame = event.target.closest?.(".wbs-frame")?.dataset.key ?? null;
      if (frame != null) showFrameMenu(frame, event.clientX, event.clientY);
      else showMenu(event.target.closest?.(".wbs-node")?.dataset.key ?? null, event.clientX, event.clientY);
    });
    return { hoverTip };
  }

  // frontend/src/ui/presentdialog.js
  function openPresentDialog({ parent = document.body, depth = 1 }) {
    const start2 = DEPTHS.includes(depth) ? depth : 1;
    return openDialog({
      parent,
      name: "wbs-present-dialog",
      title: t("present.title"),
      confirm: t("present.start"),
      cancel: t("cancel"),
      body: [
        el("fieldset", {}, [
          el("legend", { text: t("present.depth") }),
          ...DEPTHS.map((value) => el("label", { class: "wbs-choice wbs-choice-row" }, [
            el("input", { type: "radio", name: "depth", value: String(value), checked: value === start2 }),
            el("span", { text: t(`present.depth_${value}`) })
          ]))
        ]),
        el("p", { class: "wbs-export-note", text: t("present.keys") })
      ],
      read: (form) => ({ depth: Number(form.elements.depth.value) || 1 }),
      none: null
    }).closed;
  }

  // frontend/src/ui/presenter.js
  function createPresenter(stage, handlers) {
    const act = (handler) => (event) => {
      event.stopPropagation();
      handler(event.detail === 0);
    };
    const button = (name, label, hint, handler) => el("button", { type: "button", name, title: hint, "aria-label": hint, text: label, onclick: act(handler) });
    const prev = button("present-prev", "‹", t("present.prev"), handlers.onPrev);
    const next = button("present-next", "›", t("present.next"), handlers.onNext);
    const close = button("present-close", "✕", t("present.close"), handlers.onClose);
    const position = el("span", { class: "wbs-present-position", "aria-hidden": "true" });
    const spoken = el("span", { class: "wbs-visually-hidden" });
    const title = el("div", { class: "wbs-present-title" });
    const lines = el("dl", { class: "wbs-present-lines" });
    const panel = el("div", { class: "wbs-present-panel", role: "status", "aria-live": "polite" }, [spoken, title, lines]);
    const controls = el("div", { class: "wbs-present-controls" }, [prev, position, next, close]);
    const bar = el("div", { class: "wbs-present-bar" }, [panel, controls]);
    const element = el("div", { class: "wbs-present", hidden: true }, [bar]);
    bar.addEventListener("click", (event) => event.stopPropagation());
    element.addEventListener("click", () => handlers.onNext());
    element.addEventListener("contextmenu", (event) => event.preventDefault());
    element.addEventListener("wheel", (event) => event.preventDefault(), { passive: false });
    stage.append(element);
    return {
      element,
      setShown(shown) {
        element.hidden = !shown;
      },
      get inset() {
        return element.hidden ? 0 : bar.offsetHeight;
      },
      buttons: [prev, next, close],
      render(step) {
        title.textContent = step.title;
        lines.replaceChildren(...step.lines.map((line2) => el("div", { class: "wbs-present-line" }, [
          el("dt", { text: line2.label }),
          el("dd", { class: line2.flag ? `wbs-flag wbs-flag-${line2.flag}` : null, text: line2.value })
        ])));
        lines.hidden = !step.lines.length;
        position.textContent = `${step.index + 1} / ${step.total}`;
        spoken.textContent = t("present.step", { index: step.index + 1, total: step.total });
        prev.disabled = step.index === 0;
        next.disabled = step.index >= step.total - 1;
      }
    };
  }

  // frontend/src/app/present.js
  var PRESENT_ZOOM = 2;
  var PRESENT_KEYS = {
    ArrowRight: 1,
    ArrowDown: 1,
    PageDown: 1,
    " ": 1,
    Enter: 1,
    ArrowLeft: -1,
    ArrowUp: -1,
    PageUp: -1,
    Backspace: -1,
    Home: "first",
    End: "last",
    Escape: "stop"
  };
  function createPresent({
    state,
    container,
    stage,
    svg,
    viewport,
    toolbar,
    notice,
    locale,
    hoverTip,
    focusMap,
    fitHeight,
    persist,
    render,
    rollupFor,
    drawnChildren
  }) {
    const presenter = createPresenter(stage, {
      onPrev: (byKeyboard) => {
        goToStep(state.presenting ? state.presenting.index - 1 : 0);
        afterPresentButton(byKeyboard);
      },
      onNext: (byKeyboard) => {
        goToStep(state.presenting ? state.presenting.index + 1 : 0);
        afterPresentButton(byKeyboard);
      },
      onClose: () => stopPresent()
    });
    function afterPresentButton(byKeyboard) {
      if (!byKeyboard) focusMap();
    }
    function fitStep() {
      if (!state.presenting || !state.lastLayout) return;
      const { boxes } = state.lastLayout;
      let bounds = state.lastBounds;
      if (state.presenting.branch) {
        let left = Infinity;
        let top = Infinity;
        let right = -Infinity;
        let bottom = -Infinity;
        for (const key of state.presenting.branch) {
          const box = boxes.get(key);
          if (!box) continue;
          left = Math.min(left, box.x);
          top = Math.min(top, box.y);
          right = Math.max(right, box.x + box.w);
          bottom = Math.max(bottom, box.y + box.h);
        }
        if (left <= right) bounds = { x: left, y: top, w: right - left, h: bottom - top };
      }
      if (bounds) viewport.fit(bounds, boxes.get(state.presenting.steps[state.presenting.index]) ?? null, { bottom: presenter.inset, max: PRESENT_ZOOM });
    }
    function showStep() {
      const key = state.presenting.steps[state.presenting.index];
      state.presenting.branch = state.presenting.index === 0 ? null : branchKeys(key, drawnChildren);
      render();
      if (!state.presenting) return;
      const node = state.mapView.node(key);
      const rollup = rollupFor(key);
      const focused = document.activeElement;
      presenter.render({
        index: state.presenting.index,
        total: state.presenting.steps.length,
        title: node.kind === "group" ? node.data.name ?? "" : titleOf(node).trim(),
        lines: rollup ? summaryLines(rollup, { t, locale }) : []
      });
      if (focused?.disabled && presenter.buttons.includes(focused)) focusMap();
      fitStep();
    }
    function goToStep(index) {
      if (!state.presenting) return;
      const next = Math.min(state.presenting.steps.length - 1, Math.max(0, index));
      if (next === state.presenting.index) return;
      state.presenting.index = next;
      showStep();
    }
    async function startPresent() {
      if (!state.controller || !state.lastLayout || state.presenting || state.controller.busy) return;
      state.menu?.close();
      state.editor?.commit();
      hoverTip.hide();
      const chosen = await openPresentDialog({ parent: container, depth: state.presentDepth });
      if (!chosen || !state.controller || !state.lastLayout || !state.mapView || state.presenting || state.controller.busy) {
        toolbar.focusOutput("present");
        return;
      }
      state.presentDepth = chosen.depth;
      persist();
      notice.hide("present-gone");
      state.presenting = {
        // Gezeigt wird die Karte, wie sie gerade aufgeklappt ist.
        steps: presentationSteps({ rootKey: state.mapView.rootKey, kidsOf: drawnChildren, depth: state.presentDepth }),
        index: 0,
        branch: null,
        before: viewport.get(),
        fullscreen: false
      };
      container.classList.add("wbs-presenting");
      presenter.setShown(true);
      try {
        container.requestFullscreen?.()?.then(noteFullscreen, () => {
        });
      } catch {
      }
      focusMap();
      showStep();
    }
    function leavePresent() {
      const { before } = state.presenting;
      state.presenting = null;
      container.classList.remove("wbs-presenting");
      presenter.setShown(false);
      focusMap();
      if (document.fullscreenElement === container) document.exitFullscreen?.()?.catch?.(() => {
      });
      return before;
    }
    function abandonPresent() {
      const before = leavePresent();
      fitHeight();
      notice.show("present-gone", t("present.gone"), "info", { closable: true });
      return before;
    }
    function stopPresent() {
      if (!state.presenting) return;
      const before = leavePresent();
      fitHeight();
      if (state.controller) render();
      viewport.set(before);
    }
    function noteFullscreen() {
      if (state.presenting && document.fullscreenElement === container) state.presenting.fullscreen = true;
    }
    window.addEventListener("resize", noteFullscreen);
    document.addEventListener("fullscreenchange", () => {
      if (document.fullscreenElement === container) {
        noteFullscreen();
        if (!state.presenting) document.exitFullscreen?.()?.catch?.(() => {
        });
        return;
      }
      if (state.presenting?.fullscreen) stopPresent();
      if (!state.presenting) fitHeight();
    });
    document.addEventListener("keydown", (event) => {
      if (!state.presenting || typeof event.key !== "string" || event.target.closest?.("dialog")) return;
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.altKey) {
        if (!event.altKey && ["s", "a", "z", "y", "f"].includes(event.key.toLowerCase())) event.preventDefault();
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const stops = [svg, ...presenter.buttons.filter((button) => !button.disabled)];
        const at = stops.indexOf(document.activeElement);
        stops[((at < 0 && event.shiftKey ? 0 : at) + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && presenter.buttons.includes(event.target)) return;
      const step = PRESENT_KEYS[event.key];
      if (step === void 0) {
        if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (step === "stop") stopPresent();
      else if (step === "first") goToStep(0);
      else if (step === "last") goToStep(state.presenting.steps.length - 1);
      else goToStep(state.presenting.index + step);
    }, true);
    return { startPresent, stopPresent, abandonPresent, fitStep };
  }

  // frontend/src/view/scene.js
  var RADIUS = 5;
  var TOGGLE_GAP = 11;
  function createScene(svg) {
    const frameLayer = svgEl("g", { class: "wbs-frames", "aria-hidden": "true" });
    const linkLayer = svgEl("g", { class: "wbs-links" });
    const nodeLayer = svgEl("g", { class: "wbs-nodes" });
    const layer = svgEl("g", { class: "wbs-viewport" }, [frameLayer, linkLayer, nodeLayer]);
    svg.append(layer);
    const dragLayer = svgEl("g", { class: "wbs-drag-layer" });
    layer.append(dragLayer);
    const nodeEls = /* @__PURE__ */ new Map();
    const linkEls = /* @__PURE__ */ new Map();
    const frameEls = /* @__PURE__ */ new Map();
    let lastBoxes = /* @__PURE__ */ new Map();
    const marks = { sources: /* @__PURE__ */ new Set(), target: null, ok: false };
    let lassoHits = /* @__PURE__ */ new Set();
    let insertMark = null;
    let toggleHandler = null;
    let selectHandler = null;
    svg.addEventListener("click", (event) => {
      const node = event.target.closest?.(".wbs-node");
      if (event.target.closest?.(".wbs-toggle")) toggleHandler?.(node.dataset.key);
      else selectHandler?.(node ? node.dataset.key : null, event);
    });
    function render({ boxes, links, cards, collapsedKeys, hiddenCounts, expandable, selected = null, dimmed = null, cut = null, warnBelow = null, hits = null, currentHit = null, levelOf = null, frames = [], frameNames = null, branchOf = null, labels }) {
      for (const [key, entry] of nodeEls) {
        if (!boxes.has(key)) {
          entry.g.remove();
          nodeEls.delete(key);
        }
      }
      const chosen = selected instanceof Set ? selected : new Set(selected == null ? [] : [selected]);
      for (const [key, box] of boxes) {
        const card = cards.get(key);
        const collapsed = collapsedKeys.has(key);
        const hidden = hiddenCounts.get(key) || 0;
        const isSelected = chosen.has(key);
        const free = box.free === true;
        const dim = dimmed?.has(key) === true;
        const isCut = cut?.has(key) === true;
        const level = levelOf?.(key) ?? null;
        const warn = collapsed ? warnBelow?.get(key) || 0 : 0;
        const hit = key === currentHit ? 2 : hits?.has(key) ? 1 : 0;
        const inFrames = frameNames?.get(key) ?? null;
        const branch = branchOf?.(key) ?? null;
        const signature = JSON.stringify([card, collapsed, hidden, expandable.has(key), box.dir, labels, isSelected, free, dim, isCut, level, warn, hit, inFrames, branch]);
        let entry = nodeEls.get(key);
        if (!entry) {
          entry = { g: svgEl("g", { "data-key": key, id: nodeId(key), role: "treeitem" }), signature: null };
          nodeEls.set(key, entry);
          nodeLayer.append(entry.g);
        }
        if (entry.signature !== signature) {
          fillNode(entry.g, card, { collapsed, hidden, canToggle: expandable.has(key), dir: box.dir, labels, isSelected, free, dim, isCut, level, warn, hit, inFrames, branch });
          entry.signature = signature;
          applyMarks(key, entry.g);
        }
        entry.g.setAttribute("transform", `translate(${box.x},${box.y})`);
      }
      const wanted = new Set(links.map((link) => link.to));
      for (const [key, path] of linkEls) {
        if (!wanted.has(key)) {
          path.remove();
          linkEls.delete(key);
        }
      }
      for (const link of links) {
        let path = linkEls.get(link.to);
        if (!path) {
          path = svgEl("path", { class: "wbs-link" });
          linkEls.set(link.to, path);
          linkLayer.append(path);
        }
        path.setAttribute("data-from", link.from);
        path.setAttribute("data-to", link.to);
        path.setAttribute("d", linkPath(boxes.get(link.from), boxes.get(link.to)));
        if (link.color) path.setAttribute("stroke", link.color);
        else path.removeAttribute("stroke");
        path.classList.toggle("wbs-link-colored", Boolean(link.color));
      }
      renderFrames(frames, labels);
      lastBoxes = boxes;
    }
    function renderFrames(frames, labels) {
      const wanted = new Set(frames.map((frame) => frame.key));
      for (const [key, entry] of frameEls) {
        if (!wanted.has(key)) {
          entry.g.remove();
          frameEls.delete(key);
        }
      }
      for (const frame of frames) {
        let entry = frameEls.get(frame.key);
        if (!entry) {
          entry = { g: svgEl("g", { class: "wbs-frame", "data-key": frame.key }), signature: null };
          frameEls.set(frame.key, entry);
        }
        const signature = JSON.stringify(frame);
        if (entry.signature !== signature) {
          fillFrame(entry.g, frame, labels);
          entry.signature = signature;
        }
        frameLayer.append(entry.g);
      }
    }
    function applyMarks(key, g) {
      g.classList.toggle("wbs-drag-source", marks.sources.has(key));
      g.classList.toggle("wbs-drop-ok", key === marks.target && marks.ok);
      g.classList.toggle("wbs-drop-no", key === marks.target && !marks.ok);
    }
    function setMarks(change) {
      const touched = /* @__PURE__ */ new Set([...marks.sources, marks.target]);
      Object.assign(marks, change);
      for (const key of marks.sources) touched.add(key);
      touched.add(marks.target);
      for (const key of touched) {
        const entry = nodeEls.get(key);
        if (entry) applyMarks(key, entry.g);
      }
    }
    function ghost(key) {
      const entry = nodeEls.get(key);
      if (!entry) return null;
      const copy3 = entry.g.cloneNode(true);
      for (const name of ["data-key", "id", "role", "aria-level", "aria-selected", "aria-expanded"]) copy3.removeAttribute(name);
      copy3.setAttribute("aria-hidden", "true");
      copy3.classList.remove("wbs-node", "wbs-selected", "wbs-drag-source");
      copy3.classList.add("wbs-ghost");
      for (const part of copy3.querySelectorAll("title, .wbs-toggle, .wbs-focus")) part.remove();
      dragLayer.append(copy3);
      let badge = null;
      return {
        move(x, y) {
          copy3.setAttribute("transform", `translate(${x},${y})`);
        },
        count(number) {
          badge?.remove();
          badge = null;
          if (!(number > 1)) return;
          const text = String(number);
          const width = Math.max(20, 12 + text.length * 7);
          badge = svgEl("g", { class: "wbs-ghost-badge", transform: `translate(${(lastBoxes.get(key)?.w ?? 0) - width / 2},-10)` }, [
            svgEl("rect", { x: 0, y: 0, width, height: 20, rx: 10 }),
            svgEl("text", { class: "wbs-ghost-count", x: width / 2, y: 14, "text-anchor": "middle", text })
          ]);
          copy3.append(badge);
        },
        remove() {
          copy3.remove();
        }
      };
    }
    return {
      layer,
      render,
      onToggle(handler) {
        toggleHandler = handler;
      },
      // handler(key|null, event): Klick auf einen Knoten oder ins Leere.
      onSelect(handler) {
        selectHandler = handler;
      },
      // Lage eines gezeichneten Knotens in Koordinaten der Karte: { x, y, w, h }, sonst null.
      boxOf(key) {
        return lastBoxes.get(key) ?? null;
      },
      ghost,
      // Der Knoten, der gerade gezogen wird (oder null).
      markDragging(keys) {
        setMarks({ sources: new Set(keys == null ? [] : [].concat(keys)) });
      },
      // Die Knoten, die ein Auswahlrahmen gerade berührt.
      markLasso(keys) {
        const next = new Set(keys);
        for (const key of /* @__PURE__ */ new Set([...lassoHits, ...next])) nodeEls.get(key)?.g.classList.toggle("wbs-lasso-hit", next.has(key));
        lassoHits = next;
      },
      // Der Knoten unter dem Zeiger (oder null) und ob Loslassen dort erlaubt ist.
      markDrop(key, ok = false) {
        setMarks({ target: key, ok });
      },
      // Waagerechte Marke an einer Einfügestelle { x, y, w } (oder null) und ob
      // Loslassen dort erlaubt ist.
      markInsert(slot, ok = false) {
        if (!slot) {
          insertMark?.remove();
          insertMark = null;
          return;
        }
        if (!insertMark) {
          insertMark = svgEl("path", { class: "wbs-insert" });
          dragLayer.append(insertMark);
        }
        insertMark.classList.toggle("wbs-insert-no", !ok);
        insertMark.setAttribute("d", `M${slot.x},${slot.y} H${slot.x + slot.w}`);
      },
      // Lage eines gezeichneten Knotens auf dem Bildschirm, sonst null.
      rectOf(key) {
        return nodeEls.get(key)?.g.querySelector(".wbs-card").getBoundingClientRect() ?? null;
      },
      // Wo die Beschriftung eines Rahmens auf dem Bildschirm steht (DOMRect), sonst null.
      frameLabelRect(key) {
        return frameEls.get(key)?.g.querySelector(".wbs-frame-label")?.getBoundingClientRect() ?? null;
      },
      // Schlüssel des Knotens an einer Bildschirmposition, sonst null.
      nodeAt(clientX, clientY) {
        return document.elementFromPoint(clientX, clientY)?.closest?.(".wbs-node")?.dataset.key ?? null;
      }
    };
  }
  var nodeId = (key) => `wbs-node-${key}`;
  function fillFrame(g, frame, labels) {
    g.replaceChildren(
      svgEl("rect", {
        class: "wbs-frame-box",
        x: frame.x,
        y: frame.y,
        width: frame.w,
        height: frame.h,
        rx: 8,
        stroke: frame.color,
        fill: frame.color,
        "fill-opacity": "0.06"
      }),
      svgEl("g", { class: "wbs-frame-label", transform: `translate(${frame.x + FRAME_LABEL_INSET},${frame.y - FRAME_LABEL_H / 2})` }, [
        svgEl("title", { text: frame.label || labels.frame || "" }),
        svgEl("rect", { width: frame.labelW, height: FRAME_LABEL_H, rx: FRAME_LABEL_H / 2, fill: frame.color }),
        frame.text ? svgEl("text", { x: frame.labelW / 2, y: FRAME_LABEL_H - 3.5, "text-anchor": "middle", fill: inkOn(frame.color), text: frame.text }) : null
      ])
    );
  }
  function toggleReach({ collapsed, hidden = 0, warn = 0 }) {
    if (!collapsed) return TOGGLE_GAP + 7;
    return TOGGLE_GAP + pillWidth(hidden) / 2 + (warn > 0 ? 4 + warnSpan(warn) : 0);
  }
  var pillWidth = (hidden) => Math.max(18, 10 + String(hidden).length * 6.5);
  var warnSpan = (warn) => 13 + String(warn).length * 6.5;
  function fillNode(g, card, { collapsed, hidden, canToggle, dir, labels, isSelected, free, dim, isCut = false, level, warn = 0, hit = 0, inFrames = null, branch = null }) {
    const classes = ["wbs-node", card.kind === "group" ? "wbs-groupnode" : `wbs-${card.kind}`];
    if (card.kind === "root") classes.push("wbs-project");
    else if (dir === 0) classes.push("wbs-center");
    if (card.closed) classes.push("wbs-closed");
    if (collapsed) classes.push("wbs-collapsed");
    if (card.state === "new") classes.push("wbs-new");
    if (card.state === "changed") classes.push("wbs-changed");
    if (card.removed) classes.push("wbs-removed");
    if (card.held) classes.push("wbs-held");
    if (isSelected) classes.push("wbs-selected");
    if (free) classes.push("wbs-free");
    if (dim) classes.push("wbs-dim");
    if (isCut) classes.push("wbs-cut");
    if (hit) classes.push("wbs-hit");
    if (hit === 2) classes.push("wbs-hit-current");
    g.setAttribute("class", classes.join(" "));
    if (card.tint) g.setAttribute("style", `--wbs-tint:${card.tint};--wbs-edge:${card.edge}`);
    else g.removeAttribute("style");
    g.setAttribute("aria-selected", String(isSelected));
    if (level != null) g.setAttribute("aria-level", String(level));
    if (canToggle) g.setAttribute("aria-expanded", String(!collapsed));
    else g.removeAttribute("aria-expanded");
    const warnText = card.badge ? labels.warnings?.(card.badge.count) : null;
    const icons = card.icons ?? [];
    const iconText = icons.map((icon) => labels.icon?.(icon.name) ?? icon.name).join(", ");
    const frameText = inFrames?.length ? labels.frames?.(inFrames.join(", ")) : null;
    const extText = card.ext ? labels.ext?.(card.ext) : null;
    const branchText = branch ? labels.branch?.(branch) : null;
    g.setAttribute("aria-label", [card.title, extText, iconText, branchText, frameText, warnText].filter(Boolean).join(" – "));
    const radius = card.radius ?? (card.kind === "issue" ? RADIUS : card.h / 2);
    const parts = [
      hit > 0 && svgEl("rect", { class: "wbs-hit-ring", x: -4, y: -4, width: card.w + 8, height: card.h + 8, rx: radius + 4 }),
      isSelected && svgEl("rect", { class: "wbs-focus", x: -3, y: -3, width: card.w + 6, height: card.h + 6, rx: radius + 3 }),
      svgEl("rect", { class: "wbs-card", width: card.w, height: card.h, rx: radius }),
      card.barColor && svgEl("path", { class: "wbs-bar", fill: card.barColor, d: barPath(card.h) }),
      ...card.lines.map((line2) => svgEl("text", { class: line2.cls, x: line2.x, y: line2.y, text: line2.text })),
      ...icons.map((icon) => iconEl(icon, labels.icon?.(icon.name) ?? icon.name)),
      card.label && labelEl(card.label),
      card.progress && progressEl(card.progress),
      card.badge && badgeEl(card.badge),
      card.removed && svgEl("path", { class: "wbs-strike", d: `M8,${card.h / 2} H${card.w - 8}` }),
      card.state === "changed" && !card.held && svgEl("circle", { class: "wbs-mark", cx: card.w - 1, cy: 1, r: 4 }),
      card.held && heldMark(card),
      free && freeMark(card, labels.free),
      canToggle && toggleEl(card, { collapsed, hidden, dir, labels, warn })
    ];
    g.replaceChildren(...parts.filter(Boolean));
  }
  function iconEl(icon, label) {
    return svgEl("g", { class: "wbs-icon", "data-icon": icon.name, transform: `translate(${icon.x},${icon.y}) scale(${ICON_SIZE / 16})` }, [
      svgEl("title", { text: label }),
      ...iconParts(icon.name)
    ]);
  }
  function labelEl(label) {
    return svgEl("g", { class: "wbs-label", transform: `translate(${label.x},${label.y})` }, [
      svgEl("rect", { width: label.w, height: label.h, rx: label.h / 2 }),
      svgEl("text", { x: label.w / 2, y: label.h / 2 + 3.5, "text-anchor": "middle", text: label.text })
    ]);
  }
  function progressEl(progress) {
    const value = Math.max(0, Math.min(100, progress.value));
    return svgEl("g", { class: "wbs-progress", transform: `translate(${progress.x},${progress.y})` }, [
      svgEl("rect", { class: "wbs-progress-track", width: progress.w, height: 3, rx: 1.5 }),
      value > 0 && svgEl("rect", { class: "wbs-progress-value", width: Math.max(3, progress.w * value / 100), height: 3, rx: 1.5 })
    ].filter(Boolean));
  }
  function badgeEl(badge) {
    return svgEl("g", { class: "wbs-warn", "data-count": String(badge.count), transform: `translate(${badge.x},${badge.y})` }, [
      svgEl("path", { class: "wbs-warn-sign", d: "M7,1 L13.5,13 H0.5 Z" }),
      svgEl("path", { class: "wbs-warn-mark", d: "M7,5.2 V9 M7,10.6 V11.4" }),
      badge.count > 1 && svgEl("text", { x: 15, y: 11.5, text: String(badge.count) })
    ].filter(Boolean));
  }
  function heldMark(card) {
    return svgEl("g", { class: "wbs-held-mark", transform: `translate(${card.w - 1},1)` }, [
      svgEl("circle", { r: 7 }),
      svgEl("text", { y: 3.5, "text-anchor": "middle", text: "!" })
    ]);
  }
  function freeMark(card, label) {
    return svgEl("g", { class: "wbs-free-mark", transform: `translate(${card.w / 2},${card.h})` }, [
      svgEl("title", { text: label }),
      svgEl("path", { d: "M0,-4.5 L4.5,0 L0,4.5 L-4.5,0 Z" })
    ]);
  }
  function barPath(h) {
    return `M${RADIUS},0 A${RADIUS},${RADIUS} 0 0 0 0,${RADIUS} V${h - RADIUS} A${RADIUS},${RADIUS} 0 0 0 ${RADIUS},${h} Z`;
  }
  function toggleEl(card, { collapsed, hidden, dir, labels, warn = 0 }) {
    const x = dir < 0 ? -TOGGLE_GAP : card.w + TOGGLE_GAP;
    const group = svgEl("g", { class: "wbs-toggle", transform: `translate(${x},${card.h / 2})` });
    const warnText = warn > 0 ? labels.warnBelow?.(warn) : null;
    group.append(svgEl("title", { text: collapsed ? [labels.expand, warnText].filter(Boolean).join(" – ") : labels.collapse }));
    if (collapsed) {
      const text = String(hidden);
      const width = pillWidth(hidden);
      group.append(
        svgEl("rect", { x: -width / 2, y: -9, width, height: 18, rx: 9 }),
        svgEl("text", { y: 3.5, "text-anchor": "middle", text })
      );
      if (warn > 0) {
        const text2 = String(warn);
        const span = warnSpan(warn);
        const left = dir < 0 ? -(width / 2 + 4 + span) : width / 2 + 4;
        group.append(svgEl("rect", {
          class: "wbs-toggle-hit",
          x: Math.min(-width / 2, left),
          y: -9,
          width: width + 4 + span,
          height: 18
        }));
        group.append(svgEl("g", { class: "wbs-toggle-warn", transform: `translate(${left},-6)` }, [
          svgEl("path", { class: "wbs-warn-sign", d: "M6,0.5 L11.5,11 H0.5 Z" }),
          svgEl("path", { class: "wbs-warn-mark", d: "M6,4.2 V7.4 M6,8.8 V9.4" }),
          svgEl("text", { x: 13.5, y: 9.5, text: text2 })
        ]));
      }
    } else {
      group.append(svgEl("circle", { r: 7 }), svgEl("path", { d: "M-3.5,0 H3.5" }));
    }
    return group;
  }
  function linkPath(parent, child) {
    const toRight = child.dir >= 0;
    const x1 = toRight ? parent.x + parent.w : parent.x;
    const y1 = parent.y + parent.h / 2;
    const x2 = toRight ? child.x : child.x + child.w;
    const y2 = child.y + child.h / 2;
    const mid = (x1 + x2) / 2;
    return `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`;
  }

  // frontend/src/view/viewport.js
  var MIN_ZOOM = 0.02;
  var MAX_ZOOM = 3;
  var FIT_PADDING = 40;
  var CLICK_SLOP = 4;
  var clamp = (zoom) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  function fitView(bounds, stage, keep = null, { left = 0, corner = null, bottom = 0, max = 1 } = {}) {
    const limit = typeof max === "number" && max > 0 ? Math.min(max, MAX_ZOOM) : 1;
    const attempt = (reserved) => {
      const takenX = Math.min(Math.max(left, 0), stage.w / 2);
      const takenY = Math.min(Math.max(reserved, 0), stage.h / 2);
      const scaleX = (stage.w - takenX - 2 * FIT_PADDING) / Math.max(bounds.w, 1);
      const scaleY = (stage.h - takenY - 2 * FIT_PADDING) / Math.max(bounds.h, 1);
      const wanted = Math.min(scaleX, scaleY, limit);
      const target = wanted < MIN_ZOOM && keep ? keep : bounds;
      const zoom = clamp(wanted);
      return {
        zoom,
        panX: takenX + (stage.w - takenX) / 2 - (target.x + target.w / 2) * zoom,
        panY: (stage.h - takenY) / 2 - (target.y + target.h / 2) * zoom
      };
    };
    const taken = typeof bottom === "number" && bottom > 0 ? bottom : 0;
    const plain = attempt(taken);
    if (!corner || corner.h <= taken) return plain;
    const right = plain.panX + (bounds.x + bounds.w) * plain.zoom;
    const low = plain.panY + (bounds.y + bounds.h) * plain.zoom;
    return right > stage.w - corner.w && low > stage.h - corner.h ? attempt(corner.h) : plain;
  }
  function freeCenter(stage, { left = 0 } = {}) {
    const taken = Math.min(Math.max(left, 0), stage.w / 2);
    return { x: taken + (stage.w - taken) / 2, y: stage.h / 2 };
  }
  var COVER_GAP = 8;
  var SAME_COVER = 1e-6;
  var SAME_WAY = 1e-6;
  function revealShift(rect, area, margin = 24, { topLeft = null, corner = null } = {}) {
    const width = rect.right - rect.left;
    const height = rect.bottom - rect.top;
    const within2 = (low, size, min, max) => low < min ? min : Math.max(min, Math.min(low, max - size));
    const inX = (left) => within2(left, width, area.left + margin, area.right - margin);
    const inY = (top) => within2(top, height, area.top + margin, area.bottom - margin);
    const legend = topLeft && { right: area.left + topLeft.w + COVER_GAP, bottom: area.top + topLeft.h + COVER_GAP };
    const minimap = corner && { left: area.right - corner.w - COVER_GAP, top: area.bottom - corner.h - COVER_GAP };
    const lefts = [inX(rect.left), area.left + margin, area.right - margin - width];
    const tops = [inY(rect.top), area.top + margin, area.bottom - margin - height];
    if (legend) {
      lefts.push(legend.right);
      tops.push(legend.bottom);
    }
    if (minimap) {
      lefts.push(minimap.left - width);
      tops.push(minimap.top - height);
    }
    const overlap = (lowA, highA, lowB, highB) => Math.max(0, Math.min(highA, highB) - Math.max(lowA, lowB));
    const covered = (left, top) => (legend ? overlap(left, left + width, area.left, legend.right) * overlap(top, top + height, area.top, legend.bottom) : 0) + (minimap ? overlap(left, left + width, minimap.left, area.right) * overlap(top, top + height, minimap.top, area.bottom) : 0);
    let best = null;
    for (const left of lefts) {
      if (inX(left) !== left) continue;
      for (const top of tops) {
        if (inY(top) !== top) continue;
        const dx = left - rect.left;
        const dy = top - rect.top;
        const lot = { dx, dy, covered: covered(left, top), way: Math.abs(dx) + Math.abs(dy) };
        const better = !best || lot.covered < best.covered - SAME_COVER || lot.covered <= best.covered + SAME_COVER && (lot.way < best.way - SAME_WAY || lot.way <= best.way + SAME_WAY && Math.abs(dx) < Math.abs(best.dx));
        if (better) best = lot;
      }
    }
    return { dx: best.dx, dy: best.dy };
  }
  function viewSwitch(before, after, { outside: outside2 = null, current = null } = {}) {
    if (before.focus === after.focus && before.group === after.group) return null;
    const whole = (sight) => sight.focus == null && sight.group == null;
    if (whole(before)) return { outside: current, restore: null };
    if (whole(after)) return { outside: null, restore: outside2 };
    return { outside: outside2, restore: null };
  }
  function zoomAround(view, factor, cx, cy) {
    const zoom = clamp(view.zoom * factor);
    const ratio = zoom / view.zoom;
    return { zoom, panX: cx - (cx - view.panX) * ratio, panY: cy - (cy - view.panY) * ratio };
  }
  function createViewport(svg, layer, stage = svg) {
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    const listeners = [];
    const get = () => ({ zoom, panX, panY });
    function apply() {
      layer.setAttribute("transform", `translate(${panX},${panY}) scale(${zoom})`);
      for (const listener of listeners) listener(get());
    }
    function set(next) {
      zoom = clamp(next.zoom ?? zoom);
      panX = next.panX ?? panX;
      panY = next.panY ?? panY;
      apply();
    }
    function zoomBy(factor, cx, cy) {
      ({ zoom, panX, panY } = zoomAround({ zoom, panX, panY }, factor, cx, cy));
      apply();
    }
    function fit(bounds, keep = null, insets = {}) {
      const rect = stage.getBoundingClientRect();
      ({ zoom, panX, panY } = fitView(bounds, { w: rect.width, h: rect.height }, keep, insets));
      apply();
    }
    let drag = null;
    let swallowClick = false;
    const touches = /* @__PURE__ */ new Map();
    let pinch = null;
    const pinchState = () => {
      const [a, b] = [...touches.values()];
      return { distance: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    };
    svg.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch") return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size !== 2) return;
      pinch = pinchState();
      drag = null;
      svg.classList.remove("wbs-panning");
    }, true);
    svg.addEventListener("pointermove", (event) => {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!pinch || touches.size < 2) return;
      const next = pinchState();
      const rect = stage.getBoundingClientRect();
      panX += next.cx - pinch.cx;
      panY += next.cy - pinch.cy;
      if (pinch.distance > 0 && next.distance > 0) zoomBy(next.distance / pinch.distance, next.cx - rect.left, next.cy - rect.top);
      else apply();
      pinch = next;
      swallowClick = true;
      setTimeout(() => {
        swallowClick = false;
      }, 300);
    }, true);
    const endTouch = (event) => {
      if (touches.delete(event.pointerId) && touches.size < 2) pinch = null;
    };
    svg.addEventListener("pointerup", endTouch, true);
    svg.addEventListener("pointercancel", endTouch, true);
    svg.addEventListener("pointerdown", (event) => {
      if (pinch || event.button !== 0 || event.shiftKey || event.target.closest?.(".wbs-node, .wbs-frame-label")) return;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
      try {
        svg.setPointerCapture(event.pointerId);
      } catch {
      }
      svg.classList.add("wbs-panning");
    });
    svg.addEventListener("pointermove", (event) => {
      if (pinch || !drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      panX += dx;
      panY += dy;
      drag.x = event.clientX;
      drag.y = event.clientY;
      apply();
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (drag.moved > CLICK_SLOP) {
        swallowClick = true;
        setTimeout(() => {
          swallowClick = false;
        }, 0);
      }
      drag = null;
      svg.classList.remove("wbs-panning");
    };
    svg.addEventListener("pointerup", endDrag);
    svg.addEventListener("pointercancel", endDrag);
    svg.addEventListener("click", (event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopImmediatePropagation();
    }, true);
    svg.addEventListener("wheel", (event) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomBy(Math.exp(-delta * 15e-4), event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });
    return {
      get,
      set,
      fit,
      zoomBy,
      // Läuft gerade ein Zwei-Finger-Zoom? Dann ruht das Ziehen von Knoten.
      get pinching() {
        return pinch !== null;
      },
      // Zoomt um die Mitte der freien Fläche (für die Schaltflächen + und −). insets wie bei fit: Neben der
      // Legende liegt die Mitte weiter rechts – eine eingepasste Karte bleibt so an ihrem Platz.
      zoomCentered(factor, insets = {}) {
        const rect = stage.getBoundingClientRect();
        const center = freeCenter({ w: rect.width, h: rect.height }, insets);
        zoomBy(factor, center.x, center.y);
      },
      // Verschiebt den Ausschnitt gerade so weit, dass rect (Bildschirm-px) ganz
      // in der Fläche liegt – und nicht unter Legende oder Übersichtsfenster (insets wie revealShift).
      reveal(rect, margin = 24, insets = {}) {
        const { dx, dy } = revealShift(rect, stage.getBoundingClientRect(), margin, insets);
        if (dx || dy) set({ panX: panX + dx, panY: panY + dy });
      },
      onChange(listener) {
        listeners.push(listener);
      }
    };
  }

  // frontend/src/app/render.js
  function createRender({
    state,
    view,
    svg,
    scene,
    viewport,
    toolbar,
    legend,
    minimap,
    pathbar,
    queryHits,
    measure,
    locale,
    stageSize,
    fitMap,
    collapsedNow,
    rollupFor,
    pick,
    settleFocus,
    focusPath,
    cutNow,
    dropCut,
    abandonPresent,
    computeLayout,
    shownFrames,
    matchContext: matchContext2,
    refreshFilter,
    updateHints
  }) {
    const cardCache = createCardCache(measure);
    const colorMemory = {};
    let groupShown = null;
    let fitPending = false;
    let restoreView = null;
    function render() {
      state.renders += 1;
      const { tree } = state.controller;
      const { base, context } = settleView(tree);
      const collapsed = collapsedNow();
      const kidsOf = state.mapView.kidsOf;
      const shown = shownIssues(state.mapView);
      const scale = colorScale(state.colorBy, state.controller.payload, shown, colorMemory);
      const warnings = state.controller.warnings();
      const { totals: warnTotals, count: warnCount } = warningTotals(state.mapView, warnings.byNode);
      const warnRule = settleHighlight(scale, warnTotals);
      const { cards, cardOf } = cardsFor(tree, scale, warnings);
      const layout = computeLayout(cardOf);
      if (keepSelectionDrawn(tree, layout)) return;
      const selection = state.controller.selection;
      const expandable = /* @__PURE__ */ new Set();
      const hiddenCounts = /* @__PURE__ */ new Map();
      for (const key of layout.boxes.keys()) {
        if (key === state.mapView.rootKey) continue;
        if (kidsOf(key).length) expandable.add(key);
        if (collapsed.has(key)) hiddenCounts.set(key, countBelow(state.mapView, key));
      }
      const collapsedDrawn = collapsed.has(state.mapView.rootKey) ? new Set([...collapsed].filter((key) => key !== state.mapView.rootKey)) : collapsed;
      const rootDepth = depthOf(tree, state.mapView.rootKey);
      state.hits = searchHits(state.mapView, state.findText);
      if (state.currentHit != null && !state.hits.includes(state.currentHit)) state.currentHit = null;
      const hitSet = new Set(state.hits);
      const searching = state.findText.trim() !== "";
      toolbar.find.setCount(state.currentHit == null ? 0 : state.hits.indexOf(state.currentHit) + 1, state.hits.length);
      if (state.cutKeys.size && !cutNow().length) dropCut();
      let dimmed = dimmedFor({ layout, cards, warnings, warnRule, hitSet, searching, context });
      if (state.presenting && state.presenting.steps.some((key) => !layout.boxes.has(key))) viewport.set(abandonPresent());
      if (state.presenting?.branch) {
        dimmed = dimmed ?? /* @__PURE__ */ new Set();
        for (const key of layout.boxes.keys()) if (!state.presenting.branch.has(key)) dimmed.add(key);
      }
      refreshFilter(base, context);
      showLegend(scale, shown, warnTotals, warnCount);
      const chosenNow = new Set(state.pickedGroup ? [state.pickedGroup] : state.controller.selected);
      const warnBelow = warningsBelow(state.mapView, warnings.byNode);
      const { frameShapes, frameNames } = framesFor2(layout, { kidsOf, expandable, collapsedDrawn, hiddenCounts, warnBelow });
      const bounds = boundsWithFrames(layout.bounds, frameShapes, FRAME_LABEL_H);
      scene.render({
        boxes: layout.boxes,
        frames: frameShapes,
        frameNames,
        // In der Hierarchie tragen die Linien die Farbe ihres Asts; eine Gruppen-Sicht kennt keine Äste.
        links: state.groupBy ? layout.links : layout.links.map((link) => {
          const color = BRANCH_COLORS[state.controller.branchColorOf(link.to)];
          return color ? { ...link, color } : link;
        }),
        cards,
        collapsedKeys: collapsedDrawn,
        hiddenCounts,
        expandable,
        selected: chosenNow,
        dimmed,
        cut: state.cutKeys.size ? new Set(cutNow()) : null,
        hits: hitSet,
        currentHit: state.currentHit,
        warnBelow,
        // Die Mitte der Sicht ist Ebene 1; in einer Gruppen-Sicht folgen die Gruppen und darunter die Tickets.
        levelOf: state.groupBy ? (key) => key === state.mapView.rootKey ? 1 : isGroupKey(key) ? 2 : 3 : (key) => depthOf(tree, key) - rootDepth + 1,
        // Astfarben zeigt nur die Hierarchie; dort nennt der Knoten, der eine trägt, sie auch der Hilfstechnik.
        branchOf: state.groupBy ? null : (key) => state.controller.decorOf(key).color ?? null,
        labels: {
          expand: t("expand"),
          collapse: t("collapse"),
          free: t("free_mark"),
          icon: (name) => t(`decor.icon_names.${name}`),
          branch: (name) => t("decor.color_named", { color: t(`decor.colors.${name}`) }),
          frame: t("frame.unnamed"),
          frames: (names) => t("frame.member_of", { names }),
          warnings: (count) => t(count === 1 ? "warn.count_one" : "warn.count", { count }),
          warnBelow: (count) => t(count === 1 ? "warn.below_one" : "warn.below", { count }),
          ext: ({ id, omitted }) => extParentText(id, omitted, t)
        }
      });
      const active = state.pickedGroup ?? selection;
      if (active && layout.boxes.has(active)) svg.setAttribute("aria-activedescendant", nodeId(active));
      else svg.removeAttribute("aria-activedescendant");
      state.lastBounds = bounds;
      state.lastCards = cards;
      state.lastLayout = layout;
      updateHints(state.groupBy ? state.mapView.keys().filter((key) => !isGroupKey(key)).length : layout.boxes.size);
      pathbar.render(focusPath());
      minimap.render({
        boxes: layout.boxes,
        bounds,
        selected: chosenNow,
        // Tickets in ihrer Farbe (blass, was zurücktritt), Projekte in der Farbe der Karte.
        colorOf: (key) => {
          const card = cards.get(key);
          if (card.kind !== "issue") return "#2f6690";
          return dimmed?.has(key) ? "#cfd6dd" : card.barColor ?? "#8793a0";
        }
      });
      minimap.setView(viewport.get(), stageSize());
      if (fitPending) {
        fitPending = false;
        if (restoreView) viewport.set(restoreView);
        else fitMap();
        restoreView = null;
      }
    }
    function settleView(tree) {
      queryHits.choose(state.filter.query);
      queryHits.ensure(state.controller.payload.issues);
      const context = matchContext2();
      const whole = buildView({ tree, childrenOf: state.controller.childrenOf });
      state.keep = nextKeep(state.keep, { filter: state.filter, base: whole, nodes: tree.nodes, context });
      const focusBefore = settleFocus(tree, whole);
      const switched = viewSwitch({ focus: focusBefore, group: groupShown }, { focus: state.focusKey, group: state.groupBy }, {
        outside: state.outsideView,
        current: state.viewportReady ? viewport.get() : view.zoom == null ? null : { zoom: view.zoom, panX: view.panX, panY: view.panY }
      });
      if (switched) {
        fitPending = true;
        state.outsideView = switched.outside;
        restoreView = switched.restore;
        groupShown = state.groupBy;
      }
      const base = state.focusKey == null ? whole : buildView({ tree, childrenOf: state.controller.childrenOf, focusKey: state.focusKey });
      state.mapView = state.keep ? buildView({ tree, childrenOf: state.controller.childrenOf, focusKey: state.focusKey, keep: state.keep.set }) : base;
      if (state.groupBy) {
        const shownNow = state.mapView;
        const members = shownNow.keys().filter((key) => key !== shownNow.rootKey && shownNow.node(key).kind === "issue" && (!state.keep || state.keep.set.has(key)));
        state.mapView = groupView({ tree, issues: members, field: state.groupBy, payload: state.controller.payload, t, rootKey: shownNow.rootKey });
      }
      if (state.pickedGroup && (state.controller.selection || !state.mapView.has(state.pickedGroup))) state.pickedGroup = null;
      return { base, context };
    }
    function settleHighlight(scale, warnTotals) {
      const warnRule = String(state.highlight).startsWith("warn:") ? state.highlight.slice(5) : null;
      if (warnRule != null) {
        if (!(warnTotals[warnRule] > 0)) state.highlight = null;
      } else if (state.highlight != null && !scale.entries.some((entry) => entry.key === state.highlight)) {
        state.highlight = null;
      }
      return warnRule;
    }
    function cardsFor(tree, scale, warnings) {
      const sums = /* @__PURE__ */ new Map();
      const rootNode = state.mapView.node(state.mapView.rootKey);
      const homeProject = rootNode.kind === "project" ? rootNode.id : rootNode.data.project_id ?? null;
      const lookups = {
        statuses: state.controller.payload.statuses,
        scale,
        density: state.density,
        locale,
        users: state.controller.payload.users,
        rollupOf: !state.groupBy ? state.controller.rollupOf : (key) => {
          if (!sums.has(key)) sums.set(key, rollupFor(key));
          return sums.get(key);
        },
        warningsOf: (key) => warnings.byNode.get(key) ?? [],
        iconsOf: (key) => isGroupKey(key) ? [] : state.controller.decorOf(key).icons,
        // Ein Ticket unter einem Knoten eines anderen Projekts nennt sein Projekt. In einer Gruppen-Sicht
        // fehlen die Projektknoten: Dort nennt es jedes Ticket, das nicht zum Projekt der Mitte gehört.
        labelOf: (node) => {
          const id = state.groupBy ? node.data.project_id != null && node.data.project_id !== homeProject ? node.data.project_id : null : foreignProject(tree, node.key);
          return id == null ? null : projectName(state.controller.payload, id) || null;
        }
      };
      const cards = /* @__PURE__ */ new Map();
      cardCache.begin(lookups);
      const cardOf = (key) => {
        let card = cards.get(key);
        if (!card) {
          card = cardCache.get(state.mapView.node(key), lookups);
          cards.set(key, card);
        }
        return card;
      };
      return { cards, cardOf };
    }
    function keepSelectionDrawn(tree, layout) {
      const narrowed = shownSelection(state.controller.selected, state.controller.selection, (key) => layout.boxes.has(key));
      if (narrowed) {
        if (layout.boxes.has(narrowed.primary)) state.controller.selectMany(narrowed.keys, narrowed.primary);
        else state.controller.select(narrowed.primary);
        return true;
      }
      const selection = state.controller.selection;
      if (selection && !layout.boxes.has(selection)) {
        pick(drawnAncestor(selection, { drawn: (key) => layout.boxes.has(key), view: state.mapView, nodes: tree.nodes }));
        return true;
      }
      return false;
    }
    function dimmedFor({ layout, cards, warnings, warnRule, hitSet, searching, context }) {
      const filtering = isActive(state.filter);
      let dimmed = null;
      if (state.highlight != null || searching || filtering) {
        dimmed = /* @__PURE__ */ new Set();
        const picked = warnRule != null ? (key) => warnings.byNode.get(key)?.includes(warnRule) === true : (key) => cards.get(key).colorKey === state.highlight;
        for (const key of layout.boxes.keys()) {
          const node = state.mapView.node(key);
          if (node.kind !== "issue") continue;
          if (state.highlight != null && !picked(key) || searching && !hitSet.has(key) || filtering && !matches(node, state.filter, context)) dimmed.add(key);
        }
      }
      return dimmed;
    }
    function showLegend(scale, shown, warnTotals, warnCount) {
      const counts = countByEntry(scale, shown);
      legend.element.hidden = false;
      const legendModel = {
        title: t(`fields.${scale.mode}`),
        entries: scale.entries.map((entry) => ({
          key: entry.key,
          label: entry.label ?? t("legend_none"),
          color: entry.color,
          count: counts.get(entry.key) ?? 0
        })),
        highlight: state.highlight,
        open: state.legendOpen,
        warnings: WARNING_RULES.filter((rule) => warnTotals[rule] > 0).map((rule) => ({ key: `warn:${rule}`, label: t(`warn.short.${rule}`), count: warnTotals[rule] })),
        warningCount: warnCount
      };
      legend.render(legendModel);
      state.lastLegend = { ...legendModel, warningsTitle: t("warn.title") };
      state.lastScale = scale;
    }
    function framesFor2(layout, { kidsOf, expandable, collapsedDrawn, hiddenCounts, warnBelow }) {
      const frameList = shownFrames();
      const frameNames = /* @__PURE__ */ new Map();
      let frameShapes = [];
      if (frameList.length) {
        const reachOf = (key) => expandable.has(key) ? toggleReach({ collapsed: collapsedDrawn.has(key), hidden: hiddenCounts.get(key) || 0, warn: collapsedDrawn.has(key) ? warnBelow?.get(key) || 0 : 0 }) : 0;
        frameShapes = frameRects(frameList, { boxes: layout.boxes, descendantsOf: (key) => keysBelow(kidsOf, key), reachOf }).map((rect) => ({ ...rect, color: BRANCH_COLORS[rect.color] ?? BRANCH_COLORS.grey, ...frameLabel(rect, measure) }));
        for (const frame of frameList) {
          for (const key of frame.nodes) {
            if (!frameNames.has(key)) frameNames.set(key, []);
            frameNames.get(key).push(frame.label || t("frame.unnamed"));
          }
        }
      }
      return { frameShapes, frameNames };
    }
    return { render };
  }

  // frontend/src/app/saving.js
  function createSaving({
    state,
    sidebar,
    pending: pending2,
    scene,
    viewport,
    notice,
    locale,
    focusMap,
    covered,
    revealNode,
    showNode,
    withinBranch,
    setFocus,
    refreshToolbar,
    refreshSidebar,
    forgetDetailFailure,
    forgetValueFailure
  }) {
    const listed2 = () => state.controller.pending().some((change) => change.held);
    async function save() {
      if (!state.controller || state.controller.busy) return;
      state.editor?.commit();
      sidebar.flush();
      if (!state.controller.can.save().ok) return;
      notice.hide("save");
      notice.hide("draft-stale");
      const summary = await state.controller.save();
      revealShown();
      if (!state.controller.outcomeOpen) notice.hide("draft-doubt");
      if (summary.status === "saved") {
        const details = forgetDetailFailure();
        const values = forgetValueFailure();
        if (details || values) refreshSidebar();
        const parts = describeSaved(summary, { reasons: listed2(), t });
        const clean2 = allWell(summary);
        if (parts.length) notice.show("save", parts.join(" "), clean2 ? "info" : "error", { timeout: clean2 ? SUCCESS_NOTICE_MS : 0, closable: !clean2 });
        if (summary.failed && state.controller.pending().length) openPending();
      } else if (summary.status === "settled") {
        const look = state.controller.lastLook;
        const plain = look.answer ? "save_settled_void" : "save_settled";
        notice.show("save", t(look.unsure ? "save_settled_unsure" : look.noted ? "save_settled_noted" : plain), "info", { timeout: SUCCESS_NOTICE_MS });
      } else if (summary.status === "looked") {
        notice.show("save", t("save_looked"), "info", { closable: true });
        openPending();
      } else if (summary.status === "failed" && summary.layout === "failed" && describeTickets(summary, { reasons: listed2(), t }).length) {
        const refused = summary.error instanceof ApiError && summary.error.definite;
        const layoutText = state.controller.outcomeOpen ? t("save_layout_unsettled") : refused ? t("save_layout_failed", { reason: layoutErrorText(summary.error) }) : t("save_layout_settled");
        const text = [...describeTickets(summary, { reasons: listed2(), t }), layoutText].join(" ");
        notice.show("save", text, "error", { closable: true });
        if (summary.failed && state.controller.pending().length) openPending();
      } else if (summary.status === "failed") {
        notice.show("save", [...describeTickets(summary, { reasons: listed2(), t }), saveErrorText(summary.error)].join(" "), "error", { closable: true });
      }
      focusMap();
    }
    function showWaiting() {
      const waiting = state.controller?.waiting;
      if (!waiting) notice.hide("save-wait");
      else notice.show("save-wait", t(waiting === "busy" ? "save_waiting" : "save_asking"), "info", { rank: 2, actions: [{ name: "stop-waiting", label: t("save_waiting_stop"), onClick: () => state.controller.stopWaiting() }] });
    }
    function layoutErrorText(error) {
      const kind = error instanceof ApiError ? error.kind : "network";
      if (kind === "invalid") return error.message;
      return t(`layout_reason_${["auth", "forbidden", "taken"].includes(kind) ? kind : kind === "superseded" ? "taken" : "network"}`);
    }
    function saveErrorText(error) {
      if (!(error instanceof ApiError)) return t("save_error_unsettled");
      if (error.kind === "invalid") return t("save_error_invalid", { message: error.message });
      if (error.definite) return t(`save_error_${error.kind}`);
      if (error.kind === "busy" || error.kind === "stopped") return t(`save_error_${error.kind}`);
      if (!state.controller.outcomeOpen) return t(state.controller.pending().length ? "save_error_settled" : "save_error_settled_none");
      return t(state.controller.lookError?.kind === "busy" ? "save_error_unsettled_busy" : "save_error_unsettled");
    }
    function revealShown() {
      const key = state.controller.lastLook.shown;
      if (key && state.lastLayout?.boxes.has(key)) revealNode(key);
    }
    function openPending() {
      pending2.setOpen(true);
      refreshPending();
      refreshToolbar();
    }
    const formatTime = (value) => new Date(value).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
    function refreshPending() {
      if (!pending2.open) return;
      const labelOf = (key, field, value) => choiceLabel(state.controller.detailOf(key), field, value);
      const ctx = { tree: state.controller.tree, payload: state.controller.payload, t, formatTime, choiceLabel: labelOf };
      pending2.render(state.controller.pending().map((change) => ({
        change,
        lines: describeChange(change, ctx),
        held: describeHeld(change.held, { ...ctx, key: change.key }),
        canDiscard: state.controller.can.discard(change),
        canTheirs: change.held && change.key ? state.controller.can.resolveTheirs(change.key) : { ok: true }
      })), { busy: state.controller.busy });
    }
    function togglePending() {
      pending2.setOpen(!pending2.open);
      if (state.controller) {
        refreshPending();
        refreshToolbar();
      }
    }
    function closePending() {
      pending2.setOpen(false);
      if (state.controller) refreshToolbar();
      focusMap();
    }
    const discardChange2 = (change) => state.controller?.discard(change);
    const keepMine = (key) => state.controller?.resolveMine(key);
    const takeTheirs = (key) => state.controller?.resolveTheirs(key);
    function showChange(key) {
      if (!state.controller) return;
      if (state.focusKey != null && !withinBranch(key, state.focusKey)) setFocus(null);
      showNode(key);
      const rect = scene.rectOf(key);
      if (rect) viewport.reveal(rect, 60, covered());
    }
    function showLost(lost, from) {
      const lines = describeLost(lost, { tree: from.tree, payload: from.payload, t });
      if (lines.length) notice.show("lost", lines.join(" "), "info", { closable: true });
    }
    return {
      save,
      refreshPending,
      togglePending,
      closePending,
      discardChange: discardChange2,
      keepMine,
      takeTheirs,
      showChange,
      showLost,
      showWaiting,
      openPending,
      revealShown
    };
  }

  // frontend/src/app/selection.js
  function createSelection({ state, redraw, focusMap }) {
    const collapsedNow = () => state.groupBy ? state.groupCollapsed : state.controller.collapsed;
    function pick(key, options) {
      if (isGroupKey(key)) {
        if (state.pickedGroup === key) return;
        state.pickedGroup = key;
        if (state.controller.selection) state.controller.select(null);
        else redraw();
        return;
      }
      const hadGroup = state.pickedGroup != null;
      state.pickedGroup = null;
      const before = state.renders;
      state.controller.select(key, options);
      if (hadGroup && state.renders === before) redraw();
    }
    function showNode(key) {
      state.pickedGroup = null;
      if (!state.groupBy) {
        state.controller.show(key);
        return;
      }
      const group = state.mapView?.parentOf(key);
      if (isGroupKey(group)) state.groupCollapsed.delete(group);
      const before = state.renders;
      state.controller.select(key);
      if (state.renders === before) redraw();
    }
    function toggleNode(key) {
      if (!isGroupKey(key)) {
        state.controller.toggle(key);
        return;
      }
      if (state.groupCollapsed.has(key)) state.groupCollapsed.delete(key);
      else state.groupCollapsed.add(key);
      redraw();
    }
    function rollupFor(key) {
      const node = state.groupBy && key !== state.mapView.rootKey ? state.mapView.node(key) : null;
      if (!node) return state.controller.rollupOf(key);
      const members = node.kind === "group" ? state.mapView.kidsOf(key).map((member) => state.mapView.node(member)) : [node];
      return sumOwn(members, { today: state.controller.payload.today ?? null });
    }
    function groupAt(key) {
      const group = isGroupKey(key) ? key : state.mapView.parentOf(key);
      return isGroupKey(group) ? state.mapView.node(group) ?? null : null;
    }
    const manySelected = () => Boolean(state.controller) && state.controller.selected.length > 1;
    const dragKeys = (key) => state.controller.isSelected(key) && state.controller.selected.length > 1 ? state.controller.selected : [key];
    const dragTop = (key) => {
      const keys = dragKeys(key);
      return keys.length > 1 ? state.controller.topmost(keys) : keys;
    };
    const drawnChildren = (key) => key !== state.mapView.rootKey && collapsedNow().has(key) ? [] : state.mapView.kidsOf(key);
    function lassoHits(area) {
      if (!state.controller || !state.lastLayout) return [];
      const touched = [];
      for (const [key, box] of state.lastLayout.boxes) {
        if (state.mapView.node(key)?.kind !== "issue") continue;
        if (box.x < area.x + area.w && box.x + box.w > area.x && box.y < area.y + area.h && box.y + box.h > area.y) touched.push(key);
      }
      return touched;
    }
    function addToSelection(keys) {
      if (!state.controller) return;
      state.controller.selectMany([.../* @__PURE__ */ new Set([...state.controller.selected, ...keys])]);
      focusMap();
    }
    return {
      collapsedNow,
      pick,
      showNode,
      toggleNode,
      rollupFor,
      groupAt,
      manySelected,
      dragKeys,
      dragTop,
      drawnChildren,
      lassoHits,
      addToSelection
    };
  }

  // frontend/src/app/stage.js
  var MIN_HEIGHT = 420;
  function bindStage({ state, container, stage, svg, scene, viewport, legend, minimap, fitStep, focusMap }) {
    const stageSize = () => {
      const rect = stage.getBoundingClientRect();
      return { w: rect.width, h: rect.height };
    };
    const sizeSvg = () => {
      const width = `${stage.clientWidth}px`;
      const height = `${stage.clientHeight}px`;
      if (svg.style.width !== width) svg.style.width = width;
      if (svg.style.height !== height) svg.style.height = height;
    };
    let stageTop = null;
    let stageUnsteady = true;
    function anchorMap() {
      const top = stage.getBoundingClientRect().top + window.scrollY;
      const unsteady = !state.viewportReady || Boolean(state.presenting) || document.fullscreenElement != null || document.documentElement.classList.contains("wbs-printing");
      const moved = stageTop == null || unsteady || stageUnsteady ? 0 : top - stageTop;
      stageTop = top;
      stageUnsteady = unsteady;
      if (moved) viewport.set({ panY: viewport.get().panY - moved });
    }
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        sizeSvg();
        anchorMap();
        minimap.setView(viewport.get(), stageSize());
        fitStep();
      }).observe(stage);
    }
    const fitHeight = () => {
      if (state.presenting || document.fullscreenElement === container) return;
      const top = container.getBoundingClientRect().top + window.scrollY;
      container.style.height = `${Math.max(MIN_HEIGHT, window.innerHeight - top - 16)}px`;
    };
    fitHeight();
    window.addEventListener("resize", fitHeight);
    const covered = () => ({ topLeft: legend.box, corner: minimap.inset });
    function revealNode(key) {
      const rect = scene.rectOf(key);
      if (rect) viewport.reveal(rect, 40, covered());
    }
    function fitMap() {
      if (state.lastBounds) viewport.fit(state.lastBounds, state.lastLayout?.boxes.get(state.mapView?.rootKey) ?? null, { left: legend.inset, corner: minimap.inset });
    }
    function centerOn(x, y) {
      const { zoom } = viewport.get();
      const size = stageSize();
      viewport.set({ panX: size.w / 2 - x * zoom, panY: size.h / 2 - y * zoom });
      focusMap();
    }
    return { stageSize, fitHeight, covered, revealNode, fitMap, centerOn };
  }

  // frontend/src/app/toolstate.js
  function createToolState({ state, container, toolbar, pending: pending2, veil, manySelected, focusMap }) {
    const reasonOf2 = (verdict) => {
      const actual = state.controller.busy ? BUSY : verdict;
      return actual.ok ? null : t(actual.reason);
    };
    function refreshToolbar() {
      const { can, selection: key, busy } = state.controller;
      const many = manySelected();
      const keys = state.controller.selected;
      const restore = Boolean(key) && (many ? can.restoreMany(keys).ok : can.restore(key).ok);
      const unlessBusy = (verdict) => busy ? BUSY : verdict;
      const single = (verdict) => unlessBusy(many ? MANY_SELECTED : verdict);
      toolbar.setSelected(keys.length);
      toolbar.setArrangeState({
        resetPosition: single(key ? can.resetPosition(key) : NO_SELECTION),
        resetLayout: unlessBusy(can.resetLayout())
      });
      toolbar.setEditState({
        visible: state.controller.canEdit || state.controller.canSaveLayout,
        restore,
        count: state.controller.pending().length,
        changesOpen: pending2.open,
        undo: unlessBusy(can.undo()),
        redo: unlessBusy(can.redo()),
        child: single(can.child(key ?? state.mapView?.rootKey ?? state.controller.tree.rootKey)),
        sibling: single(key ? key === state.focusKey ? FOCUS_ROOT : can.sibling(key) : NO_SELECTION),
        rename: single(key ? can.rename(key) : NO_SELECTION),
        remove: unlessBusy(key ? restore ? { ok: true } : many ? can.removeMany(keys) : can.remove(key) : NO_SELECTION),
        save: unlessBusy(sendable())
      });
    }
    function removeSelection() {
      const key = state.controller?.selection;
      if (!key) return false;
      if (manySelected()) return state.controller.removeMany(state.controller.selected) > 0;
      return state.controller.remove(key);
    }
    function removeOrRestore() {
      const key = state.controller?.selection;
      if (!key) return;
      if (manySelected()) {
        const keys = state.controller.selected;
        if (state.controller.can.restoreMany(keys).ok) state.controller.restoreMany(keys);
        else removeSelection();
      } else if (state.controller.can.restore(key).ok) state.controller.restore(key);
      else removeSelection();
      focusMap();
    }
    function sendable() {
      const verdict = state.controller.can.save();
      if (!verdict.ok) return verdict;
      const open = state.controller.outcomeOpen || state.controller.pending().some((change) => change.kind === "layout" ? change.ready > 0 : change.held?.status !== "conflict");
      return open ? verdict : { ok: false, reason: "rules.only_conflicts" };
    }
    function showBusy() {
      const { busy, progress } = state.controller;
      container.classList.toggle("wbs-busy", busy);
      veil.hidden = !busy;
      veil.textContent = progress && progress.total > progress.done && progress.done > 0 ? t("saving_progress", { done: progress.done, total: progress.total }) : t("saving");
    }
    return { reasonOf: reasonOf2, refreshToolbar, removeSelection, removeOrRestore, showBusy };
  }

  // frontend/src/app/values.js
  var VALUE_DELAY = 120;
  function createValues({ state, scene, pick, focusMap, refreshDrag, dragKeys }) {
    let valueTimer = null;
    let valueWaiting = null;
    let valueFailure = null;
    function describeValue(entryKey, nodeKey, options) {
      const entry = state.lastScale?.entries.find((item) => item.key === entryKey);
      if (!entry) return { ok: false, text: "" };
      return describeSet(state.lastScale.mode, entry.value, entry.label, nodeKey, options);
    }
    function forgetValueWish() {
      clearTimeout(valueTimer);
      valueWaiting = null;
    }
    function describeSet(field, value, label, nodeKey, { soon = false } = {}) {
      const node = state.controller?.tree.nodes.get(nodeKey);
      if (!node) return { ok: false, text: "" };
      if (state.controller.busy) return { ok: false, text: t(BUSY.reason) };
      if (node.kind !== "issue") return { ok: false, text: t("rules.is_project") };
      const keys = dragKeys(nodeKey);
      const wanted = keys.join(",");
      const ask = () => state.controller.ensureDetails(keys).then(() => {
        if (valueFailure === wanted) valueFailure = null;
      }, () => {
        if (valueFailure === wanted) return;
        valueFailure = wanted;
        refreshDrag();
      });
      if (!soon || keys.every((key) => state.controller.detailState(key) !== "missing")) {
        forgetValueWish();
        ask();
      } else if (valueWaiting !== wanted) {
        forgetValueWish();
        valueWaiting = wanted;
        valueTimer = setTimeout(() => {
          valueWaiting = null;
          if (state.controller) ask();
        }, VALUE_DELAY);
      }
      const verdict = state.controller.can.setField(keys, field, value);
      if (!verdict.ok) {
        const failed = verdict.reason === "rules.details_pending" && valueFailure === wanted;
        return { ok: false, text: t(failed ? "panel_failed" : verdict.reason) };
      }
      const many = keys.length > 1;
      if (keys.every((key) => sameValue2(state.controller.valueOf(key, field), value))) {
        return { ok: false, text: t(many ? "rules.same_value_many" : "rules.same_value") };
      }
      const vars = { field: t(`fields.${field}`), value: label ?? t("legend_none"), count: keys.length };
      const name = value == null ? "drop_clear" : "drop_value";
      return { ok: true, text: t(many ? `${name}_many` : name, vars) };
    }
    function applyValue(entryKey, nodeKey) {
      const entry = state.lastScale?.entries.find((item) => item.key === entryKey);
      if (entry) applySet(state.lastScale.mode, entry.value, nodeKey);
    }
    function applySet(field, value, nodeKey) {
      if (!state.controller || state.controller.busy) return;
      if (!state.controller.isSelected(nodeKey)) pick(nodeKey);
      state.controller.setField(dragKeys(nodeKey), field, value);
      focusMap();
    }
    function markValueTarget(nodeKey, ok) {
      if (nodeKey == null) forgetValueWish();
      scene.markDrop(nodeKey, ok);
    }
    function forgetValueFailure() {
      const failed = Boolean(valueFailure);
      valueFailure = null;
      return failed;
    }
    return { describeValue, describeSet, applyValue, applySet, markValueTarget, forgetValueFailure };
  }

  // frontend/src/app/version.js
  function createVersionCheck({ state, notice, bundle, reloadPage }) {
    let told = false;
    function checkVersion() {
      const server = state.controller?.payload.version ?? null;
      if (told || !bundle || !state.controller || state.controller.locked || server === bundle) return;
      told = true;
      notice.show("version", server ? t("version_other", { server, page: bundle }) : t("version_older", { page: bundle }), "info", {
        actions: [{ name: "reload", label: t("version_reload"), onClick: () => reloadPage() }],
        closable: true,
        rank: -1
      });
    }
    return { checkVersion };
  }

  // frontend/src/app/viewoptions.js
  function createViewOptions({ state, toolbar, minimap, render, redraw, persist, dropCut }) {
    function setColorBy(mode) {
      state.colorBy = mode;
      if (!String(state.highlight).startsWith("warn:")) state.highlight = null;
      if (state.controller) render();
      persist();
    }
    function setDensity(value) {
      state.density = value;
      if (state.controller) render();
      persist();
    }
    function setGroupBy(mode) {
      state.groupBy = GROUP_MODES.includes(mode) ? mode : null;
      state.groupCollapsed = /* @__PURE__ */ new Set();
      state.pickedGroup = null;
      dropCut();
      if (state.controller) {
        state.menu?.close();
        state.editor?.commit();
        state.controller.setGrouped(state.groupBy != null);
        redraw();
      }
      persist();
    }
    function toggleHighlight(key) {
      state.highlight = state.highlight === key ? null : key;
      if (state.controller) render();
    }
    function setLegendOpen(open) {
      state.legendOpen = open;
      if (state.controller) render();
      persist();
    }
    function toggleMinimap() {
      state.minimapOpen = !state.minimapOpen;
      minimap.setOpen(state.minimapOpen);
      toolbar.setMinimap(state.minimapOpen);
      persist();
      return true;
    }
    return { setColorBy, setDensity, setGroupBy, toggleHighlight, setLegendOpen, toggleMinimap };
  }

  // frontend/src/model/firstvisit.js
  var EXPAND_ALL_LIMIT = 150;
  function firstVisitCollapsed(rootKey, kidsOf, limit = EXPAND_ALL_LIMIT) {
    let count = 1;
    const pending2 = [...kidsOf(rootKey)];
    while (pending2.length) {
      count += 1;
      pending2.push(...kidsOf(pending2.pop()));
    }
    if (count <= limit) return [];
    const collapsed = [];
    for (const first of kidsOf(rootKey)) {
      for (const second of kidsOf(first)) {
        if (kidsOf(second).length) collapsed.push(second);
      }
    }
    return collapsed;
  }

  // frontend/src/ui/tip.js
  function createTip(stage) {
    const tip = el("div", { class: "wbs-drag-tip", role: "status", hidden: true });
    stage.append(tip);
    return {
      // verdict: { ok, text } oder null (kein Hinweis)
      set(verdict) {
        tip.textContent = verdict?.text ?? "";
        tip.classList.toggle("wbs-drag-tip-no", Boolean(verdict) && !verdict.ok);
        tip.hidden = !verdict?.text;
      },
      // Rückt den Hinweis neben den Zeiger, ohne die Kartenfläche zu verlassen.
      place(clientX, clientY) {
        if (tip.hidden) return;
        const origin = stage.getBoundingClientRect();
        tip.style.left = `${Math.max(4, Math.min(clientX - origin.left + 16, origin.width - tip.offsetWidth - 4))}px`;
        tip.style.top = `${Math.max(4, Math.min(clientY - origin.top + 20, origin.height - tip.offsetHeight - 4))}px`;
      },
      hide() {
        tip.hidden = true;
      }
    };
  }

  // frontend/src/ui/dragdrop.js
  var THRESHOLD = 5;
  var FREE_MIN = 12;
  var EDGE = 36;
  var MAX_SPEED = 16;
  function createDragDrop({
    svg,
    stage,
    scene,
    viewport,
    canDrag: canDrag2,
    slotAt: slotAt2,
    describe,
    onDrop,
    freeOver = () => false,
    panelAt = () => null,
    markValue = () => {
    },
    tip = createTip(stage),
    sourcesOf = (key) => [key],
    countFor = () => 1
  }) {
    let pending2 = null;
    let drag = null;
    let swallowClick = false;
    function toMap2(clientX, clientY) {
      const rect = stage.getBoundingClientRect();
      const { zoom, panX, panY } = viewport.get();
      return { x: (clientX - rect.left - panX) / zoom, y: (clientY - rect.top - panY) / zoom };
    }
    function begin(start2, event) {
      const box = scene.boxOf(start2.key);
      const ghost = scene.ghost(start2.key);
      if (!box || !ghost) return;
      const grab = toMap2(start2.x, start2.y);
      drag = {
        key: start2.key,
        id: start2.id,
        ghost,
        x: event.clientX,
        y: event.clientY,
        alt: event.altKey,
        grab,
        grabX: grab.x - box.x,
        grabY: grab.y - box.y,
        w: box.w,
        h: box.h,
        where: null,
        signature: null,
        ok: false,
        frame: 0
      };
      svg.setPointerCapture(start2.id);
      svg.classList.add("wbs-dragging");
      scene.markDragging(sourcesOf(start2.key));
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("keyup", onKey, true);
      drag.frame = requestAnimationFrame(autoPan);
      update();
    }
    function locate(point, box) {
      if (drag.alt) return { kind: "free", box };
      const panel = panelAt(drag.x, drag.y);
      if (panel) return panel.value == null ? { kind: "none" } : { kind: "value", value: panel.value };
      const slot = slotAt2(drag.key, point);
      if (slot) return { kind: "slot", ...slot };
      const over = scene.nodeAt(drag.x, drag.y);
      if (over && over !== drag.key && !freeOver(drag.key, over)) return { kind: "node", target: over };
      const moved = Math.hypot(point.x - drag.grab.x, point.y - drag.grab.y) * viewport.get().zoom;
      return moved < FREE_MIN ? { kind: "none" } : { kind: "free", box };
    }
    const signatureOf2 = (where) => {
      if (where.kind === "value") return `value:${where.value}`;
      if (where.kind === "node") return `node:${where.target}`;
      if (where.kind === "slot") return `slot:${where.parent}:${where.before}:${where.dir}`;
      return where.kind;
    };
    function update() {
      const point = toMap2(drag.x, drag.y);
      const box = { x: point.x - drag.grabX, y: point.y - drag.grabY, w: drag.w, h: drag.h };
      drag.ghost.move(box.x, box.y);
      const where = locate(point, box);
      const signature = signatureOf2(where);
      drag.where = where;
      if (signature !== drag.signature) {
        drag.signature = signature;
        const verdict = where.kind === "none" ? null : describe(drag.key, where);
        drag.ok = Boolean(verdict?.ok);
        scene.markDrop(where.kind === "node" ? where.target : null, drag.ok);
        scene.markInsert(where.kind === "slot" ? where : null, drag.ok);
        markValue(where.kind === "value" ? where.value : null, drag.ok);
        drag.ghost.count(where.kind === "none" ? 1 : countFor(drag.key, where));
        tip.set(verdict);
      }
      tip.place(drag.x, drag.y);
    }
    function autoPan() {
      if (!drag) return;
      const rect = stage.getBoundingClientRect();
      const speed = (distance) => distance < EDGE ? Math.ceil(MAX_SPEED * Math.min(1, (EDGE - distance) / EDGE)) : 0;
      const dx = speed(drag.x - rect.left) - speed(rect.right - drag.x);
      const dy = speed(drag.y - rect.top) - speed(rect.bottom - drag.y);
      if (dx || dy) {
        const { panX, panY } = viewport.get();
        viewport.set({ panX: panX + dx, panY: panY + dy });
        update();
      }
      drag.frame = requestAnimationFrame(autoPan);
    }
    function finish(drop) {
      const { key, where, ok, id } = drag;
      cancelAnimationFrame(drag.frame);
      drag.ghost.remove();
      drag = null;
      scene.markDrop(null);
      scene.markInsert(null);
      scene.markDragging(null);
      markValue(null, false);
      tip.hide();
      svg.classList.remove("wbs-dragging");
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      if (svg.hasPointerCapture?.(id)) svg.releasePointerCapture(id);
      swallowClick = true;
      if (drop && ok && where && where.kind !== "none") onDrop(key, where);
    }
    function onKey(event) {
      if (event.key === "Alt") {
        event.preventDefault();
        if (drag.alt !== (event.type === "keydown")) {
          drag.alt = event.type === "keydown";
          update();
        }
        return;
      }
      if (event.key !== "Escape" || event.type !== "keydown") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
    svg.addEventListener("pointerdown", (event) => {
      swallowClick = false;
      const node = event.target.closest?.(".wbs-node");
      if (event.button !== 0 || !node || event.target.closest(".wbs-toggle") || drag) return;
      pending2 = { key: node.dataset.key, id: event.pointerId, x: event.clientX, y: event.clientY };
    }, true);
    svg.addEventListener("pointermove", (event) => {
      if (viewport.pinching) {
        pending2 = null;
        if (drag) finish(false);
        return;
      }
      if (drag) {
        if (event.pointerId !== drag.id) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        drag.alt = event.altKey;
        update();
        return;
      }
      if (!pending2 || event.pointerId !== pending2.id) return;
      if (Math.hypot(event.clientX - pending2.x, event.clientY - pending2.y) < THRESHOLD) return;
      const start2 = pending2;
      pending2 = null;
      if (canDrag2(start2.key)) begin(start2, event);
    });
    svg.addEventListener("pointerup", (event) => {
      pending2 = null;
      if (drag && event.pointerId === drag.id) finish(true);
    });
    svg.addEventListener("pointercancel", (event) => {
      pending2 = null;
      if (drag && event.pointerId === drag.id) finish(false);
    });
    svg.addEventListener("click", (event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopImmediatePropagation();
    }, true);
    return {
      get active() {
        return drag !== null;
      },
      // Bewertet die Stelle unter dem Zeiger neu (etwa wenn die Auskunft zum Ticket eingetroffen ist).
      refresh() {
        if (!drag) return;
        drag.signature = null;
        update();
      }
    };
  }

  // frontend/src/ui/legend.js
  var THRESHOLD2 = 5;
  function createLegend(stage, tip, handlers) {
    const title = el("span", { class: "wbs-legend-title" });
    const toggle = el("button", {
      type: "button",
      name: "legend-toggle",
      class: "wbs-legend-toggle",
      "aria-expanded": "true",
      onclick: () => handlers.onOpen(toggle.getAttribute("aria-expanded") !== "true")
    }, [el("span", { class: "wbs-legend-arrow", "aria-hidden": "true" }), title]);
    const list = el("ul", { class: "wbs-legend-list" });
    const warnTotal = el("span", { class: "wbs-legend-count" });
    const warnList = el("ul", { class: "wbs-legend-list" });
    const warnBlock = el("div", { class: "wbs-legend-warnings", hidden: true }, [
      el("div", { class: "wbs-legend-heading" }, [el("span", { text: t("warn.title") }), warnTotal]),
      warnList
    ]);
    warnList.addEventListener("click", (event) => {
      const button = event.target.closest(".wbs-legend-warning");
      if (button) handlers.onPick(button.dataset.key);
    });
    const panel = el("aside", { class: "wbs-legend", "aria-label": t("legend") }, [toggle, list, warnBlock]);
    const chip = el("div", { class: "wbs-legend-chip", hidden: true });
    for (const type of ["pointerdown", "wheel"]) panel.addEventListener(type, (event) => event.stopPropagation());
    stage.append(panel, chip);
    const items = /* @__PURE__ */ new Map();
    let order = "";
    let pending2 = null;
    let drag = null;
    let swallowClick = false;
    function itemFor(key) {
      let item = items.get(key);
      if (!item) {
        const swatch2 = el("span", { class: "wbs-legend-swatch", "aria-hidden": "true" });
        const label = el("span", { class: "wbs-legend-label" });
        const count = el("span", { class: "wbs-legend-count" });
        const button = el("button", { type: "button", class: "wbs-legend-entry", "data-key": key, "aria-pressed": "false", title: t("legend_entry_hint") }, [swatch2, label, count]);
        item = { li: el("li", {}, [button]), button, swatch: swatch2, label, count };
        items.set(key, item);
      }
      return item;
    }
    list.addEventListener("click", (event) => {
      const button = event.target.closest(".wbs-legend-entry");
      if (!button) return;
      if (swallowClick) {
        swallowClick = false;
        return;
      }
      handlers.onPick(button.dataset.key);
    });
    function evaluate() {
      const verdict = drag.over ? handlers.describe(drag.key, drag.over) : null;
      drag.ok = Boolean(verdict?.ok);
      handlers.onMark(drag.over, drag.ok);
      tip.set(verdict);
      tip.place(drag.x, drag.y);
    }
    function move(event) {
      if (drag) {
        if (event.pointerId !== drag.id) return;
        drag.x = event.clientX;
        drag.y = event.clientY;
        const origin = stage.getBoundingClientRect();
        chip.style.left = `${drag.x - origin.left + 10}px`;
        chip.style.top = `${drag.y - origin.top - 10}px`;
        const over = handlers.nodeAt(drag.x, drag.y);
        if (over !== drag.over) {
          drag.over = over;
          evaluate();
        } else {
          tip.place(drag.x, drag.y);
        }
        return;
      }
      if (!pending2 || event.pointerId !== pending2.id) return;
      if (Math.hypot(event.clientX - pending2.x, event.clientY - pending2.y) < THRESHOLD2) return;
      const item = items.get(pending2.key);
      drag = { key: pending2.key, id: pending2.id, x: event.clientX, y: event.clientY, over: null, ok: false };
      pending2 = null;
      if (!item) {
        end(false);
        return;
      }
      chip.replaceChildren(item.swatch.cloneNode(true), el("span", { text: item.label.textContent }));
      chip.hidden = false;
      panel.classList.add("wbs-legend-dragging");
      window.addEventListener("keydown", onKey, true);
      move(event);
    }
    function end(drop) {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      pending2 = null;
      if (!drag) return;
      const { key, over, ok } = drag;
      drag = null;
      chip.hidden = true;
      tip.hide();
      panel.classList.remove("wbs-legend-dragging");
      handlers.onMark(null, false);
      swallowClick = true;
      setTimeout(() => {
        swallowClick = false;
      }, 0);
      if (drop && over && ok) handlers.onDrop(key, over);
    }
    const up = (event) => {
      if (!drag || event.pointerId === drag.id) end(true);
    };
    const cancel = () => end(false);
    function onKey(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      end(false);
    }
    list.addEventListener("pointerdown", (event) => {
      const button = event.target.closest(".wbs-legend-entry");
      if (event.button !== 0 || !button || drag) return;
      swallowClick = false;
      pending2 = { key: button.dataset.key, id: event.pointerId, x: event.clientX, y: event.clientY };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
    });
    const warnItems = /* @__PURE__ */ new Map();
    let warnOrder = "";
    function renderWarnings(rows, total, highlight) {
      warnBlock.hidden = rows.length === 0;
      warnTotal.textContent = String(total);
      for (const row of rows) {
        let item = warnItems.get(row.key);
        if (!item) {
          const label = el("span", { class: "wbs-legend-label" });
          const count = el("span", { class: "wbs-legend-count" });
          const button = el(
            "button",
            { type: "button", class: "wbs-legend-warning", "data-key": row.key, "aria-pressed": "false", title: t("warn.legend_hint") },
            [el("span", { class: "wbs-legend-sign", "aria-hidden": "true" }), label, count]
          );
          item = { li: el("li", {}, [button]), button, label, count };
          warnItems.set(row.key, item);
        }
        item.label.textContent = row.label;
        item.count.textContent = String(row.count);
        item.button.setAttribute("aria-pressed", String(row.key === highlight));
      }
      const next = rows.map((row) => row.key).join("\n");
      if (next !== warnOrder) {
        warnList.replaceChildren(...rows.map((row) => warnItems.get(row.key).li));
        warnOrder = next;
      }
    }
    return {
      element: panel,
      // Breite, die die offene Legende links von der Karte belegt (für das Einpassen).
      get inset() {
        return panel.hidden || toggle.getAttribute("aria-expanded") !== "true" ? 0 : panel.offsetLeft + panel.offsetWidth;
      },
      // Die Ecke oben links, die die Legende belegt – eingeklappt nur ihr Kopf (für das Heranholen eines
      // Knotens); null, wenn sie nicht dasteht.
      get box() {
        return panel.hidden ? null : { w: panel.offsetLeft + panel.offsetWidth, h: panel.offsetTop + panel.offsetHeight };
      },
      get dragging() {
        return drag !== null;
      },
      // Bewertet die Stelle unter dem Zeiger neu (die Auskunft zum Ticket ist eingetroffen).
      refresh() {
        if (drag) evaluate();
      },
      // Der Eintrag unter einem Bildschirmpunkt: { value: Schlüssel|null }, wenn der
      // Punkt über der Legende liegt (null: daneben getroffen), sonst null.
      at(clientX, clientY) {
        const hit = document.elementFromPoint(clientX, clientY);
        if (!hit || !panel.contains(hit)) return null;
        return { value: hit.closest(".wbs-legend-entry")?.dataset.key ?? null };
      },
      // Markiert den Eintrag, über dem gerade ein Ticket gezogen wird.
      markDrop(key, ok = false) {
        for (const [itemKey, item] of items) {
          item.button.classList.toggle("wbs-legend-drop-ok", itemKey === key && ok);
          item.button.classList.toggle("wbs-legend-drop-no", itemKey === key && !ok);
        }
      },
      // state: { title, entries: [{ key, label, color, count }], highlight: key|null, open: boolean,
      //          warnings: [{ key: 'warn:<Regel>', label, count }], warningCount: Tickets mit Warnung }
      // Vorhandene Einträge bleiben stehen (und behalten den Fokus); nur ihr Inhalt ändert sich.
      render({ title: text, entries, highlight, open, warnings = [], warningCount = 0 }) {
        renderWarnings(open ? warnings : [], warningCount, highlight);
        title.textContent = text;
        toggle.setAttribute("aria-expanded", String(open));
        toggle.title = t(open ? "legend_hide" : "legend_show");
        panel.classList.toggle("wbs-legend-closed", !open);
        const shown = open ? entries : [];
        const wanted = new Set(shown.map((entry) => entry.key));
        for (const key of [...items.keys()]) if (!wanted.has(key)) items.delete(key);
        for (const entry of shown) {
          const item = itemFor(entry.key);
          item.swatch.style.background = entry.color;
          item.label.textContent = entry.label;
          item.count.textContent = String(entry.count);
          item.button.setAttribute("aria-pressed", String(entry.key === highlight));
          item.button.classList.toggle("wbs-legend-empty", entry.count === 0);
        }
        const next = shown.map((entry) => entry.key).join("\n");
        if (next !== order || list.childElementCount !== shown.length) {
          list.replaceChildren(...shown.map((entry) => items.get(entry.key).li));
          order = next;
        }
        list.hidden = !open;
      }
    };
  }

  // frontend/src/ui/lasso.js
  var THRESHOLD3 = 4;
  function createLasso({ svg, stage, viewport, hitTest, onPreview = () => {
  }, onSelect }) {
    let pending2 = null;
    let drag = null;
    let swallowClick = false;
    function toMap2(clientX, clientY) {
      const rect = stage.getBoundingClientRect();
      const { zoom, panX, panY } = viewport.get();
      return { x: (clientX - rect.left - panX) / zoom, y: (clientY - rect.top - panY) / zoom };
    }
    function update(event) {
      const end = toMap2(event.clientX, event.clientY);
      const area = {
        x: Math.min(drag.start.x, end.x),
        y: Math.min(drag.start.y, end.y),
        w: Math.abs(end.x - drag.start.x),
        h: Math.abs(end.y - drag.start.y)
      };
      const { zoom, panX, panY } = viewport.get();
      Object.assign(drag.box.style, {
        left: `${area.x * zoom + panX}px`,
        top: `${area.y * zoom + panY}px`,
        width: `${area.w * zoom}px`,
        height: `${area.h * zoom}px`
      });
      drag.keys = hitTest(area);
      onPreview(drag.keys);
    }
    function finish(done) {
      const { id, keys, box } = drag;
      drag = null;
      box.remove();
      onPreview([]);
      window.removeEventListener("keydown", onKey, true);
      if (svg.hasPointerCapture?.(id)) svg.releasePointerCapture(id);
      swallowClick = true;
      setTimeout(() => {
        swallowClick = false;
      }, 300);
      if (done) onSelect(keys);
    }
    function onKey(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
    svg.addEventListener("pointerdown", (event) => {
      swallowClick = false;
      if (event.button !== 0 || !event.shiftKey || drag || event.target.closest?.(".wbs-node")) return;
      pending2 = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }, true);
    svg.addEventListener("pointermove", (event) => {
      if (drag) {
        if (event.pointerId === drag.id) update(event);
        return;
      }
      if (!pending2 || event.pointerId !== pending2.id) return;
      if (Math.hypot(event.clientX - pending2.x, event.clientY - pending2.y) < THRESHOLD3) return;
      drag = { id: pending2.id, start: toMap2(pending2.x, pending2.y), box: el("div", { class: "wbs-lasso" }), keys: [] };
      pending2 = null;
      stage.append(drag.box);
      try {
        svg.setPointerCapture(drag.id);
      } catch {
      }
      window.addEventListener("keydown", onKey, true);
      update(event);
    });
    svg.addEventListener("pointerup", (event) => {
      pending2 = null;
      if (drag && event.pointerId === drag.id) finish(true);
    });
    svg.addEventListener("pointercancel", (event) => {
      pending2 = null;
      if (drag && event.pointerId === drag.id) finish(false);
    });
    svg.addEventListener("click", (event) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopImmediatePropagation();
    }, true);
    return { get active() {
      return drag !== null;
    } };
  }

  // frontend/src/ui/fieldinput.js
  var MIXED = "mixed";
  var TEXT_KINDS = ["text", "hours", "int", "float"];
  var counter4 = 0;
  var optionValue = (value) => value == null ? "" : String(value);
  var display = (kind, value) => {
    if (value == null) return "";
    return kind === "hours" && typeof value === "number" ? String(Math.round(value * 100) / 100) : String(value);
  };
  function createFieldInput(field, onCommit) {
    counter4 += 1;
    const id = `wbs-field-${counter4}`;
    const { name, kind } = field;
    let current = field;
    let optionsKey = null;
    const textual = kind !== "choice" && kind !== "choices" && kind !== "readonly";
    let shown = "";
    const write = (text) => {
      control.value = text;
      shown = control.value;
    };
    const error = el("div", { class: "wbs-field-error", id: `${id}-error`, role: "alert", hidden: true });
    const star = el("span", { class: "wbs-field-star", "aria-hidden": "true", text: " *", hidden: true });
    const label = el("label", { class: "wbs-field-label", for: id }, [el("span", { text: field.label }), star]);
    let control;
    if (kind === "readonly") control = el("div", { class: "wbs-field-text", id });
    else if (kind === "choice" || kind === "choices") control = el("select", { id, name, multiple: kind === "choices" });
    else if (kind === "longtext") control = el("textarea", { id, name, rows: 3 });
    else control = el("input", { id, name, type: kind === "date" ? "date" : "text", autocomplete: "off", inputmode: kind === "hours" || kind === "float" ? "decimal" : null });
    const element = el("div", { class: `wbs-field wbs-field-${kind}`, "data-field": name }, [label, control, error]);
    let reasonId = null;
    function describeControl() {
      const ids = [error.hidden ? null : error.id, reasonId].filter(Boolean);
      if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
      else control.removeAttribute("aria-describedby");
    }
    function showError(text) {
      error.textContent = text;
      error.hidden = false;
      element.classList.add("wbs-field-invalid");
      control.setAttribute("aria-invalid", "true");
      describeControl();
    }
    function clearError() {
      error.hidden = true;
      error.textContent = "";
      element.classList.remove("wbs-field-invalid");
      control.removeAttribute("aria-invalid");
      describeControl();
    }
    function read() {
      if (kind === "choice") {
        if (control.value === MIXED) return null;
        const choice = current.choices.find((item) => optionValue(item.value) === control.value);
        return choice ? { ok: true, value: choice.value } : null;
      }
      if (kind === "choices") return { ok: true, value: [...control.selectedOptions].map((option) => option.value) };
      if (kind === "date" && control.validity?.badInput) return { ok: false, reason: "rules.bad_date" };
      return parseInput(kind, control.value);
    }
    function commit() {
      if (current.disabled || kind === "readonly") return;
      if (textual && error.hidden && control.value === shown && !(kind === "date" && control.validity?.badInput)) return;
      const parsed = read();
      if (!parsed) return;
      if (!parsed.ok) {
        showError(t(parsed.reason));
        return;
      }
      if (current.value !== void 0 && sameValue2(parsed.value, current.value)) {
        clearError();
        if (TEXT_KINDS.includes(kind)) write(display(kind, current.value));
        else if (textual) shown = control.value;
        return;
      }
      const typed = control.value;
      const verdict = onCommit(parsed.value);
      if (verdict.ok) {
        clearError();
        if (textual && control.value === typed) shown = typed;
      } else {
        showError(verdict.text);
      }
    }
    if (kind === "choice" || kind === "choices") {
      control.addEventListener("change", commit);
    } else if (kind !== "readonly") {
      control.addEventListener("change", commit);
      control.addEventListener("blur", () => {
        commit();
        if (error.hidden && control.value === shown) write(display(kind, current.value));
      });
      control.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || kind === "longtext" && !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        commit();
      });
    }
    function fillOptions(next) {
      const mixed = kind === "choice" && next.value === void 0;
      const key = JSON.stringify([next.choices, mixed]);
      if (key === optionsKey) return;
      optionsKey = key;
      control.replaceChildren(
        ...mixed ? [el("option", { value: MIXED, disabled: true, text: t("panel_mixed") })] : [],
        ...next.choices.map((choice) => el("option", { value: optionValue(choice.value), text: choice.label }))
      );
      if (kind === "choices") control.size = Math.min(6, Math.max(2, next.choices.length));
    }
    function update(next) {
      current = next;
      element.classList.toggle("wbs-field-changed", Boolean(next.changed));
      element.classList.toggle("wbs-field-required", Boolean(next.required));
      element.classList.toggle("wbs-field-disabled", Boolean(next.disabled));
      star.hidden = !next.required;
      if (next.disabled) element.title = next.disabled;
      else element.removeAttribute("title");
      if (next.changed) label.title = t("panel_changed");
      else label.removeAttribute("title");
      if (kind === "readonly") {
        control.textContent = next.text || t("legend_none");
        return;
      }
      control.disabled = Boolean(next.disabled);
      if (next.required) control.setAttribute("aria-required", "true");
      else control.removeAttribute("aria-required");
      if (kind === "choice") {
        fillOptions(next);
        control.value = next.value === void 0 ? MIXED : optionValue(next.value);
      } else if (kind === "choices") {
        fillOptions(next);
        const chosen = new Set((next.value ?? []).map(String));
        for (const option of control.options) option.selected = chosen.has(option.value);
      } else if (error.hidden && document.activeElement !== control) {
        write(display(kind, next.value));
      }
    }
    update(field);
    return {
      element,
      update,
      commit,
      describe(describedBy) {
        reasonId = describedBy ?? null;
        describeControl();
      },
      get dirty() {
        return textual && !current.disabled && control.value !== shown;
      }
    };
  }

  // frontend/src/ui/sidebar.js
  var lockCounter = 0;
  function createSidebar(handlers, { locale } = {}) {
    const title = el("h3", { class: "wbs-sidebar-title" });
    const body = el("div", { class: "wbs-sidebar-body" });
    const element = el("aside", { class: "wbs-sidebar", "aria-label": t("details") }, [
      el("div", { class: "wbs-sidebar-head" }, [title]),
      body
    ]);
    let frameKey = null;
    let model = { kind: "none" };
    let inputs = /* @__PURE__ */ new Map();
    let parts = {};
    let editing = false;
    const sending = /* @__PURE__ */ new Set();
    let commentUi = null;
    const drafts = /* @__PURE__ */ new Map();
    const failed = /* @__PURE__ */ new Map();
    const descriptions = /* @__PURE__ */ new Map();
    const asValue = (text) => text === "" ? null : text.replace(/\r\n/g, "\n");
    function commitDescription(key) {
      if (!descriptions.has(key)) return { ok: true };
      const verdict = handlers.onSet([key], "description", asValue(descriptions.get(key)));
      if (verdict.ok) descriptions.delete(key);
      return verdict;
    }
    const keysOf2 = (current) => current.kind === "many" ? current.keys : [current.key];
    const countText = (count) => t(count === 1 ? "panel_tickets_one" : "panel_tickets_many", { count });
    const when = (iso) => {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return "";
      return date.toLocaleString(locale || void 0, { dateStyle: "medium", timeStyle: "short" });
    };
    function formatted(html, className) {
      const box = el("div", { class: `${className} wiki` });
      box.innerHTML = html;
      for (const anchor of box.querySelectorAll("a[href]")) {
        anchor.target = "_blank";
        anchor.rel = "noopener";
      }
      return box;
    }
    const link = (current, text) => el("a", { class: "wbs-sidebar-link", href: handlers.urlFor(current), target: "_blank", rel: "noopener", title: t("menu_open"), text });
    function fillTitle() {
      if (model.kind === "issue") {
        title.replaceChildren(
          model.isNew ? el("span", { class: "wbs-sidebar-new", text: t("panel_new") }) : link(model, `#${model.id}`),
          el("span", { class: "wbs-sidebar-subject", text: model.subject })
        );
      } else if (model.kind === "project") {
        title.replaceChildren(link(model, model.name));
      } else if (model.kind === "many") {
        title.replaceChildren(el("span", { text: countText(model.count) }));
      } else {
        title.replaceChildren(el("span", { text: t("details") }));
      }
    }
    const note = (className, text) => el("p", { class: className, text });
    function warningsBlock() {
      const block = el("ul", { class: "wbs-warnings", "aria-label": t("warn.title") });
      parts.warnings = block;
      parts.warningsKey = null;
      return block;
    }
    function summaryBlock() {
      const block = el("div", { class: "wbs-summary" });
      parts.summary = block;
      parts.summaryKey = null;
      return block;
    }
    function refreshOverview() {
      if (parts.warnings) {
        const key = JSON.stringify(model.warnings ?? []);
        if (key !== parts.warningsKey) {
          parts.warningsKey = key;
          parts.warnings.replaceChildren(...(model.warnings ?? []).map((text) => el("li", { text })));
          parts.warnings.hidden = !model.warnings?.length;
        }
      }
      if (parts.summary) {
        const key = JSON.stringify(model.summary ?? null);
        if (key !== parts.summaryKey) {
          parts.summaryKey = key;
          parts.summary.replaceChildren(
            el("div", { class: "wbs-field-label", text: t("sum.title") }),
            el("dl", {}, (model.summary ?? []).flatMap((line2) => [
              el("dt", { text: line2.label }),
              el("dd", { class: line2.flag ? `wbs-flag wbs-flag-${line2.flag}` : null, text: line2.value })
            ]))
          );
          parts.summary.hidden = !model.summary?.length;
        }
      }
    }
    function descriptionBlock() {
      const { description } = model;
      const head = el("div", { class: "wbs-field-head" }, [el("span", { class: "wbs-field-label", text: t("fields.description") })]);
      const block = el("div", { class: `wbs-field wbs-field-description${description.changed ? " wbs-field-changed" : ""}`, "data-field": "description" }, [head]);
      if (description.disabled) block.title = description.disabled;
      const { key } = model;
      if (descriptions.has(key) && !description.disabled) editing = true;
      if (editing && !description.disabled) {
        const area = el("textarea", { name: "description", rows: 8, "aria-label": t("fields.description") });
        area.value = descriptions.get(key) ?? description.raw;
        const error = el("div", { class: "wbs-field-error", role: "alert", hidden: true });
        area.addEventListener("input", () => {
          if (asValue(area.value) === asValue(description.raw ?? "")) descriptions.delete(key);
          else descriptions.set(key, area.value);
        });
        const apply = () => {
          const verdict = descriptions.has(key) ? commitDescription(key) : { ok: true };
          if (!verdict.ok) {
            error.textContent = verdict.text;
            error.hidden = false;
            return;
          }
          editing = false;
          refreshDescription(true);
        };
        const cancel = () => {
          descriptions.delete(key);
          editing = false;
          refreshDescription(true);
        };
        parts.applyDescription = apply;
        area.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) apply();
          if (event.key === "Escape") cancel();
        });
        block.append(area, error, el("div", { class: "wbs-field-buttons" }, [
          el("button", { type: "button", name: "apply-description", class: "wbs-primary", text: t("panel_apply"), onclick: apply }),
          el("button", { type: "button", name: "cancel-description", text: t("cancel"), onclick: cancel })
        ]));
        queueMicrotask(() => area.isConnected && area.focus());
        return block;
      }
      if (!description.disabled) {
        head.append(el("button", {
          type: "button",
          name: "edit-description",
          text: t("panel_edit"),
          onclick: () => {
            editing = true;
            refreshDescription(true);
          }
        }));
      }
      if (!description.raw) block.append(el("div", { class: "wbs-description wbs-muted", text: t("panel_no_description") }));
      else if (description.html != null) block.append(formatted(description.html, "wbs-description"));
      else {
        block.append(el("div", { class: "wbs-description wbs-description-raw", text: description.raw }), note("wbs-description-note", t("panel_description_raw")));
      }
      return block;
    }
    function refreshDescription(force = false) {
      if (!parts.description || editing && !force) return;
      const key = JSON.stringify([model.description, editing]);
      if (!force && key === parts.descriptionKey) return;
      const block = descriptionBlock();
      parts.description.replaceWith(block);
      parts.description = block;
      parts.descriptionKey = key;
    }
    function journalsBlock() {
      const block = el("div", { class: "wbs-journals" }, [el("h4", { text: t("panel_history") })]);
      if (!model.journals) block.append(note("wbs-muted", t("menu_loading")));
      else if (!model.journals.length) block.append(note("wbs-muted", t("panel_history_empty")));
      else {
        block.append(el("ol", {}, model.journals.map((journal) => el("li", { class: "wbs-journal" }, [
          el("div", { class: "wbs-journal-head" }, [
            el("span", { class: "wbs-journal-user", text: journal.user || t("panel_someone") }),
            el("time", { datetime: journal.at, text: when(journal.at) })
          ]),
          journal.details?.length ? el("ul", { class: "wbs-journal-details" }, journal.details.map((text) => el("li", { text }))) : null,
          journal.notes_html ? formatted(journal.notes_html, "wbs-journal-notes") : null
        ]))));
        if (model.journalsMore > 0) {
          block.append(el("p", { class: "wbs-muted" }, [
            el("a", { href: handlers.urlFor(model), target: "_blank", rel: "noopener", text: t(model.journalsMore === 1 ? "panel_history_more_one" : "panel_history_more", { count: model.journalsMore }) })
          ]));
        }
      }
      return block;
    }
    function refreshJournals() {
      if (!parts.journals) return;
      const key = JSON.stringify([model.journals?.map((journal) => journal.id) ?? null, model.journalsMore]);
      if (key === parts.journalsKey) return;
      const block = journalsBlock();
      parts.journals.replaceWith(block);
      parts.journals = block;
      parts.journalsKey = key;
    }
    function commentBlock() {
      const { key } = model;
      const area = el("textarea", { name: "comment", rows: 3, id: "wbs-comment", placeholder: t("panel_comment_hint") });
      area.value = drafts.get(key) ?? "";
      const error = el("div", { class: "wbs-comment-error", role: "alert", hidden: !failed.has(key), text: failed.get(key) ?? "" });
      const send = el("button", { type: "button", name: "comment-save", text: t("panel_comment_save") });
      const refresh = () => {
        send.disabled = sending.has(key) || !area.value.trim();
        area.readOnly = sending.has(key);
      };
      area.addEventListener("input", () => {
        if (area.value) drafts.set(key, area.value);
        else drafts.delete(key);
        refresh();
      });
      const submit = async () => {
        const text = area.value;
        if (sending.has(key) || !text.trim()) return;
        sending.add(key);
        refresh();
        const result = await handlers.onComment(key, text);
        sending.delete(key);
        if (result.ok) {
          drafts.delete(key);
          failed.delete(key);
        } else failed.set(key, result.text);
        const shown = commentUi?.key === key ? commentUi : null;
        if (!shown) {
          if (!result.ok) handlers.onCommentLost?.(key, result.text);
          return;
        }
        if (result.ok) {
          shown.area.value = "";
          shown.error.hidden = true;
          shown.error.textContent = "";
        } else {
          shown.error.textContent = result.text;
          shown.error.hidden = false;
        }
        shown.refresh();
      };
      send.addEventListener("click", submit);
      area.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
      });
      refresh();
      commentUi = { key, area, error, refresh };
      return el("div", { class: "wbs-comment" }, [
        el("label", { class: "wbs-field-label", for: "wbs-comment", text: t("panel_comment") }),
        area,
        error,
        el("div", { class: "wbs-field-buttons" }, [send])
      ]);
    }
    function fieldsBlock() {
      inputs = /* @__PURE__ */ new Map();
      const keys = keysOf2(model);
      lockCounter += 1;
      parts.locks = el("div", { class: "wbs-field-locks", id: `wbs-field-locks-${lockCounter}`, hidden: true });
      parts.locksKey = null;
      const fields = el("div", { class: "wbs-fields" }, model.fields.map((field) => {
        const input = createFieldInput(field, (value) => handlers.onSet(keys, field.name, value));
        inputs.set(field.name, input);
        return input.element;
      }));
      refreshLocks();
      return [parts.locks, fields];
    }
    function refreshLocks() {
      if (!parts.locks) return;
      const notes = lockNotes(model.fields);
      const key = JSON.stringify(notes);
      if (key === parts.locksKey) return;
      parts.locksKey = key;
      const idOf = /* @__PURE__ */ new Map();
      parts.locks.replaceChildren(...notes.map((lockNote, index) => {
        const id = `${parts.locks.id}-${index}`;
        for (const name of lockNote.names) idOf.set(name, id);
        return el("p", { id, text: lockNote.labels ? t("panel_locked_some", { fields: lockNote.labels.join(", "), reason: lockNote.reason }) : lockNote.reason });
      }));
      parts.locks.hidden = !notes.length;
      for (const [name, input] of inputs) input.describe(idOf.get(name) ?? null);
    }
    function rebuild() {
      inputs = /* @__PURE__ */ new Map();
      parts = {};
      editing = false;
      commentUi = null;
      fillTitle();
      const content = [];
      if (model.kind === "none") {
        content.push(note("wbs-muted wbs-sidebar-hint", t("panel_none")));
      } else if (model.kind === "project") {
        content.push(note("wbs-sidebar-project", model.count ? countText(model.count) : t("panel_tickets_none")));
        content.push(summaryBlock());
      } else if (model.state === "loading") {
        content.push(note("wbs-muted wbs-sidebar-loading", t("menu_loading")));
      } else if (model.state === "failed") {
        content.push(el("div", { class: "wbs-sidebar-error", role: "alert" }, [
          el("p", { text: t(model.reason === "auth" ? "panel_failed_auth" : "panel_failed") }),
          el("button", { type: "button", name: "retry", text: t("panel_retry"), onclick: () => handlers.onRetry() })
        ]));
      } else if (model.state === "gone") {
        content.push(note("wbs-sidebar-error", t(model.kind === "many" ? "panel_gone_all" : "panel_gone")));
      } else if (model.state === "too_many") {
        content.push(note("wbs-muted", t("panel_too_many")));
      } else {
        if (model.kind === "issue" && model.removed) content.push(note("wbs-sidebar-removed", t("panel_removed")));
        if (model.kind === "many" && !model.gone) content.push(note("wbs-muted", t("panel_many_hint")));
        if (model.kind === "many" && model.gone) {
          content.push(note("wbs-sidebar-error", t(model.gone === 1 ? "panel_many_gone_one" : "panel_many_gone_many", { count: model.gone })));
        }
        if (model.kind === "issue") content.push(warningsBlock());
        content.push(...fieldsBlock());
        if (model.kind === "issue") {
          content.push(summaryBlock());
          parts.description = descriptionBlock();
          parts.descriptionKey = JSON.stringify([model.description, editing]);
          content.push(parts.description);
          if (model.canComment) content.push(commentBlock());
          if (!model.isNew) {
            parts.journals = journalsBlock();
            parts.journalsKey = JSON.stringify([model.journals?.map((journal) => journal.id) ?? null, model.journalsMore]);
            content.push(parts.journals);
          }
        }
      }
      body.replaceChildren(...content);
      refreshOverview();
    }
    const frameOf = (current) => JSON.stringify([
      current.kind,
      current.key ?? current.keys ?? null,
      current.state ?? null,
      current.isNew ?? null,
      current.removed ?? null,
      current.canComment ?? null,
      current.count ?? null,
      (current.fields ?? []).map((field) => [field.name, field.kind, field.label])
    ]);
    return {
      element,
      get open() {
        return !element.hidden;
      },
      setOpen(open) {
        element.hidden = !open;
      },
      // In der Leiste steht Getipptes, das noch keine Änderung und kein gesendeter Kommentar ist.
      get dirty() {
        return descriptions.size > 0 || [...drafts.values()].some((text) => text.trim() !== "") || [...inputs.values()].some((input) => input.dirty);
      },
      // Bringt ein, was gerade getippt ist (vor dem Speichern): das Feld mit dem
      // Fokus und begonnene Beschreibungen.
      flush() {
        for (const input of [...inputs.values()]) input.commit();
        if (model.kind === "issue" && descriptions.has(model.key) && parts.applyDescription) parts.applyDescription();
        for (const key of [...descriptions.keys()]) commitDescription(key);
      },
      render(next) {
        const left = model.kind === "issue" && !(next.kind === "issue" && next.key === model.key) ? model.key : null;
        model = next;
        const key = frameOf(next);
        if (key !== frameKey) {
          frameKey = key;
          const active = element.contains(document.activeElement) ? document.activeElement.getAttribute("name") : null;
          rebuild();
          if (active) body.querySelector(`[name="${CSS.escape(active)}"]`)?.focus();
          if (left) commitDescription(left);
          return;
        }
        fillTitle();
        for (const field of next.fields ?? []) inputs.get(field.name)?.update(field);
        refreshLocks();
        refreshOverview();
        refreshDescription();
        refreshJournals();
      }
    };
  }

  // frontend/src/ui/pathbar.js
  function createPathBar(container, handlers) {
    const list = el("ol", { class: "wbs-path-steps" });
    const leave = el("button", {
      type: "button",
      name: "focus-leave",
      class: "wbs-path-leave",
      text: t("focus.leave"),
      title: t("focus.leave_hint"),
      onclick: () => handlers.onPick(null)
    });
    const bar = el("nav", { class: "wbs-path", hidden: true, "aria-label": t("focus.path_label") }, [
      el("span", { class: "wbs-path-label", text: t("focus.path_title") }),
      list,
      leave
    ]);
    container.append(bar);
    let drawn = "[]";
    return {
      element: bar,
      // path: [{ key, text }] von der Wurzel der Karte bis zum gezeigten Ast; leer: kein Fokus
      render(path) {
        const signature = JSON.stringify(path);
        if (signature === drawn) return;
        drawn = signature;
        bar.hidden = path.length === 0;
        list.replaceChildren(...path.map((step, index) => el("li", {}, [index === path.length - 1 ? el("span", { class: "wbs-path-current", "aria-current": "location", text: step.text }) : el("button", {
          type: "button",
          class: "wbs-path-step",
          "data-key": step.key,
          text: step.text,
          onclick: () => handlers.onPick(index === 0 ? null : step.key)
        })])));
      }
    };
  }

  // frontend/src/view/minimap.js
  var MINI = { w: 180, h: 120, pad: 6 };
  var MAX_MINI_SCALE = 0.25;
  var finite3 = (value, fallback) => Number.isFinite(value) ? value : fallback;
  function miniGeometry(bounds, size = MINI, pad = MINI.pad) {
    const w = Math.max(1, finite3(bounds?.w, 1));
    const h = Math.max(1, finite3(bounds?.h, 1));
    const x = finite3(bounds?.x, 0);
    const y = finite3(bounds?.y, 0);
    const scale = Math.min((size.w - 2 * pad) / w, (size.h - 2 * pad) / h, MAX_MINI_SCALE);
    return { scale, dx: (size.w - w * scale) / 2 - x * scale, dy: (size.h - h * scale) / 2 - y * scale, w: size.w, h: size.h };
  }
  var toMini = (rect, g) => ({ x: rect.x * g.scale + g.dx, y: rect.y * g.scale + g.dy, w: rect.w * g.scale, h: rect.h * g.scale });
  var toMap = (point, g) => ({ x: (point.x - g.dx) / g.scale, y: (point.y - g.dy) / g.scale });
  function viewRect(viewport, stage, g) {
    const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
    const raw = toMini({ x: -viewport.panX / zoom, y: -viewport.panY / zoom, w: stage.w / zoom, h: stage.h / zoom }, g);
    const within2 = (value, max) => Math.min(max, Math.max(0, finite3(value, 0)));
    const left = within2(raw.x, g.w);
    const top = within2(raw.y, g.h);
    return { x: left, y: top, w: within2(raw.x + raw.w, g.w) - left, h: within2(raw.y + raw.h, g.h) - top };
  }

  // frontend/src/ui/minimap.js
  var MIN_FRAME = 6;
  var MIN_MARK = 1.5;
  var MARGIN3 = 10;
  function createMinimap(stage, handlers) {
    const canvas = el("canvas", { class: "wbs-minimap-canvas" });
    const frame = el("div", { class: "wbs-minimap-view" });
    const box = el("div", { class: "wbs-minimap", "aria-hidden": "true", hidden: true }, [canvas, frame]);
    canvas.style.width = `${MINI.w}px`;
    canvas.style.height = `${MINI.h}px`;
    stage.append(box);
    let open = false;
    let ready = false;
    let geometry = miniGeometry(null);
    let lastView = null;
    let lastStage = null;
    let drawn = null;
    const show = () => {
      box.hidden = !(open && ready);
    };
    function placeFrame() {
      if (!lastView || !lastStage) return;
      const rect = viewRect(lastView, lastStage, geometry);
      const w = Math.max(rect.w, MIN_FRAME);
      const h = Math.max(rect.h, MIN_FRAME);
      const x = Math.min(Math.max(rect.x - (w - rect.w) / 2, 0), MINI.w - w);
      const y = Math.min(Math.max(rect.y - (h - rect.h) / 2, 0), MINI.h - h);
      frame.style.left = `${x}px`;
      frame.style.top = `${y}px`;
      frame.style.width = `${w}px`;
      frame.style.height = `${h}px`;
    }
    function draw({ boxes, colorOf, selected }) {
      const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      if (canvas.width !== Math.round(MINI.w * ratio)) {
        canvas.width = Math.round(MINI.w * ratio);
        canvas.height = Math.round(MINI.h * ratio);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, MINI.w, MINI.h);
      const later2 = [];
      for (const [key, item] of boxes) {
        const rect = toMini(item, geometry);
        const w = Math.max(rect.w, MIN_MARK);
        const h = Math.max(rect.h, MIN_MARK);
        const mark = { x: rect.x - (w - rect.w) / 2, y: rect.y - (h - rect.h) / 2, w, h };
        if (selected?.has(key)) later2.push(mark);
        ctx.fillStyle = colorOf(key) || "#8793a0";
        ctx.fillRect(mark.x, mark.y, mark.w, mark.h);
      }
      ctx.strokeStyle = "#1f2933";
      ctx.lineWidth = 1;
      for (const mark of later2) ctx.strokeRect(mark.x - 1, mark.y - 1, mark.w + 2, mark.h + 2);
    }
    let dragging = null;
    const jump = (event) => {
      const rect = canvas.getBoundingClientRect();
      const point = {
        x: Math.min(Math.max(event.clientX - rect.left, 0), MINI.w),
        y: Math.min(Math.max(event.clientY - rect.top, 0), MINI.h)
      };
      const target = toMap(point, geometry);
      handlers.onJump(target.x, target.y);
    };
    box.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      if (event.button !== 0) return;
      event.preventDefault();
      dragging = event.pointerId;
      try {
        box.setPointerCapture(event.pointerId);
      } catch {
      }
      box.classList.add("wbs-minimap-dragging");
      jump(event);
    });
    box.addEventListener("pointermove", (event) => {
      if (dragging === event.pointerId) jump(event);
    });
    const end = (event) => {
      if (dragging !== event.pointerId) return;
      dragging = null;
      box.classList.remove("wbs-minimap-dragging");
    };
    box.addEventListener("pointerup", end);
    box.addEventListener("pointercancel", end);
    for (const type of ["wheel", "click", "dblclick", "contextmenu"]) box.addEventListener(type, (event) => event.stopPropagation());
    return {
      element: box,
      get open() {
        return open;
      },
      // Platz, den das offene Fenster unten rechts belegt (für das Einpassen), sonst null.
      get inset() {
        return open && ready ? { w: MINI.w + 2 * MARGIN3 + 2, h: MINI.h + 2 * MARGIN3 + 2 } : null;
      },
      setOpen(value) {
        open = Boolean(value);
        show();
      },
      // boxes: Map key → { x, y, w, h }; bounds: deren Umriss; colorOf(key) → Farbe; selected: Set der gewählten Knoten
      render({ boxes, bounds, colorOf, selected = null }) {
        ready = boxes.size > 0;
        geometry = miniGeometry(bounds);
        show();
        const signature = JSON.stringify([[...boxes].map(([key, item]) => [key, item.x, item.y, item.w, item.h, colorOf(key), selected?.has(key) === true]), bounds]);
        if (signature !== drawn) {
          drawn = signature;
          draw({ boxes, colorOf, selected });
        }
        placeFrame();
      },
      // viewport: { zoom, panX, panY }; stageSize: { w, h } der Kartenfläche
      setView(viewport, stageSize) {
        lastView = viewport;
        lastStage = stageSize;
        placeFrame();
      }
    };
  }

  // frontend/src/ui/notice.js
  var WIDEST = 640;
  var READABLE = 280;
  var GAP3 = 12;
  function noticeSpot({ stage, legend = 0, panel = 0, natural = WIDEST }) {
    const right = stage - panel - 2 * GAP3 >= READABLE ? panel : 0;
    const below = legend > 0 && stage - legend - right - 2 * GAP3 < Math.min(READABLE, natural);
    const from = (below ? 0 : legend) + GAP3;
    const to = stage - right - GAP3;
    const width = Math.min(WIDEST, to - from);
    const left = Math.max(from, Math.min((stage - WIDEST) / 2, to - width));
    return { left, right: stage - left - width, below };
  }
  function createNotice(stage) {
    const box = el("div", { class: "wbs-notice", role: "status", hidden: true });
    stage.append(box);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => requestAnimationFrame(place)) : null;
    const observed = /* @__PURE__ */ new Set();
    const neighbour2 = (selector) => {
      const node = stage.querySelector(selector);
      if (node && !observed.has(node)) {
        observed.add(node);
        observer?.observe(node);
      }
      return node?.offsetWidth ? node : null;
    };
    observer?.observe(stage);
    function place() {
      let below = 0;
      if (!box.hidden) {
        const legend = neighbour2(".wbs-legend");
        const panel = neighbour2(".wbs-pending");
        box.style.width = "max-content";
        const natural = box.offsetWidth;
        box.style.width = "";
        const spot = noticeSpot({
          stage: stage.clientWidth,
          legend: legend ? legend.offsetLeft + legend.offsetWidth : 0,
          panel: panel?.offsetWidth ?? 0,
          natural
        });
        box.style.left = `${spot.left}px`;
        box.style.right = `${spot.right}px`;
        box.classList.remove("wbs-notice-tight");
        const bottom = box.offsetTop + box.offsetHeight;
        const minimap = neighbour2(".wbs-minimap");
        const hidden = minimap && bottom > minimap.offsetTop && box.offsetLeft + box.offsetWidth > minimap.offsetLeft;
        box.classList.toggle("wbs-notice-tight", Boolean(hidden) || bottom > stage.clientHeight - GAP3);
        if (spot.below) below = box.offsetTop + box.offsetHeight;
      }
      stage.style.setProperty("--wbs-notice-bottom", `${below}px`);
    }
    const items = /* @__PURE__ */ new Map();
    const timers = /* @__PURE__ */ new Map();
    const ranks = /* @__PURE__ */ new Map();
    const signs = /* @__PURE__ */ new Map();
    function refresh() {
      const wanted = [...items.keys()].sort((a, b) => ranks.get(b) - ranks.get(a)).map((id) => items.get(id));
      for (const child of [...box.children]) if (!wanted.includes(child)) child.remove();
      wanted.forEach((item, index) => {
        if (box.children[index] !== item) box.insertBefore(item, box.children[index] ?? null);
      });
      box.hidden = items.size === 0;
      place();
    }
    function hide(id) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      signs.delete(id);
      if (items.delete(id)) refresh();
    }
    return {
      // kind: 'info' | 'error'
      // options: { actions: [{ name, label, onClick }], timeout: ms bis zum Ausblenden, closable: boolean,
      //            rank: Höheres steht weiter oben (auf einer schmalen Karte passt nicht alles hin); sonst 0 }
      show(id, text, kind = "info", { actions = [], timeout = 0, closable = false, rank: rank2 = 0 } = {}) {
        clearTimeout(timers.get(id));
        timers.delete(id);
        ranks.set(id, rank2);
        const sign = JSON.stringify([text, kind, closable, actions.map((action) => [action.name, action.label])]);
        if (timeout <= 0 && signs.get(id) === sign && items.has(id)) {
          const shown = [...items.get(id).querySelectorAll("button")];
          actions.forEach((action, index) => {
            shown[index].onclick = action.onClick;
          });
          return;
        }
        if (timeout > 0) signs.delete(id);
        else signs.set(id, sign);
        const buttons = actions.map((action) => el("button", { type: "button", name: action.name, text: action.label, onclick: action.onClick }));
        if (closable) buttons.push(el("button", { type: "button", name: "dismiss", class: "wbs-icon-button", text: "×", "aria-label": "OK", onclick: () => hide(id) }));
        items.set(id, el("div", { class: `wbs-notice-item wbs-notice-${kind}${buttons.length ? " wbs-notice-actions" : ""}` }, [
          el("span", { text }),
          ...buttons.length ? [el("div", { class: "wbs-notice-buttons" }, buttons)] : []
        ]));
        if (timeout > 0) timers.set(id, setTimeout(() => hide(id), timeout));
        refresh();
      },
      hide
    };
  }

  // frontend/src/ui/pending.js
  function createPendingPanel(stage, handlers) {
    const title = el("h3", { class: "wbs-pending-title" });
    const list = el("ul", { class: "wbs-changes" });
    const empty = el("p", { class: "wbs-pending-empty", text: t("changes_empty") });
    const close = el("button", { type: "button", name: "close", class: "wbs-icon-button", title: t("changes_close"), "aria-label": t("changes_close"), text: "×", onclick: () => handlers.onClose() });
    const panel = el("aside", { class: "wbs-pending", hidden: true, "aria-label": t("changes_title") }, [
      el("div", { class: "wbs-pending-head" }, [title, close]),
      empty,
      list
    ]);
    for (const type of ["pointerdown", "wheel"]) panel.addEventListener(type, (event) => event.stopPropagation());
    stage.append(panel);
    const action = (name, label, onclick, hint) => el("button", { type: "button", name, text: label, title: hint, onclick });
    function entryEl(entry, busy) {
      const pick = entry.change.key ? () => handlers.onPick(entry.change.key) : void 0;
      const lines = entry.lines.map((line2) => pick ? el("button", { type: "button", class: "wbs-change-line", title: t("changes_pick_hint"), text: line2, onclick: pick }) : el("div", { class: "wbs-change-line wbs-change-plain", text: line2 }));
      const buttons = [];
      let heldBox = null;
      if (entry.held) {
        const conflict = entry.held.kind === "conflict";
        const isDelete = entry.change.kind === "delete";
        if (conflict) {
          buttons.push(
            action("mine", t(isDelete ? "resolve_delete" : "resolve_mine"), () => handlers.onMine(entry.change.key)),
            action(
              "theirs",
              t(isDelete ? "resolve_keep" : "resolve_theirs"),
              () => handlers.onTheirs(entry.change.key),
              entry.canTheirs.ok ? void 0 : t(entry.canTheirs.reason)
            )
          );
          buttons.at(-1).disabled = !entry.canTheirs.ok;
        }
        heldBox = el("div", { class: `wbs-held-box wbs-held-${entry.held.kind}` }, [
          el("strong", { text: entry.held.title }),
          ...entry.held.lines.map((line2) => el("div", { class: "wbs-held-line", text: line2 }))
        ]);
      }
      const discard = action("discard", t("discard"), () => handlers.onDiscard(entry.change), entry.canDiscard.ok ? t("discard_hint") : t(entry.canDiscard.reason));
      discard.disabled = !entry.canDiscard.ok;
      buttons.push(discard);
      for (const item of buttons) if (busy) item.disabled = true;
      return el("li", { class: `wbs-change wbs-change-${entry.change.kind}${entry.held ? " wbs-change-held" : ""}`, "data-key": entry.change.key ?? "" }, [
        ...lines,
        heldBox,
        el("div", { class: "wbs-change-buttons" }, buttons)
      ]);
    }
    let drawn = null;
    return {
      get open() {
        return !panel.hidden;
      },
      setOpen(value) {
        panel.hidden = !value;
      },
      // entries: [{ change, lines: [text], held: { kind, title, lines } | null, canDiscard: { ok, reason }, canTheirs: { ok, reason } }]
      // Was nicht gespeichert werden konnte, steht oben.
      render(entries, { busy = false } = {}) {
        const ordered = [...entries.filter((entry) => entry.held), ...entries.filter((entry) => !entry.held)];
        const signature = JSON.stringify([ordered, busy]);
        if (signature === drawn) return;
        drawn = signature;
        title.textContent = entries.length ? `${t("changes_title")} (${entries.length})` : t("changes_title");
        empty.hidden = entries.length > 0;
        list.replaceChildren(...ordered.map((entry) => entryEl(entry, busy)));
      }
    };
  }

  // frontend/src/ui/findbar.js
  function createFindBar(handlers) {
    const input = el("input", {
      type: "search",
      name: "find",
      class: "wbs-find-input",
      placeholder: t("find.placeholder"),
      "aria-label": t("find.label"),
      title: t("find.hint"),
      autocomplete: "off",
      spellcheck: "false"
    });
    const count = el("span", { class: "wbs-find-count", role: "status", hidden: true });
    const prev = el("button", { type: "button", name: "find-prev", text: "▲", title: t("find.prev"), "aria-label": t("find.prev"), disabled: true, onclick: () => handlers.onPrev() });
    const next = el("button", { type: "button", name: "find-next", text: "▼", title: t("find.next"), "aria-label": t("find.next"), disabled: true, onclick: () => handlers.onNext() });
    const element = el("span", { class: "wbs-group wbs-find", role: "search" }, [input, count, prev, next]);
    input.addEventListener("input", () => handlers.onInput(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (event.key === "ArrowUp" || event.key === "Enter" && event.shiftKey) handlers.onPrev();
        else handlers.onNext();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        input.value = "";
        handlers.onInput("");
        handlers.onLeave();
      }
    });
    return {
      element,
      get value() {
        return input.value;
      },
      focus() {
        input.focus();
        input.select();
      },
      clear() {
        input.value = "";
      },
      setCount(current, total) {
        const active = input.value.trim() !== "";
        count.hidden = !active;
        count.textContent = active ? `${current} / ${total}` : "";
        count.classList.toggle("wbs-find-none", active && total === 0);
        prev.disabled = !active || total === 0;
        next.disabled = !active || total === 0;
      }
    };
  }

  // frontend/src/ui/filtermenu.js
  var EDGE2 = 8;
  var SELECTS = ["status", "assignee", "tracker", "version", "priority", "query"];
  function createFilterMenu(handlers) {
    let filter = { ...EMPTY_FILTER };
    const button = el("button", {
      type: "button",
      name: "filter",
      text: t("filter.button"),
      title: t("filter.hint"),
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      onclick: () => panel.hidden ? open() : close()
    });
    const info = el("span", { class: "wbs-filter-info", role: "status", hidden: true });
    const selects = {};
    const rows = SELECTS.map((name) => {
      const select = el("select", { name: `filter-${name}`, onchange: () => change({ [name]: parse(name, select.value) }) });
      selects[name] = select;
      return el("label", { class: "wbs-filter-row" }, [el("span", { text: t(`filter.${name}`) }), select]);
    });
    const problems = el("input", { type: "checkbox", name: "filter-problems", onchange: () => change({ problems: problems.checked }) });
    const modes = ["highlight", "only"].map((mode) => {
      const radio = el("input", { type: "radio", name: "filter-mode", value: mode, onchange: () => radio.checked && change({ mode }) });
      return { mode, radio, label: el("label", { class: "wbs-filter-check" }, [radio, el("span", { text: t(`filter.mode_${mode}`) })]) };
    });
    const status = el("p", { class: "wbs-filter-status", role: "status", hidden: true });
    const reapply = el("button", { type: "button", name: "filter-reapply", text: t("filter.reapply"), title: t("filter.reapply_hint"), hidden: true, onclick: () => handlers.onReapply() });
    const reset = el("button", { type: "button", name: "filter-reset", text: t("filter.reset"), onclick: () => change({ ...EMPTY_FILTER }) });
    const panel = el("div", { class: "wbs-filter", role: "dialog", "aria-label": t("filter.title"), hidden: true }, [
      ...rows,
      el("label", { class: "wbs-filter-check" }, [problems, el("span", { text: t("filter.problems") })]),
      el("fieldset", { class: "wbs-filter-modes" }, [el("legend", { text: t("filter.mode") }), ...modes.map((item) => item.label)]),
      status,
      el("div", { class: "wbs-filter-buttons" }, [reapply, reset])
    ]);
    function parse(name, value) {
      if (value === "") return null;
      if (name === "status" || value === "me" || value === "none") return value;
      return Number(value);
    }
    function change(patch) {
      filter = { ...filter, ...patch };
      handlers.onChange(filter);
    }
    function outside2(event) {
      if (!panel.contains(event.target) && !button.contains(event.target)) close();
    }
    function onKey(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.focus();
    }
    function place() {
      panel.style.left = "";
      const frame = panel.closest(".wbs-app")?.getBoundingClientRect();
      if (!frame) return;
      const box = panel.getBoundingClientRect();
      const over = box.right - (Math.min(frame.right, document.documentElement.clientWidth) - EDGE2);
      const room = box.left - (frame.left + EDGE2);
      if (over > 0) panel.style.left = `${-Math.max(0, Math.min(over, room))}px`;
    }
    function open() {
      panel.hidden = false;
      place();
      button.setAttribute("aria-expanded", "true");
      document.addEventListener("pointerdown", outside2, true);
      window.addEventListener("resize", place);
      panel.addEventListener("keydown", onKey);
      selects.status.focus();
    }
    function close() {
      panel.hidden = true;
      button.setAttribute("aria-expanded", "false");
      document.removeEventListener("pointerdown", outside2, true);
      window.removeEventListener("resize", place);
      panel.removeEventListener("keydown", onKey);
    }
    function fill(select, options, value) {
      const wanted = value == null ? "" : String(value);
      const signature = JSON.stringify(options);
      if (select.dataset.options !== signature) {
        select.dataset.options = signature;
        select.replaceChildren(...options.map((option) => el("option", { value: String(option.value), text: option.label })));
      }
      select.value = wanted;
    }
    return {
      button,
      panel,
      info,
      get isOpen() {
        return !panel.hidden;
      },
      open,
      close,
      setState({ filter: next, options, shown, total, queryState = "idle", stale = false }) {
        filter = { ...next };
        const any = { value: "", label: t("filter.any") };
        fill(selects.status, [any, { value: "open", label: t("filter.open") }, { value: "closed", label: t("filter.closed") }], filter.status);
        fill(selects.assignee, [any, { value: "me", label: t("filter.me") }, { value: "none", label: t("filter.nobody") }, ...options.assignee], filter.assignee);
        fill(selects.tracker, [any, ...options.tracker], filter.tracker);
        fill(selects.version, [any, { value: "none", label: t("filter.no_version") }, ...options.version], filter.version);
        fill(selects.priority, [any, ...options.priority], filter.priority);
        fill(selects.query, [{ value: "", label: t("filter.no_query") }, ...options.query], filter.query);
        selects.query.closest("label").hidden = options.query.length === 0;
        problems.checked = filter.problems === true;
        for (const item of modes) item.radio.checked = item.mode === filter.mode;
        const count = activeCount(filter);
        setText(button, count ? t("filter.button_count", { count }) : t("filter.button"));
        button.classList.toggle("wbs-filter-active", count > 0);
        info.hidden = count === 0;
        info.textContent = count ? t("filter.info", { shown, total }) : "";
        const lines = [];
        if (queryState === "loading") lines.push(t("filter.query_loading"));
        if (queryState === "failed") lines.push(t("filter.query_failed"));
        if (queryState === "gone") lines.push(t("filter.query_gone"));
        if (stale) lines.push(t("filter.stale"));
        status.hidden = lines.length === 0;
        status.textContent = lines.join(" ");
        status.classList.toggle("wbs-filter-error", queryState === "failed" || queryState === "gone");
        reapply.hidden = !(count > 0 && filter.mode === "only");
        reset.disabled = count === 0 && filter.mode === "highlight";
      }
    };
  }

  // frontend/src/ui/toolbar.js
  function createToolbar(container, handlers) {
    const zoomValue = el("span", { class: "wbs-zoom-value", text: "100 %", title: t("zoom") });
    const showClosed = el("input", { type: "checkbox", name: "show-closed", onchange: () => handlers.onShowClosed(showClosed.checked) });
    const button = (name, label, title, onclick) => el("button", { type: "button", name, title, text: label, onclick });
    const colorBy = el(
      "select",
      { name: "color-by", title: t("color_by_hint"), onchange: () => handlers.onColorBy(colorBy.value) },
      COLOR_MODES.map((mode) => el("option", { value: mode, text: t(`fields.${mode}`) }))
    );
    const density = el(
      "select",
      { name: "density", title: t("density_hint"), onchange: () => handlers.onDensity(density.value) },
      DENSITIES.map((value) => el("option", { value, text: t(`density_${value}`) }))
    );
    const groupBy = el("select", { name: "group-by", title: t("group_by_hint"), onchange: () => handlers.onGroupBy(groupBy.value || null) }, [
      el("option", { value: "", text: t("group_by_none") }),
      ...GROUP_MODES.map((mode) => el("option", { value: mode, text: t(`group_by_${mode}`) }))
    ]);
    const find = createFindBar(handlers.find);
    const filter = createFilterMenu(handlers.filter);
    const edit3 = {
      undo: button("undo", "↶", t("undo_hint"), () => handlers.onUndo()),
      redo: button("redo", "↷", t("redo_hint"), () => handlers.onRedo()),
      child: button("add-child", t("add_child"), t("add_child_hint"), () => handlers.onChild()),
      sibling: button("add-sibling", t("add_sibling"), t("add_sibling_hint"), () => handlers.onSibling()),
      rename: button("rename", t("rename"), t("rename_hint"), () => handlers.onRename()),
      remove: button("remove", t("remove"), t("remove_hint"), () => handlers.onRemove())
    };
    const hints = Object.fromEntries(Object.entries(edit3).map(([name, element]) => [name, element.title]));
    edit3.undo.setAttribute("aria-label", t("undo"));
    edit3.redo.setAttribute("aria-label", t("redo"));
    const editGroup = el("span", { class: "wbs-group wbs-edit", hidden: true }, [
      el("span", { class: "wbs-group" }, [edit3.undo, edit3.redo]),
      el("span", { class: "wbs-group" }, [edit3.child, edit3.sibling, edit3.rename, edit3.remove])
    ]);
    const changes = button("changes", t("changes"), t("changes_hint"), () => handlers.onChanges());
    changes.setAttribute("aria-pressed", "false");
    edit3.save = button("save", t("save"), t("save_hint"), () => handlers.onSave());
    edit3.save.classList.add("wbs-primary");
    hints.save = edit3.save.title;
    const saveGroup = el("span", { class: "wbs-group wbs-save", hidden: true }, [changes, edit3.save]);
    const selectionCount = el("span", { class: "wbs-group wbs-selection-count", role: "status", hidden: true });
    const details = button("details", t("details"), t("details_hint"), () => handlers.onDetails());
    details.setAttribute("aria-pressed", "false");
    details.setAttribute("aria-keyshortcuts", "i");
    const minimap = button("minimap", t("minimap.button"), t("minimap.hint"), () => handlers.onMinimap());
    minimap.setAttribute("aria-pressed", "false");
    minimap.setAttribute("aria-keyshortcuts", "m");
    const help = button("help", "?", t("help_hint"), () => handlers.onHelp());
    help.setAttribute("aria-label", t("help.title"));
    help.setAttribute("aria-keyshortcuts", "?");
    const output = {
      export: button("export", t("export.button"), t("export.hint"), () => handlers.onExport()),
      present: button("present", t("present.button"), t("present.hint"), () => handlers.onPresent())
    };
    for (const element of Object.values(output)) element.disabled = true;
    const arrange = {
      resetPosition: button("reset-position", t("reset_position"), t("reset_position_hint"), () => handlers.onResetPosition()),
      resetLayout: button("reset-layout", t("reset_layout"), t("reset_layout_hint"), () => handlers.onResetLayout())
    };
    const arrangeHints = Object.fromEntries(Object.entries(arrange).map(([name, element]) => [name, element.title]));
    const arrangeGroup = el("span", { class: "wbs-group wbs-arrange" }, Object.values(arrange));
    for (const element of Object.values(arrange)) element.disabled = true;
    const bar = el("div", { class: "wbs-toolbar", role: "toolbar", "aria-label": t("toolbar") }, [
      el("span", { class: "wbs-group" }, [
        button("fit", t("fit"), t("fit_hint"), () => handlers.onFit()),
        button("zoom-out", "−", t("zoom_out"), () => handlers.onZoom(1 / 1.25)),
        zoomValue,
        button("zoom-in", "+", t("zoom_in"), () => handlers.onZoom(1.25))
      ]),
      el("label", { class: "wbs-group wbs-check" }, [showClosed, el("span", { text: t("show_closed") })]),
      el("label", { class: "wbs-group wbs-view" }, [el("span", { text: t("group_by") }), groupBy]),
      el("label", { class: "wbs-group wbs-color" }, [el("span", { text: t("color_by") }), colorBy]),
      el("label", { class: "wbs-group wbs-density" }, [el("span", { text: t("density") }), density]),
      find.element,
      el("span", { class: "wbs-group wbs-filter-group" }, [filter.button, filter.info, filter.panel]),
      editGroup,
      arrangeGroup,
      selectionCount,
      el("span", { class: "wbs-group wbs-output" }, Object.values(output)),
      el("span", { class: "wbs-group wbs-help-group" }, [minimap, details, help]),
      saveGroup
    ]);
    container.append(bar);
    return {
      find,
      filter,
      setZoom(zoom) {
        setText(zoomValue, `${Math.round(zoom * 100)} %`);
      },
      setShowClosed(value) {
        showClosed.checked = value;
      },
      // false: Erledigte Tickets sind nicht geladen (Ladegrenze) – der Schalter ruht und sagt, warum.
      setClosedAvailable(available) {
        showClosed.disabled = !available;
        showClosed.closest("label").title = available ? "" : t("show_closed_unavailable");
      },
      setColorBy(mode) {
        colorBy.value = mode;
      },
      setDensity(value) {
        density.value = value;
      },
      setGroupBy(mode) {
        groupBy.value = mode ?? "";
      },
      // state: { resetPosition, resetLayout: { ok, reason } }
      setArrangeState(state) {
        for (const [name, element] of Object.entries(arrange)) {
          const { ok, reason } = state[name];
          element.disabled = !ok;
          element.title = ok ? arrangeHints[name] : t(reason);
        }
      },
      // state: { visible, restore: boolean, count: Zahl der Änderungen, changesOpen: boolean,
      //          undo, redo, child, sibling, rename, remove, save: { ok, reason } }
      // Gesperrte Schaltflächen nennen im Tooltip den Grund.
      setDetails(open) {
        details.setAttribute("aria-pressed", String(Boolean(open)));
      },
      setMinimap(open) {
        minimap.setAttribute("aria-pressed", String(Boolean(open)));
      },
      // Export und Präsentation: bedienbar, sobald die Karte steht.
      setOutput(ready) {
        for (const element of Object.values(output)) element.disabled = !ready;
      },
      focusOutput(name) {
        output[name]?.focus();
      },
      setSelected(count) {
        selectionCount.hidden = !(count > 1);
        setText(selectionCount, count > 1 ? t("selected_count", { count }) : "");
      },
      setEditState(state) {
        editGroup.hidden = !state.visible;
        saveGroup.hidden = !state.visible;
        if (!state.visible) return;
        setText(edit3.remove, state.restore ? t("restore") : t("remove"));
        hints.remove = state.restore ? t("restore_hint") : t("remove_hint");
        setText(edit3.save, state.count ? t("save_count", { count: state.count }) : t("save"));
        changes.setAttribute("aria-pressed", String(state.changesOpen));
        for (const [name, element] of Object.entries(edit3)) {
          const { ok, reason } = state[name];
          element.disabled = !ok;
          element.title = ok ? hints[name] : t(reason);
        }
      }
    };
  }

  // frontend/src/main.js
  function readTranslations() {
    try {
      return JSON.parse(document.getElementById("atto-wbs-i18n")?.textContent || "{}");
    } catch {
      return {};
    }
  }
  async function start(container) {
    initI18n(readTranslations());
    const viewId = `${container.dataset.userId}:${container.dataset.projectKey}`;
    const view = loadViewState(safeStorage(), viewId);
    let showClosed = view.showClosed;
    let colorBy = view.colorBy;
    let legendOpen = view.legendOpen;
    let density = view.density;
    let minimapOpen = view.minimapOpen;
    const locale = document.documentElement.lang || void 0;
    let mapView = null;
    let filter = { ...EMPTY_FILTER };
    let keep = null;
    const queryHits = createQueryHits({
      load: (query) => getQuery(container.dataset.queryUrl, query),
      onChange: (change) => queryChanged(change)
    });
    let findText = "";
    let hits = [];
    let currentHit = null;
    let focusKey = null;
    let focusSides = /* @__PURE__ */ new Map();
    let outsideView = null;
    let viewportReady = false;
    let groupBy = view.groupBy;
    let groupCollapsed = /* @__PURE__ */ new Set();
    let pickedGroup = null;
    let renders = 0;
    let detailsChosen = view.detailsOpen;
    const detailsOpenFirst = detailsChosen ?? container.clientWidth >= 900;
    let highlight = null;
    let lastScale = null;
    let lastLegend = null;
    let exportOptions = view.export;
    let presentDepth = view.presentDepth;
    let presenting = null;
    let cutKeys = /* @__PURE__ */ new Set();
    let controller = null;
    let lastBounds = null;
    let lastCards = /* @__PURE__ */ new Map();
    let lastLayout = null;
    let menu = null;
    let menuByKeyAt = -Infinity;
    let editor = null;
    const live = createLive({
      controller: [() => controller],
      mapView: [() => mapView, (value) => {
        mapView = value;
      }],
      lastLayout: [() => lastLayout, (value) => {
        lastLayout = value;
      }],
      lastBounds: [() => lastBounds, (value) => {
        lastBounds = value;
      }],
      lastCards: [() => lastCards, (value) => {
        lastCards = value;
      }],
      lastScale: [() => lastScale, (value) => {
        lastScale = value;
      }],
      lastLegend: [() => lastLegend, (value) => {
        lastLegend = value;
      }],
      renders: [() => renders, (value) => {
        renders = value;
      }],
      showClosed: [() => showClosed, (value) => {
        showClosed = value;
      }],
      colorBy: [() => colorBy, (value) => {
        colorBy = value;
      }],
      density: [() => density, (value) => {
        density = value;
      }],
      legendOpen: [() => legendOpen, (value) => {
        legendOpen = value;
      }],
      minimapOpen: [() => minimapOpen, (value) => {
        minimapOpen = value;
      }],
      groupBy: [() => groupBy, (value) => {
        groupBy = value;
      }],
      groupCollapsed: [() => groupCollapsed, (value) => {
        groupCollapsed = value;
      }],
      pickedGroup: [() => pickedGroup, (value) => {
        pickedGroup = value;
      }],
      filter: [() => filter, (value) => {
        filter = value;
      }],
      keep: [() => keep, (value) => {
        keep = value;
      }],
      findText: [() => findText, (value) => {
        findText = value;
      }],
      hits: [() => hits, (value) => {
        hits = value;
      }],
      currentHit: [() => currentHit, (value) => {
        currentHit = value;
      }],
      highlight: [() => highlight, (value) => {
        highlight = value;
      }],
      focusKey: [() => focusKey, (value) => {
        focusKey = value;
      }],
      focusSides: [() => focusSides, (value) => {
        focusSides = value;
      }],
      outsideView: [() => outsideView, (value) => {
        outsideView = value;
      }],
      viewportReady: [() => viewportReady],
      cutKeys: [() => cutKeys, (value) => {
        cutKeys = value;
      }],
      menu: [() => menu, (value) => {
        menu = value;
      }],
      menuByKeyAt: [() => menuByKeyAt, (value) => {
        menuByKeyAt = value;
      }],
      editor: [() => editor, (value) => {
        editor = value;
      }],
      presenting: [() => presenting, (value) => {
        presenting = value;
      }],
      detailsChosen: [() => detailsChosen, (value) => {
        detailsChosen = value;
      }],
      exportOptions: [() => exportOptions, (value) => {
        exportOptions = value;
      }],
      presentDepth: [() => presentDepth, (value) => {
        presentDepth = value;
      }]
    });
    const svg = svgEl("svg", { class: "wbs-svg", role: "tree", "aria-multiselectable": "true", tabindex: 0, "aria-label": t("map_label") });
    const stage = el("div", { class: "wbs-stage" }, [svg]);
    const toolbar = createToolbar(container, {
      onFit: () => fitMap(),
      onZoom: (factor) => viewport.zoomCentered(factor, { left: legend.inset }),
      onShowClosed: (value) => setShowClosed(value),
      onHelp: () => showHelp(),
      onExport: () => exportMap(),
      onPresent: () => startPresent(),
      onDetails: () => toggleDetails(),
      onMinimap: () => toggleMinimap(),
      onColorBy: (mode) => setColorBy(mode),
      onDensity: (value) => setDensity(value),
      onGroupBy: (mode) => setGroupBy(mode),
      find: {
        onInput: (text) => setFindText(text),
        onNext: () => gotoHit(1),
        onPrev: () => gotoHit(-1),
        onLeave: () => focusMap()
      },
      filter: {
        onChange: (next) => setFilter(next),
        onReapply: () => reapplyFilter()
      },
      onUndo: () => controller?.undo(),
      onRedo: () => controller?.redo(),
      onChild: () => createByButton(false),
      onSibling: () => createByButton(true),
      onRename: () => startRename(),
      onRemove: () => removeOrRestore(),
      onSave: () => save(),
      onResetPosition: () => resetPosition2(),
      onResetLayout: () => resetWholeLayout(),
      onChanges: () => togglePending()
    });
    const sidebar = createSidebar({
      onSet: (keys, field, value) => setFromPanel(keys, field, value),
      onComment: (key, text) => sendComment(key, text),
      onCommentLost: (key, reason) => commentLost(key, reason),
      onRetry: () => retryDetails(),
      urlFor: (model) => model.kind === "project" ? `${container.dataset.projectsUrl}/${encodeURIComponent(model.identifier)}` : `${container.dataset.issuesUrl}/${model.id}`
    }, { locale });
    sidebar.setOpen(detailsOpenFirst);
    toolbar.setDetails(detailsOpenFirst);
    sidebar.render({ kind: "none" });
    const pathbar = createPathBar(container, {
      onPick: (key) => {
        setFocus(key);
        focusMap();
      }
    });
    container.append(el("div", { class: "wbs-body" }, [stage, sidebar.element]));
    const notice = createNotice(stage);
    const veil = el("div", { class: "wbs-busy-veil", role: "status", hidden: true });
    stage.append(veil);
    const pending2 = createPendingPanel(stage, {
      onDiscard: (change) => discardChange2(change),
      onMine: (key) => keepMine(key),
      onTheirs: (key) => takeTheirs(key),
      onPick: (key) => showChange(key),
      onClose: () => closePending()
    });
    const scene = createScene(svg);
    const viewport = createViewport(svg, scene.layer, stage);
    const focusMap = () => svg.focus({ preventScroll: true });
    const tip = createTip(stage);
    const legend = createLegend(stage, tip, {
      onPick: (key) => toggleHighlight(key),
      onOpen: (open) => setLegendOpen(open),
      nodeAt: (x, y) => scene.nodeAt(x, y),
      describe: (entryKey, nodeKey) => describeValue(entryKey, nodeKey, { soon: true }),
      onMark: (nodeKey, ok) => markValueTarget(nodeKey, ok),
      onDrop: (entryKey, nodeKey) => applyValue(entryKey, nodeKey)
    });
    legend.element.hidden = true;
    const minimap = createMinimap(stage, {
      onJump: (x, y) => centerOn(x, y)
    });
    minimap.setOpen(minimapOpen);
    toolbar.setMinimap(minimapOpen);
    const { stageSize, fitHeight, covered, revealNode, fitMap, centerOn } = bindStage({
      state: live(["viewportReady", "presenting", "mapView", "lastBounds", "lastLayout"]),
      container,
      stage,
      svg,
      scene,
      viewport,
      legend,
      minimap,
      fitStep: () => fitStep(),
      focusMap
    });
    const { persist, persistSoon } = createPersist({
      state: live([
        "controller",
        "showClosed",
        "colorBy",
        "legendOpen",
        "detailsChosen",
        "density",
        "minimapOpen",
        "groupBy",
        "filter",
        "exportOptions",
        "presentDepth",
        "viewportReady",
        "focusKey",
        "presenting",
        "outsideView"
      ]),
      view,
      viewId,
      viewport,
      safeStorage
    });
    viewport.onChange(({ zoom }) => {
      toolbar.setZoom(zoom);
      minimap.setView(viewport.get(), stageSize());
      if (editor) placeEditor();
      persistSoon();
    });
    toolbar.setShowClosed(showClosed);
    toolbar.setColorBy(colorBy);
    toolbar.setDensity(density);
    toolbar.setGroupBy(groupBy);
    toolbar.filter.setState({
      filter,
      options: { assignee: [], version: [], tracker: [], priority: [], query: [] },
      shown: 0,
      total: 0
    });
    const redraw = () => {
      render();
      refreshToolbar();
      refreshSidebar();
    };
    const {
      collapsedNow,
      pick,
      showNode,
      toggleNode,
      rollupFor,
      groupAt,
      manySelected,
      dragKeys,
      dragTop,
      drawnChildren,
      lassoHits,
      addToSelection
    } = createSelection({
      state: live(["controller", "mapView", "lastLayout", "groupBy", "groupCollapsed", "renders"], ["pickedGroup"]),
      redraw,
      focusMap
    });
    const { setFocus, withinBranch, focusPath, settleFocus, focusRenamed } = createFocus({
      state: live(["controller", "menu", "editor"], ["focusKey", "focusSides"]),
      notice,
      redraw,
      stopPresent: () => stopPresent()
    });
    const { reasonOf: reasonOf2, refreshToolbar, removeSelection, removeOrRestore, showBusy } = createToolState({
      state: live(["controller", "mapView", "focusKey"]),
      container,
      toolbar,
      pending: pending2,
      veil,
      manySelected,
      focusMap
    });
    const { computeLayout, shownFrames } = createLayout({
      state: live(["controller", "mapView", "groupBy", "focusKey", "focusSides"]),
      collapsedNow
    });
    const refreshDrag = () => {
      dragdrop.refresh();
      legend.refresh();
    };
    const { describeValue, describeSet, applyValue, applySet, markValueTarget, forgetValueFailure } = createValues({
      state: live(["controller", "lastScale"]),
      scene,
      pick,
      focusMap,
      refreshDrag,
      dragKeys
    });
    const {
      canDrag: canDrag2,
      dragCount,
      dragSlot,
      freeOver,
      describeDrop,
      dropNode,
      confirmSwitch,
      confirmSwitchMany,
      arranged,
      resetPosition: resetPosition2,
      resetWholeLayout
    } = createDrop({
      state: live(["controller", "mapView", "lastLayout", "lastCards", "groupBy", "focusKey"], ["focusSides"]),
      container,
      notice,
      focusMap,
      dragKeys,
      dragTop,
      drawnChildren,
      groupAt,
      computeLayout,
      describeValue,
      describeSet,
      applyValue,
      applySet
    });
    const { cutNow, dropCut, cutVerdict, startCut, pasteVerdict, pasteInto, cutRenamed } = createCutPaste({
      state: live(["controller", "groupBy"], ["cutKeys"]),
      notice,
      reasonOf: reasonOf2,
      redraw,
      focusMap,
      revealNode,
      confirmSwitch,
      confirmSwitchMany
    });
    const {
      startCreate,
      createByKey,
      createByButton,
      startRename,
      createFrame,
      startFrameRename,
      placeEditor
    } = createEditing({
      state: live(["controller", "mapView", "lastCards", "focusKey", "groupBy", "pickedGroup"], ["editor"]),
      stage,
      scene,
      viewport,
      notice,
      focusMap,
      covered,
      arranged,
      manySelected
    });
    const { showMenu, showFrameMenu } = createMenus({
      state: live(["controller", "mapView", "editor", "groupBy", "groupCollapsed", "focusKey"], ["menu"]),
      container,
      focusMap,
      reasonOf: reasonOf2,
      pick,
      toggleNode,
      setFocus,
      fitMap,
      arranged,
      resetWholeLayout,
      startCreate,
      startRename,
      createFrame,
      startFrameRename,
      cutVerdict,
      startCut,
      pasteVerdict,
      pasteInto
    });
    const { hoverTip } = bindPointer({
      state: live(["controller", "mapView", "groupBy", "menu", "editor", "presenting", "menuByKeyAt"]),
      container,
      stage,
      svg,
      scene,
      locale,
      focusMap,
      manySelected,
      pick,
      toggleNode,
      rollupFor,
      setFocus,
      startRename,
      startFrameRename,
      showMenu,
      showFrameMenu
    });
    const {
      setFindText,
      gotoHit,
      setFilter,
      reapplyFilter,
      setShowClosed,
      queryChanged,
      matchContext: matchContext2,
      refreshFilter,
      updateHints,
      refreshLimit
    } = createFindFilter({
      state: live(["controller", "mapView", "hits", "focusKey", "groupBy"], ["filter", "keep", "showClosed", "findText", "currentHit"]),
      toolbar,
      notice,
      queryHits,
      locale,
      render: () => render(),
      persist,
      showNode,
      revealNode
    });
    const measure = createMeasurer(getComputedStyle(container).fontFamily);
    const { render } = createRender({
      state: live(
        ["controller", "colorBy", "density", "legendOpen", "groupBy", "filter", "findText", "focusKey", "cutKeys", "presenting", "viewportReady"],
        [
          "mapView",
          "lastLayout",
          "lastBounds",
          "lastCards",
          "lastScale",
          "lastLegend",
          "renders",
          "keep",
          "hits",
          "currentHit",
          "highlight",
          "pickedGroup",
          "outsideView"
        ]
      ),
      view,
      svg,
      scene,
      viewport,
      toolbar,
      legend,
      minimap,
      pathbar,
      queryHits,
      measure,
      locale,
      stageSize,
      fitMap,
      collapsedNow,
      rollupFor,
      pick,
      settleFocus,
      focusPath,
      cutNow,
      dropCut,
      abandonPresent: () => abandonPresent(),
      computeLayout,
      shownFrames,
      matchContext: matchContext2,
      refreshFilter,
      updateHints
    });
    const { setColorBy, setDensity, setGroupBy, toggleHighlight, setLegendOpen, toggleMinimap } = createViewOptions({
      state: live(
        ["controller", "menu", "editor"],
        ["colorBy", "density", "groupBy", "groupCollapsed", "pickedGroup", "highlight", "legendOpen", "minimapOpen"]
      ),
      toolbar,
      minimap,
      render,
      redraw,
      persist,
      dropCut
    });
    const {
      toggleDetails,
      refreshSidebar,
      setFromPanel,
      sendComment,
      commentLost,
      retryDetails,
      forgetDetailFailure
    } = createDetails2({
      state: live(["controller", "lastLayout"], ["detailsChosen"]),
      open: detailsOpenFirst,
      sidebar,
      toolbar,
      scene,
      viewport,
      notice,
      locale,
      covered,
      persist,
      pick,
      revealNode,
      focusMap
    });
    const { showHelp } = bindKeyboard({
      state: live(
        ["controller", "mapView", "lastLayout", "focusKey", "cutKeys", "findText", "highlight", "menu", "editor"],
        ["pickedGroup", "menuByKeyAt"]
      ),
      container,
      stage,
      svg,
      scene,
      viewport,
      toolbar,
      legend,
      focusMap,
      covered,
      revealNode,
      fitMap,
      pick,
      toggleNode,
      manySelected,
      drawnChildren,
      setFocus,
      createByKey,
      startRename,
      removeSelection,
      startCut,
      cutNow,
      pasteInto,
      dropCut,
      showMenu,
      toggleDetails,
      toggleMinimap,
      setFindText,
      toggleHighlight,
      redraw,
      save: () => save()
    });
    const { exportMap } = createExport({
      state: live(["controller", "focusKey", "lastBounds", "lastLayout", "lastLegend", "menu", "editor"], ["exportOptions"]),
      container,
      stage,
      scene,
      viewport,
      toolbar,
      notice,
      measure,
      locale,
      hoverTip,
      stageSize,
      persist
    });
    const { startPresent, stopPresent, abandonPresent, fitStep } = createPresent({
      state: live(["controller", "mapView", "lastLayout", "lastBounds", "menu", "editor"], ["presenting", "presentDepth"]),
      container,
      stage,
      svg,
      viewport,
      toolbar,
      notice,
      locale,
      hoverTip,
      focusMap,
      fitHeight,
      persist,
      render,
      rollupFor,
      drawnChildren
    });
    const {
      save,
      refreshPending,
      togglePending,
      closePending,
      discardChange: discardChange2,
      keepMine,
      takeTheirs,
      showChange,
      showLost,
      showWaiting,
      openPending,
      revealShown
    } = createSaving({
      state: live(["controller", "editor", "lastLayout", "focusKey"]),
      sidebar,
      pending: pending2,
      scene,
      viewport,
      notice,
      locale,
      focusMap,
      covered,
      revealNode,
      showNode,
      withinBranch,
      setFocus,
      refreshToolbar,
      refreshSidebar,
      forgetDetailFailure,
      forgetValueFailure
    });
    const { keepDraft, sending, offerDraft, reloadPage } = createDrafts({
      state: live(["controller", "editor"]),
      sidebar,
      notice,
      locale,
      viewId,
      safeStorage,
      focusMap,
      openPending,
      revealShown
    });
    const { checkVersion } = createVersionCheck({ state: live(["controller"]), notice, bundle: BUNDLE_VERSION, reloadPage });
    const dragdrop = createDragDrop({
      svg,
      stage,
      scene,
      viewport,
      tip,
      panelAt: (x, y) => legend.at(x, y),
      markValue: (value, ok) => legend.markDrop(value, ok),
      canDrag: canDrag2,
      sourcesOf: dragKeys,
      countFor: dragCount,
      slotAt: dragSlot,
      describe: describeDrop,
      onDrop: dropNode,
      freeOver
    });
    createLasso({
      svg,
      stage,
      viewport,
      hitTest: lassoHits,
      onPreview: (keys) => scene.markLasso(keys),
      onSelect: addToSelection
    });
    function onChange(reason) {
      if (reason === "busy") {
        showBusy();
        showWaiting();
        refreshToolbar();
        refreshPending();
        return;
      }
      showBusy();
      render();
      refreshToolbar();
      refreshPending();
      refreshSidebar();
      refreshLimit();
      checkVersion();
      if (reason !== "select") persist();
      if (reason === "edit") keepDraft();
      if (reason === "details") refreshDrag();
    }
    notice.show("loading", t("loading"));
    let payload;
    try {
      payload = await getJson(container.dataset.dataUrl);
    } catch (error) {
      notice.hide("loading");
      const kind = error instanceof ApiError ? error.kind : "server";
      notice.show("error", t(`error_${kind}`), "error");
      return;
    }
    const asking = within(ASK_LIMIT_MS);
    const { applyUrl, settleUrl } = container.dataset;
    try {
      const loaded2 = createController({
        payload,
        collapsed: view.collapsed,
        showClosed,
        onChange: (reason) => controller && onChange(reason),
        // Ein neuer Stand hat Umzügen das Ziel genommen: sagen, statt sie still fallen zu lassen.
        onLost: (lost) => showLost(lost, controller ?? loaded2),
        // Neue Tickets tragen nach dem Speichern ihre Nummer: Der Fokus auf einem solchen Ast zieht mit.
        onRename: (renamed) => {
          focusRenamed(renamed);
          cutRenamed(renamed);
        },
        onSend: () => sending(),
        io: {
          apply: (body, token) => postJson(applyUrl, body, void 0, token),
          ...settleUrl ? { settle: (body, token) => settleSave(settleUrl, body, token, asking) } : {},
          load: (options) => getData(container.dataset.dataUrl, options, asking),
          // { settle: true } beim Nachsehen
          token: () => fetchToken(container.dataset.tokenUrl, asking),
          details: (request) => getDetails(container.dataset.detailsUrl, request, asking),
          comment: (body, token) => postComment(container.dataset.commentUrl, body, token)
        }
      });
      if (view.fresh) for (const key of firstVisitCollapsed(loaded2.tree.rootKey, loaded2.childrenOf)) loaded2.collapsed.add(key);
      await document.fonts?.ready;
      controller = loaded2;
      controller.setGrouped(groupBy != null);
      filter = normalizeFilter(view.filter, payload);
      if (showClosed !== controller.showClosed) controller.setShowClosed(showClosed);
      render();
      refreshToolbar();
      refreshSidebar();
      toolbar.setOutput(true);
      notice.hide("loading");
      refreshLimit();
      if (view.zoom == null || focusKey != null || groupBy != null) fitMap();
      else viewport.set(view);
      viewportReady = true;
      if (controller.canEdit || controller.canSaveLayout) offerDraft();
      checkVersion();
    } catch (error) {
      controller = null;
      console.warn("attoWBS:", error);
      notice.hide("loading");
      notice.hide("empty");
      notice.show("error", t("error_server"), "error");
    }
  }
  function safeStorage() {
    try {
      return window.localStorage;
    } catch {
      return void 0;
    }
  }
  function boot() {
    const container = document.getElementById("atto-wbs");
    if (container) start(container);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
