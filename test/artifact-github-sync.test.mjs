import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LibrarySync} from '../extensions/artifact/github-sync.ts';
import {Store,serverUrl} from '../extensions/artifact/store.ts';
import {browser,skip,until} from './artifact-browser.mjs';

const git=(...args)=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@localhost','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8'}).trim();
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'artifact-github-')),remote=join(dir,'remote.git'),seed=join(dir,'seed');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  git('init','--quiet','--bare','-b','main',remote);git('init','--quiet','-b','main',seed);
  writeFileSync(join(seed,'README.md'),'Preserve me');git('-C',seed,'add','README.md');git('-C',seed,'commit','--quiet','-m','Initialize');git('-C',seed,'push','--quiet',remote,'main');
  const a=new Store(join(dir,'A')),b=new Store(join(dir,'B'));a.root(true);b.root(true);
  const client=s=>new LibrarySync(s,'test/library',async()=>({url:remote,branch:'main'}));
  const content=(store,id)=>store.readFile(id,undefined,'content.md').toString();
  const make=()=>{const id=a.create({title:'Field notes',kind:'document',cwd:dir});a.addVersion(id,[{path:'content.md',bytes:Buffer.from('First draft')},{path:'images/cover.png',bytes:Buffer.from([0,1,255])}],{session:'SECRET_SESSION',sessionFile:'/secret/path',network:true,live:[{name:'machine only',source:{command:'DO_NOT_UPLOAD'}}]});return id};
  const show=(path,ref='main')=>git('--git-dir',remote,'show',`${ref}:${path}`);
  return {a,b,client,make,content,remote,dir,show};
}
const sync=async c=>{const s=await c.sync();assert.equal(s.state,'synced',s.message)};
test('two durable stores use a real Git branch; offline changes, concurrent edits and deletes are safe',async t=>{
  const {a,b,client,make,content,remote,dir,show}=fixture(t),left=client(a),right=client(b),id=make();
  a.dataSet(id,'zoom',2);await sync(left);await sync(right);
  assert.equal(content(b,id),'First draft');assert.equal(b.dataGet(id,'zoom'),2);assert.equal(b.readMeta(id).session,null);
  assert.deepEqual(b.readMeta(id).capabilities,{network:false,live:[]});
  const files=git('--git-dir',remote,'ls-tree','-r','--name-only','main').split('\n');
  assert.deepEqual(files,['README.md',...['card.json','data.json','files/content.md','files/images/cover.png'].map(p=>`pi-artifacts-v1/${id}/${p}`)]);
  assert.doesNotMatch(show(`pi-artifacts-v1/${id}/card.json`),/SECRET|session|command|cwd|capabilities/);
  assert.equal(show('README.md'),'Preserve me');
  const edit=(s,id,text)=>s.editFile(id,s.readMeta(id).current,'content.md',Buffer.from(text));
  edit(a,id,'On A');edit(b,id,'On B');await sync(left);await sync(right);await sync(left);
  const recovered=b.list().find(m=>m.id!==id);assert.match(recovered.title,/recovered copy/);
  assert.equal(content(a,id),'On A');assert.equal(content(b,id),'On A');assert.equal(content(a,recovered.id),'On B');
  b.renameArtifact(id,'Renamed');b.setPinned(id,true);await sync(right);await sync(left);
  assert.equal(a.readMeta(id).title,'Renamed');assert.ok(a.readMeta(id).pinned);
  const offline=join(dir,'disconnected');renameSync(remote,offline);
  edit(b,id,'Last offline edit');assert.equal((await right.sync()).state,'unavailable');assert.equal(content(b,id),'Last offline edit');
  renameSync(offline,remote);a.delete(id);await sync(left);await sync(client(b));await sync(left);
  for(const store of [a,b]){assert.ok(!store.list().some(m=>m.id===id));assert.deepEqual(store.list().map(m=>content(store,m.id)).sort(),['Last offline edit','On B']);}
  assert.ok(!git('--git-dir',remote,'ls-tree','--name-only','main:pi-artifacts-v1').includes(id));
  const head=git('--git-dir',remote,'rev-parse','main');await sync(client(b));assert.equal(git('--git-dir',remote,'rev-parse','main'),head);
});

test('an empty private repo can receive its first commit, and a rejected concurrent push is retried without losing either edit',async t=>{
  const {a,b,dir,make}=fixture(t),remote=join(dir,'empty.git');git('init','--quiet','--bare','-b','main',remote);
  let empty=true;const client=s=>new LibrarySync(s,'test/empty',async()=>({url:remote,branch:'main',empty}));
  const id=make(),left=client(a),right=client(b);await sync(left);empty=false;await sync(right);
  a.renameArtifact(id,'Left');b.renameArtifact(id,'Right');await Promise.all([left.sync(),right.sync()]);
  await sync(left);await sync(right);await sync(left);
  const labels=s=>s.list().map(m=>m.title.replace(' (recovered copy)','')).sort();
  assert.deepEqual(labels(a),['Left','Right']);assert.deepEqual(labels(b),labels(a));
});

