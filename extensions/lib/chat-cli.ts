// pi-chat - the project's chat for an agent that is not pi.
//
// A subagent in another harness (Claude Code, Codex, Antigravity) has no pi tool and no pi
// extension, so it gets this command instead, run with plain node. guest.ts writes a small
// launcher for each such child that sets who it is and where the chat is, then calls this file:
//
//   PI_CHAT_FILE    the chat file
//   PI_CHAT_ID      who I am, as name@abcd
//   PI_CHAT_PARENT  the agent my reports go to
//   PI_CHAT_STATE   my own folder: how far into the chat I have been told, my watcher
//   PI_CHAT_FROM    where in the chat I started
//   PI_CHAT_HARNESS claude, codex or agy: each takes a hook's answer its own way
//
// The agent runs the first group in its shell. The harness runs the second group as hooks,
// which is how what others write reaches the agent without anyone typing into its terminal:
//
//   hook prompt     what I was told since last time, added to the prompt being sent
//   hook post-tool  the same, added after a tool call, so an agent at work hears it
//   hook stop       the same, as a reason to go on; with nothing new, my final answer
//                   goes to the chat as my report
//   hook watch      waits for something for me while I am idle, then wakes me. It is started
//                   at every prompt, tool call and stop, and one stays
//   hook end        says I am gone
//
// Codex and Antigravity cannot wait in a hook, and have a few of their own:
//
//   hook start      notes my session; gives Antigravity its role prompt
//   hook invocation Antigravity's prompt and post-tool in one: before every call of the model
//   hook interrupt  Codex was stopped in its tab
//   hook watch-tab  runs beside the program: tells it to look when something is for me while I
//                   am idle, and says I am gone when the program has ended

import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { actConfirmed, announce, type ChatCall, wait } from "./chat-act.ts";
import { type Asker, askerOf, change, Chat, isFor, nameOf, offerNext, ranForParent, readChat, readEvents, report, sizeOf, type Who } from "./chat.ts";
import { agyAnswer, agyInput } from "./guest.ts";
import { guestRun } from "./worker-evidence.ts";

const HELP = `pi-chat: the project's chat, shared with the other agents working here.

  pi-chat read [ID] [--all] [--channel C]   your channels and direct messages, one channel, or one thread
  pi-chat say TEXT [--on ID] [--channel C]  say something, in #main unless a channel is named;
                                       tags in TEXT decide who is told now: @name, @everyone (the
                                       channel's members), @parent, @siblings, @children
  pi-chat dm NAME[,NAME] TEXT          a direct message that only you and that agent find and write in
  pi-chat channel NAME [MEMBER,MEMBER] make a channel, add members to one, or join it
  pi-chat leave NAME
  pi-chat task TITLE [--text T] [--to NAME] [--needs 1,2] [--channel C]
  pi-chat claim [ID]                   take a task (none: the next one ready for you)
  pi-chat complete ID TEXT --outcome succeeded|failed
                                       the result, or why it failed; the outcome is required
  pi-chat fail ID TEXT                 why it failed
  pi-chat release ID                   give it back
  pi-chat block ID TEXT [--options a,b]  what a person must do or decide
  pi-chat unblock ID [CHOICE] | reopen ID | cancel ID
  pi-chat wait [ID] [--seconds N]      until that task settles or gets a reply

Examples:
  pi-chat say "@main which parser library should I use?"
  pi-chat dm main "the tests need the old key names"
  pi-chat claim && pi-chat complete 4 "src/parse.ts written; npm test passes" --outcome succeeded

Where to say something:
  about a task (progress, a finding, a question on it)   pi-chat say TEXT --on ID, so it is found under the task
  for several agents working on related things          pi-chat say TEXT --channel C
  to one agent, and about no task                        pi-chat dm NAME TEXT
  to the user, for what they must see themselves, soon  pi-chat dm you TEXT (it interrupts a person)
  your result                                            pi-chat complete ID TEXT --outcome succeeded|failed; it is kept on the task
  only that you got a message                            nothing: an acknowledgement starts a run in whoever it tells

A message without a tag tells nobody: it is only found by reading the chat.
Saying something that tells someone answers with who has it and who has not confirmed yet.`;

const need = (name: string): string => {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set: pi-chat is started by the launcher pi writes for a subagent, not on its own.`);
	return value;
};

/** `--name value` flags and what is left. */
function parse(args: string[]): { words: string[]; flags: Record<string, string> } {
	const words: string[] = [];
	const flags: Record<string, string> = {};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (arg === "--all") flags.all = "true";
		else if (arg.startsWith("--")) flags[arg.slice(2)] = args[++i] ?? "";
		else words.push(arg);
	}
	return { words, flags };
}

const list = (value: string | undefined) => (value ? value.split(",").map((part) => part.trim()).filter(Boolean) : undefined);
const id = (value: string | undefined, what = "ID") => {
	const number = Number((value ?? "").replace(/^#/, ""));
	if (!value || !Number.isInteger(number)) throw new Error(`${what} is required: a thread's number, as in 3 or #3.`);
	return number;
};

