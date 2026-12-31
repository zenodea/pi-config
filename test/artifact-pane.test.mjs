// Isolated acceptance probes. No real Pi session, Rex process, browser, server or filesystem store.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as storage from '../extensions/artifact/store.ts';

const source = readFileSync(new URL('../extensions/artifact/index.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}});
const id='a'.repeat(22), token='b'.repeat(32), port=34567;
const block='block:01a28397-9567-736b-a06f-c48032563a5d';
const local={REX_SERVER:'unix:///scratch/rex.sock',REX_BLOCK:block,RIP_VIEW_HISTORY:'1'};
const url=storage.serverUrl({port,token},id);
const meta={id,current:2,title:'Example',kind:'document',session:'mock',updatedAt:4,cwd:'/scratch'};
const noop=()=>{};
function fixture(env={}, rexExit=0) {
  const calls=[], notices=[], exports={}, handlers={}, listeners={};let command;
  // This is a fake implementation, not a subprocess. Never expose the test host's env.
  function spawn(file,args,options) {
    const call={file,args:[...args],options,input:''}; calls.push(call);
    const child=new EventEmitter();child.kill=noop;
    child.stdin=Object.assign(new EventEmitter(),{end(input){call.input+=String(input??'')},write(input){call.input+=String(input);return true}});
    queueMicrotask(()=>{const code=file==='rex'?rexExit:0;child.emit('exit',code);child.emit('close',code)});
    return child;
  }
  class Store {
    agentDir='/scratch';
    watchInbox(){return noop}
    readMeta(key){storage.validateId(key);assert.equal(key,id);return meta}
    readFile(key,n,name){assert.equal(key,id);assert.equal(name,'version.json');assert.ok(n<=2)}
    async ensureServer(){return {port,token}}
    list(){return [meta]}
  }
  const modules={
    'node:fs':{existsSync:()=>false},'node:path':{join:()=>'/scratch/mock'},'./open-chat.ts':{registerChat:()=>noop},
    '../lib/status-line.ts':{OPEN_ARTIFACT:'open-version',OPEN_GALLERY:'gallery'},
    'node:child_process':{spawn},'./store.ts':{...storage,Store},
    '@earendil-works/pi-ai':{StringEnum:noop},'@earendil-works/pi-coding-agent':{getAgentDir:()=>'/scratch'},
    typebox:{Type:new Proxy({},{get:()=>noop})},'../lib/shortcuts.ts':{shortcut:noop},
  };
  runInNewContext(outputText,{exports,process:{env,platform:'linux'},URL,setTimeout,clearTimeout,require:key=>modules[key]??{}});
  exports.default({registerCommand(name,spec){if(name==='artifacts') command=spec.handler},registerMessageRenderer:noop,registerTool:noop,on:(key,fn)=>{handlers[key]=fn},events:{on(key,fn){listeners[key]=fn;return noop}}});
  const ctx={cwd:'/scratch',mode:'rpc',hasUI:true,ui:{notify:(msg,type)=>notices.push({msg,type}),select:async(_,rows)=>rows[0]}};
  return {calls,notices,run:args=>command(args,ctx),click(version){
    handlers.session_start({}, {...ctx,mode:'tui',sessionManager:{getSessionId:()=>meta.session,getSessionFile:noop}});
    return listeners['open-version']({id,version});
  }};
}

test('a thread block opens the saved version in local Rex without a history viewer',async()=>{
  const f=fixture({...local,RIP_VIEW_HISTORY:undefined});await f.click(1);
  assert.deepEqual(f.calls.map(c=>c.file),['rex']);
  assert.deepEqual(JSON.parse(f.calls[0].input),{url:url.replace('/?','/v/1/?')});
  assert.deepEqual(f.notices,[]);
});
test('ordinary opens retain the browser fallback and version path',async()=>{
  const f=fixture(local);await f.run(`open ${id} 1`);
  assert.deepEqual(f.calls.map(c=>c.file),['xdg-open']);assert.deepEqual(f.calls[0].args,[url.replace('/?','/v/1/?')]);assert.equal(f.notices.length,0);
});
test('invalid or remote pane targets cannot launch Rex',async()=>{
  for(const env of [{},{...local,REX_BLOCK:'invalid'},{...local,REX_SERVER:'ssh://remote'},{...local,REX_SERVER:'tcp://remote'},{...local,RIP_VIEW_HISTORY:undefined}]){
    const f=fixture(env);await f.run(`pane open ${id}`);assert.deepEqual(f.calls.map(c=>c.file),['xdg-open']);
  }
});
test('out of bounds or disabled opens do not launch anything',async()=>{
  const f=fixture(local);await f.run(`pane open ${id} 3`);assert.equal(f.calls.length,0);assert.equal(f.notices[0]?.type,'error');
  const disabled=fixture({...local,PI_ARTIFACT_NO_OPEN:'1'});await disabled.run(`pane open ${id}`);assert.equal(disabled.calls.length,0);
});
test('explicit local pane follows Rip stdin protocol without putting the URL on Rex argv',async()=>{
  const f=fixture(local);await f.run(`pane open ${id} 1`);
  assert.deepEqual(f.calls.map(c=>c.file),['rex']);const c=f.calls[0];
  assert.deepEqual(c.args,['--autostart=false','block','new','-b',block,'--focus=true','dev.renux.web.browser','-']);
  assert.deepEqual(JSON.parse(c.input),{url:url.replace('/?','/v/1/?')});assert.equal(f.notices.length,0);
});
test('failed Rex falls back once without changing the destination',async()=>{
  const f=fixture(local,1);await f.run(`pane open ${id}`);
  assert.deepEqual(f.calls.map(c=>c.file),['rex','xdg-open']);assert.deepEqual(f.calls[1].args,[url]);
});
for (const args of ['pane','pane gallery']) test(`${args} summary excludes bearer URLs`,async()=>{
  const f=fixture(local);await f.run(args);assert.ok(f.notices.every(n=>n.type!=='error'));
  assert.equal(JSON.stringify(f.notices).includes(token),false,'pane UI received the server token');
  assert.equal(JSON.stringify(f.notices).includes('127.0.0.1'),false,'pane UI received a loopback URL');
});
