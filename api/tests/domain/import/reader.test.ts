import { parseHTML } from "linkedom";
import { describe, expect, it } from "vitest";

import {
  extractReaderText,
  extractReaderTextFromDocument,
} from "../../../src/domain/import/reader.js";

/** A story-blog page: nav, sidebar, comments and footer boilerplate around a
 * short personal story + recipe content, NO structured data. */
const STORY_BLOG = `<!doctype html>
<html><head><title>My grandmother's bigos — A Food Blog</title>
<script src="/analytics.js"></script>
<style>.recipe-card { color: red; }</style>
</head>
<body>
<header><nav><a href="/">Home</a><a href="/about">About</a><a href="/shop">Shop</a></nav></header>
<aside class="sidebar">
  <h3>Popular posts</h3><ul><li><a href="/1">Other post</a></li><li><a href="/2">Another</a></li></ul>
  <div class="ad">BUY OUR COOKBOOK NOW — click here for a special deal</div>
</aside>
<main>
<article>
  <h1>My grandmother's bigos</h1>
  <p class="story">My grandmother first made this bigos for me in the winter of 1974...</p>
  <p class="story">She would wake up at dawn, and the whole house smelled of sauerkraut...</p>
  <h2>Ingredients</h2>
  <ul>
    <li>1 kg sauerkraut</li>
    <li>500 g smoked sausage</li>
    <li>2 onions</li>
    <li>dried mushrooms</li>
  </ul>
  <h2>Instructions</h2>
  <ol>
    <li>Chop the sauerkraut finely.</li>
    <li>Fry the sausage and onions.</li>
    <li>Simmer everything together for two hours.</li>
  </ol>
</article>
</main>
<div class="comments"><h3>Comments</h3><p>User123: great recipe!</p><p>User456: thanks, making it tonight!</p></div>
<footer>© 2026 A Food Blog — privacy policy · terms · affiliate disclosure</footer>
</body></html>`;

/** Mirrors themes where Readability chooses the prose column while the
 * unmarked recipe lists live in a sibling under the sparse Recipe scope. */
const SPARSE_RECIPE_PAGE = `<!doctype html>
<html><head><title>Chili sin carne — Jadlonomia</title></head><body>
<article itemscope itemtype="http://schema.org/Recipe">
  <div class="layout"><div class="text-content">
    <h1>Chili sin carne</h1>
    ${`<p>${"To jest długi wstęp o chili, fasoli, pomidorach, przyprawach i gotowaniu. ".repeat(12)}</p>`.repeat(3)}
  </div></div>
  <div id="RecipeCard">
    <h2 itemprop="name">Chili sin carne</h2>
    <ul class="list-unstyled"><li>Czas przygotowania: powyżej godziny <span itemprop="prepTime">180M</span></li></ul>
    <div class="font-bold subtitle">Składniki na 3 porcje:</div>
    <p>1 szklanka czerwonej fasoli<br>2 puszki pomidorów<br>1 cebula</p>
    <div class="font-bold subtitle">Przygotowanie:</div>
    <div><ol><li>Podsmaż cebulę i czosnek.</li><li>Dodaj pomidory i fasolę.</li></ol></div>
  </div>
  <nav><ul><li><a href="/drukuj">Drukuj przepis</a></li><li><a href="/home">Strona główna</a></li></ul></nav>
  <section class="comments"><h2>Komentarze</h2><ul><li>Dodaj więcej soli</li><li>Pyszny przepis</li></ul></section>
  <nav class="pagination"><ol><li><a href="?page=1">Poprzednia strona</a></li><li><a href="?page=2">Następna strona</a></li></ol></nav>
</article>
</body></html>`;

describe("extractReaderText", () => {
  it("produces readable text with the boilerplate stripped (acceptance)", () => {
    const reader = extractReaderText(STORY_BLOG);
    expect(reader).not.toBeNull();
    const text = reader!.textContent;

    // The recipe content survives…
    expect(text).toContain("My grandmother's bigos");
    expect(text).toContain("- 1 kg sauerkraut");
    expect(text).toContain("3. Simmer everything together for two hours.");
    expect(text.match(/1 kg sauerkraut/g)).toHaveLength(1);
    // …and the boilerplate is gone (acceptance: story prose largely
    // stripped — nav, sidebar, ads, comments, footer, scripts, styles).
    expect(text).not.toContain("Home");
    expect(text).not.toContain("Popular posts");
    expect(text).not.toContain("COOKBOOK");
    expect(text).not.toContain("User123");
    expect(text).not.toContain("privacy policy");
    expect(text).not.toContain("analytics");
  });

  it("recovers missing lists from a sparse Recipe DOM scope without mutating the source", () => {
    const { document } = parseHTML(SPARSE_RECIPE_PAGE);
    const recipeRoot = document.querySelector(
      '[itemtype*="schema.org/Recipe"]',
    );
    expect(recipeRoot).not.toBeNull();
    const originalHtml = recipeRoot!.innerHTML;

    const reader = extractReaderTextFromDocument(document, {
      recipeRoot,
    });
    const text = reader!.textContent;

    expect(text).toContain("## Składniki na 3 porcje:");
    expect(text).toContain("- 1 szklanka czerwonej fasoli");
    expect(text).toContain("## Przygotowanie");
    expect(text).toContain("1. Podsmaż cebulę i czosnek.");
    expect(text.match(/1 szklanka czerwonej fasoli/g)).toHaveLength(1);
    expect(text).not.toContain("Drukuj przepis");
    expect(text).not.toContain("Dodaj więcej soli");
    expect(text).not.toContain("Następna strona");
    expect(recipeRoot!.innerHTML).toBe(originalHtml);
  });

  it("recovers recipe-labelled lists without a structured DOM scope", () => {
    const html = SPARSE_RECIPE_PAGE.replace(
      ' itemscope itemtype="http://schema.org/Recipe"',
      "",
    ).replace(/ itemprop="[^"]+"/g, "");

    const reader = extractReaderText(html);

    expect(reader!.textContent).toContain("- 1 szklanka czerwonej fasoli");
    expect(reader!.textContent).toContain("1. Podsmaż cebulę i czosnek.");
    expect(reader!.textContent).not.toContain("Następna strona");
  });

  it("returns null for a page with no parseable article", () => {
    const html = `<!doctype html><html><head><title>Redirecting…</title></head>
      <body><p>Please enable JavaScript to continue.</p></body></html>`;
    expect(extractReaderText(html)).toBeNull();
  });

  it("collapses runs of blank lines", () => {
    const html = `<html><body><article><h1>Title</h1><p>${Array.from({ length: 30 }, (_, i) => `Paragraph number ${i} with a bit of real prose.`).join("</p>\n\n\n<p>")}</p></article></body></html>`;
    const reader = extractReaderText(html);
    expect(reader!.textContent).not.toMatch(/\n{3,}/);
  });
});
