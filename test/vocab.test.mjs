import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getMarkdownTheme, initTheme } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getKeybindings, getOsc8LinkAtColumn, Markdown, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme } from "../extensions/lib/live.ts";
import { MessageBody } from "../extensions/lib/message-body.ts";
import { Chat } from "../extensions/lib/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";
import { OPEN_VOCAB } from "../extensions/lib/shortcuts.ts";

const marked = /\x1b\[4:3m(?:\x1b\[58:[\d:]+m)?(.*?)\x1b\[59m\x1b\[24m/g;
const underlined = rows => rows.flatMap(row => [...row.matchAll(marked)].map(m => m[1]));

test("only specific phrases and deliberately bold terms get vocabulary links in prose", async t => {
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
	writeFileSync(join(dir, "vocab.json"), JSON.stringify({ Mutex: "A lock.", "vector clock": "An ordering.", clock: "A timekeeper.", "C++": "A language.", key: "An identifier.", "memory address": "A location." }));
	writeFileSync(join(dir, "vocab-links.json"), JSON.stringify({ aliases: { address: "memory address", "vector clocks": "vector clock" } }));
	initTheme("dark", false);
	setCapabilities({ ...caps, hyperlinks: true });
	const theme = { ...getMarkdownTheme(), bold: s => `\x1b[1m${s}\x1b[22m` };
	const md = s => new Markdown(s, 0, 0, theme);
	const source = "界 mutex, **a Mutex**; **MUTEX**. mutexes _mutex lock_mutex émutex **C++**. `mutex` [clock](https://example.org/mutex)";
	const before = md(source).render(100).map(stripTerminalSequences);
	const handlers = {}, vocab = (await import("../extensions/vocab.ts")).default;
	const events = { on: (name, fn) => handlers[name] = fn, emit: name => handlers[name]() };
	vocab({ events, on: (name, fn) => handlers[name] = fn, registerCommand() {}, registerShortcut() {} });
	const sections = {};
	await handlers.before_agent_start({ systemPromptOptions: { sections } }, { hasUI: true });
	assert.match(sections.vocab, /general concept/);
	assert.match(sections.vocab, /standalone definition, at most 15 words/);
	await handlers.before_agent_start({ systemPromptOptions: { sections } }, { hasUI: false });
	assert.equal(sections.vocab, undefined);
	const popups = [];
	let popup;
	let reads = 0;
	const branch = [{ type: "message", message: { role: "assistant", content: [{ type: "text", get text() { reads++; return "plain mutex and latch"; } }] } }];
	await handlers.session_start({}, { mode: "tui", sessionManager: { getBranch: () => branch },
		ui: { custom: factory => { popup = factory({requestRender() {}}, liveTheme(), getKeybindings(), () => {}); popups.push(popup.render(48).map(stripTerminalSequences).join("\n")); } } });
	const click = async (component, x, y, width) => {
		const handled = component.handleMouse({ type: "click", button: "left", x, y, width });
		await Promise.resolve();
		return handled;
	};
	const message = md(source), rows = message.render(100);
	const column = word => visibleWidth(before[0].slice(0, before[0].indexOf(word)));
	assert.deepEqual(rows.map(stripTerminalSequences), before);
	assert.deepEqual(underlined(rows), ["MUTEX", "C++"]);
	assert.deepEqual(underlined(md("Press any key. **The key point** is to address this. *Clock*.").render(100)), []);
	assert.deepEqual(underlined(md("# Vector clock\n\n## Clock").render(80)), [], "headings keep their own styling");
	const aliases = md("A memory address and **address**.");
	assert.deepEqual(underlined(aliases.render(80)), ["memory address"], "aliases do not duplicate a definition");
	assert.equal(await click(message, column("mutex"), 0, 100), undefined, "a suppressed word is not a hidden click target");
	assert.ok(rows[0].includes("\x1b[1ma "), "retain the surrounding bold text");
	assert.ok(!rows.join("").includes("pi-vocab:"));
	assert.strictEqual(message.render(100), rows, "reuse an unchanged frame");
	assert.deepEqual(await click(message, column("MUTEX"), 0, 100), { handled: true });
	assert.match(popups.at(-1), /▸ Mutex •/, "plain mentions count as used in this chat");
	const link = visibleWidth(before[0].slice(0, before[0].lastIndexOf("clock")));
	assert.equal(getOsc8LinkAtColumn(rows[0], link), "https://example.org/mutex");
	assert.equal(await click(message, link, 0, 100), undefined);
	assert.equal(await click(message, column("mutexes"), 0, 100), undefined);

	const escaped = md("vector clock\\_id and vector clock, **C\\+\\+**");
	assert.equal(underlined(escaped.render(80)).join(""), "vector clockC++");
	assert.equal(await click(escaped, 1, 0, 80), undefined, "an escaped underscore is part of the identifier");
	assert.deepEqual(await click(escaped, 22, 0, 80), { handled: true });
	assert.deepEqual(await click(escaped, 35, 0, 80), { handled: true });
	assert.match(popups.at(-1), /▸ C\+\+/);
	const literal = new Markdown("**C\\+\\+**", 0, 0, theme, undefined, { preserveBackslashEscapes: true });
	assert.equal(stripTerminalSequences(literal.render(80)[0]).trim(), "C\\+\\+");
	assert.deepEqual(underlined(literal.render(80)), []);

	const table = new MessageBody("| name | value |\n| --- | --- |\n| vector clock | ok |", liveTheme(), theme);
	const lines = table.render(80).map(stripTerminalSequences);
	const y = lines.findIndex(line => line.includes("vector clock"));
	assert.equal(await click(table, 6, y, 80), undefined, "the centered table margin is not a link");
	assert.ok((await click(table, lines[y].indexOf("vector clock"), y, 80))?.handled);

	const joined = md("*vector clock* and vector clock.");
	assert.deepEqual(underlined(joined.render(80)), ["vector clock"]);
	assert.equal(await click(joined, 19, 0, 80), undefined, "repeated mentions have no hidden link");
	assert.deepEqual(underlined(md("vector clocks and vector clock").render(80)), ["vector clocks"]);
	assert.deepEqual(await click(joined, 6, 0, 80), { handled: true }, "the space belongs to the phrase");
	assert.match(popups.at(-1), /▸ vector clock/);
	assert.equal(await click(joined, 12, 0, 80), undefined, "the next space is outside the phrase");
	assert.deepEqual(underlined(md("vector clock").render(8)), ["vector", "clock"]);
	assert.deepEqual(md("vector clock").render(3).map(stripTerminalSequences), ["vec", "tor", "clo", "ck "]);
	assert.deepEqual(underlined(md("vector\nclock").render(80)), ["vector", "clock"]);
	const phrase = md("vector **clock** **clock** **mutex**");
	assert.deepEqual(underlined(phrase.render(80)), ["vector ", "clock", "clock", "mutex"]);
	const narrow = phrase.render(4);
	assert.deepEqual(underlined(narrow), ["vect", "or", "cloc", "k", "cloc", "k", "mute", "x"]);
	for (const [y, term] of [[1, "vector clock"], [3, "vector clock"], [4, "clock"], [7, "Mutex"]]) {
		assert.deepEqual(await click(phrase, 0, y, 4), { handled: true });
		assert.ok(popups.at(-1).includes(`▸ ${term} `));
	}
	assert.deepEqual(underlined(md("```js\nconst mutex = 'vector clock';\n```").render(80)), []);
	for (const hyperlinks of [false, true]) {
		setCapabilities({ ...caps, hyperlinks });
		const excluded = md("`vector clock` · [**clock**](https://example.org/clock) · vector `clock` · vector [clock](https://example.org) · **`mutex`**");
		assert.deepEqual(underlined(excluded.render(160)), []);
		assert.equal(await click(excluded, 1, 0, 160), undefined);
		assert.deepEqual(underlined(md("[vector clock](https://example.org) and `vector clock` then vector clock").render(96)), ["vector clock"]);
	}
	const streaming = md("vector clock\n\nvector clock\n\ntail");
	assert.deepEqual(underlined(streaming.render(72)), ["vector clock", "vector clock"]);
	streaming.setText("vector clock\n\nvector clock\n\ntail **mutex**, **mutex**");
	assert.deepEqual(underlined(streaming.render(72)), ["vector clock", "vector clock", "mutex"]);
	// The dim /chat preview must not leave an underline running to the end of the row.
	const chat = new Chat();
	chat.apply({ type: "task", id: 1, by: "alice", title: "Review" });
	chat.apply({ type: "settle", task: 1, by: "alice", state: "completed", text: "Outcome: checked the vector clock and more." });
	chat.apply({ type: "reply", on: 1, by: "alice", text: "界 **mutex** in a reply" });
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 24 } }, liveTheme(), { matches: () => false }, {
		read: () => chat, marks: () => undefined, mark() {}, vocab: () => events.emit(OPEN_VOCAB),
	}, "Project", () => {}, theme);
	const preview = screen.render(100).find(row => row.includes("Outcome:"));
	assert.ok(!preview.includes("\x1b[4:3m") && !preview.includes("\x1b[58:"));
	const beforeChat = popups.length;
	screen.handleInput("\x1bw"); // Alt+W works even with the sidebar focused.
	await Promise.resolve();
	assert.equal(popups.length, beforeChat + 1);
	assert.match(popups.at(-1), /^╭─ Vocabulary ─+ • this chat ─╮/);
	screen.handleInput("\x0c"); // enter #main
	const hit = async (word, width) => {
		const rendered = screen.render(width);
		assert.ok(rendered.every(line => !line.includes("chat:row:")));
		const y = rendered.findIndex(line => line.includes(word));
		assert.notEqual(y, -1);
		const row = stripTerminalSequences(rendered[y]);
		await click(screen, visibleWidth(row.slice(0, row.lastIndexOf(word))), y, width);
	};
	await hit("clock", 100);
	assert.equal(popups.length, beforeChat + 2);
	assert.match(popups.at(-1), /▸ vector clock/);
	for (const _ of ["pick the task", "open its thread"]) {
		const task = screen.render(120).map(stripTerminalSequences).findIndex(line => /✓ +Review/.test(line));
		assert.notEqual(task, -1);
		await click(screen, 40, task, 120);
	}
	screen.handleInput("a");
	await hit("mutex", 120);
	assert.match(popups.at(-1), /▸ Mutex/);
	screen.handleInput("\x1bw");
	await Promise.resolve();
	assert.equal(popups.length, beforeChat + 4);
	assert.equal(screen.input.getExpandedText(), "a");

	assert.equal(reads, 1, "opening and following links don't rescan saved replies");
	branch.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "now C++" }] } });
	await events.emit(OPEN_VOCAB);
	assert.match(popups.at(-1), /▸ C\+\+ •/);
	branch.pop();
	await events.emit(OPEN_VOCAB);
	assert.match(popups.at(-1), /▸ Mutex •/, "a branch switch removes terms used on the previous branch");
	const learned = md("**latch**, latch");
	assert.deepEqual(underlined(learned.render(40)), []);
	await handlers.message_end({message: {role:"assistant", content:[{type:"text", text:"**latch**<!-- vocab\nlatch | A fastening.\n-->"}]}});
	assert.deepEqual(underlined(learned.render(40)), ["latch"], "newly learned terms update existing frames");
	assert.strictEqual(message.render(100), rows, "unrelated frames are not rebuilt");
	await events.emit(OPEN_VOCAB);
	assert.match(popups.at(-1), /latch •/, "new terms also appear in older replies");
	const longer = md("vector **clock** protocol");
	longer.render(80);
	await handlers.message_end({ message: { role: "assistant", content: [{ type: "text", text: "<!-- vocab\nvector clock protocol | A long phrase.\n-->" }] } });
	assert.equal(underlined(longer.render(80)).join(""), "vector clock protocol");
	assert.strictEqual(message.render(100), rows);
	await click(message, column("MUTEX"), 0, 100);
	assert.match(popups.at(-1), /▸ Mutex •/, "an old link keeps its destination after adding a longer term");
	await handlers.message_end({ message: { role: "assistant", content: [{ type: "text", text: "<!-- vocab\nLatch | The latch on this project's specific door.\n-->" }] } });
	assert.equal(JSON.parse(readFileSync(join(dir, "vocab.json"), "utf8")).latch, "A fastening.", "a later chat cannot overwrite a saved definition");
	writeFileSync(join(dir, "vocab-links.json"), JSON.stringify({ aliases: { address: "key", "vector clocks": "vector clock" } }));
	await events.emit(OPEN_VOCAB);
	assert.deepEqual(underlined(aliases.render(80)), ["memory address", "address"], "retargeting an alias changes which mentions are duplicates");
	writeFileSync(join(dir, "vocab.json"), JSON.stringify({ Mutex: "A new definition.", Lock: "A lock." }));
	await events.emit(OPEN_VOCAB);
	assert.match(popups.at(-1), /A new definition\./);
	assert.deepEqual(underlined(learned.render(40)), [], "removing a term clears its old links");
	writeFileSync(join(dir, "vocab-links.json"), JSON.stringify({ aliases: { latch: "Lock" } }));
	await events.emit(OPEN_VOCAB);
	assert.deepEqual(underlined(learned.render(40)), ["latch"]);
	await click(learned, 1, 0, 40);
	assert.match(popups.at(-1), /▸ Lock •/, "a changed alias file refreshes both links and chat marks");

	const terms = Array.from({ length: 15 }, (_, i) => [`T${i}`, "definition"]);
	writeFileSync(join(dir, "vocab.json"), JSON.stringify(Object.fromEntries(terms)));
	await events.emit(OPEN_VOCAB);
	const count = () => stripTerminalSequences(popup.render(48).at(-1)).match(/\d+\/15/)[0];
	assert.equal(count(), "1/15");
	popup.handleInput("\x1b[6~");
	assert.equal(count(), "7/15");
	popup.handleInput("\x1b[5~");
	assert.equal(count(), "1/15");
});
