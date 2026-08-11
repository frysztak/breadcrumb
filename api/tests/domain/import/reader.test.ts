import { describe, expect, it } from "vitest";

import { extractReaderText } from "../../../src/domain/import/reader.js";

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

describe("extractReaderText", () => {
  it("produces readable text with the boilerplate stripped (acceptance)", () => {
    const reader = extractReaderText(STORY_BLOG);
    expect(reader).not.toBeNull();
    const text = reader!.textContent;

    // The recipe content survives…
    expect(text).toContain("My grandmother's bigos");
    expect(text).toContain("1 kg sauerkraut");
    expect(text).toContain("Simmer everything together for two hours.");
    // …and the boilerplate is gone (acceptance: story prose largely
    // stripped — nav, sidebar, ads, comments, footer, scripts, styles).
    expect(text).not.toContain("Home");
    expect(text).not.toContain("Popular posts");
    expect(text).not.toContain("COOKBOOK");
    expect(text).not.toContain("User123");
    expect(text).not.toContain("privacy policy");
    expect(text).not.toContain("analytics");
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
