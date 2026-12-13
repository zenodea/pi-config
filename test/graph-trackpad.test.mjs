import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Store, serverUrl} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .001, `${actual} ≠ ${expected}`);

test('graph keeps its ink, undo history and pointer anchor during trackpad navigation', {skip, timeout:30000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-graph-camera-')), store = new Store(dir);
  t.after(async () => { await store.stopServer(); rmSync(dir, {recursive:true, force:true}); });
  const id = store.create({title:'Trail', kind:'graph', cwd:dir, session:'owner'});
  const model = {title:'Trail', nodes:[{id:'a', x:0, y:0, text:'Start'}, {id:'b', x:180, y:99, text:'Finish'}], edges:[{id:'ab', from:'a', to:'b'}]};
  store.addVersion(id, [{path:'content.json', bytes:Buffer.from(JSON.stringify(model))}], {session:'owner'});
  const saved = () => JSON.parse(store.readFile(id, undefined, 'content.json'));
  const {open, cdp, run} = await browser(t);
  await open(serverUrl(await store.ensureServer(), id));
  await until(() => run("return inner?.querySelector('[data-id=a]') && !!inner.querySelector('#board > g').getAttribute('transform')"), 'first graph paint');
  const graph = (script,...args) => run(`const w=inner.defaultView, svg=inner.getElementById('board'), world=svg.querySelector(':scope > g');
    const matrix=()=>{const {a,e,f}=world.getCTM(); return [a,e,f]};
    const wheel=details=>svg.dispatchEvent(new w.WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:120,clientY:170,...details}));
    const next=()=>new Promise(resolve=>w.requestAnimationFrame(()=>resolve(matrix())));
    ${script}`, ...args);
  const start = await graph('return matrix()');
  // One trusted browser wheel stream through the real workspace iframe.
  const [x,y] = await run('const r=inner.defaultView.frameElement.getBoundingClientRect(); return [r.left+120,r.top+170]');
  await cdp('Input.dispatchMouseEvent', {type:'mouseWheel', x, y, deltaX:3.5, deltaY:-8.25});
  await until(() => graph('return matrix()[1]!==arguments[0]',start[1]), 'trusted diagonal pan');
  const moved = await graph('return matrix()');
  assert.equal(moved[0], start[0]); assert.ok(moved[1] < start[1] && moved[2] > start[2]);
  await cdp('Input.dispatchMouseEvent', {type:'mouseWheel', x, y, deltaX:0, deltaY:-16, modifiers:2});
  await until(() => graph('return matrix()[0]>arguments[0]',moved[0]), 'trusted pointer-anchored zoom');
  const pinched = await graph('return matrix()');
  near((120-moved[1])/moved[0],(120-pinched[1])/pinched[0]);
  near((170-moved[2])/moved[0],(170-pinched[2])/pinched[0]);

  for (const scale of [.5, 2]) {
    await graph('w.piGraph.zoomBy(arguments[0]/w.piGraph.zoom); return next()', scale);
    const result = await graph(`const before=matrix(), ink=[...world.children]; let writes=0, rebuilds=0, geometry=0;
      const observer=new MutationObserver(records=>{for(const r of records){if(r.type==='childList') rebuilds++; else writes++}});
      observer.observe(svg,{subtree:true,childList:true,attributes:true,attributeFilter:['transform']});
      const onGeometry=()=>geometry++; w.addEventListener('pi:geometry',onGeometry);
      let consumed=true; for(let i=0;i<40;i++) consumed=!wheel({deltaX:.125,deltaY:-.375}) && consumed;
      const immediate=matrix(); return next().then(after=>{observer.disconnect(); w.removeEventListener('pi:geometry',onGeometry);
        return {consumed, before, immediate, after, writes, rebuilds, geometry, same:ink.every((n,i)=>world.children[i]===n)}});`);
    assert.equal(result.consumed,true); assert.deepEqual(result.immediate,result.before,'no camera writes between inputs');
    assert.equal(result.writes,1); assert.equal(result.geometry,1); assert.equal(result.rebuilds,0); assert.equal(result.same,true);
    near(result.after[0],scale); near(result.after[1]-result.before[1],-5); near(result.after[2]-result.before[2],15);
  }
  for (const modifier of ['ctrlKey','metaKey']) {
    const before = await graph('return matrix()');
    const after = await graph('wheel({[arguments[0]]:true,deltaY:7.5}); return next()',modifier);
    near(after[0], before[0]*Math.exp(-7.5/200));
    near((120-before[1])/before[0], (120-after[1])/after[0]);
    near((170-before[2])/before[0], (170-after[2])/after[0]);
    assert.equal(await graph('return $("zoom").value'),`${Math.round(after[0]*100)}%`);
  }
  // Momentum packets are not discarded, multiplied, or followed by a synthetic fling.
  const before = await graph('return matrix()');
  for (const dy of [4, 2, 1, .5, .25]) await graph('wheel({deltaY:arguments[0]}); return next()',dy);
  const rest = await graph('return next().then(next)'); near(rest[2],before[2]-7.75);
  const line = await graph('wheel({deltaMode:1,shiftKey:true,deltaY:1}); return next()'); near(line[1],rest[1]-16); near(line[2],rest[2]);
  assert.equal(await graph('return inner.querySelector("[data-action=undo]").disabled && w.piKind.flush()'), true);
  assert.equal(store.readMeta(id).current,1,'camera never saves'); assert.deepEqual(saved(),model);

  // An open label stays attached without blurring or committing its draft.
  const key = key => graph('svg.dispatchEvent(new w.KeyboardEvent("keydown",{bubbles:true,key:arguments[0]}))',key);
  await key(']'); await key('Enter');
  const editor = await graph(`const input=inner.activeElement, rect=input.getBoundingClientRect(); input.value='Draft';
    wheel({deltaX:2.5,deltaY:-8}); return next().then(()=>{const r=input.getBoundingClientRect(); return [input===inner.activeElement,input.value,r.left-rect.left,r.top-rect.top]});`);
  assert.equal(editor[0],true); assert.equal(editor[1],'Draft'); near(editor[2],-2.5); near(editor[3],8);
  assert.deepEqual(saved(),model);
  await graph(`inner.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return w.piKind.flush()`);
  assert.equal(saved().nodes[0].text,'Draft');
  await graph('wheel({deltaY:10}); return next()');
  await graph(`svg.dispatchEvent(new w.KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true})); return w.piKind.flush()`);
  assert.deepEqual(saved(),model,'undo after navigating still undoes the last edit');
});
