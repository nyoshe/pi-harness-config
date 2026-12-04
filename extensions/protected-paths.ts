/**
 * Protected Paths: blocks the write and edit tools from touching secrets,
 * VCS internals and generated or machine-specific files. Adapted from Pi's
 * example of the same name.
 *
 * This only guards the write and edit tools. A bash command can still modify
 * these paths.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const protectedPaths = [
		".env",
		".git/",
		"node_modules/",
		".ssh/",
		".gnupg/",
		".pi/agent/auth.json",
		"flake.lock",
		"hardware-configuration.nix",
		"secrets/",
		".age",
		"id_ed25519",
		"id_rsa",
	];

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "write" && event.toolName !== "edit") return undefined;

		// The built-in tools take `path`; pi-better-edit's edit takes `file`, and its text_ref items
		// can name another `file`. Reading only `path` crashed the hook on every pi-better-edit call.
		const input = event.input as {
			path?: unknown;
			file?: unknown;
			file_path?: unknown;
			edits?: Array<{ text_ref?: { file?: unknown } } | null>;
		};
		const candidates = [
			input.path,
			input.file,
			input.file_path,
			...(Array.isArray(input.edits) ? input.edits.map((edit) => edit?.text_ref?.file) : []),
		].filter((value): value is string => typeof value === "string" && value.length > 0);

		const path = candidates.find((candidate) => protectedPaths.some((p) => candidate.includes(p)));
		if (path === undefined) return undefined;

		if (ctx.hasUI) ctx.ui.notify(`Blocked write to protected path: ${path}`, "warning");
		return { block: true, reason: `Path "${path}" is protected; ask the user to change it.` };
	});
}
