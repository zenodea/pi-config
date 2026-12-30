import assert from "node:assert/strict";
import { test } from "node:test";
import { startPi } from "./harness.mjs";

test("every extension loads, and its commands are there", async () => {
	let tools;
	const pi = await startPi((request) => {
		tools = request.tools;
		return { text: "ok" };
	}, { files: { "agent/browser.json": '{"enabled":true}' } });
	try {
		const { commands } = await pi.request({ type: "get_commands" });
		const names = commands.filter((command) => command.source === "extension").map((command) => command.name);
		for (const name of ["adhd", "agents", "artifacts", "chat", "graph", "grouped", "omfg", "tetris", "todos", "vocab", "yolo"]) assert.ok(names.includes(name), `/${name} is missing; got ${names.join(", ")}`);
		for (const name of ["browser", "fidget"]) assert.ok(!names.includes(name), `/${name} was retired`);
		await pi.run("hello");
		assert.ok(!tools.some(name => name.startsWith("browser_")), "old browser settings cannot reactivate tools");
		for (const name of ["web_fetch", "web_search", "artifact", "graph"]) assert.ok(tools.includes(name), name);
		const errors = pi.events.filter((event) => event.type === "extension_error");
		assert.deepEqual(errors, []);
	} finally {
		await pi.close();
	}
});
