// A controllable stand-in for the attached session, and helpers for driving the workbench broker. No Pi, no model, no network.
import type { PiConsumptionStepV0, PiInterventionApplyResultV0 } from "../adapters/pi/intervention.ts";
import type { WorkbenchApprovalRequestV0, WorkbenchApproverV0, WorkbenchSessionV0 } from "../adapters/pi/workbench.ts";
import type { WorkbenchDeskV0 } from "../adapters/pi/workbench-interventions.ts";
import type { RpcEventV0 } from "../adapters/rpc-jsonl/rpc-connection.ts";
import type { EndoEventV0 } from "../protocol/event.ts";
import {
	type EndoHarnessFingerprintRecordV0,
	endoHarnessIdentityBasisV1,
	endoHarnessIdentityConfidenceV1,
	validateEndoHarnessFingerprintV1,
} from "../protocol/harness.ts";
import type {
	EndoInterventionAuthorizationV0,
	EndoInterventionOperationV0,
	EndoInterventionProposalV0,
	EndoInterventionRefusalReasonV0,
} from "../protocol/intervention.ts";
import type { JsonValueV0 } from "../protocol/primitives.ts";
import { type EndoWorkbenchKindV0, endoWorkbenchPayloadProblemV0 } from "../protocol/workbench.ts";
import { canonicalEndoJsonV0, sha256HexV0 } from "../runtime/contracts/canonical-json.ts";
import {
	endoInterventionAuthorizationV0,
	endoInterventionMessageRefV0,
	endoInterventionProposalV0,
} from "../runtime/contracts/intervention.ts";
import { OTHER_KEY } from "./cockpit-keyed.ts";

export interface Recorded {
	id: string;
	kind: EndoWorkbenchKindV0;
	payload: Record<string, JsonValueV0>;
	derivedFrom: readonly string[];
}

const FAKE_PI_FINGERPRINT: EndoHarnessFingerprintRecordV0 = (() => {
	const local = {
		requested: "pi",
		resolvedPath: "/usr/bin/pi",
		realPath: "/usr/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
		entrypoint: { sha256: "f".repeat(64), bytes: 160 },
		package: {
			name: "@earendil-works/pi-coding-agent",
			version: "1.5.2",
			root: "/usr/lib/node_modules/@earendil-works/pi-coding-agent",
		},
		runtimeContent: {
			scheme: "endo.runtime-content.v1" as const,
			scope: "dist/bundle",
			files: 3,
			bytes: 1200,
			sha256: "e".repeat(64),
		},
	};
	const reported = { versionText: "1.5.2", version: "1.5.2" };
	const body = {
		schemaVersion: "endo.harness-fingerprint.v1" as const,
		attachment: "pi.default",
		runtime: "pi",
		observedAt: "2026-11-24T00:00:00.000Z",
		methods: [
			"path-search" as const,
			"realpath" as const,
			"entrypoint-sha256" as const,
			"package-manifest" as const,
			"version-command" as const,
			"runtime-content-sha256" as const,
		],
		local,
		reported,
		gaps: [],
		identity: {
			basis: "runtime-content.v1" as const,
			digest: sha256HexV0(canonicalEndoJsonV0(endoHarnessIdentityBasisV1({ runtime: "pi", local, reported }))),
			confidence: endoHarnessIdentityConfidenceV1({ local, reported }),
		},
	};
	const validated = validateEndoHarnessFingerprintV1({
		...body,
		id: `endo.evidence.fake-pi-fp.${sha256HexV0(canonicalEndoJsonV0(body))}`,
	});
	if (validated === null) throw new Error("FakeSession fixture fingerprint invalid");
	return validated;
})();

