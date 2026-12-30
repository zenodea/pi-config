import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme } from "@earendil-works/pi-coding-agent";
import { decodeKittyPrintable, isKeyRelease, isKeyRepeat, matchesKey, parseKey } from "@earendil-works/pi-tui";
import { type Bests, type Handling, type KeyEvent, Tetris, WIDTH } from "./lib/tetris.ts";
import { shortcut } from "./lib/shortcuts.ts";

const SHORTCUT = shortcut("tetris", "alt+r");
// Keep existing scores and handling settings in place.
const STATE_FILE = join(getAgentDir(), "fidget.json");

function readState(): { tetris?: Bests; handling?: Partial<Handling> } {
	try {
		return JSON.parse(readFileSync(STATE_FILE, "utf8")) ?? {};
	} catch {
		return {};
	}
}

function writeState(patch: { tetris?: Bests; handling?: Handling }): void {
	try {
		writeFileSync(STATE_FILE, `${JSON.stringify({ ...readState(), ...patch })}\n`);
	} catch {
		// Not remembered this time.
	}
}

function keyEvent(data: string): KeyEvent | undefined {
	const key = (parseKey(data) ?? decodeKittyPrintable(data) ?? (data.length === 1 ? data : "")).toLowerCase().replace(/^shift\+/, "");
	if (!key) return undefined;
	return { key, kind: isKeyRelease(data) ? "release" : isKeyRepeat(data) ? "repeat" : "press" };
}

interface Screen { requestRender(): void; requestViewRender?(): void }

class Overlay {
	readonly wantsKeyRelease = true;
	private board?: string[];
	private timer: ReturnType<typeof setInterval>;
	private game: Tetris;
	private theme: Theme;
	private tui: Screen;
	private close: () => void;

	constructor(game: Tetris, tui: Screen, theme: Theme, close: () => void) {
		this.game = game;
		this.tui = tui;
		this.theme = theme;
		this.close = close;
		this.timer = setInterval(() => this.guard(() => {
			// Held keys and gravity still run at 60 Hz even when nothing needs painting.
			game.step(performance.now());
			const previous = this.board, next = game.draw(theme);
			if (previous?.length === next.length && next.every((row, y) => row === previous[y])) return;
			this.board = next;
			// Fullscreen Pi can repaint an overlay without rebuilding the transcript.
			if (tui.requestViewRender) tui.requestViewRender();
			else tui.requestRender();
		}), 1000 / 60);
		this.guard(() => game.focus(performance.now()));
	}

	private quit(): void {
		this.game.blur();
		this.dispose();
		this.close();
	}

	/** Close the overlay rather than letting an uncaught error take pi down. */
	private guard(run: () => void): void {
		try {
			run();
		} catch {
			this.quit();
		}
	}

	handleInput(data: string): void {
		this.board = undefined;
		const release = isKeyRelease(data);
		if (!release && !isKeyRepeat(data) && (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || (SHORTCUT && matchesKey(data, SHORTCUT)))) {
			return this.quit();
		}
		this.guard(() => this.game.press(data, performance.now()));
		if (!release) this.tui.requestRender();
	}

	render(width: number): string[] {
		if (width < WIDTH) return [];
		try {
			return this.board ??= this.game.draw(this.theme);
		} catch {
			setTimeout(() => this.quit());
			return [];
		}
	}

	invalidate(): void { this.board = undefined; }
	dispose(): void { clearInterval(this.timer); }
}

export default function (pi: ExtensionAPI) {
	let open = false;
	let game: Tetris | undefined;

	const play = async (ctx: ExtensionContext) => {
		if (open || ctx.mode !== "tui") return;
		open = true;
		try {
			await ctx.ui.custom<void>((tui, theme, _keys, done) => {
				if (!game) {
					const { tetris, handling } = readState();
					game = new Tetris(keyEvent, tetris ?? {}, (tetris) => writeState({ tetris }), handling ?? {}, (handling) => writeState({ handling }));
				}
				return new Overlay(game, tui, theme, done);
			}, { overlay: true, overlayOptions: { anchor: "bottom-right", width: WIDTH, margin: 1 } });
		} finally {
			open = false;
		}
	};

	pi.registerCommand("tetris", {
		description: "Play Tetris",
		handler: async (_args, ctx) => play(ctx),
	});
	if (SHORTCUT) pi.registerShortcut(SHORTCUT, { description: "Play Tetris", handler: play });
}
