/**
 * Checks a kind's content file before it is published or saved from the page.
 * The field paths and wording are the ones the pages themselves use, so the
 * agent and the person read the same diagnostics: "content.json — slides[0].layout:
 * expected title or bullets or ...". Each function returns the first problem, or
 * undefined when there is none.
 *
 * Run by plain node too (the server): erasable syntax only.
 */

import { isUtf8 } from "node:buffer";
import { basename, dirname, extname } from "node:path";
import { type Kind, validatePath } from "./store.ts";

type Json = unknown;
type Text = "nonempty" | "plain" | "asset" | "column";

/** Thrown inside a check with the finished message; never leaves this file. */
class Invalid extends Error {}

const SYNTAX = "content.json — JSON syntax: invalid JSON";

export function content(kind: Kind, bytes: Buffer): string | undefined {
	if (kind === "html") return undefined;
	if (kind === "document") return isUtf8(bytes) ? undefined : "content.md — Markdown: expected UTF-8 text";
	return checked(bytes, (value) => validate(kind, value));
}

/** A file the person saved from the page: only the files a kind gives meaning to are checked. */
export function editedFile(kind: Kind, path: string, bytes: Buffer): string | undefined {
	if (kind === "document" && path === "content.json") return documentTabs(bytes);
	if (kind === "document" && path.endsWith(".md")) return content(kind, bytes);
	if (path === "content.json") return content(kind, bytes);
	return undefined;
}

/** A document's content.json: the list of its tabs. */
export function documentTabs(bytes: Buffer): string | undefined {
	return checked(bytes, tabManifest);
}

function checked(bytes: Buffer, check: (value: Json) => void): string | undefined {
	let value: Json;
	try {
		if (!isUtf8(bytes)) return SYNTAX;
		value = JSON.parse(bytes.toString("utf8"));
	} catch {
		return SYNTAX;
	}
	try {
		check(value);
	} catch (error) {
		if (error instanceof Invalid) return error.message;
		throw error;
	}
	return undefined;
}

const isObject = (value: Json): value is Record<string, Json> => typeof value === "object" && value !== null && !Array.isArray(value);
const field = (value: Json, name: string): Json => (isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined);
const finite = (value: Json): value is number => typeof value === "number" && Number.isFinite(value);
const idx = (path: string, i: number) => `${path}[${i}]`;
const key = (path: string, name: string) => `${path}.${name}`;

function bad(path: string, detail: string): never {
	throw new Invalid(`content.json — ${path}: ${detail}`);
}

function expect(ok: boolean, path: string, detail: string): asserts ok {
	if (!ok) bad(path, `expected ${detail}`);
}

function array(value: Json, path: string): Json[] {
	expect(Array.isArray(value), path, "an array");
	return value as Json[];
}

function object(value: Json, path: string): void {
	expect(isObject(value), path, "an object");
}

