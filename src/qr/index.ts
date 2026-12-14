import { performance } from "node:perf_hooks";
import jsQRModule, { type Options as JsQrOptions, type QRCode } from "jsqr";
import sharp from "sharp";
import { clampRegion } from "../preprocess/index.js";
import type {
  QrDecodeOptions,
  QrDecodeOutcome,
  QrDiagnostics,
  QrRegionPassSpec,
  QrResult,
} from "../types.js";
import { parseEmvCoQr } from "./emvco.js";

export { computeCrc16Ccitt, parseEmvCoQr, parseTlv } from "./emvco.js";

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: JsQrOptions,
) => QRCode | null;

const jsQR: JsQrFn =
  typeof jsQRModule === "function"
    ? (jsQRModule as unknown as JsQrFn)
    : (jsQRModule as unknown as { default: JsQrFn }).default;

export const DEFAULT_QR_REGION_PASSES: QrRegionPassSpec[] = [
  {
    name: "lower_half",
    region: { left: 0, top: 0.45, width: 1, height: 0.55, normalized: true },
  },
  {
    name: "lower_right",
    region: { left: 0.45, top: 0.5, width: 0.55, height: 0.5, normalized: true },
  },
  {
    name: "lower_left",
    region: { left: 0, top: 0.5, width: 0.55, height: 0.5, normalized: true },
  },
  {
    name: "center",
    region: { left: 0.15, top: 0.2, width: 0.7, height: 0.6, normalized: true },
  },
];

const DEFAULT_ENHANCED_FALLBACK_PASSES: QrRegionPassSpec[] = [
  {
    name: "lower_half_enhanced",
    region: { left: 0, top: 0.45, width: 1, height: 0.55, normalized: true },
    enhance: true,
    minWidth: 640,
  },
  {
    name: "lower_right_enhanced",
    region: { left: 0.45, top: 0.5, width: 0.55, height: 0.5, normalized: true },
    enhance: true,
    minWidth: 640,
  },
  {
    name: "center_enhanced",
    region: { left: 0.15, top: 0.2, width: 0.7, height: 0.6, normalized: true },
    enhance: true,
    minWidth: 640,
  },
];

interface RawRgbaAttempt {
  payload: string | null;
  width: number;
  height: number;
}

async function decodePipeline(pipeline: sharp.Sharp): Promise<RawRgbaAttempt> {
  const { data, info } = await pipeline
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const clamped = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  const decoded = jsQR(clamped, info.width, info.height, {
    inversionAttempts: "attemptBoth",
  });

  return {
    payload: decoded?.data?.trim() ? decoded.data : null,
    width: info.width,
    height: info.height,
  };
}

function buildPassPipeline(
  sourceBuffer: Buffer,
  imgWidth: number,
  imgHeight: number,
  pass: QrRegionPassSpec,
  maxFullFrameWidth: number,
): sharp.Sharp {
  let pipeline = sharp(sourceBuffer);
  let targetWidth = imgWidth;

  if (pass.region) {
    const box = clampRegion(pass.region, imgWidth, imgHeight);
    pipeline = pipeline.extract(box);
    targetWidth = box.width;
  } else if (maxFullFrameWidth > 0 && imgWidth > maxFullFrameWidth) {
    pipeline = pipeline.resize({
      width: maxFullFrameWidth,
      withoutEnlargement: true,
      fit: "inside",
    });
    targetWidth = maxFullFrameWidth;
  }

  if (pass.minWidth && targetWidth < pass.minWidth && targetWidth > 0) {
    const scaledWidth = Math.min(pass.minWidth, Math.round(targetWidth * 2.5));
    if (scaledWidth > targetWidth) {
      pipeline = pipeline.resize({
        width: scaledWidth,
        fit: "inside",
        kernel: sharp.kernel.lanczos3,
      });
    }
  }

  if (pass.enhance) {
    pipeline = pipeline
      .grayscale()
      .normalize({ lower: 3, upper: 97 })
      .sharpen({ sigma: 0.7, m1: 0.5, m2: 1.0 });
  }

  return pipeline;
}

function buildQrResult(payload: string, matchedPass: string): QrResult {
  const emvco = parseEmvCoQr(payload);
  return {
    rawPayload: payload,
    format: emvco ? "emvco" : "raw",
    emvco,
    matchedPass,
  };
}

/**
 * Runs a configurable multi-pass QR decoding strategy (full frame + targeted slip
 * regions + optional contrast-enhanced fallback) and returns both the decoded QR
 * result and per-pass timing diagnostics.
 */
