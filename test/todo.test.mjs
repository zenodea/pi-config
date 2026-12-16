import assert from "node:assert/strict";
import { test } from "node:test";
import todo from "../extensions/todo.ts";

test("updating a restored todo leaves its branch result and panel unchanged", async () => {
	let tool, widget;
	const events = {}, branch = [];
	todo({ on: (name, fn) => (events[name] = fn), registerTool: (t) => (tool = t), registerCommand() {}, registerShortcut() {} });
	const ctx = { hasUI: true, sessionManager: { getBranch: () => branch }, ui: { setWidget: (_name, draw) => (widget = draw) } };
	const run = async (params) => (await tool.execute("call", params, undefined, undefined, ctx)).details;
	await run({ action: "create", subjects: ["plan", "build"] });
	const saved = await run({ action: "update", id: 2, status: "in_progress", activeForm: "building" });
	const expected = structuredClone(saved);
	branch.push({ type: "message", message: { role: "toolResult", toolName: "todo", details: saved } });
	await run({ action: "clear" });
	await events.session_tree({}, ctx);
	const panel = widget(undefined, { fg: (_color, text) => text });
	const changed = await run({ action: "update", id: 2, subject: "", activeForm: "" });
	assert.deepEqual(changed.tasks, [expected.tasks[0], { ...expected.tasks[1], activeForm: "" }]);
	assert.deepEqual(saved, expected);
	assert.match(panel.render(80)[0], /▶ #2 build \(building\)/);
	assert.equal((await run({ action: "create", subject: "ship" })).tasks.at(-1).id, 3);
});
