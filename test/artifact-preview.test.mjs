import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvasBoardCount, galleryPreview } from "../extensions/artifact/preview.ts";
import { browser, skip } from "./artifact-browser.mjs";
import { Store } from "../extensions/artifact/store.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64");
function fixture(t, kind) {
	const dir = mkdtempSync(join(tmpdir(), "pi-preview-")),
		store = new Store(dir);
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const id = store.create({ cwd: dir, title: "Artifact title", kind });
	const publish = (files) =>
		store.addVersion(
			id,
			Object.entries(files).map(([path, value]) => ({
				path,
				bytes: Buffer.from(typeof value === "object" && !Buffer.isBuffer(value) ? JSON.stringify(value) : value),
			})),
			{},
		);
	const image = (n) => galleryPreview(store, id, n, kind, "Artifact title");
	const svg = (n) => {
		const v = image(n);
		assert.equal(v.contentType, "image/svg+xml");
		return v.bytes.toString();
	};
	return { dir, store, id, publish, image, svg };
}

test("preview: a real tab or local image, from this version only; explicit cover wins", (t) => {
	const a = fixture(t, "document");
	const v1 = a.publish({
		"content.md": "# Wrong tab",
		"content.json": { tabs: [{ file: "chapters/front.md", title: "Front" }] },
		"chapters/front.md": "# Salt marsh\n\nField work reopened.",
	});
	const v2 = a.publish({ "content.md": "![Cover](album/field.png)", "album/field.png": png });
	const v3 = a.publish({ "content.md": "# Page", "preview.png": "<svg onload='bad()'/>", "preview.jpg": png });
	assert.match(a.svg(v1), /Salt marsh/);
	assert.match(a.svg(v1), /Field work reopened/);
	assert.doesNotMatch(a.svg(v1), /Wrong tab/);
	for (const n of [v2, v3]) assert.deepEqual(a.image(n), { bytes: png, contentType: "image/png" });
});

const panels = (svg) => [...svg.matchAll(/href="data:image\/svg\+xml;base64,([^"]+)"/g)].map((m) => Buffer.from(m[1], "base64").toString());

