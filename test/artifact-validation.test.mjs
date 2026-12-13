import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {ASSETS, kindFiles} from '../extensions/artifact/kinds.ts';
import {content, documentTabs, editedFile} from '../extensions/artifact/validate.ts';

const require = createRequire(import.meta.url);
const parse = kind => {
  const page = require(join(ASSETS, 'kinds', kind, 'page.js'));
  return kind === 'document' ? source => ({tabs: page.tabs(source)}) : page.validate;
};
const encode = value => Buffer.from(JSON.stringify(value));
const check = (kind, value) => kind === 'document' ? documentTabs(encode(value)) : content(kind, encode(value));
const board = {file: 'boards/Board one.HTML', title: 'One', page: 'main', x: -1, y: 1, w: 50, h: 50};
const line = {kind: 'line', x: 0, y: 0, w: 25, h: 5};
const canvas = {title: 'Canvas', pages: [{id: 'main', name: 'Main'}], boards: [board], notes: [line]};
const shape = {id: 'n1', type: 'sticky', x: 0, y: 0, w: 100, h: 40};
const deck = image => ({title: 'Deck', slides: [{layout: 'image', title: '', image}]});
const slides = deck('./figures/green%20trail.png');
const dashboard = {title: 'Live', updated: 'now', tiles: [{title: 'Soon', type: 'line', live: 'metrics'}]};
const diagram = {title: 'Map', direction: 'right', groups: [], nodes: [{id: 'n', label: 'One'}], edges: []};
const whiteboard = {title: 'Planning', items: [shape, {...shape, id: 'n2'}, {id: 'c', type: 'arrow', from: 'n1', to: 'n2'}]};
const document = {tabs: [{file: 'content.md', title: 'Main'}, {file: 'v2-archive/.notes.md', title: 'Past'}]};

for (const [kind, value, invalid, diagnostic] of [
  ['canvas', canvas, {...canvas, notes: [{...line, points: [[0, 0]]}]}, 'notes[0].points: expected two or more points'],
  ['whiteboard', whiteboard, {...whiteboard, items: [shape, {id: 'a', type: 'line', from: 'n1', to: 'other'}]}, 'items[1].to: unknown shape other'],
  ['dashboard', dashboard, {...dashboard, tiles: [{title: 'Table', type: 'table', columns: ['One'], rows: [[1, 2]]}]}, 'tiles[0].rows[0]: expected 1 cells to match columns'],
  ['diagram', diagram, {...diagram, nodes: [...diagram.nodes, ...diagram.nodes]}, 'nodes[1].id: duplicate id n'],
  ['slides', slides, {...slides, theme: {accent: 'red'}}, 'theme.accent: expected a #rrggbb color'],
  ['document', document, {tabs: [document.tabs[0], document.tabs[0]]}, 'tabs[1].file: expected a unique canonical .md path'],
]) {
  test(`${kind}: the published model round trips and the page and server identify the same invalid field`, () => {
    assert.equal(check(kind, value), undefined);
    assert.deepEqual(parse(kind)(JSON.stringify(value)), value);
    assert.equal(check(kind, invalid), `content.json — ${diagnostic}`);
    assert.throws(() => parse(kind)(JSON.stringify(invalid)), {message: diagnostic});
    assert.equal(editedFile(kind, 'content.json', encode(invalid)), `content.json — ${diagnostic}`);
  });
}

