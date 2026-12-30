import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A name alone isn't evidence that a folder is ours. Mark each new private
// directory with its filesystem identity; never follow a swapped directory.
function identity(path: string) {
	const info = lstatSync(path, { bigint: true });
	if (!info.isDirectory() || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o077n)) return;
	return `.pi-scratch-${info.dev}-${info.ino}`;
}

function discard(path: string, expected?: string) {
	try {
		const marker = identity(path);
		if (!marker || (expected && expected !== marker) || !lstatSync(join(path, marker)).isFile()) return;
		rmSync(path, { recursive: true, force: true });
	} catch { /* Keep anything whose ownership cannot be established. */ }
}

let swept = false;
export function scratch() {
	const base = resolve(tmpdir());
	if (!swept) {
		swept = true;
		for (const name of readdirSync(base)) {
			const match = /^pi-scratch-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(name);
			if (!match) continue;
			try { process.kill(Number(match[1]), 0); }
			catch (err) { if ((err as NodeJS.ErrnoException).code === "ESRCH") discard(join(base, name)); }
		}
	}
	const path = mkdtempSync(join(base, `pi-scratch-${process.pid}-`));
	const marker = identity(path);
	if (!marker) throw new Error("Could not verify the private temporary folder.");
	writeFileSync(join(path, marker), "", { mode: 0o600, flag: "wx" });
	return { path, close: () => discard(path, marker) };
}
