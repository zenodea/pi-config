import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';

const shared = new URL('../extensions/artifact/assets/kinds/shared/', import.meta.url);
const asset = name => readFileSync(new URL(name, shared), 'utf8');
const chromium = spawnSync('chromium', ['--version']).status === 0;

test('review marks keep exact clipped geometry, separated labels and native focus while tracking a moving stage', {skip: !chromium && 'requires Chromium'}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-marks-')); t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'test.html');
  writeFileSync(file, `<!doctype html><style>${asset('review-marks.css')}</style><main id="content" style="position:fixed;inset:0"></main><div id="marks"></div><output></output><script>${asset('review-marks.js')}</script><script>
    try {
      const check = (ok, reason) => { if (!ok) throw Error(reason); };
      const box = (left,top,right,bottom) => ({left,top,right,bottom});
      const stage = box(20,40,380,300), rect = box(0,60,110,90);
      let picked, typed, left, sent;
      const {render, focus} = ArtifactReviewMarks.create(marks, {activate:id => picked = id,
        edit:(id,text) => { typed = [id,text]; }, leave:id => { left = id; }, done:() => content.focus(), send:() => { sent = true; }});
      const items = Array.from({length:4}, (_, i) => ({id:i+1, number:i+1, rect, text:('Long <b>label</b> ').repeat(20), active:!i}));
      render(items, rect, stage);
      const tag = marks.querySelector('button'), outline = marks.querySelector('g rect').getBoundingClientRect();
      check(outline.left === rect.left && outline.right === rect.right && outline.top === rect.top, 'full source box is not clamped at stage edge');
      check(marks.querySelector('.review-pick').getAttribute('visibility') === 'visible', 'pick outline');
      const bounds = tag.getBoundingClientRect(), path = marks.querySelector('g path').getAttribute('d');
      check(path === 'M90,35 L106,35', 'connector to block right edge: ' + path);
      check(tag.querySelector('b') === null && tag.getAttribute('aria-label').includes(items[0].text), 'full accessible plain text');
      check(tag.querySelector('span:last-child').scrollWidth > tag.querySelector('span:last-child').clientWidth, 'long label constrained');
      check(document.elementFromPoint(100,70) === content && document.elementFromPoint(bounds.x+8,bounds.y+8).closest('button') === tag, 'only tags receive pointer events');
      tag.focus(); tag.click(); render(items, null, stage);
      check(document.activeElement === tag && picked === 1 && marks.querySelector('g.focused'), 'retains working keyboard target after repaint');
      check(marks.querySelector('.review-pick').getAttribute('visibility') === 'hidden', 'stale pick removed');
      function inStage() {
        const bb = [...marks.querySelectorAll('button')].map(b => b.getBoundingClientRect()).sort((a,b)=>a.y-b.y);
        return bb.every((b,i)=>b.left >= stage.left && b.right <= stage.right && b.top >= stage.top && b.bottom <= stage.bottom && (!i || bb[i-1].bottom <= b.top));
      }
      check(inStage(), 'collision-free cluster');
      items.forEach((item, i) => { item.rect = box(45,46+i*24,355,66+i*24); });
      render(items, null, stage);
      const blocks = [...marks.querySelectorAll('g rect')].map(r => r.getBoundingClientRect());
      check([...marks.querySelectorAll('button')].every(b => {
        const pos = b.getBoundingClientRect(); return blocks.every(r => pos.bottom <= r.top || pos.top >= r.bottom);
      }), 'full-width selected passages stay clear when there is room for labels below');
      check(marks.querySelector('g path').getAttribute('d').includes(' H'), 'narrow gutter routes from the side of the block');
      stage.right = 165; items.forEach(item => { item.rect = box(10,250,200,305); }); render(items, null, stage);
      check(inStage(), 'narrow bottom edge');
      stage.bottom = 140; items.forEach(item => { item.rect = rect; }); render(items, null, stage);
      const rail = marks.querySelector('.review-rail'), last = marks.querySelector('button:last-child');
      last.focus(); rail.dispatchEvent(new Event('scroll'));
      check(rail.scrollTop > 0 && document.activeElement === last && last.getBoundingClientRect().bottom <= stage.bottom, 'crowded labels scroll into keyboard reach');
      check(!marks.querySelector('g path').getAttribute('d') && marks.querySelector('g:nth-child(4) path').getAttribute('d'), 'leaders track scrolled labels');
      render([], null, stage); check(!marks.querySelector('button,g'), 'removed marks release labels and lines');
      stage.right = 430; stage.bottom = 380;
      const note = {id:'draft',number:1,text:'',rect,editable:true,anchor:{quote:'Launch title'}};
      render([note], null, stage); focus(note.id);
      const field = marks.querySelector('textarea');
      check(document.activeElement === field && field.getAttribute('aria-label').includes('Launch title'), 'immediate accessible editing caret');
      document.execCommand('insertText',false,'Note one');
      check(typed[0] === note.id && typed[1] === 'Note one','native text entry updates draft');
      note.text = field.value; field.setSelectionRange(4,4);
      const prior = field.getBoundingClientRect(); note.rect = box(10,150,145,195); render([note], null, stage);
      const now = field.getBoundingClientRect();
      check(now.y !== prior.y && document.activeElement === field && field.selectionStart === 4, 'moving a block moves its existing editor without losing the caret');
      note.readOnly = true; render([note], null, stage); check(field.readOnly,'cannot edit during send');
      field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true})); check(!sent,'IME confirmation does not send');
      field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true})); check(sent,'Ctrl+Enter sends');
      field.blur(); check(left === note.id,'blur can discard an empty note');
      document.querySelector('output').textContent = 'passed';
    } catch (e) { document.querySelector('output').textContent = e.message; }
  </script>`);
  const result = spawnSync('chromium', ['--headless', '--disable-dev-shm-usage', `--user-data-dir=${dir}/profile`, '--dump-dom', pathToFileURL(file).href], {encoding:'utf8', timeout:20000});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/<output>(.*?)<\/output>/s)?.[1], 'passed');
});
