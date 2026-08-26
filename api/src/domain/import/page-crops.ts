import sharp from "../../sharp.js";

/** A VLM photo box in prepared-image coordinates, normalised to 0..1. */
export interface PhotoRegion {
  /** One-based page number in the vision request. */
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PreparedPageStats {
  width: number;
  height: number;
  meanSaturation: number;
}

interface PixelBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface BlockScore {
  saturation: number;
  saturatedFraction: number;
  variance: number;
  score: number;
}

/** The derivative purpose for full-resolution dish-photo crops. */
export const PAGE_CROP_PURPOSE = "page-crop";
/** A crop keeps a little surrounding context so VLM box imprecision is not
 * visible in the gallery. */
export const PAGE_CROP_PADDING = 0.03;
/** Gate values are deliberately conservative: a false positive is worse than
 * keeping the source page in the gallery. */
export const PHOTO_REGION_MIN_AREA = 0.05;
export const PHOTO_REGION_MAX_AREA = 0.9;
export const PHOTO_REGION_MIN_STDDEV = 8;
/** The crop must be more colourful than the page it came from. */
export const PHOTO_REGION_MIN_SATURATION_DELTA = 0;
/** CV works on a small, fixed-size representation. */
export const CV_LONG_EDGE = 600;
export const CV_GRID_SIZE = 16;
export const CV_MIN_COMPONENT_CELLS = 2;

/** Stable cache slot for one page/region. `purpose` remains exactly
 * "page-crop" so all page crops are queryable together. */
export function pageCropVariant(page: number, region: number): string {
  return `page-${page}-region-${region}`;
}

/**
 * Reads the dimensions and page-wide mean saturation from the prepared image.
 * The prepared image has already had EXIF orientation applied by the caller.
 */
export async function inspectPreparedPage(
  input: Buffer,
): Promise<PreparedPageStats> {
  const metadata = await sharp(input, {
    failOn: "none",
    autoOrient: false,
  }).metadata();
  if (metadata.width === undefined || metadata.height === undefined) {
    throw new Error("page crop: prepared image has no dimensions");
  }
  return {
    width: metadata.width,
    height: metadata.height,
    meanSaturation: await meanSaturation(input),
  };
}

/**
 * Deterministic VLM-box gate. A box is usable only when it covers a sensible
 * fraction of the page, contains enough pixel variation to be a photograph,
 * and is more saturated than the page around it.
 */
export async function isUsablePhotoRegion(
  input: Buffer,
  region: PhotoRegion,
  pageStats?: PreparedPageStats,
): Promise<boolean> {
  if (!isValidPhotoRegion(region)) return false;
  const stats = pageStats ?? (await inspectPreparedPage(input));
  const bounds = boundsForRegion(region, stats.width, stats.height);
  if (bounds === null) return false;

  const cropStats = await sharp(input, {
    failOn: "none",
    autoOrient: false,
  })
    .extract(bounds)
    .removeAlpha()
    .stats();
  const standardDeviation = Math.max(
    ...cropStats.channels.map((channel) => channel.stdev),
  );
  if (standardDeviation < PHOTO_REGION_MIN_STDDEV) return false;

  const cropSaturation = await meanSaturation(input, bounds);
  return (
    cropSaturation > stats.meanSaturation + PHOTO_REGION_MIN_SATURATION_DELTA
  );
}

/**
 * Model-free fallback for pages where no VLM box survives the gate. It scores
 * a 16x16 grid by colour saturation plus local luminance variance, then turns
 * the largest connected high-scoring component into one normalised rectangle.
 */
export async function findCvPhotoRegion(
  input: Buffer,
  page = 1,
): Promise<PhotoRegion | null> {
  const { data, info } = await sharp(input, {
    failOn: "none",
    autoOrient: false,
  })
    .resize({
      width: CV_LONG_EDGE,
      height: CV_LONG_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels;
  if (channels < 3 || info.width < 16 || info.height < 16) return null;

  const blocks: BlockScore[][] = [];
  let pageSaturation = 0;
  let pagePixels = 0;
  for (let blockY = 0; blockY < CV_GRID_SIZE; blockY += 1) {
    const row: BlockScore[] = [];
    for (let blockX = 0; blockX < CV_GRID_SIZE; blockX += 1) {
      const x0 = Math.floor((blockX * info.width) / CV_GRID_SIZE);
      const x1 = Math.max(
        x0 + 1,
        Math.ceil(((blockX + 1) * info.width) / CV_GRID_SIZE),
      );
      const y0 = Math.floor((blockY * info.height) / CV_GRID_SIZE);
      const y1 = Math.max(
        y0 + 1,
        Math.ceil(((blockY + 1) * info.height) / CV_GRID_SIZE),
      );
      let saturationTotal = 0;
      let saturatedPixels = 0;
      let luminanceTotal = 0;
      let luminanceSquaredTotal = 0;
      let count = 0;
      for (let y = y0; y < Math.min(y1, info.height); y += 1) {
        for (let x = x0; x < Math.min(x1, info.width); x += 1) {
          const offset = (y * info.width + x) * channels;
          const red = data[offset]! / 255;
          const green = data[offset + 1]! / 255;
          const blue = data[offset + 2]! / 255;
          const saturation = pixelSaturation(red, green, blue);
          const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          saturationTotal += saturation;
          if (saturation >= 0.12) saturatedPixels += 1;
          luminanceTotal += luminance;
          luminanceSquaredTotal += luminance * luminance;
          count += 1;
        }
      }
      const saturation = count === 0 ? 0 : saturationTotal / count;
      const saturatedFraction = count === 0 ? 0 : saturatedPixels / count;
      const luminanceMean = count === 0 ? 0 : luminanceTotal / count;
      const variance = Math.max(
        0,
        (count === 0 ? 0 : luminanceSquaredTotal / count) -
          luminanceMean * luminanceMean,
      );
      pageSaturation += saturationTotal;
      pagePixels += count;
      row.push({
        saturation,
        saturatedFraction,
        variance,
        // Variance helps textured food photos win over a flat coloured page,
        // while saturation is still required below so handwriting does not
        // become a photo candidate merely because its ink has sharp edges.
        score: saturation + Math.sqrt(variance) * 0.35,
      });
    }
    blocks.push(row);
  }

  const meanSaturation = pagePixels === 0 ? 0 : pageSaturation / pagePixels;
  const saturationFloor = Math.max(0.08, meanSaturation + 0.025);
  const scores = blocks.flatMap((row) => row.map((block) => block.score));
  const meanScore =
    scores.reduce((sum, score) => sum + score, 0) / scores.length;
  const scoreFloor = Math.max(0.12, meanScore + 0.04);
  const active = blocks.map((row) =>
    row.map(
      (block) =>
        block.saturation >= Math.max(0.18, saturationFloor) &&
        block.saturatedFraction >= 0.2 &&
        block.score >= scoreFloor,
    ),
  );

  const components: Array<Array<[number, number]>> = [];
  const visited = active.map((row) => row.map(() => false));
  for (let y = 0; y < CV_GRID_SIZE; y += 1) {
    for (let x = 0; x < CV_GRID_SIZE; x += 1) {
      if (!active[y]![x] || visited[y]![x]) continue;
      const component: Array<[number, number]> = [];
      const queue: Array<[number, number]> = [[x, y]];
      visited[y]![x] = true;
      while (queue.length > 0) {
        const [currentX, currentY] = queue.shift()!;
        component.push([currentX, currentY]);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nextX = currentX + dx;
            const nextY = currentY + dy;
            if (
              nextX < 0 ||
              nextX >= CV_GRID_SIZE ||
              nextY < 0 ||
              nextY >= CV_GRID_SIZE ||
              visited[nextY]![nextX] ||
              !active[nextY]![nextX]
            ) {
              continue;
            }
            visited[nextY]![nextX] = true;
            queue.push([nextX, nextY]);
          }
        }
      }
      if (component.length >= CV_MIN_COMPONENT_CELLS) {
        const minX = Math.min(...component.map(([cellX]) => cellX));
        const maxX = Math.max(...component.map(([cellX]) => cellX));
        const minY = Math.min(...component.map(([, cellY]) => cellY));
        const maxY = Math.max(...component.map(([, cellY]) => cellY));
        const boxCellCount = (maxX + 1 - minX) * (maxY + 1 - minY);
        // Thin pen strokes can be saturated and connected across a card, but
        // they do not fill a photographic component's rectangle.
        if (component.length / boxCellCount >= 0.7) {
          components.push(component);
        }
      }
    }
  }

  const largest = components.sort((a, b) => b.length - a.length)[0];
  if (largest === undefined) return null;
  const minX = Math.min(...largest.map(([x]) => x));
  const maxX = Math.max(...largest.map(([x]) => x));
  const minY = Math.min(...largest.map(([, y]) => y));
  const maxY = Math.max(...largest.map(([, y]) => y));
  const region: PhotoRegion = {
    page,
    x: minX / CV_GRID_SIZE,
    y: minY / CV_GRID_SIZE,
    w: (maxX + 1 - minX) / CV_GRID_SIZE,
    h: (maxY + 1 - minY) / CV_GRID_SIZE,
  };
  return isValidPhotoRegion(region) ? region : null;
}

/** Crops an accepted region from the full-resolution, EXIF-oriented source. */
export async function cropOriginalImage(
  input: Buffer,
  region: PhotoRegion,
): Promise<Buffer> {
  const oriented = await sharp(input, {
    failOn: "none",
    autoOrient: false,
  })
    .rotate()
    .toBuffer();
  const metadata = await sharp(oriented, {
    failOn: "none",
    autoOrient: false,
  }).metadata();
  if (metadata.width === undefined || metadata.height === undefined) {
    throw new Error("page crop: original image has no dimensions");
  }

  const padded: PhotoRegion = {
    ...region,
    x: Math.max(0, region.x - region.w * PAGE_CROP_PADDING),
    y: Math.max(0, region.y - region.h * PAGE_CROP_PADDING),
    w:
      Math.min(1, region.x + region.w * (1 + PAGE_CROP_PADDING)) -
      Math.max(0, region.x - region.w * PAGE_CROP_PADDING),
    h:
      Math.min(1, region.y + region.h * (1 + PAGE_CROP_PADDING)) -
      Math.max(0, region.y - region.h * PAGE_CROP_PADDING),
  };
  const bounds = boundsForRegion(padded, metadata.width, metadata.height);
  if (bounds === null) throw new Error("page crop: region has no pixels");

  return sharp(oriented, { failOn: "none", autoOrient: false })
    .extract(bounds)
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export function isValidPhotoRegion(region: PhotoRegion): boolean {
  return (
    Number.isInteger(region.page) &&
    region.page >= 1 &&
    Number.isFinite(region.x) &&
    Number.isFinite(region.y) &&
    Number.isFinite(region.w) &&
    Number.isFinite(region.h) &&
    region.x >= 0 &&
    region.y >= 0 &&
    region.w > 0 &&
    region.h > 0 &&
    region.x + region.w <= 1 &&
    region.y + region.h <= 1 &&
    region.w * region.h >= PHOTO_REGION_MIN_AREA &&
    region.w * region.h <= PHOTO_REGION_MAX_AREA
  );
}

/** IoU helper used by the scan-fixture tests and useful for future evaluation. */
export function photoRegionIoU(
  left: Pick<PhotoRegion, "x" | "y" | "w" | "h">,
  right: Pick<PhotoRegion, "x" | "y" | "w" | "h">,
): number {
  const intersectionLeft = Math.max(left.x, right.x);
  const intersectionTop = Math.max(left.y, right.y);
  const intersectionRight = Math.min(left.x + left.w, right.x + right.w);
  const intersectionBottom = Math.min(left.y + left.h, right.y + right.h);
  const intersection =
    Math.max(0, intersectionRight - intersectionLeft) *
    Math.max(0, intersectionBottom - intersectionTop);
  const union = left.w * left.h + right.w * right.h - intersection;
  return union === 0 ? 0 : intersection / union;
}

function boundsForRegion(
  region: PhotoRegion,
  width: number,
  height: number,
): PixelBounds | null {
  const left = Math.max(0, Math.floor(region.x * width));
  const top = Math.max(0, Math.floor(region.y * height));
  const right = Math.min(width, Math.ceil((region.x + region.w) * width));
  const bottom = Math.min(height, Math.ceil((region.y + region.h) * height));
  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

async function meanSaturation(
  input: Buffer,
  bounds?: PixelBounds,
): Promise<number> {
  let pipeline = sharp(input, { failOn: "none", autoOrient: false });
  if (bounds !== undefined) pipeline = pipeline.extract(bounds);
  const { data, info } = await pipeline
    .resize({
      width: 128,
      height: 128,
      fit: "inside",
      withoutEnlargement: true,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels < 3 || data.length === 0) return 0;

  let total = 0;
  let pixels = 0;
  for (let offset = 0; offset + 2 < data.length; offset += info.channels) {
    total += pixelSaturation(
      data[offset]! / 255,
      data[offset + 1]! / 255,
      data[offset + 2]! / 255,
    );
    pixels += 1;
  }
  return pixels === 0 ? 0 : total / pixels;
}

function pixelSaturation(red: number, green: number, blue: number): number {
  const max = Math.max(red, green, blue);
  if (max === 0) return 0;
  return (max - Math.min(red, green, blue)) / max;
}
