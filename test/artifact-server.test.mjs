// The artifact store and its server, without pi: a real server process is
// started on a temporary store and asked over HTTP, the way a browser would.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { Store, validateId } from "../extensions/artifact/store.ts";
import { palette, savePalette } from "../extensions/artifact/theme.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A store in a temporary folder; `done` removes it and stops its server. */
function fixture() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-artifact-test-")));
	const store = new Store(dir);
	return {
		dir,
		store,
		async done() {
			await store.stopServer();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

const page = (text) => Buffer.from(`<!doctype html><head><title>Example</title></head><body>${text}</body>`);
const publish = (store, id, text) =>
	store.addVersion(
		id,
		[
			{ path: "index.html", bytes: page(text) },
			{ path: "assets/style.css", bytes: Buffer.from("body { color: red; }") },
		],
		{ session: "session-A" },
	);

/** One request, with exactly the headers given. */
function client(port) {
	const state = { cookie: "", headers: {} };
	const send = (method, path, body = "") =>
		new Promise((resolve, reject) => {
			const req = request(
				{ host: "127.0.0.1", port, method, path, headers: { connection: "close", cookie: state.cookie, "content-type": "application/json", "content-length": Buffer.byteLength(body), ...state.headers } },
				(res) => {
					const chunks = [];
					res.on("data", (chunk) => chunks.push(chunk));
					res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks), text: Buffer.concat(chunks).toString("utf8") }));
				},
			);
			req.on("error", reject);
			req.end(body);
		});
	return {
		state,
		async ask(status, method, path, body) {
			const reply = await send(method, path, body);
			assert.equal(reply.status, status, `${method} ${path.split("?")[0]}`);
			return reply;
		},
		/** An event stream; `event(text)` waits until that text has arrived. */
		events(path) {
			let seen = "";
			let waiting = [];
			const req = request({ host: "127.0.0.1", port, path, headers: { cookie: state.cookie } }, (res) => {
				res.setEncoding("utf8").on("data", (chunk) => {
					seen += chunk;
					waiting = waiting.filter((check) => !check());
				});
			});
			req.end();
			return {
				close: () => req.destroy(),
				event: (text) =>
					new Promise((resolve, reject) => {
						const timer = setTimeout(() => reject(new Error(`no event ${JSON.stringify(text)}; got ${JSON.stringify(seen)}`)), 3000);
						const check = () => {
							const at = seen.indexOf(text);
							if (at === -1) return false;
							seen = seen.slice(at + text.length);
							clearTimeout(timer);
							resolve();
							return true;
						};
						if (!check()) waiting.push(check);
					}),
			};
		},
	};
}

test("artifact store: versions are numbered, never changed, and safe to read", async () => {
	const f = fixture();
	try {
		const s = f.store;
		const id = s.create({ title: "Sketch", cwd: f.dir, session: "a" });
		validateId(id);
		assert.equal(s.addVersion(id, [{ path: "index.html", bytes: Buffer.from("One") }], { label: "first", session: "a" }), 1);
		assert.throws(() => s.addVersion(id, [{ path: "index.html", bytes: Buffer.from("broken") }, { path: "index.html", bytes: Buffer.from("duplicate") }], { session: "a" }), /EEXIST/);
		assert.equal(s.readMeta(id).current, 1);
		assert.throws(() => s.readFile(id, 2, "index.html"), /FileNotFound/);
		assert.throws(() => s.addVersion(id, [], { expectedCurrent: 0 }), /StaleVersion/);
		assert.equal(s.addVersion(id, [{ path: "index.html", bytes: Buffer.from("Two") }, { path: "assets/name.txt", bytes: Buffer.from("Nested") }], { session: "b" }), 2);
		assert.equal(String(s.readFile(id, undefined, "index.html")), "Two");
		assert.equal(String(s.readFile(id, 1, "index.html")), "One");
		assert.equal(String(s.readFile(id, 2, "assets/name.txt")), "Nested");
		assert.deepEqual(JSON.parse(s.readFile(id, 1, "version.json")), { n: 1, label: "first", at: JSON.parse(s.readFile(id, 1, "version.json")).at, session: "a", author: "agent" });
		assert.equal(s.readMeta(id).session, "b");
		assert.deepEqual(readdirSync(join(f.dir, "artifacts", id, "versions")).sort(), ["1", "2"]);
		assert.equal(statSync(join(f.dir, "artifacts", id, "meta.json")).mode & 0o777, 0o600);
		// pi reads meta.json strictly: exactly these fields, in this order.
		assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(f.dir, "artifacts", id, "meta.json"), "utf8"))), ["id", "title", "description", "icon", "kind", "pinned", "createdAt", "updatedAt", "current", "cwd", "session", "sessionFile", "capabilities"]);

		assert.throws(() => s.readMeta("../not-an-id"), /InvalidId/);
		assert.throws(() => s.delete("/absolute"), /InvalidId/);
		assert.throws(() => s.readFile(id, undefined, "../meta.json"), /InvalidPath/);
		assert.throws(() => s.readFile(id, undefined, "/absolute"), /InvalidPath/);
		assert.throws(() => s.addVersion(id, [{ path: "assets/../../escape", bytes: Buffer.from("bad") }]), /InvalidPath/);
		assert.throws(() => s.addVersion(id, [{ path: "version.json", bytes: Buffer.from("{}") }]), /InvalidPath/);
		// A link inside a version is never followed, as a file or as a folder.
		writeFileSync(join(f.dir, "source.html"), "outside");
		symlinkSync(join(f.dir, "source.html"), join(f.dir, "artifacts", id, "versions", "2", "symlink.html"));
		assert.throws(() => s.readFile(id, 2, "symlink.html"));
		symlinkSync(f.dir, join(f.dir, "artifacts", id, "versions", "2", "symlink-dir"));
		assert.throws(() => s.readFile(id, 2, "symlink-dir/source.html"));
		s.setPinned(id, true);
		assert.equal(s.list()[0].pinned, true);
		s.delete(id);
		assert.equal(s.list().length, 0);
	} finally {
		await f.done();
	}
});