export class FakeSession implements WorkbenchSessionV0 {
	piSessionId: string | null = "fake-session-1";
	connectionInstance = "a".repeat(16);
	fingerprint: EndoHarnessFingerprintRecordV0 | undefined = FAKE_PI_FINGERPRINT;
	live = true;
	runActive = false;
	runId = "endo.event.fake.run-start";
	records: Recorded[] = [];
	promptCalls: string[] = [];
	promptResult: () => Promise<string> = async () => "started";
	failRecording = false;
	onLiveEvent: ((event: RpcEventV0) => void) | null = null;
	get controlRunner() {
		return this.live && this.fingerprint !== undefined
			? { instanceId: this.connectionInstance, fingerprintId: this.fingerprint.id }
			: null;
	}
	get runStartId(): string | null {
		return this.runActive ? this.runId : null;
	}
	async prompt(message: string): Promise<string> {
		this.promptCalls.push(message);
		return this.promptResult();
	}
	recordWorkbench(
		kind: EndoWorkbenchKindV0,
		payload: Record<string, JsonValueV0>,
		derivedFrom: readonly string[] = [],
	): EndoEventV0 {
		if (this.failRecording) throw new TypeError("the session attachment is not recording");
		const problem = endoWorkbenchPayloadProblemV0(kind, payload);
		if (problem !== null) throw new TypeError(problem);
		const record = { id: `endo.event.fake.${this.records.length + 1}`, kind, payload, derivedFrom };
		this.records.push(record);
		return record as unknown as EndoEventV0;
	}
	live_(event: RpcEventV0): void {
		this.onLiveEvent?.(event);
	}
}

/** An approver the test resolves by hand. */
export class Approval {
	requests: WorkbenchApprovalRequestV0[] = [];
	#resolve: ((answer: "allow" | "deny" | null) => void) | null = null;
	readonly approver: WorkbenchApproverV0 = (request, signal) =>
		new Promise((resolve) => {
			this.requests.push(request);
			this.#resolve = resolve;
			signal.addEventListener("abort", () => resolve(null), { once: true });
		});
	answer(value: "allow" | "deny" | null): void {
		this.#resolve?.(value);
	}
	async waitForRequest(): Promise<WorkbenchApprovalRequestV0> {
		for (let i = 0; i < 200 && this.requests.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
		const request = this.requests.at(-1);
		if (request === undefined) throw new Error("no approval was asked for");
		return request;
	}
}

export const settle = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const textMessage = (role: string, text: string): RpcEventV0 => ({
	type: "message_end",
	record: { message: { role, content: [{ type: "text", text }] } },
});

/**
 * A stand-in for the intervention desk, with the desk's own shape (WorkbenchDeskV0): proposals and authorizations are really built and
 * digested, and `apply` is controlled by the test, so a reply can be held back, as Pi holds an `abort` until the run is idle. The real
 * desk is exercised against a fake Pi in the integration test.
 */
export class FakeDesk implements WorkbenchDeskV0 {
	readonly exactWorkbenchInterrupt: boolean;
	proposals = new Map<string, { proposal: EndoInterventionProposalV0; message: string | null }>();
	authorizations: EndoInterventionAuthorizationV0[] = [];
	refusals: { proposalId: string; reason: EndoInterventionRefusalReasonV0; detail: string }[] = [];
	applyCalls: string[] = [];
	requests = new Map<string, { requestId: string; outcome: { status: string } | null }>();
	admitted: Partial<Record<EndoInterventionOperationV0, string>> = {};
	finishing: (() => void)[] = [];
	consumptionResult: PiConsumptionStepV0 = {
		status: "not-observed",
		reason: "this session store holds no proxy capture",
	};
	consumptionChecks = 0;
	/** Held replies, by proposal: the test releases them. */
	held = new Map<string, (result: PiInterventionApplyResultV0) => void>();
	hold = true;
	/** The desk cannot record a proposal (the store is closed or not recording): `propose` throws, as the real desk's would. */
	proposeFails = false;
	/** A scripted answer for the next `apply` (the gate refusing, for example), instead of the held or accepted one. */
	nextApply: PiInterventionApplyResultV0 | null = null;
	readonly session: FakeSession;
	constructor(session: FakeSession, exactWorkbenchInterrupt = true) {
		this.session = session;
		this.exactWorkbenchInterrupt = exactWorkbenchInterrupt;
	}

