import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, Image, setCapabilities, stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { USER_HEAD } from "../extensions/lib/live.ts";
import pinnedPrompt from "../extensions/pinned-prompt.ts";

test("the pinned prompt leaves the visible part of a scrolling Kitty image below it", async t => {
	initTheme("dark", false);
	const caps = getCapabilities();
	setCapabilities({ ...caps, images: "kitty" });
	const terminal = { columns: 48, rows: 8, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new TuiAltScreen(terminal, false);
	const events = {};
	pinnedPrompt({ on: (name, fn) => events[name] = fn });
	await events.session_start({}, { hasUI: true, ui: { setWidget: (_, factory) => factory(tui) } });
	t.after(async () => { await events.session_shutdown(); tui.stop(); setCapabilities(caps); });

	// 180 × 180 PNG, displayed in 20 columns and 10 rows.
	const png = "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0AQMAAAAHA5RxAAAAA1BMVEX/AAAZ4gk3AAAAG0lEQVRYw+3BAQ0AAADCoPdPbQ43oAAAAAC+DRDgAAH9lyBvAAAAAElFTkSuQmCC";
	const image = new Image(png, "image/png", { fallbackColor: s => s }, { maxWidthCells: 20 });
	let rows = [USER_HEAD, "Show me\x1b]133;B\x07", "before", "before", ...image.render(48), "caption", ...Array(8).fill("after")];
	tui.addChild({ render: () => rows, invalidate() {} });
	tui.start();
	tui.doRender();
	const scroll = top => {
		tui.getPrimaryScrollView().scrollTo(top);
		tui.doRender();
		const screen = tui.getScreenLines();
		assert.match(stripTerminalSequences(screen[0]), /Show me/);
		return screen;
	};
	assert.match(scroll(2)[2], /,y=0,h=108,r=6;/, "bottom edge only");
	assert.match(scroll(4)[1], /,y=18,h=126,r=7;/, "prompt covers the first image row");
	assert.match(scroll(5)[1], /,y=36,h=126,r=7;/, "both edges");
	const topOnly = scroll(9);
	assert.match(topOnly[1], /,y=108,h=72,r=4;/);
	assert.match(topOnly[5], /caption/);
	assert.match(scroll(12)[1], /,y=162,h=18,r=1;/, "last visible row");
	assert.ok(!scroll(13).some(line => line.includes("\x1b_G")));
	assert.match(scroll(2)[2], /,y=0,h=108,r=6;/, "scroll back without changing the original image");
	scroll(5);
	rows = [...rows.slice(0, 4), ...Array(10).fill("collapsed"), ...rows.slice(14)];
	tui.requestRender();
	assert.ok(!scroll(5).some(line => line.includes("\x1b_G")), "a collapsed image disappears in the same frame");
});
