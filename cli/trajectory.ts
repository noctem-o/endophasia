/**
 * The `endo trajectory` commands: project recorded sessions into trajectories (protocol/trajectory.ts) and compare
 * them. Both open their stores read-only, start nothing and write nothing; each prints one canonical-JSON document.
 *
 *   endo trajectory show <store> <session> [--attachment a]
 *   endo trajectory diff <storeA> <sessionA> <storeB> <sessionB> [--attachment-a a] [--attachment-b b]
 *
 * <session> is an endo session coordinate (endo.session.pi.…) or the Pi session id. The store is recorded in the
 * trajectory as given on the command line.
 */

import { piTrajectoryAttachmentsV0, piTrajectorySessionV0, projectPiTrajectoryV0 } from "../adapters/pi/trajectory.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import { isWellFormedKindV0 } from "../protocol/identity.ts";
import type { EndoTrajectoryV0 } from "../protocol/trajectory.ts";
import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { compareEndoTrajectoriesV0 } from "../runtime/contracts/trajectory.ts";
import {
	type EndoEventStoreReadV0,
	endoRouteAttemptEvidenceV0,
	readEndoEventStoreV0,
} from "../storage/event-store-read.ts";
import { completeEndoEventStreamsV0, incompleteEndoEventEvidenceV0 } from "./event-evidence.ts";
import { announceEndoRootV0, takeEndoRootV0 } from "./root-args.ts";

function attachmentProducer(event: EndoEventV0): string | null {
	const match =
		/^(?:pi-rpc-adapter|pi-lifecycle|codex-app-server|codex-lifecycle|acp-adapter|acp-lifecycle):(.+)$/.exec(
			event.producer,
		);
	return match?.[1] ?? null;
}

function eventsForAttachment(
	root: string,
	read: EndoEventStoreReadV0,
	attachment: string,
	coordinate?: string,
): EndoEventV0[] {
	const routed = endoRouteAttemptEvidenceV0(read, attachment);
	if (!routed.ok) {
		if (routed.reason === "attachment-not-a-kind") throw new TypeError(`invalid attachment ${attachment}`);
		throw incompleteEndoEventEvidenceV0(root, read);
	}
	if (
		routed.coverage.verification !== "global" ||
		routed.streams.some(({ standing }) => standing.completeness !== "complete")
	)
		throw incompleteEndoEventEvidenceV0(root, read, routed.streams);
	const events = routed.streams.flatMap(({ standing, events, evidenceLength }) =>
		events.slice(0, evidenceLength).filter((event) => {
			if (coordinate !== undefined && event.coordinates.sessionId !== coordinate) return false;
			if (standing.key !== "legacy" || (read.evidence && read.format === "legacy-only")) return true;
			const owner = attachmentProducer(event);
			return owner === null || owner === attachment;
		}),
	);
	if (new Set(events.map(({ id }) => id)).size !== events.length)
		throw new TypeError(`duplicate event ids across the legacy and ${attachment} streams in ${root}`);
	return events;
}

/** Ordered evidence for one per-run attachment, with the legacy segment before its own stream. */
export function readEndoStoreEventsForAttachmentV0(
	root: string,
	attachment: string,
	options: { requireExclusiveRun?: boolean } = {},
): EndoEventV0[] {
	const read = readEndoEventStoreV0(root);
	if (options.requireExclusiveRun === true) {
		const streams = completeEndoEventStreamsV0(root, read);
		if (streams.some(({ standing }) => standing.key !== "legacy" && standing.key !== `attachment:${attachment}`))
			throw new TypeError(`unexpected attachment stream in ${root}`);
		if (
			read.evidence &&
			read.format !== "legacy-only" &&
			streams.some(
				({ standing, events }) =>
					standing.key === "legacy" &&
					events.some((event) => {
						const owner = attachmentProducer(event);
						return owner !== null && owner !== attachment;
					}),
			)
		)
			throw new TypeError(`unexpected attachment in the legacy segment of ${root}`);
	}
	return eventsForAttachment(root, read, attachment);
}

/** Legacy-compatible ordered evidence; ambiguous multi-attachment stores are refused. */
export function readEndoStoreEventsV0(root: string): EndoEventV0[] {
	const streams = completeEndoEventStreamsV0(root);
	if (streams.length !== 1) throw new TypeError(`no single event stream history in ${root}; name an attachment`);
	const { events, evidenceLength } = streams[0]!;
	return events.slice(0, evidenceLength);
}