test('losing a local cache restores the library rather than publishing a mass delete',async t=>{
  const {a,b,client,make,content,remote}=fixture(t),id=make();await sync(client(a));await sync(client(b));
  const before=git('--git-dir',remote,'rev-parse','main');rmSync(b.root(),{recursive:true});
  await sync(client(b));assert.equal(content(b,id),'First draft');assert.equal(git('--git-dir',remote,'rev-parse','main'),before);
});

test('local delete versus remote edit keeps the edited copy; concurrent local mutation is never overwritten',async t=>{
  const {a,b,client,make,content}=fixture(t),left=client(a),right=client(b),id=make();await sync(left);await sync(right);
  b.delete(id);a.editFile(id,1,'content.md',Buffer.from('Remote edit'));await sync(left);await sync(right);await sync(left);
  const [copy]=a.list();assert.notEqual(copy.id,id);assert.equal(content(b,copy.id),'Remote edit');
  a.renameArtifact(copy.id,'Changed on A');await sync(left);
  const apply=b.applyLibrarySnapshot.bind(b);b.applyLibrarySnapshot=(...args)=>{b.applyLibrarySnapshot=apply;b.renameArtifact(copy.id,'New local edit');return apply(...args)};
  assert.equal((await right.sync()).state,'unavailable');assert.equal(b.readMeta(copy.id).title,'New local edit');
  await sync(right);assert.equal(b.list().length,2);assert.ok(b.list().some(m=>m.title==='New local edit (recovered copy)'));
});

test('gallery checks on open, pushes local edits automatically, pulls manually and falls back offline', {skip,timeout:60000},async t=>{
  const {a,b,client,make,remote,dir}=fixture(t),left=client(a),id=make();await sync(left);
  // No GitHub requests or credentials: Git can ONLY talk to this local bare repository.
  const bin=join(dir,'bin'),config=join(dir,'gitconfig'),gh=join(bin,'gh'),visibility=join(dir,'visibility');mkdirSync(bin);
  writeFileSync(visibility,'PRIVATE');writeFileSync(gh,`#!/bin/sh\nprintf '{"visibility":"%s","defaultBranchRef":{"name":"main"}}' "$(head -1 '${visibility}')"\n`,{mode:0o700});
  git('config','--file',config,`url.${remote}.insteadOf`,'https://github.com/test/library.git');
  const vars={PATH:bin+':'+process.env.PATH,GIT_CONFIG_GLOBAL:config,GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'},old={};
  writeFileSync(join(b.agentDir,'artifact-github.json'),'{"repo":"test/library"}');
  for(const [k,v] of Object.entries(vars)){old[k]=process.env[k];process.env[k]=v;}
  let info;try{info=await b.ensureServer()}finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
  t.after(()=>b.stopServer());const app=await browser(t),url=serverUrl(info);
  const syncURL=new URL('/_library-sync',url);assert.equal((await fetch(syncURL)).status,403);
  await app.open(url);await until(()=>app.run("return document.querySelector('#sync-label')?.textContent==='Synced'"),'initial checked status');
  assert.equal(await app.run("return document.querySelector('.artifact-title')?.textContent"),'Field notes');
  await app.run("document.querySelector('#library-sync summary').click()");assert.equal(await app.run("return document.querySelector('#sync-repo').href"),'https://github.com/test/library');
  a.renameArtifact(id,'From laptop');await sync(left);await app.run("document.querySelector('#sync-pull').click()");
  await until(()=>app.run("return document.querySelector('.artifact-title')?.textContent==='From laptop'"),'pull now updates the cards');
  b.renameArtifact(id,'From desktop');await until(()=>readCard()==='From desktop','automatic background push');
  function readCard(){return JSON.parse(git('--git-dir',remote,'show',`main:pi-artifacts-v1/${id}/card.json`)).title;}
  await sync(left);a.setPinned(id,true);await sync(left);await app.open(serverUrl(info,id));assert.ok(b.readMeta(id).pinned,'direct navigation also checks');
  writeFileSync(visibility,'PUBLIC');await app.open(url);await until(()=>app.run("return document.querySelector('#sync-label')?.textContent==='Local copy'"),'non-private target refused');
  assert.match(await app.run("return document.querySelector('#sync-message').textContent"),/not private/);
  writeFileSync(visibility,'PRIVATE');renameSync(remote,remote+'.down');await app.open(url);
  await until(()=>app.run("return document.querySelector('#sync-label')?.textContent==='Local copy'"),'offline label');assert.ok(await app.run("return !!document.querySelector('.artifact-title')"));
});
