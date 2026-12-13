/** Inert gallery miniatures. Read only the requested version; never open a page or run its scripts. */
import { createRequire } from "node:module";
import geometry from "./assets/kinds/graph/geometry.js";
import { canvasCover } from "./preview-canvas.ts";
import { type Kind, type Store, validateId, validatePath } from "./store.ts";

// The trusted built-in diagram page also exports its DOM-free layout algorithm.
const { layout } = createRequire(import.meta.url)("./assets/kinds/diagram/page.js") as { layout(model: Row): { nodes: Row[] } };

type Image = { bytes: Buffer; contentType: string };
type Row = Record<string, unknown>;
const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const arr = (v: unknown, max = 32): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 2048) : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const xml = (s: string) =>
	s
		.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
const short = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(0, n - 1)).trimEnd() + "…" : s);
const ink = "#252925",
	quiet = "#565f58",
	line = "#738378",
	paper = "#faf9f5";
const label = (x: number, y: number, s: string, size: number, attrs = "") => `<text x="${x}" y="${y}" font-size="${size}" ${attrs}>${xml(s)}</text>`;
function svg(body: string, bg = paper): Image {
	return {
		bytes: Buffer.from(
			`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="226" viewBox="0 0 480 226" font-family="system-ui,sans-serif" fill="${ink}"><rect width="480" height="226" fill="${bg}"/>${body}</svg>`,
		),
		contentType: "image/svg+xml",
	};
}
function wrap(s: string, width: number, count: number): string[] {
	const lines: string[] = [];
	let rest = s.trim().replace(/\s+/g, " ");
	while (rest && lines.length < count) {
		if (lines.length === count - 1 || rest.length <= width) {
			lines.push(short(rest, width));
			break;
		}
		const split = rest.lastIndexOf(" ", width);
		const i = split > width / 2 ? split : width;
		lines.push(rest.slice(0, i));
		rest = rest.slice(i).trimStart();
	}
	return lines;
}
function page(title: string, paragraphs: string[], kicker: string, theme: Row = {}): Image {
	const color = (v: unknown, fallback: string) => (typeof v === "string" && /^#[a-f\d]{6}$/i.test(v) ? v : fallback);
	const fg = color(theme.foreground, ink),
		accent = color(theme.accent, "#426253");
	let body = `<path d="M28 34h23" stroke="${accent}" stroke-width="3"/>` + label(61, 38, short(kicker, 45), 12, `fill="${fg}" letter-spacing=".75"`);
	let y = 86;
	for (const t of wrap(title, 27, 2)) {
		body += label(27, y, t, 29, `fill="${fg}" font-weight="650" letter-spacing="-.6"`);
		y += 34;
	}
	y += 2;
	for (const p of paragraphs) {
		for (const t of wrap(p, 49, 3)) {
			if (y > 218) break;
			body += label(28, y, t, 16, `fill="${fg}"`);
			y += 24;
		}
		if (y > 218) break;
	}
	return svg(body, color(theme.background, paper));
}

// Extract visible words, not markup. Even malformed tags can only contribute escaped text.
function htmlPage(source: string) {
	const visible = source.slice(0, 256 * 1024).replace(/<!--[\s\S]*?(?:-->|$)|<(head|style|script|template|svg|iframe)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
	const plain = (s: string) =>
		s
			.replace(/<[^<>]*>/g, " ")
			.replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, k: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[k]!)
			.replace(/\s+/g, " ")
			.trim();
	const heading = /<h[1-3]\b[^<>]*>([\s\S]*?)(?:<\/h[1-3]\s*>|$)/i.exec(visible);
	const paragraphs = visible
		.replace(heading?.[0] || "", "")
		.replace(/<\/(?:p|div|li|section|h[1-6]|tr)\s*>|<br\b[^<>]*>/gi, "\n")
		.split("\n")
		.map(plain)
		.filter(Boolean)
		.slice(0, 10);
	const image = /<img\b[^<>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>"']+)(?=[\s>]))/i.exec(visible);
	return { title: plain(heading?.[1] || ""), paragraphs, image: image?.[1] ?? image?.[2] ?? image?.[3] };
}
function markdown(source: string) {
	const lines = source
		.slice(0, 64 * 1024)
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter(Boolean);
	const clean = (s: string) => s.replace(/!?\[([^\]\n]{0,400})\]\([^()\n]{0,1024}\)/g, "$1").replace(/^[#>]+\s+|\*\*|__|`/g, "");
	const index = lines.findIndex((s) => /^#{1,6}\s/.test(s));
	return {
		title: clean(lines[index] || ""),
		paragraphs: lines
			.filter((s, i) => i !== index && !s.startsWith("!["))
			.slice(0, 10)
			.map(clean),
		image: /!\[[^\]\n]{0,400}\]\(<?([^<>\s)]{1,1024})>?\)/.exec(source)?.[1],
	};
}

const coord = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? Math.max(-1e6, Math.min(1e6, v)) : fallback);
type Box = { id: unknown; x: number; y: number; w: number; h: number; type: string; text: string; color: string };
type Point = [number, number];
function board(model: Row, kind: Kind, title: string): Image {
	const white = kind === "whiteboard",
		diagram = kind === "diagram";
	const items = arr(white ? model.items : model.nodes).map(obj);
	const edges = white ? items.filter((o) => o.type === "arrow" || o.type === "line" || o.type === "pen") : arr(model.edges, 64).map(obj);
	let nodes = white ? items.filter((o) => !edges.includes(o)) : items;
	if (diagram) {
		const unique = new Map(nodes.filter((o) => typeof o.id === "string").map((o) => [o.id, { id: o.id, label: str(o.label) }]));
		nodes = layout({
			nodes: [...unique.values()],
			edges: edges.filter((e) => unique.has(e.from) && unique.has(e.to)),
			groups: [],
			direction: model.direction,
		}).nodes;
	}
	const boxes: Box[] = nodes.map((o) => {
		const text = str(o.label ?? o.text),
			type = str(o.shape ?? o.type);
		const dims =
			kind === "graph"
				? geometry.boxSize({
						text: short(text, 160),
						shape: geometry.SHAPES.find((s) => s === type),
						w: coord(o.w) || undefined,
						h: coord(o.h) || undefined,
					})
				: undefined;
		return {
			id: o.id,
			text,
			type,
			color: typeof o.color === "string" && /^#[a-f\d]{6}$/i.test(o.color) ? o.color : type === "sticky" ? "#f8dea0" : "#fffefa",
			x: coord(o.x),
			y: coord(o.y),
			w: Math.max(1, coord(dims?.w ?? o.w ?? o.width, 110)),
			h: Math.max(1, coord(dims?.h ?? o.h ?? o.height, 46)),
		};
	});
	const byId = new Map(boxes.map((b) => [b.id, b]));
	const ends = (a: Box, b: Box): Point => {
		const x = a.x + a.w / 2,
			y = a.y + a.h / 2,
			dx = b.x + b.w / 2 - x,
			dy = b.y + b.h / 2 - y;
		const nx = (Math.abs(dx) * 2) / a.w,
			ny = (Math.abs(dy) * 2) / a.h;
		const k = 1 / ((a.type === "oval" ? Math.hypot(nx, ny) : a.type === "diamond" ? nx + ny : Math.max(nx, ny)) || 1);
		return [x + dx * k, y + dy * k];
	};
	const paths = edges
		.map((e) => {
			const a = byId.get(e.from),
				b = byId.get(e.to);
			const points: Point[] = [];
			if (a && b && e.from !== undefined && e.to !== undefined) points.push(ends(a, b), ends(b, a));
			else if (Array.isArray(e.points)) {
				const total = e.points.length,
					n = Math.min(total, 64);
				for (let i = 0; i < n; i++) {
					const p = e.points[Math.round((i * (total - 1)) / Math.max(1, n - 1))];
					if (Array.isArray(p) && p.length === 2) points.push([coord(p[0]), coord(p[1])]);
				}
			}
			return { points, arrow: !white || e.type === "arrow", text: str(e.label ?? e.text) };
		})
		.filter((p) => p.points.length >= 2);
	const points: Point[] = boxes.flatMap((b) => [[b.x, b.y] as Point, [b.x + b.w, b.y + b.h] as Point]).concat(paths.flatMap((p) => p.points));
	if (!points.length) return page(title, [white ? "No shapes yet." : "No nodes yet."], kind);
	const xs = points.map((p) => p[0]),
		ys = points.map((p) => p[1]);
	const left = Math.min(...xs),
		top = Math.min(...ys),
		w = Math.max(1, Math.max(...xs) - left),
		h = Math.max(1, Math.max(...ys) - top);
	const scale = Math.min(420 / w, 178 / h, 2.4);
	const body = paths
		.map((p) => {
			const mid = p.points[Math.floor((p.points.length - 1) / 2)],
				last = p.points.at(-1)!;
			return (
				`<polyline points="${p.points.join(" ")}" fill="none" stroke="${line}" stroke-width="2"${p.arrow ? ' marker-end="url(#arrow)"' : ""}/>` +
				(p.text ? label((mid[0] + last[0]) / 2, (mid[1] + last[1]) / 2 - 4, short(p.text, 18), 12, 'text-anchor="middle"') : "")
			);
		})
		.join("");
	const draw = (b: Box) => {
		const { x, y, w, h, type } = b,
			cx = x + w / 2,
			cy = y + h / 2;
		const outline =
			type === "oval"
				? `<ellipse cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}"/>`
				: type === "diamond"
					? `<polygon points="${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}"/>`
					: type === "text"
						? ""
						: `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${type === "cylinder" ? 10 : 3}"/>` +
							(type === "cylinder" ? `<ellipse cx="${cx}" cy="${y + 7}" rx="${w / 2}" ry="7"/>` : "");
		const size = Math.max(1, Math.min(18, h * 0.42, w * 0.14));
		const rows = wrap(b.text, Math.max(2, Math.floor(w / (size * 0.62)) - 2), type === "frame" || h < size * 2.8 ? 1 : 2);
		return (
			`<g fill="${type === "frame" ? "none" : b.color}" stroke="${line}" stroke-width="1.7">${outline}</g>` +
			rows
				.map((t, i) =>
					label(
						cx,
						(type === "frame" ? y + size + 2 : cy + size * 0.35 - (rows.length - 1) * size * 0.62) + i * size * 1.24,
						t,
						size,
						'text-anchor="middle"',
					),
				)
				.join("")
		);
	};
	return svg(
		`<defs><marker id="arrow" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L8 4 0 8z" fill="${line}"/></marker></defs><g transform="translate(${240 - (w * scale) / 2} ${113 - (h * scale) / 2}) scale(${scale}) translate(${-left} ${-top})">${boxes
			.filter((b) => b.type === "frame")
			.map(draw)
			.join("")}${body}${boxes
			.filter((b) => b.type !== "frame")
			.map(draw)
			.join("")}</g>`,
		"#f4f5ef",
	);
}

function rasterType(bytes: Buffer): string | undefined {
	if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
	if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
	if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
}

function manifest(store: Store, id: string, n: number): Row {
	if (!Number.isSafeInteger(n) || n <= 0) return {};
	try {
		return obj(JSON.parse(store.readFile(id, n, "content.json", 1024 * 1024).toString("utf8")));
	} catch {
		return {};
	}
}

export function canvasBoardCount(store: Store, id: string, n: number): number {
	const { boards } = manifest(store, id, n);
	return Array.isArray(boards) ? boards.length : 0;
}

export function galleryPreview(store: Store, id: string, n: number, kind: Kind, title: string): Image {
	validateId(id);
	if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid version");
	if (n === 0) return page(str(title), ["No content yet."], kind);
	function read(path: string, limit: number): Buffer | undefined {
		if (!path || path.length > 1024) return;
		try {
			validatePath(path);
			return store.readFile(id, n, path, limit);
		} catch {
			return;
		}
	}
	const text = (path: string) => read(path, 1024 * 1024)?.toString("utf8") ?? "";
	const raster = (ref: unknown, base = "", limit = 4 * 1024 * 1024): Image | undefined => {
		if (typeof ref !== "string") return;
		if (ref.startsWith("data:")) {
			if (ref.length > 256 * 1024) return;
			const mime = ["image/png", "image/jpeg", "image/webp"].find((type) => ref.startsWith(`data:${type};base64,`));
			if (!mime) return;
			const payload = ref.slice(`data:${mime};base64,`.length);
			const bytes = Buffer.from(payload, "base64");
			// Node's base64 decoder is permissive; accept only the canonical encoding of matching bytes.
			if (rasterType(bytes) === mime && bytes.toString("base64") === payload) return { bytes, contentType: mime };
			return;
		}
		if (ref.length > 1024 || /[?#%\x00-\x1f]/.test(ref) || !/\.(?:png|jpe?g|webp)$/i.test(ref)) return;
		const bytes = read(base + ref.replace(/^\.\//, ""), limit);
		if (!bytes) return;
		const contentType = rasterType(bytes);
		if (contentType) return { bytes, contentType };
	};
	for (const name of ["preview.png", "preview.webp", "preview.jpg", "preview.jpeg"]) {
		const cover = raster(name);
		if (cover) return cover;
	}
	const model = kind === "html" ? {} : manifest(store, id, n);
	const heading = str(model.title) || str(title);
	if (kind === "graph" || kind === "diagram" || kind === "whiteboard") {
		const items = arr(model.items, 2);
		return (
			(kind === "whiteboard" && items.length === 1 && obj(items[0]).type === "image" ? raster(obj(items[0]).src) : undefined) ?? board(model, kind, heading)
		);
	}
	if (kind === "html" || kind === "canvas" || kind === "document") {
		const first = obj(arr(kind === "canvas" ? model.boards : model.tabs, 1)[0]);
		const file = str(first.file);
		let path = "index.html";
		if (kind === "canvas") path = /^boards\/.+\.html?$/i.test(file) ? file : "";
		if (kind === "document") path = /\.md$/i.test(file) ? file : "content.md";
		const source = text(path),
			view = kind === "document" ? markdown(source) : htmlPage(source);
		if (kind === "canvas") {
			const dimension = (v: unknown, fallback: number) => Math.max(32, Math.min(4096, coord(v, fallback)));
			const boards = arr(model.boards, 3).map(obj).map((b) => {
				const file = str(b.file), base = file.slice(0, file.lastIndexOf("/") + 1);
				return {
					source: file === path ? source : /^boards\/.+\.html?$/i.test(file) ? text(file) : "",
					w: dimension(b.w, 880), h: dimension(b.h, 560),
					raster: (src: string) => raster(src, base, 192 * 1024),
				};
			}).filter((b) => b.source);
			if (boards.length === 1 && view.image && !view.title && !view.paragraphs.length) {
				const image = raster(view.image, path.slice(0, path.lastIndexOf("/") + 1));
				if (image) return image;
			}
			const cover = canvasCover(boards, xml);
			if (cover) return svg(cover, "#efefeb");
		}
		const words = view.paragraphs.length
			? view.paragraphs
			: kind === "canvas"
				? arr(model.notes, 4)
						.map((o) => str(obj(o).text))
						.filter(Boolean)
				: [];
		return (
			raster(view.image, path.slice(0, path.lastIndexOf("/") + 1)) ??
			page(
				view.title || str(first.title) || heading,
				words.length || view.title ? words : ["No visible content yet."],
				kind === "canvas" ? str(first.title) || "Canvas" : kind,
			)
		);
	}
	if (kind === "slides") {
		if (!arr(model.slides, 1).length) return page(heading, ["No slides yet."], kind);
		const slide = obj(arr(model.slides, 1)[0]),
			fragment = htmlPage(typeof slide.html === "string" ? slide.html : "");
		const words = [slide.bullets, slide.left, slide.right, slide.code, ...fragment.paragraphs]
			.flatMap((v) => (Array.isArray(v) ? arr(v, 5).map(str) : [str(v)]))
			.filter(Boolean);
		return raster(slide.image ?? fragment.image) ?? page(str(slide.title) || fragment.title || heading, words, `Slide 1 · ${heading}`, obj(model.theme));
	}
	const tiles = arr(model.tiles, 4).map(obj);
	let body = label(24, 43, short(heading, 26), 24, 'font-weight="650" letter-spacing="-.45"');
	for (const [i, t] of tiles.entries()) {
		const x = 24 + (i % 2) * 219,
			y = 76 + Math.floor(i / 2) * 78;
		const value =
			t.value !== undefined
				? `${str(t.value)} ${str(t.unit)}`.trim()
				: str(t.text) ||
					(Array.isArray(t.series)
						? arr(t.series, 2)
								.map((p) => `${str(obj(p).label)} ${str(obj(p).value)}`)
								.join(" · ")
						: arr(arr(t.rows, 1)[0], 3).map(str).join(" · "));
		body +=
			`<path d="M${x} ${y - 10}h200" stroke="#c6cdc5"/>` +
			label(x, y + 12, short(str(t.title), 22), 14, `fill="${quiet}"`) +
			label(x, y + 43, short(value, t.type === "number" ? 12 : 18), t.type === "number" ? 24 : 16, 'font-weight="600"');
	}
	return tiles.length ? svg(body) : page(heading, ["No tiles yet."], kind);
}
