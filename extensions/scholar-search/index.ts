/**
 * Scholar Search: a read-only literature search tool over Semantic Scholar and OpenAlex.
 * Adapted from Feynman's science database tool (MIT, see LICENSE-feynman), keeping only these
 * two sources. Each falls back to the other for topic searches when it is rate-limited.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { searchOpenAlex } from "./science-database-openalex.js";

type Params = { limit?: number; query: string; sort?: "pub_date" | "relevance"; source: "openalex" | "semanticscholar" };

const SEMANTIC_SCHOLAR_BASE = "https://api.semanticscholar.org/graph/v1";
const SEMANTIC_SCHOLAR_FIELDS = "title,year,authors,venue,citationCount,externalIds,openAccessPdf,abstract";
const SEMANTIC_SCHOLAR_KEY_URL = "https://www.semanticscholar.org/product/api#api-key-form";
const ABSTRACT_CHARS = 600;
const DEFAULT_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;
const MAX_ATTEMPTS = 6;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const REQUEST_TIMEOUT_MS = 25_000;

class RequestError extends Error {
	constructor(message: string, readonly status: number, readonly retryAfterMs?: number) {
		super(message);
	}
}

const recordValue = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const arrayValue = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const stringValue = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value.trim() : undefined;

function numberValue(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
	return undefined;
}

function safeLimit(value: number | undefined): number {
	if (!Number.isFinite(value) || value === undefined) return DEFAULT_LIMIT;
	return Math.max(1, Math.min(Math.floor(value), MAX_LIMIT));
}

function truncateText(value: string | undefined, maxChars: number): string | undefined {
	if (!value || value.length <= maxChars) return value;
	return `${value.slice(0, maxChars).trimEnd()}…`;
}

async function fetchJson(url: URL, headers: Record<string, string>): Promise<unknown> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(url, { headers: { accept: "application/json", ...headers }, signal: controller.signal });
		if (!response.ok) {
			const seconds = numberValue(response.headers.get("retry-after") ?? undefined);
			throw new RequestError(
				`${url.hostname} request failed: ${response.status} ${response.statusText}`,
				response.status,
				seconds === undefined || seconds < 0 ? undefined : seconds * 1000,
			);
		}
		return response.json();
	} finally {
		clearTimeout(timeout);
	}
}

async function fetchSemanticScholar(url: URL): Promise<unknown> {
	const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();
	const headers: Record<string, string> = apiKey ? { "x-api-key": apiKey } : {};
	// The anonymous pool is shared and heavily throttled, so fail fast and let the caller switch
	// to OpenAlex or set a key instead of waiting through the full backoff.
	const maxAttempts = apiKey ? MAX_ATTEMPTS : 2;
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await fetchJson(url, headers);
		} catch (error) {
			if (apiKey && error instanceof RequestError && error.status === 403) {
				throw new RequestError("Semantic Scholar rejected SEMANTIC_SCHOLAR_API_KEY (HTTP 403). Check the key, or unset it to use the shared pool; search with source openalex meanwhile.", 403);
			}
			if (!(error instanceof RequestError) || error.status !== 429) throw error;
			if (attempt >= maxAttempts) {
				throw new RequestError(
					apiKey
						? `Semantic Scholar rate-limited this API key (HTTP 429) after ${maxAttempts} attempts. Wait and retry, or search with source openalex.`
						: `Semantic Scholar's shared anonymous pool is rate-limited (HTTP 429) after one retry. Set SEMANTIC_SCHOLAR_API_KEY (free key: ${SEMANTIC_SCHOLAR_KEY_URL}) or search with source openalex.`,
					429,
				);
			}
			const backoffMs = DEFAULT_RETRY_MS * 2 ** (attempt - 1);
			await new Promise((resolve) => setTimeout(resolve, Math.min(error.retryAfterMs ?? backoffMs, MAX_RETRY_MS)));
		}
	}
}

// Models reuse the OpenAlex syntax this tool documents (a `semantic:` prefix, year_from=/year_to=
// flags); sent as text to Semantic Scholar it returns junk, so map it to its own year filter.
function parseSemanticScholarQuery(raw: string): { query: string; year?: string } {
	let from = "";
	let to = "";
	const query = raw
		.replace(/^\s*semantic:\s*/i, "")
		.replace(/\byear_(from|to)=(\d{4})\b/gi, (_match, kind: string, year: string) => {
			if (kind.toLowerCase() === "from") from = year;
			else to = year;
			return " ";
		})
		.replace(/\s+/g, " ")
		.trim();
	return from || to ? { query, year: `${from}-${to}` } : { query };
}

