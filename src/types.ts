import type { z } from "zod";
import type {
  CurrencySchema,
  DocumentTypeSchema,
  KnownProviderSchema,
  ParsedSlipDiagnosticsSchema,
  ParsedSlipSchema,
  PreprocessDiagnosticsSchema,
  QrDiagnosticsSchema,
} from "./schema.js";

export type ImageInput = Buffer | string;

export type KnownProvider = z.infer<typeof KnownProviderSchema>;
export type DocumentType = z.infer<typeof DocumentTypeSchema>;
export type Currency = z.infer<typeof CurrencySchema>;
export type PreprocessDiagnostics = z.infer<typeof PreprocessDiagnosticsSchema>;
export type QrDiagnostics = z.infer<typeof QrDiagnosticsSchema>;
export type ParsedSlipDiagnostics = z.infer<typeof ParsedSlipDiagnosticsSchema>;
export type ParsedSlip = z.infer<typeof ParsedSlipSchema>;

export interface BoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord {
  text: string;
  /** Word-level confidence normalized to 0..1 */
  confidence: number;
  bbox?: BoundingBox;
}

export interface OcrLine {
  text: string;
  /** Line-level confidence normalized to 0..1 */
  confidence: number;
  bbox?: BoundingBox;
  words?: OcrWord[];
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
  words: OcrWord[];
  /** Overall OCR confidence normalized to 0..1 */
  confidence: number;
  engine?: string;
  languages?: string[];
}

export interface OcrEngine {
  readonly name?: string;
  recognize(image: Buffer, langs: string[]): Promise<OcrResult>;
  terminate?(): Promise<void>;
}

export interface PreprocessRegion {
  /** Left offset in pixels (or 0..1 ratio if normalized is true) */
  left: number;
  /** Top offset in pixels (or 0..1 ratio if normalized is true) */
  top: number;
  /** Width in pixels (or 0..1 ratio if normalized is true) */
  width: number;
  /** Height in pixels (or 0..1 ratio if normalized is true) */
  height: number;
  /** If true, coordinates are treated as 0..1 fractions of image dimensions */
  normalized?: boolean;
}

export interface SharpenConfig {
  /** Gaussian sigma (default: 0.8 to preserve thin Myanmar/Thai diacritics) */
  sigma?: number;
  /** Sharpening level for flat areas (default: 0.5) */
  m1?: number;
  /** Sharpening level for jagged areas (default: 1.0) */
  m2?: number;
}

export interface NormalizeConfig {
  /** Lower percentile clip (default: 2) */
  lower?: number;
  /** Upper percentile clip (default: 98) */
  upper?: number;
}

export interface PreprocessOptions {
  /** Convert image to 1-channel grayscale (default: true) */
  grayscale?: boolean;
  /**
   * Adaptive percentile normalization. Mild default `{ lower: 2, upper: 98 }`
   * avoids clipping thin Myanmar/Thai vowels and diacritics.
   */
  normalize?: boolean | NormalizeConfig;
  /** Gentle linear contrast multiplier (default: 1.1) */
  contrast?: number;
  /**
   * Mild sharpening filter (default: `{ sigma: 0.8, m1: 0.5, m2: 1.0 }`).
   * Set to `false` to disable.
   */
  sharpen?: boolean | SharpenConfig;
  /** Optional mild 3x3 median denoise filter (default: false; enable for noisy camera photos) */
  denoise?: boolean;
  /**
   * Optional hard binarization threshold (0..255). Disabled by default (`false`)
   * because hard thresholding can break thin Myanmar (`mya`) and Thai (`tha`) diacritics.
   */
  threshold?: number | false;
  /**
   * Minimum width in pixels for small compressed screenshots (default: 1000).
   * Images narrower than `minWidth` are gently upscaled (capped by `maxUpscaleFactor` and `maxWidth`).
   * Set to `0` to disable upscaling.
   */
  minWidth?: number;
  /**
   * Explicit target width in pixels. When set, scales image width toward `targetWidth`
   * (still bounded by `maxUpscaleFactor` and `maxWidth` / `maxHeight`).
   */
  targetWidth?: number;
  /** Maximum upscale multiplier when applying `minWidth` or `targetWidth` (default: 2.5) */
  maxUpscaleFactor?: number;
  /** Resize down if wider than `maxWidth` while preserving aspect ratio (default: 1800) */
  maxWidth?: number;
  /** Resize down if taller than `maxHeight` to bound memory/latency on long slips (default: 3600) */
  maxHeight?: number;
  /** Optional custom crop region */
  cropRegion?: PreprocessRegion;
  /** Also produce a cropped lower region buffer to assist QR decoding (default: true) */
  extractQrRegion?: boolean;
  /** Also produce a cropped top header region buffer (default: false) */
  extractHeaderRegion?: boolean;
}

