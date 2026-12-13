(() => {
  'use strict';
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
  const svg = name => document.createElementNS('http://www.w3.org/2000/svg', name);
  function attr(node, key, value) {
    if (node.getAttribute(key) !== String(value)) node.setAttribute(key, value);
  }
  function outline(node, r) {
    attr(node, 'x', r.left); attr(node, 'y', r.top);
    attr(node, 'width', r.right - r.left); attr(node, 'height', r.bottom - r.top);
  }
  // Connect the nearest pair of *edges*, not the centers of the label and block.
  function leader(r, x, y, w, h) {
    const cx = x + w / 2, cy = y + h / 2;
    const px = clamp(cx, r.left, r.right), py = clamp(cy, r.top, r.bottom);
    const ends = [[r.left, py], [r.right, py], [px, r.top], [px, r.bottom]];
    let best, distance = Infinity;
    for (const [a, b] of ends) {
      const c = clamp(a, x, x + w), d = clamp(b, y, y + h), ds = (a - c) ** 2 + (b - d) ** 2;
      if (ds && ds < distance) { distance = ds; best = `M${a},${b} L${c},${d}`; }
    }
    return best || '';
  }
  function create(container, {activate, edit, leave, done, send}) {
    container.classList.add('pi-review-marks');
    const drawing = svg('svg'), pick = svg('rect'), labels = document.createElement('div');
    drawing.setAttribute('aria-hidden', 'true'); pick.classList.add('review-pick');
    drawing.append(pick); labels.className = 'review-labels'; container.append(drawing, labels);
    const marks = new Map(), coarse = matchMedia('(pointer:coarse)');
    let places = [], rail = false, height = 0, labelBottom = 0, h = 0;
    function drawLeaders() {
      const scroll = rail ? labels.scrollTop : 0;
      for (const p of places) {
        const y = p.y - scroll, visible = y + h > 0 && y < labelBottom;
        let path = '';
        if (visible && p.gutter && !rail) {
          const mid = (Math.max(0, p.r.top) + Math.min(height, p.r.bottom)) / 2;
          path = `M${p.r.right},${mid} H${p.gutter} V${y + h / 2} H${p.x + p.w}`;
        } else if (visible) path = leader(p.r, p.x, y, p.w, h);
        attr(p.mark.line, 'd', path);
      }
    }
    labels.addEventListener('scroll', drawLeaders, {passive:true});
    function make(id, editable) {
      const group = svg('g'), box = svg('rect'), line = svg('path');
      group.append(box, line); drawing.insertBefore(group, pick);
      const tag = document.createElement(editable ? 'label' : 'button'), number = document.createElement('span');
      const text = document.createElement(editable ? 'textarea' : 'span');
      tag.className = 'review-tag'; tag.append(number, text); labels.append(tag);
      if (editable) {
        text.rows = 2; text.placeholder = 'Write a note…';
        text.setAttribute('aria-description', 'Enter or Escape finishes this note without sending. Shift+Enter adds a new line.');
        text.addEventListener('input', () => edit(id, text.value));
        text.addEventListener('blur', () => leave(id));
        text.addEventListener('keydown', e => {
          if (e.isComposing) return;
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
          else if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && !e.altKey)) { e.preventDefault(); done(); }
        });
      } else { tag.type = 'button'; tag.addEventListener('click', () => activate(id)); }
      for (const [on, off, cls] of [['pointerenter','pointerleave','over'], ['focusin','focusout','focused']]) {
        tag.addEventListener(on, () => group.classList.add(cls));
        tag.addEventListener(off, () => group.classList.remove(cls));
      }
      const mark = {group, boxes:[box], line, tag, number, text}; marks.set(id, mark); return mark;
    }
    return {focus(id) {
      const field = marks.get(id)?.text;
      if (field?.tagName === 'TEXTAREA') {
        field.focus({preventScroll:true});
        if (rail) field.scrollIntoView({block:'nearest'});
      }
    }, render(items, hoverRect, stage) {
      const width = stage.right - stage.left;
      height = stage.bottom - stage.top;
      const local = r => ({left:r.left - stage.left, right:r.right - stage.left, top:r.top - stage.top, bottom:r.bottom - stage.top});
      container.style.left = `${stage.left}px`; container.style.top = `${stage.top}px`;
      container.style.width = `${Math.max(0, width)}px`; container.style.height = `${Math.max(0, height)}px`;
      const pad = Math.min(5, Math.max(0, Math.min(width, height) / 8)), gap = 5;
      const editing = items.some(n => n.editable);
      // Keep the Send action clear without clipping anchors near the bottom edge.
      labelBottom = editing ? Math.max(height / 2, height - 64) : height;
      labels.style.height = `${labelBottom}px`;
      h = Math.max(0, Math.min(editing ? 50 : coarse.matches ? 44 : 30, labelBottom - 2 * pad));
      const live = new Set(); places = [];
      for (const item of items) {
        const r = local(item.rect);
        if (!(r.right > 0 && r.left < width && r.bottom > 0 && r.top < height && width > 0 && height > 0)) continue;
        live.add(item.id);
        const mark = marks.get(item.id) || make(item.id, item.editable);
        if (mark.number.textContent !== String(item.number)) mark.number.textContent = item.number;
        if (item.editable) {
          // Leave a live field alone: reassigning its value moves the caret and interrupts IME.
          if (mark.text.value !== item.text) mark.text.value = item.text;
          mark.text.readOnly = !!item.readOnly;
          attr(mark.text, 'aria-label', `Annotation ${item.number}: ${item.anchor?.quote || item.anchor?.selector || 'Page location'}`);
        } else {
          if (mark.text.textContent !== item.text) mark.text.textContent = item.text;
          const name = `Open annotation ${item.number}: ${item.text}`;
          attr(mark.tag, 'aria-label', name); attr(mark.tag, 'title', name);
        }
        const pieces = item.fragments ? item.fragments.map(local) : [r];
        mark.group.classList.toggle('phrase', !!item.fragments);
        while (mark.boxes.length > pieces.length) mark.boxes.pop().remove();
        pieces.forEach((piece, i) => {
          if (!mark.boxes[i]) mark.boxes[i] = mark.group.insertBefore(svg('rect'), mark.line);
          outline(mark.boxes[i], piece);
        });
        const w = Math.min(width - 2 * pad, item.editable ? clamp(width * .42, 158, 220) : clamp(44 + item.text.length * 7, 80, Math.min(208, width * .46)));
        let gutter, x = r.right + 16, y = (Math.max(0, r.top) + Math.min(height, r.bottom) - h) / 2;
        if (x + w > width - pad) {
          if (r.left - 16 - w >= pad) x = r.left - 16 - w;
          else {
            x = r.right - w; y = r.top >= h + 8 + pad ? r.top - h - 8 : r.bottom + 8;
            if (r.right + 10 < width - pad) gutter = r.right + Math.min(width - pad - r.right, 10 + (places.length % 4) * 4);
          }
        }
        places.push({r, pieces, w, gutter, mark, x:clamp(x, pad, width - pad - w), y:clamp(y, pad, height - pad - h)});
      }
      for (const [id, m] of marks) if (!live.has(id)) { m.tag.remove(); m.group.remove(); marks.delete(id); }
      attr(pick, 'visibility', hoverRect ? 'visible' : 'hidden'); if (hoverRect) outline(pick, local(hoverRect));
      // Keep the labels near their blocks without collisions. If even a packed column
      // doesn't fit, use a scrollable margin instead of burying one label under another.
      rail = places.length * (h + gap) - gap > labelBottom - 2 * pad;
      labels.classList.toggle('review-rail', rail);
      if (rail) places.forEach((p, i) => { p.x = width - pad - p.w; p.y = pad + i * (h + gap); });
      else {
        places.sort((a, b) => (a.r.top + a.r.bottom) - (b.r.top + b.r.bottom));
        const blocks = places.flatMap(p => p.pieces).sort((a, b) => a.top - b.top);
        let next = pad;
        places.forEach((p, i) => {
          // Reserve room for later tags. Within that band favor a gap between
          // marked blocks, so a narrow screen doesn't cover the text being reviewed.
          const end = labelBottom - pad - h - (places.length - i - 1) * (h + gap);
          let cursor = next, best, distance = Infinity;
          const gapTo = bound => {
            if (cursor > bound) return;
            const y = clamp(p.y, cursor, bound), delta = Math.abs(p.y - y);
            if (delta < distance) { best = y; distance = delta; }
          };
          for (const r of blocks) {
            if (r.right + gap <= p.x || r.left - gap >= p.x + p.w) continue;
            gapTo(Math.min(end, r.top - gap - h)); cursor = Math.max(cursor, r.bottom + gap);
            if (cursor > end || !distance) break;
          }
          gapTo(end); p.y = best ?? clamp(p.y, next, end); next = p.y + h + gap;
        });
      }
      for (const p of places) {
        const style = p.mark.tag.style;
        style.transform = `translate(${p.x}px,${p.y}px)`; style.width = `${p.w}px`; style.height = `${h}px`;
      }
      drawLeaders();
    }};
  }
  window.ArtifactReviewMarks = Object.freeze({create});
})();
