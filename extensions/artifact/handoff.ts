import { type Store, StoreError, validatePath } from "./store.ts";

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Queue the user's choice. No project files are opened or written by this endpoint. */
export function buildHandoff(store: Store, id: string, version: number, body: unknown) {
	const meta = store.readMeta(id);
	if (meta.kind !== "canvas") throw new StoreError("BadRequest");
	if (!meta.session) throw new StoreError("MissingOwner");
	if (!record(body)) throw new StoreError("BadRequest");
	const { expectedOwner, target, check, board, tweaks } = body;
	if (meta.session !== expectedOwner) throw new StoreError("ChangedOwner");
	if (meta.current !== version || !version) throw new StoreError("StaleVersion");
	if (typeof target !== "string" || !target.trim() || target !== target.trim() || target.length > 1024 || target.startsWith("~") || /[\x00-\x1f\x7f]/.test(target)) throw new StoreError("BadRequest");
	validatePath(target);
	if (typeof check !== "string" || !check.trim() || check.length > 1000 || /[\x00-\x1f\x7f]/.test(check)) throw new StoreError("BadRequest");
	if (typeof board !== "string" || !board.startsWith("boards/") || !/\.html?$/i.test(board) || !record(tweaks)) throw new StoreError("BadRequest");
	for (const [key, value] of Object.entries(tweaks)) {
		if (!/^[\w-]{1,60}$/.test(key) || !(typeof value === "string" || typeof value === "boolean" || Number.isFinite(value))) throw new StoreError("BadRequest");
	}
	const model = JSON.parse(store.readFile(id, version, "content.json").toString("utf8"));
	const selected = model.boards.find((item: { file: string }) => item.file === board);
	if (!selected) throw new StoreError("BadRequest");
	store.readFile(id, version, board); // A listed board can still be missing from the published bundle.
	const port = store.serverInfo()?.port;
	const url = port ? `http://127.0.0.1:${port}/a/${id}/v/${version}/` : undefined;
	const data = { id, ...(url ? { url } : {}), version, board, title: selected.title, tweaks, target, check: check.trim() };
	return store.appendInbox(id, { type: "action", text: "Build this version", recipient: meta.session, data }, version);
}