export interface PreprocessResult {
  /** Preprocessed PNG buffer ready for OCR */
  buffer: Buffer;
  /** Orientation-normalized original image buffer */
  originalBuffer: Buffer;
  width: number;
  height: number;
  qrRegionBuffer?: Buffer;
  headerRegionBuffer?: Buffer;
  diagnostics: PreprocessDiagnostics;
}

export type QrDecodeStrategy = "auto" | "full_only" | "regions_only";

export interface QrRegionPassSpec {
  /** Human-readable pass name for diagnostics */
  name: string;
  /** Optional crop region; omit to decode the full frame */
  region?: PreprocessRegion;
  /** Apply grayscale + gentle contrast enhancement before decoding */
  enhance?: boolean;
  /** Upscale small cropped QR regions to at least this width */
  minWidth?: number;
}

export interface QrDecodeOptions {
  /**
   * Decoding pass strategy:
   * - `"auto"` (default): full frame first, then targeted slip regions (lower half, lower-right, lower-left, center) + enhanced fallback
   * - `"full_only"`: only decode the full image
   * - `"regions_only"`: skip full frame and decode targeted slip regions only
   */
  strategy?: QrDecodeStrategy;
  /** Optional custom pass sequence overriding the built-in region passes */
  passes?: QrRegionPassSpec[];
  /** Cap full-frame decode width to avoid slow jsqr scans on huge screenshots (default: 1400) */
  maxFullFrameWidth?: number;
  /** Enable contrast-enhanced fallback passes if raw passes fail (default: true) */
  enhanceFallback?: boolean;
  /** Extra pre-extracted fallback buffers to try if built-in passes do not find a QR */
  fallbackBuffers?: Buffer[];
}

export interface EmvCoQrData {
  formatIndicator: string | null;
  initiationMethod: "static" | "dynamic" | null;
  isPromptPay: boolean;
  isThaiSlipVerify: boolean;
  promptPayId: string | null;
  bankCode: string | null;
  transactionRef: string | null;
  merchantName: string | null;
  merchantCity: string | null;
  countryCode: string | null;
  currencyCode: string | null;
  currency: Currency;
  amount: number | null;
  crcValid: boolean;
  rawTags: Record<string, string>;
}

export interface QrResult {
  rawPayload: string;
  format: "emvco" | "raw";
  emvco: EmvCoQrData | null;
  /** Name of the decoding pass that matched (e.g. "full_frame", "lower_right") */
  matchedPass?: string;
}

export interface QrDecodeOutcome {
  result: QrResult | null;
  diagnostics: QrDiagnostics;
}

export interface ParserContext {
  ocr: OcrResult;
  qr: QrResult | null;
  rawText: string;
  normalizedText: string;
}

export type ParsedSlipDraft = Omit<ParsedSlip, "diagnostics">;

export interface ProviderParser {
  readonly name: string;
  /** Higher priority breaks ties when detection scores are equal */
  readonly priority?: number;
  /**
   * Returns a detection score in [0, 1] indicating how strongly this parser
   * matches the OCR text and/or QR payload.
   */
  detect(ctx: ParserContext): number;
  /** Extracts structured payment slip / receipt fields from the context. */
  parse(ctx: ParserContext): ParsedSlipDraft;
}

export interface ParseOptions {
  /** Provider name or "auto" for automatic detection (default: "auto") */
  provider?: "auto" | string;
  /** OCR language codes, e.g. ["eng", "mya", "tha"] */
  langs?: string[];
  /** Image preprocessing configuration */
  preprocess?: PreprocessOptions;
  /** QR decoding pass & fallback configuration */
  qr?: QrDecodeOptions;
  /** Include raw OCR text and diagnostic metadata in output */
  debug?: boolean;
  /** Override the OCR engine for this single call */
  ocrEngine?: OcrEngine;
  /** Skip QR decoding step (default: false) */
  skipQr?: boolean;
}

export interface ParserConfig {
  ocrEngine?: OcrEngine;
  defaultLangs?: string[];
  defaultPreprocess?: PreprocessOptions;
  defaultQr?: QrDecodeOptions;
  customParsers?: ProviderParser[];
}

export interface BatchItemSuccess {
  index: number;
  input: ImageInput;
  ok: true;
  result: ParsedSlip;
  durationMs: number;
}

export interface BatchItemFailure {
  index: number;
  input: ImageInput;
  ok: false;
  error: string;
  durationMs: number;
}

export type BatchItemResult = BatchItemSuccess | BatchItemFailure;

export interface BatchProgressEvent {
  completed: number;
  total: number;
  index: number;
  item: BatchItemResult;
}

export interface BatchParseOptions extends ParseOptions {
  /** Maximum number of images processed concurrently (default: 2) */
  concurrency?: number;
  /** Optional callback invoked as each image finishes */
  onProgress?: (event: BatchProgressEvent) => void;
}
