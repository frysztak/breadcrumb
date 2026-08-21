/**
 * Reader-text extraction (breadcrumb-2dn.2, TECH_DESIGN T6): the fallback
 * for pages whose structured recipe data cannot supply a complete body.
 * Readability strips general article boilerplate; a bounded DOM recovery pass
 * restores recipe lists that its article scoring or conditional cleanup drops.
 */

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

/** A page must carry at least this much article text to be "readable" unless
 * recipe-shaped list blocks provide stronger structural evidence. */
const MIN_READER_CHARS = 200;
const HEADING_SELECTOR = "h1,h2,h3,h4,h5,h6";
const LABEL_SELECTOR = `${HEADING_SELECTOR},.subtitle`;
const LIST_SELECTOR = "ul,ol";
const RECOVERABLE_SELECTOR = `${LABEL_SELECTOR},${LIST_SELECTOR},p`;
const BLOCK_SELECTOR = `${LABEL_SELECTOR},p,pre,blockquote,figcaption,ul,ol,table`;

/** Strong negative contexts. Linkedom cannot compute CSS visibility, so these
 * semantic attributes and conventional CMS names are the available signals. */
const EXCLUDED_CONTEXT =
  /(breadcrumb|comment|review|reply|related|recommend|share|social|menu|pagination|pager|newsletter|subscribe|cookie|modal|advert|promo)/i;

/** Used only when no explicit schema.org Recipe scope is available. */
const RECIPE_CONTEXT =
  /(recipe|ingredient|instruction|direction|method|preparation|składnik|przygotowanie|wykonanie|zutaten|zubereitung|ingrédient|préparation|ingrediente|preparación|ingredienti|preparazione)/i;

const EXCLUDED_TAGS = new Set([
  "NAV",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "FORM",
  "MENU",
  "DIALOG",
  "SCRIPT",
  "STYLE",
  "TEMPLATE",
  "NOSCRIPT",
]);

export interface ReaderText {
  /** The article's <h1>/<title>, when readability found one. */
  title: string | null;
  /** Cleaned semantic text: paragraphs plus Markdown-shaped headings/lists. */
  textContent: string;
  /** The Readability-scoped DOM root, for article image discovery. */
  root?: Element;
}

export interface ReaderTextOptions {
  /** The element carrying schema.org Recipe microdata. Even sparse microdata
   * makes this a much stronger content boundary than a generic article root. */
  recipeRoot?: Element | null;
}

interface RecipeListBlock {
  heading: string | null;
  ordered: boolean;
  items: string[];
  fingerprint: string;
}

/** Parse-and-extract convenience for tests and callers without a shared DOM. */
export function extractReaderText(html: string): ReaderText | null {
  const { document } = parseHTML(html);
  return extractReaderTextFromDocument(document);
}

/**
 * Runs Readability on a clone because Readability mutates its input document.
 * Its serializer returns the final article element rather than an HTML string,
 * allowing lists to be detected and rendered from DOM semantics; textContent
 * itself never contains generated bullet or ordered-list markers.
 */
export function extractReaderTextFromDocument(
  document: Document,
  options: ReaderTextOptions = {},
): ReaderText | null {
  const recipeRoot = options.recipeRoot ?? null;
  const originalBlocks = collectRecipeListBlocks(document, recipeRoot);

  const readerDocument = document.cloneNode(true) as Document;
  const parsed = new Readability<Element>(readerDocument, {
    serializer: (node) => node.cloneNode(true) as Element,
  }).parse();
  const readerRoot = parsed?.content ?? null;
  const readerArticle =
    readerRoot === null || readerRoot === undefined
      ? cleanText(parsed?.textContent ?? "")
      : semanticText(readerRoot) || cleanText(parsed?.textContent ?? "");

  // Readability removes NOSCRIPT nodes as boilerplate. Preserve only those
  // nodes from the known recipe/article scope on the returned clone so lazy
  // WordPress images remain discoverable without widening image discovery to
  // the whole document (where sidebars and headers commonly contain logos).
  if (readerRoot !== null && readerRoot !== undefined) {
    const imageScope =
      recipeRoot ??
      document.querySelector("article") ??
      document.querySelector("main");
    if (imageScope !== null) {
      for (const noscript of imageScope.querySelectorAll("noscript")) {
        readerRoot.appendChild(noscript.cloneNode(true));
      }
    }
  }

  const retained =
    readerRoot === null || readerRoot === undefined
      ? new Set<string>()
      : bodyBlockFingerprints(readerRoot);
  const normalizedArticle = normalizeForMatch(readerArticle);
  const missingBlocks = originalBlocks.filter(
    (block) =>
      !retained.has(block.fingerprint) &&
      !block.items.every((item) =>
        normalizedArticle.includes(normalizeForMatch(item)),
      ),
  );

  const article = [readerArticle, ...missingBlocks.map(serializeListBlock)]
    .filter((part) => part !== "")
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (article === "") return null;

  const parsedTitle = cleanText(parsed?.title ?? "");
  const fallbackTitle = titleFromDocument(document, recipeRoot);
  const title = parsedTitle || fallbackTitle || null;
  const textContent = (title === null ? "" : `${title}\n\n`) + article;

  const recipeItemCount = originalBlocks.reduce(
    (total, block) => total + block.items.length,
    0,
  );
  if (textContent.length < MIN_READER_CHARS && recipeItemCount < 2) {
    return null;
  }
  return {
    title,
    textContent,
    root: readerRoot ?? recipeRoot ?? undefined,
  };
}

