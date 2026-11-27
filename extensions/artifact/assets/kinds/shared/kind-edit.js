"use strict";

const KindEdit = (() => {
  // All files in an editor share the runtime's optimistic version counter.
  function queue(runtime, status, idle = 2000) {
    const pending = new Map(), saved = new Map();
    let timer, inFlight, stopped = false, conflict = false;
    const tell = text => { if (status) status.textContent = text; };
    const beforeUnload = event => { if (pending.size || inFlight) event.preventDefault(); };
    if (runtime && !runtime.page?.readOnly) window.addEventListener('beforeunload', beforeUnload);
    async function flush() {
      clearTimeout(timer);
      if (stopped || conflict || !runtime || runtime.page?.readOnly) return false;
      if (inFlight) { if (!await inFlight) return false; return flush(); }
      inFlight = (async () => {
        try {
          if (pending.size) tell('Saving…');
          // Snapshot a burst, leaving newer edits queued for their own idle window.
          const batch = new Map([...pending].filter(([path, text]) => saved.get(path) !== text));
          for (const [path, text] of pending) if (!batch.has(path) && saved.get(path) === text) pending.delete(path);
          if (batch.size > 1 && runtime.saveFiles) await runtime.saveFiles(Object.fromEntries(batch));
          for (const [path, text] of batch) {
            if (batch.size === 1 || !runtime.saveFiles) await runtime.saveFile(path, text);
            saved.set(path, text);
            if (pending.get(path) === text) pending.delete(path);
          }
          tell(pending.size ? 'Unsaved changes' : 'Saved');
          return true;
        } catch (error) {
          tell(error.message);
          return false;
        }
      })();
      try { return await inFlight; } finally { inFlight = undefined; }
    }
    return {
      track: (path, text) => saved.set(path, text),
      write(path, text) { pending.set(path, text); tell('Unsaved changes'); clearTimeout(timer); timer = setTimeout(flush, idle); },
      retry: flush,
      get dirty() { return Boolean(pending.size || inFlight); },
      external() { conflict = true; clearTimeout(timer); tell('A newer version exists. Copy your edits, then refresh.'); },
      stop() { stopped = true; clearTimeout(timer); if (runtime) window.removeEventListener('beforeunload', beforeUnload); },
    };
  }
  const json = value => JSON.stringify(value, null, 2) + '\n';
  const plain = (value, path) => { if (typeof value !== 'string') throw new Error(`${path}: expected a string`); return value; };
  function move(items, from, to) {
    if (from === to || ![from, to].every(n => Number.isInteger(n) && n >= 0 && n < items.length)) return items;
    const next = items.slice(); next.splice(to, 0, next.splice(from, 1)[0]); return next;
  }
  function editable(node, label, fn, multiline = false) {
    node.setAttribute('contenteditable', 'plaintext-only');
    node.setAttribute('role', 'textbox'); node.setAttribute('aria-label', label);
    if (multiline) node.setAttribute('aria-multiline', 'true');
    else node.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); node.blur(); } });
    node.addEventListener('input', () => fn(node.innerText ?? node.textContent));
    return node;
  }
  async function image(runtime, file) {
    if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(file?.type || '')) throw new Error('Choose a PNG, JPEG, GIF, WebP or AVIF image.');
    if (file.size > 8 * 1024 * 1024) throw new Error('Images must be at most 8 MB.');
    if (!runtime?.uploadAsset) throw new Error('Image uploads are unavailable.');
    const result = await runtime.uploadAsset(file);
    return typeof result === 'string' ? result : result.path;
  }
  return {queue, json, plain, move, editable, image};
})();
if (typeof module === 'object') module.exports = KindEdit;