test('URL checks, raw file policy, UTF-8 and drawing bounds survive the shared schema', () => {
  for (const path of ['https://example.org/image', '../other.png', '%5fapi/img', 'v/%31/data', 'assets/%2E%2E/other', 'assets/%2Foutside', 'assets/bad%name', 'assets/a?file']) {
    const value = deck(path);
    assert.equal(check('slides', value), 'content.json — slides[0].image: expected a relative asset path in this artifact');
    assert.throws(() => parse('slides')(JSON.stringify(value)), /slides\[0\]\.image/);
  }
  for (const [file, message] of [['boards/../one.html', 'a relative asset path in this artifact'], ['Boards/a.html', 'a boards/*.html path'], ['boards/a%20b.html', 'a boards/*.html path'], ['boards/folder/.html', 'a boards/*.html path']]) {
    const value = {...canvas, boards: [{...board, file}]};
    assert.equal(check('canvas', value), `content.json — boards[0].file: expected ${message}`);
    assert.throws(() => parse('canvas')(JSON.stringify(value)), /boards\[0\]\.file/);
  }
  for (const [file, reason] of [['../private.md', 'a canonical'], ['dir.with.dot/a.md', 'a unique canonical'], ['_api/tab.md', 'a unique canonical']]) {
    const value = {tabs: [{title: 'Tab', file}]};
    assert.equal(check('document', value), `content.json — tabs[0].file: expected ${reason} .md path`);
    assert.throws(() => parse('document')(JSON.stringify(value)), /tabs\[0\]\.file/);
  }
  const badText = Buffer.from([0xff]);
  assert.equal(content('document', badText), 'content.md — Markdown: expected UTF-8 text');
  assert.equal(editedFile('document', 'tabs/other.md', badText), 'content.md — Markdown: expected UTF-8 text');
  assert.equal(documentTabs(badText), 'content.json — JSON syntax: invalid JSON');
  const bytes = Buffer.concat([Buffer.from('{"title":"'), badText, Buffer.from('","slides":[{"layout":"title","title":""}]}')]);
  assert.equal(content('slides', bytes), 'content.json — JSON syntax: invalid JSON');
  const pen = {id: 'pen', type: 'pen', points: Array(10001).fill([0, 0])};
  assert.equal(check('whiteboard', {title: 'Ink', items: [pen]}), 'content.json — items[0].points: expected 2 to 10000 points');
  pen.points.pop();
  assert.equal(check('whiteboard', {title: 'Ink', items: [pen]}), undefined);
});

test('classic schema is loaded before the editor on disk and at fixed version-independent addresses', () => {
  for (const kind of ['document', 'slides', 'dashboard', 'diagram', 'canvas', 'whiteboard']) {
    const root = join(ASSETS, 'kinds', kind);
    const files = kindFiles(kind);
    for (const [html, prefix] of [[readFileSync(join(root, 'index.html'), 'utf8'), '../shared/'], [files[0].bytes.toString(), `/_kinds/${kind}/`]]) {
      const scripts = [...html.matchAll(/<script defer src="([^"]+)"><\/script>/g)].map(m => m[1]);
      assert.deepEqual(scripts.slice(0, 2), [`${prefix}schema.js`, `${prefix}common.js`]);
      for (const path of scripts) {
        if (path.startsWith('/')) assert.ok(files.some(file => file.path === path.slice(prefix.length)), path);
        else assert.ok(readFileSync(join(root, path)).length, path);
      }
    }
  }
  assert.doesNotMatch(kindFiles('graph')[0].bytes.toString(), /schema\.js/);
});

test('served kind assets keep the preview HTML, script order, and old public URLs', () => {
  for (const kind of ['document', 'slides', 'dashboard', 'diagram', 'canvas', 'whiteboard', 'graph']) {
    const files = kindFiles(kind);
    const expected = ['index.html', 'common.js', 'style.css', 'page.js'];
    if (kind !== 'diagram') expected.push('page.css');
    if (kind === 'document') expected.push('markdown-it.min.js', 'footnote.min.js', 'mermaid.tiny.js');
    if (kind === 'canvas') expected.push('tweaks.css');
    if (kind === 'graph') expected.push('geometry.js');
    else expected.push('schema.js');
    if (['document', 'slides', 'dashboard', 'whiteboard'].includes(kind)) expected.push('kind-edit.js');
    assert.deepEqual(files.map(f => f.path).sort(), expected.sort());
    const disk = readFileSync(join(ASSETS, 'kinds', kind, 'index.html'), 'utf8');
    const served = disk.replace(/(?:\.\.\/shared\/|\.\/)([\w.-]+\.(?:css|js))/g, (src, name) => {
      assert.deepEqual(files.find(f => f.path === name)?.bytes, readFileSync(join(ASSETS, 'kinds', kind, src)));
      return `/_kinds/${kind}/${name}`;
    });
    assert.equal(files[0].bytes.toString(), served);
    if (kind === 'graph') assert.deepEqual([...disk.matchAll(/<script defer src="([^"]+)"/g)].map(m => m[1]), ['./geometry.js', './page.js']);
  }
});
