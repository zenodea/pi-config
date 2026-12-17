import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import { openChat, trustedChatRequest } from '../extensions/artifact/open-chat.ts';

const target = 'block:aaaaaaaa-0000-0000-0000-000000000001';
function fixture(t) {
  const agent = mkdtempSync(join(tmpdir(), 'pi-open-chat-'));
  const env = {...process.env}, log = join(agent, 'called');
  t.after(() => { process.env = env; rmSync(agent, {recursive:true, force:true}); });
  // No real Rex executable (or terminal) is reachable, even if a rejection regresses.
  process.env = {PATH:agent, HOME:agent, LOG:log, REX_BLOCK:target, REX_SERVER:'unix:///tmp/test.sock'};
  writeFileSync(join(agent, 'rex'), '#!/bin/sh\nprintf "%s\\0" "$@" >> "$LOG"\nexit "${EXIT:-0}"\n', {mode:0o700});
  const args = () => existsSync(log) ? readFileSync(log, 'utf8').split('\0').slice(0,-1) : [];
  const cwd = join(agent, 'project $(echo wrong); --help');
  mkdirSync(cwd);
  const meta = {session:'pi.session-1', sessionFile:join(agent, 'sessions', 'my chat; $USER.jsonl'), cwd:'/ignore/this', title:'--session OTHER'};
  const header = {type:'session', id:meta.session, cwd};
  return {agent, args, meta, header};
}

test('only user-activated same-origin POST navigations, never a script fetch', () => {
  const host = '127.0.0.1:8888';
  const headers = {origin:`http://${host}`, 'sec-fetch-site':'same-origin', 'sec-fetch-mode':'navigate', 'sec-fetch-user':'?1', 'sec-fetch-dest':'iframe'};
  const trusted = overrides => trustedChatRequest({method:'POST',headers:{...headers,...overrides}},host);
  assert.equal(trusted({}), true);
  assert.equal(trusted({'sec-fetch-dest':'document'}), true);
  assert.equal(trustedChatRequest({method:'GET',headers},host), false);
  for (const field of Object.keys(headers)) assert.equal(trusted({[field]:undefined}), false, field);
  for (const change of [{origin:'null'}, {origin:'http://127.0.0.1:8889'}, {'sec-fetch-site':'cross-site'}, {'sec-fetch-mode':'cors'}, {'sec-fetch-user':'?0'}, {'sec-fetch-dest':'empty'}]) {
    assert.equal(trusted(change), false);
  }
});

test('imports, missing, mismatched, redirected and non-local sessions cannot start anything', async t => {
  const {agent, args, meta, header} = fixture(t);
  mkdirSync(join(agent, 'sessions'));
  const outside = join(agent, 'imported.jsonl');
  writeFileSync(outside, JSON.stringify(header));
  for (const sessionFile of [null, '', outside, 'relative.jsonl', meta.sessionFile]) {
    assert.equal(await openChat(agent, {...meta,sessionFile}), 'unavailable');
  }
  symlinkSync(outside, meta.sessionFile);
  assert.equal(await openChat(agent, meta), 'unavailable');
  rmSync(meta.sessionFile);
  for (const contents of ['bad json', JSON.stringify({...header, type:'message'}), JSON.stringify({...header,id:'pi.session-11'}), JSON.stringify({...header,cwd:'relative'})]) {
    writeFileSync(meta.sessionFile, contents);
    assert.equal(await openChat(agent, meta), 'unavailable');
  }
  writeFileSync(meta.sessionFile, JSON.stringify(header));
  assert.equal(await openChat(agent, {...meta, session:null, sessionFile:null}), 'unavailable');
  assert.equal(await openChat(agent, {...meta, session:null}), 'unavailable');
  process.env.REX_SERVER = 'ssh://another-machine';
  assert.equal(await openChat(agent, meta), 'unavailable');
  delete process.env.REX_SERVER;
  delete process.env.REX_BLOCK;
  assert.equal(await openChat(agent, meta), 'unavailable');
  assert.deepEqual(args(), []);
});
