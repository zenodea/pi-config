import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const install = fileURLToPath(new URL("../install.sh", import.meta.url));
const viewer = fileURLToPath(new URL("../extensions/lib/browser-watch.mjs", import.meta.url));
const reset = "\x1b]22;\x07\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2048l\x1b[?25h\x1b[?1049l";

test("the installed manual viewer relays terminal bytes and restores terminal modes on close or refusal", { timeout: 10_000 }, async (t) => {
	// Keep the Unix socket short enough even on macOS; exercise paths requiring shell quoting.
	const dir = mkdtempSync("/tmp/pi watch's-");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const agent = join(dir, "agent");
	// Do not run git lfs against the real checkout during the install smoke test.
	writeFileSync(join(dir, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	execFileSync("bash", [install], { env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, PI_CODING_AGENT_DIR: agent } });
	const manual = join(agent, "browser-watch.mjs");
	assert.ok(lstatSync(manual).isFile()); // a pre-upgrade pi writing to this path cannot modify the source
	assert.equal(readFileSync(manual, "utf8"), readFileSync(viewer, "utf8"));

	// Simulate only the TTY raw-mode ioctl; the child process, Unix socket and terminal bytes are real.
	const tty = "data:text/javascript,process.stdin.setRawMode=(raw)=>{if(!raw)throw Error('expected raw mode')}";
	const path = join(dir, "watch.sock");
	const run = async () => {
		const child = spawn(process.execPath, ["--import", tty, manual, path]);
		t.after(() => child.kill());
		let output = "";
		child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
		child.stdin.write("hello");
		assert.deepEqual(await once(child, "close"), [0, null]);
		return output;
	};
	const server = createServer((socket) => socket.once("data", bytes => socket.end(bytes)));
	server.listen(path);
	await once(server, "listening");
	try {
		assert.equal(await run(), `hello${reset}`);
	} finally {
		await new Promise(resolve => server.close(resolve));
	}
	assert.equal(await run(), `${reset}The agent's browser is not open: it opens on the agent's first browser_ call.\n`);
});
