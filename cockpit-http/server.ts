// The cockpit's local HTTP transport: a read-only window onto the observation bridge (cockpit/index.ts), nothing more. It
// reconstructs no evidence, infers no fact, manages no harness and writes nothing: every API response body is a contract the
// bridge returned, serialized in canonical JSON after it was read under the version it declares. A host may also pass the files of a
// browser page, which the server holds in memory and serves at `/<capability>/` and `/<capability>/assets/<name>` through the same
// guards, under a page policy of its own; it reads no file to do so.
//
// Threat model. The operator's browser may visit a hostile page while this server runs, so loopback binding is not treated as
// authentication. A request is answered only if, in this order: its Host is exactly this server's loopback host and port (DNS
// rebinding), its Origin and Sec-Fetch-Site are not foreign (cross-site requests), its method is GET, it has no body, its path is
// `/<per-launch capability>/api/v0/...` (or the page's `/` and `/assets/<name>`) made only of the characters a route can contain
// (no `%`, so no encoded traversal), and its query holds only the bounded integers or candidate-cursor grammar a route accepts (none for the page). Every refusal is a fixed, bounded JSON code that names no path,
// source content, key or capability. No CORS header is ever sent. The capability is a random 256-bit value generated per
// server instance, unrelated to the digest key, compared in constant time and never written into a response or a source record.
//
// Cost. A bridge read reopens and validates the whole store whatever the page size (cockpit/reader.ts), and it is synchronous:
// while one runs, this process serves nothing else (documented in docs/cockpit.md, measured by scripts/bench-cockpit-http.ts).
// So the server serves one read at a time by construction, and bounds how much of its wall time authenticated reads may use: a
// budget of read milliseconds that accrues at a duty cycle from the monotonic clock on demand and is charged what each read
// actually took (a request count would not bound a read that outlasts the refill). It also bounds connections, headers and time,
// never polls, never caches, runs no timer and holds nothing between requests. Unauthenticated and malformed traffic costs no read
// and no budget.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { GitRevisionObserverV0 } from "../adapters/git/revision-observer.ts";
import {
	canonicalEndoJsonV0,
	cockpitStreamMode,
	cockpitStreamsInventory,
	ENDO_COCKPIT_PAGE_MAX_LIMIT_V0,
	type EndoDigestKeyV0,
	endoCockpitDigestKeyAdmittedV0,
	isCockpitStreamKey,
	isEndoCockpitCandidateSelectorV0,
	isEndoCockpitDevelopSelectorV0,
	isEndoCockpitPublicIdV0,
	isEndoCockpitSourceKindAdmittedV0,
	isWellFormedKindV0,
	parseEndoCockpitCandidateCursorV0,
	parseEndoCockpitDevelopActivityCursorV0,
	parseEndoCockpitDevelopSessionsCursorV0,
	readCockpitStreams,
	readCockpitStreamWindow,
	readEndoCockpitRecordV0,
	readEndoCockpitRuntimeV0,
	readEndoCockpitSnapshotV0,
	readEndoCockpitTimelineV0,
} from "../cockpit/index.ts";
import {
	ENDO_LIVE_ATTACHMENT_COOKIE_V0,
	ENDO_LIVE_ATTACHMENT_REFUSALS_V0,
	ENDO_LIVE_ATTACHMENT_SELECTOR_V0,
} from "../protocol/live-attachments.ts";
import {
	ENDO_OBSERVE_REPRESENTATION_SELECTOR_PATTERN_V0,
	ENDO_OBSERVE_REPRESENTATIONS_ABSENT_V0,
	type EndoObserveRepresentationObserverV0,
} from "../protocol/observe-representation.ts";
import {
	ENDO_OMP_ABSENT_V0,
	ENDO_OMP_SELECTOR_PATTERN_V0,
	type EndoOmpObserverV0,
} from "../protocol/omp-observation.ts";
import {
	ENDO_EVOLVE_EXPERIMENT_SELECTOR_PATTERN_V0,
	ENDO_EVOLVE_PROTECTED_EXPERIMENTS_ABSENT_V0,
	type EndoEvolveProtectedExperimentsObserverV0,
} from "../protocol/protected-experiment-observation.ts";
import {
	ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0,
	ENDO_WORKBENCH_RUN_TARGET_HEADER_V0,
	ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0,
	type EndoCockpitWorkbenchReplyV0,
	type EndoCockpitWorkbenchV0,
} from "../protocol/workbench-http.ts";
import { readEndoCockpitCompareCandidatesV0, readEndoCockpitSelectedComparisonV0 } from "./candidates.ts";
import {
	EndoCockpitComparisonRefusalV0,
	endoCockpitComparisonSelectionV0,
	readEndoCockpitComparisonV0,
} from "./comparison.ts";
import { readEndoCockpitDevelopSessionsV0, readEndoCockpitDevelopSessionV0 } from "./develop.ts";
import { ENDO_LIVE_ATTACHMENT_MAX_REPLY_BYTES_V0, type EndoLiveAttachmentRegistryV0 } from "./live-attachments.ts";
import { EndoWorkspaceHostV0 } from "./workspace-host.ts";

const LOOPBACK = "127.0.0.1";
/** The only API version. An unknown version is a 404, never a downgrade to this one. */
const API = "api/v0";
const MAX_PATH_CHARS = 512;
const MAX_QUERY_CHARS = 96;
const MAX_STREAM_QUERY_CHARS = 384;
const MAX_CONNECTIONS = 32;
/**
 * The longest `Retry-After` the server sends. A read budget with a very small duty could owe far more; the answer is then "an hour
 * from now, ask again", and a client that asks then gets the remainder. It keeps the figure short enough for any client to hold in
 * a timer (a browser timer holds about 24 days) and to read as a plain number.
 */
const MAX_RETRY_AFTER_SECONDS = 3600;
const MAX_HEADER_BYTES = 8 * 1024;
/** How long a refused connection may linger for its peer to read the refusal and close. */
const REFUSAL_LINGER_MS = 2000;

