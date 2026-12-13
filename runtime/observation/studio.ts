import { createInterface, type Interface } from "node:readline";
import { ObservationAdmissionsV0 } from "./admission.ts";
import { openObservationClock } from "./clock.ts";
import { hostLinks } from "./host.ts";
import { startObservationIngressV0 } from "./ingress.ts";
import { ObservationMountV0 } from "./mount.ts";
import type { HostLink } from "./registration.ts";

export async function startStudioObservationV0(
	root: string,
	projectId: string,
	observe: (host: string, accept: HostLink) => Promise<() => Promise<void>>,
) {
	const mount = await ObservationMountV0.open(root, projectId);
	if (mount === null) throw new Error("observation mount unavailable");
	let uptime: ReturnType<typeof openObservationClock> | undefined;
	let book: ObservationAdmissionsV0 | undefined;
	let terminal: Interface | undefined;
	let closeLinks: (() => Promise<void>) | undefined;
	let closeIngress: (() => Promise<void>) | undefined;
	try {
		uptime = openObservationClock();
		book = new ObservationAdmissionsV0(mount, uptime.clock);
		const ingress = await startObservationIngressV0(book, ({ code, scope, durationMs }) => {
			if (!process.stdin.isTTY) return;
			const ids = scope.map(({ id }) => id).join(", ");
			process.stderr.write(
				`observation: project ${projectId}; lifecycle read for admissions ${ids}; at most ${durationMs} ms and no longer than their standing\n` +
					`observation: compare code ${code} with the observation page, then type: observe allow ${code}\n`,
			);
		});
		closeIngress = ingress.close;
		const links = hostLinks(book, projectId, (text) => process.stderr.write(text));
		closeLinks = await observe(book.incarnation, links.accept);
		mount.onRetire(() => {
			void closeLinks?.();
		});
		if (process.stdin.isTTY) {
			terminal = createInterface({ input: process.stdin, terminal: false });
			terminal.on("line", (line) => {
				const request = /^observe request ([a-f0-9-]{36})$/.exec(line);
				if (request) {
					if (!links.request(request[1]!)) process.stderr.write("observation: request unavailable\n");
					return;
				}
				const allowed = /^observe allow ([a-f0-9]{16})$/.exec(line);
				const closed = /^observe close-view ([a-f0-9]{16})$/.exec(line);
				const revoked = /^observe revoke ([a-f0-9-]{36})$/.exec(line);
				if (allowed !== null)
					process.stderr.write(
						ingress.presentations.approve(allowed[1]!)
							? "observation: view approved\n"
							: "observation: view authorization unavailable\n",
					);
				else if (revoked !== null)
					process.stderr.write(
						book?.revoke(revoked[1]!) ? "observation: revoked\n" : "observation: admission not found\n",
					);
				else if (closed !== null)
					process.stderr.write(
						ingress.presentations.revokeCode(closed[1]!)
							? "observation: view closed\n"
							: "observation: view not found\n",
					);
			});
		}
		return {
			origin: ingress.origin,
			close: async () => {
				terminal?.close();
				mount.close();
				uptime?.close();
				await closeLinks?.();
				await ingress.close();
			},
		};
	} catch (error) {
		terminal?.close();
		book?.close();
		uptime?.close();
		mount.close();
		await closeLinks?.();
		await closeIngress?.();
		throw error;
	}
}
