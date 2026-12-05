import { defineTool, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// pi-better-background-tasks registers ~15 direct tools (about 12k tokens of declarations). tool_search
// only loads codemode/deferred tools, so this starts them inactive and keeps one small loader active.

const SOURCE = "pi-better-background-tasks";

function backgroundTools(pi: ExtensionAPI): string[] {
	return pi
		.getAllTools()
		.filter((tool) => tool.sourceInfo?.path?.includes(SOURCE))
		.map((tool) => tool.name);
}

const enable = (pi: ExtensionAPI) =>
	defineTool({
		name: "background_tasks_enable",
		label: "Background Tasks",
		description:
			"Load the background-task tools. Call this BEFORE running any shell command that may take more than a few " +
			"seconds or must outlive this turn (builds, test suites, installs, downloads, dev servers, watchers, " +
			"log tailing): the `bg_*` tools spawn it as a durable background task, list tasks, read logs, check " +
			"status, wait for or watch them, and stop them. Call once; the tools are available on the next request.",
		promptGuidelines: [
			"Run anything that may take more than a few seconds (builds, test suites, installs, downloads, servers, watchers) as a background task, not with `bash`: call `background_tasks_enable` first if the `bg_*` tools are not loaded, then spawn it and wait on or read its log. Use `bash` only for quick commands.",
		],
		parameters: Type.Object({}),
		async execute() {
			const names = backgroundTools(pi);
			if (names.length === 0) {
				return { content: [{ type: "text" as const, text: "No background-task tools are registered." }], details: { names } };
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

	// A resumed, forked or reloaded session keeps the loadout it had: a task started earlier may
	// still be running, and the model may already have loaded the tools.
	pi.on("session_start", (event) => {
		if (event.reason !== "startup" && event.reason !== "new") return;
		const names = new Set(backgroundTools(pi));
		pi.setActiveTools(pi.getActiveTools().filter((name) => !names.has(name)));
	});
}
