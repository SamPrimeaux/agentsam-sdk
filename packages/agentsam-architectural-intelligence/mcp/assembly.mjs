/** The same deterministic calculation is used by stdio SAM and hosted PrimeTech. */
export function calculateAssemblyThickness(input) {
  if (!Array.isArray(input?.layers) || !input.layers.length || input.layers.length > 128) throw new Error('nonempty layers required, maximum 128');
  let total = 0;
  for (const layer of input.layers) {
    if (!layer || typeof layer.name !== 'string' || !layer.name.trim()) throw new Error('layer name required');
    const value = layer.thickness_in;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('thickness must be finite number');
    if (value < 0) throw new Error('negative thickness');
    total += value;
  }
  total = Math.round(total * 1e9) / 1e9;
  const total_mm = Math.round(total * 25.4 * 1e6) / 1e6;
  if (!Number.isFinite(total) || !Number.isFinite(total_mm)) throw new Error('assembly thickness exceeds finite range');
  return { status:'calculated_from_inputs', total_in:total, total_mm,
    source:'supplied_layers', warning:'No independent evidence that layers form a valid real assembly.' };
}
