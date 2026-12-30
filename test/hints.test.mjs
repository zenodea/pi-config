import assert from "node:assert/strict";
import { test } from "node:test";
import { ExtensionSelectorComponent, initTheme, ThinkingSelectorComponent, UserMessageSelectorComponent } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider, stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import hints from "../extensions/hints.ts";

function draw(selector, width, height) {
	const before = Object.getOwnPropertyDescriptor(process.stdout, "rows");
	try {
		Object.defineProperty(process.stdout, "rows", { value: height, configurable: true });
		const rows = selector.render(width);
		assert.ok(rows.length <= height);
		return rows.map(row => stripTerminalSequences(row)).join("\n");
	} finally {
		if (before) Object.defineProperty(process.stdout, "rows", before);
		else delete process.stdout.rows;
	}
}

function setup(names = []) {
	initTheme("dark", false);
	const events = {};
	hints({ on: (key, fn) => events[key] = fn });
	let provider;
	events.session_start({}, { mode: "tui", ui: { addAutocompleteProvider(wrap) {
		provider = wrap(new CombinedAutocompleteProvider(names.map(name => ({ name })), process.cwd()));
	} } });
	return {
		menu: async text => (await provider.getSuggestions([text], 0, text.length, { signal: new AbortController().signal }))?.items,
		submit: (text, source = "interactive") => events.input({ source, text }),
	};
}

test("short skills complete and run without stealing another command's name", async () => {
	const { menu, submit } = setup(["release", "skill:review", "skill:release"]);
	assert.deepEqual((await menu("/re")).map(item => item.label).sort(), ["/release", "/review"]);
	assert.equal((await menu("/rev"))[0].value, "review");
	assert.equal((await menu("/skill:rel"))[0].value, "skill:release");
	assert.deepEqual(await submit("/review now"), { action: "transform", text: "/skill:review now" });
	assert.equal(await submit("/release now"), undefined);
	assert.equal(await submit("/skill:release now"), undefined);
	assert.equal(await submit("/review", "extension"), undefined);
	assert.equal(await submit("explain /review"), undefined);
});

test("wrapped menu rows keep the selected option and its original index across resizes", () => {
	setup();
	let picked;
	const choices = Array.from({ length: 70 }, (_, i) => `Artifact ${i + 1}: a long title for a small window`);
	const selector = new ExtensionSelectorComponent("Artifacts", choices, value => picked = value, () => {});
	for (const [key, n] of [["\x1b[6~", 11], ["\x1b[5~", 1], ["\x1b[F", 70], ["\x1b[H", 1], ["\x1b[F", 70], ["k", 69]]) {
		selector.handleInput(key);
		for (const [width, height] of [[35, 12], [20, 8], [100, 32]]) {
			const text = draw(selector, width, height);
			assert.ok(text.includes(`→ Artifact ${n}:`) && text.includes(`(${n}/70)`), text);
		}
	}
	selector.handleInput("\r");
	assert.equal(picked, choices[68]);
});

test("choice text cannot impersonate the cursor or a key hint", () => {
	setup();
	const menu = new ExtensionSelectorComponent("Choose", ["→ See documentation", "Do nothing", "Open", "Discard", "Go back", "Cancel"], () => {}, () => {});
	menu.handleInput("\x1b[F");
	assert.match(draw(menu, 25, 6), /→ Cancel/);
	const fork = new UserMessageSelectorComponent([{ id: "1", text: "How to change the title?" }], () => {}, () => {});
	assert.match(draw(fork, 80, 24), /How to change the title\?/);
});

test("removing hints preserves the native thinking filter", () => {
	setup();
	const menu = new ThinkingSelectorComponent("low", ["low", "high"], () => {}, () => {});
	assert.doesNotMatch(draw(menu, 100, 24), /to select|cycles thinking levels/);
	for (const key of "high") menu.handleInput(key);
	const filtered = draw(menu, 100, 24);
	assert.match(filtered, /high/);
	assert.doesNotMatch(filtered, /\blow\b/);
});

test("fullscreen routes paging to the menu instead of the transcript", () => {
	setup();
	const tui = new TuiAltScreen({ columns: 80, rows: 24, write() {}, hideCursor() {}, showCursor() {} });
	tui.requestRender = tui.requestViewRender = () => {};
	const view = tui.getPrimaryScrollView(), rect = { x: 0, y: 0, width: 80, height: 10 };
	view.updateLayout(80, 10, () => {});
	tui.currentLayout = { primaryScrollView: view, root: { rect, clip: rect, children: [], component: view, scrollView: view, scrollContentLines: Array(80).fill("message") } };
	const top = view.scrollTop;
	const menu = new ExtensionSelectorComponent("Instructions", Array.from({ length: 70 }, (_, i) => `Choice ${i + 1}`), () => {}, () => {});
	tui.setFocus(menu);
	for (const [key, n] of [["\x1b[6~", 11], ["\x1b[F", 70], ["\x1b[5~", 60]]) {
		tui.handleTerminalInput(key);
		assert.ok(draw(menu, 80, 24).includes(`→ Choice ${n}`));
		assert.equal(view.scrollTop, top);
	}
});

test("paging a long approval reveals every line without changing the answer", () => {
	setup();
	const body = Array.from({ length: 40 }, (_, i) => `echo step ${i + 1}`).join("\n");
	let answer;
	const menu = new ExtensionSelectorComponent(body, ["Deny", "Allow"], value => answer = value, () => answer = "cancel");
	const seen = new Set();
	for (const key of ["\x1b[6~", "\x1b[5~"]) {
		for (let i = 0; i < 12; i++) {
			const text = draw(menu, 60, 12);
			assert.match(text, /→ Deny/);
			assert.match(text, /\d+–\d+\/40/);
			for (const [line] of text.matchAll(/echo step \d+/g)) seen.add(line);
			menu.handleInput(key);
		}
		assert.equal(seen.size, 40);
		seen.clear();
	}
	menu.handleInput("\x1b");
	assert.equal(answer, "cancel");
});
