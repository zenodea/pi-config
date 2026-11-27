/* Per-file history and queued saves. Source transactions retain both a semantic
 * replay operation and reversible byte hunks; unrelated publisher edits survive. */
(() => {
  'use strict';
  const H = typeof module === 'object' ? require('./html-source.js') : window.ArtifactHTMLSource;
  function trim(source, start, end, value) {
    let prefix = 0, suffix = 0;
    const before = source.slice(start, end);
    while (prefix < before.length && prefix < value.length && before[prefix] === value[prefix]) prefix++;
    while (suffix < before.length - prefix && suffix < value.length - prefix && before.at(-suffix - 1) === value.at(-suffix - 1)) suffix++;
    return { from: start + prefix, to: end - suffix, value: value.slice(prefix, value.length - suffix) };
  }
  function hunks(source, changes) {
    return changes.map(c => trim(source, c.from, c.to, c.value)).filter(c => c.from !== c.to || c.value).map(({from, to, value}) => ({
      from, before: source.slice(from, to), value, left: source.slice(Math.max(0, from - 64), from), right: source.slice(to, to + 64),
    }));
  }
  function applyHunks(source, patches) {
    return patches.map(({ from, before, value, left, right }) => {
      const points = [];
      // Confirm both sides for insertions. For existing bytes, one proof of
      // identity suffices but ties are conflicts, not guesses by index.
      let best = 0;
      for (let i = source.indexOf(before); i >= 0 && i <= source.length; i = i === source.length ? -1 : source.indexOf(before, i + 1)) {
        const end = i + before.length;
        let l = 0, r = 0;
        while (l < left.length && i > l && left.at(-l - 1) === source[i - l - 1]) l++;
        while (r < right.length && end + r < source.length && right[r] === source[end + r]) r++;
        if (!before && (l < Math.min(left.length, 8) || r < Math.min(right.length, 8))) continue;
        const score = l + r + (l === left.length && r === right.length ? 128 : 0);
        if (score < best) continue;
        if (score > best) points.length = 0;
        best = score; points.push(i);
      }
      if (points.length !== 1 || (!best && (before.length < 16 || !before))) throw new Error('This edit overlaps a newer change. Your draft is still in the editor.');
      return { from: points[0], to: points[0] + before.length, value };
    });
  }
  function transaction(source, changes) {
    const ordered = changes.filter(Boolean).sort((a, b) => a.from - b.from || a.to - b.to);
    const next = H.splice(source, ordered);
    let shift = 0;
    const reversed = ordered.map(({ from, to, value }) => {
      const result = { from: from + shift, to: from + shift + value.length, value: source.slice(from, to) };
      shift += value.length - (to - from);
      return result;
    });
    return { source, next, forward: hunks(source, ordered), reverse: hunks(next, reversed) };
  }
  function create(source, version) {
    let text = source, pending = [], past = [], future = [], base = version;
    function apply(op, selection) {
      const record = transaction(text, H.changesFor(text, op));
      if (record.next === text) return false;
      const entry = { op, record, selection };
      past.push(entry); if (past.length > 60) past.shift();
      future = [];
      pending.push({entry, direction: 'forward'}); text = record.next;
      return true;
    }
    function move(direction) {
      const undo = direction === 'reverse', from = undo ? past : future, to = undo ? future : past;
      const entry = from.at(-1);
      if (!entry) return false;
      const record = entry.record;
      text = text === (undo ? record.next : record.source) ? (undo ? record.source : record.next) : H.splice(text, applyHunks(text, record[direction]));
      from.pop(); to.push(entry);
      pending.push({entry, direction});
      return entry.selection || true;
    }
    function rebase(latest, version) {
      if (version <= base) return false;
      if (latest === source) { base = version; return false; }
      let next = latest;
      const updated = new Map();
      for (const {entry, direction} of pending) {
        const record = updated.get(entry) || entry.record;
        let changes;
        if (direction === 'forward') {
          try { changes = H.changesFor(next, entry.op); }
          catch { changes = applyHunks(next, record.forward); }
        } else changes = applyHunks(next, record.reverse);
        const result = transaction(next, changes);
        if (direction === 'forward') updated.set(entry, result);
        next = result.next;
      }
      for (const [entry, record] of updated) entry.record = record;
      const changed = next !== text;
      source = latest; text = next; base = version;
      return changed;
    }
    function saved(snapshot, version) {
      pending = pending.slice(snapshot.count);
      source = snapshot.text; base = version;
    }
    return {
      apply, undo: () => move('reverse'), redo: () => move('forward'), rebase, saved,
      get text() { return text; }, get version() { return base; }, get dirty() { return text !== source; },
      get canUndo() { return !!past.length; }, get canRedo() { return !!future.length; },
      snapshot() { if (source === text) pending = []; return {text, count: pending.length}; },
    };
  }
  const api = { create, applyHunks, transaction };
  if (typeof module === 'object') module.exports = api;
  else window.ArtifactEditHistory = Object.freeze(api);
})();
