/**
 * Structured-data extraction and the deterministic recipe mapper
 * (breadcrumb-2dn.2, TECH_DESIGN T6 "fetch (web)").
 *
 * STRUCTURED DATA FIRST — the decision that replaced recipe-scrapers. Two
 * extraction paths, both duck-typed into the SAME node shape so the mapper
 * below is origin-agnostic:
 *
 *  - JSON-LD: every <script type="application/ld+json">, parsed LENIENTLY
 *    (some sites emit invalid JSON — trailing commas, HTML-comment-wrapped
 *    blocks; repair, never crash), walking @graph arrays to the first node
 *    whose @type is Recipe (or includes it).
 *  - microdata fallback: [itemtype*="schema.org/Recipe"] walked into an
 *    equivalent object via [itemprop] attributes.
 *
 * The RAW node is what the fetch step persists to sources.structured_data —
 * kept so re-extraction after a prompt change needs no re-fetch, and it is
 * the eval corpus's input (T4 note, T13). The mapped draft is retained for
 * image discovery, provenance, and compatibility with older source rows.
 *
 * The mapper (mapRecipeNode) handles the shapes the JSON-LD Recipe type
 * actually emits in the wild (string / HowToStep-object / HowToSection
 * instructions, string or range yields, inLanguage, image as string/array/
 * ImageObject). Anything it cannot map is "ragged" — the fetch step chains
 * the raw blob to the LLM structure step instead of crashing. Even a clean map
 * is sent to that step now, so page text can fill omissions in the markup.
 */

// linkedom's Document/Element implement the DOM lib types (the default lib
// for ES2023 targets includes DOM), so the mapper is typed against the
// standard interfaces and accepts linkedom's parseHTML output directly.

/** The mapped draft for the jsonld_clean path. JSON-safe (persisted as
 * jsonb on sources.mapped_data). */
export interface MappedRecipeDraft {
  title: string;
  /** Source yield wording; null when the field is absent or blank. */
  servings: string | null;
  /** ISO 639-1 (or the raw inLanguage value when it is not 2-letter). */
  language: string | null;
  notes: string | null;
  /** Raw ingredient lines, verbatim; schema.org has no ingredient sections. */
  ingredients: Array<{ rawText: string; section: null }>;
  /** Instruction steps in source order, with HowToSection headings repeated. */
  steps: Array<{ text: string; section: string | null }>;
  /** Image URLs to download (string / ImageObject forms accepted). */
  imageUrls: string[];
}

export type StructuredDataKind = "jsonld" | "microdata";

/** What the extraction found: the raw node + where it came from. */
export interface StructuredData {
  kind: StructuredDataKind;
  /** The raw recipe node — persisted to sources.structured_data as-is. */
  node: unknown;
  /** The schema.org Recipe element when the source is microdata. This is a
   * runtime-only DOM anchor; callers persist `node`, never this element. */
  root?: Element;
}

/** The extraction outcome classes the eval harness attributes on the job
 * (2dn.2 step 3): clean/ragged describe the structured-data shape retained
 * for provenance; structured sources are sent to the LLM, with reader_text
 * included when available. reader_text is the no-structured-data path. */
export type FetchClassification =
  "jsonld_clean" | "jsonld_ragged" | "reader_text";

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/**
 * Finds the first schema.org/Recipe node on the page: JSON-LD first, then
 * microdata. Returns null when the page carries no structured recipe.
 *
 * JSON-LD scripts are parsed LENIENTLY: a straight JSON.parse first, then a
 * repair pass (HTML-comment unwrap, trailing-comma removal) — a site that
 * emits broken JSON must degrade to ragged/reader_text, never crash the
 * step. Unknown values inside the node are tolerated; the MAPPER decides
 * clean vs ragged afterwards.
 */
export function extractRecipeNode(document: Document): StructuredData | null {
  for (const script of document.querySelectorAll(
    'script[type="application/ld+json"]',
  )) {
    const parsed = parseLenientJson(script.textContent ?? "");
    if (parsed === undefined) continue;
    const node = findRecipeNode(parsed);
    if (node !== undefined) return { kind: "jsonld", node };
  }

  const root = findMicrodataRecipeRoot(document);
  if (root !== null) {
    return {
      kind: "microdata",
      node: microdataElementToNode(root),
      root,
    };
  }
  return null;
}

