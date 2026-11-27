"use strict";

const ArtifactPage = (() => {
  const get = id => document.getElementById(id);
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const svg = (tag, attrs = {}, text) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (text, onClick, attrs = {}) => {
    const node = el("button", "", text);
    node.type = "button";
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.addEventListener("click", onClick);
    return node;
  };
  // There is one tray per kind document. Whiteboard can rerender it when a
  // version arrives, so replace the old event binding along with its controls.
  let unbindTray;
  function autoHideTools(tray, keys, makeButton) {
    unbindTray?.();
    const controller = new AbortController(), {signal} = controller;
    let near = false, opened = false, timer;
    const handle = makeButton('Show tools', () => {
      opened = tray.inert;
      show(opened);
    }, {'aria-label': 'Show tools', title: 'Show tools', 'aria-expanded': 'false', 'aria-controls': 'pizza-tool-tray'});
    handle.classList.add('pizza-tool-handle'); handle.dataset.pizzaUi = '';
    tray.classList.add('pizza-tool-tray'); tray.id = 'pizza-tool-tray';
    // Whiteboard creates the tool group before adding it to the document.
    if (tray.parentNode) tray.before(handle); else queueMicrotask(() => tray.before(handle));
    function show(visible) {
      clearTimeout(timer);
      tray.inert = !visible;
      tray.toggleAttribute('data-tools-open', visible);
      handle.setAttribute('aria-expanded', String(visible));
      handle.setAttribute('aria-label', visible ? 'Hide tools' : 'Show tools');
      handle.title = visible ? 'Hide tools' : 'Show tools';
    }
    function hideSoon(delay) {
      clearTimeout(timer);
      if (!near && !opened && !tray.matches(':has(:focus-visible)')) timer = setTimeout(() => show(false), delay);
    }
    const within = (node, x, y) => {
      const box = node.getBoundingClientRect();
      return x >= box.left - 24 && x <= box.right + 24 && y >= box.top - 20 && y <= box.bottom + 10;
    };
    document.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch' || !handle.isConnected) return;
      const next = within(handle, e.clientX, e.clientY) || (!tray.inert && within(tray, e.clientX, e.clientY));
      if (next === near) return;
      near = next;
      if (near) show(true); else hideSoon(250);
    }, {passive: true, signal});
    document.addEventListener('pointerout', e => {
      if (near && (!e.relatedTarget || e.relatedTarget.tagName === 'IFRAME')) { near = false; hideSoon(250); }
    }, {passive: true, signal});
    document.addEventListener('pointerdown', e => {
      if (!tray.contains(e.target) && !handle.contains(e.target)) { opened = false; hideSoon(250); }
    }, {signal});
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !tray.inert && (tray.contains(e.target) || handle === e.target)) {
        opened = false; near = false; handle.focus(); show(false); return;
      }
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || inputTarget(e.target) || !keys.has(e.key.toLowerCase())) return;
      show(true); hideSoon(2200);
    }, {capture: true, signal});
    tray.addEventListener('focusin', () => clearTimeout(timer), {signal});
    tray.addEventListener('focusout', () => queueMicrotask(() => { if (!signal.aborted) hideSoon(250); }), {signal});
    show(false);
    unbindTray = () => { controller.abort(); clearTimeout(timer); };
  }
  // Canvas and whiteboard use the same accessible tool button behavior;
  // each supplies its own model, tool-specific options and keyboard routing.
  function toolStrip(container, {items, use, enabled, makeButton = button}) {
    const controls = new Map();
    for (const [key, label, shortcut] of items) {
      const control = makeButton(label, () => use(key), {title: `${label} (${shortcut})`, 'aria-keyshortcuts': shortcut});
      control.disabled = !enabled(key); controls.set(key, control); container.append(control);
    }
    const shortcuts = new Set(items.filter(([key]) => enabled(key)).map(([, , key]) => key.toLowerCase()));
    autoHideTools(container.closest('.canvas-palette') || container, shortcuts, makeButton);
    return {has: key => controls.has(key), select: key => {
      for (const [name, control] of controls) control.setAttribute('aria-pressed', String(name === key));
    }};
  }
  const bad = (path, reason) => { throw new Error(`${path}: ${reason}`); };
  const check = (value, path, condition, expected) => {
    if (!condition) bad(path, `expected ${expected}`);
    return value;
  };
  const object = (v, p) => check(v, p, v !== null && typeof v === "object" && !Array.isArray(v), "an object");
  const array = (v, p) => check(v, p, Array.isArray(v), "an array");
  const string = (v, p) => check(v, p, typeof v === "string" && v.trim().length > 0, "a non-empty string");
  const number = (v, p) => check(v, p, Number.isFinite(v), "a finite number");
  const choice = (v, p, choices) => check(v, p, choices.includes(v), choices.join(" or "));
  const optional = (fn, obj, key, path) => {
    if (obj[key] !== undefined) return fn(obj[key], `${path}.${key}`);
  };
  const each = (v, p, fn) => array(v, p).forEach((item, i) => fn(item, `${p}[${i}]`));
  const json = source => {
    try { return JSON.parse(source); }
    catch (error) { bad("JSON syntax", error.message); }
  };

  // Never let content trigger external, sibling-artifact, or runtime requests.
  function relative(value, fragment = false) {
    if (fragment && /^#[^\s]*$/.test(value)) return value;
    try {
      const parts = value.replace(/^\.\//, "").split("/").map(decodeURIComponent);
      if (parts.every(part => part && part !== "." && part !== ".." && !/[/:\\?#%\x00-\x1f\x7f]/.test(part)) &&
          !parts[0].startsWith("_") && parts[0] !== "v") return parts.map(encodeURIComponent).join("/");
    } catch { /* Invalid percent encoding. */ }
    return null;
  }
  const asset = (value, path) => relative(string(value, path)) ?? bad(path, "expected a relative asset path in this artifact");
  const inputTarget = target => Boolean(target?.closest?.("input, textarea, select, button, a, [contenteditable]"));

  function table(columns, rows) {
    const wrap = el("div", "table-scroll");
    const grid = el("table");
    const head = grid.createTHead().insertRow();
    for (const col of columns) {
      const cell = el("th", "", col);
      cell.scope = "col";
      head.append(cell);
    }
    const body = grid.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const cell of row) tr.insertCell().textContent = cell ?? "—";
    }
    wrap.append(grid);
    return wrap;
  }

  function ask(runtime) {
    if (!runtime?.send) return;
    const corner = el("details", "ask");
    const form = el("form");
    const field = el("textarea");
    field.id = "ask-text";
    field.rows = 3;
    field.required = true;
    const label = el("label", "", "Ask Pizza about this artifact");
    label.htmlFor = field.id;
    const send = el("button", "primary", "Send");
    const status = el("p", "muted");
    status.setAttribute("role", "status");
    form.append(label, field, send, status);
    corner.append(el("summary", "", "Ask Pizza"), form);
    document.body.append(corner);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const text = field.value.trim();
      if (!text || send.disabled) return;
      send.disabled = true;
      status.textContent = "Sending…";
      try {
        await runtime.send(text);
        if (field.value.trim() === text) field.value = "";
        status.textContent = "Sent to Pizza.";
      } catch {
        status.textContent = "Could not send. Your draft is still here.";
      } finally { send.disabled = false; }
    });
  }

  function mount({file, parse, render}) {
    const runtime = window.pizza;
    const host = get("content");
    const error = get("error");
    let latest = 0;
    let cleanup;
    let painted = false;
    let versionTitle;
    if (runtime?.artifact?.title) get("artifact-title").textContent = runtime.artifact.title;
    if (!runtime?.page?.embedded) ask(runtime);

    async function load(read, version) {
      if (typeof version?.title === "string") versionTitle = version.title;
      const ticket = ++latest;
      try {
        const source = await read();
        if (ticket !== latest) return;
        const model = parse(source);
        const title = versionTitle || runtime?.artifact?.title || model.title || get("artifact-title").textContent;
        const x = window.scrollX, y = window.scrollY;
        if (typeof cleanup === "function") cleanup();
        else cleanup?.dispose?.();
        cleanup = render(model, {host, runtime, title, updated: painted});
        if (cleanup?.flush) window.pizzaKind = cleanup;
        get("artifact-title").textContent = title;
        document.title = `${title} · Pizza artifacts`;
        error.hidden = true;
        if (painted) window.scrollTo(x, y);
        else if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
        painted = true;
      } catch (e) {
        if (ticket !== latest) return;
        error.textContent = `${file} — ${e.message || e}`;
        error.hidden = false;
      } finally {
        if (ticket === latest) host.setAttribute("aria-busy", "false");
      }
    }
    const fetchContent = () => fetch(file, {cache: "no-store"}).then(response => {
      if (response.status === 404) throw new Error("missing content file");
      if (!response.ok) throw new Error(`could not read content (HTTP ${response.status})`);
      return response.text();
    });
    if (location.protocol === "file:") {
      const label = el("label", "file-picker", `Open local ${file} `);
      const picker = el("input");
      picker.type = "file";
      picker.accept = file.endsWith(".json") ? ".json,application/json" : ".md,.markdown,text/plain";
      picker.addEventListener("change", () => {
        const selected = picker.files[0];
        if (selected) load(() => selected.text());
      });
      label.append(picker);
      host.before(label);
      load(() => fetchContent().catch(() => { throw new Error("not readable from disk; open it with the file picker above"); }));
    } else {
      load(fetchContent);
    }
    runtime?.onVersion?.(version => {
      if (cleanup?.dirty) cleanup.external?.(version);
      else load(fetchContent, version);
    });
  }

  // What a wheel event means on a pannable surface, as design tools read it:
  // a trackpad pinch (which browsers send as a wheel event with ctrlKey) or
  // cmd/ctrl + wheel zooms around the pointer; anything else pans, a
  // two-finger swipe in both directions and shift + wheel sideways.
  // Returns {zoom: factor} or {pan: [dx, dy]} in screen pixels.
  const wheelIntent = (event, pageHeight = 800) => {
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1;
    const dx = event.deltaX * unit, dy = event.deltaY * unit;
    if (event.ctrlKey || event.metaKey) {
      // A pinch sends small steps, a mouse wheel large ones: keep each step gentle.
      const factor = Math.exp(-dy / 200);
      return {zoom: Math.min(1.25, Math.max(0.8, factor))};
    }
    if (event.shiftKey && !dx) return {pan: [dy, 0]};
    return {pan: [dx, dy]};
  };

  // Safari reports a trackpad pinch as gesture events: turn them into zoom steps.
  const pinchGestures = (target, onZoom) => {
    let last = 1;
    target.addEventListener("gesturestart", e => { e.preventDefault(); last = 1; });
    target.addEventListener("gesturechange", e => { e.preventDefault(); onZoom(e.scale / last, e); last = e.scale; });
    target.addEventListener("gestureend", e => e.preventDefault());
  };

  return {el, svg, button, toolStrip, bad, check, object, array, string, number, choice, optional, each, json,
    relative, asset, inputTarget, table, mount, wheelIntent, pinchGestures};
})();

if (typeof module === "object") module.exports = ArtifactPage;
