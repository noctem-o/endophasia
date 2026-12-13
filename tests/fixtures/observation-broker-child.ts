import { joinEndoLiveAttachmentIpcV0 } from "../../cockpit-http/live-attachment-ipc.ts";
import { LifecycleSource } from "../../runtime/contracts/broker-lifecycle.ts";
import { bindBroker } from "../../runtime/observation/broker.ts";
import { Wire } from "../../runtime/observation/wire.ts";

const [directory, root, checkout, project] = process.argv.slice(2);
if (!directory || !root || !checkout || !project) throw Error("fixture arguments");
let held = { instance: "first", active: false };
const source = new LifecycleSource(() => held);
let release: (() => void) | undefined;
const send = Wire.prototype.send;
Wire.prototype.send = function (...parts) {
	if (parts[0] !== "sample") return send.apply(this, parts);
	release = () => send.apply(this, parts);
	process.send?.("captured");
	return true;
};
let broker: ReturnType<typeof bindBroker> | undefined;
let registration = "";
const joined = await joinEndoLiveAttachmentIpcV0({
	directory,
	identity: {
		root,
		attachmentId: "pi.synthetic",
		launchId: "a".repeat(16),
		model: null,
		harness: "pi",
		keyFingerprint: "a".repeat(32),
	},
	broker: {
		async handle() {
			throw Error("unexpected execution request");
		},
	},
	onDetach: () => process.send?.("detached"),
	onProof(proof) {
		if (!proof) throw Error("no side proof");
		registration = proof.registration;
		broker = bindBroker(proof, project, root, checkout, source, (line) => {
			if (line.includes("retired")) process.send?.("retired");
		});
		return () => broker?.close();
	},
});
process.on("message", async (message) => {
	if (message === "push") broker?.command(`observe request ${registration}`);
	if (message === "release") release?.();
	if (message === "rotate") {
		held = { instance: "second", active: false };
		source.observe();
	}
	if (message === "revoke") broker?.command("observe revoke");
	if (message === "close") {
		await joined.close();
		process.disconnect();
	}
});
process.send?.("ready");
