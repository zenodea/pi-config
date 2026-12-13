import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

test('manage library cards in place and confirm deletion in the gallery or viewer',{skip,timeout:30000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-library-manage-')),store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{force:true,recursive:true});});
  for(let i=0;i<18;i++){const id=store.create({kind:'html',title:`Board ${i}`,cwd:dir});store.addVersion(id,[{path:'index.html',bytes:Buffer.from(`<h1>Board ${i}</h1>`)}]);}
  const [other,{id}]=store.list(), {open,run,cdp}=await browser(t), info=await store.ensureServer();await open(serverUrl(info));
  await run(`const q=document.querySelector('#search');q.value='Board';q.dispatchEvent(new Event('input'));scrollTo(0,120);
    window.startScroll=scrollY;window.kept=document.querySelector('[data-id="'+arguments[0]+'"]');
    window.card=document.querySelector('[data-id="'+arguments[1]+'"]');window.prompt=()=>'Board renamed'`,other.id,id);
  const click=name=>run(`const menu=card.querySelector('details');menu.open=true;[...menu.querySelectorAll('button')].find(b=>b.textContent===arguments[0]).click()`,name);
  const state=async()=>{
    assert.equal(await run(`return window.kept?.isConnected && document.querySelector('#search').value==='Board' && scrollY===window.startScroll`),true);
    assert.deepEqual(await run(`return [...document.querySelectorAll('#artifacts>li[data-id]')].map(li=>li.dataset.id)`),store.list().map(x=>x.id));
  };
  await click('Pin');await until(()=>run(`return window.card?.dataset.pinned==='true'`),'pinned');await state();
  assert.equal(await run(`return document.activeElement===card.querySelector('summary')&&!card.querySelector('details').open`),true);
  await click('Rename');await until(()=>run(`return card.querySelector('summary').getAttribute('aria-label')==='Actions for Board renamed'`),'renamed');await state();
  await click('Duplicate');await until(()=>run(`return document.querySelectorAll('#artifacts>li[data-id]').length===19`),'duplicated');await state();
  const copy=store.list().find(x=>x.title==='Board renamed copy');assert.ok(copy);
  assert.deepEqual(await run(`const li=document.querySelector('[data-id="'+arguments[0]+'"]');return [li.querySelector('a').getAttribute('href'),li.querySelector('img').getAttribute('src'),li.dataset.pinned]`,copy.id),[`/a/${copy.id}/`,`/a/${copy.id}/v/1/_preview`,'false']);
  await click('Unpin');await until(()=>run(`return card.dataset.pinned==='false'`),'unpinned');await state();
  await click('Delete');
  assert.deepEqual(await run(`const d=document.querySelector('dialog:modal');return [d.querySelector('strong').textContent,document.activeElement.value,card.querySelector('details').open]`),['Board renamed','cancel',false]);
  for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until(()=>run(`return !document.querySelector('dialog') && document.activeElement===card.querySelector('summary')`),'Escape restores card menu focus');
  await state();assert.ok(store.list().some(x=>x.id===id));
  await click('Delete');await run(`document.querySelector('dialog button[value=delete]').click()`);
  await until(()=>run(`return !card.isConnected`),'deleted');await state();
  assert.equal(await run(`return document.activeElement.id`),'search');

  const title='Notes <draft> & “review”';store.renameArtifact(copy.id,title);
  await open(serverUrl(info,copy.id));await until(()=>run(`return document.documentElement.dataset.piViewReady==='true'`),'workspace ready');
  const viewerDelete=()=>run(`$('title').click();$('delete').click()`);
  await viewerDelete();
  assert.deepEqual(await run(`const d=ui.querySelector('dialog:modal');return [d.querySelector('strong').textContent,ui.activeElement.value,$('title').parentElement.open]`),[title,'cancel',false]);
  await run(`ui.querySelector('dialog button[value=cancel]').click()`);
  await until(()=>run(`return !ui.querySelector('dialog') && ui.activeElement===$('title')`),'Cancel restores viewer menu focus');
  assert.equal(store.readMeta(copy.id).title,title);
  await viewerDelete();await run(`ui.querySelector('dialog button[value=delete]').click()`);
  await until(()=>run(`return location.pathname==='/' && !!document.querySelector('.library:not([hidden])')`),'viewer deletion returns to library');
  assert.ok(!store.list().some(x=>x.id===copy.id));assert.ok(store.list().some(x=>x.id===other.id));
});
