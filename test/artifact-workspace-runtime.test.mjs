import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL('../extensions/artifact/assets/runtime.js', import.meta.url), 'utf8');
const live = {id:'artifact', kind:'canvas', title:'Options', path:'index.html', owner:'Alice', mode:'shell', historical:false, version:4};
function boot(view, parent, {staged = false, reuse = {}, fetch} = {}) {
  const streams = [], requests = [], saved = [], replacements = [];
  const shellWindow = parent?.window;
  const document = {currentScript:{previousElementSibling:{name:'pi-artifact', dataset:Object.fromEntries(Object.entries(view).map(([k,v]) => [k,String(v ?? '')]))}},
    querySelector: () => ({shadowRoot:{querySelector: () => document.activeFrame}})};
  const window = {dispatchEvent: e => saved.push([e.type,e.detail])};
  window.parent = shellWindow ?? window;
  const frame = parent && Object.assign(reuse,{isConnected:true, localName:'iframe', ownerDocument:parent.document, contentWindow:window, contentDocument:document});
  if (frame && !staged) parent.document.activeFrame = frame;
  window.frameElement = frame;
  const location = {href:'http://127.0.0.1/a/artifact/?t=once&other=2', reload() { throw Error('Retired stream reloaded the view'); }};
  const history = {replaceState:(_s,_t,a) => replacements.push(String(a))};
  class EventSource {
    constructor(url) { this.url = url; this.handlers = {}; streams.push(this); }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    close() { this.closed = true; }
    emit(type, data) { this.handlers[type]?.({data}); }
  }
  runInNewContext(script,{window,document,location,history,URL,AbortController,CustomEvent,EventSource,fetch:(url, init) => {
    requests.push({url,...init}); if (fetch) return fetch(url,init);
    return Promise.resolve({ok:true,status:200,json:()=>({version:1 + Number(init.headers?.['X-Pi-Version'] ?? 0)}),text:()=>`read ${url}`});
  }});
  return {window,document,streams,requests,saved,replacements,frame};
}
const child = (shell, view, opts) => boot({...view, mode:'page'},shell,opts);

test('only the historical shell offers restore and checks the latest version it showed',async()=>{
  const view = {...live,historical:true}, shell = boot(view), page = child(shell,view);
  assert.equal(page.window.pi.versions.restore,undefined);
  await shell.window.pi.versions.restore(4,7);
  assert.equal(shell.requests[0].url,'/a/artifact/_restore/4');
  assert.equal(shell.requests[0].headers['X-Pi-Version'],'7');
});

test('retired live requests, queued saves, subscriptions and late events cannot reach the new view',async()=>{
  let resolve;
  const shell = boot(live,undefined,{fetch:()=>new Promise(done=>{resolve=done;})}), old=shell.window.pi;
  const outgoing=child(shell,live), staged=child(shell,{...live,historical:true},{staged:true});
  let calls=0;
  for(const runtime of [old,outgoing.window.pi]) {
    runtime.chat.onMessage(()=>calls++); runtime.comments.onChange(()=>calls++);
    runtime.data.onChange(()=>calls++); runtime.onVersion(()=>calls++);
  }
  // The same artifact/version number is not authority to save from a read-only frame.
  await assert.rejects(staged.window.pi.saveFile('x','bad'),/no longer active|read-only/);
  const results = Promise.allSettled([outgoing.window.pi.saveFile('x','in flight'),outgoing.window.pi.saveFiles({y:'queued'})]);
  await new Promise(done=>setImmediate(done));
  assert.equal(shell.requests.length,1); assert.equal(outgoing.requests.length,0);
  const current=shell.window.piWorkspaceRuntime.activate({...live,historical:true},staged.frame);
  assert.equal(current.buildVersion,undefined);
  assert.equal(shell.requests[0].signal.aborted,true);
  for(const stream of [...shell.streams,...outgoing.streams]) {
    assert.equal(stream.closed,true); stream.emit('version','8'); stream.emit('comments',''); stream.emit('data','"key"'); stream.onmessage?.({data:'{"seq":2}'});
  }
  assert.equal(calls,0);
  resolve({ok:true,status:200,json:()=>({version:6})});
  assert.ok((await results).every(row=>row.status==='rejected'));
  assert.deepEqual(shell.saved,[]); assert.deepEqual(outgoing.saved,[]);
  assert.equal(current.artifact.version,4);
  await assert.rejects(outgoing.window.pi.buildVersion({},4),/no longer active/);
  await assert.rejects(old.manage.duplicate(),/no longer active/);
  await assert.rejects(staged.window.pi.uploadAsset({type:'image/png',size:12}),/read-only/);
  assert.equal(shell.requests.length,1);
});
