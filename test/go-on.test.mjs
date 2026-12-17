import assert from "node:assert/strict";
import { test } from "node:test";
import { lastReply, startPi } from "./harness.mjs";

test("a reply that stops at a colon is continued once per prompt, and any other reply is left alone", async () => {
	const asked = [];
	const replies = { plain: ["Done: all of it."], figure: ["**Here is how it fits:**", "The rest."], stuck: ["First:", "Second:", "never asked for"] };
	let left = [];
	const pi = await startPi(({ last }) => {
		if (replies[last.text]) left = [...replies[last.text]];
		else asked.push(last.text);
		return { text: left.shift() ?? "ok" };
	});
	try {
		assert.equal(lastReply(await pi.run("plain")), "Done: all of it.");
		assert.equal(asked.length, 0);
		assert.equal(lastReply(await pi.run("figure")), "The rest.");
		assert.equal(asked.length, 1);
		assert.match(asked[0], /ended on a colon/);
		assert.equal(lastReply(await pi.run("stuck")), "Second:");
		assert.equal(asked.length, 2);
	} finally {
		await pi.close();
	}
});
