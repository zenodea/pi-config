// pi-chat - the project's chat for an agent that is not pi.
//
// A subagent in another harness (Claude Code) has no pi tool and no pi extension, so it
// gets this command instead, run with plain node. subagent.ts writes a small launcher
// for each such child that sets who it is and where the chat is, then calls this file:
//
//   PI_CHAT_FILE    the chat file
//   PI_CHAT_ID      who I am, as name@abcd
//   PI_CHAT_PARENT  the agent my reports go to
//   PI_CHAT_STATE   my own folder: how far into the chat I have been told, my watcher
//   PI_CHAT_FROM    where in the chat I started
//
// The agent runs the first group in its shell. The harness runs the second group as hooks,
// which is how what others write reaches the agent without anyone typing into its terminal:
//
//   hook prompt     what I was told since last time, added to the prompt being sent
//   hook post-tool  the same, added after a tool call, so an agent at work hears it
//   hook stop       the same, as a reason to go on; with nothing new, my final answer
//                   goes to the chat as my report
//   hook watch      started when I go idle: waits for something for me, then wakes me
//   hook end        says I am gone

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, announce, type ChatCall, wait } from "./chat-act.ts";
import { change, Chat, isFor, nameOf, readEvents, say, sizeOf, type Who } from "./chat.ts";

const HELP = `pi-chat: the project's chat, shared with the other agents working here.

  pi-chat read [ID] [--all]            the open tasks and latest messages, or one thread
  pi-chat say TEXT [--on ID]           say something; @name or @everyone in TEXT decides who is told now
  pi-chat dm NAME[,NAME] TEXT          a direct message that only you and they find and write in
  pi-chat task TITLE [--text T] [--to NAME] [--needs 1,2]
  pi-chat claim [ID]                   take a task (none: the next one ready for you)
  pi-chat complete ID TEXT             the result
  pi-chat fail ID TEXT                 why it failed
  pi-chat release ID                   give it back
  pi-chat block ID TEXT [--options a,b]  what a person must do or decide
  pi-chat unblock ID [CHOICE] | reopen ID | cancel ID
  pi-chat wait [ID] [--seconds N]      until that task settles or gets a reply

Examples:
  pi-chat say "@main which parser library should I use?"
  pi-chat dm main "the tests need the old key names"
  pi-chat claim && pi-chat complete 4 "src/parse.ts written; npm test passes"

A message without a tag tells nobody: it is only found by reading the chat.`;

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
			return { action: "read", id: words[0] ? id(words[0]) : undefined, state: flags.all ? "all" : undefined };
		case "say":
			return { action: "say", text: text(0), id: flags.on ? id(flags.on, "--on") : undefined };
		case "dm":
			return { action: "dm", to: list(words[0]), text: text(1) };
		case "task":
			return { action: "create", title: text(0), text: flags.text, to: list(flags.to), needs: list(flags.needs)?.map((need) => id(need, "--needs")) };
		case "claim":
			return { action: "claim", id: words[0] ? id(words[0]) : undefined };
		case "complete":
		case "fail":
		case "block":
			return { action: command, id: id(words[0]), text: text(1), options: list(flags.options) };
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

/** What I was told since the last time I asked, oldest first. Each event is given out once. */
function inbox(file: string, me: Who, state: string): string[] {
	// Under the chat's lock, so two hooks running at once do not tell me the same thing twice.
	return change(file, (_chat, _add, now) => {
		const cursor = join(state, "cursor");
		const from = existsSync(cursor) ? Number(readFileSync(cursor, "utf8")) || 0 : Number(process.env.PI_CHAT_FROM) || 0;
		const chat = new Chat();
		for (const past of readEvents(file, 0, from).events) chat.apply(past);
		const read = readEvents(file, from);
		const told: string[] = [];
		for (const event of read.events) {
			const woken = chat.wakes(event);
			chat.apply(event);
			if (event.by === me.id || !isFor(me, woken)) continue;
			const text = announce(chat, event, now);
			if (text) told.push(text);
		}
		mkdirSync(state, { recursive: true });
		writeFileSync(cursor, String(read.offset));
		return told;
	});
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
	const stopWatcher = () => {
		try {
			process.kill(Number(readFileSync(watcher, "utf8")));
		} catch {
			// There was none, or it has ended.
		}
	};
	if (kind === "prompt" || kind === "post-tool") {
		const told = inbox(file, me, state);
		if (!told.length) return 0;
		// A prompt hook's plain output is added to the prompt; after a tool call it takes the JSON form.
		process.stdout.write(kind === "prompt" ? told.join("\n\n") : JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: told.join("\n\n") } }));
		return 0;
	}
	if (kind === "stop") {
		const input = stdin();
		const told = inbox(file, me, state);
		if (told.length) {
			process.stdout.write(JSON.stringify({ decision: "block", reason: `Before you stop, this arrived in the chat for you:\n\n${told.join("\n\n")}` }));
			return 0;
		}
		const answer = typeof input.last_assistant_message === "string" ? input.last_assistant_message.trim() : "";
		say(file, me, answer || "(the subagent ended without a reply)", [need("PI_CHAT_PARENT")], true);
		return 0;
	}
	if (kind === "watch") {
		// One watcher at a time: the one a later stop starts replaces this one.
		stopWatcher();
		mkdirSync(state, { recursive: true });
		writeFileSync(watcher, String(process.pid));
		let size = -1;
		const harness = process.ppid;
		for (;;) {
			// The harness that started me is gone, and I was handed to another parent.
			if (process.ppid !== harness) return 0;
			const now = sizeOf(file);
			if (now !== size) {
				size = now;
				const told = inbox(file, me, state);
				if (told.length) {
					// Exit code 2 from this hook wakes the agent, with what is written here.
					process.stderr.write(told.join("\n\n"));
					return 2;
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
	}
	if (kind === "end") {
		stopWatcher();
		change(file, (_chat, add, now) => add({ type: "gone", by: me.id, at: now, name: me.name }));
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
	console.log(what.action === "wait" ? await wait(file, me, what, undefined) : act(file, me, false, what));
	return 0;
}

main().then(
	(code) => process.exit(code),
	(error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	},
);