/** Walks an arbitrary JSON-LD document to the first node whose @type is
 * Recipe (or an array including it). Handles bare objects, arrays, and
 * @graph containers. */
export function findRecipeNode(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findRecipeNode(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;

  const node = value as Record<string, unknown>;
  if (isRecipeType(node["@type"])) return node;

  // @graph can hold a list of nodes (some of which may be @id references).
  const graph = node["@graph"];
  if (Array.isArray(graph)) {
    const found = findRecipeNode(graph);
    if (found !== undefined) return found;
  }
  return undefined;
}

function isRecipeType(type: unknown): boolean {
  if (type === "Recipe") return true;
  return Array.isArray(type) && type.includes("Recipe");
}

/**
 * True when a raw recipe node carries actual recipe substance — at least
 * one ingredient line or one instruction step. Some themes mark up a recipe
 * node with only name/datePublished/prepTime while the real content lives
 * in unmarked HTML: such a node is NOT usable LLM input (a structure step
 * fed it would return a draft with no ingredients/steps and fail
 * sanitisation as "no recognisable recipe" even though the page is fine).
 * The fetch step routes these pages to the reader-text fallback instead of
 * the ragged path.
 */
export function hasRecipeBody(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const record = node as Record<string, unknown>;
  return (
    hasContent(record.recipeIngredient) || hasContent(record.recipeInstructions)
  );
}

/** Non-empty array, non-blank string, or any other present value. */
function hasContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "string") return value.trim() !== "";
  return value !== null && value !== undefined;
}

/**
 * Microdata fallback: the first [itemtype*="schema.org/Recipe"] element,
 * walked into an object equivalent to the JSON-LD shape — every
 * [itemprop] descendant contributes its key; nested itemscope elements
 * (HowToStep / HowToSection instructions, ImageObject) recurse into their
 * own objects; repeated keys collect into arrays. meta/link elements read
 * their content/href attributes, everything else its trimmed text.
 */
export function findMicrodataRecipe(document: Document): unknown {
  const root = findMicrodataRecipeRoot(document);
  return root === null ? undefined : microdataElementToNode(root);
}

/** Returns the DOM scope represented by sparse as well as complete Recipe
 * microdata. The scope remains useful when its itemprop fields omit the body. */
export function findMicrodataRecipeRoot(document: Document): Element | null {
  return document.querySelector('[itemtype*="schema.org/Recipe"]');
}

