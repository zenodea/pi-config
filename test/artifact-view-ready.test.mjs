import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

const file=(path,text)=>({path,bytes:Buffer.from(text)});
test('staged canvas waits for the visible raster and keeps a compatible page and camera', {skip,timeout:18000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-ready-')),store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const info=await store.ensureServer(),id=store.create({title:'Shoal',kind:'canvas',cwd:dir});
  const page='coast',board='boards/coast.html';
  const model={title:'Shoal',pages:[{id:'main',name:'Main'},{id:page,name:'Coast'}],boards:[{page,file:board,title:'Coast',x:0,y:0,w:440,h:360}],notes:[]};
  const {run,open,cdp}=await browser(t);
  const png=await run("return document.createElement('canvas').toDataURL()");
  store.addVersion(id,[file('content.json',JSON.stringify(model)),file(board,`<img src="${png}" alt="Shoal still">`)]);
  await open(serverUrl(info,id));await until(()=>run("return inner?.documentElement.dataset.piViewReady==='true'"),'initial empty page rendered');
  await run("inner.defaultView.piCanvas.reveal('boards/coast.html')");
  await until(()=>run("return inner.defaultView.piCanvas.state.selected==='boards/coast.html'"),'coast selected');
  // Simulate a large still finishing decode well after its HTML loads, without a timer race.
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.pathname.endsWith('/boards/coast.html')){const decode=HTMLImageElement.prototype.decode;HTMLImageElement.prototype.decode=async function(){await decode.call(this);await new Promise(r=>window.releaseDecode=r)}}`});
  await run(`const active=ui.querySelector('iframe');window.stage=active.cloneNode(false);stage.style.opacity=0;stage.inert=true;
    inner.defaultView.piCanvas.zoomBy(1.12);window.saved=stage.piInitialCanvasView=inner.defaultView.piCanvas.snapshotView();active.after(stage);`);
  await until(()=>run("return !!stage.contentDocument?.querySelector('iframe[data-pi-board]')?.contentWindow?.releaseDecode"),'decoded visible raster gate');
  assert.equal(await run("return stage.contentDocument.documentElement.dataset.piViewReady || 'loading'"),'loading');
  await run("stage.contentDocument.querySelector('iframe[data-pi-board]').contentWindow.releaseDecode()");
  await until(()=>run("return stage.contentDocument.documentElement.dataset.piViewReady==='true'"),'saved version is presentable');
  assert.deepEqual(await run('return stage.contentWindow.piCanvas.snapshotView()'),await run('return saved'));
});
