import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import source from '../extensions/artifact/assets/kinds/shared/html-source.js';
import history from '../extensions/artifact/assets/kinds/shared/history.js';

const board = name => readFileSync(new URL(`../test/fixtures/artifacts/canvas-editor/boards/${name}.html`, import.meta.url), 'utf8');
const launch = board('launch'), details = board('details');
const ref = (html, id) => source.reference(source.index(html), {id});
const op = (html, id, type, data = {}) => ({type, targets: [ref(html, id)], ...data});

test('text escaping preserves all unrelated bytes including line endings and entities', () => {
  const original = launch.replaceAll('\n', '\r\n');
  assert.equal(source.patch(original, op(original, 'title', 'text', {text: 'R&D <Launch>'})), original.replace('Launch &amp; learn', 'R&amp;D &lt;Launch&gt;'));
});

test('an unresolvable overlapping edit retains the dirty draft and does not overwrite the agent', () => {
  const a = history.create(launch, 1);
  a.apply(op(launch, 'title', 'text', {text: 'Mine'}));
  assert.throws(() => a.rebase(launch.replace(/<header>.*?<\/header>/, ''), 2), /newer change/);
  assert.equal(a.text, launch.replace('Launch &amp; learn', 'Mine'));
  assert.equal(a.dirty, true);
  assert.equal(a.version, 1);
});
