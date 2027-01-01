import { EVIDENCE_FIELDS, PaymentError, type DisputeDetail, type DisputeEvidence } from '../types.js';

const OPEN = new Set(['needs_response', 'warning_needs_response']);
/** Stripe caps the combined text of a dispute's evidence. */
export const EVIDENCE_LIMIT = 150_000;

export const canRespond = (status: string, dueBy: number | null, now: number = Math.floor(Date.now() / 1000)): boolean =>
  OPEN.has(status) && (dueBy === null || dueBy > now);

export function checkEvidence(current: DisputeDetail, evidence: DisputeEvidence, submit: boolean): DisputeEvidence {
  if (!current.canRespond) throw new PaymentError('invalid_request', 'This dispute no longer accepts evidence.');
  const clean: DisputeEvidence = {};
  let total = 0;
  for (const field of EVIDENCE_FIELDS) {
    const value = evidence[field];
    if (value === undefined) continue;
    clean[field] = value.trim();
    total += clean[field]!.length;
  }
  if (total > EVIDENCE_LIMIT) throw new PaymentError('invalid_request', 'The evidence text is too long.');
  if (submit && total === 0) throw new PaymentError('invalid_request', 'Add evidence before submitting. A dispute can only be answered once.');
  return clean;
}
