#!/usr/bin/env node
/**
 * Mint a short-lived account assertion for a manual smoke test.
 * The secret is read from the environment and never printed.
 *
 *   AGENTSAM_SANDBOX_BRIDGE_SECRET=… node scripts/mint-assertion.mjs <account_id>
 */
import { mintAccountAssertion } from '../src/auth.js';

const accountId = process.argv[2];
if (!accountId || !process.env.AGENTSAM_SANDBOX_BRIDGE_SECRET) {
  console.error('Usage: AGENTSAM_SANDBOX_BRIDGE_SECRET=… node scripts/mint-assertion.mjs <account_id>');
  process.exit(2);
}
console.log(await mintAccountAssertion(process.env.AGENTSAM_SANDBOX_BRIDGE_SECRET, accountId));
