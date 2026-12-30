/** Prompts in the conversation use the same author line and message body as /chat. */
import { type ExtensionAPI, getAgentDir, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { readDisplayName } from "./lib/display-name.ts";
import { messageFiles } from "./lib/file-chips.ts";
import { copyTranscriptText, liveTheme, USER_HEAD } from "./lib/live.ts";
import { authorHeader, MessageBody } from "./lib/message-body.ts";

const REBUILD = Symbol.for("pi-config.user-message.rebuild");
const SHOWN_AT = Symbol.for("pi-config.user-message.shown-at");
const OLD_RENDER = Symbol.for("dotfiles.pi.user-message.original");

export default function (_pi: ExtensionAPI) {
	const host = UserMessageComponent?.prototype as any;
	if (typeof host?.rebuild !== "function") return;
	// /reload can replace the old accent-bar renderer in a running Pi.
	if (host[OLD_RENDER]) host.render = host[OLD_RENDER];
	const name = readDisplayName(getAgentDir());
	const rebuild = host[REBUILD] ??= host.rebuild;
	host.invalidate = function () { this.rebuild(); };
	host.rebuild = function () {
		rebuild.call(this);
		const theme = liveTheme();
		const native = this.children[0];
		if (!theme || !native?.options) return;
		this.clear();
		const at = this.timestamp ?? (this[SHOWN_AT] ??= Date.now());
		this.addChild(authorHeader(theme, name, "syntaxKeyword", at, USER_HEAD));
		this.addChild(new MessageBody(messageFiles(this.text), theme, this.markdownTheme, undefined, copyTranscriptText, native.options, true));
	};
}
