(function boot(createRuntime) {
  'use strict';
  const meta = document.currentScript.previousElementSibling;
  if (!meta || meta.name !== 'pi-artifact') return;
  const initial = meta.dataset;
  let shell;
  if (initial.mode !== 'shell') try { shell = window.parent !== window && window.parent?.piWorkspaceRuntime; } catch { /* foreign frame */ }
  const ownFrame = shell && window.frameElement;
  let runtime = createRuntime(initial, shell && (() => ownFrame?.isConnected && ownFrame.contentDocument === document));
  window.pi = runtime.api;

  // Only the initial navigation carried a credential. Activating a staged page must not rewrite history.
  const address = new URL(location.href);
  if (address.searchParams.has('t')) {
    address.searchParams.delete('t');
    history.replaceState(history.state, '', address);
  }

  if (initial.mode === 'shell') {
    const children = new Map();
    let activeFrame, activeChild, disposed = false;
    const sameView = (child, shell, liveReload = false) => child.artifact.id === shell.artifact.id && child.artifact.kind === shell.artifact.kind &&
      child.artifact.owner === shell.artifact.owner && child.page.readOnly === shell.page.readOnly && child.page.path === shell.page.path &&
      (child.artifact.version === shell.artifact.version || (liveReload && !shell.page.readOnly && child.artifact.version > shell.artifact.version));
    function attach(frame, doc, child) {
      if (disposed || frame?.ownerDocument !== document || frame.contentDocument !== doc) { child.dispose(); return; }
      children.get(frame)?.child.dispose();
      children.set(frame, {doc, child});
      activeFrame ??= document.querySelector('pi-workspace')?.shadowRoot?.querySelector('.stage > iframe:not([data-pi-staging])');
      if (activeFrame === frame && sameView(child.api, runtime.api, true)) mount(frame);
      return () => { if (children.get(frame)?.child === child) children.delete(frame); };
    }
    function mount(frame) {
      const entry = children.get(frame);
      if (!entry || entry.doc !== frame.contentDocument) return; // A sandboxed static board has no runtime.
      activeChild = entry.child;
      entry.child.start(runtime.api);
    }
    const bridge = window.piWorkspaceRuntime = Object.freeze({ attach, activate(view, frame) {
      if (disposed || view?.mode !== 'shell' || view.id !== initial.id || view.kind !== initial.kind || typeof view.path !== 'string' || !view.path ||
          typeof view.title !== 'string' || !(view.owner === null || typeof view.owner === 'string') || ![true, false, 'true', 'false'].includes(view.historical) ||
          !/^[1-9]\d*$/.test(String(view.version)) || !Number.isSafeInteger(Number(view.version)) || frame?.localName !== 'iframe' || frame.ownerDocument !== document || !frame.isConnected || frame === activeFrame) {
        throw new Error('Invalid artifact view');
      }
      const next = createRuntime(view), entry = children.get(frame);
      // A failed navigation may have completed with an error document rather than the selected page.
      const staticBoard = view.kind === 'canvas' && view.path !== 'index.html';
      if (entry ? entry.doc !== frame.contentDocument || !sameView(entry.child.api, next.api) : !staticBoard) throw new Error('The staged artifact version changed. Try again.');
      runtime.dispose(); activeChild?.dispose(); activeChild = undefined;
      runtime = next; activeFrame = frame; window.pi = next.api;
      next.start(); mount(frame);
      return next.api;
    }});
    const leave = window.piLeaveViewer = {url:address.href, flush:() => true, dispose() {
      if (disposed) return;
      disposed = true; runtime.dispose();
      for (const {child} of children.values()) child.dispose();
      children.clear(); activeChild = activeFrame = undefined;
      if (window.piWorkspaceRuntime === bridge) delete window.piWorkspaceRuntime;
      if (window.pi === runtime.api) delete window.pi;
      if (window.piLeaveViewer === leave) delete window.piLeaveViewer;
    }};
  } else if (shell) {
    // Discarding a staged iframe cancels its reads even though it never acquired a write/stream lease.
    const detach = shell.attach(ownFrame, document, runtime);
    window.addEventListener?.('pagehide', event => { if (!event.persisted) { runtime.dispose(); detach?.(); } });
    return;
  }
  runtime.start();
})(function createRuntime(view, stillCurrent) {
  'use strict';
  const { id, kind, version, historical, mode, path, owner } = view;
  let title = view.title, seenVersion = Number(version), writeVersion = seenVersion, writing = 0, pendingVersion = 0;
  const artifact = Object.freeze({ id, get title() { return title; }, kind, owner: owner || null, get version() { return writeVersion; } });
  const current = `/a/${id}/`;
  const readOnly = historical === true || historical === 'true';
  const base = readOnly ? `${current}v/${version}/` : current;
  const versionHandlers = new Set();
  const dataHandlers = new Set();
  const commentHandlers = new Set();
  const chatHandlers = new Set();
  let chatEvents, lastChat = 0, writeQueue = Promise.resolve();
  let workspace, events, started = false, disposed = false;
  const controller = globalThis.AbortController && new AbortController();
  const currentView = () => !disposed && (!stillCurrent || stillCurrent());
  function check(write = false) {
    if (!currentView() || (write && !started)) throw new Error('This artifact view is no longer active');
  }
  const atVersion = n => n != null && !readOnly ? `${current}v/${Number(n)}/` : base;
  const keyPath = key => `_data/${encodeURIComponent(key)}`;
  const filePath = file => `_file/${file.split('/').map(encodeURIComponent).join('/')}`;

  async function request(path, method = 'GET', body, { root = base, raw = false, binary = false, restore = false, version: expected = writeVersion } = {}) {
    check(method !== 'GET');
    if (readOnly && method !== 'GET' && !restore) throw new Error('This version is read-only');
    const options = { method, credentials: 'same-origin', signal: controller?.signal };
    if (body !== undefined) {
      options.headers = { 'Content-Type': binary ? 'application/octet-stream' : raw ? 'text/plain;charset=UTF-8' : 'application/json', 'X-Pi-Version': String(expected) };
      options.body = raw || binary ? body : JSON.stringify(body);
    }
    const response = await fetch(root + path, options);
    check();
    if (response.status === 404 && method === 'GET' && path.startsWith('_data/')) return undefined;
    if (!response.ok) {
      let message = `Artifact request failed (${response.status})`;
      if (response.status === 409) message = path === '_comments/batch' ? await response.text() : 'A newer version exists. Copy your edit before refreshing.';
      throw Object.assign(new Error(message), { status: response.status });
    }
    const result = response.status === 204 ? undefined : await (raw && method === 'GET' ? response.text() : response.json());
    check();
    return result;
  }

  function subscribe(set, fn) {
    check();
    if (typeof fn !== 'function') throw new TypeError('Expected a function');
    set.add(fn);
    return () => set.delete(fn);
  }

  function startChat() {
    if (started && !readOnly && !chatEvents && chatHandlers.size) {
      const source = chatEvents = new EventSource(`${current}_chat`);
      source.onmessage = event => {
        if (source !== chatEvents || !currentView()) return;
        const line = JSON.parse(event.data);
        if (line.seq <= lastChat) return;
        lastChat = line.seq;
        for (const handler of chatHandlers) handler(line);
      };
    }
  }

  function onMessage(fn) {
    const remove = subscribe(chatHandlers, fn);
    startChat();
    return () => {
      remove();
      if (!chatHandlers.size) { chatEvents?.close(); chatEvents = undefined; lastChat = 0; }
    };
  }

  async function serialized(work) {
    check(true);
    if (readOnly) throw new Error('This version is read-only');
    const next = writeQueue.then(async () => {
      check(true);
      writing += 1;
      try { return await work(); }
      finally {
        writing -= 1;
        if (pendingVersion) { const next = pendingVersion; pendingVersion = 0; versionEvent(next); }
      }
    });
    writeQueue = next.catch(() => {});
    return next;
  }

  function publish(work, checkChild) {
    return serialized(async () => {
      checkChild?.(); // A child can navigate away while its delegated save waits in the shell's queue.
      const value = await work();
      checkChild?.(); check(true);
      writeVersion = seenVersion = value.version;
      window.dispatchEvent(new CustomEvent('pi:saved', { detail: value.version }));
      return value;
    });
  }

  function saveFile(file, text, options = {}, checkChild) {
    return publish(() => workspace ? workspace.saveFile(file, text, { version: options.version ?? writeVersion }, () => check(true)) : request(filePath(file), 'PUT', text, { version: options.version, raw: true }), checkChild);
  }

  function saveFiles(files, options = {}, checkChild) {
    return publish(() => workspace ? workspace.saveFiles(files, { version: options.version ?? writeVersion }, () => check(true)) : request('_files', 'PUT', files, { version: options.version }), checkChild);
  }

  function uploadAsset(file, expected, checkChild) {
    const types = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
    const extension = types[file?.type] || file?.name?.match(/\.(png|jpe?g|gif|webp|avif)$/i)?.[1].toLowerCase().replace('jpeg', 'jpg');
    if (!extension || !file?.size) return Promise.reject(new Error('Choose a PNG, JPEG, GIF, WebP or AVIF image.'));
    return serialized(async () => {
      checkChild?.();
      const url = workspace ? await workspace.uploadAsset(file, writeVersion, () => check(true)) : (await request(`_asset?e=${extension}`, 'POST', file, { binary: true, version: expected })).url;
      checkChild?.(); check(true);
      return url;
    });
  }

  function versionEvent(next) {
    if (!currentView()) return;
    if (writing) { pendingVersion = next; return; }
    if (seenVersion >= next) return;
    seenVersion = next;
    if (mode !== 'shell') writeVersion = next;
    if (!versionHandlers.size) location.reload();
    else for (const fn of versionHandlers) fn(next);
  }

  const api = Object.freeze({
    artifact,
    page: Object.freeze({ path, readOnly, base, current, mode, embedded: window.parent !== window }),
    chat: Object.freeze({ send: text => request('_chat', 'POST', { text }), onMessage }),
    comments: Object.freeze({
      list: () => request('_comments', 'GET', undefined, { root: current }),
      async sendBatch(batchId, notes, version = artifact.version) {
        try { await request('_comments/batch', 'POST', { expectedOwner: artifact.owner, batchId, notes }, { version }); }
        catch (error) {
          if (error instanceof TypeError) throw new Error('Could not confirm delivery. Check the connection and retry this review.');
          if (error.status === 413) throw new Error('This review is too large to send. Shorten the notes or send fewer at once.');
          if (error.status === 400) throw new Error('Check that every annotation has text and a valid location.');
          throw error;
        }
      },
      add: (text, anchor) => request('_comments', 'POST', { text, anchor }),
      reply: (id, reply) => request(`_comments/${encodeURIComponent(id)}`, 'POST', { reply }),
      resolve: (id, resolved) => request(`_comments/${encodeURIComponent(id)}`, 'POST', { resolved }),
      onChange: fn => subscribe(commentHandlers, fn),
    }),
    readFile: (file, { version: n } = {}) => request(filePath(file), 'GET', undefined, { raw: true, root: atVersion(n) }),
    saveFile, saveFiles, uploadAsset,
    ...(!readOnly && kind === 'canvas' && artifact.owner ? {buildVersion:(decision,version) => request('_build','POST',{...decision,expectedOwner:artifact.owner},{version})} : {}),
    manage: Object.freeze({
      async rename(value) { await request('_rename', 'POST', { title:value }); title=value.trim(); },
      duplicate: () => request('_duplicate', 'POST'),
      pin: pinned => request('_pin', 'POST', { pinned }),
      delete: () => request('_delete', 'POST'),
    }),
    versions: Object.freeze({
      list: () => request('_versions'),
      ...(!readOnly || mode === 'shell' ? {restore: (n, version) => request(`_restore/${encodeURIComponent(n)}`, 'POST', {}, { root: current, restore: true, version })} : {}),
    }),
    focusPi: () => request('_focus', 'POST'),
    send: (text, data) => request('_message', 'POST', { text, data }),
    action: (name, data) => request('_action', 'POST', { name, data }),
    comment: (text, anchor) => request('_comment', 'POST', { text, anchor }),
    data: Object.freeze({
      get: key => request(keyPath(key)),
      set: (key, value) => request(keyPath(key), 'PUT', value),
      remove: key => request(keyPath(key), 'DELETE'),
      all: () => request('_data'),
      onChange: fn => subscribe(dataHandlers, fn),
    }),
    live: name => request(`_live/${encodeURIComponent(name)}`, 'POST'),
    onVersion: fn => subscribe(versionHandlers, fn),
    adoptVersion: n => { check(); if (seenVersion === n) writeVersion = n; },
  });

  function start(parentRuntime) {
    if (started || disposed) return;
    started = true;
    if (kind === 'canvas') workspace = parentRuntime;
    if (readOnly) return;
    startChat();
    events = new EventSource(`${current}_events?v=${version}`);
    events.addEventListener('version', event => versionEvent(Number(event.data)));
    events.addEventListener('comments', () => { if (currentView()) for (const fn of commentHandlers) fn(); });
    events.addEventListener('data', event => {
      if (!currentView()) return;
      const key = JSON.parse(event.data);
      for (const fn of dataHandlers) fn(key);
    });
  }
  function dispose() {
    disposed = true;
    controller?.abort(); events?.close(); chatEvents?.close();
    versionHandlers.clear(); dataHandlers.clear(); commentHandlers.clear(); chatHandlers.clear();
  }
  return { api, start, dispose };
});
