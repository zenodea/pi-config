// A warm return needs no network. A direct link has no prior library: prepare one behind
// the still-visible viewer, including the first screen of covers, before switching surfaces.
let returningJob;
async function prepareLibrary(signal){
  const r=await fetch('/',{headers:{Accept:'text/html'},redirect:'error',signal});
  if(!r.ok||r.headers.get('x-pi-viewer')!=='library')throw Error('Library unavailable');
  const template=document.createElement('template');template.innerHTML=await r.text();signal.throwIfAborted();
  const page=template.content.querySelector('.library'), style=template.content.querySelector('#gallery-style');
  if(!page||!style)throw Error('Library unavailable');
  const staged=[style,page];
  signal.addEventListener('abort',()=>staged.forEach(el=>el.remove()),{once:true});
  function load(el){return new Promise((resolve,reject)=>{el.onload=resolve;el.onerror=reject;document.head.append(el)})}
  const resources=[];
  let base=document.querySelector('link[href="/_base.css"]');
  if(!base){base=document.createElement('link');base.rel='stylesheet';base.href='/_base.css';base.media='print';staged.push(base);resources.push(load(base));}
  if(!window.piMountLibrary){const app=document.createElement('script');app.src='/_gallery.js';staged.push(app);resources.push(load(app));}
  page.hidden=true;style.media='not all';document.head.append(style);
  const count=Math.ceil(innerWidth/270)*Math.ceil(innerHeight/180);
  const images=[...page.querySelectorAll('.preview img')].slice(0,count);for(const img of images)img.loading='eager';
  document.body.append(page);
  // A missing or sleeping preview must not strand the user in the viewer. The styled cards
  // and their reserved image space are usable even if a cover hasn't arrived yet.
  let timer;
  try{await Promise.all([...resources,Promise.race([Promise.allSettled(images.map(img=>img.decode())),new Promise(r=>{timer=setTimeout(r,650)})])]);}
  finally{clearTimeout(timer)}
  signal.throwIfAborted();
  return ()=>{base.media=style.media='all';page.hidden=false;window.piMountLibrary();page.querySelector('#search').focus({preventScroll:true})};
}
async function showLibrary({traverse=false,deleted=false}={}){
  if(returningJob)return;
  const job=returningJob=new AbortController(),control=document.querySelector('pi-workspace')?.shadowRoot?.querySelector('.brand');
  control?.setAttribute('aria-busy','true');document.querySelector('#pi-library-error')?.remove();
  let timer;
  try{
    const cold=window.piLibrary?null:await Promise.race([prepareLibrary(job.signal),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Library unavailable')),12000)})]);
    job.signal.throwIfAborted();
    if(!deleted && await window.piLeaveViewer?.flush()===false)throw Error('Finish saving or sending before returning to the library.');
    job.signal.throwIfAborted();
    if(!traverse)history.pushState(null,'','/');
    window.piLeaveViewer?.dispose();
    document.querySelectorAll('body > pi-workspace,body > .opening,link[href="/_shell.css"],meta[name="pi-artifact"]').forEach(el=>el.remove());
    root.classList.remove('pi-workspace');delete root.dataset.opening;delete root.dataset.piViewReady;root.dataset.piReturn='';
    document.title='Pi Artifacts';if(cold)cold();else window.piLibrary.restore();
  }catch(error){
    if(job.signal.aborted)return;
    job.abort();
    const restore=window.piLeaveViewer?.url||window.piViewerURL;
    if(traverse && location.pathname==='/' && restore)history.pushState(null,'',restore);
    const note=document.createElement('p');note.id='pi-library-error';note.setAttribute('role','alert');note.textContent=error?.message?.startsWith('Finish')?error.message:'Could not open the library. Try again.';document.body.append(note);
  }finally{clearTimeout(timer);control?.removeAttribute('aria-busy');if(returningJob===job)returningJob=null;}
}
window.piShowLibrary=showLibrary;
if(location.pathname!=='/')window.piViewerURL=location.pathname+location.hash;
addEventListener('popstate',()=>{
  if(location.pathname==='/'){
    if(root.hasAttribute('data-opening')||!document.querySelector('.library:not([hidden])'))showLibrary({traverse:true});
  }else{
    returningJob?.abort();returningJob=null;
    if(document.querySelector('.library:not([hidden])')&&!root.hasAttribute('data-opening'))window.piLibrary?.open(new URL(location.href));
  }
});
