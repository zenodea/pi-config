import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

const file=(path,bytes)=>({path,bytes:Buffer.from(bytes)});
test('cold document, slide and linked Play changes keep the outgoing content until commit', {skip,timeout:30000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-inner-')), store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const info=await store.ensureServer(),{open,run}=await browser(t);
  async function visit(kind,model,files){const id=store.create({title:'Proof',kind,cwd:dir});store.addVersion(id,[file('content.json',JSON.stringify(model)),...files]);await open(serverUrl(info,id));await until(()=>run("return inner?.documentElement.dataset.piViewReady==='true'"),kind+' ready');return id;}
  const id=await visit('document',{tabs:[{file:'content.md',title:'Draft'},{file:'slow.md',title:'Second'}]},[file('content.md','# First\n'),file('slow.md','# Second\n')]);
  const holdFetch=`const win=inner.defaultView,fetch=win.fetch;win.fetch=async(...args)=>{if(String(args[0]).includes(arguments[0]))await new Promise(r=>window.release=r);return fetch.apply(win,args)};`;
  await run(holdFetch,'slow.md');
  await run(`inner.querySelector('.doc-edit').click();inner.querySelectorAll('.doc-tabs button')[1].click();`);
  assert.deepEqual(await run(`const source=inner.querySelector('.doc-source');source.value='# Still editing';source.dispatchEvent(new Event('input'));return [source.hidden,inner.querySelector('[aria-current=page]').textContent]`),[false,'Draft']);
  await run(`release()`);await until(()=>run("return inner.querySelector('.prose h1')?.textContent==='Second'"),'incoming document');
  await run(`inner.querySelector('.doc-tabs button').click();return inner.defaultView.piKind.flush()`);
  assert.equal(String(store.readFile(id,undefined,'content.md')),'# Still editing');
  assert.equal(String(store.readFile(id,undefined,'slow.md')),'# Second\n');
  assert.equal(await run(`const h=inner.querySelector('.prose h1');inner.querySelector('.doc-edit').click();inner.querySelector('.doc-edit').click();return h===inner.querySelector('.prose h1')`),true,'unchanged preview reuses its DOM');

  const png=await run("return document.createElement('canvas').toDataURL().split(',')[1]");
  await visit('slides',{title:'Proof',slides:[{layout:'title',title:'One'},{layout:'image',title:'Two',image:'assets/still.png'},{layout:'title',title:'Three'}]},[file('assets/still.png',Buffer.from(png,'base64'))]);
  await run(`window.rail=inner.querySelector('.slide-rail').firstElementChild;inner.defaultView.HTMLImageElement.prototype.decode=()=>new Promise(r=>window.release=r);inner.querySelectorAll('.slide-rail button')[1].click()`);
  assert.equal(await run("return inner.querySelector('.slide-pages h2').textContent"),'One');
  await run(`inner.querySelectorAll('.slide-rail button')[2].click();release()`);
  assert.deepEqual(await run("return [inner.querySelector('.slide-pages h2').textContent,rail===inner.querySelector('.slide-rail button')]"),['Three',true]);

  const boards=['a','b'].map(page=>({file:'boards/'+page+'.html',interactive:true,page,title:page,x:0,y:0,w:300,h:300}));
  const scripts=`<script>addEventListener('message',e=>{if(e.data==='follow')parent.postMessage({kind:'pi-play-navigate',href:'b.html'},'*')});onload=()=>parent.postMessage({boardReady:true},'*')</script>`;
  await visit('canvas',{title:'Proof',pages:boards.map(b=>({id:b.page,name:b.page})),boards,notes:[]},boards.map(b=>file(b.file,`<h1>${b.page}</h1>${scripts}`)));
  await run(holdFetch,'_file/boards/b.html');await run(`inner.defaultView.addEventListener('message',e=>{if(e.data?.boardReady)window.boardReady=true});inner.querySelector('.canvas-board-play').click()`);
  await until(()=>run(`return window.boardReady && !!inner.querySelector('.canvas-play-frame:not([hidden])')`),'first play');
  await run(`window.first=inner.querySelector('.canvas-play-frame');window.release=null;first.contentWindow.postMessage('follow','*')`);
  await until(()=>run('return !!release'),'linked page source paused');
  assert.equal(await run("return first.isConnected&&!first.hidden&&inner.querySelector('#content').hasAttribute('data-playing')"),true);
  await run(`release()`);await until(()=>run(`return !first.isConnected && inner.querySelector('.canvas-play-frame:not([hidden])')?.title.startsWith('b')`),'linked page committed');
});
