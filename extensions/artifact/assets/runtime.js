(() => {
  'use strict';
  const meta = document.currentScript.previousElementSibling;
  if (!meta || meta.name !== 'pizza-artifact') return;
  const { id, title, kind, version, historical, mode, path } = meta.dataset;
  let seenVersion = Number(version), writeVersion = seenVersion, writing = 0, pendingVersion = 0;
  const artifact = Object.freeze({ id, title, kind, get version() { return writeVersion; } });
  const current = `/a/${id}/`;
  const readOnly = historical === 'true';
  const base = readOnly ? `${current}v/${version}/` : current;
  const versionHandlers = new Set();
  const dataHandlers = new Set();
  const commentHandlers = new Set();
  const chatHandlers = new Set();
  let chatEvents, lastChat = 0, writeQueue = Promise.resolve();
  let workspace;
  try {
    if (kind === 'canvas' && mode === 'page' && parent !== window && parent.pizza?.page.mode === 'shell' && parent.pizza.artifact.id === id) workspace = parent.pizza;
  } catch { /* a document framed by a different origin has its own runtime */ }
  const atVersion = n => n != null && !readOnly ? `${current}v/${Number(n)}/` : base;
  const keyPath = key => `_data/${encodeURIComponent(key)}`;
  const filePath = file => `_file/${file.split('/').map(encodeURIComponent).join('/')}`;

  async function request(path, method = 'GET', body, { root = base, raw = false, binary = false, restore = false, version: expected = writeVersion } = {}) {
    if (readOnly && method !== 'GET' && !restore) throw new Error('This version is read-only');
    const options = { method, credentials: 'same-origin' };
    if (body !== undefined) {
      options.headers = { 'Content-Type': binary ? 'application/octet-stream' : raw ? 'text/plain;charset=UTF-8' : 'application/json', 'X-Pizza-Version': String(expected) };
      options.body = raw || binary ? body : JSON.stringify(body);
    }
    const response = await fetch(root + path, options);
    if (response.status === 404 && method === 'GET' && path.startsWith('_data/')) return undefined;
    if (!response.ok) throw Object.assign(new Error(response.status === 409 ? 'A newer version exists. Copy your edit before refreshing.' : `Artifact request failed (${response.status})`), { status: response.status });
    return response.status === 204 ? undefined : raw && method === 'GET' ? response.text() : response.json();
  }

  function subscribe(set, fn) {
    if (typeof fn !== 'function') throw new TypeError('Expected a function');
    set.add(fn);
    return () => set.delete(fn);
  }

  function onMessage(fn) {
    const remove = subscribe(chatHandlers, fn);
    if (!readOnly && !chatEvents) {
      chatEvents = new EventSource(`${current}_chat`);
      chatEvents.onmessage = event => {
        const line = JSON.parse(event.data);
        if (line.seq <= lastChat) return;
        lastChat = line.seq;
        for (const handler of chatHandlers) handler(line);
      };
    }
    return () => {
      remove();
      if (!chatHandlers.size) { chatEvents?.close(); chatEvents = undefined; lastChat = 0; }
    };
  }

  function serialized(work) {
    const next = writeQueue.then(async () => {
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

  function publish(work) {
    return serialized(async () => {
      const value = await work();
      writeVersion = seenVersion = value.version;
      window.dispatchEvent(new CustomEvent('pizza:saved', { detail: value.version }));
      return value;
    });
  }

  function saveFile(file, text, options = {}) {
    return publish(() => workspace ? workspace.saveFile(file, text, options) : request(filePath(file), 'PUT', text, { ...options, raw: true }));
  }

  function saveFiles(files, options = {}) {
    return publish(() => workspace ? workspace.saveFiles(files, options) : request('_files', 'PUT', files, options));
  }

  function uploadAsset(file) {
    const types = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
    const extension = types[file?.type] || file?.name?.match(/\.(png|jpe?g|gif|webp|avif)$/i)?.[1].toLowerCase().replace('jpeg', 'jpg');
    if (!extension || !file?.size) return Promise.reject(new Error('Choose a PNG, JPEG, GIF, WebP or AVIF image.'));
    return serialized(async () => workspace ? workspace.uploadAsset(file) : (await request(`_asset?e=${extension}`, 'POST', file, { binary: true })).url);
  }

  function versionEvent(next) {
    if (writing) { pendingVersion = next; return; }
    if (seenVersion >= next) return;
    seenVersion = next;
    if (mode !== 'shell') writeVersion = next;
    if (!versionHandlers.size) location.reload();
    else for (const fn of versionHandlers) fn(next);
  }

  window.pizza = Object.freeze({
    artifact,
    page: Object.freeze({ path, readOnly, base, current, mode, embedded: window.parent !== window }),
    chat: Object.freeze({ send: text => request('_chat', 'POST', { text }), onMessage }),
    comments: Object.freeze({
      list: () => request('_comments', 'GET', undefined, { root: current }),
      add: (text, anchor) => request('_comments', 'POST', { text, anchor }),
      reply: (id, reply) => request(`_comments/${encodeURIComponent(id)}`, 'POST', { reply }),
      resolve: (id, resolved) => request(`_comments/${encodeURIComponent(id)}`, 'POST', { resolved }),
      onChange: fn => subscribe(commentHandlers, fn),
    }),
    readFile: (file, { version: n } = {}) => request(filePath(file), 'GET', undefined, { raw: true, root: atVersion(n) }),
    saveFile, saveFiles, uploadAsset,
    manage: Object.freeze({
      rename: title => request('_rename', 'POST', { title }),
      duplicate: () => request('_duplicate', 'POST'),
      pin: pinned => request('_pin', 'POST', { pinned }),
      delete: () => request('_delete', 'POST'),
    }),
    versions: Object.freeze({
      list: () => request('_versions'),
      restore: n => request(`_restore/${encodeURIComponent(n)}`, 'POST', undefined, { root: current, restore: true }),
    }),
    focusPizza: () => request('_focus', 'POST'),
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
    adoptVersion: n => { if (seenVersion === n) writeVersion = n; },
  });

  // The server has already installed the HttpOnly cookie. Keep the credential
  // out of copied addresses, script-generated requests, and browser history.
  const address = new URL(location.href);
  if (address.searchParams.has('t')) {
    address.searchParams.delete('t');
    history.replaceState(history.state, '', address);
  }

  if (readOnly) return;

  const events = new EventSource(`${current}_events?v=${version}`);
  events.addEventListener('version', event => versionEvent(Number(event.data)));
  events.addEventListener('comments', () => {
    for (const fn of commentHandlers) fn();
  });
  events.addEventListener('data', event => {
    const key = JSON.parse(event.data);
    for (const fn of dataHandlers) fn(key);
  });
})();
