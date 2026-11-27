/* Source offsets only: never serialize the document to save it. */
(() => {
  'use strict';
  const voids = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const raw = new Set('script style textarea title xmp iframe noembed noframes noscript'.split(' '));
  const head = new Set('base link meta title style script template noscript'.split(' '));
  const block = new Set('address article aside blockquote div dl fieldset footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul'.split(' '));
  const escapeText = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const escapeAttr = (s, quote = '"') => escapeText(s).replaceAll(quote, quote === '"' ? '&quot;' : '&#39;');
  const decode = s => s.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, ch) => {
    if (ch[0] !== '#') return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[ch.toLowerCase()];
    const n = ch[1].toLowerCase() === 'x' ? parseInt(ch.slice(2), 16) : Number(ch.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
  function attrs(source, start, end) {
    const list = [], token = /[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gy;
    for (let i = start; i < end;) {
      token.lastIndex = i;
      const t = token.exec(source);
      if (!t) { i++; continue; }
      const m = /^([^\s=]+)(?:\s*=\s*(.*))?$/s.exec(t[0]), value = m[2] ?? '';
      const quote = ['"', "'"].includes(value[0]) ? value[0] : '';
      const from = token.lastIndex - value.length + quote.length, to = token.lastIndex - quote.length;
      list.push({ name: m[1].toLowerCase(), start: i, end: token.lastIndex, from, to, quote, value: source.slice(from, to), hasValue: m[2] !== undefined });
      i = token.lastIndex;
    }
    return list;
  }
  function index(source) {
    const body = { tag: 'body', children: [], start: 0, open: 0, close: source.length, end: source.length, implicit: true, attrs: [] };
    const nodes = [], stack = [];
    let inHead = false, bodySeen = false;
    const closeAt = (pos, last, end) => {
      while (stack.length > last) {
        const n = stack.pop(); n.close = pos; n.end = stack.length === last ? end : pos;
      }
    };
    const implicit = (tag, pos, parent) => {
      const n = { tag, start: pos, open: pos, close: source.length, end: source.length, children: [], attrs: [], implicit: true, parent };
      parent.children.push(n); stack.push(n); return n;
    };
    const lower = source.toLowerCase();
    for (let i = 0; i < source.length;) {
      const start = source.indexOf('<', i);
      if (start < 0) break;
      if (source.startsWith('<!--', start)) {
        const end = source.indexOf('-->', start + 4); i = end < 0 ? source.length : end + 3; continue;
      }
      if (source.startsWith('<![CDATA[', start)) {
        const end = source.indexOf(']]>', start + 9); i = end < 0 ? source.length : end + 3; continue;
      }
      const t = /^<(\/?)([a-z][^\s/>]*)(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(source.slice(start));
      if (!t) {
        if (/^<[!?]/.test(source.slice(start, start + 2))) {
          const end = source.indexOf('>', start + 2); i = end < 0 ? source.length : end + 1;
          if (!bodySeen) body.open = i;
        } else i = start + 1;
        continue;
      }
      i = start + t[0].length;
      const tag = t[2].toLowerCase();
      if (t[1]) {
        if (tag === 'head') { inHead = false; if (!bodySeen) body.open = i; continue; }
        if (tag === 'body' || tag === 'html') { closeAt(start, 0, start); if (body.close === source.length) { body.close = start; body.end = i; } continue; }
        const last = stack.findLastIndex(n => n.tag === tag);
        if (last >= 0) closeAt(start, last, i);
        continue;
      }
      if (tag === 'html') { if (!bodySeen) body.open = i; continue; }
      if (tag === 'head') { inHead = true; continue; }
      if (tag === 'body') {
        inHead = false; bodySeen = true;
        Object.assign(body, { start, open: i, implicit: false, attrs: attrs(source, start + 5, i - 1) });
        continue;
      }
      if (!bodySeen && !inHead && !head.has(tag)) bodySeen = true;
      const rawTag = raw.has(tag);
      if (inHead || !bodySeen) {
        if (rawTag) { const end = lower.indexOf(`</${tag}`, i); const tail = end < 0 ? -1 : source.indexOf('>', end); i = tail < 0 ? source.length : tail + 1; }
        if (!inHead) body.open = i;
        continue;
      }
      const boundary = { li: ['li', 'ul', 'ol', 'menu'], dt: ['dt', 'dd', 'dl'], dd: ['dt', 'dd', 'dl'], option: ['option', 'select', 'datalist'], tr: ['tr', 'table'], td: ['td', 'th', 'tr', 'table'], th: ['td', 'th', 'tr', 'table'], tbody: ['tbody', 'thead', 'tfoot', 'table'], thead: ['tbody', 'thead', 'tfoot', 'table'], tfoot: ['tbody', 'thead', 'tfoot', 'table'] }[tag];
      if (boundary) {
        const found = stack.findLastIndex(n => boundary.includes(n.tag));
        if (found >= 0 && boundary.indexOf(stack[found].tag) < (tag === 'dt' || tag === 'dd' || tag === 'td' || tag === 'th' ? 2 : /^(tbody|thead|tfoot)$/.test(tag) ? 3 : 1)) closeAt(start, found, start);
      }
      if (block.has(tag)) { const p = stack.findLastIndex(n => n.tag === 'p'); if (p >= 0) closeAt(start, p, start); }
      let parent = stack.at(-1) ?? body;
      if (tag === 'tr' && parent.tag === 'table') parent = implicit('tbody', start, parent);
      if (tag === 'col' && parent.tag === 'table') parent = implicit('colgroup', start, parent);
      if (parent.tag === 'colgroup' && parent.implicit && tag !== 'col') { closeAt(start, stack.length - 1, start); parent = stack.at(-1) ?? body; }
      const foreign = tag === 'svg' || tag === 'math' || parent.foreign;
      const n = { tag, start, open: i, close: i, end: i, parent, children: [], foreign, attrs: attrs(source, start + 1 + t[2].length, i - 1) };
      parent.children.push(n); nodes.push(n);
      if (rawTag && !(foreign && t[0].endsWith('/>'))) {
        const tail = new RegExp(`</${tag}(?=[\\s/>])[^>]*>`, 'ig'); tail.lastIndex = i;
        const m = tail.exec(source);
        n.close = m?.index ?? source.length; n.end = i = m ? tail.lastIndex : source.length;
      } else if (!voids.has(tag) && !(foreign && t[0].endsWith('/>'))) stack.push(n);
    }
    closeAt(source.length, 0, source.length);
    return { body, nodes, source };
  }
  const attr = (n, name) => n.attrs.find(a => a.name === name);
  const outer = (source, n) => source.slice(n.start, n.end);
  const childrenOf = n => n.children.filter(c => c.tag !== 'script' && c.tag !== 'style' && !attr(c, 'data-pizza-ui'));
  function pathFor(n) {
    const path = [];
    for (; n.parent; n = n.parent) path.unshift([n.tag, childrenOf(n.parent).filter(c => c.tag === n.tag).indexOf(n)]);
    return path;
  }
  function byPath(tree, path) {
    return path.reduce((n, [tag, i]) => n && childrenOf(n).filter(c => c.tag === tag)[i], tree.body);
  }
  function identify(tree, address) {
    if (!address) return null;
    if (address.id) {
      const matches = tree.nodes.filter(n => attr(n, 'id') && decode(attr(n, 'id').value) === address.id);
      if (matches.length === 1 && (!address.tag || matches[0].tag === address.tag)) return matches[0];
    }
    const at = byPath(tree, address.path ?? []);
    if (!address.sample || (at && outer(tree.source, at) === address.sample)) return at;
    const matches = tree.nodes.filter(n => n.tag === address.tag && outer(tree.source, n) === address.sample);
    if (matches.length === 1) return matches[0];
    // A uniquely keyed, unchanged opening tag identifies elements whose
    // contents alone changed. Bare tags cannot be identified this way.
    if (address.opening) {
      const open = tree.nodes.filter(n => n.tag === address.tag && tree.source.slice(n.start, n.open) === address.opening);
      if (open.length === 1) return open[0];
    }
    return null;
  }
  function reference(tree, address) {
    const n = identify(tree, address);
    if (!n || (n.implicit && n !== tree.body)) throw new Error('This element is generated by the browser and has no editable HTML tag.');
    const id = attr(n, 'id');
    const opening = !n.implicit && n.attrs.some(a => !['style','class'].includes(a.name)) ? tree.source.slice(n.start, n.open) : '';
    return { path: pathFor(n), id: id && decode(id.value), tag: n.tag, opening, sample: n === tree.body ? '' : outer(tree.source, n) };
  }
  function attributeEdit(source, n, name, value) {
    const a = attr(n, name);
    if (value === null) return a && { from: a.start, to: a.end, value: '' };
    if (a?.hasValue && a.quote) return { from: a.from, to: a.to, value: escapeAttr(value, a.quote) };
    if (a) return { from: a.start, to: a.end, value: `${name}="${escapeAttr(value)}"` };
    const from = n.open - (n.foreign && source.slice(n.open - 2, n.open) === '/>' ? 2 : 1);
    return { from, to: from, value: ` ${name}="${escapeAttr(value)}"` };
  }
  // Scan CSS declarations without treating a semicolon in a string, url() or
  // comment as punctuation. Values for untouched declarations stay byte-identical.
  function styleText(style, props) {
    for (const [name, value] of Object.entries(props)) {
      let start = 0, quote = '', depth = 0, found = false;
      const edits = [];
      for (let i = 0; i <= style.length; i++) {
        const c = style[i];
        if (c === '\\') { i++; continue; }
        if (quote) { if (c === quote) quote = ''; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '/' && style[i + 1] === '*') { const end = style.indexOf('*/', i + 2); i = end < 0 ? style.length : end + 1; continue; }
        if (c === '(') depth++; else if (c === ')') depth--;
        if ((c !== ';' && i !== style.length) || depth > 0) continue;
        const d = style.slice(start, i).match(/^(\s*(?:\/\*[\s\S]*?\*\/\s*)*)([-\w]+)(\s*:\s*)(.*?)(\s*(?:!\s*important\s*)?)$/is);
        if (d && (name.startsWith('--') ? d[2] === name : d[2].toLowerCase() === name)) {
          if (value === null) edits.push({ from: start + d[1].length, to: i + (c === ';'), value: '' });
          else {
            const from = start + d[1].length + d[2].length + d[3].length;
            edits.push({ from, to: from + d[4].length, value });
          }
          found = true;
        }
        start = i + 1;
      }
      style = splice(style, edits);
      if (!found && value !== null) style += `${style.trimEnd().endsWith(';') || !style.trim() ? '' : ';'}${style && !/\s$/.test(style) ? ' ' : ''}${name}: ${value};`;
    }
    return style;
  }
  function splice(source, changes) {
    let cursor = 0, output = '';
    for (const { from, to, value } of changes.filter(Boolean).sort((a, b) => a.from - b.from || a.to - b.to)) {
      if (from < cursor || from > to || to > source.length || from < 0) throw new Error('These edits overlap. Select sibling elements instead.');
      output += source.slice(cursor, from) + value; cursor = to;
    }
    return output + source.slice(cursor);
  }
  function styled(source, node, props) {
    const a = attr(node, 'style'), old = a?.value ?? '';
    // Use the raw attribute text so changing one declaration does not re-encode
    // entities in unrelated declarations. Only the newly written value is escaped.
    const next = styleText(old, Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v === null ? null : escapeAttr(v, a?.quote || '"')])));
    if (old === next) return null;
    if (a?.quote) return { from: a.from, to: a.to, value: next };
    if (a) return { from: a.start, to: a.end, value: `style="${next}"` };
    const from = node.open - (node.foreign && source.slice(node.open - 2, node.open) === '/>' ? 2 : 1);
    return { from, to: from, value: ` style="${next}"` };
  }
  function changesFor(source, op) {
    const tree = index(source);
    const resolve = ref => {
      const n = identify(tree, ref);
      if (!n) throw new Error('The edited element could not be found in the newer version.');
      return n;
    };
    const nodes = (op.targets ?? []).map(resolve).sort((a, b) => a.start - b.start);
    const changes = [];
    if (op.type === 'style' && op.perTarget) {
      return op.perTarget.map(({ref, props}) => styled(source, resolve(ref), props)).filter(Boolean);
    }
    if (op.type === 'insert') {
      const n = resolve(op.at);
      const pos = op.where === 'after' ? n.end : op.where === 'before' ? n.start : n.close;
      return [{ from: pos, to: pos, value: op.html }];
    }
    if (op.type === 'reorder') {
      const over = resolve(op.at);
      if (nodes.includes(over) || nodes.some(n => over.parent !== n.parent)) throw new Error('Reorder only works between siblings.');
      const pos = op.where === 'before' ? over.start : over.end;
      return [...nodes.map(n => ({ from: n.start, to: n.end, value: '' })), { from: pos, to: pos, value: nodes.map(n => outer(source, n)).join(op.separator ?? '') }];
    }
    if (op.type === 'wrap') {
      const first = nodes[0], last = nodes.at(-1), siblings = childrenOf(first.parent);
      if (nodes.some((n, i) => n.parent !== first.parent || n !== siblings[siblings.indexOf(first) + i])) throw new Error('Select adjacent siblings to wrap them.');
      const layout = op.layout === 'grid' ? 'display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;' : 'display: flex; flex-direction: column; gap: 8px;';
      return [{ from: first.start, to: first.start, value: `<div style="${layout}">` }, { from: last.end, to: last.end, value: '</div>' }];
    }
    for (const n of nodes) {
      switch (op.type) {
        case 'style':
          if (!n.implicit) changes.push(styled(source, n, op.props));
          else if (n.tag === 'body') changes.push({ from: n.open, to: n.open, value: `<body style="${Object.entries(op.props).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${escapeAttr(v)};`).join(' ')}">` });
          break;
        case 'text':
          if (voids.has(n.tag) || raw.has(n.tag)) throw new Error('This element does not contain editable text.');
          changes.push({ from: n.open, to: n.close, value: op.html ?? escapeText(op.text) });
          break;
        case 'delete': changes.push({ from: n.start, to: n.end, value: '' }); break;
        case 'decorate': {
          const tag = op.tag ?? n.tag;
          if (n.implicit || voids.has(n.tag) || n.foreign || raw.has(n.tag)) throw new Error('This element cannot be turned into a text block.');
          if (op.props) changes.push(styled(source, n, op.props));
          if (op.attrs) for (const [name, value] of Object.entries(op.attrs)) changes.push(attributeEdit(source, n, name, value));
          if (tag !== n.tag) {
            changes.push({ from: n.start + 1, to: n.start + 1 + n.tag.length, value: tag });
            if (n.close !== n.end) changes.push({ from: n.close + 2, to: n.close + 2 + n.tag.length, value: tag });
            else changes.push({ from: n.end, to: n.end, value: `</${tag}>` });
          }
          if (op.surround) changes.push({ from: n.start, to: n.start, value: op.surround[0] }, { from: n.end, to: n.end, value: op.surround[1] });
          break;
        }
        default: throw new Error('Unknown HTML edit');
      }
    }
    return changes.filter(Boolean);
  }
  const patch = (source, op) => splice(source, changesFor(source, op));
  const api = { index, identify, reference, byPath, pathFor, patch, changesFor, splice, escapeText, escapeAttr, decode, styleText, voids };
  if (typeof module === 'object') module.exports = api;
  else window.ArtifactHTMLSource = Object.freeze(api);
})();
