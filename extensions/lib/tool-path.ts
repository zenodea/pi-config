import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "@earendil-works/pi-coding-agent";

// Pi's path resolver isn't exported. Before 1.11 even writes stripped @ and normalized spaces.
const [major, minor] = VERSION.split(".").map(Number);
export const literalPaths = major > 1 || (major === 1 && minor >= 11);
const spaces = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export function toolPath(cwd: string, input: string, tool: string) {
	const name = literalPaths ? input : input.replace(spaces, " ").replace(/^@/, "");
	const path = name.startsWith("file://") ? fileURLToPath(name) : name;
	const place = (s: string) => resolve(cwd, s.replace(/^~(?=\/|$)/, () => homedir()));
	const written = place(path);
	// Only read tried fallback spellings in legacy Pi, including the cwd in the lookup.
	if (tool === "write" || (!literalPaths && tool !== "read")) return written;
	const supplied = literalPaths ? path : written;
	if (!/[^\x00-\x7f]|[ ']/.test(supplied)) return written;
	// Existing files also accept macOS screenshot names. Don't redirect a dangling link.
	for (const form of new Set(literalPaths ? [path, path.replace(spaces, " ")] : [written])) {
		const nfd = form.normalize("NFD");
		for (const variant of new Set([form, form.replace(/ ([ap]m\.)/gi, "\u202f$1"), nfd, form.replaceAll("'", "’"), nfd.replaceAll("'", "’")])) {
			const candidate = place(variant);
			if (literalPaths ? lstatSync(candidate, { throwIfNoEntry: false }) : existsSync(candidate)) return candidate;
		}
	}
	return written;
}
