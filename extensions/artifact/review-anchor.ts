import { type Anchor, StoreError, validatePath } from "./store.ts";

/** Canonical key order matters for idempotent review retries. */
export function parseAnchor(value: unknown): Anchor {
	const bad = (): never => { throw new StoreError("BadRequest"); };
	if (!value || typeof value !== "object" || Array.isArray(value)) return bad();
	const fields = value as Record<string, unknown>;
	const anchor: Anchor = { board: null, selector: null, quote: null, x: null, y: null };
	for (const [name, part] of Object.entries(fields)) {
		if (part === null) continue;
		if ((name === "board" || name === "selector" || name === "quote") && typeof part === "string") anchor[name] = part;
		else if ((name === "x" || name === "y") && typeof part === "number" && Number.isFinite(part)) anchor[name] = part;
		else if ((name === "start" || name === "end") && typeof part === "number" && Number.isSafeInteger(part) && part >= 0) continue;
		else bad();
	}
	if (fields.start != null || fields.end != null) {
		if (typeof fields.start !== "number" || typeof fields.end !== "number" || fields.end <= fields.start || !anchor.selector || !anchor.quote) return bad();
		anchor.start = fields.start; anchor.end = fields.end;
	}
	if (anchor.board !== null) validatePath(anchor.board);
	return anchor;
}
