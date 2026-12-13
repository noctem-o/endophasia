import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Stats } from "node:fs";
import type { EndoLiveIpcRegistrationV0 } from "../../protocol/live-attachment-ipc.ts";
import { dial, listen, socketIdentity, type Wire } from "./wire.ts";

const secret = () => randomBytes(32).toString("base64url");
const valid = (s: string) => /^[a-zA-Z0-9_-]{43}$/.test(s);
const equal = (a: string, b: string) => valid(a) && valid(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sign = (proof: string, parts: string[]) =>
	createHmac("sha256", proof).update(JSON.stringify(parts)).digest("base64url");
type Ticket = { tuple: string[]; proof: string; until: number; registration: string };
type Entry = { ticket: Ticket; wire?: Wire };
export type Binding = { host: string; registration: string; attachment: string; launch: string; connection: string };
export type HostLink = (wire: Wire, binding: Binding, claims: string[]) => void;
export type BrokerProof = {
	host: string;
	registration: string;
	open: (claims: string[], ready: (wire: Wire, binding: Binding) => void) => Wire;
};

export async function bootstrap(
	directory: string,
	invite: { text: string; folder: Stats },
	identity: EndoLiveIpcRegistrationV0,
) {
	try {
		const socket = socketIdentity(directory, invite.folder);
		const { attachmentId, launchId, keyFingerprint } = identity;
		return await new Promise<{ ticket: string; proof: BrokerProof } | null>((resolve) => {
			const wire = dial(directory, invite.folder, socket, (w) =>
				w.send("bootstrap", invite.text, attachmentId, launchId, keyFingerprint),
			);
			wire.onClose = () => resolve(null);
			wire.receive = (frame) => {
				const [kind, ticket, proof, host, registration] = frame;
				if (
					frame.length !== 5 ||
					kind !== "ticket" ||
					!ticket ||
					!valid(ticket) ||
					!proof ||
					!valid(proof) ||
					!host ||
					!registration ||
					![host, registration].every((s) => /^[a-f0-9-]{36}$/.test(s))
				)
					return wire.close();
				resolve({
					ticket,
					proof: {
						host,
						registration,
						open(claims, ready) {
							const link = dial(directory, invite.folder, socket, (w) => w.send("open", registration));
							link.receive = (challenge) => {
								const [tag, connection, nonce] = challenge;
								if (
									challenge.length !== 3 ||
									tag !== "challenge" ||
									!connection ||
									!/^[a-f0-9-]{36}$/.test(connection) ||
									!nonce ||
									!valid(nonce)
								)
									return link.close();
								if (
									link.send(
										"proof",
										sign(proof, [host, registration, connection, nonce, ...claims]),
										...claims,
									)
								)
									ready(link, { host, registration, connection, attachment: attachmentId, launch: launchId });
							};
							return link;
						},
					},
				});
				wire.close();
			};
		});
	} catch {
		return null;
	}
}

export class RegistrationBook {
	readonly #pending = new Map<string, Ticket>();
	readonly #entries = new Map<string, Entry>();
	#close: (() => Promise<void>) | undefined;
	#closed = false;
	async start(directory: string, folder: Stats, invitation: string, host: string, accept: HostLink) {
		const close = await listen(directory, folder, (wire) => {
			wire.receive = (frame) => {
				const [kind, token] = frame;
				if (this.#closed || !token) return wire.close();
				if (kind === "bootstrap" && frame.length === 5 && equal(token, invitation)) {
					for (const [key, t] of this.#pending) if (t.until <= performance.now()) this.#pending.delete(key);
					if (this.#pending.size >= 16) return wire.close();
					const key = secret();
					const ticket = {
						tuple: frame.slice(2),
						proof: secret(),
						until: performance.now() + 2000,
						registration: randomUUID(),
					};
					this.#pending.set(key, ticket);
					wire.receive = () => wire.close();
					wire.send("ticket", key, ticket.proof, host, ticket.registration);
					return;
				}
				const entry = this.#entries.get(token);
				if (kind !== "open" || frame.length !== 2 || !entry || entry.wire) return wire.close();
				const connection = randomUUID(),
					nonce = secret();
				const { tuple, proof } = entry.ticket;
				wire.receive = (response) => {
					const claims = response.slice(2);
					if (
						response[0] !== "proof" ||
						!equal(response[1] ?? "", sign(proof, [host, token, connection, nonce, ...claims])) ||
						this.#entries.get(token) !== entry ||
						entry.wire
					)
						return wire.close();
					entry.wire = wire;
					wire.socket.once("close", () => {
						if (entry.wire === wire) delete entry.wire;
					});
					wire.deadline(30000);
					accept(
						wire,
						{ host, registration: token, connection, attachment: tuple[0]!, launch: tuple[1]! },
						claims,
					);
				};
				wire.send("challenge", connection, nonce);
			};
		});
		if (this.#closed) await close();
		else this.#close = close;
	}
	consume(key: string, identity: EndoLiveIpcRegistrationV0) {
		const t = this.#pending.get(key);
		this.#pending.delete(key);
		if (
			!t ||
			this.#closed ||
			t.until <= performance.now() ||
			t.tuple[0] !== identity.attachmentId ||
			t.tuple[1] !== identity.launchId ||
			t.tuple[2] !== identity.keyFingerprint
		)
			return null;
		return () => {
			const entry: Entry = { ticket: t };
			this.#entries.set(t.registration, entry);
			return () => {
				this.#entries.delete(t.registration);
				entry.wire?.close();
			};
		};
	}
	async close() {
		this.#closed = true;
		this.#pending.clear();
		this.#entries.clear();
		await this.#close?.();
	}
}
