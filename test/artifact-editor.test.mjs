import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import source from '../extensions/artifact/assets/kinds/shared/html-source.js';
import history from '../extensions/artifact/assets/kinds/shared/history.js';

const board = name => readFileSync(new URL(`../test/fixtures/artifacts/canvas-editor/boards/${name}.html`, import.meta.url), 'utf8');
const launch = board('launch'), details = board('details');
const ref = (html, id) => source.reference(source.index(html), {id});
const alpha = '<section class=card id=alpha><h2>Discover</h2><p>Explore ideas.</p></section>';
const beta = '<section class=card id=beta><h2>Build</h2><p>Make a draft.</p></section>';
const gamma = '<section class=card id=gamma><h2>Test</h2><p>Collect feedback.</p></section>';
const op = (html, id, type, data = {}) => ({type, targets: [ref(html, id)], ...data});

test('an inline style mutates only its value, retaining exact attribute formatting', () => {
  const actual = source.patch(launch, op(launch, 'title', 'style', {props: {color: '#121212'}}));
  assert.equal(actual, launch.replace('color: #314260;  margin:', 'color: #121212;  margin:'));
  assert.equal(source.styleText(`color: red !important; --test: 'a; b'; padding :  8px`, {color: 'green', 'padding': '9px'}), `color: green !important; --test: 'a; b'; padding :  9px`);
  assert.equal(source.patch(launch, op(launch, 'dot', 'style', {props: {opacity: '.5'}})), launch.replace('fill="#287cff" />', 'fill="#287cff"  style="opacity: .5;"/>'));
});

test('text escaping preserves all unrelated bytes including line endings and entities', () => {
  const original = launch.replaceAll('\n', '\r\n');
  assert.equal(source.patch(original, op(original, 'title', 'text', {text: 'R&D <Launch>'})), original.replace('Launch &amp; learn', 'R&amp;D &lt;Launch&gt;'));
});

test('reorder moves the original tag ranges without reformatting whitespace or siblings', () => {
  const actual = source.patch(launch, op(launch, 'beta', 'reorder', {at: ref(launch, 'alpha'), where: 'before'}));
  assert.equal(actual, launch.replace(beta, '').replace(alpha, beta + alpha));
});

test('wrap adds just two tags around adjacent siblings', () => {
  const actual = source.patch(launch, {type: 'wrap', layout: 'grid', targets: [ref(launch, 'beta'), ref(launch, 'gamma')]});
  assert.equal(actual, launch.replace(beta, `<div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px;">${beta}`).replace(gamma, `${gamma}</div>`));
  assert.throws(() => source.patch(launch, {type: 'wrap', targets: [ref(launch, 'alpha'), ref(launch, 'gamma')]}), /adjacent/);
});

test('delete and text work with browser-implied tags and do not modify nearby source', () => {
  const tree = source.index(details);
  const row = source.reference(tree, {path: [['table', 0], ['tbody', 0], ['tr', 0], ['td', 1]]});
  const li = source.reference(tree, {path: [['ul', 0], ['li', 1]]});
  assert.equal(source.patch(details, {type: 'text', targets: [row], text: 'Example C'}), details.replace('Example B', 'Example C'));
  assert.equal(source.patch(details, {type: 'delete', targets: [li]}), details.replace('<li>Prototype', ''));
  assert.equal(source.patch(launch, op(launch, 'beta', 'delete')), launch.replace(beta, ''));
  assert.equal(source.index(launch).nodes.some(n => n.attrs.some(a => a.value === 'phantom')), false);
});

test('history is isolated by file and survives a save and unrelated agent changes', () => {
  const a = history.create(launch, 1), b = history.create(details, 1);
  a.apply(op(a.text, 'title', 'text', {text: 'User title'}));
  assert.equal(b.canUndo, false);
  const agent = launch.replace('Q4 proof of concept', 'Agent’s new description').replace('margin: 0 0 16px;', 'margin: 0 0 22px;');
  a.rebase(agent, 2);
  const version3 = agent.replace('Launch &amp; learn', 'User title');
  assert.equal(a.text, version3);
  a.saved(a.snapshot(), 3);
  assert.equal(a.dirty, false);
  assert.equal(a.canUndo, true);
  const version4 = version3.replace('Collect feedback.', 'Collect useful feedback.');
  a.rebase(version4, 4);
  a.undo();
  assert.equal(a.text, version4.replace('User title', 'Launch &amp; learn'));
  a.redo();
  assert.equal(a.text, version4);
  assert.equal(a.dirty, false);
});

test('an unresolvable overlapping edit retains the dirty draft and does not overwrite the agent', () => {
  const a = history.create(launch, 1);
  a.apply(op(launch, 'title', 'text', {text: 'Mine'}));
  assert.throws(() => a.rebase(launch.replace(/<header>.*?<\/header>/, ''), 2), /newer change/);
  assert.equal(a.text, launch.replace('Launch &amp; learn', 'Mine'));
  assert.equal(a.dirty, true);
  assert.equal(a.version, 1);
});
