/** The server's byte and file policy around the built-in pages' shared format checks. */
import { isUtf8 } from "node:buffer";
import schema from "./assets/kinds/shared/schema.js";
import { type Kind, validatePath } from "./store.ts";

export function content(kind: Kind, bytes: Buffer): string | undefined {
	if (kind === "html") return undefined;
	if (kind === "document") return isUtf8(bytes) ? undefined : "content.md — Markdown: expected UTF-8 text";
	return checked(kind, bytes);
}

/** A file the person saved from the page: only the files a kind gives meaning to are checked. */
export function editedFile(kind: Kind, path: string, bytes: Buffer): string | undefined {
	if (kind === "document" && path === "content.json") return documentTabs(bytes);
	if (kind === "document" && path.endsWith(".md")) return content(kind, bytes);
	if (path === "content.json") return content(kind, bytes);
	return undefined;
}

export function documentTabs(bytes: Buffer): string | undefined {
	return checked("document", bytes);
}

function pathOK(path: string): boolean {
	try {
		validatePath(path);
		return true;
	} catch {
		return false;
	}
}

function checked(kind: Exclude<Kind, "html">, bytes: Buffer): string | undefined {
	const syntax = "content.json — JSON syntax: invalid JSON";
	if (!isUtf8(bytes)) return syntax;
	let value: unknown;
	try {
		value = JSON.parse(bytes.toString("utf8"));
	} catch {
		return syntax;
	}
	try {
		if (kind === "graph") graph(value);
		else schema.validate(kind, value, pathOK);
	} catch (error) {
		if (error instanceof schema.Invalid) return `content.json — ${error.message}`;
		throw error;
	}
}

/** Graph writes are strict. Its independent, tolerant page renderer is not a validator. */
function graph(value: unknown): void {
	function expect(ok: boolean, path: string, expected: string): asserts ok {
		if (!ok) throw new schema.Invalid(`${path}: expected ${expected}`);
	}
	function fields(value: unknown, path: string): Record<string, unknown> {
		expect(typeof value === "object" && value !== null && !Array.isArray(value), path, "an object");
		return { __proto__: null, ...value };
	}
	function list(value: unknown, path: string): unknown[] {
		expect(Array.isArray(value), path, "an array");
		return value;
	}
	const model = fields(value, "content");
	expect(typeof model.title === "string" && model.title.trim().length > 0, "title", "a non-empty string");
	const ids = new Set<string>();
	function named(value: unknown, p: string) {
		const item = fields(value, p), id = item.id;
		expect(typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id) && !ids.has(id), `${p}.id`, "a unique alphanumeric id (also - or _)");
		ids.add(id);
		for (const k of ["text", "note"]) if (item[k] !== undefined) expect(typeof item[k] === "string", `${p}.${k}`, "a string");
		return item;
	}
	const boxes = new Set<unknown>();
	list(model.nodes, "nodes").forEach((v, i) => {
		const p = `nodes[${i}]`, node = named(v, p);
		boxes.add(node.id);
		for (const k of ["x", "y"]) expect(Number.isFinite(node[k]), `${p}.${k}`, "a finite number");
		for (const k of ["w", "h"]) if (node[k] !== undefined) expect(Number.isFinite(node[k]) && (node[k] as number) > 0, `${p}.${k}`, "a positive number");
		const shapes = ["rect", "oval", "diamond", "cylinder", "text"];
		if (node.shape !== undefined) expect(typeof node.shape === "string" && shapes.includes(node.shape), `${p}.shape`, shapes.join(" or "));
	});
	list(model.edges, "edges").forEach((v, i) => {
		const p = `edges[${i}]`, edge = named(v, p);
		for (const k of ["from", "to"]) expect(boxes.has(edge[k]), `${p}.${k}`, "the id of a box");
	});
}
