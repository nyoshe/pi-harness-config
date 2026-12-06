// Persists the Compact/Full choice under `piBetterHarness.toolStyle` in Pi's global settings.json,
// the same key pi-better-harness uses. Adapted from that package's shared-harness-settings.ts
// (MIT, see LICENSE-pi-better-harness): the cross-process lock is dropped, which is fine for a
// value written only when the user toggles the style.
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

const NAMESPACE = "piBetterHarness";

function settingsPath(): string {
	return join(getAgentDir(), "settings.json");
}

function readSettings(path: string): Record<string, unknown> {
	try {
		const value = JSON.parse(readFileSync(path, "utf8"));
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Settings at ${path} must be a JSON object.`);
		return value as Record<string, unknown>;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

function section(settings: Record<string, unknown>): Record<string, unknown> {
	const value = settings[NAMESPACE];
	if (value === undefined) return {};
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${NAMESPACE} must be a JSON object.`);
	return value as Record<string, unknown>;
}

export function readHarnessSetting<T = unknown>(key: string): T | undefined {
	return section(readSettings(settingsPath()))[key] as T | undefined;
}

export function updateHarnessSetting<T>(key: string, update: (current: unknown) => T): T {
	const path = settingsPath();
	mkdirSync(getAgentDir(), { recursive: true });
	const settings = readSettings(path);
	const values = section(settings);
	const next = update(values[key]);
	values[key] = next;
	settings[NAMESPACE] = values;
	// Keep a managed (symlinked) settings.json intact by writing to its target.
	let destination = path;
	try {
		if (lstatSync(path).isSymbolicLink()) destination = realpathSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const pending = `${destination}.${randomUUID()}.tmp`;
	try {
		writeFileSync(pending, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(pending, destination);
	} finally {
		rmSync(pending, { force: true });
	}
	return next;
}