/** The closed set of refusals: a status, and the code that is the whole body. */
const REFUSALS = {
	"bad-request": 400,
	forbidden: 403,
	"not-found": 404,
	"method-not-allowed": 405,
	"misdirected-request": 421,
	"too-many-requests": 429,
	"internal-error": 500,
	"ambiguous-selection": 409,
	"source-absent": 503,
	"source-degraded": 503,
	"source-unopenable": 503,
	"continuation-invalid": 409,
	"too-many-candidates": 503,
} as const;
type Refusal = keyof typeof REFUSALS;
const REASONS: Record<Refusal, string> = {
	"bad-request": "Bad Request",
	forbidden: "Forbidden",
	"not-found": "Not Found",
	"method-not-allowed": "Method Not Allowed",
	"misdirected-request": "Misdirected Request",
	"too-many-requests": "Too Many Requests",
	"internal-error": "Internal Server Error",
	"ambiguous-selection": "Conflict",
	"source-absent": "Service Unavailable",
	"source-degraded": "Service Unavailable",
	"source-unopenable": "Service Unavailable",
	"continuation-invalid": "Conflict",
	"too-many-candidates": "Service Unavailable",
};

/**
 * The policy of the page and its assets, narrower than the API's: the page's own scripts, styles, images and requests, nothing
 * remote, no inline script or style, no plugin, no form, no frame. Trusted Types are required and none is allowed, so a script
 * that reaches an HTML sink throws instead of parsing markup. Fonts are the page's own (`font-src 'self'`): no `data:` font, no
 * remote one, and only `.woff2` is a servable font type below.
 */
const PAGE_CSP =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
const UI_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const UI_TYPES: Readonly<Record<string, string>> = {
	html: "text/html; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	svg: "image/svg+xml",
	woff2: "font/woff2",
};
const MAX_UI_BYTES = 4 * 1024 * 1024;
interface UiFile {
	type: string;
	bytes: Buffer;
}

const SECURITY_HEADERS = {
	"Cache-Control": "no-store",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
	"Content-Type": "application/json; charset=utf-8",
} as const;

/**
 * The browser page a host serves with the API: file name to content, held in memory (the server reads no file). `index.html` is
 * the page, served at `/<capability>/`; every other entry is served at `/<capability>/assets/<name>`. Names are
 * `[A-Za-z0-9][A-Za-z0-9._-]*` ending `.html`, `.js`, `.css`, `.svg` or `.woff2`, and the server picks each content type from the name.
 */
export type EndoCockpitUiFilesV0 = Readonly<Record<string, string | Uint8Array>>;

export interface EndoCockpitServerOptionsV0 {
	/** The store root the bridge reads. Read-only: the server never writes under it. */
	root: string;
	/**
	 * The digest key every read is made under, supplied by the host boundary: the server loads, creates and defaults nothing and
	 * reads no environment. It must be one a cockpit read admits (checked here, so a bad key fails at startup, not per request).
	 * Use a private key for real data; a public fixture key is for synthetic data only.
	 */
	digestKey: EndoDigestKeyV0;
	/** The browser page and its assets (see `EndoCockpitUiFilesV0`). Without it the server is API-only. */
	ui?: EndoCockpitUiFilesV0;
	/** The loopback port. Default 0: the operating system picks a free one. */
	port?: number;
	/**
	 * How much of its wall time the server may spend reading, as a duty cycle: `duty` milliseconds of read time accrue per
	 * millisecond of wall time, up to `burstMs`, and each authenticated read is charged the time it actually took (so the balance
	 * can go negative, and the next read waits until it is positive again: a 429 with Retry-After, which is at most an hour). Default `{ duty: 0.25,
	 * burstMs: 1000 }`: about sixteen prompt refreshes of a small store, or one of a very long one, then at most a quarter of
	 * a core on average.
	 */
	readBudget?: { duty: number; burstMs: number };
	/** Called with an internal failure's error, for the host's own diagnostics. It is never sent to a client. */
	onError?: (error: unknown) => void;
	/** The host's command surface (see `EndoCockpitWorkbenchV0`). Absent for a read-only server. */
	workbench?: EndoCockpitWorkbenchV0;
	liveAttachments?: EndoLiveAttachmentRegistryV0;
	/**
	 * An observer of Oh My Pi's saved sessions in a directory the OPERATOR named (`endo studio --omp-sessions`). Read-only, metadata only
	 * (protocol/omp-observation.ts); the server reaches no file itself. Absent: the OMP routes answer one constant.
	 */
	omp?: EndoOmpObserverV0;
	/**
	 * A read-only observer of recorded representation captures (`endo studio --representations` or `<store>/representations`).
	 * The server reaches no file itself. Absent: `/api/v0/observe/representations` answers one constant (`available: false`).
	 */
	representations?: EndoObserveRepresentationObserverV0;
	/**
	 * A read-only observer of completed protected experiments (`endo studio --protected-runs <dir>`).
	 * Strictly opt-in; the server reaches no file itself. Absent: `/api/v0/evolve/experiments` answers one constant (`available: false`).
	 */
	protectedRuns?: EndoEvolveProtectedExperimentsObserverV0;
}

export interface EndoCockpitServerV0 {
	/** `http://127.0.0.1:<port>`: the origin the server answers for. Not secret. */
	origin: string;
	port: number;
	/**
	 * `<origin>/<capability>`: append `/api/v0/snapshot` and the other routes. This URL IS the access capability: show it to the
	 * operator, never log it, and never store it.
	 */
	baseUrl: string;
	/** Stop listening, close every connection and resolve once the port is released. Idempotent. */
	close(): Promise<void>;
}

/** The largest prompt (16 KiB) with every byte escaped (a quote, a backslash or a newline is two bytes in JSON), plus the envelope. */
const MAX_WORKBENCH_BODY = 40 * 1024;
/** The only statuses a workbench handler may answer with. */
const WORKBENCH_STATUSES: readonly number[] = [200, 202, 204, 400, 401, 403, 404, 409, 429, 503];

type Query = { afterSequence?: number; firstStorageSequence?: number; limit?: number };

class Refused extends Error {
	readonly refusal: Refusal;
	constructor(refusal: Refusal) {
		super(refusal);
		this.refusal = refusal;
	}
}

const refuse = (refusal: Refusal): never => {
	throw new Refused(refusal);
};

