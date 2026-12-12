import { ObservationAdmissionsV0 } from "../../runtime/observation/admission.ts";
import { openObservationClock } from "../../runtime/observation/clock.ts";
import { SyntheticAttachmentV0 } from "../../runtime/observation/fixture.ts";
import { startObservationIngressV0 } from "../../runtime/observation/ingress.ts";
import { ObservationMountV0 } from "../../runtime/observation/mount.ts";

const [root, project, checkout, mode] = process.argv.slice(2);
const mount = await ObservationMountV0.open(root!, project!);
if (mount === null) throw new Error("fixture mount unavailable");
const uptime = openObservationClock();
const book = new ObservationAdmissionsV0(mount, uptime.clock);
const ownerTime = openObservationClock();
const fixture = await SyntheticAttachmentV0.pin(root!, checkout!, project!, ownerTime.clock);
if (mode === "admitted") {
	const offer = await book.request(fixture);
	const proof = offer && fixture.confirmInTerminal(offer);
	if (!offer || !proof || !book.approve(offer, proof)) throw new Error("fixture approval unavailable");
	const installation = await book.beginInstall(offer);
	const ack = installation && fixture.install(installation);
	if (!installation || !ack || !(await book.activate(installation, ack)))
		throw new Error("fixture installation unavailable");
	fixture.setLifecycle("active");
}
const ingress = await startObservationIngressV0(book, ({ code }) => process.send?.({ code }));
process.on("message", (code) => {
	if (typeof code === "string") process.send?.({ approved: ingress.presentations.approve(code) });
});
process.once("disconnect", () => {
	mount.close();
	uptime.close();
	ownerTime.close();
	void Promise.all([ingress.close(), fixture.close()]);
});
process.send?.({ origin: ingress.origin });