test("preview: canvas preserves the first three designs, not executable markup, paths or later boards", (t) => {
	const a = fixture(t, "canvas");
	const manifest = {
		title: "Candidates",
		boards: [
			{ title: "Concept A", file: "boards/a.html", w: 820, h: 500 },
			{ title: "Concept B", file: "boards/b.html" },
			{ title: "Concept C", file: "boards/c.html" },
			{ title: "Concept D", file: "boards/d.html" },
		],
	};
	const first = a.publish({
		"content.json": manifest,
		"boards/a.html": `<head><title>HEAD TITLE</title><meta http-equiv="refresh" content="0;url=https://outside.test"></head>
			<script>HIDDEN_SCRIPT</script><style>@import 'https://outside.test';body{display:grid;background:#ddd}</style>
			<h1 onclick="bad()">Rain &amp; tide</h1><a href="javascript:bad()">The river is rising.</a>
			<img src="../forbidden.png" onerror="bad()"><iframe src="https://outside.test">HIDDEN</iframe>`,
		"boards/b.html": `<h1 style="background:url(file:///etc/passwd)">Second board only</h1><img src="tide.png">`,
		"boards/c.html": `<svg viewBox="0 0 12 12" onload="bad()"><circle cx="6" cy="6" r="4"/><animate/></svg>`,
		"boards/d.html": "<p>Fourth board</p>",
		"boards/tide.png": png,
		"forbidden.png": png,
	});
	const svg = a.svg(first), views = panels(svg);
	assert.equal(canvasBoardCount(a.store, a.id, first), 4);
	assert.equal(views.length, 3);
	assert.match(views[0], /width="820" height="500"/);
	assert.match(views[0], /body\{display:grid;background:#ddd\}/);
	assert.match(views[0], /Rain &amp; tide/);
	assert.match(views[0], /The river is rising/);
	assert.doesNotMatch(views[0], /<img/);
	assert.match(views[1], /Second board only/);
	assert.ok(views[1].includes(`data:image/png;base64,${png.toString("base64")}`));
	assert.match(views[2], /viewBox="0 0 12 12"><circle/);
	assert.doesNotMatch(svg, /<foreignObject|<style|<script/);
	assert.doesNotMatch(views.join(""), /HEAD TITLE|HIDDEN|Fourth board|boards\/|outside\.test|file:|bad\(|<script|<iframe|<meta|<animate/);
	const custom = a.publish({ "content.json": manifest, "boards/a.html": "<h1>Ignore this</h1>", "preview.png": png });
	assert.deepEqual(a.image(custom).bytes, png);
	const second = a.publish({ "content.json": manifest, "boards/a.html": "<img src='./tide.png'>", "boards/tide.png": png });
	assert.deepEqual(a.image(second).bytes, png);
});

test("preview: bad, empty, script-only and oversized boards have bounded fallbacks", (t) => {
	const a = fixture(t, "canvas");
	for (const version of [0, "../", a.publish({ "content.json": "{" }), a.publish({ "content.json": {} })]) {
		assert.equal(canvasBoardCount(a.store, a.id, version), 0);
	}
	for (const source of ["", "<script>HIDDEN</script>", "<div>".repeat(2000), "<" + "a".repeat(300000), "X".repeat(500000)]) {
		const v = a.publish({ "content.json": { boards: [{ title: "Fallback", file: "boards/a.html" }] }, "boards/a.html": source });
		const svg = a.svg(v);
		assert.match(svg, /Fallback/);
		assert.doesNotMatch(svg, /HIDDEN|<image/);
		assert.ok(svg.length < 4096);
	}
});

test("preview: Chromium paints isolated authored layouts inside an image", { skip, timeout: 30000 }, async (t) => {
	const a = fixture(t, "canvas");
	const boards = ["a", "b"].map((name) => ({ file: `boards/${name}.html`, w: 800, h: 600 }));
	const board = (bg) => `<style>body{background:${bg};margin:0;display:grid;place-items:center}
		div{width:50vw;height:50vh;background:#0000ff}</style><body><div></div><script>throw Error()</script></body>`;
	const v = a.publish({ "content.json": { boards }, "boards/a.html": board("#ff0000"), "boards/b.html": board("#00ff00") });
	const { open, run } = await browser(t);
	await open(`data:text/html,<img src="data:image/svg+xml;base64,${a.image(v).bytes.toString("base64")}">`);
	const pixels = await run(`const c=document.createElement('canvas');c.width=480;c.height=226;
		const ctx=c.getContext('2d');ctx.drawImage(document.images[0],0,0);
		return [30,80,250,400].map(x=>Array.from(ctx.getImageData(x,110,1,1).data).slice(0,3))`);
	assert.deepEqual(pixels, [[255,0,0],[0,0,255],[0,255,0],[0,0,255]]);
});

test("preview: HTML and canvas accept only bounded, correctly declared inline raster images", (t) => {
	const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAQAcJaQAA3AA/vuUAAA=", "base64");
	const canvas = fixture(t, "canvas");
	const v = canvas.publish({
		"content.json": { boards: [{ file: "boards/art.html" }] },
		"boards/art.html": `<img src='data:image/webp;base64,${webp.toString("base64")}'>`,
	});
	assert.deepEqual(canvas.image(v), { bytes: webp, contentType: "image/webp" });
	const html = fixture(t, "html"),
		encoded = png.toString("base64");
	const version = (uri) => html.publish({ "index.html": `<h1>Field notes</h1><img src="${uri}">` });
	assert.deepEqual(html.image(version(`data:image/png;base64,${encoded}`)), { bytes: png, contentType: "image/png" });
	for (const uri of [
		`data:image/jpeg;base64,${encoded}`,
		`data:image/svg+xml;base64,${encoded}`,
		`data:image/png;base64,!${encoded}`,
		`data:image/png,${encoded}`,
		`data:image/png;base64,${encoded}${"A".repeat(256 * 1024)}`,
	]) {
		assert.match(html.svg(version(uri)), /Field notes/);
	}
});

test("preview: reject traversal, symbolic links, external resources, fake and oversized images", (t) => {
	const a = fixture(t, "html");
	for (const ref of ["https://outside.test/image.png", "../poster.png", "bad.png", "fake.png", "large.png"]) {
		const version = a.publish({
			"index.html": `<h1>Fish &lt; ice\u0001</h1><img src="${ref}"><p>&lt;script&gt;plain text&lt;/script&gt;</p>`,
			"fake.png": "<svg><script/></svg>",
			"allowed.png": png,
			"large.png": Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024)]),
		});
		symlinkSync("allowed.png", join(a.dir, "artifacts", a.id, "versions", String(version), "bad.png"));
		const svg = a.svg(version);
		assert.match(svg, /Fish &lt; ice/);
		assert.match(svg, /&lt;script&gt;plain text/);
		assert.doesNotMatch(svg, /<script|outside\.test|\u0001/);
	}
});

