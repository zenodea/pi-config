import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store, serverUrl} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';

const file=(path,bytes)=>({path,bytes:Buffer.from(bytes)});
test('canvas keeps painted boards while drawers open and populated pages switch', {skip, timeout:45000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-canvas-continuity-')), store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const info=await store.ensureServer(), id=store.create({title:'Contours',kind:'canvas',cwd:dir});
  const {open,run,cdp}=await browser(t);
  const png=await run(`const c=document.createElement('canvas');c.width=c.height=64;const ctx=c.getContext('2d');ctx.fillStyle='#246878';ctx.fillRect(0,0,64,64);return c.toDataURL().split(',')[1]`);
  const boards=['one','two'].map(page=>({page,file:`boards/${page}.html`,title:page,x:0,y:0,w:600,h:360}));
  const model={title:'Contours',pages:boards.map(b=>({id:b.page,name:b.title})),boards,notes:[]};
  const html=`<!doctype html><style>body{margin:0;background:#183540;color:white}img{width:100%;height:100vh}svg{position:absolute;inset:15px;width:80px}</style><img src="data:image/png;base64,${png}" alt="Contour map"><svg viewBox="0 0 100 100"><path fill="none" stroke="white" d="M0 30Q40 -30 80 35T100 45M0 40Q40 -20 80 45T100 55"/></svg><script type="application/json" data-tweaks>{"rings":{"type":"range","min":1,"max":12,"default":4}}</script><script>addEventListener('tweaks',e=>parent.postMessage({rings:e.detail.rings},'*'))</script>`;
  store.addVersion(id,[file('content.json',JSON.stringify(model)),...boards.map(b=>file(b.file,html))]);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await open(serverUrl(info,id));
  await until(()=>run('return board?.contentDocument?.images[0]?.naturalWidth===64'),'raster board loaded');
  await run(`inner.querySelector('.canvas-board-name').click();window.first=board;window.doc=board.contentDocument;
    window.toPage=n=>[...inner.querySelectorAll('.canvas-pages button')].find(b=>b.textContent===n).click();
    window.visibleBoard=()=>[...inner.querySelectorAll('iframe[data-pi-board]')].find(b=>b.offsetWidth);
    inner.defaultView.addEventListener('message',e=>{if(e.data?.rings)window.rings=e.data.rings});`);
  // Sample an actual composited pixel clear of the drawers, not a DOM visibility proxy.
  const clip=await run(`const r=board.getBoundingClientRect(),s=ui.querySelector('iframe').getBoundingClientRect();return {x:Math.round(s.x+r.x+r.width*.15),y:Math.round(s.y+r.y+r.height*.5),width:4,height:4,scale:1}`);
  const pixel=async()=>{const {data}=await cdp('Page.captureScreenshot',{format:'png',clip});return run(`return createImageBitmap(new Blob([Uint8Array.from(atob(arguments[0]),c=>c.charCodeAt(0))],{type:'image/png'})).then(im=>{const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(im,0,0);return [...ctx.getImageData(0,0,1,1).data]})`,data);};
  const color=[36,104,120,255]; assert.deepEqual(await pixel(),color);
  // Cold loads must not be hidden by a conveniently fast loopback server.
  await cdp('Network.enable',{});await cdp('Network.emulateNetworkConditions',{offline:false,latency:400,downloadThroughput:-1,uploadThroughput:-1});
  for(const motion of ['no-preference','reduce']) {
    await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:motion}]});
    await run("$('tweaks').click()");await until(()=>run("return !!$('tweaks-fields').querySelector('input[type=range]')"),'controls');
    assert.deepEqual(await pixel(),color,'opening controls keeps the painted board');
    assert.equal(await run("return !inner.querySelector('.canvas-tweak-frame')"),true,'opening controls alone does not mount a duplicate preview');
    if(motion==='reduce')assert.equal(await run("return getComputedStyle($('tweaks-drawer')).animationName"),'none');
    for(const action of ['close-tweaks','comment','close-comments']){
      await run('$(arguments[0]).click()',action);assert.deepEqual(await pixel(),color,action);
    }
    assert.equal(await run("return first===board && doc===board.contentDocument && inner.defaultView.piCanvas.state.selected==='boards/one.html'"),true);
  }
  await run("$('tweaks').click()");await until(()=>run("return !!$('tweaks-fields').querySelector('input[type=range]')"),'control reopened');
  await run("const slider=$('tweaks-fields').querySelector('input');slider.value=9;slider.dispatchEvent(new Event('input'))");
  assert.deepEqual(await pixel(),color,'pending scripted preview never covers the board with a blank frame');
  await until(()=>run('return window.rings===9'),'scripted board applied changed control');
  assert.deepEqual(await pixel(),color,'ready preview includes raster');
  await run("$('close-tweaks').click();toPage('2 · two')");
  assert.deepEqual(await pixel(),color,'cold page switch holds outgoing paint until incoming raster is ready');
  await until(()=>run("return visibleBoard()?.dataset.piBoard==='boards/two.html' && visibleBoard().contentDocument.images[0]?.naturalWidth===64"),'second board presented');
  assert.deepEqual(await pixel(),color);
  await run("window.second=visibleBoard().contentDocument;toPage('1 · one')");
  assert.equal(await run("return first===visibleBoard() && doc===first.contentDocument && inner.defaultView.piCanvas.state.selected==='boards/one.html'"),true,'warm page switch restores board, document and selection immediately');
  await run("toPage('2 · two')");assert.equal(await run('return second===visibleBoard().contentDocument'),true);
});
