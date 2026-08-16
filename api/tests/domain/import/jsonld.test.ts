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
const cleanNode = (overrides: Record<string, unknown> = {}) => ({
  name: "Test",
  recipeIngredient: ["a", "b"],
  recipeInstructions: "mix",
  ...overrides,
});

const WP_RECIPE_PAGE = `<!doctype html><html><head>
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Recipe",
  name: "Bigos staropolski",
  recipeYield: "4 servings",
  recipeIngredient: ["500 g kapusty kiszonej", "300 g kiełbasy", "1 cebula"],
  recipeInstructions: [
    { "@type": "HowToStep", text: "Poszatkuj kapustę." },
    { "@type": "HowToStep", text: "Podsmaż kiełbasę i cebulę." },
    { "@type": "HowToStep", text: "Duś wszystko razem 2 godziny." },
  ],
  inLanguage: "pl-PL",
  description: "Klasyczny polski bigos.",
  image: [
    "https://img.example.com/bigos-1.jpg",
    "https://img.example.com/bigos-2.jpg",
  ],
})}</script></head></html>`;

describe("recipe structured-data contracts", () => {
  it("extracts and maps a complete Recipe as JSON-safe provenance", () => {
    const found = extractRecipeNode(documentOf(WP_RECIPE_PAGE));
    expect(found?.kind).toBe("jsonld");
    const mapped = mapRecipeNode(found!.node) as MappedRecipeDraft;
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
    expect(JSON.parse(JSON.stringify(mapped))).toEqual(mapped);
  });

  it("tolerates graph, trailing-comma, comment-wrapped, and preceding broken blocks", () => {
    const cases = [
      [
        `<script type="application/ld+json">{"@graph":[{"@type":"WebSite"},{"@type":["BlogPosting","Recipe"],"name":"Graph","recipeIngredient":["a","b"],"recipeInstructions":"mix"}]}</script>`,
        "Graph",
      ],
      [
        `<script type="application/ld+json">{"@type":"Recipe","name":"Trailing","recipeIngredient":["a","b",],"recipeInstructions":["mix",],}</script>`,
        "Trailing",
      ],
      [
        `<script type="application/ld+json"><!--{"@type":"Recipe","name":"Commented","recipeIngredient":["a","b"],"recipeInstructions":"mix"}--></script>`,
        "Commented",
      ],
      [
        `<script type="application/ld+json">{broken</script><script type="application/ld+json">{"@type":"Recipe","name":"Second","recipeIngredient":["a","b"],"recipeInstructions":"mix"}</script>`,
        "Second",
      ],
    ] as const;
    for (const [html, title] of cases) {
      const found = extractRecipeNode(documentOf(html));
      expect(mapRecipeNode(found!.node)?.title, title).toBe(title);
    }
    expect(
      extractRecipeNode(documentOf("<article>plain story</article>")),
    ).toBeNull();
  });

  it("falls back to nested schema.org microdata", () => {
    const html = `<div itemscope itemtype="https://schema.org/Recipe">
      <h1 itemprop="name">Zupa ogórkowa</h1>
      <span itemprop="recipeYield">4 porcje</span>
      <meta itemprop="inLanguage" content="pl">
      <span itemprop="recipeIngredient">ogórki</span>
      <span itemprop="recipeIngredient">bulion</span>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep"><span itemprop="text">Zetrzyj ogórki.</span></div>
      <div itemprop="recipeInstructions" itemscope itemtype="https://schema.org/HowToStep"><span itemprop="text">Zagotuj z bulionem.</span></div>
      <img itemprop="image" src="https://img.example.com/zupa.jpg">
    </div>`;
    const document = documentOf(html);
    const found = extractRecipeNode(document);
    expect(found?.kind).toBe("microdata");
    expect(found?.root).toBe(
      document.querySelector('[itemtype*="schema.org/Recipe"]'),
    );
    expect(findMicrodataRecipe(document)).toEqual(found?.node);
    expect(mapRecipeNode(found!.node)).toMatchObject({
      title: "Zupa ogórkowa",
      servings: 4,
      language: "pl",
      ingredients: ["ogórki", "bulion"],
      steps: ["Zetrzyj ogórki.", "Zagotuj z bulionem."],
      imageUrls: ["https://img.example.com/zupa.jpg"],
    });
  });

  it("normalizes supported instruction shapes in source order", () => {
    expect(mapRecipeNode(cleanNode())?.steps).toEqual(["mix"]);
    expect(
      mapRecipeNode(
        cleanNode({
          recipeInstructions: [
            {
              "@type": "HowToSection",
              itemListElement: [
                { "@type": "HowToStep", text: "First" },
                { "@type": "HowToStep", name: "Second" },
              ],
            },
            { "@type": "HowToStep", text: "Third" },
          ],
        }),
      )?.steps,
    ).toEqual(["First", "Second", "Third"]);
  });

  it("rejects ragged ingredients, unknown instructions, and incomplete recipes", () => {
    const invalid = [
      cleanNode({ recipeIngredient: [{ name: "flour" }, { name: "eggs" }] }),
      cleanNode({ recipeInstructions: [{ "@type": "HowToTip", text: "tip" }] }),
      cleanNode({ name: undefined }),
      cleanNode({ recipeIngredient: ["only one"] }),
      cleanNode({ recipeInstructions: [] }),
    ];
    for (const node of invalid) expect(mapRecipeNode(node)).toBeNull();
  });

  it("normalizes yield and images without making bad image entries fatal", () => {
    const mapped = mapRecipeNode(
      cleanNode({
        recipeYield: 6,
        inLanguage: "en",
        image: [
          { "@type": "ImageObject", url: "https://img.example.com/x.jpg" },
          "not-a-url",
        ],
      }),
    );
    expect(mapped).toMatchObject({ servings: 6, language: "en" });
    expect(mapped?.imageUrls).toEqual(["https://img.example.com/x.jpg"]);
  });

  it("distinguishes body-bearing nodes from metadata-only or malformed values", () => {
    const cases: Array<[unknown, boolean]> = [
      [{ recipeIngredient: ["a"] }, true],
      [{ recipeIngredient: "flour" }, true],
      [{ recipeInstructions: "mix" }, true],
      [{ recipeInstructions: [{ text: "mix" }] }, true],
      [{ name: "Metadata", prepTime: "180M" }, false],
      [{ recipeIngredient: [], recipeInstructions: "   " }, false],
      [null, false],
      ["recipe", false],
    ];
    for (const [node, expected] of cases) {
      expect(hasRecipeBody(node), JSON.stringify(node)).toBe(expected);
    }
  });
});

