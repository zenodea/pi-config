import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store, serverUrl} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';

const close = (a,b,tolerance=.001) => Math.abs(a-b) < tolerance;
test('canvas trackpad: precision pan, anchored pinch and native scrolling', {skip, timeout:45000}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'pi-canvas-wheel-')), store = new Store(dir);
  t.after(async()=>{await store.stopServer();rmSync(dir,{recursive:true,force:true});});
  const info = await store.ensureServer(), id = store.create({title:'Camera',kind:'canvas',cwd:dir});
  const file = 'boards/demo.html', boardHtml = '<!doctype html><style>body{height:1600px}</style><h1 id="heading">Board</h1><script>onpointermove=e=>{if(e.isTrusted)parent.postMessage({testPointer:true},"*")};onscroll=()=>parent.postMessage({testScroll:scrollY},"*")</script>';
  const model = {title:'Camera',pages:[{id:'main',name:'Main'}],boards:[{file,title:'Demo',page:'main',x:-210,y:120,w:1200,h:760}],notes:[]};
  store.addVersion(id,[{path:'content.json',bytes:Buffer.from(JSON.stringify(model))},{path:file,bytes:Buffer.from(boardHtml)}]);
  const {cdp,open,run} = await browser(t);
  const size = (width,height) => cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await size(1060,780); await open(serverUrl(info,id));
  await until(()=>run('return !!board?.contentDocument?.getElementById("heading")'),'static board loaded');
  await run(`window.canvas=inner.defaultView.piCanvas; window.initialBoard=board; window.viewport=inner.querySelector('.canvas-viewport');
    window.camera=()=>{const m=new DOMMatrix(inner.querySelector('.canvas-world').style.transform);return [m.e,m.f,m.a]};
    window.framePoint=(x,y)=>{const r=ui.querySelector('iframe').getBoundingClientRect();return {x:r.left+x,y:r.top+y}};
    window.events=0; inner.defaultView.addEventListener('pi:geometry',()=>events++);
    window.synthetic=(target,init)=>target.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,...init}));`);
  const camera = () => run('return camera()');
  const wheel = (at,deltaX,deltaY,modifiers=0)=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...at,deltaX,deltaY,modifiers});
  const fit = await camera();
  // Dispatch through the scaled child iframe, not just the outer blank canvas.
  const at = await run('const r=board.getBoundingClientRect(); return framePoint(r.left+r.width*.7,r.top+r.height*.35)');
  assert.ok(fit[2]<1);
  await wheel(at,17.5,-23.25);
  await until(async()=>{const [x,y,k]=await camera(); return close(x,fit[0]-17.5)&&close(y,fit[1]+23.25)&&k===fit[2];},'one-to-one diagonal pan over scaled board');
  assert.equal(await run('return board.contentDocument.scrollingElement.scrollTop'),0);
  const anchor = () => run(`const r=ui.querySelector('iframe').getBoundingClientRect(); return canvas.capturePoint(arguments[0].x-r.left,arguments[0].y-r.top)`,at);
  const beforeZoom = await anchor();
  await wheel(at,0,-16,2);
  await until(async()=>(await camera())[2]>fit[2],'Ctrl-wheel zoom');
  for (const key of ['x','y']) assert.ok(close((await anchor())[key],beforeZoom[key],1),`board pinch keeps ${key} under pointer`);
  await wheel(at,0,16,4); // Cmd on a Mac is the Meta modifier.
  await until(async()=>close((await camera())[2],fit[2]),'Cmd-wheel zoom');

  await cdp('Input.synthesizePinchGesture',{...at,scaleFactor:1.18,relativeSpeed:600,gestureSourceType:'mouse'});
  await until(async()=>(await camera())[2]>fit[2]+.01,'native trackpad pinch');
  for (const key of ['x','y']) assert.ok(close((await anchor())[key],beforeZoom[key],1),`native pinch keeps ${key} under pointer`);

  const beforeBurst = await camera();
  const beforePaint = await run(`events=0;
    for(const dy of [1,.5,.25,.125,.0625]) synthetic(viewport,{deltaX:.375,deltaY:dy});
    return events;`);
  assert.equal(beforePaint,0,'no synchronous wheel paints');
  await until(async()=>(await run('return events'))>0,'queued frame painted');
  assert.equal(await run('return events'),1,'one geometry notification for the whole burst');
  const afterBurst = await camera();
  assert.ok(close(afterBurst[0],beforeBurst[0]-1.875)&&close(afterBurst[1],beforeBurst[1]-1.9375),'fractional momentum tail is neither rounded nor discarded');
  assert.equal(await run('return initialBoard===board && board.contentDocument.getElementById("heading").isConnected'),true);
  const pageHeight = await run(`synthetic(viewport,{deltaY:1,deltaMode:1,shiftKey:true}); synthetic(viewport,{deltaY:-.5,deltaMode:2}); return viewport.clientHeight`);
  await until(async()=>{const [x,y]=await camera();return close(x,afterBurst[0]-16)&&close(y,afterBurst[1]+pageHeight/2);},'normalized line/page deltas');
  for (const [dy,limit] of [[-200,3],[200,.08]]) {
    await run(`for(let i=0;i<30;i++) synthetic(viewport,{clientX:60,clientY:60,ctrlKey:true,deltaY:arguments[0]})`,dy);
    await until(async()=>close((await camera())[2],limit),'zoom bound '+limit);
  }
  await run("$('fit').click(); $('zoom-in').click()"); assert.ok(close((await camera())[2],fit[2]*1.2));
  await run("$('fit').click(); inner.querySelector('[aria-label=\"Focus Demo\"]').click(); inner.querySelector('[aria-label=\"Canvas view\"]').click()");
  assert.deepEqual(await camera(),fit,'Focus returns to the original camera');

  await run("$('add-pin').click(); board.contentDocument.getElementById('heading').click(); $('comment-input').value='Track this'; $('comment-form').requestSubmit(); $('close-comments').click(); if($('marks').hidden)$('toggle-pins').click()");
  const pin = () => run("const p=$('marks').querySelector('.pin:not([hidden])')?.getBoundingClientRect();return p?.width&&[p.left,p.top]");
  await until(pin,'visible board annotation');
  const p = await pin(); await wheel(at,0,-15);
  await until(async()=>close((await pin())?.[1],p[1]+15,1),'annotation follows pan');

  await size(620,320); await run("$('fit').click(); inner.querySelector('.canvas-board-menu summary').click()");
  const menu = await run(`const pop=inner.querySelector('.canvas-board-menu .canvas-popup'); const r=pop.getBoundingClientRect();return framePoint(r.left+r.width/2,r.top+20)`);
  const fixed = await camera(); await wheel(menu,0,70);
  await until(()=>run('return inner.querySelector(".canvas-board-menu .canvas-popup").scrollTop>0'),'menu scrolls natively in short viewport');
  assert.deepEqual(await camera(),fixed);
  await run(`inner.defaultView.addEventListener('message',e=>{if(e.data?.testPointer)window.playPointer=true; if(e.data?.testScroll>0)window.playScrolled=true;});inner.querySelector('[aria-label="Play Demo"]').click()`);
  await until(()=>run("return inner.querySelector('.canvas-play-frame:not([hidden])')?.offsetHeight>0"),'Play frame visible');
  const playAt = await run("const r=inner.querySelector('.canvas-play-frame').getBoundingClientRect();return framePoint(r.left+r.width/2,r.top+r.height/2)");
  // Child load can precede Chromium publishing its hit-test surface. Move the pointer into
  // the actual sandbox before sending a single wheel gesture (no retry of the scroll itself).
  let dx=1;
  await until(async()=>{
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:playAt.x+dx,y:playAt.y}); dx=-dx;
    return run('return window.playPointer');
  },'pointer reached live Play document');
  await wheel(playAt,0,80); await until(()=>run('return window.playScrolled'),'working board retains native scroll');
  await run("inner.querySelector('.canvas-player-bar button').click()");
  assert.equal(await run("return !canvas.state.playing && inner.activeElement.getAttribute('aria-label')==='Play Demo'"),true);
  assert.deepEqual(await camera(),fixed);
});
