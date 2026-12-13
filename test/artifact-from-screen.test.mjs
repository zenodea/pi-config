import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { screenCanvas } from '../extensions/artifact/from-screen.ts';
import { Store } from '../extensions/artifact/store.ts';
import { browser, skip, until } from './artifact-browser.mjs';
import { startPi, toolResults } from './harness.mjs';

// Real 24×12 images, one of each supported encoding.
const pictures = {
  png: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAMAQMAAABC/u82AAAAA1BMVEXyyGa2yANPAAAADElEQVQI12NgIA0AAAAwAAHHqoWOAAAAAElFTkSuQmCC',
  jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAAMABgBAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AKpgA//Z',
  webp: 'UklGRkIAAABXRUJQVlA4IDYAAAAQAwCdASoYAAwAPpE4l0eloyIhMAgAsBIJQBdl0AASKIAA/vCQo/+QY8lPQ1ol+pGGLmdmAAA=',
};

function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'screen-reference-')), project = join(base, 'project'), agent = join(base, 'agent');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(project); mkdirSync(agent);
  return { seed: input => screenCanvas(project, agent, input), base, project, agent };
}

test('from_screen: screenshot dimensions, safe temp import and exact published pixels', t => {
  const { seed, base } = setup(t);
  for (const [ext, data] of Object.entries(pictures)) {
    const file_path = join(base, `phone.${ext}`), bytes = Buffer.from(data, 'base64'); writeFileSync(file_path, bytes);
    const { reference, files } = seed({ file_path });
    assert.equal(reference.path, `phone.${ext}`); assert.equal(reference.targetSource, undefined);
    assert.deepEqual(reference.viewport, { width: 24, height: 12 });
    assert.deepEqual(files.find(f => f.path === reference.raster).bytes, bytes);
    assert.ok(files.find(f => f.path === reference.board).bytes.toString().includes(`data:image/${ext};base64,${data}`));
  }
});

test('from_screen: project source is a pointer, not a preview or an asset', t => {
  const { seed, base, project, agent } = setup(t);
  const code = '<script>window.privateImplementation = true</script>';
  for (const name of ['Settings.swift', 'view.html', 'Screen.tsx']) {
    writeFileSync(join(project, name), code);
    const { reference, files } = seed({ file_path: name, decision: 'Compare <layout>' });
    assert.equal(reference.kind, 'source'); assert.equal(reference.targetSource, name);
    assert.match(reference.sourceSha256, /^[\da-f]{64}$/);
    assert.equal(files.some(f => f.bytes.includes('privateImplementation')), false);
    const board = files.find(f => f.path === reference.board).bytes.toString();
    assert.match(board, /not a rendered screen/); assert.match(board, /&lt;layout&gt;/);
  }
  for (const [dir, dest] of [[base, 'outside.tsx'], [agent, 'state.tsx'], [join(project, '.ssh'), 'key.tsx']]) {
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, dest), code);
    symlinkSync(join(dir, dest), join(project, dest));
    assert.throws(() => seed({ file_path: dest }), /inside the project|ProtectedSourcePath/);
    assert.throws(() => seed({ file_path: 'view.html', target_source: dest }), /inside the project|ProtectedSourcePath/);
  }
  for (const file_path of ['../outside.tsx', join(project, 'view.html'), '.env', 'file.svg', 'https://example.com/screen.png', 'not-found.tsx']) assert.throws(() => seed({ file_path }));
  writeFileSync(join(project, 'fake.png'), code); assert.throws(() => seed({ file_path: 'fake.png' }), /screenshot/);
});

test('from_screen tool: publish a canvas, preserve its selected source and reference when adding an alternative', async t => {
  let args;
  const pi = await startPi(({ last }) => last.role === 'user' ? { tool: 'artifact', args } : { text: 'done' }, { files: {
    'screen.png': Buffer.from(pictures.png, 'base64'), 'src/App.tsx': 'export const PrivateUI = () => null;', 'alternative.html': '<h1>Alternative</h1>',
  } });
  t.after(async () => { await new Store(pi.agentDir).stopServer(); await pi.close(); });
  async function call(input) { args = input; return toolResults(await pi.run('go'), 'artifact')[0]; }
  const first = await call({ action: 'from_screen', file_path: 'screen.png', target_source: 'src/App.tsx', decision: 'Which grouping?', viewport: { width: 390, height: 844 } });
  assert.equal(first.isError, false, first.text); assert.equal(first.details.kind, 'canvas');
  const { url, reference } = first.details; assert.equal(reference.targetSource, 'src/App.tsx');
  const manifest = JSON.parse((await call({ action: 'read', url })).text);
  assert.deepEqual(manifest.reference, reference); assert.deepEqual(manifest.boards.map(b => [b.w,b.h]), [[390,844]]);
  assert.equal(manifest.notes[0].text, 'Which grouping?');
  await t.test('Chromium decodes the screenshot inside the canvas board', { skip }, async child => {
    const web = await browser(child); await web.open(url);
    await until(() => web.run('return board?.contentDocument?.images[0]?.naturalWidth === 24'), 'reference board image to decode');
  });
  manifest.boards.push({ ...manifest.boards[0], title: 'Alternative', file: 'boards/option.html', x: 490 });
  writeFileSync(join(pi.cwd, 'design.json'), JSON.stringify(manifest));
  const revised = await call({ action: 'publish', url, file_path: 'design.json', files: { 'boards/option.html': 'alternative.html' } });
  assert.equal(revised.isError, false, revised.text); assert.equal(revised.details.url, url); assert.equal(revised.details.version, 2);
  const next = await call({ action: 'read', url });
  assert.deepEqual(JSON.parse(next.text).reference, reference);
  assert.deepEqual(next.details.files.sort(), ['boards/option.html', 'boards/reference.html', 'content.json', 'preview.png']);
});
