import { copyToClipboard, type Theme } from "@earendil-works/pi-coding-agent";

export const COPIED_LABEL = " Copied ";
export const COPY_TRANSCRIPT = Symbol.for("dotfiles.pi.copy-transcript");
/** Code clicks use the same clipboard and success/failure feedback as a transcript selection. */
export function copyTranscriptText(text: string): void {
	const copy = (globalThis as any)[COPY_TRANSCRIPT] ?? copyToClipboard;
	void Promise.resolve(copy(text)).catch(() => {});
}

const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");

export function liveTheme(): Theme | undefined {
	return (globalThis as any)[THEME_KEY];
}

export interface Transcript {
	view: any;
	box: any;
	rows: string[];
}

export function transcript(tui: any, layout = tui?.currentLayout): Transcript | undefined {
	const view = layout?.primaryScrollView ?? tui?.getPrimaryScrollView?.();
	if (!view) return undefined;
	const find = (box: any): any => (box?.scrollView === view ? box : box?.children?.map(find).find(Boolean));
	const box = find(layout?.root);
	const rows: string[] | undefined = box?.scrollContentLines;
	return rows ? { view, box, rows } : undefined;
}

/** Identifies a prompt to the pinned preview without depending on its colors or visible text. */
export const USER_HEAD = "\x1b_pi:user\x07";
