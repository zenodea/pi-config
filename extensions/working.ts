/**
 * Working Message Extension
 *
 * Replaces "Working" with what the run has cost so far: elapsed time, tokens
 * sent up and tokens received down.
 *
 *   ⠋ 12s · ↑45k · ↓1.2k
 *
 * Up counts everything sent to the model across the run's requests (cached or
 * not), so it grows with each tool round-trip. Down is exact once a message
 * ends; while one is streaming it is the larger of the provider's running count
 * and a rough four-characters-per-token estimate.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CHAT_VISIBLE } from "./lib/status-line.ts";
import { elapsed } from "./lib/thoughts.ts";

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	return `${(count / 1000000).toFixed(1)}M`;
}

const SPINNER = [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"];

const sent = (message: AssistantMessage) =>
	(message.usage?.input ?? 0) + (message.usage?.cacheRead ?? 0) + (message.usage?.cacheWrite ?? 0);

function streamedEstimate(message: AssistantMessage): number {
	let characters = 0;
	for (const block of message.content ?? []) {
		if (block.type === "text") characters += block.text.length;
		else if (block.type === "thinking") characters += block.thinking.length;
		else if (block.type === "toolCall") characters += JSON.stringify(block.arguments ?? {}).length;
	}
	return Math.ceil(characters / 4);
}

export default function (pi: ExtensionAPI) {
	let active: ExtensionContext | undefined;
	let covered = false;
	let startedAt: number | undefined;
	let spinnerAccent: string | undefined;
	// Finished messages of this run, and the one still streaming.
	let done = { up: 0, down: 0 };
	let live = { up: 0, down: 0 };
	let timer: ReturnType<typeof setInterval> | undefined;

	const show = (ctx: ExtensionContext) => {
		if (covered || startedAt === undefined) return;
		const up = done.up + live.up;
		const down = done.down + live.down;
		const { theme } = ctx.ui;
		// An accent spinner and dim figures, whatever colour the border around them has.
		const accent = theme.getFgAnsi("accent");
		if (accent !== spinnerAccent) {
			ctx.ui.setWorkingIndicator({ frames: SPINNER.map((frame) => theme.fg("accent", frame)), intervalMs: 80 });
			spinnerAccent = accent;
		}
		ctx.ui.setWorkingMessage(theme.fg("dim", theme.italic(`${elapsed(Date.now() - startedAt)} · ↑${formatTokens(up)} · ↓${formatTokens(down)}`)));
	};

	// Keep accounting for the run while chat is open, but stop both animation clocks.
	const animate = (ctx: ExtensionContext) => {
		clearInterval(timer);
		if (covered) {
			ctx.ui.setWorkingIndicator({ frames: [] });
			spinnerAccent = undefined;
			return;
		}
		show(ctx);
		timer = setInterval(() => show(ctx), 1000);
	};
	pi.events.on(CHAT_VISIBLE, visible => {
		covered = visible === true;
		if (active) animate(active);
	});

	const stop = (ctx: ExtensionContext) => {
		active = undefined;
		clearInterval(timer);
		timer = undefined;
		startedAt = undefined;
		spinnerAccent = undefined;
		if (ctx.mode === "tui") ctx.ui.setWorkingMessage();
	};

	pi.on("agent_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		stop(ctx);
		startedAt = Date.now();
		done = { up: 0, down: 0 };
		live = { up: 0, down: 0 };
		active = ctx;
		animate(ctx);
	});

	pi.on("message_update", (event, ctx) => {
		if (startedAt === undefined || event.message.role !== "assistant") return;
		const { message } = event;
		// Providers often report only a token or two until the message ends.
		live = { up: sent(message), down: Math.max(message.usage?.output ?? 0, streamedEstimate(message)) };
		show(ctx);
	});

	pi.on("message_end", (event, ctx) => {
		if (startedAt === undefined || event.message.role !== "assistant") return;
		const { message } = event;
		done = { up: done.up + sent(message), down: done.down + (message.usage?.output ?? 0) };
		live = { up: 0, down: 0 };
		show(ctx);
	});

	pi.on("agent_end", (_event, ctx) => stop(ctx));
	pi.on("session_shutdown", (_event, ctx) => stop(ctx));
}
