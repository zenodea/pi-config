import assert from 'node:assert/strict';
import {test} from 'node:test';
import shell from '../extensions/artifact/assets/kinds/shared/shell.js';

const versions = (...authors) => authors.map((author, i) => ({n: i + 1, author, at: i, label: `Version ${i + 1}`}));
const rows = entries => shell.foldVersions(entries).map(({n, includesEdits, unpublished}) => [n, Boolean(includesEdits), Boolean(unpublished)]);

test('agent publishes appear newest first; legacy publishes are agent versions', () => {
  assert.deepEqual(rows([]), []);
  assert.deepEqual(rows(versions(undefined, 'agent')), [[2, false, false], [1, false, false]]);
});

test('user saves are folded into the next publish, not earlier publishes', () => {
  const input = versions('agent', 'user', 'user', 'agent', 'agent', 'user', 'agent');
  const saved = structuredClone(input);
  assert.deepEqual(rows(input), [[7, true, false], [5, false, false], [4, true, false], [1, false, false]]);
  assert.deepEqual(shell.foldVersions(input)[0], {...input.at(-1), includesEdits: true});
  assert.deepEqual(input, saved);
});

test('trailing user saves produce one unpublished entry, including after restore', () => {
  const input = versions('agent', 'user', 'agent', 'user', 'user');
  input.at(-1).label = 'Restored version 1';
  assert.deepEqual(rows(input), [[5, false, true], [3, true, false], [1, false, false]]);
  assert.deepEqual(rows(versions('user', 'user')), [[2, false, true]]);
  assert.deepEqual(rows(versions('user', 'agent')), [[2, true, false]]);
});
