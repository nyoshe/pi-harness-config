/**
 * Todo Widget - shows the `todo` tool's list persistently above the editor.
 *
 * Stateless mirror of the bundled todo extension: todo state lives in that
 * tool's result details, so this extension only re-renders from the latest
 * tool_result and reconstructs from the session branch on start/tree change
 * (so branching stays correct). Hidden when the list is empty or every todo
 * is done; reappears when a todo is added or un-done.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

interface Todo {
	id: number;
	text: string;
	done: boolean;
}

interface TodoDetails {
	todos?: Todo[];
}

export default function (pi: ExtensionAPI) {
	let todos: Todo[] = [];

	const update = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		// every() on an empty list is true, so this also covers the empty case
		if (todos.every((t) => t.done)) {
			ctx.ui.setWidget("todos", undefined);
			return;
		}
		const list = todos;
		ctx.ui.setWidget("todos", (_tui, theme) => {
			const done = list.filter((t) => t.done).length;
			const header = theme.fg("accent", " Todos ") + theme.fg("muted", `${done}/${list.length}`);
			const items = list.map((t) => {
				const check = t.done ? theme.fg("success", "✓") : theme.fg("dim", "○");
				const id = theme.fg("accent", `#${t.id}`);
				const text = t.done ? theme.fg("dim", t.text) : theme.fg("text", t.text);
				return `${check} ${id} ${text}`;
			});
			return new Text([header, ...items].join("\n"), 0, 0);
		});
	};

	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "todo") return;
		const details = event.details as TodoDetails | undefined;
		if (details?.todos) todos = details.todos;
		update(ctx);
	});

	const reconstruct = (ctx: ExtensionContext) => {
		todos = [];
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			const msg = entry.message;
			if (msg.role !== "toolResult" || msg.toolName !== "todo") continue;
			const details = msg.details as TodoDetails | undefined;
			if (details?.todos) todos = details.todos;
		}
		update(ctx);
	};

	pi.on("session_start", (_event, ctx) => reconstruct(ctx));
	pi.on("session_tree", (_event, ctx) => reconstruct(ctx));
}