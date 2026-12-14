// Public SDK entry point
export {
  createParser,
  parseSlip,
  SlipParser,
  type PipelineRuntimeDiagnostics,
} from "./pipeline.js";
export {
  CurrencySchema,
  DocumentTypeSchema,
  ParsedSlipDiagnosticsSchema,
  ParsedSlipSchema,
  PreprocessDiagnosticsSchema,
  QrDiagnosticsSchema,
  QrPassAttemptSchema,
  validateParsedSlip,
} from "./schema.js";
export { clampRegion, preprocessImage } from "./preprocess/index.js";
export {
  computeCrc16Ccitt,
  decodeQrFromImage,
  decodeQrWithDiagnostics,
  DEFAULT_QR_REGION_PASSES,
  parseEmvCoQr,
  parseTlv,
} from "./qr/index.js";
export { TesseractJsEngine, type TesseractJsEngineOptions } from "./ocr/index.js";
export {
  defaultRegistry,
  DETECTION_THRESHOLD,
  genericParser,
  kbzpayParser,
  ParserRegistry,
  promptpayParser,
  registerParser,
  unregisterParser,
  wavepayParser,
  type DetectionMatch,
} from "./parsers/index.js";
export type {
  BoundingBox,
  Currency,
  DocumentType,
  EmvCoQrData,
  ImageInput,
  NormalizeConfig,
  OcrEngine,
  OcrLine,
  OcrResult,
  OcrWord,
  ParsedSlip,
  ParsedSlipDiagnostics,
  ParsedSlipDraft,
  ParseOptions,
  ParserConfig,
  ParserContext,
  PreprocessDiagnostics,
  PreprocessOptions,
  PreprocessRegion,
  PreprocessResult,
  ProviderParser,
  QrDecodeOptions,
  QrDecodeOutcome,
  QrDecodeStrategy,
  QrDiagnostics,
  QrRegionPassSpec,
  QrResult,
  SharpenConfig,
} from "./types.js";
