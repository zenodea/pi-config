window.piMountLibrary = () => {
  const gallery = document.querySelector('.library'), get = id => gallery.querySelector('#' + id);
  const grid = get('artifacts'), input = get('search'), status = get('status'), empty = get('empty');
  const kind = get('filter-kind').dataset, project = get('filter-project').dataset, sort = get('sort').dataset, sync = get('library-sync');
  const items = [...grid.children], lifetime = new AbortController(), {signal} = lifetime;
  const motion = matchMedia('(prefers-reduced-motion:no-preference)');
  let observer, requestNo = 0;
  addEventListener('pagehide', e => { if (!e.persisted) lifetime.abort(); }, {signal});
  /*delete-dialog*/
  /*gallery-open*/

  const address = new URL(location.href);
  if (address.searchParams.has('t')) {
    address.searchParams.delete('t');
    history.replaceState(history.state, '', address);
  }
  if (/Mac|iPhone|iPad/i.test(navigator.platform)) get('search-key').textContent = '⌘K';

  function dismiss() { status.replaceChildren(); }
  function notice(message, action) {
    const text = document.createElement('span'), close = document.createElement('button');
    text.textContent = message;
    close.type = 'button'; close.setAttribute('aria-label', 'Dismiss'); close.textContent = '×'; close.onclick = dismiss;
    status.replaceChildren(text);
    if (action) status.append(action);
    status.append(close);
  }
  function coverState(img, state) {
    const box = img.parentElement;
    if (!box?.classList.contains('preview') || box.dataset.media === state) return;
    box.dataset.media = state;
    box.classList.toggle('reveal', state === 'ready' && motion.matches && !root.hasAttribute('data-pi-return') && !gallery.hasAttribute('data-switch'));
  }
  for (const event of ['load','error']) grid.addEventListener(event, e => {
    if (e.target.matches('.preview img')) coverState(e.target, event === 'load' ? 'ready' : 'missing');
  }, true);
  grid.addEventListener('click', e => {
    const link = e.target.closest('a.title');
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || link.target) return;
    e.preventDefault(); openCard(link);
  });

  function stamp(item, now) {
    const time = item.querySelector('time'), opened = sort.value === 'opened';
    const at = new Date(Number(item.dataset[sort.value]));
    if (!Number.isFinite(+at) || (opened && !+at)) {
      time.removeAttribute('datetime'); time.removeAttribute('title');
      time.textContent = opened ? 'Not opened' : 'Unknown date'; return;
    }
    const minutes = Math.max(0, Math.floor((now - at) / 60000));
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    const today = at.toDateString() === now.toDateString();
    const text = today ? (minutes < 1 ? 'Just now' : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`) :
      at.toDateString() === yesterday.toDateString() ? 'Yesterday' :
      at.toLocaleDateString([], {month:'short', day:'numeric', ...(at.getFullYear() !== now.getFullYear() ? {year:'numeric'} : {})});
    if (time.textContent !== text) time.textContent = text;
    const label = opened ? 'Opened' : 'Updated';
    if (time.dateTime !== at.toISOString() || !time.title.startsWith(label)) {
      time.dateTime = at.toISOString();
      time.title = `${label} ${at.toLocaleString([], {dateStyle:'medium', timeStyle:'short'})}`;
    }
  }
  function refreshDates() { const now = new Date(); for (const item of items) stamp(item, now); }
  const clock = setInterval(() => { if (gallery.isConnected && !document.hidden) refreshDates(); }, 60000);
  signal.addEventListener('abort', () => clearInterval(clock), {once:true});

  function describe(item) {
    item.dataset.query = ['.artifact-title','.project','.description'].map(s => item.querySelector(s).textContent)
      .concat(item.dataset.kind).join(' ').toLowerCase();
    item.querySelector('.chat-action').hidden = !item.dataset.chat;
  }
  function initLocal(item) {
    const id = item.dataset.id, title = () => item.querySelector('.artifact-title').textContent, pinned = () => item.dataset.pinned === 'true';
    const summary = item.querySelector('summary'), menu = item.querySelector('.menu'), img = item.querySelector('img');
    item.querySelector('a').href = `/a/${id}/`;
    coverState(img, img.complete && img.isConnected ? (img.naturalWidth ? 'ready' : 'missing') : 'loading');
    let busy = false;
    function button(name, fn) {
      const b = document.createElement('button'); b.textContent = name; menu.append(b);
      b.onclick = async () => {
        item.querySelector('details').open = false; summary.focus({preventScroll:true});
        if (busy) return;
        busy = true; dismiss();
        try { await fn(); } catch (e) { notice(e.message); } finally { busy = false; }
      };
      return b;
    }
    async function change(action, body) {
      const response = await fetch(`/a/${id}/_${action}`, {method:'POST', ...(body ? {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {})}).catch(() => null);
      if (!response?.ok) {
        const verb = action === 'pin' && !body.pinned ? 'unpin' : action;
        const name = title().length > 72 ? title().slice(0,71) + '…' : title();
        throw Error(`Could not ${verb} “${name}” (${response?.status ?? 'library unavailable'}).`);
      }
      try { await refreshLocal(true); } catch { throw Error('The change was saved. Refresh the library before trying again.'); }
    }
    button('Open', () => openCard(item.querySelector('a.title')));
    button('Open Pi chat', () => window.piOpenChat(id)).className = 'chat-action';
    button('Rename', () => { const value = prompt('Artifact name', title())?.trim(); if (value && value !== title()) return change('rename', {title:value}); });
    button('Duplicate', () => change('duplicate'));
    button(pinned() ? 'Unpin' : 'Pin', () => change('pin', {pinned:!pinned()})).className = 'pin-action';
    menu.append(document.createElement('hr'));
    button('Delete', async () => { if (await confirmArtifactDelete(gallery, title())) return change('delete'); }).className = 'danger';
    describe(item);
  }

  // Preserve decoded images, active controls and scroll position on edits, sync and Back.
  async function refreshLocal(cached = false) {
    const ticket = ++requestNo, response = await fetch(cached && !sync.hidden ? '/?cached=1' : '/', {cache:'no-store', signal});
    if (!response.ok) throw Error('Library unavailable');
    const template = document.createElement('template'); template.innerHTML = await response.text();
    if (ticket !== requestNo) return;
    const fresh = template.content.querySelector('#artifacts');
    if (!fresh) throw Error('Library unavailable');
    const local = new Map(items.map(el => [el.dataset.id, el])), focused = document.activeElement, scroll = scrollY;
    for (const row of [...fresh.children]) {
      const id = row.dataset.id, item = local.get(id);
      if (!item || item.dataset.kind !== row.dataset.kind) { initLocal(row); items.push(row); continue; }
      local.delete(id);
      const renamed = item.querySelector('.artifact-title').textContent !== row.querySelector('.artifact-title').textContent;
      if (renamed) item.querySelector('summary').setAttribute('aria-label', row.querySelector('summary').getAttribute('aria-label'));
      if (item.dataset.pinned !== row.dataset.pinned) {
        item.querySelector('.pin')?.remove();
        const pin = row.querySelector('.pin');
        if (pin) item.querySelector('details').before(pin);
        item.querySelector('.pin-action').textContent = pin ? 'Unpin' : 'Pin';
      }
      for (const selector of ['.identity','.context']) {
        const old = item.querySelector(selector), next = row.querySelector(selector);
        if (!old.isEqualNode(next)) old.replaceWith(next);
      }
      if (!row.dataset.chat) delete item.dataset.chat;
      Object.assign(item.dataset, row.dataset); describe(item);
      const img = item.querySelector('img'), src = row.querySelector('img').getAttribute('src');
      if (new URL(img.src).pathname !== src) { coverState(img,'loading'); img.src = src; }
      else if (renamed) img.src = `${src}?nameAt=${row.dataset.updated}`;
    }
    for (const item of local.values()) { observer?.unobserve(item); items.splice(items.indexOf(item),1); item.remove(); }
    projects(project.value); order();
    if (!document.activeElement.closest('.choice[open]')) {
      if (!focused.isConnected || focused.closest('li[hidden]')) input.focus({preventScroll:true});
      else if (document.activeElement !== focused) focused.focus({preventScroll:true});
    }
    if (scrollY !== scroll) window.scrollTo({top:scroll,behavior:'instant'});
  }

  function choose(trigger, value) {
    const menu = trigger.nextElementSibling, buttons = [...menu.querySelectorAll('button')];
    const selected = buttons.find(b => b.value === value) || buttons[0];
    for (const b of buttons) b.setAttribute('aria-checked', String(b === selected));
    trigger.dataset.value = selected.value;
    trigger.querySelector('span').textContent = selected.textContent;
    trigger.setAttribute('aria-label', `${menu.getAttribute('aria-label')}: ${selected.textContent}`);
    trigger.classList.toggle('active', trigger.id !== 'sort' && !!selected.value);
  }
  function options(trigger, entries, value) {
    const menu = trigger.nextElementSibling;
    menu.replaceChildren(...entries.map(([key, label]) => {
      const button = document.createElement('button');
      button.type = 'button'; button.tabIndex = -1; button.setAttribute('role','menuitemradio');
      button.value = key; button.textContent = label;
      if (trigger.id === 'filter-kind') {
        const icon = get('option-icon').content.firstElementChild.cloneNode(true);
        icon.querySelector('use').setAttribute('href', '#kind-' + (key || 'all'));
        button.prepend(icon);
      }
      return button;
    }));
    choose(trigger, value);
    if (trigger.parentElement.open) menu.querySelector('[aria-checked=true]').focus({preventScroll:true});
  }
  function projects(selected) {
    const names = new Map(items.map(item => [item.dataset.project, item.querySelector('.project').textContent]));
    options(get('filter-project'), [['','All projects'], ...[...names].sort((a,b) => a[1].localeCompare(b[1]))], selected);
  }
  for (const details of gallery.querySelectorAll('.choice')) {
    const trigger = details.querySelector('summary'), menu = details.querySelector('.menu');
    let prefix = '', lastKey = 0;
    menu.onclick = e => {
      const button = e.target.closest('button'); if (!button) return;
      choose(trigger, button.value);
      details.open = false; trigger.focus({preventScroll:true});
      if (trigger.id === 'sort') { order(); remember(); } else filter();
    };
    details.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key === 'Tab' && details.open) { details.open = false; trigger.focus({preventScroll:true}); return; }
      if (!details.open && ['ArrowDown','ArrowUp'].includes(e.key)) {
        e.preventDefault(); details.open = true; return;
      }
      if (!details.open) return;
      const buttons = [...menu.querySelectorAll('button')], index = buttons.indexOf(e.target);
      let next;
      if (e.key === 'Home') next = buttons[0];
      else if (e.key === 'End') next = buttons.at(-1);
      else if (e.key === 'ArrowDown') next = buttons[index+1] || buttons[0];
      else if (e.key === 'ArrowUp') next = buttons[index-1] || buttons.at(-1);
      else if (e.key.length === 1 && e.key !== ' ') {
        prefix = (e.timeStamp - lastKey < 600 ? prefix : '') + e.key.toLowerCase(); lastKey = e.timeStamp;
        next = buttons.find(b => b.textContent.toLowerCase().startsWith(prefix));
      } else return;
      e.preventDefault(); next?.focus();
    };
  }
  function filter() {
    const terms = input.value.toLowerCase().trim().split(/\s+/);
    for (const item of items) {
      const data = item.dataset;
      const show = (!kind.value || data.kind === kind.value) && (!project.value || data.project === project.value) && terms.every(term => data.query.includes(term));
      if (item.hidden === show) item.hidden = !show;
    }
    empty.hidden = items.some(item => !item.hidden);
    empty.firstElementChild.textContent = items.length ? 'No matching artifacts.' : 'No artifacts yet. Ask Pi to make one in a chat.';
    get('filter-clear').hidden = !items.length;
  }
  function order() {
    const field = sort.value;
    items.sort(({dataset:a},{dataset:b}) => Number(b.pinned === 'true') - Number(a.pinned === 'true') ||
      b[field] - a[field] || b.updated - a.updated || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let cursor = grid.firstElementChild;
    for (const item of items) {
      if (item === cursor) cursor = item.nextElementSibling;
      else if (grid.moveBefore && item.isConnected) grid.moveBefore(item, cursor);
      else { item.classList.remove('arriving'); grid.insertBefore(item, cursor); }
    }
    filter(); refreshDates();
  }
  function setView(name) {
    gallery.dataset.view = name === 'list' ? 'list' : 'grid';
    for (const view of ['grid','list']) get(view+'-view').setAttribute('aria-pressed', String(gallery.dataset.view === view));
  }
  function remember() {
    try { localStorage.setItem('pi:library-layout', JSON.stringify({view:gallery.dataset.view,sort:sort.value})); } catch {}
  }
  let saved;
  try { saved = JSON.parse(localStorage.getItem('pi:library-layout')); } catch {}
  const previous = history.state?.library;
  setView(previous?.view ?? saved?.view);
  options(get('sort'), [['updated','Last updated'],['opened','Recently opened']], previous?.sort ?? saved?.sort);
  const kinds = ['Canvas','Dashboard','Diagram','Document','Graph','HTML','Slides','Whiteboard'];
  options(get('filter-kind'), [['','All kinds'], ...kinds.map(name => [name.toLowerCase(), name])], previous?.kind);
  for (const item of items) initLocal(item);
  projects(previous?.project);
  input.value = previous?.search ?? '';
  order();
  if (previous) window.scrollTo(0, previous.y);
  let transition;
  for (const view of ['grid','list']) get(view+'-view').onclick = e => {
    if (!transition && gallery.dataset.view === view) return;
    // Don't replay the first-visit stagger when more rows fit in the viewport.
    observer?.disconnect(); observer = undefined;
    for (const item of items) item.classList.remove('pending','arriving');
    const apply = () => { setView(view); remember(); };
    if (transition || !motion.matches || !e.detail || !empty.hidden) {
      transition?.skipTransition(); transition = undefined; delete gallery.dataset.switch;
      apply(); return;
    }
    if (!document.startViewTransition) {
      apply(); grid.animate([{opacity:.4,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:170,easing:'ease-out'}); return;
    }
    gallery.dataset.switch = '';
    const swap = transition = document.startViewTransition(() => { if (transition === swap) apply(); });
    swap.finished.finally(() => { if (transition === swap) { delete gallery.dataset.switch; transition = undefined; } });
  };
  // A viewer in a separate tab can change the reading order without making an edit.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !gallery.isConnected || openingJob) return;
    if (sort.value === 'opened') refreshLocal(true).catch(() => notice('Could not refresh recently opened artifacts.'));
    else refreshDates();
  }, {signal});
  input.oninput = filter;
  get('filter-clear').onclick = () => { input.value = ''; choose(get('filter-kind'),''); choose(get('filter-project'),''); filter(); input.focus(); };

  document.addEventListener('keydown', e => {
    if (!gallery.isConnected || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || root.hasAttribute('data-opening')) return;
    if (e.metaKey || e.ctrlKey) {
      if (e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); input.select(); }
      return;
    }
    if (e.key === 'Escape') {
      const menu = gallery.querySelector('details[open]');
      if (menu) { menu.open = false; menu.querySelector('summary').focus(); }
      else if (status.childNodes.length) dismiss();
      else if (grid.contains(e.target)) input.focus();
      return;
    }
    const search = e.target === input;
    if (!search && !e.target.matches('#artifacts a.title')) return;
    if (search && e.key === 'Enter') { e.preventDefault(); items.find(item => !item.hidden)?.querySelector('a.title').click(); return; }
    if (!['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key) || (search && ['ArrowLeft','ArrowRight'].includes(e.key))) return;
    const results = items.filter(item => !item.hidden);
    if (!results.length) return;
    e.preventDefault();
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const step = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[e.key];
    const index = search ? (step > 0 ? 0 : results.length - 1) : results.indexOf(e.target.closest('li')) + step;
    if (index < 0) input.focus();
    else results[Math.min(index,results.length-1)].querySelector('a.title').focus();
  }, {signal});

  if (!sync.hidden) {
    const pull=get('sync-pull'),repo=get('sync-repo'),caption=get('sync-message');let previous,checking=false;
    async function syncStatus(manual=false){
      if((checking && !manual) || (!manual && !gallery.isConnected))return;
      const ticket=checking=Symbol();if(manual){pull.disabled=true;get('sync-label').textContent='Syncing…';}
      try{
        const res=await fetch('/_library-sync',{method:manual?'POST':'GET',signal});if(!res.ok)throw Error();
        const s=await res.json();if(checking!==ticket)return;sync.dataset.state=s.state;
        const label=({synced:'Synced',syncing:'Syncing…',unavailable:'Local copy',ready:'Not checked',pending:'Pending'})[s.state]||'GitHub';
        get('sync-label').textContent=label;sync.querySelector('summary').setAttribute('aria-label',`GitHub sync: ${label}`);
        caption.textContent=s.state==='synced'&&s.checked?'Last synced '+new Date(s.checked).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):s.message;
        if(s.repo){repo.href=s.repo;repo.hidden=false;}
        if(manual || (previous && s.checked!==previous))await refreshLocal(true);
        previous=s.checked;
      }catch{if(checking===ticket&&!signal.aborted){get('sync-label').textContent='Local copy';caption.textContent='Sync status unavailable.';}}
      finally{if(checking===ticket){checking=false;pull.disabled=false;}}
    }
    pull.onclick=()=>syncStatus(true);sync.addEventListener('toggle',()=>{if(sync.open)syncStatus()});
    const poll=setInterval(()=>{if(!document.hidden)syncStatus()},2500);signal.addEventListener('abort',()=>clearInterval(poll),{once:true});
    void syncStatus();
  }

  if (!root.hasAttribute('data-pi-return') && 'IntersectionObserver' in window && motion.matches) {
    let nextStart = 0;
    observer = new IntersectionObserver(entries => {
      const now = performance.now();
      for (const {target,isIntersecting} of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target); nextStart = Math.max(now,nextStart);
        target.style.setProperty('--enter-delay',`${nextStart-now}ms`);
        target.classList.replace('pending','arriving'); nextStart += gallery.dataset.view === 'list' ? 30 : 65;
      }
    });
    for (const item of items) { item.classList.add('pending'); observer.observe(item); }
  }
  for (const event of ['animationend','animationcancel']) grid.addEventListener(event, e => {
    if (e.animationName === 'row-in') e.target.classList.remove('arriving');
    if (e.animationName === 'cover-sweep') e.target.classList.remove('reveal');
  });
  root.classList.remove('gallery-entering');
  addEventListener('pagereveal', () => {
    if (!root.hasAttribute('data-pi-return')) return;
    observer?.disconnect(); observer = undefined;
    for (const item of items) item.classList.remove('pending','arriving');
  }, {signal});
  const tilt = matchMedia('(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)');
  grid.addEventListener('pointermove', e => {
    const item = e.target.closest('li'); if (gallery.dataset.view !== 'grid' || !tilt.matches || e.pointerType === 'touch' || !item) return;
    const r = item.getBoundingClientRect();
    item.style.setProperty('--rx',`${(.5-(e.clientY-r.top)/r.height)*3.2}deg`);
    item.style.setProperty('--ry',`${((e.clientX-r.left)/r.width-.5)*4}deg`);
  });
  function positionMenu(d) {
    const menu=d.querySelector('.menu'),r=d.getBoundingClientRect(),x=r.left+r.width/2,gap=8;
    const separation=parseFloat(getComputedStyle(d).getPropertyValue('--menu-gap'));
    const below=root.clientHeight-r.bottom-gap-separation,above=r.top-gap-separation,flip=below<menu.scrollHeight+2 && above>below;
    d.classList.toggle('above',flip);
    d.style.setProperty('--menu-height',`${Math.max(1,flip?above:below)}px`);
    const start=d.classList.contains('choice') ? r.left : x-menu.offsetWidth/2;
    const left=Math.max(gap,Math.min(start,root.clientWidth-menu.offsetWidth-gap));
    d.style.setProperty('--menu-left',`${left-r.left}px`);d.style.setProperty('--menu-origin',`${x-left}px`);
  }
  const popups = 'li details[open],.choice[open]';
  gallery.addEventListener('toggle', e => {
    if (!e.target.matches(popups)) return;
    positionMenu(e.target);
    e.target.querySelector('[aria-checked=true]')?.focus();
  }, true);
  for (const event of ['resize','scroll']) window.addEventListener(event, () => {
    const d = gallery.querySelector(popups); if (d) positionMenu(d);
  }, {passive:true,signal});
  for (const event of ['click','focusin']) document.addEventListener(event, e => {
    if (!gallery.isConnected) return;
    for (const menu of gallery.querySelectorAll('details[open]')) if (!menu.contains(e.target)) menu.open = false;
  }, {signal});
};
if (document.currentScript?.isConnected && !window.piLibrary && document.querySelector('main.library:not([hidden])')) window.piMountLibrary();