test("preview: graphs keep positions, shape types, and directed topology", (t) => {
	const a = fixture(t, "graph");
	const model = {
		nodes: [
			{ id: "a", text: "Source", shape: "diamond", x: -120, y: 12, w: 120, h: 66 },
			{ id: "b", text: "Basin", shape: "oval", x: 270, y: 37, w: 140, h: 78 },
		],
		edges: [{ from: "a", to: "b", text: "drains" }],
	};
	const preview = () => a.svg(a.publish({ "content.json": model }));
	const one = preview();
	assert.match(one, /<polygon points="-60,12/);
	assert.match(one, /<ellipse cx="340" cy="76"/);
	assert.match(one, /marker-end="url\(#arrow\)"/);
	assert.match(one, /Source/);
	assert.match(one, /drains/);
	model.nodes[1].y = -100;
	model.edges = [];
	const two = preview();
	assert.match(two, /<ellipse cx="340" cy="-61"/);
	assert.doesNotMatch(two, /<polyline|drains/);
});

test("preview: whiteboard draws authored shapes, connectors and pen coordinates; diagram uses connected nodes", (t) => {
	const a = fixture(t, "whiteboard");
	const svg = a.svg(
		a.publish({
			"content.json": {
				items: [
					{ id: "one", type: "sticky", x: 0, y: 20, w: 80, h: 40, text: "Tide", color: "#ffd965" },
					{ id: "two", type: "rectangle", x: 140, y: 20, w: 85, h: 45, text: "Marsh" },
					{ type: "arrow", from: "one", to: "two" },
					{
						type: "pen",
						points: [
							[10, -2],
							[34, 7],
							[70, -1],
						],
					},
				],
			},
		}),
	);
	assert.match(svg, /#ffd965/);
	assert.match(svg, /Tide/);
	assert.match(svg, /Marsh/);
	assert.match(svg, /marker-end=/);
	assert.match(svg, /points="10,-2 34,7 70,-1"/);
	const d = fixture(t, "diagram"),
		diagram = d.svg(
			d.publish({
				"content.json": {
					direction: "right",
					nodes: [
						{ id: "out", label: "Estuary" },
						{ id: "in", label: "Stream" },
					],
					edges: [{ from: "in", to: "out", label: "feeds" }],
				},
			}),
		);
	assert.match(diagram, /Estuary/);
	assert.match(diagram, /Stream/);
	assert.match(diagram, /feeds/);
	assert.match(diagram, /marker-end=/);
});

test("preview: slides and dashboards show their authored data; live values and scripts are not run", (t) => {
	const a = fixture(t, "slides"),
		s = a.svg(
			a.publish({
				"content.json": {
					title: "Navigation",
					theme: { background: "#333333", foreground: "#ffffff" },
					slides: [{ title: "Read the shoreline", layout: "bullets", bullets: ["Watch the kelp"], notes: "Presenter only" }],
				},
			}),
		);
	assert.match(s, /#333333/);
	assert.match(s, /Read the shoreline/);
	assert.match(s, /Watch the kelp/);
	assert.doesNotMatch(s, /Presenter only/);
	const d = fixture(t, "dashboard"),
		dashboard = d.svg(
			d.publish({
				"content.json": {
					title: "Visitors",
					tiles: [
						{ title: "Bookings", type: "number", value: 184, unit: "visits" },
						{ title: "Last count", type: "bar", series: [{ label: "Fri", value: 42 }] },
					],
				},
			}),
		);
	assert.match(dashboard, /Bookings/);
	assert.match(dashboard, /184 visits/);
	assert.match(dashboard, /Fri 42/);
});

test("preview: empty and malformed models remain bounded, with no invented graph nodes", (t) => {
	const a = fixture(t, "graph");
	assert.match(a.svg(0), /No content yet/);
	for (const source of ["{}", "{not json", { nodes: [], edges: [] }]) assert.match(a.svg(a.publish({ "content.json": source })), /No nodes yet/);
	const nodes = Array.from({ length: 1024 }, (_, i) => ({ id: `node${i}`, text: "Wide".repeat(100), x: i * 20, y: i * 10, w: 75, h: 40 }));
	assert.ok(a.svg(a.publish({ "content.json": { nodes, edges: [] } })).length < 32000);
	assert.throws(() => galleryPreview(a.store, a.id, "../../", "html", "Title"), /Invalid version/);
});