/** The call a command line stands for. */
function call(command: string, words: string[], flags: Record<string, string>): ChatCall {
	const text = (from: number) => words.slice(from).join(" ") || undefined;
	switch (command) {
		case "read":
			return { action: "read", id: words[0] ? id(words[0]) : undefined, state: flags.all ? "all" : undefined, channel: flags.channel };
		case "say":
			return { action: "say", text: text(0), id: flags.on ? id(flags.on, "--on") : undefined, channel: flags.channel };
		case "channel":
			return { action: "channel", channel: words[0], to: list(words[1]) };
		case "leave":
			return { action: "leave", channel: words[0] };
		case "dm":
			return { action: "dm", to: list(words[0]), text: text(1) };
		case "task":
			return { action: "create", title: text(0), text: flags.text, to: list(flags.to), needs: list(flags.needs)?.map((need) => id(need, "--needs")), channel: flags.channel };
		case "claim":
			return { action: "claim", id: words[0] ? id(words[0]) : undefined };
		case "complete":
		case "fail":
		case "block":
			return { action: command, id: id(words[0]), text: text(1), options: list(flags.options), outcome: flags.outcome as ChatCall["outcome"] };
		case "release":
		case "reopen":
		case "cancel":
			return { action: command, id: id(words[0]) };
		case "unblock":
			return { action: "unblock", id: id(words[0]), text: text(1) };
		case "wait":
			return { action: "wait", id: words[0] ? id(words[0]) : undefined, timeout_seconds: flags.seconds ? Number(flags.seconds) : undefined };
		default:
			throw new Error(`There is no pi-chat ${command}.\n\n${HELP}`);
	}
}

// ── what the hooks do ───────────────────────────────────────────────────────

/** What I was told since the last time I asked, oldest first. Each event is given out once, and the sender gets its receipt. */
async function inbox(file: string, me: Who, state: string): Promise<string[]> {
	const cursor = join(state, "cursor");
	const readCursor = () => (existsSync(cursor) ? Number(readFileSync(cursor, "utf8")) || 0 : Number(process.env.PI_CHAT_FROM) || 0);
	if (readCursor() === sizeOf(file)) return [];
	// Another hook may deliver between the check and the lock. Read the cursor again before replaying.
	return change(file, (_chat, add, now) => {
		const from = readCursor();
		const chat = new Chat();
		for (const past of readEvents(file, 0, from).events) chat.apply(past);
		const read = readEvents(file, from);
		const told: string[] = [];
		mkdirSync(state, { recursive: true });
		for (const event of read.events) {
			const woken = chat.wakes(event);
			chat.apply(event);
			// What I wrote myself I am not told, but for the next task I took when I finished.
			if ((event.by === me.id && event.type !== "offer") || !isFor(me, woken)) continue;
			const text = announce(chat, event, now);
			if (!text) continue;
			told.push(text);
			// Who wrote to me during this run: the stop hook reads it to know whether the run was my parent's business.
			appendFileSync(join(state, "askers"), `${JSON.stringify(askerOf(event, chat.seq))}\n`);
			if (event.type === "message" || event.type === "reply" || event.type === "task") add({ type: "got", by: me.id, at: now, seq: chat.seq });
		}
		// What was just added lies after this place, and is passed over as my own next time.
		writeFileSync(cursor, String(read.offset));
		return told;
	});
}

/** Whether there is something inbox would give out, without taking it. */
function pending(file: string, me: Who, state: string): boolean {
	const cursor = join(state, "cursor");
	const from = existsSync(cursor) ? Number(readFileSync(cursor, "utf8")) || 0 : Number(process.env.PI_CHAT_FROM) || 0;
	const chat = new Chat();
	for (const past of readEvents(file, 0, from).events) chat.apply(past);
	for (const event of readEvents(file, from).events) {
		const woken = chat.wakes(event);
		chat.apply(event);
		if (!(event.by === me.id && event.type !== "offer") && isFor(me, woken) && announce(chat, event, Date.now())) return true;
	}
	return false;
}

const run = promisify(execFile);
const NUDGE = "There is something new for you in the project's chat. It comes with this prompt.";
/** How long a nudge has to start a run before the next one, and how often Antigravity's screen is read while it works. */
const NUDGE_MS = 30_000;
const SCREEN_MS = 3_000;

async function agyScreen(): Promise<ReturnType<typeof agyInput>> {
	const block = need("REX_BLOCK");
	return agyInput((await run("rex", ["capture", "-s", block, "-b", block, "--trim"], { timeout: 10_000, maxBuffer: 1 << 27 })).stdout);
}

