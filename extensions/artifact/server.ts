/**
 * The artifact server: one process on this machine that shows every artifact
 * to the browser, for all pi sessions.
 *
 *   node server.ts <agent dir>
 *
 * It listens on a free port of 127.0.0.1 and writes the port, a random token and
 * its pid to <agent dir>/artifacts/server.json; store.ts starts it when a session
 * first needs it. It keeps nothing in memory: each request reads the store, and a
 * session changes the store directly. It ends on a signal, after twelve hours
 * without a request, or when server.json no longer names it.
 *
 * Who may ask: a request must come to 127.0.0.1:<port> by that name, from this
 * origin, and carry the token, in the address (?t=) or in the cookie the first
 * such address sets. A page from elsewhere can neither read nor change anything.
 *
 * What a page may do is set by its Content-Security-Policy: no requests to other
 * hosts unless the artifact was published with the network capability, and a
 * canvas board runs in a sandbox of its own.
 *
 * The browser side (assets/) is pi's, unchanged, so the routes, headers and
 * events here are pi's too: the cookie is pi_artifact, the version header
 * X-Pi-Version, the ping answer starts with "pi-artifacts".
 */

import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse, STATUS_CODES } from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { asset, BUILTIN, type KindFile, kindFiles } from "./kinds.ts";
import { type Anchor, errorName, type Meta, readRegularAbsolute, Store, StoreError, validateId, validatePath, type VersionFile } from "./store.ts";
import { themeCss } from "./theme.ts";
import { editedFile } from "./validate.ts";

const BODY_LIMIT = 1024 * 1024;
const ASSET_BODY_LIMIT = 12 * 1024 * 1024;
const IDLE_MS = 12 * 60 * 60 * 1000;
const LIVE_TIMEOUT_MS = 20_000;
const COOKIE = "pi_artifact";

const LOCKED_CSP =
	"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";
const FRAME_CSP =
	"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";
const NETWORK_CSP = "object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const NETWORK_FRAME_CSP = "object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'self'";
const BOARD_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-same-origin";

// The mark ◓, the same as the SVG in the gallery and the workspace.
const FAVICON =
	'<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22currentColor%22%3E%3Cstyle%3Esvg%7Bcolor%3A%23141413%7D%40media%28prefers-color-scheme%3Adark%29%7Bsvg%7Bcolor%3A%23F2EFE8%7D%7D%3C%2Fstyle%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%229%22%20fill%3D%22none%22%20stroke%3D%22currentColor%22%20stroke-width%3D%222%22%2F%3E%3Cpath%20d%3D%22M3%2012a9%209%200%200%201%2018%200Z%22%2F%3E%3C%2Fsvg%3E">';

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".pdf": "application/pdf",
	".csv": "text/csv; charset=utf-8",
};
const mime = (path: string) => MIME[extname(path).toLowerCase()] ?? "application/octet-stream";

const ASSET_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };

const TEXT = "text/plain; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";
const EVENTS = "text/event-stream; charset=utf-8";

const fail = (code: string): never => {
	throw new StoreError(code);
};

/** The status a failed request gets; anything unforeseen is a 500. */
function statusOf(error: unknown): number {
	switch (errorName(error)) {
		case "FileNotFound":
		case "NotDir":
		case "IsDir":
		case "SymLinkLoop":
		case "CommentNotFound":
			return 404;
		case "InvalidId":
		case "InvalidPath":
		case "InvalidName":
		case "BadRequest":
			return 400;
		case "MethodNotAllowed":
			return 405;
		case "BodyTooLarge":
			return 413;
		case "ReadOnly":
			return 403;
		case "StaleVersion":
			return 409;
		default:
			return 500;
	}
}

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** The value of a one-letter field of the query, as it was written. */
function parameter(query: string, name: string): string | undefined {
	for (const field of query.split("&")) if (field.startsWith(`${name}=`)) return field.slice(2);
	return undefined;
}

