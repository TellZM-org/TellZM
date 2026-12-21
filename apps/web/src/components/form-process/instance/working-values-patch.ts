/**
 * Build the PATCH body for working-values: only stages the user actually edited.
 */
export function patchForDirtyStages(
  values: Record<string, Record<string, unknown>>,
  dirtyStages: Iterable<string>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const ref of dirtyStages) {
    if (values[ref] !== undefined) out[ref] = values[ref];
  }
  return out;
}
