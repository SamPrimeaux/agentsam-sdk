#!/usr/bin/env node
/**
 * Mint a short-lived account assertion for a manual smoke test against
 * `wrangler dev`. No secret involved: in production the assertion only
 * ever travels over Local Studio's private SANDBOX service binding.
 *
 *   node scripts/mint-assertion.mjs <account-id>
 */
import { mintAccountAssertion } from '../src/auth.js';

const accountId = process.argv[2];
if (!accountId) {
  console.error('Usage: node scripts/mint-assertion.mjs <account-id>');
  process.exit(2);
}
console.log(await mintAccountAssertion(accountId));
