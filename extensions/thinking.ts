import { AssistantMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MouseRegion, Text } from "@earendil-works/pi-tui";
import { liveTheme } from "./lib/live.ts";
import { noteThinking, THOUGHT_MARK, thoughtLabel, thoughtMs } from "./lib/thoughts.ts";

const ORIGINAL = Symbol.for("dotfiles.pi.thinking.original");
const TOGGLE = Symbol.for("pi-config.thinking.toggle");
/** Whether ctrl+t was pressed in this session, and what it left thoughts as. On globalThis: it outlives /reload. */
const state: { toggled: boolean; hidden: boolean } = ((globalThis as any)[Symbol.for("pi-config.thinking.state")] ??= { toggled: false, hidden: true });
const BAR = "▏";

type Theme = { fg(color: string, text: string): string; italic(text: string): string };

const ESCAPE = /\x1b\[[0-9;]*m/g;
const PATH =
	/(?:~|\.{1,2})?\/?(?:[\w.@-]+\/)+[\w.@-]+(?::\d+)?|\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|py|sh|zsh|md|json|toml|ya?ml|lua|rs|go|conf|css|html)(?::\d+)?\b/g;

const colorParams = (theme: Theme, color: string) =>
	/38;[25](?:;\d+)+/.exec(theme.fg(color, "x"))?.[0] ?? "";

function accentLine(line: string, theme: Theme): string {
	const grey = colorParams(theme, "thinkingText");
	if (!grey || !line.includes(grey)) return line;
	line = line.replace(/\x1b\[23m/g, "") + "\x1b[23m";
	const plain = line.replace(ESCAPE, "").trim();
	const boldText = [...line.matchAll(/\x1b\[1m([\s\S]*?)\x1b\[22m/g)].map((m) => m[1]!.replace(ESCAPE, "")).join("").trim();
	const heading = plain !== "" && boldText === plain;
	const strong = colorParams(theme, heading ? "accent" : "text");
	line = line.replace(/\x1b\[1m[\s\S]*?\x1b\[22m/g, (run) => run.split(grey).join(strong));
	if (heading) return line;
	const blue = `\x1b[${colorParams(theme, "mdLink")}m`;
	const back = `\x1b[${grey}m`;
	let current = "";
	return line
		.split(/(\x1b\[[0-9;]*m)/)
		.map((part) => {
			if (part.startsWith("\x1b[")) {
				const color = /38;[25](?:;\d+)+/.exec(part)?.[0];
				if (color) current = color;
				else if (part === "\x1b[39m" || part === "\x1b[0m") current = "";
				return part;
			}
			return current === grey ? part.replace(PATH, (path) => `${blue}${path}${back}`) : part;
		})
		.join("");
}

type Content = { type: string; text?: string; thinking?: string };
// first..end: the content blocks the run covers, for its timing.
type Run = { text: string; last: boolean; first: number; end: number };

function thinkingRuns(content: Content[]): Run[] {
	const runs: Run[] = [];
	for (let i = 0; i < content.length; i++) {
		if (content[i]!.type !== "thinking") continue;
		const parts: string[] = [];
		const first = i;
		for (; i < content.length && content[i]!.type === "thinking"; i++) {
			const text = content[i]!.thinking?.trim();
			if (text) parts.push(text);
		}
		if (parts.length) runs.push({ text: parts.join("\n\n"), last: i >= content.length, first, end: i - 1 });
		i--;
	}
	return runs;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const plainColor = (theme: Theme, color: string, text: string) => theme.fg(color, text).replace(/\x1b\[2?3m/g, "");

/**
 * A hidden thought is one line at the edge: "⠋ Thinking (2s)" while it runs, then
 * "● Thought (3s)". An open one keeps its text, behind an accent bar.
 */
function decorate(component: any, runs: Run[], theme: Theme, timestamp: unknown, streaming: boolean): void {
	const overrides: Map<number, boolean> = component.thinkingVisibilityOverrides;
	const bar = `\x1b[2m${theme.fg("accent", BAR)}\x1b[22m`;
	const regions = (component.contentContainer?.children ?? []).filter((child: unknown) => child instanceof MouseRegion);

	regions.forEach((region: any, index: number) => {
		const run = runs[index];
		if (!run) return;
		const hidden = overrides.get(index) ?? component.hideThinkingBlock;
		const render = region.render.bind(region);
		region.render = (width: number): string[] => {
			if (hidden) {
				const live = streaming && run.last;
				const label = thoughtLabel(live, thoughtMs(timestamp, run.first, run.end));
				const bullet = live ? plainColor(theme, "accent", SPINNER[Math.floor(Date.now() / 120) % SPINNER.length]!) : plainColor(theme, "success", "●");
				return [`${THOUGHT_MARK}${bullet} ${plainColor(theme, live ? "text" : "dim", label)}`];
			}
			return width < 2
				? render(width)
				: render(width - 1).map((line: string) => {
						try {
							return bar + accentLine(line, theme);
						} catch {
							return bar + line;
						}
					});
		};
	});
}

function patch() {
	const prototype = (AssistantMessageComponent as any)?.prototype;
	if (typeof prototype?.updateContent !== "function") return;
	const updateContent = (prototype[ORIGINAL] ??= prototype.updateContent);

	// ctrl+t (pi's "show all thinking") still opens every thought, for this session only.
	const setHidden = prototype.setHideThinkingBlock;
	if (typeof setHidden === "function" && !prototype[TOGGLE]) {
		prototype[TOGGLE] = true;
		prototype.setHideThinkingBlock = function (this: any, hide: boolean) {
			state.toggled = true;
			state.hidden = hide;
			return setHidden.call(this, hide);
		};
	}

	prototype.updateContent = function (this: any, message: { content: Content[] }, isStreaming: boolean = this.isStreaming) {
		const theme = liveTheme();
		// Thoughts start closed whatever settings.json says: a saved "show thinking" does not outlive its session.
		this.hideThinkingBlock = state.toggled ? state.hidden : true;
		let runs: Run[] = [];
		try {
			runs = thinkingRuns(message.content);
		} catch {}
		const result = updateContent.call(this, message, isStreaming);
		try {
			if (theme && runs.length) decorate(this, runs, theme, (message as { timestamp?: unknown }).timestamp, isStreaming);
		} catch {}
		return result;
	};
}

export default function (pi: ExtensionAPI) {
	patch();
	pi.on("message_update", (event) => noteThinking(event as any));
	pi.on("session_start", (event) => {
		if (event.reason !== "reload") state.toggled = false;
	});
}
