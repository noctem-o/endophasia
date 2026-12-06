// Single internal boundary for ACP v1 third-party runtime dependencies (`@agentclientprotocol/sdk` and `ajv`).
// In source mode, this module loads both packages directly from `node_modules`.
// In packaged builds (`scripts/build-cli.mjs`), `dist/adapters/acp/vendor.js` is replaced with a self-contained bundle
// carrying the exact pinned schema bytes (verified at runtime by `assertAcpSchemaDigestV0` in `schema.ts`), keeping the
// published `endophasia` package free of runtime npm dependencies.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as acp from "@agentclientprotocol/sdk";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";

export { acp, Ajv2020, type ValidateFunction };

/** Read the exact raw bytes of the pinned ACP v1 JSON Schema file. */
export function readAcpSchemaBytesV0(): Uint8Array {
	const path = createRequire(import.meta.url).resolve("@agentclientprotocol/sdk/schema/schema.json");
	return readFileSync(path);
}