/** Header values with the given name, counted from the raw header list (the parsed map folds duplicates). */
/**
 * The session-retention cookie's name (docs/designs/develop-everyday-first-001.md §4.3). Its value names one browser's hold on one
 * session authority; it is HttpOnly, SameSite=Strict, scoped to this launch's capability path, and dies with the browser session.
 */
export const RETENTION_COOKIE = "endo_wa";
const RETENTION_VALUE = /^[A-Za-z0-9_-]{43}$/;

/** The single valid retention value the request carried, or null. Malformed, oversized or duplicated: null, never a guess. */
function retentionOf(request: IncomingMessage, name: string): string | null | undefined {
	const raw = request.headers.cookie;
	if (raw === undefined) return null;
	if (typeof raw !== "string" || raw.length > 4096) return undefined;
	let retained: string | null = null;
	for (const part of raw.split(";")) {
		const at = part.indexOf("=");
		if (at === -1) continue;
		if (part.slice(0, at).trim() !== name) continue;
		const value = part.slice(at + 1).trim();
		if (retained !== null || !RETENTION_VALUE.test(value)) return undefined;
		retained = value;
	}
	return retained;
}

function rawHeaderCount(request: IncomingMessage, name: string): number {
	let count = 0;
	for (let index = 0; index < request.rawHeaders.length; index += 2)
		if (request.rawHeaders[index]!.toLowerCase() === name) count += 1;
	return count;
}

/** The query `afterSequence=<n>&limit=<n>` in either order, each at most once, each a canonical non-negative integer. */
function parseQuery(raw: string, accepted: readonly (keyof Query)[]): Query {
	if (raw.length > MAX_QUERY_CHARS) return refuse("bad-request");
	const query: Query = {};
	if (raw === "") return query;
	for (const pair of raw.split("&")) {
		const [name, value, ...rest] = pair.split("=");
		if (rest.length > 0 || value === undefined || !(accepted as readonly (string | undefined)[]).includes(name))
			return refuse("bad-request");
		const key = name as keyof Query;
		if (query[key] !== undefined || !/^(0|[1-9][0-9]{0,15})$/.test(value)) return refuse("bad-request");
		const number = Number(value);
		if (!Number.isSafeInteger(number)) return refuse("bad-request");
		if (key === "limit" && (number < 1 || number > ENDO_COCKPIT_PAGE_MAX_LIMIT_V0)) return refuse("bad-request");
		query[key] = number;
	}
	return query;
}

/**
 * The Host values (and, behind `http://`, Origin values) a server bound to `port` answers: the loopback names with the port. A
 * client omits the port of the scheme's default (80), so on port 80 the bare names are the same authority.
 */
export function endoCockpitAllowedAuthoritiesV0(port: number): string[] {
	const names = ["127.0.0.1", "localhost"];
	return names.flatMap((name) => (port === 80 ? [`${name}:80`, name] : [`${name}:${port}`]));
}

/** The part of a socket the parser-refusal answer uses (a `net.Socket` has it). */
export interface EndoCockpitClientSocketV0 {
	writable: boolean;
	writableLength: number;
	end(data: string): unknown;
	destroy(): unknown;
	setTimeout(milliseconds: number, onTimeout: () => void): unknown;
}

/**
 * Answer a request that never reaches `handle` (the parser refused it: malformed, oversized, timed out; or Node routes it to a
 * special event: CONNECT, an upgrade): the same fixed body and
 * headers as every other refusal, then close. The write is best effort and never waits on the peer: a client that does not read
 * cannot hold a connection (and so the connection limit) open, because anything still queued after the write is dropped.
 */
