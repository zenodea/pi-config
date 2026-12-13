/** Static canvas covers. Each board is an SVG *image*, not a document or a frame.
 * This isolates its styles and viewport, disables script and external loads even
 * on direct navigation to the cover, and lets the browser lay out the design. */
const htmlTags = new Set(("main header footer nav aside section article div span p h1 h2 h3 h4 h5 h6 blockquote pre code " +
	"strong b em i u s small sub sup mark time kbd samp address ol ul li dl dt dd figure figcaption picture img br hr " +
	"table thead tbody tfoot tr th td caption colgroup col a label button input textarea select option progress meter").split(" "));
const svgTags = new Map("svg g path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop clipPath".split(" ").map((s) => [s.toLowerCase(), s]));
const attributes = new Map(("id class style dir lang role hidden width height colspan rowspan disabled checked placeholder alt " +
	"viewBox preserveAspectRatio x y x1 y1 x2 y2 cx cy r rx ry d points transform fill fill-rule opacity fill-opacity stroke stroke-width " +
	"stroke-opacity stroke-dasharray stroke-linejoin stroke-linecap font-size font-family font-weight text-anchor dominant-baseline " +
	"offset stop-color stop-opacity gradientUnits gradientTransform clip-path").split(" ").map((s) => [s.toLowerCase(), s]));
const entities = new Map(Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", middot: "·", rarr: "→", hellip: "…", copy: "©" }));
function decode(s: string) {
	return s.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (whole, key: string) => {
		if (!key.startsWith("#")) return entities.get(key) ?? whole;
		const code = Number(key.slice(1).replace(/^x/i, "0x"));
		return code <= 0x10ffff ? String.fromCodePoint(code) : "";
	});
}

// Network resources don't render in an SVG image. Omit them from the payload too.
function css(s: string) {
	return s.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").replaceAll("\\", " ")
		.replace(/@import\b[^;]*;?/gi, "").replace(/@font-face\b[^}]*}?/gi, "")
		.replace(/(?:url|src|(?:-webkit-)?image-set|image)\s*\([^)]*\)?/gi, (v) => /^url\(#[\w-]+\)$/i.test(v) ? v : "none");
}

type Raster = { bytes: Buffer; contentType: string };
type Board = { source: string; w: number; h: number; raster: (src: string) => Raster | undefined };
type Escape = (s: string) => string;

// Rebuild a bounded, passive XHTML subset. Never interpolate source tags, names
// or raw text; if the fragment is too complex, use the normal text/raster cover.
function artwork({ source, w, h, raster }: Board, xml: Escape) {
	if (!source || source.length > 384 * 1024) return;
	const tokens = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(script|style|title|template|iframe|noscript)\b[^<>]*>([\s\S]*?)(?:<\/\1\s*>|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+)/iy;
	const stack: string[] = [];
	let body = "", styles = "", htmlAttrs = "", bodyAttrs = "", visible = false, images = 0, count = 0;
	while (tokens.lastIndex < source.length) {
		const token = tokens.exec(source);
		if (!token || ++count > 6000 || stack.length > 64) return;
		const [, raw, code, close, tag, attrs, text] = token;
		if (text) {
			body += xml(decode(text));
			if (text.trim()) visible = true;
			continue;
		}
		if (raw?.toLowerCase() === "style") styles += xml(css(code)) + "\n";
		if (!tag) continue;
		const key = tag.toLowerCase();
		const name = svgTags.get(key) ?? key;
		if (!close && /^(script|style|iframe|template|noscript)$/.test(key)) return;
		if (!svgTags.has(key) && !htmlTags.has(key) && key !== "html" && key !== "body") continue;
		if (close) {
			const index = stack.lastIndexOf(name);
			if (index !== -1) while (stack.length > index) body += `</${stack.pop()}>`;
			continue;
		}
		const props = new Map<string, string>();
		for (const [, attr, double, single, unquoted] of attrs.matchAll(/\s([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`=]+)))?/g)) {
			const k = attr.toLowerCase(), prop = attributes.get(k);
			const value = decode(double ?? single ?? unquoted ?? "");
			if (prop) props.set(prop, css(value));
			if (name === "img" && k === "src" && images++ < 4) {
				const image = raster(value);
				if (image) props.set("src", `data:${image.contentType};base64,${image.bytes.toString("base64")}`);
			}
		}
		const set = [...props].map(([k, v]) => ` ${k}="${xml(v)}"`).join("");
		if (name === "html") htmlAttrs = set;
		else if (name === "body") bodyAttrs = set;
		else {
			if (name === "img" && !props.has("src")) continue;
			if (name === "svg" || name === "img" || props.has("style")) visible = true;
			body += `<${name}${name === "svg" ? ' xmlns="http://www.w3.org/2000/svg"' : ""}${set}>`;
			if (attrs.endsWith("/") || /^(br|hr|img|input|col)$/.test(name)) body += `</${name}>`;
			else stack.push(name);
		}
	}
	if (!visible && !(styles && body.includes("<"))) return;
	while (stack.length) body += `</${stack.pop()}>`;
	const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%">` +
		`<html xmlns="http://www.w3.org/1999/xhtml"${htmlAttrs}><head><style>html{height:100%;background:white}body{min-height:100%}${styles}` +
		`*{animation:none!important;transition:none!important}</style></head><body inert=""${bodyAttrs}>${body}</body></html></foreignObject></svg>`;
	if (Buffer.byteLength(doc) > 384 * 1024) return;
	return { w, h, ratio: Math.max(.65, Math.min(2.3, w / h)), data: Buffer.from(doc).toString("base64") };
}

export function canvasCover(boards: Board[], xml: Escape): string | undefined {
	const views = boards.map((b) => artwork(b, xml)).filter((b) => b !== undefined);
	if (!views.length) return;
	// Three landscape concepts fit better as a lead panel and a stacked pair.
	const stack = views.length === 3 && views.every((v) => v.ratio >= 1);
	const columns = stack ? [[views[0]], views.slice(1)] : views.map((v) => [v]);
	const ratios = columns.map((col) => 1 / col.reduce((r, v) => r + 1 / v.ratio, 0));
	const gap = 8, gaps = gap * (columns.length - 1), sum = ratios.reduce((a, b) => a + b);
	const height = Math.min(202, (456 - gaps) / sum);
	let x = (480 - height * sum - gaps) / 2, body = "";
	for (const [i, column] of columns.entries()) {
		let y = (226 - height) / 2;
		const width = height * ratios[i];
		for (const [j, view] of column.entries()) {
			const h = (height - (column.length - 1) * gap) * ratios[i] / view.ratio;
			const id = `panel${i}${j}`, rect = `<rect x="${x}" y="${y}" width="${width}" height="${h}" rx="4"`;
			const scale = Math.max(width / view.w, h / view.h);
			body += `<clipPath id="${id}">${rect}/></clipPath><g clip-path="url(#${id})">${rect} fill="white"/>` +
				`<image transform="translate(${x} ${y}) scale(${scale})" width="${view.w}" height="${view.h}" href="data:image/svg+xml;base64,${view.data}"/></g>` +
				`${rect} fill="none" stroke="#232721" stroke-opacity=".16"/>`;
			y += h + gap;
		}
		x += width + gap;
	}
	return body;
}
