import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { compareAgentReplay, gradeReplayChecks, validateReplayReport } from './replay.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sources = ['agentsam', 'openai', 'external'];

function parseFixture(bytes) {
  const fixture = JSON.parse(bytes);
  if (!id(fixture.id) || !Array.isArray(fixture.cases) || !fixture.cases.length ||
      fixture.cases.length > 100 || new Set(fixture.cases.map(row => row.id)).size !== fixture.cases.length ||
      fixture.cases.some(row => !id(row.id) || !object(row.expected) ||
        !Object.keys(row.expected).length || Object.keys(row.expected).length > 100 ||
        Object.keys(row.expected).some(step => !id(step)))) throw new Error('invalid saved evaluation fixture');
  return { fixture, hash: digest(bytes) };
}

function references(row) {
  const out = {};
  for (const key of ['run_id', 'trace_id']) {
    if (row[key] === undefined) continue;
    if (!id(row[key])) throw new Error('invalid evidence ' + key);
    out[key] = row[key];
  }
  return out;
}

/** Grade application-captured observations, never a supplied verdict. No provider calls. */
export function gradeAgentEvidence(fixtureBytes, evidence) {
  const { fixture, hash } = parseFixture(fixtureBytes);
  if (!object(evidence) || evidence.fixture_sha256 !== hash || !sources.includes(evidence.source) ||
      !Array.isArray(evidence.cases)) throw new Error('evidence fixture or source mismatch');
  const byId = new Map(evidence.cases.map(row => [row.id, row]));
  if (byId.size !== evidence.cases.length || byId.size !== fixture.cases.length ||
      fixture.cases.some(row => !byId.has(row.id))) throw new Error('evidence case mismatch');
  const cases = fixture.cases.map(row => {
    const observed = byId.get(row.id);
    if (!object(observed.observed) || Object.keys(observed.observed).some(step => !Object.hasOwn(row.expected, step))) {
      throw new Error('unrecognized evidence check: ' + row.id);
    }
    const checks = gradeReplayChecks(row.expected, observed.observed);
    return { id: row.id, ...references(observed), passed: checks.every(check => check.passed), checks };
  });
  return { suite: fixture.id, fixture_sha256: hash, mode: 'application-observations', source: evidence.source,
    source_sha: null, source_dirty: null, passed: cases.every(row => row.passed), cases };
}

function verifyFixture(report, fixture, hash) {
  validateReplayReport(report);
  if (report.suite !== fixture.id || report.fixture_sha256 !== hash ||
      !isDeepStrictEqual(report.cases.map(row => row.id), fixture.cases.map(row => row.id))) {
    throw new Error('workflow requires both complete reports from the saved fixture');
  }
  for (const [index, row] of report.cases.entries()) {
    if (!isDeepStrictEqual(row.checks.map(check => [check.step, check.expected]), Object.entries(fixture.cases[index].expected))) {
      throw new Error('workflow report grading mismatch: ' + row.id);
    }
  }
  const source = report.mode === 'offline-scripted-provider' ? 'agentsam' : report.source;
  if (!sources.includes(source) || !['offline-scripted-provider', 'application-observations'].includes(report.mode)) {
    throw new Error('unsupported report provenance');
  }
  return source;
}

/** Bounded receipt for the existing workflow runtime. Raw observations never enter it. */
export function buildEvaluationWorkflowInput(fixtureBytes, baseline, candidate) {
  const { fixture, hash } = parseFixture(fixtureBytes);
  const baselineSource = verifyFixture(baseline, fixture, hash);
  const candidateSource = verifyFixture(candidate, fixture, hash);
  const comparison = compareAgentReplay(baseline, candidate);
  const summary = (report, source) => ({
    source, mode: report.mode, report_sha256: digest(JSON.stringify(report)),
    passed: report.passed, cases: report.cases.map(row => ({
      id: row.id, ...references(row), failed_checks: row.checks.filter(check => !check.passed).map(check => check.step),
    })),
  });
  const receipt = {
    suite: fixture.id, fixture_sha256: hash, passed: comparison.passed,
    baseline: summary(baseline, baselineSource), candidate: summary(candidate, candidateSource),
    changes: comparison.changes.map(({ case: caseId, step, change }) => ({ case: caseId, step, change })),
  };
  if (receipt.changes.length > 200 || Buffer.byteLength(JSON.stringify(receipt)) > 24 * 1024) {
    throw new Error('workflow evidence exceeds bounds; split the fixture into smaller suites');
  }
  return receipt;
}
