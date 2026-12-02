"use strict";

// No DOM or Node APIs: the page previews and the server check the same content.json.
const ArtifactSchema = (() => {
  class Invalid extends Error {}
  const bad = (path, reason) => { throw new Invalid(`${path}: ${reason}`); };
  const check = (value, path, condition, expected) => {
    if (!condition) bad(path, `expected ${expected}`);
    return value;
  };
  const object = (v, p) => check(v, p, v !== null && typeof v === 'object' && !Array.isArray(v), 'an object');
  const array = (v, p) => check(v, p, Array.isArray(v), 'an array');
  const string = (v, p) => check(v, p, typeof v === 'string' && v.trim().length > 0, 'a non-empty string');
  const plain = (v, p) => check(v, p, typeof v === 'string', 'a string');
  const number = (v, p) => check(v, p, Number.isFinite(v), 'a finite number');
  const choice = (v, p, choices) => check(v, p, choices.includes(v), choices.join(' or '));
  const optional = (fn, obj, key, path) => { if (Object.hasOwn(obj, key)) fn(obj[key], `${path}.${key}`); };
  const each = (v, p, fn) => array(v, p).forEach((item, i) => fn(item, `${p}[${i}]`));
  const json = source => {
    try { return JSON.parse(source); }
    catch (error) { bad('JSON syntax', error.message); }
  };
  // Only own JSON fields participate; never mutate or normalize the model the editor will save.
  const fields = (v, p) => ({__proto__: null, ...object(v, p)});

  // Never let content trigger external, sibling-artifact, or runtime requests.
  function relative(value, fragment = false) {
    if (fragment && /^#[^\s]*$/.test(value)) return value;
    try {
      const parts = value.replace(/^\.\//, '').split('/').map(decodeURIComponent);
      if (parts.every(part => part && part !== '.' && part !== '..' && !/[/:\\?#%\x00-\x1f\x7f]/.test(part)) &&
          !parts[0].startsWith('_') && parts[0] !== 'v') return parts.map(encodeURIComponent).join('/');
    } catch { /* Invalid percent encoding or lone surrogate. */ }
    return null;
  }
  // The server also checks the raw stored file name with store.validatePath, before decoding a URL.
  const rawPath = (value, p, pathOK) => {
    const path = string(value, p).replace(/^\.\//, '');
    check(path, p, (!pathOK || pathOK(path)) && path[0] !== '_' && path.split('/')[0] !== 'v' && !/[?#]/.test(path), 'a relative asset path in this artifact');
  };
  const asset = (value, p, pathOK) => {
    rawPath(value, p, pathOK);
    return relative(value) ?? bad(p, 'expected a relative asset path in this artifact');
  };
  const color = (v, p) => check(v, p, typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v), 'a #rrggbb color');
  const ref = (id, p, ids, what) => { string(id, p); if (!ids.has(id)) bad(p, `unknown ${what} ${id}`); };
  function frame(item, p, sized) {
    for (const k of ['x', 'y']) number(item[k], `${p}.${k}`);
    if (sized) for (const k of ['w', 'h']) check(item[k], `${p}.${k}`, Number.isFinite(item[k]) && item[k] > 0, 'a positive finite number');
  }

  const layouts = ['title', 'bullets', 'code', 'image', 'two-column', 'free'];
  const fonts = ['system-ui', 'serif', 'sans-serif', 'monospace'];
  const themeColors = ['background', 'foreground', 'accent'];
  function slides(model, pathOK) {
    if (model.theme !== undefined) {
      const theme = fields(model.theme, 'theme');
      for (const k of themeColors) optional(color, theme, k, 'theme');
      optional((v, p) => choice(v, p, fonts), theme, 'font', 'theme');
    }
    check(model.slides, 'slides', array(model.slides, 'slides').length > 0, 'at least one slide');
    const strings = (v, p) => each(v, p, plain);
    const column = (v, p) => Array.isArray(v) ? strings(v, p) : plain(v, p);
    const rules = {bullets: strings, code: plain, language: string, image: (v, p) => asset(v, p, pathOK), left: column, right: column, notes: plain, html: plain};
    const required = {bullets: ['bullets'], code: ['code'], image: ['image'], 'two-column': ['left', 'right'], free: ['html']};
    each(model.slides, 'slides', (value, p) => {
      const slide = fields(value, p);
      choice(slide.layout, `${p}.layout`, layouts);
      plain(slide.title, `${p}.title`);
      for (const [k, fn] of Object.entries(rules)) {
        if (required[slide.layout]?.includes(k)) fn(slide[k], `${p}.${k}`);
        else optional(fn, slide, k, p);
      }
    });
  }

  const tileTypes = ['number', 'table', 'bar', 'line', 'text'];
  const strings = (v, p) => each(v, p, string);
  const delta = (v, p) => check(v, p, typeof v === 'string' || Number.isFinite(v), 'a string or finite number');
  function series(v, p) {
    check(v, p, array(v, p).length > 0, 'at least one chart point');
    each(v, p, (value, path) => {
      const point = fields(value, path);
      string(point.label, `${path}.label`); number(point.value, `${path}.value`);
    });
  }
  function rows(v, p, columns) {
    each(v, p, (row, path) => {
      const size = array(row, path).length;
      if (columns && size !== columns.length) bad(path, `expected ${columns.length} cells to match columns`);
      each(row, path, (cell, k) => check(cell, k, cell === null || ['string', 'boolean'].includes(typeof cell) || Number.isFinite(cell), 'a string, finite number, boolean or null'));
    });
  }
  function tabular(tile, p) {
    strings(tile.columns, `${p}.columns`);
    check(tile.columns, `${p}.columns`, tile.columns.length > 0, 'at least one column');
    rows(tile.rows, `${p}.rows`, tile.columns);
  }
  function dashboard(model) {
    string(model.updated, 'updated');
    each(model.tiles, 'tiles', (value, p) => {
      const tile = fields(value, p);
      string(tile.title, `${p}.title`); choice(tile.type, `${p}.type`, tileTypes);
      if (tile.layout !== undefined) {
        const path = `${p}.layout`, b = fields(tile.layout, path);
        for (const [k, min, max] of [['x', 0, 11], ['y', 0, 999], ['w', 1, 12], ['h', 1, 20]])
          check(b[k], `${path}.${k}`, Number.isInteger(b[k]) && b[k] >= min && b[k] <= max, `an integer from ${min} to ${max}`);
        check(b, path, b.x + b.w <= 12, 'a tile inside the 12-column grid');
      }
      optional(string, tile, 'live', p);
      optional((v, k) => check(v, k, number(v, k) > 0, 'a positive number of seconds'), tile, 'refreshSeconds', p);
      optional(plain, tile, 'unit', p); optional(delta, tile, 'delta', p);
      if (tile.value !== undefined || (tile.type === 'number' && !tile.live)) number(tile.value, `${p}.value`);
      if (tile.type === 'table' && (!tile.live || tile.columns !== undefined || tile.rows !== undefined)) tabular(tile, p);
      else {
        optional(strings, tile, 'columns', p);
        optional((v, k) => rows(v, k, tile.columns), tile, 'rows', p);
      }
      if (tile.series !== undefined || (!tile.live && ['bar', 'line'].includes(tile.type))) series(tile.series, `${p}.series`);
      if (tile.text !== undefined || (tile.type === 'text' && !tile.live)) plain(tile.text, `${p}.text`);
    });
  }

  function diagram(model) {
    choice(model.direction, 'direction', ['right', 'down']);
    function ids(list, key) {
      const seen = new Set();
      each(list, key, (value, p) => {
        const item = fields(value, p);
        string(item.id, `${p}.id`); string(item.label, `${p}.label`);
        if (seen.has(item.id)) bad(`${p}.id`, `duplicate id ${item.id}`);
        seen.add(item.id);
      });
      return seen;
    }
    const groups = ids(model.groups, 'groups'), nodes = ids(model.nodes, 'nodes');
    each(model.nodes, 'nodes', (node, p) => {
      optional(string, node, 'kind', p);
      optional((v, k) => ref(v, k, groups, 'group'), node, 'group', p);
    });
    each(model.edges, 'edges', (value, p) => {
      const edge = fields(value, p);
      ref(edge.from, `${p}.from`, nodes, 'node'); ref(edge.to, `${p}.to`, nodes, 'node');
      optional(string, edge, 'label', p);
    });
  }

  const boardPath = file => typeof file === 'string' && file.startsWith('boards/') && /\/[^/]+\.html?$/i.test(file) &&
    !file.includes('%') && relative(file) !== null;
  function canvas(model, pathOK) {
    const pages = new Set(), files = new Set();
    check(model.pages, 'pages', array(model.pages, 'pages').length > 0, 'at least one page');
    each(model.pages, 'pages', (v, p) => {
      const page = fields(v, p);
      string(page.id, `${p}.id`); string(page.name, `${p}.name`);
      check(page.id, `${p}.id`, !pages.has(page.id), 'a unique page id'); pages.add(page.id);
    });
    each(model.boards, 'boards', (v, p) => {
      const board = fields(v, p), fp = `${p}.file`;
      rawPath(board.file, fp, pathOK);
      check(board.file, fp, boardPath(board.file), 'a boards/*.html path');
      check(board.file, fp, !files.has(board.file), 'a unique board file'); files.add(board.file);
      string(board.title, `${p}.title`); ref(board.page, `${p}.page`, pages, 'page'); frame(board, p, true);
    });
    each(model.notes, 'notes', (v, p) => {
      const note = fields(v, p);
      choice(note.kind, `${p}.kind`, ['sticky', 'title', 'text', 'rectangle', 'oval', 'line', 'arrow', 'pen', 'image']);
      optional((id, k) => ref(id, k, pages, 'page'), note, 'page', p);
      const drawn = ['rectangle', 'oval', 'line', 'arrow', 'image'].includes(note.kind);
      frame(note, p, drawn || note.w !== undefined || note.h !== undefined);
      if (note.kind === 'pen' || (['line', 'arrow'].includes(note.kind) && note.points !== undefined)) {
        const pp = `${p}.points`;
        check(note.points, pp, array(note.points, pp).length >= 2, 'two or more points');
        each(note.points, pp, (v, k) => check(v, k, array(v, k).length === 2 && v.every(Number.isFinite), 'an [x, y] point'));
      } else if (note.kind === 'image') {
        asset(note.src, `${p}.src`, pathOK);
        check(note.src, `${p}.src`, note.src.startsWith('assets/'), 'an asset in this artifact');
      } else if (!drawn) string(note.text, `${p}.text`);
    });
  }

  const shapes = ['text', 'sticky', 'rectangle', 'oval', 'image', 'frame'];
  function whiteboard(model, pathOK) {
    const seen = new Set(), attach = new Set();
    each(model.items, 'items', (v, p) => {
      const item = fields(v, p);
      check(item.id, `${p}.id`, typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(item.id) && !seen.has(item.id), 'a unique alphanumeric id (also - or _)'); seen.add(item.id);
      choice(item.type, `${p}.type`, ['text', 'sticky', 'rectangle', 'oval', 'line', 'arrow', 'pen', 'image', 'frame']);
      optional(plain, item, 'text', p); optional(color, item, 'color', p);
      if (shapes.includes(item.type)) {
        attach.add(item.id); frame(item, p, true);
        if (item.type === 'image') asset(item.src, `${p}.src`, pathOK);
      } else if (item.type === 'pen' || (item.from === undefined && item.to === undefined)) {
        const pp = `${p}.points`, points = array(item.points, pp), pen = item.type === 'pen';
        check(points, pp, pen ? points.length >= 2 && points.length <= 10000 : points.length === 2, pen ? '2 to 10000 points' : 'two endpoints');
        each(points, pp, (pair, k) => { check(pair, k, array(pair, k).length === 2, 'an [x,y] pair'); each(pair, k, number); });
      }
    });
    each(model.items, 'items', (v, p) => {
      const item = fields(v, p);
      if (['arrow', 'line'].includes(item.type) && (item.from !== undefined || item.to !== undefined)) {
        ref(item.from, `${p}.from`, attach, 'shape'); ref(item.to, `${p}.to`, attach, 'shape');
        check(item.to, `${p}.to`, item.from !== item.to, 'a different shape id');
      }
    });
  }

  function documentTabs(model, pathOK) {
    const seen = new Set();
    check(model.tabs, 'tabs', array(model.tabs, 'tabs').length > 0, 'at least one tab');
    each(model.tabs, 'tabs', (v, p) => {
      const tab = fields(v, p), f = tab.file, fp = `${p}.file`;
      string(tab.title, `${p}.title`);
      check(f, fp, typeof f === 'string' && (!pathOK || pathOK(f)), 'a canonical .md path');
      check(f, fp, /^(?:[\w-]+\/)*[\w.-]+\.md$/.test(f) && relative(f) === f && !seen.has(f), 'a unique canonical .md path'); seen.add(f);
    });
  }

  const schemas = {document: documentTabs, slides, dashboard, diagram, canvas, whiteboard};
  function validate(kind, value, pathOK) {
    const model = fields(value, 'content');
    if (kind !== 'document') string(model.title, 'title');
    schemas[kind](model, pathOK);
    return value;
  }
  const parse = (kind, source) => validate(kind, json(source));
  return {Invalid, bad, check, object, array, string, plain, number, choice, optional, each, json, relative, asset,
    validate, parse, layouts, fonts, themeColors, tileTypes, delta, series, tabular, boardPath, shapes};
})();
if (typeof module === 'object') module.exports = ArtifactSchema;
