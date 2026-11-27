"use strict";

(() => {
  const K = typeof module === "object" ? require("../shared/common.js") : ArtifactPage;
  const E = typeof module === "object" ? require("../shared/kind-edit.js") : KindEdit;
  const types = ["number", "table", "bar", "line", "text"];
  const scalar = value => value === null || ["string", "boolean"].includes(typeof value) || Number.isFinite(value);
  const strings = (v, p) => K.each(v, p, K.string);
  const positive = (v, p) => K.check(v, p, K.number(v, p) > 0, "a positive number of seconds");
  const text = (v, p) => K.check(v, p, typeof v === "string", "a string");
  const delta = (v, p) => K.check(v, p, typeof v === "string" || Number.isFinite(v), "a string or finite number");
  const series = (v, p) => {
    K.check(v, p, K.array(v, p).length > 0, "at least one chart point");
    K.each(v, p, (point, path) => {
      K.object(point, path);
      K.string(point.label, `${path}.label`);
      K.number(point.value, `${path}.value`);
    });
  };
  function rows(v, p, columns) {
    K.each(v, p, (row, path) => {
      const size = K.array(row, path).length;
      if (columns && size !== columns.length) K.bad(path, `expected ${columns.length} cells to match columns`);
      K.each(row, path, (cell, key) => K.check(cell, key, scalar(cell), "a string, finite number, boolean or null"));
    });
  }
  function tabular(value, path) {
    strings(value.columns, `${path}.columns`);
    K.check(value.columns, `${path}.columns`, value.columns.length > 0, "at least one column");
    rows(value.rows, `${path}.rows`, value.columns);
  }
  function validate(source) {
    const value = K.object(K.json(source), "content");
    K.string(value.title, "title");
    K.string(value.updated, "updated");
    K.each(value.tiles, "tiles", (tile, path) => {
      K.object(tile, path);
      K.string(tile.title, `${path}.title`);
      K.choice(tile.type, `${path}.type`, types);
      K.optional(K.string, tile, "live", path);
      K.optional(positive, tile, "refreshSeconds", path);
      K.optional(text, tile, "unit", path);
      if (tile.layout !== undefined) {
        const b = K.object(tile.layout, `${path}.layout`);
        for (const [key, min, max] of [['x', 0, 11], ['y', 0, 999], ['w', 1, 12], ['h', 1, 20]]) {
          K.check(b[key], `${path}.layout.${key}`, Number.isInteger(b[key]) && b[key] >= min && b[key] <= max, `an integer from ${min} to ${max}`);
        }
        K.check(b, `${path}.layout`, b.x + b.w <= 12, 'a tile inside the 12-column grid');
      }
      K.optional(delta, tile, "delta", path);
      if (tile.type === "number" && !tile.live) K.number(tile.value, `${path}.value`);
      else K.optional(K.number, tile, "value", path);
      if (tile.type === "table" && (!tile.live || tile.columns !== undefined || tile.rows !== undefined)) tabular(tile, path);
      else {
        K.optional(strings, tile, "columns", path);
        K.optional((v, p) => rows(v, p, tile.columns), tile, "rows", path);
      }
      if ((tile.type === "bar" || tile.type === "line") && !tile.live) series(tile.series, `${path}.series`);
      else K.optional(series, tile, "series", path);
      if (tile.type === "text" && !tile.live) text(tile.text, `${path}.text`);
      else K.optional(text, tile, "text", path);
    });
    return value;
  }

  // Include zero for bars and snap ticks to multiples of a human-readable step.
  function scale(values, includeZero = false) {
    let min = includeZero ? 0 : Infinity;
    let max = includeZero ? 0 : -Infinity;
    for (const n of values) { min = Math.min(n, min); max = Math.max(n, max); }
    if (!values.length || (min === 0 && max === 0)) { min = 0; max = 1; }
    const magnitude = Math.max(Math.abs(min), Math.abs(max));
    const factor = 10 ** Math.max(-300, Math.min(300, Math.floor(Math.log10(magnitude))));
    let lo = min / factor, hi = max / factor;
    if (hi - lo < Math.max(Math.abs(lo), Math.abs(hi)) * 1e-12) {
      const pad = Math.abs(lo) * .1;
      lo -= pad;
      hi += pad;
    }
    const step = (hi - lo) / 4;
    const power = 10 ** Math.floor(Math.log10(step));
    const nice = ([1, 2, 2.5, 5, 10].find(n => n >= step / power) ?? 10) * power;
    const start = Math.floor(lo / nice), end = Math.ceil(hi / nice);
    const bound = Number.MAX_VALUE / factor;
    lo = Math.max(-bound, start * nice);
    hi = Math.min(bound, end * nice);
    const ticks = [];
    for (let i = start; i <= end; i++) {
      const n = i * nice * factor;
      if (Number.isFinite(n)) {
        const tick = n === 0 ? 0 : +n.toPrecision(14);
        if (Number.isFinite(tick) && tick !== ticks.at(-1)) ticks.push(tick);
      }
    }
    return {ticks, ratio: value => Math.max(0, Math.min(1, (value / factor - lo) / (hi - lo)))};
  }

  const shortNumber = new Intl.NumberFormat(undefined, {notation: "compact", maximumSignificantDigits: 3});
  const numberLabel = n => (n && (Math.abs(n) < .01 || Math.abs(n) >= 1e15)) ? n.toExponential(2) : shortNumber.format(n);
  function chart(tile) {
    const {series, type} = tile;
    const isBar = type === "bar";
    const {ticks, ratio} = scale(series.map(point => point.value), isBar);
    const svg = K.svg("svg", {viewBox: "0 0 560 268", role: "group", "aria-label": `${tile.title}, ${isBar ? "bar" : "line"} chart`});
    const plot = {left: 58, right: 539, top: 14, bottom: 222};
    const width = plot.right - plot.left;
    const band = width / series.length;
    const x = i => isBar ? plot.left + band * (i + .5) :
      plot.left + (series.length === 1 ? width / 2 : width * i / (series.length - 1));
    const y = n => plot.bottom - ratio(n) * (plot.bottom - plot.top);
    function line(x1, y1, x2, y2, klass) {
      svg.append(K.svg("line", {x1, x2, y1, y2, class: klass}));
    }
    for (const tick of ticks) {
      const py = y(tick);
      line(plot.left - 4, py, plot.right, py, "chart-grid");
      svg.append(K.svg("text", {x: plot.left - 7, y: py + 4, "text-anchor": "end"}, numberLabel(tick)));
    }
    line(plot.left, plot.top, plot.left, plot.bottom, "chart-axis");
    line(plot.left, plot.bottom, plot.right, plot.bottom, "chart-axis");
    if (isBar && y(0) !== plot.bottom) line(plot.left, y(0), plot.right, y(0), "chart-axis");
    if (!isBar) svg.append(K.svg("polyline", {points: series.map(({value}, i) => `${x(i)},${y(value)}`).join(" "), class: "chart-line"}));
    const tooltip = K.el("p", "muted", "Point values: hover or focus a mark.");
    tooltip.setAttribute("role", "status");
    const stride = Math.ceil(series.length / 6);
    series.forEach(({label, value}, i) => {
      const px = x(i), py = y(value), zero = y(0);
      const actual = `${label}: ${value}`;
      const bandWidth = Math.min(54, band * .72);
      const shape = isBar ? K.svg("rect", {x: px - bandWidth / 2, y: Math.min(py, zero),
        width: bandWidth, height: Math.max(1, Math.abs(py - zero)), rx: 2}) : K.svg("circle", {cx: px, cy: py, r: 5});
      shape.setAttribute("class", "chart-mark");
      shape.setAttribute("tabindex", "0");
      shape.setAttribute("aria-label", actual);
      shape.append(K.svg("title", {}, actual));
      for (const event of ["pointerenter", "focus"]) shape.addEventListener(event, () => { tooltip.textContent = actual; });
      svg.append(shape);
      if (i % stride === 0) {
        const anchor = px <= 65 ? "start" : px >= 530 ? "end" : "middle";
        const letters = [...label];
        svg.append(K.svg("text", {x: px, y: plot.bottom + 21, "text-anchor": anchor},
          letters.length > 11 ? `${letters.slice(0, 10).join("")}…` : label));
      }
    });
    const figure = K.el("figure", "chart");
    const data = K.el("details");
    data.append(K.el("summary", "", "View chart data as a table"), K.table(["Label", "Value"], series.map(p => [p.label, p.value])));
    figure.append(svg, tooltip, data);
    return figure;
  }

  function body(tile) {
    switch (tile.type) {
      case "number": {
        if (tile.value === undefined) return K.el("p", "muted", "No value yet.");
        const wrap = K.el("div");
        const metric = K.el("p", "metric", new Intl.NumberFormat(undefined, {maximumSignificantDigits: 15}).format(tile.value));
        if (tile.unit) metric.append(" ", K.el("span", "unit", tile.unit));
        wrap.append(metric);
        if (tile.delta !== undefined) wrap.append(K.el("p", "muted", `Change: ${tile.delta}`));
        return wrap;
      }
      case "table": return tile.columns ? K.table(tile.columns, tile.rows) : K.el("p", "muted", "No rows yet.");
      case "line": case "bar": return tile.series ? chart(tile) : K.el("p", "muted", "No chart data yet.");
      case "text": return K.el("p", "", tile.text ?? "No text yet.");
    }
  }

  function liveValue(tile, source) {
    if (tile.type === 'text') return {...tile, text: source};
    if (tile.type === 'bar' || tile.type === 'line') {
      const data = JSON.parse(source);
      const points = Array.isArray(data) ? data : data?.series;
      series(points, 'live response.series'); return {...tile, series: points};
    }
    if (tile.type === "table" || tile.type === "number") {
      let data;
      try { data = JSON.parse(source); } catch { return null; } // Plain text is also useful.
      if (tile.type === "table") {
        tabular(K.object(data, "live response"), "live response");
        return {...tile, columns: data.columns, rows: data.rows};
      }
      if (typeof data === "number") return {...tile, value: K.number(data, "live response")};
      if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
      K.number(data.value, "live response.value");
      K.optional(text, data, "unit", "live response");
      K.optional(delta, data, "delta", "live response");
      return {...tile, value: data.value, unit: data.unit ?? tile.unit, delta: data.delta ?? tile.delta};
    }
    return null;
  }

  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  function arrange(tiles, active = -1, patch = {}) {
    const used = [], result = new Array(tiles.length);
    const order = tiles.map((_, i) => i);
    if (active >= 0) { order.splice(active, 1); order.unshift(active); }
    for (const i of order) {
      const tile = tiles[i], box = {...(tile.layout ?? {x: (i % 2) * 6, y: Math.floor(i / 2) * 3, w: 6, h: 3}), ...(i === active && patch)};
      box.w = Math.max(1, Math.min(12, box.w)); box.h = Math.max(1, Math.min(20, box.h));
      box.x = Math.max(0, Math.min(12 - box.w, box.x)); box.y = Math.max(0, Math.min(999, box.y));
      for (let hit; (hit = used.find(other => overlap(box, other)));) {
        box.y = hit.y + hit.h;
        if (box.y > 999) throw new Error('The dashboard grid is full.');
      }
      used.push(box); result[i] = {...tile, layout: box};
    }
    return result;
  }
  function render(model, {host, runtime}) {
    const editable = Boolean(runtime?.saveFile && !runtime.page?.readOnly);
    const deck = K.el('div', 'tiles dash-grid'), toolbar = K.el('div', 'toolbar');
    const status = K.el('span', 'muted'); status.setAttribute('role', 'status');
    const ed = E.queue(runtime, status); ed.track('content.json', E.json(model));
    let active = true, paints = [], layout = arrange(model.tiles);
    const button = (label, fn, attrs) => K.button(label, (...args) => {
      try { Promise.resolve(fn(...args)).catch(e => { status.textContent = e.message; }); } catch (e) { status.textContent = e.message; }
    }, attrs);
    toolbar.append(K.el('span', 'muted', `Updated ${model.updated}`));
    if (editable) toolbar.append(button('+ Tile', () => {
      const tile = {title: 'New tile', type: 'text', text: 'Edit this tile'};
      model.tiles.push(tile); layout = arrange([...layout, tile]); save(); paint();
    }), button('Save now', ed.retry));
    toolbar.append(status);
    function save() { model.tiles = layout; ed.write('content.json', E.json(model)); }
    function updateBoxes() {
      [...deck.children].forEach((card, i) => {
        const {x, y, w, h} = layout[i].layout;
        card.style.gridColumn = `${x + 1} / span ${w}`;
        card.style.gridRow = `${y + 1} / span ${h}`;
      });
    }
    function shift(i, key, n) { const box = layout[i].layout; layout = arrange(layout, i, {[key]: box[key] + n}); updateBoxes(); save(); }
    function actions(card, i, tile) {
      const edit = K.el('details', 'tile-edit'); edit.append(K.el('summary', '', 'Edit tile'));
      const form = K.el('form');
      const field = (label, input) => { const wrap = K.el('label', '', label); wrap.append(input); form.append(wrap); return input; };
      const title = field('Title', K.el('input')); title.value = tile.title; title.required = true;
      const type = field('Type', K.el('select')); types.forEach(t => type.append(K.el('option', '', t))); type.value = tile.type;
      const source = field('Live source name (optional)', K.el('input')); source.value = tile.live ?? '';
      const interval = field('Refresh seconds (optional)', K.el('input')); interval.type = 'number'; interval.step = 'any'; interval.min = '0.1'; interval.value = tile.refreshSeconds ?? '';
      const extras = field('Static data / fallback (JSON)', K.el('textarea')); extras.rows = 4;
      const dataKeys = ['text', 'value', 'unit', 'delta', 'columns', 'rows', 'series'];
      extras.value = E.json(Object.fromEntries(dataKeys.filter(k => tile[k] !== undefined).map(k => [k, tile[k]])));
      type.addEventListener('change', () => { extras.value = E.json(({number: {value: 0}, text: {text: ''}, table: {columns: ['Column'], rows: []}, bar: {series: [{label: 'Value', value: 1}]}, line: {series: [{label: 'Value', value: 1}]}})[type.value]); });
      const commit = K.el('button', '', 'Apply tile changes'); commit.type = 'submit'; form.append(commit, button('Remove tile', () => {
        if (!confirm(`Remove “${tile.title}”?`)) return;
        layout.splice(i, 1); save(); paint();
      }));
      form.addEventListener('submit', e => {
        e.preventDefault();
        try {
          const config = K.object(K.json(extras.value), 'Static data');
          const next = {title: title.value.trim(), type: type.value, layout: layout[i].layout};
          for (const key of dataKeys) if (config[key] !== undefined) next[key] = config[key];
          if (source.value.trim()) next.live = source.value.trim();
          if (interval.value) next.refreshSeconds = interval.valueAsNumber;
          validate(E.json({...model, tiles: [next]})); layout[i] = next; save(); paint();
        } catch (e) { status.textContent = e.message; }
      });
      const layoutTools = K.el('div', 'tile-layout-tools');
      for (const [label, key, delta] of [['Move left', 'x', -1], ['Move right', 'x', 1], ['Move up', 'y', -1], ['Move down', 'y', 1], ['Narrower', 'w', -1], ['Wider', 'w', 1], ['Shorter', 'h', -1], ['Taller', 'h', 1]]) {
        layoutTools.append(button(label, () => shift(i, key, delta)));
      }
      edit.append(form, layoutTools); card.prepend(edit);
      for (const [text, resize] of [['↕', false], ['↘', true]]) {
        const name = resize ? 'Drag to resize tile' : 'Drag to move tile';
        const grip = button(text, () => { edit.open = true; }, {'aria-label': name, title: name});
        grip.className = resize ? 'tile-resize' : 'tile-move'; card.append(grip);
        let start;
        grip.addEventListener('pointerdown', e => {
          if (e.button !== 0 || !matchMedia('(min-width: 651px)').matches) return;
          grip.setPointerCapture(e.pointerId); start = {x: e.clientX, y: e.clientY, before: layout};
        });
        grip.addEventListener('pointermove', e => {
          if (!start) return;
          const dx = Math.round((e.clientX - start.x) * 12 / deck.clientWidth), dy = Math.round((e.clientY - start.y) / 76);
          if (!dx && !dy && !start.moved) return;
          start.moved = true;
          const box = start.before[i].layout;
          try { layout = arrange(start.before, i, resize ? {w: box.w + dx, h: box.h + dy} : {x: box.x + dx, y: box.y + dy}); updateBoxes(); }
          catch (error) { status.textContent = error.message; }
        });
        grip.addEventListener('pointerup', () => { if (start?.moved) save(); start = null; });
        grip.addEventListener('pointercancel', () => { if (start) { layout = start.before; start = null; updateBoxes(); } });
      }
    }
    function paint() {
      for (const stop of paints) stop(); paints = []; deck.replaceChildren();
      for (const [i, tile] of layout.entries()) {
        const card = K.el('section', 'tile');
        const value = K.el('div', 'tile-value'); value.append(body(tile));
        card.append(K.el('h2', '', tile.title), value);
        if (editable) actions(card, i, tile);
        if (tile.live && runtime?.live) {
          const liveStatus = K.el('span', 'muted'); liveStatus.setAttribute('role', 'status');
          const refresh = button('Refresh', () => update()); card.append(refresh, liveStatus);
          let timer, running = false, stopped = false;
          async function update() {
            if (running || stopped || !active) return;
            clearTimeout(timer); running = true; refresh.disabled = true; liveStatus.textContent = ' Loading…';
            try {
              const result = await runtime.live(tile.live);
              if (stopped || !active) return;
              if (!result.ok) throw new Error(result.text || 'the source did not return data');
              const live = liveValue(tile, result.text);
              if (!live) throw new Error('unexpected live data format');
              value.replaceChildren(body(live)); liveStatus.textContent = ' Live data';
            } catch (error) { if (!stopped && active) liveStatus.textContent = ` Live source ${tile.live}: ${error.message}`; }
            finally {
              running = false; refresh.disabled = false;
              if (!stopped && active && tile.refreshSeconds) timer = setTimeout(update, Math.max(100, Math.min(2147483647, tile.refreshSeconds * 1000)));
            }
          }
          paints.push(() => { stopped = true; clearTimeout(timer); }); update();
        }
        deck.append(card);
      }
      updateBoxes();
    }
    host.replaceChildren(toolbar, deck); paint();
    return {get dirty() {return ed.dirty;}, external: ed.external, flush: () => !ed.dirty || ed.retry(), dispose() { ed.stop(); active = false; for (const stop of paints) stop(); }};
  }

  if (typeof module === 'object') module.exports = {scale, validate, liveValue, arrange};
  else K.mount({file: 'content.json', parse: validate, render});
})();