/** Start a run of an idle agent from outside it. False when it cannot take one now. */
async function nudge(harness: string, state: string): Promise<boolean> {
	if (harness === "codex") {
		const session = join(state, "session");
		if (!existsSync(session)) return false;
		await run("codex", ["queue", "--thread", readFileSync(session, "utf8"), "--message", NUDGE], { timeout: 20_000 });
		return true;
	}
	// What the user is typing there is theirs: wait until the line is empty.
	if (!(await agyScreen())?.empty) return false;
	const block = need("REX_BLOCK");
	await run("rex", ["send", "-s", block, "-b", block, NUDGE], { timeout: 10_000 });
	// Sent together, the Enter is taken as part of a paste.
	await new Promise((resolve) => setTimeout(resolve, 400));
	await run("rex", ["send-key", "-s", block, "-b", block, "enter"], { timeout: 10_000 });
	return true;
}

const stdin = (): any => {
	try {
		return JSON.parse(readFileSync(0, "utf8"));
	} catch {
		return {};
	}
};

async function hook(kind: string, file: string, me: Who, state: string): Promise<number> {
	const watcher = join(state, "watcher");
	// While this file is there, a run of mine is going on, and what arrives reaches it through its own hooks.
	const busy = join(state, "busy");
	const watching = (): number | undefined => {
		try {
			const pid = Number(readFileSync(watcher, "utf8"));
			process.kill(pid, 0);
			return pid;
		} catch {
			return undefined;
		}
	};
	const run = process.env.PI_CHAT_CWD ? guestRun(state, process.env.PI_CHAT_CWD) : undefined;
	const setBusy = (on: boolean) => {
		mkdirSync(state, { recursive: true });
		if (on) {
			if (!existsSync(busy) || kind === "prompt") run?.start();
			writeFileSync(busy, "");
		} else {
			run?.clear();
			rmSync(busy, { force: true });
		}
	};
	const harness = process.env.PI_CHAT_HARNESS ?? "claude";
	const agy = harness === "agy";
	const session = join(state, "session");
	const tool = kind === "post-tool" || kind === "failed-tool";
	const input = kind === "stop" || (tool && run) || (harness !== "claude" && kind !== "watch-tab" && kind !== "end") ? stdin() : {};
	const idle = (stopped: boolean) => change(file, (_chat, add, now) => add({ type: "idle", by: me.id, at: now, name: me.name, ...(stopped ? { stopped: true } : {}) }));
	/** Antigravity takes every answer as JSON, an empty one too. */
	const steps = (text: string | undefined) => process.stdout.write(JSON.stringify(text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {}));
	// Subagents of its own run the same hooks: what is for me is not for them, and their end is not mine.
	const current: unknown = agy ? input.conversationId : input.session_id;
	const nested = agy
		? !!input.rootConversationId && input.rootConversationId !== current
		: harness === "codex" && kind !== "start" && !!current && existsSync(session) && readFileSync(session, "utf8") !== current;
	if (nested || (harness === "claude" && input.agent_id)) {
		if (agy) steps(undefined);
		return 0;
	}
	if (harness !== "claude" && typeof current === "string" && (kind === "start" || !existsSync(session))) {
		mkdirSync(state, { recursive: true });
		writeFileSync(session, current);
	}
	if (kind === "start") {
		if (agy) {
			run?.start();
			steps(readFileSync(join(state, `${me.name}.md`), "utf8"));
		}
		return 0;
	}
	if (kind === "invocation") {
		setBusy(true);
		steps((await inbox(file, me, state)).join("\n\n"));
		return 0;
	}
	if (kind === "interrupt") {
		setBusy(false);
		await idle(true);
		return 0;
	}
	if (tool && run) {
		if (["Bash", "shell", "exec_command", "shell_command"].includes(input.tool_name)) {
			const response = input.tool_response;
			const status = response?.exit_code ?? response?.exitCode;
			// Codex can give plain output on both success and failure. Never infer status from it.
			run.observe(input.tool_input?.command ?? input.tool_input?.cmd, status, kind === "failed-tool" || response?.interrupted === true);
		}
		if (kind === "failed-tool") return 0;
	}
	if (kind === "prompt" || kind === "post-tool") {
		if (kind === "prompt") setBusy(true);
		const told = await inbox(file, me, state);
		if (!told.length) return 0;
		// A prompt hook's plain output is added to the prompt; after a tool call it takes the JSON form.
		process.stdout.write(kind === "prompt" ? told.join("\n\n") : JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: told.join("\n\n") } }));
		return 0;
	}
	if (kind === "stop") {
		const goOn = (reason: string) => process.stdout.write(JSON.stringify({ decision: agy ? "continue" : "block", reason }));
		if (agy && input.terminationReason === "USER_CANCELED") {
			setBusy(false);
			await idle(true);
			steps(undefined);
			return 0;
		}
		const told = await inbox(file, me, state);
		if (told.length) {
			goOn(`Before you stop, this arrived in the chat for you:\n\n${told.join("\n\n")}`);
			return 0;
		}
		let answer = typeof input.last_assistant_message === "string" ? input.last_assistant_message.trim() : "";
		if (agy) answer = input.error ? `Failed: ${input.error}` : existsSync(input.transcriptPath ?? "") ? agyAnswer(readFileSync(input.transcriptPath, "utf8")) : "";
		const asked = join(state, "askers");
		const askers = existsSync(asked) ? readFileSync(asked, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Asker) : [];
		rmSync(asked, { force: true });
		// A run that only answered in the chat what was written to it there has nothing more for the parent.
		// Nor has a run that ended with nothing said.
		if (answer && ranForParent(readChat(file), me.name, need("PI_CHAT_PARENT"), askers)) await report(file, me, need("PI_CHAT_PARENT"), answer, run?.read());
		else await idle(false);
		// Free again: if a task was for me and nobody took it, I go on with it.
		const next = await offerNext(file, me) ? await inbox(file, me, state) : [];
		if (next.length) {
			run?.start();
			goOn(`You are free, and this task in the chat is for you:\n\n${next.join("\n\n")}`);
			return 0;
		}
		setBusy(false);
		if (agy) steps(undefined);
		return 0;
	}
	if (kind === "watch-tab") {
		const program = process.ppid;
		let nudged = 0;
		let looked = 0;
		let nothingAt = -1;
		for (;;) {
			// The program has ended, and I was handed to another parent.
			if (process.ppid !== program) return hook("end", file, me, state);
			try {
				if (existsSync(busy)) {
					nudged = 0;
					// Stopped in its tab, Antigravity runs no hook: its screen says so.
					if (agy && Date.now() - looked >= SCREEN_MS) {
						looked = Date.now();
						if ((await agyScreen())?.interrupted && existsSync(busy)) {
							setBusy(false);
							await idle(true);
						}
					}
				} else if (Date.now() - nudged >= NUDGE_MS) {
					const size = sizeOf(file);
					if (size !== nothingAt) {
						if (!pending(file, me, state)) nothingAt = size;
						else if (await nudge(harness, state)) nudged = Date.now();
					}
				}
			} catch {
				// The program or Rex did not answer: the next round tries again.
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}
	if (kind === "watch") {
		// The harness starts one of these at every prompt, tool call and stop; one stays. So there is a
		// watcher after a run that was interrupted too, which ends without the stop that would start one.
		if (watching()) return 0;
		mkdirSync(state, { recursive: true });
		writeFileSync(watcher, String(process.pid));
		const program = process.ppid;
		for (;;) {
			// The harness that started me is gone, and I was handed to another parent.
			if (process.ppid !== program) return 0;
			// Only an idle agent is woken: one at work is told by its prompt, tool and stop hooks.
			if (!existsSync(busy)) {
				const told = await inbox(file, me, state);
				if (told.length) {
					// Exit code 2 from this hook wakes the agent, with what is written here: a run begins.
					setBusy(true);
					process.stderr.write(told.join("\n\n"));
					return 2;
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}
	if (kind === "end") {
		const pid = watching();
		if (pid) process.kill(pid);
		// Another may have my name by now: only the one in my own tab is me.
		await change(file, (chat, add, now) => {
			const agent = chat.agents.get(me.name);
			if (!agent || (!agent.gone && (!process.env.REX_BLOCK || agent.block === process.env.REX_BLOCK))) add({ type: "gone", by: me.id, at: now, name: me.name });
		});
		rmSync(state, { recursive: true, force: true });
		return 0;
	}
	throw new Error(`There is no hook ${kind}.`);
}

async function main(): Promise<number> {
	const [command, ...rest] = process.argv.slice(2);
	if (!command || command === "help" || command === "--help" || command === "-h") {
		console.log(HELP);
		return 0;
	}
	const file = need("PI_CHAT_FILE");
	const me: Who = { id: need("PI_CHAT_ID"), name: nameOf(need("PI_CHAT_ID")) };
	if (command === "hook") return hook(rest[0] ?? "", file, me, need("PI_CHAT_STATE"));
	const { words, flags } = parse(rest);
	const what = call(command, words, flags);
	if (process.env.PI_CHAT_CWD && (what.action === "complete" || what.action === "fail")) {
		what.evidence = guestRun(need("PI_CHAT_STATE"), process.env.PI_CHAT_CWD).read();
	}
	console.log(what.action === "wait" ? await wait(file, me, what, undefined) : await actConfirmed(file, me, false, what));
	return 0;
}

main().then(
	(code) => process.exit(code),
	(error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	},
);
