import { randomUUID } from "node:crypto";

export const PI_RUN_GUARD_ENV_V0 = "ENDO_PI_RUN_GUARD_V0";
export const piRunGuardPrefixV0 = (nonce: string): string => `endo.run-guard.v0:${nonce}:`;

interface GuardContext {
	mode: string;
	isIdle(): boolean;
	abort(): void;
	ui: {
		input(title: string, placeholder: undefined, options: { signal: AbortSignal }): Promise<string | undefined>;
		setStatus(key: string, text: string): void;
	};
}

interface GuardExtension {
	on(
		event:
			| "session_start"
			| "session_shutdown"
			| "session_before_switch"
			| "before_agent_start"
			| "agent_start"
			| "agent_settled",
		handler: (event: unknown, ctx: GuardContext) => void,
	): void;
}

export default function installRunGuard(pi: GuardExtension): void {
	const nonce = process.env[PI_RUN_GUARD_ENV_V0];
	delete process.env[PI_RUN_GUARD_ENV_V0];
	if (nonce === undefined || !/^[a-f0-9]{32}$/.test(nonce)) return;
	const prefix = piRunGuardPrefixV0(nonce);
	let active: { epoch: string; cancel: AbortController } | null = null;
	const clear = () => {
		const previous = active;
		active = null;
		previous?.cancel.abort();
	};
	pi.on("session_start", (_, ctx) => {
		if (ctx.mode === "rpc") ctx.ui.setStatus(`${prefix}ready`, "v0");
	});
	pi.on("session_shutdown", (_, ctx) => {
		clear();
		if (ctx.mode === "rpc") ctx.ui.setStatus(`${prefix}retired`, "v0");
	});
	pi.on("session_before_switch", clear);
	pi.on("before_agent_start", clear);
	pi.on("agent_settled", clear);
	pi.on("agent_start", (_, ctx) => {
		if (ctx.mode !== "rpc" || active !== null) return;
		const run = { epoch: randomUUID(), cancel: new AbortController() };
		active = run;
		void ctx.ui
			.input(`${prefix}run:${run.epoch}`, undefined, { signal: run.cancel.signal })
			.then((echo) => {
				if (echo !== run.epoch || active !== run || ctx.isIdle()) return;
				ctx.abort();
				ctx.ui.setStatus(`${prefix}ack:${run.epoch}`, "accepted");
			})
			.catch(() => {});
	});
}
