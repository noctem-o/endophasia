import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ObservationAdmissionsV0 } from "./admission.ts";
import { ObservationPresentationsV0, type PresentationPrompt } from "./presentation.ts";

const bodyLimit = 1_024;
const responseLimit = 4_096;
const wireMs = 2_000;
const shell = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Coordinator Observation</title>
<h1>Coordinator Observation</h1><p>This independent local view can show explicitly admitted lifecycle only.</p>
<button id="request">Request view</button> <button id="confirm">Complete terminal approval</button>
<button id="read">Read first authorized row</button> <button id="close">Close view</button>
<output id="status"></output><script src="/observation.js" defer></script></html>`;
const script = `
let secret, code, credential, rows = [];
const status = document.querySelector("#status");
const post = async (path, data = {}) => {
  const headers = {"Content-Type":"application/json"};
  if (credential) headers.Authorization = "Bearer " + credential;
  const response = await fetch(path, {method:"POST", headers, body:JSON.stringify(data), credentials:"omit", cache:"no-store", redirect:"error"});
  if (!response.ok) throw new Error();
  return response.json();
};
const bind = (id, action) => document.querySelector("#" + id).addEventListener("click", async () => {
  status.textContent = "";
  try { await action(); } catch { status.textContent = "Observation unavailable."; }
});
bind("request", async () => {
  if (credential) return;
  secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
  const commitment = [...bytes].map(byte => byte.toString(16).padStart(2,"0")).join("");
  ({code} = await post("/auth/challenge", {commitment}));
  status.textContent = "Compare this code with the Studio terminal: " + code;
});
bind("confirm", async () => {
  ({credential, rows} = await post("/auth/exchange", {code, secret}));
  secret = code = undefined;
  status.textContent = "View authorized.";
});
bind("read", async () => {
  if (!credential || !rows.length) throw new Error();
  const current = credential;
  const value = await post("/read/lifecycle", {row:rows[0]});
  if (current === credential) status.textContent = value.source === "synthetic" ? "Synthetic sample: " + value.lifecycle : "One-time lifecycle sample received. Live display unavailable.";
});
const clear = () => {
  credential = secret = code = undefined;
  rows = [];
  status.textContent = "";
};
bind("close", async () => {
  const closing = credential ? post("/view/close") : Promise.resolve();
  clear();
  await closing;
});
addEventListener("pagehide", clear);`;

function header(req: IncomingMessage, name: string): string | undefined {
	const values = req.headersDistinct[name];
	return values?.length === 1 ? values[0] : undefined;
}

function send(res: ServerResponse, status: number, text: string, type = "application/json"): void {
	if (res.destroyed || res.writableEnded) return;
	if (Buffer.byteLength(text) > responseLimit) {
		res.destroy();
		return;
	}
	res.writeHead(status, {
		"Cache-Control": "no-store",
		"Content-Type": type,
		"Content-Length": Buffer.byteLength(text),
		"Content-Security-Policy":
			"default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options": "DENY",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Cross-Origin-Resource-Policy": "same-origin",
		Connection: "close",
	});
	res.end(text);
}

const refused = (res: ServerResponse) => send(res, 404, '{"error":"unavailable"}');

async function body(req: IncomingMessage): Promise<Record<string, unknown> | null> {
	const size = header(req, "content-length");
	if (
		size === undefined ||
		!/^[0-9]{1,4}$/.test(size) ||
		Number(size) > bodyLimit ||
		req.headersDistinct["transfer-encoding"] !== undefined ||
		header(req, "content-type") !== "application/json"
	)
		return null;
	const bytes = Buffer.alloc(Number(size));
	let pos = 0;
	for await (const chunk of req as AsyncIterable<Buffer>) {
		if (chunk.length + pos > bytes.length) return null;
		pos += chunk.copy(bytes, pos);
	}
	if (pos !== bytes.length) return null;
	const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

export async function startObservationIngressV0(
	book: ObservationAdmissionsV0,
	onPrompt: (prompt: PresentationPrompt) => void,
): Promise<{ origin: string; presentations: ObservationPresentationsV0; close: () => Promise<void> }> {
	const presentations = new ObservationPresentationsV0(book);
	let origin = "";
	let host = "";
	const route = async (req: IncomingMessage, res: ServerResponse) => {
		if (header(req, "host") !== host) return refused(res);
		if (req.method === "GET" && (req.url === "/" || req.url === "/observation.js")) {
			if (req.headersDistinct.origin !== undefined && header(req, "origin") !== origin) return refused(res);
			if (req.url === "/") return send(res, 200, shell, "text/html; charset=utf-8");
			return send(res, 200, script, "text/javascript; charset=utf-8");
		}
		if (
			req.method !== "POST" ||
			header(req, "origin") !== origin ||
			(req.headersDistinct["sec-fetch-site"] !== undefined && header(req, "sec-fetch-site") !== "same-origin")
		)
			return refused(res);
		const path = req.url;
		if (path === "/auth/challenge" || path === "/auth/exchange") {
			const input = await body(req);
			if (input === null) return refused(res);
			if (path === "/auth/challenge") {
				if (
					Object.keys(input).some((key) => key !== "commitment" && key !== "durationMs") ||
					typeof input.commitment !== "string" ||
					(input.durationMs !== undefined && typeof input.durationMs !== "number")
				)
					return refused(res);
				const prompt = presentations.challenge(input.commitment, input.durationMs);
				if (prompt === null) return refused(res);
				onPrompt(prompt);
				return send(res, 200, JSON.stringify({ code: prompt.code }));
			}
			if (Object.keys(input).length !== 2 || typeof input.code !== "string" || typeof input.secret !== "string")
				return refused(res);
			const result = presentations.exchange(input.code, input.secret);
			return result === null ? refused(res) : send(res, 200, JSON.stringify(result));
		}
		if (path !== "/read/lifecycle" && path !== "/view/close") return refused(res);
		const authorization = header(req, "authorization");
		if (!authorization?.startsWith("Bearer ")) return refused(res);
		const credential = authorization.slice(7);
		if (!presentations.admits(credential)) return refused(res);
		const input = await body(req);
		if (input === null) return refused(res);
		if (path === "/view/close") {
			if (Object.keys(input).length !== 0 || !presentations.revoke(credential)) return refused(res);
			return send(res, 200, "{}");
		}
		if (Object.keys(input).length !== 1 || typeof input.row !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.row))
			return refused(res);
		const row = input.row;
		const id = presentations.row(credential, row);
		if (id === null) return refused(res);
		const permitted = () => !res.destroyed && !res.writableEnded && presentations.row(credential, row) === id;
		if (
			!(await book.read(id, permitted, (lifecycle, sample) =>
				send(res, 200, JSON.stringify(sample ?? { lifecycle, source: "synthetic" })),
			))
		)
			refused(res);
	};
	const server = createServer(
		{
			maxHeaderSize: 4_096,
			headersTimeout: wireMs,
			requestTimeout: wireMs,
			connectionsCheckingInterval: 500,
			keepAliveTimeout: 1,
		},
		(req, res) => {
			void route(req, res).catch(() => refused(res));
		},
	);
	server.maxConnections = 16;
	server.maxRequestsPerSocket = 1;
	server.on("connection", (socket) => {
		const timer = setTimeout(() => socket.destroy(), wireMs);
		socket.once("close", () => clearTimeout(timer));
	});
	server.on("checkContinue", (_req, res) => refused(res));
	server.on("checkExpectation", (_req, res) => refused(res));
	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				server.off("error", reject);
				const address = server.address();
				if (address === null || typeof address === "string")
					return reject(new Error("observation listener unavailable"));
				host = `127.0.0.1:${address.port}`;
				origin = `http://${host}`;
				resolve();
			});
		});
	} catch (error) {
		presentations.close();
		server.close();
		throw error;
	}
	return {
		origin,
		presentations,
		close: () =>
			new Promise<void>((resolve) => {
				presentations.close();
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
}
