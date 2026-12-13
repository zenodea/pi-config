/**
 * The built-in kinds of artifact: a page that pi ships, which shows and edits one
 * content file the agent writes (content.md or content.json). The pages, their
 * scripts and each kind's guide for the agent are the files under assets/kinds.
 *
 * Run by plain node too (the server): erasable syntax only.
 */

import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
	// Only these fixed assets are served, even if a template accidentally references another file.
	// Graph doesn't use the shared style or common script, but their old URLs still work.
	const sources = ["../shared/style.css", "../shared/common.js", "./page.js"];
	if (name === "canvas") sources.push("../shared/tweaks.css");
	if (name === "document") sources.push("./markdown-it.min.js", "./footnote.min.js", "./mermaid.tiny.js");
	if (name !== "graph") sources.push("../shared/schema.js");
	if (name !== "diagram") sources.push("./page.css");
	if (name === "graph") sources.push("./geometry.js");
	else if (name !== "canvas" && name !== "diagram") sources.push("../shared/kind-edit.js");
	const index = asset("kinds", name, "index.html").toString("utf8").replace(/\b(src|href)="(\.[^"]+)"/g, (_, attr, source: string) => {
		if (!sources.includes(source)) throw new Error(`Unknown ${name} index asset: ${source}`);
		return `${attr}="/_kinds/${name}/${basename(source)}"`;
	});
	const files: KindFile[] = [{ path: "index.html", bytes: Buffer.from(index), contentType: "text/html; charset=utf-8" }];
	for (const source of sources) files.push({ path: basename(source), bytes: asset("kinds", name, source), contentType: source.endsWith(".css") ? CSS : JS });
	cache.set(name, files);
	return files;
}
