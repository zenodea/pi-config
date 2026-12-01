import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repo } from "./harness.mjs";

const listen = join(repo, "extensions", "voice", "listen.sh");
// It needs bubblewrap, the speech toolkit (npm install) and the model (git lfs pull).
const ready = spawnSync(listen, { input: "" }).status === 0;

test("the boxed model turns a recording into words, guessing as it goes", { skip: !ready && "bwrap, the speech toolkit or the model is missing" }, async () => {
	// The 16-bit samples after the 44-byte WAV header, as the 32-bit floats pw-record sends.
	const wav = readFileSync(join(repo, "test", "fixtures", "voice.wav")).subarray(44);
	const sound = Buffer.alloc(wav.length * 2);
	for (let i = 0; i < wav.length / 2; i++) sound.writeFloatLE(wav.readInt16LE(i * 2) / 32768, i * 4);

	const box = spawn(listen, { stdio: ["pipe", "pipe", "inherit"] });
	let out = "";
	box.stdout.on("data", (chunk) => (out += chunk));
	box.stdin.end(sound);
	await new Promise((resolve) => box.on("close", resolve));

	const lines = out.trim().split("\n").map((line) => JSON.parse(line));
	assert.ok(lines.some((line) => line.guess.startsWith("after early nightfall")), "no guess while the sentence was still going");
	assert.deepEqual(lines.at(-1), { done: "after early nightfall the yellow lamps would light up here and there the squalid quarter of the brothels", guess: "" });
});