test("artifact store: the inbox cursor advances, a torn line is dropped, data round trips", async () => {
	const f = fixture();
	try {
		const s = f.store;
		const id = s.create({ title: "State", cwd: f.dir });
		s.addVersion(id, [{ path: "index.html", bytes: Buffer.from("page") }]);
		assert.equal(s.appendInbox(id, { type: "message", text: "one\ntwo" }).seq, 1);
		assert.equal(s.appendInbox(id, { type: "comment", text: "note", anchor: "para-1" }).seq, 2);
		const first = s.takeInbox(id);
		assert.deepEqual(first.map((line) => [line.text, line.anchor]), [["one\ntwo", null], ["note", "para-1"]]);
		assert.equal(s.takeInbox(id).length, 0);
		// A writer that died mid-line: the half line is cut off by the next append.
		writeFileSync(join(f.dir, "artifacts", id, "inbox.jsonl"), '{"seq":3,"at":1,"ty', { flag: "a" });
		s.appendInbox(id, { type: "action", text: "again", data: true });
		const second = s.takeInbox(id);
		assert.deepEqual(second.map((line) => [line.seq, line.data]), [[3, true]]);
		assert.equal(s.readInbox(id).length, 3);
		assert.deepEqual(s.takeInbox(id, "someone-else"), []);

		// Page errors: only what is new for the current version, and no more than three reports of it.
		assert.equal(s.reportErrors(id, 1, ["a", "b", "a"]).text, "a\nb");
		assert.equal(s.reportErrors(id, 1, ["b", "a"]), undefined);
		assert.equal(s.reportErrors(id, 1, ["b", "c"]).text, "c");
		assert.equal(s.reportErrors(id, 1, ["d"]).type, "error");
		assert.equal(s.reportErrors(id, 1, ["e"]), undefined);
		s.addVersion(id, [{ path: "index.html", bytes: Buffer.from("page two") }]);
		assert.equal(s.reportErrors(id, 1, ["f"]), undefined);
		assert.deepEqual([s.reportErrors(id, 2, ["a"]).version, s.takeInbox(id).length], [2, 4]);

		s.dataSet(id, "choices", [null, { n: 12 }, true]);
		s.dataSet(id, "empty", null);
		assert.equal(s.dataGet(id, "empty"), null);
		assert.deepEqual(s.dataGet(id, "choices"), [null, { n: 12 }, true]);
		assert.equal(s.dataRemove(id, "choices"), true);
		assert.equal(s.dataGet(id, "choices"), undefined);
		assert.equal(s.dataRemove(id, "choices"), false);
	} finally {
		await f.done();
	}
});

