import { canonicalEndoJsonV0 } from "../runtime/contracts/canonical-json.ts";
import { enrollEndoStoreIdentityV0, inspectEndoStoreIdentityV0 } from "../storage/store-identity.ts";
import { encodeEndoStoreIdentityReceiptV0 } from "../storage/store-identity-encoding.ts";
import { endoIsHelpV0 } from "./help.ts";
import { resolveEndoStoreRootV0 } from "./store-root.ts";

const USAGE = `usage:
  endo store identity inspect --root dir
  endo store identity adopt --root dir --commissioned-new [--commit]
  endo store identity recover --root dir --receipt '<receipt JSON>' [--commit]
  endo store identity enroll --root dir --new-lineage [--commit]

Mutation commands default to dry-run. Use --commit only in offline maintenance.
Commissioned adoption requires independent knowledge that this is a new store.
Recovery requires an independently saved receipt; new lineage asserts no continuity.
Save the one-line success receipt independently of the store. It confers no authority.`;

export async function endoStoreIdentityCommandV0(argv: readonly string[]): Promise<void> {
	const [command, ...args] = argv;
	if (endoIsHelpV0(argv) || endoIsHelpV0(args)) {
		console.log(USAGE);
		return;
	}
	if (command !== "inspect" && command !== "adopt" && command !== "recover" && command !== "enroll")
		throw new TypeError(USAGE);
	let root: string | undefined;
	let receipt: string | undefined;
	let consent = false;
	let commit = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === "--root" && root === undefined && args[i + 1] && !args[i + 1].startsWith("--")) root = args[++i];
		else if (arg === "--commit" && command !== "inspect" && !commit) commit = true;
		else if (arg === "--receipt" && command === "recover" && receipt === undefined && args[i + 1])
			receipt = args[++i];
		else if (
			!consent &&
			((arg === "--commissioned-new" && command === "adopt") || (arg === "--new-lineage" && command === "enroll"))
		)
			consent = true;
		else throw new TypeError(USAGE);
	}
	if (root === undefined) throw new TypeError(USAGE);
	const path = resolveEndoStoreRootV0(root).path;
	if (command === "inspect") {
		console.log(canonicalEndoJsonV0(inspectEndoStoreIdentityV0(path)));
		return;
	}
	const request =
		command === "recover"
			? receipt === undefined
				? null
				: ({ kind: "recover", receipt } as const)
			: consent
				? ({ kind: command === "adopt" ? "commissioned-new" : "new-lineage" } as const)
				: null;
	if (request === null) throw new TypeError(USAGE);
	const result = await enrollEndoStoreIdentityV0(path, request, commit);
	if (result.state === "enrolled") process.stdout.write(encodeEndoStoreIdentityReceiptV0(result.receipt));
	else if (result.state === "dry-run") console.log(canonicalEndoJsonV0(result));
	else throw new TypeError(`${result.state}: ${result.detail}`);
}
