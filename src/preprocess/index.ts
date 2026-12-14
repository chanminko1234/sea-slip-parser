import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import sharp from "sharp";
import type {
  ImageInput,
  NormalizeConfig,
  PreprocessOptions,
  PreprocessRegion,
  PreprocessResult,
  SharpenConfig,
} from "../types.js";

const DEFAULT_NORMALIZE: Required<NormalizeConfig> = {
  lower: 2,
  upper: 98,
};

const DEFAULT_SHARPEN: Required<SharpenConfig> = {
  sigma: 0.8,
  m1: 0.5,
  m2: 1.0,
};

const DEFAULT_PREPROCESS_OPTIONS = {
  grayscale: true,
  normalize: true as boolean | NormalizeConfig,
  contrast: 1.1,
  sharpen: true as boolean | SharpenConfig,
  denoise: false,
  threshold: false as number | false,
  minWidth: 1000,
  maxUpscaleFactor: 2.5,
  maxWidth: 1800,
  maxHeight: 3600,
  extractQrRegion: true,
  extractHeaderRegion: false,
};

async function resolveInputBuffer(input: ImageInput): Promise<Buffer> {
  if (Buffer.isBuffer(input)) {
    return input;
  }
  if (typeof input === "string" && input.trim().length > 0) {
    return readFile(input);
  }
  throw new TypeError("Image input must be a non-empty Buffer or file path string.");
}

export function clampRegion(
  region: PreprocessRegion,
  imgWidth: number,
  imgHeight: number,
): { left: number; top: number; width: number; height: number } {
  const rawLeft = region.normalized ? Math.round(region.left * imgWidth) : Math.round(region.left);
  const rawTop = region.normalized ? Math.round(region.top * imgHeight) : Math.round(region.top);
  const rawWidth = region.normalized ? Math.round(region.width * imgWidth) : Math.round(region.width);
  const rawHeight = region.normalized ? Math.round(region.height * imgHeight) : Math.round(region.height);

  const left = Math.max(0, Math.min(rawLeft, Math.max(0, imgWidth - 1)));
  const top = Math.max(0, Math.min(rawTop, Math.max(0, imgHeight - 1)));
  const width = Math.max(1, Math.min(rawWidth, imgWidth - left));
  const height = Math.max(1, Math.min(rawHeight, imgHeight - top));

  return { left, top, width, height };
}

interface ResizePlan {
  width: number;
  height: number;
  upscaled: boolean;
  downscaled: boolean;
  scaleFactor: number;
}

function computeResizePlan(
  sourceWidth: number,
  sourceHeight: number,
  opts: {
    targetWidth?: number;
    minWidth: number;
    maxWidth: number;
    maxHeight: number;
    maxUpscaleFactor: number;
  },
): ResizePlan {
  const maxUpscale = Math.max(1, opts.maxUpscaleFactor);
  let desiredScale = 1;

  if (typeof opts.targetWidth === "number" && opts.targetWidth > 0) {
    desiredScale = opts.targetWidth / sourceWidth;
    if (desiredScale > maxUpscale) {
      desiredScale = maxUpscale;
    }
  } else if (opts.minWidth > 0 && sourceWidth < opts.minWidth) {
    desiredScale = Math.min(opts.minWidth / sourceWidth, maxUpscale);
  }

  // Enforce maxWidth and maxHeight ceilings to bound memory & latency
  if (opts.maxWidth > 0 && sourceWidth * desiredScale > opts.maxWidth) {
    desiredScale = Math.min(desiredScale, opts.maxWidth / sourceWidth);
  }
  if (opts.maxHeight > 0 && sourceHeight * desiredScale > opts.maxHeight) {
    desiredScale = Math.min(desiredScale, opts.maxHeight / sourceHeight);
  }

  const width = Math.max(1, Math.round(sourceWidth * desiredScale));
  const height = Math.max(1, Math.round(sourceHeight * desiredScale));
  const actualScale = Number((width / sourceWidth).toFixed(3));

  return {
    width,
    height,
    upscaled: width > sourceWidth,
    downscaled: width < sourceWidth || height < sourceHeight,
    scaleFactor: actualScale,
  };
}

/**
 * Loads an image from a Buffer or file path, normalizes EXIF orientation,
 * scales small/oversized mobile slip screenshots safely, applies script-friendly
 * contrast/normalization/mild sharpening (preserving thin Myanmar & Thai diacritics),
 * and optionally extracts QR and header sub-regions.
 */
