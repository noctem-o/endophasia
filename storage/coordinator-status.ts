// Read-only adapter for COORDINATOR-STATUS-001 (docs/designs/coordinator-status.md). Reads the DEVELOP task file, the attempt records,
// the verification receipts and the event log of one store root, observes each permitted project's HEAD once with the read-only Git
// observer, and hands everything to the pure projection (runtime/contracts/coordinator-status.ts).
//
// Strictly read-only:
// - Writes zero files and creates zero directories (the event log is opened `{ readOnly: true }`; Git runs with optional locks off).
// - Never moves a task, records an observation or receipt, sends a prompt, launches or attaches to an agent, or changes an approval.
// - Never connects to the control endpoint (`<root>/control/endpoint.sock`): that is a command channel, not a status source.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EndoCoordinatorStatusV0, EndoCoordinatorStatusV1 } from "../protocol/coordinator-status.ts";
import { ENDO_COORDINATOR_DEFAULT_STALE_AFTER_MS_V0 } from "../protocol/coordinator-status.ts";
import { ENDO_ATTEMPT_ID_PATTERN_V0 } from "../protocol/develop-attempts.ts";
import type { EndoReceiptCurrentV0 } from "../protocol/develop-receipts.ts";
import {
	type EndoCoordinatorAttentionReadV0,
	endoCoordinatorAttentionReadV0,
	endoCoordinatorStatusOfStoreV0,
	endoCoordinatorStatusV1,
} from "../runtime/contracts/coordinator-status.ts";
import { endoDevelopAttentionViewV0 } from "../runtime/contracts/develop-attention.ts";
import { DevelopAttemptsStoreV0 } from "./develop-attempts.ts";
import { DevelopReceiptsStoreV0, ENDO_DEVELOP_RECEIPTS_DIRECTORY_V0 } from "./develop-receipts.ts";
import { DevelopTasksStoreV0, ENDO_DEVELOP_DIRECTORY_V0 } from "./develop-tasks.ts";
import {
	type EndoEventStoreReadV0,
	type EndoEventStreamIntegrityFindingV0,
	endoWeakestStandingV0,
	readEndoEventStoreV0,
} from "./event-store-read.ts";

export interface ReadEndoCoordinatorStatusOptionsV0 {
	root: string;
	/** Project ids to read; null or absent: every project in the task file. */
	projects?: readonly string[] | null;
	staleAfterMs?: number;
	now?: () => number;
	/** For tests: HEAD of a project's registered path, observed now; null when it cannot be. */
	current?: (directory: string) => Promise<EndoReceiptCurrentV0 | null>;
	budget?: {
		eventsBytes: number;
		attemptEntries: number;
		attemptBytes: number;
		receiptFiles: number;
		receiptBytes: number;
	};
	projectPath?: string;
	/** Findings from a descriptor-pinned enumeration that the mounted tree cannot represent. */
	eventFindings?: readonly EndoEventStreamIntegrityFindingV0[];
}

function readEventLogReadOnly(
	root: string,
	maxReadBytes?: number,
	extraFindings: readonly EndoEventStreamIntegrityFindingV0[] = [],
	now?: () => number,
): EndoEventStoreReadV0 {
	const store = readEndoEventStoreV0(root, { maxBytes: maxReadBytes, now });
	if (!store.evidence || extraFindings.length === 0) return store;
	const attachmentsTruncated =
		store.attachmentsTruncated || extraFindings.some(({ code }) => code === "attachments-truncated");
	return {
		...store,
		coverage: {
			...store.coverage,
			verification: "local",
			discoveryComplete: false,
			truncated: { ...store.coverage.truncated, attachments: attachmentsTruncated },
		},
		attachmentsTruncated,
		discoveryComplete: false,
		streams: store.streams.map((stream) => ({
			...stream,
			evidenceLength: 0,
			whole: false,
			standing: {
				...stream.standing,
				verification: "local",
				completeness: endoWeakestStandingV0([stream.standing.completeness, "incomplete-uncertain"]),
				freshness: { ...stream.standing.freshness, newestEventAtMs: null },
				reason: stream.standing.reason ?? "sandbox event discovery was incomplete",
			},
		})),
		findings: [...store.findings, ...extraFindings],
		aggregate: endoWeakestStandingV0([
			store.aggregate,
			...extraFindings.map(({ code }) =>
				code === "attachments-truncated" ? ("budget-exhausted" as const) : ("unopenable" as const),
			),
		]),
	};
}

