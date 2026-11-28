/**
 * Hints - dialogs without the row of key hints under them.
 *
 * pi ends every question, text box and editor it opens for an extension with
 * a line such as "↑↓ navigate  enter select  escape cancel". I know those
 * keys; the row goes, with the blank row above it, and the question sits
 * right under the dialog's top border. The borders take the colour of the
 * prompt's border (the thinking level), so a dialog reads as the prompt's place.
 */

import { DynamicBorder, type ExtensionAPI, ExtensionEditorComponent, ExtensionInputComponent, ExtensionSelectorComponent } from "@earendil-works/pi-coding-agent";
import { Spacer, Text } from "@earendil-works/pi-tui";
import { liveTheme } from "./lib/live.ts";

const ORIGINAL = Symbol.for("pi-config.hints.render");
const TRIMMED = Symbol.for("pi-config.hints.trimmed");

/** The thinking level, for the colour of the borders. */
let level: () => string = () => "off";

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

export default function (pi: ExtensionAPI) {
	level = () => pi.getThinkingLevel();
	for (const component of [ExtensionSelectorComponent, ExtensionInputComponent, ExtensionEditorComponent]) patch(component);
}
