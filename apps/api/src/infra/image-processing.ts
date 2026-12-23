import sharp from 'sharp';
import { join } from 'node:path';

export const MAX_IMAGE_PIXELS = 40_000_000;

export interface ImageMetadata {
  height: number;
  width: number;
  format: string;
}

export async function readImageMetadata(
  inputPath: string | Buffer,
): Promise<ImageMetadata> {
  const metadata = await sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).metadata();
  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new Error('Image metadata is incomplete');
  }
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new Error('Image pixel limit exceeded');
  }
  return {
    height: metadata.height,
    width: metadata.width,
    format: metadata.format,
  };
}

export async function createImageVariants(
  inputPath: string,
  outputDirectory: string,
): Promise<void> {
  await sharp(inputPath, { limitInputPixels: MAX_IMAGE_PIXELS })
    .resize({
      width: 480,
      height: 480,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toFile(`${outputDirectory}/thumbnail.webp`);
  await sharp(inputPath, { limitInputPixels: MAX_IMAGE_PIXELS })
    .resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 86 })
    .toFile(`${outputDirectory}/medium.webp`);
}

function createWatermarkSvg(
  width: number,
  height: number,
  text: string,
): Buffer {
  const escapedText = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
  const margin = Math.max(8, Math.round(Math.min(width, height) * 0.04));
  const maxFontSize = Math.max(
    6,
    Math.floor((width - margin * 2) / Math.max(1, text.length * 0.7)),
  );
  const fontSize = Math.max(
    6,
    Math.min(48, Math.round(Math.min(width, height) * 0.08), maxFontSize),
  );
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${width - margin}" y="${height - margin}" text-anchor="end" font-family="Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff" stroke="#000" stroke-opacity=".65" stroke-width="${Math.max(1, fontSize / 10)}" paint-order="stroke">${escapedText}</text></svg>`,
  );
}

function dimensionsInside(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxDimension / width, maxDimension / height);
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

export interface ImageExportVariants {
  sourceSize: string;
  medium: string;
  thumbnail: string;
}

export async function createImageExportVariants(
  inputPath: string,
  outputDirectory: string,
  watermarkText?: string,
): Promise<ImageExportVariants> {
  const metadata = await sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).metadata();
  if (!metadata.width || !metadata.height || !metadata.format) {
    throw new Error('Image metadata is incomplete');
  }
  if (metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new Error('Image pixel limit exceeded');
  }
  const rotated =
    metadata.orientation !== undefined &&
    metadata.orientation >= 5 &&
    metadata.orientation <= 8;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  const sourceSizeWatermark = watermarkText
    ? createWatermarkSvg(width, height, watermarkText)
    : undefined;
  const mediumSize = dimensionsInside(width, height, 1600);
  const mediumWatermark = watermarkText
    ? createWatermarkSvg(mediumSize.width, mediumSize.height, watermarkText)
    : undefined;
  const thumbnailSize = dimensionsInside(width, height, 480);
  const thumbnailWatermark = watermarkText
    ? createWatermarkSvg(
        thumbnailSize.width,
        thumbnailSize.height,
        watermarkText,
      )
    : undefined;
  const sourceSize = join(outputDirectory, 'source-size.webp');
  const medium = join(outputDirectory, 'medium.webp');
  const thumbnail = join(outputDirectory, 'thumbnail.webp');

  const source = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  }).rotate();
  if (sourceSizeWatermark) source.composite([{ input: sourceSizeWatermark }]);
  await source.webp({ quality: 90 }).toFile(sourceSize);

  const mediumImage = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .rotate()
    .resize({
      width: 1600,
      height: 1600,
      fit: 'inside',
      withoutEnlargement: true,
    });
  if (mediumWatermark) mediumImage.composite([{ input: mediumWatermark }]);
  await mediumImage.webp({ quality: 86 }).toFile(medium);

  const thumbnailImage = sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .rotate()
    .resize({
      width: 480,
      height: 480,
      fit: 'inside',
      withoutEnlargement: true,
    });
  if (thumbnailWatermark)
    thumbnailImage.composite([{ input: thumbnailWatermark }]);
  await thumbnailImage.webp({ quality: 82 }).toFile(thumbnail);

  return { sourceSize, medium, thumbnail };
}

