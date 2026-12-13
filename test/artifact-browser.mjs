import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';

const installed = cmd => spawnSync(cmd, ['--version']).status === 0;
export const skip = !installed('chromedriver') || !installed('chromium') ? 'requires local Chromium and ChromeDriver' : false;
export async function until(check, label) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  assert.fail(`Timed out: ${label}`);
}
export async function browser(t) {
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
    cdp: (cmd, params) => post(session + '/goog/cdp/execute', {cmd, params}),
    run: (script, ...args) => post(session + '/execute/sync', {script: `
      const ui = document.querySelector('pi-workspace')?.shadowRoot, $ = id => ui?.getElementById(id);
      const inner = ui?.querySelector('iframe')?.contentDocument, board = inner?.querySelector('iframe[data-pi-board]');
      ${script}`, args}),
  };
}
