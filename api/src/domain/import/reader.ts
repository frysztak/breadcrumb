/**
 * Reader-text extraction (breadcrumb-2dn.2, TECH_DESIGN T6): the fallback
 * for pages with NO structured data. @mozilla/readability over a linkedom
 * document strips navigation, sidebars, comments and other boilerplate and
 * returns the article's text — the input for the LLM structure step when
 * jsonld_clean/jsonld_ragged are not available.
 */

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

/** A page must carry at least this much article text to be "readable" — a
 * "Please enable JavaScript" shell or a 404 page is not a recipe source.
 * Pages that reach the reader path have no structured data, so they need
 * real prose to extract from. */
const MIN_READER_CHARS = 200;

export interface ReaderText {
  /** The article's <h1>/<title>, when readability found one. */
  title: string | null;
  /** The cleaned article text (boilerplate stripped, paragraphs intact). */
  textContent: string;
}

/**
 * Runs readability over the page. Returns null when the page has no
 * parseable article (a login wall, a video page, a 404 shell) or the
 * article is too short to extract from — the fetch step maps that to a
 * PermanentError ("the page does not contain a recognisable recipe").
 */
export function extractReaderText(html: string): ReaderText | null {
  const { document } = parseHTML(html);
  return extractReaderTextFromDocument(document);
}

/**
 * Document-based variant for callers that already parsed the DOM (the
 * fetch step parses ONCE and runs JSON-LD/microdata extraction and this on
 * the same document — a second parseHTML of a page up to 10 MB is pure
 * waste).
 */
export function extractReaderTextFromDocument(
  document: Document,
): ReaderText | null {
  const parsed = new Readability(document).parse();
  if (parsed === null) return null;
  const article = (parsed.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
  if (article === "") return null;
  const title = parsed.title?.trim() ?? null;
  const textContent =
    (title === null || title === "" ? "" : `${title}\n\n`) + article;
  if (textContent.length < MIN_READER_CHARS) return null;
  return { title: title === "" ? null : title, textContent };
}