function microdataElementToNode(element: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // linkedom's NodeList iteration yields Element | null — skip empties.
  for (const childRaw of element.querySelectorAll("[itemprop]")) {
    if (childRaw === null) continue;
    const child = childRaw as Element;
    // Skip descendants of nested itemscope elements — they belong to the
    // nested object, not this one (querySelectorAll descends through them).
    if (hasItemScopeAncestor(child, element)) continue;
    const names = (child.getAttribute("itemprop") ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const value: unknown = child.hasAttribute("itemscope")
      ? microdataElementToNode(child)
      : microdataLeafValue(child);
    for (const name of names) {
      if (name in out) {
        out[name] = Array.isArray(out[name])
          ? [...(out[name] as unknown[]), value]
          : [out[name], value];
      } else {
        out[name] = value;
      }
    }
  }
  return out;
}

function hasItemScopeAncestor(child: Element, root: Element): boolean {
  let cur: Element | null = child.parentElement;
  while (cur !== null && cur !== root) {
    if (cur.hasAttribute("itemscope")) return true;
    cur = cur.parentElement;
  }
  return false;
}

function microdataLeafValue(el: Element): unknown {
  const tag = el.localName;
  if (tag === "meta") return el.getAttribute("content") ?? "";
  if (tag === "link") return el.getAttribute("href") ?? "";
  if (tag === "img") return el.getAttribute("src") ?? "";
  return (el.textContent ?? "").trim();
}

/**
 * Lenient JSON parse for JSON-LD script blocks: BOM and surrounding
 * whitespace, HTML-comment wrappers (<!-- ... -->), and trailing commas
 * before } or ] — the two real-world breakages. Returns undefined when the
 * block still does not parse; never throws.
 */
export function parseLenientJson(raw: string): unknown {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    // fall through to the repair pass
  }
  // Unwrap HTML comments (some CMSes emit <script> content as an HTML
  // comment to hide it from legacy parsers).
  const unwrapped = text
    .replace(/^\s*<!--/, "")
    .replace(/-->\s*$/, "")
    .trim();
  if (unwrapped === "") return undefined;
  try {
    return JSON.parse(unwrapped);
  } catch {
    // fall through to trailing-comma repair
  }
  // Trailing commas: ",}" and ",]" are the only syntactically invalid
  // spot a repair can fix without a real parser.
  const repaired = unwrapped.replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(repaired);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Deterministic mapper
// ---------------------------------------------------------------------------

/**
 * Maps a raw recipe node to a draft for the jsonld_clean classification.
 * The result is retained alongside the raw node, but the structure step still
 * sends structured sources through the LLM so page text can complete them.
 * Returns null when the node is "ragged" in a way the mapper cannot handle
 * (missing name, <2 ingredients, no steps, or instructions in an
 * unrecognised shape). The fetch step then chains the RAW blob to the LLM
 * structure step instead.
 */
export function mapRecipeNode(
  node: unknown,
  baseUrl?: string | URL,
): MappedRecipeDraft | null {
  if (typeof node !== "object" || node === null) return null;
  const rec = node as Record<string, unknown>;

  const title = asString(rec.name) ?? asString(rec.headline);
  if (title === null) return null;

  const ingredients = ingredientLines(rec.recipeIngredient);
  if (ingredients === null || ingredients.length < 2) return null;

  const steps = instructionSteps(rec.recipeInstructions);
  if (steps === null || steps.length < 1) return null;

  return {
    title,
    servings: parseServings(rec.recipeYield),
    language: languageOf(rec.inLanguage),
    notes: asString(rec.description),
    ingredients,
    steps,
    imageUrls: imageUrlsOf(rec.image, baseUrl),
  };
}

/** recipeIngredient must be an array of STRINGS — object entries (e.g.
 * {name}) are the T6 ragged case and route to the LLM. Schema.org has no
 * ingredient-section field, so every mapped line is explicitly ungrouped.
 */
function ingredientLines(
  value: unknown,
): Array<{ rawText: string; section: null }> | null {
  if (!Array.isArray(value)) return null;
  const lines: Array<{ rawText: string; section: null }> = [];
  for (const item of value) {
    const line = asString(item);
    if (line === null) return null;
    lines.push({ rawText: line, section: null });
  }
  return lines;
}

/**
 * recipeInstructions in the shapes the mapper handles:
 *
 *   - a plain string ("Mix and bake.")
 *   - an array of strings
 *   - HowToStep objects ({ text } or name-only { name })
 *   - HowToSection objects ({ name, itemListElement: [...] }) — flattened
 *     IN ORDER, with the section name repeated on every child step
 *
 * Anything else (nested arrays, objects with an @type that is not a step
 * shape — e.g. HowToTip notes, objects without text/name/itemListElement)
 * is ragged -> null.
 */
const GENERIC_INSTRUCTION_SECTIONS = new Set([
  "instructions",
  "recipe instructions",
  "directions",
  "recipe directions",
  "method",
  "preparation",
  "preparation method",
]);

function instructionSteps(
  value: unknown,
): Array<{ text: string; section: string | null }> | null {
  const steps: Array<{ text: string; section: string | null }> = [];
  const visit = (item: unknown, section: string | null): boolean => {
    if (typeof item === "string") {
      const text = item.trim();
      if (text !== "") steps.push({ text, section });
      return true;
    }
    if (typeof item !== "object" || item === null) return false;
    const obj = item as Record<string, unknown>;
    // An explicit non-step @type (HowToTip, HowToDirection, …) is not a
    // step — mapping it as one would pollute the draft, so it is ragged.
    const type = obj["@type"];
    if (
      typeof type === "string" &&
      type !== "HowToStep" &&
      type !== "HowToSection"
    ) {
      return false;
    }
    const isSection = type === "HowToSection";
    const list = obj.itemListElement;
    if (isSection) {
      // A HowToSection name is metadata for every child step in its
      // contiguous run. A section without a child list is not itself a step.
      const childSection = asString(obj.name) ?? section;
      if (Array.isArray(list)) {
        for (const sub of list) if (!visit(sub, childSection)) return false;
        return true;
      }
      if (typeof list === "object" && list !== null) {
        return visit(list, childSection);
      }
      // An empty/malformed section contributes no instruction, but its name
      // must never fall through as a step of its own.
      return list === undefined || list === null;
    }
    if (Array.isArray(list)) {
      // HowToStep containers and untyped list-shaped objects inherit the
      // parent section; their own name is not a heading.
      for (const sub of list) if (!visit(sub, section)) return false;
      return true;
    }
    if (typeof list === "object" && list !== null) {
      return visit(list, section);
    }
    // HowToStep: text is the standard field; name-only steps exist too.
    const text = asString(obj.text) ?? asString(obj.name);
    if (text !== null) {
      steps.push({ text, section });
      return true;
    }
    return false;
  };

  if (typeof value === "string") {
    const text = value.trim();
    return text === "" ? null : [{ text, section: null }];
  }
  if (!Array.isArray(value)) return null;
  for (const item of value) if (!visit(item, null)) return null;
  return dropGenericWrapperSection(steps);
}

/**
 * A single generic HowToSection is commonly a schema wrapper for the whole
 * instruction list, not a user-visible group. Drop it only when it starts
 * the list and covers every step; meaningful or interleaved sections remain.
 */
function dropGenericWrapperSection(
  steps: Array<{ text: string; section: string | null }>,
): Array<{ text: string; section: string | null }> {
  const first = steps[0];
  if (first === undefined || first.section === null) return steps;
  const section = first.section.trim().replace(/\s+/g, " ").toLowerCase();
  if (!GENERIC_INSTRUCTION_SECTIONS.has(section)) return steps;
  if (!steps.every((step) => step.section === first.section)) return steps;
  return steps.map((step) => ({ ...step, section: null }));
}

/**
 * recipeYield -> servings. Preserve the source wording ("4 servings",
 * "4-6", "4 porcje", "a few") so review can correct or keep it. Numeric
 * values are stringified for the text-backed recipe field; blank/unsupported
 * values become NULL.
 */
export function parseServings(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}

/** inLanguage -> language. Takes the leading 2-letter code when the value
 * is a language tag ("en-US" -> "en"); keeps other strings verbatim. */
function languageOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const tag = value.trim();
  if (tag === "") return null;
  const match = /^([a-zA-Z]{2})(?:-|_)/.exec(tag);
  const code = match?.[1];
  return code === undefined ? tag : code.toLowerCase();
}