function searchUrl(query: string, limit: number, sort: string, year?: string): URL {
	const relevance = sort === "relevance";
	const url = new URL(`${SEMANTIC_SCHOLAR_BASE}/paper/search${relevance ? "" : "/bulk"}`);
	url.search = new URLSearchParams({
		query,
		fields: SEMANTIC_SCHOLAR_FIELDS,
		...(year ? { year } : {}),
		...(relevance ? { limit: String(limit) } : { sort }),
	}).toString();
	return url;
}

function paperRecord(item: unknown): Record<string, unknown>[] {
	const record = recordValue(item);
	const paperId = stringValue(record.paperId);
	if (!paperId) return [];
	const externalIds = recordValue(record.externalIds);
	const doi = stringValue(externalIds.DOI);
	return [{
		paperId,
		title: stringValue(record.title),
		year: numberValue(record.year),
		authors: arrayValue(record.authors).map((author) => stringValue(recordValue(author).name)).filter(Boolean).slice(0, 8),
		venue: stringValue(record.venue),
		citationCount: numberValue(record.citationCount),
		doi,
		arxivId: stringValue(externalIds.ArXiv),
		pmid: stringValue(externalIds.PubMed),
		openAccessPdf: stringValue(recordValue(record.openAccessPdf).url),
		abstract: truncateText(stringValue(record.abstract), ABSTRACT_CHARS),
		url: `https://www.semanticscholar.org/paper/${paperId}`,
		...(doi ? { doiUrl: `https://doi.org/${doi}` } : {}),
	}];
}

async function searchSemanticScholar(params: Params): Promise<Record<string, unknown>> {
	const clean = params.query.trim();
	if (!clean) throw new Error("Scholar search requires a non-empty query.");
	const { query, year } = parseSemanticScholarQuery(clean);
	const limit = safeLimit(params.limit);
	// Bulk search sorted by citation count surfaces seminal papers that relevance ranking misses; it
	// returns up to 1,000 rows, so only the top `limit` are kept.
	let sort = params.sort === "relevance" ? "relevance" : params.sort === "pub_date" ? "publicationDate:desc" : "citationCount:desc";
	const endpoints = [searchUrl(query, limit, sort, year)];
	let note: string | undefined;
	let payload: Record<string, unknown>;
	try {
		payload = recordValue(await fetchSemanticScholar(endpoints[0]!));
	} catch (error) {
		// The anonymous pool rate-limits relevance search far more often than bulk search.
		const anonymous = !process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();
		if (sort !== "relevance" || !anonymous || !(error instanceof RequestError) || error.status !== 429) throw error;
		sort = "citationCount:desc";
		endpoints.push(searchUrl(query, limit, sort, year));
		note = `Relevance search was rate-limited (HTTP 429) on Semantic Scholar's shared anonymous pool, so these are citation-sorted bulk results. A free SEMANTIC_SCHOLAR_API_KEY avoids this: ${SEMANTIC_SCHOLAR_KEY_URL}`;
		payload = recordValue(await fetchSemanticScholar(endpoints[1]!));
	}
	const results = arrayValue(payload.data).slice(0, limit).flatMap(paperRecord);
	return {
		schema: "scholarSearch.v1",
		source: "semanticscholar",
		query,
		...(year ? { year } : {}),
		sort,
		...(note ? { note } : {}),
		totalCount: numberValue(payload.total) ?? results.length,
		returned: results.length,
		results,
		provenance: {
			docs: "https://api.semanticscholar.org/api-docs/graph",
			license: "https://www.semanticscholar.org/product/api/license",
			endpoints: endpoints.map((endpoint) => endpoint.toString()),
		},
	};
}

// OpenAlex lookups by ID, DOI, author, venue, or citation have no Semantic Scholar equivalent;
// only plain topic searches fall back.
const OPENALEX_LOOKUP_QUERY =
	/^(?:openalex_\w+|rate-limit|authors?|author-search|sources?|venues?|citations?|references?|work|detail)(?::|\s|$)|^(?:W\d+|doi:\s*10\.|10\.\S+\/)/i;

// Each request aborts after REQUEST_TIMEOUT_MS, which fetch reports as a bare "This operation was aborted".
const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

function isIndexUnavailable(error: unknown): boolean {
	if (isTimeout(error)) return true;
	if (error instanceof RequestError) return error.status === 429 || error.status >= 500;
	return error instanceof Error && /^OpenAlex request failed: (?:429|5\d\d)\b/.test(error.message);
}

