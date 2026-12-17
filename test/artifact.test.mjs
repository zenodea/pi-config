import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../extensions/artifact/store.ts";
import { hasRex, startPi, toolResults } from "./harness.mjs";

/**
 * pi with a model that makes the artifact call it is handed, and answers a
 * message from a page with "Seen: <its second line>".
 */
async function start(options = {}) {
	let next = {};
	const pi = await startPi(
		(request) => {
			const { last } = request;
			if (last.text.startsWith('[artifact "')) return { text: `Seen: ${last.text.split("\n")[1]}` };
			if (last.role === "user") return next;
			return { text: "done" };
		},
		{ ...options, env: { PI_ARTIFACT_NO_OPEN: "1", ...options.env } },
	);
	return {
		pi,
		/** Make one artifact call; returns its result. */
		async call(args) {
			next = { tool: "artifact", args };
			return toolResults(await pi.run("go"), "artifact")[0];
		},
		/** Make a call of another tool; returns the events of the whole run. */
		run(tool, args) {
			next = { tool, args };
			return pi.run("go");
		},
		/** Wait for a message from a page to arrive in the session and be answered. */
		async arrival(from, text) {
			const message = await pi.until((event) => event.type === "message_end" && event.message?.role === "custom" && event.message.customType === "artifact-message" && event.message.content.includes(text), {
				from,
				what: `the page message ${text}`,
			});
			await pi.until((event) => event.type === "agent_settled", { from: pi.events.indexOf(message), what: "pi to settle after a page message" });
			return message.message;
		},
		/** Stop the artifact server this pi started, then pi. */
		async close() {
			await new Store(pi.agentDir).stopServer();
			await pi.close();
		},
	};
}

