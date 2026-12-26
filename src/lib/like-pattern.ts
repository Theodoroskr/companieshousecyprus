/**
 * Escape a value so a LIKE / ILIKE comparison matches it literally.
 * Without this, "%" and "_" in user-controlled text act as wildcards and can
 * match other people's rows.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Wrap a value for use inside a PostgREST `or(...)` filter string. Quoting
 * keeps commas, dots, brackets and quotes in user-typed text as part of the
 * value, so they cannot add or change filter conditions.
 */
export function quoteFilterValue(value: string): string {
  return `"${value.replace(/[\\"]/g, (ch) => `\\${ch}`)}"`;
}
