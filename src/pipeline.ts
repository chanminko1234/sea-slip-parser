import { performance } from "node:perf_hooks";
import { TesseractJsEngine } from "./ocr/tesseract.js";
import { defaultRegistry, normalizeOcrText, type ParserRegistry } from "./parsers/index.js";
import { preprocessImage } from "./preprocess/index.js";
import { decodeQrWithDiagnostics } from "./qr/index.js";
import { validateParsedSlip } from "./schema.js";
import type {
  BatchItemResult,
  BatchParseOptions,
  ImageInput,
  OcrEngine,
  OcrResult,
  ParsedSlip,
  ParseOptions,
  ParserConfig,
  ParserContext,
  PreprocessDiagnostics,
  PreprocessOptions,
  ProviderParser,
  QrDecodeOptions,
  QrDiagnostics,
  QrResult,
} from "./types.js";

const DEFAULT_LANGS = ["eng"];

export interface PipelineRuntimeDiagnostics {
  processingTimeMs?: number;
  ocrDurationMs?: number;
  preprocess?: PreprocessDiagnostics;
  qr?: QrDiagnostics;
}

export class SlipParser {
  private readonly ocrEngine: OcrEngine;
  private readonly defaultLangs: string[];
  private readonly defaultPreprocess: PreprocessOptions;
  private readonly defaultQr: QrDecodeOptions;
  private readonly registry: ParserRegistry;

  constructor(config: ParserConfig = {}, registry?: ParserRegistry) {
    this.ocrEngine = config.ocrEngine ?? new TesseractJsEngine();
    this.defaultLangs = config.defaultLangs ?? DEFAULT_LANGS;
    this.defaultPreprocess = config.defaultPreprocess ?? {};
    this.defaultQr = config.defaultQr ?? {};
    this.registry = registry ?? defaultRegistry.clone(config.customParsers ?? []);
  }

  public registerParser(parser: ProviderParser): void {
    this.registry.register(parser);
  }

  public listParsers(): string[] {
    return this.registry.list().map((p) => p.name);
  }

  /**
   * Parses structured slip data directly from an already-computed OcrResult and optional QrResult.
   * Useful for custom OCR pipelines and deterministic unit testing.
   */
  public parseFromContext(
    ocr: OcrResult,
    qr: QrResult | null = null,
    options: Pick<ParseOptions, "provider" | "debug"> = {},
    runtimeDiagnostics?: PipelineRuntimeDiagnostics,
  ): ParsedSlip {
    const ctx: ParserContext = {
      ocr,
      qr,
      rawText: ocr.text,
      normalizedText: normalizeOcrText(ocr.text),
    };

    const requestedProvider = options.provider ?? "auto";
    let selectedParser: ProviderParser;
    let detectedScore = 1;

    if (requestedProvider === "auto") {
      const match = this.registry.detect(ctx);
      selectedParser = match.parser;
      detectedScore = match.score;
    } else {
      const found = this.registry.get(requestedProvider);
      if (!found) {
        const available = [...this.listParsers(), "unknown"].join(", ");
        throw new Error(
          `Unknown provider "${requestedProvider}". Available providers: ${available}`,
        );
      }
      selectedParser = found;
      detectedScore = Math.max(0, Math.min(1, found.detect(ctx)));
    }

    const draft = selectedParser.parse(ctx);

    const payload: Record<string, unknown> = {
      ...draft,
    };

    if (options.debug) {
      payload["diagnostics"] = {
        rawText: ocr.text,
        ocrConfidence: ocr.confidence,
        detectedProviderScore: detectedScore,
        ...(ocr.engine ? { ocrEngine: ocr.engine } : {}),
        ...(ocr.languages ? { languages: ocr.languages } : {}),
        ...(runtimeDiagnostics?.processingTimeMs !== undefined
          ? { processingTimeMs: runtimeDiagnostics.processingTimeMs }
          : {}),
        ...(runtimeDiagnostics?.ocrDurationMs !== undefined
          ? { ocrDurationMs: runtimeDiagnostics.ocrDurationMs }
          : {}),
        ...(runtimeDiagnostics?.preprocess ? { preprocess: runtimeDiagnostics.preprocess } : {}),
        ...(runtimeDiagnostics?.qr ? { qr: runtimeDiagnostics.qr } : {}),
        qrFormat: qr?.format ?? null,
        emvco: qr?.emvco
          ? {
              isPromptPay: qr.emvco.isPromptPay,
              isThaiSlipVerify: qr.emvco.isThaiSlipVerify,
              promptPayId: qr.emvco.promptPayId,
              bankCode: qr.emvco.bankCode,
              transactionRef: qr.emvco.transactionRef,
              merchantName: qr.emvco.merchantName,
              countryCode: qr.emvco.countryCode,
              currency: qr.emvco.currency,
              amount: qr.emvco.amount,
              crcValid: qr.emvco.crcValid,
            }
          : null,
      };
    }

    return validateParsedSlip(payload);
  }