test("artifact server: one server authenticates, serves, receives and watches", async () => {
	const f = fixture();
	try {
		const store = f.store;
		const id = store.create({
			title: "A <Pinned> page",
			cwd: f.dir,
			pinned: true,
			live: [
				{ name: "test-command", source: { command: "printf 'ran in '; pwd -P; printf \"key=${SECRET_KEY-unset}\"" } },
				{ name: "test-file", source: { file: "fixture.txt" } },
			],
		});
		writeFileSync(join(f.dir, "fixture.txt"), "Declared file");
		assert.equal(publish(store, id, "First version"), 1);
		assert.equal(publish(store, id, "Second version"), 2);
		const other = store.create({ title: "Other page", cwd: f.dir, network: true });
		publish(store, other, "Other version");

		// Two sessions that need the server at once get the same one.
		process.env.SECRET_KEY = "provider key";
		const [daemon, reused] = await Promise.all([store.ensureServer(), new Store(f.dir).ensureServer()]);
		delete process.env.SECRET_KEY;
		assert.deepEqual(reused, daemon);
		assert.deepEqual(await store.ensureServer(), daemon);
		assert.notEqual(daemon.pid, process.pid);
		assert.equal(statSync(join(f.dir, "artifacts", "server.json")).mode & 0o777, 0o600);

		const c = client(daemon.port);
		const path = `/a/${id}/`;
		await c.ask(403, "GET", path);
		await c.ask(403, "GET", "/_ping");
		await c.ask(403, "GET", `${path}?t=${"0".repeat(32)}`);
		const tokenized = `${path}?t=${daemon.token}`;
		const first = await c.ask(200, "GET", tokenized);
		assert.match(first.text, /Second version/);
		assert.match(first.text, /<head><link rel="icon"[^>]*><meta name="pi-artifact" data-id="[A-Za-z0-9]{22}" data-kind="html" data-version="2" data-historical="false" data-mode="page" data-path="index.html" data-owner="session-A" data-title="A &lt;Pinned&gt; page"><script src="\/_runtime.js"><\/script><script src="\/_errors.js"><\/script><title>/);
		assert.match(first.headers["content-security-policy"], /^default-src 'self'.*frame-ancestors 'none'/);
		assert.equal(first.headers["cache-control"], "no-store");
		assert.equal(first.headers["x-content-type-options"], "nosniff");
		assert.equal(first.headers.connection, "close");
		const [cookie] = first.headers["set-cookie"];
		assert.match(cookie, /^pi_artifact=[0-9a-f]{32}; Path=\/; HttpOnly; SameSite=Strict$/);
		c.state.cookie = cookie.split(";")[0];
		assert.equal((await c.ask(200, "GET", path)).headers["set-cookie"], undefined);

		// Another site's page: the cookie comes along, and it is still refused.
		c.state.headers = { origin: "http://evil.example" };
		await c.ask(403, "GET", path);
		c.state.headers = { "sec-fetch-site": "cross-site" };
		await c.ask(403, "GET", path);
		await c.ask(200, "GET", tokenized);
		c.state.headers = { host: "evil.example" };
		await c.ask(403, "GET", tokenized);
		c.state.headers = {};

		assert.match((await c.ask(200, "GET", "/_runtime.js")).text, /window\.pi/);
		assert.match((await c.ask(200, "GET", "/_ping")).text, /^pi-artifacts /);
		const shell = (await c.ask(200, "GET", "/_shell.js")).text;
		for (const name of ["html-source.js", "history.js", "toolbar.js", "properties.js", "editor.js", "shell.js"]) {
			assert.ok(shell.includes(readFileSync(new URL(`../extensions/artifact/assets/kinds/shared/${name}`, import.meta.url), "utf8")), name);
		}
		assert.match((await c.ask(200, "GET", "/_shell.css")).headers["content-type"], /^text\/css/);
		// The built-in stylesheets take pi's colours once a theme is saved; a published file never does.
		assert.doesNotMatch((await c.ask(200, "GET", "/_shell.css")).text, /--paper:#2f312c/);
		savePalette(f.dir, { bg: "#252623", surface: "#2f312c", alt: "#383b35", border: "#5b5e5a", muted: "#918d80", text: "#f1e9d2", accent: "#8fb573", danger: "#e75a7c" });
		assert.match((await c.ask(200, "GET", "/_shell.css")).text, /:root,:host,\.kind-canvas\{.*--paper:#2f312c;.*--accent:#8fb573;.*\}\n$/);
		assert.match((await c.ask(200, "GET", "/_kinds/document/style.css")).text, /--bg:#252623;/);
		assert.match((await c.ask(200, "GET", "/_base.css")).text, /--paper:#2f312c;/);
		const gallery = (await c.ask(200, "GET", "/")).text;
		assert.match(gallery, /<link rel="stylesheet" href="\/_base\.css">/);
		assert.ok(gallery.includes(tokenized));
		assert.ok(gallery.includes(`src="${path}v/2/_preview"`));
		const cover = await c.ask(200, "GET", `${path}v/2/_preview`);
		assert.match(cover.headers["content-type"], /^image\//);
		assert.match(cover.headers["content-security-policy"], /default-src 'none'.*img-src data:; sandbox; frame-ancestors 'none'/);
		await c.ask(405, "GET", `${path}_opened`);
		await c.ask(405, "GET", `${path}_open-chat`);
		await c.ask(403, "POST", `${path}_open-chat`);
		await c.ask(404, "GET", "/_rex");
		await c.ask(404, "GET", `/_shared/${id}/view`);
		await c.ask(404, "GET", `${path}v/3/_preview`);
		await c.ask(405, "POST", `${path}_preview`);
		assert.ok(gallery.indexOf("A &lt;Pinned&gt; page") < gallery.indexOf("Other page"));
		assert.ok(gallery.indexOf("A &lt;Pinned&gt; page") !== -1 && !gallery.includes("<!--items-->"));
		const network = await c.ask(200, "GET", `/a/${other}/`);
		assert.equal(network.headers["content-security-policy"], "object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'none'");
		const old = (await c.ask(200, "GET", `${path}v/1/`)).text;
		assert.match(old, /First version/);
		assert.match(old, /Read-only version 1/);
		await c.ask(403, "POST", `${path}v/1/_message`, '{"text":"must not store"}');
		await c.ask(404, "GET", `${path}v/3/`);
		await c.ask(404, "GET", `${path}v/01/`);
		assert.match((await c.ask(200, "GET", `${path}assets/style.css`)).headers["content-type"], /^text\/css/);
		await c.ask(400, "GET", `${path}%2e%2e/meta.json`);
		await c.ask(400, "GET", `${path}%2fetc/passwd`);
		await c.ask(404, "GET", `${path}missing.css`);
		await c.ask(404, "GET", "/a/0000000000000000000000/");
		await c.ask(400, "GET", "/a/not-an-id/");
		await c.ask(404, "GET", "/elsewhere");
		await c.ask(405, "POST", "/_ping", "{}");

		await c.ask(200, "POST", `${path}_message`, '{"text":"hello","data":[true]}');
		await c.ask(200, "POST", `${path}_comment`, '{"text":"note","anchor":"p2"}');
		await c.ask(200, "POST", `${path}_action`, '{"name":"refresh","data":17}');
		await c.ask(400, "POST", `${path}_message`, '{"text":7}');
		await c.ask(400, "POST", `${path}_message`, "not json");
		await c.ask(413, "POST", `${path}_message`, JSON.stringify({ text: "x".repeat(1024 * 1024) }));
		const inbox = store.takeInbox(id);
		assert.deepEqual(inbox.map((line) => [line.type, line.text, line.anchor, line.data, line.version]), [
			["message", "hello", null, [true], 2],
			["comment", "note", "p2", null, 2],
			["action", "refresh", null, 17, 2],
		]);

		const events = c.events(`${path}_events`);
		await events.event(": connected\n\n");
		assert.equal(publish(store, id, "Third version"), 3);
		await events.event("event: version\ndata: 3\n\n");
		const key = `${path}_data/a%2Fb`;
		await c.ask(404, "GET", key);
		await c.ask(204, "PUT", key, '{"value":true}');
		await events.event('event: data\ndata: "a/b"\n\n');
		assert.equal((await c.ask(200, "GET", key)).text, '{"value":true}');
		assert.equal((await c.ask(200, "GET", `${path}_data`)).text, '{"a/b":{"value":true}}');
		await c.ask(204, "DELETE", key);
		await events.event('event: data\ndata: "a/b"\n\n');
		await c.ask(404, "GET", key);
		events.close();
		// A page that last saw version 1 is told the current one at once.
		const late = c.events(`${path}_events?v=1`);
		await late.event("event: version\ndata: 3\n\n");
		late.close();

		const command = JSON.parse((await c.ask(200, "POST", `${path}_live/test-command`)).text);
		assert.equal(command.ok, true);
		// It runs in the artifact's project, and without the environment of whoever started the server.
		assert.equal(command.text, `ran in ${f.dir}\nkey=unset`);
		assert.match((await c.ask(200, "POST", `${path}_live/test-file`)).text, /Declared file/);
		await c.ask(404, "POST", `${path}_live/printf%20not-declared`);

		await store.stopServer();
		assert.equal(store.serverInfo(), null);
	} finally {
		await f.done();
	}
});

test("artifact server: chat and comments stream, an edit in the page is a version of its own", async () => {
	const f = fixture();
	try {
		const store = f.store;
		const id = store.create({ title: "Canvas smoke", cwd: f.dir, kind: "canvas" });
		const manifest = '{"title":"Canvas smoke","pages":[{"id":"drafts","name":"Drafts"}],"boards":[{"file":"boards/a.html","title":"Before","page":"drafts","x":0,"y":0,"w":880,"h":560}],"notes":[]}';
		store.addVersion(
			id,
			[
				{ path: "content.json", bytes: Buffer.from(manifest) },
				{ path: "boards/a.html", bytes: Buffer.from("<!doctype html><h1>Before</h1>") },
				{ path: "boards/assets/notes.txt", bytes: Buffer.from("Keep me") },
			],
			{ session: "owner", sessionFile: "owner.jsonl", label: "Started" },
		);
		const daemon = await store.ensureServer();
		const c = client(daemon.port);
		const at = (suffix) => `/a/${id}/${suffix}`;
		await c.ask(403, "POST", at("_chat"), '{"text":"blocked"}');
		c.state.cookie = `pi_artifact=${daemon.token}`;
		c.state.headers = { "sec-fetch-dest": "document" };
		const workspace = await c.ask(200, "GET", at(""));
		assert.match(workspace.text, /\/_shell\.js/);
		assert.match(workspace.text, /data-mode="shell"/);
		c.state.headers = { "sec-fetch-dest": "iframe" };
		const inner = await c.ask(200, "GET", at("?p=1"));
		assert.match(inner.text, /\/_kinds\/canvas\/page\.js/);
		assert.match(inner.headers["content-security-policy"], /frame-ancestors 'self'/);
		const sandbox = await c.ask(200, "GET", at("boards/a.html?b=1"));
		assert.match(sandbox.headers["content-security-policy"], /sandbox allow-scripts allow-same-origin/);
		assert.equal(sandbox.text, "<!doctype html><h1>Before</h1>");
		c.state.headers = {};
		for (const name of ["index.html", "style.css", "common.js", "page.js", "page.css"]) await c.ask(200, "GET", `/_kinds/canvas/${name}`);
		await c.ask(404, "GET", "/_kinds/canvas/kind-edit.js");
		await c.ask(200, "GET", "/_kinds/slides/kind-edit.js");
		await c.ask(404, "GET", "/_kinds/html/index.html");

		assert.equal((await c.ask(200, "GET", at("_comments"))).text, '{"comments":[]}');
		assert.match((await c.ask(200, "POST", at("_chat"), '{"text":"Make it bigger"}')).text, /"role":"user"/);
		await c.ask(400, "POST", at("_chat"), '{"text":" "}');
		const chat = c.events(at("_chat"));
		const [line] = store.readChat(id);
		assert.deepEqual([line.seq, line.role, line.text, line.version], [1, "user", "Make it bigger", 1]);
		await chat.event(`id: 1\ndata: ${JSON.stringify(line)}\n\n`);
		const answer = store.appendChat(id, "assistant", "Done.\nAnything else?", null);
		await chat.event(`id: 2\ndata: ${JSON.stringify(answer)}\n\n`);
		chat.close();
		// What is not the owner's is not written; the owner's reply carries the current version.
		store.appendChatFor(id, "stranger", "assistant", "not mine");
		store.appendChatFor(id, "owner", "status", "Working…");
		assert.deepEqual(store.readChat(id).map((entry) => [entry.seq, entry.role, entry.version]), [[1, "user", 1], [2, "assistant", null], [3, "status", 1]]);

		const events = c.events(at("_events"));
		await events.event(": connected\n\n");
		const added = await c.ask(200, "POST", at("_comments"), '{"text":"About the title","anchor":{"board":"boards/a.html","quote":"Before","selector":"h1","x":20,"y":31.5}}');
		assert.match(added.text, /"id":"c1"/);
		await events.event("event: comments\ndata: null\n\n");
		await c.ask(400, "POST", at("_comments"), '{"text":"No anchor"}');
		await c.ask(400, "POST", at("_comments"), '{"text":"Odd anchor","anchor":{"colour":"red"}}');
		await c.ask(400, "POST", at("_comments"), '{"text":"Escaping board","anchor":{"board":"../x"}}');
		store.changeComment(id, "c1", { reply: { author: "agent", text: "I see the title" } });
		await events.event("event: comments\ndata: null\n\n");
		await c.ask(204, "POST", at("_comments/c1"), '{"reply":"Thanks"}');
		await c.ask(204, "POST", at("_comments/c1"), '{"resolved":true}');
		await c.ask(404, "POST", at("_comments/c9"), '{"resolved":true}');
		await c.ask(400, "POST", at("_comments/c1"), '{"resolved":true,"reply":"both"}');
		const [saved] = store.readComments(id).comments;
		assert.deepEqual(saved.anchor, { board: "boards/a.html", selector: "h1", quote: "Before", x: 20, y: 31.5 });
		assert.equal(saved.resolved, true);
		assert.deepEqual(saved.replies.map((reply) => [reply.author, reply.text]), [["agent", "I see the title"], ["user", "Thanks"]]);

		c.state.headers = { "x-pi-version": "1" };
		await c.ask(400, "PUT", at("_file/%2E%2E/meta.json"), "blocked");
		await c.ask(400, "PUT", at("_file/content.json"), '{"bad":true}');
		await c.ask(400, "PUT", at("_file/_hidden"), "blocked");
		await c.ask(403, "PUT", at("v/1/_file/boards/a.html"), "blocked");
		await c.ask(404, "PUT", at("_file/boards/new.html"), "a single file must exist already");
		const after = "<!doctype html><h1>After</h1>";
		assert.equal((await c.ask(200, "PUT", at("_file/boards/a.html"), after)).text, '{"version":2}');
		await events.event("event: version\ndata: 2\n\n");
		await c.ask(409, "PUT", at("_file/boards/a.html"), "stale");
		assert.equal((await c.ask(200, "GET", at("_file/boards/a.html"))).text, after);
		assert.equal((await c.ask(200, "GET", at("v/1/_file/boards/a.html"))).text, "<!doctype html><h1>Before</h1>");
		assert.equal(String(store.readFile(id, 2, "boards/assets/notes.txt")), "Keep me");
		assert.equal(store.readMeta(id).sessionFile, "owner.jsonl");
		assert.equal(store.readMeta(id).session, "owner");
		const version = JSON.parse(store.readFile(id, 2, "version.json"));
		assert.deepEqual([version.author, version.session, version.label], ["user", null, "Edited in the page"]);
		assert.deepEqual(JSON.parse((await c.ask(200, "GET", at("_versions"))).text).map((entry) => [entry.n, entry.author]), [[1, "agent"], [2, "user"]]);
		c.state.headers = {};
		assert.equal((await c.ask(200, "POST", at("_restore/1"))).text, '{"version":3}');
		await events.event("event: version\ndata: 3\n\n");
		events.close();
		assert.equal(String(store.readFile(id, undefined, "boards/a.html")), "<!doctype html><h1>Before</h1>");
		assert.equal(String(store.readFile(id, 2, "boards/a.html")), after);
		assert.equal(store.listVersions(id)[2].label, "Restored version 1");
		await c.ask(204, "POST", at("_focus"));
		assert.deepEqual(store.takeInbox(id, "stranger"), []);
		const inbox = store.takeInbox(id, "owner");
		assert.deepEqual(inbox.map((entry) => entry.type), ["chat", "comment", "edit", "focus"]);
		assert.deepEqual(inbox[1].data, { id: "c1" });
		assert.equal(inbox[1].anchor, "Before");
		assert.deepEqual(inbox[2].data, { path: "boards/a.html", version: 2 });
		assert.equal(inbox[2].text, "Edited boards/a.html in the page");
	} finally {
		await f.done();
	}
});

test("artifact review: validate the whole batch, retry once, and deliver only to the original owner", async () => {
	const f = fixture();
	try {
		const { store } = f;
		const files = [{ path: "index.html", bytes: page("Review me") }];
		const make = (session) => {
			const id = store.create({ cwd: f.dir, title: "Same title" });
			store.addVersion(id, files, { session });
			return id;
		};
		const id = make("Alice"), other = make("Bob"), orphan = make(null);
		const daemon = await store.ensureServer();
		const base = `http://127.0.0.1:${daemon.port}`;
		const headers = { cookie: `pi_artifact=${daemon.token}` };
		const script = await (await fetch(`${base}/_runtime.js`, { headers })).text();
		const runtime = async (id, suffix = "") => {
			const url = `${base}/a/${id}/${suffix}`;
			const html = await (await fetch(url, { headers: { ...headers, accept: "text/html" } })).text();
			const dataset = Object.fromEntries(Array.from(html.match(/<meta name="pi-artifact"[^>]+>/)[0].matchAll(/data-(\w+)="([^"]*)"/g), ([, key, value]) => [key, value]));
			const window = {};
			runInNewContext(script, { window, URL, location: { href: url }, document: { currentScript: { previousElementSibling: { name: "pi-artifact", dataset } } },
				EventSource: class { addEventListener() {} }, fetch: (path, options) => fetch(base + path, { ...options, headers: { ...options.headers, ...headers } }) });
			return window.pi;
		};
		const client = await runtime(id), noOwner = await runtime(orphan);
		assert.equal(client.artifact.owner, "Alice");
		assert.equal(noOwner.artifact.owner, null);
		const bid = crypto.randomUUID();
		const notes = [{ text: "More contrast", anchor: { selector: "h2", quote: "Welcome", end: 9, start: 2 } }, { text: "Move left", anchor: { board: "boards/a.html", x: 0, y: 19 } }];
		const send = (overrides) => fetch(`${base}/a/${id}/_comments/batch`, { method: "POST", headers: { ...headers, "content-type": "application/json", "x-pi-version": "1" }, body: JSON.stringify({ batchId: bid, expectedOwner: "Alice", notes, ...overrides }) });
		for (const bad of [{ batchId: "not a UUID" }, { notes: [] }, { notes: [notes[0], { text: " ", anchor: {} }] }, { notes: [notes[0], { text: "bad", anchor: { board: "../foo" } }] }, { recipient: "Bob" }]) assert.equal((await send(bad)).status, 400);
		for (const offsets of [{start: 1}, {start: 4, end: 4}, {start: -1, end: 4}, {start: .5, end: 4}]) assert.equal((await send({ notes: [{text:"Bad range", anchor:{ selector:"p",quote:"hey",...offsets }}] })).status, 400);
		assert.equal((await send({ expectedOwner: "Bob" })).status, 409);
		assert.deepEqual(store.readComments(id).comments, []);
		assert.deepEqual(store.readInbox(id), []);
		await assert.rejects(noOwner.comments.sendBatch(bid, notes), /no owning session/);
		await assert.rejects((await runtime(id, "v/1/")).comments.sendBatch(bid, notes), /read-only/);
		assert.equal((await fetch(`${base}/a/${id}/v/1/_comments/batch`, { method: "POST", headers })).status, 403);

		// Duplicate clicks or a lost response produce one inbox line and the same persisted threads.
		await Promise.all([client.comments.sendBatch(bid, notes), client.comments.sendBatch(bid, notes)]);
		await client.comments.reply("c1", "See heading");
		await client.comments.resolve("c2", true);
		await assert.rejects(client.comments.sendBatch(bid, notes.slice(0, 1)), /different annotations/);
		const [a, b] = (await client.comments.list()).comments;
		assert.deepEqual([a.batchId, b.batchId, a.id, b.id, a.replies[0].text, b.resolved], [bid, bid, "c1", "c2", "See heading", true]);
		const [line] = store.readInbox(id);
		assert.equal(store.readInbox(id).length, 1);
		assert.deepEqual([a.anchor.start, a.anchor.end, b.anchor.start], [2, 9, undefined]);
		assert.equal(line.recipient, "Alice");
		assert.match(line.text, /c1.*h2.*Welcome.*More contrast/);
		assert.match(line.text, /c2.*boards\/a.html.*\(0, 19\).*Move left/);
		assert.deepEqual(store.readInbox(other), []);
		assert.deepEqual(store.takeInbox(id, "Bob"), []);
		store.addVersion(id, files, { session: "Alice" });
		await client.comments.sendBatch(bid, notes); // receipt remains valid after a later publish
		await assert.rejects(client.comments.sendBatch(crypto.randomUUID(), notes), /newer version/);
		await assert.rejects((await runtime(id)).comments.sendBatch(crypto.randomUUID(), notes, 1), /Check your annotations/);
		store.addVersion(id, files, { session: "Bob" });
		await assert.rejects(client.comments.sendBatch(crypto.randomUUID(), notes), /owning session changed/);
		await (await runtime(id)).comments.sendBatch(crypto.randomUUID(), [notes[1]]);
		await (await runtime(id)).comments.add("Immediate", {});
		assert.deepEqual(store.takeInbox(id, "Bob").map((entry) => entry.seq), [2, 3]);
		assert.deepEqual(store.takeInbox(id, "Bob"), []);
		// Alice was offline across the takeover; Bob did not consume her review.
		assert.deepEqual(new Store(f.dir).takeInbox(id, "Alice"), [line]);
		assert.deepEqual(store.takeInbox(id, "Alice"), []);
		assert.equal(store.readComments(id).comments.at(-1).batchId, undefined);
		const bob = await runtime(other);
		const many = Array.from({ length: 137 }, (_, i) => ({ text: `Note ${i}`, anchor: {} }));
		await bob.comments.sendBatch(bid, many);
		// Simulate a crash after comments.json was committed but the inbox append was torn.
		writeFileSync(join(f.dir, "artifacts", other, "inbox.jsonl"), '{"seq":1,');
		await bob.comments.sendBatch(bid, many);
		assert.equal((await bob.comments.list()).comments.length, many.length);
		assert.equal(store.takeInbox(other, "Bob").length, 1);
	} finally {
		await f.done();
	}
});

test("artifact server: rename, pin, duplicate, delete, and images added in the page", async () => {
	const f = fixture();
	try {
		const store = f.store;
		const id = store.create({ title: "Original", cwd: f.dir });
		publish(store, id, "Retained contents");
		const daemon = await store.ensureServer();
		const root = `/a/${id}/`;
		const c = client(daemon.port);
		for (const route of ["_rename", "_pin", "_delete", "_duplicate", "_asset?e=png"]) await c.ask(403, "POST", root + route);
		c.state.cookie = `pi_artifact=${daemon.token}`;
		await c.ask(405, "GET", `${root}_rename`);
		await c.ask(400, "POST", `${root}_rename`, '{"title":" "}');
		await c.ask(204, "POST", `${root}_rename`, '{"title":"Renamed"}');
		await c.ask(400, "POST", `${root}_pin`, '{"pinned":"yes"}');
		await c.ask(204, "POST", `${root}_pin`, '{"pinned":true}');
		assert.deepEqual([store.readMeta(id).title, store.readMeta(id).pinned], ["Renamed", true]);
		await c.ask(403, "POST", `${root}v/1/_asset?e=png`, "data");
		await c.ask(400, "POST", `${root}_asset?e=html`, "data");
		await c.ask(400, "POST", `${root}_asset`, "data");
		c.state.headers = { "x-pi-version": "99" };
		await c.ask(409, "POST", `${root}_asset?e=png`, "data");
		c.state.headers = {};
		const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
		const upload = (body) =>
			new Promise((resolve, reject) => {
				const req = request({ host: "127.0.0.1", port: daemon.port, method: "POST", path: `${root}_asset`, headers: { cookie: c.state.cookie, "content-type": "image/png", "content-length": body.length } }, (res) => {
					let text = "";
					res.setEncoding("utf8").on("data", (chunk) => (text += chunk));
					res.on("end", () => resolve(JSON.parse(text).url));
				});
				req.on("error", reject);
				req.end(body);
			});
		const first = await upload(bytes);
		assert.equal(await upload(bytes), first);
		assert.match(first, /^assets\/[0-9a-f]{64}\.png$/);
		const served = await c.ask(200, "GET", root + first);
		assert.deepEqual(served.bytes, bytes);
		assert.equal(served.headers["content-type"], "image/png");
		assert.equal((await c.ask(200, "PUT", `${root}_files`, '{"index.html":"Updated","boards/a.html":"Board"}')).text, '{"version":2}');
		await c.ask(400, "PUT", `${root}_files`, '{"_hidden":"x"}');
		await c.ask(400, "PUT", `${root}_files`, '{"v/1/index.html":"x"}');
		assert.equal(String(store.readFile(id, 2, "boards/a.html")), "Board");
		assert.equal(String(store.readFile(id, 2, "index.html")), "Updated");
		assert.match(String(store.readFile(id, 1, "index.html")), /Retained contents/);
		assert.deepEqual(store.readFile(id, 2, first), bytes);
		assert.equal(store.readInbox(id).at(-1).text, "Edited index.html and related files in the page");
		const copy = JSON.parse((await c.ask(200, "POST", `${root}_duplicate`)).text).id;
		const copied = store.readMeta(copy);
		assert.deepEqual([copied.title, copied.current, copied.pinned], ["Renamed copy", 1, false]);
		assert.deepEqual(store.readFile(copy, 1, first), bytes);
		await c.ask(204, "POST", `${root}_delete`);
		await c.ask(404, "GET", root);
		assert.equal(String(store.readFile(copy, 1, "index.html")), "Updated");

		// A server whose store is taken over by another one, or removed, ends by itself.
		rmSync(join(f.dir, "artifacts", "server.json"));
		for (let i = 0; i < 200; i++) {
			try {
				process.kill(daemon.pid, 0);
			} catch {
				return;
			}
			await sleep(25);
		}
		process.kill(daemon.pid, "SIGKILL");
		assert.fail("the server went on without its server.json");
	} finally {
		await f.done();
	}
});

test("artifact theme: a pi theme becomes a palette, from true colours or the 256-colour table", () => {
	const fg = { border: "\x1b[38;2;91;94;90m", dim: "\x1b[38;5;244m", text: "\x1b[38;2;241;233;210m", accent: "\x1b[38;2;143;181;115m", error: "\x1b[38;5;196m" };
	const bg = { toolPendingBg: "\x1b[48;2;47;49;44m", userMessageBg: "\x1b[48;2;56;59;53m" };
	const theme = { getFgAnsi: (color) => fg[color] ?? "", getBgAnsi: (color) => bg[color] ?? "" };
	assert.deepEqual(palette(theme), { bg: "#2f312c", surface: "#2f312c", alt: "#383b35", border: "#5b5e5a", muted: "#808080", text: "#f1e9d2", accent: "#8fb573", danger: "#ff0000" });
	// A theme that leaves colours to the terminal gives no palette: the pages keep their own.
	assert.equal(palette({ getFgAnsi: () => "\x1b[39m", getBgAnsi: () => "\x1b[49m" }), undefined);
});
