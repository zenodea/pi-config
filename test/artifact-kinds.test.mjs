import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import common from "../extensions/artifact/assets/kinds/shared/common.js";
import document from "../extensions/artifact/assets/kinds/document/page.js";
import slides from "../extensions/artifact/assets/kinds/slides/page.js";
import dashboard from "../extensions/artifact/assets/kinds/dashboard/page.js";
import diagram from "../extensions/artifact/assets/kinds/diagram/page.js";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
function fixture(kind) {
  const md = kind === "document";
  const ext = md ? "md" : "json";
  const fence = md ? "````" : "```";
  const source = read(`test/fixtures/artifacts/${kind}/content.${ext}`);
  const guide = read(`extensions/artifact/assets/kinds/${kind}/guide.txt`);
  assert.ok(guide.includes(`\n${fence}${ext}\n${source}${fence}\n`), `${kind} guide must use its fixture verbatim`);
  return source;
}

const {markdown} = document;
const doc = markdown(fixture("document"));
assert.equal(doc.title, "Trail report");
assert.deepEqual(doc.headings.map(h => [h.level, h.name, h.id]), [
  [1, "Trail report", "section-trail-report"], [2, "Field notes", "section-field-notes"], [2, "Next steps", "section-next-steps"],
]);
for (const html of ["<strong>cedar loop</strong>", "<em>water</em>", '<a href="#section-next-steps">', '<img src="route.svg"',
  "<ul>\n<li>Start at the lower trailhead.\n<ul>", "<ol>\n<li>", '<th style="text-align:right" scope="col">Minutes</th>',
  '<pre><code class="language-sh">', "<blockquote>", '<blockquote class="callout">\n<p><strong>Note</strong>',
  "<code>field-notes.txt</code>"]) assert.ok(doc.html.includes(html), html);
assert.deepEqual(markdown("# Same\n\n# Same").headings.map(h => h.id), ["section-same", "section-same-2"]);
assert.equal(markdown("A <script> && `f < 3`").html.trim(), "<p>A &lt;script&gt; &amp;&amp; <code>f &lt; 3</code></p>");
assert.equal(markdown("![remote](//example.com/x) [parent](../x) ![runtime](_events)").html.trim(),
  "<p>![remote](//example.com/x) [parent](../x) ![runtime](_events)</p>");
assert.equal(common.relative("./figures/green%20trail.svg"), "figures/green%20trail.svg");
for (const path of ["javascript:alert(1)", "data:text/html,x", "./%2e%2e/x", "%2fout", "v/1/file", "%5Cevil", "http://example.com/x"]) {
  assert.equal(common.relative(path), null, path);
}
// CommonMark accepts an unclosed fence; GFM fills missing cells instead of rejecting the document.
assert.match(markdown("Title\n\n```js\nlet x = 1;").html, /language-js/);
assert.match(markdown("| a | b |\n| --- | --- |\n| a |").html, /<td>a<\/td>\n<td><\/td>/);
const gfm = markdown('A title\n=======\n\n- [x] ~~old~~ [local][ref]\n\n[ref]: note.md "A note"\n\nA footnote[^1].\n\n[^1]: Explanation\n\n~~~mermaid\nflowchart LR\nA --> B\n~~~').html;
for (const part of ['id="section-a-title"', '<s>old</s>', 'disabled checked', '<a href="note.md" title="A note">', 'class="footnote-ref"', 'class="doc-mermaid"']) assert.ok(gfm.includes(part), part);

const deck = slides.validate(fixture("slides"));
assert.deepEqual(deck.slides.map(s => s.layout), ["title", "bullets", "code", "image", "two-column"]);
assert.throws(() => slides.validate('{"title":"x","slides":[{"title":"y","layout":"two-column","left":"here"}]}'), /slides\[0\]\.right:/);
assert.throws(() => slides.validate('{"title":'), /JSON syntax:/);

const metrics = dashboard.validate(fixture("dashboard"));
const bar = metrics.tiles.find(tile => tile.type === "bar");
const chart = dashboard.scale(bar.series.map(p => p.value), true);
assert.deepEqual(chart.ticks, [-5, 0, 5, 10]);
assert.equal(chart.ratio(-5), 0);
assert.ok(chart.ratio(-5) < chart.ratio(0) && chart.ratio(0) < chart.ratio(9));
assert.deepEqual(dashboard.scale([2, 8]).ticks, [2, 4, 6, 8]);
assert.ok(dashboard.scale([3, 3]).ratio(3) > 0);
assert.ok(dashboard.scale([5e-324, 1e-323]).ticks.every(Number.isFinite));
assert.deepEqual(dashboard.scale([0], true).ticks, [0, .25, .5, .75, 1]);
assert.equal(dashboard.liveValue({type: "number"}, '12').value, 12);
assert.equal(dashboard.liveValue({type: "number"}, '{"value":9,"delta":"-3"}').delta, "-3");
assert.equal(dashboard.liveValue({type: "number"}, 'no count yet'), null);
assert.deepEqual(dashboard.liveValue({type: "table"}, '{"columns":["A"],"rows":[[1]]}').rows, [[1]]);
assert.throws(() => dashboard.liveValue({type: "table"}, '{"columns":["A"],"rows":[[1,2]]}'), /live response\.rows\[0\]: expected 1 cells/);
assert.throws(() => dashboard.validate('{"title":"t","updated":"now","tiles":[{"type":"bar","title":"y","series":[{"label":"x","value":"9"}]}]}'), /tiles\[0\]\.series\[0\]\.value:/);

const model = diagram.validate(fixture("diagram"));
const graph = diagram.layout(model);
assert.deepEqual(graph.nodes.map(n => n.rank), [0, 1, 2, 2, 3]);
assert.ok(graph.nodes[1].x > graph.nodes[0].x);
assert.ok(graph.groups[0].x < graph.nodes[0].x && graph.groups[0].right > graph.nodes[1].x + graph.nodes[1].width);
const down = diagram.layout({...model, direction: "down"});
assert.ok(down.nodes[1].y > down.nodes[0].y);
assert.match(diagram.route(down.nodes[1], down.nodes[0], true, 0).d, /^M[\d.]+ [\d.]+ C/);
const cross = diagram.layout({direction: "right", groups: [], nodes: ["a", "b", "c", "d"].map(id => ({id, label: id})),
  edges: [{from: "a", to: "d"}, {from: "b", to: "c"}]});
const [a, b, c, d] = cross.nodes;
assert.equal(Math.sign(a.slot - b.slot), Math.sign(d.slot - c.slot), "crossing edges should be untangled");
const cyclic = diagram.layout({...model, edges: [...model.edges, {from: "sign", to: "report"}, {from: "sign", to: "sign"}]});
assert.deepEqual(cyclic.nodes.map(n => n.rank), [0, 1, 2, 2, 3]);
assert.ok(!diagram.route(cyclic.nodes[4], cyclic.nodes[4], false, 0).d.includes("NaN"));
assert.throws(() => diagram.validate(JSON.stringify({...model, edges: [{from: "sign", to: "missing"}]})), /edges\[0\]\.to: unknown node missing/);
console.log("Artifact logic and guide fixtures passed (document, slides, dashboard, diagram).");
