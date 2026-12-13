import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {browser, skip, until} from './artifact-browser.mjs';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

test('browse saved versions in place, keeping the last ready page and flushing pending edits', {skip,timeout:45000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-browse-history-')), store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{force:true,recursive:true});});
  const id=store.create({title:'Handbook',kind:'document',cwd:dir});
  for (const title of ['First','Second','Third']) store.addVersion(id,[{path:'content.md',bytes:Buffer.from(`# ${title}\n`)}],{label:title});
  const {open,run,cdp}=await browser(t);
  // Hold the document source independently of iframe.onload. A loaded template is not a ready page.
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    const fetch0=window.fetch;
    window.fetch=async function(input,...args){
      const path=new URL(input.url||input,location.href).pathname;
      const response=await fetch0.call(this,input,...args);
      if(/\\/v\\/1\\/(?:_file\\/)?content\\.md$/.test(path)&&top.historyGate){await response.clone().arrayBuffer();top.gateHit=true;await top.historyGate;}
      return response;
    };`});
  await open(serverUrl(await store.ensureServer(),id));
  const row=v=>`$('versions').querySelector('[data-version="${v}"]')`;
  const click=v=>run(`${row(v)}.click()`);
  const hold=()=>run('window.gateHit=false;window.historyGate=new Promise(r=>window.releaseGate=r)');
  const release=()=>run('window.historyGate=null;window.releaseGate()');
  // Only the actually painted iframe counts. A stale retained node or an empty staged frame won't pass.
  const visible=`const box=$('stage').getBoundingClientRect(), frame=ui.elementFromPoint(box.x+box.width*.74,box.y+box.height*.7)?.closest('iframe');const doc=frame?.contentDocument;`;
  const heading=text=>run(`${visible}return doc?.querySelector('article:not([hidden]) h1')?.textContent===arguments[0]`,text);
  const entered=async(v,text)=>{
    await until(async()=>await heading(text) && await run(`return location.pathname===arguments[0]` ,`/a/${id}/${v==='current'?'':`v/${v}/`}`),`${text} rendered at ${v}`);
    assert.equal(await run("return document.querySelector('pi-workspace').testIdentity===17 && $('title').closest('details').open"),true,'same shell and open history');
    if(v!=='current')assert.equal(await run(`return ${row(v)}.getAttribute('aria-current')`),'page');
  };
  await until(()=>heading('Third'),'current document painted');
  await until(()=>run(`return !!${row(2)}`),'all history links loaded');
  await run(`document.querySelector('pi-workspace').testIdentity=17;inner.querySelector('.doc-edit').click();
    const input=inner.querySelector('.doc-source');input.value='# Unsaved draft\\n';input.dispatchEvent(new Event('input',{bubbles:true}));
    $('title').click();`);
  await hold();await click(1);
  await until(()=>run('return window.gateHit'),'historical content is pending');
  assert.equal(store.readFile(id,undefined,'content.md').toString(),'# Unsaved draft\n','edit flushed before navigation');
  assert.equal(await run(`${visible}return doc?.querySelector('.doc-source:not([hidden])')?.value==='# Unsaved draft\\n'||doc?.querySelector('article:not([hidden]) h1')?.textContent==='Unsaved draft'`),true,'old content still presented under slow content fetch');
  await release();await entered(1,'First');
  assert.equal(await run(`${visible}return doc.defaultView.pi.page.readOnly && !$('readonly').hidden && !$('restore-actions').hidden`),true);
  assert.equal(store.readMeta(id).current,4,'browsing does not restore');

  // Activate a real focused link with Enter, then replay the two addresses via browser history.
  await run(`${row(2)}.focus()`);
  for (const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await entered(2,'Second');
  await run('history.back()');await entered(1,'First');
  await run('history.forward()');await entered(2,'Second');

  // A slow v1 load must never land after a later request for the editable current version.
  await hold();await click(1);await until(()=>run('return window.gateHit'),'second slow switch');
  await click(4);await entered('current','Unsaved draft');await release();
  await run('return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  await entered('current','Unsaved draft');
  assert.equal(await run(`${visible}return !doc.defaultView.pi.page.readOnly && $('restore-actions').hidden`),true);
  await click(2);await entered(2,'Second');
  await run("window.confirm=()=>false;$('restore').click()");assert.equal(store.readMeta(id).current,4);
  await run("window.confirm=()=>true;$('restore').click()");await until(()=>store.readMeta(id).current===5,'explicit restore makes a new version');
  assert.equal(String(store.readFile(id,5,'content.md')),'# Second\n');
});
