/**
 * Tag-name normalisation (breadcrumb-raz.17, DESIGN §5): trim, collapse
 * inner whitespace, casefold, accent-fold. The single fold shared by tag
 * creation (domain/recipes/tags.ts resolveTags) and tags.rename, so a
 * rename always matches the same key a create would — the CONFLICT check
 * depends on that.
 *
 * NFKD (compatibility fold) rather than NFD: it additionally decomposes
 * compatibility characters (ﬁ -> fi, ① -> 1). Ł/ł is the one Latin letter
 * without an NFD/NFKD decomposition, so it needs the explicit map.
 */

/** "Obiad", " obiad ", "OBIAD " and "óbiad" all fold to "obiad". */
export function normaliseTagName(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
