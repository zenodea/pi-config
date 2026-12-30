// Test harness: runs the real pi against a scripted stand-in for the model.
//
// A test gives `brain`, a function from the request pi sends (system prompt,
// messages, tool names) to the reply the "model" gives: text, or one tool call.
// pi runs in RPC mode with a temporary agent folder that holds this repo's
// extensions, so nothing here touches ~/.pi or costs anything.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const piCli = join(repo, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part.text ?? "").join("\n") : "");

/** A local server that speaks the OpenAI chat-completions stream and answers with what `brain` returns. */
function fakeModel(brain) {
	let calls = 0;
	const server = createServer((request, response) => {
		let raw = "";
		request.on("data", (chunk) => (raw += chunk));
		request.on("end", async () => {
			const body = JSON.parse(raw || "{}");
			const messages = (body.messages ?? []).map((message) => ({ role: message.role, text: textOf(message.content), toolCalls: message.tool_calls }));
			const system = messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => message.text).join("\n");
			const rest = messages.filter((message) => message.role !== "system" && message.role !== "developer");
			const reply = await brain({ system, messages: rest, last: rest.at(-1) ?? { role: "", text: "" }, tools: (body.tools ?? []).map((tool) => tool.function?.name), descriptions: Object.fromEntries((body.tools ?? []).map((tool) => [tool.function?.name, tool.function?.description ?? ""])) }) ?? { text: "ok" };
			const delta = reply.tool
				? { role: "assistant", tool_calls: [{ index: 0, id: `call_${++calls}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } }] }
				: { role: "assistant", content: reply.text ?? "" };
			const chunk = (choice, usage) => `data: ${JSON.stringify({ id: "fake", object: "chat.completion.chunk", created: 0, model: "fake", choices: choice ? [choice] : [], ...(usage ? { usage } : {}) })}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			// reply.thinking: the model's reasoning, sent first. reply.delay: milliseconds before the answer follows.
			if (reply.thinking) response.write(chunk({ index: 0, delta: { role: "assistant", reasoning_content: reply.thinking }, finish_reason: null }));
			setTimeout(() => {
				response.write(chunk({ index: 0, delta, finish_reason: null }));
				response.write(chunk({ index: 0, delta: {}, finish_reason: reply.tool ? "tool_calls" : "stop" }));
				const total = reply.totalTokens ?? 1100;
				response.write(chunk(undefined, { prompt_tokens: total - 100, completion_tokens: 100, total_tokens: total }));
				response.end("data: [DONE]\n\n");
			}, reply.delay ?? 0);
		});
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Whether tests that exercise the optional Rex integration can run. */
export const hasRex = spawnSync("rex", ["version"], { encoding: "utf8" }).status === 0;

/**
 * Start pi with this repo's extensions and the scripted model.
 * `rex: true` gives it a Rex session of its own to open subagents in; nobody is shown that session,
 * and close() removes it. Without it pi is told it is not in Rex, so no test opens a tab in mine.
 * `args` are more arguments for pi, as --approve to trust the project.
 * Returns { run(prompt), events, agentDir, cwd, close() }.
 */
export async function startPi(brain, { settings = {}, files = {}, env = {}, rex = false, persist = false, args = [], select } = {}) {
	const base = mkdtempSync(join(tmpdir(), "pi-config-test-"));
	const agentDir = join(base, "agent");
	const cwd = join(base, "project");
	mkdirSync(cwd, { recursive: true });
	const installed = spawnSync(join(repo, "install.sh"), { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, encoding: "utf8" });
	if (installed.status !== 0) throw new Error(`install.sh failed: ${installed.stderr}`);
	const server = await fakeModel(brain);
	// models.json is a link into the repo: replace the link, never write through it.
	rmSync(join(agentDir, "models.json"));
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
					api: "openai-completions",
					apiKey: "test",
					models: [{ id: "fake-model", name: "Fake", reasoning: true, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
				},
			},
		}),
	);
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "fake-model", quietStartup: true, ...settings }));
	for (const [path, content] of Object.entries(files)) {
		const target = join(path.startsWith("agent/") ? agentDir : cwd, path.replace(/^agent\//, ""));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}

	let rexSession;
	const rexEnv = { REX_BLOCK: undefined, REX_SESSION: undefined };
	if (rex) {
		const made = spawnSync("rex", ["new", basename(base), "-c", cwd, "--json"], { encoding: "utf8" });
		if (made.status !== 0) throw new Error(`rex new failed: ${made.stderr}`);
		const session = JSON.parse(made.stdout);
		rexSession = session.session_id;
		rexEnv.REX_BLOCK = session.initial_windows[0].block_ids[0];
	}

	const proc = spawn(process.execPath, [piCli, "--mode", "rpc", ...(persist ? [] : ["--no-session"]), ...args], {
		cwd,
		// Run from a subagent's tab, a test must not hand that agent's own settings (its name, parent, project) to the pi it starts.
		env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("PI_"))), ...rexEnv, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", ...env },
		stdio: ["pipe", "pipe", "pipe"],
	});
	const events = [];
	let waiters = [];
	let stderr = "";
	let buffer = "";
	const send = (command) => proc.stdin.write(`${JSON.stringify(command)}\n`);
	proc.stderr.on("data", (chunk) => (stderr += chunk));
	proc.stdout.setEncoding("utf8").on("data", (chunk) => {
		buffer += chunk;
		for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
			const line = buffer.slice(0, end);
			buffer = buffer.slice(end + 1);
			if (!line.trim()) continue;
			const event = JSON.parse(line);
			events.push(event);
			// Every permission question is allowed; other dialogs take their first option.
			if (event.type === "extension_ui_request" && event.method === "select") send({ type: "extension_ui_response", id: event.id, value: select ? select(event) : event.options.includes("Allow") ? "Allow" : event.options[0] });
			if (event.type === "extension_ui_request" && event.method === "confirm") send({ type: "extension_ui_response", id: event.id, confirmed: true });
			waiters = waiters.filter((waiter) => !waiter(event));
		}
	});

	/** Wait for the first event `match` accepts, among those already seen from `from` on or still to come. */
	const until = (match, { from = 0, ms = 30_000, what = "an event" } = {}) =>
		new Promise((resolve, reject) => {
			const seen = events.slice(from).find(match);
			if (seen) return resolve(seen);
			const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}\n${stderr.slice(-2000)}`)), ms);
			waiters.push((event) => {
				if (!match(event)) return false;
				clearTimeout(timer);
				resolve(event);
				return true;
			});
		});

	let ids = 0;
	const request = async (command) => {
		const id = `t${++ids}`;
		send({ id, ...command });
		const response = await until((event) => event.type === "response" && event.id === id, { what: `the response to ${command.type}` });
		if (!response.success) throw new Error(`${command.type} failed: ${response.error}`);
		return response.data;
	};

	return {
		events,
		agentDir,
		cwd,
		rexSession,
		request,
		until,
		/** Send a prompt and wait until pi has nothing more to do. Returns the events of that run. */
		async run(prompt, { settles = 1 } = {}) {
			const from = events.length;
			await request({ type: "prompt", message: prompt });
			let at = from;
			for (let i = 0; i < settles; i++) {
				const settled = await until((event) => event.type === "agent_settled", { from: at, what: "pi to settle" });
				at = events.indexOf(settled) + 1;
			}
			return events.slice(from, at);
		},
		async close() {
			if (proc.exitCode === null && !proc.signalCode) {
				const exited = new Promise(resolve => proc.once("exit", resolve));
				proc.kill();
				const kill = setTimeout(() => proc.kill("SIGKILL"), 7000);
				await exited;
				clearTimeout(kill);
			}
			if (rexSession) spawnSync("rex", ["kill", rexSession]);
			server.close();
			server.closeAllConnections();
			rmSync(base, { recursive: true, force: true });
		},
	};
}

/** The text of every tool result in a run, by tool name. */
export const toolResults = (events, name) =>
	events.filter((event) => event.type === "tool_execution_end" && event.toolName === name).map((event) => ({ text: textOf(event.result?.content), isError: event.isError, details: event.result?.details }));

/** The text of the last assistant message in a run. */
export const lastReply = (events) => {
	const ended = events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").at(-1);
	return ended ? textOf(ended.message.content.filter((part) => part.type === "text")) : "";
};
