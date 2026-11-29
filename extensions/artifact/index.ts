/**
 * Artifact - pages the agent publishes for me to look at, edit and comment on.
 *
 * An artifact is a small web page kept on this machine: free HTML, or one of
 * the built-in kinds (document, slides, dashboard, diagram, canvas, whiteboard),
 * for which the agent writes only a content file and pi supplies the page and
 * its editor. Each publish is a new version; the old ones stay.
 *
 * The agent uses the `artifact` tool:
 *
 *   quickstart   how to write one, and the guide of the kind that fits
 *   publish      a file on disk becomes version 1, or the next version
 *   read         a file of the current (or an older) version
 *   list, open, pin, unpin, delete
 *   comments, reply_comment, resolve_comment
 *
 * It must read the current version before it publishes over it, so what I
 * changed in the page is never overwritten unseen.
 *
 * The pages are served by one small server for all sessions (server.ts), on
 * 127.0.0.1 only, started when first needed. Everything is stored under
 * <agent dir>/artifacts (store.ts), in pi's layout.
 *
 * What I do in a page comes back to the session that owns the artifact: an
 * edit, a comment, a chat message arrives as a message that starts with
 * [artifact "title" ...], and what the agent then says is shown in the page.
 *
 * A page gets no network and runs nothing here unless the agent asks for it
 * when publishing (capabilities.network, capabilities.live), and I say yes.
 *
 * /artifacts lists them, pinned first: open in the browser, pin, delete.
 * /artifacts gallery opens the page that shows them all, /artifacts stop ends
 * the server. The footer shows how many this session owns.
 */

import { spawn } from "node:child_process";
import { extname } from "node:path";
import { isUtf8 } from "node:buffer";
import { StringEnum } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, type Theme, truncateHead } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import { BUILTIN, findKind, kindFiles, kindGuide } from "./kinds.ts";
import { isSecret, openSource } from "./source.ts";
import { palette, savePalette } from "./theme.ts";
import { boardMessage, parseGraph } from "../lib/graph.ts";
import { shortcut } from "../lib/shortcuts.ts";
import { errorName, type InboxLine, KINDS, type Kind, type LiveSource, type Meta, serverUrl, Store, StoreError, validateId, validatePath, type VersionFile } from "./store.ts";
import { content as validateContent, documentTabs } from "./validate.ts";

const MESSAGE = "artifact-message";
const HTML_VIEW = "The free-form page in the artifact workspace, with element editing and comments.";

const DESCRIPTION =
	"Make an artifact when a page would be clearer than terminal text: something the user will look at, keep, or use rather than read once, such as a plan to approve or a dashboard. Don't make one for a short answer or when the user asked for a file. Start with quickstart; write files to disk before publishing. Use quickstart intent document, slides, design, or other. Put every design alternative on a board of one canvas. Users can edit and comment in the page; they talk to you here, in pi. Before republishing, read the current version (including the user's edits) and open comments.";

const QUICKSTART = `Write source files to disk in the working or system temp folder. Publish with file_path, title, and kind. Use files for local assets; set a mapped path to null to omit it. For built-in kinds, unmentioned files from the current version are preserved.
Before republishing to the same url, use read on the current version and its relevant source files, and use the comments action to read open comments. Build on the user's edits. Use reply_comment with url, id and text; use resolve_comment with url and id.
List uses scope project (default) or all, with gallery ordering: pinned first, then most recent. Publish returns the local url and the workspace the user will see.
`;

// window.pi is the name the page runtime (assets/runtime.js) gives its API.
const HTML_GUIDE = `Free-form HTML guide: write a self-contained .html file with relative paths for local assets. The user can play the page, edit elements and comment in the workspace. Read the current HTML and the open comments before republishing. No external requests unless explicitly approved via capabilities.network; never put secrets or the artifact URL's token in source.
The runtime provides window.pi (do not include it yourself):
- pi.artifact: {id, title, kind, version}; pi.readFile(path), pi.saveFile(path, text).
- pi.send(text, data?), pi.action(name, data?), pi.comment(text, anchor?) send to the owning session.
- pi.comments.list()/add(text, anchor)/reply(id, text)/resolve(id, bool)/onChange(fn).
- pi.versions.list()/restore(n), pi.focusPi(), pi.onVersion(fn).
- pi.data.get(key)/set(key, value)/remove(key)/all()/onChange(fn).
- pi.live(name) resolves {ok, text, at}. Declare sources under capabilities.live and get approval at publish.
Choose a specialized kind below if it suits the task better; call quickstart with that intent for the guide:
`;

const ACTIONS = ["quickstart", "publish", "read", "list", "open", "delete", "pin", "unpin", "comments", "reply_comment", "resolve_comment"] as const;
type Action = (typeof ACTIONS)[number];

