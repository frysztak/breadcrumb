import { eq } from "drizzle-orm";

import type { DbTx } from "../../db/client.js";
import { tags } from "../../db/schema/index.js";

/**
 * Tag resolution (breadcrumb-raz.16, DESIGN §5): the cheapest defence
 * against tag sprawl is matching on a normalised key before inserting. A tag
 * name is normalised (casefold + trim + accent-fold — the same NFD fold the
 * food layer uses, minus punctuation stripping: tag names legitimately carry
 * hyphens like "gluten-free") and matched against tags.normalised_name. The
 * unique index on normalised_name (migration 0008) backstops the race
 * between two concurrent creates of the same normalised tag.
 */

/**
 * "Obiad" and " obiad " and "óbiad" all fold to "obiad". Ł/ł is the one
 * Latin letter without an NFD decomposition, so it needs the explicit map.
 */
export function normaliseTagName(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolves raw tag names to tag rows inside the caller's transaction,
 * creating missing tags. Returns the tags in input order (deduplicated —
 * ["Obiad", "obiad"] in one call yields one row).
 *
 * The insert uses onConflictDoNothing on the normalised key: if a concurrent
 * transaction created the tag between our SELECT and INSERT, the conflict is
 * swallowed and the re-SELECT below finds the winner. (onConflictDoNothing
 * targets the unique constraint by column; normalised_name is unique, so
 * name/email-style variants cannot slip through.)
 */
export async function resolveTags(
  tx: DbTx,
  names: string[],
): Promise<Array<{ id: string; name: string; normalisedName: string }>> {
  const resolved: Array<{ id: string; name: string; normalisedName: string }> = [];
  const seen = new Set<string>();

  for (const raw of names) {
    const name = raw.trim();
    const normalisedName = normaliseTagName(name);
    if (normalisedName === "" || seen.has(normalisedName)) continue;
    seen.add(normalisedName);

    let [tag] = await tx
      .select({ id: tags.id, name: tags.name, normalisedName: tags.normalisedName })
      .from(tags)
      .where(eq(tags.normalisedName, normalisedName))
      .limit(1);

    if (tag === undefined) {
      const inserted = await tx
        .insert(tags)
        .values({ name, normalisedName })
        .onConflictDoNothing({ target: tags.normalisedName })
        .returning({ id: tags.id, name: tags.name, normalisedName: tags.normalisedName });
      if (inserted[0] !== undefined) {
        tag = inserted[0];
      } else {
        // Lost the race — the winner is there now.
        [tag] = await tx
          .select({ id: tags.id, name: tags.name, normalisedName: tags.normalisedName })
          .from(tags)
          .where(eq(tags.normalisedName, normalisedName))
          .limit(1);
      }
    }
    if (tag !== undefined) resolved.push(tag);
  }

  return resolved;
}
