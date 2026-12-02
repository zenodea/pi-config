/**
 * The built-in kinds of artifact: a page that pi ships, which shows and edits one
 * content file the agent writes (content.md or content.json). The pages, their
 * scripts and each kind's guide for the agent are the files under assets/kinds.
 *
 * Run by plain node too (the server): erasable syntax only.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ASSETS = join(dirname(fileURLToPath(import.meta.url)), "assets");

export interface KindFile {
	path: string;
	bytes: Buffer;
	contentType: string;
}

export interface BuiltinKind {
	name: string;
	title: string;
	/** What the person sees, in the words the agent is told. */
	description: string;
	contentFile: string;
	/** Not one the agent publishes with the artifact tool: it has an extension of its own. */
	own?: boolean;
}

export const BUILTIN: BuiltinKind[] = [
	{ name: "document", title: "Document", description: "An editable Markdown document with tabs, charts, and selection comments.", contentFile: "content.md" },
	{ name: "slides", title: "Slides", description: "An editable slide deck with theme tweaks, presenter view, and PDF printing.", contentFile: "content.json" },
	{ name: "dashboard", title: "Dashboard", description: "A resizable grid of editable metrics, tables, and charts with live refresh.", contentFile: "content.json" },
	{ name: "diagram", title: "Diagram", description: "A layered graph with groups, labeled connections, zoom, and editable labels.", contentFile: "content.json" },
	{ name: "canvas", title: "Canvas", description: "Side-by-side design boards with editable text, annotations, and layout.", contentFile: "content.json" },
	{ name: "whiteboard", title: "Whiteboard", description: "An infinite board of editable shapes, notes, drawings, and attached connectors.", contentFile: "content.json" },
	{ name: "graph", title: "Graph", description: "A bare board of boxes and arrows the user draws; changed with the graph tool (graph.ts).", contentFile: "content.json", own: true },
];

export function findKind(name: string): BuiltinKind | undefined {
	return BUILTIN.find((kind) => kind.name === name);
}

export const asset = (...path: string[]) => readFileSync(join(ASSETS, ...path));

/** The kind's guide for the agent: the content format, with an example. */
export function kindGuide(name: string): string {
	return asset("kinds", name, "guide.txt").toString("utf8");
}

/** Replace `needle`, which must be there exactly `count` times: a page that changed shape is noticed here. */
function replaceCount(input: string, needle: string, replacement: string, count: number): string {
	const parts = input.split(needle);
	if (parts.length - 1 !== count) throw new Error(`artifact index asset references do not match the files: ${needle}`);
	return parts.join(replacement);
}

const JS = "text/javascript; charset=utf-8";
const CSS = "text/css; charset=utf-8";
const cache = new Map<string, KindFile[]>();

/**
 * The fixed files of a kind, as the server hands them out under /_kinds/<name>/. The first is
 * its page. On disk the page refers to its neighbours by relative paths, so it can be previewed
 * from a folder; served, it names fixed addresses, which work from an artifact's current
 * address and from the address of an old version alike.
 */
export function kindFiles(name: string): KindFile[] | undefined {
	if (!findKind(name)) return undefined;
	const cached = cache.get(name);
	if (cached) return cached;
	const fixed = `/_kinds/${name}/`;
	// The canvas, the diagram and the graph draw their own page; the others share the kind editor.
	// The graph is a bare board: it takes nothing from the shared files.
	const bare = name === "graph";
	const structured = name !== "canvas" && name !== "diagram" && !bare;
	const styled = structured || name === "canvas" || bare;
	let index = replaceCount(asset("kinds", name, "index.html").toString("utf8"), "../shared/", fixed, bare ? 0 : structured ? 4 : 3);
	index = replaceCount(index, "./page.js", `${fixed}page.js`, 1);
	if (styled) index = replaceCount(index, "./page.css", `${fixed}page.css`, 1);
	const files: KindFile[] = [
		{ path: "index.html", bytes: Buffer.from(index), contentType: "text/html; charset=utf-8" },
		{ path: "style.css", bytes: asset("kinds", "shared", "style.css"), contentType: CSS },
		{ path: "common.js", bytes: asset("kinds", "shared", "common.js"), contentType: JS },
		{ path: "page.js", bytes: asset("kinds", name, "page.js"), contentType: JS },
	];
	if (!bare) files.push({ path: "schema.js", bytes: asset("kinds", "shared", "schema.js"), contentType: JS });
	if (styled) files.push({ path: "page.css", bytes: asset("kinds", name, "page.css"), contentType: CSS });
	if (structured) files.push({ path: "kind-edit.js", bytes: asset("kinds", "shared", "kind-edit.js"), contentType: JS });
	cache.set(name, files);
	return files;
}
