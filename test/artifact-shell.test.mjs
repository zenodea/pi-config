// A real workspace and store; the browser test is optional where Chromium isn't installed.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

const installed = cmd => spawnSync(cmd, ['--version']).status === 0;
async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  assert.fail(`Timed out: ${label}`);
}
async function browser(t) {
  const driver = spawn('chromedriver', ['--port=0'], {stdio: ['ignore', 'pipe', 'inherit']});
  let base, session;
  t.after(async () => {
    try { if (session) await fetch(base + session, {method: 'DELETE'}); }
    finally { driver.kill(); }
  });
  for await (const line of createInterface({input: driver.stdout})) {
    const match = /started successfully on port (\d+)/.exec(line);
    if (match) { base = `http://127.0.0.1:${match[1]}/session`; break; }
  }
  assert.ok(base, 'ChromeDriver started');
  async function post(path, data) {
    const res = await fetch(base + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});
    const {value} = await res.json(); assert.ok(res.ok, value?.message); return value;
  }
  const {sessionId} = await post('', {capabilities: {alwaysMatch: {browserName: 'chrome', 'goog:chromeOptions': {args: ['--headless', '--disable-dev-shm-usage']}}}});
  session = '/' + sessionId;
  return {
    open: url => post(session + '/url', {url}),
    run: (script, ...args) => post(session + '/execute/sync', {script: `
      const ui = document.querySelector('pi-workspace')?.shadowRoot, $ = id => ui?.getElementById(id);
      const inner = ui?.querySelector('iframe')?.contentDocument, board = inner?.querySelector('iframe[data-pi-board]');
      ${script}`, args}),
  };
}
const html = readFileSync(new URL('./fixtures/artifacts/canvas-editor/boards/launch.html', import.meta.url), 'utf8');
const file = (path, text) => ({path, bytes: Buffer.from(text)});
const skip = !installed('chromedriver') || !installed('chromium') ? 'requires local Chromium and ChromeDriver' : false;

test('workspace flushes source edits before management and rebinds loaded boards', {skip, timeout: 45000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-shell-test-')), store = new Store(dir);
  t.after(async () => { await store.stopServer(); rmSync(dir, {recursive: true, force: true}); });
  const info = await store.ensureServer();
  const {open, run} = await browser(t);
  const type = async (nested, text) => {
    await until(() => run(`
      const node = (arguments[0] ? board?.contentDocument : inner)?.getElementById('title');
      if (!node) return false;
      node.click(); node.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
      if (!node.isContentEditable) return false;
      node.textContent = arguments[1]; node.dispatchEvent(new InputEvent('input', {bubbles: true})); return true;
    `, nested, text), 'element ready for typing');
  };
  await t.test('direct HTML: duplicate, rename and restore flush pending source edits', async () => {
    const id = store.create({title: 'Draft', cwd: dir});
    store.addVersion(id, [file('index.html', html)]);
    for (const [action, text] of [['duplicate', 'Copied title'], ['rename', 'Renamed title']]) {
      await open(serverUrl(info, id));
      await run("$('edit').click()"); await type(false, text);
      await run("window.prompt = () => 'Renamed'; $(arguments[0]).click()", action);
      if (action === 'duplicate') {
        await until(() => store.list().length === 2, 'artifact duplicated');
        const copy = store.list().find(item => item.id !== id);
        assert.equal(String(store.readFile(copy.id, undefined, 'index.html')), html.replace('Launch &amp; learn', text));
      } else await until(() => store.readMeta(id).title === 'Renamed', 'artifact renamed');
      assert.equal(String(store.readFile(id, undefined, 'index.html')), html.replace('Launch &amp; learn', text));
    }
    await open(serverUrl(info, id));
    await run("$('edit').click()"); await type(false, 'Before restore');
    await until(() => run("return !!$('versions').querySelector('[data-version=\"1\"]')"), 'history loaded');
    await run("window.confirm = () => true; $('versions').querySelector('[data-version=\"1\"]').click(); $('restore').click()");
    await until(() => store.listVersions(id).at(-1).label === 'Restored version 1', 'version restored');
    assert.equal(String(store.readFile(id, store.readMeta(id).current - 1, 'index.html')), html.replace('Launch &amp; learn', 'Before restore'));
    assert.equal(String(store.readFile(id, undefined, 'index.html')), html);
  });
  await t.test('canvas: board removal, reload, comment pins and rebase while typing', async () => {
    const id = store.create({title: 'Boards', kind: 'canvas', cwd: dir});
    const path = 'boards/launch.html';
    const model = {title: 'Boards', pages: [{id: 'one', name: 'One'}, {id: 'two', name: 'Two'}], boards: [{file: path, title: 'Launch', page: 'one', interactive: true, x: 0, y: 0, w: 600, h: 500}], notes: []};
    store.addVersion(id, [file('content.json', JSON.stringify(model)), file(path, html)]);
    await open(serverUrl(info, id));
    await until(() => run('return !!board?.contentDocument?.getElementById("title")'), 'nested board loaded');
    // Switching pages removes the old board; the next frame must bind on load.
    const switchTo = n => run("[...inner.querySelectorAll('button')].find(b => b.textContent === arguments[0]).click()", n);
    await switchTo('2 · Two'); assert.equal(await run('return !!board'), false);
    await switchTo('1 · One');
    await until(() => run('return !!board?.contentDocument?.getElementById("title")'), 'board recreated');
    await run("window.oldDoc = board.contentDocument; board.src = board.src");
    await until(() => run("return oldDoc !== board.contentDocument && !!board.contentDocument?.getElementById('title')"), 'board reloaded');
    await run("$('add-pin').click(); board.contentDocument.getElementById('title').click(); $('comment-input').value = 'Check heading'; $('comment-form').requestSubmit()");
    await run("$('fit').click()");
    await until(() => run("return !!$('marks').querySelector('.pin:not([hidden])')"), 'pin anchored inside the board');
    assert.equal(store.readComments(id).comments[0].anchor.board, path);
    await run("$('close-comments').click(); $('play').click()");
    assert.equal(await run("const title = board.contentDocument.getElementById('title'); title.click(); title.dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); return inner.defaultView.piCanvas.state.playing && !title.isContentEditable"), true);
    await run("$('play').click()");
    await type(true, 'Nested edit');
    const agent = html.replace('Q4 proof of concept', 'Agent caption');
    store.addVersion(id, [file('content.json', JSON.stringify(model)), file(path, agent)]);
    await until(() => run("return board?.contentDocument?.getElementById('caption')?.textContent === 'Agent caption'"), 'rebase on newer board source');
    await run("$('duplicate').click()");
    await until(() => store.list().filter(item => item.kind === 'canvas').length === 2, 'canvas duplicated');
    const copy = store.list().find(item => item.kind === 'canvas' && item.id !== id);
    assert.equal(String(store.readFile(copy.id, undefined, path)), agent.replace('Launch &amp; learn', 'Nested edit'));

    const direct = new URL(serverUrl(info, id)); direct.pathname += path;
    await open(direct.href);
    await run("$('edit').click()"); await type(false, 'Direct board edit');
    await run("ui.querySelector('.brand').click()");
    await until(() => String(store.readFile(id, undefined, path)) === agent.replace('Launch &amp; learn', 'Direct board edit'), 'saved before returning to gallery');
    direct.pathname = `/a/${id}/v/1/${path}`; await open(direct.href);
    assert.equal(await run("return $('edit').hidden && !ui.querySelector('.pi-editor-overlay')"), true);
  });
});
