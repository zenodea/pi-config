(() => {
  'use strict';
  const titleStyles = {Title: ['h1','40px'], Heading: ['h2','30px'], Subheading: ['h3','22px'], Body: ['p','16px'], Caption: ['small','13px']};
  const colorHex = value => {
    const m = value.match(/rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/);
    return m ? '#' + m.slice(1, 4).map(x => Number(x).toString(16).padStart(2, '0')).join('') : '#000000';
  };
  // Center on the actual trigger (not the toolbar); keep the origin there even at a viewport edge.
  function alignMenu(menu) {
    const trigger = menu.querySelector('summary').getBoundingClientRect();
    const width = menu.lastElementChild.offsetWidth, center = trigger.left + trigger.width/2;
    const left = Math.max(6, Math.min(center - width/2, innerWidth - width - 6));
    menu.style.setProperty('--popup-offset', `${left - menu.getBoundingClientRect().left}px`);
    menu.style.setProperty('--popup-origin', `${center - left}px`);
  }
  function create(root, editor) {
    const node = document.createElement('div'); node.className = 'pi-editor-toolbar'; node.hidden = true;
    node.setAttribute('role', 'group'); node.setAttribute('aria-label', 'Element tools'); root.append(node);
    const breadcrumbs = document.createElement('nav'); breadcrumbs.setAttribute('aria-label', 'Parent elements');
    const tools = document.createElement('div'); tools.className = 'pi-editor-actions'; node.append(breadcrumbs, tools);
    const button = (label, name, fn, parent = tools) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = name; b.setAttribute('aria-label', name); b.addEventListener('click', fn); parent.append(b); return b;
    };
    const select = (name, choices, fn) => {
      const e = document.createElement('select'); e.title = name; e.setAttribute('aria-label', name); e.append(new Option(name, ''), ...choices.map(c => new Option(c, c)));
      e.addEventListener('change', () => { if (e.value) fn(e.value); e.selectedIndex = 0; }); tools.append(e); return e;
    };
    const selected = () => editor.state.element;
    const css = () => selected().ownerDocument.defaultView.getComputedStyle(selected());
    const preset = select('Text style', Object.keys(titleStyles), name => { const [tag, size] = titleStyles[name]; editor.change({type: 'decorate', tag, props: {'font-size': size}}); });
    const color = document.createElement('input'); color.type = 'color'; color.title = 'Text color'; color.setAttribute('aria-label', color.title); tools.append(color);
    color.addEventListener('change', () => editor.style({color: color.value}));
    const bold = button('B', 'Bold', () => editor.style({'font-weight': Number(css().fontWeight) >= 600 ? '400' : '700'}));
    const italic = button('I', 'Italic', () => editor.style({'font-style': css().fontStyle === 'normal' ? 'italic' : 'normal'}));
    const underline = button('U', 'Underline', () => {
      const lines = css().textDecorationLine.split(' ').filter(l => l !== 'none');
      editor.style({'text-decoration-line': lines.includes('underline') ? lines.filter(l => l !== 'underline').join(' ') || 'none' : [...lines, 'underline'].join(' ')});
    });
    const link = button('Link', 'Edit link', () => {
      const el = selected(), existing = el?.closest('a');
      const href = window.prompt('Link URL (leave blank to remove)', existing?.getAttribute('href') ?? '')?.trim();
      if (href == null || /[\x00-\x20\\]/.test(href)) return;
      try { if (href && !['http:', 'https:', 'mailto:'].includes(new URL(href, 'https://pi.invalid/').protocol)) return; } catch { return; }
      if (existing) editor.change({type: 'decorate', tag: href ? 'a' : 'span', attrs: {href: href || null}}, [existing]);
      else if (href) editor.change({type: 'decorate', surround: [`<a href="${window.ArtifactHTMLSource.escapeAttr(href)}">`, '</a>']});
    });
    const list = (type) => {
      const el = selected(), ancestor = el?.closest('ul,ol');
      if (ancestor) editor.change({type: 'decorate', tag: type}, [ancestor]);
      else editor.change({type: 'decorate', tag: 'li', surround: [`<${type}>`, `</${type}>`]});
    };
    const bullets = button('• List', 'Bulleted list', () => list('ul'));
    const numbered = button('1. List', 'Numbered list', () => list('ol'));
    select('Align', ['Left', 'Center', 'Right', 'Justify'], name => editor.style({'text-align': name.toLowerCase()}));
    button('Comment', 'Comment on selection', editor.comment);
    const menu = document.createElement('details'), summary = document.createElement('summary'), items = document.createElement('div');
    summary.textContent = '…'; summary.title = 'More element actions'; summary.setAttribute('aria-label', summary.title);
    items.className = 'pi-editor-menu'; menu.append(summary, items); tools.append(menu);
    const properties = button('Properties…', 'Properties… (Shift+P)', () => { menu.open = false; editor.toggleProperties(); }, items);
    properties.setAttribute('aria-keyshortcuts', 'Shift+P'); properties.setAttribute('aria-controls', 'pi-element-properties');
    menu.addEventListener('toggle', () => { if (menu.open) alignMenu(menu); });
    menu.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { e.stopPropagation(); menu.open = false; summary.focus(); } });
    for (const [name, fn] of [['Duplicate', editor.duplicate], ['Delete', editor.remove], ['Wrap in stack', () => editor.wrap('stack')], ['Wrap in grid', () => editor.wrap('grid')], ['Copy', editor.copy], ['Paste', editor.paste], ['Bring forward', editor.forward], ['Send backward', editor.backward]]) {
      button(name, name, () => { menu.open = false; fn(); }, items);
    }
    const history = document.createElement('div'); history.className = 'pi-editor-history'; items.append(history);
    const undo = button('Undo', 'Undo', editor.undo, history), redo = button('Redo', 'Redo', editor.redo, history);
    let shown, state;
    editor.onChange(s => {
      state = s;
      if (shown !== s.element) {
        shown = s.element; breadcrumbs.replaceChildren(); menu.open = false;
        for (const crumb of editor.ancestors()) button(crumb.name, `Select ${crumb.name}`, crumb.select, breadcrumbs);
        if (s.selection.length > 1) breadcrumbs.append(document.createTextNode(` +${s.selection.length - 1}`));
        if (s.element?.childElementCount) button('↳', `Select child (${/Mac|iPhone|iPad/.test(navigator.platform) ? 'Option' : 'Alt'}+Down)`, editor.down, breadcrumbs);
      }
      if (!s.element) return;
      const primitive = s.element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || window.ArtifactHTMLSource.voids.has(s.element.localName);
      for (const e of [preset, link, bullets, numbered]) e.disabled = primitive || !s.ready;
      undo.disabled = !s.canUndo; redo.disabled = !s.canRedo;
      const style = css(); color.value = colorHex(style.color);
      bold.setAttribute('aria-pressed', Number(style.fontWeight) >= 600); italic.setAttribute('aria-pressed', style.fontStyle !== 'normal'); underline.setAttribute('aria-pressed', style.textDecorationLine.includes('underline'));
    });
    return {focusMenu() { if (!node.hidden) summary.focus(); }, position(rect, stage) {
      node.hidden = !rect || !state?.element || state.editing;
      if (node.hidden) return;
      node.style.maxWidth = `${Math.max(100, stage.width - 12)}px`;
      const width = node.offsetWidth, height = node.offsetHeight;
      const above = rect.top - height - 9, below = rect.bottom + 9;
      const top = Math.max(stage.top + 4, Math.min(above >= stage.top + (menu.open ? 160 : 0) ? above : below, stage.bottom - height - 4));
      node.classList.toggle('pi-editor-menu-up', top + height + 230 > stage.bottom);
      node.style.left = `${Math.max(stage.left + 6, Math.min(rect.left, stage.right - width - 6))}px`;
      node.style.top = `${top}px`;
      if (menu.open) alignMenu(menu);
    }};
  }
  window.ArtifactEditToolbar = Object.freeze({create, alignMenu});
})();
