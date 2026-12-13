import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AssistantMessageComponent, getMarkdownTheme, initTheme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { colorToHex, foregroundAnsi, indexedColor, rgbColor, stripTerminalSequences as plain, visibleWidth } from "@earendil-works/pi-tui";
import chatExtension from "../extensions/chat.ts";
import { ChatScreen } from "../extensions/lib/chat-screen.ts";
import { Chat } from "../extensions/lib/chat.ts";
import { readDisplayName } from "../extensions/lib/display-name.ts";
import { liveTheme } from "../extensions/lib/live.ts";
import { MessageBody } from "../extensions/lib/message-body.ts";
import { noteColor } from "../extensions/lib/notes.ts";
import { Reader } from "../extensions/lib/reader.ts";
import thinking from "../extensions/thinking.ts";
import prompts from "../extensions/user-message.ts";

initTheme("dark", false);
const theme = liveTheme(), markdown = getMarkdownTheme();
prompts({});
thinking({ on() {} });

const code = "const a = '界';\n  return a;";
const text = `For @parser:\n\n\`\`\`js\n${code}\n\`\`\`\n\nDone.`;
const click = (component, width, y) => component.handleMouse({ type: "click", button: "left", x: 6, y, width, height: component.render(width).length });

test("main and /chat use the personal display name, not a new chat identity", t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-display-name-")), previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
		prompts({}); rmSync(dir, { recursive: true, force: true });
	});
	const settings = join(dir, "settings.json");
	assert.equal(readDisplayName(dir), "You");
	for (const raw of ["{", "{}", "null", ...[42, "   ", "one\ntwo", "\x1b[31mname"].map(displayName => JSON.stringify({ displayName }))]) {
		writeFileSync(settings, raw); assert.equal(readDisplayName(dir), "You");
	}
	const user = new UserMessageComponent("Hi @you");
	for (const [setting, name, initial] of [["  🧑‍💻 Avery  ", "🧑‍💻 Avery", "🧑‍💻"], ["", "You", "Y"]]) {
		writeFileSync(settings, JSON.stringify({ displayName: setting })); prompts({}); user.invalidate();
		const chat = new Chat(), screen = new ChatScreen({ requestRender() {}, terminal: { rows: 40 } }, theme, {}, { read: () => chat, marks: () => ({}), mark() {} }, "Project", () => {}, markdown);
		const label = ` ${initial}  ${name}`;
		assert.ok(plain(user.render(80)[0]).startsWith(label));
		assert.equal(plain(screen.said({ by: "you", text: "Hi @you", at: 0 }, 80)[0]), label);
		assert.equal(plain(screen.who("parser@123", 0)), " P  parser");
		assert.ok(user.render(80).map(plain).some(line => line.includes("Hi @you")));
	}
});

test("user and streaming assistant bodies match /chat across wraps, updates and comments", () => {
	const chat = new Chat();
	const screen = new ChatScreen({ requestRender() {}, terminal: { rows: 40 } }, theme, {}, { read: () => chat, marks: () => ({}), mark() {} }, "Project", () => {}, markdown);
	const assistant = new AssistantMessageComponent();
	for (const source of ["For @parser:", text, 'Notes on what you wrote:\n\n[1] "The passage"\n' + text]) {
		const user = new UserMessageComponent(source);
		assistant.updateContent({ content: [{ type: "text", text: source }] }, true);
		for (const width of [58, 19, 5, 2, 42]) {
			const inChat = screen.said({ text: source, by: "you", at: 0 }, width).slice(1);
			const fromUser = user.render(width).slice(1);
			const reply = assistant.render(width).slice(2); // spacer and author
			assert.deepEqual(fromUser.map(plain), inChat.map(plain));
			assert.deepEqual(reply.map(plain), inChat.map(plain));
			assert.ok([...fromUser, ...reply].every(line => visibleWidth(line) <= width));
		}
	}
	assistant.updateContent({ content: [{ type: "toolCall", id: "1", name: "read" }] });
	assert.deepEqual(assistant.render(40), [], "no orphan author on a tool-only reply");
	assistant.updateContent({ content: [], stopReason: "error", errorMessage: "test failure" });
	assert.match(assistant.render(40).map(plain).join(""), /Error: test failure/);
});

