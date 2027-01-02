// Single-range original-byte contract. No storage, account, or model authority.
// False denotes a malformed/unsatisfiable request; null is reserved for full reads.
export function parseOriginalByteRange(header, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return false;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(header).trim());
  if (!match || (!match[1] && !match[2])) return false;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false;
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const offset = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) ||
      offset >= size || end < offset) return false;
  return { offset, length: Math.min(end, size - 1) - offset + 1 };
}
