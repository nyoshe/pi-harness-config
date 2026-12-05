import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// pi-better-edit's diff rows carry a hash where pi's renderers (and pi-tidy's panes) expect a line
// number, so they draw it unstyled. This rewrites only `details.diff`, which the model never sees;
// the result `content` keeps the anchors it edits with.

type Served = { position: number; hash: string };
type Row =
	| { kind: "skip" }
	| { kind: " " | "+" | "-"; hash: string; text: string; pos: number; folded?: number };

const ROW = /^([ +-])(.{4})│(.*)$/;

export function numberDiff(diff: string, served: Served[]): string | undefined {
	const rows: Row[] = [];
	let headers = 0;
	for (const line of diff.split("\n")) {
		if (/^--- .* ---$/.test(line) && !ROW.test(line)) {
			headers++;
			continue;
		}
		if (line.startsWith(" ...")) {
			rows.push({ kind: "skip" });
			continue;
		}
		const gone = /^ ?- \.\.\. \[(\d+) lines deleted/.exec(line);
		if (gone) {
			rows.push({ kind: "-", hash: "", text: "", pos: 0, folded: Number(gone[1]) });
			continue;
		}
		const m = ROW.exec(line);
		if (!m) return undefined;
		rows.push({ kind: m[1] as " " | "+" | "-", hash: m[2]!.trim(), text: m[3]!, pos: 0 });
	}
	if (headers !== 1 || rows.length === 0) return undefined;

	// Hashes repeat for identical lines, so match in order rather than by lookup.
	const sorted = [...served].sort((a, b) => a.position - b.position);
	let from = 0;
	let removed = 0;
	let maxPos = 0;
	for (const row of rows) {
		if (row.kind === "skip") continue;
		if (row.kind === "-") {
			removed += row.folded ?? 1;
			continue;
		}
		const idx = sorted.findIndex((s, i) => i >= from && s.hash === row.hash);
		if (row.hash === "" || idx < 0) return undefined;
		row.pos = sorted[idx]!.position + 1;
		from = idx + 1;
		maxPos = Math.max(maxPos, row.pos);
	}
	const width = String(maxPos + removed).length;

	const out: string[] = [];
	let delta = 0;
	let prevPos = 0;
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i]!;
		if (row.kind === "skip") {
			out.push(` ${" ".repeat(width)} ...`);
			continue;
		}
		if (row.kind === "-") {
			// The new-file line the run sits in front of fixes where it started in the old file.
			let j = i;
			while (rows[j]?.kind === "-") j++;
			const next = rows[j];
			const anchor = next && next.kind !== "skip" ? next.pos : prevPos + 1;
			let old = anchor - delta;
			for (; i < j; i++) {
				const gone = rows[i] as { text: string; folded?: number };
				if (gone.folded) {
					out.push(` ${" ".repeat(width)} ...`);
					old += gone.folded;
					delta -= gone.folded;
					continue;
				}
				out.push(`-${String(old++).padStart(width)} ${gone.text}`);
				delta--;
			}
			i--;
			continue;
		}
		prevPos = row.pos;
		if (row.kind === "+") {
			out.push(`+${String(row.pos).padStart(width)} ${row.text}`);
			delta++;
		} else {
			out.push(` ${String(row.pos - delta).padStart(width)} ${row.text}`);
		}
	}
	return out.join("\n");
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_result", (event) => {
		if (event.toolName !== "edit" || event.isError) return;
		const details = event.details as { diff?: unknown; servedRows?: unknown } | undefined;
		if (typeof details?.diff !== "string" || !Array.isArray(details.servedRows)) return;
		const diff = numberDiff(details.diff, details.servedRows as Served[]);
		if (diff === undefined) return;
		return { details: { ...details, diff } };
	});
}
