import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { teamDir } from "./team-dir.ts";
import { type Asker, change, chatFile, isMember, isWorking, nameOf, projectOf, ranForParent, TOLD, whoAmI, YOU } from "./chat.ts";
import { workerResult } from "./worker-evidence.ts";

/** A run can contain several answers: Pi reads steering messages even after a final response. */
export function trackAnswers(pi: ExtensionAPI, parent?: string) {
	let askers: Asker[] = [];
	let first = 0;
	let text = "";
	let failure: string | undefined;
	let ended = false;
	let report = "";
	const file = (ctx: ExtensionContext) => chatFile(teamDir(), projectOf(ctx));
	pi.events.on(TOLD, asker => askers.push(asker as Asker));
	// A stopped worker may resume the same transcript without a fresh delivery.
	if (parent) pi.on("session_start", (_event, ctx) => {
		const history = ctx.sessionManager.getBranch();
		const last = history.findLastIndex(entry => entry.type === "message" && entry.message.role === "assistant" && ["stop", "length", "error"].includes(entry.message.stopReason));
		const pending = history.slice(last + 1).flatMap(entry => entry.type === "custom_message" && entry.customType === "chat" && entry.details ? [entry.details as Asker] : []);
		askers = pending.some(one => one.userDM) ? pending : [];
	});

	/** Return true when this answer interrupted work that still needs a result. */
	const finish = async (ctx: ExtensionContext) => {
		const heard = askers.slice(first);
		const asked = heard.findLast(one => one.userDM !== undefined);
		const dmOnly = asked && heard.every(one => one.userDM);
		const answer = failure ? `Failed: ${failure}` : text;
		let resume = false;
		if (asked && answer) {
			const me = whoAmI(ctx);
			resume = await change(file(ctx), (chat, add, at) => {
				const thread = chat.find(asked.userDM!);
				if (!thread?.dm || !isMember(me, thread) || !isMember(YOU, thread)) return false;
				const question = thread.seq === asked.seq ? thread : thread.replies.find(reply => reply.seq === asked.seq);
				if (question?.by !== YOU.id || thread.replies.some(reply => reply.seq > (asked.since ?? asked.seq) && nameOf(reply.by) === me.name)) return false;
				add({ type: "reply", on: thread.id, by: me.id, at, text: answer, to: [YOU.name] });
				if (!parent || dmOnly || workerResult(answer).worker.outcome) return false;
				const claimed = chat.threads.some(t => t.task && t.base === "claimed" && nameOf(t.holder ?? "") === me.name);
				return (claimed || ranForParent(chat, me.name, parent, askers)) && !chat.descendants(me.name).some(isWorking);
			});
		}
		// A DM read after a completed response is a separate turn, never a replacement report.
		if (!resume && !dmOnly) report = answer;
		else failure = undefined;
		first = askers.length;
		text = "";
		ended = false;
		return resume;
	};

	pi.on("message_start", async ({ message }, ctx) => {
		if (ended && (message.role === "user" || (message.role === "custom" && message.customType === "chat"))) await finish(ctx);
	});
	pi.on("message_end", ({ message }) => {
		if (message.role !== "assistant") return;
		const said = message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim();
		if (said) text = said;
		failure = message.stopReason === "error" ? message.errorMessage ?? "The request failed." : undefined;
		ended = !failure && message.stopReason !== "aborted" && !message.content.some(part => part.type === "toolCall");
	});
	const hasDM = () => askers.slice(first).some(one => one.userDM);
	// A worker can still ask Pi to continue the assignment before it settles.
	if (parent) pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome === "aborted" || event.continue || !hasDM()) return;
		if (await finish(ctx)) {
			const content = "[chat your answer went to the user]\nWhat you just wrote answered the user's direct message and went nowhere else. Go on with your work from where you were, and end with your report on it.";
			return { entries: [...event.entries, { type: "custom_message", customType: "chat-resume", content, display: false }], continue: true };
		}
	});
	const settle = (aborted: boolean) => {
		const result = { askers, lastText: text || report, failure };
		askers = aborted && parent ? askers.slice(first) : [];
		first = 0;
		text = report = "";
		failure = undefined;
		ended = false;
		return result;
	};
	// The lead has no report to send. Wait through any continuation (e.g. go-on) before answering.
	if (!parent) pi.on("agent_settled", async ({ aborted }, ctx) => {
		try {
			if (!aborted && hasDM()) await finish(ctx);
		} finally {
			settle(aborted);
		}
	});
	return settle;
}
