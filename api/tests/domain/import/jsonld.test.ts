import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import {
  extractRecipeNode,
  findMicrodataRecipe,
  hasRecipeBody,
  mapRecipeNode,
  parseIsoDuration,
  parseLenientJson,
  parseServings,
  type MappedRecipeDraft,
} from "../../../src/domain/import/jsonld.js";

const documentOf = (html: string) => parseHTML(html).document;

/** A WP Recipe Maker style page — the acceptance corpus's clean case. */
const WP_RECIPE_PAGE = `<!doctype html>
<html><head><title>Bigos</title>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Recipe",
  "name": "Bigos staropolski",
  "recipeYield": "4 servings",
  "recipeIngredient": ["500 g kapusty kiszonej", "300 g kiełbasy", "1 cebula"],
  "recipeInstructions": [
    { "@type": "HowToStep", "text": "Poszatkuj kapustę." },
    { "@type": "HowToStep", "text": "Podsmaż kiełbasę i cebulę." },
    { "@type": "HowToStep", "text": "Duś wszystko razem 2 godziny." }
  ],
  "inLanguage": "pl-PL",
  "description": "Klasyczny polski bigos.",
  "image": ["https://img.example.com/bigos-1.jpg", "https://img.example.com/bigos-2.jpg"],
  "totalTime": "PT2H30M",
  "prepTime": "PT30M"
}
</script>
</head><body><h1>Bigos staropolski</h1></body></html>`;

