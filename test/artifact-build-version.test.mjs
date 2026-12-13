import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildHandoff} from '../extensions/artifact/handoff.ts';
import {Store} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';
import {startPi, toolResults} from './harness.mjs';

const board='boards/inbox.html', target='src/Inbox.tsx', check='At 390 px the toolbar fits on one row.';
const model={title:'Inbox choices',reference:{targetSource:target},pages:[{id:'p',name:'Decide'}],notes:[],boards:
  ['boards/list.html',board].map((file,i)=>({file,title:i?'Compact inbox':'Inbox list',page:'p',x:i*540,y:0,w:500,h:350}))};
const html='<h1 id="heading">Inbox</h1><script type="application/json" data-tweaks>{"density":{"type":"number","default":3},"accent":{"type":"color","default":"#aa3344"}}</script>';
const file=(path,text)=>({path,bytes:Buffer.from(text)});

test('a build decision is bound to an existing board and owner, including across takeover',t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-build-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new Store(dir), id=store.create({title:model.title,kind:'canvas',cwd:dir});
  const files=[file('content.json',JSON.stringify(model)),file(board,html)];
  const req={expectedOwner:'original',board,target,check,tweaks:{density:3,accent:'#aa3344'}};
  store.addVersion(id,files);
  assert.throws(()=>buildHandoff(store,id,1,req),/MissingOwner/);
  store.addVersion(id,files,{session:'original'});
  for(const [patch,expected] of [[{target:'../outside'},/InvalidPath/],[{target:'/tmp/file'},/InvalidPath/],[{check:' '},/BadRequest/],[{board:'boards/else.html'},/BadRequest/],[{board:'boards/list.html'},/FileNotFound|ENOENT/],[{expectedOwner:'other'},/ChangedOwner/]]){
    assert.throws(()=>buildHandoff(store,id,2,{...req,...patch}),expected);
  }
  assert.throws(()=>buildHandoff(store,id,1,req),/StaleVersion/);
  assert.equal(store.readInbox(id).length,0);
  // Simulate a publish between checking the snapshot and acquiring the queue lock.
  const append=store.appendInbox.bind(store);
  store.appendInbox=(...args)=>{store.addVersion(id,files,{session:'original'});return append(...args);};
  assert.throws(()=>buildHandoff(store,id,2,req),/StaleVersion/);
  store.appendInbox=append;
  const sent=buildHandoff(store,id,3,req);
  store.addVersion(id,files,{session:'other'});
  assert.equal(store.takeInbox(id,'other').length,0);
  assert.deepEqual(store.takeInbox(id,'original'),[sent]);
});

