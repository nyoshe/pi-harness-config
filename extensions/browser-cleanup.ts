import { spawn, spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// agent-browser's shared per-root browser survives pi quitting, so tabs pile up between sessions.

const IDLE_MS = "600000";
process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS ??= IDLE_MS;

const closeAll = ["close", "--all"];

export default function (pi: ExtensionAPI) {
	pi.on("session_shutdown", (event) => {
		// A reload keeps the same conversation, so its browser should keep going.
		if (event.reason === "reload") return;
		spawnSync("agent-browser", closeAll, { stdio: "ignore", timeout: 10_000 });
	});

	// Strict mode drops the browser after every reply, at the cost of multi-turn browser state.
	if (process.env.PI_BROWSER_CLOSE_EACH_RUN === "1") {
		pi.on("agent_end", () => {
			spawn("agent-browser", closeAll, { stdio: "ignore", detached: true }).unref();
		});
	}
}