export async function calculatePerceptualHash(
  inputPath: string | Buffer,
): Promise<string> {
  const { data } = await sharp(inputPath, {
    limitInputPixels: MAX_IMAGE_PIXELS,
  })
    .resize(16, 16, { fit: 'fill' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = 16 * 16;
  const luminance = Array.from({ length: pixels }, (_, index) => {
    const offset = index * 3;
    return (
      data[offset]! * 0.2126 +
      data[offset + 1]! * 0.7152 +
      data[offset + 2]! * 0.0722
    );
  });
  const average = luminance.reduce((sum, value) => sum + value, 0) / pixels;
  let hash = '';
  for (const value of luminance) {
    hash += value >= average ? '1' : '0';
  }
  const averageColor = [0, 1, 2]
    .map((channel) => {
      let total = 0;
      for (let index = 0; index < pixels; index += 1) {
        total += data[index * 3 + channel]!;
      }
      return Math.round(total / pixels)
        .toString(16)
        .padStart(2, '0');
    })
    .join('');
  return BigInt(`0b${hash}`).toString(16).padStart(64, '0') + averageColor;
}

export function isCurrentPerceptualHash(value: string | null): value is string {
  return typeof value === 'string' && /^[0-9a-f]{70}$/i.test(value);
}

export function perceptualSimilarity(left: string, right: string): number {
  if (
    !/^[0-9a-f]{64}(?:[0-9a-f]{6})?$/i.test(left) ||
    !/^[0-9a-f]{64}(?:[0-9a-f]{6})?$/i.test(right) ||
    left.length !== right.length
  )
    return 0;
  const shapeLeft = left.slice(0, 64);
  const shapeRight = right.slice(0, 64);
  let differentBits = 0;
  for (let index = 0; index < 64; index += 1) {
    const difference =
      Number.parseInt(shapeLeft[index]!, 16) ^
      Number.parseInt(shapeRight[index]!, 16);
    differentBits += difference.toString(2).split('1').length - 1;
  }
  const shapeSimilarity = 1 - differentBits / 256;
  if (left.length === 64) return shapeSimilarity;
  const colorSimilarity =
    1 -
    Math.hypot(
      Number.parseInt(left.slice(64, 66), 16) -
        Number.parseInt(right.slice(64, 66), 16),
      Number.parseInt(left.slice(66, 68), 16) -
        Number.parseInt(right.slice(66, 68), 16),
      Number.parseInt(left.slice(68, 70), 16) -
        Number.parseInt(right.slice(68, 70), 16),
    ) /
      Math.sqrt(3 * 255 ** 2);
  return shapeSimilarity * colorSimilarity;
}

const filenameSegmenter = new Intl.Segmenter('zh-CN', {
  granularity: 'word',
});

export function mediaSimilarityMatch(
  sourceName: string,
  candidateName: string,
  sourceHash: string | null,
  candidateHash: string | null,
): { similarity: number; reason: 'perceptual_hash' | 'filename' } | null {
  const similarity =
    sourceHash && candidateHash
      ? perceptualSimilarity(sourceHash, candidateHash)
      : 0;
  if (similarity >= 0.55) return { similarity, reason: 'perceptual_hash' };

  const sourceTokens = new Set(filenameKeywords(sourceName));
  const filenameMatch = filenameKeywords(candidateName).some((token) =>
    sourceTokens.has(token),
  );
  return filenameMatch ? { similarity: 0.5, reason: 'filename' } : null;
}

function filenameKeywords(filename: string): string[] {
  const name = filename
    .replace(/\.[^.]+$/, '')
    .normalize('NFKC')
    .toLocaleLowerCase('zh-CN');
  return Array.from(filenameSegmenter.segment(name))
    .filter(({ isWordLike, segment }) => {
      if (!isWordLike) return false;
      const length = Array.from(segment).length;
      return /\p{Script=Han}/u.test(segment) ? length >= 2 : length >= 3;
    })
    .map(({ segment }) => segment);
}