test('Chromium confirms the exact saved board and delivers the request to its Pi chat', {skip,timeout:65000},async t=>{
  const files={'content.json':JSON.stringify(model),[board]:html,'boards/list.html':'<p>Alternative</p>',[target]:'original source'};
  const pi=await startPi(({last})=>last.text==='publish' ? {tool:'artifact',args:{action:'publish',kind:'canvas',title:model.title,file_path:'content.json',files:{[board]:board,'boards/list.html':'boards/list.html'}}} : {text:'Acknowledged.'},{files,env:{PI_ARTIFACT_NO_OPEN:'1'}});
  const store=new Store(pi.agentDir);t.after(async()=>{await store.stopServer();await pi.close();});
  const [publish]=toolResults(await pi.run('publish'),'artifact');assert.ok(!publish.isError,publish.text);
  const {url,id}=publish.details, {open,run}=await browser(t);
  await open(url);
  const action=()=>run(`return [...inner.querySelectorAll('.canvas-board-menu[open] button')].find(b=>b.textContent==='Build this version')?.click()`);
  const menu=async()=>{await run("inner.querySelectorAll('.canvas-board-menu summary')[1].click()");await until(()=>run(`return [...inner.querySelectorAll('.canvas-board-menu[open] button')].some(b=>b.textContent==='Build this version')`),'board-specific action');};
  const sub=()=>run(`inner.querySelector('#build-dialog form').requestSubmit()`);
  const actions=()=>store.readInbox(id).filter(l=>l.text==='Build this version');
  await until(()=>run(`return !!inner?.querySelectorAll('.canvas-board-menu')[1]`),'both artboards');
  await menu();await action();
  assert.deepEqual(await run(`const d=inner.querySelector('#build-dialog');return [d.open,d.querySelector('[name=target]').value,d.querySelector('.build-board').textContent]`),[true,target,'Compact inbox']);
  await run("const f=inner.querySelector('#build-dialog form');f.elements.target.value='../outside';f.elements.check.value='Check dimensions';f.requestSubmit()");
  assert.equal(await run("return inner.querySelector('#build-dialog [name=target]').validity.customError"),true);
  await run("inner.querySelector('#build-dialog button[type=button]').click()");
  await until(()=>run("return inner.activeElement===inner.querySelectorAll('.canvas-board-menu summary')[1]"),'dialog close event returns focus to its board menu');assert.equal(actions().length,0);
  // A changed tweak plus an untouched default must both survive in the request.
  await run("$('tweaks').click()");await until(()=>run("return !!$('tweaks-fields').querySelector('input[type=number]')"),'density field');
  await run("const field=$('tweaks-fields').querySelector('input[type=number]');field.value='7';field.dispatchEvent(new Event('change',{bubbles:true}));$('close-tweaks').click()");
  const openReview=async()=>{await menu();await action();await run("inner.querySelector('#build-dialog [name=check]').value=arguments[0]",check);await sub();await until(()=>run("return inner.querySelector('#build-dialog [type=submit]').textContent==='Send build request'"),'saved review');};
  await openReview();
  assert.equal(actions().length,0,'first submit only prepares a review');
  // Another publish slips in before confirmation. A second submit may not use the new version.
  store.editFile(id,store.readMeta(id).current,board,Buffer.from(html.replace('>Inbox<','>Published<')));
  await sub();await until(()=>run(`return /changed|newer/i.test(inner.querySelector('.build-status').textContent)`),'stale decision rejected');assert.equal(actions().length,0);
  await open(url);await until(()=>run(`return !!inner?.querySelectorAll('.canvas-board-menu')[1]`),'refreshed canvas');
  // Included even if the board's source editor hasn't reached its idle save deadline.
  await until(()=>run(`const title=inner?.querySelectorAll('iframe[data-pi-board]')[1]?.contentDocument?.getElementById('heading');if(!title)return false;title.click();title.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));if(!title.isContentEditable)return false;title.textContent='Final heading';title.dispatchEvent(new InputEvent('input',{bubbles:true}));return true`),'pending board HTML edit');
  await openReview();assert.equal(actions().length,0);await sub();
  await until(()=>actions().length===1,'a single addressed build event');
  const line=actions()[0], {data}=line;
  assert.deepEqual([data.id,data.version,data.board,data.title,data.target,data.check,data.tweaks],[id,line.version,board,'Compact inbox',target,check,{density:7,accent:'#aa3344'}]);
  assert.match(String(store.readFile(id,line.version,board)),/>Final heading</);
  assert.equal(JSON.parse(store.readFile(id,line.version,'content.json')).boards[1].tweaks.density,7);
  assert.equal(line.recipient,store.readMeta(id).session);
  const arrival=await pi.until(e=>e.type==='message_end' && e.message?.customType==='artifact-message' && e.message.content.includes('Build this version'),{what:'addressed build request delivered in original Pi chat'});
  for(const value of [id,board,target,check,'#aa3344'])assert.ok(arrival.message.content.includes(value),value);
  assert.equal(readFileSync(join(pi.cwd,target),'utf8'),'original source');
  const historical=new URL(url);historical.pathname+=`v/${line.version}/`;
  await open(historical.href);await until(()=>run("return !!inner?.querySelector('.canvas-board-menu')"),'historical canvas');
  await run("inner.querySelector('.canvas-board-menu summary').click()");assert.equal(await run("return !!inner.defaultView.pi.buildVersion"),false);
});
