/** Explicit cold imports only. No DSH home discovery, runtime control or mapping logic lives here. */
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { DshImportStoreV0 } from "../adapters/dsh-native/import.ts";
import {
	type DshImportReportV0,
	findDshSessionFileV0,
	importDshSessionDirectoryV0,
} from "../adapters/dsh-native/import.ts";
import { DSH_NATIVE_LOSS_ACCOUNTING_V0 } from "../adapters/dsh-native/loss.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { createEndoEventStoreV0 } from "../runtime/contracts/event-store.ts";
import { endoDigestKeyPathV0, loadOrCreateEndoDigestKeyV0 } from "../storage/digest-key.ts";
import { createEndoDurableEventStoreV0 } from "../storage/event-store.ts";
import { readEndoEventStoreV0 } from "../storage/event-store-read.ts";
import { endoEventStreamPathV0 } from "../storage/event-stream-path.ts";
import { hasEndoStoreSentinelV0 } from "../storage/store-format.ts";
import { attachEndoEventStoreWriterV0, prepareEndoEventStoreFormatV0 } from "../storage/store-format-write.ts";
import { EndoStoreLockedErrorV0 } from "../storage/writer-lock.ts";
import { announceEndoRootV0, takeEndoRootV0 } from "./root-args.ts";

const USAGE = "usage: endo dsh import [<root> | --root dir] [--attachment id] <session-directory> (one root only)";

/** Resolve existing aliases and extend the nearest existing ancestor for a not-yet-created destination.
 * Use this canonical result for writes too, rather than traversing the original spelling during mkdir. */
