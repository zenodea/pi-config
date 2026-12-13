import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TuiAltScreen} from '@earendil-works/pi-tui';
import {dismissTranscriptSelectionOnAction} from '../extensions/lib/transient-selection.ts';

test('fullscreen selections survive hover and repaint, then clear without swallowing input or changing the clipboard', t => {
  const copied=[], keys=[];let input;
  const terminal={columns:42,rows:8,write(){},start(fn){input=fn},stop(){},hideCursor(){},showCursor(){}};
  const tui=new TuiAltScreen(terminal,false,undefined,{copySelection:async text=>{copied.push(text);return true}});
  const text={render:()=>Array.from({length:24},(_,i)=>`Hello world ${i}`),invalidate(){},handleInput(data){keys.push(data);if(data==='c') void tui.copyActiveSelectionToClipboard();}};
  tui.addChild(text);tui.setFocus(text);tui.start();tui.doRender();tui.flash=()=>{};
  const restore=dismissTranscriptSelectionOnAction();t.after(()=>{restore();tui.stop()});
  const mouse=(code,x,release=false)=>input(`\x1b[<${code};${x};3${release?'m':'M'}`);
  function drag(){mouse(0,1);mouse(32,5);mouse(0,5,true);assert.equal(tui.getActiveSelectionText(),'Hello');}
  drag();assert.deepEqual(copied,['Hello']);
  mouse(35,7);input('\x1b[97;1:3u');tui.doRender();assert.ok(tui.hasActiveSelection());
  const before=tui.viewportTop;mouse(64,7);assert.ok(tui.viewportTop<before);assert.equal(tui.hasActiveSelection(),false);assert.deepEqual(copied,['Hello']);
  drag();input('a');assert.equal(keys.at(-1),'a');assert.equal(tui.hasActiveSelection(),false);assert.deepEqual(copied,['Hello','Hello']);
  drag();mouse(2,10);assert.equal(tui.hasActiveSelection(),false);
  tui.setCopyOnSelect(false);drag();assert.equal(copied.length,3);input('c');assert.deepEqual(copied,['Hello','Hello','Hello','Hello']);assert.equal(tui.hasActiveSelection(),false);
  for(let count=0;count<3;count++){mouse(0,8);mouse(0,8,true);if(count===1)assert.equal(tui.getActiveSelectionText(),'world');}
  assert.match(tui.getActiveSelectionText(),/^Hello world \d+$/,'a new click keeps native multi-click selection');
});
