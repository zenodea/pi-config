// A real workspace and store; the browser test is optional where Chromium isn't installed.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {browser, skip, until} from './artifact-browser.mjs';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

const html = readFileSync(new URL('./fixtures/artifacts/canvas-editor/boards/launch.html', import.meta.url), 'utf8');
const file = (path, text) => ({path, bytes: Buffer.from(text)});

test('workspace flushes source edits before management and rebinds loaded boards', {skip, timeout: 45000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-shell-test-')), store = new Store(dir);
  t.after(async () => { await store.stopServer(); rmSync(dir, {recursive: true, force: true}); });
  const info = await store.ensureServer();
  const {open, run, cdp} = await browser(t);
  const type = async (nested, text) => {
    await until(() => run(`
      const node = (arguments[0] ? board?.contentDocument : inner)?.getElementById('title');
      if (!node) return false;
      node.click(); node.dispatchEvent(new MouseEvent('dblclick', {bubbles: true}));
      if (!node.isContentEditable) return false;
      node.textContent = arguments[1]; node.dispatchEvent(new InputEvent('input', {bubbles: true})); return true;
    `, nested, text), 'element ready for typing');
  };
  await t.test('direct HTML: duplicate, rename and restore flush pending source edits', async () => {
    const id = store.create({title: 'Draft', cwd: dir});
    store.addVersion(id, [file('index.html', html)]);
    for (const [action, text] of [['duplicate', 'Copied title'], ['rename', 'Renamed title']]) {
      await open(serverUrl(info, id));
      await run("$('edit').click()"); await type(false, text);
      await run("window.renameStage=$('stage'); window.prompt = () => 'Renamed'; $(arguments[0]).click()", action);
      if (action === 'duplicate') {
        await until(() => store.list().length === 2, 'artifact duplicated');
        const copy = store.list().find(item => item.id !== id);
        assert.equal(String(store.readFile(copy.id, undefined, 'index.html')), html.replace('Launch &amp; learn', text));
      } else {
        await until(() => run("return $('title').textContent === 'Renamed' && window.pi.artifact.title === 'Renamed'"), 'renamed in place');
        assert.equal(await run("return window.renameStage === $('stage')"),true);
        assert.equal(store.readMeta(id).title,'Renamed');
      }
      assert.equal(String(store.readFile(id, undefined, 'index.html')), html.replace('Launch &amp; learn', text));
    }
    await open(serverUrl(info, id));
    await run("$('edit').click()"); await type(false, 'Before restore');
    await until(() => run("return !!$('versions').querySelector('[data-version=\"1\"]')"), 'history loaded');
    await run("$('versions').querySelector('[data-version=\"1\"]').click()");
    await until(() => run("return location.pathname.endsWith('/v/1/') && !!$('restore-actions') && !$('restore-actions').hidden"), 'opened read-only version directly');
    await run("window.confirm = () => true; $('restore').click()");
    await until(() => store.listVersions(id).at(-1).label === 'Restored version 1', 'version restored');
    assert.equal(String(store.readFile(id, store.readMeta(id).current - 1, 'index.html')), html.replace('Launch &amp; learn', 'Before restore'));
    assert.equal(String(store.readFile(id, undefined, 'index.html')), html);
  });
  await t.test('existing comments and replies display the local name without rewriting authors', async () => {
    const id = store.create({title:'Names', cwd:dir}); store.addVersion(id, [file('index.html', html)]);
    const {id:cid} = store.addComment(id, 'Keep this title', {board:null, selector:'#title', quote:null, x:null, y:null});
    store.changeComment(id, cid, {reply:{author:'agent', text:'Why?'}});
    store.changeComment(id, cid, {reply:{author:'user', text:'It fits.'}});
    const original = store.readComments(id), settings = join(dir, 'settings.json');
    try {
      for (const name of ['You', 'Avery <Lee> & "Co"']) {
        if (name !== 'You') writeFileSync(settings, JSON.stringify({displayName:name}));
        await open(serverUrl(info,id));
        await until(() => run("return !!$('threads')?.querySelector('.reply')"), 'comment thread loaded');
        assert.deepEqual(await run("return [...$('threads').querySelectorAll('.muted')].map(e=>e.textContent.split(' · ').at(-2))"), [name, 'Pi', name]);
      }
      assert.deepEqual(store.readComments(id), original);
    } finally { rmSync(settings, {force:true}); }
  });
  await t.test('canvas: board removal, reload, comment pins and rebase while typing', async () => {
    const id = store.create({title: 'Boards', kind: 'canvas', cwd: dir});
    const path = 'boards/launch.html', second=file('boards/second.html','<h1>Unflagged alternative</h1><script type="application/json" data-tweaks>{"rings":{"type":"range","max":20,"default":10,"group":"Grain"},"animate":{"type":"boolean"}}</script>');
    const model = {title: 'Boards', pages: [{id: 'one', name: 'One'}, {id: 'two', name: 'Two'}], boards: [{file: path, title: 'Launch', interactive:true, page: 'one', x: 0, y: 0, w: 600, h: 500},{file: second.path, title: 'Second', page: 'one', x: 680, y: 0, w: 600, h: 500}], notes: []};
    store.addVersion(id, [file('content.json', JSON.stringify(model)), file(path, html),second]);
    await open(serverUrl(info, id));
    await until(() => run('return !!board?.contentDocument?.getElementById("title")'), 'nested board loaded');
    // Off-page boards stay connected but hidden, including on an empty page.
    const switchTo = n => run("[...inner.querySelectorAll('button')].find(b => b.textContent === arguments[0]).click()", n);
    await switchTo('2 · Two'); assert.equal(await run('return board.offsetWidth===0 && !inner.querySelector(".canvas-empty").hidden'), true);
    await switchTo('1 · One');
    await until(() => run('return board.offsetWidth && !!board.contentDocument.getElementById("title")'), 'board visible again');
    await run("window.oldDoc = board.contentDocument; board.src = board.src");
    await until(() => run("return oldDoc !== board.contentDocument && !!board.contentDocument?.getElementById('title')"), 'board reloaded');
    await run("$('add-pin').click(); board.contentDocument.getElementById('title').click(); $('comment-input').value = 'Check heading'; $('comment-form').requestSubmit()");
    await run("$('fit').click()");
    await until(() => run("return !!$('marks').querySelector('.pin:not([hidden])')"), 'pin anchored inside the board');
    assert.equal(store.readComments(id).comments[0].anchor.board, path);
    // Play belongs to the clicked board, even when a different, interactive board is selected.
    await run("$('close-comments').click(); inner.querySelector('.canvas-board-name').click()");
    assert.equal(await run("return inner.querySelector('.canvas-properties[aria-label=\"Selection actions\"]').hidden && !inner.querySelector('.canvas-pages [aria-label^=Play]')"),true);
    await run("inner.querySelector('button[aria-label=\"Play Second\"]').click()");
    await until(() => run("return inner.querySelector('#content > iframe.canvas-play-frame')?.srcdoc.includes('Unflagged alternative')"), 'clicked artboard opened');
    assert.equal(await run("const title = board.contentDocument.getElementById('title'); title.click(); title.dispatchEvent(new MouseEvent('dblclick', {bubbles:true})); return inner.defaultView.piCanvas.state.playing && !title.isContentEditable"), true);
    await run("inner.querySelector('.canvas-player-bar button').click()");
    assert.equal(await run("return !inner.defaultView.piCanvas.state.playing && inner.activeElement.getAttribute('aria-label')==='Play Second'"),true);
    await run("$('tweaks').click()");
    await until(() => run("return !!$('tweaks-fields').querySelector('input[type=range]')"),'tweak rows loaded');
    assert.deepEqual(await run(`const panel=$('tweaks-fields'), slider=panel.querySelector('input[type=range]');
      slider.value=15;slider.dispatchEvent(new Event('input',{bubbles:true}));panel.querySelectorAll('input[type=radio]')[1].click();
      return [panel.querySelector('summary').textContent,panel.querySelector('.tweak-value').textContent,panel.querySelector('.tweak-range').style.getPropertyValue('--fill')]`),['Grain','15','75%']);
    await run("$('close-tweaks').click();return inner.defaultView.piCanvas.flush()");
    assert.deepEqual(JSON.parse(store.readFile(id,undefined,'content.json')).boards[1].tweaks,{rings:15,animate:true});
    await type(true, 'Nested edit');
    const agent = html.replace('Q4 proof of concept', 'Agent caption');
    store.addVersion(id, [file('content.json', JSON.stringify(model)), file(path, agent),second]);
    await until(() => run("return board?.contentDocument?.getElementById('caption')?.textContent === 'Agent caption'"), 'rebase on newer board source');
    await run("$('duplicate').click()");
    await until(() => store.list().filter(item => item.kind === 'canvas').length === 2, 'canvas duplicated');
    const copy = store.list().find(item => item.kind === 'canvas' && item.id !== id);
    assert.equal(String(store.readFile(copy.id, undefined, path)), agent.replace('Launch &amp; learn', 'Nested edit'));

    const direct = new URL(serverUrl(info, id)); direct.pathname += path;
    await open(direct.href);
    await run("$('edit').click()"); await type(false, 'Direct board edit');
    await run("ui.querySelector('.brand').click()");
    await until(() => String(store.readFile(id, undefined, path)) === agent.replace('Launch &amp; learn', 'Direct board edit'), 'saved before returning to gallery');
    direct.pathname = `/a/${id}/v/1/${path}`; await open(direct.href);
    assert.equal(await run("return $('edit').hidden && !ui.querySelector('.pi-editor-overlay')"), true);
  });
  await t.test('a focused annotation pauses hover previews until Enter or Escape, without sending', async () => {
    const id=store.create({title:'Picking',cwd:dir,session:'review-owner'});
    store.addVersion(id,[file('index.html','<h1 id="first">Title</h1><p id="next" style="margin-top:120px">Caption</p>')]);
    await open(serverUrl(info,id));await until(()=>run("return !!inner?.getElementById('next')"),'targets loaded');
    await run("$('annotate').click()");await until(()=>run("return $('annotate').getAttribute('aria-pressed')==='true'"),'review enabled');
    const hover=async id=>{const point=await run("const r=inner.getElementById(arguments[0]).getBoundingClientRect(),f=ui.querySelector('iframe').getBoundingClientRect();return {x:f.x+r.x+5,y:f.y+r.y+5}",id);await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...point});};
    const preview=()=>run("return getComputedStyle(ui.querySelector('.review-pick')).visibility");
    const key=async(key,code,modifiers=0)=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode:code,modifiers,...(type==='keyDown' && key==='Enter'?{text:'\r'}:{})});};
    await hover('first');await until(async()=>await preview()==='visible','first hover preview');
    await run("inner.getElementById('first').click()");await cdp('Input.insertText',{text:'Title note'});
    await hover('next');await key('ArrowLeft',37);
    assert.deepEqual(await run("return [ui.activeElement.selectionStart,ui.activeElement.value,ui.querySelectorAll('.review-tag').length]"),[9,'Title note',1]);
    assert.equal(await preview(),'hidden');
    await key('Enter',13,8); // Shift+Enter is still a newline.
    assert.equal(await run("return ui.activeElement.value"),'Title not\ne');
    for(const [name,code] of [['Enter',13],['Escape',27]]) {
      await key(name,code);await until(async()=>await preview()==='visible','picking resumes on '+name);
      assert.equal(await run("return ui.activeElement===$('annotate') && $('annotate').getAttribute('aria-pressed')==='true'"),true);
      const notes=await run("return JSON.parse(sessionStorage.getItem('pi:review:'+arguments[0])).notes",id);
      assert.deepEqual(notes.map(n=>[n.anchor.selector,n.text]),[['#first','Title not\ne']]);
      if(name==='Enter') {await run("ui.querySelector('.review-tag textarea').focus()");assert.equal(await preview(),'hidden');}
    }
    assert.equal(store.readInbox(id).length,0);assert.equal(store.readComments(id).comments.length,0);
  });
  await t.test('review drafts survive reload and a failed send; a canvas batch keeps its exact targets', async () => {
    const id = store.create({title:'Draft review', cwd:dir, kind:'canvas', session:'review-owner'});
    const path = 'boards/test.html', model = {title:'Review',pages:[{id:'main',name:'Main'}],boards:[{file:path,title:'Landing',page:'main',x:0,y:0,w:600,h:400}],notes:[]};
    store.addVersion(id, [file('content.json', JSON.stringify(model)), file(path, html)], {session:'review-owner'});
    const visit = async () => { await open(serverUrl(info,id)); await until(() => run('return !!board?.contentDocument?.getElementById("title")'), 'review board loaded'); };
    await visit();
    await run("$('annotate').click()");
    await until(() => run("return $('annotate').getAttribute('aria-pressed') === 'true'"), 'review enabled');
    assert.equal(await run("return ui.querySelector('.review-send').hidden"),true);
    for (const [target, text] of [['title','Tighten heading'],['caption','Explain the date']]) {
      assert.equal(await run(`board.contentDocument.getElementById(arguments[0]).click();
        return ui.activeElement?.matches('.review-tag textarea') && document.execCommand('insertText',false,arguments[1])`, target, text),true, 'first click opens a typing caret');
    }
    assert.equal(store.readComments(id).comments.length,0);
    assert.equal(store.readInbox(id).length,0);
    // Mimic a previous owner: restoring and editing must not prompt until the send action.
    await run("const k = 'pi:review:' + arguments[0], d = JSON.parse(sessionStorage.getItem(k)); d.owner = 'old-owner'; sessionStorage.setItem(k,JSON.stringify(d))",id);
    await visit();
    await run("window.confirms = []; window.confirm = s => { confirms.push(s); return confirms.length > 1; }; $('annotate').click()");
    await until(() => run("return ui.querySelectorAll('.review-tag textarea').length === 2"), 'both draft labels restored');
    assert.equal(await run(`const f = ui.querySelector('.review-tag textarea'); f.focus(); f.setSelectionRange(8,8);
      document.execCommand('insertText',false,'this '); return f.value`),'Tighten this heading');
    assert.equal(await run('return confirms.length'),0);
    await run("ui.querySelector('.review-send').click()");
    assert.equal(await run('return confirms.length'),1);
    assert.equal(store.readComments(id).comments.length,0,'cancelled confirmation does not send');
    await run(`const fetch0 = window.fetch; window.batchIds = []; window.fetch = (...args) => {
      if (String(args[0]).endsWith('_comments/batch')) { batchIds.push(JSON.parse(args[1].body).batchId);
        if (batchIds.length === 1) return Promise.resolve(new Response('', {status:503})); } return fetch0(...args); };
      ui.querySelector('.review-send').click()`);
    await until(() => run("return $('toast').textContent.includes('Your notes are still here.')"), 'delivery error shown');
    assert.equal(store.readComments(id).comments.length,0);
    await run("ui.querySelector('.review-send').click()");
    await until(() => store.readComments(id).comments.length === 2,'both annotations sent');
    assert.deepEqual(store.readComments(id).comments.map(n => [n.anchor.board,n.anchor.selector,n.text]),[[path,'#title','Tighten this heading'],[path,'#caption','Explain the date']]);
    await until(() => run("return ui.querySelector('.review-send').hidden"), 'draft cleared after delivery');
    assert.equal(await run('return batchIds.length === 2 && batchIds[0] === batchIds[1]'),true,'retry reuses the same batch');
    assert.equal(store.readMeta(id).current,1,'review never edits the canvas source');
  });
  await t.test('graph uses the shared header, zooms its board and flushes edits before navigation', async () => {
    const id = store.create({title:'Routes', kind:'graph', cwd:dir});
    store.addVersion(id, [file('content.json', JSON.stringify({title:'Routes', nodes:[{id:'n1', text:'Creek', x:0,y:0}],edges:[]}))]);
    await open(serverUrl(info,id));
    await until(() => run(`return !!inner?.querySelector('#board [data-id="n1"]')`), 'graph loaded');
    assert.equal(await run(`return $('title').textContent === 'Routes' && !inner.querySelector('header') && !ui.querySelector('#chat,#focus,#play,#comments-menu')`), true);
    await run(`$('zoom-in').click()`);
    assert.equal(await run(`return $('zoom').value === '120%' && inner.defaultView.piGraph.zoom === 1.2`), true);
    await run(`const f=inner.querySelector('#ask'); f.value='Check the route'; f.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    await until(() => store.readChat(id).some(line => line.text === 'Check the route'), 'board chat still sends');
    await run(`const svg=inner.querySelector('#board'); for(const type of ['pointerdown','pointerup','pointerdown','pointerup']) { const e=new PointerEvent(type,{bubbles:true,button:0,clientX:32,clientY:32}); svg.setPointerCapture=()=>{}; svg.dispatchEvent(e); } const field=inner.querySelector('.edit'); field.value='Ridge'; $('duplicate').click()`);
    await until(() => store.list().filter(m=>m.kind==='graph').length === 2, 'graph duplicated');
    const copy = store.list().find(m => m.kind === 'graph' && m.id !== id);
    assert.ok(JSON.parse(store.readFile(copy.id,undefined,'content.json')).nodes.some(n=>n.text==='Ridge'));
  });
  await t.test('library search opens a document with reachable editing tools', async () => {
    const title = 'Reading layout', id = store.create({title, kind: 'document', cwd: dir});
    store.addVersion(id, [file('content.md', '# Decision\n\nUse the creek trail.\n\n## Walk times\n')]);
    await open(serverUrl(info));
    const search = value => run("const field = document.getElementById('search'); field.value = arguments[0]; field.dispatchEvent(new Event('input')); return document.querySelectorAll('li:not([hidden])').length", value);
    assert.equal(await search('no such title'), 0);
    assert.equal(await search(title), 1);
    assert.equal(await run("return document.querySelector('li:not([hidden]) .kind').getAttribute('aria-label')"), 'document');
    await until(() => run("return document.querySelector('li:not([hidden]) .preview img').naturalWidth > 0"), 'card preview loaded');
    assert.equal(await run("const badge=document.querySelector('li:not([hidden]) .kind'); badge.focus(); const tip=badge.querySelector('.tip'); return tip.offsetWidth>badge.offsetWidth && tip.offsetHeight<32"), true);
    await run("document.querySelector('li:not([hidden]) a.title').click()");
    await until(() => run('return !!inner?.querySelector(".prose h1")'), 'document loaded');
    assert.deepEqual(await run("return ['annotate','tweaks'].map(id=>[$(id).getAttribute('aria-label'),$(id).textContent.trim(),!!$(id).querySelector('svg[aria-hidden=true]')])"), [['Annotate','',true],['Tweaks','',true]]);
    assert.equal(await run("return inner.querySelector('.doc-options').open"), false);
    await run("inner.querySelector('.doc-options > summary').click(); inner.defaultView.prompt = () => 'Notes'; [...inner.querySelectorAll('.doc-tab-tools button')].find(b => b.textContent === '+ Tab').click()");
    await until(() => run("return inner.querySelector('.doc-tabs [aria-current=page]')?.textContent === 'Notes'"), 'new tab selected');
    assert.equal(await run("return !inner.querySelector('.doc-tabs').hidden && inner.querySelector('.toc').hidden"), true);
  });
});
