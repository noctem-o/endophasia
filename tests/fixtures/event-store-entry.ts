import { EndoCaptureLogV0 } from "../../adapters/openai-proxy/capture-log.ts";
import { materializePiCassetteFixtureV0 } from "../../cli/cassette-fixture.ts";
import { endoDigestKeyV0 } from "../../runtime/contracts/keyed-digest.ts";

const [operation, root, source] = process.argv.slice(2) as [string, string, string];
if (operation === "fixture") {
	materializePiCassetteFixtureV0(source, root);
} else {
	const capture = new EndoCaptureLogV0(root, endoDigestKeyV0(Buffer.alloc(32, 17), "installation"), "test", {
		async: true,
	});
	capture.record("capture.stopped", { exchanges: 0 });
	await capture.close();
}
