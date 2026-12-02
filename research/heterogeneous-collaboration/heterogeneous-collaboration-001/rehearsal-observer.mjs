import { subscribe } from "node:diagnostics_channel";
import { appendFileSync } from "node:fs";

export function recorder(file) {
	return (marker, status) => appendFileSync(file, JSON.stringify({
		marker, monotonicNs: process.hrtime.bigint().toString(), unixMs: Date.now(),
		...(status === undefined ? {} : { status }),
	}) + "\n", { mode: 0o600 });
}

export function watchHttp(record, routes) {
	const markerFor = (request) => {
		const path = request.url?.split("?")[0].replace(/^\/[\w-]{43}(?=\/api\/v0\/workbench\/)/, "");
		return request.method === "POST" ? routes.get(path) : undefined;
	};
	subscribe("http.server.request.start", ({ request }) => {
		const marker = markerFor(request);
		if (marker !== undefined) record(marker + "-received");
	});
	subscribe("http.server.response.finish", ({ request, response }) => {
		const marker = markerFor(request);
		if (marker !== undefined) record(marker + "-responded", response.statusCode);
	});
}

if (process.argv.includes("develop") && process.env.ENDO_REHEARSAL_TIMELINE !== undefined) {
	const record = recorder(process.env.ENDO_REHEARSAL_TIMELINE);
	watchHttp(record, new Map([
		["/api/v0/workbench/pair", "pair"],
		["/api/v0/workbench/prompt/propose", "prompt"],
	]));
	const write = process.stderr.write;
	process.stderr.write = function (chunk, ...args) {
		const result = write.call(this, chunk, ...args);
		const text = typeof chunk === "string" ? chunk : chunk.toString();
		if (text.includes("workbench: pairing code ") && !text.includes("THIS CODE ALSO GRANTS SESSION CONTROL"))
			record("pair-code-written");
		if (text.includes("=== WORKBENCH: approve this prompt? ==="))
			record("approval-question-written");
		return result;
	};
	process.on("exit", (status) => record("endo-exited", status));
}
