export type EndoEventStreamKeyV0 = "legacy" | `attachment:${string}`;

export interface EndoEventReadCoverageV0 {
	readonly scope: "store" | "selected";
	readonly includedStreams: readonly EndoEventStreamKeyV0[];
	readonly discoveryComplete: boolean;
	readonly truncated: { readonly attachments: boolean; readonly bytes: boolean };
	readonly skippedAttachmentNames: readonly string[];
	readonly commitmentInventory: "verified" | "unavailable" | "not-required" | "not-read";
	readonly verification: "global" | "local" | "unavailable";
}

export type EndoStreamCountV0 =
	| { readonly kind: "exact"; readonly count: number; readonly streams: readonly EndoEventStreamKeyV0[] }
	| {
			readonly kind: "atLeast";
			readonly count: number;
			readonly streams: readonly EndoEventStreamKeyV0[];
			readonly uncertainStreams: readonly EndoEventStreamKeyV0[];
	  }
	| {
			readonly kind: "unavailable";
			readonly coverage: EndoEventReadCoverageV0;
			readonly reason: "barrier" | "absent" | "insufficient-coverage";
	  };
