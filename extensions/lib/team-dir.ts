import { getAgentDir, parseArgs } from "@earendil-works/pi-coding-agent";
import { scratch } from "./scratch.ts";

// The CLI keeps an unsaved session in memory. Workers still need a shared
// mailbox; give the process one private directory across all extensions and
// /reload, never the saved project's log or the user's agent directory.
export const unsaved = !!parseArgs(process.argv.slice(2)).noSession;
const TEMP_TEAM = Symbol.for("pi-config.temporary-team");
export function teamDir(): string {
	if (!unsaved) return getAgentDir();
	if (process.env.PI_WORKER_ID && process.env.PI_TEAM_DIR) return process.env.PI_TEAM_DIR;
	const shared = globalThis as typeof globalThis & { [TEMP_TEAM]?: string };
	if (!shared[TEMP_TEAM]) {
		const temp = scratch();
		shared[TEMP_TEAM] = temp.path;
		process.once("exit", temp.close);
	}
	return shared[TEMP_TEAM];
}
