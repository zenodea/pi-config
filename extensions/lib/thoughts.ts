// How long each of the model's thoughts took, shared by thinking.ts (the "Thought (3s)" line)
// and grouped.ts (the same line inside the tool tree). Kept on globalThis because pi loads
// every extension as its own copy of the modules it imports.

const KEY = Symbol.for("pi-config.thought-times");
type Times = Map<string, { start: number; end?: number }>;
const times: Times = ((globalThis as any)[KEY] ??= new Map());

/** Starts a row that is a thought line, so the code that indents the agent's words leaves it at the edge. */
export const THOUGHT_MARK = "\x1b[49;39;49m";

export interface ThoughtRun {
	first: number;
	end: number;
	last: boolean;
	members: number[];
}

/** Pi draws adjacent thinking blocks as one row. Blank blocks count toward timing, not tree entries. */
export function thinkingRuns(content: readonly { type: string; thinking?: string }[]): ThoughtRun[] {
	const runs: ThoughtRun[] = [];
	for (let i = 0; i < content.length;) {
		if (content[i]!.type !== "thinking") { i++; continue; }
		const first = i;
		const members: number[] = [];
		while (i < content.length && content[i]!.type === "thinking") {
			if (content[i]!.thinking?.trim()) members.push(i);
			i++;
		}
		if (members.length) runs.push({ first, end: i - 1, last: i === content.length, members });
	}
	return runs;
}

const key = (timestamp: unknown, index: number) => `${timestamp}:${index}`;

/** Feed every message_update event here: it notes when a thinking block starts and ends. */
export function noteThinking(event: { message: { timestamp?: unknown }; assistantMessageEvent: { type: string; contentIndex?: number } }): void {
	const { type, contentIndex } = event.assistantMessageEvent;
	if (contentIndex === undefined) return;
	const id = key(event.message.timestamp, contentIndex);
	if (type === "thinking_start") times.set(id, { start: Date.now() });
	else if (type === "thinking_end" && times.has(id)) times.get(id)!.end ??= Date.now();
}

/**
 * How long the thinking blocks `first`..`last` of a message took, in milliseconds.
 * Undefined for a thought that was not seen live (a resumed session).
 */
export function thoughtMs(timestamp: unknown, first: number, last: number): number | undefined {
	const start = times.get(key(timestamp, first))?.start;
	if (start === undefined) return undefined;
	return (times.get(key(timestamp, last))?.end ?? Date.now()) - start;
}

/** 42s, 3m07s: the same form as the working line. */
export function elapsed(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** "Thought", "Thought (3s)", "Thinking (0s)": under a second a finished thought just says Thought. */
export function thoughtLabel(live: boolean, ms: number | undefined): string {
	if (live) return `Thinking${ms === undefined ? "" : ` (${elapsed(ms)})`}`;
	return ms !== undefined && ms >= 1000 ? `Thought (${elapsed(ms)})` : "Thought";
}
