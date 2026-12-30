import assert from "node:assert/strict";
import { test } from "node:test";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { setCapabilities, stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { MessageBody } from "../extensions/lib/message-body.ts";
import { Reader } from "../extensions/lib/reader.ts";
import pinned from "../extensions/pinned-prompt.ts";
import { liveTheme, USER_HEAD } from "../extensions/lib/live.ts";
import figure from "../extensions/figure.ts";

initTheme("dark", false);

test("centering keeps prose indented, borders aligned and the original code copyable", () => {
	let copied;
	const body = new MessageBody("Hello\n\n```ts\nlet n=1;\n```\n\n| x | y |\n|---|---|\n|one|漢字|", liveTheme(), getMarkdownTheme(), undefined, text => copied = text, undefined, true);
	for (const width of [52, 21, 75]) {
		const rows = body.render(width).map(line => stripTerminalSequences(line));
		assert.equal(rows[0].trimEnd(), "    Hello");
		const framed = rows.filter(row => /^[┌├│└╭┆╰]/.test(row.trim()));
		assert.equal(framed.length, 8);
		for (const row of framed) {
			assert.equal(visibleWidth(row), width);
			assert.equal(row.search(/\S/), Math.floor((width - visibleWidth(row.trim())) / 2));
		}
		body.handleMouse({ type: "click", button: "left", x: width >> 1, y: 3, width });
		assert.equal(copied, "let n=1;");
	}
});

test("a line break inside a long path or identifier never inserts a space in its quote", () => {
	for (const [text, code] of [["Look at src/blocks/markdown/a_name_that_is_longer_than_the_row.rs.", false], ["send(a_name_that_is_much_longer_than_one_row_of_the_box)", true], ["Word boundary here. Next sentence.", false]]) {
		const source = code ? "```\n" + text + "\n```" : text;
		const body = new MessageBody(source, liveTheme(), getMarkdownTheme(), undefined, undefined, undefined, true);
		const reader = new Reader();
		const rows = body.render(40);
		reader.move(rows, "gg"); reader.move(rows, "{");
		const [passage] = reader.selection(rows);
		assert.equal(passage.text, text);
		for (const width of [90, 23]) assert.ok(reader.locate(body.render(width), passage));
	}
});

test("reflowing earlier code preserves both visual endpoints and the message owning a quote", () => {
	const messages = ["```\nsend(a_name_that_is_much_longer_than_one_row_of_the_box)\n```", "First. Second.", "First. Second."]
		.map(text => new MessageBody(text, liveTheme(), getMarkdownTheme(), undefined, undefined, undefined, true));
	const rows = width => messages.flatMap(body => ["\x1b]133;A\x07", ...body.render(width)]);
	const wide = rows(85), narrow = rows(26), reader = new Reader();
	reader.move(wide, "gg"); reader.move(wide, ")"); reader.visual(wide);
	assert.equal(reader.text(narrow), "First.");
	reader.move(wide, ")");
	const [passage] = reader.selection(wide);
	assert.equal(reader.locate(narrow, passage)[0].row, narrow.findLastIndex(line => line.includes("First.")));
	assert.equal(reader.locate(narrow.slice(0, -2), passage), undefined);
});

test("the pinned prompt occupies an overlay only while it is visible", async t => {
	const ui = new TuiAltScreen({ columns: 80, rows: 15, write() {}, hideCursor() {}, showCursor() {} });
	ui.requestRender = () => {};
	const events = {};
	pinned({ on: (name, fn) => events[name] = fn });
	await events.session_start({}, { hasUI: true, ui: { setWidget: (_, factory) => factory(ui) } });
	t.after(() => events.session_shutdown());
	assert.equal(ui.hasOverlayEntries, false);
	const view = { scrollTop: 2, viewportHeight: 10 };
	const root = { rect: { x: 0, y: 0, width: 80 }, scrollView: view, scrollContentLines: [USER_HEAD, "Hello\x1b]133;B\x07", "answer"] };
	ui.applySearchHighlights([], { primaryScrollView: view, root });
	assert.equal(ui.hasOverlayEntries, true);
	view.scrollTop = 0;
	ui.applySearchHighlights([], { primaryScrollView: view, root });
	assert.equal(ui.hasOverlayEntries, false);
});

test("an inline figure uses its rendered columns, not the size of its source image", () => {
	let tool;
	figure({ on() {}, registerTool(t) { tool = t; } });
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	const details = { png: "AAAA", widthPx: 360, heightPx: 120, source: "/tmp/demo.png" };
	const view = tool.renderResult({ details }, { expanded: false }, liveTheme(), { args: {}, showImages: true, outputPad: 2 });
	for (const width of [80, 25]) {
		const first = view.render(width)[0];
		const columns = Number(/\bc=(\d+)/.exec(first)[1]);
		assert.equal(first.indexOf("\x1b_G"), Math.floor((width - columns) / 2));
		assert.equal(visibleWidth(first), width);
	}
});
