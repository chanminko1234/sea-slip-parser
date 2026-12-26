# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-26

### Added

- **Regional Provider Parsers (`src/parsers/`)**:
  - Added built-in auto-detection and modular parsers for Myanmar wallets/banks: `cbpay` (CB Pay / CB Bank) and `ayapay` (AYA Pay / AYA Bank).
  - Added built-in auto-detection and modular parsers for Thailand banks: `kplus` (K PLUS / Kasikornbank, bank code `004`) and `scbeasy` (SCB EASY / Siam Commercial Bank, bank code `014`).
  - Exported `KnownProviderSchema` and `ProviderSchema` in `src/schema.ts` while preserving full custom provider compatibility via `registerParser()`.
- **Native Tesseract CLI OCR Engine (`src/ocr/native-tesseract.ts`)**:
  - Added `NativeTesseractEngine` implementing `OcrEngine` over stdin/stdout TSV mode with configurable `binaryPath`, `psm`, `oem`, `tessdataDir`, `timeoutMs`, `extraArgs`, and clear missing-binary error diagnostics.
- **Batch Processing Helper (`src/pipeline.ts`, `src/index.ts`)**:
  - Added `parseBatch(inputs, options?)` (both standalone and on `SlipParser`) with bounded concurrency (`concurrency`, default `2`), per-item error isolation, input-order preservation, and `onProgress` callback.
- **Contributor Guide (`CONTRIBUTING.md`)**:
  - Added `CONTRIBUTING.md` covering new provider parser guidelines, strict privacy/anonymized fixture rules, and the verification gate.

## [0.1.1] - 2026-12-15

### Fixed

- Normalized `package.json` `bin` entry for `sea-slip-parser` via `npm pkg fix` (`"dist/cli.js"`) so npm 11 publishes the CLI binary cleanly without warnings.
- Updated CLI `--version` output to `0.1.1`.

## [0.1.0] - 2026-12-15

### Added

- **Image Preprocessing (`src/preprocess/`)**:
  - EXIF orientation normalization, 1-channel grayscale conversion, mild percentile normalization (`{ lower: 2, upper: 98 }`), gentle contrast, and mild unsharp-mask sharpening tuned to preserve thin Myanmar (`mya`) and Thai (`tha`) diacritics/vowels.
  - Safe resolution scaling (`minWidth`, `targetWidth`, `maxUpscaleFactor`, `maxWidth`, `maxHeight`), optional `cropRegion`, optional QR/header sub-region extraction, and preprocessing timing/dimension diagnostics.
- **QR & EMVCo Decoding (`src/qr/`)**:
  - Multi-pass QR decoding via `jsqr` (`full_frame`, `lower_half`, `lower_right`, `lower_left`, `center`, plus contrast-enhanced fallback passes) with per-pass timing diagnostics.
  - EMVCo Merchant-Presented QR (Thai PromptPay) and Thai Bank Slip Verification Mini-QR TLV parser with CRC16-CCITT checksum verification.
- **Pluggable Local OCR Engine (`src/ocr/`)**:
  - Clean `OcrEngine` interface (`recognize(image, langs)`) and default `TesseractJsEngine` implementation supporting `eng`, `mya`, and `tha` with reusable workers and normalized word/line confidences.
- **Provider Detection & Modular Parsers (`src/parsers/`)**:
  - Auto-detection and rule parsers for `kbzpay`, `wavepay`, `promptpay`, and fallback `unknown` / basic retail receipts, plus `registerParser(parser)` for custom user-defined providers.
  - Myanmar (`၀-၉`) and Thai (`๐-٩`) script-digit normalization, targeted OCR lookalike cleanup (`O`/`0`, `l`/`I`/`1`, `S`/`5`) without corrupting merchant/sender names, multiline label-to-value extraction with empty-label guards, and Thai Buddhist Era (`BE`) to ISO-8601 date conversion.
  - Calibrated `confidence` scoring (`0..1`) with required-field ceilings and structured warning codes (`[MISSING_AMOUNT]`, `[MISSING_TRANSACTION_ID]`, `[MISSING_TIMESTAMP]`, `[MISSING_RECEIVER]`, `[CURRENCY_INFERRED]`, `[LOW_OCR_CONFIDENCE]`, `[QR_CRC_INVALID]`, `[UNKNOWN_PROVIDER]`).
- **Strict Schema Validation (`src/schema.ts`)**:
  - Strict Zod validation via `ParsedSlipSchema` and `ParsedSlipDiagnosticsSchema`.
- **SDK, CLI & Local Benchmark (`src/index.ts`, `src/cli.ts`, `src/benchmark.ts`)**:
  - ESM TypeScript SDK (`parseSlip`, `createParser`, `registerParser`) targeting Node.js 20+.
  - CLI binary `sea-slip-parser` with single-slip parsing (`--provider`, `--langs`, `--min-width`, `--max-width`, `--target-width`, `--qr-strategy`, `--no-qr`, `--json`, `--debug`, `SEA_SLIP_SAMPLE_PATH`) and `benchmark <dir>` subcommand for private local accuracy/latency evaluation.
