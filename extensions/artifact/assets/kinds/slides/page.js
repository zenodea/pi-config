"use strict";

(() => {
  const K = typeof module === "object" ? require("../shared/common.js") : ArtifactPage;
  const E = typeof module === 'object' ? require('../shared/kind-edit.js') : KindEdit;
  const layouts = ['title', 'bullets', 'code', 'image', 'two-column', 'free'];
  const fonts = ['system-ui', 'serif', 'sans-serif', 'monospace'];
  const themeColors = ['background', 'foreground', 'accent'];
  const color = (v, path) => K.check(v, path, typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v), 'a #rrggbb color');
  const strings = (value, path) => K.each(value, path, E.plain);
  const column = (value, path) => Array.isArray(value) ? strings(value, path) : E.plain(value, path);
  const fields = {bullets: strings, code: E.plain, language: K.string, image: K.asset,
    left: column, right: column, notes: E.plain, html: E.plain};
  const required = {bullets: ["bullets"], code: ["code"], image: ["image"], "two-column": ["left", "right"], free: ["html"]};

  function validate(source) {
    const value = K.object(K.json(source), "content");
    K.string(value.title, "title");
    K.check(value.slides, "slides", K.array(value.slides, "slides").length > 0, "at least one slide");
    if (value.theme !== undefined) {
      K.object(value.theme, 'theme');
      for (const key of themeColors) K.optional(color, value.theme, key, 'theme');
      K.optional((v, p) => K.choice(v, p, fonts), value.theme, 'font', 'theme');
    }
    K.each(value.slides, "slides", (slide, path) => {
      K.object(slide, path);
      K.choice(slide.layout, `${path}.layout`, layouts);
      E.plain(slide.title, `${path}.title`);
      for (const [key, fn] of Object.entries(fields)) {
        if (required[slide.layout]?.includes(key)) fn(slide[key], `${path}.${key}`);
        else K.optional(fn, slide, key, path);
      }
    });
    return value;
  }

  function change(model, action) {
    let slides = model.slides.slice();
    const at = Math.min(Math.max(0, action.index ?? 0), slides.length - 1);
    switch (action.type) {
      case 'add': slides.splice(at + 1, 0, {layout: 'title', title: 'New slide', notes: ''}); break;
      case 'duplicate': slides.splice(at + 1, 0, structuredClone(slides[at])); break;
      case 'delete': if (slides.length > 1) slides.splice(at, 1); break;
      case 'move': slides = E.move(slides, at, action.to); break;
      case 'edit': slides[at] = {...slides[at], ...action.fields}; break;
      case 'layout': {
        const previous = slides[at], layout = K.choice(action.layout, 'layout', layouts);
        const defaults = {bullets: {bullets: ['A point']}, code: {code: ''}, 'two-column': {left: 'Left', right: 'Right'}, free: {html: '<p>Free layout</p>'}};
        const slide = {title: previous.title, notes: previous.notes, layout, ...defaults[layout]};
        if (layout === 'image') slide.image = K.asset(action.image, 'image');
        slides[at] = slide;
        break;
      }
    }
    return {...model, slides};
  }

  // Free-slide HTML is a layout fragment, not a second scripting surface. The
  // built-in deck owns edits and only persists sanitized markup after typing.
  const htmlTags = new Set('a article aside b blockquote br code dd div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img li main ol p pre s section small span strong sub sup table tbody td th thead tr u ul'.split(' '));
  function freeFragment(source) {
    const fragment = new DOMParser().parseFromString(source, 'text/html');
    const target = document.createDocumentFragment();
    function add(parent, node) {
      if (node.nodeType === 3) return parent.append(document.createTextNode(node.data));
      if (!htmlTags.has(node.localName)) return;
      const el = K.el(node.localName);
      for (const {name, value} of node.attributes) {
        if (name === 'style' && !/[()\\@]|url\s*\(/i.test(value.replace(/(?:rgba?|hsla?|min|max|clamp|calc|repeat|linear-gradient|radial-gradient)\([\w\s,.%+*/#-]*\)/gi, ''))) el.setAttribute(name, value);
        else if (['id', 'class', 'alt', 'title', 'width', 'height', 'rowspan', 'colspan', 'aria-label'].includes(name)) el.setAttribute(name, value);
        else if ((name === 'href' && el.localName === 'a') || (name === 'src' && el.localName === 'img')) {
          const safe = K.relative(value, name === 'href'); if (safe) el.setAttribute(name, safe);
        }
      }
      for (const child of node.childNodes) add(el, child);
      parent.append(el);
    }
    for (const child of fragment.body.childNodes) add(target, child);
    return target;
  }
  function buildSlide(model, i, patch) {
    const node = K.el('section', `slide ${model.layout}`);
    node.id = `slide-${i + 1}`; node.setAttribute('aria-label', model.title || `Slide ${i + 1}`);
    const text = (el, label, fn, multiline = false) => { if (patch) E.editable(el, label, fn, multiline); return el; };
    const list = (values, key) => {
      const ul = K.el('ul');
      values.forEach((value, j) => ul.append(text(K.el('li', '', value), `${key} ${j + 1}`, v => {
        values[j] = v; patch({[key]: [...values]});
      })));
      return ul;
    };
    if (model.layout === 'free') {
      const box = K.el('div', 'slide-free'); box.append(freeFragment(model.html));
      if (patch) {
        // Bind each leaf-sized text region to its exact DOM position. Do not
        // serialize the editor attributes or allow clipboard HTML.
        const selectors = 'h1,h2,h3,h4,h5,h6,p,li,span,td,th,div,code,pre,figcaption,a';
        for (const el of box.querySelectorAll(selectors)) {
          if (!el.textContent.trim() || el.querySelector(selectors)) continue;
          E.editable(el, el.textContent.trim().slice(0, 80), () => {
            const clone = box.cloneNode(true);
            for (const n of clone.querySelectorAll('[contenteditable]')) for (const attr of ['contenteditable', 'role', 'aria-label', 'aria-multiline']) n.removeAttribute(attr);
            patch({html: clone.innerHTML});
          });
        }
      }
      node.append(box); return node;
    }
    node.append(text(K.el('h2', '', model.title), 'Slide title', title => patch({title})));
    switch (model.layout) {
      case 'bullets': node.append(list(model.bullets, 'bullets')); break;
      case 'code': {
        const pre = K.el('pre');
        pre.append(text(K.el('code', '', model.code), 'Slide code', code => patch({code}), true));
        node.append(pre); break;
      }
      case 'image': {
        const img = K.el('img'); img.src = K.relative(model.image); img.alt = model.title;
        img.addEventListener('error', () => img.replaceWith(K.el('p', 'callout error', `Image not found: ${model.image}`)));
        node.append(img); break;
      }
      case 'two-column': {
        const row = K.el('div', 'slide-columns');
        for (const key of ['left', 'right']) {
          const value = model[key];
          row.append(Array.isArray(value) ? list(value, key) : text(K.el('p', '', value), `${key} column`, v => patch({[key]: v}), true));
        }
        node.append(row); break;
      }
    }
    return node;
  }

  let current = 0;
  function render(model, {host, runtime}) {
    const editable = Boolean(runtime?.saveFile && !runtime.page?.readOnly);
    const deck = K.el('div', 'deck slide-workspace'), stage = K.el('div', 'slide-stage');
    const rail = K.el('nav', 'slide-rail'); rail.setAttribute('aria-label', 'Slide thumbnails');
    const pages = K.el('div', 'slide-pages'), tools = K.el('div', 'toolbar');
    const notes = K.el('textarea', 'slide-notes'); notes.setAttribute('aria-label', 'Speaker notes'); notes.placeholder = 'Speaker notes'; notes.readOnly = !editable;
    const status = K.el('span', 'muted'); status.setAttribute('role', 'status');
    const ed = E.queue(runtime, status); ed.track('content.json', E.json(model));
    let mode = '', thumbTimer;
    const preview = K.el('aside', 'presenter-next'), previewNotes = K.el('p', 'presenter-notes');
    const counter = K.el('span', 'muted'); counter.setAttribute('aria-live', 'polite');
    const mutate = (action, next = current) => { model = change(model, {index: current, ...action}); schedule(); select(next); };
    const patch = fields => { model = change(model, {type: 'edit', index: current, fields}); schedule(); clearTimeout(thumbTimer); thumbTimer = setTimeout(paintRail, 200); };
    const schedule = () => ed.write('content.json', E.json(model));
    const button = (label, fn) => K.button(label, (...args) => {
      try { Promise.resolve(fn(...args)).catch(e => { status.textContent = e.message; }); } catch (e) { status.textContent = e.message; }
    });
    function paintRail() {
      rail.replaceChildren(...model.slides.map((slide, i) => {
        const b = button('', () => select(i)); b.setAttribute('aria-label', `${i + 1}. ${slide.title || 'Untitled slide'}`); b.setAttribute('aria-current', i === current ? 'page' : 'false');
        const thumb = K.el('div', 'slide-thumb'); thumb.inert = true;
        const thumbnail = buildSlide(slide, i); thumbnail.removeAttribute('id'); thumb.append(thumbnail);
        b.append(thumb, K.el('span', '', `${i + 1}. ${slide.title || 'Untitled slide'}`));
        if (editable) {
          b.draggable = true;
          b.addEventListener('dragstart', e => e.dataTransfer.setData('application/x-pizza-slide', String(i)));
          b.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-pizza-slide')) e.preventDefault(); });
          b.addEventListener('drop', e => { const from = e.dataTransfer.getData('application/x-pizza-slide'); if (from !== '') { e.preventDefault(); mutate({type: 'move', index: +from, to: i}, i); } });
        }
        return b;
      }));
    }
    const move = n => select(current + n);
    async function present(presenter = false) {
      mode = presenter ? 'presenter' : 'present'; select(current);
      if (deck.requestFullscreen && !document.fullscreenElement) {
        try { await deck.requestFullscreen(); } catch { status.textContent = 'Fullscreen unavailable; presenting inside this tab.'; }
      }
    }
    function exit() { mode = ''; if (document.fullscreenElement === deck) document.exitFullscreen().catch(() => {}); select(current); }
    const prev = button('← Previous', () => move(-1)), next = button('Next →', () => move(1));
    const operations = K.el('div', 'slide-operations');
    tools.append(prev, next, counter, button('Present', () => present()), button('Presenter view', () => present(true)), button('Exit presentation', exit), button('Print / PDF', () => window.print()), status);
    let layout;
    if (editable) {
      layout = K.el('select'); layout.setAttribute('aria-label', 'Slide layout');
      for (const name of layouts) { const option = K.el('option', '', name); option.value = name; layout.append(option); }
      layout.addEventListener('change', () => {
        const image = layout.value === 'image' ? prompt('Relative image path') : undefined;
        if (layout.value === 'image' && !image) { layout.value = model.slides[current].layout; return; }
        try { mutate({type: 'layout', layout: layout.value, image}); } catch (error) { status.textContent = error.message; layout.value = model.slides[current].layout; }
      });
      operations.append(button('+ Slide', () => mutate({type: 'add'}, current + 1)), button('Duplicate', () => mutate({type: 'duplicate'}, current + 1)),
        button('Move earlier', () => current > 0 && mutate({type: 'move', to: current - 1}, current - 1)),
        button('Move later', () => current + 1 < model.slides.length && mutate({type: 'move', to: current + 1}, current + 1)),
        button('Delete', () => model.slides.length > 1 && confirm('Delete this slide?') && mutate({type: 'delete'})), layout,
        button('Add bullet', () => { const slide = model.slides[current]; if (slide.layout === 'bullets') mutate({type: 'edit', fields: {bullets: [...slide.bullets, 'New point']}}); }),
        button('Save now', ed.retry));
      const theme = K.el('details', 'slide-theme'); theme.append(K.el('summary', '', 'Theme tweaks'));
      const defaults = {background: '#182137', foreground: '#ffffff', accent: '#c4d5ff'};
      const tweak = (key, input) => {
        const label = K.el('label', '', key + ' '); label.append(input); theme.append(label);
        input.addEventListener('input', () => { model.theme = {...model.theme, [key]: input.value}; themeCss(); schedule(); });
      };
      for (const key of themeColors) { const input = K.el('input'); input.type = 'color'; input.value = model.theme?.[key] ?? defaults[key]; tweak(key, input); }
      const font = K.el('select'); for (const family of fonts) font.append(K.el('option', '', family));
      font.value = model.theme?.font ?? fonts[0]; tweak('font', font); operations.append(theme);
    }
    notes.addEventListener('input', () => patch({notes: notes.value}));
    function themeCss() { for (const key of [...themeColors, 'font']) if (model.theme?.[key]) deck.style.setProperty(`--deck-${key}`, model.theme[key]); }
    function select(index) {
      current = Math.max(0, Math.min(model.slides.length - 1, index));
      const slide = model.slides[current], following = model.slides[current + 1];
      deck.dataset.mode = mode; pages.replaceChildren(buildSlide(slide, current, editable && !mode ? patch : undefined));
      notes.value = slide.notes ?? ''; previewNotes.textContent = slide.notes || 'No speaker notes.';
      preview.replaceChildren(K.el('h2', '', 'Up next'), following ? buildSlide(following, current + 1) : K.el('p', '', 'End of deck'), K.el('h2', '', 'Speaker notes'), previewNotes);
      if (layout) layout.value = slide.layout;
      counter.textContent = `${current + 1} / ${model.slides.length}`; prev.disabled = !current; next.disabled = !following;
      paintRail();
    }
    function keys(e) {
      if (e.altKey || e.metaKey || e.ctrlKey || K.inputTarget(e.target)) return;
      switch (e.key) {
        case 'ArrowLeft': case 'ArrowUp': case 'PageUp': move(-1); break;
        case 'ArrowRight': case 'ArrowDown': case 'PageDown': move(1); break;
        case ' ': move(e.shiftKey ? -1 : 1); break;
        case 'Home': select(0); break;
        case 'End': select(model.slides.length - 1); break;
        case 'Escape': if (!mode) return; exit(); break;
        default: return;
      }
      e.preventDefault();
    }
    const printable = K.el('div', 'slide-print');
    const print = () => printable.replaceChildren(...model.slides.map((slide, i) => buildSlide(slide, i)));
    const fullscreen = () => { if (!document.fullscreenElement && mode) { mode = ''; select(current); } };
    const api = {present, exit}; window.pizzaSlides = api;
    document.addEventListener('keydown', keys); document.addEventListener('fullscreenchange', fullscreen);
    window.addEventListener('beforeprint', print);
    stage.append(tools, operations, pages, notes, preview); deck.append(rail, stage, printable); host.replaceChildren(deck);
    themeCss(); select(current);
    return {get dirty() {return ed.dirty;}, external: ed.external, flush: () => !ed.dirty || ed.retry(), dispose() {
      ed.stop(); clearTimeout(thumbTimer); document.removeEventListener('keydown', keys); document.removeEventListener('fullscreenchange', fullscreen);
      window.removeEventListener('beforeprint', print); if (window.pizzaSlides === api) delete window.pizzaSlides;
    }};
  }

  if (typeof module === 'object') module.exports = {validate, change};
  else K.mount({file: 'content.json', parse: validate, render});
})();
