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

test('pinned → pinned → current: atomic replacement, fresh owner and version, no re-navigation',async()=>{
  const v1 = {...live,historical:true,version:1}, v2 = {...v1,version:2}, latest = {...live,title:'Revised',owner:'Bob'};
  const shell = boot(v1), activate = shell.window.piWorkspaceRuntime.activate;
  const original = shell.window.pi, initialPage = child(shell,v1);
  assert.equal(initialPage.window.piWorkspaceRuntime,undefined);
  assert.equal(shell.streams.length,0);
  assert.equal(initialPage.streams.length,0);
  assert.match(await original.readFile('content.json'),/\/v\/1\/_file/);
  await assert.rejects(initialPage.window.pi.saveFile('x','wrong',{restore:true}), /read-only/);
  const pinned = child(shell,v2,{staged:true});
  const second = activate(v2,pinned.frame);
  assert.equal(second,shell.window.pi);
  assert.equal(second.page.readOnly,true);
  assert.equal(second.artifact.version,2);
  assert.match(await second.readFile('content.json',{version:4}), /\/v\/2\/_file/);
  await assert.rejects(original.versions.restore(1), /no longer active/);
  await assert.rejects(pinned.window.pi.saveFiles({'content.json':'bad'}), /read-only/);

  const stage = child(shell,latest,{staged:true});
  stage.window.pi.chat.onMessage(()=>{});
  assert.equal(stage.streams.length,0,'stage loads content without starting event streams');
  await assert.rejects(stage.window.pi.saveFiles({'x':'premature'}), /no longer active/);
  await assert.rejects(stage.window.pi.chat.send('premature'), /no longer active/);
  assert.equal((await stage.window.pi.readFile('content.json',{version:4})), 'read /a/artifact/v/4/_file/content.json');
  assert.throws(()=>activate({...latest,owner:'Alice'},stage.frame),/staged artifact version changed/);
  assert.throws(()=>activate({...latest,version:3},stage.frame),/staged artifact version changed/);
  assert.throws(()=>activate({...latest,historical:true},stage.frame),/staged artifact version changed/);
  assert.throws(()=>activate({...latest,id:'other'},stage.frame),/Invalid artifact view/);
  assert.throws(()=>activate(latest,{...stage.frame,contentDocument:{}}),/staged artifact version changed/,'an uninstrumented error page is not a ready canvas');
  assert.equal(shell.window.pi,second,'preflight failure does not tear down the old view');
  const current = activate(latest,stage.frame);
  assert.equal(current.artifact.owner,'Bob'); assert.equal(current.artifact.title,'Revised');
  assert.equal(current.page.readOnly,false); assert.equal(current.artifact.version,4);
  assert.deepEqual(stage.streams.map(s=>s.url),['/a/artifact/_chat','/a/artifact/_events?v=4']);
  await assert.rejects(second.versions.restore(2), /no longer active/);
  await assert.rejects(pinned.window.pi.saveFile('x','wrong'),/no longer active/);
  await current.comments.sendBatch('id',[]);
  assert.equal(JSON.parse(shell.requests.at(-1).body).expectedOwner,'Bob');
  assert.equal(shell.requests.at(-1).headers['X-Pi-Version'],'4');
  await stage.window.pi.saveFile('content.json','edited');
  assert.equal(shell.requests.at(-1).url,'/a/artifact/_file/content.json','save delegated to the new shell');
  assert.equal(stage.requests.length,1,'stage made its read, but not its own write');
  assert.equal(current.artifact.version,5); assert.equal(stage.window.pi.artifact.version,5);
  assert.deepEqual(shell.saved,[['pi:saved',5]]); assert.deepEqual(stage.saved,[['pi:saved',5]]);
  assert.deepEqual(shell.replacements,['http://127.0.0.1/a/artifact/?other=2']);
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

test('a newer live reload in the same frame uses its own version; staged and replaced documents lose authority', async()=>{
  const shell=boot(live), first=child(shell,live), newer={...live,version:7};
  const reloaded=child(shell,newer,{reuse:first.frame});
  await reloaded.window.pi.saveFiles({a:'yes'});
  assert.equal(shell.requests.at(-1).headers['X-Pi-Version'],'7');
  assert.equal(reloaded.requests.length,0); assert.equal(reloaded.streams.length,1);
  await assert.rejects(first.window.pi.saveFiles({b:'old'}),/no longer active/);
  const changed=child(shell,{...newer,owner:'Bob'},{reuse:first.frame});
  await assert.rejects(changed.window.pi.data.set('x','wrong owner'),/no longer active/);
  assert.equal(changed.streams.length,0);
  let resolve;
  const discarded=child(shell,newer,{staged:true,fetch:()=>new Promise(done=>{resolve=done;})});
  const read=discarded.window.pi.readFile('content.json');
  discarded.frame.isConnected=false;
  resolve({ok:true,status:200,text:()=>'stale result'});
  await assert.rejects(read,/no longer active/);
  await assert.rejects(discarded.window.pi.readFile('again'),/no longer active/);
  assert.equal(discarded.requests.length,1);
});

test('standalone pages use their own runtime; a detached shell child never falls back to standalone writes',async()=>{
  const page=boot({...live,mode:'page'});
  assert.equal(page.window.piWorkspaceRuntime,undefined);
  await page.window.pi.saveFile('test','ok'); assert.equal(page.requests[0].method,'PUT');
  const shell=boot(live), active=child(shell,live);
  active.frame.isConnected=false;
  await assert.rejects(active.window.pi.saveFile('test','detached'),/no longer active/);
  assert.equal(shell.requests.length,0); assert.equal(active.requests.length,0);
});
