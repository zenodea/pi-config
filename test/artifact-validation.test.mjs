import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import { ASSETS } from '../extensions/artifact/kinds.ts';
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
const deck = image => ({title: 'Deck', slides: [{layout: 'image', title: '', image}]});
const slides = deck('./figures/green%20trail.png');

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