function place(path: string): string {
	let at = isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`;
	const suffix: string[] = [];
	for (;;) {
		try {
			return join(realpathSync(at), ...suffix);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			// A dangling symbolic link is not a missing path whose write destination we can establish.
			try {
				lstatSync(at);
				throw new Error("unresolved alias");
			} catch (missing) {
				if ((missing as NodeJS.ErrnoException).code !== "ENOENT") throw missing;
			}
			if (dirname(at) === at) throw error;
			suffix.unshift(basename(at));
			at = dirname(at);
		}
	}
}
const inside = (child: string, parent: string): boolean => {
	const rel = relative(parent, child);
	return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

/** The established report shape, with free-form diagnostics withheld: checker details can echo hostile event
 * types, tool names, malformed version/turn values or unaudited stored metadata. Codes/counts/tail states remain evidence. */
function printable(report: DshImportReportV0): DshImportReportV0 {
	return {
		...report,
		tail:
			report.tail.kind === "unreadable"
				? { kind: "unreadable", reason: "source bytes are unreadable" }
				: report.tail,
		findings: report.findings.map(({ code, severity, seq }) => ({
			code,
			severity,
			detail: "source detail withheld; see finding code",
			...(typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? { seq } : {}),
		})),
		refusals: report.refusals.map(({ code, dshSeqs }) => ({
			code,
			detail: "source detail withheld; see refusal code",
			...(dshSeqs === undefined ? {} : { dshSeqs }),
		})),
	};
}

export function dshImportCommand(argv: readonly string[]): void {
	let taken: ReturnType<typeof takeEndoRootV0>;
	try {
		taken = takeEndoRootV0(argv, 1, new Set(["--attachment"]));
	} catch {
		throw new TypeError(USAGE);
	}
	let sourceArgument: string | undefined;
	let attachment = "dsh.import";
	for (let index = 0; index < taken.rest.length; index += 1) {
		const arg = taken.rest[index]!;
		if (arg === "--attachment") {
			attachment = taken.rest[++index] ?? "";
			if (attachment.length === 0 || attachment.startsWith("--")) throw new TypeError("--attachment needs a value");
		} else if (arg.startsWith("--") || sourceArgument !== undefined) {
			throw new TypeError(USAGE);
		} else sourceArgument = arg;
	}
	if (taken.root.startsWith("-") || sourceArgument === undefined || sourceArgument.length === 0)
		throw new TypeError(USAGE);
	let source: string, root: string, keyPath: string;
	try {
		source = realpathSync(sourceArgument);
		if (!statSync(source).isDirectory()) throw new Error("not a directory");
		const file = findDshSessionFileV0(source);
		if (!lstatSync(file.path).isFile()) throw new Error("not a regular log");
		accessSync(file.path, constants.R_OK);
	} catch {
		throw new TypeError(
			"DSH source preflight failed: expected a readable session directory with one newest regular log",
		);
	}
	try {
		root = place(taken.root);
		keyPath = place(endoDigestKeyPathV0());
		const events = place(join(root, "events"));
		const log = place(join(root, "events", "events.log"));
		for (const target of [root, events, log, keyPath])
			if (inside(target, source) || inside(source, target)) throw new Error("source overlap");
		if ([root, events, log].some((target) => inside(keyPath, target))) throw new Error("key in store");
		try {
			if (statSync(log).nlink > 1) throw new Error("multiply linked destination");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	} catch {
		throw new TypeError(
			"DSH destination preflight failed: source, store and key must be separate, with resolvable paths and no multiply linked event log",
		);
	}

	const format = prepareEndoEventStoreFormatV0(root, { onAbsent: "refuse" });
	const routed = hasEndoStoreSentinelV0(format);
	const own = { kind: "attachment", attachmentId: attachment } as const;
	const legacy = { kind: "legacy" } as const;
	const identity = () =>
		(routed ? ([legacy, own] as const) : ([legacy] as const))
			.map((id) => {
				const found = lstatSync(endoEventStreamPathV0(root, id), { bigint: true, throwIfNoEntry: false });
				if (found === undefined) return "";
				if (!found.isFile() || found.nlink !== 1n)
					throw new TypeError("DSH destination needs singly linked regular event logs");
				return [found.dev, found.ino, found.size, found.ctimeNs, found.mtimeNs].join(":");
			})
			.join("|");
	const before = identity();
	const reader = routed ? undefined : createEndoDurableEventStoreV0(root, { readOnly: true });
	let writer: ReturnType<typeof attachEndoEventStoreWriterV0> | undefined;
	try {
		if (reader?.recovery().truncated || reader?.recovery().sealed)
			throw new TypeError("DSH import requires a clean destination event log; no recovery was performed");
		const combined = createEndoEventStoreV0();
		if (routed) {
			const read = readEndoEventStoreV0(root, { only: [legacy, own] });
			if (!read.evidence) throw new TypeError(`DSH import cannot verify destination history: ${read.reason}`);
			if (
				read.format === "legacy-seal-drift" ||
				read.legacySealVerified !== true ||
				read.coverage.commitmentInventory === "unavailable"
			)
				throw new TypeError("DSH import requires verified destination commitments and legacy history");
			for (const stream of read.streams) {
				if (stream.standing.localCompleteness !== "complete" && stream.standing.localCompleteness !== "absent")
					throw new TypeError("DSH import requires a clean destination event stream; no recovery was performed");
				if ((stream.standing.watermark?.length ?? 0) !== stream.localLength)
					throw new TypeError("DSH import cannot resume a destination stream with conflicting event evidence");
				for (const event of stream.events.slice(0, stream.localLength)) combined.ingest(event);
			}
		}
		const store: DshImportStoreV0 = {
			page: (query) => (reader ?? combined).page(query),
			ingest: (value) => {
				writer ??= attachEndoEventStoreWriterV0(root, attachment, {
					onAbsent: "refuse",
					beforeOpen(mode) {
						if ((mode === "attachment") !== routed || identity() !== before)
							throw new TypeError("DSH destination changed since preflight");
					},
				});
				return writer.store.ingest(value);
			},
		};
		let key: ReturnType<typeof loadOrCreateEndoDigestKeyV0>;
		try {
			key = loadOrCreateEndoDigestKeyV0(keyPath, () =>
				process.stderr.write("warning: installation digest-key permissions or ownership require attention\n"),
			);
		} catch {
			throw new TypeError("DSH import could not load the private installation digest key");
		}
		announceEndoRootV0(taken);
		let report: DshImportReportV0;
		try {
			report = importDshSessionDirectoryV0(source, store, { digestKey: key, now: () => new Date().toISOString() });
		} catch (error) {
			if (error instanceof EndoStoreLockedErrorV0) throw error;
			throw new TypeError(
				"DSH import failed; any partially appended evidence can be retried with the same source and key",
			);
		}
		process.stdout.write(canonicalEndoJsonV0(printable(report)));
		if (report.status === "refused") process.exitCode = 1;
	} finally {
		try {
			writer?.close();
		} finally {
			reader?.close();
		}
	}
}

function lossAccounting(argv: readonly string[]): void {
	if (argv.length !== 0) throw new TypeError("usage: endo dsh loss-accounting");
	process.stdout.write(canonicalEndoJsonV0(DSH_NATIVE_LOSS_ACCOUNTING_V0));
}

export const DSH_COMMANDS_V0 = { import: dshImportCommand, "loss-accounting": lossAccounting };
