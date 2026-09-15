#!/usr/bin/env node
import process from "node:process";
import { credentialProviderSelfTest } from "./ask-gemini.mjs";

try {
  process.stdout.write(`${JSON.stringify(await credentialProviderSelfTest())}\n`);
} catch (error) {
  const code = error.code || "AUTH_CREDENTIAL_PROVIDER_FAILED";
  process.stdout.write(`${JSON.stringify({
    ok: false,
    credentialFile: !["AUTH_CREDENTIALS_NOT_CONFIGURED"].includes(code),
    schemaValid: !["AUTH_CREDENTIALS_INVALID", "AUTH_CREDENTIALS_NOT_CONFIGURED"].includes(code),
    providerStarted: !["AUTH_CREDENTIALS_NOT_CONFIGURED", "AUTH_CREDENTIALS_INVALID"].includes(code),
    decryptSucceeded: false,
    error: { code, message: error.message }
  })}\n`);
  process.exitCode = 1;
}