export async function preprocessImage(
  input: ImageInput,
  options: PreprocessOptions = {},
): Promise<PreprocessResult> {
  const startedAt = performance.now();
  const opts = { ...DEFAULT_PREPROCESS_OPTIONS, ...options };
  const rawBuffer = await resolveInputBuffer(input);

  // Step 1: Normalize EXIF orientation and convert to PNG for consistent processing
  const orientedBuffer = await sharp(rawBuffer).rotate().png().toBuffer();
  const meta = await sharp(orientedBuffer).metadata();

  const origWidth = meta.width ?? 0;
  const origHeight = meta.height ?? 0;
  if (origWidth === 0 || origHeight === 0) {
    throw new Error("Unable to determine image dimensions during preprocessing.");
  }

  // Step 2: Optional custom crop
  let ocrPipeline = sharp(orientedBuffer);
  let workingWidth = origWidth;
  let workingHeight = origHeight;

  if (opts.cropRegion) {
    const extractBox = clampRegion(opts.cropRegion, origWidth, origHeight);
    ocrPipeline = ocrPipeline.extract(extractBox);
    workingWidth = extractBox.width;
    workingHeight = extractBox.height;
  }

  // Step 3: Safe target / minWidth / maxWidth / maxHeight scaling
  const resizePlan = computeResizePlan(workingWidth, workingHeight, {
    targetWidth: opts.targetWidth,
    minWidth: opts.minWidth,
    maxWidth: opts.maxWidth,
    maxHeight: opts.maxHeight,
    maxUpscaleFactor: opts.maxUpscaleFactor,
  });

  if (resizePlan.upscaled || resizePlan.downscaled) {
    ocrPipeline = ocrPipeline.resize({
      width: resizePlan.width,
      height: resizePlan.height,
      fit: "inside",
      kernel: sharp.kernel.lanczos3,
    });
  }

  // Step 4: Grayscale, mild percentile normalization, gentle contrast & sharpening
  if (opts.grayscale) {
    ocrPipeline = ocrPipeline.grayscale();
  }

  let normalizedApplied = false;
  if (opts.normalize !== false) {
    const normCfg =
      typeof opts.normalize === "object"
        ? { ...DEFAULT_NORMALIZE, ...opts.normalize }
        : DEFAULT_NORMALIZE;
    ocrPipeline = ocrPipeline.normalize({
      lower: normCfg.lower,
      upper: normCfg.upper,
    });
    normalizedApplied = true;
  }

  if (opts.contrast !== 1) {
    const intercept = -(128 * opts.contrast) + 128;
    ocrPipeline = ocrPipeline.linear(opts.contrast, intercept);
  }

  if (opts.denoise) {
    ocrPipeline = ocrPipeline.median(3);
  }

  let sharpenedApplied = false;
  if (opts.sharpen !== false) {
    const sharpenCfg =
      typeof opts.sharpen === "object"
        ? { ...DEFAULT_SHARPEN, ...opts.sharpen }
        : DEFAULT_SHARPEN;
    ocrPipeline = ocrPipeline.sharpen({
      sigma: sharpenCfg.sigma,
      m1: sharpenCfg.m1,
      m2: sharpenCfg.m2,
    });
    sharpenedApplied = true;
  }

  const thresholdApplied = typeof opts.threshold === "number";
  if (typeof opts.threshold === "number") {
    ocrPipeline = ocrPipeline.threshold(opts.threshold);
  }

  if (opts.grayscale) {
    ocrPipeline = ocrPipeline.toColourspace("b-w");
  }

  const { data: buffer, info } = await ocrPipeline.png().toBuffer({ resolveWithObject: true });

  const extractedRegions: string[] = [];
  let qrRegionBuffer: Buffer | undefined;
  let headerRegionBuffer: Buffer | undefined;

  // Step 5: Optional QR region (lower 55% of slip, where QR codes commonly appear)
  if (opts.extractQrRegion && origWidth >= 40 && origHeight >= 40) {
    const qrBox = clampRegion(
      { left: 0, top: 0.45, width: 1, height: 0.55, normalized: true },
      origWidth,
      origHeight,
    );
    qrRegionBuffer = await sharp(orientedBuffer).extract(qrBox).png().toBuffer();
    extractedRegions.push("qr");
  }

  // Step 6: Optional header region (top 25% of slip for provider logos/titles)
  if (opts.extractHeaderRegion && origWidth >= 40 && origHeight >= 40) {
    const headerBox = clampRegion(
      { left: 0, top: 0, width: 1, height: 0.25, normalized: true },
      origWidth,
      origHeight,
    );
    headerRegionBuffer = await sharp(orientedBuffer).extract(headerBox).png().toBuffer();
    extractedRegions.push("header");
  }

  const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;

  return {
    buffer,
    originalBuffer: orientedBuffer,
    width: info.width,
    height: info.height,
    ...(qrRegionBuffer ? { qrRegionBuffer } : {}),
    ...(headerRegionBuffer ? { headerRegionBuffer } : {}),
    diagnostics: {
      originalWidth: origWidth,
      originalHeight: origHeight,
      outputWidth: info.width,
      outputHeight: info.height,
      scaleFactor: resizePlan.scaleFactor,
      upscaled: resizePlan.upscaled,
      downscaled: resizePlan.downscaled,
      grayscale: opts.grayscale,
      normalized: normalizedApplied,
      sharpened: sharpenedApplied,
      denoised: opts.denoise,
      thresholdApplied,
      extractedRegions,
      durationMs,
    },
  };
}
