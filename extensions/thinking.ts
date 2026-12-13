import { AssistantMessageComponent, type ExtensionAPI, type Theme as PiTheme } from "@earendil-works/pi-coding-agent";
import { MouseRegion, truncateToWidth } from "@earendil-works/pi-tui";
import { authorLine, MessageBody } from "./lib/message-body.ts";
import { SKIP_MARK } from "./lib/reader.ts";
import { copyTranscriptText, liveTheme } from "./lib/live.ts";
import { noteThinking, THOUGHT_MARK, thinkingRuns, thoughtLabel, thoughtMs, type ThoughtRun } from "./lib/thoughts.ts";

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

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const plainColor = (theme: Theme, color: string, text: string) => theme.fg(color, text).replace(/\x1b\[2?3m/g, "");

/**
 * A hidden thought is one line at the edge: "⠋ Thinking (2s)" while it runs, then
 * "● Thought (3s)". An open one keeps its text, behind an accent bar.
 */
function decorate(component: any, runs: ThoughtRun[], theme: Theme, timestamp: unknown, streaming: boolean): void {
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

// Pi rebuilds this container for every stream update. Replace only the native text slots;
// thinking regions, errors and tool-only messages stay under Pi's control.
const bodies = new WeakMap<object, { text: string; theme: PiTheme; body: MessageBody }>();
function decorateText(component: any, theme: PiTheme, timestamp?: number): void {
	const children = component.contentContainer?.children;
	if (!children || !Array.isArray(component.markdownSlots)) return;
	let headed = false;
	for (const { kind, markdown } of component.markdownSlots) {
		if (kind !== "text" || typeof markdown.text !== "string") continue;
		const index = children.indexOf(markdown);
		if (index < 0) continue;
		let slot = bodies.get(markdown);
		if (slot && slot.theme === theme && slot.text !== markdown.text && slot.body.updateText(markdown.text)) slot.text = markdown.text;
		if (!slot || slot.theme !== theme || slot.text !== markdown.text) {
			const body = new MessageBody(markdown.text, theme, component.markdownTheme, undefined, copyTranscriptText, markdown.options, true);
			slot = { text: markdown.text, theme, body };
			bodies.set(markdown, slot);
		}
		children[index] = slot.body;
		if (headed) continue;
		headed = true;
		const name = process.env.PI_SUBAGENT || process.env.PI_CHAT_NAME || "pi";
		children.splice(index, 0, { invalidate() {}, render: (width: number) => [SKIP_MARK + truncateToWidth(authorLine(theme, name, "accent", timestamp), width, "…")] });
	}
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

	prototype.updateContent = function (this: any, message: { content: { type: string; thinking?: string }[]; timestamp?: unknown }, isStreaming: boolean = this.isStreaming) {
		const theme = liveTheme();
		// Thoughts start closed whatever settings.json says: a saved "show thinking" does not outlive its session.
		this.hideThinkingBlock = state.toggled ? state.hidden : true;
		const result = updateContent.call(this, message, isStreaming);
		try {
			if (theme) {
				const runs = thinkingRuns(message.content);
				if (runs.length) decorate(this, runs, theme, message.timestamp, isStreaming);
				decorateText(this, theme, typeof message.timestamp === "number" ? message.timestamp : undefined);
			}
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
