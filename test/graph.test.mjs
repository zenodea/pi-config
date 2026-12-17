import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import page from "../extensions/artifact/assets/kinds/graph/page.js";
import { Store } from "../extensions/artifact/store.ts";
import { content } from "../extensions/artifact/validate.ts";
import { applyOps, boxWidth, parseGraph } from "../extensions/lib/graph.ts";
import { lastReply, startPi, toolResults } from "./harness.mjs";

const box = (id, text, x = 0, y = 0) => ({ id, x, y, text });
const drawing = () => ({
	title: "Graph: how a request reaches the model",
	nodes: [box("n1", "Client"), box("n2", "Gateway", 200), box("n3", "OpenAI", 400)],
	edges: [{ id: "e1", from: "n1", to: "n3", text: "asks" }],
});
const ids = () => {
	let n = 0;
	return (prefix) => `${prefix}${++n}`;
};

test("graph: the agent's changes are suggestions and marks, made all together or not at all", () => {
	const graph = parseGraph(JSON.stringify(drawing()));
	const { graph: next, done } = applyOps(
		graph,
		[
			{ op: "mark", id: "Client → OpenAI", state: "wrong", note: "goes through the  Gateway" },
			{ op: "connect", from: "client", to: "n2" },
			{ op: "add_box", text: "Rate limit", near: "Gateway", side: "below" },
			{ op: "connect", from: "Gateway", to: "Rate limit", text: "counts" },
			{ op: "set_text", id: "n3", text: "OpenAI API" },
			{ op: "add_box", text: "Key store", near: "Gateway", shape: "cylinder" },
			{ op: "set_shape", id: "Client", shape: "oval" },
		],
		ids(),
	);
	assert.deepEqual(done, ["Marked [e1] as wrong", "Added arrow [q1] Client → Gateway", "Added box [p2] Rate limit below Gateway", "Added arrow [q3] Gateway → Rate limit", '[n3] now reads "OpenAI API"', "Added box [p4] Key store right of Gateway", "[n1] is now a oval"]);
	// Only the words of my box are the agent's; a box it drew is its own altogether.
	assert.deepEqual([next.nodes[2].by, next.nodes[2].textBy], [undefined, "pi"]);
	assert.deepEqual([next.nodes[3].by, next.nodes[3].textBy, next.nodes[4].shape, next.nodes[0].shape], ["pi", undefined, "cylinder", "oval"]);
	assert.throws(() => applyOps(graph, [{ op: "add_box", text: "X", shape: "star" }], ids()), /Unknown shape "star": use rect, oval, diamond, cylinder, text\./);
	// Below Gateway: under its middle, with room for the arrow's label. Right of Gateway is where
	// OpenAI API is, so that box slides down that side until it is in nobody's way.
	const at = (text) => { const node = next.nodes.find((one) => one.text === text); return [node.x, node.y]; };
	assert.deepEqual(at("Rate limit"), [200 + (boxWidth("Gateway") - boxWidth("Rate limit")) / 2, 46 + 96]);
	assert.deepEqual(at("Key store"), [200 + boxWidth("Gateway") + 70, 90]);
	assert.deepEqual(at("Gateway"), [200, 0]);
	// The board it was given is untouched, and what the page saves of it is accepted.
	assert.equal(graph.edges[0].state, undefined);
	assert.equal(content("graph", Buffer.from(JSON.stringify(next))), undefined);
	assert.match(content("graph", Buffer.from(JSON.stringify({ title: "x", nodes: [box("a", "A")], edges: [{ id: "e", from: "a", to: "b" }] }))), /edges\[0\]\.to/);

	const cleared = applyOps(next, [{ op: "mark", id: "e1", state: "ok" }, { op: "remove", id: "Gateway" }], ids()).graph;
	assert.deepEqual(cleared.nodes.map((node) => node.text), ["Client", "OpenAI API", "Rate limit", "Key store"]);
	assert.deepEqual(cleared.edges.map((edge) => [edge.id, edge.state]), [["e1", undefined]]);
	assert.throws(() => applyOps(graph, [{ op: "add_box", text: "X" }, { op: "remove", id: "Nowhere" }], ids()), /No box "Nowhere"\. The boxes: \[n1\] Client, \[n2\] Gateway, \[n3\] OpenAI, \[p1\] X\./);
	assert.throws(() => applyOps(graph, [{ op: "mark", id: "Gateway → Client" }], ids()), /No arrow from "Gateway" to "Client"\./);
	assert.throws(() => applyOps(graph, [{ op: "move", id: "Client", col: 0, row: 0 }], ids()), /\[n1\] Client is the user's box: it stays where they put it\./);
});

test("graph: the page keeps my changes and takes in pi's", () => {
	const base = drawing();
	// I moved Client, renamed OpenAI, deleted Gateway and drew a new box, while pi marked the
	// arrow wrong, renamed Client, added a box and an arrow, and moved OpenAI.
	const mine = { ...drawing(), nodes: [box("n1", "Client", 50, 60), box("n3", "OpenAI API", 400), box("n9", "Mine", 0, 200)], edges: drawing().edges };
	const theirs = {
		...drawing(),
		nodes: [box("n1", "Browser"), box("n2", "Gateway", 200), box("n3", "OpenAI", 420), { ...box("p1", "Cache", 300, 100), by: "pi", state: "new" }],
		edges: [{ id: "e1", from: "n1", to: "n3", text: "asks", state: "wrong", note: "via the Gateway" }, { id: "q1", from: "n2", to: "p1", by: "pi", state: "new" }, { id: "q2", from: "n1", to: "p1", by: "pi", state: "new" }],
	};
	const merged = page.merge(base, mine, theirs);
	assert.deepEqual(merged.nodes, [box("n1", "Browser", 50, 60), box("n3", "OpenAI API", 420), box("n9", "Mine", 0, 200), { ...box("p1", "Cache", 300, 100), by: "pi", state: "new" }]);
	// The arrow to the box I deleted goes with it.
	assert.deepEqual(merged.edges.map((edge) => [edge.id, edge.state]), [["e1", "wrong"], ["q2", "new"]]);
	// Nothing of mine changed: the board is theirs. Nothing of theirs changed: it is mine.
	assert.deepEqual(page.merge(base, base, theirs), { title: theirs.title, nodes: theirs.nodes, edges: theirs.edges });
	assert.deepEqual(page.merge(base, mine, base).nodes, mine.nodes);
});

test("graph: /graph opens a board, drawing wakes nobody, a check gets a verdict and pi's marks", async () => {
	const asked = [];
	const pi = await startPi(
		({ last }) => {
			if (last.role !== "tool") asked.push(last.text);
			if (last.text.includes("[graph") && last.text.includes("check]")) return { tool: "graph", args: { action: "edit", ops: [{ op: "mark", id: "e1", state: "wrong", note: "via the Gateway" }, { op: "connect", from: "Client", to: "Gateway" }] } };
			if (last.text.includes("message from the board")) return { text: "Because the Gateway holds the key." };
			return { text: "NO\nClient → OpenAI: requests go through the Gateway." };
		},
		{ env: { PI_ARTIFACT_NO_OPEN: "1" } },
	);
	try {
		const store = new Store(pi.agentDir);
		// Nothing drawn yet: /graph check only says so.
		await pi.request({ type: "prompt", message: "/graph check" });
		await pi.request({ type: "prompt", message: "/graph how a request reaches the model" });
		const [meta] = store.list();
		assert.deepEqual([meta.title, meta.kind, meta.session !== null], ["Graph: how a request reaches the model", "graph", true]);
		// The same topic again opens the same board.
		await pi.request({ type: "prompt", message: "/graph how a request reaches the model" });
		assert.equal(store.list().length, 1);
		// I draw: the page saves my edit, and the agent is left alone.
		store.editFile(meta.id, meta.current, "content.json", Buffer.from(JSON.stringify(drawing())));
		await sleep(1500);
		assert.deepEqual(asked, []);

		// The check: the agent marks the board, then gives its verdict, which the board shows too.
		let from = pi.events.length;
		await pi.request({ type: "prompt", message: "/graph" });
		const settled = await pi.until((event) => event.type === "agent_settled", { from, what: "the check to be answered" });
		const events = pi.events.slice(from, pi.events.indexOf(settled) + 1);
		assert.match(asked[0], /^\[graph "how a request reaches the model" check\]/);
		assert.match(toolResults(events, "graph")[0].text, /^Marked \[e1\] as wrong\nAdded arrow \[q\w+\] Client → Gateway\n\nGraph: how a request reaches the model, as it is now:\nBoxes:\n- \[n1\] Client · x 0, y 0\n/);
		assert.equal(lastReply(events), "NO\nClient → OpenAI: requests go through the Gateway.");
		const board = parseGraph(store.readFile(meta.id, undefined, "content.json"));
		assert.deepEqual(board.edges.map((edge) => [edge.from, edge.to, edge.by ?? "me", edge.state, edge.note]), [["n1", "n3", "me", "wrong", "via the Gateway"], ["n1", "n2", "pi", "new", undefined]]);
		assert.ok(store.readChat(meta.id).some((line) => line.role === "assistant" && line.text.startsWith("NO\n")));
		// pi's change left the board mine: what I type on it still arrives here.
		assert.equal(store.readMeta(meta.id).session, meta.session);

		// A question typed on the board arrives with the drawing, and its answer goes back to the board.
		from = pi.events.length;
		store.appendChat(meta.id, "user", 'About the arrow "Client → OpenAI": why?', null);
		await pi.until((event) => event.type === "agent_settled", { from, what: "the question to be answered" });
		assert.match(asked.at(-1), /^\[graph "how a request reaches the model" message from the board\]\nAbout the arrow "Client → OpenAI": why\?\n\nThe board as it is now:\nBoxes:\n- \[n1\] Client · x 0, y 0\n/);
		assert.equal(store.readChat(meta.id).at(-1).text, "Because the Gateway holds the key.");
	} finally {
		await pi.close();
	}
});
