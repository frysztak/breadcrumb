import { parseHTML } from "linkedom";

/** The extraction source used to rank a page image candidate. */
export type ImageOrigin = "jsonld" | "og" | "twitter" | "link" | "article";

export interface ImageCandidate {
  url: string;
  width?: number;
  height?: number;
  origin: ImageOrigin;
}

export interface DiscoverImageOptions {
  /** Image URLs already extracted from JSON-LD or microdata. */
  imageUrls?: readonly string[];
  /** Explicit alias for callers that want to name the structured-data source. */
  jsonldImageUrls?: readonly string[];
  /** The Readability article root. */
  contentRoot?: Element | null;
  /** Explicit aliases for the two supported content scopes. */
  contentRoots?: readonly Element[];
  articleRoot?: Element | null;
  recipeRoot?: Element | null;
  root?: Element | null;
}

interface ImageChoice {
  raw: string;
  width?: number;
  height?: number;
  /** Dimensions declared on the img/source element itself. */
  declaredWidth?: number;
  declaredHeight?: number;
  className?: string;
}

interface SrcsetChoice {
  raw: string;
  width?: number;
  density?: number;
}

const MIN_DECLARED_DIMENSION = 200;
const JUNK_IMAGE_RE =
  /logo|avatar|sprite|icon|emoji|pixel|gravatar|pinterest|badge/i;

/**
 * Finds image candidates without fetching or consulting a vision model.
 * Structured-data URLs are ranked before document metadata, links, and the
 * scoped article DOM. Every URL is resolved against the final page URL and
 * candidates are deduplicated after resolution.
 */
export function discoverImageCandidates(
  document: Document,
  baseUrl: string | URL,
  opts: DiscoverImageOptions = {},
): ImageCandidate[] {
  const candidates: ImageCandidate[] = [];
  const seenUrls = new Set<string>();

  const add = (candidate: ImageCandidate | null): void => {
    if (candidate === null || seenUrls.has(candidate.url)) return;
    seenUrls.add(candidate.url);
    candidates.push(candidate);
  };

  const structuredUrls = [
    ...(opts.imageUrls ?? []),
    ...(opts.jsonldImageUrls ?? []),
  ];
  for (const raw of structuredUrls) {
    add(makeCandidate({ raw }, baseUrl, "jsonld"));
  }

  for (const choice of openGraphImages(document)) {
    add(makeCandidate(choice, baseUrl, "og"));
  }
  for (const choice of metaImages(document, new Set(["twitter:image"]))) {
    add(makeCandidate(choice, baseUrl, "twitter"));
  }
  for (const link of [...document.querySelectorAll("link")]) {
    const rel = (link.getAttribute("rel") ?? "")
      .split(/\s+/)
      .some((token) => token.toLowerCase() === "image_src");
    if (!rel) continue;
    add(
      makeCandidate({ raw: link.getAttribute("href") ?? "" }, baseUrl, "link"),
    );
  }

  const roots = contentRoots(opts);
  for (const root of roots) {
    const images =
      root.tagName === "IMG" ? [root] : [...root.querySelectorAll("img")];
    for (const image of images) {
      if (isInsideNoscript(image)) continue;
      addFirstImageChoice(add, imageChoices(image), baseUrl);
    }

    // In browsers noscript contents are commonly text, while linkedom may
    // expose the same markup as descendants. Skip the latter above and parse
    // the serialized contents once so both representations work.
    for (const noscript of [...root.querySelectorAll("noscript")]) {
      for (const image of imagesFromNoscript(noscript)) {
        addFirstImageChoice(add, imageChoices(image), baseUrl);
      }
    }
  }

  return candidates;
}

function contentRoots(opts: DiscoverImageOptions): Element[] {
  const roots: Element[] = [];
  const add = (root: Element | null | undefined): void => {
    if (root !== null && root !== undefined && !roots.includes(root)) {
      roots.push(root);
    }
  };
  add(opts.contentRoot);
  for (const root of opts.contentRoots ?? []) add(root);
  add(opts.articleRoot);
  add(opts.recipeRoot);
  add(opts.root);
  return roots;
}

function addFirstImageChoice(
  add: (candidate: ImageCandidate | null) => void,
  choices: ImageChoice[],
  baseUrl: string | URL,
): void {
  for (const choice of choices) {
    const candidate = makeCandidate(choice, baseUrl, "article");
    if (candidate === null) continue;
    add(candidate);
    return;
  }
}

function makeCandidate(
  choice: ImageChoice,
  baseUrl: string | URL,
  origin: ImageOrigin,
): ImageCandidate | null {
  const raw = choice.raw.trim();
  if (raw === "") return null;

  let resolved: URL;
  try {
    resolved = new URL(raw, baseUrl);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    return null;
  }

  const path = decodeUrlPath(resolved.pathname);
  if (JUNK_IMAGE_RE.test(path) || JUNK_IMAGE_RE.test(choice.className ?? "")) {
    return null;
  }
  if (
    isTooSmall(
      choice.width,
      choice.height,
      choice.declaredWidth,
      choice.declaredHeight,
    )
  ) {
    return null;
  }

  const candidate: ImageCandidate = { url: resolved.toString(), origin };
  if (choice.width !== undefined) candidate.width = choice.width;
  if (choice.height !== undefined) candidate.height = choice.height;
  return candidate;
}

function decodeUrlPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function isTooSmall(...dimensions: Array<number | undefined>): boolean {
  return dimensions.some(
    (dimension) =>
      dimension !== undefined && dimension < MIN_DECLARED_DIMENSION,
  );
}