/** Undo %XX. The result is checked as a path or a name by whoever uses it. */
function decode(path: string): string {
	if (!path.includes("%")) return path;
	const bytes: number[] = [];
	const raw = Buffer.from(path, "utf8");
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] !== 0x25) {
			bytes.push(raw[i]);
			continue;
		}
		const hex = raw.subarray(i + 1, i + 3).toString("latin1");
		if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("BadRequest");
		bytes.push(Number.parseInt(hex, 16));
		i += 2;
	}
	return Buffer.from(bytes).toString("utf8");
}

/** A version number in a header or an address: digits only, no more than 32 bits. */
function unsigned(text: string): number | undefined {
	if (!/^\d{1,10}$/.test(text)) return undefined;
	const n = Number(text);
	return n <= 0xffffffff ? n : undefined;
}

/** Where the runtime goes in a page: inside an explicit head, else after the doctype, else first. */
function runtimePosition(html: Buffer): number {
	const text = html.toString("latin1");
	const lower = text.toLowerCase();
	const head = lower.indexOf("<head");
	if (head !== -1 && head + 5 < text.length && /[>\s]/.test(text[head + 5])) {
		const end = text.indexOf(">", head + 5);
		if (end !== -1) return end + 1;
	}
	const doctype = lower.indexOf("<!doctype");
	if (doctype !== -1) {
		const end = text.indexOf(">", doctype);
		if (end !== -1) return end + 1;
	}
	return 0;
}

/** What the runtime script reads about the page it runs in. */
function pageRuntime(meta: Meta, n: number, historical: boolean, path: string, mode: string): string {
	return `<meta name="pi-artifact" data-id="${meta.id}" data-kind="${meta.kind}" data-version="${n}" data-historical="${historical}" data-mode="${mode}" data-path="${escape(path)}" data-title="${escape(meta.title)}"><script src="/_runtime.js"></script>`;
}

function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
	return new Promise((done, refuse) => {
		if (Number(request.headers["content-length"] ?? 0) > limit) return refuse(new StoreError("BodyTooLarge"));
		const chunks: Buffer[] = [];
		let size = 0;
		request.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) {
				request.removeAllListeners("data");
				request.resume();
				return refuse(new StoreError("BodyTooLarge"));
			}
			chunks.push(chunk);
		});
		request.on("end", () => done(Buffer.concat(chunks)));
		request.on("error", () => refuse(new StoreError("BadRequest")));
	});
}

