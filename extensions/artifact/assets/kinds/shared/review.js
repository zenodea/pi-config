(() => {
  'use strict';
  // Drafts belong to this artifact in this tab; nothing leaves the browser before Send.
  function create({stage, trigger, runtime, version, change, sent, notice}) {
    const key = `pi:review:${runtime.artifact.id}`;
    const fresh = () => ({owner:runtime.artifact.owner, version:version(), batchId:crypto.randomUUID(), notes:[]});
    let draft = fresh(), enabled = false, busy = false, storageWarned = false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (saved && Array.isArray(saved.notes) && typeof saved.batchId === 'string') {
        // Older tabs kept the open field separately from the rest of the batch.
        const notes = saved.notes.map(n => n.id === saved.editor?.id ? saved.editor : n);
        if (saved.editor && !notes.some(n => n.id === saved.editor.id)) notes.push(saved.editor);
        draft = {...saved, notes:notes.filter(n => n?.anchor && typeof n.text === 'string' && n.text.trim())};
        delete draft.editor;
      }
    } catch { /* Draft storage is optional. Sending does not depend on it. */ }
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'review-dock review-send';
    button.title = 'Send annotations to the owning Pi chat'; stage.append(button);
    function save() {
      try {
        if (draft.notes.some(n => n.text.trim())) sessionStorage.setItem(key, JSON.stringify(draft));
        else sessionStorage.removeItem(key);
      } catch { if (!storageWarned) { storageWarned = true; notice('Drafts are only in memory. Send before closing this page.'); } }
    }
    function paint() {
      button.hidden = !enabled || !draft.notes.some(n => n.text.trim());
      button.textContent = busy ? 'Sending…' : 'Send review'; button.disabled = busy;
      change();
    }
    function select(anchor) {
      if (!enabled || busy) return;
      const existing = draft.notes.find(n => n.anchor.selector && n.anchor.selector === anchor.selector && n.anchor.board === anchor.board && n.anchor.quote === anchor.quote && n.anchor.start === anchor.start && n.anchor.end === anchor.end && !anchor.selector.startsWith('[data-canvas-page='));
      if (existing) return existing.id;
      draft.notes = draft.notes.filter(n => n.text.trim());
      if (!draft.notes.length) draft = fresh();
      const note = {id:crypto.randomUUID(), anchor, text:''}; draft.notes.push(note); paint(); return note.id;
    }
    function edit(id, text) {
      const note = draft.notes.find(n => n.id === id);
      if (busy || !enabled || !note || note.text === text) return;
      note.text = text; draft.batchId = crypto.randomUUID(); save(); paint();
    }
    function leave(id) {
      if (busy || !draft.notes.some(n => n.id === id && !n.text.trim())) return;
      draft.notes = draft.notes.filter(n => n.id !== id); save(); paint();
    }
    async function send() {
      if (!enabled || busy) return;
      const notes = draft.notes.filter(n => n.text.trim()).map(({text,anchor}) => ({text:text.trim(), anchor}));
      if (!notes.length) return;
      const owner = runtime.artifact.owner, current = version();
      if (!owner) { notice('No Pi chat owns this artifact. Your notes have not been sent.'); return; }
      if (draft.owner !== owner || draft.version !== current) {
        if (!confirm(`These notes were written for v${draft.version} in ${draft.owner ? 'Pi chat ' + draft.owner : 'an unowned artifact'}. Send them for v${current} to Pi chat ${owner}?`)) return;
        if (draft.owner !== owner) draft.batchId = crypto.randomUUID();
        draft.owner = owner; draft.version = current; save();
      }
      busy = true; paint();
      try { await runtime.comments.sendBatch(draft.batchId, notes, draft.version); }
      catch (e) { notice(`${e.message || 'Could not send review.'} Your notes are still here.`); return; }
      finally { busy = false; paint(); }
      draft = fresh(); save(); paint(); sent(); trigger.focus();
      notice(`Queued ${notes.length} ${notes.length === 1 ? 'annotation' : 'annotations'} for the owning Pi chat.`);
    }
    button.onclick = send; paint();
    return {select, edit, leave, send, items:() => draft.notes, refresh:paint, dispose:() => button.remove(), get busy() { return busy; },
      setEnabled(value) {
        if (enabled === value) return;
        enabled = value;
        if (!enabled) { draft.notes = draft.notes.filter(n => n.text.trim()); save(); }
        paint();
      },
    };
  }
  window.ArtifactReview = {create};
})();
