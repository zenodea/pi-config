/**
 * Hints - dialogs without the row of key hints under them.
 *
 * pi ends every question, text box and editor it opens for an extension with
 * a line such as "↑↓ navigate  enter select  escape cancel". I know those
 * keys; the row goes, with the blank row above it, and the question sits
 * right under the dialog's top border. The borders take the colour of the
 * prompt's border (the thinking level), so a dialog reads as the prompt's place.
 *
 * pi's own pickers (/model, /settings, /thinking, /resume, /tree ...) lose
 * their hint lines the same way. The list of slash commands reads
 * "/name  what it does", without a column of padding after the name.
 */

import {
	DynamicBorder,
	type ExtensionAPI,
	ExtensionEditorComponent,
	ExtensionInputComponent,
	ExtensionSelectorComponent,
	ModelSelectorComponent,
	OAuthSelectorComponent,
	SessionSelectorComponent,
	SettingsSelectorComponent,
	ShowImagesSelectorComponent,
	ThemeSelectorComponent,
	ThinkingSelectorComponent,
	TreeSelectorComponent,
	UserMessageSelectorComponent,
} from "@earendil-works/pi-coding-agent";
import { SelectList, Spacer, Text, visibleWidth } from "@earendil-works/pi-tui";
import { liveTheme } from "./lib/live.ts";

const ORIGINAL = Symbol.for("pi-config.hints.render");
const TRIMMED = Symbol.for("pi-config.hints.trimmed");

const LEVEL = Symbol.for("pi-config.hints.level");

/**
 * The thinking level, for the colour of the borders. Asked through globalThis: the dialogs are
 * patched once, by the first copy of this file, and after a /reload that copy's `pi` is dead.
 * Each new copy leaves its own way to ask here, and a border never brings pi down over a colour.
 */
function level(): string {
	try {
		return (globalThis as any)[LEVEL]?.() ?? "off";
	} catch {
		return "off";
	}
}

/** The hint row is the last text of the dialog, with only a blank row and the border after it. */
function trim(dialog: any): void {
	const children: unknown[] | undefined = dialog.children;
	if (!Array.isArray(children)) return;
	// The blank row under the top border moves above it: the question sits right on its border.
	if (children[1] instanceof Spacer && !(children[0] instanceof Spacer)) [children[0], children[1]] = [children[1], children[0]];
	for (const child of children) {
		if (child instanceof DynamicBorder) (child as any).color = (text: string) => liveTheme()?.getThinkingBorderColor(level() as any)(text) ?? text;
	}
	const at = children.findLastIndex((child) => child instanceof Text);
	if (at < 1 || children.slice(at + 1).some((child) => child instanceof Text)) return;
	children.splice(children[at - 1] instanceof Spacer ? at - 1 : at, children[at - 1] instanceof Spacer ? 2 : 1);
}

function patch(component: unknown): void {
	const prototype = (component as any)?.prototype;
	if (typeof prototype?.render !== "function" || prototype[ORIGINAL]) return;
	const render = (prototype[ORIGINAL] = prototype.render);
	prototype.render = function (this: any, width: number) {
		if (!this[TRIMMED]) {
			this[TRIMMED] = true;
			try {
				trim(this);
			} catch {
				// pi's dialogs changed shape: leave them as they are.
			}
		}
		return render.call(this, width);
	};
}

/** A row of a picker that only names keys. */
const HINT = /\b(to select|to cancel|to change|to search|to confirm|to toggle|cycles thinking levels)\b|^\s*(Enter|Type|Shift\+Tab|↑↓)\b.* · /i;
const plain = (line: string) => line.replace(/\x1b\[[0-9;:]*m|\x1b\][^\x07]*\x07/g, "");

/** pi's own pickers: drop the rows that only name keys, each with the blank row before it. */
function patchPicker(component: unknown): void {
	const prototype = (component as any)?.prototype;
	if (typeof prototype?.render !== "function" || prototype[ORIGINAL]) return;
	const render = (prototype[ORIGINAL] = prototype.render);
	prototype.render = function (this: any, width: number) {
		const lines: readonly string[] = render.call(this, width);
		const kept: string[] = [];
		for (const line of lines) {
			if (!HINT.test(plain(line))) kept.push(line);
			else if (kept.length && !plain(kept.at(-1)!).trim()) kept.pop();
		}
		return kept;
	};
}

const SLASH = Symbol.for("pi-config.hints.slash");

/** "/name  what it does": a slash command's row takes only the room its name needs. */
function patchSlashRows(): void {
	const prototype = (SelectList as any)?.prototype;
	if (typeof prototype?.renderItem !== "function" || prototype[ORIGINAL]) return;
	const renderItem = (prototype[ORIGINAL] = prototype.renderItem);
	prototype.renderItem = function (this: any, item: any, selected: boolean, width: number, description: string | undefined, column: number) {
		return renderItem.call(this, item, selected, width, description, item?.[SLASH] ? visibleWidth(item.label ?? item.value) + 2 : column);
	};
}

export default function (pi: ExtensionAPI) {
	(globalThis as any)[LEVEL] = () => pi.getThinkingLevel();
	for (const picker of [ModelSelectorComponent, SettingsSelectorComponent, ThinkingSelectorComponent, SessionSelectorComponent, TreeSelectorComponent, ThemeSelectorComponent, OAuthSelectorComponent, ShowImagesSelectorComponent, UserMessageSelectorComponent]) {
		patchPicker(picker);
	}
	patchSlashRows();
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.addAutocompleteProvider((current) => ({
			...current,
			triggerCharacters: current.triggerCharacters,
			applyCompletion: current.applyCompletion.bind(current),
			shouldTriggerFileCompletion: current.shouldTriggerFileCompletion?.bind(current),
			async getSuggestions(lines, cursorLine, cursorCol, options) {
				const found = await current.getSuggestions(lines, cursorLine, cursorCol, options);
				// Only the command itself, not its arguments: "/mod", not "/model gpt".
				if (!found || !/^\/\S*$/.test(found.prefix)) return found;
				return { ...found, items: found.items.map((item) => ({ ...item, label: `/${item.label ?? item.value}`, [SLASH]: true })) };
			},
		}));
	});
	for (const component of [ExtensionSelectorComponent, ExtensionInputComponent, ExtensionEditorComponent]) patch(component);
}
