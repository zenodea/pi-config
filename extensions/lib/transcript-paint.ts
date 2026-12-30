import { transcript, type Transcript } from "./live.ts";
import { BODY_MARK, GLUED, SKIP_MARK } from "./reader.ts";

const PAINTERS = Symbol.for("dotfiles.pi.transcript-painters");
const layers = ["reader", "pin", "welcome"] as const;
type Layer = typeof layers[number];
type Paint = (screen: string[], frame: Transcript | undefined) => string[] | void;
type Painters = Partial<Record<Layer, Paint>>;

// Old rows can still reach the terminal between session_shutdown and session_start on /reload.
function stripMarkers(lines: string[]): string[] {
	let out = lines;
	for (let i = 0; i < lines.length; i++) {
		const clean = lines[i].replaceAll(BODY_MARK, "").replaceAll(GLUED, "").replaceAll(SKIP_MARK, "");
		if (clean === lines[i]) continue;
		if (out === lines) out = lines.slice();
		out[i] = clean;
	}
	return out;
}

// Pi calls this after layout and before overlays. currentLayout is still one frame behind.
function paintersFor(tui: any): Painters | undefined {
	if (tui[PAINTERS]) return tui[PAINTERS];
	if (typeof tui.applySearchHighlights !== "function") return;
	const painters: Painters = {};
	const original = tui.applySearchHighlights.bind(tui);
	tui.applySearchHighlights = (screen: string[], layout: any) => {
		let lines = stripMarkers(original(screen, layout));
		const frame = transcript(tui, layout);
		for (const layer of layers) lines = painters[layer]?.(lines, frame) ?? lines;
		return lines;
	};
	tui[PAINTERS] = painters;
	return painters;
}

/** Pi keeps the same TUI reference across renderer swaps and invalidates the mounted components. */
export function onTranscriptPaint(tui: any, layer: Layer, paint: Paint) {
	let bound: Painters | undefined;
	let active = true;
	const invalidate = () => {
		const next = active ? paintersFor(tui) : undefined;
		if (bound === next) return;
		if (bound?.[layer] === paint) delete bound[layer];
		bound = next;
		if (bound) bound[layer] = paint;
	};
	invalidate();
	return { invalidate, dispose() { active = false; invalidate(); } };
}
