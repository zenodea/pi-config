// The binding belongs to a Pi session, not to its cwd or terminal pane. A fork has
// a different session id and chooses its own project. /tree keeps the binding.
import { basename } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Project, projectId } from "./chat-projects.ts";

export const PROJECT_ENTRY = "chat-project";
export const NO_PROJECT = "No chat project selected. Use project list, then resume the matching project by id or create a new one. Ask the user if the match is ambiguous.";

type Context = Pick<ExtensionContext, "cwd" | "sessionManager">;
export function selectedProject(ctx: Context): Project | undefined {
	// Explicit login-shell overrides and subagents (even in worktrees) keep their supplied project.
	const inherited = process.env.PI_CHAT_PROJECT;
	if (inherited) return { id: inherited.startsWith("project:") ? inherited.slice(8) : "folder", title: process.env.PI_CHAT_PROJECT_TITLE || basename(inherited), key: inherited };
	const session = ctx.sessionManager.getSessionId();
	const last = ctx.sessionManager.getEntries().findLast((entry) => entry.type === "custom" && entry.customType === PROJECT_ENTRY && (entry.data as { session?: unknown } | undefined)?.session === session);
	if (last?.type !== "custom") return undefined;
	const data = last.data as { id?: unknown; title?: unknown; cwd?: unknown };
	if (data.cwd !== ctx.cwd || typeof data.title !== "string" || typeof data.id !== "string" || (data.id !== "folder" && !projectId.test(data.id))) return undefined;
	return { id: data.id, title: data.title, key: data.id === "folder" ? ctx.cwd : `project:${data.id}` };
}

export function projectOf(ctx: Context): string {
	const project = selectedProject(ctx);
	if (!project) throw new Error(NO_PROJECT);
	return project.key;
}