/**
 * image -> URL(s). Accepts a URL string, an ImageObject ({url}), or arrays
 * of either. When a page base is supplied, relative URLs are resolved before
 * the http(s) check; data: URIs and junk are dropped — a broken image must
 * not make a clean recipe ragged, and the fetch step refuses non-http(s)
 * downloads anyway.
 */
export function imageUrlsOf(value: unknown, baseUrl?: string | URL): string[] {
  const urls: string[] = [];
  const visit = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const nested of item) visit(nested);
      return;
    }
    const record = item as Record<string, unknown> | null;
    const candidate =
      typeof item === "string"
        ? item
        : typeof record?.url === "string"
          ? record.url
          : record?.contentUrl;
    if (typeof candidate !== "string") return;
    const resolved = resolveHttpUrl(candidate, baseUrl);
    if (resolved !== null) urls.push(resolved);
  };
  visit(value);
  return urls;
}

function resolveHttpUrl(value: string, baseUrl?: string | URL): string | null {
  try {
    const resolved = new URL(value.trim(), baseUrl);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * ISO-8601 durations ("PT30M", "PT1H30M", "P1DT2H") — parse, don't store:
 * there is no duration field on the recipe yet, but the parser is the
 * tested capability the mapper will use when one lands. Malformed input
 * returns null rather than throwing.
 */
export function parseIsoDuration(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value.trim(),
    );
  if (match === null) return null;
  const [, days, hours, minutes, seconds] = match;
  if (
    days === undefined &&
    hours === undefined &&
    minutes === undefined &&
    seconds === undefined
  ) {
    return null;
  }
  const totalMinutes =
    Number(days ?? 0) * 24 * 60 +
    Number(hours ?? 0) * 60 +
    Number(minutes ?? 0) +
    Number(seconds ?? 0) / 60;
  return totalMinutes;
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
}
