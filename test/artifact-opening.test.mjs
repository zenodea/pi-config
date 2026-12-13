import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {Store, serverUrl} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';

test('opening stages only the chosen artifact; loaded sibling previews neither fetch nor repaint', {skip,timeout:45000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-opening-')), store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const title='Tides <today>', ids=[title,'Tides tomorrow','Tides next week'].map(title=>{
    const id=store.create({title,kind:'document',cwd:dir});store.addVersion(id,[{path:'content.md',bytes:Buffer.from('# Coastal forecast')}]);return id;
  });
  const [id]=ids,info=await store.ensureServer(), {open,run,cdp}=await browser(t);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1150,height:800,deviceScaleFactor:1,mobile:false});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`if(self!==top){
    const read=window.fetch;window.fetch=async(...args)=>{
      if(args[0]==='content.md' && !await new Promise(r=>window.finishReading=r)) return new Response('',{status:503});
      return read(...args);
    };
  }`});
  const gated=()=>until(()=>run('return !!inner?.defaultView?.finishReading'),'document model requested');
  const ready=async()=>{
    await run('inner.defaultView.finishReading(true)');
    await until(()=>run(`return document.documentElement.dataset.piViewReady==='true' && !document.querySelector('.library') && !$('stage').querySelector('.opening') && !ui.querySelector('iframe').inert && inner.querySelector('article h1')?.textContent==='Coastal forecast'`),'first content visible');
  };
  await cdp('Network.enable',{});
  await cdp('Network.setCacheDisabled',{cacheDisabled:true});
  await cdp('Network.setBlockedURLs',{urls:['*/_shell.js','*/_runtime.js']});
  await open(serverUrl(info,id));
  assert.equal(await run('return document.elementFromPoint(innerWidth/2,innerHeight/2)?.innerText'),`Opening ${title}…`,'direct link before workspace scripts');
  assert.ok(await run(`const tiles=[...document.querySelectorAll('.opening-tiles rect')];return tiles.length===4 && tiles.every(t=>t.getBoundingClientRect().width>0)`),'direct link shows all four tiles without scripts');
  await cdp('Network.setBlockedURLs',{urls:[]});
  await open(serverUrl(info,id)); await gated();
  assert.equal(await run(`const status=$('stage').querySelector('.opening');return ui.elementFromPoint(innerWidth/2,innerHeight/2)===status && status?.innerText`),`Opening ${title}…`);
  await ready();

  const busy=()=>run(`const link=document.querySelector('a[aria-busy=true]');if(!link)return null;
    const r=link.getBoundingClientRect(),spinner=link.querySelector('.opening-tiles'),tiles=[...spinner.querySelectorAll('rect')],s=spinner.getBoundingClientRect();
    return [link.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),link.querySelector('.artifact-title').textContent,tiles.map(t=>getComputedStyle(t).animationName),Math.abs(s.x+s.width/2-r.x-r.width/2)<1 && Math.abs(s.y+s.height/2-r.y-r.height/2)<1];`);
  const clipFor=async id=>run(`const r=document.querySelector('li[data-id="'+arguments[0]+'"] img').getBoundingClientRect();return {x:Math.ceil(r.x+2),y:Math.ceil(r.y+2),width:Math.floor(r.width-4),height:Math.floor(r.height-4),scale:1}`,id);
  const pixels=async clip=>(await cdp('Page.captureScreenshot',{clip})).data;
  const click=()=>run(`document.querySelector('li[data-id="${id}"] .title').click()`);
  await open(serverUrl(info));
  await run("const f=document.querySelector('#search');f.value='Tides';f.dispatchEvent(new Event('input'))");
  await until(()=>run(`return document.querySelectorAll('.preview[data-media=ready]').length===3 && !document.querySelector('.pending,.arriving,.reveal')`),'three fully painted cards');
  const clip=await clipFor(ids[1]), before=await pixels(clip);
  const requests=()=>run("return performance.getEntriesByType('resource').filter(e=>e.name.endsWith('/_preview')).length");
  assert.equal(await requests(),3);
  await run("window.originalImages=[...document.querySelectorAll('.preview img')]");
  await click(); await gated();
  assert.deepEqual(await busy(),[true,title,Array(4).fill('opening-tile'),true]);
  assert.deepEqual(await run(`const link=document.querySelector('a[aria-busy=true]'),spinner=getComputedStyle(link.querySelector('.opening-tiles'));
    return [spinner.backgroundColor,spinner.fill,getComputedStyle(link.querySelector('.preview')).filter,getComputedStyle(link,'::before').backgroundColor]`),
    ['rgba(0, 0, 0, 0)','rgb(255, 255, 255)','grayscale(1)','rgba(44, 44, 44, 0.74)'],'the card dims behind transparent white tiles');
  assert.ok(await run("return window.originalImages?.every(img=>img.isConnected && img.naturalWidth && img.parentElement.dataset.media==='ready')"));
  assert.equal(await pixels(clip),before,'sibling pixels remain identical during a stalled open');
  await ready();assert.equal(await requests(),3,'zero additional preview requests, even with cache disabled');
  assert.equal(await run('return location.pathname'),`/a/${id}/`);
  await run('history.back()');await until(()=>run("return !!document.querySelector('.library')&&!document.querySelector('a[aria-busy=true]') && document.querySelector('#search').value==='Tides'"),'Back restores filter without busy state');
  assert.ok(await run(`return window.originalImages?.every(img=>img.isConnected && img.naturalWidth) && document.activeElement.closest('li')?.dataset.id==='${id}'`),'Back restores the original decoded previews and selected card focus');
  assert.equal(await requests(),3,'Back does not rebuild the library or fetch its thumbnails');
  assert.equal(await pixels(clip),before,'sibling preview is unchanged across the whole round trip');
  await run('history.forward()');await gated();await ready();
  await run('location.reload()');await gated();await ready();

  // A direct viewer has no warm library. Hold the actual gallery fetch and then its cover decode.
  await run(`window.originalDocument=document;const read=window.fetch;window.fetch=async(...args)=>{if(args[0]==='/')await new Promise(r=>window.finishGallery=r);return read(...args)};
    const decode=HTMLImageElement.prototype.decode;let finish;const block=new Promise(r=>finish=r);HTMLImageElement.prototype.decode=function(){window.finishCovers=finish;return block.then(()=>decode.call(this))};
    window.blankFrames=0;requestAnimationFrame(function sample(){if(!document.querySelector('pi-workspace')&&!document.querySelector('.library:not([hidden])'))window.blankFrames++;if(!document.querySelector('.library:not([hidden])'))requestAnimationFrame(sample)});
    ui.querySelector('.brand').click()`);
  await until(()=>run('return !!window.finishGallery'),'library requested');
  const artifactPainted=()=>run("return document.elementFromPoint(innerWidth/2,innerHeight/2)===document.querySelector('pi-workspace') && inner.querySelector('article h1')?.textContent==='Coastal forecast'");
  assert.ok(await artifactPainted(),'cold fetch leaves the real document visible');await run('window.finishGallery()');
  await until(()=>run('return !!window.finishCovers'),'first covers decoding');assert.ok(await artifactPainted(),'slow thumbnails do not expose a blank surface');
  await run('window.finishCovers()');await until(()=>run("return location.pathname==='/' && !!document.querySelector('.library:not([hidden])') && !ui"),'cold gallery visible');
  assert.ok(await run('return document===window.originalDocument && window.blankFrames===0 && !!window.piLibrary'),'cold return commits in place without an empty frame');

  // Back during a slow load must cancel the staged viewer, not reveal it over the restored gallery.
  await open(serverUrl(info));await click();await gated();await run('history.back()');
  await until(()=>run("return location.pathname==='/' && !!document.querySelector('.library') && !ui && !document.querySelector('[aria-busy=true]')"),'Back during load');
  await cdp('Network.setBlockedURLs',{urls:['*/_shell.js']});await click();
  await until(()=>run(`return document.querySelector('#status a')?.pathname==='/a/${id}/' && !document.querySelector('[aria-busy=true]')`),'failed viewer leaves the gallery with a direct retry');
  await cdp('Network.setBlockedURLs',{urls:[]});

  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await open(serverUrl(info)); await click(); await gated();
  await sleep(4200);
  assert.deepEqual(await busy(),[true,title,Array(4).fill('none'),true]);
  await run('inner.defaultView.finishReading(false)');
  await until(()=>run(`return document.documentElement.dataset.piViewReady==='error' && !document.querySelector('.library') && !$('stage').querySelector('.opening') && inner.querySelector('#error')?.innerText.includes('HTTP 503')`),'renderer explains the model failure');
});
