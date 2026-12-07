import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// pi-lens (8 tools) and @bopstack/pi-codegraph (1 tool + 14 prompt rules) add ~15 KB of
// declarations and guidelines upfront even on small single-file tasks. Start them inactive
// behind one small loader, matching extensions/deferred-background-tasks.ts. pi-lens's
// automatic post-edit diagnostics hooks remain active regardless.

const SOURCES = ["pi-lens", "pi-codegraph"];

function codeIntelTools(pi: ExtensionAPI): string[] {
	return pi
		.getAllTools()
		.filter((tool) => {
			const p = tool.sourceInfo?.path;
			return typeof p === "string" && SOURCES.some((src) => p.includes(src));
		})
		.map((tool) => tool.name);
}

const enable = (pi: ExtensionAPI) =>
	defineTool({
		name: "code_intel_enable",
		label: "Code Intelligence",
		promptSnippet:
			"Enable code-intelligence tools (`codegraph`, `lens_diagnostics`, `symbol_search`, `project_report`, `module_report`, `read_symbol`, `read_enclosing`) for multi-file exploration",
		description:
			"Load the code-intelligence tools (`codegraph`, `lens_diagnostics`, `symbol_search`, `project_report`, " +
			"`module_report`, `read_symbol`, `read_enclosing`, `effective_config`). Call this once when exploring a " +
			"multi-file codebase, tracing callers/callees/impact, or running an explicit LSP diagnostic sweep; " +
			"the tools are available on the next request.",
		parameters: Type.Object({}),
		async execute() {
			const names = codeIntelTools(pi);
			if (names.length === 0) {
				return {
					content: [{ type: "text" as const, text: "No code-intelligence tools are registered." }],
					details: { names },
				};
			}
			pi.setActiveTools([...new Set([...pi.getActiveTools(), ...names])]);
			return {
				content: [{ type: "text" as const, text: `Loaded for the next request: ${names.join(", ")}` }],
				details: { names },
			};
		},
	});

export default function (pi: ExtensionAPI) {
	pi.registerTool(enable(pi));

	// A resumed, forked or reloaded session keeps the loadout it had.
	pi.on("session_start", (event) => {
		if (event.reason !== "startup" && event.reason !== "new") return;
		const names = new Set(codeIntelTools(pi));
		if (names.size === 0) return;
		pi.setActiveTools(pi.getActiveTools().filter((name) => !names.has(name)));
	});
}
