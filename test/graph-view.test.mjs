import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

const installed = cmd => spawnSync(cmd,['--version']).status === 0;
async function until(fn, what) {
  for (let i=0; i<120; i++) { if (await fn()) return; await sleep(50); }
  assert.fail('Timed out: '+what);
}

test('graph gestures, review and touch share one saved board', {timeout:45000,skip:(!installed('chromedriver') || !installed('chromium')) && 'requires local Chromium and ChromeDriver'}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'pi-graph-view-')), store = new Store(dir);
  t.after(async () => { await store.stopServer(); rmSync(dir,{recursive:true,force:true}); });
  const id = store.create({title:'Trip',kind:'graph',cwd:dir,session:'owner'});
  const publish = model => store.addVersion(id,[{path:'content.json',bytes:Buffer.from(JSON.stringify(model))}],{session:'owner'});
  const saved = () => JSON.parse(store.readFile(id,undefined,'content.json'));
  publish({title:'Trip',nodes:[],edges:[]});
  const url = serverUrl(await store.ensureServer(),id);
  const driver = spawn('chromedriver',['--port=0'],{stdio:['ignore','pipe','inherit']}); let root, session='';
  t.after(async () => { try { if(session) await fetch(root+session,{method:'DELETE'}); } finally { driver.kill(); } });
  for await (const line of createInterface({input:driver.stdout})) { const port = /successfully on port (\d+)/.exec(line); if (port) { root=`http://127.0.0.1:${port[1]}/session`; break; } }
  async function post(path, body) { const res = await fetch(root+session+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); const {value} = await res.json(); assert.ok(res.ok,value?.message); return value; }
  session = '/'+(await post('',{capabilities:{alwaysMatch:{browserName:'chrome','goog:chromeOptions':{args:['--headless','--disable-dev-shm-usage','--window-size=1000,700']}}}})).sessionId;
  const run = (script,...args) => post('/execute/sync',{script:`const ui=document.querySelector('pi-workspace')?.shadowRoot, f=ui?.querySelector('iframe'), d=f?.contentDocument, q=s=>d?.querySelector(s), w=f?.contentWindow; ${script}`,args});
  const cdp = (cmd,params) => post('/goog/cdp/execute',{cmd,params});
  const mouse = (type,[x,y]) => cdp('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  const click = async p => { await mouse('mousePressed',p); await mouse('mouseReleased',p); };
  const drag = async (p,q) => { await mouse('mousePressed',p); await mouse('mouseMoved',q); await mouse('mouseReleased',q); };
  const pt = (sel,outer=false) => run('const r=(arguments[1]?ui.querySelector(arguments[0]):q(arguments[0])).getBoundingClientRect(), off=arguments[1]?{x:0,y:0}:f.getBoundingClientRect(); return [off.x+r.x+r.width/2,off.y+r.y+r.height/2]',sel,outer);
  const button = async action => click(await pt(`[data-action="${action}"]`));
  const key = async (key,modifiers=0) => { for(const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key,modifiers}); };
  const insert = text => cdp('Input.insertText',{text});
  const visit = async link => { await post('/url',{url:link}); await until(()=>run('return !!w?.piGraph && !f.inert && !!q(".node,#tools:not([hidden])")'),'graph uncovered and interactive'); };
  const flush = () => run('return w.piKind.flush()');
  const n = () => run('return q("#board").querySelectorAll(".node").length');

  await visit(url);
  await button('rect'); await drag([160,180],[302,258]); await flush();
  assert.equal(saved().nodes.length,1); assert.deepEqual([saved().nodes[0].w,saved().nodes[0].h],[142,78]);
  await key('Enter'); assert.equal(await run('return d.activeElement.matches(".edit") && w.getComputedStyle(d.activeElement).borderTopColor === "rgba(0, 0, 0, 0)"'),true); await insert('Creek'); await key('Enter');
  assert.equal(await run('return !!q(".node.selected .frame") && q(".node.selected").querySelectorAll(".grip").length === 4'),true);
  assert.equal(await run('return d.activeElement.id'),'board');
  const first = saved().nodes[0];
  await drag([230,214],[250,224]); await flush();
  assert.deepEqual([saved().nodes[0].x-first.x,saved().nodes[0].y-first.y],[20,10]);
  const corner = await pt('[data-corner="nw"]'); await drag(corner,[corner[0]-16,corner[1]-12]); await flush();
  assert.deepEqual([saved().nodes[0].w,saved().nodes[0].h],[158,90]);
  await key('z',2); await flush(); assert.equal(saved().nodes[0].w,142);
  await button('redo'); await flush(); assert.equal(saved().nodes[0].w,158);
  await key('d'); await click([568,235]); await key('Enter'); await insert('Open?'); await key('Enter'); await flush();
  const second = saved().nodes[1]; assert.equal(second.shape,'diamond');
  await button('arrow'); const box = id=>pt(`[data-id="${id}"] .box`);
  await drag(await box(first.id),await box(second.id)); await flush();
  assert.deepEqual(saved().edges.map(e=>[e.from,e.to]),[[first.id,second.id]]);
  await click(await box(second.id)); await button('delete'); await flush(); assert.equal(saved().edges.length,0);
  await key('z',2); await flush(); assert.equal(saved().edges.length,1);
  const beforePan = saved(); await key('h'); const world = ()=>run('return q("#board > g").getAttribute("transform")'); const old = await world();
  await drag(await box(first.id),[374,310]); assert.notEqual(old,await world()); await key('+'); assert.ok(await run('return w.piGraph.zoom>1')); assert.deepEqual(saved(),beforePan);
  // An external edit fences off old undo snapshots; a new drag still undoes without erasing Pi's note.
  beforePan.nodes[0].note='By Pi'; publish(beforePan);
  await until(()=>run('return q(".note")?.textContent === "By Pi"'),'incoming Pi mark');
  assert.equal(await run('return q("[data-action=undo]").disabled'),true);
  await key('v'); const p=await box(first.id); await drag(p,[p[0]+22,p[1]+5]); await key('z',2); await flush(); assert.deepEqual(saved(),beforePan);
  // A pending shape tool must do nothing on empty paper or on a review target.
  await button('oval'); await click(await pt('#annotate',true));
  await until(()=>run('return d.body.hasAttribute("data-pi-reviewing")'),'review mode');
  const version=store.readMeta(id).current; await drag([45,294],[110,347]); await click(await box(first.id));
  await until(()=>run('return ui.activeElement?.matches(".review-tag textarea")'),'review typing focus');
  await insert('Reroute here'); await click(await pt('.review-send',true));
  await until(()=>store.readComments(id).comments.length===1,'review persisted');
  assert.equal(store.readComments(id).comments[0].anchor.selector,`#board [data-id="${first.id}"]`);
  assert.equal(store.readMeta(id).current,version); assert.deepEqual(saved(),beforePan);

  await cdp('Emulation.setDeviceMetricsOverride',{mobile:true,width:390,height:720,deviceScaleFactor:1});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5}); await visit(url);
  const touch=(type,points=[])=>cdp('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],i)=>({x,y,id:i+1}))});
  const tap=async p=>{await touch('touchStart',[p]);await touch('touchEnd');};
  const tapTool=async tool=>tap(await pt(`[data-action="${tool}"]`));
  assert.ok(await run('return q("[data-action=hand]").getBoundingClientRect().width>=44'));
  await tapTool('oval'); await tap([165,400]); await flush(); assert.equal(saved().nodes.at(-1).shape,'oval');
  // Two fingers that begin on open paper cancel the first pending shape, pan and zoom without drawing.
  await tapTool('rect'); const zoom=await run('return w.piGraph.zoom');
  await touch('touchStart',[[100,510]]); await touch('touchStart',[[100,510],[195,510]]); await touch('touchMove',[[70,500],[235,500]]); await touch('touchEnd');
  assert.ok(await run('return w.piGraph.zoom')>zoom); assert.equal(await n(),3);
  await visit(url); assert.equal(await n(),3); assert.equal(store.readComments(id).comments[0].text,'Reroute here');
  const historyUrl = new URL(url); historyUrl.pathname += 'v/1/';
  await post('/url',{url:historyUrl.href}); await until(()=>run('return w?.pi?.page.readOnly && !!w.piGraph'),'historical board');
  assert.equal(await run('return w.pi.page.readOnly && q("#tools").hidden && q("#talk").hidden'),true);
});
