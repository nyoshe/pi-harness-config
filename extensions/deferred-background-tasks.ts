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
		promptSnippet:
			"Enable background-task tools (`bg_task_spawn`, `bg_task_spawn_batch`, `bg_task_status`, `bg_task_log`, `wait_for_operations`) before running slow commands (>few seconds) or parallel sweeps",
		description:
			"Load the background-task tools. Call this BEFORE running any command that may take more than a few " +
			"seconds, must outlive this turn, or benefits from overlapping work (builds, test suites, benchmarks, " +
			"tuning/evaluation runs, parallel candidate sweeps, installs, dev servers, watchers): the `bg_*` tools " +
			"spawn single or batched background tasks so you can investigate or prototype alternatives while they " +
			"run, then check status/logs. Call once; the tools are available on the next request.",
		promptGuidelines: [
			"Run commands that take more than a few seconds (builds, test suites, benchmarks, tuning/eval runs, installs, servers, watchers) in the background instead of blocking `bash`: call `background_tasks_enable` once, launch via `bg_task_spawn` or `bg_task_spawn_batch` (great for running parallel experiments or investigating alternative approaches while an eval/tuning run executes), and check results with `bg_task_status` / `bg_task_log`. Use `bash` only for quick commands.",
		],
		parameters: Type.Object({}),
		async execute() {
			const names = backgroundTools(pi);
			if (names.length === 0) {
				return { content: [{ type: "text" as const, text: "No background-task tools are registered." }], details: { names } };
			}
			pi.setActiveTools([...new Set([...pi.getActiveTools(), ...names])]);
			return {
				content: [
					{
						type: "text" as const,
						text:
							`Loaded for the next request: ${names.join(", ")}. ` +
							"Use `bg_task_spawn` (single) or `bg_task_spawn_batch` (parallel sweeps), continue investigating or prototyping alternatives while jobs run, and read results with `bg_task_status` / `bg_task_log` (`wait_for_operations` applies only to supervised `bg_task_spawn` jobs, not batch IDs).",
					},
				],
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
