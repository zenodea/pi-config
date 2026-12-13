// Opt in with PI_DOC_PLAYWRIGHT=<installed playwright-core module>, and optionally PI_DOC_CHROMIUM.
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store, serverUrl} from '../extensions/artifact/store.ts';

test('real document: offline Mermaid, inert markup, GFM, lossless editing and tab navigation', {skip: !process.env.PI_DOC_PLAYWRIGHT}, async () => {
  const {chromium} = await import(process.env.PI_DOC_PLAYWRIGHT);
  const dir = mkdtempSync(join(tmpdir(), 'pi-doc-')), store = new Store(dir); let browser;
  try {
    const info = await store.ensureServer(), id = store.create({kind:'document', title:'Route notes', cwd:dir});
    const source = ['\uFEFFRoute notes','===========','','- [x] ~~old~~ [path][route]  ','  A continuation.','','[route]: trail.md "The route"','',
      'One footnote[^n].','','[^n]: Footnote text.','','| Route | Length |','| :---- | -----: |','| A | 9 |','',
      '<b>Plain HTML stays inert</b>','','Visit https://example.invalid/notes.','','![external](https://example.invalid/asset.png)','','~~~~mermaid','flowchart LR','  A[Start] --> B[End]','~~~~','',
      '```mermaid','not-a-diagram','```',''].join('\r\n');
    store.addVersion(id, [{'path':'content.md', bytes:Buffer.from(source)}, {path:'content.json',bytes:Buffer.from(JSON.stringify({tabs:[{file:'content.md',title:'Main'},{file:'notes.md',title:'Appendix'}]}))}, {path:'notes.md',bytes:Buffer.from('## More notes\n')}]);
    browser = await chromium.launch({executablePath:process.env.PI_DOC_CHROMIUM, args:['--disable-dev-shm-usage']});
    const page = await browser.newPage({viewport:{width:390,height:800}, hasTouch:true});
    const external = [], errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => {
      if (new URL(route.request().url()).origin === new URL(serverUrl(info)).origin) return route.continue();
      external.push(route.request().url()); return route.abort();
    });
    await page.goto(serverUrl(info, id));
    const frame = page.frameLocator('.stage iframe').first(), article = frame.locator('article.prose');
    await article.locator('.doc-mermaid img').waitFor({timeout:20000});
    assert.ok(await frame.locator('.doc-render-frame').evaluate(el => el.sandbox.value === 'allow-scripts' && el.contentDocument === null));
    const uri = await article.locator('.doc-mermaid img').getAttribute('src');
    assert.match(decodeURIComponent(uri), /<svg\b/); assert.match(decodeURIComponent(uri), /Start/); assert.match(decodeURIComponent(uri), /End/);
    assert.ok(await article.locator('.doc-mermaid figcaption').filter({hasText:'unsupported'}).count());
    const remote = article.locator('a[href="https://example.invalid/notes"]');
    assert.equal(await remote.getAttribute('target'), '_blank'); assert.equal(await remote.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await article.locator('img').count(), 1); assert.equal(await article.locator('b,script').count(), 0);
    assert.equal(await article.getByRole('checkbox').isChecked(), true); assert.equal(await article.locator('s').textContent(), 'old');
    assert.equal(await article.locator('.footnote-ref').count(), 1); assert.equal(await article.locator('table th').count(), 2);
    assert.equal(await article.locator('a[href="trail.md"]').textContent(), 'path');
    assert.equal(await frame.locator('.block-grip').count(), 0);
    assert.ok(await frame.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth));
    await frame.getByRole('button', {name:'Edit Markdown'}).click();
    const input = frame.getByRole('textbox', {name:'Markdown source'});
    await input.fill((await input.inputValue()).replace('One footnote', 'An edited footnote'));
    await input.press('Control+s'); await frame.getByRole('status').filter({hasText:'Saved'}).waitFor();
    assert.equal(store.readFile(id, undefined, 'content.md').toString(), source.replace('One footnote', 'An edited footnote'));
    await frame.getByRole('button', {name:'Preview document'}).click();
    await frame.getByRole('button', {name:'Appendix'}).click(); await article.getByText('More notes').waitFor();
    await frame.getByRole('button', {name:'Main',exact:true}).click(); await article.getByText('An edited footnote', {exact:false}).waitFor();
    assert.deepEqual(external, []); assert.deepEqual(errors, []);
  } finally { await browser?.close(); await store.stopServer(); rmSync(dir, {recursive:true,force:true}); }
});
