(() => {
  'use strict';
  const encodedPath = file => file.split('/').map(encodeURIComponent).join('/');
  const jsonForMarkup = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const PATCH = 'pizza-page-overrides';
  const markdownPatch = /\n<!-- pizza-page-overrides:([\w+/=]+) -->\s*$/;
  const getMarkdownEdits = source => {
    try {
      const match = source.match(markdownPatch);
      return match ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(match[1]), ch => ch.charCodeAt(0)))) : [];
    } catch { return []; }
  };
  const withMarkdownEdits = (source, edits) => {
    const base64 = btoa(Array.from(new TextEncoder().encode(JSON.stringify(edits)), byte => String.fromCharCode(byte)).join(''));
    return `${source.replace(markdownPatch, '').trimEnd()}\n\n<!-- pizza-page-overrides:${base64} -->\n`;
  };
  function locator(el) {
    const doc = el.ownerDocument, esc = doc.defaultView.CSS.escape;
    const parts = [];
    for (; el && el !== doc.documentElement; el = el.parentElement) {
      if (el.id && doc.querySelectorAll(`#${esc(el.id)}`).length === 1) return [`#${esc(el.id)}`, ...parts].join(' > ');
      const tag = esc(el.localName);
      const matching = [...(el.parentElement?.children ?? [])].filter(child => child.localName === el.localName);
      parts.unshift(matching.length > 1 ? `${tag}:nth-of-type(${matching.indexOf(el) + 1})` : tag);
    }
    return parts.join(' > ') || 'html';
  }
  function query(doc, selector) {
    try { return selector ? doc.querySelector(selector) : null; } catch { return null; }
  }
  function replaceUnique(text, before, after) {
    if (!before) return null;
    const i = text.indexOf(before);
    return i >= 0 && text.indexOf(before, i + before.length) < 0 ? text.slice(0, i) + after + text.slice(i + before.length) : null;
  }
  // For built-in kinds without HTML source, preserve the renderer's model and
  // replace a source value only if the rendered string is unambiguous.
  function replaceModelValue(model, before, after) {
    const paths = [];
    const visit = obj => {
      if (!obj || typeof obj !== 'object') return;
      for (const key of Object.keys(obj)) {
        if (key === '_pizzaEdits') continue;
        if (obj[key] === before) paths.push([obj, key]);
        else visit(obj[key]);
      }
    };
    if (before) visit(model);
    if (paths.length !== 1) return false;
    const [obj, key] = paths[0]; obj[key] = after;
    return true;
  }
  function framedPoint(doc, x, y) {
    while (doc.defaultView !== window) {
      const frame = doc.defaultView?.frameElement;
      if (!frame) break;
      const bounds = frame.getBoundingClientRect();
      x = bounds.left + x * bounds.width / (frame.offsetWidth || 1);
      y = bounds.top + y * bounds.height / (frame.offsetHeight || 1);
      doc = frame.ownerDocument;
    }
    return { x, y };
  }
  const normalize = text => text?.trim().replace(/\s+/g, ' ') || '';
  const allowed = new Set('a b strong i em u s strike br span ul ol li div p sub sup'.split(' '));
  const fonts = new Set(['1.65em', '1.25em', '.85em']);
  const alignment = new Set(['left', 'center', 'right', 'justify']);
  function linkUrl(text) {
    if (typeof text !== 'string' || !text.trim() || /[\x00-\x20\\]/.test(text)) return null;
    try {
      const url = new URL(text, 'https://pizza.invalid/');
      return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? text : null;
    } catch { return null; }
  }
  // Filter the editor's fragment, not the original page. Existing author
  // scripts stay in the raw source; clipboard HTML cannot add active content.
  function richFragment(doc, element) {
    const target = doc.createElement('div');
    const copy = (from, to) => {
      for (const child of from.childNodes) {
        if (child.nodeType === 3) { to.append(doc.createTextNode(child.textContent)); continue; }
        const tag = child.localName;
        if (!tag || ['script', 'style', 'iframe', 'object'].includes(tag)) continue;
        if (!allowed.has(tag)) { copy(child, to); continue; }
        const next = doc.createElement(tag);
        const href = tag === 'a' ? linkUrl(child.getAttribute('href')) : null;
        if (href) next.setAttribute('href', href);
        const css = child.style;
        if (css?.fontWeight && (css.fontWeight === 'bold' || Number(css.fontWeight) >= 600)) next.style.fontWeight = 'bold';
        if (css?.fontStyle === 'italic') next.style.fontStyle = 'italic';
        if (css?.textDecorationLine === 'underline' || css?.textDecoration === 'underline') next.style.textDecoration = 'underline';
        if (alignment.has(css?.textAlign)) next.style.textAlign = css.textAlign;
        to.append(next); copy(child, next);
      }
    };
    copy(element, target);
    return target.innerHTML;
  }
  function decorate(el, patch) {
    if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
      if (el.textContent !== patch.text) el.textContent = patch.text;
    } else if (el.innerHTML !== patch.html) el.innerHTML = patch.html;
    if (fonts.has(patch.font) && el.style.fontSize !== patch.font) el.style.fontSize = patch.font;
    if (alignment.has(patch.align) && el.style.textAlign !== patch.align) el.style.textAlign = patch.align;
  }
  function putPatch(patches, patch) {
    const index = patches.findIndex(item => item.selector === patch.selector);
    if (index === -1) patches.push(patch);
    else patches[index] = { ...patch, before: patches[index].before };
    return patches;
  }
  function htmlEdits(doc) {
    try { return JSON.parse(doc.querySelector(`script#${PATCH}[type="application/json"]`)?.textContent ?? '[]'); } catch { return []; }
  }
  function doctype(doc) {
    const d = doc.doctype;
    if (!d) return '';
    return `<!DOCTYPE ${d.name}${d.publicId ? ` PUBLIC "${d.publicId}"` : d.systemId ? ' SYSTEM' : ''}${d.systemId ? ` "${d.systemId}"` : ''}>\n`;
  }
  function patchHtml(source, patch) {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    const element = query(doc, patch.selector);
    const edits = htmlEdits(doc);
    if (element && normalize(element.textContent) === normalize(patch.before) && !edits.some(edit => edit.selector === patch.selector)) decorate(element, patch);
    else {
      putPatch(edits, patch);
      let data = doc.getElementById(PATCH);
      if (!data) {
        data = doc.createElement('script'); data.type = 'application/json'; data.id = PATCH;
        doc.body.append(data);
        // Also replay edits in a downloaded board opened without pizza.
        const standalone = doc.createElement('script');
        standalone.textContent = `(()=>{const p=JSON.parse(document.getElementById('${PATCH}').textContent);const apply=()=>{for(const v of p){let e;try{e=document.querySelector(v.selector)}catch{}if(!e)continue;if(e.namespaceURI==='http://www.w3.org/2000/svg'){if(e.textContent!==v.text)e.textContent=v.text}else if(e.innerHTML!==v.html)e.innerHTML=v.html;if(v.font&&e.style.fontSize!==v.font)e.style.fontSize=v.font;if(v.align&&e.style.textAlign!==v.align)e.style.textAlign=v.align}};apply();new MutationObserver(apply).observe(document.body,{childList:true,subtree:true,characterData:true})})();`;
        doc.body.append(standalone);
      }
      data.textContent = jsonForMarkup(edits);
    }
    return doctype(doc) + doc.documentElement.outerHTML;
  }
  // The API returns versions oldest first. Keep user saves on disk, but only
  // surface the last one in a run that has not yet been followed by an agent.
  function foldVersions(versions) {
    const rows = [];
    let draft;
    for (const version of versions) {
      if (version.author === 'user') draft = version;
      else {
        rows.push({...version, includesEdits: Boolean(draft)});
        draft = undefined;
      }
    }
    if (draft) rows.push({...draft, unpublished: true});
    return rows.reverse();
  }
  if (typeof module === 'object') {
    module.exports = { encodedPath, jsonForMarkup, replaceUnique, replaceModelValue, linkUrl, withMarkdownEdits, getMarkdownEdits, putPatch, foldVersions };
    return;
  }

  const runtime = window.pizza;
  if (runtime?.page.mode !== 'shell') return;
  const { readOnly, base, current, path } = runtime.page;
  const kind = runtime.artifact.kind, canvasPage = kind === 'canvas' && path === 'index.html';
  const structuredKind = ['document', 'slides', 'dashboard', 'whiteboard'].includes(kind);
  const host = document.createElement('pizza-workspace');
  const ui = host.attachShadow({ mode: 'open' });
  ui.innerHTML = `<link rel="stylesheet" href="/_shell.css">
    <div class="workspace">
      <header class="bar" aria-label="Artifact controls">
        <a class="brand" href="/" aria-label="All artifacts" title="All artifacts"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 12a9 9 0 0 1 18 0Z"/></svg></a>
        <details class="menu"><summary class="title" id="title"></summary><div class="popup">
          <button id="rename">Rename artifact</button><button id="duplicate">Duplicate artifact</button><button id="delete" class="danger">Delete artifact</button>
          <div class="version-heading" id="version-heading">Version history</div><div class="version-list" id="versions" role="group" aria-labelledby="version-heading"></div>
          <button id="view-version">View selected version</button><button id="restore">Restore selected version</button>
        </div></details><span class="readonly" id="readonly" hidden>Read-only version</span>
        <details class="menu"><summary>Comments</summary><div class="popup"><button id="comment" aria-expanded="false">Show comment list</button><button id="toggle-pins" aria-pressed="false">Show pins</button><button id="add-pin" aria-pressed="false">Pin comments</button></div></details>
        <button id="chat" aria-expanded="false" aria-controls="chat-drawer" hidden>Chat</button><button id="focus" title="Back to the pizza chat that made this artifact">Chat</button>
        <button id="edit" aria-pressed="false">Edit text</button><output id="canvas-edit-status" class="muted" aria-live="polite" hidden></output><span class="grow"></span>
        <button id="play" aria-pressed="false" hidden>▷ Play</button><button id="tweaks" aria-expanded="false" aria-controls="tweaks-drawer" hidden>Tweaks</button>
        <details class="menu zoom"><summary aria-label="Zoom"><output id="zoom">100%</output></summary><div class="popup"><button id="fit">Fit</button><button id="actual">100%</button><button id="zoom-out">Zoom out</button><button id="zoom-in">Zoom in</button></div></details>
      </header>
      <div class="work"><main class="stage" id="stage" aria-label="Artifact page"></main>
        <aside class="drawer" id="chat-drawer" aria-label="Chat with pizza" hidden><header><h2>Artifact chat</h2><button id="close-chat" aria-label="Close chat">×</button></header>
          <div class="scroll" id="messages" role="log" aria-live="polite"><p class="empty" id="no-chat">Ask pizza to iterate on this artifact. This conversation stays on this machine.</p></div>
          <form class="compose" id="chat-form"><textarea id="chat-input" aria-label="Message to pizza" placeholder="Ask pizza about this artifact…" required></textarea><button class="primary">Send</button></form>
        </aside>
        <aside class="drawer" id="comments-drawer" aria-label="Artifact comments" hidden><header><h2>Comments</h2><button id="close-comments" aria-label="Close comments">×</button></header>
          <div class="scroll" id="threads"></div>
          <form class="compose" id="comment-form" hidden><p id="anchor-label" class="muted"></p><textarea id="comment-input" aria-label="Pinned comment" placeholder="Write a comment…" required></textarea><div class="actions"><button class="primary">Post</button><button type="button" id="cancel-pin">Cancel</button></div></form>
        </aside>
        <aside class="drawer" id="tweaks-drawer" aria-label="Board tweaks" hidden><header><h2>Tweaks</h2><button id="close-tweaks" aria-label="Close tweaks">×</button></header><div class="scroll tweaks" id="tweaks-fields"></div></aside>
      </div>
    </div>
    <div class="marks" id="marks" aria-label="Comment pins" hidden></div><div class="outline" id="outline" hidden></div>
    <div class="toolbar" id="toolbar" role="group" aria-label="Text formatting" hidden></div><p class="toast" id="toast" role="status" hidden></p>`;
  document.body.append(host);
  const $ = id => ui.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const btn = (name, action, title) => { const e = el('button', name); e.type = 'button'; if (title) { e.title = title; e.setAttribute('aria-label', title); } e.addEventListener('click', action); return e; };
  const date = stamp => new Date(stamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  let toastTimer;
  function notice(text) { clearTimeout(toastTimer); $('toast').textContent = text; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
  const safely = fn => async (...args) => { try { return await fn(...args); } catch (e) { notice(e.message || 'The request failed'); } };
  const action = (id, fn) => $(id).addEventListener('click', safely(fn));
  for (const menu of ui.querySelectorAll('.menu')) {
    menu.addEventListener('toggle', () => {
      if (menu.open) for (const other of ui.querySelectorAll('.menu[open]')) if (other !== menu) other.open = false;
    });
    menu.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { e.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); } });
    for (const button of menu.querySelectorAll('button')) button.addEventListener('click', () => { menu.open = false; menu.querySelector('summary').focus(); });
  }
  ui.addEventListener('pointerdown', e => { for (const menu of ui.querySelectorAll('.menu[open]')) if (!menu.contains(e.target)) menu.open = false; });
  const iframe = el('iframe');
  iframe.title = runtime.artifact.title;
  iframe.allowFullscreen = true;
  const childURL = new URL(base + encodedPath(path), location.origin);
  const selfURL = new URL(location.href);
  childURL.search = selfURL.search;
  childURL.searchParams.set('p', '1');
  childURL.hash = selfURL.hash;
  // An editable board is inert; only the dedicated canvas Play view runs scripts.
  if (kind === 'canvas' && path !== 'index.html') iframe.sandbox = 'allow-same-origin';
  $('stage').append(iframe);
  $('title').textContent = runtime.artifact.title;
  $('readonly').hidden = !readOnly;
  $('focus').hidden = $('rename').hidden = $('duplicate').hidden = $('delete').hidden = $('add-pin').hidden = readOnly;
  $('edit').hidden = readOnly || canvasPage || structuredKind;
  $('play').hidden = !canvasPage && kind !== 'slides'; $('tweaks').hidden = !canvasPage;
  if (canvasPage) $('play').disabled = true;
  const canvas = () => canvasPage ? iframe.contentWindow?.pizzaCanvas : null;
  async function flushCanvas() { return await canvas()?.flush?.() !== false && await canvasEditor?.flush() !== false && await iframe.contentWindow?.pizzaKind?.flush?.() !== false; }
  action('rename', async () => {
    const value = prompt('Artifact name', runtime.artifact.title)?.trim();
    if (!value || value === runtime.artifact.title || !await flushCanvas()) return;
    await runtime.manage.rename(value); location.reload();
  });
  action('duplicate', async () => {
    if (!await flushCanvas()) return;
    const { id } = await runtime.manage.duplicate(); location.assign(`/a/${id}/`);
  });
  action('delete', async () => {
    if (!confirm(`Delete “${runtime.artifact.title}” and all its versions?`)) return;
    await runtime.manage.delete(); location.assign('/');
  });
  let shown = runtime.artifact.version;
  const historyUrl = prefix => prefix + (path === 'index.html' ? '' : encodedPath(path)) + location.hash;
  let selectedVersion, pickedVersion, versionsTicket = 0;
  function selectVersion(row) {
    selectedVersion = row;
    for (const button of $('versions').children) button.setAttribute('aria-pressed', button.dataset.version === String(row?.n));
    $('view-version').disabled = !row;
    $('restore').disabled = !row || row.unpublished || row.n === 'current';
  }
  async function versions() {
    const ticket = ++versionsTicket;
    const entries = await runtime.versions.list();
    if (ticket !== versionsTicket) return;
    const menu = $('versions'), focused = menu.contains(ui.activeElement) ? ui.activeElement.dataset.version : undefined;
    const versionRows = foldVersions(entries);
    if (readOnly) versionRows.push({n: 'current'});
    menu.replaceChildren(...versionRows.map(row => {
      const {n, at, label, unpublished, includesEdits} = row;
      const text = n === 'current' ? 'Back to current' : unpublished ? 'Your edits (unpublished by the agent)' : `v${n}${label ? ` · ${label}` : ''}`;
      const node = btn(text, () => { pickedVersion = row.unpublished ? undefined : row.n; selectVersion(row); }); node.dataset.version = n;
      if (!unpublished && n !== 'current') node.append(el('span', date(at), 'muted'));
      if (includesEdits) node.append(el('span', 'includes your edits', 'muted'));
      return node;
    }));
    selectVersion(versionRows.find(row => row.n === pickedVersion) ?? versionRows.find(row => row.n === shown) ?? versionRows[0]);
    if (focused !== undefined) [...menu.children].find(button => button.dataset.version === focused)?.focus();
  }
  selectVersion();
  action('view-version', async () => {
    const row = selectedVersion;
    if (!row || (edit && !await finishEdit()) || !await flushCanvas() || (standaloneEditor && !await standaloneEditor.flush())) return;
    location.href = historyUrl(row.n === 'current' || (!readOnly && (row.unpublished || row.n === shown)) ? current : `${current}v/${row.n}/`);
  });
  action('restore', async () => {
    const row = selectedVersion;
    if (!row || row.unpublished || row.n === 'current' || !confirm(`Restore version ${row.n} as a new current version?`) || !await flushCanvas()) return;
    await runtime.versions.restore(row.n); location.href = historyUrl(current);
  });
  action('focus', async () => { await runtime.focusPizza(); notice('Asked the owning pizza session to focus this artifact.'); });
  runtime.onVersion(next => { shown = next; safely(versions)(); });
  safely(versions)();

  let mode = 'browse', zoom = 1, drawer = '', pinDraft = null, pinVisibility, chatSubscribed = false, drawerChosen = false;
  const spatial = () => iframe.contentWindow?.pizzaCanvas ?? iframe.contentWindow?.pizzaWhiteboard;
  function setZoom(value) {
    zoom = Math.min(2.5, Math.max(.35, value));
    iframe.style.transform = `scale(${zoom})`;
    iframe.style.width = iframe.style.height = `${100 / zoom}%`;
    $('zoom').value = `${Math.round(zoom * 100)}%`; schedule();
  }
  function zoomBy(factor) {
    const view = spatial();
    if (view) view.zoomBy(factor); else setZoom(zoom * factor);
  }
  action('zoom-in', () => zoomBy(1.2)); action('zoom-out', () => zoomBy(1/1.2));
  action('fit', () => spatial() ? spatial().fit() : setZoom(1));
  action('actual', () => spatial() ? spatial().zoomBy(1 / spatial().zoom) : setZoom(1));
  action('play', () => canvas() ? canvas().play() : iframe.contentWindow?.pizzaSlides?.present());
  action('tweaks', () => openDrawer(drawer === 'tweaks' ? '' : 'tweaks'));
  action('close-tweaks', () => { openDrawer(''); $('tweaks').focus(); });
  action('toggle-pins', () => {
    pinVisibility = $('marks').hidden; syncPins();
  });
  function syncPins() {
    const visible = pinVisibility ?? (mode === 'comment');
    $('marks').hidden = !visible;
    $('toggle-pins').textContent = visible ? 'Hide pins' : 'Show pins';
    $('toggle-pins').setAttribute('aria-pressed', visible);
  }
  function openDrawer(name, automatic = false) {
    if (!automatic) drawerChosen = true;
    drawer = name;
    $('chat-drawer').hidden = name !== 'chat'; $('comments-drawer').hidden = name !== 'comments';
    $('chat').setAttribute('aria-expanded', name === 'chat');
    $('comment').setAttribute('aria-expanded', name === 'comments');
    $('comment').textContent = name === 'comments' ? 'Hide comment list' : 'Show comment list';
    $('tweaks').setAttribute('aria-expanded', name === 'tweaks'); $('tweaks-drawer').hidden = name !== 'tweaks';
    canvas()?.showTweaks?.(name === 'tweaks' ? $('tweaks-fields') : null);
    if (name === 'chat') {
      if (!chatSubscribed) { runtime.chat.onMessage(showMessage); chatSubscribed = true; }
      if (!automatic) $('chat-input').focus();
    }
    if (name !== 'comments' && mode === 'comment') setMode('browse');
    syncPins(); schedule();
  }
  async function toggleEdit() {
    if (edit && !await finishEdit()) return;
    if (mode === 'edit') { setMode('browse'); return; }
    setMode('edit'); notice(standaloneEditor ? 'Select an element, or double-click text to type.' : 'Click text to edit, or Tab to a text element and press Enter.');
  }
  function setMode(next) {
    standaloneEditor?.setEnabled(next === 'edit');
    mode = next;
    $('add-pin').setAttribute('aria-pressed', mode === 'comment'); syncPins();
    if (canvasPage) { iframe.contentWindow?.pizzaCanvas?.setCommenting(mode === 'comment'); refreshCanvasEditor(); }
    const canvas = iframe.contentWindow?.pizzaCanvas;
    if (canvas && ((mode === 'edit' && !['select', 'text'].includes(canvas.tool)) || (mode === 'comment' && canvas.tool !== 'select'))) canvas.setTool('select', false);
    $('edit').setAttribute('aria-pressed', mode === 'edit');
    for (const ctx of frames.values()) {
      if (mode === 'edit' || mode === 'comment') {
        if (ctx.keys.length) continue;
        for (const node of ctx.doc.querySelectorAll(editableSelector)) {
          if (!node.hasAttribute('tabindex') && !node.matches('a,button')) { node.tabIndex = 0; ctx.keys.push(node); }
        }
      } else resetKeys(ctx);
    }
  }
  action('edit', toggleEdit);
  action('comment', async () => {
    if (edit && !await finishEdit()) return;
    if (drawer === 'comments') { setMode('browse'); openDrawer(''); return; }
    openDrawer('comments');
  });
  action('add-pin', async () => {
    if (mode === 'comment') { setMode('browse'); return; }
    if (edit && !await finishEdit()) return;
    openDrawer('comments'); setMode('comment'); notice('Click a spot on the page to pin a comment.');
  });
  action('close-comments', () => { openDrawer(''); setMode('browse'); $('comment').focus(); });
  action('chat', () => openDrawer(drawer === 'chat' ? '' : 'chat'));
  action('close-chat', () => { openDrawer(''); $('chat').focus(); });
  function showMessage(line) {
    const log = $('messages');
    const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    $('no-chat').hidden = true;
    const msg = el('article', undefined, ['user', 'assistant', 'status'].includes(line.role) ? line.role : '');
    msg.append(el('div', `${line.role === 'user' ? 'You' : 'Pizza'} · ${date(line.at)}`, 'muted'), el('p', line.text));
    log.append(msg); if (follow) log.scrollTop = log.scrollHeight;
  }
  function submit(form, field, fn) {
    form.addEventListener('submit', safely(async e => {
      e.preventDefault(); const value = field.value.trim(), button = form.querySelector('button');
      if (!value || button.disabled) return;
      button.disabled = true;
      try { await fn(value); if (field.value.trim() === value) field.value = ''; }
      finally { button.disabled = false; }
    }));
  }
  submit($('chat-form'), $('chat-input'), text => runtime.chat.send(text));
  $('chat-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('chat-form').requestSubmit(); } });

  const frames = new Map(), pins = new Map();
  const editableSelector = 'h1,h2,h3,h4,h5,h6,p,span,small,li,dt,dd,td,th,blockquote,figcaption,label,summary,a,button,text,tspan';
  let comments = [], lastComments = '', commentsTicket = 0, edit = null, raf = 0;
  function resetKeys(ctx) { for (const node of ctx.keys) node.removeAttribute('tabindex'); ctx.keys = []; }
  function schedule() { if (!raf) raf = requestAnimationFrame(position); }
  function capture(doc, target, x, y) {
    const ctx = frames.get(doc);
    if (canvasPage && ctx?.frame === iframe && target.closest('.canvas-viewport')) {
      const anchor = canvas()?.capturePoint(x, y); if (anchor) return anchor;
    }
    return { board: ctx?.board ?? null, selector: locator(target), quote: normalize(target.textContent).slice(0, 180) || null, x: x + doc.defaultView.scrollX, y: y + doc.defaultView.scrollY };
  }
  function findAnchor(anchor) {
    if (canvasPage && !anchor.board && anchor.selector?.startsWith('[data-canvas-page=')) {
      const ctx = frames.get(iframe.contentDocument), point = canvas()?.locatePoint(anchor);
      return ctx && point ? { ctx, ...point } : undefined;
    }
    for (const ctx of frames.values()) {
      if (ctx.board !== anchor.board || !ctx.frame.getBoundingClientRect().width) continue;
      const node = query(ctx.doc, anchor.selector);
      if (node?.getClientRects().length) {
        const rect = node.getBoundingClientRect();
        return { ctx, node, x: rect.right - 5, y: rect.top + 5 };
      }
      if (anchor.x != null && anchor.y != null) return { ctx, x: anchor.x - ctx.doc.defaultView.scrollX, y: anchor.y - ctx.doc.defaultView.scrollY };
    }
  }
  function position() {
    raf = 0;
    const stage = $('stage').getBoundingClientRect();
    for (const [id, pin] of pins) {
      const item = comments.find(comment => comment.id === id);
      const anchor = item && findAnchor(item.anchor);
      if (!anchor) { pin.hidden = true; continue; }
      const p = framedPoint(anchor.ctx.doc, anchor.x, anchor.y);
      pin.hidden = p.x < stage.left + 10 || p.x > stage.right - 10 || p.y < stage.top + 10 || p.y > stage.bottom - 10;
      pin.style.left = `${p.x}px`; pin.style.top = `${p.y}px`;
    }
    const outline = $('outline'), toolbar = $('toolbar');
    if (!edit) return;
    const rect = edit.node.getBoundingClientRect();
    const a = framedPoint(edit.ctx.doc, rect.left, rect.top), b = framedPoint(edit.ctx.doc, rect.right, rect.bottom);
    const left = Math.max(stage.left, a.x), top = Math.max(stage.top, a.y);
    const right = Math.min(stage.right, b.x), bottom = Math.min(stage.bottom, b.y);
    outline.hidden = !(right > left && bottom > top);
    Object.assign(outline.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    toolbar.style.left = `${Math.max(6, Math.min(a.x, innerWidth - toolbar.offsetWidth - 6))}px`;
    toolbar.style.top = `${Math.min(innerHeight - toolbar.offsetHeight - 6, a.y - toolbar.offsetHeight - 6 < stage.top ? Math.max(stage.top, b.y + 6) : a.y - toolbar.offsetHeight - 6)}px`;
    if (edit.fallback) Object.assign(edit.fallback.style, { left: `${left}px`, top: `${top}px`, width: `${Math.min(stage.width, Math.max(140, b.x - a.x))}px` });
  }
  const drafts = new Map();
  function showComments(items) {
    comments = items;
    const serialized = JSON.stringify(items);
    if (lastComments === serialized) { schedule(); return; }
    lastComments = serialized;
    const list = $('threads'), focused = ui.activeElement?.dataset?.thread;
    list.replaceChildren(); $('marks').replaceChildren(); pins.clear();
    if (!items.length) list.append(el('p', readOnly ? 'No comments yet.' : 'No comments yet. Use Pin comments to start a thread.', 'empty'));
    items.forEach((item, i) => {
      const card = el('article'); card.id = `thread-${item.id}`; card.tabIndex = -1;
      const author = item.author === 'agent' ? 'Pizza' : 'You';
      card.append(el('div', `#${i + 1} · ${author} · ${date(item.at)}${item.resolved ? ' · Resolved' : ''}`, 'muted'));
      if (item.anchor.quote) card.append(el('blockquote', item.anchor.quote));
      card.append(el('p', item.text));
      for (const reply of item.replies) {
        const entry = el('div', undefined, 'reply');
        entry.append(el('div', `${reply.author === 'agent' ? 'Pizza' : 'You'} · ${date(reply.at)}`, 'muted'), el('p', reply.text)); card.append(entry);
      }
      const actions = el('div', undefined, 'actions');
      actions.append(btn('Go to pin', () => {
        const anchor = findAnchor(item.anchor);
        if (anchor?.node && item.anchor.board && canvasPage) { canvas()?.reveal(item.anchor.board); anchor.node.scrollIntoView({ block: 'center', inline: 'center' }); schedule(); }
      else if (anchor?.node) { anchor.node.scrollIntoView({ block: 'center', inline: 'center' }); schedule(); }
        else if (item.anchor.board && iframe.contentWindow?.pizzaCanvas?.reveal(item.anchor.board)) notice('Opened the board’s canvas page.');
        else notice('This anchor is not on the visible page.');
      }));
      if (!readOnly) {
        actions.append(btn(item.resolved ? 'Reopen' : 'Resolve', safely(async () => {
          await runtime.comments.resolve(item.id, !item.resolved); await refreshComments();
        })));
        const form = el('form'), field = el('textarea'); field.rows = 2;
        field.setAttribute('aria-label', `Reply to comment ${i + 1}`); field.placeholder = 'Reply…'; field.dataset.thread = item.id;
        field.value = drafts.get(item.id) || ''; field.addEventListener('input', () => drafts.set(item.id, field.value));
        const send = el('button', 'Reply'); form.append(field, send); card.append(form);
        submit(form, field, async text => {
          await runtime.comments.reply(item.id, text); drafts.delete(item.id); await refreshComments();
        });
      }
      card.append(actions); list.append(card);
      if (focused === item.id) card.querySelector('textarea')?.focus();
      if (item.resolved) return;
      const pin = btn(String(i + 1), () => { openDrawer('comments'); card.focus(); card.scrollIntoView({ block: 'nearest' }); }, `Show comment ${i + 1}`);
      pin.className = 'pin'; pin.hidden = true; pins.set(item.id, pin); $('marks').append(pin);
    });
    schedule();
  }
  async function refreshComments() {
    const ticket = ++commentsTicket, value = await runtime.comments.list();
    if (ticket === commentsTicket) showComments(value.comments);
  }
  function composePin(anchor) {
    if ($('comment-input').value.trim() && !confirm('Move this comment draft to the new pin?')) return;
    pinDraft = anchor; openDrawer('comments');
    $('anchor-label').textContent = anchor.quote ? `Pinned to “${anchor.quote}”` : 'Pinned to this spot';
    $('comment-form').hidden = false; $('comment-input').focus();
  }
  submit($('comment-form'), $('comment-input'), async text => {
    await runtime.comments.add(text, pinDraft);
    pinDraft = null; $('comment-form').hidden = true; await refreshComments();
  });
  action('cancel-pin', () => { pinDraft = null; $('comment-input').value = ''; $('comment-form').hidden = true; $('comment').focus(); });
  runtime.comments.onChange(safely(refreshComments)); safely(refreshComments)();

  // The canvas page binds its nested board frames separately. Direct board
  // URLs and free-form pages use this identical engine for their main frame.
  const standaloneEditor = !readOnly && (kind === 'html' || (kind === 'canvas' && path !== 'index.html'))
    ? window.ArtifactEditor.create({
      root: ui, stage: $('stage'), version: shown,
      readFile: (file, version) => runtime.readFile(file, {version}),
      saveFile: (file, text, version) => runtime.saveFile(file, text, {version}),
      onComment(node) { const box = node.getBoundingClientRect(); composePin(capture(node.ownerDocument, node, box.right, box.top)); },
      notice, onStatus(state) {
        editStatus.dataset.state = state.status;
        editStatus.value = ({pending: 'Unsaved', saving: 'Saving…', saved: 'Saved', error: 'Save failed · retrying'})[state.status] ?? '';
        editStatus.title = state.error;
      },
    }) : null;
  const editStatus = el('output', '', 'pizza-editor-status');
  if (standaloneEditor) {
    editStatus.setAttribute('aria-live', 'polite');
    $('edit').before(editStatus);
    $('edit').textContent = 'Edit elements';
    runtime.onVersion(n => standaloneEditor.onVersion(n));
    window.addEventListener('pizza:saved', ({detail}) => { shown = Math.max(shown, detail); standaloneEditor.onVersion(detail); safely(versions)(); });
  }

  function textTarget(target) {
    if (!target?.closest || target.closest('.ask,input,textarea,select,canvas,script,style,[data-pizza-ui]')) return null;
    for (let el = target; el && el !== target.ownerDocument.body; el = el.parentElement) {
      if (!normalize(el.textContent) || el.childElementCount > 25) return null;
      if (el.matches(editableSelector) || [...el.childNodes].some(node => node.nodeType === 3 && normalize(node.data))) return el;
    }
    return null;
  }
  function leaveEdit(restore = false) {
    if (!edit) return;
    const state = edit; edit = null;
    if (state.contenteditable == null) state.node.removeAttribute('contenteditable');
    else state.node.setAttribute('contenteditable', state.contenteditable);
    if (restore) { state.node.innerHTML = state.html; state.node.style.fontSize = state.oldFont; state.node.style.textAlign = state.oldAlign; }
    state.fallback?.remove(); state.controller.abort(); $('toolbar').hidden = $('outline').hidden = true;
  }
  function sourceFor(ctx) {
    if (ctx.board || kind === 'html') return ctx.file;
    return kind === 'document' ? 'content.md' : 'content.json';
  }
  function fileRuntime(ctx) {
    try { return iframe.contentWindow?.pizza ?? runtime; } catch { return runtime; }
  }
  function editSource(ctx, source, patch) {
    if (ctx.board || kind === 'html') return patchHtml(source, patch);
    if (kind === 'document') {
      const edits = getMarkdownEdits(source), raw = source.replace(markdownPatch, '');
      const safePlain = patch.text.replace(/[\\`*_\[\]{}<>#+!|~-]/g, '\\$&').replace(/\n/g, ' ');
      return withMarkdownEdits(replaceUnique(raw, patch.before, safePlain) ?? raw, putPatch(edits, patch));
    }
    const model = JSON.parse(source);
    if (kind !== 'canvas' && patch.text.trim()) replaceModelValue(model, patch.before, patch.text);
    putPatch(model._pizzaEdits ??= [], patch);
    return JSON.stringify(model, null, 2) + '\n';
  }
  async function finishEdit() {
    if (!edit) return true;
    if (edit.saving) return edit.saving;
    const state = edit, { node, ctx } = state;
    const text = state.fallback ? state.fallback.value : node.textContent;
    const html = state.fallback ? (() => { const div = el('div', text); return div.innerHTML; })() : richFragment(document, node);
    const patch = { selector: state.selector, before: state.before, html, text, font: state.font, align: state.align };
    if (html === state.clean && !state.changed && text === state.before) { leaveEdit(); return true; }
    const file = sourceFor(ctx), api = fileRuntime(ctx);
    state.saving = (async () => {
      try {
        const source = await api.readFile(file);
        if (state.version !== api.artifact.version) throw new Error('A newer version exists. Copy your edit before refreshing.');
        const next = editSource(ctx, source, patch);
        const result = await api.saveFile(file, next);
        if (!ctx.board && kind !== 'html') putPatch(ctx.edits, patch);
        if (edit === state) { decorate(node, patch); leaveEdit(); }
        shown = result.version; safely(versions)(); notice(`Saved as version ${result.version}.`); return true;
      } catch (e) { notice(e.message || 'Could not save this edit.'); return false; }
      finally { state.saving = null; }
    })();
    return state.saving;
  }
  function editingFocus(state) {
    return state.node.contains(state.ctx.doc.activeElement) || $('toolbar').contains(ui.activeElement) || (state.fallback && state.fallback === ui.activeElement);
  }
  function maybeBlur(state) { setTimeout(() => { if (edit === state && !state.holdFocus && !editingFocus(state)) finishEdit(); }, 0); }
  async function startEdit(ctx, target) {
    const node = textTarget(target);
    if (!node || edit?.node === node || (edit && !await finishEdit())) return;
    const state = edit = { ctx, node, selector: locator(node), before: node.textContent, html: node.innerHTML, clean: richFragment(document, node),
      contenteditable: node.getAttribute('contenteditable'), oldFont: node.style.fontSize, oldAlign: node.style.textAlign,
      font: fonts.has(node.style.fontSize) ? node.style.fontSize : null, align: alignment.has(node.style.textAlign) ? node.style.textAlign : null,
      version: fileRuntime(ctx).artifact.version, controller: new AbortController() };
    const { signal } = state.controller, toolbar = $('toolbar');
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    toolbar.replaceChildren(); toolbar.hidden = false;
    const command = (name, value) => { node.focus(); ctx.doc.execCommand(name, false, value); schedule(); };
    const tool = (label, fn, name = label) => {
      const button = btn(label, fn, name);
      button.addEventListener('pointerdown', e => e.preventDefault()); toolbar.append(button); return button;
    };
    if (!svg) {
      const styles = el('select'); styles.setAttribute('aria-label', 'Text style');
      for (const [label, value] of [['Text style', ''], ['Title', '1.65em'], ['Heading', '1.25em'], ['Small', '.85em']]) styles.append(new Option(label, value));
      styles.value = state.font || '';
      styles.addEventListener('change', () => { state.font = styles.value || null; state.changed = true; node.style.fontSize = styles.value; node.focus(); schedule(); });
      toolbar.append(styles);
      tool('B', () => command('bold'), 'Bold'); tool('I', () => command('italic'), 'Italic'); tool('U', () => command('underline'), 'Underline');
      tool('Link', () => { state.holdFocus = true; const value = prompt('Link URL'); const href = linkUrl(value); if (href) command('createLink', href); else if (value) notice('Use a relative URL, HTTP(S), or email link.'); state.holdFocus = false; });
      tool('• List', () => command('insertUnorderedList'), 'Bulleted list'); tool('1. List', () => command('insertOrderedList'), 'Numbered list');
      const align = el('select'); align.setAttribute('aria-label', 'Alignment');
      for (const [label, value] of [['Align', ''], ['Left', 'left'], ['Center', 'center'], ['Right', 'right'], ['Justify', 'justify']]) align.append(new Option(label, value));
      align.value = state.align || '';
      align.addEventListener('change', () => { state.align = align.value || null; state.changed = true; node.style.textAlign = align.value; node.focus(); schedule(); });
      toolbar.append(align);
    }
    tool('Comment', async () => { const box = node.getBoundingClientRect(); const anchor = capture(ctx.doc, node, box.right, box.top); if (await finishEdit()) { setMode('comment'); composePin(anchor); } });
    tool('Cancel', () => { if (!state.saving) leaveEdit(true); }); tool('Save', finishEdit).className = 'primary';
    toolbar.addEventListener('focusout', () => maybeBlur(state), { signal });
    const key = e => {
      if (e.key === 'Escape') { if (!state.saving) leaveEdit(true); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); finishEdit(); }
      if (e.key === 'Tab' && !e.shiftKey && (e.target === node || e.target === state.fallback)) { e.preventDefault(); toolbar.querySelector('select,button')?.focus(); }
    };
    if (svg) {
      state.fallback = el('input', undefined, 'edit-fallback'); state.fallback.value = state.before;
      state.fallback.setAttribute('aria-label', 'Edit diagram text'); ui.append(state.fallback); state.fallback.focus(); state.fallback.select();
    } else {
      node.setAttribute('contenteditable', 'true'); node.focus({ preventScroll: true });
      const range = ctx.doc.createRange(); range.selectNodeContents(node); ctx.doc.defaultView.getSelection().removeAllRanges(); ctx.doc.defaultView.getSelection().addRange(range);
      node.addEventListener('paste', e => { e.preventDefault(); command('insertText', e.clipboardData.getData('text/plain')); }, { signal });
      node.addEventListener('drop', e => e.preventDefault(), { signal });
    }
    const input = state.fallback ?? node;
    input.addEventListener('keydown', key, { signal }); input.addEventListener('blur', () => maybeBlur(state), { signal });
    input.addEventListener('input', schedule, { signal }); toolbar.addEventListener('keydown', key, { signal }); schedule();
  }

  function detach(ctx) {
    if (edit?.ctx === ctx) { notice('The page changed. The unsaved edit was closed.'); leaveEdit(); }
    ctx.stopElementEditor?.();
    resetKeys(ctx); ctx.observer.disconnect(); ctx.controller.abort(); frames.delete(ctx.doc);
  }
  function watch(frame, board = null) {
    let doc;
    try { doc = frame.contentDocument; } catch { return; }
    if (!doc?.body || doc.URL === 'about:blank') return;
    for (const ctx of frames.values()) if (ctx.frame === frame) { if (ctx.doc === doc) return; detach(ctx); }
    const provider = doc.defaultView.pizza;
    const file = board || provider?.page.path || path;
    const ctx = { frame, doc, file, board: board || (file !== 'index.html' ? file : null), keys: [], edits: [], controller: new AbortController() };
    const { signal } = ctx.controller; frames.set(doc, ctx);
    if (frame === iframe && standaloneEditor) ctx.stopElementEditor = standaloneEditor.watch(frame, {
      file, board: ctx.board ?? (kind === 'canvas' ? file : null), enabled: () => mode === 'edit', version: provider?.artifact.version ?? shown,
    });
    const sync = () => {
      for (const entry of ctx.edits) {
        const node = query(doc, entry.selector);
        if (node && edit?.node !== node) decorate(node, entry);
      }
      if (frame === iframe) {
        for (const nested of doc.querySelectorAll('iframe[data-pizza-board]')) {
          if (nested.pizzaWatched) continue;
          nested.pizzaWatched = true;
          const bind = () => watch(nested, nested.dataset.pizzaBoard);
          nested.addEventListener('load', bind, { signal }); bind();
        }
        for (const nested of frames.values()) if (!nested.frame.isConnected || (nested.frame !== frame && nested.frame.ownerDocument !== doc)) detach(nested);
      }
      schedule();
    };
    ctx.observer = new MutationObserver(sync); ctx.observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
    if (!ctx.board && kind === 'diagram') {
      const fetchEdits = safely(async () => {
        const source = await provider?.readFile(sourceFor(ctx));
        ctx.edits = typeof source !== 'string' ? [] : kind === 'document' ? getMarkdownEdits(source) : JSON.parse(source)._pizzaEdits || [];
        sync();
      });
      fetchEdits(); provider?.onVersion(fetchEdits);
    }
    function choose(e) {
      if (e.defaultPrevented || (edit?.node.contains(e.target)) || !e.target?.closest || e.target.closest('[data-pizza-ui]')) return;
      if (!readOnly && mode === 'comment') {
        e.preventDefault(); e.stopImmediatePropagation();
        const box = e.target.getBoundingClientRect();
        composePin(capture(doc, e.target, e.type === 'keydown' ? box.right : e.clientX, e.type === 'keydown' ? box.top : e.clientY));
      } else if (!readOnly && !canvasPage && !standaloneEditor && !structuredKind && mode === 'edit' && textTarget(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); startEdit(ctx, e.target); }
    }
    doc.addEventListener('click', choose, { capture: true, signal });
    doc.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !edit && (!canvasPage || mode === 'comment')) { setMode('browse'); openDrawer(''); if (!canvasPage) $('edit').focus(); }
      else if (e.key === 'Enter' && !e.isComposing) choose(e);
    }, { capture: true, signal });
    doc.defaultView.addEventListener('scroll', schedule, { capture: true, signal });
    doc.defaultView.addEventListener('resize', schedule, { signal });
    doc.defaultView.addEventListener('pizza:saved', e => { if (e.detail > shown) { shown = e.detail; safely(versions)(); } }, { signal });
    doc.defaultView.addEventListener('pizza:geometry', e => { if (e.detail?.zoom) $('zoom').value = `${Math.round(e.detail.zoom * 100)}%`; schedule(); }, { signal });
    doc.defaultView.addEventListener('pizza:tool', e => { if (!readOnly && !canvasPage) setMode(e.detail === 'text' ? 'edit' : 'browse'); }, { signal });
    if (mode !== 'browse') setMode(mode);
    sync();
    if (frame === iframe) {
      const z = doc.defaultView.pizzaCanvas?.zoom;
      if (z) $('zoom').value = `${Math.round(z * 100)}%`;
    }
  }
  // Canvas consumes the shared element editor; the board app itself just owns frames and tools.
  const canvasEditor = canvasPage && !readOnly ? window.ArtifactEditor?.create({
    root: ui, stage: $('stage'), version: runtime.artifact.version, notice,
    readFile: (file, version) => runtime.readFile(file, { version }),
    saveFile: (file, text, version) => runtime.saveFile(file, text, { version }),
    onComment: element => {
      const box = element.getBoundingClientRect(); composePin(capture(element.ownerDocument, element, box.right, box.top));
    },
    onStatus: state => {
      const output = $('canvas-edit-status');
      output.value = { pending:'Unsaved', saving:'Saving…', saved:'Saved', error:'Save failed' }[state.status] || '';
      output.hidden = !output.value;
      if (state.status === 'error') notice(state.error);
    },
  }) : null;
  const canvasBindings = new Map();
  function refreshCanvasEditor() {
    const page = canvas();
    if (!canvasEditor || !page) return;
    canvasEditor.setEnabled(mode !== 'comment' && page.tool === 'select' && !page.state.playing);
  }
  function wireCanvas() {
    const child = iframe.contentWindow;
    if (!canvasPage || !child?.pizzaCanvas) return;
    const page = child.pizzaCanvas;
    let observer;
    function sync({ reload } = {}) {
      for (const [frame, binding] of canvasBindings) if (!frame.isConnected || (frame === reload && frame.contentDocument !== binding.doc)) {
        binding.detach(); canvasBindings.delete(frame);
      }
      if (!canvasEditor) return;
      for (const frame of child.document.querySelectorAll('iframe[data-pizza-board]')) {
        if (canvasBindings.has(frame) || frame.hasAttribute('srcdoc') || frame.contentDocument?.URL === 'about:blank' || !frame.contentDocument?.body) continue;
        const file = frame.dataset.pizzaBoard;
        canvasBindings.set(frame, { doc: frame.contentDocument, detach: canvasEditor.watch(frame, {
          file, board: file, version: Number(frame.dataset.pizzaBoardVersion) || runtime.artifact.version, enabled: () => page.isBoardEditable(frame),
        }) });
      }
      canvasEditor.invalidateGeometry();
    }
    const observeState = (state = page.state) => {
      $('play').disabled = !state.canPlay;
      $('play').textContent = state.playing ? '■ Stop' : '▷ Play';
      $('play').setAttribute('aria-pressed', state.playing); refreshCanvasEditor(); sync();
    };
    const canvasBody = child.document.body;
    const stopBoardActions = canvasEditor?.onChange(({element}) => {
      canvasBody.toggleAttribute('data-pizza-selecting-element', !!element);
    });
    child.addEventListener('pizza:board-load', e => sync({ reload: e.detail.frame }));
    child.addEventListener('pizza:canvas-state', e => observeState(e.detail));
    child.addEventListener('pizza:tool', refreshCanvasEditor);
    child.addEventListener('pizza:clear-element', () => canvasEditor?.select(null));
    child.addEventListener('pizza:geometry', () => canvasEditor?.invalidateGeometry());
    child.addEventListener('pagehide', () => { stopBoardActions?.(); observer?.disconnect(); for (const binding of canvasBindings.values()) binding.detach(); canvasBindings.clear(); }, { once: true });
    observer = new MutationObserver(() => sync()); observer.observe(child.document.getElementById('content'), { childList: true, subtree: true });
    observeState();
    page.setCommenting(mode === 'comment');
    if (drawer === 'tweaks') page.showTweaks($('tweaks-fields'));
  }
  window.addEventListener('pizza:saved', e => {
    const n = e.detail;
    canvas()?.workspaceSaved(n); canvasEditor?.onVersion(n);
    if (n > shown) { shown = n; safely(versions)(); }
  });
  if (canvasPage) runtime.onVersion(n => { runtime.adoptVersion(n); canvasEditor?.onVersion(n); });
  new ResizeObserver(schedule).observe($('stage'));
  iframe.addEventListener('load', () => { watch(iframe); wireCanvas(); });
  if (!readOnly) {
    const wide = matchMedia('(min-width: 1280px)');
    const defaultDrawer = () => { if (!drawerChosen) openDrawer('', true); };
    wide.addEventListener('change', defaultDrawer); defaultDrawer();
  }
  iframe.src = childURL;
})();
