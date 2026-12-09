import type { Theme } from "@earendil-works/pi-coding-agent";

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
	const view = tui?.getPrimaryScrollView?.();
	if (!view) return undefined;
	const find = (box: any): any => (box?.scrollView === view ? box : box?.children?.map(find).find(Boolean));
	const box = find(layout?.root);
	const rows: string[] | undefined = box?.scrollContentLines;
	return rows ? { view, box, rows } : undefined;
}

/** The accent bar user-message.ts draws before every row of what I sent. */
export function userBar(theme: Theme): string {
	return `${theme.fg("accent", "│")} `;
}

/** Whether a transcript row is the first row of a message of mine. */
export function startsUserMessage(row: string | undefined, bar: string): boolean {
	return !!row && /^\x1b\]133;A/.test(row) && row.includes(bar);
}
