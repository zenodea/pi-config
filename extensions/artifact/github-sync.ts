/** One repository, one writer per device (the artifact server). Never check out or execute remote files. */
import { isUtf8 } from 'node:buffer';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { KINDS, Store, validateId, validatePath, type LibrarySnapshot, type LibraryCard } from './store.ts';

const exec = promisify(execFile), MB = 1024 * 1024, folder = 'pi-artifacts-v1';
const oid = /^[0-9a-f]{40}$/, repoName = /^[a-zA-Z0-9][\w-]*\/[a-zA-Z0-9][\w.-]*$/;
type Entry = { mode:string; type:string; hash:string; name:string };
type Base = Record<string, { stamp:string; tree:string }>;
type Target = { url:string; branch:string; empty?:boolean };
export type SyncState = { state:'disabled'|'ready'|'syncing'|'synced'|'pending'|'unavailable'; repo:string|null; checked:number|null; message:string };
const record = (v:unknown): v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
function invalid():never { throw Error('The remote library format is not supported. No remote files were run.'); }
function entries(bytes:Buffer): Entry[] {
  if (!isUtf8(bytes)) return invalid();
  return bytes.toString('utf8').split('\0').filter(Boolean).map(line => {
    const m = /^(\d+) (blob|tree|commit) ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
    if (!m) return invalid(); return {mode:m[1],type:m[2],hash:m[3],name:m[4]};
  });
}
function card(value:unknown): LibraryCard {
  if (!record(value) || typeof value.title!=='string' || !KINDS.includes(value.kind as LibraryCard['kind']) || typeof value.pinned!=='boolean'
    || ![value.description,value.icon].every(x=>x===null || typeof x==='string') || ![value.createdAt,value.updatedAt].every(Number.isSafeInteger)) return invalid();
  const {title,description,icon,kind,pinned,createdAt,updatedAt}=value;
  return { title,description,icon,kind,pinned,createdAt,updatedAt } as LibraryCard;
}
function safeFile(name:string) {
  validatePath(name);
  if (name.split('/').some(p=>p.toLowerCase()==='.git') || name.split('/')[0].toLowerCase()==='version.json') return invalid();
}

// Use explicit GitHub HTTPS credentials. No artifacts, access tokens or Git stderr in status messages.
async function github(repo:string):Promise<Target> {
  if (!repoName.test(repo)) throw Error('Set artifact-github.json to a GitHub owner/repo.');
  const {stdout} = await exec('gh',['repo','view',`github.com/${repo}`,'--json','visibility,defaultBranchRef'],{timeout:6000,env:{...process.env,GH_PROMPT_DISABLED:'1'}}).catch(()=>{throw Error('GitHub unavailable. Check your connection and gh auth status.');});
  const info=JSON.parse(stdout);
  if (info.visibility!=='PRIVATE') throw Error('Sync paused: the configured repository is not private.');
  return {url:`https://github.com/${repo}.git`, branch:info.defaultBranchRef?.name || 'main', empty:!info.defaultBranchRef?.name};
}
export function configuredLibrary(store:Store): LibrarySync | undefined {
  const path=join(store.agentDir,'artifact-github.json');
  if (!existsSync(path)) return;
  try {
    const {repo}=JSON.parse(readFileSync(path,'utf8'));
    if (typeof repo==='string' && repoName.test(repo)) return new LibrarySync(store,repo);
  } catch { /* Keep local artifacts available even when configuration is invalid. */ }
  return new LibrarySync(store,'');
}

