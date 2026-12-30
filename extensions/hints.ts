/**
 * Hints - dialogs without the row of key hints under them.
 *
 * pi ends every question, text box and editor it opens for an extension with
 * a line such as "↑↓ navigate  enter select  escape cancel". I know those
 * keys; the row goes, with the blank row above it, and the question sits
 * right under the dialog's top border. The borders take the colour of the
 * prompt's border (the thinking level), so a dialog reads as the prompt's place.
 *
 * pi's own /model and /thinking pickers lose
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
	ThinkingSelectorComponent,
} from "@earendil-works/pi-coding-agent";
import { type AutocompleteProvider, fuzzyMatch, matchesKey, SelectList, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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

function removeHint(children: unknown[], at: number): void {
	if (!(children[at] instanceof Text) || !(children[at - 1] instanceof Spacer)) return;
	// Pi keeps the list's child index when filtering /thinking.
	children[at - 1] = children[at] = new Spacer(0);
}

function trim(dialog: any): void {
	const children: unknown[] | undefined = dialog.children;
	if (!Array.isArray(children)) return;
	// Remove known hint components, never rendered choices or /fork messages.
	if (dialog instanceof ModelSelectorComponent || dialog instanceof ThinkingSelectorComponent) {
		removeHint(children, children.length - 2);
		if (dialog instanceof ThinkingSelectorComponent) removeHint(children, 4);
		return;
	}
	// The blank row under the top border moves above it: the question sits right on its border.
	if (children[1] instanceof Spacer && !(children[0] instanceof Spacer)) [children[0], children[1]] = [children[1], children[0]];
	for (const child of children) {
		if (child instanceof DynamicBorder) (child as any).color = (text: string) => liveTheme()?.getThinkingBorderColor(level() as any)(text) ?? text;
	}
	removeHint(children, children.length - 3);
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
		const lines = render.call(this, width);
		return component === ExtensionSelectorComponent ? fitMenu(this, lines, width, process.stdout.rows) : lines;
	};
}

// Pi limits the number of choices, not the number of rows a wrapped choice occupies.
const PAGE = Symbol("menuPage");
function fitMenu(menu: any, lines: string[], width: number, height: number): string[] {
	const previous = menu[PAGE];
	menu[PAGE] = undefined;
	const items = menu.listContainer?.children;
	if (!height || lines.length <= height || !items?.length || !menu.options?.length) return lines;
	// Pi centers ten choices on selectedIndex and appends a counter when there are more.
	const count = Math.min(10, menu.options.length);
	const first = Math.max(0, Math.min(menu.selectedIndex - 5, menu.options.length - count));
	const rows: (readonly string[])[] = items.map((item: Text) => item.render(width));
	const counter = rows.length > count ? rows.pop()! : [];
	const choices = rows.flat();
	const selected = rows.slice(0, menu.selectedIndex - first).flat().length;
	// After trim: spacer, border, title (and optional description), spacer, list, spacer, border.
	const body = lines.slice(2, -3 - choices.length - counter.length);
	const head = height >= 8 ? [lines[1]] : [];
	const tail = height >= 8 ? lines.slice(-1) : [];
	if (counter.length && height >= 5) tail.unshift(counter[0]);
	const room = height - head.length - tail.length;
	const space = Math.max(0, room - Math.min(choices.length, room >= 4 ? 2 : 1));
	if (body.length > space && space >= 2) {
		const size = space - 1;
		const top = Math.min(previous?.top ?? 0, body.length - size);
		menu[PAGE] = { top, size, last: body.length - size };
		head.push(...body.slice(top, top + size));
		const range = truncateToWidth(` ${top + 1}–${top + size}/${body.length} · PgUp/PgDn`, width);
		head.push(liveTheme()?.fg("muted", range) ?? range);
	} else head.push(...body.slice(0, space));
	const visible = height - head.length - tail.length;
	const start = Math.max(0, Math.min(selected - Math.floor(visible / 2), choices.length - visible));
	return [...head, ...choices.slice(start, start + visible), ...tail];
}

function patchMenuKeys(): void {
	const prototype = ExtensionSelectorComponent.prototype as any;
	if (prototype[ORIGINAL]) return;
	prototype.capturesViewportInput = true;
	const handle = prototype.handleInput;
	prototype.handleInput = function (key: string) {
		if (!this.options?.length || !this.updateList) return handle.call(this, key);
		const page = this[PAGE];
		if (page && (matchesKey(key, "pageUp") || matchesKey(key, "pageDown"))) {
			page.top = Math.max(0, Math.min(page.last, page.top + (matchesKey(key, "pageUp") ? -page.size : page.size)));
			return;
		}
		const last = this.options.length - 1;
		if (matchesKey(key, "home")) this.selectedIndex = 0;
		else if (matchesKey(key, "end")) this.selectedIndex = last;
		else if (matchesKey(key, "pageUp")) this.selectedIndex = Math.max(0, this.selectedIndex - 10);
		else if (matchesKey(key, "pageDown")) this.selectedIndex = Math.min(last, this.selectedIndex + 10);
		else return handle.call(this, key);
		this.updateList();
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
	patchSlashRows();
	patchMenuKeys();
	let commands: AutocompleteProvider | undefined;
	pi.on("input", async ({ source, text }) => {
		const name = source === "interactive" && text.match(/^\/([^\s/:]+)(?:\s|$)/)?.[1];
		if (!commands || !name) return;
		// Use the actual menu so built-ins, prompts, and disabled skills are respected even without Tab.
		const found = await commands.getSuggestions([`/${name}`], 0, name.length + 1, { signal: new AbortController().signal });
		if (found?.items.some(item => item.value === `skill:${name}`) && !found.items.some(item => item.value === name)) {
			return { action: "transform", text: `/skill:${text.slice(1)}` };
		}
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.addAutocompleteProvider((current) => {
			commands = current;
			return {
				...current,
				triggerCharacters: current.triggerCharacters,
				applyCompletion: current.applyCompletion.bind(current),
				shouldTriggerFileCompletion: current.shouldTriggerFileCompletion?.bind(current),
				async getSuggestions(lines, cursorLine, cursorCol, options) {
					const found = await current.getSuggestions(lines, cursorLine, cursorCol, options);
					// Only the command itself, not its arguments: "/mod", not "/model gpt".
					if (!found || !/^\/[^/\s]*$/.test(found.prefix)) return found;
					const names = new Set(found.items.map(item => item.value));
					const items = found.items.flatMap(item => {
						let { value, label } = item;
						if (value.startsWith("skill:") && !found.prefix.startsWith("/skill:")) {
							value = label = value.slice(6);
							if (names.has(value) || !fuzzyMatch(found.prefix.slice(1), value).matches) return [];
						}
						return [{ ...item, value, label: `/${label ?? value}`, [SLASH]: true }];
					});
					return items.length ? { ...found, items } : null;
				},
			};
		});
	});
	for (const component of [ExtensionSelectorComponent, ExtensionInputComponent, ExtensionEditorComponent, ModelSelectorComponent, ThinkingSelectorComponent]) patch(component);
}
