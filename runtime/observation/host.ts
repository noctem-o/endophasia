import type { Sample } from "../contracts/broker-lifecycle.ts";
import type { ObservationAdmissionsV0, ObservationPeer } from "./admission.ts";
import { OBSERVATION_DEFAULT_MS } from "./clock.ts";
import type { FixtureAck, FixtureApproval, FixtureIntent, ObservationOffer } from "./fixture.ts";
import type { HostLink } from "./registration.ts";

const uuid = /^[a-f0-9-]{36}$/;
const object = /^\d{1,20}:\d{1,20}$/;
export function hostLinks(book: ObservationAdmissionsV0, project: string, write: (text: string) => void) {
	const waiting = new Map<string, () => void>();
	const accept: HostLink = (wire, b, claims) => {
		const [projectId, storeObject, launchPath, launchObject, runtime, mode] = claims;
		if (
			claims.length !== 6 ||
			projectId !== project ||
			!storeObject ||
			!object.test(storeObject) ||
			!launchPath?.startsWith("/") ||
			launchPath.includes("\0") ||
			!launchObject ||
			!object.test(launchObject) ||
			!runtime ||
			!uuid.test(runtime) ||
			(mode !== "push" && mode !== "connect")
		)
			return wire.close();
		const evidence = { projectId, storeObject, launchPath, launchObject };
		const intent: FixtureIntent = { host: b.host, durationMs: OBSERVATION_DEFAULT_MS };
		let offer: ObservationOffer | null = null;
		let approval: FixtureApproval | undefined;
		let remaining = 0;
		let ack: FixtureAck | undefined;
		let seq = 0;
		let pending: ((sample: Sample | null) => void) | undefined;
		let timer: NodeJS.Timeout | undefined;
		const finish = (sample: Sample | null) => {
			clearTimeout(timer);
			const resolve = pending;
			pending = undefined;
			resolve?.(sample);
		};
		const peer: ObservationPeer = {
			...b,
			runtime,
			evidence,
			get closed() {
				return wire.closed;
			},
			consumeIntent: (i, h) => i === intent && h === b.host,
			consumeApproval: (o, a) => {
				if (o !== offer || a !== approval) return null;
				approval = undefined;
				return remaining;
			},
			verifies: (a) => !wire.closed && a === ack,
			retire: () => wire.close(),
			readLifecycle(a) {
				if (wire.closed || pending || ack !== a) return null;
				return new Promise<Sample | null>((resolve) => {
					pending = resolve;
					timer = setTimeout(() => finish(null), 2000);
					if (!wire.send("read.lifecycle", a.installation.offer.id, a.installation.epoch, String(++seq)))
						finish(null);
				});
			},
		};
		wire.onClose = () => {
			waiting.delete(b.registration);
			if (offer) book.revoke(offer.id);
			finish(null);
		};
		const receiveSamples = (o: ObservationOffer, epochId: string, tuple: string[]) => {
			wire.receive = (frame) => {
				if (frame[0] === "slot-invalidated" && frame.length === 6 && tuple.every((v, i) => frame[i + 1] === v))
					return wire.close();
				const [kind, id, epoch, n, basis, lifecycle, age] = frame;
				if (
					frame.length !== 7 ||
					kind !== "sample" ||
					id !== o.id ||
					epoch !== epochId ||
					basis !== "broker-held" ||
					!n ||
					!/^[1-9]\d{0,14}$/.test(n) ||
					Number(n) > seq ||
					!age ||
					(age !== "null" && !/^(0|[1-9]\d{0,14})$/.test(age)) ||
					(lifecycle !== "active" && lifecycle !== "idle" && lifecycle !== "unknown")
				)
					return wire.close();
				if (lifecycle === "unknown" && age !== "null") return wire.close();
				if (Number(n) < seq) return;
				if (!pending || !book.active(o.id)) return wire.close();
				finish({
					sequence: seq,
					lifecycle,
					transitionAgeMs: age === "null" ? null : Number(age),
				});
			};
		};
		const start = async () => {
			waiting.delete(b.registration);
			offer = await (mode === "push" ? book.acceptIntent(peer, intent) : book.request(peer));
			if (!offer || wire.closed) return wire.close();
			const o = offer;
			wire.receive = (response) => {
				if (
					response.length !== 3 ||
					response[0] !== "approve" ||
					response[1] !== o.id ||
					!response[2] ||
					!/^\d{1,8}$/.test(response[2])
				)
					return wire.close();
				remaining = Number(response[2]);
				approval = { offer: o };
				if (remaining <= 0 || remaining > o.durationMs || !book.approve(o, approval)) return wire.close();
				wire.receive = () => wire.close();
				void book
					.beginInstall(o)
					.then((install) => {
						if (!install || wire.closed) return wire.close();
						const tuple = [b.connection, o.id, install.epoch, b.registration, runtime];
						wire.receive = (answer) => {
							if (answer.length !== 6 || answer[0] !== "ack" || !tuple.every((v, i) => answer[i + 1] === v))
								return wire.close();
							ack = { installation: install };
							wire.receive = () => wire.close();
							void book
								.activate(install, ack)
								.then((ok) => {
									if (!ok || wire.closed) return wire.close();
									wire.deadline();
									receiveSamples(o, install.epoch, tuple);
									write(
										`observation: admitted ${o.id} for ${b.attachment} lifecycle, at most ${remaining} ms. Type observe revoke ${o.id}\n`,
									);
								})
								.catch(() => wire.close());
						};
						wire.send("install", o.id, install.epoch);
					})
					.catch(() => wire.close());
			};
			wire.send("offer", o.id, o.mount, "read.lifecycle", String(o.durationMs));
		};
		const begin = () => void start().catch(() => wire.close());
		wire.receive = () => wire.close();
		if (mode === "push") begin();
		else {
			waiting.set(b.registration, begin);
			write(
				`observation: Coordinator ${b.host}, project ${project}, checkout ${JSON.stringify(launchPath)}, attachment ${b.attachment}, launch ${b.launch}, runtime ${runtime}, lifecycle up to ${OBSERVATION_DEFAULT_MS} ms. Type observe request ${b.registration}\n`,
			);
		}
	};
	return {
		accept,
		request(registration: string) {
			const start = waiting.get(registration);
			start?.();
			return !!start;
		},
	};
}
