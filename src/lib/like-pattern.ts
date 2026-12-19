/**
 * Escape a value so a LIKE / ILIKE comparison matches it literally.
 * Without this, "%" and "_" in user-controlled text act as wildcards and can
 * match other people's rows.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
