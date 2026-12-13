import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

test('gallery waits for real images, reveals once, filters in place and leaves room around card menus; history expands long labels', {skip}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-gallery-motion-')),s=new Store(dir);
  const info=await s.ensureServer(),page=[{path:'index.html',bytes:Buffer.from('<h1>Screen</h1>')}];
  t.after(async()=>{await s.stopServer();rmSync(dir,{recursive:true,force:true})});
  const id=s.create({title:'Travel notes',cwd:dir});
  const label='Compare these extremely long labels without cutting across the version or timestamp '.repeat(3).trim();
  s.addVersion(id,page,{label});s.addVersion(id,page,{label:'Final changes'});
  const other=s.create({title:'Receipt',cwd:dir});s.addVersion(other,page);
  // Only delay the fixture's cover, never the card or gallery JS. A second cover is unavailable.
  let release;const gate=new Promise(r=>{release=r});t.after(release);
  const proxy=createServer(async(req,res)=>{
    if(req.url.startsWith('/a/'+other+'/') && req.url.endsWith('_preview')){res.writeHead(404).end();return}
    if(req.url.endsWith('_preview'))await gate;
    const url=new URL(req.url,serverUrl(info));url.searchParams.set('t',info.token);
    try{const r=await fetch(url);res.writeHead(r.status,{'content-type':r.headers.get('content-type')});res.end(Buffer.from(await r.arrayBuffer()))}catch{res.writeHead(500).end()}
  });await new Promise(r=>proxy.listen(0,'127.0.0.1',r));t.after(()=>{proxy.closeAllConnections();proxy.close()});
  const web=await browser(t),run=web.run,host=`http://127.0.0.1:${proxy.address().port}`;
  // location.assign rather than waiting on WebDriver's page-load event while the cover is intentionally held.
  await web.cdp('Emulation.setDeviceMetricsOverride',{width:1150,height:800,mobile:false,deviceScaleFactor:1});
  await run('location.assign(arguments[0])',host);
  await until(()=>run(`return !!document.querySelector('[data-media="loading"]')`),'reserved thumbnail');
  const box=()=>run(`const b=document.querySelector('[data-id="${id}"] .preview').getBoundingClientRect();return [b.x,b.y,b.width,b.height]`);
  await until(()=>run("return !document.querySelector('#artifacts li:is(.arriving,.pending)')"),'existing card entrance settles');
  const before=await box();assert.ok(before[2]>0 && before[3]>0);
  await run(`window.sweeps=0;document.addEventListener('animationstart',e=>{if(e.animationName==='cover-sweep')sweeps++})`);release();
  await until(()=>run(`return !!document.querySelector('[data-id="${id}"] [data-media=ready]') && !document.querySelector('.reveal')`),'one reveal finishes');
  assert.equal(await run('return sweeps'),1);assert.deepEqual(await box(),before);
  assert.equal(await run(`return !!document.querySelector('[data-id="${other}"] [data-media=missing]')`),true);
  await web.cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'k',modifiers:2});assert.equal(await run('return document.activeElement.id'),'search');
  await web.cdp('Input.insertText',{text:'travel'});assert.equal(await run("return document.querySelectorAll('#artifacts li:not([hidden])').length"),1);
  assert.equal(await run("return document.querySelector('dialog,[role=listbox]')===null"),true);
  await run("search.value='';search.dispatchEvent(new Event('input'));document.querySelector('li details').open=true");
  await until(()=>run("const d=document.querySelector('li details[open]');return Math.abs(d.querySelector('.menu').getBoundingClientRect().top-d.querySelector('summary').getBoundingClientRect().bottom-6)<.1"),'6px downward gap');
  const point=await run("const r=document.querySelector('li details[open] .danger').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}");
  await web.cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  const [radius,sibling]=await run("const b=document.querySelector('li details[open] .danger:hover');return [getComputedStyle(b).borderRadius,getComputedStyle(b.parentElement.querySelector('button')).borderRadius]");
  assert.ok(parseFloat(radius)>0);assert.equal(radius,sibling);
  await run("const d=document.querySelector('li details[open]');d.open=false;document.querySelector('#artifacts').style.marginTop='30rem';d.open=true;window.dispatchEvent(new Event('resize'))");
  await until(()=>run("const d=document.querySelector('li details.above'),m=d?.querySelector('.menu');return !!m && Math.abs(d.querySelector('summary').getBoundingClientRect().top-m.getBoundingClientRect().bottom-6)<.1"),'6px upward gap');
  assert.equal(await run('return sweeps'),1);
  await web.cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await web.cdp('Emulation.setDeviceMetricsOverride',{width:320,height:680,mobile:true,deviceScaleFactor:1});
  await web.open(host);await until(()=>run("return !!document.querySelector('[data-media=ready]')"),'reduced motion cover');
  assert.equal(await run("return document.querySelector('.reveal,.arriving')===null && document.documentElement.scrollWidth<=innerWidth"),true);
  await web.open(serverUrl(info,id));await until(()=>run("return !!$('versions')?.querySelector('[data-version=\"1\"]')"),'version rows');
  await run("$('title').click()");
  const rowScript="const r=$('versions').querySelector('[data-version=\"1\"]'),name=r.querySelector('.version-name');";
  assert.equal(await run(rowScript+"return name.scrollWidth>name.clientWidth && getComputedStyle(name).textOverflow==='ellipsis'"),true);
  await run(rowScript+"r.click()");
  await until(()=>run("return location.pathname.endsWith('/v/1/') && !!$('versions')?.querySelector('[aria-current]')"),'one click opens historical version');
  assert.equal(await run("return $('title').parentElement.open"),true);
  assert.equal(await run(rowScript+"const R=r.getBoundingClientRect(),M=name.getBoundingClientRect(),D=r.querySelector('time').getBoundingClientRect(),P=r.closest('.popup').getBoundingClientRect();return name.textContent===arguments[0] && M.height>20 && D.top>=M.bottom && R.bottom>=D.bottom && P.left>=0 && P.right<=innerWidth && r.getAttribute('aria-current')==='page'",label),true);
});
