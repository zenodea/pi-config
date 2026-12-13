import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {registerChat} from '../extensions/artifact/open-chat.ts';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

function library(t) {
  const dir=mkdtempSync(join(tmpdir(),'pi-library-filter-')),store=new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{force:true,recursive:true})});
  function publish(title,project,options={}) {
    const id=store.create({title,cwd:join(dir,project),...options});
    store.addVersion(id,[{path:'index.html',bytes:Buffer.from(`<h1>${title}</h1>`)}],options);
    return id;
  }
  return {dir,store,publish};
}

test('project and description search, keyboard opening, filters and Back compose on a narrow touch screen',{skip,timeout:30000},async t=>{
  const {dir,store,publish}=library(t);
  const notes=publish('Launch notes','team/app',{description:'Pricing & <details> for the runway',session:'private-owner',sessionFile:join(dir,'owner.jsonl')});
  const other=publish('Launch notes','oss/app');
  publish('Launch plan','team/app',{kind:'document'});
  publish('Other','');
  const {run,cdp,open}=await browser(t),info=await store.ensureServer();
  const page=await (await fetch(serverUrl(info))).text();
  assert.ok(!page.includes(dir)&&!page.includes('private-owner')&&!page.includes('owner.jsonl'));
  assert.ok(page.includes('Pricing &amp; &lt;details&gt;'));
  await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:560,deviceScaleFactor:1,mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'},{name:'prefers-reduced-motion',value:'reduce'}]});
  await open(serverUrl(info));
  const visible=()=>run("return [...document.querySelectorAll('#artifacts li:not([hidden])')].map(x=>x.dataset.id)");
  const key=async(key,code,modifiers=0)=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:code,modifiers,...(key==='Enter'&&type==='keyDown'?{text:'\r'}:{})})};
  const select=(id,label)=>run(`const trigger=document.getElementById(arguments[0]);trigger.click();
    [...trigger.nextElementSibling.querySelectorAll('button')].find(o=>o.textContent===arguments[1]).click()`,id,label);
  assert.deepEqual(await run("return [...document.getElementById('filter-project').nextElementSibling.querySelectorAll('button')].map(o=>o.textContent)"),['All projects','No local project','oss / app','team / app']);
  assert.equal(await run("return document.documentElement.scrollWidth"),320);
  await key('k',75,2);assert.equal(await run('return document.activeElement.id'),'search');
  await cdp('Input.insertText',{text:'team PRICING html'});assert.deepEqual(await visible(),[notes]);
  await key('Tab',9);assert.equal(await run('return document.activeElement.id'),'filter-project');
  await key('Enter',13);
  await until(()=>run(`return document.activeElement.getAttribute('aria-checked')==='true'`),'current project focused');
  assert.deepEqual(await run(`const menu=document.querySelector('.choice[open] .menu'),r=menu.getBoundingClientRect();
    return [r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight,menu.querySelector('button').offsetHeight>=44,!document.querySelector('.toolbar select')]`),[true,true,true]);
  await key('End',35);await key('ArrowUp',38);assert.equal(await run('return document.activeElement.textContent'),'oss / app');
  await key('Enter',13);assert.deepEqual(await visible(),[]);
  assert.equal(await run('return document.activeElement.id'),'filter-project');
  await run("document.getElementById('filter-clear').click()");assert.equal((await visible()).length,4);
  await run("document.getElementById('filter-kind').focus()");await key('ArrowDown',40);
  await until(()=>run("return document.activeElement.matches('[role=menuitemradio]') && document.activeElement.textContent==='All kinds'"),'kind menu');
  assert.equal(await run(`const r=document.querySelector('.choice[open] .menu').getBoundingClientRect();return r.right<=320&&r.bottom<=560`),true);
  await key('h',72);assert.equal(await run('return document.activeElement.textContent'),'HTML');
  await key('Escape',27);assert.equal(await run(`return document.activeElement.id==='filter-kind'&&!document.querySelector('.choice[open]')`),true);
  assert.equal((await visible()).length,4,'Escape cancels without filtering');
  await select('filter-kind','HTML');await select('filter-project','team / app');
  await run("document.getElementById('list-view').click();window.savedCard=document.querySelector('li:not([hidden])')");
  await key('k',75,2);await cdp('Input.insertText',{text:'launch'});assert.deepEqual(await visible(),[notes]);
  await key('ArrowDown',40);assert.equal(await run("return document.activeElement===savedCard.querySelector('a.title')"),true);
  await key('Enter',13);await until(()=>run('return !!ui && !document.querySelector(".library")'),'opened from focused result');
  assert.equal(await run('return window.pi.artifact.id'),notes);
  await run('history.back()');await until(()=>run('return window.savedCard?.isConnected'),'same local card restored');
  assert.deepEqual(await visible(),[notes]);
  assert.deepEqual(await run("return [search.value,document.querySelector('.library').dataset.view,document.activeElement===savedCard.querySelector('a'),document.documentElement.scrollWidth]"),['launch','list',true,320]);
  await select('filter-project','oss / app');assert.deepEqual(await visible(),[other]);
  await key('k',75,2);await key('Enter',13);
  await until(()=>run('return !!ui && window.pi.artifact.id===arguments[0]',other),'Enter from search');
});

