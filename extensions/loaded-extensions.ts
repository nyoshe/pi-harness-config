/**
 * Loaded Extensions: lists the extensions Pi has loaded, on startup and reload and through
 * /extensions.
 *
 * Pi has no API that lists extensions, so this groups the registered tools and commands by the
 * file they came from. An extension that registers only event hooks (a guard, for example)
 * therefore does not appear.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function shortName(path: string): string {
	if (path.startsWith("builtin:") || path.startsWith("<")) return path;
	const afterModules = path.split("node_modules/").pop() ?? path;
	const base = afterModules.replace(/^.*-pi-harness-config-[^/]*\//, "");
	return base.replace(/\/(index|extension)\.(ts|js)$/, "").replace(/\.(ts|js)$/, "");
}

export default function (pi: ExtensionAPI) {
	function summary(): string {
		const groups = new Map<string, { tools: string[]; commands: string[] }>();
		const group = (path: string) => {
			const key = shortName(path);
			if (!groups.has(key)) groups.set(key, { tools: [], commands: [] });
			return groups.get(key)!;
		};
		for (const t of pi.getAllTools()) group(t.sourceInfo.path).tools.push(t.name);
		for (const c of pi.getCommands()) group(c.sourceInfo.path).commands.push(c.name);

		const lines = [...groups.entries()]
			.filter(([name]) => !name.startsWith("builtin:"))
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, g]) => {
				const parts = [];
				if (g.tools.length) parts.push(`${g.tools.length} tools`);
				if (g.commands.length) parts.push(`${g.commands.length} commands`);
				return `  ${name} (${parts.join(", ")})`;
			});
		return `Loaded extensions (${lines.length}):\n${lines.join("\n")}`;
	}

	pi.on("session_start", async (event, ctx) => {
		if (!ctx.hasUI || (event.reason !== "startup" && event.reason !== "reload")) return;
		ctx.ui.notify(summary(), "info");
	});

	pi.registerCommand("extensions", {
		description: "List the loaded extensions",
		handler: async (_args, ctx) => {
			ctx.ui.notify(summary(), "info");
		},
	});
}