	propose(input: {
		operation: EndoInterventionOperationV0;
		message?: string;
		origin?: "operator-workbench";
		nonce?: string;
	}) {
		if (this.proposeFails) throw new TypeError("the session attachment is not recording");
		const proposal = endoInterventionProposalV0({
			schemaVersion: "endo.intervention.v0",
			origin: input.origin ?? "operator-workbench",
			operation: input.operation,
			message: input.message === undefined ? null : endoInterventionMessageRefV0(OTHER_KEY, input.message),
			session: `endo.session.pi.${this.session.piSessionId}`,
			attachment: "pi.default",
			runner: this.session.controlRunner,
			runStartId: this.session.runStartId,
			basis: { observationId: null, interpretationId: null },
			nonce: input.nonce ?? "n",
		});
		this.proposals.set(proposal.proposalId, { proposal, message: input.message ?? null });
		return proposal;
	}
	authorize(proposalId: string, provider: Parameters<WorkbenchDeskV0["authorize"]>[1]) {
		const found = this.proposals.get(proposalId);
		if (found === undefined) throw new TypeError("no proposal");
		const authorization = endoInterventionAuthorizationV0(found.proposal, provider, `a${this.authorizations.length}`);
		this.authorizations.push(authorization);
		return authorization;
	}
	apply(proposalId: string, _authorizationId: string): Promise<PiInterventionApplyResultV0> {
		this.applyCalls.push(proposalId);
		const requestId = `endo.evidence.intervention.request.${proposalId.slice(-16)}`;
		if (this.nextApply !== null) {
			const scripted = this.nextApply;
			this.nextApply = null;
			return Promise.resolve(scripted);
		}
		this.requests.set(proposalId, { requestId, outcome: null });
		const finish = (result: PiInterventionApplyResultV0) => {
			if (result.status === "accepted") this.requests.get(proposalId)!.outcome = { status: "accepted" };
			else if (result.status === "refused") this.requests.get(proposalId)!.outcome = { status: "refused" };
			return result;
		};
		if (!this.hold) return Promise.resolve(finish({ status: "accepted", requestId, disposition: "queued" }));
		return new Promise((resolve) => this.held.set(proposalId, (result) => resolve(finish(result))));
	}
	applyGuardedStop(proposalId: string, authorizationId: string): Promise<PiInterventionApplyResultV0> {
		return this.apply(proposalId, authorizationId);
	}
	interruptTarget(): string | null {
		return this.exactWorkbenchInterrupt ? this.session.runStartId : null;
	}
	release(proposalId: string, result?: PiInterventionApplyResultV0): void {
		const requestId = this.requests.get(proposalId)!.requestId;
		this.held.get(proposalId)!(result ?? { status: "accepted", requestId, disposition: "queued" });
	}
	refuse(proposalId: string, reason: EndoInterventionRefusalReasonV0, detail: string): void {
		this.refusals.push({ proposalId, reason, detail });
	}
	requestOf(proposalId: string) {
		return this.requests.get(proposalId) ?? null;
	}
	/** Slices to return first, in order (a test scripts a long scan with these), then `consumptionResult`. */
	steps: PiConsumptionStepV0[] = [];
	stepCalls: { fresh: boolean }[] = [];
	consumptionStep(_proposalId: string, _limits: unknown, options: { fresh?: boolean } = {}): PiConsumptionStepV0 {
		this.consumptionChecks += 1;
		this.stepCalls.push({ fresh: options.fresh === true });
		return this.steps.shift() ?? this.consumptionResult;
	}
	admissionFor(operation: EndoInterventionOperationV0) {
		const why = this.admitted[operation];
		return why === undefined ? ({ admitted: true } as const) : ({ admitted: false, reason: why } as const);
	}
	onFinishing(listener: () => void): void {
		this.finishing.push(listener);
	}
	finish(): void {
		for (const listener of this.finishing) listener();
	}
}