/** The trajectory of one session of the store at `root`. `label` is what `source.store` records (default: root). */
export function trajectoryFromStoreV0(
	root: string,
	session: string,
	options: { attachment?: string; label?: string } = {},
): EndoTrajectoryV0 {
	const coordinate = piTrajectorySessionV0(session);
	let attachment = options.attachment;
	if (attachment !== undefined && !isWellFormedKindV0(attachment))
		throw new TypeError(`invalid attachment ${attachment}`);
	const read = readEndoEventStoreV0(root, attachment === undefined ? {} : { priority: [`attachment:${attachment}`] });
	if (!read.evidence) throw incompleteEndoEventEvidenceV0(root, read);
	const discovered = attachment === undefined ? completeEndoEventStreamsV0(root, read) : null;
	const candidates =
		discovered === null
			? []
			: [
					...new Set(
						discovered.flatMap(({ events, evidenceLength }) =>
							piTrajectoryAttachmentsV0(events.slice(0, evidenceLength), coordinate),
						),
					),
				].sort();
	if (candidates.length > 1)
		throw new TypeError(`several attachments recorded ${coordinate} (${candidates.join(", ")}); name one`);
	attachment ??= candidates[0];
	const events = attachment === undefined ? [] : eventsForAttachment(root, read, attachment, coordinate);
	if (
		attachment === undefined ||
		(discovered !== null && piTrajectoryAttachmentsV0(events, coordinate).length === 0)
	) {
		const known = [
			...new Set(
				(discovered ?? []).flatMap(({ events, evidenceLength }) =>
					events.slice(0, evidenceLength).flatMap((event) => event.coordinates.sessionId ?? []),
				),
			),
		].sort();
		throw new TypeError(
			`no Pi attachment recorded ${coordinate} in ${root}; recorded sessions: ${known.length === 0 ? "none" : known.join(", ")}`,
		);
	}
	return projectPiTrajectoryV0(events, {
		store: options.label ?? root,
		session,
		attachment,
	});
}

function flagsOf(args: string[], allowed: readonly string[]): Map<string, string> {
	const flags = new Map<string, string>();
	for (let index = 0; index < args.length; ) {
		const flag = args[index]!;
		if (!flag.startsWith("--")) {
			index += 1;
			continue;
		}
		if (!allowed.includes(flag)) throw new TypeError(`unknown flag ${flag}`);
		const value = args[index + 1];
		if (value === undefined || value.startsWith("--")) throw new TypeError(`the flag ${flag} needs a value`);
		flags.set(flag, value);
		args.splice(index, 2);
	}
	return flags;
}

function print(value: unknown): void {
	process.stdout.write(canonicalEndoJsonV0(value));
}

/** `trajectory show <store> <session> [--attachment a]` */
export function trajectoryShowCommand(argv: readonly string[]): void {
	const taken = takeEndoRootV0(argv, 1, new Set(["--attachment"]));
	const { root, rest } = taken;
	const flags = flagsOf(rest, ["--attachment"]);
	if (rest.length !== 1)
		throw new TypeError("usage: endo trajectory show [<store> | --root dir] <session> [--attachment a]");
	const attachment = flags.get("--attachment");
	announceEndoRootV0(taken);
	print(trajectoryFromStoreV0(root, rest[0]!, attachment === undefined ? {} : { attachment }));
}

/** `trajectory diff <storeA> <sessionA> <storeB> <sessionB> [--attachment-a a] [--attachment-b b]` */
export function trajectoryDiffCommand(argv: readonly string[]): void {
	const args = [...argv];
	const flags = flagsOf(args, ["--attachment-a", "--attachment-b"]);
	if (args.length !== 4)
		throw new TypeError(
			"usage: endo trajectory diff <storeA> <sessionA> <storeB> <sessionB> [--attachment-a a] [--attachment-b b]",
		);
	const a = flags.get("--attachment-a");
	const b = flags.get("--attachment-b");
	print(
		compareEndoTrajectoriesV0(
			trajectoryFromStoreV0(args[0]!, args[1]!, a === undefined ? {} : { attachment: a }),
			trajectoryFromStoreV0(args[2]!, args[3]!, b === undefined ? {} : { attachment: b }),
		),
	);
}

export const TRAJECTORY_COMMANDS_V0: Record<string, (argv: readonly string[]) => void> = {
	show: trajectoryShowCommand,
	diff: trajectoryDiffCommand,
};
