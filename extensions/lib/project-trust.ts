import { statSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionContext, getAgentDir, hasTrustRequiringProjectResources, parseArgs, ProjectTrustStore } from "@earendil-works/pi-coding-agent";

// Pi treats a folder with no *native* project resources as trusted without
// asking. That probe doesn't include AGENTS.md, .pi/agents or .pi/rules.
const startup = parseArgs(process.argv.slice(2));
const decisions = new WeakMap<object, boolean>();
export function trustedProject(ctx: ExtensionContext): boolean {
	if (!ctx.isProjectTrusted?.()) return false;
	const key = ctx.sessionManager ?? ctx;
	if (!decisions.has(key)) {
		// Snapshot the native gate at session_start, not after a tool creates .pi/skills.
		try {
			decisions.set(key, startup.projectTrustOverride ?? new ProjectTrustStore(getAgentDir()).get(ctx.cwd) ?? hasTrustRequiringProjectResources(ctx.cwd));
		} catch { decisions.set(key, false); }
	}
	return decisions.get(key)!;
}

export function workerTrust(ctx: ExtensionContext, cwd: string): string[] {
	if (!trustedProject(ctx) || cwd !== ctx.cwd) return ["-na", "-nc"];
	return startup.noContextFiles ? ["-a", "-nc"] : ["-a"];
}

// -nc skips global instructions too. Carry only the global path selected by
// Pi's priority order. Honour an explicit -nc all the way down the team.
export function globalContext() {
	if (startup.noContextFiles) return process.env.PI_WORKER_ID ? process.env.PI_WORKER_GLOBAL_CONTEXT : undefined;
	return ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]
		.map(name => join(getAgentDir(), name)).find(path => statSync(path, { throwIfNoEntry: false })?.isFile());
}
