/**
 * Search-snippet helpers. Google typically shows about 155–160 characters of a description;
 * a mid-word cut looks broken in the result and in a model's citation.
 */

export const META_DESCRIPTION_MAX = 158;

/** Collapse whitespace and clip to `max` characters on a word boundary, never mid-word. */
export function clipMetaDescription(text: string, max = META_DESCRIPTION_MAX): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  const ellipsis = "…";
  const budget = Math.max(1, max - ellipsis.length);
  const slice = normalized.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const clipped = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).replace(/[.,;:!?-]+$/, "");
  return `${clipped}${ellipsis}`;
}

/** True when `text` does not end in a partial word relative to `source`. */
export function clippedOnWordBoundary(source: string, clipped: string): boolean {
  if (clipped === source.replace(/\s+/g, " ").trim()) return true;
  if (!clipped.endsWith("…")) return false;
  const stem = clipped.slice(0, -1);
  const normalized = source.replace(/\s+/g, " ").trim();
  if (!normalized.startsWith(stem)) return false;
  const next = normalized.charAt(stem.length);
  return next === "" || next === " ";
}
