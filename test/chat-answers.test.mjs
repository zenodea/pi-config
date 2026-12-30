import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "../extensions/lib/chat-act.ts";
import { change, chatFile, readChat, say, YOU } from "../extensions/lib/chat.ts";
import { startPi } from "./harness.mjs";

const main = { name: "main", id: "main@aaaa" };
const peer = { name: "peer", id: "peer@bbbb" };

async function room(t, name, brain) {
	const pi = await startPi(brain, { persist: true, env: { PI_CHAT_PROJECT: "test", ...(name === "main" ? {} : { PI_SUBAGENT: name }) } });
	t.after(() => pi.close());
	await pi.request({ type: "get_state" });
	const file = chatFile(pi.agentDir, "test");
	if (name !== "main") await change(file, (_, add, at) => add({ type: "agent", by: main.id, at, name, parent: "main", harness: "pi" }));
	const dm = (text, by = YOU) => act(file, by, by === YOU, { action: "dm", text, to: [name] });
	const send = async write => {
		const from = pi.events.length;
		await write();
		await pi.until(event => event.type === "agent_settled", { from });
		return readChat(file).threads;
	};
	return { file, dm, send };
}

for (const name of ["main", "scout"]) {
	test(`${name} answers only user DMs, once, in their own thread`, async t => {
		const { dm, send } = await room(t, name, ({ last }) => {
			if (last.text.endsWith("How is it going?")) return { text: "Here's an update:" };
			if (last.text.endsWith("say it there")) return { tool: "chat", args: { action: "dm", to: ["you"], text: "explicit" } };
			return { text: last.role === "tool" ? "already answered" : "all good" };
		});
		await send(() => dm("How is it going?"));
		await send(() => dm("say it there"));
		const threads = await send(() => dm("[chat #1 dm from you]", peer));
		assert.deepEqual(threads.map(thread => thread.replies.map(r => [r.text, r.to])), [
			[["all good", ["you"]], ["say it there", [name]], ["explicit", ["you"]]], [],
		]);
	});
}

for (const duringTool of [false, true]) {
	test(`a DM ${duringTool ? "between tools" : "during a final response"} does not replace a worker's report`, async t => {
		const result = "Outcome: succeeded\nResult: looked";
		const { file, dm, send } = await room(t, "scout", async ({ last }) => {
			if (last.text.includes("look at a.txt")) {
				await dm("How is it going?");
				return duringTool ? { tool: "chat", args: { action: "read" } } : { text: result, delay: 900 };
			}
			if (last.text.includes("your answer went to the user")) return { text: result };
			return { text: duringTool ? "Halfway" : "Outcome: succeeded\nResult: all good" };
		});
		const threads = await send(() => say(file, main, "look at a.txt", ["scout"]));
		assert.deepEqual(threads.filter(thread => thread.dm).flatMap(thread => thread.replies.map(r => r.text)), [duringTool ? "Halfway" : "Outcome: succeeded\nResult: all good"]);
		assert.deepEqual(threads.filter(thread => thread.report).map(thread => thread.text.split("\n\n")[0]), [result]);
	});
}