function openGraphImages(document: Document): ImageChoice[] {
  return metaImages(
    document,
    new Set(["og:image", "og:image:secure_url"]),
    true,
  );
}

function metaImages(
  document: Document,
  keys: Set<string>,
  withOgDimensions = false,
): ImageChoice[] {
  const images: ImageChoice[] = [];
  let pendingWidth: number | undefined;
  let pendingHeight: number | undefined;
  let current: ImageChoice | undefined;

  for (const meta of [...document.querySelectorAll("meta")]) {
    const key = metaKey(meta);
    const content = meta.getAttribute("content") ?? "";
    if (withOgDimensions && key === "og:image:width") {
      const width = parseDimension(content);
      if (current === undefined) pendingWidth = width;
      else current.width = width;
      continue;
    }
    if (withOgDimensions && key === "og:image:height") {
      const height = parseDimension(content);
      if (current === undefined) pendingHeight = height;
      else current.height = height;
      continue;
    }
    if (!keys.has(key)) continue;

    current = { raw: content };
    if (withOgDimensions) {
      if (pendingWidth !== undefined) current.width = pendingWidth;
      if (pendingHeight !== undefined) current.height = pendingHeight;
      pendingWidth = undefined;
      pendingHeight = undefined;
    }
    images.push(current);
  }
  return images;
}

function metaKey(meta: Element): string {
  return (meta.getAttribute("property") ?? meta.getAttribute("name") ?? "")
    .trim()
    .toLowerCase();
}

function imageChoices(image: Element): ImageChoice[] {
  const imageWidth = parseDimension(image.getAttribute("width"));
  const imageHeight = parseDimension(image.getAttribute("height"));
  const imageClass = image.getAttribute("class") ?? undefined;
  const choices: ImageChoice[] = [];

  const addScalar = (raw: string | null, className = imageClass): void => {
    if (raw === null) return;
    choices.push({
      raw,
      width: imageWidth,
      height: imageHeight,
      declaredWidth: imageWidth,
      declaredHeight: imageHeight,
      className,
    });
  };
  const addSrcset = (
    raw: string | null,
    width = imageWidth,
    height = imageHeight,
    className = imageClass,
    declaredWidth = imageWidth,
    declaredHeight = imageHeight,
  ): void => {
    if (raw === null) return;
    for (const source of parseSrcset(raw)) {
      choices.push({
        raw: source.raw,
        width: source.width ?? width,
        height,
        declaredWidth,
        declaredHeight,
        className,
      });
    }
  };

  // Prefer the largest declared source, then the normal src attribute.
  addSrcset(image.getAttribute("srcset"));
  addScalar(image.getAttribute("src"));

  addScalar(image.getAttribute("data-src"));
  addScalar(image.getAttribute("data-lazy-src"));
  addScalar(image.getAttribute("data-original"));
  addSrcset(image.getAttribute("data-srcset"));

  let picture = image.parentElement;
  while (picture !== null && picture.tagName !== "PICTURE") {
    picture = picture.parentElement;
  }
  if (picture !== null) {
    for (const source of [...picture.querySelectorAll("source")]) {
      const sourceWidth =
        parseDimension(source.getAttribute("width")) ?? imageWidth;
      const sourceHeight =
        parseDimension(source.getAttribute("height")) ?? imageHeight;
      const sourceClass = [
        imageClass,
        source.getAttribute("class") ?? undefined,
      ]
        .filter((value): value is string => value !== undefined)
        .join(" ");
      addSrcset(
        source.getAttribute("srcset"),
        sourceWidth,
        sourceHeight,
        sourceClass || undefined,
        sourceWidth,
        sourceHeight,
      );
    }
  }

  return choices;
}

function parseSrcset(value: string): SrcsetChoice[] {
  const choices: SrcsetChoice[] = [];
  for (const part of value.split(",")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    const raw = tokens[0];
    if (raw === undefined) continue;
    const descriptor = tokens[1];
    const widthMatch = /^(\d+(?:\.\d+)?)w$/i.exec(descriptor ?? "");
    const densityMatch = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor ?? "");
    choices.push({
      raw,
      width: widthMatch === null ? undefined : Number(widthMatch[1]),
      density: densityMatch === null ? undefined : Number(densityMatch[1]),
    });
  }

  return choices.sort((left, right) => {
    if (left.width !== undefined || right.width !== undefined) {
      return (right.width ?? -Infinity) - (left.width ?? -Infinity);
    }
    return (right.density ?? 0) - (left.density ?? 0);
  });
}

function parseDimension(value: string | null): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?(?:px)?$/i.test(trimmed)) return undefined;
  const dimension = Number.parseFloat(trimmed);
  return Number.isFinite(dimension) ? dimension : undefined;
}

function isInsideNoscript(image: Element): boolean {
  let parent = image.parentElement;
  while (parent !== null) {
    if (parent.tagName === "NOSCRIPT") return true;
    parent = parent.parentElement;
  }
  return false;
}

function imagesFromNoscript(noscript: Element): Element[] {
  const markup = noscript.innerHTML.trim();
  if (markup === "") return [];
  const source = /<img\b/i.test(markup)
    ? markup
    : (noscript.textContent ?? "").trim();
  if (source === "") return [];
  try {
    return [...parseHTML(source).document.querySelectorAll("img")];
  } catch {
    return [];
  }
}
