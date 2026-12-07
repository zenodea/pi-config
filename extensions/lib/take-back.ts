import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";

// A spinner or an empty streaming block isn't work. Even a partial tool call is.
function hasOutput(message: AssistantMessage): boolean {
	return message.content.some(part => part.type === "text" ? !!part.text : part.type === "thinking" ? !!(part.thinking || part.redacted) : true);
}

export function takeBackOnEscape(pi: ExtensionAPI) {
	let input: string | undefined;
	let turn: { text: string; previous: string | null; taking: boolean } | undefined;
	const clear = () => { input = undefined; turn = undefined; };
	pi.on("session_start", clear);
	pi.on("session_shutdown", clear);
	pi.on("session_tree", clear);
	pi.on("input", (event, ctx) => {
		clear();
		if (ctx.mode === "tui" && event.source === "interactive" && !event.streamingBehavior && !event.images?.length) input = event.text;
	});
	pi.on("before_agent_start", (event, ctx) => {
		turn = event.messageType === "user" && input === event.prompt && !event.images?.length
			? { text: event.prompt, previous: ctx.sessionManager.getLeafId(), taking: false } : undefined;
		input = undefined;
	});
	pi.on("message_update", ({ message }) => { if (turn && message.role === "assistant" && hasOutput(message)) clear(); });
	pi.on("message_end", ({ message }) => {
		if (turn && message.role === "assistant" && (message.stopReason !== "aborted" || hasOutput(message))) clear();
	});
	pi.on("tool_execution_start", clear);
	pi.on("agent_settled", ({ aborted }) => { if (!aborted || !turn?.taking) clear(); });

	const eligible = (ctx: ExtensionContext) => !!turn && !ctx.isIdle() && !ctx.hasPendingMessages() && ctx.ui.getEditorText() === "";
	// Tree navigation is a command-context operation. Dispatch the command without submitting editor text.
	pi.registerCommand("take-back", {
		description: "Return the unanswered prompt to the editor",
		async handler(_args, ctx) {
			const sent = turn;
			if (!sent || sent.taking || !eligible(ctx)) return;
			sent.taking = true;
			ctx.abort();
			await ctx.waitForIdle();
			if (turn !== sent) return; // another input, output, or session switch won the race
			clear();
			if (!ctx.isIdle() || ctx.hasPendingMessages() || ctx.ui.getEditorText() !== "") return;
			// Only leave this submission and its empty aborted reply, never a previous identical prompt.
			for (const entry of ctx.sessionManager.getBranch().reverse()) {
				if (entry.id === sent.previous || entry.type !== "message") return;
				const m = entry.message;
				if (m.role === "assistant" && m.stopReason === "aborted" && !hasOutput(m)) continue;
				if (m.role === "user" && (typeof m.content === "string" ? m.content === sent.text : m.content.length === 1 && m.content[0]?.type === "text" && m.content[0].text === sent.text)) {
					// Pi moves to the parent, redraws the thread and fills the editor with this user's text.
					await ctx.navigateTree(entry.id, { summarize: false });
				}
				return;
			}
		},
	});
	return (ctx: ExtensionContext): boolean => {
		if (!eligible(ctx)) return false;
		if (!turn!.taking) pi.sendUserMessage("/take-back", { expandPromptTemplates: true });
		return true;
	};
}