test('recently opened uses successful views, not previews or edits, keeps pins first and survives a new visit',{skip,timeout:30000},async t=>{
  const {store,publish}=library(t);
  const a=publish('Old','one'),b=publish('New','two'),pin=publish('Pinned','one');store.setPinned(pin,true);
  const before=store.readMeta(a),stamps=store.libraryStamps();
  const {run,open,cdp}=await browser(t),info=await store.ensureServer();
  await cdp('Emulation.setDeviceMetricsOverride',{width:1200,height:850,deviceScaleFactor:1,mobile:false});
  await open(serverUrl(info));
  await until(()=>run('return [...document.images].every(img=>img.naturalWidth)'),'previews');
  assert.ok(store.list().every(({id})=>store.lastOpened(id)===0));
  await run(`document.getElementById('list-view').click();document.getElementById('sort').click();document.querySelector('button[value="opened"]').click()`);
  assert.equal(await run("return document.querySelector('time').textContent"),'Not opened');
  await run(`document.querySelector('[data-id="'+arguments[0]+'"] a').click()`,a);
  await until(()=>store.lastOpened(a)>0,'reading history');
  await until(()=>run('return !!ui&&!document.querySelector(".library")'),'opened');
  await run('ui.querySelector(".brand").click()');
  const order=()=>run("return [...document.querySelectorAll('#artifacts li')].map(x=>x.dataset.id)");
  await until(()=>run(`return document.querySelector('li:nth-child(2) time')?.textContent==='Just now'`),'return refreshed ordering');
  assert.deepEqual(await order(),[pin,a,b]);
  assert.deepEqual(store.readMeta(a),before);assert.deepEqual(store.libraryStamps(),stamps);
  await open(serverUrl(info,b));await until(()=>store.lastOpened(b)>store.lastOpened(a),'direct open');
  await open(serverUrl(info));assert.deepEqual(await order(),[pin,b,a]);
  assert.equal(await run("return document.getElementById('list-view').getAttribute('aria-pressed')"),'true');
  assert.deepEqual(await run(`const today=new Date();today.setHours(12,0,0,0);const times=[+today-720000,+today-86400000,+today-86400000*5];
    const Original=Date;window.Date=class extends Original{constructor(...args){super(...(args.length?args:[+today]))}};
    [...document.querySelectorAll('li')].forEach((item,i)=>item.dataset.opened=times[i]);
    document.getElementById('sort').click();document.querySelector('button[value="opened"]').click();window.Date=Original;
    return [...document.querySelectorAll('time')].map((el,i)=>i<2?el.textContent:el.textContent!=='Yesterday'&&el.title.startsWith('Opened '))`),['12 min ago','Yesterday',true]);
});

test('layout switches animate just the results and preserve previews, including on reversal and reduced motion',{skip,timeout:30000},async t=>{
  const {store,publish}=library(t);for(let i=1;i<=6;i++)publish(`Card ${i}`,'one');
  const {open,run,cdp}=await browser(t);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1150,height:900,deviceScaleFactor:1,mobile:false});
  await open(serverUrl(await store.ensureServer()));
  await until(()=>run('return [...document.images].every(i=>i.naturalWidth)'),'covers decoded');
  await run(`window.imagesBefore=[...document.images];window.layouts=[];addEventListener('animationstart',e=>{if(e.animationName.startsWith('layout-'))layouts.push(e.animationName)})`);
  const click=async id=>{
    const {x,y}=await run(`const r=document.getElementById(arguments[0]+'-view').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}`,id);
    for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,button:'left',x,y,clickCount:1});
  };
  const settled=view=>until(()=>run(`return !!document.querySelector('.library[data-view="'+arguments[0]+'"]:not([data-switch])')`,view),view+' layout');
  await click('list');await settled('list');
  if(await run('return !!document.startViewTransition'))assert.deepEqual(await run('return layouts.sort()'),['layout-in','layout-out']);
  await click('grid');
  await until(()=>run(`return document.getElementById('grid-view').getAttribute('aria-pressed')==='true'`),'switch has started');
  await click('list');await settled('list');
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await run('layouts.length=0');await click('grid');await settled('grid');
  assert.deepEqual(await run(`return [layouts,imagesBefore.every(i=>i.isConnected&&i.naturalWidth),document.getElementById('grid-view').getAttribute('aria-pressed')]`),[[],true,'true']);
});