const PARAMETERS = Type.Object({
	action: StringEnum(ACTIONS),
	intent: Type.Optional(StringEnum(["document", "slides", "design", "other", "dashboard", "diagram", "canvas", "whiteboard"] as const, { description: "The intended artifact; design means one canvas with alternatives as boards." })),
	file_path: Type.Optional(Type.String({ description: "The source HTML or a kind's content file, on disk." })),
	files: Type.Optional(
		Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()]), {
			description: "Map served paths to source paths. For built-in artifacts, keep existing files unless overwritten or set to null.",
		}),
	),
	root: Type.Optional(Type.String({ description: "Base directory for relative source paths (defaults to the working directory)." })),
	title: Type.Optional(Type.String()),
	description: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	icon: Type.Optional(Type.Union([Type.String(), Type.Null()])),
	label: Type.Optional(Type.String()),
	kind: Type.Optional(StringEnum(KINDS)),
	url: Type.Optional(Type.String()),
	capabilities: Type.Optional(
		Type.Object({
			network: Type.Optional(Type.Boolean()),
			live: Type.Optional(Type.Record(Type.String(), Type.Object({ command: Type.Optional(Type.String()), file: Type.Optional(Type.String()) }))),
		}),
	),
	pin: Type.Optional(Type.Boolean()),
	force: Type.Optional(Type.Boolean({ description: "Does not override read-then-publish or permissions." })),
	id: Type.Optional(Type.String({ description: "Comment ID returned by comments." })),
	text: Type.Optional(Type.String({ description: "Reply body." })),
	path: Type.Optional(Type.String()),
	version: Type.Optional(Type.Integer({ minimum: 1 })),
	scope: Type.Optional(StringEnum(["project", "all"] as const)),
});
type Params = Static<typeof PARAMETERS>;

type Details = Record<string, unknown>;
interface Result {
	text: string;
	details: Details;
}

/** What the tool tells the model when it will not do something; the text is the whole answer. */
class Refusal extends Error {}
const refuse = (text: string): never => {
	throw new Refusal(text);
};

