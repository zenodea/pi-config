/**
 * Graph - I draw how I think something works, and pi checks it and draws with me.
 *
 *   /graph how the cache keys work   a bare board opens in the browser
 *   /graph check                     pi answers YES or NO first, and marks what is wrong
 *                                    on the board; /graph alone does the same once a board is open
 *
 * On the board: double-click makes a box, a drag from a box's dot makes an arrow, double-click
 * renames, Delete removes, Tab adds a joined box. A selected box shows its shapes to pick from
 * (or 1 to 5) and a corner to resize it by. The line at the bottom talks to this
 * session: what I type there arrives here with the drawing attached (and with what I have
 * selected), and the first lines of the answer show on the board. Enter on the empty line
 * is the check.
 *
 * The agent has the `graph` tool: read the board, or change it while I watch. It says where
 * its boxes go, as cells of a grid or as a side of a box that is there; lib/graph.ts turns
 * that into places where nothing overlaps. What it adds
 * is in its own colour and dashed until I keep it (Enter); where it only changed the words
 * of something of mine, only the words take its colour; what it marks wrong turns red, with
 * a short note. Its changes are applied to the board as it is at that moment, and the
 * page merges them with mine, so neither of us overwrites the other.
 *
 * The board is an artifact of the graph kind (artifact/): saved as I draw, with versions,
 * listed by /artifacts. Drawing wakes nobody: artifact/ passes on only what I type.
 */

import { spawn } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ASSETS } from "./artifact/kinds.ts";
import { type Meta, serverUrl, Store, StoreError } from "./artifact/store.ts";
import { applyOps, CHECK, describeGraph, type Graph, type Op, parseGraph, SHAPES, SIDES } from "./lib/graph.ts";

const PREFIX = "Graph: ";
const FILE = "content.json";

const DESCRIPTION =
	"For [graph messages or requests about the user's board. read gets current boxes and arrows; edit suggests changes live. Place boxes by col/row (right/down along the flow, comparisons side by side) or near/side beside user boxes, which cannot move.";

const PARAMETERS = Type.Object({
	action: StringEnum(["read", "edit"] as const),
	ops: Type.Optional(
		Type.Array(
			Type.Object({
				op: StringEnum(["add_box", "move", "connect", "mark", "set_text", "set_shape", "remove"] as const),
				id: Type.Optional(Type.String({ description: "Box or arrow id, box text or A → B." })),
				col: Type.Optional(Type.Integer({ minimum: 0, maximum: 60 })),
				row: Type.Optional(Type.Integer({ minimum: 0, maximum: 60 })),
				text: Type.Optional(Type.String({ description: "Box text or 1–3 word arrow label." })),
				from: Type.Optional(Type.String({ description: "Source id or text." })),
				to: Type.Optional(Type.String({ description: "Target id or text." })),
				shape: Type.Optional(StringEnum(SHAPES)),
				near: Type.Optional(Type.String({ description: "Neighbor id or text." })),
				side: Type.Optional(StringEnum(SIDES)),
				state: Type.Optional(StringEnum(["wrong", "ok"] as const, { description: "mark: ok clears." })),
				note: Type.Optional(Type.String({ description: "Why wrong, ≤8 words." })),
			}),
			{ description: "edit: in order, all or none." },
		),
	),
});

