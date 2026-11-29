// The thinking half of the graph board (graph.ts, artifact/assets/kinds/graph): what a board
// holds, how it reads as words for the agent, and how the agent's changes are applied to it.
// Pure functions, so they can be tested without a browser.

/**
 * `by`: who drew it. `textBy`: who wrote its words, when that is not who drew it, so a box of
 * mine that pi only renamed keeps my outline. `state`: "new" is the agent's suggestion until I
 * keep it; "wrong" is its mark.
 */
interface Drawn {
	id: string;
	text?: string;
	by?: "me" | "pi";
	textBy?: "pi";
	state?: "new" | "wrong";
	note?: string;
}
export const SHAPES = ["rect", "oval", "diamond", "cylinder", "text"] as const;
export type Shape = (typeof SHAPES)[number];
export interface Box extends Drawn {
	x: number;
	y: number;
	text: string;
	/** A plain box when left out. */
	shape?: Shape;
	/** Set once I resize it; until then a box is as big as its words. */
	w?: number;
	h?: number;
	/** The cell the agent put it in. x and y follow from the grid until I move the box myself. */
	col?: number;
	row?: number;
}
export interface Arrow extends Drawn {
	from: string;
	to: string;
}
export interface Graph {
	title: string;
	nodes: Box[];
	edges: Arrow[];
}

/** A box is as wide as its words; the page draws with the same numbers (page.js). */
export const BOX = { height: 46, min: 110, char: 9, pad: 36, gap: 70, line: 20 };
export const boxWidth = (text: string) => Math.max(BOX.min, [...text].length * BOX.char + BOX.pad);

/** The words of a box as rows of at most `max` characters: broken between words, and inside a word only when it is longer than a row. */
export function wrap(text: string, max: number): string[] {
	const rows: string[] = [];
	let row = "";
	for (let word of text.split(" ")) {
		while ([...word].length > max) {
			if (row) rows.push(row);
			row = "";
			rows.push([...word].slice(0, max).join(""));
			word = [...word].slice(max).join("");
		}
		if (row && [...row].length + 1 + [...word].length > max) {
			rows.push(row);
			row = word;
		} else row = row ? `${row} ${word}` : word;
	}
	if (row || !rows.length) rows.push(row);
	return rows;
}

/** How big a box is drawn, and its words row by row: the size I gave it, or the size of its words. */
export function boxSize(node: { text: string; shape?: Shape; w?: number; h?: number }): { w: number; h: number; rows: string[] } {
	const roomy = node.shape === "diamond" ? 44 : node.shape === "oval" ? 16 : 0;
	const w = node.w ?? boxWidth(node.text) + roomy;
	const rows = node.w ? wrap(node.text, Math.max(4, Math.floor((w - 20 - roomy) / BOX.char))) : [node.text];
	return { w, h: Math.max(node.h ?? (node.shape === "diamond" ? 62 : BOX.height), rows.length * BOX.line + 22), rows };
}

const oneLine = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** A board as it is stored; anything that is not a box or an arrow between two boxes is left out. */
export function parseGraph(source: string | Buffer): Graph {
	const value = JSON.parse(source.toString()) as { title?: unknown; nodes?: unknown; edges?: unknown };
	const drawn = (item: any): Drawn => ({
		id: String(item.id),
		...(item.by === "pi" ? { by: "pi" as const } : {}),
		...(item.textBy === "pi" && item.by !== "pi" ? { textBy: "pi" as const } : {}),
		...(item.state === "new" || item.state === "wrong" ? { state: item.state } : {}),
		...(oneLine(item.note) ? { note: oneLine(item.note) } : {}),
	});
	const nodes: Box[] = (Array.isArray(value.nodes) ? value.nodes : []).filter((node: any) => node && typeof node.id === "string").map((node: any) => ({
		...drawn(node),
		x: finite(node.x),
		y: finite(node.y),
		text: oneLine(node.text),
		...(SHAPES.includes(node.shape) && node.shape !== "rect" ? { shape: node.shape as Shape } : {}),
		...(finite(node.w) > 0 && finite(node.h) > 0 ? { w: finite(node.w), h: finite(node.h) } : {}),
		...(Number.isInteger(node.col) && Number.isInteger(node.row) ? { col: node.col as number, row: node.row as number } : {}),
	}));
	const ids = new Set(nodes.map((node) => node.id));
	const edges: Arrow[] = (Array.isArray(value.edges) ? value.edges : [])
		.filter((edge: any) => edge && typeof edge.id === "string" && ids.has(edge.from) && ids.has(edge.to))
		.map((edge: any) => ({ ...drawn(edge), from: edge.from, to: edge.to, ...(oneLine(edge.text) ? { text: oneLine(edge.text) } : {}) }));
	return { title: oneLine(value.title) || "Graph", nodes, edges };
}

