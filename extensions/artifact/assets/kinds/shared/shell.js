(() => {
  'use strict';
  const encodedPath = file => file.split('/').map(encodeURIComponent).join('/');
  const jsonForMarkup = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const PATCH = 'pi-page-overrides';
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
  // For built-in kinds without HTML source, preserve the renderer's model and
  // replace a source value only if the rendered string is unambiguous.
  function replaceModelValue(model, before, after) {
    const paths = [];
    const visit = obj => {
      if (!obj || typeof obj !== 'object') return;
      for (const key of Object.keys(obj)) {
        if (key === '_piEdits') continue;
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
      const url = new URL(text, 'https://pi.invalid/');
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
        // Also replay edits in a downloaded board opened without pi.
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
    module.exports = { encodedPath, jsonForMarkup, replaceModelValue, linkUrl, putPatch, foldVersions };
    return;
  }

  let runtime = window.pi;
  if (runtime?.page.mode !== 'shell') return;
  const lifetime = new AbortController(), {signal} = lifetime;
  const runtimeLeave = window.piLeaveViewer;
  const { current, path } = runtime.page;
  let {readOnly} = runtime.page;
  const kind = runtime.artifact.kind, canvasPage = kind === 'canvas' && path === 'index.html';
  const structuredKind = ['document', 'slides', 'dashboard', 'whiteboard', 'graph'].includes(kind);
  const host = document.createElement('pi-workspace');
  const ui = host.attachShadow({ mode: 'open' });
  ui.innerHTML = `<link rel="stylesheet" href="/_shell.css">
    <div class="workspace">
      <header class="bar" aria-label="Artifact controls">
        <a class="brand" href="/" aria-label="All artifacts" title="All artifacts">${ARTIFACT_MARK}</a>
        <details class="menu"><summary class="title" id="title"></summary><div class="popup history-popup">
          <button id="open-chat">Open Pi chat</button><button id="rename">Rename artifact</button><button id="duplicate">Duplicate artifact</button>
          <button id="comment" aria-expanded="false" aria-controls="comments-drawer">Show comment list</button><button id="toggle-pins" aria-pressed="false">Show pins</button><button id="add-pin" aria-pressed="false">Pin comments</button>
          <div class="version-heading" id="version-heading">Version history</div><div class="version-list" id="versions" role="group" aria-labelledby="version-heading"></div>
          <button id="delete" class="danger">Delete artifact</button>
        </div></details><span class="readonly" id="readonly" hidden>Read-only version</span>
        <button id="latest" hidden>View latest</button><button id="restore" hidden>Restore this version…</button><span class="grow"></span>
        <button class="icon-action" id="annotate" aria-label="Annotate" aria-pressed="false" title="${kind === 'document' ? 'Annotate · Select text, or Ctrl-click a block' : 'Annotate'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 4H6a2 2 0 0 0-2 2v13l4-3h6a2 2 0 0 0 2-2v-1M12 12l1-3 6.5-6.5a1.6 1.6 0 0 1 2.2 2.2L15 11z"/></svg></button><button id="edit" aria-pressed="false">Edit text</button><output id="edit-status" class="pi-editor-status" aria-live="polite" hidden></output>
        <button class="icon-action" id="tweaks" aria-label="Tweaks" title="Tweaks" aria-expanded="false" aria-controls="tweaks-drawer" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h8m4 0h6M3 12h2m4 0h12M3 18h11m4 0h3"/><circle cx="13" cy="6" r="2"/><circle cx="7" cy="12" r="2"/><circle cx="16" cy="18" r="2"/></svg></button>
        <details class="menu zoom"><summary aria-label="Zoom"><output id="zoom">100%</output></summary><div class="popup"><button id="fit">Fit</button><button id="actual">100%</button><button id="zoom-out">Zoom out</button><button id="zoom-in">Zoom in</button></div></details>
      </header>
      <div class="work"><main class="stage" id="stage" aria-label="Artifact page"></main>
        <aside class="drawer" id="comments-drawer" aria-label="Artifact comments" hidden><header><h2>Comments</h2><button id="close-comments" aria-label="Close comments">×</button></header>
          <div class="scroll" id="threads"></div>
          <form class="compose" id="comment-form" hidden><p id="anchor-label" class="muted"></p><textarea id="comment-input" aria-label="Pinned comment" placeholder="Write a comment…" required></textarea><div class="actions"><button class="primary">Post</button><button type="button" id="cancel-pin">Cancel</button></div></form>
        </aside>
        <aside id="tweaks-drawer" aria-label="Board tweaks" hidden><button id="close-tweaks" title="Close tweaks" aria-label="Close tweaks">×</button><div class="tweaks" id="tweaks-fields"></div></aside>
      </div>
    </div>
    <div class="marks" id="marks" aria-label="Comment pins" hidden></div><div class="outline" id="outline" hidden></div>
    <div class="toolbar" id="toolbar" role="group" aria-label="Text formatting" hidden></div><p class="toast" id="toast" role="status" hidden></p>`;
  host.inert = document.documentElement.hasAttribute('data-opening');
  document.body.append(host);
  const $ = id => ui.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const btn = (name, action, title) => { const e = el('button', name); e.type = 'button'; if (title) { e.title = title; e.setAttribute('aria-label', title); } e.addEventListener('click', action); return e; };
  const date = stamp => new Date(stamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  let toastTimer;
  function notice(text) { if (signal.aborted) return; clearTimeout(toastTimer); $('toast').textContent = text; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500); }
  const safely = fn => async (...args) => { const source=runtime; try { return await fn(...args); } catch (e) { if (source===runtime) notice(e.message || 'The request failed'); } };
  if (document.querySelector('meta[name="pi-artifact"]')?.dataset.cached) notice('Showing the local copy. GitHub sync is unavailable.');
  const action = (id, fn) => $(id).addEventListener('click', safely(fn));
  const {alignMenu} = window.ArtifactEditToolbar;
  for (const menu of ui.querySelectorAll('.menu')) {
    menu.addEventListener('toggle', () => {
      if (!menu.open) return;
      for (const other of ui.querySelectorAll('.menu[open]')) if (other !== menu) other.open = false;
      alignMenu(menu);
    });
    menu.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { e.stopPropagation(); menu.open = false; menu.querySelector('summary').focus(); } });
    for (const button of menu.querySelectorAll('button')) button.addEventListener('click', () => { menu.open = false; menu.querySelector('summary').focus(); });
  }
  window.addEventListener('resize', () => ui.querySelectorAll('.menu[open]').forEach(alignMenu), {signal});
  ui.addEventListener('pointerdown', e => { for (const menu of ui.querySelectorAll('.menu[open]')) if (!menu.contains(e.target)) menu.open = false; });
  function contentFrame() {
    const frame = el('iframe'); frame.title = runtime.artifact.title; frame.allowFullscreen = true;
    if (kind === 'canvas' && path !== 'index.html') frame.sandbox = 'allow-same-origin';
    return frame;
  }
  let iframe = contentFrame();
  const childURL = new URL(runtime.page.base + encodedPath(path), location.origin);
  const selfURL = new URL(location.href);
  childURL.search = selfURL.search;
  childURL.searchParams.set('p', '1');
  childURL.hash = selfURL.hash;
  const opening = document.querySelector('.opening'), initial = new AbortController();
  iframe.inert = true;
  $('stage').append(iframe, opening);
  function revealView(state = 'true') {
    if (signal.aborted) return;
    if (!readOnly && !initial.signal.aborted && state === 'true') fetch(current + '_opened', {method:'POST', keepalive:true}).catch(() => {});
    initial.abort(); opening.remove(); iframe.inert = false;
    document.documentElement.dataset.piViewReady = state;
  }
  function syncChrome() {
    if (signal.aborted) return;
    $('title').textContent = $('title').title = iframe.title = runtime.artifact.title;
    document.title = `${runtime.artifact.title} · Pi artifacts`;
    $('latest').hidden = $('readonly').hidden = !readOnly;
    $('restore').hidden = true;
    if (readOnly) $('readonly').textContent = `Read-only version ${runtime.artifact.version}`;
    $('open-chat').hidden = !runtime.artifact.owner;
    $('rename').hidden = $('duplicate').hidden = $('delete').hidden = $('add-pin').hidden = readOnly;
    $('annotate').hidden = readOnly;
    $('edit').hidden = readOnly || canvasPage || structuredKind;
    $('tweaks').hidden = !canvasPage;
  }
  syncChrome();
  const canvas = () => canvasPage ? iframe.contentWindow?.piCanvas : null;
  async function flushEdits() {
    return await finishEdit() && await canvas()?.flush() !== false && await elementEditor?.flush() !== false && await iframe.contentWindow?.piKind?.flush?.() !== false;
  }
  ui.querySelector('.brand').addEventListener('click', safely(async e => {
    if (e.button || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    if (window.piShowLibrary) await window.piShowLibrary();
    else if (await flushEdits() && !signal.aborted) location.assign('/');
  }));
  action('open-chat', () => window.piOpenChat(runtime.artifact.id));
  action('rename', async () => {
    const value = prompt('Artifact name', runtime.artifact.title)?.trim();
    if (!value || value === runtime.artifact.title || !await flushEdits()) return;
    await runtime.manage.rename(value); syncChrome();
  });
  action('duplicate', async () => {
    if (!await flushEdits()) return;
    const { id } = await runtime.manage.duplicate(); if (!signal.aborted) location.assign(`/a/${id}/`);
  });
  action('delete', async () => {
    if (!await confirmArtifactDelete(ui, runtime.artifact.title) || signal.aborted) return;
    await runtime.manage.delete();
    if (signal.aborted) return;
    if (window.piShowLibrary) await window.piShowLibrary({deleted:true}); else location.assign('/');
  });
  let shown = runtime.artifact.version;
  const historyUrl = prefix => prefix + (path === 'index.html' ? '' : encodedPath(path)) + location.hash;
  let versionsTicket = 0, navigation, displayedURL = location.href;
  // Load a real, version-bound page behind the current one. iframe.onload alone is too
  // early for built-in kinds: the blank template can load before its model or images.
  function viewReady(frame, builtIn, signal) {
    return new Promise((resolve,reject) => {
      let raf;
      const finish = error => { cancelAnimationFrame(raf); clearTimeout(timer); signal.removeEventListener('abort',cancel); error ? reject(error) : resolve(); };
      const cancel = () => finish(signal.reason);
      const timer = setTimeout(() => finish(Error('That version did not finish loading. The previous view is still open.')),30000);
      const inspect = () => {
        const doc = frame.contentDocument;
        if (doc && doc.URL !== 'about:blank') {
          const status = doc.documentElement?.dataset.piViewReady;
          if (status === 'error') return finish(Error('Could not load this version. The previous view is still open.'));
          if (status === 'true' || (!builtIn && status !== 'pending' && doc.readyState === 'complete')) {
            raf=requestAnimationFrame(() => finish()); return;
          }
        }
        raf=requestAnimationFrame(inspect);
      };
      signal.addEventListener('abort',cancel,{once:true}); if (signal.aborted) cancel(); else inspect();
    });
  }
  async function switchView(href, fromHistory = false) {
    if (lifetime.signal.aborted) return;
    const url = new URL(href, location.origin), relative = url.pathname.slice(current.length);
    const file = path === 'index.html' ? '' : encodedPath(path);
    const prefix = /^v\/([1-9]\d*)\//.exec(relative), number = prefix && Number(prefix[1]);
    if (url.origin !== location.origin || !url.pathname.startsWith(current) || relative.slice(prefix?.[0].length || 0) !== file) return;
    navigation?.abort();
    if ((readOnly ? shown : null) === number) { displayedURL=url.href; return; }
    const job = navigation = new AbortController(), {signal} = job;
    const root = prefix ? current + prefix[0] : current;
    let next;
    try {
      if (review?.busy || !await flushEdits()) throw Error('Finish saving or sending before changing versions.');
      signal.throwIfAborted();
      const response = await fetch(`${root}_view?${new URLSearchParams({file:path})}`,{signal,cache:'no-store'});
      if (!response.ok) throw Error('This file is not available in that version.');
      const view = await response.json(); signal.throwIfAborted();
      next = contentFrame(); next.setAttribute('data-pi-staging',''); next.inert=true; next.setAttribute('aria-hidden','true');
      next.style.cssText=iframe.style.cssText;
      next.piInitialCanvasView=canvas()?.snapshotView?.();
      const source=new URL(url); source.searchParams.set('p','1'); next.src=source.href;
      $('stage').append(next);
      await viewReady(next, kind !== 'html' && path === 'index.html', signal);
      // The outgoing page stays usable during a slow request. Save changes made in that interval too.
      if (review?.busy || !await flushEdits()) throw Error('Finish saving or sending before changing versions.');
      signal.throwIfAborted();
      const active=window.piWorkspaceRuntime.activate(view,next);
      setMode('browse');
      for (const ctx of [...frames.values()]) if (frames.has(ctx.doc)) detach(ctx);
      review?.dispose(); elementEditor?.dispose();
      const old=iframe; runtime=active; readOnly=runtime.page.readOnly; shown=runtime.artifact.version;
      iframe=next; iframe.removeAttribute('data-pi-staging'); iframe.inert=false; iframe.removeAttribute('aria-hidden');
      old.remove(); next=null; revealView();
      if (!fromHistory) history.pushState(null,'',url); displayedURL=url.href;
      syncChrome();
      $('edit-status').hidden=true; $('comment-form').hidden=true; pinDraft=null;
      syncPins(); lastComments=''; showComments(comments);
      review=makeReview(); bindEditor(); bindVersions(); bindComments();
      const mounted=iframe; mounted.addEventListener('load',()=>{if (iframe===mounted) watch(mounted);}); watch(mounted);
      // Mark the active link at commit, without closing the menu or moving keyboard focus.
      for (const link of $('versions').children) {
        if (link.dataset.version === String(shown)) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
      }
      safely(versions)(); schedule();
    } catch(error) {
      if (!signal.aborted) { if (fromHistory) history.replaceState(history.state,'',displayedURL); notice(error.message || 'Could not switch versions.'); }
    } finally { next?.remove(); if (navigation===job) navigation=null; }
  }
  window.addEventListener('popstate',()=>switchView(location.href,true),{signal});
  $('versions').addEventListener('click', safely(async e => {
    const link = e.target.closest('a');
    if (!link || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    await switchView(link.href);
  }));
  let renderedVersions, latestVersion;
  async function versions() {
    const ticket = ++versionsTicket;
    const entries = await runtime.versions.list();
    if (ticket !== versionsTicket) return;
    const menu = $('versions'), focused = menu.contains(ui.activeElement) ? ui.activeElement.dataset.version : undefined;
    const versionRows = foldVersions(entries);
    const latest = versionRows[0]?.n;
    const rowsKey = JSON.stringify(versionRows);
    if (rowsKey !== renderedVersions) menu.replaceChildren(...versionRows.map(row => {
      const {n, at, label, unpublished, includesEdits} = row;
      const text = unpublished ? 'Your edits' : label || 'Published version';
      const node = el('a'); node.dataset.version = n;
      node.href = historyUrl(n === latest ? current : `${current}v/${n}/`);
      const copy = el('span', undefined, 'version-copy'); copy.append(el('span', text, 'version-name'));
      const stamp = el('time', date(at)); stamp.dateTime = new Date(at).toISOString();
      const meta = el('span', undefined, 'version-meta'); meta.append(stamp);
      if (unpublished || includesEdits) meta.append(' · ' + (unpublished ? 'Unpublished' : 'Includes your edits'));
      copy.append(meta);
      node.title = text;
      node.append(el('span', `v${n}`, 'version-number'), copy);
      return node;
    }));
    renderedVersions=rowsKey;
    for (const link of menu.children) {
      if (link.dataset.version === String(shown)) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
    }
    latestVersion = entries.at(-1)?.n;
    $('restore').hidden = !readOnly || !(shown < latestVersion);
    if ($('title').parentElement.open) alignMenu($('title').parentElement);
    if (focused !== undefined) [...menu.children].find(link => link.dataset.version === focused)?.focus();
  }
  action('latest', () => switchView(historyUrl(current)));
  action('restore', async () => {
    const source = runtime, expected = latestVersion;
    if (!readOnly || $('restore').disabled || !confirm(`Restore version ${shown} as a new current version?`)) return;
    $('restore').disabled = true;
    try {
      if (!await flushEdits() || source !== runtime) return;
      await source.versions.restore(shown, expected);
      await switchView(historyUrl(current));
    } finally { $('restore').disabled = false; }
  });
  safely(versions)();

  let mode = 'browse', zoom = 1, drawer = '', pinDraft = null, pinVisibility;
  const spatial = () => iframe.contentWindow?.piCanvas ?? iframe.contentWindow?.piWhiteboard ?? iframe.contentWindow?.piGraph;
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
  action('tweaks', () => openDrawer(drawer === 'tweaks' ? '' : 'tweaks'));
  const closeTweaks = () => { openDrawer(''); $('tweaks').focus(); };
  action('close-tweaks', closeTweaks);
  ui.addEventListener('keydown', e => { if (!e.defaultPrevented && drawer === 'tweaks' && e.key === 'Escape') { e.preventDefault(); closeTweaks(); } });
  action('toggle-pins', () => {
    pinVisibility = $('marks').hidden; syncPins();
  });
  function syncPins() {
    const visible = pinVisibility ?? (mode === 'comment');
    $('marks').hidden = !visible;
    $('toggle-pins').textContent = visible ? 'Hide pins' : 'Show pins';
    $('toggle-pins').setAttribute('aria-pressed', visible); schedule();
  }
  function openDrawer(name) {
    if (name && mode === 'review') setMode('browse');
    drawer = name;
    $('comments-drawer').hidden = name !== 'comments';
    $('comment').setAttribute('aria-expanded', name === 'comments');
    $('comment').textContent = name === 'comments' ? 'Hide comment list' : 'Show comment list';
    $('tweaks').setAttribute('aria-expanded', name === 'tweaks'); $('tweaks-drawer').hidden = name !== 'tweaks';
    if (name === 'tweaks') elementEditor?.select(null);
    canvas()?.showTweaks?.(name === 'tweaks' ? $('tweaks-fields') : null);
    if (name !== 'comments' && mode === 'comment') setMode('browse');
    syncPins(); schedule();
  }
  async function toggleEdit() {
    if (edit && !await finishEdit()) return;
    if (mode === 'edit') { setMode('browse'); return; }
    setMode('edit'); notice(elementEditor ? 'Select an element, or double-click text to type.' : 'Click text to edit, or Tab to a text element and press Enter.');
  }
  function setMode(next) {
    mode = next; hoverNode = null;
    $('annotate').setAttribute('aria-pressed', mode === 'review');
    review?.setEnabled(mode === 'review');
    if (!canvasPage) elementEditor?.setEnabled(mode === 'edit');
    $('add-pin').setAttribute('aria-pressed', mode === 'comment'); syncPins();
    if (canvasPage) { iframe.contentWindow?.piCanvas?.setCommenting(mode === 'comment' || mode === 'review'); refreshCanvasEditor(); }
    const canvas = iframe.contentWindow?.piCanvas;
    if (canvas && ((mode === 'edit' && !['select', 'text'].includes(canvas.tool)) || (mode === 'comment' && canvas.tool !== 'select'))) canvas.setTool('select', false);
    $('edit').setAttribute('aria-pressed', mode === 'edit');
    for (const ctx of frames.values()) {
      if (kind === 'document' || kind === 'graph') ctx.doc.body.toggleAttribute('data-pi-reviewing', mode === 'review' || (kind === 'graph' && mode === 'comment'));
      if (kind === 'graph' && mode !== 'review') for (const node of ctx.doc.querySelectorAll('#board [data-id][tabindex]')) node.removeAttribute('tabindex');
      if (kind === 'document' && mode === 'review') { resetKeys(ctx); focusDocumentBlocks(ctx); }
      else if (mode === 'edit' || mode === 'comment' || mode === 'review') {
        if (ctx.keys.length) continue;
        for (const node of ctx.doc.querySelectorAll(kind === 'graph' ? '#board [data-id]' : editableSelector)) {
          if (!node.hasAttribute('tabindex') && !node.matches('a,button')) { node.tabIndex = 0; ctx.keys.push(node); }
        }
      } else resetKeys(ctx);
    }
  }
  action('edit', toggleEdit);
  function enterReview() { openDrawer(''); setMode('review'); }
  action('annotate', async () => {
    if (mode === 'review') { setMode('browse'); schedule(); return; }
    if (await flushEdits()) enterReview();
  });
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
  action('close-comments', () => { openDrawer(''); setMode('browse'); $('title').focus(); });
  function submit(form, field, fn) {
    form.addEventListener('submit', safely(async e => {
      e.preventDefault(); const value = field.value.trim(), button = form.querySelector('button');
      if (!value || button.disabled) return;
      button.disabled = true;
      try { await fn(value); if (field.value.trim() === value) field.value = ''; }
      finally { button.disabled = false; }
    }));
  }

  const frames = new Map(), pins = new Map();
  const editableSelector = 'h1,h2,h3,h4,h5,h6,p,span,small,li,dt,dd,td,th,blockquote,figcaption,label,summary,a,button,text,tspan';
  let comments = [], lastComments = '', commentsTicket = 0, edit = null, raf = 0;
  function resetKeys(ctx) { for (const node of ctx.keys) node.removeAttribute('tabindex'); ctx.keys = []; }
  function focusDocumentBlocks(ctx) {
    ctx.keys = ctx.keys.filter(node => node.isConnected);
    for (const node of ctx.doc.querySelectorAll('article.prose > :not([tabindex])')) { node.tabIndex = 0; ctx.keys.push(node); }
  }
  function schedule() { if (!signal.aborted && !raf) raf = requestAnimationFrame(position); }
  function capture(doc, target, x, y) {
    const ctx = frames.get(doc);
    if (canvasPage && ctx?.frame === iframe && target.closest('.canvas-viewport')) {
      const anchor = canvas()?.capturePoint(x, y); if (anchor) return anchor;
    }
    const graphId = kind === 'graph' && target.closest('#board [data-id]')?.dataset.id;
    return { board: ctx?.board ?? null, selector: graphId ? `#board [data-id="${CSS.escape(graphId)}"]` : locator(target), quote: normalize(target.textContent).slice(0, 180) || null, x: x + doc.defaultView.scrollX, y: y + doc.defaultView.scrollY };
  }
  function findAnchor(anchor) {
    if (canvasPage && !anchor.board && anchor.selector?.startsWith('[data-canvas-page=')) {
      const ctx = frames.get(iframe.contentDocument), point = canvas()?.locatePoint(anchor);
      return ctx && point ? { ctx, ...point } : undefined;
    }
    for (const ctx of frames.values()) {
      const markdown = kind === 'document' && anchor.board && ctx.doc.querySelector('article.prose')?.dataset.reviewFile === anchor.board;
      if ((!markdown && ctx.board !== (anchor.board ?? null)) || !ctx.frame.getBoundingClientRect().width) continue;
      const node = query(ctx.doc, anchor.selector);
      if (node?.getClientRects().length) {
        const rect = node.getBoundingClientRect();
        return { ctx, node, x: rect.right - 5, y: rect.top + 5 };
      }
      if (anchor.x != null && anchor.y != null) return { ctx, x: anchor.x - ctx.doc.defaultView.scrollX, y: anchor.y - ctx.doc.defaultView.scrollY };
    }
  }
  // Clip at each nested viewport before lifting to shell coordinates. A scrolled-off board
  // element must not leave a label floating over its neighbour when the canvas is zoomed.
  function visibleRect(doc, rect) {
    let {left, top, right, bottom} = rect;
    while (doc !== document) {
      const frame = doc.defaultView?.frameElement; if (!frame?.isConnected || !frame.offsetWidth) return null;
      left = Math.max(0, left); top = Math.max(0, top);
      right = Math.min(frame.clientWidth, right); bottom = Math.min(frame.clientHeight, bottom);
      if (right <= left || bottom <= top) return null;
      const b = frame.getBoundingClientRect(), sx = b.width / frame.offsetWidth, sy = b.height / frame.offsetHeight;
      left = b.left + (frame.clientLeft + left)*sx; top = b.top + (frame.clientTop + top)*sy;
      right = b.left + (frame.clientLeft + right)*sx; bottom = b.top + (frame.clientTop + bottom)*sy;
      doc = frame.ownerDocument;
    }
    return {left, top, right, bottom};
  }
  const nodeLabel = node => normalize(node.textContent) || normalize(node.getAttribute('alt') || node.getAttribute('aria-label'));
  // DOM Range and textContent both count UTF-16 units, including across inline markup.
  function phraseRects(node, {start, end, quote}) {
    if (node.textContent.slice(start, end) !== quote) return []; // The source changed; don't mark different words.
    const doc = node.ownerDocument, walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT), range = doc.createRange();
    const rects = [];
    for (let text, offset = 0; offset < end && (text = walker.nextNode()); offset += text.length) {
      if (offset + text.length <= start || !text.length) continue;
      range.setStart(text, Math.max(0, start - offset)); range.setEnd(text, Math.min(text.length, end - offset));
      for (const r of range.getClientRects()) {
        const visible = visibleRect(doc, r); if (visible) rects.push(visible);
      }
    }
    return rects;
  }
  function reviewGeometry(anchor) {
    const hit = findAnchor(anchor); if (!hit) return null;
    if (anchor.start != null) {
      const fragments = hit.node && phraseRects(hit.node, anchor);
      return fragments?.length ? {rect:fragments.at(-1), fragments} : null;
    }
    let rect;
    if (hit.node && (!anchor.quote || nodeLabel(hit.node).includes(anchor.quote))) rect = visibleRect(hit.ctx.doc, hit.node.getBoundingClientRect());
    else if (anchor.selector?.startsWith('[data-canvas-page=')) rect = visibleRect(hit.ctx.doc, {left:hit.x-2, top:hit.y-2, right:hit.x+2, bottom:hit.y+2});
    return rect ? {rect} : null;
  }
  let hoverNode = null;
  const makeReview = () => readOnly ? null : window.ArtifactReview.create({stage:$('stage'), trigger:$('annotate'), runtime, version:() => shown, notice, change:schedule,
    sent() { pinVisibility = true; setMode('browse'); safely(refreshComments)(); },
  });
  let review = makeReview();
  const reviewLayer = el('div'); $('stage').append(reviewLayer);
  const reviewMarks = window.ArtifactReviewMarks.create(reviewLayer, {
    activate(id) { const card = $(`thread-${id}`); if (card) { openDrawer('comments'); card.focus(); card.scrollIntoView({block:'nearest'}); } },
    edit:(id,text) => review.edit(id,text), leave:id => review.leave(id), done:() => $('annotate').focus(), send:() => review.send(),
  });
  function annotateNode(node, x, y, phrase, focus = true) {
    const doc = node.ownerDocument, anchor = capture(doc, node, x, y);
    const file = node.closest('article.prose')?.dataset.reviewFile;
    if (kind === 'document' && file) anchor.board = file;
    if (anchor.selector && !anchor.quote && !anchor.selector.startsWith('[data-canvas-page=')) anchor.quote = nodeLabel(node).slice(0,180) || null;
    if (phrase) Object.assign(anchor, phrase);
    const id = review.select(anchor); hoverNode = null;
    if (id) { position(); if (focus) reviewMarks.focus(id); }
  }
  function annotateRange(doc, range, focus = true) {
    if (!range || range.collapsed || !range.toString().trim()) return;
    const common = range.commonAncestorContainer;
    const node = (common.nodeType === 1 ? common : common.parentElement)?.closest('article.prose > *, article.prose');
    if (!node) return;
    const prefix = doc.createRange(); prefix.selectNodeContents(node); prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length, quote = range.toString(), box = range.getBoundingClientRect();
    // Keep touch selection handles until the reader taps the field to type.
    if (focus) doc.getSelection().removeAllRanges();
    annotateNode(node, box.right, box.top, {start, end:start + quote.length, quote}, focus);
  }
  function position() {
    raf = 0;
    const stage = $('stage').getBoundingClientRect();
    const drawing = mode === 'review', visible = [];
    if (drawing && review) review.items().forEach((n, i) => {
      const geom = reviewGeometry(n.anchor); if (geom) visible.push({...n, number:i+1, ...geom, editable:true, readOnly:review.busy});
    });
    if (!$('marks').hidden) comments.forEach((n, i) => {
      if (!n.batchId || n.resolved) return;
      const geom = reviewGeometry(n.anchor); if (geom) visible.push({...n, number:i+1, ...geom});
    });
    const covered = drawer && matchMedia('(max-width:650px)').matches;
    reviewMarks.render(covered ? [] : visible, !covered && drawing && hoverNode?.isConnected ? visibleRect(hoverNode.ownerDocument, hoverNode.getBoundingClientRect()) : null, stage);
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
  const displayName = document.querySelector('meta[name="pi-artifact"]').dataset.displayName || 'You';
  const authorName = author => author === 'agent' ? 'Pi' : displayName;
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
      card.append(el('div', `#${i + 1} · ${authorName(item.author)} · ${date(item.at)}${item.resolved ? ' · Resolved' : ''}`, 'muted'));
      if (item.anchor.quote) card.append(el('blockquote', item.anchor.quote));
      card.append(el('p', item.text));
      for (const reply of item.replies) {
        const entry = el('div', undefined, 'reply');
        entry.append(el('div', `${authorName(reply.author)} · ${date(reply.at)}`, 'muted'), el('p', reply.text)); card.append(entry);
      }
      const actions = el('div', undefined, 'actions');
      actions.append(btn('Go to pin', () => {
        const anchor = findAnchor(item.anchor);
        if (anchor?.node && item.anchor.board && canvasPage) { canvas()?.reveal(item.anchor.board); anchor.node.scrollIntoView({ block: 'center', inline: 'center' }); schedule(); }
      else if (anchor?.node) { anchor.node.scrollIntoView({ block: 'center', inline: 'center' }); schedule(); }
        else if (item.anchor.board && iframe.contentWindow?.piCanvas?.reveal(item.anchor.board)) notice('Opened the board’s canvas page.');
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
      if (item.resolved || item.batchId) return;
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
  action('cancel-pin', () => { pinDraft = null; $('comment-input').value = ''; $('comment-form').hidden = true; $('title').focus(); });
  function bindComments() { runtime.comments.onChange(safely(refreshComments)); safely(refreshComments)(); }
  bindComments();

  // One source history per workspace: the main HTML document or its canvas boards.
  const makeEditor = () => !readOnly && (kind === 'html' || kind === 'canvas') ? window.ArtifactEditor.create({
    root: ui, stage: $('stage'), version: shown, notice,
    readFile: (file, version) => runtime.readFile(file, {version}),
    saveFile: (file, text, version) => runtime.saveFile(file, text, {version}),
    onComment(node) { const box = node.getBoundingClientRect(); enterReview(); annotateNode(node, box.right, box.top); },
    onStatus({status, error}) {
      const out = $('edit-status');
      out.dataset.state = status; out.title = error;
      out.value = ({pending: 'Unsaved', saving: 'Saving…', saved: 'Saved', error: 'Save failed · retrying'})[status] ?? '';
      out.hidden = !out.value;
      if (status === 'error') notice(error);
    },
  }) : null;
  let elementEditor;
  function bindEditor() {
    elementEditor = makeEditor();
    if (elementEditor && !canvasPage) { $('edit').textContent = 'Edit elements'; elementEditor.setEnabled(false); }
  }
  bindEditor();

  function textTarget(target) {
    if (!target?.closest || target.closest('.ask,input,textarea,select,canvas,script,style,[data-pi-ui]')) return null;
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
    clearTimeout(state.blurTimer); state.fallback?.remove(); state.controller.abort(); $('toolbar').hidden = $('outline').hidden = true;
  }
  function sourceFor(ctx) {
    return ctx.board || kind === 'html' ? ctx.file : 'content.json';
  }
  function fileRuntime(ctx) {
    try { return iframe.contentWindow?.pi ?? runtime; } catch { return runtime; }
  }
  function editSource(ctx, source, patch) {
    if (ctx.board || kind === 'html') return patchHtml(source, patch);
    const model = JSON.parse(source);
    if (kind !== 'canvas' && patch.text.trim()) replaceModelValue(model, patch.before, patch.text);
    putPatch(model._piEdits ??= [], patch);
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
  function maybeBlur(state) { clearTimeout(state.blurTimer); state.blurTimer = setTimeout(() => { if (edit === state && !state.holdFocus && !editingFocus(state)) finishEdit(); }, 0); }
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
    if (ctx.frame === iframe) for (const child of frames.values()) if (child.frame.ownerDocument === ctx.doc) detach(child);
    ctx.stopElementEditor?.();
    resetKeys(ctx); ctx.observer.disconnect(); ctx.controller.abort(); frames.delete(ctx.doc);
  }
  function watch(frame, board = null) {
    if (lifetime.signal.aborted) return;
    let doc;
    try { doc = frame.contentDocument; } catch { return; }
    if (frames.has(doc)) return;
    for (const ctx of frames.values()) if (ctx.frame === frame) detach(ctx);
    if (!doc?.body || doc.URL === 'about:blank') return;
    const provider = doc.defaultView.pi;
    const file = board || provider?.page.path || path;
    const ctx = { frame, doc, file, board: board || (file !== 'index.html' ? file : null), keys: [], edits: [], controller: new AbortController() };
    const { signal } = ctx.controller; frames.set(doc, ctx);
    // New canvas boards show srcdoc until their versioned backing file exists.
    const sourceFrame = canvasPage ? board && !frame.hasAttribute('srcdoc') && doc.URL !== 'about:srcdoc' : frame === iframe;
    if (elementEditor && sourceFrame) {
      ctx.stopElementEditor = elementEditor.watch(frame, {
        file, board: ctx.board, enabled: canvasPage ? () => canvas()?.isBoardEditable(frame) : true,
        version: Number(frame.dataset.piBoardVersion) || provider?.artifact.version || shown,
      });
    }
    const sync = () => {
      if (kind === 'document' && mode === 'review') focusDocumentBlocks(ctx);
      for (const entry of ctx.edits) {
        const node = query(doc, entry.selector);
        if (node && edit?.node !== node) decorate(node, entry);
      }
      if (frame === iframe) {
        for (const nested of frames.values()) if (!nested.frame.isConnected) detach(nested);
      }
      schedule();
    };
    ctx.observer = new MutationObserver(sync); ctx.observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
    if (frame === iframe) {
      const bind = nested => watch(nested, nested.dataset.piBoard);
      doc.addEventListener('load', e => { if (e.target.matches?.('iframe[data-pi-board]')) bind(e.target); }, {capture: true, signal});
      doc.querySelectorAll('iframe[data-pi-board]').forEach(bind);
      if (canvas()) wireCanvas(doc, signal);
      const z = spatial()?.zoom;
      if (z) $('zoom').value = `${Math.round(z * 100)}%`;
    }
    if (!ctx.board && kind === 'diagram') {
      const fetchEdits = safely(async () => {
        const source = await provider?.readFile(sourceFor(ctx));
        if (signal.aborted) return;
        ctx.edits = typeof source !== 'string' ? [] : JSON.parse(source)._piEdits || [];
        sync();
      });
      fetchEdits(); provider?.onVersion(fetchEdits);
    }
    const chrome = '[data-pi-ui],.ask,.doc-options,.doc-tabs,.doc-margin,.toc,.slide-rail,.slide-operations,.toolbar,.tile-edit,.tile-layout-tools,.tile-resize,.tile-move,.pi-tool-handle';
    const pick = node => !node?.closest || node === doc.documentElement || node.closest(kind === 'html' || ctx.board ? '[data-pi-ui]' : chrome) ? null : kind === 'document' ? node.closest('article.prose > *, article.prose') : kind === 'graph' ? node.closest('#board [data-id]') : node;
    const options = {capture:true, signal};
    const docReview = () => kind === 'document' && mode === 'review';
    for (const event of ['pointerover','focusin']) doc.addEventListener(event, e => {
      if (mode === 'review') { hoverNode = !docReview() || e.ctrlKey ? pick(e.target) : null; schedule(); }
    }, options);
    doc.addEventListener('pointerout', e => { if (!e.relatedTarget) { hoverNode = null; schedule(); } }, options);
    // In documents the browser owns selection (including double-click and touch handles).
    // Wait for pointer release or Shift release before moving focus into the note.
    let touching = false, pointerHeld = false, selectionTimer;
    signal.addEventListener('abort', () => clearTimeout(selectionTimer), {once:true});
    const finishSelection = (delay = 0) => {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        const s = doc.getSelection();
        if (!signal.aborted && docReview() && !pointerHeld && s?.rangeCount) annotateRange(doc, s.getRangeAt(0), !touching);
      }, delay);
    };
    for (const event of ['pointerdown','beforeinput','dblclick','paste','cut','drop','dragstart']) doc.addEventListener(event, e => {
      if (mode !== 'review' || !pick(e.target) || ('button' in e && e.button !== 0)) return;
      if (docReview() && event === 'pointerdown') {
        clearTimeout(selectionTimer); touching = e.pointerType === 'touch'; pointerHeld = !e.ctrlKey;
        if (!e.ctrlKey) return;
      }
      if (!docReview() || event !== 'dblclick') e.preventDefault();
      e.stopImmediatePropagation();
    }, options);
    doc.addEventListener('pointerup', () => { if (pointerHeld) { pointerHeld = false; finishSelection(); } }, options);
    doc.addEventListener('pointercancel', () => { pointerHeld = false; clearTimeout(selectionTimer); }, options);
    doc.addEventListener('selectionchange', () => { if (docReview() && touching && !pointerHeld) finishSelection(120); }, options);
    doc.addEventListener('keyup', e => { if (docReview() && e.key === 'Shift') finishSelection(); }, options);
    doc.defaultView.addEventListener('pi:annotate', e => {
      const node = e.detail?.node;
      if (readOnly || kind !== 'document' || node?.ownerDocument !== doc || !node.isConnected) return;
      enterReview();
      if (e.detail.range) annotateRange(doc, e.detail.range);
      else { const r = node.getBoundingClientRect(); annotateNode(node, r.right, r.top); }
    }, {signal});
    function choose(e) {
      const target = !readOnly && mode === 'review' && pick(e.target);
      if (target) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (docReview() && e.type === 'click' && !e.ctrlKey) { finishSelection(); return; }
        const s = doc.getSelection();
        if (docReview() && e.type === 'keydown' && s?.rangeCount && !s.isCollapsed) { annotateRange(doc, s.getRangeAt(0)); return; }
        const box = target.getBoundingClientRect();
        annotateNode(target, e.type === 'keydown' ? box.left : e.clientX, e.type === 'keydown' ? box.top : e.clientY); return;
      }
      if (e.defaultPrevented || (edit?.node.contains(e.target)) || !e.target?.closest || e.target.closest('[data-pi-ui]')) return;
      if (!readOnly && mode === 'comment') {
        e.preventDefault(); e.stopImmediatePropagation();
        const box = e.target.getBoundingClientRect();
        composePin(capture(doc, e.target, e.type === 'keydown' ? box.right : e.clientX, e.type === 'keydown' ? box.top : e.clientY));
      } else if (!readOnly && !elementEditor && !structuredKind && mode === 'edit' && textTarget(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); startEdit(ctx, e.target); }
    }
    doc.addEventListener('click', choose, { capture: true, signal });
    doc.addEventListener('keydown', e => {
      if (docReview() && !e.isComposing && e.shiftKey && /^Arrow(Left|Right|Up|Down)$/.test(e.key) && pick(e.target)) {
        // A focused paragraph is not an editor. Give Shift+arrows a native text caret even without F7.
        const block = pick(e.target), s = doc.getSelection(), backward = ['ArrowLeft','ArrowUp'].includes(e.key);
        if (!s.rangeCount || !block.contains(s.focusNode) && s.isCollapsed) {
          const r = doc.createRange(); r.selectNodeContents(block); r.collapse(!backward); s.removeAllRanges(); s.addRange(r);
        }
        const horizontal = ['ArrowLeft','ArrowRight'].includes(e.key);
        const direction = horizontal ? e.key.slice(5).toLowerCase() : backward ? 'backward' : 'forward';
        const unit = !horizontal ? 'line' : e.ctrlKey || e.altKey ? 'word' : 'character';
        s.modify('extend', direction, unit);
        touching = false; e.preventDefault(); e.stopImmediatePropagation(); return;
      }
      if (e.key === 'Escape' && mode === 'review') { e.preventDefault(); e.stopImmediatePropagation(); setMode('browse'); $('annotate').focus(); }
      else if (e.key === 'Escape' && !edit && (!canvasPage || mode === 'comment')) { setMode('browse'); openDrawer(''); if (!canvasPage) $('edit').focus(); }
      else if (e.key === 'Enter' && !e.isComposing) choose(e);
    }, { capture: true, signal });
    doc.defaultView.addEventListener('scroll', schedule, { capture: true, signal });
    doc.defaultView.addEventListener('resize', schedule, { signal });
    doc.defaultView.addEventListener('pi:saved', e => { if (e.detail > shown) { shown = e.detail; review?.refresh(); safely(versions)(); } }, { signal });
    doc.defaultView.addEventListener('pi:geometry', e => {
      const label = e.detail?.zoom && `${Math.round(e.detail.zoom * 100)}%`;
      if (label && $('zoom').value !== label) $('zoom').value = label;
      elementEditor?.invalidateGeometry();
      if (mode === 'review' || edit || (!$('marks').hidden && comments.length)) schedule();
    }, { signal });
    doc.defaultView.addEventListener('pi:tool', e => { if (!readOnly && !canvasPage) setMode(e.detail === 'text' ? 'edit' : 'browse'); }, { signal });
    if (mode !== 'browse') setMode(mode);
    sync();
  }
  function refreshCanvasEditor() {
    const page = canvas();
    if (page) elementEditor?.setEnabled(mode !== 'comment' && mode !== 'review' && page.tool === 'select' && !page.state.playing);
  }
  function wireCanvas(doc, signal) {
    const child = doc.defaultView, page = child.piCanvas;
    page.prepareBuild?.(flushEdits);
    const observeState = (state = page.state) => {
      if (state.playing && (mode === 'review' || mode === 'comment')) setMode('browse');
      if (state.playing && drawer === 'tweaks') openDrawer('');
      ui.querySelector('.zoom').hidden = state.playing;
      refreshCanvasEditor();
    };
    const unsub = elementEditor?.onChange(({element}) => doc.body.toggleAttribute('data-pi-selecting-element', !!element));
    if (unsub) signal.addEventListener('abort', unsub, {once: true});
    child.addEventListener('pi:canvas-state', e => observeState(e.detail), {signal});
    child.addEventListener('pi:tool', refreshCanvasEditor, {signal});
    child.addEventListener('pi:clear-element', () => elementEditor?.select(null), {signal});
    observeState();
    page.setCommenting(mode === 'comment' || mode === 'review');
    if (drawer === 'tweaks') page.showTweaks($('tweaks-fields'));
  }
  window.addEventListener('pi:saved', e => {
    const n = e.detail;
    canvas()?.workspaceSaved(n); elementEditor?.onVersion(n);
    if (n > shown) { shown = n; review?.refresh(); safely(versions)(); }
  }, {signal});
  function bindVersions() { runtime.onVersion(n => {
    shown = n; review?.refresh();
    if (canvasPage) runtime.adoptVersion(n);
    elementEditor?.onVersion(n); safely(versions)();
  }); }
  bindVersions();
  const resize = new ResizeObserver(schedule); resize.observe($('stage'));
  const leave = window.piLeaveViewer = {
    get url() { return displayedURL; },
    async flush() {
      navigation?.abort();
      if (review?.busy) { notice('Wait for the review to finish sending.'); return false; }
      return await flushEdits() && !review?.busy;
    },
    dispose() {
      if (signal.aborted) return;
      lifetime.abort(); initial.abort(); navigation?.abort(); versionsTicket++; commentsTicket++;
      resize.disconnect(); cancelAnimationFrame(raf); clearTimeout(toastTimer); leaveEdit();
      for (const ctx of frames.values()) detach(ctx);
      elementEditor?.dispose(); review?.dispose(); runtimeLeave?.dispose(); host.remove();
      if (window.piLeaveViewer === leave) delete window.piLeaveViewer;
    },
  };
  iframe.addEventListener('load', () => watch(iframe), {signal});
  iframe.src = childURL;
  viewReady(iframe, kind !== 'html' && path === 'index.html', initial.signal).then(revealView, () => {
    if (initial.signal.aborted) return;
    // A renderer's own error explains the problem and can recover on a live update.
    if (iframe.contentDocument?.documentElement?.dataset.piViewReady === 'error') return revealView('error');
    document.documentElement.dataset.piViewReady = 'error';
    const retry = el('a', 'Reload'); retry.href = location.href;
    opening.replaceChildren(`Could not open ${runtime.artifact.title}.`, retry);
  });
})();