export default function (pi: ExtensionAPI) {
	const store = new Store(getAgentDir());
	let session = "";
	/** The board of this session, once one was opened, checked or changed. */
	let current: string | undefined;

	const boards = () => store.list().filter((meta) => meta.kind === "graph");

	/** This session's board, or the newest one drawn in this folder. */
	const board = (ctx: ExtensionContext): Meta | undefined => {
		const all = boards();
		return all.find((meta) => meta.id === current) ?? all.filter((meta) => meta.session === session).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? all.filter((meta) => meta.cwd === ctx.cwd).sort((a, b) => b.updatedAt - a.updatedAt)[0];
	};

	const owner = (ctx: ExtensionContext) => ({ session, sessionFile: ctx.sessionManager.getSessionFile() ?? null });

	/** Write the board as its next version: mine now, so what is typed on it comes to this session. A newer version in between is taken in first. */
	const write = (meta: Meta, ctx: ExtensionContext, change: (graph: Graph) => Graph, label: string): Graph => {
		for (let attempt = 0; ; attempt++) {
			const now = store.readMeta(meta.id);
			const graph = change(parseGraph(store.readFile(meta.id, now.current, FILE)));
			try {
				store.addVersion(meta.id, [{ path: FILE, bytes: Buffer.from(`${JSON.stringify(graph, null, 1)}\n`) }], { ...owner(ctx), label, expectedCurrent: now.current });
				return graph;
			} catch (error) {
				if (!(error instanceof StoreError) || error.message !== "StaleVersion" || attempt >= 4) throw error;
			}
		}
	};

	/** The page server reads its code and the board's page once, when it starts: one that started before they last changed is replaced. */
	const freshServer = async () => {
		const page = join(ASSETS, "kinds", "graph");
		const files = [...["server.ts", "kinds.ts", "store.ts", "validate.ts"].map((name) => join(dirname(ASSETS), name)), ...readdirSync(page).map((name) => join(page, name))];
		const running = store.serverInfo();
		if (running && files.some((file) => statSync(file).mtimeMs > running.startedAt)) await store.stopServer();
		return store.ensureServer();
	};

	const show = async (id: string) => {
		const url = serverUrl(await freshServer(), id);
		// PI_ARTIFACT_NO_OPEN leaves the browser alone (tests), as in artifact/.
		if (!process.env.PI_ARTIFACT_NO_OPEN) spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
		return url;
	};

	const open = async (topic: string, ctx: ExtensionContext) => {
		const title = PREFIX + (topic || "untitled");
		// A board of that name in this folder is opened again, not drawn anew.
		let meta = topic ? boards().find((one) => one.cwd === ctx.cwd && one.title.toLowerCase() === title.toLowerCase()) : undefined;
		if (meta) {
			if (meta.session !== session) write(meta, ctx, (graph) => graph, "Opened in another session");
		} else {
			const id = store.create({ title, kind: "graph", cwd: ctx.cwd, description: "A graph I draw; pi checks it and draws with me", ...owner(ctx) });
			store.addVersion(id, [{ path: FILE, bytes: Buffer.from(`${JSON.stringify({ title, nodes: [], edges: [] }, null, 1)}\n`) }], { ...owner(ctx), label: "Blank" });
			meta = store.readMeta(id);
		}
		current = meta.id;
		const url = await show(meta.id);
		ctx.ui.notify(`${meta.title}: draw, then press Enter twice on the board (or /graph check)\n${url}`, "info");
	};

	const check = (ctx: ExtensionContext) => {
		const meta = board(ctx);
		if (!meta) return ctx.ui.notify("No graph yet: /graph <what it is about> opens a board to draw on.", "info");
		current = meta.id;
		if (!describeGraph(parseGraph(store.readFile(meta.id, undefined, FILE)))) return ctx.ui.notify(`${meta.title} has no boxes yet: draw some, then /graph check.`, "info");
		// A board from an earlier session becomes this session's, so its messages arrive here.
		if (meta.session !== session) write(meta, ctx, (graph) => graph, "Opened in another session");
		// The same road as Enter on the board: artifact/ sends it with the drawing, and the answer shows on the board too.
		store.appendChat(meta.id, "user", CHECK, null);
	};

	pi.registerCommand("graph", {
		description: "Draw how you think something works; pi checks it and draws with you. /graph <topic> opens a board, /graph check asks for YES or NO",
		handler: async (args, ctx) => {
			const topic = args.trim();
			try {
				session = ctx.sessionManager.getSessionId();
				if (topic === CHECK || (!topic && board(ctx))) return check(ctx);
				await open(topic, ctx);
			} catch (error) {
				ctx.ui.notify(`/graph failed: ${error instanceof Error ? error.message : String(error)}`, "error");
			}
		},
	});

	pi.registerTool({
		name: "graph",
		label: "Graph",
		description: DESCRIPTION,
		promptSnippet: "Read and change the graph board the user draws on",
		parameters: PARAMETERS,
		async execute(_id, params, _signal, _onUpdate, ctx) {
			session = ctx.sessionManager.getSessionId();
			const meta = board(ctx);
			if (!meta) throw new Error("There is no graph board yet: the user opens one with /graph <what it is about>.");
			current = meta.id;
			let graph = parseGraph(store.readFile(meta.id, undefined, FILE));
			let done: string[] = [];
			if (params.action === "edit") {
				if (!params.ops?.length) throw new Error("edit needs ops: the changes to make.");
				const newId = (prefix: string) => prefix + Math.random().toString(36).slice(2, 6);
				graph = write(
					meta,
					ctx,
					(now) => {
						const result = applyOps(now, params.ops as Op[], newId);
						done = result.done;
						return result.graph;
					},
					"Changed by pi",
				);
			}
			const text = [...done, ...(done.length ? [""] : []), `${meta.title}, as it is now:`, describeGraph(graph) ?? "(the board is empty)"].join("\n");
			return { content: [{ type: "text", text }], details: undefined };
		},
	});

	pi.on("session_start", (_event, ctx) => {
		session = ctx.sessionManager.getSessionId();
		current = undefined;
	});
}
