/**
 * Runtime target keys shared by the semantic analysis, the expression
 * compiler and the JSON runtime data builder.
 *
 * Concrete objects are addressed by their definition id. A qualifier/group
 * target is a set of definitions; the GDScript runtime resolves the set from
 * the frame's `targetGroups` table.
 */

export function qualifierTargetKey(qualifierId: number): string {
  return `qualifier:${qualifierId}`;
}
