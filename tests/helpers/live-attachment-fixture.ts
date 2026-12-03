import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCodexLocalProtocolCheckV0 } from "../../adapters/codex/checks.ts";
import { CodexDevelopAdapterV0 } from "../../adapters/codex/develop-adapter.ts";
import { CodexWorkbenchBrokerV0 } from "../../adapters/codex/workbench.ts";
import { PiAttachmentV0 } from "../../adapters/pi/attachment.ts";
import { PiInterventionDeskV0 } from "../../adapters/pi/intervention.ts";
import { WorkbenchBrokerV0 } from "../../adapters/pi/workbench.ts";
import { endoDigestKeyV0 } from "../../runtime/contracts/keyed-digest.ts";
import { fakePiEnv, installFakePi } from "../fixtures/fake-pi/install.ts";

export const LIVE_FIXTURE_KEY = endoDigestKeyV0(Buffer.alloc(32, 7), "live-attachment-fixture");
const FAKE_CODEX = fileURLToPath(new URL("../fixtures/fake-codex-app-server.mjs", import.meta.url));

export async function openPiLiveFixture(
	root: string,
	cwd: string,
	now: () => number,
	log: string,
	beforeApproval?: () => Promise<void>,
) {
	const install = installFakePi("1.0.0");
	try {
		const pi = new PiAttachmentV0({
			root,
			cwd,
			executable: install.bin,
			env: fakePiEnv({ FAKE_PI_STEP_MS: "10", FAKE_PI_LOG: log }),
			requestTimeoutMs: 10_000,
			digestKey: LIVE_FIXTURE_KEY,
		});
		await pi.checkLocal();
		await pi.studyLive({ authorized: true, stepTimeoutMs: 20_000 });
		install.setScenario("hold-run-until-steer");
		const session = await pi.openSession();
		const approved: string[] = [];
		const broker = new WorkbenchBrokerV0({
			session,
			key: LIVE_FIXTURE_KEY,
			attachment: session.owner.attachment,
			interventions: new PiInterventionDeskV0(session, LIVE_FIXTURE_KEY, null),
			now,
			control: { mode: "everyday", workspaceRoot: realpathSync(cwd), maxSends: 2 },
			approver: async (request) => {
				approved.push(request.phrase);
				await beforeApproval?.();
				return "allow";
			},
		});
		return {
			broker,
			session,
			approved,
			async close() {
				try {
					await broker.dispose();
				} finally {
					try {
						await session.close();
					} finally {
						install.remove();
					}
				}
			},
		};
	} catch (error) {
		install.remove();
		throw error;
	}
}

export async function openCodexLiveFixture(
	root: string,
	cwd: string,
	now: () => number,
	log: string,
	beforeApproval?: () => Promise<void>,
) {
	const env = fakePiEnv({
		HOME: cwd,
		ENDO_DIGEST_KEY_FILE: join(cwd, "digest-key.json"),
		FAKE_CODEX_LOG_FILE: log,
		FAKE_CODEX_SCENARIO: "slow-turn",
	});
	const check = await runCodexLocalProtocolCheckV0({
		root,
		attachment: "codex.default",
		executable: FAKE_CODEX,
		checkCwd: cwd,
		env,
	});
	const adapter = new CodexDevelopAdapterV0({
		root,
		attachmentId: "codex.default",
		projectScope: realpathSync(cwd),
		executable: FAKE_CODEX,
		env,
		fingerprint: check.fingerprint,
		capabilityState: check.capabilityState,
		sandboxMode: "read-only",
		ephemeral: true,
		now,
	});
	const approved: string[] = [];
	const broker = new CodexWorkbenchBrokerV0({
		adapter,
		now,
		control: { mode: "strict", workspaceRoot: realpathSync(cwd) },
		approver: async (request) => {
			approved.push(request.prompt.operation);
			await beforeApproval?.();
			return { approved: true, mechanism: "terminal-phrase" };
		},
	});
	try {
		await adapter.open();
		return {
			broker,
			adapter,
			approved,
			async close() {
				try {
					await broker.dispose();
				} finally {
					await adapter.close();
				}
			},
		};
	} catch (error) {
		await broker.dispose();
		await adapter.close();
		throw error;
	}
}