/** An address below an artifact's, with its token. */
const below = (url, suffix) => url.replace("/?t=", `/${suffix}?t=`);
const post = (url, suffix, body, method = "POST") => fetch(below(url, suffix), { method, headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("artifact: quickstart recommends a kind and gives its guide", async () => {
	const { pi, call, close } = await start();
	try {
		const other = await call({ action: "quickstart" });
		assert.match(other.text, /^Write source files to disk in the working or system temp folder\./);
		assert.match(other.text, /Recommended kind: html\.\nFree-form HTML guide:/);
		assert.match(other.text, /open comments/);
		// A free page is told how to look, and where pi's stylesheet is; a small change needs no rewrite.
		assert.match(other.text, /\nDesign guide: how the page should look and read\./);
		assert.match(other.text, /<link rel="stylesheet" href="\/_base\.css">/);
		assert.match(other.text, /Small change: publish with url and edits \[\{old_str, new_str\}\]/);
		assert.match(other.text, /- whiteboard: An infinite board of editable shapes, notes, drawings, and attached connectors\. \(content\.json\)\n$/);
		assert.deepEqual(other.details, { action: "quickstart", kind: "html" });
		const design = await call({ action: "quickstart", intent: "design" });
		assert.match(design.text, /Recommended kind: canvas\.\nUse one canvas with each alternative as an artboard, never separate artifacts\.\n\nCanvas\n/);
		assert.equal(design.details.kind, "canvas");
		for (const result of [other, design]) assert.match(result.text, /Layout brief \(all kinds\)/);
		const document = await call({ action: "quickstart", intent: "document" });
		assert.ok(document.text.endsWith(`\nDocument\n${readFileSync(new URL("../extensions/artifact/assets/kinds/document/guide.txt", import.meta.url), "utf8")}`));
		// Nothing was published, so nothing was started.
		assert.ok(!existsSync(join(pi.agentDir, "artifacts", "server.json")));
	} finally {
		await close();
	}
});

test("artifact: publish, an edit in the page, read before republishing, versions, list, pin, comments, delete", async () => {
	const { pi, call, arrival, close } = await start({
		files: {
			"one.html": "<!doctype html><head></head><body><h1>Page one</h1></body>",
			"two.html": "<!doctype html><head></head><body><h1>Page two</h1></body>",
			"doc.md": "# Hello\n\nA document.\n",
		},
	});
	try {
		const first = await call({ action: "publish", title: "A page", file_path: "one.html" });
		assert.match(
			first.text,
			/^Published A page · v1 · http:\/\/127\.0\.0\.1:\d+\/a\/[A-Za-z0-9]{22}\/\?t=[0-9a-f]{32}\nIn the artifact gallery and at this local address, the user sees: The free-form page in the artifact workspace, with element editing and comments\.$/,
		);
		const { url, id } = first.details;
		assert.equal(first.details.version, 1);
		const page = await fetch(url);
		assert.equal(page.status, 200);
		const html = await page.text();
		assert.match(html, /<h1>Page one<\/h1>/);
		assert.match(html, /<script src="\/_runtime\.js"><\/script>/);
		assert.equal((await fetch(url.replace(/\?t=.*/, ""))).status, 403);
		// The store is pi's: the artifact belongs to this session and this project.
		const meta = JSON.parse(readFileSync(join(pi.agentDir, "artifacts", id, "meta.json"), "utf8"));
		assert.equal(meta.cwd, realpathSync(pi.cwd));
		assert.equal(meta.current, 1);
		assert.equal(typeof meta.session, "string");

		// I change the page in the browser: the session hears of it, and the agent's answer goes back to the page's chat.
		let from = pi.events.length;
		const edited = await post(url, "_file/index.html", "<!doctype html><head></head><body><h1>Edited by me</h1></body>", "PUT");
		assert.deepEqual(await edited.json(), { version: 2 });
		const notice = await arrival(from, "edited by the user");
		assert.equal(notice.content, '[artifact "A page" edited by the user]\nindex.html\nVersion 2. Read the current artifact before changing it again.');
		assert.ok(pi.events.some(e => e.method === "setStatus" && e.statusKey === "artifacts" && e.statusText === "\u{F0F58} 1"));
		assert.deepEqual(notice.details, { id, title: "A page", type: "edit" });
		const chat = () => readFileSync(join(pi.agentDir, "artifacts", id, "chat.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
		assert.deepEqual(chat().map((line) => [line.seq, line.role, line.text, line.version]), [
			[1, "status", "Working on your request…", 2],
			[2, "assistant", "Seen: index.html", 2],
		]);

		// The agent has not seen my version: it may not publish over it, force or not.
		const blind = await call({ action: "publish", url, file_path: "two.html", force: true });
		assert.equal(blind.isError, true);
		assert.equal(blind.text, "The user edited index.html in the page since your version 1 (version 2). Read the current version of this artifact before publishing an update.");
		const read = await call({ action: "read", url });
		assert.match(read.text, /^The user edited index\.html in the page since your version 1 \(version 2\)\.\n\n<!doctype html>.*Edited by me/);
		assert.deepEqual(
			{ ...read.details, updated: 0 },
			{ id, title: "A page", kind: "html", version: 2, updated: 0, pinned: false, action: "read", path: "index.html", files: ["index.html"], currentAuthor: "user", currentVersion: 2, editedPath: "index.html" },
		);
		assert.match((await call({ action: "read", url, version: 1 })).text, /Page one/);
		assert.match((await call({ action: "read", url, version: 9 })).text, /^Artifact operation failed: FileNotFound\.$/);
		const second = await call({ action: "publish", url, file_path: "two.html", label: "Second try" });
		assert.match(second.text, /^Published A page · v3 · http/);
		assert.equal(second.details.url, url);
		assert.match(await (await fetch(url)).text(), /Page two/);
		const old = await (await fetch(below(url, "v/1/"))).text();
		assert.match(old, /Page one/);
		assert.match(old, /Read-only version 1/);
		assert.match(await (await fetch(below(url, "v/2/"))).text(), /Edited by me/);
		assert.deepEqual((await (await fetch(below(url, "_versions"))).json()).map((version) => [version.n, version.author, version.label]), [
			[1, "agent", null],
			[2, "user", "Edited in the page"],
			[3, "agent", "Second try"],
		]);
		// Its own version it may publish over without reading again.
		assert.match((await call({ action: "publish", url, file_path: "one.html" })).text, /· v4 ·/);

		// A built-in kind: the agent publishes content, pi serves the page.
		const doc = await call({ action: "publish", kind: "document", title: "Notes", file_path: "doc.md", pin: false });
		assert.match(doc.text, /^Published Notes · v1 · .*\n.*the user sees: An editable Markdown document with tabs, charts, and selection comments\.$/);
		assert.equal(doc.details.userSees, "An editable Markdown document with tabs, charts, and selection comments.");
		assert.match(await (await fetch(doc.details.url)).text(), /\/_kinds\/document\/page\.js/);
		assert.equal(await (await fetch(below(doc.details.url, "content.md"))).text(), "# Hello\n\nA document.\n");
		assert.equal((await call({ action: "read", url: doc.details.url })).text, "# Hello\n\nA document.\n");
		assert.match((await call({ action: "read", url: doc.details.url, path: "index.html" })).text, /<title>Document · Pi artifacts<\/title>/);
		assert.equal((await call({ action: "publish", url: doc.details.url, kind: "slides", file_path: "doc.md" })).text, "An existing artifact cannot change kind; publish a new artifact instead.");

		const listed = await call({ action: "list" });
		assert.match(listed.text, /^Notes · document · v1 · updated \d+ · http\S+\nA page · html · v4 · updated \d+ · http\S+\n$/);
		assert.deepEqual(listed.details.artifacts.map((entry) => entry.title), ["Notes", "A page"]);
		const pinned = await call({ action: "pin", url });
		assert.equal(pinned.text, "Pinned A page.");
		assert.equal(pinned.details.pinned, true);
		assert.match((await call({ action: "list", scope: "all" })).text, /^\[pinned\] A page · html · v4 /);
		assert.equal((await call({ action: "unpin", url })).details.pinned, false);

		// A comment and a message made in the page arrive as messages; the agent answers the thread.
		assert.equal((await call({ action: "comments", url })).text, "No artifact comments.");
		from = pi.events.length;
		const comment = await post(url, "_comments", { text: "Please fix the title", anchor: { selector: "h1", quote: "Page two" } });
		assert.equal((await comment.json()).id, "c1");
		assert.equal((await arrival(from, "Please fix the title")).content, '[artifact "A page" comment]\nPlease fix the title\n{"id":"c1"}');
		const comments = await call({ action: "comments", url });
		assert.equal(comments.details.comments[0].anchor.selector, "h1");
		assert.deepEqual(JSON.parse(comments.text).map((thread) => [thread.id, thread.author, thread.text, thread.resolved]), [["c1", "user", "Please fix the title", false]]);
		assert.equal((await call({ action: "reply_comment", url, id: "c1", text: "Fixed it" })).text, "Reply added.");
		assert.equal((await call({ action: "reply_comment", url, id: "c1", text: " " })).text, "reply_comment needs non-empty text.");
		assert.equal((await call({ action: "reply_comment", url, id: "c7", text: "Nobody there" })).text, "No comment with that ID. List comments for the current IDs.");
		const resolved = await call({ action: "resolve_comment", url, id: "c1" });
		assert.equal(resolved.text, "Comment resolved.");
		assert.equal(resolved.details.commentId, "c1");
		const [thread] = JSON.parse(readFileSync(join(pi.agentDir, "artifacts", id, "comments.json"), "utf8")).comments;
		assert.equal(thread.resolved, true);
		assert.deepEqual(thread.replies.map((reply) => [reply.author, reply.text]), [["agent", "Fixed it"]]);

		from = pi.events.length;
		assert.deepEqual(await (await post(url, "_message", { text: "idle feedback", data: { seen: true } })).json(), { seq: 3 });
		assert.equal((await arrival(from, "idle feedback")).content, '[artifact "A page" message]\nidle feedback\n{"seen":true}');
		from = pi.events.length;
		await post(url, "_chat", { text: "Can we update this?" });
		assert.equal((await arrival(from, "Can we update this?")).content, '[artifact "A page" chat]\nCan we update this?');
		assert.deepEqual(chat().slice(-3).map((line) => [line.role, line.text]), [
			["user", "Can we update this?"],
			["status", "Working on your request…"],
			["assistant", "Seen: Can we update this?"],
		]);

		const opened = await call({ action: "open", url });
		assert.equal(opened.text, `Opened A page · v4 · ${url}`);
		assert.equal((await call({ action: "open", url: "http://example.com/a/x/" })).text, "Use the local artifact URL returned by publish or list.");
		assert.equal((await call({ action: "open" })).text, "This artifact action needs url.");

		// /artifacts: the newest artifact of this project comes first; the harness picks it, and then "Open in the browser".
		from = pi.events.length;
		await pi.request({ type: "prompt", message: "/artifacts" });
		const picker = await pi.until((event) => event.type === "extension_ui_request" && event.method === "select" && event.title?.startsWith("Artifacts"), { from, what: "the /artifacts list" });
		assert.equal(picker.title, "Artifacts · this project");
		assert.deepEqual(picker.options, ["Notes · document · v1", "A page · html · v4", "Show all projects"]);
		const menu = await pi.until((event) => event.type === "extension_ui_request" && event.method === "select" && event.options.includes("Delete"), { from, what: "the artifact's actions" });
		assert.deepEqual(menu.options, ["Open in the browser", "Pin", "Delete", "Back"]);
		const told = await pi.until((event) => event.type === "extension_ui_request" && event.method === "notify" && event.message?.startsWith("Opened"), { from, what: "the opened notice" });
		assert.equal(told.message, `Opened Notes · ${doc.details.url}`);

		// Deleting asks first (the harness picks "Delete").
		from = pi.events.length;
		const deleted = await call({ action: "delete", url });
		assert.equal(deleted.text, "Deleted A page.");
		const asked = pi.events.slice(from).find((event) => event.type === "extension_ui_request" && event.method === "select");
		assert.equal(asked.title, 'Delete artifact "A page" and all of its versions?');
		assert.deepEqual(asked.options, ["Delete", "Cancel"]);
		assert.equal((await fetch(url)).status, 404);
		assert.equal((await call({ action: "read", url })).text, "Artifact operation failed: FileNotFound.");
		assert.deepEqual((await call({ action: "list" })).details.artifacts.map((entry) => entry.title), ["Notes"]);
		assert.deepEqual(pi.events.filter((event) => event.type === "extension_error"), []);
	} finally {
		await close();
	}
});

test("artifact: a small change is made with edits, in the artifact as it now is", async () => {
	const { pi, call, close } = await start({
		files: {
			"one.html": "<!doctype html><head></head><body><h1>Page one</h1><p>one more</p></body>",
			"doc.md": "# Hello\n\nA document.\n",
			"board.json": '{"title":"Numbers","updated":"today","tiles":[{"type":"number","title":"Open routes","value":3}]}',
		},
	});
	try {
		assert.equal((await call({ action: "publish", edits: [{ old_str: "a", new_str: "b" }] })).text, "edits change an existing artifact: give its url.");
		const { url, id } = (await call({ action: "publish", title: "A page", file_path: "one.html" })).details;
		const edit = (edits, more = {}) => call({ action: "publish", url, edits, ...more });

		const first = await edit([{ old_str: "Page one", new_str: "Page 1" }, { old_str: "<p>one more</p>", new_str: "" }]);
		assert.match(first.text, /^Published A page · v2 · http.*\n.*\nMade 2 edits in index\.html\. Your files on disk are unchanged: read the artifact before you publish index\.html from disk again\.$/);
		assert.equal(first.details.version, 2);
		assert.equal(first.details.editedPath, "index.html");
		assert.match(await (await fetch(url)).text(), /<body><h1>Page 1<\/h1><\/body>/);
		// The file on disk is the agent's own; the tool leaves it alone.
		assert.match(readFileSync(join(pi.cwd, "one.html"), "utf8"), /Page one/);

		// A miss changes nothing: not found, found twice, nothing to change, or mixed with a file.
		const refused = async (edits, text, more) => {
			const result = await edit(edits, more);
			assert.equal(result.isError, true);
			assert.equal(result.text, text);
		};
		await refused([{ old_str: "Page one", new_str: "x" }], "edits[0]: old_str is not in index.html. Nothing was published. Read the artifact and copy the text exactly.");
		await refused([{ old_str: "Page 1", new_str: "Page" }, { old_str: "Page 1", new_str: "x" }], "edits[1]: old_str is not in index.html after the edits before it. Nothing was published. Read the artifact and copy the text exactly.");
		await refused([{ old_str: "h1", new_str: "h2" }], "edits[0]: old_str occurs 2 times in index.html. Nothing was published. Include more of the surrounding text so that it occurs once.");
		await refused([{ old_str: "Page 1", new_str: "Page 1" }], "edits[0]: old_str and new_str are the same.");
		await refused([{ old_str: "Page 1", new_str: "x" }], "Use edits alone, or publish a file with file_path and files: not both.", { file_path: "one.html" });
		await refused([{ old_str: "Page 1", new_str: "x" }], "This artifact has no file other.html. Its files: index.html.", { path: "other.html" });
		assert.equal(JSON.parse(readFileSync(join(pi.agentDir, "artifacts", id, "meta.json"), "utf8")).current, 2);

		// What I changed in the page is kept: the agent reads it first, then its edit is made in my version.
		await post(url, "_file/index.html", "<!doctype html><head></head><body><h1>Page 1</h1><p>Mine</p></body>", "PUT");
		await refused([{ old_str: "Page 1", new_str: "Page I" }], "The user edited index.html in the page since your version 2 (version 3). Read the current version of this artifact before publishing an update.");
		await call({ action: "read", url });
		assert.match((await edit([{ old_str: "Page 1", new_str: "Page I" }])).text, /· v4 ·/);
		assert.match(await (await fetch(url)).text(), /<h1>Page I<\/h1><p>Mine<\/p>/);

		// A built-in kind: the content file is edited, and must still be what the kind can show.
		const doc = (await call({ action: "publish", kind: "document", title: "Notes", file_path: "doc.md" })).details;
		assert.match((await call({ action: "publish", url: doc.url, edits: [{ old_str: "A document.", new_str: "An edited document." }] })).text, /Made 1 edit in content\.md\./);
		assert.equal((await call({ action: "read", url: doc.url })).text, "# Hello\n\nAn edited document.\n");
		const board = (await call({ action: "publish", kind: "dashboard", title: "Numbers", file_path: "board.json" })).details;
		const broken = await call({ action: "publish", url: board.url, edits: [{ old_str: '"value":3', new_str: '"value":' }] });
		assert.equal(broken.isError, true);
		assert.match(broken.text, /^content\.json/);
		assert.equal(JSON.parse(readFileSync(join(pi.agentDir, "artifacts", board.id, "meta.json"), "utf8")).current, 1);
	} finally {
		await close();
	}
});

test("artifact: what fails in a free page comes back to its session, once", async () => {
	const { pi, call, arrival, close } = await start({ files: { "page.html": "<head></head><body>Broken</body>", "doc.md": "# Hello\n" } });
	try {
		const { url, id } = (await call({ action: "publish", title: "Broken", file_path: "page.html" })).details;
		// The agent's HTML reports its errors, after the runtime; a kind's page is pi's own and does not.
		assert.match(await (await fetch(url)).text(), /<script src="\/_runtime\.js"><\/script><script src="\/_errors\.js"><\/script>/);
		const doc = (await call({ action: "publish", kind: "document", title: "Notes", file_path: "doc.md" })).details;
		assert.doesNotMatch(await (await fetch(below(doc.url, "?p=1").replace("/?p=1?", "/?p=1&"))).text(), /_errors\.js/);
		const root = (suffix) => url.replace(/\/a\/.*\?t=/, `/${suffix}?t=`);
		assert.match(await (await fetch(root("_errors.js"))).text(), /securitypolicyviolation/);
		const css = await fetch(root("_base.css"));
		assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
		assert.match(await css.text(), /--data-1:/);

		const report = (errors, version = 1) => fetch(below(url, "_error"), { method: "POST", headers: { "content-type": "application/json", "x-pi-version": String(version) }, body: JSON.stringify({ errors }) });
		const inbox = () => readFileSync(join(pi.agentDir, "artifacts", id, "inbox.jsonl"), "utf8").trim().split("\n").filter(Boolean).length;
		const from = pi.events.length;
		assert.equal((await report(["ReferenceError: chart is not defined (index.html:3:1)", "<img> could not load logo.png"])).status, 204);
		const notice = await arrival(from, "page error");
		assert.equal(
			notice.content,
			'[artifact "Broken" page error]\nVersion 1 failed in the user\'s browser:\n- ReferenceError: chart is not defined (index.html:3:1)\n- <img> could not load logo.png\nFix the page and publish it again. If an error is still there after two fixes, stop and tell the user.',
		);
		assert.deepEqual(notice.details, { id, title: "Broken", type: "error" });
		// The page is loaded again and fails the same way: the session has heard it.
		assert.equal((await report(["<img> could not load logo.png"])).status, 204);
		assert.equal(inbox(), 1);
		// A report must say which version it saw, and be a few lines of text.
		assert.equal((await fetch(below(url, "_error"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ errors: ["x"] }) })).status, 400);
		assert.equal((await report([])).status, 400);
		assert.equal((await report([1])).status, 400);
		assert.equal(inbox(), 1);
	} finally {
		await close();
	}
});

test("artifact: a comment made while the agent works waits for it to finish, and is then answered", async () => {
	const { pi, call, run, arrival, close } = await start({ files: { "page.html": "<head></head><body>Talk back</body>" } });
	try {
		const { url, id } = (await call({ action: "publish", title: "Talk back", file_path: "page.html" })).details;
		const from = pi.events.length;
		const working = run("bash", { command: "while [ ! -f release ]; do sleep 0.05; done; printf released", timeout: 20 });
		await pi.until((event) => event.type === "tool_execution_start" && event.toolName === "bash", { from, what: "bash to start" });
		assert.deepEqual(await (await post(url, "_comment", { text: "active feedback", anchor: "paragraph" })).json(), { seq: 1 });
		// The session takes it from the inbox while the tool still runs.
		const cursor = join(pi.agentDir, "artifacts", id, "inbox.cursor");
		for (let i = 0; i < 100 && readFileSync(cursor, "utf8") !== "1"; i++) await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(readFileSync(cursor, "utf8"), "1");
		writeFileSync(join(pi.cwd, "release"), "");
		const events = await working;
		assert.equal(toolResults(events, "bash")[0].text.trim(), "released");
		assert.equal((await arrival(from, "active feedback")).content, '[artifact "Talk back" comment]\nactive feedback');
		const chat = readFileSync(join(pi.agentDir, "artifacts", id, "chat.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
		assert.deepEqual(chat.map((line) => [line.role, line.text]), [["status", "Working on your request…"], ["assistant", "Seen: active feedback"]]);
	} finally {
		await close();
	}
});

test("artifact: what may be published, and capabilities need my yes", async () => {
	const { pi, call, close } = await start({
		files: {
			"page.html": "<body>Guarded</body>",
			"notes.txt": "not html",
			"empty.json": '{"title":"Slides","slides":[]}',
			"deck.json": '{"title":"Slides","slides":[{"layout":"title","title":"Hello"}]}',
			"canvas.json": '{"title":"Designs","pages":[{"id":"main","name":"Overview"}],"boards":[{"file":"boards/a.html","title":"A","page":"main","x":0,"y":0,"w":880,"h":560}],"notes":[]}',
			"board.html": "<h1>Board</h1>",
			"main.md": "# First tab\n",
			"second.md": "# Second tab\n",
			"tabs.json": '{"tabs":[{"title":"Main","file":"content.md"},{"title":"Second","file":"second.md"}]}',
			".env": "KEY=secret",
			"agent/protected.html": "<body>Protected</body>",
		},
	});
	try {
		const failed = async (args, text) => {
			const result = await call({ action: "publish", title: "Invalid", ...args });
			assert.equal(result.isError, true, JSON.stringify(args));
			assert.equal(result.text, text);
		};
		await failed({ title: undefined, file_path: "page.html" }, "A new artifact needs a title.");
		await failed({ title: " ", file_path: "page.html" }, "Use a non-empty, single-line title.");
		await failed({}, "publish needs file_path, not inline content.");
		await failed({ file_path: "notes.txt" }, "An html artifact needs an .html file_path.");
		await failed({ file_path: "missing.html" }, "Artifact operation failed: FileNotFound.");
		await failed({ file_path: "../agent/protected.html" }, "Cannot publish a protected file or agent state.");
		await failed({ file_path: "page.html", files: { "env.txt": ".env" } }, "Cannot publish a protected file or agent state.");
		await failed({ file_path: "/etc/hosts.html" }, "Artifact operation failed: FileNotFound.");
		await failed({ file_path: "page.html", files: { "hosts.txt": "/etc/hosts" } }, "Artifact files must be inside the working directory or system temp directory.");
		await failed({ file_path: "page.html", files: { "_runtime.js": "page.html" } }, "Reserved served path: _runtime.js");
		await failed({ file_path: "page.html", files: { "v/1/x.html": "page.html" } }, "Reserved served path: v/1/x.html");
		await failed({ file_path: "page.html", files: { "../x.html": "page.html" } }, "Artifact operation failed: InvalidPath.");
		await failed({ kind: "slides", file_path: "empty.json" }, "content.json — slides: expected at least one slide");
		await failed({ kind: "slides", file_path: "page.html" }, "content.json — JSON syntax: invalid JSON");
		await failed({ kind: "canvas", file_path: "canvas.json" }, "content.json — canvas board file is missing from files: boards/a.html.");
		await failed({ kind: "document", file_path: "main.md", files: { "content.json": "tabs.json" } }, "content.json — document tab is missing from files: second.md");
		// Nothing of a refused publish stays behind.
		assert.deepEqual(new Store(pi.agentDir).list(), []);

		const deck = await call({ action: "publish", kind: "slides", title: "A deck", file_path: "deck.json" });
		assert.match(await (await fetch(deck.details.url)).text(), /\/_kinds\/slides\/page\.js/);
		assert.match(await (await fetch(below(deck.details.url, "content.json"))).text(), /Hello/);
		const canvas = await call({ action: "publish", kind: "canvas", title: "Designs", file_path: "canvas.json", files: { "boards/a.html": "board.html" } });
		const board = await fetch(below(canvas.details.url, "boards/a.html"));
		assert.equal(await board.text(), "<h1>Board</h1>");
		assert.match(board.headers.get("content-security-policy"), /sandbox allow-scripts allow-same-origin/);
		// A document's tabs: the files this call does not mention are kept from the last version.
		const doc = await call({ action: "publish", kind: "document", title: "Document", file_path: "main.md", files: { "content.json": "tabs.json", "second.md": "second.md" } });
		const read = await call({ action: "read", url: doc.details.url });
		assert.deepEqual(read.details.files, ["content.json", "content.md", "second.md"]);
		assert.match(read.text, /^This document has tabs\. Read content\.json and the relevant \.md files before updating it\.\n\n# First tab\n$/);
		assert.match((await call({ action: "publish", url: doc.details.url, file_path: "main.md" })).text, /· v2 ·/);
		assert.equal(await (await fetch(below(doc.details.url, "second.md"))).text(), "# Second tab\n");
		assert.match((await call({ action: "publish", url: doc.details.url, file_path: "main.md", files: { "second.md": null } })).text, /document tab is missing from files: second\.md/);

		// A page that wants the network, or a command run for it, is published only when I allow it.
		let from = pi.events.length;
		const args = { action: "publish", title: "Guarded page", file_path: "page.html", capabilities: { network: true, live: { clock: { command: "printf now" }, notes: { file: "notes.txt" } } } };
		const guarded = await call(args);
		assert.match(guarded.text, /^Published Guarded page · v1 ·/);
		const question = pi.events.slice(from).find((event) => event.type === "extension_ui_request" && event.method === "confirm");
		assert.equal(question.title, "Allow these capabilities for the published artifact?");
		assert.equal(question.message, "Artifact: Guarded page (page.html)\nExternal network requests from the published page\nLive command (clock): printf now\nLive file (notes): notes.txt");
		const { url, id } = guarded.details;
		const meta = JSON.parse(readFileSync(join(pi.agentDir, "artifacts", id, "meta.json"), "utf8"));
		assert.deepEqual(meta.capabilities, { network: true, live: ["clock", "notes"] });
		assert.equal((await fetch(url)).headers.get("content-security-policy"), "object-src 'none'; worker-src 'none'; base-uri 'self'; frame-ancestors 'none'");
		assert.deepEqual({ ...(await (await post(url, "_live/clock", "")).json()), at: 0 }, { ok: true, text: "now", at: 0 });
		assert.equal((await (await post(url, "_live/notes", "")).json()).text, "not html");
		assert.equal((await post(url, "_live/other", "")).status, 404);
		// The next version keeps them, so it asks again, naming what it keeps.
		from = pi.events.length;
		await call({ action: "publish", url, file_path: "page.html" });
		assert.match(pi.events.slice(from).find((event) => event.type === "extension_ui_request" && event.method === "confirm").message, /^Artifact: Guarded page \(page\.html\)\nExternal network requests from the published page\nLive command \(clock\): printf now\nLive file \(notes\): .*\/notes\.txt$/);
		await failed({ file_path: "page.html", capabilities: { live: { keys: { command: "cat ~/.ssh/id_ed25519" } } } }, "Blocked: an artifact live source touches secrets.");
		await failed({ file_path: "page.html", capabilities: { live: { both: { command: "date", file: "notes.txt" } } } }, "Artifact operation failed: InvalidLiveSources.");
		assert.deepEqual(pi.events.filter((event) => event.type === "extension_error"), []);
	} finally {
		await close();
	}
});

test("artifact: a subagent has the tool, and its pages do not talk to it", { skip: !hasRex }, async () => {
	const seen = { tools: [] };
	const pi = await startPi(
		(request) => {
			const { last } = request;
			if (request.system.includes("<subagent_role>")) {
				seen.tools = request.tools;
				if (last.role === "user") return { tool: "artifact", args: { action: "publish", title: "From a child", file_path: "page.html" } };
				return { text: `Outcome: succeeded\n${last.text}` };
			}
			if (last.text.includes("report from maker")) return { text: "reported" };
			if (last.role === "user") return { tool: "subagent", args: { action: "message", agent: "maker", message: "publish the page", profile: "general" } };
			if (last.text.includes("Started subagent")) return { tool: "subagent", args: { action: "wait" } };
			return { text: "done" };
		},
		{ rex: true, files: { "page.html": "<body>Child page</body>" }, env: { PI_ARTIFACT_NO_OPEN: "1" } },
	);
	const store = new Store(pi.agentDir);
	try {
		const events = await pi.run("go");
		assert.ok(seen.tools.includes("artifact"));
		const report = events.find((event) => event.type === "message_end" && event.message?.customType === "chat" && event.message.content.includes("report from maker"));
		assert.match(report.message.content, /Published From a child · v1 · http/);
		const [meta] = store.list();
		assert.equal(meta.title, "From a child");
		// A message sent from the child's page stays in the inbox: the child does not watch it.
		store.appendInbox(meta.id, { type: "message", text: "anyone there?" });
		await new Promise((resolve) => setTimeout(resolve, 2500));
		assert.equal(JSON.parse(readFileSync(join(pi.agentDir, "artifacts", meta.id, "inbox.cursor"), "utf8")), 0);
		assert.ok(!pi.events.some((event) => JSON.stringify(event).includes("anyone there?")));
	} finally {
		await store.stopServer();
		await pi.close();
	}
});
