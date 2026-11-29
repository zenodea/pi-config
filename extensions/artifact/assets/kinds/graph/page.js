"use strict";

// The graph board. Three gestures: double-click makes a box, a drag from a box's dot makes an
// arrow, double-click renames. A selected box offers its shapes and a corner to resize it by.
// Every change is saved; changes pi makes arrive while I draw and are merged with mine, part
// by part. The line at the bottom talks to pi.
(() => {
  // The same numbers and rules as lib/graph.ts, where pi places the boxes it adds.
  const BOX = { height: 46, min: 110, char: 9, pad: 36, gap: 70, line: 20 };
  const SHAPES = ["rect", "oval", "diamond", "cylinder", "text"];
  const boxWidth = text => Math.max(BOX.min, [...(text || "")].length * BOX.char + BOX.pad);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clone = value => JSON.parse(JSON.stringify(value));

  /** The words of a box as rows of at most `max` characters. */
  function wrap(text, max) {
    const rows = [];
    let row = "";
    for (let word of text.split(" ")) {
      while ([...word].length > max) {
        if (row) rows.push(row);
        row = "";
        rows.push([...word].slice(0, max).join(""));
        word = [...word].slice(max).join("");
      }
      if (row && [...row].length + 1 + [...word].length > max) { rows.push(row); row = word; }
      else row = row ? `${row} ${word}` : word;
    }
    if (row || !rows.length) rows.push(row);
    return rows;
  }

  /** How big a box is drawn, and its words row by row: the size I gave it, or the size of its words. */
  function boxSize(node) {
    const text = node.text || "", roomy = node.shape === "diamond" ? 44 : node.shape === "oval" ? 16 : 0;
    const w = node.w ?? boxWidth(text) + roomy;
    const rows = node.w ? wrap(text, Math.max(4, Math.floor((w - 20 - roomy) / BOX.char))) : [text];
    return { w, h: Math.max(node.h ?? (node.shape === "diamond" ? 62 : BOX.height), rows.length * BOX.line + 22), rows };
  }

  /** One list of the board after both of us changed it: what I changed stays, the rest is theirs. */
  function mergeList(base, mine, theirs) {
    const index = list => new Map(list.map(item => [item.id, item]));
    const was = index(base), my = index(mine), their = index(theirs), out = [];
    for (const item of mine) {
      const before = was.get(item.id), now = their.get(item.id);
      // They removed it: it stays only if it is new, or I changed it since.
      if (!now) { if (!before || !same(item, before)) out.push(item); continue; }
      if (!before) { out.push(item); continue; }
      const merged = {};
      for (const key of new Set([...Object.keys(item), ...Object.keys(now)])) {
        const value = same(item[key], before[key]) ? now[key] : item[key];
        if (value !== undefined) merged[key] = value;
      }
      out.push(merged);
    }
    // What they added. Something I removed is in `base` and stays removed.
    for (const item of theirs) if (!my.has(item.id) && !was.has(item.id)) out.push(item);
    return out;
  }

  function merge(base, mine, theirs) {
    const nodes = mergeList(base.nodes, mine.nodes, theirs.nodes);
    const ids = new Set(nodes.map(node => node.id));
    const edges = mergeList(base.edges, mine.edges, theirs.edges).filter(edge => ids.has(edge.from) && ids.has(edge.to));
    return { title: theirs.title || mine.title, nodes, edges };
  }

  function parse(source) {
    const value = JSON.parse(source);
    const nodes = (Array.isArray(value.nodes) ? value.nodes : []).filter(node => node && typeof node.id === "string");
    const ids = new Set(nodes.map(node => node.id));
    const edges = (Array.isArray(value.edges) ? value.edges : []).filter(edge => edge && typeof edge.id === "string" && ids.has(edge.from) && ids.has(edge.to));
    return { title: typeof value.title === "string" && value.title ? value.title : "Graph", nodes, edges };
  }

  if (typeof module === "object") { module.exports = { merge, parse, boxWidth, boxSize, wrap }; return; }

  const pi = window.pi;
  const svg = document.getElementById("board"), hint = document.getElementById("hint"), ask = document.getElementById("ask"), reply = document.getElementById("reply");
  const NS = "http://www.w3.org/2000/svg";
  const readOnly = !pi || pi.page.readOnly;
  let model = { title: "Graph", nodes: [], edges: [] }, base = clone(model);
  let view = { x: innerWidth / 2, y: innerHeight / 2 - 60, k: 1 };
  let selected = null, drag = null, editor = null, dirty = false, saving = null, timer = 0, lastPress = { time: 0, x: 0, y: 0 };

  const el = (name, attrs = {}, ...children) => {
    const node = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attrs)) if (value !== undefined && value !== false) node.setAttribute(key, value);
    node.append(...children);
    return node;
  };
  const newId = prefix => prefix + Math.random().toString(36).slice(2, 6);
  const nodeOf = id => model.nodes.find(node => node.id === id);
  const edgeOf = id => model.edges.find(edge => edge.id === id);
  const centre = node => { const { w, h } = boxSize(node); return { x: node.x + w / 2, y: node.y + h / 2 }; };
  const toWorld = event => ({ x: (event.clientX - view.x) / view.k, y: (event.clientY - view.y) / view.k });
  const hit = event => document.elementFromPoint(event.clientX, event.clientY)?.closest?.("[data-id]") ?? null;
  // Pi's colour goes on what pi made: the outline of a box it drew, the words it wrote.
  const classes = (kind, item) => [kind, item.by === "pi" && "by-pi", item.state && `state-${item.state}`, item.id === selected && "selected", item.shape && `shape-${item.shape}`].filter(Boolean).join(" ");
  const words = item => (item.by === "pi" || item.textBy === "pi" ? "label pi-text" : "label");

  /** Where the line from `node` towards `point` leaves its outline. */
  function edgePoint(node, point) {
    const from = centre(node), dx = point.x - from.x, dy = point.y - from.y, { w, h } = boxSize(node), a = w / 2 + 5, b = h / 2 + 5;
    if (!dx && !dy) return from;
    const scale = node.shape === "oval" ? 1 / Math.hypot(dx / a, dy / b) : node.shape === "diamond" ? 1 / (Math.abs(dx) / a + Math.abs(dy) / b) : Math.min(a / Math.abs(dx || 1e-9), b / Math.abs(dy || 1e-9));
    return { x: from.x + dx * scale, y: from.y + dy * scale };
  }

  /** The outline of a shape, `w` by `h`, from its top left corner. */
  function outline(shape, w, h, attrs = {}) {
    if (shape === "oval") return el("ellipse", { cx: w / 2, cy: h / 2, rx: w / 2, ry: h / 2, ...attrs });
    if (shape === "diamond") return el("path", { d: `M${w / 2} 0L${w} ${h / 2}L${w / 2} ${h}L0 ${h / 2}Z`, ...attrs });
    if (shape === "cylinder") {
      const r = Math.min(8, h / 4);
      return el("path", { d: `M0 ${r}A${w / 2} ${r} 0 0 1 ${w} ${r}V${h - r}A${w / 2} ${r} 0 0 1 0 ${h - r}ZM0 ${r}A${w / 2} ${r} 0 0 0 ${w} ${r}`, ...attrs });
    }
    return el("rect", { width: w, height: h, rx: shape === "text" ? 4 : Math.min(10, h / 2), ...attrs });
  }

  function draw() {
    document.title = `${model.title} · Pi`;
    document.getElementById("title").textContent = model.title;
    hint.hidden = model.nodes.length > 0 || !!editor;
    const world = el("g", { transform: `translate(${view.x} ${view.y}) scale(${view.k})` });
    // The words on an arrow sit at its middle, unless a box or another arrow's words are
    // there already: then they move along the arrow to the first spot that is free.
    const taken = model.nodes.map(node => { const { w, h } = boxSize(node); return { x: node.x - 4, y: node.y - 4, w: w + 8, h: h + 8 }; });
    const spot = (a, b, edge) => {
      const width = Math.max([...(edge.text || "")].length * BOX.char, [...(edge.note || "")].length * 7.5) + 12, top = edge.text ? 24 : 0, height = top + (edge.note ? 26 : 0);
      const at = t => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      if (!height) return at(0.5);
      const box = point => ({ x: point.x - width / 2, y: point.y - top, w: width, h: height });
      const free = one => !taken.some(other => one.x < other.x + other.w && other.x < one.x + one.w && one.y < other.y + other.h && other.y < one.y + one.h);
      const found = [0.5, 0.36, 0.64, 0.24, 0.76].map(at).find(point => free(box(point))) ?? at(0.5);
      taken.push(box(found));
      return found;
    };
    for (const edge of model.edges) {
      const from = nodeOf(edge.from), to = nodeOf(edge.to);
      if (!from || !to) continue;
      // Two arrows between the same boxes, one each way, run side by side.
      const twin = model.edges.some(other => other.from === edge.to && other.to === edge.from);
      let a = edgePoint(from, centre(to)), b = edgePoint(to, centre(from));
      if (twin) {
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1, ox = -(b.y - a.y) / length * 7, oy = (b.x - a.x) / length * 7;
        a = { x: a.x + ox, y: a.y + oy }; b = { x: b.x + ox, y: b.y + oy };
      }
      const path = `M${a.x} ${a.y}L${b.x} ${b.y}`, { x: mx, y: my } = spot(a, b, edge);
      const group = el("g", { class: classes("edge", edge), "data-id": edge.id }, el("path", { class: "hit", d: path }), el("path", { class: "line", d: path, "marker-end": "url(#head)" }));
      if (edge.text) group.append(el("text", { class: words(edge), x: mx, y: my - 8, "text-anchor": "middle" }, edge.text));
      if (edge.note) group.append(el("text", { class: "note", x: mx, y: my + 18, "text-anchor": "middle" }, edge.note));
      if (edge.id === selected && edge.state === "new") group.append(el("text", { class: "tip", x: mx, y: my + (edge.note ? 34 : 18), "text-anchor": "middle" }, "Enter keeps · Delete removes"));
      world.append(group);
    }
    if (drag?.kind === "link") {
      const from = nodeOf(drag.from), start = edgePoint(from, drag.to);
      world.append(el("path", { class: "link", d: `M${start.x} ${start.y}L${drag.to.x} ${drag.to.y}` }));
    }
    for (const node of model.nodes) {
      const { w, h, rows } = boxSize(node), mine = node.id === selected && !readOnly && !editor;
      const text = el("text", { class: words(node), "text-anchor": "middle", "dominant-baseline": "central" });
      rows.forEach((row, i) => text.append(el("tspan", { x: w / 2, y: h / 2 + (i - (rows.length - 1) / 2) * BOX.line }, row)));
      const group = el("g", { class: classes("node", node), "data-id": node.id, transform: `translate(${node.x} ${node.y})` },
        el("rect", { class: "pad", x: -16, y: -16, width: w + 32, height: h + 32 }), outline(node.shape, w, h, { class: "box" }), text);
      if (!readOnly) for (const [x, y] of [[w / 2, -9], [w + 9, h / 2], [w / 2, h + 9], [-9, h / 2]]) group.append(el("circle", { class: "port", cx: x, cy: y, r: 5 }));
      if (node.note) group.append(el("text", { class: "note", x: w / 2, y: h + 28, "text-anchor": "middle" }, node.note));
      if (node.id === selected && node.state === "new") group.append(el("text", { class: "tip", x: w / 2, y: h + (node.note ? 44 : 28), "text-anchor": "middle" }, "Enter keeps · Delete removes"));
      if (mine) {
        // The shapes it can take, above it, and the corner it is resized by.
        const strip = el("g", { class: "shapes", transform: `translate(${w / 2 - (SHAPES.length * 30 - 6) / 2} ${-46})` });
        SHAPES.forEach((shape, i) => strip.append(el("g", { class: `pick${(node.shape || "rect") === shape ? " on" : ""}`, "data-shape": shape, transform: `translate(${i * 30} 0)` },
          el("rect", { class: "pick-pad", x: -3, y: -3, width: 30, height: 22, rx: 5 }),
          shape === "text" ? el("text", { x: 12, y: 8, "text-anchor": "middle", "dominant-baseline": "central" }, "T") : outline(shape, 24, 16, { class: "pick-shape" }))));
        group.append(strip, el("rect", { class: "grip", x: w - 5, y: h - 5, width: 10, height: 10, rx: 2 }));
      }
      world.append(group);
    }
    const head = el("marker", { id: "head", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, orient: "auto-start-reverse" }, el("path", { d: "M0 0L10 5L0 10z", fill: "context-stroke" }));
    svg.replaceChildren(el("defs", {}, head), world);
  }

  /** The whole drawing in view, above the line I type on; never larger than life. */
  function fit() {
    if (!model.nodes.length) return;
    const boxes = model.nodes.map(node => ({ x: node.x, y: node.y, ...boxSize(node) }));
    const left = Math.min(...boxes.map(box => box.x)), right = Math.max(...boxes.map(box => box.x + box.w)), top = Math.min(...boxes.map(box => box.y)), bottom = Math.max(...boxes.map(box => box.y + box.h));
    // Between the bar at the top and the line I type on at the bottom.
    const room = { w: innerWidth - 120, h: innerHeight - 330 };
    view.k = Math.max(0.2, Math.min(1, room.w / (right - left), room.h / (bottom - top)));
    view.x = innerWidth / 2 - (left + right) / 2 * view.k;
    view.y = 100 + room.h / 2 - (top + bottom) / 2 * view.k;
  }

  /** Whether a box is, at least in part, out of sight. */
  function hidden(node) {
    const { w, h } = boxSize(node), x = node.x * view.k + view.x, y = node.y * view.k + view.y;
    return x < 0 || y < 50 || x + w * view.k > innerWidth || y + h * view.k > innerHeight - 150;
  }

  // --- saving, and taking in what pi changed ---------------------------------------------

  function changed() {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(save, 500);
    draw();
  }

  /** Someone else changed the board: their changes come in, mine stay. */
  async function sync() {
    const theirs = parse(await pi.readFile("content.json"));
    const merged = merge(base, model, theirs), known = new Set(model.nodes.map(node => node.id));
    base = theirs;
    model = merged;
    dirty = !same(merged, theirs);
    if (selected && !nodeOf(selected) && !edgeOf(selected)) selected = null;
    // What pi just drew must not land out of sight.
    if (!drag && model.nodes.some(node => !known.has(node.id) && hidden(node))) fit();
    draw();
    if (dirty) timer = setTimeout(save, 200);
  }

  function save() {
    clearTimeout(timer);
    if (readOnly || !dirty) return saving ?? Promise.resolve();
    // A box in my hand is saved when I let go; one save at a time.
    if (saving || drag?.kind === "move" || drag?.kind === "resize") { timer = setTimeout(save, 300); return saving ?? Promise.resolve(); }
    dirty = false;
    const sent = clone(model);
    saving = pi.saveFile("content.json", `${JSON.stringify(sent, null, 1)}\n`).then(() => { base = sent; }, error => {
      dirty = true;
      // 409: a newer version is there. Take it in, then send mine again.
      return error.status === 409 ? sync().catch(() => {}) : new Promise(done => setTimeout(done, 2000));
    }).finally(() => { saving = null; if (dirty) timer = setTimeout(save, 200); });
    return saving;
  }

  // --- drawing ----------------------------------------------------------------------------

  function select(id) { selected = id; draw(); }

  function addNode(point, text = "") {
    const node = { id: newId("n"), x: Math.round(point.x - boxWidth(text) / 2), y: Math.round(point.y - BOX.height / 2), text };
    model.nodes.push(node);
    return node;
  }

  function connect(from, to) {
    if (from === to || model.edges.some(edge => edge.from === from && edge.to === to)) return;
    model.edges.push({ id: newId("e"), from, to });
  }

  function remove(id) {
    model.nodes = model.nodes.filter(node => node.id !== id);
    model.edges = model.edges.filter(edge => edge.id !== id && edge.from !== id && edge.to !== id);
    selected = null;
    changed();
  }

  /** Another shape, around the same middle. */
  function reshape(node, shape) {
    const before = centre(node);
    if (shape === "rect") delete node.shape; else node.shape = shape;
    const after = centre(node);
    node.x = Math.round(node.x + before.x - after.x);
    node.y = Math.round(node.y + before.y - after.y);
    changed();
  }

  /** Type into a box or onto an arrow. A new box left empty goes away again. */
  function edit(item, fresh = false) {
    closeEditor(true);
    const id = item.id, isNode = "x" in item, input = document.createElement("input");
    input.className = "edit";
    input.value = item.text || "";
    // The item is looked up each time: pi may have changed the board while I type.
    const live = () => (isNode ? nodeOf(id) : edgeOf(id));
    const place = () => {
      const now = live();
      if (!now) return;
      let x, y, width, height;
      if (isNode) {
        const size = boxSize(now), middle = centre(now);
        width = (now.w ? size.w : Math.max(boxWidth(input.value), size.w)) * view.k; height = (now.w ? size.h : BOX.height) * view.k;
        x = middle.x * view.k + view.x - width / 2; y = middle.y * view.k + view.y - height / 2;
      } else {
        const a = centre(nodeOf(now.from)), b = centre(nodeOf(now.to));
        width = 140 * view.k; height = BOX.height * view.k;
        x = (a.x + b.x) / 2 * view.k + view.x - width / 2; y = (a.y + b.y) / 2 * view.k + view.y - height / 2;
      }
      Object.assign(input.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, fontSize: `${15 * view.k}px` });
    };
    editor = { input, live, fresh, place };
    selected = id;
    input.addEventListener("input", place);
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Enter") closeEditor(true);
      else if (event.key === "Escape") closeEditor(false);
      else if (event.key === "Tab" && isNode) { event.preventDefault(); closeEditor(true); if (nodeOf(id)) branch(nodeOf(id)); }
    });
    input.addEventListener("blur", () => closeEditor(true));
    document.body.append(input);
    place();
    draw();
    input.focus();
    input.select();
  }

  function closeEditor(keep) {
    if (!editor) return;
    const { input, live, fresh } = editor, item = live();
    editor = null;
    input.remove();
    if (!item) return draw();
    const isNode = "x" in item, text = keep ? input.value.replace(/\s+/g, " ").trim() : item.text || "";
    // A box needs words: a new one without any goes away, an old one keeps the words it had.
    if (isNode && !text) return fresh ? remove(item.id) : draw();
    if (text === (item.text || "")) return fresh ? changed() : draw();
    // A box as big as its words keeps its middle where it was while its width follows them.
    const before = isNode ? centre(item) : null;
    if (text) item.text = text; else delete item.text;
    // The words are mine now, whoever wrote the ones before.
    delete item.textBy;
    if (isNode) item.x = Math.round(item.x + before.x - centre(item).x);
    changed();
  }

  /** A new box to the right of `node`, joined to it by an arrow: Tab, as in a mind map. */
  function branch(node) {
    const x = node.x + boxSize(node).w + BOX.gap;
    let y = node.y;
    while (model.nodes.some(other => { const size = boxSize(other); return other.y < y + BOX.height + 20 && y < other.y + size.h + 20 && other.x < x + BOX.min + 20 && x < other.x + size.w + 20; })) y += BOX.height + 30;
    const next = { id: newId("n"), x, y, text: "" };
    model.nodes.push(next);
    connect(node.id, next.id);
    edit(next, true);
  }

  svg.addEventListener("pointerdown", event => {
    if (event.button !== 0 && event.button !== 1) return;
    closeEditor(true);
    const target = hit(event), id = target?.dataset.id, point = toWorld(event), on = name => event.target.closest?.(`.${name}`);
    // A second press in the same spot is a double-click. The browser's own dblclick is no use
    // here: the drawing is rebuilt at every press, so the element it would fire on is gone.
    const twice = event.button === 0 && event.timeStamp - lastPress.time < 400 && Math.hypot(event.clientX - lastPress.x, event.clientY - lastPress.y) < 6;
    lastPress = twice ? { time: 0, x: 0, y: 0 } : { time: event.timeStamp, x: event.clientX, y: event.clientY };
    svg.setPointerCapture(event.pointerId);
    svg.focus();
    const node = readOnly ? undefined : nodeOf(id);
    if (event.button === 1 || !target) drag = { kind: "pan", sx: event.clientX, sy: event.clientY, origin: { ...view }, moved: false, twice };
    else if (node && on("pick")) return reshape(node, on("pick").dataset.shape);
    else if (node && on("grip")) {
      // A double-click on the corner gives the box back the size of its words.
      if (twice && node.w) { delete node.w; delete node.h; return changed(); }
      drag = { kind: "resize", id, start: point, origin: boxSize(node), moved: false };
    } else if (node && on("port")) { selected = id; drag = { kind: "link", from: id, to: point }; }
    else if (node) { selected = id; drag = { kind: "move", id, start: point, origin: { x: node.x, y: node.y }, moved: false, twice }; }
    else { selected = id; drag = { kind: "press", id, twice }; }
    draw();
  });

  svg.addEventListener("pointermove", event => {
    if (!drag) return;
    const point = toWorld(event);
    if (drag.kind === "pan") {
      const dx = event.clientX - drag.sx, dy = event.clientY - drag.sy;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.moved) { view.x = drag.origin.x + dx; view.y = drag.origin.y + dy; svg.classList.add("panning"); }
    } else if (drag.kind === "move" || drag.kind === "resize") {
      const node = nodeOf(drag.id);
      if (!node) { drag = null; return; }
      const dx = point.x - drag.start.x, dy = point.y - drag.start.y;
      if (Math.hypot(dx, dy) * view.k > 3) drag.moved = true;
      if (!drag.moved) return;
      // A box I place myself is off pi's grid: it stays where I put it.
      delete node.col; delete node.row;
      if (drag.kind === "move") { node.x = Math.round(drag.origin.x + dx); node.y = Math.round(drag.origin.y + dy); }
      else { node.w = Math.max(60, Math.round(drag.origin.w + dx)); node.h = Math.max(34, Math.round(drag.origin.h + dy)); }
    } else if (drag.kind === "link") drag.to = point;
    draw();
  });

  svg.addEventListener("pointerup", event => {
    const was = drag;
    drag = null;
    svg.classList.remove("panning");
    if (!was) return;
    if (was.kind !== "link") {
      if ((was.kind === "move" || was.kind === "resize") && was.moved) return changed();
      if (was.kind === "pan" && !was.moved && !was.twice) selected = null;
      // A double-click renames what is under it, or makes a box where there was nothing.
      if (was.twice && !was.moved && !readOnly) {
        const item = nodeOf(was.id) ?? edgeOf(was.id);
        if (item) return edit(item);
        if (was.kind === "pan") return edit(addNode(toWorld(event)), true);
      }
      return draw();
    }
    // An arrow let go on a box joins the two; let go on empty space, it gets a new box there.
    const target = hit(event)?.dataset.id, point = toWorld(event), from = nodeOf(was.from);
    if (!from) return draw();
    if (nodeOf(target)) { connect(was.from, target); return changed(); }
    const start = centre(from);
    if (Math.hypot(point.x - start.x, point.y - start.y) < boxSize(from).w / 2 + 30) return draw();
    const node = addNode(point);
    connect(was.from, node.id);
    edit(node, true);
  });

  // Two fingers move the board; a pinch, or the wheel with ctrl, zooms where the pointer is.
  svg.addEventListener("wheel", event => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const k = Math.min(3, Math.max(0.2, view.k * Math.exp(-event.deltaY * 0.01)));
      view.x = event.clientX - (event.clientX - view.x) * (k / view.k);
      view.y = event.clientY - (event.clientY - view.y) * (k / view.k);
      view.k = k;
    } else { view.x -= event.deltaX; view.y -= event.deltaY; }
    editor?.place();
    draw();
  }, { passive: false });

  document.addEventListener("keydown", event => {
    if (event.target === ask || editor || event.ctrlKey || event.metaKey || event.altKey) return;
    const item = nodeOf(selected) ?? edgeOf(selected);
    if (event.key === "Escape") return select(null);
    if (event.key === "0") { fit(); return draw(); }
    if (event.key === "/" || (event.key === "Enter" && !item)) { event.preventDefault(); return ask.focus(); }
    if (!item || readOnly) return;
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(item.id); }
    else if (event.key === "Enter") {
      event.preventDefault();
      // Enter keeps what pi suggested or wrote; on anything else it renames.
      if (item.state === "new" || item.textBy) { delete item.state; delete item.textBy; changed(); } else edit(item);
    } else if (event.key === "Tab" && "x" in item) { event.preventDefault(); branch(item); }
    else if ("x" in item && SHAPES[Number(event.key) - 1]) { event.preventDefault(); reshape(item, SHAPES[Number(event.key) - 1]); }
  });

  // --- talking to pi ------------------------------------------------------------------------

  function say(role, text) {
    reply.hidden = !text;
    reply.className = role;
    reply.textContent = text.replace(/\*\*|`/g, "").trim();
  }
  reply.addEventListener("click", () => { reply.hidden = true; });

  /** What I have selected, in words, so a question can point at it. */
  function about() {
    const node = nodeOf(selected), edge = edgeOf(selected);
    if (node) return `About the box "${node.text}": `;
    if (edge) return `About the arrow "${nodeOf(edge.from)?.text} → ${nodeOf(edge.to)?.text}": `;
    return "";
  }

  ask.addEventListener("keydown", async event => {
    if (event.key === "Escape") { ask.blur(); return svg.focus(); }
    if (event.key !== "Enter" || !pi) return;
    const text = ask.value.trim();
    ask.value = "";
    say("status", text ? "Sent to pi…" : "Asked pi to check…");
    try {
      // pi reads the board as it is saved: what I just drew goes first.
      await save();
      await pi.chat.send(text ? about() + text : "check");
    } catch (error) {
      say("status", `Not sent: ${error.message}`);
    }
  });

  addEventListener("resize", draw);
  draw();
  if (!pi) return;
  pi.chat.onMessage(line => { if (line.role !== "user") say(line.role === "assistant" ? "assistant" : "status", line.text); });
  pi.onVersion(() => sync().catch(() => {}));
  pi.readFile("content.json").then(source => {
    model = parse(source);
    base = clone(model);
    fit();
    draw();
    svg.focus();
  }).catch(error => say("status", `The board could not be read: ${error.message}`));
})();
