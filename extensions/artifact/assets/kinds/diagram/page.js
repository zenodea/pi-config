"use strict";

(() => {
  const K = typeof module === "object" ? require("../shared/common.js") : ArtifactPage;
  const width = 172, height = 76;

  function validate(source) {
    const value = K.object(K.json(source), "content");
    K.string(value.title, "title");
    K.choice(value.direction, "direction", ["right", "down"]);
    function record(list, path) {
      const ids = new Set();
      K.each(list, path, (element, key) => {
        K.object(element, key);
        K.string(element.id, `${key}.id`);
        K.string(element.label, `${key}.label`);
        if (ids.has(element.id)) K.bad(`${key}.id`, `duplicate id ${element.id}`);
        ids.add(element.id);
      });
      return ids;
    }
    const groups = record(value.groups, "groups");
    const nodes = record(value.nodes, "nodes");
    const ref = (id, path, ids, type) => {
      K.string(id, path);
      if (!ids.has(id)) K.bad(path, `unknown ${type} ${id}`);
    };
    K.each(value.nodes, "nodes", (node, path) => {
      K.optional(K.string, node, "kind", path);
      K.optional((id, key) => ref(id, key, groups, "group"), node, "group", path);
    });
    K.each(value.edges, "edges", (edge, path) => {
      K.object(edge, path);
      ref(edge.from, `${path}.from`, nodes, "node");
      ref(edge.to, `${path}.to`, nodes, "node");
      K.optional(K.string, edge, "label", path);
    });
    return value;
  }

  function layout(model) {
    const nodes = model.nodes.map(node => ({...node, rank: 0, slot: 0, pending: 0, done: false, incoming: [], outgoing: []}));
    const byId = new Map(nodes.map(node => [node.id, node]));
    for (const {from, to} of model.edges) {
      if (from === to) continue;
      const a = byId.get(from), b = byId.get(to);
      a.outgoing.push(b);
      b.incoming.push(a);
      b.pending++;
    }
    // Longest path in topological order. If a cycle has no ready node, break it
    // deterministically: incoming edges from still-unranked nodes become feedback.
    const ready = nodes.filter(node => !node.pending);
    let head = 0, next = 0;
    for (let i = 0; i < nodes.length; i++) {
      let node;
      if (head < ready.length) node = ready[head++];
      else {
        while (nodes[next].done) next++;
        node = nodes[next];
      }
      node.done = true;
      for (const target of node.outgoing) {
        if (target.done) continue;
        target.rank = Math.max(target.rank, node.rank + 1);
        if (--target.pending === 0) ready.push(target);
      }
    }
    const ranks = [];
    for (const node of nodes) (ranks[node.rank] ??= []).push(node);
    for (const rank of ranks) rank.forEach((node, i) => { node.slot = i; });
    function sweep(forward) {
      for (let i = forward ? 1 : ranks.length - 2; i >= 0 && i < ranks.length; i += forward ? 1 : -1) {
        const rank = ranks[i];
        const scores = new Map();
        for (const node of rank) {
          const peers = (forward ? node.incoming : node.outgoing).filter(p => forward ? p.rank < i : p.rank > i);
          const average = peers.length ? peers.reduce((sum, p) => sum + (p.slot + .5) / ranks[p.rank].length, 0) / peers.length :
            (node.slot + .5) / rank.length;
          scores.set(node, average);
        }
        rank.sort((a, b) => scores.get(a) - scores.get(b) || a.slot - b.slot);
        rank.forEach((node, j) => { node.slot = j; });
      }
    }
    for (let i = 0; i < 3; i++) { sweep(true); sweep(false); }
    const down = model.direction === "down";
    const rankStep = down ? 155 : 278;
    const rowStep = down ? 230 : 117;
    const maxSlots = ranks.reduce((max, rank) => Math.max(max, rank.length), 0);
    const placed = nodes.map(node => {
      const {id, label, group, kind, rank, slot} = node;
      const primary = rank * rankStep;
      const rest = (slot + (maxSlots - ranks[rank].length) / 2) * rowStep;
      return {id, label, group, kind, rank, slot, x: down ? rest : primary, y: down ? primary : rest, width, height};
    });
    const groups = new Map(model.groups.map(({id, label}) => [id, {id, label}]));
    for (const node of placed) {
      if (node.group === undefined) continue;
      const group = groups.get(node.group);
      group.x = Math.min(group.x ?? Infinity, node.x - 17);
      group.y = Math.min(group.y ?? Infinity, node.y - 29);
      group.right = Math.max(group.right ?? -Infinity, node.x + width + 17);
      group.bottom = Math.max(group.bottom ?? -Infinity, node.y + height + 13);
    }
    const w = down ? (maxSlots - 1) * rowStep + width : (ranks.length - 1) * rankStep + width;
    const h = down ? (ranks.length - 1) * rankStep + height : (maxSlots - 1) * rowStep + height;
    return {nodes: placed, groups: [...groups.values()].filter(g => g.x !== undefined),
      viewBox: [-45, -44, Math.max(300, w + 118), Math.max(200, h + 106)]};
  }

  function route(a, b, down, spread) {
    const p = n => down ? n.y + height / 2 : n.x + width / 2;
    const s = n => down ? n.x + width / 2 : n.y + height / 2;
    const half = (down ? height : width) / 2;
    const point = (u, v) => down ? [v, u] : [u, v];
    let start, c1, c2, end, label;
    if (a === b) {
      const edge = p(a) + half;
      start = point(edge, s(a) - 14);
      end = point(edge, s(a) + 14);
      c1 = point(edge + 58, s(a) - 36);
      c2 = point(edge + 58, s(a) + 36);
      label = point(edge + 56, s(a));
    } else if (a.rank === b.rank) {
      const edge = p(a) + half;
      start = point(edge, s(a));
      end = point(edge, s(b));
      c1 = point(edge + 40 + spread, s(a));
      c2 = point(edge + 40 + spread, s(b));
      label = point(edge + 30 + spread, (s(a) + s(b)) / 2);
    } else {
      const direction = Math.sign(b.rank - a.rank);
      const offset = Math.max(-24, Math.min(24, spread));
      const from = p(a) + direction * half, to = p(b) - direction * half;
      const mid = (from + to) / 2;
      start = point(from, s(a) + offset);
      end = point(to, s(b) + offset);
      c1 = point(mid, s(a) + offset);
      c2 = point(mid, s(b) + offset);
      label = point(mid, (s(a) + s(b)) / 2 + offset);
    }
    return {d: `M${start.join(" ")} C${c1.join(" ")} ${c2.join(" ")} ${end.join(" ")}`, label};
  }

  function wrapped(label) {
    const lines = [];
    let line = "";
    for (const word of label.split(/\s+/)) {
      if (line && `${line} ${word}`.length > 22) { lines.push(line); line = ""; }
      if (word.length > 22) {
        if (line) { lines.push(line); line = ""; }
        lines.push(word.slice(0, 21) + "…");
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
    if (lines.length > 2) return [lines[0], lines[1].slice(0, 21) + "…"];
    return lines;
  }
  const short = (text, size) => text.length > size ? text.slice(0, size - 1) + "…" : text;
  let selected;
  function render(model, {host}) {
    if (!model.nodes.length) { host.replaceChildren(K.el("p", "muted", "No nodes yet.")); return; }
    const graph = layout(model);
    const viewport = K.svg("svg", {class: "diagram", tabindex: 0, role: "group", viewBox: graph.viewBox.join(" "),
      "aria-label": `${model.title}. Drag to pan; use plus and minus to zoom.`});
    const defs = K.svg("defs");
    for (const [id, fill] of [["arrow", "var(--quiet)"], ["arrow-highlight", "var(--accent)"]]) {
      const marker = K.svg("marker", {id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6,
        markerUnits: "userSpaceOnUse", orient: "auto"});
      marker.append(K.svg("path", {d: "M0 0 L10 5 L0 10 Z", fill}));
      defs.append(marker);
    }
    viewport.append(defs);
    const camera = K.svg("g");
    viewport.append(camera);
    const groups = [...graph.groups].sort((a, b) => ((b.right - b.x) * (b.bottom - b.y)) - ((a.right - a.x) * (a.bottom - a.y)));
    for (const group of groups) {
      const {x, y, right, bottom, label} = group;
      const box = K.svg("g", {class: "diagram-group", "aria-hidden": "true"});
      box.append(K.svg("rect", {x, y, width: right - x, height: bottom - y, rx: 10}),
        K.svg("text", {x: x + 10, y: y + 17}, short(label, 28)), K.svg("title", {}, label));
      camera.append(box);
    }
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    const pairs = new Map();
    for (const edge of model.edges) {
      const key = JSON.stringify([edge.from, edge.to]);
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(edge);
    }
    const edges = model.edges.map(edge => {
      const a = byId.get(edge.from), b = byId.get(edge.to);
      const pair = pairs.get(JSON.stringify([a.id, b.id]));
      const {d, label} = route(a, b, model.direction === "down", (pair.indexOf(edge) - (pair.length - 1) / 2) * 15);
      const element = K.svg("g", {class: "diagram-edge"});
      const path = K.svg("path", {d, "marker-end": "url(#arrow)"});
      const description = `${a.label} → ${b.label}${edge.label ? `: ${edge.label}` : ""}`;
      element.append(path, K.svg("title", {}, description));
      if (edge.label) element.append(K.svg("text", {x: label[0], y: label[1] - 5, class: "edge-label", "text-anchor": "middle"}, short(edge.label, 30)));
      camera.append(element);
      return {edge, element, path, description};
    });
    const status = K.el("p", "muted");
    status.setAttribute("role", "status");
    if (!byId.has(selected)) selected = undefined;
    const nodes = graph.nodes.map(node => {
      const {id, label, kind, x, y} = node;
      const element = K.svg("g", {class: "diagram-node", tabindex: 0, role: "button", "aria-label": kind ? `${label}, ${kind}` : label});
      const lines = wrapped(label.trim());
      element.append(K.svg("rect", {x, y, width, height, rx: 8}), K.svg("title", {}, label));
      lines.forEach((line, i) => element.append(K.svg("text", {x: x + width / 2,
        y: y + height / 2 + 4 - (lines.length - 1) * 8 + i * 16 - (kind ? 8 : 0), "text-anchor": "middle"}, line)));
      if (kind) element.append(K.svg("text", {x: x + width / 2, y: y + 64, "text-anchor": "middle", class: "node-kind"}, short(kind, 24)));
      const toggle = () => { selected = selected === id ? undefined : id; highlight(); };
      element.addEventListener("click", toggle);
      element.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
      });
      camera.append(element);
      return {id, element};
    });
    function highlight() {
      const notes = [];
      for (const {edge, element, path, description} of edges) {
        const active = selected !== undefined && (selected === edge.from || selected === edge.to);
        if (active) notes.push(description);
        element.classList.toggle("active", active);
        element.classList.toggle("dim", selected !== undefined && !active);
        path.setAttribute("marker-end", active ? "url(#arrow-highlight)" : "url(#arrow)");
      }
      for (const {id, element} of nodes) {
        element.classList.toggle("active", selected === id);
        element.setAttribute("aria-pressed", selected === id);
      }
      status.textContent = selected === undefined ? "Drag or scroll to pan, pinch or cmd+scroll to zoom, or select a node to highlight its connections." :
        notes.length ? notes.join(" · ") : `${byId.get(selected).label} has no connections.`;
    }
    highlight();

    let tx = 0, ty = 0, zoom = 1, drag;
    const transform = () => camera.setAttribute("transform", `translate(${tx} ${ty}) scale(${zoom})`);
    const center = () => [graph.viewBox[0] + graph.viewBox[2] / 2, graph.viewBox[1] + graph.viewBox[3] / 2];
    const coords = event => {
      const matrix = viewport.getScreenCTM();
      const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      return [pt.x, pt.y];
    };
    function magnify(factor, [x, y] = center()) {
      const target = Math.max(.2, Math.min(10, zoom * factor));
      tx = x - (x - tx) * target / zoom;
      ty = y - (y - ty) * target / zoom;
      zoom = target;
      transform();
    }
    viewport.addEventListener("wheel", event => {
      event.preventDefault();
      const intent = K.wheelIntent(event, viewport.clientHeight);
      if (intent.zoom) return magnify(intent.zoom, coords(event));
      // Screen pixels to the diagram's own units.
      const perPixel = graph.viewBox[2] / Math.max(1, viewport.clientWidth);
      tx -= intent.pan[0] * perPixel;
      ty -= intent.pan[1] * perPixel;
      transform();
    }, {passive: false});
    K.pinchGestures(viewport, (factor, event) => magnify(factor, coords(event)));
    viewport.addEventListener("pointerdown", event => {
      if (drag || event.button !== 0 || event.target.closest(".diagram-node")) return;
      viewport.setPointerCapture(event.pointerId);
      drag = {id: event.pointerId, pos: coords(event), tx, ty};
      viewport.classList.add("dragging");
    });
    viewport.addEventListener("pointermove", event => {
      if (drag?.id !== event.pointerId) return;
      const [x, y] = coords(event);
      tx = drag.tx + x - drag.pos[0];
      ty = drag.ty + y - drag.pos[1];
      transform();
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) viewport.addEventListener(type, event => {
      if (drag?.id !== event.pointerId) return;
      drag = undefined;
      viewport.classList.remove("dragging");
    });
    viewport.addEventListener("keydown", event => {
      if (event.target !== viewport) return;
      switch (event.key) {
        case "+": case "=": magnify(1.25); break;
        case "-": magnify(.8); break;
        case "ArrowLeft": tx += 35; break;
        case "ArrowRight": tx -= 35; break;
        case "ArrowUp": ty += 35; break;
        case "ArrowDown": ty -= 35; break;
        default: return;
      }
      event.preventDefault();
      transform();
    });
    const controls = K.el("div", "toolbar");
    controls.append(K.button("Zoom in", () => magnify(1.25)), K.button("Zoom out", () => magnify(.8)),
      K.button("Fit diagram", () => { tx = ty = 0; zoom = 1; transform(); }));
    const frame = K.el("div", "diagram-frame");
    frame.append(viewport);
    host.replaceChildren(controls, frame, status);
  }

  if (typeof module === "object") module.exports = {layout, route, validate};
  else K.mount({file: "content.json", parse: validate, render});
})();
