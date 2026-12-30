import { isKeyRelease, parseKey, TuiAltScreen } from "@earendil-works/pi-tui";

/** The fullscreen viewport consumes mouse and scroll input before extension listeners see it. */
export function watchTranscriptInput(afterViewport: (data: string, wheel: boolean) => void): () => void {
	const proto = TuiAltScreen.prototype as any;
	const original = proto.handleTerminalInput;
	if (![original, proto.parseWheelEvent, proto.parseSgrMouseEvent, proto.resetTextSelection].every(fn => typeof fn === "function")) return () => {};
	const own = Object.hasOwn(proto, "handleTerminalInput");
	function handle(this: any, data: string) {
		const anchor = this.selectionAnchor;
		const deferred = this.shouldDeferViewportInput?.();
		// Dispatch first: an explicit Copy needs the old range; a new click may start a new one.
		original.call(this, data);
		if (isKeyRelease(data)) return;
		const wheel = this.parseWheelEvent(data);
		if (wheel || !deferred) afterViewport(data, !!wheel);
		if (!anchor || anchor !== this.selectionAnchor) return;
		const mouse = this.parseSgrMouseEvent(data);
		const action = mouse ? !mouse.release && !(mouse.button & 32) :
			wheel || data === "\x1b[O" || !data.startsWith("\x1b") || data.startsWith("\x1b[200~") || parseKey(data);
		if (action) {
			this.resetTextSelection();
			this.requestRender();
		}
	}
	proto.handleTerminalInput = handle;
	return () => {
		if (proto.handleTerminalInput !== handle) return;
		if (own) proto.handleTerminalInput = original; else delete proto.handleTerminalInput;
	};
}
