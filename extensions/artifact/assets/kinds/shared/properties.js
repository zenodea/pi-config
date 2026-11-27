(() => {
  'use strict';
  const preference = 'pizza.artifact.propertiesOpen';
  const quantity = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/i;
  // Opaque computed colors read more cleanly next to their swatch in hex.
  const compactColor = value => {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
    return rgb ? `#${rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, '0')).join('')}` : value;
  };
  const systemFonts = ['system-ui','-apple-system','Arial, sans-serif','Georgia, serif','Times New Roman, serif','Verdana, sans-serif','ui-monospace, monospace'];
  const gridCount = value => {
    if (!value || value === 'none' || value === 'subgrid') return '';
    const repeat = value.match(/^repeat\(\s*(\d+)\s*,/); if (repeat) return repeat[1];
    return String(value.replace(/\[[^\]]*\]/g, '').match(/(?:\([^)]*\)|[^\s(])+/g)?.length || '');
  };
  const make = (tag, name, cls) => { const el = document.createElement(tag); if (name) el.textContent = name; if (cls) el.className = cls; return el; };
  function create(root, stage, editor) {
    const panel = make('aside', '', 'pizza-editor-inspector'); panel.hidden = true; panel.setAttribute('aria-label', 'Element properties');
    panel.id = 'pizza-element-properties';
    const header = make('header'), title = make('h2', 'Properties'), close = make('button', '×');
    close.type = 'button'; close.setAttribute('aria-label', 'Close properties'); close.title = 'Close properties (Shift+P)';
    close.addEventListener('click', () => editor.toggleProperties());
    header.append(title, close); panel.append(header);
    (stage.parentElement ?? root).append(panel);
    let open = false;
    try { open = localStorage.getItem(preference) === 'true'; } catch { /* Storage may be disabled. */ }
    const fields = [];
    function section(name) {
      const details = make('details'), box = make('div', '', 'pizza-property-fields');
      details.open = name === 'Layout'; details.append(make('summary', name), box); panel.append(details); return box;
    }
    const commitStyle = (name, value) => {
      const normalized = value === '' ? null : value;
      if (normalized && (!CSS.supports(name, normalized) || /(?:url\s*\(|expression\s*\()/i.test(normalized))) return false;
      editor.style({[name]: normalized}); return true;
    };
    function add(box, label, {key, choices, read, apply, enabled, type = 'text', unit, swatch = false} = {}) {
      const row = make('label', '', 'pizza-property'); row.append(make('span', label));
      const field = make(choices ? 'select' : 'input');
      if (choices) field.append(...choices.map(choice => Array.isArray(choice) ? new Option(choice[0], choice[1]) : new Option(choice, choice)));
      else { field.type = type; field.autocomplete = 'off'; field.spellcheck = false; if (type === 'number') { field.min = 1; field.max = 256; field.step = 1; } }
      const control = make('span', '', 'pizza-property-value'); control.append(field); row.append(control); box.append(row);
      const suffix = unit !== undefined && make('span', '', 'pizza-property-unit');
      const preview = swatch && make('span', '', 'pizza-property-swatch');
      if (suffix) { suffix.setAttribute('aria-hidden', 'true'); control.append(suffix); }
      if (preview) { preview.setAttribute('aria-hidden', 'true'); control.prepend(preview); }
      let activeUnit = unit;
      const decorate = () => {
        if (suffix) {
          suffix.textContent = activeUnit;
          suffix.hidden = !activeUnit || quantity.exec(field.value.trim())?.[2] !== '';
          if (suffix.hidden) field.removeAttribute('aria-description');
          else field.setAttribute('aria-description', `Unit: ${activeUnit}`);
        }
        if (preview) { preview.style.color = ''; preview.style.color = field.value; }
      };
      fields.push({row, field, key, read, enabled, set(value) {
        const split = suffix && quantity.exec(value.trim());
        activeUnit = split ? split[2] : unit;
        field.value = split ? split[1] : preview ? compactColor(value) : value;
        decorate();
      }});
      field.addEventListener('change', () => {
        const text = field.value.trim();
        const value = suffix && quantity.exec(text)?.[2] === '' ? text + activeUnit : text;
        const accepted = apply ? apply(value) : commitStyle(key, value);
        field.setCustomValidity(accepted === false ? 'Enter a valid CSS value.' : '');
        if (accepted === false) field.reportValidity();
      });
      field.addEventListener('input', () => { field.setCustomValidity(''); decorate(); });
      field.addEventListener('keydown', e => { if (e.key === 'Enter' && field.tagName === 'INPUT') { e.preventDefault(); field.blur(); } });
    }
    const list = (box, entries) => { for (const [label, key, opts] of entries) add(box, label, {key, ...opts}); };
    const layout = section('Layout');
    const isStack = s => s.display.includes('flex'), isGrid = s => s.display.includes('grid');
    add(layout, 'Layout type', {choices: [['None', 'none'], ['Stack', 'flex'], ['Grid', 'grid']], read: s => isStack(s) ? 'flex' : isGrid(s) ? 'grid' : 'none', apply: value => editor.style(value === 'none' ? {display: 'block'} : value === 'grid' ? {display: 'grid', 'grid-template-columns': 'repeat(2, minmax(0, 1fr))'} : {display: 'flex', 'flex-direction': 'column'})});
    add(layout, 'Direction', {key: 'flex-direction', choices: ['row','column','row-reverse','column-reverse'], enabled: isStack});
    add(layout, 'Gap', {key: 'gap', unit: 'px', enabled: s => isStack(s) || isGrid(s)});
    add(layout, 'Justify', {key: 'justify-content', choices: ['normal','start','center','end','flex-start','flex-end','space-between','space-around','space-evenly','stretch'], enabled: s => isStack(s) || isGrid(s)});
    add(layout, 'Align', {key: 'align-items', choices: ['normal','stretch','start','center','end','flex-start','flex-end','baseline'], enabled: s => isStack(s) || isGrid(s)});
    add(layout, 'Wrap', {key: 'flex-wrap', choices: ['nowrap','wrap','wrap-reverse'], enabled: isStack});
    for (const dim of ['Columns','Rows']) {
      const key = `grid-template-${dim.toLowerCase()}`;
      add(layout, dim, {type: 'number', enabled: isGrid, read: (s, el) => gridCount(el.style.getPropertyValue(key) || s.getPropertyValue(key)), apply: value => {
        const n = Number(value);
        return value === '' ? commitStyle(key, '') : Number.isInteger(n) && n >= 1 && n <= 256 && commitStyle(key, `repeat(${n}, minmax(0, 1fr))`);
      }});
    }
    const size = section('Size');
    for (const dim of ['Width', 'Height']) {
      const key = dim.toLowerCase();
      add(size, dim, {key, unit: 'px'});
      add(size, `${dim} mode`, {choices: [['Fixed / auto',''],['Fill','100%'],['Hug','fit-content']], read: (s, el) => {
        const value = el.style.getPropertyValue(key); return ['100%', 'fit-content'].includes(value) ? value : '';
      }, apply: value => commitStyle(key, value)});
      list(size, [[`Min ${key}`,`min-${key}`, {unit: 'px'}],[`Max ${key}`,`max-${key}`, {unit: 'px'}]]);
    }
    for (const group of ['Padding','Margin']) list(section(group), ['Top','Right','Bottom','Left'].map(side => [side, `${group.toLowerCase()}-${side.toLowerCase()}`, {unit: 'px'}]));
    const type = section('Typography');
    add(type, 'Family', {key: 'font-family', choices: [['Custom / inherited',''], ...systemFonts], read: s => systemFonts.find(f => s.fontFamily.replaceAll('"', '') === f) ?? ''});
    list(type, [['Size','font-size',{unit:'px'}],['Weight','font-weight',{unit:''}],['Line height','line-height',{unit:''}],['Letter spacing','letter-spacing',{unit:'px'}],['Color','color',{swatch:true}]]);
    const appearance = section('Appearance');
    list(appearance, [['Fill','background-color',{swatch:true}],['Border width','border-width',{unit:'px'}],['Border color','border-color',{swatch:true}]]);
    add(appearance, 'Border style', {key: 'border-style', choices: ['none','solid','dashed','dotted','double','groove','ridge','inset','outset','hidden']});
    list(appearance, [['Radius','border-radius',{unit:'px'}],['Opacity','opacity',{unit:''}],['Shadow','box-shadow']]);
    let last;
    function render(state) {
      panel.hidden = !open || !state.element;
      if (panel.hidden) { last = null; return; }
      title.textContent = state.selection.length > 1 ? `Properties · ${state.selection.length} elements` : 'Properties';
      const s = state.element.ownerDocument.defaultView.getComputedStyle(state.element);
      for (const {row, field, key, read, enabled, set} of fields) {
        row.hidden = !!enabled && !enabled(s);
        field.disabled = !state.ready;
        if (state.element === last && field.matches(':focus')) continue;
        set(read ? read(s, state.element) : state.element.style.getPropertyValue(key) || s.getPropertyValue(key));
        field.setCustomValidity('');
      }
      last = state.element;
      editor.invalidateGeometry();
    }
    const stop = editor.registerPanel(render);
    return {
      toggle() {
        open = !open;
        try { localStorage.setItem(preference, String(open)); } catch { /* Keep the in-page preference. */ }
        render(editor.state); editor.invalidateGeometry();
        if (!panel.hidden) close.focus();
        return open;
      },
      dispose() { stop(); panel.remove(); },
    };
  }
  window.ArtifactEditProperties = Object.freeze({create});
})();