async function readJson(request: IncomingMessage): Promise<unknown> {
	const bytes = await readBody(request, BODY_LIMIT);
	if (!isUtf8(bytes)) fail("BadRequest");
	try {
		return JSON.parse(bytes.toString("utf8"));
	} catch {
		return fail("BadRequest");
	}
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A field of a JSON body that must be text with something in it. */
function bodyText(body: unknown, name: string): string {
	if (!isObject(body)) return fail("BadRequest");
	const value = body[name];
	if (typeof value !== "string" || value.trim().length === 0) return fail("BadRequest");
	return value;
}

/** Where a comment points: only these fields, each of its own type. */
function parseAnchor(value: unknown): Anchor {
	if (!isObject(value)) return fail("BadRequest");
	const anchor: Anchor = { board: null, selector: null, quote: null, x: null, y: null };
	for (const [name, part] of Object.entries(value)) {
		if (part === null) continue;
		if ((name === "board" || name === "selector" || name === "quote") && typeof part === "string") anchor[name] = part;
		else if ((name === "x" || name === "y") && typeof part === "number" && Number.isFinite(part)) anchor[name] = part;
		else fail("BadRequest");
	}
	if (anchor.board !== null) validatePath(anchor.board);
	return anchor;
}

interface LiveResult {
	ok: boolean;
	text: string;
}

async function main(): Promise<void> {
	const home = process.env.HOME ?? homedir();
	const configured = process.argv[2] || process.env.PI_CODING_AGENT_DIR;
	const agentDir = !configured ? join(home, ".pi", "agent") : configured === "~" ? home : configured.startsWith("~/") ? join(home, configured.slice(2)) : configured;
	const store = new Store(agentDir);
	store.root(true);
	// One server per store: if one answers already, this one is not needed.
	if (await store.findServer()) return;

	// Everything the pages are made of is read now: the server goes on serving
	// the same files whatever happens to the folder it was started from.
	const runtime = asset("runtime.js");
	const pageErrors = asset("page-errors.js");
	const baseCss = asset("base.css");
	const shell = Buffer.from(["html-source.js", "history.js", "toolbar.js", "properties.js", "editor.js", "shell.js"].map((name) => asset("kinds", "shared", name).toString("utf8")).join("\n"));
	const shellCss = Buffer.from(["shell.css", "editor.css"].map((name) => asset("kinds", "shared", name).toString("utf8")).join("\n"));
	const gallery = asset("gallery.html").toString("utf8");
	const kinds = new Map<string, KindFile[]>(BUILTIN.map((kind) => [kind.name, kindFiles(kind.name) as KindFile[]]));
	const kindFile = (kind: string, path: string) => kinds.get(kind)?.find((file) => file.path === path);

	const token = randomBytes(16).toString("hex");
	const tokenBytes = Buffer.from(token);
	const tokenMatches = (text: string) => {
		const given = Buffer.from(text);
		return given.length === tokenBytes.length && timingSafeEqual(given, tokenBytes);
	};
	const cookieMatches = (text: string) =>
		text.split(";").some((raw) => {
			const cookie = raw.replace(/^[ \t]+|[ \t]+$/g, "");
			return cookie.startsWith(`${COOKIE}=`) && tokenMatches(cookie.slice(COOKIE.length + 1));
		});

	// The session that started the server may hold provider keys; a page's commands get none of them.
	const liveEnv: Record<string, string> = {};
	for (const name of ["HOME", "PATH", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME", "TZ"]) {
		const value = process.env[name];
		if (value !== undefined) liveEnv[name] = value;
	}
	const commands = new Set<number>();

	let host = "";
	let lastRequest = Date.now();

	/** One request and its answer. */
	async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const method = request.method ?? "";
		const target = request.url ?? "";
		const mark = target.indexOf("?");
		const rawPath = mark === -1 ? target : target.slice(0, mark);
		const query = mark === -1 ? "" : target.slice(mark + 1);
		const tokenText = parameter(query, "t");
		const validToken = tokenText !== undefined && tokenMatches(tokenText);

		let csp = LOCKED_CSP;
		let setCookie = false;
		const headers = (contentType: string): Record<string, string> => ({
			"content-type": contentType,
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
			"cross-origin-resource-policy": "same-origin",
			"content-security-policy": csp,
			connection: "close",
			...(setCookie ? { "set-cookie": `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict` } : {}),
		});
		const respond = (status: number, contentType: string, body: string | Buffer) => {
			response.writeHead(status, headers(contentType));
			response.end(body);
		};
		// pi's own stylesheets (the workspace, the kinds) end with pi's colours, so the pages follow its theme.
		// A published artifact's own files are sent as they are.
		const themed = (css: string | Buffer) => Buffer.concat([Buffer.from(css), Buffer.from(themeCss(agentDir))]);
		const sendJson = (data: unknown) => respond(200, JSON_TYPE, JSON.stringify(data));
		const noContent = () => respond(204, "application/json", "");
		const only = (...methods: string[]) => {
			if (!methods.includes(method)) fail("MethodNotAllowed");
		};

		let hasCookie = false;
		let allowed = true;
		let hasHost = false;
		let versionHeader: string | undefined;
		let contentType: string | undefined;
		let lastEvent = 0;
		let frame = false;
		let navigation = false;
		for (let i = 0; i < request.rawHeaders.length; i += 2) {
			const name = request.rawHeaders[i].toLowerCase();
			const value = request.rawHeaders[i + 1];
			if (name === "host") {
				// A page on another site reaches this port under another name (DNS rebinding): refused.
				if (hasHost || value !== host) allowed = false;
				hasHost = true;
			} else if (name === "cookie") {
				hasCookie = hasCookie || cookieMatches(value);
			} else if (name === "origin") {
				if (value !== `http://${host}`) allowed = false;
			} else if (name === "sec-fetch-site") {
				// A link on another site may open an address that carries the token.
				// The cookie alone never lets another site's request through.
				if (!validToken && value !== "same-origin" && value !== "none") allowed = false;
			} else if (name === "x-pi-version") {
				versionHeader = value;
			} else if (name === "content-type") {
				contentType = value.split(";")[0];
			} else if (name === "last-event-id") {
				lastEvent = unsigned(value) ?? 0;
			} else if (name === "sec-fetch-dest") {
				frame = value === "iframe";
				navigation = navigation || value === "document";
			} else if (name === "accept") {
				navigation = navigation || value.includes("text/html");
			}
		}
		if (!allowed || !hasHost || (!validToken && !hasCookie)) return respond(403, TEXT, "Forbidden");
		setCookie = validToken && !hasCookie;

		/** The version the page says it shows, when it says so. */
		const expectedVersion = (): number | undefined => {
			if (versionHeader === undefined) return undefined;
			return unsigned(versionHeader) ?? fail("BadRequest");
		};

		if (!rawPath.startsWith("/")) fail("BadRequest");
		if (rawPath === "/_ping") {
			only("GET");
			return respond(200, TEXT, "pi-artifacts pi");
		}
		if (rawPath === "/_runtime.js") {
			only("GET");
			return respond(200, "text/javascript; charset=utf-8", runtime);
		}
		if (rawPath === "/_errors.js") {
			only("GET");
			return respond(200, "text/javascript; charset=utf-8", pageErrors);
		}
		// The stylesheet a free-form page may link, so it has pi's colours as the kinds do.
		if (rawPath === "/_base.css") {
			only("GET");
			return respond(200, "text/css; charset=utf-8", themed(baseCss));
		}
		if (rawPath === "/_shell.js" || rawPath === "/_shell.css") {
			only("GET");
			return rawPath === "/_shell.js" ? respond(200, "text/javascript; charset=utf-8", shell) : respond(200, "text/css; charset=utf-8", themed(shellCss));
		}
		if (rawPath === "/") {
			only("GET");
			return respond(200, "text/html; charset=utf-8", galleryPage());
		}
		if (rawPath.startsWith("/_kinds/")) {
			only("GET");
			const path = decode(rawPath.slice(8));
			validatePath(path);
			const slash = path.indexOf("/");
			if (slash === -1) fail("FileNotFound");
			const file = kindFile(path.slice(0, slash), path.slice(slash + 1)) ?? fail("FileNotFound");
			return respond(200, file.contentType, file.contentType.startsWith("text/css") ? themed(file.bytes) : file.bytes);
		}
		if (!rawPath.startsWith("/a/")) fail("FileNotFound");
		const rest = rawPath.slice(3);
		const idEnd = rest.indexOf("/");
		const id = idEnd === -1 ? rest : rest.slice(0, idEnd);
		validateId(id);
		if (idEnd === -1) fail("FileNotFound");
		const meta = store.readMeta(id);
		if (meta.current === 0) fail("FileNotFound");
		let path = rest.slice(idEnd + 1);
		let historical = false;
		let n = meta.current;
		if (path.startsWith("v/")) {
			// An old version: /a/<id>/v/<n>/..., to look at and never to change.
			const end = path.indexOf("/", 2);
			const version = end === -1 ? undefined : path.slice(2, end);
			if (version === undefined || !/^[1-9]\d*$/.test(version)) return fail("FileNotFound");
			n = unsigned(version) ?? fail("FileNotFound");
			if (n > meta.current) fail("FileNotFound");
			historical = true;
			path = path.slice(end + 1);
		}
		if (historical && method !== "GET") fail("ReadOnly");

		if (path === "_rename" || path === "_pin" || path === "_delete" || path === "_duplicate") {
			only("POST");
			if (path === "_duplicate") return sendJson({ id: store.duplicate(id) });
			if (path === "_rename") {
				store.renameArtifact(id, bodyText(await readJson(request), "title"));
			} else if (path === "_pin") {
				const body = await readJson(request);
				if (!isObject(body) || typeof body.pinned !== "boolean") return fail("BadRequest");
				store.setPinned(id, body.pinned);
			} else {
				store.delete(id);
			}
			return noContent();
		}
		if (path === "_asset") {
			only("POST");
			const extension = parameter(query, "e") ?? ASSET_TYPES[(contentType ?? "").toLowerCase()] ?? fail("BadRequest");
			const expected = expectedVersion();
			return sendJson({ url: store.uploadAsset(id, expected, extension, await readBody(request, ASSET_BODY_LIMIT)) });
		}
		if (path === "_files") {
			only("PUT");
			const expected = expectedVersion();
			const body = await readJson(request);
			if (!isObject(body) || Object.keys(body).length > 32) return fail("BadRequest");
			const files: VersionFile[] = Object.entries(body).map(([name, value]) => {
				if (name === "" || name[0] === "_" || name.split("/")[0] === "v" || typeof value !== "string") return fail("InvalidPath");
				const bytes = Buffer.from(value);
				if (editedFile(meta.kind, name, bytes) !== undefined) fail("BadRequest");
				return { path: name, bytes };
			});
			return sendJson({ version: store.editFiles(id, expected, files) });
		}
		if (path === "_events") {
			if (historical) fail("ReadOnly");
			only("GET");
			const seen = parameter(query, "v");
			return serveEvents(id, n, (seen === undefined ? undefined : unsigned(seen)) ?? n);
		}
		if (path === "_data" || path.startsWith("_data/")) {
			if (path === "_data") {
				only("GET");
				return sendJson(store.dataAll(id));
			}
			const key = decode(path.slice(6));
			if (method === "GET") {
				const value = store.dataGet(id, key);
				return value === undefined ? fail("FileNotFound") : sendJson(value);
			}
			if (method === "PUT") store.dataSet(id, key, await readJson(request));
			else if (method === "DELETE") store.dataRemove(id, key);
			else fail("MethodNotAllowed");
			return noContent();
		}
		// The conversation and the comments belong to the artifact, not to one of its versions.
		if ((path === "_chat" || path === "_comments" || path.startsWith("_comments/")) && historical) fail("ReadOnly");
		if (path === "_chat") {
			if (method === "GET") return serveChat(id);
			only("POST");
			return sendJson(store.appendChat(id, "user", bodyText(await readJson(request), "text"), n));
		}
		if (path === "_comments") {
			if (method === "GET") return sendJson(store.readComments(id));
			only("POST");
			const body = await readJson(request);
			const text = bodyText(body, "text");
			const anchor = (body as Record<string, unknown>).anchor;
			if (anchor === undefined) fail("BadRequest");
			return sendJson(store.addComment(id, text, parseAnchor(anchor)));
		}
		if (path.startsWith("_comments/")) {
			only("POST");
			const cid = path.slice(10);
			if (cid === "" || cid.includes("/")) fail("FileNotFound");
			const body = await readJson(request);
			if (!isObject(body) || Object.keys(body).length !== 1) return fail("BadRequest");
			if (body.resolved !== undefined) {
				if (typeof body.resolved !== "boolean") return fail("BadRequest");
				store.changeComment(id, cid, { resolved: body.resolved });
			} else {
				store.changeComment(id, cid, { reply: { author: "user", text: bodyText(body, "reply") } });
			}
			return noContent();
		}
		if (path === "_versions") {
			only("GET");
			return sendJson(store.listVersions(id));
		}
		if (path.startsWith("_file/")) {
			const filePath = decode(path.slice(6));
			if (method === "GET") return respond(200, TEXT, store.readFile(id, n, filePath));
			only("PUT");
			if (filePath === "" || filePath[0] === "_" || filePath.split("/")[0] === "v") fail("InvalidPath");
			const expected = expectedVersion();
			const bytes = await readBody(request, BODY_LIMIT);
			if (editedFile(meta.kind, filePath, bytes) !== undefined) fail("BadRequest");
			return sendJson({ version: store.editFile(id, expected, filePath, bytes) });
		}
		if (path.startsWith("_restore/")) {
			only("POST");
			return sendJson({ version: store.restoreVersion(id, unsigned(path.slice(9)) ?? fail("BadRequest")) });
		}
		if (path === "_focus") {
			only("POST");
			store.appendInbox(id, { type: "focus" });
			return noContent();
		}
		if (path === "_message" || path === "_comment" || path === "_action") {
			only("POST");
			const expected = expectedVersion();
			const body = await readJson(request);
			if (!isObject(body)) return fail("BadRequest");
			const text = body[path === "_action" ? "name" : "text"];
			if (typeof text !== "string") return fail("BadRequest");
			let line: { seq: number };
			if (path === "_comment") {
				const anchor = body.anchor ?? null;
				if (anchor !== null && typeof anchor !== "string") return fail("BadRequest");
				line = store.appendInbox(id, { type: "comment", text, anchor }, expected);
			} else {
				line = store.appendInbox(id, { type: path === "_message" ? "message" : "action", text, data: body.data ?? null }, expected);
			}
			return sendJson({ seq: line.seq });
		}
		if (path === "_error") {
			// What the page's own script reports (assets/page-errors.js): short lines of text, a few at a time.
			only("POST");
			const shown = expectedVersion() ?? fail("BadRequest");
			const body = await readJson(request);
			const errors = isObject(body) ? body.errors : undefined;
			if (!Array.isArray(errors) || errors.length === 0 || errors.length > 8) return fail("BadRequest");
			const lines = errors.map((error) => (typeof error === "string" && error.trim().length > 0 ? error.replace(/\s+/g, " ").trim().slice(0, 400) : fail("BadRequest")));
			store.reportErrors(id, shown, lines);
			return noContent();
		}
		if (path.startsWith("_live/")) {
			only("POST");
			const source = store.readLive(id, decode(path.slice(6))) ?? fail("FileNotFound");
			const result = "file" in source ? liveFile(meta.cwd, source.file) : await liveCommand(meta.cwd, source.command);
			return sendJson({ ok: result.ok, text: result.text, at: Date.now() });
		}
		only("GET");
		const board = parameter(query, "b") === "1";
		const inner = frame || parameter(query, "p") === "1";
		// A graph board is its own bare page: no workspace around it.
		return serveFile(path, { board, inner, workspace: navigation && !inner && !board && meta.kind !== "graph", navigation: navigation && !inner });

		/** A file of the artifact, or the page that shows it. */
		function serveFile(raw: string, as: { board: boolean; inner: boolean; workspace: boolean; navigation: boolean }): void {
			const filePath = raw === "" ? "index.html" : decode(raw);
			// A built-in kind has no index.html of its own: its page is pi's.
			const file = meta.kind !== "html" && filePath === "index.html" ? (kindFile(meta.kind, filePath) ?? fail("FileNotFound")) : { bytes: store.readFile(id, n, filePath), contentType: mime(filePath) };
			if (!file.contentType.startsWith("text/html")) return respond(200, file.contentType, file.bytes);
			const canvasBoard = meta.kind === "canvas" && filePath !== "index.html";
			if (as.board && !canvasBoard) fail("FileNotFound");
			if (as.workspace) {
				// Opened in a tab: the workspace, which frames the page itself and adds editing, comments and chat.
				return respond(
					200,
					file.contentType,
					`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(meta.title)} · Pi artifacts</title><link rel="stylesheet" href="/_shell.css">${FAVICON}${pageRuntime(meta, n, historical, filePath, "shell")}<script defer src="/_shell.js"></script></head><body><noscript>JavaScript is required for the artifact workspace.</noscript></body></html>`,
				);
			}
			const split = runtimePosition(file.bytes);
			const before = file.bytes.subarray(0, split);
			const after = file.bytes.subarray(split);
			if (as.board || canvasBoard) {
				// A canvas board is the agent's free HTML. It gets no runtime, and the sandbox in this
				// header holds even if a script changes the frame's own attributes.
				csp = BOARD_CSP;
				return respond(200, file.contentType, as.navigation ? Buffer.concat([before, Buffer.from(FAVICON), after]) : file.bytes);
			}
			csp = as.inner ? (meta.capabilities.network ? NETWORK_FRAME_CSP : FRAME_CSP) : meta.capabilities.network ? NETWORK_CSP : LOCKED_CSP;
			const note = !as.inner && historical ? `<template id="pi-read-only"><aside>Read-only version ${n}</aside></template>` : "";
			// The agent's own HTML tells its session what fails in it; a kind's page is pi's, and an old version is past mending.
			const errors = meta.kind === "html" && !historical ? '<script src="/_errors.js"></script>' : "";
			return respond(200, file.contentType, Buffer.concat([before, Buffer.from(note + FAVICON + pageRuntime(meta, n, historical, filePath, "page") + errors), after]));
		}

		function galleryPage(): string {
			const icon = gallery.indexOf("<!--favicon-->");
			const items = gallery.indexOf("<!--items-->");
			const cards = store
				.list()
				.map(
					(entry) =>
						`<li data-id="${entry.id}" data-pinned="${entry.pinned}"><a href="/a/${entry.id}/?t=${token}"><span class="kind">${entry.kind}</span><span class="title">${escape(entry.title)}</span><span class="meta">${entry.pinned ? '<span class="pin" aria-label="Pinned">Pinned · </span>' : ""}<time>${entry.updatedAt}</time></span></a><details><summary aria-label="Artifact actions" title="Artifact actions">⋯</summary><div class="menu"></div></details></li>`,
				)
				.join("");
			return (gallery.slice(0, icon) + FAVICON + gallery.slice(icon + "<!--favicon-->".length, items) + cards + gallery.slice(items + "<!--items-->".length)).replace("</style></head>", `${themeCss(agentDir)}</style></head>`);
		}

		/** Keep a stream of events open; `tick` runs four times a second until it throws or the page leaves. */
		function stream(tick: (write: (text: string) => void, ticks: number) => void): void {
			response.writeHead(200, headers(EVENTS));
			const write = (text: string) => void response.write(text);
			write(": connected\n\n");
			let ticks = 0;
			const step = () => {
				try {
					tick(write, ticks++);
				} catch {
					// The artifact is gone, or cannot be read: the stream ends, and the page asks again.
					clearInterval(timer);
					response.end();
				}
			};
			const timer = setInterval(step, 250);
			response.on("close", () => clearInterval(timer));
			step();
		}

		/** Tells the page of a new version, of data keys that changed, and of changed comments. */
		function serveEvents(artifact: string, initial: number, seen: number): void {
			let metaStamp = store.stamp(artifact, "meta.json");
			let dataStamp = store.stamp(artifact, "data.json");
			let commentsStamp = store.stamp(artifact, "comments.json");
			let data = store.dataAll(artifact);
			let version = Math.max(initial, store.readMeta(artifact).current);
			stream((write, ticks) => {
				if (ticks === 0) {
					if (seen !== version) write(`event: version\ndata: ${version}\n\n`);
					return;
				}
				const nextMeta = store.stamp(artifact, "meta.json");
				if (nextMeta !== metaStamp) {
					metaStamp = nextMeta;
					const current = store.readMeta(artifact).current;
					if (current !== version) {
						version = current;
						write(`event: version\ndata: ${version}\n\n`);
					}
				}
				const nextData = store.stamp(artifact, "data.json");
				if (nextData !== dataStamp) {
					dataStamp = nextData;
					const next = store.dataAll(artifact);
					for (const key of Object.keys(next)) {
						if (Object.hasOwn(data, key) && JSON.stringify(data[key]) === JSON.stringify(next[key])) continue;
						write(`event: data\ndata: ${JSON.stringify(key)}\n\n`);
					}
					for (const key of Object.keys(data)) if (!Object.hasOwn(next, key)) write(`event: data\ndata: ${JSON.stringify(key)}\n\n`);
					data = next;
				}
				const nextComments = store.stamp(artifact, "comments.json");
				if (nextComments !== commentsStamp) {
					commentsStamp = nextComments;
					write("event: comments\ndata: null\n\n");
				}
				if (ticks % 60 === 0) write(": keepalive\n\n");
			});
		}

		/** The conversation: every line the page has not seen, then each new one as it is written. */
		function serveChat(artifact: string): void {
			let seen = lastEvent;
			let stamp: string | undefined;
			stream((write, ticks) => {
				const next = store.stamp(artifact, "chat.jsonl");
				if (ticks === 0 || stamp !== next) {
					stamp = next;
					for (const line of store.readChat(artifact)) {
						if (line.seq <= seen) continue;
						write(`id: ${line.seq}\ndata: ${JSON.stringify(line)}\n\n`);
						seen = line.seq;
					}
				}
				if (ticks > 0 && ticks % 60 === 0) write(": keepalive\n\n");
			});
		}
	}

	function liveFile(cwd: string, path: string): LiveResult {
		try {
			return { ok: true, text: readRegularAbsolute(resolve(cwd, path), BODY_LIMIT).toString("utf8") };
		} catch {
			return { ok: false, text: "Could not read declared file (maximum 1 MB)" };
		}
	}

	/** Run a declared command in the artifact's project, for at most 20 seconds and 1 MB of output. */
	function liveCommand(cwd: string, command: string): Promise<LiveResult> {
		return new Promise((done) => {
			let child: ReturnType<typeof spawn>;
			try {
				// Its own process group, so that everything it started can be ended with it.
				child = spawn("/bin/bash", ["-c", command], { cwd, env: liveEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
			} catch {
				return done({ ok: false, text: "Could not run declared command" });
			}
			const pid = child.pid;
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			let size = 0;
			let settled = false;
			const settle = (result: LiveResult) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (pid !== undefined) {
					commands.delete(pid);
					try {
						process.kill(-pid, "SIGKILL");
					} catch {
						// It has ended already.
					}
				}
				done(result);
			};
			if (pid !== undefined) commands.add(pid);
			const timer = setTimeout(() => settle({ ok: false, text: "Live command timed out after 20 seconds" }), LIVE_TIMEOUT_MS);
			const collect = (into: Buffer[]) => (chunk: Buffer) => {
				into.push(chunk);
				size += chunk.length;
				if (size > BODY_LIMIT) settle({ ok: false, text: "Live command output exceeded 1 MB" });
			};
			child.stdout?.on("data", collect(out));
			child.stderr?.on("data", collect(err));
			child.on("error", () => settle({ ok: false, text: "Could not run declared command" }));
			child.on("close", (code) => {
				const ok = code === 0;
				const stdout = Buffer.concat(out).toString("utf8");
				const stderr = Buffer.concat(err).toString("utf8");
				settle({ ok, text: ok || stderr.length === 0 ? stdout : stderr });
			});
		});
	}

	const server = createServer((request, response) => {
		lastRequest = Date.now();
		handle(request, response).catch((error) => {
			if (response.headersSent) return response.destroy();
			const status = statusOf(error);
			if (status === 500) console.error(`${new Date().toISOString()} ${request.method} failed: ${errorName(error)}`);
			response.writeHead(status, {
				"content-type": TEXT,
				"cache-control": "no-store",
				"x-content-type-options": "nosniff",
				"referrer-policy": "no-referrer",
				"cross-origin-resource-policy": "same-origin",
				"content-security-policy": LOCKED_CSP,
				connection: "close",
			});
			response.end(STATUS_CODES[status] ?? "Error");
		});
	});
	await new Promise<void>((listening, refused) => {
		server.once("error", refused);
		server.listen(0, "127.0.0.1", listening);
	});
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("the server has no port");
	host = `127.0.0.1:${address.port}`;
	store.writeServerInfo({ port: address.port, token, pid: process.pid, startedAt: Date.now() });

	const mine = () => {
		try {
			return store.serverInfo()?.pid === process.pid;
		} catch {
			return false;
		}
	};
	const stop = () => {
		if (mine()) store.removeServerInfo();
		for (const pid of commands) {
			try {
				process.kill(-pid, "SIGKILL");
			} catch {
				// It has ended already.
			}
		}
		process.exit(0);
	};
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, stop);
	// Nobody has asked for twelve hours, or the store was removed or given to another server.
	setInterval(() => {
		if (Date.now() - lastRequest >= IDLE_MS || !mine()) stop();
	}, 2000);
}

main().catch((error) => {
	console.error(`${new Date().toISOString()} the artifact server could not start: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