describe("extractRecipeNode", () => {
  it("finds the Recipe node on a WP Recipe Maker style page (jsonld_clean acceptance)", () => {
    const found = extractRecipeNode(documentOf(WP_RECIPE_PAGE));
    expect(found?.kind).toBe("jsonld");
    const mapped = mapRecipeNode(found!.node);
    expect(mapped).toMatchObject({
      title: "Bigos staropolski",
      servings: 4,
      language: "pl",
      notes: "Klasyczny polski bigos.",
      ingredients: ["500 g kapusty kiszonej", "300 g kiełbasy", "1 cebula"],
      steps: [
        "Poszatkuj kapustę.",
        "Podsmaż kiełbasę i cebulę.",
        "Duś wszystko razem 2 godziny.",
      ],
      imageUrls: [
        "https://img.example.com/bigos-1.jpg",
        "https://img.example.com/bigos-2.jpg",
      ],
    });
  });

  it("walks @graph arrays and @type arrays to the Recipe node", () => {
    const html = `<script type="application/ld+json">{
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", "name": "Example" },
        { "@type": ["BlogPosting", "Recipe"], "name": "From a graph",
          "recipeIngredient": ["a", "b"], "recipeInstructions": "mix" }
      ]
    }</script>`;
    const found = extractRecipeNode(documentOf(html));
    expect(found?.kind).toBe("jsonld");
    expect(mapRecipeNode(found!.node)?.title).toBe("From a graph");
  });

  it("returns null when the page has no structured data (reader_text path)", () => {
    const html = `<html><body><article><h1>Story</h1><p>prose</p></article></body></html>`;
    expect(extractRecipeNode(documentOf(html))).toBeNull();
  });

  it("parses a trailing-comma JSON-LD block instead of crashing (acceptance)", () => {
    const html = `<script type="application/ld+json">{
      "@type": "Recipe",
      "name": "Tralala",
      "recipeIngredient": ["a", "b",],
      "recipeInstructions": ["x", "y",],
    }</script>`;
    const found = extractRecipeNode(documentOf(html));
    expect(found?.kind).toBe("jsonld");
    expect(mapRecipeNode(found!.node)?.title).toBe("Tralala");
  });

  it("unwraps HTML-comment-wrapped JSON-LD blocks", () => {
    const html = `<script type="application/ld+json"><!--
      { "@type": "Recipe", "name": "Commented", "recipeIngredient": ["a", "b"],
        "recipeInstructions": "bake" }
    --></script>`;
    const found = extractRecipeNode(documentOf(html));
    expect(mapRecipeNode(found!.node)?.title).toBe("Commented");
  });

  it("skips broken JSON-LD blocks and keeps looking (degrades, never throws)", () => {
    const html = `<script type="application/ld+json">{ this is not json at all </script>
      <script type="application/ld+json">{ "@type": "Recipe", "name": "Second",
        "recipeIngredient": ["a", "b"], "recipeInstructions": "do" }</script>`;
    const found = extractRecipeNode(documentOf(html));
    expect(mapRecipeNode(found!.node)?.title).toBe("Second");
  });

  it("falls back to microdata when there is no JSON-LD", () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop="name">Zupa ogórkowa</h1>
      <span itemprop="recipeYield">4 porcje</span>
      <meta itemprop="inLanguage" content="pl">
      <ul>
        <li itemprop="recipeIngredient">ogórki kiszone</li>
        <li itemprop="recipeIngredient">śmietana</li>
        <li itemprop="recipeIngredient">bulion</li>
      </ul>
      <ol>
        <li itemprop="recipeInstructions">Zetrzyj ogórki.</li>
        <li itemprop="recipeInstructions">Zagotuj z bulionem.</li>
      </ol>
      <img itemprop="image" src="https://img.example.com/zupa.jpg">
    </div>`;
    const document = documentOf(html);
    const found = extractRecipeNode(document);
    expect(found?.kind).toBe("microdata");
    expect(found?.root).toBe(
      document.querySelector('[itemtype*="schema.org/Recipe"]'),
    );
    const mapped = mapRecipeNode(found!.node);
    expect(mapped).toMatchObject({
      title: "Zupa ogórkowa",
      servings: 4,
      language: "pl",
      ingredients: ["ogórki kiszone", "śmietana", "bulion"],
      steps: ["Zetrzyj ogórki.", "Zagotuj z bulionem."],
      imageUrls: ["https://img.example.com/zupa.jpg"],
    });
  });

  it("maps nested microdata itemscope instructions (HowToStep objects)", () => {
    const html = `<div itemscope itemtype="http://schema.org/Recipe">
      <span itemprop="name">Kotlet</span>
      <span itemprop="recipeIngredient">mięso</span>
      <span itemprop="recipeIngredient">bułka tarta</span>
      <div itemprop="recipeInstructions" itemscope itemtype="http://schema.org/HowToStep">
        <span itemprop="text">Rozbij mięso.</span>
      </div>
      <div itemprop="recipeInstructions" itemscope itemtype="http://schema.org/HowToStep">
        <span itemprop="text">Obtocz w bułce.</span>
      </div>
    </div>`;
    const node = findMicrodataRecipe(documentOf(html));
    const mapped = mapRecipeNode(node!);
    expect(mapped?.steps).toEqual(["Rozbij mięso.", "Obtocz w bułce."]);
  });
});

describe("mapRecipeNode — clean vs ragged classification", () => {
  const cleanNode = (overrides: Record<string, unknown> = {}) => ({
    name: "Test",
    recipeIngredient: ["a", "b"],
    recipeInstructions: "mix",
    ...overrides,
  });

  it("maps a plain-string instructions value", () => {
    const mapped = mapRecipeNode(cleanNode());
    expect(mapped?.steps).toEqual(["mix"]);
  });

  it("flattens HowToSection nesting in source order (acceptance: maps, no crash)", () => {
    const node = cleanNode({
      recipeInstructions: [
        {
          "@type": "HowToSection",
          name: "Ciasto",
          itemListElement: [
            { "@type": "HowToStep", text: "Wymieszaj mąkę." },
            { "@type": "HowToStep", text: "Dodaj jajka." },
          ],
        },
        { "@type": "HowToStep", text: "Piecz 40 minut." },
      ],
    });
    const mapped = mapRecipeNode(node);
    expect(mapped?.steps).toEqual([
      "Wymieszaj mąkę.",
      "Dodaj jajka.",
      "Piecz 40 minut.",
    ]);
  });

  it("uses HowToStep text and falls back to name when text is absent", () => {
    const node = cleanNode({
      recipeInstructions: [
        { "@type": "HowToStep", name: "Rozgrzej piekarnik." },
        { "@type": "HowToStep", text: "Włóż blachę." },
      ],
    });
    expect(mapRecipeNode(node)?.steps).toEqual([
      "Rozgrzej piekarnik.",
      "Włóż blachę.",
    ]);
  });

  it("classifies object ingredients as ragged (T6) — mapper returns null", () => {
    const node = cleanNode({
      recipeIngredient: [
        { name: "mąka", amount: "500g" },
        { name: "jajka", amount: "3" },
      ],
    });
    expect(mapRecipeNode(node)).toBeNull();
  });

  it("classifies unrecognised instruction shapes as ragged, never crashes", () => {
    const node = cleanNode({
      recipeInstructions: [{ "@type": "HowToTip", text: "Uważaj!" }],
    });
    expect(mapRecipeNode(node)).toBeNull();
  });

  it("requires a name", () => {
    const node = cleanNode({ name: undefined });
    expect(mapRecipeNode(node)).toBeNull();
  });

  it("requires >= 2 ingredients", () => {
    expect(
      mapRecipeNode(cleanNode({ recipeIngredient: ["only one"] })),
    ).toBeNull();
  });

  it("requires >= 1 step", () => {
    expect(mapRecipeNode(cleanNode({ recipeInstructions: [] }))).toBeNull();
  });

  it("handles numeric yield and ImageObject images", () => {
    const mapped = mapRecipeNode(
      cleanNode({
        recipeYield: 6,
        image: { "@type": "ImageObject", url: "https://img.example.com/x.jpg" },
        inLanguage: "en",
      }),
    );
    expect(mapped).toMatchObject({ servings: 6, language: "en" });
    expect(mapped?.imageUrls).toEqual(["https://img.example.com/x.jpg"]);
  });

  it("drops non-URL image entries without making the recipe ragged", () => {
    const mapped = mapRecipeNode(
      cleanNode({ image: ["https://img.example.com/ok.jpg", "not-a-url"] }),
    );
    expect(mapped?.imageUrls).toEqual(["https://img.example.com/ok.jpg"]);
  });
});

describe("hasRecipeBody — ragged vs reader-fallback classification", () => {
  it("true when the node has ingredients", () => {
    expect(hasRecipeBody({ name: "X", recipeIngredient: ["a", "b"] })).toBe(
      true,
    );
    expect(hasRecipeBody({ name: "X", recipeIngredient: "mąka" })).toBe(true);
  });

  it("true when the node has instructions (even without ingredients)", () => {
    expect(hasRecipeBody({ name: "X", recipeInstructions: "mix" })).toBe(true);
    expect(
      hasRecipeBody({ name: "X", recipeInstructions: [{ text: "mix" }] }),
    ).toBe(true);
  });

  it("false for a body-less recipe node (name/date only — jadlonomia-style)", () => {
    expect(
      hasRecipeBody({
        name: "Chili sin carne",
        prepTime: "180M",
        datePublished: "2014",
      }),
    ).toBe(false);
  });

  it("false for empty arrays and blank strings", () => {
    expect(hasRecipeBody({ name: "X", recipeIngredient: [] })).toBe(false);
    expect(hasRecipeBody({ name: "X", recipeInstructions: "   " })).toBe(false);
    expect(
      hasRecipeBody({
        name: "X",
        recipeIngredient: [],
        recipeInstructions: [],
      }),
    ).toBe(false);
  });

  it("false for non-objects", () => {
    expect(hasRecipeBody(null)).toBe(false);
    expect(hasRecipeBody("recipe")).toBe(false);
    expect(hasRecipeBody(undefined)).toBe(false);
  });
});

describe("parseServings", () => {
  it.each([
    ["4 servings", 4],
    ["4-6", 4],
    ["4 to 6 servings", 4],
    ["4 porcje", 4],
    ["Serves 8", 8],
    ["4.5", 4],
    [6, 6],
  ] as const)("parses %s -> %s", (input, expected) => {
    expect(parseServings(input)).toBe(expected);
  });

  it.each(["", "a few", "do smaku", null, undefined, {}])(
    "returns null for %s",
    (input) => {
      expect(parseServings(input)).toBeNull();
    },
  );
});

describe("parseIsoDuration (parsed, not stored — no field yet)", () => {
  it.each([
    ["PT30M", 30],
    ["PT1H30M", 90],
    ["PT1H", 60],
    ["P1DT2H", 1560],
    ["PT1M30S", 1.5],
  ] as const)("parses %s -> %s minutes", (input, expected) => {
    expect(parseIsoDuration(input)).toBe(expected);
  });

  it("returns null for malformed durations", () => {
    expect(parseIsoDuration("30 minutes")).toBeNull();
    expect(parseIsoDuration("P")).toBeNull();
    expect(parseIsoDuration(123)).toBeNull();
  });
});

describe("parseLenientJson", () => {
  it("returns undefined for unrepairable garbage", () => {
    expect(parseLenientJson("{ not json }")).toBeUndefined();
    expect(parseLenientJson("")).toBeUndefined();
  });
});

describe("mapped draft is JSON-safe (persisted as jsonb)", () => {
  it("round-trips through JSON.stringify", () => {
    const found = extractRecipeNode(documentOf(WP_RECIPE_PAGE));
    const mapped = mapRecipeNode(found!.node) as MappedRecipeDraft;
    const copy = JSON.parse(JSON.stringify(mapped)) as MappedRecipeDraft;
    expect(copy).toEqual(mapped);
  });
});