export function answerEndoCockpitClientErrorV0(
	socket: EndoCockpitClientSocketV0,
	refusal: Refusal = "bad-request",
): void {
	if (!socket.writable) return void socket.destroy();
	const body = `{"error":"${refusal}"}\n`;
	const headers = Object.entries(SECURITY_HEADERS).map(([name, value]) => `${name}: ${value}\r\n`);
	const allow = refusal === "method-not-allowed" ? "Allow: GET\r\n" : "";
	socket.end(
		`HTTP/1.1 ${REFUSALS[refusal]} ${REASONS[refusal]}\r\n${headers.join("")}${allow}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
	);
	// A peer that does not read (so never sees the close) gets a short deadline and then the socket is destroyed: it cannot hold
	// one of the connection slots, and no timer exists unless a refusal was just written to that socket.
	if (socket.writableLength > 0) socket.destroy();
	else socket.setTimeout(REFUSAL_LINGER_MS, () => socket.destroy());
}

/** Start the server. Rejects (leaving nothing listening) if the key is not admitted or the port cannot be bound. */
export async function startEndoCockpitServerV0(options: EndoCockpitServerOptionsV0): Promise<EndoCockpitServerV0> {
	if (!endoCockpitDigestKeyAdmittedV0(options.digestKey))
		throw new TypeError(
			"the digest key is not one a cockpit read admits: use a private key or a committed public fixture key",
		);
	const { root, digestKey } = options;
	const port = options.port ?? 0;
	if (!Number.isInteger(port) || port < 0 || port > 65535)
		throw new TypeError("port must be an integer from 0 to 65535");
	const { duty, burstMs } = options.readBudget ?? { duty: 0.25, burstMs: 1000 };
	if (!(duty > 0 && duty <= 1) || !(burstMs > 0))
		throw new TypeError("readBudget needs a duty in (0, 1] and a positive burstMs");

	const liveAttachments = options.liveAttachments;
	const files = new Map<string, UiFile>();
	if (options.ui !== undefined) {
		for (const [name, content] of Object.entries(options.ui)) {
			const type = UI_TYPES[name.slice(name.lastIndexOf(".") + 1)];
			if (!UI_NAME.test(name) || type === undefined || !name.includes("."))
				throw new TypeError("a UI file name is a short plain name ending .html, .js, .css, .svg or .woff2");
			let bytes = Buffer.from(content);
			if (name === "index.html") {
				const html = bytes.toString("utf8");
				const tag = html.match(/<html(?=[\s>])[^>]*>/i)?.[0];
				if (tag !== undefined && /\sdata-attachments(?:\s|=|>)/i.test(tag))
					throw new TypeError("the attachments marker belongs to the listener");
				if (liveAttachments !== undefined) {
					if (tag === undefined) throw new TypeError("the composed Studio page needs an explicit HTML root");
					bytes = Buffer.from(html.replace(tag, `${tag.slice(0, -1)} data-attachments="v0">`));
				}
			}
			if (bytes.length > MAX_UI_BYTES) throw new TypeError("a UI file is at most 4 MiB");
			files.set(name, { type, bytes });
		}
		if (!files.has("index.html")) throw new TypeError("the UI needs an index.html");
	}

	const workbench = options.workbench;
	const capability = randomBytes(32).toString("base64url");
	const capabilityBytes = Buffer.from(capability);
	let balance = burstMs;
	let refilledAt = performance.now();
	let chargeFrom: number | null = null;
	let hosts: ReadonlySet<string> = new Set();
	let origins: ReadonlySet<string> = new Set();

	/** Credit the wall time since the last look, lazily: no timer exists to keep the process awake. */
	const refill = (): void => {
		const now = performance.now();
		balance = Math.min(burstMs, balance + (now - refilledAt) * duty);
		refilledAt = now;
	};
	/** Admit a read only while the balance is positive, and return when its charge starts. */
	const admitted = (): number => {
		refill();
		if (balance <= 0) refuse("too-many-requests");
		return performance.now();
	};
	/** Admit a synchronous read and charge it the time it takes when `handle` finishes (see `handle`). */
	const admit = (): void => {
		chargeFrom = admitted();
	};

	const guard = (request: IncomingMessage): { segments: string[]; rawQuery: string; method: "GET" | "POST" } => {
		// Host: exactly this server's loopback name and bound port, once. A rebound hostname carries its own name here.
		const host = request.headers.host;
		if (rawHeaderCount(request, "host") !== 1 || host === undefined || !hosts.has(host.toLowerCase()))
			return refuse("misdirected-request");
		// Origin and fetch metadata: a browser sends them on cross-site requests; a command-line client sends neither.
		if (rawHeaderCount(request, "origin") > 1) return refuse("forbidden");
		const origin = request.headers.origin;
		if (origin !== undefined && !origins.has(origin.toLowerCase())) return refuse("forbidden");
		const site = request.headers["sec-fetch-site"];
		if (site !== undefined && site !== "same-origin" && site !== "none") return refuse("forbidden");
		// Read-only, no body: HEAD would still run the whole read, so it is refused with the rest.
		const post = request.method === "POST" && (workbench !== undefined || liveAttachments !== undefined);
		if (request.method !== "GET" && !post) return refuse("method-not-allowed");
		const length = request.headers["content-length"];
		if (post) {
			// A command: the browser must say where it comes from (a page cannot forge Origin), in the one content type, with a bounded
			// body. Nothing of this relaxes the read routes: a POST to anything but the workbench routes is refused after routing.
			if (rawHeaderCount(request, "origin") !== 1 || request.headers.origin === undefined)
				return refuse("forbidden");
			if (request.headers["transfer-encoding"] !== undefined) return refuse("bad-request");
			if (request.headers["content-type"] !== "application/json") return refuse("bad-request");
			if (length === undefined || !/^[1-9][0-9]{0,4}$/.test(length) || Number(length) > MAX_WORKBENCH_BODY)
				return refuse("bad-request");
		} else if (request.headers["transfer-encoding"] !== undefined || (length !== undefined && length !== "0"))
			return refuse("bad-request");
		// The raw target, never resolved by a URL parser: it must be an origin-form path of route characters only.
		const target = request.url ?? "";
		const split = target.indexOf("?");
		const path = split === -1 ? target : target.slice(0, split);
		const rawQuery = split === -1 ? "" : target.slice(split + 1);
		if (
			path.length > MAX_PATH_CHARS ||
			(!/^\/[A-Za-z0-9._\-/]*$/.test(path) &&
				!/^\/[A-Za-z0-9_-]+\/api\/v0\/streams\/attachment:[a-z0-9._-]+\/(timeline|snapshot|develop\/sessions|develop\/session\/d1-[a-f0-9]{64})$/.test(
					path,
				))
		)
			return refuse("not-found");
		const segments = path.slice(1).split("/");
		const presented = Buffer.from(segments[0] ?? "");
		if (presented.length !== capabilityBytes.length || !timingSafeEqual(presented, capabilityBytes))
			return refuse("not-found");
		return { segments: segments.slice(1), rawQuery, method: post ? "POST" : "GET" };
	};

	/**
	 * Route a guarded request to a UI file, or to one read: the records to check under their declared versions, and the body to
	 * send. A file is served from memory and spends none of the read budget.
	 */
	const route = (
		segments: string[],
		rawQuery: string,
	): { records: unknown[]; body: unknown; streams?: "per-attachment" | "unavailable" } | { file: UiFile } => {
		if (files.size > 0) {
			const page = segments.length === 1 && segments[0] === "";
			const asset = segments.length === 2 && segments[0] === "assets" && segments[1] !== "index.html";
			if (page || asset) {
				parseQuery(rawQuery, []);
				const file = files.get(page ? "index.html" : segments[1]!);
				return file === undefined ? refuse("not-found") : { file };
			}
		}
		if (segments[0] !== "api" || segments[1] !== "v0") return refuse("not-found");
		if (segments[2] === "streams") {
			if (segments.length === 3) {
				parseQuery(rawQuery, []);
				admit();
				const readAtMs = Date.now();
				const body = cockpitStreamsInventory(readCockpitStreams(root), readAtMs);
				return { records: [], body };
			}
			const [, , , stream, surface] = segments;
			if (!isCockpitStreamKey(stream)) return refuse("not-found");
			if (surface === "develop") {
				try {
					const cursor =
						rawQuery.startsWith("cursor=") && rawQuery.length <= MAX_QUERY_CHARS ? rawQuery.slice(7) : undefined;
					if (rawQuery !== "" && cursor === undefined) return refuse("bad-request");
					let record: unknown;
					if (segments.length === 6 && segments[5] === "sessions") {
						if (cursor !== undefined && parseEndoCockpitDevelopSessionsCursorV0(cursor) === null)
							return refuse("bad-request");
						admit();
						record = readEndoCockpitDevelopSessionsV0(root, digestKey, cursor, stream);
					} else if (
						segments.length === 7 &&
						segments[5] === "session" &&
						isEndoCockpitDevelopSelectorV0(segments[6])
					) {
						if (cursor !== undefined && parseEndoCockpitDevelopActivityCursorV0(cursor) === null)
							return refuse("bad-request");
						admit();
						record = readEndoCockpitDevelopSessionV0(root, digestKey, segments[6], cursor, stream);
					} else return refuse("not-found");
					return { records: [record], body: record };
				} catch (error) {
					if (error instanceof EndoCockpitComparisonRefusalV0) return refuse(error.refusal);
					throw error;
				}
			}
			if (segments.length !== 5 || (surface !== "timeline" && surface !== "snapshot")) return refuse("not-found");
			if (rawQuery.length > MAX_STREAM_QUERY_CHARS) return refuse("bad-request");
			const parts = rawQuery === "" ? [] : rawQuery.split("&");
			const cursorPart = parts.find((part) => part.startsWith("cursor="));
			const cursor = cursorPart?.slice("cursor=".length);
			const sessionPart = parts.find((part) => part.startsWith("session="));
			const session = sessionPart?.slice("session=".length);
			if (
				(session === undefined && rawQuery.length > MAX_QUERY_CHARS) ||
				parts.includes("") ||
				(cursor !== undefined && !/^e1-(0|[1-9][0-9]{0,15})-[a-f0-9]{64}$/.test(cursor)) ||
				(session !== undefined && (cursor !== undefined || !isEndoCockpitPublicIdV0(session, "session")))
			)
				return refuse("bad-request");
			const specialIndex = parts.indexOf(cursorPart ?? sessionPart ?? "");
			const { limit, firstStorageSequence } = parseQuery(
				parts.filter((_, index) => index !== specialIndex).join("&"),
				session === undefined ? ["limit"] : ["limit", "firstStorageSequence"],
			);
			if (firstStorageSequence === 0) return refuse("bad-request");
			admit();
			const result = readCockpitStreamWindow(root, stream, surface, {
				digestKey,
				limit,
				cursor,
				handoff: session === undefined ? undefined : { session, firstStorageSequence },
			});
			if (result.state !== "ok") return refuse(result.state === "unavailable" ? "source-unopenable" : result.state);
			return {
				records: [result.record],
				body: {
					schemaVersion: "endo.cockpit-stream-page.v0",
					stream: result.standing,
					record: result.record,
					nextCursor: result.nextCursor,
				},
			};
		}
		if (segments[2] === "observe") {
			const representations = options.representations;
			if (segments.length === 4 && segments[3] === "representations") {
				parseQuery(rawQuery, []);
				if (representations === undefined)
					return {
						records: [ENDO_OBSERVE_REPRESENTATIONS_ABSENT_V0],
						body: ENDO_OBSERVE_REPRESENTATIONS_ABSENT_V0,
					};
				admit();
				const record = representations.list();
				return { records: [record], body: record };
			}
			if (segments.length === 5 && segments[3] === "representation") {
				const selector = segments[4]!;
				if (representations === undefined || !ENDO_OBSERVE_REPRESENTATION_SELECTOR_PATTERN_V0.test(selector))
					return refuse("not-found");
				let layer: number | "all" | undefined;
				if (rawQuery !== "") {
					if (rawQuery.length > MAX_QUERY_CHARS || !rawQuery.startsWith("layer=")) return refuse("bad-request");
					const rawLayer = rawQuery.slice(6);
					if (rawLayer === "all") {
						layer = "all";
					} else if (/^(0|[1-9][0-9]{0,3})$/.test(rawLayer)) {
						layer = Number(rawLayer);
					} else {
						return refuse("bad-request");
					}
				}
				admit();
				try {
					const record = representations.scene(selector, layer === undefined ? undefined : { layer });
					return record === null ? refuse("not-found") : { records: [record], body: record };
				} catch (error) {
					if (error instanceof TypeError) return refuse("bad-request");
					throw error;
				}
			}
			return refuse("not-found");
		}
		if (segments[2] === "evolve") {
			// `evolve/experiments` and `evolve/experiment/<selector>`: GET only, no query, fresh independently verified read each time.
			parseQuery(rawQuery, []);
			const protectedRuns = options.protectedRuns;
			if (segments.length === 4 && segments[3] === "experiments") {
				if (protectedRuns === undefined)
					return {
						records: [ENDO_EVOLVE_PROTECTED_EXPERIMENTS_ABSENT_V0],
						body: ENDO_EVOLVE_PROTECTED_EXPERIMENTS_ABSENT_V0,
					};
				admit();
				const record = protectedRuns.list();
				return { records: [record], body: record };
			}
			if (segments.length === 5 && segments[3] === "experiment") {
				const selector = segments[4]!;
				if (protectedRuns === undefined || !ENDO_EVOLVE_EXPERIMENT_SELECTOR_PATTERN_V0.test(selector))
					return refuse("not-found");
				admit();
				const record = protectedRuns.detail(selector);
				return record === null ? refuse("not-found") : { records: [record], body: record };
			}
			return refuse("not-found");
		}
		if (segments[2] === "develop" && segments[3] === "omp") {
			// `develop/omp/sessions` and `develop/omp/session/<selector>`: GET only, no query, a whole fresh read of the files each time.
			parseQuery(rawQuery, []);
			const omp = options.omp;
			if (segments.length === 5 && segments[4] === "sessions") {
				if (omp === undefined) return { records: [ENDO_OMP_ABSENT_V0], body: ENDO_OMP_ABSENT_V0 };
				admit();
				const record = omp.sessions();
				return { records: [record], body: record };
			}
			if (segments.length === 6 && segments[4] === "session") {
				const selector = segments[5]!;
				if (omp === undefined || !ENDO_OMP_SELECTOR_PATTERN_V0.test(selector)) return refuse("not-found");
				admit();
				const record = omp.session(selector);
				return record === null ? refuse("not-found") : { records: [record], body: record };
			}
			return refuse("not-found");
		}
		if (segments[2] === "develop") {
			try {
				// `develop/sessions[?cursor=s1-…]` and `develop/session/<selector>[?cursor=a1-…]`: GET only, one verified read each.
				const cursorOf = (parse: (value: unknown) => unknown): string | undefined => {
					if (rawQuery === "") return undefined;
					if (rawQuery.length > MAX_QUERY_CHARS || !rawQuery.startsWith("cursor=")) return refuse("bad-request");
					const cursor = rawQuery.slice(7);
					return parse(cursor) === null ? refuse("bad-request") : cursor;
				};
				let record: unknown;
				if (segments.length === 4 && segments[3] === "sessions") {
					const cursor = cursorOf(parseEndoCockpitDevelopSessionsCursorV0);
					admit();
					record = readEndoCockpitDevelopSessionsV0(root, digestKey, cursor);
				} else if (segments.length === 5 && segments[3] === "session") {
					const selector = segments[4];
					if (!isEndoCockpitDevelopSelectorV0(selector)) return refuse("not-found");
					const cursor = cursorOf(parseEndoCockpitDevelopActivityCursorV0);
					admit();
					record = readEndoCockpitDevelopSessionV0(root, digestKey, selector, cursor);
				} else return refuse("not-found");
				return { records: [record], body: record };
			} catch (error) {
				if (error instanceof EndoCockpitComparisonRefusalV0) return refuse(error.refusal);
				throw error;
			}
		}
		if (segments[2] === "compare") {
			try {
				let record: unknown;
				if (segments.length === 4 && segments[3] === "candidates") {
					let cursor: string | undefined;
					if (rawQuery !== "") {
						if (rawQuery.length > MAX_QUERY_CHARS || !rawQuery.startsWith("cursor="))
							return refuse("bad-request");
						cursor = rawQuery.slice(7);
						if (parseEndoCockpitCandidateCursorV0(cursor) === null) return refuse("bad-request");
					}
					admit();
					record = readEndoCockpitCompareCandidatesV0(root, digestKey, cursor);
				} else if (segments.length === 8 && segments[3] === "selected") {
					const [, , , , sourceA, tokenA, sourceB, tokenB] = segments;
					if (
						(sourceA !== "pi" && sourceA !== "dsh") ||
						(sourceB !== "pi" && sourceB !== "dsh") ||
						!isEndoCockpitCandidateSelectorV0(tokenA) ||
						!isEndoCockpitCandidateSelectorV0(tokenB)
					)
						return refuse("not-found");
					parseQuery(rawQuery, []);
					admit();
					record = readEndoCockpitSelectedComparisonV0(
						root,
						digestKey,
						{ source: sourceA, selector: tokenA },
						{ source: sourceB, selector: tokenB },
					);
				} else {
					if (segments.length !== 7) return refuse("not-found");
					const a = endoCockpitComparisonSelectionV0(segments[3], segments[4]);
					const b = endoCockpitComparisonSelectionV0(segments[5], segments[6]);
					if (a === null || b === null) return refuse("not-found");
					parseQuery(rawQuery, []);
					admit();
					record = readEndoCockpitComparisonV0(root, a, b, digestKey);
				}
				return { records: [record], body: record };
			} catch (error) {
				if (error instanceof EndoCockpitComparisonRefusalV0) return refuse(error.refusal);
				throw error;
			}
		}
		const [api, version, name, attachment, ...extra] = segments;
		if (`${api}/${version}` !== API || extra.length > 0) return refuse("not-found");
		if (name === "snapshot" || name === "timeline") {
			if (attachment !== undefined) return refuse("not-found");
			const query = parseQuery(rawQuery, ["afterSequence", "limit"]);
			admit();
			const read = { digestKey, ...query };
			const mode = cockpitStreamMode(root);
			const record =
				name === "snapshot" ? readEndoCockpitSnapshotV0(root, read) : readEndoCockpitTimelineV0(root, read);
			const after = cockpitStreamMode(root);
			return {
				records: [record],
				body: record,
				streams: mode !== after ? "unavailable" : after === "legacy" ? undefined : after,
			};
		}
		if (name === "runtime" && attachment !== undefined) {
			// The names the reader would throw on are client errors here, so a bridge TypeError stays a host defect.
			if (!isWellFormedKindV0(attachment) || !isEndoCockpitSourceKindAdmittedV0(attachment))
				return refuse("not-found");
			parseQuery(rawQuery, []);
			admit();
			const { identity, capabilities } = readEndoCockpitRuntimeV0(root, attachment, digestKey);
			return { records: [identity, capabilities], body: { identity, capabilities } };
		}
		return refuse("not-found");
	};

	const send = (
		response: ServerResponse,
		status: number,
		body: string,
		streams?: "per-attachment" | "unavailable",
		cookie?: string,
	): void => {
		response.writeHead(status, {
			...SECURITY_HEADERS,
			...(cookie === undefined ? {} : { "Set-Cookie": cookie }),
			...(status === 204 ? {} : { "Content-Length": Buffer.byteLength(body) }),
			...(streams === undefined ? {} : { "X-Endo-Streams": streams }),
			...(status === 405 ? { Allow: "GET" } : {}),
			...(status === 400 || status === 500 ? { Connection: "close" } : {}),
			...(status === 429
				? {
						"Retry-After": String(
							Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(-balance / duty / 1000))),
						),
					}
				: {}),
		});
		response.end(status === 204 ? undefined : body);
	};
	/** A page or asset: the page policy and isolation headers, and the content's own type. */
	const sendFile = (response: ServerResponse, file: UiFile): void => {
		response.writeHead(200, {
			"Cache-Control": SECURITY_HEADERS["Cache-Control"],
			"X-Content-Type-Options": SECURITY_HEADERS["X-Content-Type-Options"],
			"Referrer-Policy": SECURITY_HEADERS["Referrer-Policy"],
			"Content-Security-Policy": PAGE_CSP,
			"Cross-Origin-Opener-Policy": "same-origin",
			"Cross-Origin-Resource-Policy": "same-origin",
			"X-Frame-Options": "DENY",
			"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()",
			"Content-Type": file.type,
			"Content-Length": file.bytes.length,
		});
		response.end(file.bytes);
	};
	const sendRefusal = (response: ServerResponse, refusal: Refusal): void =>
		send(response, REFUSALS[refusal], `{"error":"${refusal}"}\n`);

	/** A bounded body, as UTF-8 JSON. The connection is closed on anything else. */
	const readJson = (request: IncomingMessage, signal?: AbortSignal): Promise<unknown> =>
		new Promise((resolve, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			const aborted = () => request.destroy();
			signal?.addEventListener("abort", aborted, { once: true });
			request.once("close", () => {
				signal?.removeEventListener("abort", aborted);
				reject(new Refused("bad-request"));
			});
			request.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_WORKBENCH_BODY) {
					request.destroy();
					reject(new Refused("bad-request"));
				} else chunks.push(chunk);
			});
			request.on("end", () => {
				try {
					resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
				} catch {
					reject(new Refused("bad-request"));
				}
			});
			request.on("error", () => reject(new Refused("bad-request")));
		});

	/** The command surface: guarded like everything else, never a store read, never charged to the read budget. */
	const handleWorkbench = async (
		request: IncomingMessage,
		response: ServerResponse,
		segments: string[],
		rawQuery: string,
		method: "GET" | "POST",
		selector?: string,
	): Promise<void> => {
		const scoped = selector !== undefined && liveAttachments !== undefined;
		try {
			if (!scoped && workbench === undefined) {
				// A read-only server has no workbench, and says so with one constant answer, so a page can ask quietly (a 404 would be
				// logged by every browser as a failed request). Nothing else under this prefix exists here.
				if (method === "GET" && segments.length === 4 && segments[3] === "status" && rawQuery === "")
					return send(response, 200, '{"available":false,"schemaVersion":"endo.workbench-status.v0"}\n');
				return sendRefusal(response, "not-found");
			}
			if (!scoped && segments.length === 5 && segments[3] === "intervention" && segments[4] === "target")
				return sendRefusal(response, "not-found");
			if (rawQuery.length > MAX_QUERY_CHARS) return sendRefusal(response, "bad-request");
			const grants = request.headers["x-endo-grant"];
			if (rawHeaderCount(request, "x-endo-grant") > 1) return sendRefusal(response, "bad-request");
			if (rawHeaderCount(request, "cookie") > 1) return sendRefusal(response, "bad-request");
			const cookieName = scoped ? ENDO_LIVE_ATTACHMENT_COOKIE_V0 : RETENTION_COOKIE;
			const retention = retentionOf(request, cookieName);
			if (
				scoped &&
				(retention === undefined ||
					(grants !== undefined && (typeof grants !== "string" || !RETENTION_VALUE.test(grants))))
			)
				return sendRefusal(response, "bad-request");
			const target = request.headers["x-endo-target"];
			if (
				rawHeaderCount(request, "x-endo-target") > 1 ||
				(target !== undefined && (typeof target !== "string" || !/^[a-f0-9]{64}$/.test(target)))
			)
				return sendRefusal(response, "bad-request");
			const promptTarget = scoped ? request.headers[ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0] : undefined;
			const runTarget = scoped ? request.headers[ENDO_WORKBENCH_RUN_TARGET_HEADER_V0] : undefined;
			if (
				scoped &&
				(rawHeaderCount(request, ENDO_WORKBENCH_PROMPT_TARGET_HEADER_V0) > 1 ||
					rawHeaderCount(request, ENDO_WORKBENCH_RUN_TARGET_HEADER_V0) > 1 ||
					(promptTarget !== undefined &&
						(typeof promptTarget !== "string" || !/^[a-f0-9]{64}$/.test(promptTarget))) ||
					(runTarget !== undefined &&
						(typeof runTarget !== "string" || !ENDO_WORKBENCH_RUN_TARGET_PATTERN_V0.test(runTarget))))
			)
				return sendRefusal(response, "bad-request");
			const client = new AbortController();
			if (scoped) response.once("close", () => client.abort());
			const signal = scoped ? AbortSignal.any([client.signal, AbortSignal.timeout(10_000)]) : undefined;
			const body = method === "POST" ? await readJson(request, signal) : null;
			const workbenchRequest = {
				method,
				route: segments.slice(scoped ? 5 : 3),
				query: rawQuery,
				grant: typeof grants === "string" ? grants : null,
				retention: retention ?? null,
				body,
				...(typeof promptTarget === "string" ? { promptTarget } : {}),
				...(typeof runTarget === "string" ? { runTarget } : {}),
				...(target !== undefined || request.headers["sec-fetch-site"] !== undefined
					? { target: target ?? null }
					: {}),
			};
			if (scoped) {
				const answer = await liveAttachments.dispatch(selector, workbenchRequest, signal!);
				if (response.destroyed) return;
				let text: string;
				try {
					if (!WORKBENCH_STATUSES.includes(answer.status) && answer.status !== 410 && answer.status !== 504)
						throw new TypeError("invalid scoped response status");
					text = answer.status === 204 ? "" : canonicalEndoJsonV0(answer.body as never);
					if (Buffer.byteLength(text) > ENDO_LIVE_ATTACHMENT_MAX_REPLY_BYTES_V0)
						throw new TypeError("scoped response too large");
				} catch {
					const code = method === "POST" ? "attachment-outcome-unknown" : "attachment-unavailable";
					return send(response, ENDO_LIVE_ATTACHMENT_REFUSALS_V0[code], `{"error":"${code}"}\n`);
				}
				const cookie =
					method === "POST" &&
					workbenchRequest.route.join("/") === "pair" &&
					answer.status === 200 &&
					answer.retention !== undefined &&
					RETENTION_VALUE.test(answer.retention)
						? `${cookieName}=${answer.retention}; Path=/${capability}/api/v0/attachments/${selector}/workbench/; HttpOnly; SameSite=Strict`
						: undefined;
				send(response, answer.status, text, undefined, cookie);
				return;
			}
			const coordinatorRoute = workbenchRequest.route.join("/");
			const coordinator =
				coordinatorRoute === "workspace/coordinator" ||
				coordinatorRoute === "workspace/coordinator/v1" ||
				coordinatorRoute === "workspace/coordinator/coordination" ||
				coordinatorRoute === "workspace/coordinator/operations";
			if (coordinator && method !== "GET") return sendRefusal(response, "method-not-allowed");
			const chargedFrom = coordinatorRoute === "workspace/coordinator/operations" ? admitted() : null;
			let answer: EndoCockpitWorkbenchReplyV0;
			try {
				answer =
					coordinator && workbench instanceof EndoWorkspaceHostV0
						? await workbench.handle(workbenchRequest, {
								root,
								observe: async (directory) => {
									const seen = await new GitRevisionObserverV0().observe(directory, { within: true });
									if (!seen.ok) return null;
									const { worktree, commonDir, commit, dirty } = seen.observation;
									return { worktree, commonDir, commit, clean: dirty.length === 0 };
								},
							})
						: await workbench!.handle(workbenchRequest);
			} finally {
				if (chargedFrom !== null) balance -= performance.now() - chargedFrom;
			}
			if (!WORKBENCH_STATUSES.includes(answer.status)) throw new TypeError("workbench status");
			send(
				response,
				answer.status,
				answer.status === 204 ? "" : canonicalEndoJsonV0(answer.body as never),
				undefined,
				answer.retention === undefined
					? undefined
					: `${RETENTION_COOKIE}=${answer.retention}; Path=/${capability}/; HttpOnly; SameSite=Strict`,
			);
		} catch (error) {
			if (response.destroyed) return;
			if (error instanceof Refused) return sendRefusal(response, error.refusal);
			if (scoped) return sendRefusal(response, "internal-error");
			try {
				options.onError?.(error);
			} catch {
				// a host's own diagnostics never change what the client is told
			}
			sendRefusal(response, "internal-error");
		}
	};

	const discover = async (response: ServerResponse): Promise<void> => {
		const client = new AbortController();
		response.once("close", () => client.abort());
		try {
			const result = await liveAttachments!.discover(client.signal);
			if (!response.destroyed) send(response, 200, canonicalEndoJsonV0(result as never));
		} catch {
			if (!response.destroyed) sendRefusal(response, "internal-error");
		}
	};

	const handle = (request: IncomingMessage, response: ServerResponse): void => {
		try {
			const { segments, rawQuery, method } = guard(request);
			if (
				liveAttachments !== undefined &&
				segments[0] === "api" &&
				segments[1] === "v0" &&
				segments[2] === "attachments"
			) {
				if (segments.length === 3) {
					if (method !== "GET") refuse("method-not-allowed");
					if (rawQuery !== "") refuse("bad-request");
					void discover(response);
					return;
				}
				if (segments[4] !== "workbench" || segments.length < 6) refuse("not-found");
				const selector = segments[3]!;
				if (!ENDO_LIVE_ATTACHMENT_SELECTOR_V0.test(selector)) {
					send(response, ENDO_LIVE_ATTACHMENT_REFUSALS_V0["invalid-selector"], '{"error":"invalid-selector"}\n');
					return;
				}
				void handleWorkbench(request, response, segments, rawQuery, method, selector);
				return;
			}
			if (segments[0] === "api" && segments[1] === "v0" && segments[2] === "workbench") {
				void handleWorkbench(request, response, segments, rawQuery, method);
				return;
			}
			if (method !== "GET") {
				// A refused command still announced a body (at most MAX_WORKBENCH_BODY): drain it, so it is not read as the next request.
				request.resume();
				refuse("method-not-allowed");
			}
			const routed = route(segments, rawQuery);
			if ("file" in routed) {
				sendFile(response, routed.file);
				return;
			}
			const { records, body } = routed;
			// Each record must read under the version it declares, or nothing is sent: no downgrade, no partial answer.
			for (const record of records) if (!readEndoCockpitRecordV0(record).ok) throw new TypeError("contract");
			send(response, 200, canonicalEndoJsonV0(body as never), routed.streams);
		} catch (error) {
			if (error instanceof Refused) {
				sendRefusal(response, error.refusal);
				return;
			}
			try {
				options.onError?.(error);
			} catch {
				// a host's own diagnostics never change what the client is told
			}
			sendRefusal(response, "internal-error");
		} finally {
			// The whole read, validation and serialization is charged, whether it succeeded or failed.
			if (chargeFrom !== null) balance -= performance.now() - chargeFrom;
			chargeFrom = null;
		}
	};

	const server: Server = createServer(
		{ maxHeaderSize: MAX_HEADER_BYTES, requestTimeout: 15_000, headersTimeout: 10_000 },
		handle,
	);
	server.maxConnections = MAX_CONNECTIONS;
	// Node answers an `Expect` header itself (an interim 100 or a bare 417) before `handle` runs; routing both events through it
	// gives them the same guards, fixed bodies and headers as every other request. No 100 Continue is ever sent: a request that
	// announces a body is refused as one.
	server.on("checkContinue", handle);
	server.on("checkExpectation", handle);
	// CONNECT and upgrade requests are special events too (not `request`): a tunnel and a protocol switch are never offered, and
	// the refusal is the fixed one, not a silently closed socket.
	server.on("connect", (_request, socket) => answerEndoCockpitClientErrorV0(socket as Socket, "method-not-allowed"));
	server.on("upgrade", (_request, socket) => answerEndoCockpitClientErrorV0(socket as Socket, "bad-request"));
	server.on("clientError", (_error, socket) => answerEndoCockpitClientErrorV0(socket as Socket)); // a TCP server's clients are net sockets

	await new Promise<void>((resolve, reject) => {
		const failed = (error: Error): void => {
			server.close();
			reject(error);
		};
		server.once("error", failed);
		server.listen({ host: LOOPBACK, port }, () => {
			server.off("error", failed);
			resolve();
		});
	});
	server.on("error", (error) => options.onError?.(error));
	const address = server.address() as AddressInfo | string | null;
	if (address === null || typeof address === "string" || address.address !== LOOPBACK || address.family !== "IPv4") {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		throw new Error("the cockpit server did not bind the IPv4 loopback address");
	}
	const allowed = endoCockpitAllowedAuthoritiesV0(address.port);
	hosts = new Set(allowed);
	origins = new Set(allowed.map((authority) => `http://${authority}`));
	const origin = `http://127.0.0.1:${address.port}`;

	let closing: Promise<void> | undefined;
	return {
		origin,
		port: address.port,
		baseUrl: `${origin}/${capability}`,
		close: () => {
			closing ??= new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			return closing;
		},
	};
}
