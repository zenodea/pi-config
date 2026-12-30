import type { ExtensionContext, ExtensionUIDialogOptions, RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";

import { approvalTitle } from "../bash-highlight.ts";

type Answer = { value: string } | { confirmed: boolean };
type Dialog = (opts: ExtensionUIDialogOptions) => Promise<Answer | undefined>;

// Never let a worker hide or rewrite a permission prompt with terminal controls.
function text(value: unknown): value is string {
	return typeof value === "string" && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Bidi_Control}]/u.test(value);
}

function dialog(ctx: ExtensionContext, name: string, request: any): Dialog | undefined {
	if (!ctx.hasUI || !text(name) || !text(request.title) || !request.title.trim()) return;
	const title = `Worker ${name} · ${approvalTitle(request.title, ctx.mode)}`;
	const { options, message, placeholder, prefill } = request;
	switch (request.method) {
		case "select":
			if (!Array.isArray(options) || !options.length || !options.every(text)) return;
			// Enter aimed at the parent's draft must not accept a worker's default action.
			const safe = ["Deny", "Cancel", "No"].find(option => options.includes(option)) ?? "Cancel";
			return async opts => {
				const choice = await ctx.ui.select(title, [safe, ...options.filter(option => option !== safe)], opts);
				if (typeof choice === "string" && options.includes(choice)) return { value: choice };
			};
		case "confirm":
			if (!text(message)) return;
			return async opts => {
				const choice = await ctx.ui.select(`${title}\n\n${message}`, ["No", "Yes"], opts);
				if (choice === "Yes" || choice === "No") return { confirmed: choice === "Yes" };
			};
		case "input":
			if (placeholder !== undefined && !text(placeholder)) return;
			return async opts => {
				const value = await ctx.ui.input(title, placeholder, opts);
				if (typeof value === "string") return { value };
			};
		case "editor":
			if (prefill !== undefined && !text(prefill)) return;
			return async () => {
				const value = await ctx.ui.editor(title, prefill);
				if (typeof value === "string") return { value };
			};
	}
}

export function workerPrompts() {
	const queue: { id: string; show(): void; cancel(): void }[] = [];

	function handle(id: string, name: string, ctx: ExtensionContext, request: any, send: (response: RpcExtensionUIResponse) => void) {
		if (request?.type !== "extension_ui_request" || typeof request.id !== "string" || !request.id) return;
		if (["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"].includes(request.method)) return;
		const { timeout } = request;
		const ask = dialog(ctx, name, request);
		function reply(answer: Answer | { cancelled: true }) {
			try { send({ type: "extension_ui_response", id: request.id, ...answer }); }
			catch { /* The worker may already have exited. */ }
		}
		if (!ask || (timeout !== undefined && (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647))) {
			return reply({ cancelled: true });
		}

		// Pi starts its timeout in the worker, not when the dialog reaches the front.
		const deadline = timeout === undefined ? Infinity : Date.now() + timeout;
		const controller = new AbortController();
		const item = {
			id,
			show: () => {
				if (controller.signal.aborted) return;
				const remaining = deadline - Date.now();
				if (remaining <= 0 || !ctx.hasUI) return finish();
				ask({ signal: controller.signal, timeout: timeout === undefined ? undefined : remaining }).then(finish, () => finish());
			},
			cancel: () => finish(),
		};
		const timer = timeout === undefined ? undefined : setTimeout(item.cancel, timeout);
		function finish(answer?: Answer) {
			// editor() has no AbortSignal. Release the queue and discard any late answer.
			const at = queue.indexOf(item);
			if (at < 0) return;
			queue.splice(at, 1);
			clearTimeout(timer);
			if (at === 0 && queue.length) queueMicrotask(queue[0].show);
			if (!answer || Date.now() >= deadline) {
				controller.abort();
				return reply({ cancelled: true });
			}
			reply(answer);
		}
		if (queue.push(item) === 1) item.show();
	}

	function cancel(id: string) {
		for (const item of [...queue]) if (item.id === id) item.cancel();
	}
	return { handle, cancel };
}
