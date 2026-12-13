import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {browser, skip, until} from './artifact-browser.mjs';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

// Each renderer must show *its own* snapshot before the persistent workspace hands over.
const model = {
  slides: t => ({title:'Deck',slides:[{layout:'title',title:t}]}),
  dashboard: t => ({title:t,updated:'Today',tiles:[{type:'text',title:'Visits',text:t}]}),
  diagram: t => ({title:t,direction:'right',nodes:[{id:'a',label:t}],edges:[],groups:[]}),
  whiteboard: t => ({title:t,items:[{id:'a',type:'sticky',text:t,x:0,y:0,w:160,h:80}]}),
  graph: t => ({title:t,nodes:[{id:'a',text:t,x:0,y:0}],edges:[]}),
  canvas: t => ({title:t,pages:[{id:'p',name:'Page'}],boards:[{file:'boards/main.html',title:t,page:'p',x:0,y:0,w:320,h:240}],notes:[]}),
};

test('live → snapshot → live in the same workspace for every local artifact kind', {skip,timeout:65000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-history-kinds-')), store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const {open,run}=await browser(t), info=await store.ensureServer();
  for(const kind of ['html','document',...Object.keys(model)]) await t.test(kind,async()=>{
    const id=store.create({kind,title:kind,cwd:dir});
    for(const label of ['Older snapshot','Newer snapshot']) {
      const files=kind==='html'?{'index.html':`<h1>${label}</h1>`}:kind==='document'?{'content.md':'# '+label}:{'content.json':JSON.stringify(model[kind](label))};
      if(kind==='canvas') files['boards/main.html']='<h1>'+label+'</h1>';
      store.addVersion(id,Object.entries(files).map(([path,source])=>({path,bytes:Buffer.from(source)})),{label});
    }
    await open(serverUrl(info,id));
    await until(()=>run("return (inner?.body?.textContent.includes('Newer snapshot') || inner?.documentElement.dataset.piViewReady==='error') && !!$('versions')?.firstElementChild"),kind+' live');
    assert.notEqual(await run("return inner?.documentElement.dataset.piViewReady"),'error',await run("return inner?.querySelector('#error')?.textContent"));
    await run("window.originalStage=$('stage');$('title').click();$('versions').querySelector('[data-version=\"1\"]').click()");
    await until(()=>run("return location.pathname.endsWith('/v/1/') && inner?.body?.textContent.includes('Older snapshot')"),kind+' snapshot');
    assert.equal(await run("return $('stage')===window.originalStage && inner.defaultView.pi.page.readOnly"),true);
    assert.equal(await run("return $('versions').children.length===2 && !$('versions').querySelector('[data-version=current]')"),true);
    await run("$('versions').querySelector('[data-version=\"2\"]').click()");
    await until(()=>run("return !location.pathname.endsWith('/v/1/') && inner?.body?.textContent.includes('Newer snapshot')"),kind+' back to current');
    assert.equal(await run("return $('stage')===window.originalStage && !inner.defaultView.pi.page.readOnly"),true);
  });
});
