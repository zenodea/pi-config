import assert from 'node:assert/strict';
import test from 'node:test';
import {stripTerminalSequences as plain, visibleWidth} from '@earendil-works/pi-tui';
import {Notes} from '../extensions/lib/notes.ts';
import {BODY_MARK,Reader,spanText} from '../extensions/lib/reader.ts';

function preview(rows, spans, text, width, sent=true) {
  const notes=new Notes(new Reader()), quote=spanText(i=>rows[i],spans), painted=[];
  const note=notes.open(quote,spans);notes.save(note,text);if(sent)notes.markSent();
  const theme={fg:(_,s)=>s,bold:s=>s,bg:(_,s)=>{painted.push(plain(s));return s}};
  const frame={rows:rows.map(row=>BODY_MARK+row),rect:{x:5,y:1,width,height:rows.length},top:0,theme};
  const screen=['header',...rows.map(row=>'LEFT|'+row.padEnd(width)+'|RIGHT'),'footer'];
  const out=notes.decorate(notes.highlight(screen,frame),frame,note).map(plain);
  assert.ok(out.slice(1,-1).every(row=>row.startsWith('LEFT|')&&row.endsWith('|RIGHT')&&visibleWidth(row)===width+11));
  assert.equal(out[0],'header');assert.equal(out.at(-1),'footer');
  return {out:out.slice(1,-1),painted,note};
}

test('pending notes on a cell or a whole row use only padding before the next table border',()=>{
  const rows=['│ Task │ Keep     │',''];
  const task={row:0,start:2,end:6}, keep={row:0,start:9,end:13};
  const render=spans=>preview(rows,spans,'Note',32,false).out[0];
  assert.ok(render([task]).startsWith('LEFT|│ Task1│ Keep     │'));
  assert.ok(render([task,keep]).startsWith('LEFT|│ Task │ Keep 1   │'));
});

test('short sent preview hugs its text under the last line of a wrapped quote',()=>{
  const rows=[' '.repeat(90)+'First words','  continuation','  limit.','','Nothing has been changed.'];
  const spans=[{row:0,start:90,end:101},{row:1,start:2,end:14},{row:2,start:2,end:8}];
  const {out,painted}=preview(rows,spans,'What do you mean by this?',120);
  assert.deepEqual(painted,['▌ What do you mean by this? ']);
  assert.ok(out[3].startsWith('LEFT|  '+painted[0]));
  assert.ok(out[4].includes(rows[4]));
});

test('near a pane edge, a long numbered preview fits above the quote and signals hidden rows',()=>{
  const rows=['','',' '.repeat(19)+'Quote','  here.'];
  const spans=[{row:2,start:19,end:24},{row:3,start:2,end:7}];
  const text='🌲 First line\nSecond line\nThird line';
  const {out,painted,note}=preview(rows,spans,text,26,false);
  assert.equal(painted.length,2);assert.match(painted[0],/^▌ 1 🌲 First line/);assert.match(painted[1],/Second line…\s*$/);
  assert.equal(visibleWidth(painted[0]),visibleWidth(painted[1]));assert.ok(out[0].includes(painted[0])&&out[1].includes(painted[1]));
  assert.ok(!out[2].includes('▌')&&!out[3].includes('▌'));assert.equal(note.text,text);
});
