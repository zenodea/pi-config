(() => {
  'use strict';
  const K = typeof module === 'object' ? require('../shared/common.js') : ArtifactPage;
  const minScale = .08, maxScale = 3;
  const clamp = (lo, n, hi) => Math.max(lo, Math.min(n, hi));
  const boardPath = file => typeof file === 'string' && /^boards\/.+\.html?$/i.test(file) && K.relative(file) === file.split('/').map(encodeURIComponent).join('/');
  function validate(source) {
    const data = K.object(K.json(source), 'content');
    K.string(data.title, 'title');
    const pages = new Set(), files = new Set();
    K.check(K.array(data.pages, 'pages'), 'pages', data.pages.length > 0, 'at least one page');
    K.each(data.pages, 'pages', (page, p) => {
      K.object(page, p); K.string(page.id, `${p}.id`); K.string(page.name, `${p}.name`);
      K.check(page.id, `${p}.id`, !pages.has(page.id), 'a unique page id'); pages.add(page.id);
    });
    K.each(data.boards, 'boards', (board, p) => {
      K.object(board, p); K.string(board.title, `${p}.title`);
      K.check(board.file, `${p}.file`, boardPath(board.file) && !files.has(board.file), 'a unique boards/*.html path'); files.add(board.file);
      K.check(board.page, `${p}.page`, pages.has(board.page), 'an existing page id');
      for (const key of ['x', 'y', 'w', 'h']) K.check(board[key], `${p}.${key}`, Number.isFinite(board[key]) && (!'wh'.includes(key) || board[key] > 0), 'a valid frame dimension');
    });
    K.each(data.notes, 'notes', (note, p) => {
      K.object(note, p); K.number(note.x, `${p}.x`); K.number(note.y, `${p}.y`);
      K.choice(note.kind, `${p}.kind`, ['title', 'text', 'sticky', 'rectangle', 'oval', 'line', 'arrow', 'pen', 'image']);
      if (note.page !== undefined) K.check(note.page, `${p}.page`, pages.has(note.page), 'an existing page id');
      if (['title', 'text', 'sticky'].includes(note.kind)) K.string(note.text, `${p}.text`);
      if (['rectangle', 'oval', 'line', 'arrow', 'image'].includes(note.kind) || note.w != null || note.h != null) for (const key of ['w', 'h']) K.check(note[key], `${p}.${key}`, Number.isFinite(note[key]) && note[key] > 0, 'a positive dimension');
      if (note.kind === 'image') K.check(note.src, `${p}.src`, typeof note.src === 'string' && note.src.startsWith('assets/') && K.relative(note.src), 'an asset in this artifact');
      if (note.kind === 'pen' || (['line','arrow'].includes(note.kind) && note.points !== undefined)) {
        K.check(K.array(note.points, `${p}.points`), `${p}.points`, note.points.length >= 2, 'two or more points');
        K.each(note.points, `${p}.points`, (point, q) => K.check(point, q, Array.isArray(point) && point.length === 2 && point.every(Number.isFinite), 'an [x, y] point'));
      }
    });
    return data;
  }
  function zoomAt(view, x, y, factor) {
    const scale = clamp(minScale, view.scale * factor, maxScale), ratio = scale / view.scale;
    return { x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio, scale };
  }
  function pointAt(view, x, y) { return [(x - view.x) / view.scale, (y - view.y) / view.scale]; }
  function fitView(boards, notes, width, height) {
    const items = boards.map(board => ({ ...board, y: board.y - 54, h: board.h + 54 }));
    items.push(...notes.map(noteBounds));
    if (!items.length) return { x: width / 2, y: height / 2, scale: 1 };
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const item of items) { left = Math.min(left, item.x); right = Math.max(right, item.x + item.w); top = Math.min(top, item.y); bottom = Math.max(bottom, item.y + item.h); }
    const scale = clamp(minScale, Math.min((width - 80) / Math.max(1, right - left), (height - 152) / Math.max(1, bottom - top)), 1);
    return { x: (width - (right + left) * scale) / 2, y: (height - (bottom + top) * scale) / 2, scale };
  }
  function rectangle(a, b, page) { return { kind: 'rectangle', page, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) }; }
  const presets = Object.freeze({ Phone: [390, 844], Tablet: [834, 1194], Desktop: [1440, 900], Square: [1080, 1080] });
  const colors = Object.freeze({ Yellow:'#ffe489', Peach:'#ffcaba', Pink:'#ffbadf', Purple:'#e2ccff', Blue:'#bee0ff', Mint:'#aef0d6', Green:'#daf19d', Gray:'#e9e6df' });
  const edges = (box, axis) => [box[axis], box[axis] + box[axis === 'x' ? 'w' : 'h']];
  function snapFrame(box, others, threshold, handle = '') {
    const frame = { ...box }, guides = [];
    for (const [axis, size, low, high] of [['x','w','w','e'], ['y','h','n','s']]) {
      const movingEdge = handle ? handle.includes(low) ? 0 : handle.includes(high) ? 1 : -1 : null;
      if (movingEdge === -1) continue;
      let nearest;
      for (const other of others) for (const at of edges(other, axis)) for (const [index, from] of edges(frame, axis).entries()) {
        if (movingEdge !== null && index !== movingEdge) continue;
        const delta = at - from;
        if (Math.abs(delta) > threshold || (nearest && Math.abs(delta) >= Math.abs(nearest.delta))) continue;
        if (movingEdge !== null && frame[size] + (index ? delta : -delta) < 24) continue;
        nearest = { at, delta, other };
      }
      if (!nearest) continue;
      const { delta, at, other } = nearest;
      if (movingEdge !== 1) frame[axis] += delta;
      if (movingEdge !== null) frame[size] += movingEdge ? delta : -delta;
      const across = axis === 'x' ? 'y' : 'x';
      const a = edges(frame, across), b = edges(other, across);
      guides.push({ axis, at, start: Math.min(a[0], b[0]), end: Math.max(a[1], b[1]) });
    }
    return { frame, guides };
  }
  function resizeBox(box, dx, dy, handle, minimum = 24) {
    if (!handle) return { ...box, x: box.x + dx, y: box.y + dy };
    const frame = { ...box };
    if (handle.includes('w')) { const delta = Math.min(dx, box.w - minimum); frame.x += delta; frame.w -= delta; }
    if (handle.includes('e')) frame.w = Math.max(minimum, box.w + dx);
    if (handle.includes('n')) { const delta = Math.min(dy, box.h - minimum); frame.y += delta; frame.h -= delta; }
    if (handle.includes('s')) frame.h = Math.max(minimum, box.h + dy);
    return frame;
  }
  function pathBounds(points) {
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const [x,y] of points) { l = Math.min(l,x); t = Math.min(t,y); r = Math.max(r,x); b = Math.max(b,y); }
    return { x:l, y:t, w:Math.max(4,r-l), h:Math.max(4,b-t) };
  }
  function noteBounds(note) {
    if (note.w != null) return { x:note.x, y:note.y, w:note.w, h:note.h };
    if (note.kind === 'pen') { const b = pathBounds(note.points); return { ...b, x:note.x+b.x, y:note.y+b.y }; }
    return { x:note.x,y:note.y,w:note.kind === 'title' ? 520 : note.kind === 'text' ? 220 : 180,h:note.kind === 'sticky' ? 140 : 64 };
  }
  const pageForNote = (model, note) => note.page ?? model.pages[0].id;
  function updateContent(model, { type, id, file, value }) {
    const page = model.pages.find(item => item.id === id);
    const board = model.boards.find(item => item.file === file);
    switch (type) {
      case 'add-page': model.pages.push(value); break;
      case 'rename-page': if (page) page.name = value; break;
      case 'delete-page':
        if (!page || model.pages.length <= 1) return false;
        model.notes = model.notes.filter(note => pageForNote(model, note) !== id);
        model.boards = model.boards.filter(board => board.page !== id);
        model.pages = model.pages.filter(item => item !== page); break;
      case 'add-board': model.boards.push(value); break;
      case 'edit-board': if (board) Object.assign(board, value); break;
      case 'delete-board': if (board) model.boards = model.boards.filter(item => item !== board); break;
      case 'order-board': {
        if (!board) return false;
        const index = model.boards.indexOf(board); model.boards.splice(index, 1);
        if (value === 'front') model.boards.push(board); else model.boards.unshift(board);
        break;
      }
      case 'add-note': model.notes.push(value); break;
      case 'edit-note': if (model.notes[id]) Object.assign(model.notes[id], value); break;
      case 'delete-note': if (model.notes[id]) model.notes.splice(id, 1); break;
      default: throw new Error(`Unknown canvas change: ${type}`);
    }
    return true;
  }
  function tweakControls(source) {
    const result = Object.create(null);
    for (const [name, spec] of Object.entries(source || {})) {
      if (!/^[\w-]{1,60}$/.test(name) || !spec || typeof spec !== 'object') continue;
      const options = Array.isArray(spec.options) ? spec.options.filter(o => typeof o === 'string').slice(0,100) : [];
      const d = spec.default, type = spec.type;
      if (type === 'boolean') result[name] = { type, default: Boolean(d) };
      if (type === 'color') result[name] = { type, default: /^#[\da-f]{6}$/i.test(d) ? d : '#d97757' };
      if (type === 'text') result[name] = { type, default: typeof d === 'string' ? d : '' };
      if (type === 'enum' && options.length) result[name] = { type, options, default: options.includes(d) ? d : options[0] };
      if (type === 'range' || type === 'number') {
        const min = Number.isFinite(spec.min) ? spec.min : 0, max = Number.isFinite(spec.max) && spec.max > min ? spec.max : Math.max(min + 1, 100);
        result[name] = { type, min, max, step: Number.isFinite(spec.step) && spec.step > 0 ? spec.step : 1, default: clamp(min, Number.isFinite(d) ? d : min, max) };
      }
    }
    return result;
  }
  const canvasModel = { validate, zoomAt, pointAt, fitView, rectangle, boardPath, presets, snapFrame, resizeBox, noteBounds, updateContent, tweakControls };
  if (typeof module === 'object') { module.exports = canvasModel; return; }

  const runtime = window.pizza;
  const editable = Boolean(runtime && !runtime.page.readOnly);
  const host = document.getElementById('content');
  const { el, svg } = K;
  const encoded = path => path.split('/').map(encodeURIComponent).join('/');
  const assetRoot = runtime?.page.base || './';
  const boardURL = file => assetRoot + encoded(file) + '?b=1';
  const textKinds = ['title','sticky','text'];
  const shapeKinds = ['rectangle','oval','line','arrow'];
  const shortcuts = [ ['select','Select','V'], ['pan','Hand','H'], ['text','Text','T'], ['frame','Frame','F'], ['sticky','Sticky note','S'], ['pen','Pen','P'], ['shape','Shapes','R'] ];
  const arrowKeys = { ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1] };
  const handleNames = { nw:'top left', n:'top', ne:'top right', e:'right', se:'bottom right', s:'bottom', sw:'bottom left', w:'left' };
  const handles = Object.keys(handleNames);
  const px = n => `${n}px`;
  const blank = '<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Artboard</title><body style="margin:0;background:#fff"></body></html>\n';
  const button = (label, fn, attrs) => K.button(label, event => {
    try { Promise.resolve(fn(event)).catch(e => flash(e.message)); } catch (e) { flash(e.message); }
  }, attrs);
  const ui = (tag, cls, text) => { const node = el(tag, cls, text); node.dataset.pizzaUi = ''; return node; };
  const viewport = el('div', 'canvas-viewport'); viewport.tabIndex = 0; viewport.setAttribute('aria-label','Artboards; arrow keys pan, plus and minus zoom');
  const world = el('div','canvas-world'), guidesLayer = ui('div','canvas-snap'); viewport.append(world, guidesLayer);
  const navigator = ui('nav','canvas-pages'); navigator.setAttribute('aria-label','Canvas pages and views');
  const pageMenu = ui('details','canvas-menu'); const pageName = ui('summary'); const pageChoices = ui('div','canvas-popup'); pageMenu.append(pageName,pageChoices);
  const allButton = button('Canvas', () => setFocus(null), { 'aria-label':'Canvas view' });
  const oneButton = button('Focused', () => setFocus(boardSelected() || pageBoards()[0]), { 'aria-label':'Focused view' });
  const prev = button('←', () => step(-1), { 'aria-label':'Previous artboard' });
  const next = button('→', () => step(1), { 'aria-label':'Next artboard' });
  navigator.append(pageMenu, allButton, oneButton, prev, next);
  const standalone = ui('div','canvas-controls'), readout = el('output');
  standalone.append(button('−', () => zoomBy(1/1.2), {'aria-label':'Zoom out'}),readout,button('+', () => zoomBy(1.2), {'aria-label':'Zoom in'}),button('Fit',fit),button('Tweaks', () => showTweaks(tweaksPanel === localTweaks ? null : localTweaks)),button('▷ Play',() => play()));
  standalone.hidden = window.parent !== window;
  const localTweaks = ui('aside','canvas-properties canvas-local-tweaks'); localTweaks.hidden = true;
  const palette = ui('div','canvas-palette'), tools = ui('div','canvas-tools'), options = ui('div','canvas-tool-options');
  tools.setAttribute('role','group'); tools.setAttribute('aria-label','Canvas tools'); palette.append(options,tools);
  const inspector = ui('aside','canvas-properties'); inspector.setAttribute('aria-label','Selection actions');
  const message = ui('div','canvas-message'); message.setAttribute('role','status');
  const empty = ui('p','canvas-empty',editable ? 'This page is empty. Use Frame to create an artboard.' : 'This page has no artboards.');
  const printer = ui('div','canvas-print');
  const imagePicker = ui('input'); imagePicker.type = 'file'; imagePicker.accept = 'image/png,image/jpeg,image/gif,image/webp,image/avif'; imagePicker.hidden = true;
  host.replaceChildren(viewport,empty,navigator,standalone,palette,inspector,localTweaks,message,printer,imagePicker);

  const nodes = new Map(), noteNodes = new Map(), cameras = new Map(), sources = new Map(), pendingFiles = new Map();
  let model, activePage, selected, focused, live, tool = 'select', shape = 'rectangle', textMode = 'text', stickyColor = 'Yellow', stickySize = 180;
  let view = { x:0,y:0,scale:1 }, gesture, preview, space = false, dirty = false, saving, saveTimer, messageTimer, expectedLocal = 0, loadTicket = 0;
  let tweaksPanel, tweaksTicket = 0, lastCursor, editComment = false, modelVersion, baselineSource;
  const embedded = window.parent !== window;
  const emit = (type, detail) => window.dispatchEvent(new CustomEvent(`pizza:${type}`, { detail }));
  const pageBoards = () => model?.boards.filter(board => board.page === activePage) || [];
  const pageNotes = () => model?.notes.filter(note => pageForNote(model,note) === activePage) || [];
  const boardSelected = () => selected && model?.boards.includes(selected) ? selected : null;
  const targetBoard = () => boardSelected() || focused || pageBoards().find(b => b.interactive);
  function flash(text) { clearTimeout(messageTimer); message.textContent = text; messageTimer = setTimeout(() => { message.textContent = ''; },6000); }
  function place(node, box) {
    Object.assign(node.style,{ left:px(box.x), top:px(box.y), width:px(box.w), height:px(box.h) });
  }
  function geometry() {
    world.style.transform = guidesLayer.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.scale})`;
    const gap = Math.max(10,view.scale*24);
    viewport.style.backgroundPosition = `${view.x%gap}px ${view.y%gap}px`;
    viewport.style.backgroundSize = `${gap}px ${gap}px`;
    readout.value = `${Math.round(view.scale*100)}%`;
    emit('geometry',{zoom:view.scale});
  }
  const canvasState = () => ({ playing: Boolean(live), canPlay: Boolean(live || targetBoard()?.interactive), selected: boardSelected()?.file });
  function state() { emit('canvas-state',canvasState()); }
  function fit() {
    if (!model || !viewport.clientWidth || !viewport.clientHeight) return;
    view = focused ? fitView([{ ...focused,x:focused.x,y:focused.y }],[],viewport.clientWidth,viewport.clientHeight)
      : fitView(pageBoards(),pageNotes(),viewport.clientWidth,viewport.clientHeight);
    geometry();
  }
  function zoomBy(f,x=viewport.clientWidth/2,y=viewport.clientHeight/2) { view=zoomAt(view,x,y,f); geometry(); }
  const coords = e => { const r=viewport.getBoundingClientRect(); return [e.clientX-r.left,e.clientY-r.top]; };
  const boardAtCenter = () => pointAt(view,viewport.clientWidth/2,viewport.clientHeight/2);
  function mutate(command, { repaint = true } = {}) {
    if (!editable || !updateContent(model,command)) return false;
    dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush,2000);
    if (repaint) render();
    return true;
  }
  const editBoard = (board,value,options) => mutate({type:'edit-board',file:board.file,value},options);
  const editNote = (note,value,options) => mutate({type:'edit-note',id:model.notes.indexOf(note),value},options);
  async function flush() {
    clearTimeout(saveTimer);
    if (saving) { const ok = await saving; if (!ok) return false; }
    if (!dirty) return true;
    const files = Object.fromEntries(pendingFiles), raw = JSON.stringify(model,null,2)+'\n';
    const write = version => Object.keys(files).length ? runtime.saveFiles({'content.json':raw,...files},{version}) : runtime.saveFile('content.json',raw,{version});
    dirty = false; pendingFiles.clear();
    saving = (async () => {
      try {
        let result;
        try { result=await write(modelVersion); }
        catch(e) {
          if(e.status!==409) throw e;
          const latest=await runtime.versions.list();
          const version=latest.at(-1)?.n;
          if(!version||await runtime.readFile('content.json',{version})!==baselineSource)throw e;
          result=await write(version);
        }
        modelVersion=result.version;baselineSource=raw;
        expectedLocal = Math.max(expectedLocal,result.version); return true;
      } catch (e) {
        dirty = true; for (const [name,source] of Object.entries(files)) if (!pendingFiles.has(name)) pendingFiles.set(name,source);
        flash(`Not saved: ${e.message}`); return false;
      } finally { saving = undefined; if (!dirty) render(); }
    })();
    return await saving;
  }
  if (editable) window.addEventListener('beforeunload',e => { if (dirty || saving) { e.preventDefault(); e.returnValue = true; } });
  const uuid = () => crypto.randomUUID();
  const promptName = (label, value='') => prompt(label,value)?.trim();
  function switchPage(id) {
    if (!model.pages.some(p=>p.id===id) || id===activePage) return;
    if (!focused) cameras.set(activePage,view);
    stopPlay(); focused=selected=null;emit('clear-element');
    activePage=id; render();
    if (cameras.has(id)) { view=cameras.get(id); geometry(); } else fit();
  }
  function pagesUI() {
    const current = model.pages.findIndex(p=>p.id===activePage);
    pageName.textContent = `${current+1} · ${model.pages[current].name}`;
    pageChoices.replaceChildren(...model.pages.map((p,i) => button(`${i+1} · ${p.name}`, () => { pageMenu.open=false; switchPage(p.id); }, {'aria-current':p.id===activePage?'page':'false'})));
    if (editable) pageChoices.append(el('hr'),
      button('Add page', () => {
        pageMenu.open=false; const name=promptName('Page name',`Page ${model.pages.length+1}`);
        if (name) { const id=uuid(); mutate({type:'add-page',value:{id,name}}); switchPage(id); }
      }),
      button('Rename page', () => { pageMenu.open=false; const name=promptName('Page name',model.pages[current].name); if(name) mutate({type:'rename-page',id:activePage,value:name}); }),
      button('Delete page', () => {
        pageMenu.open=false;
        if (!confirm(`Delete “${model.pages[current].name}” and its artboards and notes?`)) return;
        const id=activePage; switchPage(model.pages[current===0?1:current-1].id); mutate({type:'delete-page',id});
      }, model.pages.length === 1 ? {disabled:''} : {}));
    pageChoices.append(el('hr'),button('Print or save page as PDF', () => { pageMenu.open=false; return printBoards(pageBoards(),pageNotes()); }));
    allButton.setAttribute('aria-pressed',!focused); oneButton.setAttribute('aria-pressed',Boolean(focused)); oneButton.disabled=!pageBoards().length;
    const index=pageBoards().indexOf(focused); prev.hidden=next.hidden=!focused; prev.disabled=index<=0; next.disabled=index>=pageBoards().length-1;
  }
  navigator.addEventListener('keydown',e=>{ if(e.key==='Escape'&&pageMenu.open){pageMenu.open=false;pageName.focus();e.stopPropagation();} });
  function setFocus(board) {
    if (board === focused || (board && !pageBoards().includes(board))) return;
    emit('clear-element');
    if (!focused) cameras.set(activePage,view);
    if (live && board && live!==board) startPlay(board); else if (!board) stopPlay();
    focused=board || null; selected=board || null; setTool('select'); render();
    if (!board && cameras.has(activePage)) { view=cameras.get(activePage); geometry(); } else fit();
  }
  function step(delta) { const list=pageBoards(), board=list[list.indexOf(focused)+delta]; if (board) setFocus(board); }
  function reveal(file) {
    const board=model?.boards.find(b=>b.file===file); if (!board) return false;
    switchPage(board.page); if (focused) setFocus(board); else {
      choose(board); view=fitView([board],[],viewport.clientWidth,viewport.clientHeight); geometry();
    }
    return true;
  }
  function choose(item) {
    if (selected === item) return;
    selected=item; decorateSelection(); renderInspector(); updateTweaks(); state();
  }
  function addBoard(box, name='Artboard', source=blank, from) {
    if (!editable) return;
    const dir=from?.file.slice(0,from.file.lastIndexOf('/')+1) || 'boards/';
    const file=`${dir}${uuid()}.html`;
    const board={ ...from,...box,file,title:name,page:activePage };
    pendingFiles.set(file,source); sources.set(file,Promise.resolve(source));
    selected=board; setTool('select'); mutate({type:'add-board',value:board});
  }
  async function duplicateBoard(board) {
    const source=await readBoard(board); if (board.page !== activePage) return;
    addBoard({x:board.x+board.w+42,y:board.y,w:board.w,h:board.h},`${board.title} copy`,source,structuredClone(board));
    if (focused) setFocus(selected); else { view=fitView([selected],[],viewport.clientWidth,viewport.clientHeight); geometry(); }
  }
  function deleteSelected() {
    if (!editable || !selected) return;
    const board=boardSelected(), wasFocused=focused===selected, item=selected;
    if (board && !confirm(`Delete artboard “${board.title}”?`)) return;
    selected=null;
    if (wasFocused) { focused=null; stopPlay(); }
    mutate(board?{type:'delete-board',file:board.file}:{type:'delete-note',id:model.notes.indexOf(item)});
    if (wasFocused) fit();
  }
  const toolsByName = K.toolStrip(tools, {items: shortcuts, use: setTool, makeButton: button,
    enabled: key => editable || ['select','pan'].includes(key)});
  const fileButton = button('Image',()=>imagePicker.click(),{title:'Insert image (or paste or drop one)'}); fileButton.disabled=!editable; tools.append(fileButton);
  function setTool(name, announce=true) {
    if (!toolsByName.has(name) || !editable&&!['select','pan'].includes(name)) return;
    tool=name; viewport.dataset.tool=name;
    toolsByName.select(name);
    options.replaceChildren(); options.hidden=false;
    if (name==='frame') {
      options.append(el('span','', 'Drag to size or choose:'));
      for (const [preset,[w,h]] of Object.entries(presets)) options.append(button(preset,()=>{
        const [x,y]=boardAtCenter(); addBoard({x:Math.round(x-w/2),y:Math.round(y-h/2),w,h},preset);
      },{title:`${preset}: ${w} × ${h}`}));
    } else if (name==='shape') for (const kind of shapeKinds) options.append(button(kind[0].toUpperCase()+kind.slice(1),()=>{shape=kind;setTool(name,false);},{'aria-pressed':shape===kind}));
    else if (name==='text') options.append(button('Text',()=>{textMode='text';setTool(name,false);},{'aria-pressed':textMode==='text'}),button('Title note',()=>{textMode='title';setTool(name,false);},{'aria-pressed':textMode==='title'}));
    else if (name==='sticky') options.append(selectField('Colour',Object.keys(colors),stickyColor,v=>stickyColor=v),selectField('Size',['120','180','260'],String(stickySize),v=>stickySize=Number(v)));
    else options.hidden=true;
    if (announce) emit('tool',tool);
  }

  function setFrameSource(frame,board) {
    const n=Math.max(modelVersion||0,expectedLocal,runtime?.artifact.version||0);
    if(n)frame.dataset.pizzaBoardVersion=n;
    frame.src=runtime && !runtime.page.readOnly && n ? `${runtime.page.current}v/${n}/${encoded(board.file)}?b=1` : boardURL(board.file);
  }
  function makeFrame(board, node) {
    const frame=el('iframe'); frame.title=board.title; frame.sandbox='allow-same-origin'; frame.dataset.pizzaBoard=board.file;
    frame.addEventListener('load',()=>{
      let doc; try { doc=frame.contentDocument; } catch { return; }
      if (!doc?.documentElement || doc.URL==='about:blank') return;
      doc.addEventListener('pointerdown',e=>{ if(tool==='select' || editComment){choose(board);if(space||e.button===1)space=false;} },true);
      doc.addEventListener('click',e=>{ if(e.target.closest?.('a,button,input,select,textarea')) e.preventDefault(); });
      doc.addEventListener('submit',e=>e.preventDefault());
      doc.addEventListener('keydown',e=>keys(e, true));
      doc.addEventListener('keyup',releaseSpace);
      doc.addEventListener('paste',paste);
      updateStaticVars({frame},valuesFor(board,readControls(doc)));
      doc.addEventListener('wheel',e=>{
        // Over a board the canvas still pans and zooms, unless a playing board can scroll that way itself.
        const scroller=doc.scrollingElement,dx=e.deltaX,dy=e.deltaY;
        const canScroll=!!live&&scroller&&(dy<0&&scroller.scrollTop>0||dy>0&&scroller.scrollTop+scroller.clientHeight<scroller.scrollHeight||dx<0&&scroller.scrollLeft>0||dx>0&&scroller.scrollLeft+scroller.clientWidth<scroller.scrollWidth);
        if(!(e.ctrlKey||e.metaKey)&&canScroll)return;
        e.preventDefault();const rect=frame.getBoundingClientRect();wheel(e,coords({clientX:rect.left+e.clientX*view.scale,clientY:rect.top+e.clientY*view.scale}));
      },{passive:false});
      emit('board-load',{frame,file:board.file});
    });
    if (pendingFiles.has(board.file)) frame.srcdoc=pendingFiles.get(board.file); else setFrameSource(frame,board);
    node.prepend(frame); return frame;
  }
  function boardNode(board) {
    const node = el('section','canvas-board'), overlay=ui('div','canvas-layout');
    const caption = ui('div','canvas-caption'), title = button(board.title,()=>choose(board)); title.className='canvas-board-name';
    title.addEventListener('pointerdown',e=>beginItem(e,board)); title.addEventListener('dblclick',()=>renameBoard(board));
    title.addEventListener('keydown',e=>nudge(e,board));
    const badge=ui('span','canvas-interactive','▶'); badge.title='Interactive artboard'; badge.setAttribute('aria-label','Interactive artboard');
    const focusButton=button('↗',()=>setFocus(board),{'aria-label':`Focus ${board.title}`,title:'Open focused'});
    const downloadMenu=ui('details','canvas-menu canvas-download'), summary=ui('summary','','↓');
    summary.setAttribute('aria-label',`Download or print ${board.title}`); summary.title='Download or print';
    const dropdown=ui('div','canvas-popup'); downloadMenu.append(summary,dropdown);
    dropdown.append(button('Download board as HTML',()=>{downloadMenu.open=false;return downloadBoard(board);}),button('Print or save as PDF',()=>{downloadMenu.open=false;return printBoards([board]);}));
    caption.append(title,badge,focusButton,downloadMenu); node.append(overlay,caption);
    const info={node,overlay,title,badge,focusButton,summary,handles:attachHandles(node,board)};
    info.frame=makeFrame(board,node); return info;
  }
  function attachHandles(node,item) {
    if (!editable) return [];
    return handles.map(handle=>{
      const control=button('',()=>{},{class:`canvas-handle ${handle}`,title:`Resize ${handleNames[handle]}`,'aria-label':`Resize ${handleNames[handle]}`});
      control.addEventListener('pointerdown',e=>beginItem(e,item,handle)); control.addEventListener('keydown',e=>nudge(e,item,handle));
      node.append(control); return control;
    });
  }
  function layoutGuides(info,board) {
    const g=board.guides || {}, key=JSON.stringify([g,board.w,board.h]);
    if (info.guidesKey===key) return;
    info.guidesKey=key; info.overlay.replaceChildren();
    for (const [key,dimension,axis] of [['columns',board.w,'x'],['rows',board.h,'y']]) {
      const group=g[key]; if (!group?.count) continue;
      const count=clamp(1,Math.floor(group.count),100), margin=clamp(0,Number(group.margin)||0,dimension/2), gutter=clamp(0,Number(group.gutter)||0,dimension/count);
      const size=(dimension-2*margin-(count-1)*gutter)/count; if(size<=0) continue;
      for(let i=0;i<count;i++) {
        const band=el('i',`layout-band ${axis}`); const position=px(margin+i*(size+gutter));
        if(axis==='x') {band.style.left=position;band.style.width=px(size);} else {band.style.top=position;band.style.height=px(size);}
        info.overlay.append(band);
      }
    }
    info.overlay.style.setProperty('--layout-grid',px(Math.max(4,Number(g.grid)||24)));
    info.overlay.classList.toggle('grid',Number(g.grid)>0);
  }
  function updateBoardNode(info,board,z) {
    place(info.node,board); info.node.style.zIndex=z;
    info.title.textContent=board.title; info.frame.title=board.title; info.badge.hidden=!board.interactive;
    info.focusButton.setAttribute('aria-label',`Focus ${board.title}`); info.summary.setAttribute('aria-label',`Download or print ${board.title}`);
    info.node.hidden=Boolean(focused && board!==focused); layoutGuides(info,board);
    if (info.frame.hasAttribute('srcdoc') && !pendingFiles.has(board.file) && !saving && !info.playFrame) { setFrameSource(info.frame,board); info.frame.removeAttribute('srcdoc'); }
  }
  function noteBody(note) {
    if (textKinds.includes(note.kind)) {
      const text=el('div','canvas-note-text',note.text);
      if (note.kind==='sticky') text.style.background=colors[note.color] || colors.Yellow;
      else if (/^#[\da-f]{6}$/i.test(note.color)) text.style.color=note.color;
      if (Number.isFinite(note.fontSize)) text.style.fontSize=px(clamp(10,note.fontSize,120));
      return text;
    }
    if (note.kind==='image') {
      const image=el('img'); image.src=assetRoot+encoded(note.src); image.alt=note.text || 'Canvas image'; image.draggable=false;
      return image;
    }
    const {w,h}=noteBounds(note), color=/^#[\da-f]{6}$/i.test(note.color) ? note.color : 'var(--canvas-accent)';
    const node=svg('svg',{width:'100%',height:'100%',viewBox:`0 0 ${w} ${h}`,'aria-hidden':'true'});
    const attrs={fill:'none',stroke:color,'stroke-width':clamp(1,Number(note.stroke)||3,25),'stroke-linecap':'round','stroke-linejoin':'round'};
    if(note.kind==='rectangle') node.append(svg('rect',{...attrs,x:1,y:1,width:Math.max(1,w-2),height:Math.max(1,h-2),rx:2}));
    else if(note.kind==='oval') node.append(svg('ellipse',{...attrs,cx:w/2,cy:h/2,rx:Math.max(1,w/2-1),ry:Math.max(1,h/2-1)}));
    else {
      let points=note.points;
      if(note.kind==='pen'&&!note.w) {const b=pathBounds(points);points=points.map(([x,y])=>[x-b.x,y-b.y]);}
      if (!points?.length) points=[[0,0],[w,h]];
      node.append(svg('polyline',{...attrs,points:points.map(pair=>pair.join(',')).join(' ')}));
      if(note.kind==='arrow') {
        const [[x,y],[a,b]]=points.slice(-2), angle=Math.atan2(b-y,a-x), len=Math.min(22,Math.hypot(b-y,a-x)/3+3);
        node.append(svg('polyline',{...attrs,points:[[-.54,0],[0,1],[.54,0]].map(([d,tip])=>tip?`${a},${b}`:`${a-len*Math.cos(angle+d)},${b-len*Math.sin(angle+d)}`).join(' ')}));
      }
    }
    return node;
  }
  function noteNode(note, draft=false) {
    const node=el('div',`canvas-note ${note.kind}${draft?' draft':''}`);
    if (!draft) {
      node.tabIndex=0;
      node.setAttribute('aria-label',`${note.kind}: ${note.text?.slice(0,70) || ''}`);
      node.addEventListener('pointerdown',e=>beginItem(e,note));
      node.addEventListener('dblclick',()=>{
        if(textKinds.includes(note.kind)&&editable){const text=promptName('Note text',note.text);if(text) editNote(note,{text});}
      });
      node.addEventListener('keydown',e=>{if(e.target===node) nudge(e,note);});
      node.addEventListener('focus',()=>choose(note));
    }
    const content=el('div','canvas-note-content'); content.append(noteBody(note)); node.append(content);
    place(node,noteBounds(note));
    return {node,content,handles:draft ? [] : attachHandles(node,note),key:JSON.stringify(note)};
  }
  function updateNoteNode(info,note,z) {
    place(info.node,noteBounds(note)); info.node.style.zIndex=z; info.node.hidden=Boolean(focused);
    const key=JSON.stringify(note);
    if (info.key!==key) { info.content.replaceChildren(noteBody(note)); info.key=key; }
  }
  function decorateSelection() {
    for (const [item,info] of [...nodes,...noteNodes]) {
      info.node.classList.toggle('selected',item===selected);
      for(const handle of info.handles) handle.hidden=item!==selected||Boolean(live);
    }
  }
  function render() {
    if (!model) return;
    const boards=pageBoards(), notes=pageNotes(), items=new Set([...boards,...notes]);
    for (const map of [nodes,noteNodes]) for (const [item,info] of map) if (!items.has(item)) { info.node.remove(); map.delete(item); }
    boards.forEach((board,z)=>{
      if(!nodes.has(board)){const info=boardNode(board);nodes.set(board,info);world.append(info.node);}
      updateBoardNode(nodes.get(board),board,z+1);
    });
    notes.forEach((note,z)=>{
      if(!noteNodes.has(note)){const info=noteNode(note);noteNodes.set(note,info);world.append(info.node);}
      updateNoteNode(noteNodes.get(note),note,boards.length+z+1);
    });
    empty.hidden=items.size!==0; viewport.classList.toggle('focused',Boolean(focused));
    pagesUI(); decorateSelection(); renderInspector(); updateTweaks(); state(); geometry();
  }
  function selectField(name,values,current,change) {
    const label=ui('label','canvas-field',name), field=el('select'); field.setAttribute('aria-label',name);
    for(const value of values) field.append(new Option(value,value)); field.value=current;
    field.addEventListener('change',()=>change(field.value));label.append(field);return label;
  }
  function field(parent,name,type,value,change,options={}) {
    const label=(parent.ownerDocument || document).createElement('label'), input=label.ownerDocument.createElement('input');
    label.className='canvas-field'; label.append(name,input); input.type=type; input.value=value ?? '';
    for(const [name,value] of Object.entries(options)) input[name]=value;
    if(type==='checkbox') input.checked=Boolean(value);
    input.addEventListener(type==='range'?'input':'change',()=>change(type==='checkbox'?input.checked:type==='number'||type==='range'?input.valueAsNumber:input.value));
    parent.append(label); return input;
  }
  function renameBoard(board) {
    if (!editable) return;
    const name=promptName('Artboard name',board.title); if(name) editBoard(board,{title:name});
  }
  function renderInspector() {
    inspector.hidden=!selected || !editable || Boolean(live) || Boolean(focused);
    inspector.replaceChildren(); if(inspector.hidden) return;
    const board=boardSelected(), item=selected;
    inspector.append(el('h2','',board?'Artboard':item.kind[0].toUpperCase()+item.kind.slice(1)));
    const toolbar=ui('div','canvas-item-actions'); inspector.append(toolbar);
    if(board) {
      toolbar.append(button('Rename',()=>renameBoard(board)),button('Duplicate',()=>duplicateBoard(board)),button('Bring front',()=>mutate({type:'order-board',file:board.file,value:'front'})),button('Send back',()=>mutate({type:'order-board',file:board.file,value:'back'})));
      const names=model.pages.map((p,i)=>`${i+1} · ${p.name}`);
      inspector.append(selectField('Page',names,names[model.pages.findIndex(p=>p.id===board.page)],value=>{
        const id=model.pages[names.indexOf(value)].id; editBoard(board,{page:id}); switchPage(id); choose(board);
      }));
      field(inspector,'Interactive','checkbox',board.interactive,v=>{editBoard(board,{interactive:v});if(!v&&live===board)stopPlay();});
      const details=ui('details','canvas-guide-editor'), title=ui('summary','','Layout guides');details.append(title); inspector.append(details);
      const g=board.guides||{};
      for (const [key,label] of [['columns','Columns'],['rows','Rows']]) {
        const group=g[key]||{}, set=(prop,value)=>{
          if(!Number.isFinite(value)) return;
          editBoard(board,{guides:{...board.guides,[key]:{...board.guides?.[key],[prop]:value}}},{repaint:false});
          layoutGuides(nodes.get(board),board); geometry();
        };
        field(details,label,'number',group.count||0,v=>set('count',clamp(0,v,100)),{min:0,max:100});
        field(details,`${label} gutter`,'number',group.gutter??16,v=>set('gutter',Math.max(0,v)),{min:0});
        field(details,`${label} margin`,'number',group.margin??24,v=>set('margin',Math.max(0,v)),{min:0});
      }
      field(details,'Grid size (0 hides)','number',g.grid||0,v=>{
        if(Number.isFinite(v)){editBoard(board,{guides:{...board.guides,grid:Math.max(0,v)}},{repaint:false});layoutGuides(nodes.get(board),board);geometry();}
      },{min:0});
    } else {
      const refresh=value=>{editNote(item,value,{repaint:false});updateNoteNode(noteNodes.get(item),item,noteNodes.get(item).node.style.zIndex);geometry();};
      if(textKinds.includes(item.kind)) {
        const text=ui('textarea');text.value=item.text;text.setAttribute('aria-label','Note text');
        text.addEventListener('change',()=>{const value=text.value.trim();if(value)refresh({text:value});else text.value=item.text;});inspector.append(text);
        if(item.kind==='sticky') inspector.append(selectField('Colour',Object.keys(colors),item.color||'Yellow',color=>refresh({color})));
        field(inspector,'Font size','number',item.fontSize??(item.kind==='title'?34:item.kind==='text'?18:16),fontSize=>{if(Number.isFinite(fontSize))refresh({fontSize:clamp(10,fontSize,120)});},{min:10,max:120});
      }
      if(!['sticky','image'].includes(item.kind)) field(inspector,'Colour','color',item.color || '#a24935',color=>refresh({color}));
      if([...shapeKinds,'pen'].includes(item.kind)) field(inspector,'Stroke','number',item.stroke||3,stroke=>{if(Number.isFinite(stroke))refresh({stroke:clamp(1,stroke,25)});},{min:1,max:25});
      if(item.kind==='image') field(inspector,'Alt text','text',item.text||'',text=>refresh({text}));
    }
    toolbar.append(button('Delete',deleteSelected,{class:'canvas-danger'}));
  }

  const touches = new Map();
  let pinch;
  function start(e,type,detail={}) {
    e.preventDefault(); viewport.setPointerCapture(e.pointerId);
    const point=coords(e); gesture={type,id:e.pointerId,point,world:pointAt(view,...point),view:{...view},...detail};
    if(type==='pan') viewport.classList.add('dragging');
  }
  function beginItem(e,item,handle='') {
    if(tool!=='select'||space||editComment||gesture||e.button!==0||live) return;
    e.stopPropagation(); choose(item);
    if(!editable) return;
    const board=model.boards.includes(item), original=board ? {x:item.x,y:item.y,w:item.w,h:item.h} : noteBounds(item);
    start(e,'item',{item,handle,original,board});
  }
  function changeBox(item,frame,board,old) {
    if(board) { editBoard(item,frame); return; }
    const points=item.points?.map(([x,y])=>{
      if(!item.w) {const b=pathBounds(item.points);x-=b.x;y-=b.y;}
      return [x*frame.w/old.w,y*frame.h/old.h];
    });
    editNote(item,{...frame,...(points ? {points} : {})});
  }
  function nudge(e,item,handle='') {
    const d=arrowKeys[e.key]; if(!editable||!d||e.ctrlKey||e.metaKey||e.altKey) return;
    e.preventDefault();e.stopPropagation();choose(item);
    const board=model.boards.includes(item), old=board?{x:item.x,y:item.y,w:item.w,h:item.h}:noteBounds(item), stride=e.shiftKey?16:1;
    changeBox(item,resizeBox(old,d[0]*stride,d[1]*stride,handle),board,old);
  }
  function clearDraft() { preview?.remove(); preview=null; guidesLayer.replaceChildren(); }
  function showSnaps(guides) {
    guidesLayer.replaceChildren(...guides.map(({axis,at,start,end})=>{
      const line=el('i',axis); Object.assign(line.style,axis==='x'?{left:px(at),top:px(start-18),height:px(end-start+36),width:px(1/view.scale)}:{top:px(at),left:px(start-18),width:px(end-start+36),height:px(1/view.scale)});return line;
    }));
  }
  function currentBox(g, p) {
    const dx=p[0]-g.world[0], dy=p[1]-g.world[1];
    const box=resizeBox(g.original,dx,dy,g.handle,g.board ? 24 : 12);
    return g.board ? snapFrame(box,pageBoards().filter(b=>b!==g.item),6/view.scale,g.handle) : {frame:box,guides:[]};
  }
  function sketch(g,end) {
    const box=rectangle(g.world,end,activePage);
    if(g.type==='frame') return {...box,kind:'rectangle'};
    if(g.kind==='pen'||g.kind==='line'||g.kind==='arrow') {
      const points=g.kind==='pen'?g.points:[g.world,end];
      const b=pathBounds(points), relative=points.map(([x,y])=>[x-b.x,y-b.y]);
      return {kind:g.kind,page:activePage,...b,points:relative};
    }
    return {...box,kind:g.kind};
  }
  const span = () => { const [a,b]=[...touches.values()]; return { x:(a[0]+b[0])/2,y:(a[1]+b[1])/2,d:Math.max(1,Math.hypot(a[0]-b[0],a[1]-b[1])) }; };
  viewport.addEventListener('pointerdown',e=>{
    if(!model || e.button>1 || e.target.closest('[data-pizza-ui]')) return;
    if(e.pointerType==='touch') {
      touches.set(e.pointerId,coords(e)); viewport.setPointerCapture(e.pointerId);
      if(touches.size===2) { finishGesture(true); pinch={...span(),view:{...view}}; return; }
      if(touches.size>2) return;
    }
    if(gesture||editComment) return;
    if(tool==='pan'||space||e.button===1||e.pointerType==='touch'&&tool==='select') {start(e,'pan');return;}
    if(tool==='select') {if(!e.target.closest('.canvas-board,.canvas-note')){choose(focused||null);emit('clear-element');}return;}
    if(!editable||focused) return;
    if(tool==='frame'||tool==='shape'||tool==='pen') start(e,tool==='frame'?'frame':'draw',{kind:tool==='pen'?'pen':shape,points:[pointAt(view,...coords(e))]});
    else if(tool==='text'||tool==='sticky') start(e,'text',{kind:tool==='sticky'?'sticky':textMode});
  });
  viewport.addEventListener('pointermove',e=>{
    const point=coords(e); lastCursor=point;
    if(touches.has(e.pointerId)) touches.set(e.pointerId,point);
    if(pinch&&touches.size>=2) {
      const p=span(); view=zoomAt(pinch.view,pinch.x,pinch.y,p.d/pinch.d);view.x+=p.x-pinch.x;view.y+=p.y-pinch.y;geometry();return;
    }
    const g=gesture; if(!g||e.pointerId!==g.id) return;
    const pos=pointAt(view,...point);
    if(g.type==='pan') {view.x=g.view.x+point[0]-g.point[0];view.y=g.view.y+point[1]-g.point[1];geometry();}
    else if(g.type==='item') {
      const {frame,guides}=currentBox(g,pos), info=(g.board?nodes:noteNodes).get(g.item);
      g.box=frame;place(info.node,frame);showSnaps(guides);geometry();
    } else if(g.type==='frame'||g.type==='draw') {
      if(g.kind==='pen'&&g.points.length<4096) {
        const [x,y]=g.points.at(-1);if(Math.hypot(pos[0]-x,pos[1]-y)>1.5/view.scale)g.points.push(pos);
      }
      preview?.remove(); preview=noteNode(sketch(g,pos),true).node; world.append(preview);
    }
  });
  function finishGesture(cancelled, point) {
    const g=gesture; if(!g) return;
    gesture=null;viewport.classList.remove('dragging');clearDraft();
    if(g.type==='item') {
      if(cancelled) {const info=(g.board?nodes:noteNodes).get(g.item);if(info)place(info.node,g.original);geometry();}
      else if(g.box&&Object.keys(g.original).some(key=>g.original[key]!==g.box[key]))changeBox(g.item,g.box,g.board,g.original);
    } else if(!cancelled && g.type!=='pan') {
      if(g.type==='text') {
        const text=promptName(g.kind==='sticky'?'Sticky note text':g.kind==='title'?'Title note text':'Canvas text');if(!text)return;
        const [x,y]=g.world;
        addNote({kind:g.kind,text,x,y,w:g.kind==='sticky'?stickySize:g.kind==='title'?520:220,h:g.kind==='sticky'?stickySize:64,...(g.kind==='sticky'?{color:stickyColor}:{})});
      } else {
        const item=sketch(g,pointAt(view,...point));
        if(g.type==='frame') {
          if(item.w>=24&&item.h>=24){const {frame}=snapFrame({x:item.x,y:item.y,w:item.w,h:item.h},pageBoards(),6/view.scale,'se');addBoard(frame);}
        } else if(g.kind==='pen'?g.points.length>1:item.w>3&&item.h>3)addNote(item);
      }
    }
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])viewport.addEventListener(type,e=>{
    touches.delete(e.pointerId);if(touches.size<2)pinch=null;
    if(gesture?.id===e.pointerId)finishGesture(type!=='pointerup',coords(e));
  });
  function wheel(e,anchor=coords(e)) {
    if(gesture) return;
    e.preventDefault();
    const intent=K.wheelIntent(e,viewport.clientHeight);
    if(intent.zoom)zoomBy(intent.zoom,...anchor);
    else {view.x-=intent.pan[0];view.y-=intent.pan[1];geometry();}
  }
  viewport.addEventListener('wheel',e=>wheel(e),{passive:false});
  K.pinchGestures(viewport,(factor,e)=>zoomBy(factor,...coords(e)));
  function addNote(note) {
    if(!editable) return;
    note={...note,page:activePage};selected=note;setTool('select');mutate({type:'add-note',value:note});
  }
  async function addImage(file,anchor=lastCursor) {
    if(!editable||!file)return;
    const page=activePage, [x,y]=anchor?pointAt(view,...anchor):boardAtCenter();
    const objectURL=URL.createObjectURL(file); let image;
    try {image=new Image();image.src=objectURL;await image.decode();} finally {URL.revokeObjectURL(objectURL);}
    const src=await runtime.uploadAsset(file), ratio=Math.min(1,400/Math.max(image.width,image.height));
    const note={kind:'image',page,x,y,w:Math.max(1,image.width*ratio),h:Math.max(1,image.height*ratio),src,text:file.name||'Canvas image'};
    if(!model.pages.some(p=>p.id===page))return;
    if(page===activePage)addNote(note);else mutate({type:'add-note',value:note});
  }
  imagePicker.addEventListener('change',()=>{const file=imagePicker.files[0];imagePicker.value='';addImage(file).catch(e=>flash(e.message));});
  viewport.addEventListener('dragover',e=>{if(editable&&[...e.dataTransfer.types].includes('Files'))e.preventDefault();});
  viewport.addEventListener('drop',e=>{if(!editable)return;e.preventDefault();addImage(e.dataTransfer.files[0],coords(e)).catch(err=>flash(err.message));});
  function paste(e) {if(K.inputTarget(e.target))return;const file=[...e.clipboardData.files].find(f=>f.type.startsWith('image/'));if(file){e.preventDefault();addImage(file).catch(err=>flash(err.message));}}
  window.addEventListener('paste',paste);
  function keys(e,inBoard=false) {
    if(e.defaultPrevented||e.isComposing||!model)return;
    if(e.key==='Escape') {
      if(live){stopPlay();e.preventDefault();}else if(gesture){finishGesture(true);e.preventDefault();}else if(!K.inputTarget(e.target)){setTool('select');choose(focused||null);}
      return;
    }
    if(K.inputTarget(e.target)||e.metaKey||e.ctrlKey||e.altKey)return;
    if(e.code==='Space') {e.preventDefault();space=true;viewport.dataset.space='true';return;}
    if(e.key==='+'||e.key==='=') {e.preventDefault();zoomBy(1.2);}
    else if(e.key==='-') {e.preventDefault();zoomBy(1/1.2);}
    else if(e.key==='0') {e.preventDefault();fit();}
    else if(e.key==='1') {e.preventDefault();zoomBy(1/view.scale);}
    else if(!inBoard&&focused&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}
    else if(!inBoard&&arrowKeys[e.key]&&e.target===viewport){e.preventDefault();view.x-=arrowKeys[e.key][0]*48;view.y-=arrowKeys[e.key][1]*48;geometry();}
    else if(!inBoard&&(e.key==='Delete'||e.key==='Backspace')){e.preventDefault();deleteSelected();}
    else if(!inBoard)for(const [name,,key] of shortcuts)if(key.toLowerCase()===e.key.toLowerCase()){e.preventDefault();setTool(name);break;}
  }
  function releaseSpace(e) {if(!e||e.code==='Space'){space=false;delete viewport.dataset.space;}}
  window.addEventListener('keydown',e=>keys(e));window.addEventListener('keyup',releaseSpace);window.addEventListener('blur',()=>releaseSpace());
  new ResizeObserver(()=>{if(focused)fit();else geometry();}).observe(viewport);

  function readBoard(board) {
    if(pendingFiles.has(board.file))return Promise.resolve(pendingFiles.get(board.file));
    if(!sources.has(board.file)) sources.set(board.file,(runtime?runtime.readFile(board.file):fetch(boardURL(board.file)).then(r=>{if(!r.ok)throw Error('Cannot read artboard');return r.text();})).catch(e=>{sources.delete(board.file);throw e;}));
    return sources.get(board.file);
  }
  function parseBoard(html) {return new DOMParser().parseFromString(html,'text/html');}
  function readControls(doc) {
    try {return tweakControls(JSON.parse(doc.querySelector('script[type="application/json"][data-tweaks]')?.textContent || '{}'));}
    catch {return Object.create(null);}
  }
  function valuesFor(board,spec) {
    return Object.fromEntries(Object.entries(spec).map(([key,c])=>{
      const v=Object.hasOwn(board.tweaks||{},key)?board.tweaks[key]:undefined;
      let value=c.default;
      if(c.type==='boolean'&&typeof v==='boolean'||c.type==='text'&&typeof v==='string'||c.type==='color'&&/^#[\da-f]{6}$/i.test(v)||c.type==='enum'&&c.options.includes(v))value=v;
      if((c.type==='range'||c.type==='number')&&Number.isFinite(v))value=clamp(c.min,v,c.max);
      return [key,value];
    }));
  }
  const scriptJSON = v => JSON.stringify(v).replaceAll('<','\\u003c');
  async function standaloneBoard(board,{liveFrame=false, noScripts=false}={}) {
    const doc=parseBoard(await readBoard(board)), initial=valuesFor(board,readControls(doc));
    // Canvas authors are expected to bundle dependencies; also embed uploaded
    // images referenced by relative src/poster so downloads stay portable.
    await Promise.all([...doc.querySelectorAll('img[src],video[poster],video[src],audio[src],source[src]')].map(async el=>{
      for (const attr of ['src','poster']) {
        const href=el.getAttribute(attr);if(!href||href.startsWith('data:'))continue;
        const base=new URL(boardURL(board.file),location.href), actual=new URL(href,base), allowed=new URL(assetRoot+'assets/',location.href);
        if(actual.origin!==allowed.origin||!actual.pathname.startsWith(allowed.pathname)||actual.search||actual.hash) continue;
        const data=await fetch(actual).then(r=>r.ok?r.blob():null);if(!data)continue;
        const file=new FileReader(); const finished=new Promise((resolve,reject)=>{file.onload=()=>resolve(file.result);file.onerror=reject;});
        file.readAsDataURL(data);el.setAttribute(attr,await finished);
      }
    }));
    if(noScripts) for(const script of doc.querySelectorAll('script'))script.remove();
    for(const base of doc.querySelectorAll('base,meta[http-equiv="refresh" i]'))base.remove();
    const policy=doc.createElement('meta');policy.httpEquiv='Content-Security-Policy';
    policy.content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";
    const hook=doc.createElement('script');
    const apply=`const apply=v=>{window.tweaks={...v};for(const [k,val] of Object.entries(v))if(/^[\\w-]{1,60}$/.test(k))document.documentElement.style.setProperty('--tweak-'+k,String(val));window.dispatchEvent(new CustomEvent('tweaks',{detail:window.tweaks}));};apply(${scriptJSON(initial)});`;
    const bridge=liveFrame?`window.addEventListener('message',e=>{if(e.source===parent&&e.data?.kind==='pizza-tweaks')apply(e.data.values)});window.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();parent.postMessage({kind:'pizza-play-escape'},'*')}},true);window.addEventListener('click',e=>{const a=e.target.closest?.('a[href]');if(!a)return;const href=a.getAttribute('href');if(href.startsWith('#')){if(a.target&&a.target!=='_self')e.preventDefault();return;}e.preventDefault();parent.postMessage({kind:'pizza-play-navigate',href},'*')},true);`:'';
    hook.textContent=`(()=>{${apply}${bridge}window.addEventListener('DOMContentLoaded',()=>apply(window.tweaks),{once:true});})();`;
    doc.head.prepend(policy,hook);
    return '<!doctype html>\n'+doc.documentElement.outerHTML;
  }
  async function downloadBoard(board) {
    const source=await standaloneBoard(board), href=URL.createObjectURL(new Blob([source],{type:'text/html'}));
    const link=el('a');link.href=href;link.download=(board.title.replace(/[\\/:*?"<>|]/g,'-')||'artboard')+'.html';link.click();setTimeout(()=>URL.revokeObjectURL(href),2000);
  }
  let printing=false;
  async function printBoards(boards,notes=[]) {
    if(printing)return;
    if(!boards.length&&!notes.length){flash('This page is empty.');return;}
    printing=true;
    try {
      printer.replaceChildren();
      const width=Math.max(240,Math.min(680,viewport.clientWidth-36));
      await Promise.all(boards.map(async board=>{
        const page=el('section','canvas-print-page');page.append(el('h1','',board.title));
        const scale=Math.min(width/board.w,850/board.h,1), plate=el('div','print-artboard');plate.style.width=px(board.w*scale);plate.style.height=px(board.h*scale);
        const frame=el('iframe');frame.title=board.title;frame.sandbox='allow-scripts';
        Object.assign(frame.style,{width:px(board.w),height:px(board.h),transform:`scale(${scale})`});
        plate.append(frame);page.append(plate);printer.append(page);
        const html=await standaloneBoard(board);
        await new Promise(resolve=>{frame.addEventListener('load',resolve,{once:true});frame.srcdoc=html;setTimeout(resolve,2000);});
      }));
      if(notes.length) {
        const page=el('section','canvas-print-page');page.append(el('h1','','Canvas notes'));
        const grid=el('div','print-artboard print-notes');
        const boxes=notes.map(noteBounds), minX=Math.min(...boxes.map(b=>b.x)), minY=Math.min(...boxes.map(b=>b.y));
        const w=Math.max(...boxes.map(b=>b.x+b.w))-minX, h=Math.max(...boxes.map(b=>b.y+b.h))-minY, scale=Math.min(1,width/w,840/h);
        grid.style.width=px(w*scale);grid.style.height=px(h*scale);
        const content=el('div','print-note-world');content.style.transform=`scale(${scale}) translate(${-minX}px,${-minY}px)`;
        for(const note of notes) {const {node}=noteNode(note,true);node.classList.remove('draft');content.append(node);}
        grid.append(content);page.append(grid);printer.append(page);
        await Promise.all([...grid.querySelectorAll('img')].map(image=>image.decode().catch(()=>{})));
      }
      window.print();
    } finally {printing=false;printer.replaceChildren();}
  }
  function updateStaticVars(info,values) {
    try { const root=info.frame.contentDocument.documentElement;for(const [key,value] of Object.entries(values))root.style.setProperty('--tweak-'+key,String(value)); } catch {/* navigating */}
  }
  let previewBoard, shownTweaks;
  async function liveFrame(board,asPlay) {
    const info=nodes.get(board);if(!info)return;
    const previous=asPlay?info.playFrame:info.tweakFrame;
    if(previous)return previous;
    const frame=el('iframe',asPlay?'canvas-play-frame':'canvas-tweak-frame');frame.title=board.title+(asPlay?' — live':' — tweak preview');frame.sandbox='allow-scripts';
    if(!asPlay){frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');}
    info[asPlay?'playFrame':'tweakFrame']=frame;info.node.classList.toggle('playing',asPlay||!!info.playFrame);info.node.classList.toggle('previewing',!!info.tweakFrame);
    info.frame.after(frame);
    try {
      const html=await standaloneBoard(board,{liveFrame:true});
      if(!frame.isConnected)return;
      frame.srcdoc=html;
      if(asPlay)frame.addEventListener('load',()=>frame.focus(),{once:true});
    } catch(e) { removeLive(board,asPlay);flash(e.message); }
    return frame;
  }
  function removeLive(board,asPlay) {
    const info=nodes.get(board);if(!info)return;
    const key=asPlay?'playFrame':'tweakFrame';info[key]?.remove();delete info[key];info.node.classList.toggle('playing',!!info.playFrame);info.node.classList.toggle('previewing',!!info.tweakFrame);
  }
  function sendTweaks(board,spec) {
    const info=nodes.get(board);if(!info)return;
    const values=valuesFor(board,spec);updateStaticVars(info,values);
    for(const frame of [info.playFrame,info.tweakFrame])frame?.contentWindow?.postMessage({kind:'pizza-tweaks',values},'*');
  }
  function showTweaks(panel) {
    if(tweaksPanel!==panel){ if(tweaksPanel)tweaksPanel.replaceChildren(); shownTweaks=null; }
    tweaksPanel=panel; localTweaks.hidden=panel!==localTweaks; updateTweaks();
  }
  async function updateTweaks() {
    const panel=tweaksPanel, board=boardSelected()||focused, ticket=++tweaksTicket;
    if(previewBoard&&(!panel||board!==previewBoard)) {removeLive(previewBoard,false);previewBoard=null;}
    if(!panel||board===shownTweaks)return;
    shownTweaks=board;
    panel.replaceChildren();
    if(!board){panel.append('Select an artboard to see its tweaks.');return;}
    try {
      const spec=readControls(parseBoard(await readBoard(board)));
      if(ticket!==tweaksTicket&&(panel!==tweaksPanel||board!==(boardSelected()||focused)))return;
      if(Object.keys(spec).length===0){panel.append('This artboard doesn’t declare any tweaks.');return;}
      const header=panel.ownerDocument.createElement('p');header.className='muted';header.textContent=board.title;panel.append(header);
      const current=valuesFor(board,spec);
      const change=(name,value)=>{
        if(!editable||typeof value==='number'&&!Number.isFinite(value))return;
        editBoard(board,{tweaks:{...board.tweaks,[name]:value}},{repaint:false});sendTweaks(board,spec);
      };
      for(const [name,c] of Object.entries(spec)) {
        if(c.type==='enum') {
          const label=panel.ownerDocument.createElement('label'),select=panel.ownerDocument.createElement('select');label.append(name,select);
          for(const option of c.options){const opt=panel.ownerDocument.createElement('option');opt.value=opt.textContent=option;select.append(opt);}
          select.value=current[name];select.disabled=!editable;select.addEventListener('change',()=>change(name,select.value));panel.append(label);
        } else {
          const input=field(panel,name,c.type==='boolean'?'checkbox':c.type,current[name],v=>change(name,v),{disabled:!editable,...(c.min!=null?{min:c.min,max:c.max,step:c.step}:{})});
          if(c.type==='text'||c.type==='color')input.addEventListener('input',()=>change(name,input.value));
          if(c.type==='range'){const output=panel.ownerDocument.createElement('output');output.value=input.value;input.after(output);input.addEventListener('input',()=>{output.value=input.value;});}
        }
      }
      previewBoard=board;if(live!==board){const frame=await liveFrame(board,false);frame?.addEventListener('load',()=>sendTweaks(board,spec),{once:true});}sendTweaks(board,spec);
    } catch(e) { if(panel===tweaksPanel)panel.textContent=e.message; }
  }
  function stopPlay() {
    if(!live)return;
    removeLive(live,true);live=null;decorateSelection();renderInspector();state();viewport.focus({preventScroll:true});
  }
  function startPlay(board) {
    if(!board?.interactive){stopPlay();return;}
    if(live!==board) {if(live)removeLive(live,true);live=board;}
    setTool('select');liveFrame(board,true);decorateSelection();renderInspector();state();
  }
  function play(board=targetBoard()) {
    if(live){stopPlay();return;}
    if(!board?.interactive){flash('Select an interactive artboard to play.');return;}
    choose(board);startPlay(board);
  }
  window.addEventListener('message',e=>{
    if(!live || e.source!==nodes.get(live)?.playFrame?.contentWindow || !e.data)return;
    if(e.data.kind==='pizza-play-escape')return stopPlay();
    if(e.data.kind!=='pizza-play-navigate'||typeof e.data.href!=='string')return;
    try {
      const dest=new URL(e.data.href,new URL(boardURL(live.file),location.href)), target=model.boards.find(board=>new URL(boardURL(board.file),location.href).pathname===dest.pathname);
      if(dest.origin!==location.origin||!target||!target.interactive)return;
      const wasFocused=Boolean(focused);
      if(target.page!==activePage)switchPage(target.page);
      if(wasFocused)setFocus(target);else reveal(target.file);
      startPlay(target);
    } catch { /* not an artboard link */ }
  });

  function localVersion(next) {
    expectedLocal=Math.max(expectedLocal,next);sources.clear();if(!dirty&&!saving)render();
  }
  async function loadModel(next) {
    if(next&&next<=expectedLocal)return;
    const ticket=++loadTicket, version=next||runtime?.artifact.version;
    try {
      const source=await (runtime ? runtime.readFile('content.json',{version}) : fetch('./content.json').then(r=>{if(!r.ok)throw Error('Missing content.json');return r.text();}));
      if(ticket!==loadTicket||next&&next<=expectedLocal)return;
      if(next&&(dirty||saving)){flash('A newer version exists. Your unsaved edits are still here.');return;}
      const newModel=validate(source), oldModel=model;
      const focusFile=focused?.file, selectedFile=boardSelected()?.file;
      stopPlay();sources.clear();shownTweaks=null;
      model=newModel;baselineSource=source;modelVersion=version;activePage=model.pages.some(p=>p.id===activePage)?activePage:model.pages[0].id;
      focused=model.boards.find(b=>b.file===focusFile&&b.page===activePage)||null;
      selected=model.boards.find(b=>b.file===selectedFile&&b.page===activePage)||focused;
      runtime?.adoptVersion(next); render(); if(!oldModel)fit();
      document.title=`${runtime?.artifact.title||model.title} · Pizza artifacts`;
      document.getElementById('error').hidden=true;
    } catch(e) {const error=document.getElementById('error');error.textContent=`content.json — ${e.message}`;error.hidden=false;}
    finally {host.setAttribute('aria-busy','false');}
  }
  window.pizzaCanvas=Object.freeze({zoomBy,fit,reveal,setTool,play,showTweaks,flush,workspaceSaved:localVersion,
    setCommenting: value=>{editComment=value;if(value){stopPlay();setTool('select');}},
    isBoardEditable: frame=>editable&&!editComment&&!live&&tool==='select'&&frame.isConnected&&!frame.closest('[hidden]'),
    capturePoint: (x,y)=>{const [wx,wy]=pointAt(view,x,y);return {selector:`[data-canvas-page=${JSON.stringify(activePage)}]`,x:wx,y:wy};},
    locatePoint: ({selector,x,y})=>selector===`[data-canvas-page=${JSON.stringify(activePage)}]`&&x!=null&&y!=null ? {x:view.x+x*view.scale,y:view.y+y*view.scale} : null,
    get tool(){return tool;},get zoom(){return view.scale;},get state(){return canvasState();}});
  setTool('select',false);
  runtime?.onVersion(loadModel);
  loadModel();
})();
