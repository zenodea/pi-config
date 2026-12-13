import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJiti } from "jiti";
import { createReadToolDefinition, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { getCapabilities, setCapabilities, stripTerminalSequences } from "@earendil-works/pi-tui";

const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j+XkAAAAASUVORK5CYII=" };
const picture = line => line.includes("\x1b_G");

test("a grouped read only draws its image under its own open row", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-grouped-images-")), oldDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const caps = getCapabilities();
	t.after(() => {
		setCapabilities(caps);
		if (oldDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldDir;
		rmSync(dir, { recursive: true, force: true });
	});
	initTheme("dark", false);
	setCapabilities({ ...caps, images: "kitty" });
	const grouped = await createJiti(import.meta.url).import("../extensions/grouped.ts", { default: true });
	const handlers = {}; let renderer;
	grouped({ on: (name, fn) => handlers[name] = fn, registerCommand() {}, registerToolRenderer: fn => renderer = fn });
	t.after(() => handlers.session_shutdown());
	const calls = [ ["bash", {command:"ls"}], ["read", {path:"photo.png"}], ["ls", {path:"."}] ];
	const message = { role: "assistant", content: calls.map(([name, args], i) => ({ type:"toolCall", id:`c${i}`, name, arguments:args })) };
	handlers.session_start({}, { sessionManager: { getBranch: () => [{type:"message", message}] } });
	const host = { requestRender() {} };
	const shells = calls.map(([name, args], i) => {
		const shell = new ToolExecutionComponent(name, `c${i}`, args, {imageWidthCells: 20}, renderer(name, () => name === "read" ? createReadToolDefinition(dir) : undefined), host, dir);
		shell.updateResult({content: name === "read" ? [image] : [], isError: false});
		return shell;
	});
	const render = () => shells.flatMap(shell => shell.render(80));
	const row = (lines, label) => lines.findIndex(line => stripTerminalSequences(line).includes(label));
	const click = y => shells[0].handleMouse({type:"click", button:"left", x:0, y, width:80, height:render().length});
	const shownInTree = () => {
		const lines = render(), at = lines.findIndex(picture);
		assert.equal(lines.filter(picture).length, 1);
		assert.ok(row(lines, "Read photo.png") < at && at < row(lines, "Listed ."));
		assert.equal(stripTerminalSequences(lines[at].split("\x1b_G")[0]), "│ ");
		const height = Number(/,r=(\d+)/.exec(lines[at])[1]);
		assert.equal(row(lines, "Listed ."), at + height, "reserve the full image height");
		assert.deepEqual(shells[1].render(80), [], "the original shell contributes no image or spacer");
		return at;
	};
	assert.equal(render().some(picture), false);
	click(row(render(), "Read photo.png"));
	click(shownInTree());
	assert.equal(render().some(picture), false);
	for (const shell of shells) shell.setExpanded(true); // Ctrl+O
	shownInTree();
	shells[1].setShowImages(false);
	assert.equal(render().some(picture), false);
	shells[1].setShowImages(true);
	shownInTree();
	shells[1].updateResult({ content: [], isError: false }, true);
	assert.equal(render().some(picture), false, "replacing a result drops its old images");
	shells[1].updateResult({ content: [image, image], isError: false });
	assert.equal(render().filter(picture).length, 2);
	for (const shell of shells) shell.setExpanded(false);
	assert.equal(render().some(picture), false);

	const standalone = new ToolExecutionComponent("figure", "outside", {}, {}, renderer("figure", () => undefined), host, dir);
	standalone.updateResult({content: [image], isError: false});
	assert.ok(standalone.render(80).some(picture), "standalone images still render normally");
});