/** What each box is called: its words, with its id when two boxes say the same. */
function names(graph: Graph): Map<string, string> {
	const count = new Map<string, number>();
	for (const node of graph.nodes) count.set(node.text.toLowerCase(), (count.get(node.text.toLowerCase()) ?? 0) + 1);
	return new Map(graph.nodes.map((node) => [node.id, !node.text ? `(empty box ${node.id})` : count.get(node.text.toLowerCase())! > 1 ? `${node.text} (${node.id})` : node.text]));
}

const remark = (item: Drawn) => (item.state === "wrong" ? ` (marked wrong${item.note ? `: ${item.note}` : ""})` : item.state === "new" ? " (added by you, not kept by me yet)" : "");

/** The board as lines: the boxes, then the arrows between them, each with its id. Undefined for an empty board. */
export function describeGraph(graph: Graph): string | undefined {
	if (!graph.nodes.length) return undefined;
	const name = names(graph);
	return [
		"Boxes:",
		...graph.nodes.map((node) => `- [${node.id}] ${name.get(node.id)}${node.shape ? ` (${node.shape === "text" ? "plain text" : node.shape})` : ""} · ${node.col === undefined ? `x ${node.x}, y ${node.y}` : `col ${node.col}, row ${node.row}`}${remark(node)}`),
		"Arrows:",
		...(graph.edges.length ? graph.edges.map((edge) => `- [${edge.id}] ${name.get(edge.from)} → ${name.get(edge.to)}${edge.text ? `: ${edge.text}` : ""}${remark(edge)}`) : ["- (none)"]),
	].join("\n");
}

// --- the agent's changes -----------------------------------------------------------------

