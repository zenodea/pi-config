import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { basename } from "node:path";
import { list } from "./chat-act.ts";
import { chatFile, isOpen, nameOf, readChat, whoAmI, YOU } from "./chat.ts";
import { createProject, lookupProject, projects, type Project } from "./chat-projects.ts";
import { NO_PROJECT, selectedProject } from "./chat-route.ts";

/** Selection is separate from discovery: listing never opens a chat, takes a lead name, or acknowledges a DM. */
export function registerProjects(pi: ExtensionAPI, attach: (ctx: ExtensionContext, p: Project) => Promise<void>) {
	const dir = getAgentDir();
	const summary = (p: Project) => {
		const chat = readChat(chatFile(dir, p.key)), now = Date.now();
		const tasks = chat.threads.filter(t => t.task && isOpen(chat.state(t, now)));
		const workers = [...chat.agents.values()].filter(a => !a.gone).length;
		return `${workers} workers · ${tasks.length} open tasks` + (tasks.length ? `: ${tasks.slice(-6).map(t => `#${t.id} ${t.title.replace(/\s+/g, " ").slice(0, 100)} [${chat.state(t, now)}]`).join("; ")}` : "");
	};
	const listing = (ctx: ExtensionContext, rows: Project[]) => {
		const current = selectedProject(ctx);
		return rows.map(p => `${p.key === current?.key ? "● " : ""}${p.title} (${p.id}) · ${summary(p)}`).join("\n") || "No projects in this folder yet.";
	};
	const changeable = (ctx: ExtensionContext, manual: boolean) => {
		if (process.env.PI_SUBAGENT || process.env.PI_CHAT_PROJECT) throw new Error("This session is attached to an inherited project and cannot switch.");
		const old = selectedProject(ctx);
		if (!old) return;
		if (!manual) throw new Error(`Already in Project: ${old.title}. Only the user can switch a bound session, with /project list.`);
		if (!ctx.isIdle() || ctx.hasPendingMessages()) throw new Error("Wait for this session to settle before switching projects.");
		const chat = readChat(chatFile(dir, old.key)), me = whoAmI(ctx).name;
		const mine = (id: string | undefined) => id && chat.nameNow(nameOf(id)) === me;
		if (chat.descendants(me).length || chat.threads.some(t => t.task && isOpen(chat.state(t, Date.now())) && [t.by, t.holder, t.blocker, ...t.to].some(mine))) {
			throw new Error("This session still has workers or unfinished tasks here. Start a fresh Pi session for the other project.");
		}
	};
	const choose = async (ctx: ExtensionContext, action: "create" | "resume", value: string, manual = false) => {
		const current = selectedProject(ctx);
		if (action === "resume" && current && current.id === value) return `Already in Project: ${current.title}.`;
		changeable(ctx, manual);
		const p = action === "create" ? createProject(dir, ctx.cwd, value) : lookupProject(dir, ctx.cwd, value);
		await attach(ctx, p);
		const note = `${action === "create" ? "Created" : "Resumed"} Project: ${p.title}`;
		if (ctx.hasUI) ctx.ui.notify(note, "info");
		return note;
	};

	pi.registerTool({
		name: "project", label: "Chat project", executionMode: "sequential",
		description: "Select the shared chat for this parent Pi session when you first need chat or workers. list returns projects in this folder and open task titles (discovery only); resume by exact id; create with a short project title. Joining doesn't claim tasks or wake workers. A child always stays in its parent's project.",
		promptSnippet: "Find, resume, or create the shared project for chat and workers",
		promptGuidelines: ["Before first using chat or subagent in an unbound parent session, use project list. Resume an unmistakable match (e.g. a specific unfinished task), ask the user if multiple projects plausibly fit, or create a short named project for new work. Don't create projects for ordinary conversation. Never take over another worker's claim just because you joined."],
		parameters: Type.Object({ action: StringEnum(["list", "resume", "create"] as const), id: Type.Optional(Type.String()), title: Type.Optional(Type.String()) }),
		async execute(_id, args, _signal, _update, ctx) {
			const current = selectedProject(ctx);
			const text = args.action === "list" ? (process.env.PI_CHAT_PROJECT && current ? `Inherited Project: ${current.title}` : listing(ctx, projects(dir, ctx.cwd)))
				: await choose(ctx, args.action, (args.action === "resume" ? args.id : args.title) ?? "");
			return { content: [{ type: "text", text }], details: undefined };
		},
	});

	// Old prompts and profiles may call chat directly. With no candidates, a fresh
	// project is unambiguous. Never send a message into an existing chat by guessing.
	let prompt = "";
	pi.on("before_agent_start", (event) => { if (event.messageType === "user") prompt = event.prompt; });
	const firstUse = (ctx: ExtensionContext) => {
		if (selectedProject(ctx)) return;
		if (projects(dir, ctx.cwd).length) throw new Error(NO_PROJECT);
		const title = (pi.getSessionName() || prompt || basename(ctx.cwd)).split(/\r?\n/)[0]!.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim().slice(0, 70) || "New project";
		return choose(ctx, "create", title);
	};
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName === "chat" || (event.toolName === "subagent" && process.env.REX_BLOCK)) {
			try { await firstUse(ctx); } catch (e) { return { block: true, reason: String(e) }; }
		}
	});

	const picker = async (ctx: ExtensionContext) => {
		const current = selectedProject(ctx);
		if (process.env.PI_CHAT_PROJECT && current) { ctx.ui.notify(`Inherited Project: ${current.title}`, "info"); return; }
		const rows = projects(dir, ctx.cwd);
		if (ctx.mode !== "tui") { ctx.ui.notify(listing(ctx, rows), "info"); return; }
		const options = rows.map(p => `${p.key === current?.key ? "● " : ""}${p.title} · ${p.id.slice(0, 8)} · ${summary(p)}`);
		const make = "+ Create project…";
		const picked = await ctx.ui.select(`Projects in ${ctx.cwd}`, [...options, make]);
		if (!picked) return;
		if (picked === make) {
			const title = await ctx.ui.input("New project name");
			if (title?.trim()) await choose(ctx, "create", title, true);
			return;
		}
		const p = rows[options.indexOf(picked)]!;
		const view = "Preview chat (read only)", join = "Join this project";
		const action = await ctx.ui.select(`Project: ${p.title}`, p.key === current?.key ? [view] : [view, join]);
		if (action === view) ctx.ui.notify(list(readChat(chatFile(dir, p.key)), Date.now(), true, YOU, true), "info");
		if (action === join) await choose(ctx, "resume", p.id, true);
	};
	pi.registerCommand("project", {
		description: "List this folder’s projects without switching: /project list. Or /project join <id>, /project new <name>.",
		handler: async (args, ctx) => {
			try {
				const command = args.trim();
				if (!command || command === "list") await picker(ctx);
				else if (command.startsWith("join ")) await choose(ctx, "resume", command.slice(5).trim(), true);
				else if (command.startsWith("new ")) await choose(ctx, "create", command.slice(4).trim(), true);
				else ctx.ui.notify("Use /project list, /project join <id>, or /project new <name>.", "info");
			} catch (e) { ctx.ui.notify(String(e), "error"); }
		},
	});
	return picker;
}
