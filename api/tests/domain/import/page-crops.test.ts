import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  cropOriginalImage,
  findCvPhotoRegion,
  isUsablePhotoRegion,
  photoRegionIoU,
  type PhotoRegion,
} from "../../../src/domain/import/page-crops.js";

interface Fixture {
  name: string;
  svg: string;
  expected: PhotoRegion[];
}

const fixtures: Fixture[] = [
  {
    name: "printed page with one photo",
    svg: pageSvg([{ x: 280, y: 180, width: 600, height: 440 }]),
    expected: [{ page: 1, x: 0.175, y: 0.18, w: 0.375, h: 0.44 }],
  },
  {
    name: "printed page with two photos",
    svg: pageSvg([
      { x: 180, y: 170, width: 430, height: 330 },
      { x: 760, y: 500, width: 470, height: 350 },
    ]),
    expected: [
      { page: 1, x: 0.1125, y: 0.17, w: 0.26875, h: 0.33 },
      { page: 1, x: 0.475, y: 0.5, w: 0.29375, h: 0.35 },
    ],
  },
  {
    name: "text-only printed page",
    svg: textOnlySvg(),
    expected: [],
  },
  {
    name: "handwritten card",
    svg: handwrittenSvg(),
    expected: [],
  },
  {
    name: "skewed phone photo of a page",
    svg: pageSvg([{ x: 380, y: 260, width: 620, height: 430 }], true),
    expected: [{ page: 1, x: 0.2375, y: 0.26, w: 0.3875, h: 0.43 }],
  },
];

async function fixtureBytes(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg)).png().toBuffer();
}

describe("scanned page photo regions", () => {
  it.each(fixtures)("detects $name", async (fixture) => {
    const detected = await findCvPhotoRegion(await fixtureBytes(fixture.svg));
    if (fixture.expected.length === 0) {
      expect(detected).toBeNull();
      return;
    }
    expect(detected).not.toBeNull();
    expect(
      Math.max(
        ...fixture.expected.map((expected) =>
          photoRegionIoU(detected!, expected),
        ),
      ),
    ).toBeGreaterThan(0.4);
  });

  it("gates boxes by area, variation, and saturation", async () => {
    const image = await fixtureBytes(fixtures[0]!.svg);
    expect(await isUsablePhotoRegion(image, fixtures[0]!.expected[0]!)).toBe(
      true,
    );
    expect(
      await isUsablePhotoRegion(image, {
        page: 1,
        x: 0.01,
        y: 0.01,
        w: 0.1,
        h: 0.1,
      }),
    ).toBe(false);
    expect(
      await isUsablePhotoRegion(image, {
        page: 1,
        x: 0.025,
        y: 0.025,
        w: 0.95,
        h: 0.95,
      }),
    ).toBe(false);
  });

  it("crops the original at full resolution and pads the accepted box", async () => {
    const original = await sharp(
      Buffer.from(
        pageSvg([
          {
            x: 800,
            y: 600,
            width: 1600,
            height: 1200,
          },
        ]),
      ),
    )
      .resize(4000, 3000)
      .png()
      .toBuffer();
    const crop = await cropOriginalImage(original, {
      page: 1,
      x: 0.2,
      y: 0.2,
      w: 0.4,
      h: 0.4,
    });
    const metadata = await sharp(crop).metadata();
    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBeGreaterThan(1600);
    expect(metadata.height).toBeGreaterThan(1200);
  });
});

function pageSvg(
  photos: Array<{ x: number; y: number; width: number; height: number }>,
  skewed = false,
): string {
  const photoMarkup = photos
    .map(
      ({ x, y, width, height }, index) => `
        <g ${skewed ? `transform="rotate(-3 ${x + width / 2} ${y + height / 2})"` : ""}>
          <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#c33b2e"/>
          <circle cx="${x + width * 0.3}" cy="${y + height * 0.35}" r="${Math.min(width, height) * 0.18}" fill="#f3c52e"/>
          <circle cx="${x + width * 0.7}" cy="${y + height * 0.65}" r="${Math.min(width, height) * 0.2}" fill="#3b78d1"/>
          <rect x="${x + width * 0.12}" y="${y + height * 0.78}" width="${width * 0.7}" height="${height * 0.06}" fill="#6e1f26"/>
          <text x="${x + 12}" y="${y + 28}" font-size="20" fill="#fff">dish ${index + 1}</text>
        </g>`,
    )
    .join("");
  const textMarkup = Array.from({ length: 9 }, (_, index) => {
    const y = 80 + index * 95;
    return `<rect x="70" y="${y}" width="${index % 2 === 0 ? 530 : 430}" height="14" fill="#202020"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000"><rect width="1600" height="1000" fill="#fff"/>${textMarkup}${photoMarkup}</svg>`;
}

function textOnlySvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#fff"/>${Array.from({ length: 20 }, (_, index) => `<rect x="${80 + (index % 2) * 40}" y="${40 + index * 44}" width="${900 - (index % 3) * 120}" height="10" fill="#202020"/>`).join("")}</svg>`;
}

function handwrittenSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#f5e6c9"/><path d="M100 200 C300 80 420 340 600 180 S900 350 1100 160 M120 450 C300 330 480 540 720 410 S980 550 1300 400 M100 700 C320 590 490 780 700 650 S1000 800 1300 620" stroke="#283d83" stroke-width="12" fill="none"/></svg>`;
}
