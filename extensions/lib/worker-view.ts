import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

function safe(text: string) {
	return stripVTControlCharacters(text).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Bidi_Control}]/gu, "").trim();
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export function formatWorkerEntry(entry: unknown): string {
	if (!record(entry) || entry.type !== "message") return "";
	const message = entry.message;
	if (!record(message) || message.role !== "assistant") return "";
	const lines: string[] = [];
	if (Array.isArray(message.content)) {
		for (const block of message.content) {
			if (!record(block)) continue;
			if (block.type === "text" && typeof block.text === "string") lines.push(safe(block.text));
			if (block.type === "toolCall" && typeof block.name === "string") lines.push(`[tool: ${safe(block.name).replaceAll("\n", " ")}]`);
		}
	}
	switch (message.stopReason) {
		case "error": lines.push("[worker error]"); break;
		case "aborted": lines.push("[aborted]"); break;
		case "length": lines.push("[output limit]"); break;
		case "stop": lines.push("[turn complete]"); break;
	}
	return lines.filter(Boolean).join("\n");
}

function lineText(line: string) {
	try { return formatWorkerEntry(JSON.parse(line)); } catch { return ""; }
}

/** Don't read a whole session (which may include large images) to show a few lines. */
export async function recentActivity(path: string) {
	const file = await open(path, "r").catch(() => undefined);
	if (!file) return "";
	try {
		const { size } = await file.stat();
		const tail = Buffer.alloc(Math.min(size, 256 * 1024));
		const { bytesRead } = await file.read(tail, 0, tail.length, size - tail.length);
		return tail.toString("utf8", 0, bytesRead).split("\n").map(lineText).filter(Boolean).slice(-8).join("\n").slice(-1800);
	} finally { await file.close(); }
}

async function follow(path: string, name: string) {
	console.log(`${safe(name).replaceAll("\n", " ")} · read-only · Ctrl-C to exit`);
	// Pi may not create the file until the first assistant response.
	let file;
	while (!file) {
		try { file = await open(path, "r"); }
		catch (error) {
			if (!record(error) || error.code !== "ENOENT") throw error;
			await sleep(500);
		}
	}
	const buffer = Buffer.alloc(64 * 1024);
	const decoder = new TextDecoder();
	let partial = "";
	for (;;) {
		const { bytesRead } = await file.read(buffer);
		if (!bytesRead) {
			await sleep(500);
			continue;
		}
		const lines = (partial + decoder.decode(buffer.subarray(0, bytesRead), { stream: true })).split("\n");
		partial = lines.pop()!;
		for (const line of lines) {
			const text = lineText(line);
			if (text) console.log(text);
		}
	}
}

if (import.meta.main) {
	const [, , path, name] = process.argv;
	if (!path || !isAbsolute(path) || !name) {
		console.error("Usage: node worker-view.ts <absolute session path> <worker name>");
		process.exitCode = 1;
	} else {
		follow(path, name).catch(() => {
			console.error("Cannot read worker session.");
			process.exitCode = 1;
		});
	}
}
