// Keep the decoded library, its controls and their handlers while a viewer is open.
const root=document.documentElement, libraryStyle=document.getElementById('gallery-style'), baseStyle=document.querySelector('link[href="/_base.css"]');
let openingJob,lastLink,lastY=0;
function viewerScript(src,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=reject;
    signal.addEventListener('abort',()=>{s.remove();reject(signal.reason)},{once:true});document.head.append(s)});
}
async function openCard(link,url=new URL(link.href),traverse=false){
  if(root.dataset.opening==='failed'){location.assign(url);return;}
  if(openingJob)return;
  dismiss();
  const job=openingJob=new AbortController(),{signal}=job;
  const spinner=get('card-spinner').content.firstElementChild.cloneNode(true);link?.append(spinner);
  link?.setAttribute('aria-busy','true');root.dataset.opening='';
  lastLink=link;lastY=scrollY;
  let mounted=false,watch,timer;
  try{
    const r=await fetch(url,{headers:{Accept:'text/html'},redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
    if(!r.ok||r.headers.get('x-pi-viewer')!=='workspace')throw Error('Could not open artifact');
    const template=document.createElement('template');template.innerHTML=await r.text();signal.throwIfAborted();
    const fragment=template.content,view=fragment.querySelector('.opening');
    const sheet=fragment.querySelector('link[href="/_shell.css"]');
    const meta=fragment.querySelector('meta[name="pi-artifact"]');
    if(!view||!sheet||!meta)throw Error('Viewer unavailable');
    if(!traverse){history.replaceState({...history.state,library:{search:input.value,kind:kind.value,project:project.value,sort:sort.value,view:gallery.dataset.view,y:lastY}},'');history.pushState(null,'',url);}
    window.piViewerURL=url.href;mounted=true;
    const ready=new Promise(resolve=>{watch=new MutationObserver(()=>{if(root.hasAttribute('data-pi-view-ready')&&root.dataset.piViewReady!=='pending')resolve()});watch.observe(root,{attributes:true,attributeFilter:['data-pi-view-ready']})});
    const styled=new Promise((resolve,reject)=>{sheet.onload=resolve;sheet.onerror=reject});
    sheet.media='print';document.head.append(sheet);document.body.append(view);
    document.head.append(meta);
    const scripts=viewerScript('/_runtime.js',signal).then(()=>viewerScript('/_shell.js',signal));
    await Promise.race([Promise.all([ready,scripts,styled]),new Promise((_,reject)=>{timer=setTimeout(reject,35000);signal.addEventListener('abort',()=>reject(signal.reason),{once:true})})]);
    signal.throwIfAborted();
    // Switch opaque surfaces in one paint. Keep the existing image nodes for the return trip.
    observer?.disconnect();observer=undefined;libraryStyle.media='not all';gallery.remove();
    baseStyle.media='not all';
    root.classList.add('pi-workspace');sheet.media='all';delete root.dataset.opening;
    const viewer=document.querySelector('pi-workspace');viewer.inert=false;window.scrollTo(0,0);
    viewer.shadowRoot.querySelector('.brand')?.focus({preventScroll:true});
  }catch(error){
    if(signal.aborted)return;
    if(mounted)root.dataset.opening='failed';else delete root.dataset.opening;
    const retry=document.createElement('a');retry.href=url;retry.textContent='Open directly';
    notice('Could not open the artifact.',retry);
  }finally{spinner.remove();link?.removeAttribute('aria-busy');watch?.disconnect();clearTimeout(timer);if(openingJob===job&&!mounted)openingJob=null;}
}
window.piLibrary={
  open(url){const path=url.pathname.replace(/^(\/a\/[^/]+\/).*/, '$1');openCard([...grid.querySelectorAll('a.title')].find(a=>a.pathname===path),url,true)},
  restore(){
    openingJob?.abort();openingJob=null;baseStyle.media='all';libraryStyle.media='all';
    for(const item of items)item.classList.remove('arriving','pending');
    if(!gallery.isConnected)document.body.append(gallery);
    window.scrollTo({top:lastY,behavior:'instant'});(lastLink?.isConnected?lastLink:input).focus({preventScroll:true});
    dismiss();refreshLocal().catch(()=>notice('Library updates are unavailable. Your current list is still here.'));
  }
};
