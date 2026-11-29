import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PiInterventionDeskV0 } from "../adapters/pi/intervention.ts";
import {
	endoControlDirectoryV0,
	endoControlRequestV0,
	endoControlSocketV0,
	startEndoControlServerV0,
} from "../cli/control.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
	for (const done of cleanup.splice(0).reverse()) await done();
});

function temp(): string {
	const root = mkdtempSync(join(tmpdir(), "endo-control-a-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

function desk(attachment: string): PiInterventionDeskV0 {
	return {
		status: () => ({ attachment }),
		finish: async () => {},
		session: { recordControlRefusal: () => {} },
	} as unknown as PiInterventionDeskV0;
}

async function staleSocket(path: string): Promise<void> {
	const server = createServer();
	await new Promise<void>((done) => server.listen(path, done));
	renameSync(path, `${path}.stale`);
	await new Promise<void>((done) => server.close(() => done()));
	renameSync(`${path}.stale`, path);
	chmodSync(path, 0o600);
}

describe("attachment-specific control endpoints", () => {
	it("serves two desks on one root and routes by attachment; an unqualified client requires one live desk", async () => {
		const root = temp();
		const first = await startEndoControlServerV0(root, desk("pi.one"), "pi.one");
		const second = await startEndoControlServerV0(root, desk("codex.two"), "codex.two");
		cleanup.push(
			() => first.close(),
			() => second.close(),
		);
		expect(first.path).toBe(join(root, "control", "pi.one", "endpoint.sock"));
		expect(second.path).toBe(join(root, "control", "codex.two", "endpoint.sock"));

		await expect(endoControlRequestV0(root, { type: "status" })).rejects.toThrow(
			/multiple attached sessions .*--attachment/,
		);
		expect((await endoControlRequestV0(root, { type: "status" }, { attachment: "pi.one" })).result).toEqual({
			attachment: "pi.one",
		});
		expect((await endoControlRequestV0(root, { type: "status" }, { attachment: "codex.two" })).result).toEqual({
			attachment: "codex.two",
		});

		await first.close();
		expect(existsSync(first.path)).toBe(false);
		expect(existsSync(second.path)).toBe(true);
		expect((await endoControlRequestV0(root, { type: "status" })).result).toEqual({ attachment: "codex.two" });
		await second.close();
		expect(existsSync(second.path)).toBe(false);
	});

	it("keeps the legacy endpoint compatible and reports it in an ambiguous unqualified request", async () => {
		const root = temp();
		const legacy = await startEndoControlServerV0(root, desk("legacy"));
		const named = await startEndoControlServerV0(root, desk("pi.one"), "pi.one");
		cleanup.push(
			() => legacy.close(),
			() => named.close(),
		);
		await expect(endoControlRequestV0(root, { type: "status" })).rejects.toThrow(/legacy.*--attachment/);
		expect((await endoControlRequestV0(root, { type: "status" }, { attachment: "pi.one" })).result).toEqual({
			attachment: "pi.one",
		});
		await legacy.close();
		expect((await endoControlRequestV0(root, { type: "status" })).result).toEqual({ attachment: "pi.one" });
	});

	it("recovers a stale named socket and removes only the socket it served", async () => {
		const root = temp();
		const path = endoControlSocketV0(root, "pi.one");
		mkdirSync(endoControlDirectoryV0(root, "pi.one"), { recursive: true, mode: 0o700 });
		await staleSocket(path);
		expect(existsSync(path)).toBe(true);
		const server = await startEndoControlServerV0(root, desk("pi.one"), "pi.one");
		cleanup.push(() => server.close());
		expect((await endoControlRequestV0(root, { type: "status" }, { attachment: "pi.one" })).ok).toBe(true);
		await server.close();
		expect(existsSync(path)).toBe(false);
	});

	it("checks the attachment directory as well as the root control directory", async () => {
		const root = temp();
		const server = await startEndoControlServerV0(root, desk("pi.one"), "pi.one");
		cleanup.push(() => server.close());
		chmodSync(endoControlDirectoryV0(root, "pi.one"), 0o755);
		await expect(endoControlRequestV0(root, { type: "status" }, { attachment: "pi.one" })).rejects.toThrow(
			/open to others .*0700/,
		);
		await expect(endoControlRequestV0(root, { type: "status" })).rejects.toThrow(/open to others .*0700/);
		chmodSync(endoControlDirectoryV0(root, "pi.one"), 0o700);
		expect((await endoControlRequestV0(root, { type: "status" })).ok).toBe(true);
	});

	it("rejects unsafe attachment names and a root with no live endpoint", async () => {
		const root = temp();
		await expect(startEndoControlServerV0(root, desk("bad"), "../bad")).rejects.toThrow(/well-formed dotted kind/);
		mkdirSync(endoControlDirectoryV0(root, "pi.one"), { recursive: true, mode: 0o700 });
		await staleSocket(endoControlSocketV0(root, "pi.one"));
		await expect(endoControlRequestV0(root, { type: "status" })).rejects.toThrow(/no live attached session/);
	});
});
