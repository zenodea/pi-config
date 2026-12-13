"use strict";

(() => {
  const node = typeof module === 'object';
  const K = node ? require('../shared/common.js') : ArtifactPage;
  const E = node ? require('../shared/kind-edit.js') : KindEdit;
  const md = (node ? require('./markdown-it.min.js') : markdownit)({html: false, linkify: true})
    .use(node ? require('./footnote.min.js') : markdownitFootnote);
  const escape = md.utils.escapeHtml;
  // Validate both links and images before the parser emits attributes. A fragment is only a link.
  const httpsLink = url => {
    try { const u = new URL(url); return /^https:\/\//i.test(url) && u.protocol === 'https:' && !u.username && !u.password; }
    catch { return false; }
  };
  md.validateLink = url => K.relative(url, true) !== null || httpsLink(url);
  md.renderer.rules.link_open = (tokens, i, options, env, self) => {
    if (httpsLink(tokens[i].attrGet('href'))) { tokens[i].attrSet('target', '_blank'); tokens[i].attrSet('rel', 'noopener noreferrer'); }
    return self.renderToken(tokens, i, options);
  };
  const image = md.renderer.rules.image, fence = md.renderer.rules.fence;
  md.renderer.rules.image = (tokens, i, ...rest) => K.relative(tokens[i].attrGet('src'))
    ? image(tokens, i, ...rest) : escape(tokens[i].content);
  md.renderer.rules.table_open = () => '<div class="table-scroll"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';
  md.renderer.rules.fence = (tokens, i, ...rest) => {
    const token = tokens[i], language = token.info.trim().split(/\s/)[0].toLowerCase();
    if (language === 'chart') return chart(token.content);
    const code = fence(tokens, i, ...rest);
    return language === 'mermaid' ? `<figure class="doc-mermaid"><figcaption>Mermaid diagram</figcaption>${code}</figure>\n` : code;
  };
  const label = tokens => tokens.map(t => t.children ? label(t.children) : t.type === 'softbreak' ? ' ' : t.content).join('');
  function markdown(source) {
    const env = {}, tokens = md.parse(source.replace(/^\uFEFF/, '').replace(/\n<!-- pi-page-overrides:[\w+/=]+ -->\s*$/, ''), env);
    const headings = [], ids = new Set();
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i], next = tokens[i + 1];
      if (t.type === 'heading_open' && t.level === 0) {
        const name = label(next.children), base = 'section-' + (name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'heading');
        let id = base, n = 1; while (ids.has(id)) id = `${base}-${++n}`;
        ids.add(id); t.attrSet('id', id); headings.push({id, name, level: Number(t.tag[1])});
      } else if (t.type === 'th_open') t.attrSet('scope', 'col');
      else if (t.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open') {
        const first = t.children[0], parent = tokens[i - 2];
        if (first?.type !== 'text') continue;
        const task = parent?.type === 'list_item_open' && /^\[([ xX])\]\s+/.exec(t.content);
        if (task && first.content.startsWith(task[0])) {
          first.content = first.content.slice(task[0].length);
          const checkbox = new t.constructor('html_inline', '', 0);
          checkbox.content = `<input type="checkbox" aria-label="Task" disabled${task[1] === ' ' ? '' : ' checked'}> `;
          t.children.unshift(checkbox);
        }
        const alert = parent?.type === 'blockquote_open' && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(first.content);
        if (alert && (!t.children[1] || t.children[1].type === 'softbreak')) {
          parent.attrSet('class', 'callout'); first.type = 'html_inline';
          first.content = `<strong>${alert[1][0].toUpperCase() + alert[1].slice(1).toLowerCase()}</strong>`;
        }
      }
    }
    return {html: md.renderer.render(tokens, md.options, env), headings, title: headings[0]?.name};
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
    } catch (error) { return `<figure class="doc-chart callout">${escape(error.message)}</figure>`; }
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
    return `<figure class="doc-chart"><svg role="img" aria-label="${config.type} chart; data below" viewBox="0 0 480 180">${mark}</svg><details><summary>Chart data</summary><table><thead><tr><th>Label</th><th>Value</th></tr></thead><tbody>${rows}</tbody></table></details></figure>`;
  }

  // A textarea normalizes CRLF/CR to LF. Splice just the user's edit into the original source.
  function sourceEdit(source, value) {
    if (!source.includes('\r')) return value;
    const old = source.replace(/\r\n?/g, '\n');
    let a = 0, b = 0;
    while (a < old.length && old[a] === value[a]) a++;
    while (b < old.length - a && b < value.length - a && old[old.length - 1 - b] === value[value.length - 1 - b]) b++;
    const offset = n => { let at = 0; for (let i = 0; i < n; i++, at++) if (source.startsWith('\r\n', at)) at++; return at; };
    return source.slice(0, offset(a)) + value.slice(a, value.length - b).replace(/\n/g, source.match(/\r\n?|\n/)[0]) + source.slice(offset(old.length - b));
  }

  // Mermaid measures SVG in a live document. Give that document an opaque origin and no network;
  // return only an image, never live SVG or callbacks, to the privileged artifact page.
  const mermaidURL = node ? null : new URL('mermaid.tiny.js', document.currentScript.src);
  let renderer;
  async function diagramRenderer() {
    const response = await fetch(mermaidURL);
    if (!response.ok) throw Error('Renderer unavailable');
    const library = await response.text();
    const frame = document.createElement('iframe'), nonce = crypto.randomUUID().replaceAll('-', '');
    frame.title = 'Diagram renderer'; frame.tabIndex = -1; frame.setAttribute('aria-hidden', 'true');
    frame.className = 'doc-render-frame'; frame.sandbox = 'allow-scripts';
    const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
    const ready = new Promise(resolve => frame.addEventListener('load', resolve, {once: true}));
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${policy}"><body><script nonce="${nonce}">${library.replace(/<\/script/gi, '<\\/script')}\nmermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,maxEdges:500,maxTextSize:50000,htmlLabels:false});
      onmessage=async event=>{if(event.source!==parent || !event.ports[0])return;const port=event.ports[0];try{const {svg}=await mermaid.render('diagram-'+crypto.randomUUID(),event.data);port.postMessage(svg)}catch{port.postMessage(null)}finally{port.close()}};</script>`;
    document.body.append(frame); await ready; return frame;
  }
  async function renderDiagram(figure) {
    const pre = figure.querySelector('pre'), source = pre.textContent;
    let port, timeout;
    try {
      if (source.length > 50000) throw Error('Diagram is too large.');
      const frame = await (renderer ??= diagramRenderer().catch(error => { renderer = undefined; throw error; }));
      if (!figure.isConnected) return;
      const channel = new MessageChannel(); port = channel.port1;
      const svg = await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(Error('Diagram renderer timed out.')), 12000);
        port.onmessage = e => resolve(e.data); frame.contentWindow.postMessage(source, '*', [channel.port2]);
      });
      if (!figure.isConnected) return;
      if (typeof svg !== 'string') throw Error('Invalid or unsupported diagram.');
      const img = document.createElement('img'); img.alt = 'Mermaid diagram. Text description in diagram source.';
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      const details = document.createElement('details'); details.append(K.el('summary', '', 'Diagram source'), pre);
      figure.replaceChildren(img, details);
    } catch (e) { figure.querySelector('figcaption').textContent = `${e.message || 'Diagram unavailable.'} Showing Mermaid source.`; }
    finally { clearTimeout(timeout); port?.close(); }
  }

  const decode = async file => new TextDecoder('utf-8', {ignoreBOM:true}).decode(await file.arrayBuffer());
  const mainTab = {file: 'content.md', title: 'Document'};
  const tabs = source => K.parse('document', source).tabs;
  function render(mainSource, {host, runtime, title}) {
    const grid = K.el('div', 'document-grid'), article = K.el('article', 'prose');
    article.setAttribute('aria-label', 'Document body');
    const input = K.el('textarea', 'doc-source'); input.setAttribute('aria-label', 'Markdown source'); input.dataset.piUi = ''; input.hidden = true;
    const toc = K.el('details', 'toc'), links = document.createElement('nav'); links.setAttribute('aria-label', 'On this page');
    toc.append(K.el('summary', '', 'On this page'), links);
    const margin = K.el('aside', 'doc-margin'); margin.setAttribute('aria-label', 'Document comments');
    const nav = K.el('nav', 'toolbar doc-tabs'); nav.setAttribute('aria-label', 'Document tabs');
    const tools = K.el('div', 'toolbar doc-tools'), tabTools = K.el('div', 'doc-tab-tools');
    const status = K.el('span', 'muted'); status.setAttribute('role', 'status');
    const editable = Boolean(runtime?.saveFile && !runtime.page?.readOnly);
    const edits = E.queue(runtime, status), texts = new Map([[mainTab.file, mainSource]]);
    edits.track(mainTab.file, mainSource);
    let list = [{...mainTab, title: title ?? mainTab.title}], index = 0, stopped = false, turn = 0, selected;
    const options = K.el('details', 'doc-options'); options.append(K.el('summary', '', 'Document tools'), tools, tabTools);
    const rail = K.el('div', 'doc-rail'); rail.append(nav, editable ? options : tools, toc);
    grid.append(rail, article, input, margin); host.replaceChildren(status, grid);
    host.toggleAttribute('data-embedded', Boolean(runtime?.page?.embedded));
    const controller = new AbortController();
    const listen = (el, event, fn) => el.addEventListener(event, fn, {signal: controller.signal});
    const wide = matchMedia('(min-width: 901px)'); toc.open = wide.matches;
    listen(wide, 'change', () => { toc.open = wide.matches; });
    const error = text => { status.textContent = text; };
    const button = (label, fn) => K.button(label, (...args) => {
      try { Promise.resolve(fn(...args)).catch(e => error(e.message)); } catch (e) { error(e.message); }
    });
    const active = () => list[index].file;
    const reviewing = () => document.body.hasAttribute('data-pi-reviewing');
    let paintedSource, paintedFile;
    function prepare(file) {
      const source = texts.get(file) ?? '';
      if (paintedFile === file && paintedSource === source) return null;
      const doc = markdown(source), body = document.createElement('div'); body.innerHTML = doc.html;
      return {file, source, body, headings: doc.headings};
    }
    function preview(next) {
      if (next) {
        article.replaceChildren(...next.body.childNodes);
        for (const figure of article.querySelectorAll('.doc-mermaid')) renderDiagram(figure);
        links.replaceChildren(...next.headings.map(({id, name, level}) => { const a = K.el('a', level > 2 ? 'deep' : '', name); a.href = `#${id}`; return a; }));
        paintedFile = next.file; paintedSource = next.source;
      }
      toc.hidden = links.childElementCount < 2;
    }
    function setEditing(on) {
      if (on && (!editable || reviewing() || !texts.has(active()))) return;
      if (!on) return choose(index);
      ++turn; article.hidden = true; input.hidden = false; toggle.textContent = 'Preview document';
      input.value = texts.get(active()); input.focus(); toc.hidden = true;
    }
    const toggle = button('Edit Markdown', () => setEditing(input.hidden)); toggle.className = 'doc-edit'; toggle.dataset.piUi = '';
    if (editable) rail.insertBefore(toggle, options);
    const reviewMode = new MutationObserver(() => { if (reviewing() && !input.hidden) setEditing(false); });
    reviewMode.observe(document.body, {attributes:true, attributeFilter:['data-pi-reviewing']});
    async function choose(next, initial = false) {
      const serial = ++turn, file = list[next].file;
      try {
        if (!texts.has(file)) {
          const response = await fetch(K.relative(file), {cache: 'no-store'});
          if (!response.ok) throw Error(`${file}: not found (${response.status})`);
          const text = await decode(response); if (!texts.has(file)) { texts.set(file, text); edits.track(file, text); }
        }
        if (stopped || serial !== turn) return;
        const page = prepare(file), images = page?.body.querySelectorAll('img');
        if (images?.length) await Promise.all([...images].map(img => img.decode().catch(() => {})));
        const target = list.findIndex(tab => tab.file === file);
        if (stopped || serial !== turn || target < 0 || (page && page.source !== texts.get(file))) return;
        // Commit the body, active edit target and tab together; the outgoing source stays editable until now.
        const changedTab = article.dataset.reviewFile !== file;
        index = target; selected = undefined; article.dataset.reviewFile = file;
        preview(page); article.hidden = false; input.hidden = true; toggle.textContent = 'Edit Markdown';
        if (nav.childElementCount !== list.length) paintTabs();
        else Array.from(nav.children).forEach((b, i) => b.setAttribute('aria-current', i === index ? 'page' : 'false'));
        if (changedTab) { margin.replaceChildren(); refreshComments(); }
        return true;
      } catch (e) { if (!stopped && serial === turn) { if (initial) throw e; error(e.message); } }
    }
    const saveTabs = () => edits.write('content.json', E.json({tabs: list}));
    function paintTabs() {
      nav.hidden = list.length === 1 && list[0].title === title;
      nav.replaceChildren(...list.map((tab, i) => {
        const b = button(tab.title, () => choose(i)); b.setAttribute('aria-current', i === index ? 'page' : 'false'); b.draggable = editable;
        b.addEventListener('dragstart', e => e.dataTransfer.setData('application/x-pi-tab', String(i)));
        b.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-pi-tab')) e.preventDefault(); });
        b.addEventListener('drop', e => { const from = e.dataTransfer.getData('application/x-pi-tab'); if (from !== '' && editable && !reviewing()) { e.preventDefault(); reorder(+from, i); } });
        return b;
      }));
      if (editable) tabTools.replaceChildren(button('+ Tab', async () => {
        const title = prompt('New tab name')?.trim(); if (!title) return;
        const file = `tab-${crypto.randomUUID()}.md`, source = '# ' + title.replace(/[^\p{L}\p{N}\s]/gu, '\\$&') + '\n';
        texts.set(file, source); edits.write(file, source); list.push({file, title}); saveTabs(); await choose(list.length - 1);
      }), button('Rename tab', () => {
        const title = prompt('Tab name', list[index].title)?.trim(); if (!title) return;
        list[index].title = title; saveTabs(); paintTabs();
      }), button('← Tab', () => reorder(index, index - 1)), button('Tab →', () => reorder(index, index + 1)), button('Delete tab', async () => {
        if (list.length < 2 || !confirm(`Remove “${list[index].title}” from the document? Its Markdown remains in history.`)) return;
        const removed = list[index];
        if (!await choose(index + 1 < list.length ? index + 1 : index - 1)) return;
        const shown = list[index]; list = list.filter(tab => tab !== removed); index = list.indexOf(shown); saveTabs(); paintTabs();
      }));
    }
    function reorder(from, to) {
      const tab = list[index]; list = E.move(list, from, to); index = list.indexOf(tab); saveTabs(); paintTabs();
    }
    function refreshComments() {
      if (!runtime?.comments) return;
      const file = active();
      return runtime.comments.list().then(({comments}) => {
        if (stopped || file !== active()) return;
        margin.replaceChildren(...comments.filter(c => c.anchor?.board === file && !c.resolved).map(c => {
          const thread = K.el('section', 'thread'); thread.append(K.el('blockquote', '', c.anchor.quote), K.el('p', '', c.text));
          for (const reply of c.replies || []) thread.append(K.el('p', 'reply', `${reply.author}: ${reply.text}`));
          if (editable) thread.append(button('Reply', async () => {
            const reply = prompt('Reply')?.trim(); if (reply) { await runtime.comments.reply(c.id, reply); await refreshComments(); }
          }), button('Resolve', async () => { await runtime.comments.resolve(c.id, true); await refreshComments(); }));
          return thread;
        }));
      }).catch(e => error(e.message));
    }
    const unsubscribe = runtime?.comments?.onChange(refreshComments);
    if (editable) {
      const remember = () => {
        if (input.hidden || reviewing()) return;
        const file = active(), source = sourceEdit(texts.get(file), input.value); texts.set(file, source); edits.write(file, source);
      };
      listen(input, 'input', remember);
      const formatTools = K.el('div', 'toolbar doc-format');
      const insert = (before, after = '', placeholder = '', replace = false) => {
        if (reviewing() || !texts.has(active())) return;
        if (input.hidden) {
          const quote = selected?.toString(); setEditing(true);
          const start = quote ? input.value.indexOf(quote) : -1;
          if (start >= 0 && input.value.lastIndexOf(quote) === start) input.setSelectionRange(start, start + quote.length);
        }
        const {selectionStart:a, selectionEnd:b} = input, text = replace ? placeholder : input.value.slice(a, b) || placeholder;
        input.setRangeText(before + text + after, a, b, 'end'); input.focus();
        input.setSelectionRange(a + before.length, a + before.length + text.length); remember();
      };
      formatTools.append(button('Bold', () => insert('**', '**', 'text')), button('Italic', () => insert('*', '*', 'text')), button('Link', () => {
        const url = prompt('Link to a file, #heading, or HTTPS address'); if (!url) return;
        const href = K.relative(url, true) || (httpsLink(url) && new URL(url).href); if (href) insert('[', `](<${href.replaceAll('>', '%3E')}>)`, 'label'); else error('Use a local file, #heading, or HTTPS address.');
      }));
      const blocks = K.el('details', 'doc-insert'); blocks.append(K.el('summary', '', 'Insert block'));
      for (const [name, snippet] of Object.entries({Heading:'## Heading', 'Bulleted list':'- Item', 'Numbered list':'1. Item', Table:'| Heading | Heading |\n| --- | --- |\n| A | B |', Code:'```\ncode\n```', Callout:'> [!NOTE]\n> Note', Mermaid:'```mermaid\nflowchart LR\n  A --> B\n```', Chart:'```chart\n{"type":"bar","series":[{"label":"A","value":3}]}\n```'})) {
        blocks.append(button(name, () => { blocks.open = false; insert('\n\n', '\n\n', snippet, true); }));
      }
      formatTools.append(blocks); tools.append(formatTools);
      listen(input, 'keydown', e => {
        if ((!e.ctrlKey && !e.metaKey) || e.altKey || e.isComposing) return;
        if (e.key === 's') { e.preventDefault(); edits.retry(); }
        if (e.key === 'b' || e.key === 'i') { e.preventDefault(); const marker = e.key === 'b' ? '**' : '*'; insert(marker, marker, 'text'); }
      });
      const upload = async file => {
        const tab = active(), at = input.selectionStart, before = input.value;
        if (edits.dirty && !await edits.retry()) return;
        const path = K.asset(await E.image(runtime, file), 'image');
        if (input.hidden || reviewing() || tab !== active() || input.value !== before) return error(`Image saved to ${path}. Insert it in your Markdown.`);
        input.setRangeText(`![${file.name.replace(/[\\\[\]]/g, '\\$&')}](${path})`, at, at, 'end'); remember();
      };
      for (const event of ['paste', 'drop']) listen(input, event, e => {
        const file = [...(e.clipboardData || e.dataTransfer).files].find(f => f.type.startsWith('image/'));
        if (file && !reviewing()) { e.preventDefault(); upload(file).catch(e => error(e.message)); }
      });
      listen(document, 'selectionchange', () => {
        const s = getSelection(); if (!s.isCollapsed && s.rangeCount && article.contains(s.anchorNode) && article.contains(s.focusNode)) selected = s.getRangeAt(0).cloneRange();
      });
      tools.append(button('Comment on selection', async () => {
        const quote = selected?.toString().trim().slice(0, 500);
        if (!quote || article.hidden) return error('Select text in the preview first.');
        let block = selected.startContainer; while (block && block.parentNode !== article) block = block.parentNode;
        if (!block) return error('Select text in the preview first.');
        if (runtime.page?.embedded) return window.dispatchEvent(new CustomEvent('pi:annotate', {detail:{node:block, quote, range:selected.cloneRange()}}));
        const i = [...article.children].indexOf(block), text = prompt(`Comment on “${quote}”`)?.trim(); if (!text) return;
        await runtime.comments.add(text, {board:active(), selector:`article.prose > :nth-child(${i + 1})`, quote}); await refreshComments();
      }), button('Save now', edits.retry));
    }
    listen(window, 'beforeprint', () => { if (!input.hidden) preview(prepare(active())); });
    tools.append(button('Print', () => { if (!input.hidden) setEditing(false); window.print(); }));
    const ready = (async () => {
      if (location.protocol !== 'file:') {
        const response = await fetch('content.json', {cache: 'no-store'});
        if (response.ok) { const text = await response.text(); list = tabs(text); edits.track('content.json', text); }
        else if (response.status !== 404) throw Error(`Could not load document tabs (${response.status}).`);
      }
      if (!stopped) await choose(0, true);
    })();
    return {ready, get dirty() { return edits.dirty; }, external: edits.external, flush: () => !edits.dirty || edits.retry(), dispose() {
      stopped = true; reviewMode.disconnect(); unsubscribe?.(); controller.abort(); edits.stop();
    }};
  }
  if (node) module.exports = {markdown, sourceEdit, tabs};
  else K.mount({file:'content.md', parse:source => source, render, decode});
})();