test("only authored text is readable, even when an expanded notification or thought says exactly the same thing", () => {
	let notify;
	chatExtension({ on() {}, events: { on() {} }, registerMessageRenderer(_, render) { notify = render; }, registerTool() {}, registerCommand() {}, registerShortcut() {} });
	const text = "Ran export.";
	const notice = notify({ content: `[chat #4]\n${text}`, details: { brief: "reply from export-queue" } }, { expanded: true }, theme);
	const thought = new AssistantMessageComponent({ content: [{ type: "thinking", thinking: text }] });
	thought.setHideThinkingBlock(false);
	const error = new AssistantMessageComponent({ content: [], stopReason: "error", errorMessage: text });
	const noise = [...thought.render(80), ...notice.render(80), ...error.render(80), "Failed export · 1 failed"];
	const reader = new Reader();
	reader.start(noise, 0, noise.length);
	assert.equal(reader.active, false);
	assert.equal(reader.locate(noise, text, 0), undefined);
	const prompt = new UserMessageComponent(text).render(80);
	const reply = new AssistantMessageComponent({ content: [{ type: "text", text: "All done." }] }).render(80);
	const rows = [...prompt, ...noise, ...reply];
	reader.start(rows, 0, rows.length); reader.move(rows, "gg");
	assert.equal(reader.text(rows), text);
	for (const key of ["j", "]", "}", ")"]) {
		reader.move(rows, "gg"); reader.move(rows, key);
		assert.equal(reader.text(rows), "All done.", key);
	}
	const promptSpan = reader.locate(rows, text, rows.length);
	assert.ok(promptSpan[0].row < prompt.length, "reattach comments only to the real prompt");
	const replaced = rows.slice(); replaced[promptSpan[0].row] = plain(rows[promptSpan[0].row]);
	assert.equal(reader.matches(replaced, promptSpan, text), false, "identical tool text at a saved comment's old coordinates is not its passage");
});

test("the top-right border shows only the fence language and stays aligned on resize", () => {
	for (const [info, label] of [["python", "python"], ["c++ linenos", "c++"], ["", ""]]) {
		const copied = [];
		const body = new MessageBody(`\`\`\`${info}\nx\n\`\`\``, theme, markdown, undefined, s => copied.push(s));
		for (const width of [40, 13, 10]) {
			const [top, code, bottom] = body.render(width).map(line => plain(line).trimEnd());
			assert.match(top, /^    ╭┄.*╮$/);
			if (label && width === 40) assert.ok(top.endsWith(` ${label} ┄╮`));
			if (!label) assert.match(top, /╭┄+╮$/);
			assert.ok(visibleWidth(top) <= width);
			assert.equal(visibleWidth(top), visibleWidth(code));
			assert.equal(visibleWidth(top), visibleWidth(bottom));
			click(body, width, 0);
			assert.equal(copied.at(-1), "x");
		}
	}
});

test("clicking any boxed code row copies the whole block; the reader selects code without its border", () => {
	const copied = [];
	const body = new MessageBody(text + "\n\n```\nsecond\n```", theme, markdown, undefined, value => copied.push(value), undefined, true);
	for (const width of [50, 15, 40]) {
		const rows = body.render(width);
		const top = rows.findIndex(line => plain(line).includes("╭┄"));
		assert.ok(top > 0);
		assert.equal(click(body, width, top + 1)?.handled, true);
		assert.equal(copied.at(-1), code);
		click(body, width, rows.findLastIndex(line => plain(line).includes("╰┄")));
		assert.equal(copied.at(-1), "second");
		assert.equal(click(body, width, 0), undefined);
		const reader = new Reader();
		reader.start(rows, top + 1, 1);
		assert.equal(reader.cursor.row, top + 1);
		assert.doesNotMatch(reader.text(rows), /┆|┄/);
		const [span] = reader.selection(rows).spans;
		reader.move(rows, "0"); assert.equal(reader.cursor.col, span.start);
		reader.move(rows, "$"); assert.equal(reader.cursor.col, span.end - 1);
	}
});

test("comment colors exclude aliases of the accent, including after 256-color conversion or a theme change", () => {
	const colors = { accent: rgbColor(255, 0, 0), warning: indexedColor(196), syntaxFunction: rgbColor(254, 0, 0), syntaxKeyword: indexedColor(39), success: indexedColor(41), error: indexedColor(196) };
	for (const mode of ["truecolor", "256color"]) {
		const theme = { colors: { ...colors }, getColorMode: () => mode };
		for (const accent of [colors.accent, colors.syntaxKeyword, indexedColor(220)]) {
			theme.colors.accent = accent;
			for (let n = 1; n <= 10; n++) {
				const chosen = noteColor(theme, n);
				assert.notEqual(colorToHex(chosen), colorToHex(accent));
				assert.notEqual(foregroundAnsi(chosen, mode), foregroundAnsi(accent, mode));
			}
		}
		for (const token of Object.keys(theme.colors)) theme.colors[token] = indexedColor(39);
		assert.notEqual(colorToHex(noteColor(theme, 1)), colorToHex(theme.colors.accent));
	}
});