describe("structured-data scalar parsing", () => {
  it("parses conservative serving counts and rejects prose", () => {
    for (const [input, expected] of [
      ["4 servings", 4],
      ["4-6", 4],
      ["4 to 6 servings", 4],
      ["4 porcje", 4],
      ["Serves 8", 8],
      ["4.5", 4],
      [6, 6],
    ] as const) {
      expect(parseServings(input), String(input)).toBe(expected);
    }
    for (const input of ["", "a few", "do smaku", null, undefined, {}]) {
      expect(parseServings(input), String(input)).toBeNull();
    }
  });

  it("converts ISO durations and rejects malformed values", () => {
    for (const [input, expected] of [
      ["PT30M", 30],
      ["PT1H30M", 90],
      ["PT1H", 60],
      ["P1DT2H", 1560],
      ["PT1M30S", 1.5],
    ] as const) {
      expect(parseIsoDuration(input), input).toBe(expected);
    }
    expect(parseIsoDuration("30 minutes")).toBeNull();
    expect(parseIsoDuration("P")).toBeNull();
    expect(parseIsoDuration(123)).toBeNull();
  });

  it("returns undefined for unrepairable JSON", () => {
    expect(parseLenientJson("{ not json }")).toBeUndefined();
    expect(parseLenientJson("")).toBeUndefined();
  });
});
