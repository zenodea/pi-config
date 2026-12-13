"use strict";

// A shared drawing: pointer gestures preview locally, commits save the same boxes and arrows Pi edits.
(() => {
  const { BOX, SHAPES, boxWidth, boxSize, wrap } = typeof module === "object" ? require("./geometry.js") : window.GraphGeometry;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const clone = value => JSON.parse(JSON.stringify(value));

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
  const world = el('g');
  const head = el('marker',{id:'head',viewBox:'0 0 12 12',refX:10,refY:6,markerWidth:9,markerHeight:9,orient:'auto'},el('path',{d:'M2 1L10 6 2 11',fill:'none',stroke:'context-stroke','stroke-width':1.5,'stroke-linejoin':'round'}));
  svg.append(el('defs', {}, head), world);
  let cameraFrame = 0;
  function paintCamera() {
    cancelAnimationFrame(cameraFrame); cameraFrame = 0;
    world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    editor?.place();
    window.dispatchEvent(new CustomEvent('pi:geometry', {detail:{zoom:view.k}}));
  }
  function scheduleCamera() { if (!cameraFrame) cameraFrame = requestAnimationFrame(paintCamera); }
  const newId = prefix => prefix + crypto.randomUUID().slice(0, 12);
  const reviewing = () => document.body.hasAttribute('data-pi-reviewing');
  const canEdit = () => !readOnly && ready && !reviewing();
  let ready = false, tool = 'select', linkFrom = null, space = false, cursor = null;
  let checkpoint = clone(model);
  const past = [], future = [], touches = new Map();
  const mod = /mac|iphone|ipad/i.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const tools = document.getElementById('tools'), actions = document.getElementById('history'), guidance = document.getElementById('tool-hint');
  const toolspec = [
    ['select','Select','V','M5 3l14 10-7 1-3 7z'], ['hand','Hand','H','M8 12V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-6a1.5 1.5 0 013 0v7-4a1.5 1.5 0 013 0v6c0 4-2 7-6 7h-1c-2 0-4-1-5-3l-4-6c-1-2 1-3 2-2l3 3'],
    ['rect','Rectangle','R','M4 5h16v14H4z'], ['diamond','Diamond','D','M12 2l10 10-10 10L2 12z'], ['oval','Ellipse','O','M21 12a9 8 0 11-18 0 9 8 0 1118 0z'],
    ['cylinder','Cylinder','C','M4 6a8 3 0 1016 0 8 3 0 10-16 0zm0 0v12a8 3 0 0016 0V6'], ['arrow','Connect','A','M3 18L20 5m-8 0h8v8'], ['text','Text','T','M4 7V4h16v3m-8-3v16m-4 0h8'],
  ];
  function toolButton(parent, id, label, key, path) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.action = id;
    b.title = `${label} (${key})`; b.setAttribute('aria-label', b.title);
    b.append(el('svg',{viewBox:'0 0 24 24','aria-hidden':'true'},el('path',{d:path}))); parent.append(b);
    return b;
  }
  const buttons = new Map(toolspec.map(([id,label,key,path]) => [id,toolButton(tools,id,label,key,path)]));
  const picker = document.getElementById('reshape');
  for (const [id,label] of toolspec) if (SHAPES.includes(id)) picker.add(new Option(label,id));
  picker.addEventListener('change', () => { if (canEdit() && nodeOf(selected)) reshape(nodeOf(selected),picker.value); svg.focus(); });
  const undo = toolButton(actions,'undo','Undo',mod+'Z','M9 5L3 11l6 6m-5-6h11a6 6 0 010 12');
  const redo = toolButton(actions,'redo','Redo',mod+'Shift+Z','M15 5l6 6-6 6m5-6H9a6 6 0 000 12');
  const trash = toolButton(actions,'delete','Delete','Del','M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7');
  tools.addEventListener('click', e => { const b = e.target.closest('button'); if (b && canEdit()) { setTool(b.dataset.action); svg.focus(); } });
  actions.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !canEdit()) return; if (b === trash && selected) remove(selected); else historyStep(b === redo); svg.focus(); });
  function setTool(next) { tool = next; linkFrom = null; drag = null; lastPress.time = 0; draw(); }
  function historyStep(forward) {
    const [from,to] = forward ? [future,past] : [past,future]; if (!from.length || drag) return;
    to.push(checkpoint); model = clone(from.pop()); checkpoint = clone(model); linkFrom = null;
    if (!nodeOf(selected) && !edgeOf(selected)) selected = null;
    changed();
  }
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
    // Shallow, deterministic curves keep ink steady during a drag without a drawing library.
    if (shape === 'oval') return el('path', { d:`M${w*.51} 0C${w*.8} -1 ${w+1} ${h*.2} ${w} ${h*.51}S${w*.78} ${h+1} ${w*.49} ${h}S-1 ${h*.8} 0 ${h*.49}S${w*.23} 1 ${w*.51} 0Z`, ...attrs });
    if (shape === 'diamond') return el('path',{d:`M${w*.5} 0Q${w*.76} ${h*.24} ${w} ${h*.51}L${w*.5} ${h}Q${w*.24} ${h*.74} 0 ${h*.5}Z`,...attrs});
    if (shape === "cylinder") {
      const r = Math.min(8, h / 4);
      return el("path", { d: `M0 ${r}A${w / 2} ${r} 0 0 1 ${w} ${r}V${h - r}A${w / 2} ${r} 0 0 1 0 ${h - r}ZM0 ${r}A${w / 2} ${r} 0 0 0 ${w} ${r}`, ...attrs });
    }
    return el('path',{d:`M3 1Q${w*.45} -1.7 ${w-3} 0Q${w} 0 ${w} 3Q${w+1.1} ${h*.6} ${w-1} ${h-2}Q${w} ${h} ${w-3} ${h}Q${w*.54} ${h+1.6} 3 ${h-1}Q0 ${h} 0 ${h-3}Q1 ${h*.52} 0 4Q0 1 3 1Z`,...attrs});
  }

  function draw() {
    document.title = `${model.title} · Pi`;
    const editable = canEdit(), creating = SHAPES.includes(tool);
    tools.hidden = actions.hidden = !editable; svg.dataset.tool = tool;
    for (const [id,b] of buttons) b.setAttribute('aria-pressed',String(id === tool));
    undo.disabled = !past.length; redo.disabled = !future.length; trash.disabled = !selected;
    picker.hidden = !editable || !nodeOf(selected) || tool !== 'select' || !!editor;
    if (!picker.hidden) picker.value = nodeOf(selected).shape || 'rect';
    hint.hidden = !editable || model.nodes.length > 0 || !!editor || tool !== 'select';
    const message = !editable || editor ? '' : tool === 'arrow' ? (linkFrom ? 'Choose the destination shape' : 'Drag between shapes, or tap them in order') : creating ? (tool === 'text' ? 'Click to place text' : 'Click to place a shape, or drag to size it') : tool === 'hand' ? 'Drag to pan' : '';
    if (guidance.textContent !== message) guidance.textContent = message;
    const nodes = drag?.patch ? model.nodes.map(n => n.id === drag.id ? {...n,...drag.patch} : n) : model.nodes;
    const at = id => nodes.find(n => n.id === id);
    const ink = document.createDocumentFragment();
    // The words on an arrow sit at its middle, unless a box or another arrow's words are
    // there already: then they move along the arrow to the first spot that is free.
    const taken = nodes.map(node => { const { w, h } = boxSize(node); return { x: node.x - 4, y: node.y - 4, w: w + 8, h: h + 8 }; });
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
      const from = at(edge.from), to = at(edge.to);
      if (!from || !to) continue;
      // Two arrows between the same boxes, one each way, run side by side.
      const twin = model.edges.some(other => other.from === edge.to && other.to === edge.from);
      let a = edgePoint(from, centre(to)), b = edgePoint(to, centre(from));
      if (twin) {
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1, ox = -(b.y - a.y) / length * 7, oy = (b.x - a.x) / length * 7;
        a = { x: a.x + ox, y: a.y + oy }; b = { x: b.x + ox, y: b.y + oy };
      }
      const path = `M${a.x} ${a.y}Q${(a.x+b.x)/2+1} ${(a.y+b.y)/2-1.5} ${b.x} ${b.y}`,  { x: mx, y: my } = spot(a, b, edge);
      const group = el("g", { class: classes("edge", edge), "data-id": edge.id }, el("path", { class: "hit", d: path }), el("path", { class: "line", d: path, "marker-end": "url(#head)" }));
      if (edge.text) group.append(el("text", { class: words(edge), x: mx, y: my - 8, "text-anchor": "middle" }, edge.text));
      if (edge.note) group.append(el("text", { class: "note", x: mx, y: my + 18, "text-anchor": "middle" }, edge.note));
      if (edge.id === selected && edge.state === "new") group.append(el("text", { class: "tip", x: mx, y: my + (edge.note ? 34 : 18), "text-anchor": "middle" }, "Enter keeps · Delete removes"));
      ink.append(group);
    }
    const source = nodeOf(drag?.kind === 'link' ? drag.from : linkFrom), end = drag?.to ?? cursor;
    if (source && end && editable) {
      const start = edgePoint(source,end);
      ink.append(el('path',{class:'link',d:`M${start.x} ${start.y}L${end.x} ${end.y}`,'marker-end':'url(#head)'}));
    }
    for (const node of nodes) {
      const { w, h, rows } = boxSize(node), mine = node.id === selected && editable && !editor && tool === 'select';
      const text = el("text", { class: words(node), "text-anchor": "middle", "dominant-baseline": "central" });
      if (editor?.id !== node.id) rows.forEach((row, i) => text.append(el("tspan", { x: w / 2, y: h / 2 + (i - (rows.length - 1) / 2) * BOX.line }, row)));
      const group = el("g", { class: classes("node", node), "data-id": node.id, transform: `translate(${node.x} ${node.y})` },
        el("rect", { class: "pad", x: -16, y: -16, width: w + 32, height: h + 32 }), outline(node.shape, w, h, { class: "box" }), text);
      if (editable && !editor && tool === 'select') for (const [x, y] of [[w / 2, -9], [w + 9, h / 2], [w / 2, h + 9], [-9, h / 2]]) group.append(el("circle", { class: "port", cx: x, cy: y, r: 5 }));
      if (node.note) group.append(el("text", { class: "note", x: w / 2, y: h + 28, "text-anchor": "middle" }, node.note));
      if (node.id === selected && node.state === "new") group.append(el("text", { class: "tip", x: w / 2, y: h + (node.note ? 44 : 28), "text-anchor": "middle" }, "Enter keeps · Delete removes"));
      if (mine) {
        group.append(el('rect',{class:'frame',x:-4,y:-4,width:w+8,height:h+8}));
        for (const [corner,x,y] of [['nw',-4,-4],['ne',w+4,-4],['sw',-4,h+4],['se',w+4,h+4]]) {
          group.append(el('rect',{class:'grip',x:x-3.5,y:y-3.5,width:7,height:7,rx:1}),el('rect',{class:'grip-hit','data-corner':corner,x:x-10,y:y-10,width:20,height:20}));
        }
      }
      ink.append(group);
    }
    if (drag?.kind === 'create' && drag.patch) { const {x,y,w,h} = drag.patch; ink.append(el('g',{class:'node',transform:`translate(${x} ${y})`},outline(tool,w,h,{class:'box preview'}))); }
    if (reviewing()) for (const item of ink.querySelectorAll('[data-id]')) item.setAttribute('tabindex', '0');
    world.replaceChildren(ink);
  }

  /** The whole drawing in view, above the line I type on; never larger than life. */
  function fit() {
    if (!model.nodes.length) return paintCamera();
    const boxes = model.nodes.map(node => ({ x: node.x, y: node.y, ...boxSize(node) }));
    const left = Math.min(...boxes.map(box => box.x)), right = Math.max(...boxes.map(box => box.x + box.w)), top = Math.min(...boxes.map(box => box.y)), bottom = Math.max(...boxes.map(box => box.y + box.h));
    // Keep the drawing between the tool strip and the bottom prompt.
    const room = { w: Math.max(60, innerWidth - 64), h: Math.max(40, innerHeight - 180) };
    view.k = Math.max(0.2, Math.min(1, room.w / (right - left), room.h / (bottom - top)));
    view.x = innerWidth / 2 - (left + right) / 2 * view.k;
    view.y = 76 + room.h / 2 - (top + bottom) / 2 * view.k;
    paintCamera();
  }

  /** Whether a box is, at least in part, out of sight. */
  function hidden(node) {
    const { w, h } = boxSize(node), x = node.x * view.k + view.x, y = node.y * view.k + view.y;
    return x < 0 || y < 50 || x + w * view.k > innerWidth || y + h * view.k > innerHeight - 150;
  }

  // --- saving, and taking in what pi changed ---------------------------------------------

  function changed() {
    if (!same(checkpoint,model)) { past.push(checkpoint); if (past.length > 60) past.shift(); future.length = 0; checkpoint = clone(model); }
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(save, 500);
    draw();
  }

  /** Someone else changed the board: their changes come in, mine stay. */
  async function sync() {
    const theirs = parse(await pi.readFile("content.json"));
    const merged = merge(base, model, theirs), known = new Set(model.nodes.map(node => node.id));
    // History never replays an old board over someone else's work. An actual remote edit
    // starts a new history segment; pending local edits still merge field by field.
    if (!same(theirs,base)) { past.length = future.length = 0; checkpoint = merge(base,checkpoint,theirs); }
    base = theirs;
    model = merged;
    if (linkFrom && !nodeOf(linkFrom)) linkFrom = null;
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
    // A new text box is saved when it has words; one save at a time.
    if (saving || editor?.fresh) { timer = setTimeout(save, 300); return saving ?? Promise.resolve(); }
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
    const edge = {id:newId('e'),from,to}; model.edges.push(edge); return edge;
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
    input.className = isNode ? 'edit node-label' : 'edit'; input.setAttribute('aria-label', isNode ? 'Shape label' : 'Arrow label');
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
      Object.assign(input.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, fontSize: `${Math.max(matchMedia('(pointer:coarse)').matches ? 16 : 10,15 * view.k)}px` });
    };
    editor = { id, input, live, fresh, place };
    selected = id;
    input.addEventListener("input", place);
    input.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); closeEditor(event.key === 'Enter'); svg.focus(); }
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
    if (fresh && isNode && !text) return remove(item.id);
    if (text === (item.text || "")) return fresh ? changed() : draw();
    // A box as big as its words keeps its middle where it was while its width follows them.
    const before = isNode ? centre(item) : null;
    if (text || isNode) item.text = text; else delete item.text;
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

  function twoFingers() {
    const [a,b] = touches.values();
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  svg.addEventListener('pointerdown', event => {
    if (reviewing() || !ready || (event.button !== 0 && event.button !== 1)) return;
    closeEditor(true);
    const target = hit(event), id = target?.dataset.id, point = toWorld(event), corner = event.target.dataset.corner;
    svg.setPointerCapture(event.pointerId); svg.focus();
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if (touches.size >= 2) {
        const hadPreview = drag?.patch || drag?.kind === 'link' || linkFrom;
        drag = {kind:'pinch',start:twoFingers(),origin:{...view}}; lastPress.time = 0; linkFrom = null;
        if (hadPreview) draw();
        return;
      }
    }
    // A second press in the same spot is a double-click. The browser's own dblclick is no use
    // here: selecting a shape redraws it, so the element it would fire on is gone.
    const twice = tool === 'select' && !space && event.button === 0 && lastPress.time > 0 && lastPress.id === id && event.timeStamp-lastPress.time < 400 && Math.hypot(event.clientX-lastPress.x,event.clientY-lastPress.y) < 6;
    lastPress = {time:twice ? 0 : event.timeStamp,x:event.clientX,y:event.clientY,id};
    const before = selected, node = !readOnly && nodeOf(id);
    if (event.button === 1 || space || tool === 'hand' || readOnly) drag = {kind:'pan',origin:{...view}};
    else if (SHAPES.includes(tool)) drag = {kind:'create'};
    else if ((tool === 'arrow' && (linkFrom || node)) || (node && event.target.closest('.port'))) {
      const from = linkFrom || id; selected = from; drag = {kind:'link',from,to:point};
    } else if (node && corner) {
      if (twice && node.w) { delete node.w; delete node.h; return changed(); }
      drag = {kind:'resize',id,corner,origin:{...node,...boxSize(node)}};
    } else if (tool === 'arrow') return;
    else if (node) { selected = id; drag = {kind:'move',id,twice,origin:{...node}}; }
    else if (target) { selected = id; drag = {kind:'press',id,twice}; }
    else { selected = null; drag = {kind:'pan',origin:{...view},twice}; }
    Object.assign(drag,{pointer:event.pointerId,start:point,sx:event.clientX,sy:event.clientY,threshold:event.pointerType === 'touch' ? 10 : 3});
    if (drag.kind !== 'pan' || selected !== before) draw();
  });

  function track(event) {
    if (reviewing()) return;
    const point = toWorld(event); cursor = point;
    if (touches.has(event.pointerId)) touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if (!drag) { if (linkFrom) draw(); return; }
    if (drag.kind === 'pinch' && touches.has(event.pointerId)) {
      const p = twoFingers(), {start,origin} = drag;
      view = {...origin,x:origin.x+p.x-start.x,y:origin.y+p.y-start.y};
      return zoomBy(p.d/start.d,p.x,p.y,scheduleCamera);
    }
    if (drag.pointer !== event.pointerId) return;
    const dx = Math.round(point.x-drag.start.x), dy = Math.round(point.y-drag.start.y), o = drag.origin;
    if (Math.hypot(event.clientX-drag.sx,event.clientY-drag.sy) > drag.threshold) { drag.moved = true; lastPress.time = 0; }
    if (!drag.moved) return;
    if (drag.kind === 'pan') { view.x = o.x+event.clientX-drag.sx; view.y = o.y+event.clientY-drag.sy; svg.classList.add('panning'); return scheduleCamera(); }
    if (drag.kind === 'move') drag.patch = {x:o.x+dx,y:o.y+dy};
    else if (drag.kind === 'resize') {
      const left = drag.corner.endsWith('w'), top = drag.corner.startsWith('n');
      const w = Math.max(60,o.w+(left ? -dx : dx)), h = Math.max(42,o.h+(top ? -dy : dy));
      drag.patch = {x:left ? o.x+o.w-w : o.x,y:top ? o.y+o.h-h : o.y,w,h};
    } else if (drag.kind === 'create') drag.patch = {x:Math.round(Math.min(drag.start.x,point.x)),y:Math.round(Math.min(drag.start.y,point.y)),w:Math.max(60,Math.abs(dx)),h:Math.max(42,Math.abs(dy))};
    else if (drag.kind === 'link') drag.to = point;
    draw();
  }
  svg.addEventListener('pointermove',track);

  svg.addEventListener("pointerup", event => {
    // Chromium can coalesce the last move into the release; use the release coordinates too.
    if (drag?.pointer === event.pointerId) track(event);
    touches.delete(event.pointerId);
    const was = drag;
    if (!was || (was.kind !== 'pinch' && was.pointer !== event.pointerId)) return;
    drag = null; svg.classList.remove('panning');
    if (!canEdit() || was.kind === 'pinch') return;
    if (was.kind === 'create') {
      const node = addNode(toWorld(event)); if (tool !== 'rect') node.shape = tool;
      if (was.patch) Object.assign(node,was.patch);
      else { const size = boxSize(node); node.x = Math.round(was.start.x-size.w/2); node.y = Math.round(was.start.y-size.h/2); }
      selected = node.id; setTool('select');
      return node.shape === 'text' ? edit(node,true) : changed();
    }
    if (was.kind !== 'link') {
      const node = nodeOf(was.id);
      if (was.patch && node) { Object.assign(node,was.patch); delete node.col; delete node.row; return changed(); }
      // A double-click renames what is under it, or makes a box where there was nothing.
      if (was.twice && !was.moved && !readOnly && !document.body.hasAttribute('data-pi-reviewing')) {
        const item = nodeOf(was.id) ?? edgeOf(was.id);
        if (item) return edit(item);
        if (was.kind === "pan") return edit(addNode(toWorld(event)), true);
      }
      if (was.kind !== 'pan') draw();
      return;
    }
    // An arrow let go on a box joins the two; let go on empty space, it gets a new box there.
    const target = hit(event)?.dataset.id, point = toWorld(event), from = nodeOf(was.from);
    if (!from) return draw();
    if (target === was.from) { if (tool === 'arrow') linkFrom = was.from; return draw(); }
    if (nodeOf(target)) { const arrow = connect(was.from,target); if (!arrow) return draw(); selected = arrow.id; setTool('select'); return changed(); }
    if (tool === 'arrow' && !was.moved && !linkFrom) return draw();
    const start = centre(from);
    if (Math.hypot(point.x - start.x, point.y - start.y) < boxSize(from).w / 2 + 30) return draw();
    setTool('select');
    const node = addNode(point);
    connect(was.from, node.id);
    edit(node, true);
  });

  function cancelGesture() { drag = null; touches.clear(); svg.classList.remove('panning','space'); space = false; lastPress.time = 0; }
  for (const type of ['pointercancel','contextmenu']) svg.addEventListener(type,e => { if (drag && (drag.kind === 'pinch' || !('pointerId' in e) || drag.pointer === e.pointerId)) { cancelGesture(); draw(); } });
  window.addEventListener('blur', () => { const hadPreview = drag?.patch || drag?.kind === 'link'; cancelGesture(); if (hadPreview) draw(); });
  new MutationObserver(() => { cancelGesture(); linkFrom = null; draw(); }).observe(document.body,{attributes:true,attributeFilter:['data-pi-reviewing']});

  function zoomBy(factor, x = innerWidth/2, y = innerHeight/2, paint = paintCamera) {
    const k = Math.min(3, Math.max(0.2, view.k * factor));
    view.x = x - (x - view.x) * k/view.k;
    view.y = y - (y - view.y) * k/view.k;
    view.k = k; paint();
  }
  window.piGraph = {get zoom() { return view.k; }, zoomBy, fit};
  window.piKind = {async flush() { closeEditor(true); await saving; await save(); return !dirty; }};
  // Match the other spatial surfaces' wheel units and zoom response. Only the paint is coalesced.
  svg.addEventListener('wheel', event => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    const dx = event.deltaX * unit, dy = event.deltaY * unit;
    if (event.ctrlKey || event.metaKey) {
      return zoomBy(Math.min(1.25, Math.max(0.8, Math.exp(-dy / 200))), event.clientX, event.clientY, scheduleCamera);
    }
    if (event.shiftKey && !dx) view.x -= dy;
    else { view.x -= dx; view.y -= dy; }
    scheduleCamera();
  }, {passive:false});
  // Safari trackpads use GestureEvents; touchscreen pinches already have two pointer streams.
  let lastScale = 1;
  svg.addEventListener('gesturestart', e => { e.preventDefault(); lastScale = 1; }, {passive:false});
  svg.addEventListener('gesturechange', e => {
    e.preventDefault();
    if (!touches.size && e.scale > 0) { zoomBy(e.scale / lastScale, e.clientX, e.clientY, scheduleCamera); lastScale = e.scale; }
  }, {passive:false});
  svg.addEventListener('gestureend', e => e.preventDefault(), {passive:false});

  document.addEventListener("keydown", event => {
    if (reviewing() || event.target.closest?.('input,textarea,button,select,[contenteditable=true]') || editor || event.altKey || event.isComposing) return;
    const key = event.key.toLowerCase(), item = nodeOf(selected) ?? edgeOf(selected);
    if (event.ctrlKey || event.metaKey) { if (canEdit() && (key === 'z' || key === 'y')) { event.preventDefault(); historyStep(key === 'y' || event.shiftKey); } return; }
    if (key === 'escape') { cancelGesture(); selected = null; return setTool('select'); }
    if (key === ' ') { event.preventDefault(); space = true; svg.classList.add('space'); return; }
    if (drag) return;
    if (key === '+' || key === '=' || key === '-') { event.preventDefault(); return zoomBy(key === '-' ? 1/1.2 : 1.2); }
    const choice = toolspec.find(spec => spec[2].toLowerCase() === key);
    if (canEdit() && choice) { event.preventDefault(); return setTool(choice[0]); }
    if (key === '[' || key === ']') {
      const ids = [...model.nodes,...model.edges].map(x => x.id); if (!ids.length) return;
      const step = key === ']' ? 1 : -1, index = selected ? ids.indexOf(selected) : (step > 0 ? -1 : 0);
      event.preventDefault(); return select(ids[(index+step+ids.length)%ids.length]);
    }
    if (canEdit() && tool === 'arrow' && nodeOf(selected) && key === 'enter') {
      event.preventDefault(); if (!linkFrom) { linkFrom = selected; return draw(); }
      const arrow = connect(linkFrom,selected); if (arrow) { selected = arrow.id; setTool('select'); changed(); } return;
    }
    if (canEdit() && SHAPES.includes(tool) && key === 'enter') {
      event.preventDefault(); const node = addNode(toWorld({clientX:innerWidth/2,clientY:innerHeight/2}));
      if (tool !== 'rect') node.shape = tool; setTool('select'); return edit(node,true);
    }
    if (canEdit() && nodeOf(selected) && key.startsWith('arrow')) {
      const step = event.shiftKey ? 10 : 1; event.preventDefault();
      if (key === 'arrowleft' || key === 'arrowright') item.x += key === 'arrowleft' ? -step : step;
      else item.y += key === 'arrowup' ? -step : step;
      delete item.col; delete item.row; return changed();
    }
    if (event.key === "0") return window.piGraph.fit();
    if (canEdit() && (event.key === '/' || (event.key === 'Enter' && !item))) { event.preventDefault(); return ask.focus(); }
    if (!item || !canEdit()) return;
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); remove(item.id); }
    else if (event.key === "Enter") {
      event.preventDefault();
      // Enter keeps what pi suggested or wrote; on anything else it renames.
      if (item.state === "new" || item.textBy) { delete item.state; delete item.textBy; changed(); } else edit(item);
    } else if (event.key === "Tab" && !event.shiftKey && "x" in item) { event.preventDefault(); branch(item); }
    else if ("x" in item && SHAPES[Number(event.key) - 1]) { event.preventDefault(); reshape(item, SHAPES[Number(event.key) - 1]); }
  });

  document.addEventListener('keyup', e => { if (e.key === ' ') { space = false; svg.classList.remove('space'); } });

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
    if (event.key !== 'Enter' || event.isComposing || !canEdit()) return;
    const text = ask.value.trim();
    ask.value = "";
    say("status", text ? "Sent to pi…" : "Asked pi to check…");
    try {
      // pi reads the board as it is saved: what I just drew goes first.
      if (!await window.piKind.flush()) throw new Error('The board has unsaved changes.');
      await pi.chat.send(text ? about() + text : "check");
    } catch (error) {
      say("status", `Not sent: ${error.message}`);
    }
  });

  document.getElementById('talk').hidden = readOnly;
  addEventListener('resize', scheduleCamera);
  draw(); scheduleCamera();
  if (!pi) { document.documentElement.dataset.piViewReady = 'error'; return; }
  pi.chat.onMessage(line => { if (line.role !== "user") say(line.role === "assistant" ? "assistant" : "status", line.text); });
  pi.onVersion(() => sync().catch(() => {}));
  pi.readFile("content.json").then(source => {
    model = parse(source);
    base = clone(model); checkpoint = clone(model); ready = true;
    draw(); fit();
    if (!window.frameElement?.inert) svg.focus();
    document.documentElement.dataset.piViewReady = 'true';
  }).catch(error => {
    say("status", `The board could not be read: ${error.message}`);
    document.documentElement.dataset.piViewReady = 'error';
  });
})();
