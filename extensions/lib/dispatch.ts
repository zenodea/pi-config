// A dispatch is one task plan. Only the parent that validated it starts the workers.
import { existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { change, type Chat, nameOf, type Thread, type Who, type Worktree } from "./chat.ts";
import { uncommitted } from "./worktree.ts";

const READ_ONLY = new Set(["read", "ast", "ls", "grep", "find", "web_search", "web_fetch", "chat"]);

export function isolated(harness: string, tools?: string[]) {
	return harness !== "pi" || !tools?.length || !tools.every(tool => READ_ONLY.has(tool));
}

export function plan<T extends { agent: string; task: string; needs?: string[]; isolate: boolean }>(file: string, me: Who, jobs: T[], active = () => true) {
	return change(file, (chat, add, at) => {
		if (!active()) throw new Error("Parent session changed before dispatch.");
		const by = me.id;
		const channel = chat.isLead(me.name) ? undefined : (chat.teamOf(me.name) ?? `${me.name}-team`);
		if (channel && !chat.channels.has(channel)) add({ type: "channel", by, at, name: channel, members: [me.name], team: me.name });
		const planned = new Map<string, { id: number; isolate: boolean }>();
		return jobs.map(job => {
			const { agent, task } = job;
			if (chat.agents.has(agent) || chat.isLead(agent) || chat.channels.has(agent) || chat.reserved(agent)) throw new Error(`'${agent}' is already in use. Dispatch needs fresh, distinct names.`);
			if (!task.trim()) throw new Error(`Give '${agent}' a nonempty task.`);
			const needs: number[] = [];
			let isolate = job.isolate;
			for (const name of job.needs ?? []) {
				const input = planned.get(name);
				if (!input) throw new Error(`'${agent}' needs '${name}', which must be listed earlier in workers.`);
				if (needs.includes(input.id)) throw new Error(`'${agent}' lists '${name}' twice.`);
				needs.push(input.id);
				isolate ||= input.isolate;
			}
			const id = chat.nextId();
			const title = task.trim().split("\n")[0]!.slice(0, 80);
			add({ type: "task", by, at, id, title, text: title === task ? "" : task, channel, needs, to: [agent], tell: [], dispatch: true });
			planned.set(agent, { id, isolate });
			return { ...job, id, isolate };
		});
	});
}

/** The parent owns the launch instructions. Don't strand a reservation when its session ends. */
export function cancelUnstarted(file: string, ids: number[]) {
	if (!ids.length) return;
	return change(file, (chat, add, at) => {
		for (const task of ids) {
			const job = chat.find(task);
			if (job?.dispatch && !job.told.length && (job.base === "open" || job.base === "claimed")) add({ type: "set", by: job.by, at, task, state: "canceled" });
		}
	});
}

/** Only a commit observed on this very assignment can feed another worker. */
export function inputs(chat: Chat, task: Thread) {
	const sources: { tree: Worktree; head: string }[] = [];
	for (const id of task.needs) {
		const input = chat.find(id);
		const worker = chat.agents.get(nameOf(input?.settledBy ?? ""));
		if (input?.base !== "completed" || worker?.dispatch !== id) throw new Error(`Input #${id} or its worker changed. Check its result before integration.`);
		if (!worker.worktree) continue;
		const head = input.worker?.observed?.git?.head;
		if (!head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw new Error(`No commit was observed for #${id}. Check its result before integration.`);
		sources.push({ tree: worker.worktree, head });
	}
	return sources;
}

/** Combine commit objects, never branches or checkouts. Conflicts leave every working tree alone. */
export async function combinedHead(pi: Pick<ExtensionAPI, "exec">, root: string, sources: ReturnType<typeof inputs>) {
	if (["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"].some(key => process.env[key] !== undefined)) throw new Error("Cannot isolate a checkout with Git directory or index overrides.");
	const git = async (...args: string[]) => {
		const result = await pi.exec("git", ["-C", root, ...args]);
		if (result.code !== 0) throw new Error(result.stderr.trim() || `git ${args[0]} failed`);
		return result.stdout.replace(/\n$/, "");
	};
	const base = await git("rev-parse", "--verify", "HEAD");
	let head = base;
	for (const { tree, head: commit } of sources) {
		if (tree.root !== root || await git("rev-parse", "--verify", `refs/heads/${tree.branch}`) !== commit) throw new Error(`${tree.branch} moved since the task completed.`);
		if (existsSync(tree.path) && (await git("-C", tree.path, "rev-parse", "HEAD") !== commit || !isDeepStrictEqual(uncommitted(tree.path), tree.copied ?? {}))) throw new Error(`${tree.branch} has changes outside its reported commit.`);
		const common = await git("merge-base", head, commit);
		if (common === commit) continue;
		if (common === head) { head = commit; continue; }
		const merged = await pi.exec("git", ["-C", root, "merge-tree", "--write-tree", "--name-only", "--no-messages", head, commit]);
		if (merged.code !== 0) throw new Error(`Could not integrate ${tree.branch}. ${merged.stderr.trim() || `Conflicts: ${merged.stdout.trim().split("\n").slice(1).join(", ")}`}`);
		head = await git("-c", "user.name=Pi", "-c", "user.email=pi@localhost", "commit-tree", merged.stdout.trim(), "-p", head, "-p", commit, "-m", "Combine dispatched tasks for verification");
	}
	if (head !== base) {
		const changed = (await git("diff", "--name-only", "--no-renames", "-z", base, head)).split("\0").filter(Boolean);
		for (const path of (await git("ls-files", "--others", "--exclude-standard", "-z")).split("\0")) {
			if (path && changed.some(other => path === other || path.startsWith(other + "/") || other.startsWith(path + "/"))) throw new Error(`Integration would overlap the parent's untracked ${path}.`);
		}
	}
	return { base, head };
}
