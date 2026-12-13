import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getOsc8LinkAtColumn, Markdown, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme } from "../extensions/lib/live.ts";

const marked = /\x1b\[4:3m(?:\x1b\[58:[\d:]+m)?(.*?)\x1b\[59m\x1b\[24m/g;
const underlined = rows => rows.flatMap(row => [...row.matchAll(marked)].map(m => m[1]));

test("all displayed mentions use the dictionary, without changing text, layout or link actions", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-vocab-"));
	const oldDir = process.env.PI_CODING_AGENT_DIR, sub = process.env.PI_SUBAGENT, caps = getCapabilities();
	process.env.PI_CODING_AGENT_DIR = dir;
	delete process.env.PI_SUBAGENT;
	t.after(() => {
		if (oldDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldDir;
		if (sub !== undefined) process.env.PI_SUBAGENT = sub;
		setCapabilities(caps);
		rmSync(dir, { recursive: true, force: true });
	});
	writeFileSync(join(dir, "vocab.json"), JSON.stringify({ Mutex: "A lock.", "vector clock": "An ordering.", clock: "A timekeeper.", "C++": "A language." }));
	initTheme("dark", false);
	setCapabilities({ ...caps, hyperlinks: true });
	const theme = { ...getMarkdownTheme(), bold: s => `\x1b[1m${s}\x1b[22m` };
	const md = s => new Markdown(s, 0, 0, theme);
	const source = "界 mutex, **a Mutex**; MUTEX. mutexes _mutex lock_mutex émutex C++. `mutex` [clock](https://example.org/mutex)";
	const before = md(source).render(100).map(stripTerminalSequences);
	const handlers = {}, vocab = (await import("../extensions/vocab.ts")).default;
	vocab({ on: (name, fn) => handlers[name] = fn, registerCommand() {}, registerShortcut() {} });
	const popups = [];
	await handlers.session_start({}, { mode: "tui", sessionManager: { getBranch: () => [{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "plain mutex" }] } }] },
		ui: { custom: factory => { const popup = factory({requestRender() {}}, liveTheme(), {}, () => {}); popups.push(popup.render(48).map(stripTerminalSequences).join("\n")); } } });
	const click = async (component, x, y, width) => {
		const handled = component.handleMouse({ type: "click", button: "left", x, y, width });
		await Promise.resolve();
		return handled;
	};
	const message = md(source), rows = message.render(100);
	assert.deepEqual(rows.map(stripTerminalSequences), before);
	assert.deepEqual(underlined(rows), ["mutex", "Mutex", "MUTEX", "C++", "mutex", "clock"]);
	assert.ok(rows[0].includes("\x1b[1ma "), "retain the surrounding bold text");
	assert.ok(!rows.join("").includes("pi-vocab:"));
	assert.strictEqual(message.render(100), rows, "reuse an unchanged frame");
	const column = word => visibleWidth(before[0].slice(0, before[0].indexOf(word)));
	assert.deepEqual(await click(message, column("MUTEX"), 0, 100), { handled: true });
	assert.match(popups.at(-1), /▸ Mutex •/, "plain mentions count as used in this chat");
	const link = visibleWidth(before[0].slice(0, before[0].lastIndexOf("clock")));
	assert.equal(getOsc8LinkAtColumn(rows[0], link), "https://example.org/mutex");
	assert.equal(await click(message, link, 0, 100), undefined);
	assert.equal(await click(message, column("mutexes"), 0, 100), undefined);

	const phrase = md("vector **clock** clock mutex");
	const narrow = phrase.render(4);
	assert.deepEqual(underlined(narrow), ["vect", "or", "cloc", "k", "cloc", "k", "mute", "x"]);
	for (const [y, term] of [[1, "vector clock"], [3, "vector clock"], [4, "clock"], [7, "Mutex"]]) {
		assert.deepEqual(await click(phrase, 0, y, 4), { handled: true });
		assert.ok(popups.at(-1).includes(`▸ ${term} `));
	}
	assert.deepEqual(underlined(md("```js\nconst mutex = 'mutex';\n```").render(80)), ["mutex", "mutex"]);
	const learned = md("latch, latch");
	assert.deepEqual(underlined(learned.render(40)), []);
	await handlers.message_end({message: {role:"assistant", content:[{type:"text", text:"**latch**<!-- vocab\nlatch | A fastening.\n-->"}]}});
	assert.deepEqual(underlined(learned.render(40)), ["latch", "latch"], "newly learned terms update existing frames");
});
