import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A local author label, never a chat address or stored identity. */
export function readDisplayName(agentDir: string): string {
	try {
		const value = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))?.displayName;
		const name = typeof value === "string" ? value.trim() : "";
		if (name && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)) return name;
	} catch { /* Missing or invalid settings leave the default label intact. */ }
	return "You";
}