test('a management error stays visible over a long gallery, names the card, and can be dismissed',{skip,timeout:30000},async t=>{
  const {store,publish}=library(t);for(let i=1;i<=22;i++)publish(`Card ${i}`,'one');
  const {run,open}=await browser(t);await open(serverUrl(await store.ensureServer()));
  await run(`const real=fetch;window.fetch=(url,...rest)=>String(url).endsWith('/_pin')?Promise.resolve(new Response('',{status:503})):real(url,...rest);
    const first=document.querySelector('li');window.nameOfCard=first.querySelector('.artifact-title').textContent;first.querySelector('summary').click();first.querySelector('.pin-action').click()`);
  await until(()=>run("return document.getElementById('status').textContent.includes('503')"),'pin error');
  assert.equal(await run(`const el=document.getElementById('status'),r=el.getBoundingClientRect();return r.top>0&&r.bottom<=innerHeight&&el.textContent.includes(nameOfCard)&&scrollY===0&&document.body.scrollHeight>innerHeight*2`),true);
  assert.equal(await run(`const el=document.getElementById('status');el.querySelector('button').click();return el.offsetHeight`),0);
});

test('only an activated gallery or viewer chat action focuses the exact local Pi pane',{skip,timeout:30000},async t=>{
  const {dir,store,publish}=library(t),{open,run,cdp}=await browser(t);
  const block='block:aaaaaaaa-0000-0000-0000-000000000005',log=join(dir,'calls');
  const id=publish('Owned','app',{session:'the-owner'});publish('Imported','');
  writeFileSync(join(dir,'rex'),`#!/bin/sh\nprintf '%s\\n' "$*" >> "$HOME/calls"\n`,{mode:0o700});
  const original=process.env;
  let info,dispose;
  try {
    process.env={HOME:dir,PATH:dir,REX_BLOCK:block,REX_SERVER:'unix:///tmp/stub.sock'};
    dispose=registerChat(dir,'the-owner');info=await store.ensureServer();
  } finally {process.env=original;}
  t.after(dispose);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:900,deviceScaleFactor:1,mobile:false});
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await open(serverUrl(info));
  assert.equal(await run(`return fetch('/a/'+arguments[0]+'/_open-chat',{method:'POST'}).then(r=>r.status)`,id),403);
  assert.equal(await run("return document.querySelectorAll('.chat-action:not([hidden])').length"),1);
  assert.equal(existsSync(log),false);
  const click=async code=>{
    const {x,y}=await run(`const r=(${code}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
    for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,button:'left',x,y,clickCount:1});
  };
  await run(`window.card=document.querySelector('[data-chat]');card.querySelector('summary').click()`);
  await until(()=>run(`return card.querySelector('details').style.getPropertyValue('--menu-height')`),'card menu');
  await click(`card.querySelector('.chat-action')`);
  await until(()=>run(`return !document.querySelector('body>iframe')`),'gallery response');
  assert.equal(await run(`return document.getElementById('status').textContent`),'');
  const line=`--autostart=false focus -s ${block} -- ${block}\n`;
  assert.equal(readFileSync(log,'utf8'),line);
  await run("card.querySelector('a').click()");await until(()=>run(`return !!ui && !document.querySelector('.library')`),'viewer');
  await run("$('title').click()");await until(()=>run(`return $('open-chat').offsetWidth>0`),'viewer menu');
  await click(`$('open-chat')`);
  await until(()=>readFileSync(log,'utf8')===line+line,'viewer action');
  dispose();await run("$('title').click()");await click(`$('open-chat')`);
  await until(()=>run(`return !$('toast').hidden && $('toast').textContent.includes('not available')`),'missing local session');
});