/** Finds list and <br>-delimited line blocks in source order, preferring an
 * explicit Recipe scope. Generic roots require recipe-labelled context. */
function collectRecipeListBlocks(
  document: Document,
  recipeRoot: Element | null,
): RecipeListBlock[] {
  const roots =
    recipeRoot === null ? genericContentRoots(document) : [recipeRoot];
  const explicitRecipeScope = recipeRoot !== null;
  const unique = new Map<string, RecipeListBlock>();

  for (const root of roots) {
    let heading: string | null = null;
    for (const element of root.querySelectorAll(RECOVERABLE_SELECTOR)) {
      if (element === null) continue;
      if (element.matches(LABEL_SELECTOR)) {
        if (!isExcluded(element, root)) {
          heading = cleanText(element.textContent ?? "") || null;
        }
        continue;
      }
      if (
        element.matches(LIST_SELECTOR) &&
        element.parentElement?.closest(LIST_SELECTOR) !== null
      ) {
        continue;
      }
      if (isExcluded(element, root)) continue;

      const block = element.matches(LIST_SELECTOR)
        ? listBlock(element, heading)
        : lineBlock(element, heading);
      if (block === null) continue;
      const context = `${heading ?? ""} ${contextAttributes(element, root)}`;
      if (!explicitRecipeScope && !RECIPE_CONTEXT.test(context)) continue;
      if (linkDensity(element) > 0.55 && !RECIPE_CONTEXT.test(heading ?? "")) {
        continue;
      }
      if (!unique.has(block.fingerprint)) unique.set(block.fingerprint, block);
    }
  }

  return [...unique.values()];
}

function genericContentRoots(document: Document): Element[] {
  const articles = [...document.querySelectorAll("article")];
  if (articles.length > 0) return articles;
  const mains = [...document.querySelectorAll("main")];
  if (mains.length > 0) return mains;
  return document.body === null ? [] : [document.body];
}

function isExcluded(element: Element, scope: Element): boolean {
  let current: Element | null = element;
  while (current !== null) {
    if (EXCLUDED_TAGS.has(current.tagName)) return true;
    if (
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden") === "true" ||
      current.getAttribute("role") === "navigation" ||
      current.getAttribute("role") === "menu"
    ) {
      return true;
    }
    const itemType = current.getAttribute("itemtype") ?? "";
    if (/(?:Comment|Review)/i.test(itemType)) return true;
    if (current !== scope) {
      const context = [
        current.id,
        current.getAttribute("class") ?? "",
        current.getAttribute("role") ?? "",
        current.getAttribute("aria-label") ?? "",
      ].join(" ");
      if (EXCLUDED_CONTEXT.test(context)) return true;
    }
    if (current === scope) break;
    current = current.parentElement;
  }
  return false;
}

function contextAttributes(element: Element, scope: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current !== null) {
    parts.push(current.id, current.getAttribute("class") ?? "");
    if (current === scope) break;
    current = current.parentElement;
  }
  return parts.join(" ");
}

function listBlock(
  list: Element,
  heading: string | null,
): RecipeListBlock | null {
  const items = [...list.children]
    .filter((child) => child.tagName === "LI")
    .map(directListItemText)
    .filter((item) => item !== "");
  if (items.length === 0) return null;
  const ordered = list.tagName === "OL";
  return {
    heading,
    ordered,
    items,
    fingerprint: listFingerprint(ordered, items),
  };
}

function lineBlock(
  element: Element,
  heading: string | null,
): RecipeListBlock | null {
  const items = breakSeparatedLines(element);
  if (items.length < 2) return null;
  return {
    heading,
    ordered: false,
    items,
    fingerprint: listFingerprint(false, items),
  };
}

function breakSeparatedLines(element: Element): string[] {
  if (element.querySelector("br") === null) return [];
  const clone = element.cloneNode(true) as Element;
  for (const br of clone.querySelectorAll("br")) {
    br.replaceWith(clone.ownerDocument.createTextNode("\n"));
  }
  return (clone.textContent ?? "")
    .split(/\n+/)
    .map(cleanText)
    .filter((line) => line !== "");
}

function directListItemText(item: Element): string {
  const clone = item.cloneNode(true) as Element;
  for (const nested of clone.querySelectorAll(LIST_SELECTOR)) nested.remove();
  return cleanText(clone.textContent ?? "");
}