/** The artifact a local address names: http://127.0.0.1:<port>/a/<id>/... */
function idFromUrl(url: string): string {
	const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/a\/([^/?#]*)/.exec(url);
	const port = match ? Number(match[1]) : 0;
	if (!match || port === 0 || port > 65535) throw new StoreError("InvalidArtifactUrl");
	validateId(match[2]);
	return match[2];
}

function item(meta: Meta, url?: string): Details {
	return { id: meta.id, title: meta.title, kind: meta.kind, version: meta.current, updated: meta.updatedAt, pinned: meta.pinned, ...(url ? { url } : {}) };
}

const VERBS: Partial<Record<Action, string>> = { publish: "Published", open: "Opened", delete: "Deleted", pin: "Pinned", unpin: "Unpinned" };

function singleResult(action: Action, meta: Meta, url?: string): Result {
	const details: Details = { ...item(meta, url), action };
	const text = url ? `${VERBS[action]} ${meta.title} · v${meta.current} · ${url}` : `${VERBS[action]} ${meta.title}.`;
	if (action !== "publish") return { text, details };
	const view = findKind(meta.kind)?.description ?? HTML_VIEW;
	return { text: `${text}\nIn the artifact gallery and at this local address, the user sees: ${view}`, details: { ...details, userSees: view } };
}

function quickstart(params: Params): Result {
	const intent = params.intent ?? "other";
	const name = intent === "design" ? "canvas" : intent;
	const recommended = findKind(name);
	if (!recommended && name !== "other") refuse("Unknown artifact intent. Use document, slides, design, or other.");
	const selected = recommended?.name ?? "html";
	let text = `${QUICKSTART}Recommended kind: ${selected}.\n`;
	if (recommended) {
		if (recommended.name === "canvas") text += "Use one canvas with each alternative as an artboard, never separate artifacts.\n";
		text += `\n${recommended.title}\n${kindGuide(recommended.name)}`;
	} else {
		text += HTML_GUIDE;
		for (const kind of BUILTIN) if (!kind.own) text += `- ${kind.name}: ${kind.description} (${kind.contentFile})\n`;
	}
	return { text, details: { action: "quickstart", kind: selected } };
}

// ── what the person did in the page ─────────────────────────────────────────

/** The version an edit line is about. */
function editVersion(line: InboxLine): number {
	const version = (line.data as { version?: unknown } | null)?.version;
	return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : line.version;
}

const editPath = (line: InboxLine) => {
	const path = (line.data as { path?: unknown } | null)?.path;
	return typeof path === "string" ? path : undefined;
};

/** Whether the current version is the person's own edit, and of which file if that is known. */
function userEdit(store: Store, id: string, current: number): { path?: string } | undefined {
	const version = JSON.parse(store.readFile(id, current, "version.json").toString("utf8"));
	if (version?.author !== "user") return undefined;
	if (typeof version.path === "string") return { path: version.path };
	try {
		const line = store.readInbox(id).find((entry) => entry.type === "edit" && editVersion(entry) === current);
		return { path: line ? editPath(line) : undefined };
	} catch {
		return {};
	}
}

function editNotice(edit: { path?: string }, current: number, previous: number | undefined): string {
	const what = edit.path ? `edited ${edit.path}` : "edited this artifact";
	const since = previous !== undefined && previous < current ? ` since your version ${previous}` : "";
	return `The user ${what} in the page${since} (version ${current}).`;
}

/** An inbox line as the message the agent reads. */
function inboxPrompt(title: string, line: InboxLine): string {
	const quoted = JSON.stringify(title);
	if (line.type === "edit") {
		const path = editPath(line);
		return `[artifact ${quoted} edited by the user]\n${path ? `${path}\n` : ""}Version ${editVersion(line)}. Read the current artifact before changing it again.`;
	}
	const head = line.type === "action" ? `[artifact ${quoted} action ${JSON.stringify(line.text)}]` : `[artifact ${quoted} ${line.type}]`;
	return `${head}\n${line.text}${line.data !== null && line.data !== undefined ? `\n${JSON.stringify(line.data)}` : ""}`;
}

// ── publishing ──────────────────────────────────────────────────────────────

interface Capabilities {
	network?: boolean;
	live?: LiveSource[];
}

function parseCapabilities(params: Params): Capabilities {
	const caps = params.capabilities;
	if (caps === undefined) return {};
	if (typeof caps !== "object" || caps === null) throw new StoreError("InvalidCapabilities");
	if (caps.network !== undefined && typeof caps.network !== "boolean") throw new StoreError("InvalidCapabilities");
	if (caps.live === undefined) return { network: caps.network };
	if (typeof caps.live !== "object" || caps.live === null) throw new StoreError("InvalidLiveSources");
	// Each source is one command or one file, and nothing else.
	const live = Object.entries(caps.live).map(([name, source]): LiveSource => {
		if (typeof source !== "object" || source === null || Object.keys(source).length !== 1) throw new StoreError("InvalidLiveSources");
		if (typeof source.command === "string") return { name, source: { command: source.command } };
		if (typeof source.file === "string") return { name, source: { file: source.file } };
		throw new StoreError("InvalidLiveSources");
	});
	return { network: caps.network, live };
}

/**
 * What the page will be able to do beyond showing itself, one line each, for me to approve.
 * A new version keeps the capabilities of the last one unless it names its own, so those count too.
 */
function capabilityLines(store: Store, params: Params, caps: Capabilities, previous: Meta | undefined): string[] {
	const lines: string[] = [];
	if (caps.network ?? previous?.capabilities.network ?? false) lines.push("External network requests from the published page");
	let live = caps.live;
	if (live === undefined) {
		live = [];
		for (const name of previous?.capabilities.live ?? []) {
			const source = store.readLive(previous!.id, name);
			if (source) live.push({ name, source });
		}
	}
	for (const entry of live) lines.push("file" in entry.source ? `Live file (${entry.name}): ${entry.source.file}` : `Live command (${entry.name}): ${entry.source.command}`);
	if (lines.length > 0) lines.unshift(`Artifact: ${params.title ?? previous?.title ?? "untitled"} (${params.file_path ?? "no file specified"})`);
	return lines;
}

/** Every board of a canvas is an HTML file that is published with it. */
function checkCanvasFiles(bytes: Buffer, files: VersionFile[]): void {
	const manifest = JSON.parse(bytes.toString("utf8"));
	for (const board of Array.isArray(manifest?.boards) ? manifest.boards : []) {
		const path = board?.file;
		if (typeof path !== "string") return refuse("content.json — each canvas board needs a file.");
		validatePath(path);
		if (extname(path).toLowerCase() !== ".html") refuse(`content.json — canvas board file must be HTML: ${path}.`);
		if (!files.some((file) => file.path === path)) refuse(`content.json — canvas board file is missing from files: ${path}.`);
	}
}

/** A document with tabs lists them in content.json; every tab is a Markdown file published with it. */
function checkDocumentFiles(files: VersionFile[]): void {
	const manifest = files.find((file) => file.path === "content.json")?.bytes;
	if (!manifest) return;
	const problem = documentTabs(manifest);
	if (problem) refuse(problem);
	for (const tab of JSON.parse(manifest.toString("utf8")).tabs) {
		const file = files.find((entry) => entry.path === tab.file);
		if (!file) return refuse(`content.json — document tab is missing from files: ${tab.file}`);
		if (!isUtf8(file.bytes)) refuse(`${tab.file} — Markdown: expected UTF-8 text`);
	}
}

/** Show an address in the browser. PI_ARTIFACT_NO_OPEN leaves the browser alone (tests). */
function openBrowser(url: string): Promise<void> {
	if (process.env.PI_ARTIFACT_NO_OPEN) return Promise.resolve();
	return new Promise((done, failed) => {
		const child = spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" });
		child.on("error", (error) => failed(new StoreError((error as NodeJS.ErrnoException).code === "ENOENT" ? "BrowserNotFound" : "BrowserOpenFailed")));
		child.on("close", (code) => (code === 0 ? done() : failed(new StoreError("BrowserOpenFailed"))));
	});
}

/** The transcript's one-line form of an artifact call. */
function label(args: Partial<Params>): string {
	const { action } = args;
	if (action === "quickstart") return `quickstart (${args.intent ?? "other"})`;
	if (action === "publish") return `publish ${args.title ?? args.file_path ?? ""}`;
	if (action === "list") return `list (${args.scope ?? "project"})`;
	return action ?? "";
}

interface MessageDetails {
	id: string;
	title: string;
	type: string;
	/** A graph board's message: what I typed. The drawing that goes with it is for the agent. */
	typed?: string;
}

export default function (pi: ExtensionAPI) {
	const store = new Store(getAgentDir());
	// A subagent may publish, but what I do in a page goes to a session I can see: the main one.
	const child = Boolean(process.env.PI_SUBAGENT);
	let session = "";
	// The version of each artifact this session last read or published; only that one may be published over.
	const seen = new Map<string, number>();
	const seenKey = (id: string) => `${session}\n${id}`;

	// ── the conversation with the page ──────────────────────────────────────
	// A message from a page waits in `pending` until the model is really given it. From then until
	// the run ends its artifact is `active`: what the agent says and does is written to its chat.
	let pending: { id: string; prompt: string }[] = [];
	let active: string[] = [];
	let lastStatus = "";

	const say = (role: "assistant" | "status", text: string) => {
		for (const id of active) {
			try {
				store.appendChatFor(id, session, role, text);
			} catch {
				// The artifact was deleted meanwhile; the answer still stands in the session.
			}
		}
	};
	const finish = () => {
		active = [];
		lastStatus = "";
	};
	const textOf = (content: unknown): string =>
		typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n") : "";

	if (!child) {
		// Before each request to the model: which page messages does it now see for the first time?
		pi.on("context", (event) => {
			if (!pending.length) return;
			for (let i = event.messages.length - 1; i >= 0; i--) {
				const message = event.messages[i] as { role: string; content?: unknown };
				if (message.role === "assistant") break;
				if (message.role !== "user" && message.role !== "custom") continue;
				const text = textOf(message.content).trim();
				if (!text.startsWith('[artifact "') && !text.startsWith('[graph "')) continue;
				const at = pending.findIndex((target) => target.prompt === text);
				if (at === -1) continue;
				const [target] = pending.splice(at, 1);
				if (active.includes(target.id)) continue;
				active.push(target.id);
				try {
					store.appendChatFor(target.id, session, "status", "Working on your request…");
				} catch {
					// As in say().
				}
			}
		});
		pi.on("message_end", (event) => {
			const message = event.message as { role: string; content?: unknown; stopReason?: string };
			if (message.role !== "assistant" || !active.length) return;
			const text = textOf(message.content);
			if (text) say("assistant", text);
			// The answer is complete when the model asks for no more tools.
			if (message.stopReason !== "toolUse") return finish();
			for (const part of Array.isArray(message.content) ? message.content : []) {
				if (part?.type !== "toolCall") continue;
				const name = String(part.name ?? "");
				// publish says "Publishing version N…" itself, with the real number.
				if (name === "artifact" && part.arguments?.action === "publish") continue;
				const status = ["read", "grep", "find", "ls"].includes(name) ? "Reading files…" : name === "write" || name === "edit" ? "Updating files…" : "Working…";
				// The same status twice in a row is said once.
				if (status !== lastStatus) {
					lastStatus = status;
					say("status", status);
				}
				break;
			}
		});
		pi.on("agent_settled", finish);
	}

	// ── the inbox: once a second, what did I do in this session's pages? ─────
	const sizes = new Map<string, number>();
	let owned = -1;
	let timer: ReturnType<typeof setInterval> | undefined;

	const focus = (ctx: ExtensionContext, title: string) => {
		ctx.ui.notify(`Open in pi requested for artifact ${title}.`, "info");
		// In a Rex terminal, bring this pane to the front.
		const { REX_SESSION: rex, REX_BLOCK: block } = process.env;
		if (rex && block) void pi.exec("rex", ["focus", "-s", rex, "--", block], { timeout: 2000 }).catch(() => undefined);
	};

	const poll = (ctx: ExtensionContext) => {
		const all = store.list();
		const mine = all.filter((meta) => meta.session === session);
		if (mine.length !== owned) {
			owned = mine.length;
			ctx.ui.setStatus("artifacts", owned ? `◈ ${owned}` : undefined);
		}
		for (const meta of mine) {
			let lines: InboxLine[];
			try {
				// The inbox only grows, so an unchanged size means nothing new.
				const size = store.inboxSize(meta.id);
				if (sizes.get(meta.id) === size) continue;
				lines = store.takeInbox(meta.id, session);
				sizes.set(meta.id, size);
			} catch {
				continue;
			}
			for (const line of lines) {
				if (line.type === "focus") {
					// "Open in pi": only a terminal can come to the front.
					if (ctx.mode === "tui") focus(ctx, meta.title);
					continue;
				}
				// A graph board is saved at every stroke: only what I type on it reaches the agent,
				// and that goes with the drawing as it is (lib/graph.ts).
				if (meta.kind === "graph" && line.type === "edit") continue;
				let prompt = inboxPrompt(meta.title, line);
				let typed: string | undefined;
				if (meta.kind === "graph" && line.type === "chat") {
					try {
						prompt = boardMessage(meta.title, line.text, parseGraph(store.readFile(meta.id, undefined, "content.json")));
						typed = line.text.trim();
					} catch {
						// A board that cannot be read speaks as any page does.
					}
				}
				// Two artifacts of one title: the id says which page spoke.
				if (mine.some((other) => other.id !== meta.id && other.title === meta.title)) prompt += `\nArtifact ID: ${meta.id}`;
				pending.push({ id: meta.id, prompt: prompt.trim() });
				const details: MessageDetails = { id: meta.id, title: meta.title, type: line.type, ...(typed === undefined ? {} : { typed }) };
				pi.sendMessage({ customType: MESSAGE, content: prompt, display: true, details }, { deliverAs: "followUp", triggerTurn: true });
			}
		}
	};

	// The pages take pi's colours: the theme in use is saved for the server, again whenever it changes.
	const shareTheme = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui") return;
		try {
			savePalette(getAgentDir(), palette(ctx.ui.theme));
		} catch {
			// The pages keep the colours they had.
		}
	};
	pi.on("turn_start", (_event, ctx) => shareTheme(ctx));
	pi.on("session_start", (_event, ctx) => {
		shareTheme(ctx);
		session = ctx.sessionManager.getSessionId();
		sizes.clear();
		pending = [];
		owned = -1;
		finish();
		clearInterval(timer);
		// Without a person there is nobody whose page actions could arrive, and print mode ends on its own.
		if (child || !ctx.hasUI) return;
		timer = setInterval(() => {
			try {
				poll(ctx);
			} catch {
				// The session this context belonged to was replaced, or the store cannot be read just now.
			}
		}, 1000);
		timer.unref();
	});
	pi.on("session_shutdown", () => clearInterval(timer));

	// A page message in the transcript: whose page and what, then the first lines; ctrl+o shows it all.
	pi.registerMessageRenderer<MessageDetails>(MESSAGE, (message, { expanded }, theme: Theme) => {
		const details = message.details;
		if (details?.typed !== undefined && !expanded) {
			// From a graph board: what I typed there, in one or two lines. The drawing it carries is for the agent.
			const check = details.typed.toLowerCase() === "check";
			const head = `${theme.fg("accent", "◈")} ${theme.bold(`${check ? "check of" : "from"} ${details.title}`)}`;
			return new Text(check ? head : `${head}\n${details.typed}`, 1, 0);
		}
		const body = (typeof message.content === "string" ? message.content : "").split("\n").slice(1);
		const what = { message: "message from", comment: "comment on", action: "action in", chat: "chat from", edit: "edit of" }[details?.type ?? ""] ?? "from";
		const head = `${theme.fg("accent", "◈")} ${theme.bold(`${what} artifact ${details?.title ?? ""}`)}`;
		const shown = expanded || body.length <= 5 ? body : [...body.slice(0, 4), theme.fg("muted", `… ${body.length - 4} more lines`)];
		return new Text([head, ...shown].join("\n"), 1, 0);
	});

	// ── the tool ────────────────────────────────────────────────────────────

	const stale = (meta: Meta, previous: number | undefined): never => {
		const edit = userEdit(store, meta.id, meta.current);
		return refuse(`${edit ? `${editNotice(edit, meta.current, previous)} ` : ""}Read the current version of this artifact before publishing an update.`);
	};

	async function publish(params: Params, ctx: ExtensionContext): Promise<Result> {
		const id = params.url === undefined ? undefined : idFromUrl(params.url);
		const prev = id === undefined ? undefined : store.readMeta(id);
		const previous = prev ? seen.get(seenKey(prev.id)) : undefined;
		if (prev && previous !== prev.current) stale(prev, previous);
		const kind: Kind = params.kind ?? prev?.kind ?? "html";
		if (!KINDS.includes(kind)) refuse("Unknown artifact kind; use quickstart for the available kinds.");
		if (findKind(kind)?.own) refuse("A graph board is the user's drawing: read and change it with the graph tool.");
		if (prev && prev.kind !== kind) refuse("An existing artifact cannot change kind; publish a new artifact instead.");
		const title = params.title ?? prev?.title ?? refuse("A new artifact needs a title.");
		if (title.trim().length === 0 || /[\r\n]/.test(title)) refuse("Use a non-empty, single-line title.");
		const path = params.file_path ?? refuse("publish needs file_path, not inline content.");
		if (kind === "html" && extname(path).toLowerCase() !== ".html") refuse("An html artifact needs an .html file_path.");
		const source = openSource(ctx.cwd, store.agentDir, params.root);
		const bytes = source.read(path);
		const problem = validateContent(kind, bytes);
		if (problem) refuse(problem);

		const entry = findKind(kind)?.contentFile ?? "index.html";
		const files: VersionFile[] = [{ path: entry, bytes }];
		const mapping = params.files ?? {};
		for (const [served, from] of Object.entries(mapping)) {
			validatePath(served);
			if (from === null) continue;
			const first = served.split("/")[0];
			if (first[0] === "_" || first === "v" || ["version.json", "index.html", entry].includes(first.toLowerCase())) refuse(`Reserved served path: ${served}`);
			if (typeof from !== "string") return refuse("files must map served paths to source paths or null.");
			files.push({ path: served, bytes: source.read(from) });
		}
		// A built-in kind keeps the files of its last version that this call does not mention.
		if (prev && kind !== "html") {
			for (const file of store.versionFiles(prev.id, prev.current)) {
				if (file === entry || Object.hasOwn(mapping, file)) continue;
				files.push({ path: file, bytes: store.readFile(prev.id, prev.current, file) });
			}
		}
		if (kind === "canvas") checkCanvasFiles(bytes, files);
		if (kind === "document") checkDocumentFiles(files);

		const caps = parseCapabilities(params);
		const asked = capabilityLines(store, params, caps, prev);
		if (asked.length > 0) {
			if (asked.some(isSecret)) refuse("Blocked: an artifact live source touches secrets.");
			if (!ctx.hasUI) refuse("Artifact network or live sources need the user's approval, and there is no user interface to ask.");
			if (!(await ctx.ui.confirm("Allow these capabilities for the published artifact?", asked.join("\n")))) refuse("The user denied this.");
		}
		const live = caps.live?.map((entry): LiveSource => ("file" in entry.source ? { name: entry.name, source: { file: source.resolve(entry.source.file) } } : entry));

		const server = await store.ensureServer();
		const target = id ?? store.create({ title, kind, cwd: ctx.cwd });
		const expected = prev?.current ?? 0;
		if (active.length) {
			lastStatus = "";
			say("status", `Publishing version ${expected + 1}…`);
		}
		let version: number;
		try {
			version = store.addVersion(target, files, {
				session,
				sessionFile: ctx.sessionManager.getSessionFile() ?? null,
				label: params.label,
				expectedCurrent: expected,
				title,
				description: params.description,
				icon: params.icon,
				pinned: params.pin,
				network: caps.network,
				live,
			});
		} catch (error) {
			if (id === undefined) store.delete(target);
			// Someone published or edited between the check above and the lock.
			if (id !== undefined && errorName(error) === "StaleVersion") stale(store.readMeta(target), previous);
			throw error;
		}
		seen.set(seenKey(target), version);
		return singleResult("publish", store.readMeta(target), serverUrl(server, target));
	}

	function read(params: Params, meta: Meta): Result {
		const version = params.version ?? meta.current;
		if (!Number.isInteger(version) || version < 1 || version > 0xffffffff) refuse("version must be a positive integer.");
		const builtin = findKind(meta.kind);
		const fallback = builtin?.contentFile ?? "index.html";
		const path = params.path ?? fallback;
		let bytes: Buffer;
		if (path === "index.html" && builtin) {
			// The page of a built-in kind is pi's own; still, the version asked for must exist.
			store.readFile(meta.id, version, fallback);
			bytes = kindFiles(builtin.name)![0].bytes;
		} else {
			bytes = store.readFile(meta.id, version, path);
		}
		const previous = seen.get(seenKey(meta.id));
		const head = truncateHead(bytes.toString("utf8"));
		let text = head.truncated ? `${head.content}\n[Artifact file truncated]` : head.content;
		const details: Details = { ...item(meta), action: "read", path, version };
		if (params.path === undefined) {
			const files = store.versionFiles(meta.id, version);
			details.files = files;
			if (meta.kind === "document" && files.includes("content.json")) text = `This document has tabs. Read content.json and the relevant .md files before updating it.\n\n${text}`;
		}
		const edit = userEdit(store, meta.id, meta.current);
		if (edit) {
			details.currentAuthor = "user";
			details.currentVersion = meta.current;
			if (edit.path) details.editedPath = edit.path;
			text = `${editNotice(edit, meta.current, previous)}\n\n${text}`;
		}
		if (version === meta.current) seen.set(seenKey(meta.id), version);
		return { text, details };
	}

	async function list(params: Params, ctx: ExtensionContext): Promise<Result> {
		const scope = params.scope ?? "project";
		if (scope !== "project" && scope !== "all") refuse("scope must be project or all.");
		const metas = store.list().filter((meta) => scope === "all" || meta.cwd === ctx.cwd);
		// Listing nothing starts no server.
		const server = metas.length ? await store.ensureServer() : undefined;
		const artifacts: Details[] = [];
		let table = "";
		for (const meta of metas) {
			const url = serverUrl(server!, meta.id);
			artifacts.push(item(meta, url));
			table += `${meta.pinned ? "[pinned] " : ""}${meta.title} · ${meta.kind} · v${meta.current} · updated ${meta.updatedAt} · ${url}\n`;
		}
		return { text: table || "No artifacts in this scope.", details: { action: "list", scope, artifacts } };
	}

	async function execute(params: Params, ctx: ExtensionContext): Promise<Result> {
		const action = params.action;
		if (!ACTIONS.includes(action)) refuse("Unknown artifact action; start with quickstart.");
		if (action === "quickstart") return quickstart(params);
		if (action === "publish") return publish(params, ctx);
		if (action === "list") return list(params, ctx);
		const id = idFromUrl(params.url ?? refuse("This artifact action needs url."));
		const meta = store.readMeta(id);
		switch (action) {
			case "read":
				return read(params, meta);
			case "open": {
				const url = serverUrl(await store.ensureServer(), id);
				await openBrowser(url);
				return singleResult(action, meta, url);
			}
			case "delete": {
				if (!ctx.hasUI) refuse("Cannot delete an artifact without a user interface for confirmation.");
				const answer = await ctx.ui.select(`Delete artifact "${meta.title}" and all of its versions?`, ["Delete", "Cancel"]);
				if (answer !== "Delete") refuse("Artifact deletion was not confirmed.");
				store.delete(id);
				seen.delete(seenKey(id));
				return singleResult(action, meta);
			}
			case "pin":
			case "unpin":
				store.setPinned(id, action === "pin");
				return singleResult(action, { ...meta, pinned: action === "pin" });
			case "comments": {
				const { comments } = store.readComments(id);
				return { text: comments.length === 0 ? "No artifact comments." : JSON.stringify(comments), details: { ...item(meta), action, comments } };
			}
			case "reply_comment":
			case "resolve_comment": {
				const cid = params.id ?? refuse("This artifact action needs a comment id.");
				if (action === "reply_comment") {
					const text = params.text ?? refuse("reply_comment needs text.");
					if (text.trim().length === 0) refuse("reply_comment needs non-empty text.");
					store.changeComment(id, cid, { reply: { author: "agent", text } });
				} else {
					store.changeComment(id, cid, { resolved: true });
				}
				return { text: action === "reply_comment" ? "Reply added." : "Comment resolved.", details: { ...item(meta), action, commentId: cid } };
			}
		}
	}

	/** What went wrong, as the model should read it. */
	const explain = (error: unknown): string => {
		if (error instanceof Refusal) return error.message;
		const name = errorName(error);
		if (name === "CommentNotFound") return "No comment with that ID. List comments for the current IDs.";
		if (name === "SourceOutsideWorkingOrTempDirectory") return "Artifact files must be inside the working directory or system temp directory.";
		if (name === "ProtectedSourcePath") return "Cannot publish a protected file or agent state.";
		if (name === "InvalidId" || name === "InvalidArtifactUrl") return "Use the local artifact URL returned by publish or list.";
		return `Artifact operation failed: ${name}.`;
	};

	pi.registerTool({
		name: "artifact",
		label: "Artifact",
		description: DESCRIPTION,
		promptSnippet: "Publish a local web page (document, slides, dashboard, diagram, canvas, whiteboard or free HTML) for the user to look at, edit and comment on",
		promptGuidelines: [
			'A message that starts with [artifact "title" ...] comes from the user through that artifact\'s page: a message, a comment, an action, or an edit they made there. Your answer is shown in the page.',
		],
		// One call at a time: publish checks the version it read, then writes the next.
		executionMode: "sequential",
		parameters: PARAMETERS,
		async execute(_id, params, _signal, _onUpdate, ctx) {
			session = ctx.sessionManager.getSessionId();
			let result: Result;
			try {
				result = await execute(params, ctx);
			} catch (error) {
				throw new Error(explain(error));
			}
			return { content: [{ type: "text", text: result.text }], details: result.details };
		},
		renderCall(args, theme) {
			return new Text(theme.fg("toolTitle", theme.bold("artifact ")) + theme.fg("muted", label(args)), 0, 0);
		},
	});

	// ── /artifacts ──────────────────────────────────────────────────────────

	// One key for the page I most likely want: this project's most recently changed artifact.
	const latestKey = shortcut("artifact", "alt+o");
	if (latestKey) {
		pi.registerShortcut(latestKey, {
			description: "Open this project's latest artifact in the browser",
			handler: async (ctx) => {
				const latest = store.list().filter((meta) => meta.cwd === ctx.cwd).sort((a, b) => b.updatedAt - a.updatedAt)[0];
				if (!latest) return ctx.ui.notify("This project has no artifacts.", "info");
				try {
					const url = serverUrl(await store.ensureServer(), latest.id);
					await openBrowser(url);
					ctx.ui.notify(`Opened ${latest.title} · ${url}`, "info");
				} catch (error) {
					ctx.ui.notify(`Could not open ${latest.title}: ${errorName(error)}`, "error");
				}
			},
		});
	}

	pi.registerCommand("artifacts", {
		description: "The artifacts, pinned first: open one in the browser, pin or unpin it, delete it. /artifacts gallery opens them all; /artifacts stop ends the server",
		handler: async (args, ctx) => {
			if (args.trim() === "stop") {
				await store.stopServer();
				return ctx.ui.notify("The artifact server is stopped; it starts again when an artifact is opened or published.", "info");
			}
			if (args.trim() === "gallery") {
				const url = serverUrl(await store.ensureServer());
				await openBrowser(url).catch(() => undefined);
				return ctx.ui.notify(`Artifact gallery · ${url}`, "info");
			}
			let everywhere = false;
			for (;;) {
				const all = store.list();
				if (!all.length) return ctx.ui.notify("No artifacts.", "info");
				const shown = all.filter((meta) => everywhere || meta.cwd === ctx.cwd);
				// The id tells apart two rows that would read the same.
				const plain = (meta: Meta) => `${meta.pinned ? "* " : ""}${meta.title} · ${meta.kind} · v${meta.current}${everywhere ? ` · ${meta.cwd}` : ""}`;
				const rows = shown.map((meta) => (shown.filter((other) => plain(other) === plain(meta)).length > 1 ? `${plain(meta)} · ${meta.id.slice(0, 6)}` : plain(meta)));
				const scope = everywhere ? "Show this project only" : "Show all projects";
				const row = await ctx.ui.select(`Artifacts · ${everywhere ? "all projects" : "this project"}`, [...rows, scope]);
				if (row === undefined) return;
				const meta = shown[rows.indexOf(row)];
				if (!meta) {
					everywhere = !everywhere;
					continue;
				}
				const action = await ctx.ui.select(`${meta.title} · ${meta.kind} · v${meta.current}`, ["Open in the browser", meta.pinned ? "Unpin" : "Pin", "Delete", "Back"]);
				try {
					if (action === "Open in the browser") {
						const url = serverUrl(await store.ensureServer(), meta.id);
						await openBrowser(url);
						return ctx.ui.notify(`Opened ${meta.title} · ${url}`, "info");
					}
					if (action === "Pin" || action === "Unpin") store.setPinned(meta.id, action === "Pin");
					if (action === "Delete" && (await ctx.ui.confirm("Delete artifact?", `"${meta.title}" and all of its versions`))) store.delete(meta.id);
				} catch (error) {
					ctx.ui.notify(explain(error), "error");
				}
				if (action === undefined) return;
			}
		},
	});
}