export class LibrarySync {
  private store:Store; private cache:string; private db:string; private resolve:()=>Promise<Target>;
  private running?:Promise<SyncState>; private nextTry=0; private lastStamps?:string;
  status:SyncState;
  constructor(store:Store,repo:string,resolve=()=>github(repo)) {
    this.store=store; this.resolve=resolve;
    this.cache=join(store.agentDir,'artifact-github-cache',createHash('sha256').update(repo).digest('hex'));
    this.db=join(this.cache,'objects.git');
    this.status={repo:repoName.test(repo)?`https://github.com/${repo}`:null,state:'ready',checked:null,message:'Not checked yet'};
  }
  private git(args:string[],input?:Buffer):Promise<Buffer> {
    return new Promise((resolve,reject)=>{
      const p=spawn('git',['--git-dir',this.db,'-c','core.hooksPath=/dev/null','-c','credential.helper=','-c','credential.https://github.com.helper=!gh auth git-credential','-c','http.followRedirects=false',...args],{
        cwd:this.cache,env:{...process.env,GIT_DIR:this.db,GIT_INDEX_FILE:join(this.cache,'index'),GIT_TERMINAL_PROMPT:'0',GH_PROMPT_DISABLED:'1',GIT_AUTHOR_NAME:'Pi Artifacts',GIT_COMMITTER_NAME:'Pi Artifacts',GIT_AUTHOR_EMAIL:'artifacts@localhost',GIT_COMMITTER_EMAIL:'artifacts@localhost'},stdio:['pipe','pipe','ignore'],timeout:15000,killSignal:'SIGKILL'});
      const chunks:Buffer[]=[];let size=0;
      p.stdout.on('data',(b:Buffer)=>{if ((size+=b.length)>64*MB) p.kill('SIGKILL');else chunks.push(b);});
      p.on('error',()=>reject(Error('Git is unavailable. Check the local Git installation.')));
      p.on('close',code=>code===0 && size<=64*MB?resolve(Buffer.concat(chunks)):reject(Error(`Git ${args[0]} failed. Check connectivity and permissions, then pull again.`)));
      p.stdin.on('error',()=>{});p.stdin.end(input);
    });
  }
  private async hash(args:string[],input?:Buffer) {const h=(await this.git(args,input)).toString().trim();if(!oid.test(h))return invalid();return h;}
  private tree(rows:Entry[]) {return this.hash(['mktree','-z'],Buffer.from(rows.map(e=>`${e.mode} ${e.type} ${e.hash}\t${e.name}\0`).join('')));}
  private async pack(s:LibrarySnapshot) {
    const files=[{path:'card.json',bytes:Buffer.from(JSON.stringify(s.card))},{path:'data.json',bytes:Buffer.from(JSON.stringify(s.data))},...s.files.map(f=>{safeFile(f.path);return {path:`files/${f.path}`,bytes:f.bytes};})];
    if (files[1].bytes.length>16*MB || files.reduce((n,f)=>n+f.bytes.length,0)>256*MB) throw Error('An artifact exceeds the 256 MB sync limit (16 MB for saved page data).');
    await this.git(['read-tree','--empty']); const rows:string[]=[];
    for(const f of files)rows.push(`100644 ${await this.hash(['hash-object','-w','--stdin'],f.bytes)}\t${f.path}\0`);
    await this.git(['update-index','-z','--index-info'],Buffer.from(rows.join('')));return this.hash(['write-tree']);
  }
  private async unpack(tree:string):Promise<LibrarySnapshot> {
    const items=entries(await this.git(['ls-tree','-rz',tree])); let meta:LibraryCard|undefined,data:Record<string,unknown>|undefined;
    const files:LibrarySnapshot['files']=[]; let size=0;
    for(const e of items){
      if(e.mode!=='100644' || e.type!=='blob')return invalid();
      const bytes=await this.git(['cat-file','blob',e.hash]); if((size+=bytes.length)>256*MB)return invalid();
      if(e.name==='card.json')meta=card(JSON.parse(bytes.toString()));
      else if(e.name==='data.json'){const v=JSON.parse(bytes.toString());if(!record(v)||bytes.length>16*MB)return invalid();data=v;}
      else if(e.name.startsWith('files/')){const path=e.name.slice(6);safeFile(path);files.push({path,bytes});}else return invalid();
    }
    if(!meta || !data)return invalid(); return {card:meta,data,files};
  }
  private key(stamps:Map<string,string>) {return JSON.stringify([...stamps].sort());}
  // The extension, graph tool and browser can all write this store from different processes.
  tick() {
    if(this.running || Date.now()<this.nextTry)return;
    try {if (this.key(this.store.libraryStamps())!==this.lastStamps || this.status.state==='unavailable') void this.sync();}
    catch {this.status.state='unavailable';this.status.message='Local library unreadable. Sync paused.';this.nextTry=Date.now()+30000;}
  }
  sync():Promise<SyncState> {
    if(this.running)return this.running;
    this.status.state='syncing';this.status.message='Checking GitHub…';
    this.running=this.run().then(()=>{this.status.checked=Date.now();this.status.state='synced';this.status.message='Up to date';this.nextTry=0;},e=>{
      this.status.state='unavailable';this.status.message=e instanceof SyntaxError?'Invalid library data. Sync paused.':String(e?.message||'Sync failed').slice(0,180);this.nextTry=Date.now()+30000;
    }).then(()=>this.status).finally(()=>{this.running=undefined;});return this.running;
  }
  private async run() {
    const target=await this.resolve();
    mkdirSync(this.cache,{recursive:true,mode:0o700});
    if(!existsSync(join(this.db,'HEAD')))await this.git(['init','--bare',this.db]);
    const statePath=join(this.cache,'base.json');
    const prior=existsSync(statePath)?JSON.parse(readFileSync(statePath,'utf8')):{base:{},head:null};
    if(!record(prior.base) || (prior.head!==null && !oid.test(prior.head)))return invalid();
    const base:Base=prior.base;
    for(const [id,b] of Object.entries(base)){validateId(id);if(!b || typeof b.stamp!=='string' || !oid.test(b.tree))return invalid();}
    let head:string|null=null, root:Entry[]=[];
    await this.git(['check-ref-format',`refs/heads/${target.branch}`]);
    if(!target.empty){await this.git(['fetch','--no-tags',target.url,`refs/heads/${target.branch}`]);head=await this.hash(['rev-parse','FETCH_HEAD^{commit}']);root=entries(await this.git(['ls-tree','-z',head]));}
    if(prior.head && head!==prior.head){if(!head)throw Error('Repository history changed. Sync paused.');await this.git(['merge-base','--is-ancestor',prior.head,head]);}
    const library=root.find(e=>e.name===folder);
    if(library && library.type!=='tree')return invalid();
    const remote=new Map<string,string>();
    for(const e of library?entries(await this.git(['ls-tree','-z',library.hash])):[]){validateId(e.name);if(e.type!=='tree')return invalid();remote.set(e.name,e.hash);}
    const next=new Map(remote), local=this.store.libraryStamps();
    const apply=new Map<string,{stamp:string|null;tree:string|null}>();
    const result:Base={};
    for(const id of new Set([...local.keys(),...remote.keys(),...Object.keys(base)])){
      const stamp=local.get(id)??null,b=base[id],before=b?.tree??null,r=remote.get(id)??null;
      const l=stamp===null?null:stamp===b?.stamp?b.tree:await this.pack(this.store.librarySnapshot(id,stamp));
      let chosen=l;
      if(l===before || (!stamp && !this.store.libraryDeleted(id)))chosen=r;
      else if(r!==before && l!==r){
        // A delete wins the original ID. A competing edit survives under a deterministic new ID,
        // so a retry after a push/crash does not manufacture additional copies.
        const losing=l??r!;chosen=l===null || r===null?null:r;
        const recovered=(await this.unpack(losing));recovered.card.title+=' (recovered copy)';
        const copy=createHash('sha256').update(`${id}/${before}/${losing}`).digest('hex').slice(0,22);
        const tree=await this.pack(recovered);if(next.has(copy) && next.get(copy)!==tree)throw Error('Recovery name collision. Sync paused.');
        next.set(copy,tree);if(!local.has(copy))apply.set(copy,{stamp:null,tree});
      }
      if(chosen)next.set(id,chosen);else next.delete(id);
      if(chosen!==l)apply.set(id,{stamp,tree:chosen});else if(chosen && stamp)result[id]={stamp,tree:chosen};
    }
    // Validate every incoming snapshot before a delete or remote update. Never force-push.
    const incoming=new Map<string,LibrarySnapshot|null>();
    for(const [id,{tree}] of apply)incoming.set(id,tree?await this.unpack(tree):null);
    if(next.size!==remote.size || [...next].some(([k,v])=>remote.get(k)!==v)){
      const treeRow=(name:string,hash:string):Entry=>({mode:'040000',type:'tree',name,hash});
      const items=await this.tree([...next].map(([id,h])=>treeRow(id,h)));
      const tree=await this.tree([...root.filter(e=>e.name!==folder),treeRow(folder,items)]);
      head=await this.hash(['commit-tree',tree,...(head?['-p',head]:[]),'-m','Update artifact library']);
      await this.git(['push',target.url,`${head}:refs/heads/${target.branch}`]);
    }
    if(head)await this.git(['update-ref','refs/pi/library',head]);
    for(const [id,{stamp,tree}] of apply){
      const newStamp=this.store.applyLibrarySnapshot(id,stamp,incoming.get(id)!);
      if(newStamp && tree)result[id]={stamp:newStamp,tree};
    }
    writeFileSync(`${statePath}.tmp`,JSON.stringify({head,base:result}),{mode:0o600});renameSync(`${statePath}.tmp`,statePath);
    for (const id of Object.keys(base)) if(!result[id] && !next.has(id))this.store.forgetLibraryDelete(id);
    this.lastStamps=this.key(new Map(Object.entries(result).map(([id,v])=>[id,v.stamp])));
  }
}