export async function decodeQrWithDiagnostics(
  primaryBuffer: Buffer,
  options: QrDecodeOptions = {},
): Promise<QrDecodeOutcome> {
  const totalStart = performance.now();
  const strategy = options.strategy ?? "auto";
  const maxFullFrameWidth = options.maxFullFrameWidth ?? 1400;
  const enhanceFallback = options.enhanceFallback ?? true;
  const fallbackBuffers = options.fallbackBuffers ?? [];
  const passesLog: QrDiagnostics["passes"] = [];

  const meta = await sharp(primaryBuffer).metadata();
  const imgWidth = meta.width ?? 0;
  const imgHeight = meta.height ?? 0;

  if (imgWidth === 0 || imgHeight === 0) {
    return {
      result: null,
      diagnostics: {
        attempted: true,
        strategy,
        matchedPass: null,
        passesAttempted: 0,
        totalDurationMs: Math.round((performance.now() - totalStart) * 100) / 100,
        passes: [],
      },
    };
  }

  const passSpecs: QrRegionPassSpec[] = [];
  if (options.passes && options.passes.length > 0) {
    passSpecs.push(...options.passes);
  } else {
    if (strategy === "auto" || strategy === "full_only") {
      passSpecs.push({ name: "full_frame" });
    }
    if ((strategy === "auto" || strategy === "regions_only") && imgWidth >= 60 && imgHeight >= 60) {
      passSpecs.push(...DEFAULT_QR_REGION_PASSES);
      if (enhanceFallback) {
        passSpecs.push(...DEFAULT_ENHANCED_FALLBACK_PASSES);
      }
    }
  }

  for (const pass of passSpecs) {
    const passStart = performance.now();
    try {
      const pipeline = buildPassPipeline(
        primaryBuffer,
        imgWidth,
        imgHeight,
        pass,
        maxFullFrameWidth,
      );
      const attempt = await decodePipeline(pipeline);
      const durationMs = Math.round((performance.now() - passStart) * 100) / 100;
      const matched = attempt.payload !== null;

      passesLog.push({
        name: pass.name,
        width: attempt.width,
        height: attempt.height,
        durationMs,
        matched,
      });

      if (attempt.payload) {
        return {
          result: buildQrResult(attempt.payload, pass.name),
          diagnostics: {
            attempted: true,
            strategy,
            matchedPass: pass.name,
            passesAttempted: passesLog.length,
            totalDurationMs: Math.round((performance.now() - totalStart) * 100) / 100,
            passes: passesLog,
          },
        };
      }
    } catch (err: unknown) {
      const durationMs = Math.round((performance.now() - passStart) * 100) / 100;
      passesLog.push({
        name: pass.name,
        width: 0,
        height: 0,
        durationMs,
        matched: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Try any explicit fallback buffers provided by caller
  for (let i = 0; i < fallbackBuffers.length; i++) {
    const buf = fallbackBuffers[i];
    if (!buf) continue;
    const passName = `fallback_${i + 1}`;
    const passStart = performance.now();
    try {
      const attempt = await decodePipeline(sharp(buf));
      const durationMs = Math.round((performance.now() - passStart) * 100) / 100;
      const matched = attempt.payload !== null;

      passesLog.push({
        name: passName,
        width: attempt.width,
        height: attempt.height,
        durationMs,
        matched,
      });

      if (attempt.payload) {
        return {
          result: buildQrResult(attempt.payload, passName),
          diagnostics: {
            attempted: true,
            strategy,
            matchedPass: passName,
            passesAttempted: passesLog.length,
            totalDurationMs: Math.round((performance.now() - totalStart) * 100) / 100,
            passes: passesLog,
          },
        };
      }
    } catch (err: unknown) {
      const durationMs = Math.round((performance.now() - passStart) * 100) / 100;
      passesLog.push({
        name: passName,
        width: 0,
        height: 0,
        durationMs,
        matched: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    result: null,
    diagnostics: {
      attempted: true,
      strategy,
      matchedPass: null,
      passesAttempted: passesLog.length,
      totalDurationMs: Math.round((performance.now() - totalStart) * 100) / 100,
      passes: passesLog,
    },
  };
}

/**
 * Decodes a QR code from an image buffer (with optional fallback buffers or QrDecodeOptions)
 * and parses EMVCo TLV fields when present.
 */
export async function decodeQrFromImage(
  primaryBuffer: Buffer,
  fallbackOrOptions: Buffer[] | QrDecodeOptions = [],
): Promise<QrResult | null> {
  const options: QrDecodeOptions = Array.isArray(fallbackOrOptions)
    ? { fallbackBuffers: fallbackOrOptions }
    : fallbackOrOptions;

  const { result } = await decodeQrWithDiagnostics(primaryBuffer, options);
  return result;
}
