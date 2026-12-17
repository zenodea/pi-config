import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canvasBoardCount, galleryPreview } from "../extensions/artifact/preview.ts";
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
