import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import doc from '../extensions/artifact/assets/kinds/document/page.js';
import slides from '../extensions/artifact/assets/kinds/slides/page.js';
import whiteboard from '../extensions/artifact/assets/kinds/whiteboard/page.js';
import dashboard from '../extensions/artifact/assets/kinds/dashboard/page.js';
import edit from '../extensions/artifact/assets/kinds/shared/kind-edit.js';

const content = (kind, ext = 'json') => readFileSync(new URL(`../test/fixtures/artifacts/${kind}/content.${ext}`, import.meta.url), 'utf8');
// The source editor splices changes directly into the author's Markdown; no DOM round-trip.
const md = content('document', 'md') + '\n<!-- pi-page-overrides:W10= -->';
assert.doesNotMatch(doc.markdown(md).html, /pi-page-overrides/);
const advanced = 'Title\r\n=====\r\n\n- [x] ~~done~~  \r\n\r[reference]: label.md "title"\n\n~~~~mermaid\r\nflowchart LR\r\nA --> B\r\n~~~~';
for (const [before, after] of [['Title', 'Edited title'], ['\n~~~~', '\n\n~~~~'], ['label.md', 'label 2.md'], ['A --> B', 'A --> C'], ['~~~~mermaid', '~~~~mermaid']]) {
  const edited = advanced.replace(/\r\n?/g, '\n').replace(before, after);
  assert.equal(doc.sourceEdit(advanced, edited).replace(/\r\n?/g, '\n'), edited);
  if (before !== '\n~~~~') assert.equal(doc.sourceEdit(advanced, edited), advanced.replace(before, after));
}
for (const type of ['bar', 'line', 'pie']) {
  const source = `\`\`\`chart\n${JSON.stringify({type, series: [{label: '<b>unsafe</b>', value: 3}, {label: 'B', value: 1}]})}\n\`\`\`\n`;
  const out = doc.markdown(source).html;
  assert.match(out, new RegExp(`${type} chart`)); assert.match(out, /<table>/);
  assert.doesNotMatch(out, /<b>unsafe/);
  assert.equal(doc.sourceEdit(source, source), source);
}
assert.throws(() => doc.tabs('{"tabs":[{"title":"Duplicate","file":"main.md"},{"title":"Duplicate","file":"main.md"}]}'), /tabs\[1\]\.file/);
assert.deepEqual(doc.tabs('{"tabs":[{"title":"Main","file":"content.md"},{"title":"Supplement","file":"tabs/extra.md"}]}').map(t => t.file), ['content.md', 'tabs/extra.md']);

let deck = slides.validate(content('slides'));
const length = deck.slides.length;
deck = slides.change(deck, {type: 'add', index: 1});
assert.equal(deck.slides.length, length + 1);
deck = slides.change(deck, {type: 'layout', index: 2, layout: 'free'});
deck = slides.change(deck, {type: 'edit', index: 2, fields: {html: '<h1>Edited</h1>', notes: 'Talk track'}});
deck = slides.change(deck, {type: 'duplicate', index: 2});
assert.notEqual(deck.slides[2], deck.slides[3]);
deck = slides.change(deck, {type: 'move', index: 3, to: 0});
deck = slides.change(deck, {type: 'delete', index: 3});
assert.deepEqual(slides.validate(edit.json(deck)).slides[0], {layout: 'free', title: 'New slide', html: '<h1>Edited</h1>', notes: 'Talk track'});
assert.equal(deck.slides.length, length + 1);
assert.throws(() => slides.validate(edit.json({...deck, theme: {accent: 'nope'}})), /theme.accent/);

const shape = {id: 'a', type: 'rectangle', x: 0, y: 0, w: 40, h: 40};
let board = whiteboard.validate(edit.json({title: 'Board', items: [shape, {...shape, id: 'b', type: 'oval', x: 120}, {id: 'link', type: 'arrow', from: 'a', to: 'b'}]}));
assert.deepEqual(whiteboard.connector(...board.items.slice(0, 2)), [[40, 20], [120, 20]]);
board = whiteboard.change(board, {type: 'edit', id: 'b', fields: {x: 240, text: 'Moved'}});
assert.deepEqual(whiteboard.connector(...board.items.slice(0, 2)), [[40, 20], [240, 20]]);
board = whiteboard.change(board, {type: 'add', item: {id: 'ink', type: 'pen', points: [[230, 10], [240, 20]]}});
assert.deepEqual(whiteboard.validate(edit.json(board)), board);
assert.deepEqual(whiteboard.change(board, {type: 'delete', id: 'a'}).items.map(n => n.id), ['b', 'ink']);
assert.throws(() => whiteboard.validate(edit.json({...board, items: board.items.slice(1)})), /items\[1\]\.from/);

const metrics = dashboard.validate(content('dashboard'));
const before = dashboard.arrange(metrics.tiles);
const after = dashboard.arrange(before, 1, {x: 0, w: 7});
assert.equal(after[1].layout.w, 7);
assert.ok(after[0].layout.y >= after[1].layout.y + after[1].layout.h);
assert.deepEqual(dashboard.validate(edit.json({...metrics, tiles: after})).tiles, after);
assert.deepEqual(dashboard.liveValue({type: 'line'}, '{"series":[{"label":"A","value":9}]}').series, [{label: 'A', value: 9}]);

// A burst spanning two files must use one atomic user version.
globalThis.window = new EventTarget();
const writes = [];
const queue = edit.queue({saveFiles: async files => writes.push(files), saveFile: async (path, text) => writes.push({[path]: text})}, undefined, 5);
queue.write('content.md', '# draft'); queue.write('content.md', '# final'); queue.write('content.json', '{}');
await new Promise(resolve => setTimeout(resolve, 25));
assert.deepEqual(writes, [{'content.md': '# final', 'content.json': '{}'}]);
assert.equal(queue.dirty, false);
queue.stop();
console.log('Markdown source fidelity, deck and whiteboard edits, dashboard layout, and coalesced saves passed.');
