import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import {
  discoverImageCandidates,
  type ImageCandidate,
} from "../../../src/domain/import/images.js";
import { extractReaderTextFromDocument } from "../../../src/domain/import/reader.js";

const documentOf = (html: string) => parseHTML(html).document;
function urls(candidates: ImageCandidate[]): string[] {
  return candidates.map((candidate) => candidate.url);
}

describe("recipe image discovery", () => {
  it("ranks structured data, Open Graph, Twitter, links, then article images", () => {
    const document = documentOf(`
      <head>
        <meta property="og:image" content="/og.jpg">
        <meta property="og:image:width" content="1200">
        <meta property="og:image:height" content="800">
        <meta property="og:image:secure_url" content="https://cdn.test/og.jpg">
        <meta name="twitter:image" content="//cdn.test/twitter.jpg">
        <link rel="image_src" href="/link.jpg">
      </head>
      <body><article><img src="/article.jpg"></article></body>
    `);

    const candidates = discoverImageCandidates(
      document,
      "https://recipes.test/posts/stew",
      {
        imageUrls: ["/jsonld.jpg"],
        contentRoot: document.querySelector("article"),
      },
    );

    expect(urls(candidates)).toEqual([
      "https://recipes.test/jsonld.jpg",
      "https://recipes.test/og.jpg",
      "https://cdn.test/og.jpg",
      "https://cdn.test/twitter.jpg",
      "https://recipes.test/link.jpg",
      "https://recipes.test/article.jpg",
    ]);
    expect(candidates[0]).toMatchObject({ origin: "jsonld" });
    expect(candidates[1]).toMatchObject({
      origin: "og",
      width: 1200,
      height: 800,
    });
    expect(candidates[3]).toMatchObject({ origin: "twitter" });
  });

  it("resolves relative URLs and selects srcset, lazy, picture, and noscript images", () => {
    const document = documentOf(`
      <article>
        <img srcset="/small.jpg 400w, //cdn.test/large.jpg 1200w" src="/fallback.jpg">
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP" data-src="/lazy.jpg">
        <picture><source srcset="/picture-small.jpg 500w, /picture-large.jpg 1000w"><img></picture>
        <noscript>&lt;img data-original="/noscript.jpg"&gt;</noscript>
      </article>
    `);
    const root = document.querySelector("article")!;

    expect(
      urls(
        discoverImageCandidates(document, "https://recipes.test/a/page", {
          contentRoot: root,
        }),
      ),
    ).toEqual([
      "https://cdn.test/large.jpg",
      "https://recipes.test/lazy.jpg",
      "https://recipes.test/picture-large.jpg",
      "https://recipes.test/noscript.jpg",
    ]);
  });

  it("keeps a noscript image in the Readability article scope", () => {
    const document = documentOf(`
      <html><head><title>Recipe</title></head><body><article>
        <h1>Recipe</h1>
        <p>${"A long recipe introduction. ".repeat(30)}</p>
        <h2>Ingredients</h2>
        <ul><li>500 g flour</li><li>2 eggs</li><li>1 cup milk</li></ul>
        <noscript>&lt;img data-src="/lazy-wordpress.jpg"&gt;</noscript>
      </article></body></html>
    `);
    const reader = extractReaderTextFromDocument(document);

    expect(reader?.root).toBeDefined();
    expect(
      urls(
        discoverImageCandidates(document, "https://recipes.test/recipe", {
          contentRoot: reader?.root,
        }),
      ),
    ).toEqual(["https://recipes.test/lazy-wordpress.jpg"]);
  });

  it("rejects junk, declared thumbnails, and images outside the content root", () => {
    const document = documentOf(`
      <aside><img src="/sidebar-food.jpg"></aside>
      <article>
        <img src="/images/logo.jpg" width="1200" height="800">
        <img class="avatar" src="/images/person.jpg" width="1200" height="800">
        <img src="/images/pinterest-badge.jpg" width="1200" height="800">
        <img src="/images/tracking.jpg" width="1" height="1">
        <img src="/images/food.jpg" width="1200" height="800">
      </article>
    `);

    expect(
      urls(
        discoverImageCandidates(document, "https://recipes.test/recipe", {
          contentRoot: document.querySelector("article"),
        }),
      ),
    ).toEqual(["https://recipes.test/images/food.jpg"]);
  });
});
