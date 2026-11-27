"use strict";

(() => {
  const K = typeof module === "object" ? require("../shared/common.js") : ArtifactPage;
  const E = typeof module === "object" ? require("../shared/kind-edit.js") : KindEdit;
  const escape = text => text.replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
  // Only emit markup for tokens we recognize; source HTML is always text.
  const tokens = /\\([\\`*_[\]()|!#.+>~\-])|(`+)(.+?)\2(?!`)|(!?)\[([^\]\n]*)\]\(([^()\n]+)\)|(\*\*|__)(?=\S)(.+?\S|\S)\7|([*_])(?=\S)([^\n]+?\S|\S)\9/g;
  function inline(source, depth = 0) {
    if (depth > 8) return escape(source);
    let out = "", end = 0;
    for (const match of source.matchAll(tokens)) {
      out += escape(source.slice(end, match.index));
      const [raw, escaped, , code, image, label, url, , strong, , emphasis] = match;
      if (escaped) out += escape(escaped);
      else if (code !== undefined) out += `<code>${escape(code)}</code>`;
      else if (url !== undefined) {
        const safe = K.relative(url.trim(), !image);
        if (!safe) out += escape(raw);
        else if (image) out += `<img src="${escape(safe)}" alt="${escape(label)}">`;
        else out += `<a href="${escape(safe)}">${inline(label, depth + 1)}</a>`;
      } else if (strong !== undefined) out += `<strong>${inline(strong, depth + 1)}</strong>`;
      else out += `<em>${inline(emphasis, depth + 1)}</em>`;
      end = match.index + raw.length;
    }
    return out + escape(source.slice(end));
  }
  const plain = text => text.replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim();
  const heading = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
  const fence = /^ {0,3}(`{3,}|~{3,})\s*([\w+.-]*)\s*$/;
  const item = /^(\s*)([-+*]|\d+\.)\s+(.+)$/;
  const quote = /^ {0,3}> ?(.*)$/;
  const divider = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
  const cells = line => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(cell => cell.trim());
  const tableStart = (lines, i) => lines[i].text.includes("|") && lines[i + 1]?.text.includes("|") &&
    cells(lines[i + 1].text).every(cell => /^:?-{3,}:?$/.test(cell));
  const startsBlock = (lines, i) => [heading, fence, item, quote, divider].some(re => re.test(lines[i].text)) || tableStart(lines, i);

  function markdown(source, comments = false) {
    source = source.replace(/\n<!-- pizza-page-overrides:[\w+/=]+ -->\s*$/, "");
    const lines = source.replace(/^\uFEFF/, "").split(/\r\n?|\n/).map((text, i) => ({text, line: i + 1}));
    const headings = [], counts = new Map(), ids = new Set(), path = [];
    let title;
    function paragraph(text) {
      const content = `<p>${inline(text)}</p>`;
      if (!comments) return content;
      const section = path.filter(Boolean).join(" / ") || "Introduction";
      const n = (counts.get(section) ?? 0) + 1;
      counts.set(section, n);
      const anchor = `${section} / paragraph ${n}`;
      return `<div class="paragraph">${content}<button type="button" data-anchor="${escape(anchor)}" aria-label="Comment on ${escape(anchor)}">Comment</button></div>`;
    }
    function list(lines, start) {
      let html = "", i = start;
      const first = lines[i].text.match(item);
      const indent = first[1].length;
      const ordered = /\d/.test(first[2]);
      const tag = ordered ? "ol" : "ul";
      const n = ordered ? Number(first[2].slice(0, -1)) : 1;
      html += `<${tag}${n !== 1 ? ` start="${n}"` : ""}>`;
      while (i < lines.length) {
        const next = lines[i].text.match(item);
        if (!next || next[1].length < indent) break;
        if (next[1].length !== indent || ordered !== /\d/.test(next[2])) break;
        html += `<li>${inline(next[3])}`;
        i++;
        while (i < lines.length) {
          const child = lines[i].text.match(item);
          if (!child || child[1].length <= indent) break;
          const nested = list(lines, i);
          html += nested.html;
          i = nested.end;
        }
        html += "</li>";
      }
      return {html: html + `</${tag}>`, end: i};
    }
    function blocks(lines, nested = false) {
      let html = "";
      for (let i = 0; i < lines.length;) {
        const {text, line} = lines[i];
        if (!text.trim()) { i++; continue; }
        let match;
        if ((match = text.match(fence))) {
          const body = [];
          const close = new RegExp(`^ {0,3}${match[1][0]}{${match[1].length},}\\s*$`);
          while (++i < lines.length && !close.test(lines[i].text)) body.push(lines[i].text);
          if (i === lines.length) K.bad(`line ${line}`, "unclosed code fence");
          const code = body.join("\n");
          html += match[2] === "chart" ? chart(code) : `<pre><code${match[2] ? ` class="language-${escape(match[2])}"` : ""}>${escape(code)}</code></pre>`;
          i++;
        } else if ((match = text.match(heading))) {
          const level = match[1].length;
          let attr = "";
          if (!nested) {
            const name = plain(match[2]) || match[2];
            const base = "section-" + (name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "heading");
            let id = base, suffix = 1;
            while (ids.has(id)) id = `${base}-${++suffix}`;
            ids.add(id);
            headings.push({id, name, level});
            path.length = level;
            path[level - 1] = name;
            title ??= name;
            attr = ` id="${escape(id)}"`;
          }
          html += `<h${level}${attr}>${inline(match[2])}</h${level}>`;
          i++;
        } else if (tableStart(lines, i)) {
          const header = cells(text);
          const align = cells(lines[i + 1].text);
          if (header.length !== align.length) K.bad(`line ${line + 1}`, "table separator must match the number of headings");
          const klass = col => align[col].endsWith(":") ? (align[col].startsWith(":") ? ' class="align-center"' : ' class="align-right"') : "";
          html += `<div class="table-scroll"><table><thead><tr>${header.map((cell, j) => `<th scope="col"${klass(j)}>${inline(cell)}</th>`).join("")}</tr></thead><tbody>`;
          i += 2;
          while (i < lines.length && lines[i].text.includes("|") && !startsBlock(lines, i)) {
            const row = cells(lines[i].text);
            if (row.length !== header.length) K.bad(`line ${lines[i].line}`, `expected ${header.length} table cells`);
            html += `<tr>${row.map((cell, j) => `<td${klass(j)}>${inline(cell)}</td>`).join("")}</tr>`;
            i++;
          }
          html += "</tbody></table></div>";
        } else if (quote.test(text)) {
          const body = [];
          while (i < lines.length && (match = lines[i].text.match(quote))) body.push({...lines[i++], text: match[1]});
          const callout = body[0].text.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
          if (callout) {
            const label = callout[1][0].toUpperCase() + callout[1].slice(1).toLowerCase();
            html += `<aside class="callout"><strong>${label}</strong>${blocks(body.slice(1), true)}</aside>`;
          } else html += `<blockquote>${blocks(body, true)}</blockquote>`;
        } else if (divider.test(text)) {
          html += "<hr>";
          i++;
        } else if (item.test(text)) {
          const result = list(lines, i);
          html += result.html;
          i = result.end;
        } else {
          const body = [text.trim()];
          while (++i < lines.length && lines[i].text.trim() && !startsBlock(lines, i)) body.push(lines[i].text.trim());
          html += paragraph(body.join(" "));
        }
      }
      return html;
    }
    return {html: blocks(lines), headings, get title() { return title; }};
  }

  function chart(source) {
    let config;
    try {
      config = K.object(K.json(source), 'chart');
      K.choice(config.type, 'chart.type', ['bar', 'line', 'pie']);
      K.check(config.series, 'chart.series', K.array(config.series, 'chart.series').length > 0 && config.series.length <= 80, '1 to 80 points');
      K.each(config.series, 'chart.series', (p, path) => {
        K.object(p, path); K.string(p.label, `${path}.label`); K.number(p.value, `${path}.value`);
        if (config.type === 'pie' && p.value < 0) K.bad(`${path}.value`, 'pie values cannot be negative');
      });
    } catch (error) { return `<figure class="doc-chart callout" contenteditable="false" data-chart="${escape(source)}">${escape(error.message)}</figure>`; }
    const colors = ['#5185e2', '#0c9980', '#b57816', '#b04279', '#7e67d0', '#ca6242'];
    const magnitude = Math.max(...config.series.map(p => Math.abs(p.value))) || 1;
    const values = config.series.map(p => p.value / magnitude);
    const max = Math.max(0, ...values), min = Math.min(0, ...values);
    const y = v => 160 - 140 * (v - min) / (max - min || 1);
    const w = 450 / values.length;
    const x = i => 16 + w * (i + .5);
    let mark = '';
    if (config.type === 'pie') {
      const total = values.reduce((a, b) => a + b, 0);
      let start = 0;
      values.forEach((v, i) => {
        if (!v) return;
        const part = 100 * v / total;
        mark += `<circle cx="240" cy="90" r="58" fill="none" stroke="${colors[i % colors.length]}" stroke-width="44" pathLength="100" stroke-dasharray="${part} ${100 - part}" stroke-dashoffset="${-start}" transform="rotate(-90 240 90)"/>`;
        start += part;
      });
    } else if (config.type === 'line') {
      mark = `<polyline points="${values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}" fill="none" stroke="${colors[0]}" stroke-width="3"/>`;
      mark += values.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${colors[0]}"/>`).join('');
    } else mark = values.map((v, i) => `<rect x="${x(i) - w * .36}" y="${Math.min(y(v), y(0))}" width="${w * .72}" height="${Math.abs(y(v) - y(0))}" fill="${colors[0]}"/>`).join('');
    const rows = config.series.map((p, i) => `<tr><td>${config.type === 'pie' ? `<span style="color:${colors[i % colors.length]}">● </span>` : ''}${escape(p.label)}</td><td>${p.value}</td></tr>`).join('');
    return `<figure class="doc-chart" contenteditable="false" data-chart="${escape(source)}"><svg role="img" aria-label="${config.type} chart; data below" viewBox="0 0 480 180">${mark}</svg><details><summary>Chart data</summary><table><thead><tr><th>Label</th><th>Value</th></tr></thead><tbody>${rows}</tbody></table></details></figure>`;
  }

  // Serialize the rendered, editable DOM, not its innerHTML. Unrecognized
  // formatting from the clipboard or the browser is discarded, never saved.
  const children = node => Array.from(node.childNodes || []);
  const tag = node => (node.localName || '').toLowerCase();
  const attr = (node, key) => node.getAttribute?.(key) ?? '';
  const mdText = text => text.replace(/[\\`*_\[\]()|!]/g, '\\$&');
  function fenced(text, language = '') {
    const length = Math.max(2, ...Array.from(text.matchAll(/`+/g), m => m[0].length)) + 1;
    const ticks = '`'.repeat(length);
    return `${ticks}${language}\n${text}\n${ticks}`;
  }
  function inlineMd(node) {
    if (node.nodeType === 3) return mdText(node.textContent.replaceAll('\u00a0', ' '));
    const body = () => children(node).map(inlineMd).join('');
    const stylize = marker => body().replace(/^(\s*)(.*?)(\s*)$/s, (_, a, b, c) => b ? `${a}${marker}${b}${marker}${c}` : a + c);
    switch (tag(node)) {
      case 'strong': case 'b': return stylize('**');
      case 'i': case 'em': return stylize('_');
      case 'code': {
        const text = node.textContent;
        const ticks = '`'.repeat(Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length)) + 1);
        return text ? `${ticks}${text}${ticks}` : '';
      }
      case 'br': return ' ';
      case 'a': {
        const url = K.relative(attr(node, 'href'), true);
        return url ? `[${body()}](${url})` : body();
      }
      case 'img': {
        const src = K.relative(attr(node, 'src'));
        return src ? `![${mdText(attr(node, 'alt'))}](${src})` : '';
      }
      case 'button': return '';
      default: return body();
    }
  }
  const inlines = node => children(node).map(inlineMd).join('').trim();
  const blockText = text => text.replace(/^(\d+)\.(?=\s)/, '$1\\.').replace(/^(?=(?:#{1,6}\s|[-+>]\s|---(?:\s|$)|~~~))/, '\\');
  function listMd(node, indent = '') {
    let index = Number(attr(node, 'start')) || 1;
    return children(node).filter(n => tag(n) === 'li').map(li => {
      const body = children(li).filter(n => !['ol', 'ul'].includes(tag(n))).map(inlineMd).join('').trim();
      const nested = children(li).filter(n => ['ol', 'ul'].includes(tag(n))).map(list => listMd(list, indent + '    '));
      return [`${indent}${tag(node) === 'ol' ? `${index++}.` : '-'} ${body || '\\ '}`, ...nested].join('\n');
    }).join('\n');
  }
  const blocks = /^(article|aside|blockquote|div|figure|h[1-6]|hr|ol|p|pre|section|table|ul)$/;
  function blockMd(node) {
    const type = tag(node);
    if (/^h[1-6]$/.test(type)) return inlines(node) ? `${'#'.repeat(+type[1])} ${inlines(node).replace(/#+$/, suffix => suffix.split('').map(c => '\\' + c).join(''))}` : '';
    switch (type) {
      case 'hr': return '---';
      case 'ul': case 'ol': return listMd(node);
      case 'pre': {
        const code = children(node).find(n => tag(n) === 'code');
        const language = attr(code ?? node, 'class').match(/(?:^|\s)language-([\w+.-]+)/)?.[1] || '';
        return fenced((code ?? node).innerText ?? (code ?? node).textContent, language);
      }
      case 'table': {
        const rows = Array.from(node.rows ?? []), header = rows[0];
        if (!header?.cells.length) return '';
        const width = header.cells.length;
        const row = values => `| ${values.join(' | ')} |`;
        return [row(Array.from(header.cells, inlines)), row(Array.from(header.cells, cell => ({'align-center': ':---:', 'align-right': '---:'})[attr(cell, 'class')] ?? '---')),
          ...rows.slice(1).map(tr => row(Array.from({length: width}, (_, i) => tr.cells[i] ? inlines(tr.cells[i]) : '')))].join('\n');
      }
      case 'blockquote': return serialize(node).trimEnd().split('\n').map(line => `> ${line}`.trimEnd()).join('\n');
      case 'aside': {
        const [name, ...body] = children(node);
        return [`> [!${name?.textContent.toUpperCase() || 'NOTE'}]`, ...serialize({childNodes: body}).trimEnd().split('\n').filter((line, i, a) => line || a.length > 1).map(line => `> ${line}`.trimEnd())].join('\n');
      }
      case 'figure': return fenced(attr(node, 'data-chart'), 'chart');
      case 'p': return blockText(inlines(node));
      default: return serialize(node).trimEnd();
    }
  }
  function serialize(root) {
    const output = [];
    let line = '';
    const push = value => { if (value.trim()) output.push(value); };
    for (const node of children(root)) {
      if (blocks.test(tag(node))) {
        push(blockText(line.trim())); line = '';
        push(blockMd(node));
      } else line += inlineMd(node);
    }
    push(blockText(line.trim()));
    return output.length ? output.join('\n\n') + '\n' : '';
  }

  const mainTab = {file: 'content.md', title: 'Document'};
  function tabs(source) {
    const model = K.object(K.json(source), 'content');
    K.check(model.tabs, 'tabs', K.array(model.tabs, 'tabs').length > 0, 'at least one tab');
    const names = new Set();
    K.each(model.tabs, 'tabs', (tab, p) => {
      K.object(tab, p); K.string(tab.title, `${p}.title`);
      const path = K.asset(tab.file, `${p}.file`);
      K.check(path, `${p}.file`, path === tab.file && /^(?:[\w-]+\/)*[\w.-]+\.md$/.test(path) && !names.has(path), 'a unique canonical .md path');
      names.add(path);
    });
    return model.tabs;
  }

  function render(mainSource, {host, runtime, title}) {
    const grid = K.el('div', 'document-grid');
    const article = K.el('article', 'prose');
    article.setAttribute('aria-label', 'Document body');
    const toc = K.el('nav', 'toc'); toc.setAttribute('aria-label', 'On this page');
    const margin = K.el('aside', 'doc-margin'); margin.setAttribute('aria-label', 'Document comments');
    const nav = K.el('nav', 'toolbar doc-tabs'); nav.setAttribute('aria-label', 'Document tabs');
    const tools = K.el('div', 'toolbar doc-tools');
    const status = K.el('span', 'muted'); status.setAttribute('role', 'status');
    const editable = Boolean(runtime?.saveFile && !runtime.page?.readOnly);
    const edits = E.queue(runtime, status);
    const texts = new Map();
    texts.set(mainTab.file, mainSource); edits.track(mainTab.file, mainSource);
    let list = [{...mainTab, title: title ?? mainTab.title}], index = 0, stopped = false, turn = 0, tocTimer, drag, selected;
    grid.append(toc, article, margin); host.replaceChildren(nav, tools, grid);
    const controller = new AbortController();
    const listen = (node, type, fn, options) => node.addEventListener(type, fn, {...options, signal: controller.signal});
    const error = message => { status.textContent = message; };
    const button = (label, fn) => K.button(label, (...args) => {
      try { Promise.resolve(fn(...args)).catch(e => error(e.message)); } catch (e) { error(e.message); }
    });
    const read = async file => {
      const response = await fetch(K.relative(file), {cache: 'no-store'});
      if (!response.ok) throw new Error(`${file}: not found (${response.status})`);
      return response.text();
    };
    const remember = () => {
      if (!editable || !article.isContentEditable) return;
      const file = list[index].file, source = serialize(article);
      texts.set(file, source); edits.write(file, source);
      clearTimeout(tocTimer); tocTimer = setTimeout(outline, 300);
    };
    function outline() {
      const titles = markdown(serialize(article)).headings;
      [...article.querySelectorAll(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6')].forEach((el, i) => { if (titles[i]) el.id = titles[i].id; });
      toc.replaceChildren(K.el('p', 'eyebrow', 'On this page'));
      for (const {id, name, level} of titles) { const link = K.el('a', level > 2 ? 'deep' : '', name); link.href = `#${id}`; toc.append(link); }
    }
    async function choose(next) {
      index = next;
      const serial = ++turn, file = list[index].file;
      selected = undefined; article.contentEditable = 'false'; article.replaceChildren();
      paintTabs();
      try {
        let text = texts.get(file);
        if (text === undefined) { text = await read(file); edits.track(file, text); texts.set(file, text); }
        if (stopped || serial !== turn) return;
        article.innerHTML = markdown(text).html || '<p><br></p>';
        article.contentEditable = String(editable); outline(); refreshComments();
      } catch (e) { if (!stopped && serial === turn) error(e.message); }
    }
    const saveTabs = () => edits.write('content.json', E.json({tabs: list}));
    function paintTabs() {
      nav.replaceChildren(...list.map((tab, i) => {
        const b = button(tab.title, () => choose(i)); b.setAttribute('aria-current', i === index ? 'page' : 'false');
        b.draggable = editable;
        b.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-pizza-tab', String(i)); });
        b.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-pizza-tab')) e.preventDefault(); });
        b.addEventListener('drop', e => { const from = e.dataTransfer.getData('application/x-pizza-tab'); if (from !== '') { e.preventDefault(); reorder(+from, i); } });
        return b;
      }));
      if (editable) nav.append(button('+ Tab', async () => {
        const title = prompt('New tab name')?.trim(); if (!title) return;
        const file = `tab-${crypto.randomUUID()}.md`;
        const source = '# ' + blockText(mdText(title)) + '\n';
        texts.set(file, source); edits.write(file, source); list.push({file, title}); saveTabs(); await choose(list.length - 1);
      }), button('Rename tab', () => {
        const title = prompt('Tab name', list[index].title)?.trim(); if (!title) return;
        list[index].title = title; saveTabs(); paintTabs();
      }), button('← Tab', () => reorder(index, index - 1)), button('Tab →', () => reorder(index, index + 1)), button('Delete tab', () => {
        if (list.length < 2 || !confirm(`Remove “${list[index].title}” from the document? Its Markdown remains in history.`)) return;
        list.splice(index, 1); saveTabs(); return choose(Math.min(index, list.length - 1));
      }));
    }
    function reorder(from, to) {
      const active = list[index]; list = E.move(list, from, to); index = list.indexOf(active); saveTabs(); paintTabs();
    }
    function refreshComments() {
      if (!runtime?.comments) return;
      const file = list[index].file;
      return runtime.comments.list().then(({comments}) => {
        if (stopped || file !== list[index].file) return;
        const threads = comments.filter(c => c.anchor?.board === file && !c.resolved);
        margin.replaceChildren(...threads.map(c => {
          const thread = K.el('section', 'thread');
          thread.append(K.el('blockquote', '', c.anchor.quote), K.el('p', '', c.text));
          for (const reply of c.replies || []) thread.append(K.el('p', 'reply', `${reply.author}: ${reply.text}`));
          if (editable) thread.append(button('Reply', async () => {
            const reply = prompt('Reply')?.trim(); if (reply) { await runtime.comments.reply(c.id, reply); await refreshComments(); }
          }), button('Resolve', async () => { await runtime.comments.resolve(c.id, true); await refreshComments(); }));
          return thread;
        }));
      }).catch(e => error(e.message));
    }
    const unsubscribe = runtime?.comments?.onChange(refreshComments);
    const format = (name, value) => { article.focus(); document.execCommand(name, false, value); remember(); };
    const range = () => {
      const s = getSelection(); return s.rangeCount && article.contains(s.anchorNode) && article.contains(s.focusNode) ? s.getRangeAt(0) : null;
    };
    function topBlock(node) { while (node && node !== article && node.parentNode !== article) node = node.parentNode; return node === article ? null : node; }
    function insert(html, at = range()) {
      article.focus(); if (at && article.contains(at.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(at); }
      else if (!range()) { const s = getSelection(); s.selectAllChildren(article); s.collapseToEnd(); }
      format('insertHTML', html);
    }
    const blockOptions = [
      ['Text', () => format('formatBlock', 'p')], ['Heading', () => format('formatBlock', 'h2')],
      ['Bulleted list', () => format('insertUnorderedList')], ['Numbered list', () => format('insertOrderedList')],
      ['Table', () => insert('<table><thead><tr><th>Heading</th><th>Heading</th></tr></thead><tbody><tr><td>Text</td><td>Text</td></tr></tbody></table><p><br></p>')],
      ['Code block', () => format('formatBlock', 'pre')],
      ['Callout', () => insert('<aside class="callout"><strong>Note</strong><p>Write a note…</p></aside><p><br></p>')],
      ['Chart', () => { const source = prompt('Chart JSON', '{"type":"bar","series":[{"label":"A","value":3},{"label":"B","value":4}]}'); if (source) insert(chart(source) + '<p><br></p>'); }],
    ];
    function showMenu() {
      const menu = document.createElement('details'); menu.className = 'doc-insert';
      menu.append(K.el('summary', '', '+ Block /'));
      for (const [name, fn] of blockOptions) menu.append(button(name, () => { menu.open = false; fn(); }));
      tools.prepend(menu); return menu;
    }
    if (editable) {
      const menu = showMenu();
      tools.append(button('Bold', () => format('bold')), button('Italic', () => format('italic')), button('Link', () => {
        const url = prompt('Link to a file or #heading'); const href = url && K.relative(url, true); if (href) format('createLink', href); else if (url) error('Use a local file or #heading.');
      }), button('Comment on selection', async () => {
        const at = selected;
        const quote = at?.toString().trim().slice(0, 500); if (!quote) return error('Select text first.');
        const block = topBlock(at.startContainer), i = [...article.children].indexOf(block);
        const file = list[index].file;
        const text = prompt(`Comment on “${quote}”`)?.trim(); if (!text) return;
        await runtime.comments.add(text, {board: file, selector: i < 0 ? null : `article.prose > :nth-child(${i + 1})`, quote});
        await refreshComments();
      }), button('Save now', edits.retry));
      listen(tools, 'mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
      listen(document, 'selectionchange', () => { selected = range()?.cloneRange() ?? selected; });
      listen(article, 'input', remember);
      listen(article, 'keydown', e => {
        if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
          const block = topBlock(range()?.startContainer);
          if (!block?.textContent.trim()) { e.preventDefault(); menu.open = true; menu.querySelector('button').focus(); }
        }
        if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
          const a = topBlock(range()?.startContainer), b = e.key === 'ArrowUp' ? a?.previousElementSibling : a?.nextElementSibling;
          if (b) { e.preventDefault(); e.key === 'ArrowUp' ? b.before(a) : b.after(a); remember(); }
        }
      });
      // Keep native selection drag inside blocks; only the explicit grip reorders.
      const grip = button('⠿', () => error('Drag this handle or use Option+↑ / Option+↓ inside a block.'));
      grip.className = 'block-grip'; grip.draggable = true; grip.setAttribute('aria-label', 'Move current block'); grip.hidden = true; grid.append(grip);
      listen(article, 'pointerover', e => {
        const block = topBlock(e.target); if (!(block instanceof Element)) return;
        drag = block; grip.hidden = false; grip.style.top = `${block.getBoundingClientRect().top - grid.getBoundingClientRect().top}px`;
      });
      listen(grip, 'dragstart', e => { if (drag) e.dataTransfer.setData('application/x-pizza-block', '1'); });
      listen(article, 'dragover', e => { if (e.dataTransfer.types.some(type => ['Files', 'application/x-pizza-block'].includes(type))) e.preventDefault(); });
      async function upload(file, at) {
        const tab = list[index];
        try {
          if (edits.dirty && !await edits.retry()) return;
          const path = await E.image(runtime, file);
          if (list[index] === tab) insert(`<img src="${escape(K.asset(path, 'image'))}" alt="${escape(file.name)}">`, at);
        } catch (e) { error(e.message); }
      }
      listen(article, 'drop', e => {
        if (e.dataTransfer.getData('application/x-pizza-block') && drag) {
          e.preventDefault(); const block = topBlock(e.target);
          if (block && block !== drag) { e.clientY < block.getBoundingClientRect().top + block.offsetHeight / 2 ? block.before(drag) : block.after(drag); remember(); }
        } else if (e.dataTransfer.files.length) {
          e.preventDefault(); const point = document.caretRangeFromPoint?.(e.clientX, e.clientY);
          upload(e.dataTransfer.files[0], point?.cloneRange());
        }
      });
      listen(article, 'paste', e => {
        e.preventDefault();
        const file = [...e.clipboardData.files].find(f => f.type.startsWith('image/'));
        if (file) upload(file, range()?.cloneRange());
        else format('insertText', e.clipboardData.getData('text/plain'));
      });
      listen(article, 'dblclick', e => {
        const figure = e.target.closest('[data-chart]'); if (!figure) return;
        const source = prompt('Edit chart JSON', figure.dataset.chart);
        if (source !== null) { figure.outerHTML = chart(source); remember(); }
      });
    }
    tools.append(button('Print', () => window.print()), status);
    (async () => {
      try {
        if (location.protocol !== 'file:') {
          const response = await fetch('content.json', {cache: 'no-store'});
          if (response.ok) { const text = await response.text(); list = tabs(text); edits.track('content.json', text); }
          else if (response.status !== 404) throw new Error(`Could not load document tabs (${response.status}).`);
        }
        if (!stopped) await choose(0);
      } catch (e) { if (!stopped) error(e.message); }
    })();
    return {get dirty() { return edits.dirty; }, external: edits.external, flush: () => !edits.dirty || edits.retry(), dispose() {
      stopped = true; clearTimeout(tocTimer); unsubscribe?.(); controller.abort(); edits.stop();
    }};
  }

  if (typeof module === 'object') module.exports = {markdown, serialize, tabs};
  else K.mount({file: 'content.md', parse: source => source, render});
})();
