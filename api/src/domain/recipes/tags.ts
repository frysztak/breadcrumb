import { eq } from "drizzle-orm";

import type { DbTx } from "../../db/client.js";
import { tags } from "../../db/schema/index.js";
import { normaliseTagName } from "../tags/normalise.js";

/**
 * Tag resolution (breadcrumb-raz.16, DESIGN §5): the cheapest defence
 * against tag sprawl is matching on a normalised key before inserting. A tag
 * name is normalised (casefold + trim + accent-fold — the shared fold in
 * domain/tags/normalise.ts, used by tags.rename too: tag names legitimately
 * carry hyphens like "gluten-free", so no punctuation stripping) and matched
 * against tags.normalised_name. The unique index on normalised_name
 * (migration 0008) backstops the race between two concurrent creates of the
 * same normalised tag.
 */

/**
 * Resolves raw tag names to tag rows inside the caller's transaction,
 * creating missing tags. Returns the tags in input order (deduplicated —
 * ["Obiad", "obiad"] in one call yields one row).
 *
 * The insert uses UNTARGETED onConflictDoNothing: the table carries TWO
 * unique constraints — tags_name_unique (citext name, migration 0003) and
 * tags_normalised_name_unique (migration 0008) — and both mean the same
 * thing here, "this tag already exists". Targeting only normalised_name
 * (as an earlier version did) leaves a collision on name unhandled:
 * two concurrent creates of case variants raise 23505 on the name
 * constraint and abort the whole recipe-save transaction. A targeted
 * clause can only arbitrate one constraint, so target none and swallow
 * on either. If a concurrent transaction created the tag between our
 * SELECT and INSERT, the conflict is swallowed and the re-SELECT below
 * finds the winner (post-0017 the folds agree, so a name collision always
 * implies the normalised key matches too). */
export async function resolveTags(
  tx: DbTx,
  names: string[],
): Promise<Array<{ id: string; name: string; normalisedName: string }>> {
  const resolved: Array<{ id: string; name: string; normalisedName: string }> =
    [];
  const seen = new Set<string>();

  for (const raw of names) {
    const name = raw.trim();
    const normalisedName = normaliseTagName(name);
    if (normalisedName === "" || seen.has(normalisedName)) continue;
    seen.add(normalisedName);

    let [tag] = await tx
      .select({
        id: tags.id,
        name: tags.name,
        normalisedName: tags.normalisedName,
      })
      .from(tags)
      .where(eq(tags.normalisedName, normalisedName))
      .limit(1);

    if (tag === undefined) {
      const inserted = await tx
        .insert(tags)
        .values({ name, normalisedName })
        .onConflictDoNothing()
        .returning({
          id: tags.id,
          name: tags.name,
          normalisedName: tags.normalisedName,
        });
      if (inserted[0] !== undefined) {
        tag = inserted[0];
      } else {
        // Lost the race — the winner is there now.
        [tag] = await tx
          .select({
            id: tags.id,
            name: tags.name,
            normalisedName: tags.normalisedName,
          })
          .from(tags)
          .where(eq(tags.normalisedName, normalisedName))
          .limit(1);
      }
    }
    if (tag !== undefined) resolved.push(tag);
  }

  return resolved;
}
