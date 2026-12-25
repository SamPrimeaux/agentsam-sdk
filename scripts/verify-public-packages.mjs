#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditPackages, orderPublicPackageVerification, verifyPackage } from '../src/commands/package.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const offline = !process.argv.includes('--online');
const audit = await auditPackages({ root, publicOnly: true, offline });
const structural = audit.packages.filter((pkg) => pkg.structural_blockers?.length);

if (structural.length) {
  console.error(`Public package structural gate FAILED (${structural.length})`);
  for (const pkg of structural) {
    console.error(`  ${pkg.name}@${pkg.version} · ${pkg.structural_blockers.join('; ')}`);
  }
  process.exit(1);
}

// Verify the complete public inventory, not just registry-approved release
// candidates. Publication eligibility remains a separate fail-closed decision.
const ordered = orderPublicPackageVerification(audit);

const failures = [];
console.log(`AgentSam public package verification · ${ordered.length} package(s) · ${offline ? 'offline' : 'registry-aware'} · dependency order`);
for (const pkg of ordered) {
  const result = await verifyPackage(pkg.name, { root, offline });
  if (result.ok) {
    const gates = result.gates.map((gate) => gate.gate).join(', ') || 'pack';
    console.log(`  READY ${pkg.name}@${pkg.version} · ${gates}`);
  } else {
    failures.push(result);
    console.error(`  BLOCKED ${pkg.name}@${pkg.version} · ${result.blockers.join('; ')}`);
    // Preserve the failing gate evidence already captured by verifyPackage().
    // Summaries alone make release failures impossible to diagnose from CI.
    for (const gate of result.gates.filter((item) => !item.ok)) {
      console.error(`    FAIL ${gate.gate} · exit ${gate.exit_code ?? 'unknown'}`);
      if (gate.stderr) console.error(`    stderr:\n${gate.stderr}`);
      if (gate.stdout) console.error(`    stdout:\n${gate.stdout}`);
    }
  }
}

if (failures.length) {
  console.error(`Public package verification FAILED: ${failures.length}/${audit.packages.length}`);
  process.exit(1);
}
console.log(`Public package verification PASS: ${audit.packages.length}/${audit.packages.length}`);
