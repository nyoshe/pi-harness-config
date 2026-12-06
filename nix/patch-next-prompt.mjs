#!/usr/bin/env node
// pi-next-prompt asks the session's own model for a suggestion after every reply, on the same
// session. On a local llama.cpp server behind llama-swap that is one slot holding the whole
// conversation: the suggestion request extends the slot past the reply with its own prompt and
// answer, so the next real turn diverges from the slot's tokens. A hybrid or recurrent model cannot
// truncate that state, so llama.cpp reprocesses the prompt: hundreds of thousands of tokens.
//
// This patch sends the suggestion to Claude Haiku through claude-bridge instead, so it never touches
// the session model's server. claude-bridge's direct-call path accepts only one plain-text user
// message, so the recent conversation is flattened into that message (user and assistant text only,
// the last ~16k characters). Override the model with PI_NEXT_PROMPT_MODEL="provider/model-id".
//
// Usage: node nix/patch-next-prompt.mjs [path/to/node_modules]
// Idempotent. Re-run after the package is reinstalled or bumped. It also removes the earlier
// "skip local servers" version of this patch.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const modules = process.argv[2] ?? join(import.meta.dirname, "..", "node_modules");
const file = join(modules, "pi-next-prompt/extensions/next-prompt.ts");
const MARK = "/* pi-harness-config: suggest with haiku */";
const OLD_MARK = "/* pi-harness-config: skip local servers */";

if (!existsSync(file)) {
	console.error(`patch-next-prompt: ${file} not found`);
	process.exit(1);
}
let src = readFileSync(file, "utf8");
if (src.includes(MARK)) {
	console.log("patch-next-prompt: already patched");
	process.exit(0);
}

// Drop the earlier patch: the marker comment line and the guard line under it.
src = src.replace(new RegExp(`\\n[ \\t]*${OLD_MARK.replace(/[*/]/g, "\\$&")}\\n[^\\n]*PI_NEXT_PROMPT_LOCAL[^\\n]*`), "");

const HELPER = `${MARK}
const SUGGEST_MODEL = (process.env.PI_NEXT_PROMPT_MODEL ?? "claude-bridge/claude-haiku-5-5").split(/\\/(.*)/s);
const MAX_TRANSCRIPT = 16000;

// claude-bridge's direct-call path takes one plain-text user message, so the conversation is flattened into it.
function transcriptOf(messages: ReturnType<typeof convertToLlm>): string {
	const lines: string[] = [];
	for (const message of messages) {
		if (message.role !== "user" && message.role !== "assistant") continue;
		const parts =
			typeof message.content === "string"
				? [message.content]
				: message.content.map((part) => (part.type === "text" ? part.text : part.type === "toolCall" ? \`[tool: \${part.name}]\` : ""));
		const text = parts.filter(Boolean).join(" ").trim();
		if (text) lines.push(\`\${message.role === "user" ? "User" : "Assistant"}: \${text.slice(-2000)}\`);
	}
	return \`Conversation so far, most recent last:\\n\\n\${lines.join("\\n\\n").slice(-MAX_TRANSCRIPT)}\`;
}

export default function (pi: ExtensionAPI) {`;

const edits = [
	[`export default function (pi: ExtensionAPI) {`, HELPER],
	[
		`const controller = new AbortController();`,
		`const model = ctx.modelRegistry.find(SUGGEST_MODEL[0], SUGGEST_MODEL[1] ?? "");
		if (!model) return;
		const controller = new AbortController();`,
	],
	[
		`convertToLlm([...lastRequest, reply, ask])`,
		`convertToLlm([{ ...ask, content: [{ type: "text", text: \`\${transcriptOf(convertToLlm([...lastRequest, reply]))}\\n\\n\${PROMPT}\` }] }])`,
	],
	[`reasoning: model.reasoning && level !== "off" ? level : undefined,`, `reasoning: undefined,`],
	[`const level = pi.getThinkingLevel();\n\t\tconst model = ctx.model;\n\t\t`, ``],
	[`// The same thinking level as the session, because changing it would miss the prompt cache`, `// Haiku answers without thinking: this is a one-line guess`],
];

for (const [from, to] of edits) {
	const count = src.split(from).length - 1;
	if (count !== 1) {
		console.error(`patch-next-prompt: expected one match, found ${count} for:\n${from}`);
		process.exit(1);
	}
	src = src.replace(from, () => to);
}
writeFileSync(file, src);
console.log(`patch-next-prompt: patched ${file}`);