  /**
   * Executes the full offline pipeline:
   * 1. Preprocess image (EXIF normalize, safe scaling, grayscale, contrast, mild sharpen)
   * 2. Multi-pass QR code decode & EMVCo parsing (unless skipQr is true)
   * 3. Run local OCR via configured OcrEngine
   * 4. Detect provider & extract structured fields
   * 5. Strictly validate output against ParsedSlipSchema
   */
  public async parseSlip(input: ImageInput, options: ParseOptions = {}): Promise<ParsedSlip> {
    const startedAt = performance.now();
    const preprocessOpts: PreprocessOptions = {
      ...this.defaultPreprocess,
      ...options.preprocess,
    };

    const preprocessed = await preprocessImage(input, preprocessOpts);

    let qr: QrResult | null = null;
    let qrDiagnostics: QrDiagnostics;

    if (options.skipQr) {
      qrDiagnostics = {
        attempted: false,
        strategy: "skipped",
        matchedPass: null,
        passesAttempted: 0,
        totalDurationMs: 0,
        passes: [],
      };
    } else {
      const mergedQrOpts: QrDecodeOptions = {
        ...this.defaultQr,
        ...options.qr,
      };
      const fallbackBuffers: Buffer[] = [...(mergedQrOpts.fallbackBuffers ?? [])];
      if (preprocessed.qrRegionBuffer) {
        fallbackBuffers.push(preprocessed.qrRegionBuffer);
      }
      fallbackBuffers.push(preprocessed.buffer);

      const qrOutcome = await decodeQrWithDiagnostics(preprocessed.originalBuffer, {
        ...mergedQrOpts,
        fallbackBuffers,
      });
      qr = qrOutcome.result;
      qrDiagnostics = qrOutcome.diagnostics;
    }

    const engine = options.ocrEngine ?? this.ocrEngine;
    const langs = options.langs ?? this.defaultLangs;
    const ocrStartedAt = performance.now();
    const ocr = await engine.recognize(preprocessed.buffer, langs);
    const ocrDurationMs = Math.round((performance.now() - ocrStartedAt) * 100) / 100;

    const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return this.parseFromContext(ocr, qr, options, {
      processingTimeMs: elapsedMs,
      ocrDurationMs,
      preprocess: preprocessed.diagnostics,
      qr: qrDiagnostics,
    });
  }

  /**
   * Parses multiple slip/receipt images with bounded concurrency, per-item error
   * isolation, and optional progress reporting while preserving input order.
   */
  public async parseBatch(
    inputs: readonly ImageInput[],
    options: BatchParseOptions = {},
  ): Promise<BatchItemResult[]> {
    const total = inputs.length;
    if (total === 0) {
      return [];
    }

    const { concurrency = 2, onProgress, ...parseOptions } = options;
    const workerCount = Math.min(total, Math.max(1, Math.floor(concurrency)));
    const results = new Array<BatchItemResult>(total);

    let nextIndex = 0;
    let completed = 0;

    const runWorker = async (): Promise<void> => {
      while (true) {
        const currentIndex = nextIndex;
        if (currentIndex >= total) break;
        nextIndex++;

        const input = inputs[currentIndex]!;
        const itemStart = performance.now();
        let item: BatchItemResult;

        try {
          const parsed = await this.parseSlip(input, parseOptions);
          const durationMs = Math.round((performance.now() - itemStart) * 100) / 100;
          item = {
            index: currentIndex,
            input,
            ok: true,
            result: parsed,
            durationMs,
          };
        } catch (err: unknown) {
          const durationMs = Math.round((performance.now() - itemStart) * 100) / 100;
          item = {
            index: currentIndex,
            input,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            durationMs,
          };
        }

        results[currentIndex] = item;
        completed++;
        onProgress?.({
          completed,
          total,
          index: currentIndex,
          item,
        });
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return results;
  }

  public async terminate(): Promise<void> {
    if (this.ocrEngine.terminate) {
      await this.ocrEngine.terminate();
    }
  }
}

let defaultOcrEngine: TesseractJsEngine | null = null;

function getDefaultOcrEngine(): TesseractJsEngine {
  if (!defaultOcrEngine) {
    defaultOcrEngine = new TesseractJsEngine();
  }
  return defaultOcrEngine;
}

/**
 * Creates a configured, reusable `SlipParser` instance with its own OCR engine
 * and isolated parser registry (seeded with all built-in + globally registered parsers).
 */
export function createParser(config: ParserConfig = {}): SlipParser {
  return new SlipParser(config);
}

/**
 * Convenience top-level function to parse a payment slip or receipt image
 * using the global parser registry and default local Tesseract OCR engine.
 */
export async function parseSlip(
  input: ImageInput,
  options: ParseOptions = {},
): Promise<ParsedSlip> {
  const engine = options.ocrEngine ?? getDefaultOcrEngine();
  const parser = new SlipParser({ ocrEngine: engine }, defaultRegistry);
  return parser.parseSlip(input, options);
}

/**
 * Convenience top-level function to parse a batch of payment slip or receipt images
 * with bounded concurrency and per-item error isolation.
 */
export async function parseBatch(
  inputs: readonly ImageInput[],
  options: BatchParseOptions = {},
): Promise<BatchItemResult[]> {
  const engine = options.ocrEngine ?? getDefaultOcrEngine();
  const parser = new SlipParser({ ocrEngine: engine }, defaultRegistry);
  return parser.parseBatch(inputs, options);
}
