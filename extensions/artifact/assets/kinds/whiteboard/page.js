"use strict";

(() => {
  const K = typeof module === 'object' ? require('../shared/common.js') : ArtifactPage;
  const E = typeof module === 'object' ? require('../shared/kind-edit.js') : KindEdit;
  const types = ['text', 'sticky', 'rectangle', 'oval', 'line', 'arrow', 'pen', 'image', 'frame'];
  const shapes = ['text', 'sticky', 'rectangle', 'oval', 'image', 'frame'];
  const size = (value, p) => K.check(value, p, K.number(value, p) > 0, 'a positive number');
  const pair = (p, path) => { K.check(p, path, K.array(p, path).length === 2, 'an [x,y] pair'); K.each(p, path, K.number); };
  function validate(source) {
    const board = K.object(K.json(source), 'content'); K.string(board.title, 'title');
    const seen = new Set(), attach = new Set();
    K.each(board.items, 'items', (item, p) => {
      K.object(item, p); K.string(item.id, `${p}.id`);
      K.check(item.id, `${p}.id`, /^[a-z0-9_-]{1,80}$/i.test(item.id) && !seen.has(item.id), 'a unique alphanumeric id (also - or _)'); seen.add(item.id);
      K.choice(item.type, `${p}.type`, types);
      K.optional(E.plain, item, 'text', p);
      K.optional((v, k) => K.check(v, k, typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v), 'a #rrggbb color'), item, 'color', p);
      if (shapes.includes(item.type)) {
        attach.add(item.id);
        K.number(item.x, `${p}.x`); K.number(item.y, `${p}.y`); size(item.w, `${p}.w`); size(item.h, `${p}.h`);
        if (item.type === 'image') K.asset(item.src, `${p}.src`);
      } else if (item.type === 'pen' || (item.from === undefined && item.to === undefined)) {
        const points = K.array(item.points, `${p}.points`);
        K.check(points, `${p}.points`, points.length >= 2 && points.length <= 10000 && (item.type === 'pen' || points.length === 2), item.type === 'pen' ? '2 to 10000 points' : 'two endpoints');
        K.each(points, `${p}.points`, pair);
      }
    });
    K.each(board.items, 'items', (item, p) => {
      if (['arrow', 'line'].includes(item.type) && (item.from !== undefined || item.to !== undefined)) {
        for (const key of ['from', 'to']) K.check(item[key], `${p}.${key}`, attach.has(item[key]), 'a shape id');
        K.check(item.to, `${p}.to`, item.from !== item.to, 'a different shape id');
      }
    });
    return board;
  }
  function change(board, action) {
    let items = board.items;
    switch (action.type) {
      case 'add': items = [...items, action.item]; break;
      case 'edit': items = items.map(item => item.id === action.id ? {...item, ...action.fields} : item); break;
      case 'delete': items = items.filter(item => item.id !== action.id && item.from !== action.id && item.to !== action.id); break;
    }
    return {...board, items};
  }
  function connector(a, b) {
    const c = node => [node.x + node.w / 2, node.y + node.h / 2];
    const tip = (node, [x, y], [vx, vy]) => {
      const dx = (vx - x) / (node.w / 2), dy = (vy - y) / (node.h / 2);
      const bound = node.type === 'oval' ? Math.hypot(dx, dy) : Math.max(Math.abs(dx), Math.abs(dy));
      return bound ? [x + (vx - x) / bound, y + (vy - y) / bound] : [x, y];
    };
    const ac = c(a), bc = c(b); return [tip(a, ac, bc), tip(b, bc, ac)];
  }
  function render(board, {host, runtime}) {
    const editable = Boolean(runtime?.saveFile && !runtime.page?.readOnly);
    const viewport = K.el('div', 'white-viewport'); viewport.tabIndex = 0; viewport.setAttribute('aria-label', 'Whiteboard canvas');
    const world = K.el('div', 'white-world'); viewport.append(world);
    const tools = K.el('div', 'white-tools'); tools.dataset.pizzaUi = ''; tools.setAttribute('role', 'group'); tools.setAttribute('aria-label', 'Whiteboard tools');
    const props = K.el('aside', 'white-properties'); props.dataset.pizzaUi = ''; props.setAttribute('aria-label', 'Selected item properties');
    const status = K.el('p', 'white-status'); status.setAttribute('role', 'status'); status.dataset.pizzaUi = '';
    const io = E.queue(runtime, status); io.track('content.json', E.json(board));
    const controller = new AbortController();
    const listen = (node, type, fn, options) => node.addEventListener(type, fn, {...options, signal: controller.signal});
    const button = (name, fn, attrs) => K.button(name, (...args) => {
      try { Promise.resolve(fn(...args)).catch(e => say(e.message)); } catch (e) { say(e.message); }
    }, attrs);
    const say = text => { status.textContent = text; };
    const view = {x: 70, y: 70, zoom: 1};
    let selected, tool = 'select', pendingFrom, op, ghost, space = false;
    const nodes = new Map();
    const get = id => board.items.find(n => n.id === id);
    const save = () => io.write('content.json', E.json(board));
    const worldPoint = e => { const r = viewport.getBoundingClientRect(); return [(e.clientX - r.left - view.x) / view.zoom, (e.clientY - r.top - view.y) / view.zoom]; };
    function transform() {
      world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.zoom})`;
      viewport.style.backgroundPosition = `${view.x}px ${view.y}px`;
      viewport.style.backgroundSize = `${Math.max(4, view.zoom * 24)}px ${Math.max(4, view.zoom * 24)}px`;
      window.dispatchEvent(new CustomEvent('pizza:geometry', {detail: {zoom: view.zoom}}));
    }
    function zoomBy(value, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
      const zoom = Math.max(.08, Math.min(6, view.zoom * value));
      view.x = x - (x - view.x) * zoom / view.zoom; view.y = y - (y - view.y) * zoom / view.zoom; view.zoom = zoom; transform();
    }
    function fit() {
      const points = board.items.flatMap(item => shapes.includes(item.type) ? [[item.x, item.y], [item.x + item.w, item.y + item.h]] : item.points ?? []);
      if (!points.length) { Object.assign(view, {x: 70, y: 70, zoom: 1}); transform(); return; }
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const [x, y] of points) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
      view.zoom = Math.max(.08, Math.min(2, (viewport.clientWidth - 90) / Math.max(1, r - l), (viewport.clientHeight - 100) / Math.max(1, b - t)));
      view.x = viewport.clientWidth / 2 - (l + r) / 2 * view.zoom; view.y = viewport.clientHeight / 2 - (t + b) / 2 * view.zoom; transform();
    }
    const placementColors = {text: '#1d78b9', sticky: '#ffd965', rectangle: '#72b6fa', oval: '#a2ddbb', frame: '#91a8d8', line: '#7a92a9', arrow: '#7a92a9', pen: '#28948b'};
    function setTool(next) {
      tool = next; pendingFrom = null; viewport.dataset.tool = next;
      controls.select(next);
      if (['line', 'arrow'].includes(next)) say('Drag on the board, or click a start shape and an end shape.');
    }
    const defs = [['select', 'Select', 'V'], ['pan', 'Pan', 'H'], ['text', 'Text', 'T'], ['frame', 'Frame', 'F'], ['sticky', 'Sticky', 'S'], ['pen', 'Pen', 'P'], ['rectangle', 'Rectangle', 'R'], ['oval', 'Oval', 'O'], ['line', 'Line', 'L'], ['arrow', 'Arrow', 'A'], ['image', 'Image', 'I']];
    const canUse = key => editable || ['select', 'pan'].includes(key);
    const controls = K.toolStrip(tools, {items: defs, use: kind => kind === 'image' ? picker.click() : setTool(kind), enabled: canUse, makeButton: button});
    const picker = K.el('input'); picker.type = 'file'; picker.accept = 'image/png,image/jpeg,image/gif,image/webp,image/avif'; picker.hidden = true; tools.append(picker);
    tools.append(button('Fit', fit), button('−', () => zoomBy(1 / 1.2), {'aria-label': 'Zoom out'}), button('+', () => zoomBy(1.2), {'aria-label': 'Zoom in'}));
    if (editable) tools.append(button('Save now', io.retry));
    function add(item) { board = change(board, {type: 'add', item}); select(item.id); save(); }
    async function upload(file, [x, y]) {
      if (!file) return;
      try {
        if (io.dirty && !await io.retry()) return;
        const src = await E.image(runtime, file);
        add({type: 'image', id: crypto.randomUUID(), x, y, w: 240, h: 160, src, text: file.name});
      } catch (e) { say(e.message); }
    }
    picker.addEventListener('change', () => { upload(picker.files[0], [(viewport.clientWidth / 2 - view.x) / view.zoom, (viewport.clientHeight / 2 - view.y) / view.zoom]); picker.value = ''; });
    function line(item) {
      const joined = get(item.from) && get(item.to), coords = joined ? connector(get(item.from), get(item.to)) : item.points;
      if (!coords) return K.el('span');
      const svg = K.svg('svg', {width: '1', height: '1'}); svg.classList.add('white-line');
      const color = item.color || placementColors[item.type];
      const stroke = item.type === 'pen' ? 3 : 2.5;
      const trail = coords.map(([x, y]) => `${x},${y}`).join(' ');
      svg.append(K.svg('polyline', {points: trail, fill: 'none', stroke: 'transparent', 'stroke-width': 14, class: 'white-hit'}));
      svg.append(K.svg('polyline', {points: trail, fill: 'none', stroke: color, 'stroke-width': stroke, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'}));
      if (item.type === 'arrow') {
        const [[x, y], [a, b]] = coords, angle = Math.atan2(b - y, a - x);
        const wing = rad => `${a - Math.cos(rad) * 12},${b - Math.sin(rad) * 12}`;
        svg.append(K.svg('polygon', {points: `${a},${b} ${wing(angle - .52)} ${wing(angle + .52)}`, fill: color}));
      }
      return svg;
    }
    function itemNode(item) {
      const isBox = shapes.includes(item.type);
      const node = isBox ? K.el('div', `white-item ${item.type}`) : line(item);
      node.id = 'wb-' + item.id; node.dataset.item = item.id;
      node.tabIndex = 0; node.setAttribute('aria-label', `${item.type}: ${item.text || item.id}`);
      node.classList.toggle('selected', item.id === selected);
      if (isBox) {
        node.style.left = `${item.x}px`; node.style.top = `${item.y}px`; node.style.width = `${item.w}px`; node.style.height = `${item.h}px`;
        node.style.setProperty('--item-color', item.color || placementColors[item.type]);
        if (item.type === 'image') {
          const image = K.el('img'); image.src = K.relative(item.src); image.alt = item.text || ''; image.draggable = false; node.append(image);
        } else {
          const label = K.el('div', 'white-label', item.text || ''); node.append(label);
          if (editable && item.id === selected && tool === 'select') {
            const ce = () => {
              E.editable(label, `${item.type} text`, text => { board = change(board, {type: 'edit', id: item.id, fields: {text}}); save(); }, true);
              label.focus(); label.addEventListener('blur', () => { label.removeAttribute('contenteditable'); label.removeAttribute('role'); paintProperties(); }, {once: true});
            };
            label.addEventListener('dblclick', ce); node.addEventListener('keydown', e => { if (e.target === node && e.key === 'Enter') { e.preventDefault(); ce(); } });
          }
        }
        if (editable && item.id === selected && tool === 'select') {
          const grip = K.el('span', 'white-resize'); grip.dataset.resize = ''; grip.title = 'Drag to resize'; node.append(grip);
        }
      }
      return node;
    }
    function paint() {
      nodes.clear(); const order = [...board.items].sort((a, b) => (b.type === 'frame') - (a.type === 'frame'));
      world.replaceChildren(...order.map(item => { const node = itemNode(item); nodes.set(item.id, node); return node; }));
    }
    function paintProperties() {
      props.replaceChildren(); const item = get(selected); props.hidden = !editable || !item;
      if (props.hidden) return;
      props.append(K.el('strong', '', item.type));
      const edit = (key, input, value, fn) => {
        const label = K.el('label', '', key); label.append(input); input.value = value ?? '';
        input.addEventListener('change', () => {
          try { board = change(board, {type: 'edit', id: selected, fields: {[key]: fn(input.value)}}); paint(); save(); }
          catch (e) { input.value = value ?? ''; say(e.message); }
        }); props.append(label);
      };
      const color = K.el('input'); color.type = 'color'; edit('color', color, item.color || placementColors[item.type], v => v);
      if (shapes.includes(item.type)) {
        for (const key of ['x', 'y', 'w', 'h']) {
          const field = K.el('input'); field.type = 'number'; field.step = 'any';
          edit(key, field, item[key], value => key === 'w' || key === 'h' ? size(Number(value), key) : K.number(Number(value), key));
        }
        edit('text', K.el('textarea'), item.text, v => v);
        if (item.type === 'image') edit('src', K.el('input'), item.src, v => K.asset(v, 'src'));
      } else if (item.from && item.to) {
        for (const key of ['from', 'to']) {
          const choices = K.el('select');
          for (const candidate of board.items.filter(n => shapes.includes(n.type))) { const opt = K.el('option', '', candidate.text || candidate.id); opt.value = candidate.id; choices.append(opt); }
          edit(key, choices, item[key], v => K.check(v, key, v !== item[key === 'to' ? 'from' : 'to'], 'a different shape id'));
        }
      }
      props.append(button('Delete item', remove));
    }
    function select(id, focus = false) { selected = id; paint(); paintProperties(); if (focus && id) nodes.get(id)?.focus(); }
    function remove() { if (selected) { board = change(board, {type: 'delete', id: selected}); select(null); save(); } }
    const start = (e, kind, data = {}) => { viewport.setPointerCapture(e.pointerId); op = {kind, point: worldPoint(e), client: [e.clientX, e.clientY], ...data}; };
    listen(viewport, 'pointerdown', e => {
      const hit = e.target.closest('[data-item]'), id = hit?.dataset.item;
      if (K.inputTarget(e.target) || e.button > 1) return;
      if (tool === 'pan' || space || e.button === 1) { e.preventDefault(); start(e, 'pan', {x: view.x, y: view.y}); return; }
      if (!editable) return;
      if (tool === 'select') {
        if (!id) { select(null); return; }
        const item = get(id);
        if (id !== selected) select(id, true);
        if (shapes.includes(item.type) || item.points) start(e, e.target.hasAttribute('data-resize') ? 'resize' : 'move', {item, before: board});
        return;
      }
      if (['line', 'arrow'].includes(tool) && id && shapes.includes(get(id).type)) {
        if (pendingFrom && pendingFrom !== id) {
          add({id: crypto.randomUUID(), type: tool, from: pendingFrom, to: id, color: placementColors[tool]}); setTool('select');
        } else { pendingFrom = id; say('Select a different shape for the other end.'); }
        return;
      }
      const point = worldPoint(e); start(e, tool, {id: crypto.randomUUID(), points: [point]});
    });
    function draft(at, moving) {
      const kind = op.kind, [x, y] = op.point;
      if (['line', 'arrow', 'pen'].includes(kind)) {
        if (kind === 'pen' && op.points.length < 9999 && Math.hypot(at[0] - op.points.at(-1)[0], at[1] - op.points.at(-1)[1]) > 1) op.points.push(at);
        return {id: op.id, type: kind, points: kind === 'pen' ? [...op.points, at] : [[x, y], at], color: placementColors[kind]};
      }
      const defaults = ({frame: [420, 275], text: [200, 45], sticky: [170, 145]})[kind] ?? [145, 95];
      const [a, b] = at, drawn = moving && Math.hypot(a - x, b - y) > 4 / view.zoom;
      return {id: op.id, type: kind, x: drawn ? Math.min(x, a) : x, y: drawn ? Math.min(y, b) : y,
        w: drawn ? Math.max(12, Math.abs(x - a)) : defaults[0], h: drawn ? Math.max(12, Math.abs(y - b)) : defaults[1],
        color: placementColors[kind], text: ({frame: 'Frame', text: 'Text', sticky: 'Sticky note'})[kind] ?? ''};
    }
    listen(viewport, 'pointermove', e => {
      if (!op) return;
      const dx = e.clientX - op.client[0], dy = e.clientY - op.client[1], moved = Math.hypot(dx, dy) > 4 || op.moved;
      if (!moved) return;
      op.moved = true;
      if (op.kind === 'pan') { view.x = op.x + dx; view.y = op.y + dy; transform(); return; }
      if (op.kind === 'move' || op.kind === 'resize') {
        const {id, type, x, y, w, h} = op.item, a = dx / view.zoom, b = dy / view.zoom;
        const fields = op.item.points ? {points: op.item.points.map(([x, y]) => [x + a, y + b])} :
          op.kind === 'move' ? {x: x + a, y: y + b} : {w: Math.max(12, w + a), h: Math.max(12, h + b)};
        board = change(op.before, {type: 'edit', id, fields});
        if (type === 'frame' && op.kind === 'move') {
          for (const child of op.before.items) if (child.id !== id && shapes.includes(child.type) && child.x >= x && child.y >= y && child.x + child.w <= x + w && child.y + child.h <= y + h) {
            board = change(board, {type: 'edit', id: child.id, fields: {x: child.x + a, y: child.y + b}});
          }
        }
        paint(); return;
      }
      ghost?.remove(); ghost = itemNode(draft(worldPoint(e), true)); ghost.classList.add('ghost'); world.append(ghost);
    });
    listen(viewport, 'pointerup', e => {
      if (!op) return;
      if (op.kind === 'move' || op.kind === 'resize') { if (op.moved) { paintProperties(); save(); } }
      else if (op.kind !== 'pan') { if (op.moved || !['pen', 'arrow', 'line'].includes(op.kind)) { add(draft(worldPoint(e), op.moved)); setTool('select'); paint(); } }
      ghost?.remove(); ghost = null; op = null;
    });
    listen(viewport, 'pointercancel', () => { if (op?.before) { board = op.before; paint(); } ghost?.remove(); ghost = null; op = null; });
    listen(viewport, 'wheel', e => {
      const intent = K.wheelIntent(e, viewport.clientHeight), r = viewport.getBoundingClientRect();
      if (intent.zoom) zoomBy(intent.zoom, e.clientX - r.left, e.clientY - r.top);
      else { view.x -= intent.pan[0]; view.y -= intent.pan[1]; transform(); }
      e.preventDefault();
    }, {passive: false});
    K.pinchGestures(viewport, (factor, e) => { const r = viewport.getBoundingClientRect(); zoomBy(factor, e.clientX - r.left, e.clientY - r.top); });
    if (editable) {
      listen(viewport, 'dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
      listen(viewport, 'drop', e => { if (e.dataTransfer.files.length) { e.preventDefault(); upload(e.dataTransfer.files[0], worldPoint(e)); } });
      listen(document, 'paste', e => { if (!K.inputTarget(e.target) && e.clipboardData.files.length) { e.preventDefault(); upload(e.clipboardData.files[0], [(viewport.clientWidth / 2 - view.x) / view.zoom, (viewport.clientHeight / 2 - view.y) / view.zoom]); } });
    }
    listen(document, 'keydown', e => {
      if (K.inputTarget(e.target) || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.code === 'Space') { e.preventDefault(); space = true; return; }
      if (e.key === 'Escape') { setTool('select'); select(null); return; }
      if (e.key === 'Enter' && e.target?.dataset.item && e.target.dataset.item !== selected) { select(e.target.dataset.item, true); return; }
      if (editable && e.target === viewport && e.key === 'Enter' && shapes.includes(tool) && tool !== 'image') {
        const point = [(viewport.clientWidth / 2 - view.x) / view.zoom, (viewport.clientHeight / 2 - view.y) / view.zoom];
        op = {kind: tool, id: crypto.randomUUID(), point};
        const item = draft(point, false); op = null; setTool('select'); add(item); nodes.get(item.id)?.focus(); return;
      }
      if (editable && ['Backspace', 'Delete'].includes(e.key)) { if (selected) { e.preventDefault(); remove(); } return; }
      const def = defs.find(d => d[2].toLowerCase() === e.key.toLowerCase() && canUse(d[0]));
      if (def) { e.preventDefault(); def[0] === 'image' ? picker.click() : setTool(def[0]); }
      if (e.key === '0') fit();
    });
    listen(document, 'keyup', e => { if (e.code === 'Space') space = false; });
    listen(window, 'blur', () => { space = false; });
    const api = {fit, zoomBy, get zoom() { return view.zoom; }};
    window.pizzaWhiteboard = api;
    host.replaceChildren(viewport, props, tools, status); select(null); setTool('select'); fit();
    return {get dirty() {return io.dirty;}, external: io.external, flush: () => !io.dirty || io.retry(), dispose() { controller.abort(); io.stop(); if (window.pizzaWhiteboard === api) delete window.pizzaWhiteboard; }};
  }
  if (typeof module === 'object') module.exports = {validate, change, connector};
  else K.mount({file: 'content.json', parse: validate, render});
})();