function text(value: Json, path: string, mode: Text): void {
	if (mode === "column" && Array.isArray(value)) {
		value.forEach((part, i) => text(part, idx(path, i), "plain"));
		return;
	}
	const plain = mode === "plain" || mode === "column";
	expect(typeof value === "string" && (plain || value.trim().length > 0), path, plain ? "a string" : "a non-empty string");
	if (mode === "asset") {
		const rel = (value as string).startsWith("./") ? (value as string).slice(2) : (value as string);
		try {
			validatePath(rel);
		} catch {
			bad(path, "expected a relative asset path in this artifact");
		}
		expect(rel[0] !== "_" && rel.split("/")[0] !== "v" && !/[?#]/.test(rel), path, "a relative asset path in this artifact");
	}
}

function choice(value: Json, path: string, choices: string[]): string {
	expect(typeof value === "string" && choices.includes(value), path, choices.join(" or "));
	return value as string;
}

function strings(value: Json, path: string): number {
	const entries = array(value, path);
	entries.forEach((entry, i) => text(entry, idx(path, i), "nonempty"));
	return entries.length;
}

function boundedInt(value: Json, path: string, min: number, max: number): number {
	expect(typeof value === "number" && Number.isInteger(value) && value >= min && value <= max, path, `an integer from ${min} to ${max}`);
	return value as number;
}

function color(value: Json, path: string): void {
	expect(typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value), path, "a #rrggbb color");
}

/** x and y, and with `sized` a positive w and h. */
function frame(value: Json, path: string, sized: boolean): void {
	for (const name of ["x", "y"]) expect(finite(field(value, name)), key(path, name), "a finite number");
	if (!sized) return;
	for (const name of ["w", "h"]) {
		const side = field(value, name);
		expect(finite(side) && side > 0, key(path, name), "a positive finite number");
	}
}

/** A list of { id, label } objects; returns the ids. */
function ids(list: Json, path: string): Set<string> {
	const found = new Set<string>();
	array(list, path).forEach((element, i) => {
		const p = idx(path, i);
		object(element, p);
		const id = field(element, "id");
		text(id, key(p, "id"), "nonempty");
		text(field(element, "label"), key(p, "label"), "nonempty");
		if (found.has(id as string)) bad(key(p, "id"), `duplicate id ${id}`);
		found.add(id as string);
	});
	return found;
}

function ref(id: Json, path: string, found: Set<string>, name: string): void {
	text(id, path, "nonempty");
	if (!found.has(id as string)) bad(path, `unknown ${name} ${id}`);
}

function tabManifest(value: Json): void {
	object(value, "content");
	const tabs = array(field(value, "tabs"), "tabs");
	expect(tabs.length > 0, "tabs", "at least one tab");
	const seen = new Set<string>();
	tabs.forEach((tab, i) => {
		const p = idx("tabs", i);
		object(tab, p);
		text(field(tab, "title"), key(p, "title"), "nonempty");
		const fp = key(p, "file");
		const file = field(tab, "file");
		if (typeof file !== "string") bad(fp, "expected a canonical .md path");
		try {
			validatePath(file);
		} catch {
			bad(fp, "expected a canonical .md path");
		}
		const first = file.split("/")[0];
		const parent = dirname(file) === "." ? "" : dirname(file);
		const canonical = first[0] !== "_" && first !== "v" && file.endsWith(".md") && basename(file).length > 3 && /^[A-Za-z0-9_\-/]*$/.test(parent) && /^[A-Za-z0-9_\-.]*$/.test(basename(file));
		expect(canonical && !seen.has(file), fp, "a unique canonical .md path");
		seen.add(file);
	});
}

function validate(kind: Kind, value: Json): void {
	object(value, "content");
	text(field(value, "title"), "title", "nonempty");
	if (kind === "slides") slides(value);
	else if (kind === "dashboard") dashboard(value);
	else if (kind === "diagram") diagram(value);
	else if (kind === "canvas") canvas(value);
	else if (kind === "whiteboard") whiteboard(value);
	else if (kind === "graph") graph(value);
}

/** A graph board: boxes with a place, and arrows between two of them. */
function graph(value: Json): void {
	const ids = new Set<string>();
	const named = (item: Json, p: string) => {
		object(item, p);
		const id = field(item, "id");
		expect(typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id) && !ids.has(id), key(p, "id"), "a unique alphanumeric id (also - or _)");
		ids.add(id as string);
		for (const name of ["text", "note"]) if (field(item, name) !== undefined) text(field(item, name), key(p, name), "plain");
	};
	const boxes = new Set<string>();
	array(field(value, "nodes"), "nodes").forEach((node, i) => {
		const p = idx("nodes", i);
		named(node, p);
		boxes.add(field(node, "id") as string);
		for (const name of ["x", "y"]) expect(Number.isFinite(field(node, name)), key(p, name), "a finite number");
		for (const name of ["w", "h"]) if (field(node, name) !== undefined) expect(Number.isFinite(field(node, name)) && (field(node, name) as number) > 0, key(p, name), "a positive number");
		if (field(node, "shape") !== undefined) choice(field(node, "shape"), key(p, "shape"), ["rect", "oval", "diamond", "cylinder", "text"]);
	});
	array(field(value, "edges"), "edges").forEach((edge, i) => {
		const p = idx("edges", i);
		named(edge, p);
		for (const name of ["from", "to"]) expect(boxes.has(field(edge, name) as string), key(p, name), "the id of a box");
	});
}

function slides(value: Json): void {
	const theme = field(value, "theme");
	if (theme !== undefined) {
		object(theme, "theme");
		for (const name of ["background", "foreground", "accent"]) {
			const shade = field(theme, name);
			if (shade !== undefined) color(shade, key("theme", name));
		}
		const font = field(theme, "font");
		if (font !== undefined) choice(font, "theme.font", ["system-ui", "serif", "sans-serif", "monospace"]);
	}
	const list = array(field(value, "slides"), "slides");
	expect(list.length > 0, "slides", "at least one slide");
	list.forEach((slide, i) => {
		const p = idx("slides", i);
		object(slide, p);
		const layout = choice(field(slide, "layout"), key(p, "layout"), ["title", "bullets", "code", "image", "two-column", "free"]);
		text(field(slide, "title"), key(p, "title"), "plain");
		const bullets = field(slide, "bullets");
		if (bullets !== undefined || layout === "bullets") {
			const bp = key(p, "bullets");
			array(bullets, bp).forEach((bullet, j) => text(bullet, idx(bp, j), "plain"));
		}
		const fields: [string, Text][] = [
			["code", "plain"],
			["language", "nonempty"],
			["image", "asset"],
			["left", "column"],
			["right", "column"],
			["notes", "plain"],
			["html", "plain"],
		];
		// A field is checked when it is there, and required when the layout is built from it.
		for (const [name, mode] of fields) {
			const item = field(slide, name);
			if (item !== undefined || layout === name || (mode === "column" && layout === "two-column") || (name === "html" && layout === "free")) text(item, key(p, name), mode);
		}
	});
}