export interface Op {
	op: "add_box" | "move" | "connect" | "mark" | "set_text" | "set_shape" | "remove";
	/** The box or arrow a mark, set_text or remove is about: its id, a box's words, or "A → B". */
	id?: string;
	text?: string;
	from?: string;
	to?: string;
	/** add_box, move: the cell of the grid it goes in. */
	col?: number;
	row?: number;
	/** add_box, move: the box it goes next to, and on which side of it. */
	near?: string;
	side?: Side;
	/** add_box, set_shape: what the box looks like. */
	shape?: Shape;
	state?: "wrong" | "ok";
	note?: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function findBox(graph: Graph, ref: string | undefined, what: string): Box {
	if (!ref?.trim()) throw new Error(`${what} is missing: give a box's id or its words.`);
	const found = graph.nodes.filter((node) => node.id === ref.trim());
	const named = found.length ? found : graph.nodes.filter((node) => same(node.text, ref));
	if (named.length === 1) return named[0]!;
	throw new Error(named.length ? `"${ref}" names ${named.length} boxes: use an id (${named.map((node) => node.id).join(", ")}).` : `No box "${ref}". The boxes: ${graph.nodes.map((node) => `[${node.id}] ${node.text}`).join(", ") || "(none)"}.`);
}

function find(graph: Graph, ref: string | undefined): Box | Arrow {
	const text = ref?.trim() ?? "";
	const edge = graph.edges.find((one) => one.id === text);
	if (edge) return edge;
	const ends = /^(.+?)\s*(?:→|->)\s*(.+)$/.exec(text);
	if (ends) {
		const from = findBox(graph, ends[1], "The arrow's start");
		const to = findBox(graph, ends[2], "The arrow's end");
		const between = graph.edges.find((one) => one.from === from.id && one.to === to.id);
		if (!between) throw new Error(`No arrow from "${from.text}" to "${to.text}".`);
		return between;
	}
	return findBox(graph, ref, "id");
}

// Where the agent's boxes go. The agent says how they are arranged: a cell of a grid for a
// drawing of its own, or a side of a box that is already there. It cannot see how wide a box
// is once its words are drawn, so the sums in pixels are done here.

export const SIDES = ["right", "below", "left", "above"] as const;
export type Side = (typeof SIDES)[number];

/** The room an arrow's label needs between the two boxes it joins. */
const labelRoom = (text?: string) => (text ? [...text].length * BOX.char + 56 : 0);
const rect = (node: Box) => ({ x: node.x, y: node.y, ...boxSize(node) });

/**
 * The boxes on the grid get their place: a column is as wide as its widest box and a row as
 * tall as its tallest, with room between them for the labels of the arrows that cross. Boxes
 * I placed by hand are not on the grid; the grid starts below them.
 */
function layGrid(graph: Graph, floating: ReadonlySet<string>): void {
	const grid = graph.nodes.filter((node) => node.col !== undefined && node.row !== undefined);
	if (!grid.length) return;
	const free = graph.nodes.filter((node) => node.col === undefined && !floating.has(node.id)).map(rect);
	const origin = free.length ? { x: Math.min(...free.map((box) => box.x)), y: Math.max(...free.map((box) => box.y + box.h)) + 90 } : { x: 0, y: 0 };
	const on = new Map(grid.map((node) => [node.id, node]));
	const cols = [...new Set(grid.map((node) => node.col!))].sort((a, b) => a - b);
	const rows = [...new Set(grid.map((node) => node.row!))].sort((a, b) => a - b);
	const size = new Map(grid.map((node) => [node.id, boxSize(node)]));
	const wide = cols.map((col) => Math.max(...grid.filter((node) => node.col === col).map((node) => size.get(node.id)!.w)));
	const tall = rows.map((row) => Math.max(...grid.filter((node) => node.row === row).map((node) => size.get(node.id)!.h)));
	/** The widest label among the arrows that join two neighbouring columns (or rows). */
	const between = (at: (node: Box) => number, low: number, high: number) =>
		Math.max(
			0,
			...graph.edges.map((edge) => {
				const a = on.get(edge.from);
				const b = on.get(edge.to);
				return a && b && Math.min(at(a), at(b)) === low && Math.max(at(a), at(b)) === high ? labelRoom(edge.text) : 0;
			}),
		);
	let x = origin.x;
	const left = cols.map((col, i) => {
		if (i) x += Math.max(BOX.gap, between((node) => node.col!, cols[i - 1]!, col));
		const at = x;
		x += wide[i]!;
		return at;
	});
	let y = origin.y;
	const top = rows.map((row, i) => {
		if (i) y += between((node) => node.row!, rows[i - 1]!, row) ? 96 : 64;
		const at = y;
		y += tall[i]!;
		return at;
	});
	for (const node of grid) {
		const i = cols.indexOf(node.col!);
		const j = rows.indexOf(node.row!);
		node.x = Math.round(left[i]! + (wide[i]! - size.get(node.id)!.w) / 2);
		node.y = Math.round(top[j]! + (tall[j]! - size.get(node.id)!.h) / 2);
	}
}

/** `node` goes on one side of `anchor`, in line with it, and slides along that side until it is in nobody's way. */
function layBeside(graph: Graph, node: Box, anchor: Box, side: Side, unplaced: ReadonlySet<string>): void {
	const beside = rect(anchor);
	const mine = boxSize(node);
	const joined = graph.edges.find((edge) => (edge.from === anchor.id && edge.to === node.id) || (edge.from === node.id && edge.to === anchor.id));
	const sideways = side === "right" || side === "left";
	const gap = sideways ? Math.max(BOX.gap, labelRoom(joined?.text)) : joined?.text ? 96 : 64;
	let x = side === "right" ? beside.x + beside.w + gap : side === "left" ? beside.x - mine.w - gap : Math.round(beside.x + (beside.w - mine.w) / 2);
	let y = side === "below" ? beside.y + beside.h + gap : side === "above" ? beside.y - mine.h - gap : Math.round(beside.y + (beside.h - mine.h) / 2);
	const others = graph.nodes.filter((other) => other.id !== node.id && !unplaced.has(other.id)).map(rect);
	const blocked = () => others.some((other) => x < other.x + other.w + 24 && other.x < x + mine.w + 24 && y < other.y + other.h + 24 && other.y < y + mine.h + 24);
	for (let tries = 0; tries < 80 && blocked(); tries++) {
		if (sideways) y += 30;
		else x += 30;
	}
	node.x = x;
	node.y = y;
}

function shapeOf(value: unknown): Shape | undefined {
	if (value === undefined) return undefined;
	if (!SHAPES.includes(value as Shape)) throw new Error(`Unknown shape "${String(value)}": use ${SHAPES.join(", ")}.`);
	return value === "rect" ? undefined : (value as Shape);
}

/**
 * The board after the agent's changes, and one line per change. What it adds is its own
 * ("pi") and only a suggestion ("new") until I keep it. Where a box goes is the agent's call
 * (a cell of the grid, or a side of another box); the places are worked out once all its
 * changes are made, when the arrows and their labels are known. A change that cannot be made
 * throws, and then none of them is made.
 */
export function applyOps(source: Graph, ops: readonly Op[], newId: (prefix: string) => string): { graph: Graph; done: string[] } {
	const graph: Graph = structuredClone(source);
	const done: string[] = [];
	/** Boxes that go beside another one: id -> the box it goes beside, and the side. */
	const floating = new Map<string, { anchor: string; side: Side }>();

	/** Where a box goes, as the agent said it: returns the words for it. */
	const put = (node: Box, op: Op): string => {
		floating.delete(node.id);
		delete node.col;
		delete node.row;
		if (op.col !== undefined || op.row !== undefined) {
			if (!Number.isInteger(op.col) || !Number.isInteger(op.row) || op.col! < 0 || op.row! < 0 || op.col! > 60 || op.row! > 60) throw new Error("A cell needs both col and row, whole numbers from 0 to 60.");
			const taken = graph.nodes.find((other) => other.id !== node.id && other.col === op.col && other.row === op.row);
			if (taken) throw new Error(`The cell col ${op.col}, row ${op.row} is taken by [${taken.id}] ${taken.text}: choose another cell, or move that box first.`);
			node.col = op.col;
			node.row = op.row;
			return `at col ${op.col}, row ${op.row}`;
		}
		if (op.side !== undefined && !SIDES.includes(op.side)) throw new Error(`Unknown side "${String(op.side)}": use ${SIDES.join(", ")}.`);
		const anchor = op.near ? findBox(graph, op.near, "near") : graph.nodes.filter((other) => other.id !== node.id).at(-1);
		if (!anchor) return "as the first box";
		if (anchor.id === node.id) throw new Error("A box cannot go next to itself.");
		const side = op.side ?? (op.near ? "right" : "below");
		floating.set(node.id, { anchor: anchor.id, side });
		return `${side === "right" || side === "left" ? `${side} of` : side} ${anchor.text}`;
	};

	for (const op of ops) {
		const text = oneLine(op.text);
		if (op.op === "add_box") {
			if (!text) throw new Error("add_box needs text: the words in the box.");
			const shape = shapeOf(op.shape);
			const node: Box = { id: newId("p"), x: 0, y: 0, text, ...(shape ? { shape } : {}), by: "pi", state: "new" };
			const where = put(node, op);
			graph.nodes.push(node);
			done.push(`Added box [${node.id}] ${text} ${where}`);
		} else if (op.op === "move") {
			const box = findBox(graph, op.id, "id");
			if (box.by !== "pi") throw new Error(`[${box.id}] ${box.text} is the user's box: it stays where they put it.`);
			done.push(`Moved [${box.id}] ${box.text} ${put(box, op)}`);
		} else if (op.op === "connect") {
			const from = findBox(graph, op.from, "from");
			const to = findBox(graph, op.to, "to");
			if (from.id === to.id) throw new Error("An arrow needs two different boxes.");
			const edge = graph.edges.find((one) => one.from === from.id && one.to === to.id);
			if (edge) {
				if (text && text !== edge.text) {
					edge.text = text;
					if (edge.by !== "pi") edge.textBy = "pi";
				}
				done.push(`The arrow [${edge.id}] ${from.text} → ${to.text} was already there${text ? `; its label is now "${text}"` : ""}`);
			} else {
				const added: Arrow = { id: newId("q"), from: from.id, to: to.id, ...(text ? { text } : {}), by: "pi", state: "new" };
				graph.edges.push(added);
				done.push(`Added arrow [${added.id}] ${from.text} → ${to.text}`);
			}
		} else if (op.op === "mark") {
			const item = find(graph, op.id);
			if (op.state === "ok") {
				delete item.state;
				delete item.note;
			} else {
				item.state = "wrong";
				if (oneLine(op.note)) item.note = oneLine(op.note);
			}
			done.push(`Marked [${item.id}] ${op.state === "ok" ? "as fine" : "as wrong"}`);
		} else if (op.op === "set_text") {
			const item = find(graph, op.id);
			if (!text && "x" in item) throw new Error("A box needs words: use remove to take it away.");
			if (text) item.text = text;
			else delete item.text;
			// Only the words are the agent's: the box or arrow stays whose it was.
			if (item.by !== "pi" && text) item.textBy = "pi";
			else delete item.textBy;
			done.push(`[${item.id}] now reads "${text}"`);
		} else if (op.op === "set_shape") {
			const box = findBox(graph, op.id, "id");
			const shape = shapeOf(op.shape ?? "rect");
			if (shape) box.shape = shape;
			else delete box.shape;
			done.push(`[${box.id}] is now a ${shape ?? "rect"}`);
		} else if (op.op === "remove") {
			const item = find(graph, op.id);
			graph.nodes = graph.nodes.filter((node) => node.id !== item.id);
			graph.edges = graph.edges.filter((edge) => edge.id !== item.id && edge.from !== item.id && edge.to !== item.id);
			floating.delete(item.id);
			for (const [id, spot] of floating) if (spot.anchor === item.id) floating.delete(id);
			done.push(`Removed [${item.id}]`);
		} else {
			throw new Error(`Unknown op "${String((op as { op?: unknown }).op)}": use add_box, move, connect, mark, set_text, set_shape or remove.`);
		}
	}

	// The grid first, then each box that goes beside another, in the order they were given.
	const unplaced = new Set(floating.keys());
	layGrid(graph, unplaced);
	for (const [id, spot] of floating) {
		const node = graph.nodes.find((one) => one.id === id);
		const anchor = graph.nodes.find((one) => one.id === spot.anchor);
		if (node && anchor) layBeside(graph, node, anchor, spot.side, unplaced);
		unplaced.delete(id);
	}
	return { graph, done };
}

// --- what the agent is told ----------------------------------------------------------------

const PREFIX = "Graph: ";
/** What the board sends when I press Enter with nothing typed, and what /graph check sends. */
export const CHECK = "check";

/**
 * A message from the board, with the drawing as it is at that moment. A check asks for a
 * verdict first; anything else is a question to answer briefly, because the board shows
 * only the first lines of the reply.
 */
export function boardMessage(title: string, text: string, graph: Graph): string {
	const topic = title.startsWith(PREFIX) ? title.slice(PREFIX.length) : title;
	const board = describeGraph(graph) ?? "(the board is empty)";
	if (text.trim().toLowerCase() === CHECK) {
		return [
			`[graph ${JSON.stringify(topic)} check]`,
			"I drew this to show how I think it works:",
			"",
			board,
			"",
			"Check it against the code and what we have established in this session; look things up when you are not sure.",
			"Start your reply with YES or NO on a line of its own. YES means every box and arrow is right and nothing essential is missing.",
			"On NO, show it on the board with the graph tool before you answer: mark each wrong box or arrow as wrong, with a note of at most eight words, and add the boxes and arrows that are missing. Then write at most four lines, each naming one box or arrow in my own words and saying what is wrong or missing.",
			"After YES, add at most one line. Do not redraw or re-explain the whole thing unless I ask.",
		].join("\n");
	}
	return [`[graph ${JSON.stringify(topic)} message from the board]`, text.trim(), "", "The board as it is now:", board, "", "I am looking at the board, which shows only the first lines of your reply: answer in at most three short lines, and change the board with the graph tool when that says it better than words."].join("\n");
}