// A rate-limited or overloaded index should not end a research step: answer a topic search from
// the other index, and say so first in the result.
async function withIndexFallback(
	run: () => Promise<Record<string, unknown>>,
	fallback: (() => Promise<Record<string, unknown>>) | undefined,
	describe: (reason: string) => string,
): Promise<Record<string, unknown>> {
	try {
		return await run();
	} catch (error) {
		if (!fallback || !isIndexUnavailable(error)) throw error;
		let result: Record<string, unknown>;
		try {
			result = await fallback();
		} catch {
			throw error;
		}
		return { fallbackNote: describe(error instanceof Error ? error.message : String(error)), ...result };
	}
}

function scholarSearch(params: Params): Promise<Record<string, unknown>> {
	const openAlex = () => searchOpenAlex({ limit: params.limit, query: params.query, source: "openalex" });
	const semanticScholar = () => searchSemanticScholar({ ...params, source: "semanticscholar" });
	if (params.source === "semanticscholar") {
		return withIndexFallback(semanticScholar, openAlex, (reason) => `Semantic Scholar was unavailable (${reason}); these results are from OpenAlex.`);
	}
	return withIndexFallback(
		openAlex,
		OPENALEX_LOOKUP_QUERY.test(params.query.trim()) ? undefined : semanticScholar,
		(reason) => `OpenAlex was unavailable (${reason}); these results are from Semantic Scholar.`,
	);
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "scholar_search",
		label: "Scholar Search",
		description:
			"Search read-only scholarly literature: Semantic Scholar (citation-sorted by default) and OpenAlex (works, citations, references, authors, venues, open-access status). Returns stable identifiers, source URLs, and endpoint provenance.",
		promptSnippet: "Search Semantic Scholar or OpenAlex for source-backed literature evidence.",
		promptGuidelines: [
			"Use scholar_search to find and pin down papers before making source-backed claims: Semantic Scholar for general discovery (prefer the default citation-count sort, which surfaces seminal work and is the least rate-limited; use sort=pub_date only when recency matters); OpenAlex for cross-discipline works (prefix the query with `semantic:` for embedding search that finds conceptual and recent matches keyword search misses), citation graphs, authors, venues, and OA status.",
			"Exact OpenAlex modes: `openalex_search_works`, `openalex_get_work`, `openalex_citations`, `openalex_references`, `openalex_search_authors`, `openalex_get_author`, and `openalex_venue_info`.",
			"Preserve returned DOIs, arXiv IDs, Semantic Scholar paper IDs, OpenAlex W/A/S IDs, author ORCIDs, citation counts, OA status, source URLs, and endpoint provenance in answers. Treat summaries as retrieval evidence, then verify decisive claims against the full paper.",
		],
		// Some models fill omitted optional fields with "null", which fails validation.
		prepareArguments: (args) => {
			if (!args || typeof args !== "object" || Array.isArray(args)) return args as never;
			const input = { ...(args as Record<string, unknown>) };
			for (const key of ["sort", "limit"]) {
				if (input[key] === null || input[key] === "" || input[key] === "null") delete input[key];
			}
			if (typeof input.sort === "string") input.sort = input.sort.trim().toLowerCase();
			// Citation count is the default sort, which models name explicitly after reading the description.
			if (typeof input.sort === "string" && /^citations?(_?count)?$/.test(input.sort)) delete input.sort;
			if (typeof input.limit === "string" && /^\d+$/.test(input.limit.trim())) input.limit = Number(input.limit);
			return input as never;
		},
		parameters: Type.Object({
			source: Type.Unsafe({ description: "Database to search.", enum: ["semanticscholar", "openalex"], type: "string" }),
			query: Type.String({
				description:
					"Search query, exact OpenAlex command, identifier, paper title, or DOI. Examples: semantic: spending more inference compute instead of a bigger model year_from=2024, openalex_search_works:CRISPR year_from=2024 open_access_only=true, openalex_get_work:W2741809807, openalex_citations:W2741809807, openalex_search_authors:Jennifer Doudna.",
			}),
			limit: Type.Optional(Type.Number({ description: `Maximum records to return. Defaults to ${DEFAULT_LIMIT}, max ${MAX_LIMIT}.` })),
			sort: Type.Optional(Type.Union([Type.Literal("relevance"), Type.Literal("pub_date")], {
				description: "For semanticscholar, prefer the default citation-count sort; use pub_date (newest first) only when recency matters. relevance falls back to the default when the anonymous pool is rate-limited. Ignored for openalex.",
			})),
		}),
		async execute(_toolCallId, params) {
			let result: Record<string, unknown>;
			try {
				result = await scholarSearch(params as Params);
			} catch (error) {
				if (!isTimeout(error)) throw error;
				throw new Error(`${params.source} did not respond within ${REQUEST_TIMEOUT_MS / 1000} s. Retry, or search the other source.`);
			}
			return {
				content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				details: result,
			};
		},
	});
}
