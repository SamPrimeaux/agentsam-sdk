/**
 * Merge a late account-library hydration without replacing edits already made
 * in the mounted editor.
 * @template {{ id: string }} T
 * @param {T[]} current
 * @param {T[]} incoming
 * @returns {T[]}
 */
export function mergeHydratedArtifacts(current, incoming) {
  const merged = new Map(current.map((artifact) => [artifact.id, artifact]));
  let changed = false;
  for (const artifact of incoming) {
    if (merged.has(artifact.id)) continue;
    merged.set(artifact.id, artifact);
    changed = true;
  }
  return changed ? [...merged.values()] : current;
}
