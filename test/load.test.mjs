import assert from "node:assert/strict";
import { test } from "node:test";
import { startPi } from "./harness.mjs";

test("every extension loads, and its commands are there", async () => {
	const pi = await startPi(() => ({ text: "ok" }));
	try {
		const { commands } = await pi.request({ type: "get_commands" });
		const names = commands.filter((command) => command.source === "extension").map((command) => command.name);
		for (const name of ["adhd", "agents", "artifacts", "browser", "chat", "fidget", "graph", "grouped", "omfg", "todos", "vocab", "yolo"]) assert.ok(names.includes(name), `/${name} is missing; got ${names.join(", ")}`);
		const errors = pi.events.filter((event) => event.type === "extension_error");
		assert.deepEqual(errors, []);
	} finally {
		await pi.close();
	}
});
