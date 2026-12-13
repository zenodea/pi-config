/** Seed a canvas from one explicitly selected local reference. Never run, bundle or serve app source. */
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, extname, isAbsolute, relative } from "node:path";
import { getImageDimensions } from "@earendil-works/pi-tui";
import { openSource } from "./source.ts";
import { readRegularAbsolute, type VersionFile } from "./store.ts";

const imageTypes: Record<string, string> = { ".png": "image/png", ".jpeg": "image/jpeg", ".jpg": "image/jpeg", ".webp": "image/webp" };
const uiSource = /\.(?:html?|css|scss|[cm]?[jt]sx?|vue|svelte|astro|swift|kt|java|dart|xml|xaml|qml|storyboard|xib|m|mm|rs|py|go|cs|razor|erb|heex)$/i;
const board = "boards/reference.html";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const outside = (p: string) => isAbsolute(p) || p === ".." || p.startsWith("../");
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + "\n");

interface Input {
	file_path?: string;
	title?: string;
	target_source?: string;
	decision?: string;
	viewport?: { width: number; height: number };
}

export function screenCanvas(cwd: string, agentDir: string, input: Input) {
	const selected = input.file_path;
	if (!selected) throw Error("Choose a local screenshot or a project-relative UI source file with file_path");
	const project = realpathSync(cwd), source = openSource(project, agentDir);
	const projectFile = (path: string) => {
		if (isAbsolute(path) || path.startsWith("~") || path.split("/").includes("..") || !uiSource.test(path)) throw Error("Choose an existing project-relative UI source file");
		const real = source.resolve(path), rel = relative(project, real);
		if (outside(rel) || !uiSource.test(rel) || rel.split("/").includes(".git")) throw Error("Choose a UI source file inside the project");
		const bytes = readRegularAbsolute(real, 8 * 1024 * 1024);
		if (!isUtf8(bytes) || bytes.includes(0)) throw Error("Choose a UTF-8 UI source file");
		return { path: rel, sha256: createHash("sha256").update(bytes).digest("hex") };
	};
	const mime = imageTypes[extname(selected).toLowerCase()];
	const decision = input.decision?.trim();
	const files: VersionFile[] = [];
	let path: string, html: string, raster: string | undefined, sourceSha256: string | undefined;
	let viewport = input.viewport ?? { width: 880, height: 560 };
	if (mime) {
		const real = source.resolve(selected), rel = relative(project, real);
		path = outside(rel) ? basename(selected) : rel;
		const bytes = readRegularAbsolute(real, 12 * 1024 * 1024), data = bytes.toString("base64");
		const dims = getImageDimensions(data, mime);
		if (!dims?.widthPx || !dims.heightPx || dims.widthPx * dims.heightPx > 64_000_000) throw Error("Choose a PNG, JPEG or WebP screenshot of at most 64 megapixels");
		if (!input.viewport) viewport = { width: dims.widthPx, height: dims.heightPx };
		// Boards have a data-only image policy. The separate raster lets Pi and the gallery access it without parsing HTML.
		raster = `preview.${mime === "image/jpeg" ? "jpg" : mime.slice(6)}`;
		files.push({ path: raster, bytes });
		html = `<style>html,body{margin:0;background:#fff;height:100%}img{display:block;width:100%;height:100%;object-fit:contain}</style><img src="data:${mime};base64,${data}" alt="Screenshot of ${escape(basename(path))}">`;
	} else {
		const ref = projectFile(selected);
		path = ref.path;
		sourceSha256 = ref.sha256;
		html = `<style>body{margin:0;padding:clamp(20px,6vw,64px);font:16px/1.55 system-ui,sans-serif;color:#262823;background:#faf9f5;overflow-wrap:anywhere}main{max-width:65ch}small{font-size:13px;color:#53574e}h1{font-size:clamp(24px,5vw,38px);line-height:1.16;letter-spacing:-.02em;text-wrap:balance;margin:.3em 0 .5em}p{margin:0;text-wrap:pretty}code{display:block;margin-block-start:1.55em;font:14px/1.5 ui-monospace,monospace}</style><main><small>Project source · not a rendered screen</small><h1>${escape(decision || basename(path))}</h1><p>The file stays in your project. Add a screenshot to compare the current appearance, or ask Pi to propose alternatives from the source.</p><code>${escape(path)}</code></main>`;
	}
	let targetSource = mime ? undefined : path;
	if (input.target_source !== undefined && input.target_source !== targetSource) targetSource = projectFile(input.target_source).path;
	const title = input.title ?? `${basename(path)} · design study`;
	const reference = { kind: mime ? "screenshot" : "source", path, targetSource, decision, viewport, board, raster, sourceSha256 };
	const manifest = {
		title, reference, pages: [{ id: "study", name: "Design study" }],
		boards: [{ file: board, title: mime ? "Reference · screenshot" : "Reference · source only", page: "study", x: 0, y: 0, w: viewport.width, h: viewport.height }],
		notes: decision ? [{ kind: "title", x: 0, y: -100, page: "study", text: decision }] : [],
	};
	const document = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Screen reference</title>${html}</html>`;
	return { title, reference, files: [{ path: "content.json", bytes: json(manifest) }, { path: board, bytes: Buffer.from(document) }, ...files] };
}
