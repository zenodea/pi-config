import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { AssistantMessageComponent, initTheme } from "@earendil-works/pi-coding-agent";
import { liveTheme } from "../extensions/lib/live.ts";
import { thinkingRuns } from "../extensions/lib/thoughts.ts";
import { thoughtRows } from "../extensions/lib/grouped.ts";
import thinking from "../extensions/thinking.ts";

const think = thinking => ({ type: "thinking", thinking });
const say = text => ({ type: "text", text });

test("thought rows time the whole run but include only its nonblank tree entries", () => {
	const content = [think(" "), think("one"), think("\n"), think("two"), think(""), say("break"), think(" "), { type: "toolCall" }, think("three")];
	assert.deepEqual(thinkingRuns(content), [
		{ first: 0, end: 4, last: false, members: [1, 3] },
		{ first: 8, end: 8, last: true, members: [8] },
	]);
	assert.deepEqual(thoughtRows({ timestamp: 5, content }), [["thought:5:1", "thought:5:3"], ["thought:5:8"]]);
});

test("a streaming thought moves into the tool tree, and show-all restores it in place", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-grouped-thinking-"));
	const oldDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		if (oldDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = oldDir;
		rmSync(dir, { recursive: true, force: true });
	});
	const grouped = await createJiti(import.meta.url).import("../extensions/grouped.ts", { default: true });
	initTheme("dark", false);
	const handlers = {};
	let renderer;
	const pi = { on: (name, fn) => (handlers[name] ??= []).push(fn), registerCommand() {}, registerToolRenderer: fn => renderer = fn };
	grouped(pi);
	thinking(pi);
	const fire = (name, ...args) => handlers[name]?.forEach(fn => fn(...args));
	fire("session_start", {}, { sessionManager: { getBranch: () => [] } });
	t.after(() => fire("session_shutdown"));
	const message = { role: "assistant", timestamp: 4, content: [think("Before"), say("Checking."), think("Inspect"), think(" "), think("Verify")] };
	fire("message_update", { message, assistantMessageEvent: { type: "thinking_delta" } });
	const assistant = new AssistantMessageComponent(message, true);
	assistant.updateContent(message, true);
	const render = component => component.render(80).map(plain).join("\n");
	assert.match(render(assistant), /Thought[\s\S]*Checking\.[\s\S]*Thinking/);
	const args = { path: "code.ts" };
	message.content.push({ type: "toolCall", id: "read1", name: "read", arguments: args });
	fire("message_end", { message });
	assistant.updateContent(message, false);
	const read = renderer("read", () => undefined);
	const context = { toolCallId: "read1", args };
	const group = read.renderCall(args, liveTheme(), context);
	read.renderResult({ content: [] }, { isPartial: false }, liveTheme(), context);
	const collapsed = () => {
		const text = render(assistant);
		assert.match(text, /Thought[\s\S]*Checking\./);
		assert.equal(text.match(/Thought/g)?.length, 1);
		assert.equal(render(group).match(/Thought/g)?.length, 2);
		assert.match(render(group), /Read code\.ts/);
	};
	collapsed();
	assistant.setHideThinkingBlock(false); // Ctrl+T in the interactive UI.
	assert.match(render(assistant), /Before[\s\S]*Checking\.[\s\S]*Inspect[\s\S]*Verify/);
	assert.doesNotMatch(render(group), /Thought|Inspect|Verify/);
	assistant.setHideThinkingBlock(true);
	collapsed();
});