function listFingerprint(ordered: boolean, items: string[]): string {
  return `${ordered ? "ol" : "ul"}\u001e${items
    .map(normalizeForMatch)
    .join("\u001f")}`;
}

function bodyBlockFingerprints(root: Element): Set<string> {
  const fingerprints = new Set<string>();
  for (const element of root.querySelectorAll(`${LIST_SELECTOR},p`)) {
    if (
      element === null ||
      (element.matches(LIST_SELECTOR) &&
        element.parentElement?.closest(LIST_SELECTOR) !== null)
    ) {
      continue;
    }
    const block = element.matches(LIST_SELECTOR)
      ? listBlock(element, null)
      : lineBlock(element, null);
    if (block !== null) fingerprints.add(block.fingerprint);
  }
  return fingerprints;
}

function serializeListBlock(block: RecipeListBlock): string {
  const lines = block.items.map((item, index) =>
    block.ordered ? `${index + 1}. ${item}` : `- ${item}`,
  );
  return block.heading === null
    ? lines.join("\n")
    : `## ${block.heading}\n${lines.join("\n")}`;
}

/** Semantic DOM-to-text renderer for the final Readability article. */
function semanticText(root: Element): string {
  const blocks: string[] = [];

  const visit = (element: Element): void => {
    const tag = element.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const text = cleanText(element.textContent ?? "");
      if (text !== "") blocks.push(`${"#".repeat(Number(tag[1]))} ${text}`);
      return;
    }
    if (element.matches(".subtitle")) {
      const text = cleanText(element.textContent ?? "");
      if (text !== "") blocks.push(`## ${text}`);
      return;
    }
    if (tag === "UL" || tag === "OL") {
      const list = renderList(element);
      if (list !== "") blocks.push(list);
      return;
    }
    if (tag === "TABLE") {
      for (const row of element.querySelectorAll("tr")) {
        const cells = [...row.querySelectorAll("th,td")]
          .map((cell) => cleanText(cell.textContent ?? ""))
          .filter((cell) => cell !== "");
        if (cells.length > 0) blocks.push(cells.join(" | "));
      }
      return;
    }
    if (tag === "P") {
      const lineItems = breakSeparatedLines(element);
      const text =
        lineItems.length < 2
          ? cleanText(element.textContent ?? "")
          : lineItems.map((line) => `- ${line}`).join("\n");
      if (text !== "") blocks.push(text);
      return;
    }
    if (["PRE", "BLOCKQUOTE", "FIGCAPTION"].includes(tag)) {
      const text = cleanText(element.textContent ?? "");
      if (text !== "") blocks.push(text);
      return;
    }

    const children = [...element.children];
    if (
      children.length === 0 ||
      element.querySelector(BLOCK_SELECTOR) === null
    ) {
      const text = cleanText(element.textContent ?? "");
      if (text !== "") blocks.push(text);
      return;
    }
    for (const child of children) visit(child);
  };

  visit(root);
  return blocks
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function renderList(list: Element, depth = 0): string {
  const lines: string[] = [];
  const ordered = list.tagName === "OL";
  const start = Number.parseInt(list.getAttribute("start") ?? "1", 10);
  let index = Number.isFinite(start) ? start : 1;

  for (const item of [...list.children].filter(
    (child) => child.tagName === "LI",
  )) {
    const value = Number.parseInt(item.getAttribute("value") ?? "", 10);
    if (ordered && Number.isFinite(value)) index = value;
    const text = directListItemText(item);
    if (text !== "") {
      const marker = ordered ? `${index}.` : "-";
      lines.push(`${"  ".repeat(depth)}${marker} ${text}`);
    }
    if (ordered) index += 1;
    for (const nested of [...item.children].filter(
      (child) => child.tagName === "UL" || child.tagName === "OL",
    )) {
      const nestedText = renderList(nested, depth + 1);
      if (nestedText !== "") lines.push(nestedText);
    }
  }
  return lines.join("\n");
}

function linkDensity(element: Element): number {
  const textLength = cleanText(element.textContent ?? "").length;
  if (textLength === 0) return 0;
  let linkedLength = 0;
  for (const anchor of element.querySelectorAll("a")) {
    linkedLength += cleanText(anchor.textContent ?? "").length;
  }
  return linkedLength / textLength;
}

function titleFromDocument(
  document: Document,
  recipeRoot: Element | null,
): string {
  const scoped = recipeRoot?.querySelector('[itemprop~="name"],h1');
  const heading = scoped ?? document.querySelector("h1");
  const headingText = cleanText(heading?.textContent ?? "");
  if (headingText !== "") return headingText;
  return cleanText(document.querySelector("title")?.textContent ?? "");
}

function cleanText(value: string): string {
  return value
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForMatch(value: string): string {
  return cleanText(value).normalize("NFKC").toLocaleLowerCase();
}
