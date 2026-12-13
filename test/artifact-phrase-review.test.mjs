import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Store, serverUrl} from '../extensions/artifact/store.ts';
import {browser, skip, until} from './artifact-browser.mjs';

test('document review: native range selection, repeated words, and opt-in whole blocks', {skip, timeout:45000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-phrase-')), store = new Store(dir);
  t.after(async () => { await store.stopServer(); rmSync(dir, {recursive:true, force:true}); });
  const info = await store.ensureServer(), id = store.create({title:'Text review', kind:'document', cwd:dir, session:'owner'});
  const md = '# Reading\n\nOak oak oak. A **bright** idea.\n\nKeyboard paragraph.\n\n' + 'Another paragraph.\n\n'.repeat(40);
  store.addVersion(id, [{path:'content.md', bytes:Buffer.from(md)}], {session:'owner'});
  const {open, run, cdp} = await browser(t);
  await cdp('Emulation.setDeviceMetricsOverride', {width:1250, height:720, deviceScaleFactor:1, mobile:false});
  async function visit() {
    await open(serverUrl(info,id)); await until(() => run("return !!inner?.querySelector('.prose p strong')"), 'document loaded');
    await run("$('annotate').click()"); await until(() => run("return inner.body.hasAttribute('data-pi-reviewing')"), 'review enabled');
  }
  // A caret boundary in the real iframe, lifted through the shell's zoom transform.
  const point = (child, offset, paragraph = 0) => run(`
    const r = inner.createRange(), p = inner.querySelectorAll('.prose p')[arguments[2]], n = p.childNodes[arguments[0]];
    r.setStart(n.nodeType === 3 ? n : n.firstChild, arguments[1]); r.collapse(true);
    const b = r.getBoundingClientRect(), frame = ui.querySelector('iframe'), f = frame.getBoundingClientRect(), scale = f.width / frame.offsetWidth;
    return {x:f.left + b.left*scale, y:f.top + (b.top+b.height/2)*scale};`, child, offset, paragraph);
  const mouse = (type, pos, opts = {}) => cdp('Input.dispatchMouseEvent', {type, ...pos, ...opts});
  const click = async (pos, count = 1, modifiers = 0) => {
    await mouse('mousePressed', pos, {button:'left', clickCount:count, modifiers});
    await mouse('mouseReleased', pos, {button:'left', clickCount:count, modifiers});
  };
  const typeNote = async (text, quote) => {
    await until(() => run(`return ui.activeElement?.matches('textarea') && ui.activeElement.getAttribute('aria-label')?.endsWith(': ' + arguments[0])`, quote), 'draft for ' + quote);
    await cdp('Input.insertText', {text});
  };
  const saved = () => run("return JSON.parse(sessionStorage.getItem('pi:review:' + arguments[0])).notes", id);
  await visit();
  await click(await point(0, 2));
  assert.equal(await run("return ui.querySelectorAll('.review-tag').length"), 0, 'single click is not a block pick');
  const from = await point(0, 13), to = await point(2, 5);
  await mouse('mousePressed', from, {button:'left', buttons:1, clickCount:1});
  await mouse('mouseMoved', to, {button:'left', buttons:1});
  await mouse('mouseReleased', to, {button:'left', clickCount:1});
  await typeNote('Keep this', 'A bright idea');
  assert.equal(await run("return ui.querySelectorAll('g.phrase rect').length"), 3, 'mark each selected text run across emphasis');
  for (const [offset, name] of [[9,'last oak'],[5,'first oak']]) {
    const pos = await point(0, offset);
    await click(pos); await click(pos, 2); await typeNote(name, 'oak');
  }
  const notes = await saved();
  assert.deepEqual(notes.map(n => [n.anchor.quote,n.anchor.start,n.anchor.end]), [['A bright idea',13,26],['oak',8,11],['oak',4,7]]);
  await click(await point(0, 1), 1, 2); // Control+left-click, even if the document is editable outside review.
  await typeNote('Whole paragraph', 'Oak oak oak. A bright idea.');
  assert.equal((await saved()).at(-1).anchor.start, undefined);
  assert.equal(store.readComments(id).comments.length, 0); assert.equal(store.readInbox(id).length, 0);
  await visit();
  await until(() => run("return ui.querySelectorAll('g.phrase').length === 3"), 'range drafts restored');
  const checkLocation = async () => {
    const pos = await point(0, 8);
    await until(() => run(`const b=ui.querySelectorAll('g.phrase')[1]?.querySelector('rect').getBoundingClientRect();
      return b && Math.abs(b.left - arguments[0].x) < 2 && b.top < arguments[0].y && b.bottom > arguments[0].y;`, pos), 'restored duplicate anchored to the correct word');
  };
  await checkLocation(); await run("$('zoom-in').click(); inner.defaultView.scrollBy(0, 30)"); await checkLocation();
  // Rendered Markdown is read-only. Selecting from a tab stop must not require F7 caret browsing.
  await run("inner.querySelector('article.prose').contentEditable='false'; inner.querySelectorAll('article.prose p')[1].focus(); inner.getSelection().removeAllRanges()");
  const key = (type, key, modifiers) => cdp('Input.dispatchKeyEvent', {type, key, modifiers});
  await key('keyDown','Shift',8);
  for (let i=0; i<3; i++) { await key('keyDown','ArrowRight',8); await key('keyUp','ArrowRight',8); }
  await key('keyUp','Shift',0); await typeNote('Keyboard range', 'Key');
  await run("sessionStorage.clear()"); await visit();
  await cdp('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:1, mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:1});
  await run("inner.querySelector('article.prose').contentEditable='false'");
  const finger = await point(0, 9);
  await cdp('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[finger]});
  await cdp('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  // Desktop headless does not show OS touch handles; provide the range those handles would set.
  await run("const n=inner.querySelector('.prose p').firstChild; inner.getSelection().setBaseAndExtent(n,8,n,11)");
  await until(() => run("return ui.querySelector('.review-tag textarea')?.getAttribute('aria-label').endsWith(': oak')"), 'touch selection produces a field without stealing native handles');
  assert.equal(await run("return inner.getSelection().toString()"), 'oak', 'touch handles stay available to refine the phrase');
  assert.equal(store.readMeta(id).current, 1); assert.equal(String(store.readFile(id,undefined,'content.md')), md);
});
