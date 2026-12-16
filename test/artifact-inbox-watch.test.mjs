import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Store } from "../extensions/artifact/store.ts";

function makeStore(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-inbox-watch-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return new Store(dir);
}

test("inbox watcher notices a burst from another store without waiting for the fallback", async t => {
	const store = makeStore(t);
	const writer = new Store(store.agentDir);
	const id = writer.create({ title: "Test", kind: "html", cwd: store.agentDir });
	writer.addVersion(id, [{ path: "index.html", bytes: Buffer.from("<p>Test</p>") }]);
	const scans = [];
	const stop = store.watchInbox(() => scans.push(store.readInbox(id).length));
	try {
		await sleep(200);
		assert.deepEqual(scans, [0]);
		for (let i = 0; i < 3; i++) writer.appendInbox(id, { type: "message", text: `hello ${i}` });
		await sleep(350);
		assert.deepEqual(scans, [0, 3]);
	} finally { stop(); }
	writer.appendInbox(id, { type: "message", text: "after shutdown" });
	await sleep(150);
	assert.deepEqual(scans, [0, 3]);
});

test("idle galleries reconcile after 30 seconds rather than every second, and stop on disposal", t => {
	const store = makeStore(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let scans = 0;
	const stop = store.watchInbox(() => scans++);
	try {
		t.mock.timers.tick(100);
		t.mock.timers.tick(29_000);
		assert.equal(scans, 1);
		t.mock.timers.tick(1_000);
		assert.equal(scans, 2);
	} finally { stop(); }
	t.mock.timers.tick(60_000);
	assert.equal(scans, 2);
});