function dashboard(value: Json): void {
	text(field(value, "updated"), "updated", "nonempty");
	array(field(value, "tiles"), "tiles").forEach((tile, i) => {
		const p = idx("tiles", i);
		object(tile, p);
		text(field(tile, "title"), key(p, "title"), "nonempty");
		const mode = choice(field(tile, "type"), key(p, "type"), ["number", "table", "bar", "line", "text"]);
		const layout = field(tile, "layout");
		if (layout !== undefined) {
			const lp = key(p, "layout");
			object(layout, lp);
			const x = boundedInt(field(layout, "x"), key(lp, "x"), 0, 11);
			boundedInt(field(layout, "y"), key(lp, "y"), 0, 999);
			const w = boundedInt(field(layout, "w"), key(lp, "w"), 1, 12);
			boundedInt(field(layout, "h"), key(lp, "h"), 1, 20);
			expect(x + w <= 12, lp, "a tile inside the 12-column grid");
		}
		// A tile fed by a live source needs no values of its own.
		const live = field(tile, "live");
		if (live !== undefined) text(live, key(p, "live"), "nonempty");
		const seconds = field(tile, "refreshSeconds");
		if (seconds !== undefined) {
			expect(finite(seconds), key(p, "refreshSeconds"), "a finite number");
			expect(seconds > 0, key(p, "refreshSeconds"), "a positive number of seconds");
		}
		const unit = field(tile, "unit");
		if (unit !== undefined) text(unit, key(p, "unit"), "plain");
		const delta = field(tile, "delta");
		if (delta !== undefined) expect(typeof delta === "string" || finite(delta), key(p, "delta"), "a string or finite number");
		const number = field(tile, "value");
		if (number !== undefined || (mode === "number" && live === undefined)) expect(finite(number), key(p, "value"), "a finite number");
		const cols = field(tile, "columns");
		const rows = field(tile, "rows");
		const table = mode === "table" && (live === undefined || cols !== undefined || rows !== undefined);
		const count = table || cols !== undefined ? strings(cols, key(p, "columns")) : undefined;
		if (table) expect((count ?? 0) > 0, key(p, "columns"), "at least one column");
		if (table || rows !== undefined) {
			const rowsPath = key(p, "rows");
			array(rows, rowsPath).forEach((row, r) => {
				const rp = idx(rowsPath, r);
				const cells = array(row, rp);
				if (count !== undefined) expect(cells.length === count, rp, `${count} cells to match columns`);
				cells.forEach((cell, j) => expect(typeof cell === "string" || typeof cell === "boolean" || cell === null || finite(cell), idx(rp, j), "a string, finite number, boolean or null"));
			});
		}
		const series = field(tile, "series");
		if (series !== undefined || (live === undefined && (mode === "bar" || mode === "line"))) {
			const sp = key(p, "series");
			const points = array(series, sp);
			expect(points.length > 0, sp, "at least one chart point");
			points.forEach((point, j) => {
				const pp = idx(sp, j);
				object(point, pp);
				text(field(point, "label"), key(pp, "label"), "nonempty");
				expect(finite(field(point, "value")), key(pp, "value"), "a finite number");
			});
		}
		const body = field(tile, "text");
		if (body !== undefined || (mode === "text" && live === undefined)) text(body, key(p, "text"), "plain");
	});
}

function diagram(value: Json): void {
	choice(field(value, "direction"), "direction", ["right", "down"]);
	const groups = ids(field(value, "groups"), "groups");
	const nodes = ids(field(value, "nodes"), "nodes");
	(field(value, "nodes") as Json[]).forEach((node, i) => {
		const p = idx("nodes", i);
		const kind = field(node, "kind");
		if (kind !== undefined) text(kind, key(p, "kind"), "nonempty");
		const group = field(node, "group");
		if (group !== undefined) ref(group, key(p, "group"), groups, "group");
	});
	array(field(value, "edges"), "edges").forEach((edge, i) => {
		const p = idx("edges", i);
		object(edge, p);
		ref(field(edge, "from"), key(p, "from"), nodes, "node");
		ref(field(edge, "to"), key(p, "to"), nodes, "node");
		const label = field(edge, "label");
		if (label !== undefined) text(label, key(p, "label"), "nonempty");
	});
}

