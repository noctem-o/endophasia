import { realpathSync } from "node:fs";
import { cockpitAliasesV0 } from "../cockpit/index.ts";
import { defaultEndoCockpitKeyFileV0 } from "../cockpit-http/host.ts";
import {
	checkEndoStudioJoinV0,
	EndoLiveIpcFailureV0,
	joinEndoLiveAttachmentIpcV0,
	startEndoLiveAttachmentIpcV0,
} from "../cockpit-http/live-attachment-ipc.ts";
import { EndoLiveAttachmentRegistryV0 } from "../cockpit-http/live-attachments.ts";
import type { EndoLiveIpcRegistrationV0 } from "../protocol/live-attachment-ipc.ts";
import type { EndoCockpitWorkbenchV0 } from "../protocol/workbench-http.ts";
import { readEndoDigestKeyV0 } from "../storage/digest-key.ts";

export function createEndoStudioJoinV0(directory: string, root: string) {
	const registry = new EndoLiveAttachmentRegistryV0();
	return {
		registry,
		start(keyFile: string) {
			const { fingerprint: keyFingerprint } = readEndoDigestKeyV0(keyFile);
			return startEndoLiveAttachmentIpcV0({ root, directory, keyFingerprint, registry });
		},
	};
}

function readStudioJoinKey() {
	try {
		return readEndoDigestKeyV0(defaultEndoCockpitKeyFileV0());
	} catch {
		throw new EndoLiveIpcFailureV0("ipc-key-mismatch");
	}
}

export function checkEndoWorkbenchJoinV0(directory: string): void {
	checkEndoStudioJoinV0(directory);
	readStudioJoinKey();
}

export function joinEndoWorkbenchStudioV0(args: {
	directory: string;
	identity: Omit<EndoLiveIpcRegistrationV0, "keyFingerprint">;
	broker: EndoCockpitWorkbenchV0;
	onAlias: (alias: (id: string) => string) => void;
	onDetach: () => void;
}) {
	const key = readStudioJoinKey();
	const aliases = cockpitAliasesV0(key);
	args.onAlias((id) => aliases.id(id));
	const { root, model } = args.identity;
	return joinEndoLiveAttachmentIpcV0({
		directory: args.directory,
		identity: {
			...args.identity,
			root: realpathSync(root),
			model: model !== null && /^[A-Za-z0-9][A-Za-z0-9._:/ -]{0,127}$/.test(model) ? model : null,
			keyFingerprint: key.fingerprint,
		},
		broker: args.broker,
		onDetach: args.onDetach,
	});
}
