import { closeSync, constants, fstatSync, openSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { LifecycleSource } from "../contracts/broker-lifecycle.ts";
import {
	OBSERVATION_DEFAULT_MS,
	type ObservationTime,
	observationSetupValid,
	observationTimeValid,
	openObservationClock,
} from "./clock.ts";
import type { BrokerProof } from "./registration.ts";
import { fileIdentity } from "./verification.ts";
import type { Wire } from "./wire.ts";

const uuid = /^[a-f0-9-]{36}$/;
export function bindBroker(
	proof: BrokerProof,
	project: string,
	root: string,
	checkout: string,
	source: LifecycleSource,
	write: (text: string) => void,
) {
	const fds: number[] = [];
	const uptime = openObservationClock();
	let link: Wire | undefined;
	let approve: ((line: string) => void) | undefined;
	let sweep: NodeJS.Timeout | undefined;
	let closed = false;
	const close = () => {
		closed = true;
		link?.close();
		clearInterval(sweep);
		uptime.close();
		for (const fd of fds.splice(0)) closeSync(fd);
	};
	try {
		const pin = (path: string) => {
			if (realpathSync(path) !== resolve(path)) throw Error("noncanonical");
			const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
			fds.push(fd);
			return fileIdentity(fstatSync(fd, { bigint: true }));
		};
		const store = pin(root),
			launch = pin(checkout);
		const runtime = source.observe();
		if (!runtime) throw Error("runtime unavailable");
		const label = `Coordinator ${proof.host}, project ${project}, checkout ${JSON.stringify(checkout)}, registration ${proof.registration}, runtime ${runtime}, lifecycle read up to ${OBSERVATION_DEFAULT_MS} ms`;
		const help = () =>
			write(
				`observation: ${label}. Type observe connect for a host request or observe request ${proof.registration} to initiate. Use observe revoke to end.\n`,
			);
		help();
		const start = (push: boolean) => {
			let anchor: ObservationTime | null = null;
			const opened = uptime.clock.sample();
			let end = 0;
			let active = false;
			let installed: string[] | undefined;
			const now = () => {
				const t = uptime.clock.sample();
				return !closed &&
					source.observe() === runtime &&
					t &&
					opened &&
					(active || observationSetupValid(t, opened)) &&
					(!anchor || (observationTimeValid(t, anchor, end) && (active || observationSetupValid(t, anchor))))
					? t
					: null;
			};
			if (!now()) return close();
			const wire = proof.open([project, store, checkout, launch, runtime, push ? "push" : "connect"], (w, b) => {
				w.deadline(30000);
				w.receive = (frame) => {
					const [tag, id, mount, scope, duration] = frame;
					if (
						tag !== "offer" ||
						frame.length !== 5 ||
						!id ||
						!uuid.test(id) ||
						!mount ||
						!uuid.test(mount) ||
						scope !== "read.lifecycle" ||
						duration !== String(OBSERVATION_DEFAULT_MS) ||
						!now()
					)
						return w.close();
					w.receive = () => w.close();
					approve = (line) => {
						if (line !== `observe allow ${id}`) return;
						approve = undefined;
						anchor = now();
						if (!anchor) return w.close();
						end = anchor.lower + OBSERVATION_DEFAULT_MS;
						const t = now();
						if (!t) return w.close();
						w.receive = (install) => {
							const epoch = install[2];
							if (
								install.length !== 3 ||
								install[0] !== "install" ||
								install[1] !== id ||
								!epoch ||
								!uuid.test(epoch) ||
								!now()
							)
								return w.close();
							installed = [b.connection, id, epoch, b.registration, runtime];
							let seq = 0;
							let next = 0;
							w.receive = (request) => {
								const at = now();
								if (
									!at ||
									request.length !== 4 ||
									request[0] !== "read.lifecycle" ||
									request[1] !== id ||
									request[2] !== epoch ||
									request[3] !== String(seq + 1) ||
									!now()
								)
									return w.close();
								if (at.awakeBefore < next) {
									seq++;
									return;
								}
								next = at.awakeAfter + 3000;
								const sample = source.capture(runtime, ++seq);
								if (!sample || !now()) return w.close();
								w.send(
									"sample",
									id,
									epoch,
									String(seq),
									"broker-held",
									sample.lifecycle,
									String(sample.transitionAgeMs),
								);
							};
							active = true;
							w.deadline();
							if (w.send("ack", ...installed))
								write(`observation: slot installed ${id}, host may shorten or refuse\n`);
						};
						w.send("approve", id, String(end - t.upper));
					};
					if (push) approve(`observe allow ${id}`);
					else
						write(
							`observation: ${label}, attachment ${b.attachment}, launch ${b.launch}, mount ${mount}. Type observe allow ${id}\n`,
						);
				};
			});
			link = wire;
			const retire = () => {
				active = false;
				if (installed && !wire.closed) wire.send("slot-invalidated", ...installed);
				wire.close();
			};
			sweep = setInterval(() => {
				if (!now()) retire();
			}, 500).unref();
			wire.onClose = () => {
				clearInterval(sweep);
				link = undefined;
				approve = undefined;
				if (!closed) write("observation: unavailable or retired\n");
			};
			return retire;
		};
		let retire: (() => void) | undefined;
		return {
			close,
			command(line: string) {
				if (closed) return;
				try {
					if (line === "observe revoke") retire?.();
					else if (!link && (line === "observe connect" || line === `observe request ${proof.registration}`))
						retire = start(line !== "observe connect") ?? undefined;
					else if (approve) approve(line);
					else help();
				} catch {
					link?.close();
					write("observation: unavailable\n");
				}
			},
		};
	} catch (error) {
		close();
		throw error;
	}
}