async function readEndoCoordinatorStatus(
	options: ReadEndoCoordinatorStatusOptionsV0,
	v1: boolean,
): Promise<EndoCoordinatorStatusV0 | EndoCoordinatorStatusV1> {
	const now = options.now ?? Date.now;
	const current = options.current ?? (async () => null);
	const root = options.root;
	const tasksStore = new DevelopTasksStoreV0(root);
	const attemptsStore = new DevelopAttemptsStoreV0(root);
	const budget = options.budget;
	const receiptsStore = new (class extends DevelopReceiptsStoreV0 {
		override readAtMost(...args: Parameters<DevelopReceiptsStoreV0["readAtMost"]>) {
			try {
				return super.readAtMost(...args);
			} catch (error) {
				if (!(error instanceof Error) || !("syscall" in error) || error.syscall !== "lstat") throw error;
				return { ok: false as const, reason: "io" as const };
			}
		}
	})(root, { boundDirectoryReads: budget !== undefined });
	const tasks = tasksStore.read();
	const requested = options.projects === undefined || options.projects === null ? null : [...options.projects];
	if (budget !== undefined && requested?.length !== 1)
		throw new TypeError("bounded coordinator reads need one project");
	if (
		options.projectPath !== undefined &&
		tasks.ok &&
		tasks.file.projects.some((project) => requested?.includes(project.id) && project.path !== options.projectPath)
	)
		throw new TypeError("coordinator project scope changed");
	const attempts = attemptsStore.read(
		budget === undefined ? undefined : { entries: budget.attemptEntries, bytes: budget.attemptBytes },
	);
	const eventStore = readEventLogReadOnly(root, budget?.eventsBytes, options.eventFindings, now);
	const verificationAttempts = attempts.ok
		? {
				...attempts,
				problems: attempts.problems.filter(
					(p) => p.reason !== "unknown-file" || ENDO_ATTEMPT_ID_PATTERN_V0.test(p.name.split(".", 3).join(".")),
				),
			}
		: { ok: false as const, reason: "io" as const };
	const attentionAttempts = new (class extends DevelopAttemptsStoreV0 {
		override read() {
			return verificationAttempts;
		}
	})(root);
	const attentionTasks = new (class extends DevelopTasksStoreV0 {
		override read() {
			return tasks;
		}
	})(root);
	const attention = new Map<string, EndoCoordinatorAttentionReadV0>();
	if (tasks.ok)
		for (const project of tasks.file.projects) {
			if (requested !== null && !requested.includes(project.id)) continue;
			const head = await current(project.path).catch(() => null);
			const observedAtMs = now();
			const view = endoDevelopAttentionViewV0(
				{ tasks: attentionTasks, attempts: attentionAttempts, receipts: receiptsStore },
				{ projectId: project.id, launchId: "coordinator-status" },
				head,
				budget === undefined
					? undefined
					: { maxReceiptFiles: budget.receiptFiles, maxReceiptBytes: budget.receiptBytes },
			);
			attention.set(project.id, endoCoordinatorAttentionReadV0(view, observedAtMs));
		}
	const projectionInputs = {
		readAtMs: now(),
		staleAfterMs: options.staleAfterMs ?? ENDO_COORDINATOR_DEFAULT_STALE_AFTER_MS_V0,
		requested,
		tasks,
		attempts,
		eventStore,
		attention,
		presence: {
			attempts: existsSync(attemptsStore.directory),
			receipts: existsSync(join(root, ENDO_DEVELOP_DIRECTORY_V0, ENDO_DEVELOP_RECEIPTS_DIRECTORY_V0)),
		},
	};
	return v1 ? endoCoordinatorStatusV1(projectionInputs) : endoCoordinatorStatusOfStoreV0(projectionInputs);
}

/** One legacy-compatible status reading of `root`, now. Read-only; see the header. */
export async function readEndoCoordinatorStatusV0(
	options: ReadEndoCoordinatorStatusOptionsV0,
): Promise<EndoCoordinatorStatusV0> {
	return readEndoCoordinatorStatus(options, false) as Promise<EndoCoordinatorStatusV0>;
}

/** One stream-aware status reading of `root`, now. Read-only; see the header. */
export async function readEndoCoordinatorStatusV1(
	options: ReadEndoCoordinatorStatusOptionsV0,
): Promise<EndoCoordinatorStatusV1> {
	return readEndoCoordinatorStatus(options, true) as Promise<EndoCoordinatorStatusV1>;
}
