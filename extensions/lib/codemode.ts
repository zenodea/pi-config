// Codemode records its nested calls in the result, not as separate tool messages.
import { createHash } from "node:crypto";
import { type ExtensionAPI, highlightCode } from "@earendil-works/pi-coding-agent";
import { type Component, imageFallback, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { commandPreview, counted, detailLine, GUTTER, gutter, oneLine, type Paint, readLabel, type Row } from "./grouped.ts";

interface Child {
	id?: string;
	name: string;
	args?: string;
	status?: string;
	durationMs?: number;
	error?: string;
	cost?: number;
}

// Pi doesn't persist nested results. Save only the matching call indexes, never extra image data.
export function trackScriptImages(pi: ExtensionAPI) {
	const pending = new Map<string, Map<string, string | null>>();
	const digest = (data: string) => createHash("sha256").update(data, "base64").digest("hex");
	pi.on("tool_execution_end", ({ parentToolCallId, toolCallId, result }) => {
		if (!parentToolCallId) return;
		for (const part of result?.content ?? []) {
			if (part.type !== "image" || !part.data) continue;
			const sources = pending.get(parentToolCallId) ?? new Map<string, string | null>();
			const hash = digest(part.data);
			// The same image from two different calls is ambiguous. Leave it in Output.
			sources.set(hash, sources.has(hash) && sources.get(hash) !== toolCallId ? null : toolCallId);
			pending.set(parentToolCallId, sources);
		}
	});
	pi.on("tool_result", event => {
		const sources = pending.get(event.toolCallId);
		pending.delete(event.toolCallId);
		if (!sources || event.toolName !== "codemode") return;
		const details = event.details as { calls?: Child[]; imageSources?: unknown } | undefined;
		if (!Array.isArray(details?.calls) || details.imageSources) return;
		const indexes = new Map(details.calls.map((call, i) => [call.id, i]));
		const imageSources = event.content.filter(part => part.type === "image").map(part => {
			const id = sources.get(digest(part.data));
			return id ? indexes.get(id) ?? null : null;
		});
		if (imageSources.some(index => index !== null)) return { details: { ...details, imageSources } };
	});
	pi.on("agent_settled", () => pending.clear());
}

interface Script {
	code: string;
	result?: { content?: { type: string; text?: string; mimeType?: string }[]; details?: unknown };
	images: Component[];
	done: boolean;
	failed: boolean;
	elapsedMs?: number;
	expanded: boolean;
	branches: Set<string>;
}

const clean = (text: string) => stripTerminalSequences(text).replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").trimEnd();

function duration(ms: number): string {
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const seconds = Math.floor(ms / 1000);
	return (seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ` : "") + `${Math.floor(seconds / 60) % 60}m ${seconds % 60}s`;
}

// Pi's args preview may be truncated in the middle of a JSON request.
function preview(name: string, args: string): string {
	try {
		const value = JSON.parse(args);
		const field = (key: string) => typeof value?.[key] === "string" ? value[key] as string : "";
		switch (name) {
			case "read": case "edit": case "write": case "ls": return oneLine(readLabel(field("path")));
			case "bash": return field("command");
			case "grep": case "find": return oneLine(field("pattern"));
			default: return "";
		}
	} catch {
		return args.startsWith("{") ? "" : oneLine(args);
	}
}

export function codemode(paint: Paint, script: Script, width: number, spinner: string): Row[] {
	const { result, done, failed, elapsedMs, expanded, branches } = script;
	const details = result?.details as { calls?: Child[]; imageSources?: number[] } | undefined;
	const calls = Array.isArray(details?.calls) ? details.calls : [];
	const children = calls.flatMap((call, index) => typeof call?.name === "string" ? [{ call, index }] : []);
	const errors = children.filter(({ call }) => call.status === "error").length;
	const cancelled = children.filter(({ call }) => call.status === "cancelled").length;
	const running = !done && elapsedMs !== undefined;
	const color = failed || errors || cancelled ? "error" : done ? "success" : running ? "accent" : "dim";
	const label = color === "success" ? paint.finish?.("toolTitle", "codemode") : undefined;
	let title = paint.fg(color, gutter(color === "accent" ? spinner : "⋄")) + (label ?? paint.fg("toolTitle", "codemode"));
	for (const name of counted(children.map(({ call }) => oneLine(call.name)))) title += paint.fg("dim", ` · ${name}`);
	if (errors) title += paint.fg("error", ` · ${errors} failed`);
	if (cancelled) title += paint.fg("error", ` · ${cancelled} cancelled`);
	if (failed && !errors && !cancelled) title += paint.fg("error", " · failed");
	if (elapsedMs) title += paint.fg("dim", ` · ${duration(elapsedMs)}`);
	const rows: Row[] = [{ text: truncateToWidth(title, width, "…"), branch: "root" }];
	if (!expanded && !branches.has("root")) return rows;

	const inner = Math.max(1, width - GUTTER);
	const steps: { key: string; label: string; body: () => string[] }[] = [];
	const wrap = (text: string) => wrapTextWithAnsi(text, inner);
	const attached = new Map<number, number[]>();
	const output: (string | number)[] = [];
	let lines = 0;
	const types: string[] = [];
	const picture = (index: number) => script.images[index]?.render(inner) ?? wrap(paint.fg("dim", imageFallback(types[index]!)));
	for (const [i, part] of (result?.content ?? []).entries()) {
		if (part.type === "image") {
			// Pi sessions without provenance keep images in their original output order.
			const image = types.length;
			types.push(oneLine(part.mimeType || "image/unknown"));
			const source = details?.imageSources?.[image];
			if (source !== undefined && Number.isInteger(source) && typeof calls[source]?.name === "string") {
				const list = attached.get(source) ?? [];
				list.push(image);
				attached.set(source, list);
			} else output.push(image);
		} else if (part.type === "text" && part.text) {
			const text = clean(i ? part.text : part.text.replace(/^Script (?:completed|failed)\nWall time \d+(?:\.\d+)? seconds\nOutput:\n\n?/, ""));
			if (text) { output.push(text); lines += text.split("\n").length; }
		}
	}
	for (const { call, index } of children) {
		const args = typeof call.args === "string" ? call.args : "";
		const target = preview(call.name, args);
		let suffix = call.status === "error" ? paint.fg("error", " · failed") : call.status === "cancelled" ? paint.fg("error", " · cancelled") : call.status === "running" ? paint.fg("accent", ` ${spinner}`) : "";
		if (typeof call.durationMs === "number") suffix += paint.fg("dim", ` · ${Math.round(call.durationMs)}ms`);
		if (typeof call.cost === "number" && call.cost > 0) suffix += paint.fg("dim", ` · $${call.cost >= 0.01 ? call.cost.toFixed(2) : call.cost.toPrecision(2)}`);
		const label = call.name === "bash" && target
			? commandPreview(paint, target, call.status === "running", Math.max(0, inner - visibleWidth(suffix)))
			: paint.fg("toolTitle", oneLine(call.name)) + (target ? paint.fg("dim", ` ${target}`) : "");
		steps.push({ key: `call:${index}`, label: label + suffix, body: () => [
			...wrap(paint.fg("muted", clean(args) || "{}")),
			...(typeof call.error === "string" ? wrap(paint.fg("error", clean(call.error))) : []),
			...(attached.get(index) ?? []).flatMap(picture),
		] });
	}
	if (script.code.trim()) steps.push({ key: "code", label: paint.fg("dim", "JavaScript"), body: () => highlightCode(clean(script.code), "javascript").flatMap(wrap) });
	if (output.length) steps.push({
		key: "output", label: paint.fg(failed ? "error" : "dim", "Output") + (lines > 1 ? paint.fg("dim", ` · ${lines} lines`) : ""),
		body: () => output.flatMap(part => typeof part === "number" ? picture(part) : wrap(paint.fg(failed ? "error" : "toolOutput", part))),
	});
	for (const [i, step] of steps.entries()) {
		const last = i === steps.length - 1;
		const label = paint.fg("border", gutter(last ? "└" : "├")) + step.label;
		rows.push({ text: truncateToWidth(label, width, "…"), branch: step.key });
		if (!expanded && !branches.has(step.key)) continue;
		const prefix = last ? gutter(" ") : paint.fg("border", gutter("│"));
		for (const line of step.body()) rows.push({ text: detailLine(prefix + line, width), branch: step.key, body: true });
	}
	return rows;
}
