import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { act } from "../extensions/lib/chat-act.ts";

test("plan keys may name earlier tasks; IDs must already exist before the plan", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-plan-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "chat.jsonl");
	const call = (args) => act(file, { id: "main@1234", name: "main" }, false, args);
	call({ action: "create", title: "existing" });
	call({ action: "say", text: "message" });
	const before = readFileSync(file, "utf8");
	const first = { key: "1", title: "new" };
	for (const [second, reason] of [
		[{ key: "1" }, "Two tasks have the key 1"],
		[{ key: "b", needs: ["later"] }, "b needs later, which is no earlier key in the plan and no task id"],
		[{ key: "b", needs: [3] }, "b needs #3, which does not exist"],
		[{ key: "b", needs: ["#3"] }, "b needs #3, which does not exist"],
		[{ key: "b", needs: [2] }, "b needs #2, which is a message"],
	]) {
		assert.throws(() => call({ action: "plan", tasks: [first, { title: "bad", ...second }, { key: "later", title: "last" }] }), { message: reason });
		assert.equal(readFileSync(file, "utf8"), before);
	}
	assert.equal(call({ action: "plan", tasks: [first, { key: "b", title: "dependent", needs: ["1", 1, "#1"] }] }), "Added 2 tasks:\n#3 1 (ready) new\n#4 b (waiting) dependent");
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8").trimEnd().split("\n").at(-1)).needs, [3, 1, 1]);
});