function canvas(value: Json): void {
	const pages = new Set<string>();
	const pageItems = array(field(value, "pages"), "pages");
	expect(pageItems.length > 0, "pages", "at least one page");
	pageItems.forEach((page, i) => {
		const p = idx("pages", i);
		object(page, p);
		const id = field(page, "id");
		text(id, key(p, "id"), "nonempty");
		text(field(page, "name"), key(p, "name"), "nonempty");
		expect(!pages.has(id as string), key(p, "id"), "a unique page id");
		pages.add(id as string);
	});
	const files = new Set<string>();
	array(field(value, "boards"), "boards").forEach((board, i) => {
		const p = idx("boards", i);
		object(board, p);
		const fp = key(p, "file");
		text(field(board, "file"), fp, "asset");
		const path = field(board, "file") as string;
		const ext = extname(path).toLowerCase();
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
		expect(path.startsWith("boards/") && !/[%\x00-\x1f\x7f]/.test(path) && (ext === ".html" || ext === ".htm"), fp, "a boards/*.html path");
		expect(!files.has(path), fp, "a unique board file");
		files.add(path);
		text(field(board, "title"), key(p, "title"), "nonempty");
		ref(field(board, "page"), key(p, "page"), pages, "page");
		frame(board, p, true);
	});
	array(field(value, "notes"), "notes").forEach((note, i) => {
		const p = idx("notes", i);
		object(note, p);
		const mode = choice(field(note, "kind"), key(p, "kind"), ["sticky", "title", "text", "rectangle", "oval", "line", "arrow", "pen", "image"]);
		const page = field(note, "page");
		if (page !== undefined) ref(page, key(p, "page"), pages, "page");
		const drawn = ["rectangle", "oval", "line", "arrow", "image"].includes(mode);
		frame(note, p, drawn || field(note, "w") !== undefined || field(note, "h") !== undefined);
		if (mode === "pen") {
			const pp = key(p, "points");
			const points = array(field(note, "points"), pp);
			expect(points.length >= 2, pp, "two or more points");
			points.forEach((point, j) => {
				const coords = array(point, idx(pp, j));
				expect(coords.length === 2 && finite(coords[0]) && finite(coords[1]), idx(pp, j), "an [x, y] point");
			});
		} else if (mode === "image") {
			text(field(note, "src"), key(p, "src"), "asset");
			expect((field(note, "src") as string).startsWith("assets/"), key(p, "src"), "an asset in this artifact");
		} else if (!drawn) {
			text(field(note, "text"), key(p, "text"), "nonempty");
		}
	});
}

function whiteboard(value: Json): void {
	const items = array(field(value, "items"), "items");
	const seen = new Set<string>();
	const shapes = new Set<string>();
	items.forEach((item, i) => {
		const p = idx("items", i);
		object(item, p);
		const id = field(item, "id");
		expect(typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id) && !seen.has(id), key(p, "id"), "a unique alphanumeric id (also - or _)");
		seen.add(id);
		const mode = choice(field(item, "type"), key(p, "type"), ["text", "sticky", "rectangle", "oval", "line", "arrow", "pen", "image", "frame"]);
		const body = field(item, "text");
		if (body !== undefined) text(body, key(p, "text"), "plain");
		const shade = field(item, "color");
		if (shade !== undefined) color(shade, key(p, "color"));
		const stroke = mode === "pen" || mode === "line" || mode === "arrow";
		if (!stroke) {
			shapes.add(id);
			frame(item, p, true);
			if (mode === "image") text(field(item, "src"), key(p, "src"), "asset");
		} else if (mode === "pen" || (field(item, "from") === undefined && field(item, "to") === undefined)) {
			// A line or arrow that is not attached to shapes has its own two endpoints.
			const pp = key(p, "points");
			const points = array(field(item, "points"), pp);
			const pen = mode === "pen";
			expect(pen ? points.length >= 2 && points.length <= 10000 : points.length === 2, pp, pen ? "2 to 10000 points" : "two endpoints");
			points.forEach((point, j) => {
				const pos = idx(pp, j);
				const pair = array(point, pos);
				expect(pair.length === 2, pos, "an [x,y] pair");
				pair.forEach((axis, k) => expect(finite(axis), idx(pos, k), "a finite number"));
			});
		}
	});
	items.forEach((item, i) => {
		const mode = field(item, "type");
		const from = field(item, "from");
		const to = field(item, "to");
		if ((mode !== "line" && mode !== "arrow") || (from === undefined && to === undefined)) return;
		const p = idx("items", i);
		ref(from, key(p, "from"), shapes, "shape");
		ref(to, key(p, "to"), shapes, "shape");
		expect(from !== to, key(p, "to"), "a different shape id");
	});
}
