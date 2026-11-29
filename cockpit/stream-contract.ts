export type CockpitStreamKey = "legacy" | `attachment:${string}`;

export interface CockpitStreamHandoffPosition {
	session: string;
	firstStorageSequence?: number;
}

export type CockpitStreamStanding =
	| "absent"
	| "complete"
	| "torn-tail"
	| "sealed"
	| "incomplete-uncertain"
	| "budget-exhausted"
	| "unopenable";

export interface CockpitStream {
	key: CockpitStreamKey;
	standing: CockpitStreamStanding;
	localStanding: CockpitStreamStanding;
	verification: "global" | "local";
	count: { kind: "exact" | "atLeast"; count: number } | null;
	newestEventAtMs: number | null;
	eventsDatedAfterRead: number;
	findings: string[];
}

interface CockpitStreamsBase {
	schemaVersion: "endo.cockpit-streams.v0";
	readAtMs: number;
}

export type CockpitStreams = CockpitStreamsBase &
	(
		| { mode: "unavailable"; reason: "format-barrier-broken" | "initialising" | "barrier-changed-during-read" }
		| { mode: "legacy" | "per-attachment"; discoveryComplete: boolean; streams: CockpitStream[] }
	);
